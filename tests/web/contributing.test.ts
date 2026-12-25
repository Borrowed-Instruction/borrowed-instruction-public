// What a signed-in person does on an opened picture (src/web/screens/focus/contributing.ts), with
// stand-ins for the API: what shows at once, the feedback line with UNDO and RETRY, and a like or a
// save taken back when it can't be saved.
import { describe, expect, it } from 'vitest'
import type { AddLabelAnswer, MyPictureAnswer } from '../../src/shared/contributing'
import type { LabelInUse, PictureAnswer, Reading } from '../../src/shared/library'
import { ApiError } from '../../src/web/api'
import { arrowStep } from '../../src/web/screens/focus/browse'
import { feedbackMs, labelAddedLine, PictureContributions, type ContributeCalls } from '../../src/web/screens/focus/contributing'
import { holdsChanges, type DetailsDraft } from '../../src/web/screens/focus/details-form'

/** What each stand-in call answers, or throws. */
type ContributeAnswers = { [K in keyof ContributeCalls]: (...args: Parameters<ContributeCalls[K]>) => unknown }

const label = (id: number, text: string, changes: Partial<LabelInUse> = {}): LabelInUse => ({
  id,
  text,
  initials: null,
  isSentence: false,
  images: 1,
  open: false,
  ...changes,
})

const reading = (id: number, author: string, changes: Partial<Reading> = {}): Reading => ({
  id,
  author,
  text: 'A reading.',
  likes: 0,
  at: '2026-12-07T10:00:00.000Z',
  pinned: false,
  ...changes,
})

const cached: PictureAnswer = {
  imageHost: null,
  picture: { id: 7, file: { key: 'a'.repeat(32), version: 1 }, ratio: 0.75, tone: null, title: 'A room', year: null, creator: null, location: null, link: null },
  labels: [label(1, 'room'), label(2, 'window', { images: 4, open: true })],
  readings: [reading(10, 'ochre4', { likes: 2 }), reading(11, 'mei27'), reading(12, 'mei27')],
} as unknown as PictureAnswer

const nobodysYet: MyPictureAnswer = {
  uploadedByMe: false,
  saved: false,
  flagged: false,
  myLabels: [],
  myReadings: [],
  liked: [],
  removalRequested: [],
  flaggedReadings: [],
  details: { title: 'A room', year: null, creator: null, location: null, unknown: [], link: null },
}

/** Stand-in calls: each answers as told, and notes what was called. */
function standIns(answers: Partial<ContributeAnswers> = {}) {
  const made: string[] = []
  const answer = <T>(name: string, fallback: () => T) => async (...args: unknown[]): Promise<T> => {
    made.push([name, ...args.map((arg) => (typeof arg === 'object' ? JSON.stringify(arg) : arg))].join(' '))
    const given = (answers as Record<string, ((...a: unknown[]) => unknown) | undefined>)[name]
    return (given ? given(...args) : fallback()) as T
  }
  const calls: ContributeCalls = {
    mine: answer('mine', () => nobodysYet),
    addLabel: answer('addLabel', (): AddLabelAnswer => ({ outcome: 'waiting', label: label(3, 'door') })),
    deleteLabel: answer('deleteLabel', () => ({ deleted: true as const })),
    askRemoval: answer('askRemoval', () => ({ requested: true as const })),
    writeReading: answer('writeReading', () => ({ reading: reading(20, 'mei27', { text: 'Mine.' }) })),
    deleteReading: answer('deleteReading', () => ({ deleted: true as const })),
    restoreReading: answer('restoreReading', () => ({ restored: true as const })),
    like: answer('like', () => ({ liked: true, likes: 3 })),
    save: answer('save', () => ({ saved: true })),
    flag: answer('flag', () => ({ flagged: true as const })),
    editDetails: answer('editDetails', () => ({ details: { ...nobodysYet.details, year: '1988' } })),
    deletePicture: answer('deletePicture', () => ({ deleted: true as const })),
  }
  return { calls, made }
}

