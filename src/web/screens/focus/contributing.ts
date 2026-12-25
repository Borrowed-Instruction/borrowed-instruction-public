// What a signed-in person does on an opened picture (pull request 21), apart from React so it can be
// tested: what shows at once, the feedback line with UNDO or RETRY, and a like or a save taken back
// when saving it fails. The API and the database decide everything; this only shows their answers.
//
// The picture's cached answer is what everyone sees, up to a minute old. GET /api/me/images/:id says
// what this person has done on it, and its details now, so their own labels and readings and a change
// to its details show before the cached answer has them, and each write's answer updates what's shown.
import {
  readingToSave,
  reasonToSave,
  type AddLabelAnswer,
  type DeletedAnswer,
  type FlagAnswer,
  type FlagTarget,
  type LikeAnswer,
  type MyPictureAnswer,
  type ReadingAnswer,
  type RemovalAnswer,
  type RestoredAnswer,
  type SaveAnswer,
} from '../../../shared/contributing'
import { detailMessages, detailsToSave, type EditDetailsAnswer, type EditDetailsInput, type PictureCaption } from '../../../shared/details'
import type { LabelInUse, PictureAnswer, Reading } from '../../../shared/library'
import { labelToAdd } from '../../../shared/uploads'
import { ApiError } from '../../api'
import { toasts } from '../../design-system/Toast/toasts'
import { changesIn, editOf, hasChanges, holdsChanges, type DetailsDraft, type DetailsEdit } from './details-form'

/** How long a feedback line shows, and so how long UNDO is offered: inside the database's 10 seconds. */
export const feedbackMs = 5000

/** The calls the steps make: contributeApi, or stand-ins in tests. */
export type ContributeCalls = {
  mine(id: number): Promise<MyPictureAnswer>
  addLabel(id: number, text: string): Promise<AddLabelAnswer>
  deleteLabel(id: number, label: number): Promise<DeletedAnswer>
  askRemoval(id: number, label: number, reason: string): Promise<RemovalAnswer>
  writeReading(id: number, text: string): Promise<ReadingAnswer>
  deleteReading(reading: number): Promise<DeletedAnswer>
  restoreReading(reading: number): Promise<RestoredAnswer>
  like(reading: number, liked: boolean): Promise<LikeAnswer>
  save(id: number, saved: boolean): Promise<SaveAnswer>
  flag(picture: number, what: FlagTarget, reason: string): Promise<FlagAnswer>
  editDetails(id: number, change: EditDetailsInput): Promise<EditDetailsAnswer>
  deletePicture(id: number): Promise<DeletedAnswer>
}

/** A label as this person sees it on the picture: theirs, or one they've asked to come off. */
export type ShownLabel = LabelInUse & { readonly mine: boolean; readonly requested: boolean }

/** A reading as this person sees it: theirs, whether they like it, and whether they've flagged it. */
export type ShownReading = Reading & { readonly mine: boolean; readonly liked: boolean; readonly flagged: boolean }

/** Where a feedback line shows: beside what caused it. */
export type Spot = 'label' | 'picture' | 'composer' | 'thread' | `reading:${number}`

export type Feedback = {
  /** Changes with each line, so a screen can tell one from the next. */
  readonly key: number
  readonly at: Spot
  readonly text: string
  /** A field just opened: the line shines. */
  readonly shine: boolean
  readonly undo: boolean
  readonly retry: boolean
}

/** What a reason box under a picture's labels or readings is about. */
export type ReasonFor = `removal:${number}` | `reading:${number}`

export type Contribution = {
  /** What this person has done on it has loaded: until then, nothing can be done. */
  readonly known: boolean
  readonly uploadedByMe: boolean
  readonly saved: boolean
  /** They flagged it, and the flag is still open. */
  readonly flagged: boolean
  readonly labels: readonly ShownLabel[]
  readonly readings: readonly ShownReading[]
  /** Its details, as this person last saw them. */
  readonly details: PictureCaption
  /** Edit details, as typed, with its save: null until it's first opened. */
  readonly detailsEdit: DetailsEdit | null
  /** The flags and removal requests on their way: the box for one stays locked, however often it's opened. */
  readonly sendingReasons: ReadonlySet<ReasonFor>
  readonly feedback: Feedback | null
  /** They deleted it: the picture closes. */
  readonly deleted: boolean
}