/** A clock that only moves when told. */
function clock() {
  let now = 0
  const waiting: { at: number; run: () => void; handle: number }[] = []
  let next = 1
  return {
    timers: {
      set: (run: () => void, ms: number) => {
        waiting.push({ at: now + ms, run, handle: next })
        return next++
      },
      clear: (handle: unknown) => {
        const at = waiting.findIndex((one) => one.handle === handle)
        if (at >= 0) waiting.splice(at, 1)
      },
    },
    pass(ms: number) {
      now += ms
      for (const one of waiting.filter((w) => w.at <= now)) {
        waiting.splice(waiting.indexOf(one), 1)
        one.run()
      }
    },
  }
}

async function opened(mine: MyPictureAnswer = nobodysYet, answers: Partial<ContributeAnswers> = {}) {
  const { calls, made } = standIns({ mine: () => mine, ...answers })
  const time = clock()
  const toasted: string[] = []
  const steps = new PictureContributions(7, cached, 'mei27', calls, time.timers, (text) => toasted.push(text))
  await steps.load()
  made.length = 0
  return { steps, made, time, toasted }
}

const refused = (status: number, message: string) => () => {
  throw new ApiError(status, message)
}

describe('before what they did has loaded', () => {
  it('shows the picture as everyone sees it, and does nothing', async () => {
    const { calls, made } = standIns()
    const steps = new PictureContributions(7, cached, 'mei27', calls)
    expect(steps.state.known).toBe(false)
    expect(steps.state.labels.map((l) => l.text)).toEqual(['room', 'window'])
    expect(await steps.toggleSave()).toBe(false)
    expect(await steps.addLabel('door')).toBe(false)
    expect(made).toEqual([])
  })

  it('stays as everyone sees it if it can\'t load', async () => {
    const { calls } = standIns({ mine: refused(404, 'Not found.') })
    const steps = new PictureContributions(7, cached, 'mei27', calls)
    await steps.load()
    expect(steps.state.known).toBe(false)
  })
})

describe('what they did', () => {
  it('marks their labels, readings, likes, save, flag and requests, and adds what the cached answer hasn\'t got yet', async () => {
    const { steps } = await opened({
      ...nobodysYet,
      flaggedReadings: [10],
      details: { ...nobodysYet.details, title: 'A new name' },
      uploadedByMe: false,
      saved: true,
      flagged: true,
      myLabels: [label(1, 'room'), label(5, 'chair')],
      myReadings: [reading(11, 'mei27'), reading(13, 'mei27', { text: 'Just now.' })],
      liked: [10],
      removalRequested: [2],
    })
    const { state } = steps
    expect(state).toMatchObject({ known: true, saved: true, flagged: true, uploadedByMe: false })
    expect(state.labels.map((l) => [l.text, l.mine, l.requested])).toEqual([
      ['chair', true, false],
      ['room', true, false],
      ['window', false, true],
    ])
    // 12 is theirs, but they've deleted it: the cached answer hasn't caught up.
    expect(state.readings.map((r) => [r.id, r.mine, r.liked, r.flagged])).toEqual([
      [10, false, true, true],
      [11, true, false, false],
      [13, true, false, false],
    ])
    // Their details now, over the cached answer's.
    expect(state.details.title).toBe('A new name')
  })
})

describe('adding a label', () => {
  it('says what happened, in the prototype\'s words', () => {
    const answer = (outcome: AddLabelAnswer['outcome']) => labelAddedLine({ outcome, label: label(3, 'door') })
    expect(answer('added')).toBe('Added “door”. It’s in the field now.')
    expect(answer('waiting')).toBe('Added “door”. Await more contributors to unlock.')
    expect(answer('opened')).toBe('“door” is open. You and the others made it.')
    expect(answer('already')).toBe('“door” is on it already.')
  })

  it('shows it at once, A→Z, with UNDO for five seconds', async () => {
    const { steps, made, time } = await opened()
    expect(await steps.addLabel('  Door ')).toBe(true)
    expect(made).toEqual(['addLabel 7   Door '])
    expect(steps.state.labels.map((l) => [l.text, l.mine])).toEqual([
      ['door', true],
      ['room', false],
      ['window', false],
    ])
    expect(steps.state.feedback).toMatchObject({ at: 'label', text: 'Added “door”. Await more contributors to unlock.', undo: true, shine: false })
    time.pass(feedbackMs - 1)
    expect(steps.state.feedback).not.toBeNull()
    time.pass(1)
    expect(steps.state.feedback).toBeNull()
  })

  it('shines when it opens a field, and UNDO takes it off again', async () => {
    const { steps, made } = await opened(nobodysYet, {
      addLabel: () => ({ outcome: 'opened', label: label(3, 'door', { images: 3, open: true }) }),
    })
    await steps.addLabel('door')
    expect(steps.state.feedback).toMatchObject({ shine: true, undo: true })
    await steps.undo()
    expect(made).toEqual(['addLabel 7 door', 'deleteLabel 7 3'])
    expect(steps.state.labels.map((l) => l.text)).toEqual(['room', 'window'])
    expect(steps.state.feedback).toBeNull()
  })

  it('offers no UNDO when the picture had it already', async () => {
    const { steps } = await opened(nobodysYet, {
      addLabel: () => ({ outcome: 'already', label: label(1, 'room', { images: 2 }) }),
    })
    await steps.addLabel('room')
    expect(steps.state.feedback).toMatchObject({ text: '“room” is on it already.', undo: false })
    expect(steps.state.labels.find((l) => l.id === 1)).toMatchObject({ images: 2, mine: false })
  })

  it('says what\'s wrong before sending, and the API\'s words when it refuses', async () => {
    const { steps, made } = await opened(nobodysYet, { addLabel: refused(429, 'That\'s as many labels as you can add for now. Try again in an hour.') })
    expect(await steps.addLabel('this/that')).toBe(false)
    expect(steps.state.feedback?.text).toContain('"/"')
    expect(await steps.addLabel('   ')).toBe(false)
    expect(made).toEqual([])
    expect(await steps.addLabel('door')).toBe(false)
    expect(steps.state.feedback?.text).toBe('That\'s as many labels as you can add for now. Try again in an hour.')
    expect(steps.state.labels).toHaveLength(2)
  })
})

describe('Edit labels', () => {
  it('deletes their own label at once, and UNDO adds it again', async () => {
    const mine = { ...nobodysYet, myLabels: [label(1, 'room')] }
    const { steps, made } = await opened(mine, {
      addLabel: () => ({ outcome: 'waiting', label: label(1, 'room') }),
    })
    expect(await steps.deleteLabel(1)).toBe(true)
    expect(steps.state.labels.map((l) => l.text)).toEqual(['window'])
    expect(steps.state.feedback).toMatchObject({ text: 'Deleted “room”.', undo: true })
    await steps.undo()
    expect(made).toEqual(['deleteLabel 7 1', 'addLabel 7 room'])
    expect(steps.state.labels.map((l) => [l.text, l.mine])).toEqual([
      ['room', true],
      ['window', false],
    ])
  })

  it('puts it back when it can\'t be deleted, and leaves someone else\'s alone', async () => {
    const mine = { ...nobodysYet, myLabels: [label(1, 'room')] }
    const { steps, made } = await opened(mine, { deleteLabel: refused(404, 'That isn\'t there any more.') })
    expect(await steps.deleteLabel(2)).toBe(false)
    expect(made).toEqual([])
    expect(await steps.deleteLabel(1)).toBe(false)
    expect(steps.state.labels.map((l) => l.text)).toEqual(['room', 'window'])
    expect(steps.state.feedback?.text).toBe('That isn\'t there any more.')
  })

  it('asks for someone else\'s to come off, and it shows in review', async () => {
    const { steps, made } = await opened()
    expect(await steps.askRemoval(2, ' ')).toBe(false)
    expect(await steps.askRemoval(2, ' Not what it shows. ')).toBe(true)
    expect(made).toEqual(['askRemoval 7 2 Not what it shows.'])
    expect(steps.state.labels.find((l) => l.id === 2)?.requested).toBe(true)
  })

  it('sends one request for a label at a time, and says it\'s on its way until it\'s answered', async () => {
    let fail: (error: unknown) => void = () => undefined
    const { steps, made } = await opened(nobodysYet, { askRemoval: () => new Promise((_, reject) => (fail = reject)) })
    const first = steps.askRemoval(2, 'Not what it shows.')
    // A box closed and opened again reads this, so it stays locked, and nothing is sent twice.
    expect(steps.state.sendingReasons.has('removal:2')).toBe(true)
    expect(await steps.askRemoval(2, 'Again.')).toBe(false)
    expect(made).toHaveLength(1)
    fail(new TypeError('offline'))
    expect(await first).toBe(false)
    expect(steps.state.sendingReasons.size).toBe(0)
  })
})