/** The API's plain message for a failure, or a plain one of ours when BI couldn't be reached. */
export function inWords(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return 'BI can\'t be reached right now. Try again in a moment.'
}

const quoted = (text: string) => `“${text}”`

/** The line after adding a label, as the prototype has it. */
export function labelAddedLine(answer: AddLabelAnswer): string {
  const name = quoted(answer.label.text)
  switch (answer.outcome) {
    case 'added':
      return `Added ${name}. It’s in the field now.`
    case 'opened':
      return `${name} is open. You and the others made it.`
    case 'waiting':
      return `Added ${name}. Await more contributors to unlock.`
    case 'already':
      return `${name} is on it already.`
  }
}

/** The order of labels on a picture, A→Z, as the API gives them. */
const byText = (a: { readonly text: string; readonly id: number }, b: { readonly text: string; readonly id: number }) =>
  a.text < b.text ? -1 : a.text > b.text ? 1 : a.id - b.id

type Timers = { set(run: () => void, ms: number): unknown; clear(handle: unknown): void }

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/**
 * One opened picture's contributions for the signed-in person. `me` is their username, to tell their
 * own readings in the cached answer. Screens read `state` and subscribe; every action returns whether
 * it was saved, so a screen can clear what was typed only then.
 */
export class PictureContributions {
  private current: Contribution
  private readonly listeners = new Set<() => void>()
  private timer: unknown = null
  private lineKey = 0
  private undoing: (() => Promise<void>) | null = null
  /** Likes and saves on their way, so a second press waits for the first. */
  private readonly pending = new Set<string>()

  private readonly picture: number
  private readonly me: string
  private readonly calls: ContributeCalls
  private readonly timers: Timers
  private readonly announce: (text: string) => void

  /** `announce` shows a line that stays whether or not the picture is still open. */
  constructor(
    picture: number,
    cached: PictureAnswer,
    me: string,
    calls: ContributeCalls,
    timers: Timers = realTimers,
    announce: (text: string) => void = (text) => toasts.show(text),
  ) {
    this.announce = announce
    this.picture = picture
    this.me = me
    this.calls = calls
    this.timers = timers
    this.current = {
      known: false,
      uploadedByMe: false,
      saved: false,
      flagged: false,
      labels: cached.labels.map((label) => ({ ...label, mine: false, requested: false })),
      readings: cached.readings.map((reading) => ({ ...reading, mine: false, liked: false, flagged: false })),
      details: cached.picture,
      detailsEdit: null,
      sendingReasons: new Set(),
      feedback: null,
      deleted: false,
    }
  }