describe('readings', () => {
  it('leaves one at the end, "Left." with UNDO, which deletes it', async () => {
    const { steps, made } = await opened()
    expect(await steps.writeReading('Mine.')).toBe(true)
    expect(steps.state.readings.at(-1)).toMatchObject({ id: 20, mine: true })
    expect(steps.state.feedback).toMatchObject({ at: 'composer', text: 'Left.', undo: true, retry: false })
    await steps.undo()
    expect(made).toEqual(['writeReading 7 Mine.', 'deleteReading 20'])
    expect(steps.state.readings.some((r) => r.id === 20)).toBe(false)
  })

  it('offers RETRY when it can\'t be left, and refuses one that\'s too long before sending', async () => {
    const { steps, made } = await opened(nobodysYet, { writeReading: () => Promise.reject(new TypeError('Failed to fetch')) })
    expect(await steps.writeReading('Mine.')).toBe(false)
    expect(steps.state.feedback).toMatchObject({ at: 'composer', text: 'BI can\'t be reached right now. Try again in a moment.', retry: true, undo: false })
    expect(await steps.writeReading('x'.repeat(1001))).toBe(false)
    expect(steps.state.feedback).toMatchObject({ text: 'That\'s longer than 1,000 characters.', retry: false })
    expect(made).toEqual(['writeReading 7 Mine.'])
  })

  it('deletes their own, and UNDO brings it back where it was', async () => {
    const { steps, made } = await opened({ ...nobodysYet, myReadings: [reading(11, 'mei27')] })
    expect(await steps.deleteReading(10)).toBe(false)
    expect(await steps.deleteReading(11)).toBe(true)
    expect(steps.state.readings.map((r) => r.id)).toEqual([10])
    expect(steps.state.feedback).toMatchObject({ at: 'thread', text: 'Deleted.', undo: true })
    await steps.undo()
    expect(made).toEqual(['deleteReading 11', 'restoreReading 11'])
    expect(steps.state.readings.map((r) => r.id)).toEqual([10, 11])
  })

  it('says so when UNDO comes too late', async () => {
    const { steps } = await opened({ ...nobodysYet, myReadings: [reading(11, 'mei27')] }, { restoreReading: refused(409, 'It\'s too late to bring that back.') })
    await steps.deleteReading(11)
    await steps.undo()
    expect(steps.state.readings.map((r) => r.id)).toEqual([10])
    expect(steps.state.feedback?.text).toBe('It\'s too late to bring that back.')
  })
})

describe('likes and saves', () => {
  it('shows a like at once, then the count the API answers', async () => {
    let finish: (() => void) | undefined
    const { steps } = await opened(nobodysYet, {
      like: () =>
        new Promise((resolve) => {
          finish = () => resolve({ liked: true, likes: 5 })
        }),
    })
    const liking = steps.toggleLike(10)
    expect(steps.state.readings[0]).toMatchObject({ liked: true, likes: 3 })
    // A second press waits for the first.
    expect(await steps.toggleLike(10)).toBe(false)
    finish?.()
    expect(await liking).toBe(true)
    expect(steps.state.readings[0]).toMatchObject({ liked: true, likes: 5 })
  })

  it('takes a like back when it can\'t be saved, and offers none on their own reading or picture', async () => {
    const { steps, made } = await opened({ ...nobodysYet, myReadings: [reading(11, 'mei27')] }, { like: refused(429, 'That\'s enough likes for now. Try again in a minute.') })
    expect(await steps.toggleLike(10)).toBe(false)
    expect(steps.state.readings[0]).toMatchObject({ liked: false, likes: 2 })
    expect(steps.state.feedback).toMatchObject({ at: 'reading:10', text: 'That\'s enough likes for now. Try again in a minute.' })
    expect(await steps.toggleLike(11)).toBe(false)
    const own = await opened({ ...nobodysYet, uploadedByMe: true })
    expect(await own.steps.toggleLike(10)).toBe(false)
    expect([...made, ...own.made]).toEqual(['like 10 true'])
  })

  it('saves at once, and takes it back when it can\'t be saved', async () => {
    const { steps } = await opened()
    expect(await steps.toggleSave()).toBe(true)
    expect(steps.state.saved).toBe(true)
    const failing = await opened(nobodysYet, { save: refused(404, 'That isn\'t there any more.') })
    const saving = failing.steps.toggleSave()
    expect(failing.steps.state.saved).toBe(true)
    expect(await saving).toBe(false)
    expect(failing.steps.state.saved).toBe(false)
    expect(failing.steps.state.feedback).toMatchObject({ at: 'picture', text: 'That isn\'t there any more.' })
  })
})

describe('flagging and deleting the picture', () => {
  it('flags it with a reason, not their own picture', async () => {
    const { steps, made } = await opened()
    expect(await steps.flag('  ')).toBe(false)
    expect(await steps.flag('Not a picture.')).toBe(true)
    expect(made).toEqual(['flag 7 {} Not a picture.'])
    expect(steps.state.flagged).toBe(true)
    expect(steps.state.feedback).toMatchObject({ at: 'picture', text: 'Flagged. The moderators will look at it.', undo: false })
    steps.alreadyFlagged()
    expect(steps.state.feedback).toMatchObject({ at: 'picture', text: 'You’ve flagged this already.' })
    const own = await opened({ ...nobodysYet, uploadedByMe: true })
    expect(await own.steps.flag('Mine.')).toBe(false)
  })

  it('deletes their own picture, and only theirs', async () => {
    const other = await opened()
    expect(await other.steps.deletePicture()).toBe(false)
    expect(other.made).toEqual([])
    const { steps, made } = await opened({ ...nobodysYet, uploadedByMe: true })
    expect(await steps.deletePicture()).toBe(true)
    expect(made).toEqual(['deletePicture 7'])
    expect(steps.state.deleted).toBe(true)
  })

  it('says why when it can\'t be deleted', async () => {
    const { steps } = await opened({ ...nobodysYet, uploadedByMe: true }, { deletePicture: refused(429, 'That\'s enough deleting for now. Try again in 20 minutes.') })
    expect(await steps.deletePicture()).toBe(false)
    expect(steps.state.deleted).toBe(false)
    expect(steps.state.feedback?.text).toBe('That\'s enough deleting for now. Try again in 20 minutes.')
  })
})

describe('the feedback line', () => {
  it('shows one at a time: a new line replaces the last, and its UNDO', async () => {
    const { steps, made } = await opened()
    await steps.addLabel('door')
    await steps.writeReading('Mine.')
    expect(steps.state.feedback?.at).toBe('composer')
    await steps.undo()
    expect(made.at(-1)).toBe('deleteReading 20')
    // The label's UNDO went with its line.
    expect(made.filter((call) => call.startsWith('deleteLabel'))).toEqual([])
  })
})