  get state(): Contribution {
    return this.current
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(change: Partial<Contribution>): void {
    this.current = { ...this.current, ...change }
    for (const listener of this.listeners) listener()
  }

  /**
   * Shows one line, beside what caused it, for five seconds. Any line before it goes. RETRY is the
   * screen's: it sends again what's typed.
   */
  private say(at: Spot, text: string, then: { shine?: boolean; undo?: () => Promise<void>; retry?: boolean } = {}): void {
    if (this.timer !== null) this.timers.clear(this.timer)
    this.lineKey += 1
    const key = this.lineKey
    this.undoing = then.undo ?? null
    this.set({ feedback: { key, at, text, shine: then.shine === true, undo: then.undo !== undefined, retry: then.retry === true } })
    this.timer = this.timers.set(() => {
      if (this.current.feedback?.key === key) this.quiet()
    }, feedbackMs)
  }

  private reasonSending(about: ReasonFor, on: boolean): void {
    const next = new Set(this.current.sendingReasons)
    if (on) next.add(about)
    else next.delete(about)
    this.set({ sendingReasons: next })
  }

  /** Takes the feedback line away. */
  quiet(): void {
    if (this.timer !== null) this.timers.clear(this.timer)
    this.timer = null
    this.undoing = null
    if (this.current.feedback !== null) this.set({ feedback: null })
  }

  /** UNDO, while its line shows. */
  async undo(): Promise<void> {
    const run = this.undoing
    this.quiet()
    if (run !== null) await run()
  }

  /** What this person has done on it, once it's loaded. */
  know(mine: MyPictureAnswer): void {
    const myLabels = new Set(mine.myLabels.map((label) => label.id))
    const requested = new Set(mine.removalRequested)
    const myReadings = new Set(mine.myReadings.map((reading) => reading.id))
    const liked = new Set(mine.liked)
    const flagged = new Set(mine.flaggedReadings)
    const labels: ShownLabel[] = this.current.labels.map((label) => ({ ...label, mine: myLabels.has(label.id), requested: requested.has(label.id) }))
    for (const label of mine.myLabels) {
      if (!labels.some((shown) => shown.id === label.id)) labels.push({ ...label, mine: true, requested: false })
    }
    // A reading of theirs that the cached answer still has, but they've deleted, isn't shown.
    const readings: ShownReading[] = this.current.readings
      .filter((reading) => myReadings.has(reading.id) || reading.author !== this.me)
      .map((reading) => ({ ...reading, mine: myReadings.has(reading.id), liked: liked.has(reading.id), flagged: flagged.has(reading.id) }))
    for (const reading of mine.myReadings) {
      if (!readings.some((shown) => shown.id === reading.id)) readings.push({ ...reading, mine: true, liked: false, flagged: false })
    }
    this.set({
      known: true,
      uploadedByMe: mine.uploadedByMe,
      saved: mine.saved,
      flagged: mine.flagged,
      labels: labels.sort(byText),
      readings,
      details: mine.details,
    })
  }

  /** Loads what this person has done on it. A failure leaves the picture as everyone sees it. */
  async load(): Promise<void> {
    try {
      this.know(await this.calls.mine(this.picture))
    } catch {
      // Nothing to add: the picture shows as everyone sees it, and nothing can be done on it.
    }
  }

  private putLabel(label: LabelInUse, mine: boolean): void {
    const rest = this.current.labels.filter((shown) => shown.id !== label.id)
    const before = this.current.labels.find((shown) => shown.id === label.id)
    this.set({ labels: [...rest, { ...label, mine: mine || before?.mine === true, requested: before?.requested === true }].sort(byText) })
  }

  private dropLabel(label: number): void {
    this.set({ labels: this.current.labels.filter((shown) => shown.id !== label) })
  }

  /** Adds a label as typed. Says what happened, with UNDO for a label it added. */
  async addLabel(typed: string): Promise<boolean> {
    if (!this.current.known) return false
    const checked = labelToAdd(typed)
    if (checked === null) return false
    if ('problem' in checked) {
      this.say('label', checked.problem)
      return false
    }
    let answer: AddLabelAnswer
    try {
      answer = await this.calls.addLabel(this.picture, typed)
    } catch (error) {
      this.say('label', inWords(error))
      return false
    }
    this.putLabel(answer.label, answer.outcome !== 'already')
    if (answer.outcome === 'already') {
      this.say('label', labelAddedLine(answer))
      return true
    }
    const label = answer.label
    this.say('label', labelAddedLine(answer), {
      shine: answer.outcome === 'opened',
      undo: async () => {
        try {
          await this.calls.deleteLabel(this.picture, label.id)
          this.dropLabel(label.id)
        } catch (error) {
          this.say('label', inWords(error))
        }
      },
    })
    return true
  }

  /** Deletes their own label, with UNDO, which adds it again. */
  async deleteLabel(label: number): Promise<boolean> {
    const shown = this.current.labels.find((one) => one.id === label)
    if (!this.current.known || shown === undefined || !shown.mine) return false
    this.dropLabel(label)
    try {
      await this.calls.deleteLabel(this.picture, label)
    } catch (error) {
      this.putLabel(shown, true)
      this.say('label', inWords(error))
      return false
    }
    this.say('label', `Deleted ${quoted(shown.text)}.`, {
      undo: async () => {
        try {
          const again = await this.calls.addLabel(this.picture, shown.text)
          this.putLabel(again.label, true)
        } catch (error) {
          this.say('label', inWords(error))
        }
      },
    })
    return true
  }

  /** Asks for someone else's label to come off, with why. It shows "in review" after. */
  async askRemoval(label: number, reason: string): Promise<boolean> {
    const about = `removal:${label}` as const
    if (!this.current.known || this.current.sendingReasons.has(about)) return false
    const checked = reasonToSave(reason)
    if ('problem' in checked) {
      this.say('label', checked.problem)
      return false
    }
    this.reasonSending(about, true)
    try {
      await this.calls.askRemoval(this.picture, label, checked.text)
    } catch (error) {
      this.say('label', inWords(error))
      return false
    } finally {
      this.reasonSending(about, false)
    }
    this.set({ labels: this.current.labels.map((shown) => (shown.id === label ? { ...shown, requested: true } : shown)) })
    return true
  }

  /** Leaves a reading. "Left." with UNDO; on a failure the text stays, with RETRY. */
  async writeReading(typed: string): Promise<boolean> {
    if (!this.current.known) return false
    const checked = readingToSave(typed)
    if ('problem' in checked) {
      this.say('composer', checked.problem)
      return false
    }
    let answer: ReadingAnswer
    try {
      answer = await this.calls.writeReading(this.picture, checked.text)
    } catch (error) {
      this.say('composer', inWords(error), { retry: true })
      return false
    }
    const reading = answer.reading
    const own = { ...reading, mine: true, liked: false, flagged: false }
    this.set({ readings: [...this.current.readings.filter((shown) => shown.id !== reading.id), own] })
    this.say('composer', 'Left.', {
      undo: async () => {
        try {
          await this.calls.deleteReading(reading.id)
          this.set({ readings: this.current.readings.filter((shown) => shown.id !== reading.id) })
        } catch (error) {
          this.say('composer', inWords(error))
        }
      },
    })
    return true
  }

  /** Deletes their own reading, with UNDO for a few seconds. */
  async deleteReading(reading: number): Promise<boolean> {
    const at = this.current.readings.findIndex((one) => one.id === reading)
    const shown = this.current.readings[at]
    if (!this.current.known || shown === undefined || !shown.mine) return false
    const putBack = () => {
      if (this.current.readings.some((one) => one.id === reading)) return
      const readings = [...this.current.readings]
      readings.splice(Math.min(at, readings.length), 0, shown)
      this.set({ readings })
    }
    this.set({ readings: this.current.readings.filter((one) => one.id !== reading) })
    try {
      await this.calls.deleteReading(reading)
    } catch (error) {
      putBack()
      this.say(`reading:${reading}`, inWords(error))
      return false
    }
    this.say('thread', 'Deleted.', {
      undo: async () => {
        try {
          await this.calls.restoreReading(reading)
          putBack()
        } catch (error) {
          this.say('thread', inWords(error))
        }
      },
    })
    return true
  }

  /** Likes or unlikes someone else's reading. Shows at once; taken back if it can't be saved. */
  async toggleLike(reading: number): Promise<boolean> {
    const shown = this.current.readings.find((one) => one.id === reading)
    const key = `like:${reading}`
    if (!this.current.known || shown === undefined || shown.mine || this.current.uploadedByMe || this.pending.has(key)) return false
    const liked = !shown.liked
    const change = (next: Partial<ShownReading>) =>
      this.set({ readings: this.current.readings.map((one) => (one.id === reading ? { ...one, ...next } : one)) })
    this.pending.add(key)
    change({ liked, likes: Math.max(0, shown.likes + (liked ? 1 : -1)) })
    try {
      const answer = await this.calls.like(reading, liked)
      change({ liked: answer.liked, likes: answer.likes })
      return true
    } catch (error) {
      change({ liked: shown.liked, likes: shown.likes })
      this.say(`reading:${reading}`, inWords(error))
      return false
    } finally {
      this.pending.delete(key)
    }
  }

  /** Saves it to their field, or takes it out. Shows at once; taken back if it can't be saved. */
  async toggleSave(): Promise<boolean> {
    if (!this.current.known || this.pending.has('save')) return false
    const was = this.current.saved
    this.pending.add('save')
    this.set({ saved: !was })
    try {
      const answer = await this.calls.save(this.picture, !was)
      this.set({ saved: answer.saved })
      return true
    } catch (error) {
      this.set({ saved: was })
      this.say('picture', inWords(error))
      return false
    } finally {
      this.pending.delete('save')
    }
  }

  /** Flags the picture for the moderators, with why. Not their own picture. */
  async flag(reason: string): Promise<boolean> {
    if (!this.current.known || this.current.uploadedByMe) return false
    const checked = reasonToSave(reason)
    if ('problem' in checked) {
      this.say('picture', checked.problem)
      return false
    }
    try {
      await this.calls.flag(this.picture, {}, checked.text)
    } catch (error) {
      this.say('picture', inWords(error))
      return false
    }
    this.set({ flagged: true })
    this.say('picture', 'Flagged. The moderators will look at it.')
    return true
  }

  /** Flags someone else's reading, with why. Only this person sees that they did. */
  async flagReading(reading: number, reason: string): Promise<boolean> {
    const shown = this.current.readings.find((one) => one.id === reading)
    if (!this.current.known || shown === undefined || shown.mine) return false
    const at = `reading:${reading}` as const
    if (this.current.sendingReasons.has(at)) return false
    if (shown.flagged) {
      this.say(at, 'You’ve flagged this already.')
      return false
    }
    const checked = reasonToSave(reason)
    if ('problem' in checked) {
      this.say(at, checked.problem)
      return false
    }
    this.reasonSending(at, true)
    try {
      await this.calls.flag(this.picture, { reading }, checked.text)
    } catch (error) {
      this.say(at, inWords(error))
      return false
    } finally {
      this.reasonSending(at, false)
    }
    this.set({ readings: this.current.readings.map((one) => (one.id === reading ? { ...one, flagged: true } : one)) })
    this.say(at, 'Flagged. The moderators will look at it.')
    return true
  }

  /** Says again that the picture, or a reading on it, is flagged, when they pick Flagged in its menu. */
  alreadyFlagged(reading?: number): void {
    this.say(reading === undefined ? 'picture' : `reading:${reading}`, 'You’ve flagged this already.')
  }

  /** Opening Edit details: the form as it was if it holds something that would be lost, and otherwise afresh. */
  openDetails(): void {
    if (!this.current.known || holdsChanges(this.current.detailsEdit)) return
    this.set({ detailsEdit: editOf(this.current.details) })
  }

  /** Typing in Edit details. Nothing changes while it's being saved. */
  typeDetails(draft: DetailsDraft): void {
    const edit = this.current.detailsEdit
    if (edit === null || edit.sending) return
    this.set({ detailsEdit: { ...edit, draft, saved: false } })
  }

  /**
   * Save, in Edit details: changes the picture's details, sending only the fields that differ. Anyone
   * signed in may. What was typed stays, with why, if it isn't taken.
   */
  async saveDetails(): Promise<boolean> {
    const edit = this.current.detailsEdit
    if (!this.current.known || edit === null || edit.sending) return false
    const change = changesIn(edit.draft, edit.from)
    if (!hasChanges(change)) return false
    const refused = (problem: string) => {
      this.set({ detailsEdit: { ...edit, sending: false, problem } })
      return false
    }
    const checked = detailsToSave(change)
    if ('problem' in checked) return refused(checked.problem)
    this.set({ detailsEdit: { ...edit, sending: true, problem: null } })
    let answer: EditDetailsAnswer
    try {
      answer = await this.calls.editDetails(this.picture, change)
    } catch (error) {
      // The API's own words, or a plain line when it couldn't be reached or failed.
      return refused(error instanceof ApiError && error.status < 500 ? error.message : detailMessages.failed)
    }
    this.set({ details: answer.details, detailsEdit: editOf(answer.details, true) })
    this.announce(detailMessages.saved)
    return true
  }

  /** Deletes their own picture for good. The screen has warned them first. */
  async deletePicture(): Promise<boolean> {
    if (!this.current.known || !this.current.uploadedByMe || this.pending.has('delete')) return false
    this.pending.add('delete')
    try {
      await this.calls.deletePicture(this.picture)
    } catch (error) {
      this.say('picture', inWords(error))
      return false
    } finally {
      this.pending.delete('delete')
    }
    this.quiet()
    this.set({ deleted: true })
    return true
  }

  /** Stops the feedback line's timer, when the picture closes. */
  close(): void {
    if (this.timer !== null) this.timers.clear(this.timer)
    this.timer = null
  }
}