describe('flagging a reading', () => {
  it('flags someone else\'s, once, and says it\'s flagged after', async () => {
    const { steps, made } = await opened()
    expect(await steps.flagReading(10, '  ')).toBe(false)
    expect(await steps.flagReading(10, 'Unkind.')).toBe(true)
    expect(made).toEqual(['flag 7 {"reading":10} Unkind.'])
    expect(steps.state.readings.find((r) => r.id === 10)?.flagged).toBe(true)
    expect(steps.state.feedback).toMatchObject({ at: 'reading:10', text: 'Flagged. The moderators will look at it.' })
    // The picture itself isn't flagged, and the likes don't move.
    expect(steps.state.flagged).toBe(false)
    expect(steps.state.readings.find((r) => r.id === 10)?.likes).toBe(2)

    expect(await steps.flagReading(10, 'Again.')).toBe(false)
    expect(steps.state.feedback?.text).toBe('You’ve flagged this already.')
    steps.alreadyFlagged(10)
    expect(steps.state.feedback?.text).toBe('You’ve flagged this already.')
    expect(made).toHaveLength(1)
  })

  it('sends one flag for a reading at a time', async () => {
    let answer: (value: unknown) => void = () => undefined
    const { steps, made } = await opened(nobodysYet, { flag: () => new Promise((resolve) => (answer = resolve)) })
    const first = steps.flagReading(10, 'Unkind.')
    expect(steps.state.sendingReasons.has('reading:10')).toBe(true)
    expect(await steps.flagReading(10, 'Again.')).toBe(false)
    answer({ flagged: true })
    expect(await first).toBe(true)
    expect(made).toHaveLength(1)
    expect(steps.state.sendingReasons.size).toBe(0)
  })

  it('never flags their own, and says why one wasn\'t saved', async () => {
    const mine = { ...nobodysYet, myReadings: [reading(11, 'mei27')] }
    const { steps, made } = await opened(mine, { flag: refused(429, 'That\'s as many flags as you can raise today.') })
    expect(await steps.flagReading(11, 'Mine.')).toBe(false)
    expect(made).toEqual([])
    expect(await steps.flagReading(10, 'Unkind.')).toBe(false)
    expect(steps.state.feedback?.text).toBe('That\'s as many flags as you can raise today.')
    expect(steps.state.readings.find((r) => r.id === 10)?.flagged).toBe(false)
  })
})

describe('changing a picture\'s details', () => {
  /** Edit details, opened, with these fields typed into. */
  const typed = (steps: PictureContributions, fields: Partial<DetailsDraft>) => {
    steps.openDetails()
    const edit = steps.state.detailsEdit
    if (edit === null) throw new Error('not opened')
    steps.typeDetails({ ...edit.draft, ...fields })
  }
  /** A save that answers when told to. */
  const slow = () => {
    let answer: (details: unknown) => void = () => undefined
    let fail: (error: unknown) => void = () => undefined
    const call = () =>
      new Promise((resolve, reject) => {
        answer = (details) => resolve({ details })
        fail = reject
      })
    return { call, answer: (details: unknown) => answer(details), fail: (error: unknown) => fail(error) }
  }
  const saved = { ...nobodysYet.details, year: '1988' }
  const offline = () => new TypeError('offline')
  const couldNot = 'This couldn\'t be saved. Try again in a moment.'
  const right = { key: 'ArrowRight', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, repeat: false, target: null }
  const arrows = (steps: PictureContributions) => arrowStep(right, holdsChanges(steps.state.detailsEdit))

  it('sends only what was changed, says so, and marks the form saved', async () => {
    const { steps, made, toasted } = await opened()
    typed(steps, { year: '1988' })
    expect(await steps.saveDetails()).toBe(true)
    expect(made).toEqual(['editDetails 7 {"year":{"value":"1988"}}'])
    expect(steps.state.details.year).toBe('1988')
    expect(steps.state.detailsEdit).toMatchObject({ saved: true, sending: false, problem: null, draft: { year: '1988' } })
    // A toast, so it's said even if the picture has been closed.
    expect(toasted).toEqual(['Details saved.'])
    expect(steps.state.feedback).toBeNull()
    expect(arrows(steps)).toBe(1)
  })

  it('sends an emptied field as unknown', async () => {
    const { steps, made } = await opened()
    typed(steps, { title: '' })
    expect(await steps.saveDetails()).toBe(true)
    expect(made).toEqual(['editDetails 7 {"title":{"unknown":true}}'])
  })

  it('sends nothing when nothing changed', async () => {
    const { steps, made } = await opened()
    steps.openDetails()
    expect(await steps.saveDetails()).toBe(false)
    expect(made).toEqual([])
  })

  it('says what\'s wrong before sending, and keeps what was typed', async () => {
    const { steps, made } = await opened()
    typed(steps, { link: 'javascript:alert(1)' })
    expect(await steps.saveDetails()).toBe(false)
    expect(steps.state.detailsEdit?.problem).toBe('Give a web address, such as https://example.com.')
    typed(steps, { link: '', title: 'x'.repeat(301) })
    expect(steps.state.detailsEdit?.draft.link).toBe('')
    expect(await steps.saveDetails()).toBe(false)
    expect(steps.state.detailsEdit?.problem).toBe('Keep this to 300 characters or fewer.')
    expect(made).toEqual([])
  })

  it('passes on the API\'s words, or says it couldn\'t be saved', async () => {
    const gone = await opened(nobodysYet, { editDetails: refused(404, 'That isn\'t there any more.') })
    typed(gone.steps, { year: '1988' })
    expect(await gone.steps.saveDetails()).toBe(false)
    expect(gone.steps.state.detailsEdit?.problem).toBe('That isn\'t there any more.')
    expect(gone.steps.state.details.year).toBeNull()

    for (const failure of [refused(500, 'Something went wrong. Reference: abc'), () => Promise.reject(offline())]) {
      const { steps } = await opened(nobodysYet, { editDetails: failure })
      typed(steps, { year: '1988' })
      expect(await steps.saveDetails()).toBe(false)
      expect(steps.state.detailsEdit).toMatchObject({ problem: couldNot, sending: false, draft: { year: '1988' } })
    }
  })

  it('is the same form, locked, for a drawer opened again while it\'s being saved', async () => {
    const save = slow()
    const { steps, made } = await opened(nobodysYet, { editDetails: save.call })
    typed(steps, { year: '1988' })
    const done = steps.saveDetails()
    steps.openDetails()
    expect(steps.state.detailsEdit).toMatchObject({ sending: true, draft: { year: '1988' } })
    // Nothing typed now can be lost, and Save can't send twice.
    typed(steps, { year: '1999' })
    expect(steps.state.detailsEdit?.draft.year).toBe('1988')
    expect(await steps.saveDetails()).toBe(false)
    expect(arrows(steps)).toBe(0)

    save.answer(saved)
    expect(await done).toBe(true)
    expect(made).toHaveLength(1)
    expect(steps.state.detailsEdit).toMatchObject({ saved: true, sending: false })
    expect(arrows(steps)).toBe(1)
  })

  it('keeps what was typed, and why, when it fails after the drawer closed', async () => {
    const save = slow()
    const { steps, time } = await opened(nobodysYet, { editDetails: save.call })
    typed(steps, { year: '1988' })
    const done = steps.saveDetails()
    save.fail(offline())
    expect(await done).toBe(false)
    // The menu clears the feedback line, and time does too: neither takes this.
    steps.quiet()
    time.pass(feedbackMs)
    steps.openDetails()
    expect(steps.state.detailsEdit).toMatchObject({ problem: couldNot, draft: { year: '1988' } })
    expect(arrows(steps)).toBe(0)
  })

  it('lets go of a form once what was typed is put back', async () => {
    const { steps } = await opened(nobodysYet, { editDetails: () => Promise.reject(offline()) })
    typed(steps, { link: 'https://example.com' })
    await steps.saveDetails()
    expect(arrows(steps)).toBe(0)
    typed(steps, { link: '' })
    expect(arrows(steps)).toBe(1)
    steps.openDetails()
    expect(steps.state.detailsEdit).toMatchObject({ problem: null, draft: { link: '' } })
  })

  it('starts afresh for a drawer closed with nothing saved or failed, as before', async () => {
    const { steps } = await opened()
    typed(steps, { year: '1988' })
    expect(arrows(steps)).toBe(1)
    steps.openDetails()
    expect(steps.state.detailsEdit?.draft.year).toBe('Unknown')
  })

  it('is one picture\'s and one sign-in\'s: a new one has no form', async () => {
    // The screen makes new steps for another picture, and after signing out (useContributions).
    const { steps } = await opened(nobodysYet, { editDetails: () => Promise.reject(offline()) })
    typed(steps, { year: '1988' })
    await steps.saveDetails()
    const { steps: next } = await opened()
    expect(next.state.detailsEdit).toBeNull()
  })
})
