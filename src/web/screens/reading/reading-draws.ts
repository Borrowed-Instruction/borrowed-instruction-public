// Reading Mode's draws (pull request 22), apart from React so they can be tested. The server draws
// the pictures, from the field's labels or the whole library, and saves each draw for an hour as the
// proof for pairs. Skip draws one new picture for its own side, keeping the other. The browser decides
// nothing: it shows what the API answers.
import type { DrawAnswer } from '../../../shared/reading-mode'
import { ApiError } from '../../api'
import { toDrawn, type DrawnImage } from '../../library'
import type { DrawnPair } from './drawn-pair'
import { inWords } from '../focus/contributing'

/** The calls the steps make: readingModeApi, or stand-ins in tests. */
export type DrawCalls = {
  draw(labels: readonly number[], keep: number | null): Promise<DrawAnswer>
}

export type DrawState = {
  /** loading: the first draw is on its way. empty: the library has too few pictures for two. */
  readonly status: 'loading' | 'ready' | 'empty' | 'failed'
  /** The two pictures, left and right, once drawn. */
  readonly pictures: readonly DrawnImage[]
  /** When they were asked for: for an hour after, what's written on them counts as a pair. */
  readonly at: number
  /** The field had too few pictures, so these came from the whole library. */
  readonly fromLibrary: boolean
  /** A draw is on its way: Skip waits. */
  readonly busy: boolean
  /** Why the last draw didn't work, in words; null once one has. */
  readonly problem: string | null
}

/** One visit to Reading Mode: its draws, from `labels` (the field's, by id; none for the whole library). */
export class ReadingDraws {
  private current: DrawState = { status: 'loading', pictures: [], at: 0, fromLibrary: false, busy: true, problem: null }
  private readonly listeners = new Set<() => void>()
  /** Counts each load and close, so an answer to an earlier one is dropped (React runs effects twice in development). */
  private run = 0

  private readonly calls: DrawCalls
  private readonly labels: readonly number[]

  private readonly now: () => number

  constructor(calls: DrawCalls, labels: readonly number[], now: () => number = Date.now) {
    this.calls = calls
    this.labels = labels
    this.now = now
  }

  get state(): DrawState {
    return this.current
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(change: Partial<DrawState>): void {
    this.current = { ...this.current, ...change }
    for (const listener of this.listeners) listener()
  }

  /** Reading Mode closed: answers to what was asked before are dropped. */
  close(): void {
    this.run += 1
  }

  /** Goes on with a pair already drawn for this person (Home's background), with no new draw; or draws two. */
  async open(pair: DrawnPair | null): Promise<void> {
    if (pair === null) return this.start()
    this.run += 1
    this.set({ status: 'ready', pictures: pair.pictures, at: pair.at, fromLibrary: false, busy: false, problem: null })
  }

  /** Draws two pictures. */
  async start(): Promise<void> {
    const run = ++this.run
    const at = this.now()
    this.set({ busy: true })
    try {
      const answer = await this.calls.draw(this.labels, null)
      if (run !== this.run) return
      const pictures = toDrawn(answer)
      if (pictures.length < 2) this.set({ status: 'empty', pictures: [], busy: false, problem: null })
      else this.set({ status: 'ready', pictures, at, fromLibrary: answer.fromLibrary, busy: false, problem: null })
    } catch (error) {
      if (run !== this.run) return
      this.set({ status: this.current.status === 'ready' ? 'ready' : 'failed', busy: false, problem: inWords(error) })
    }
  }

  /**
   * Swaps one side for a new picture, keeping the other. If the kept picture can't stay (gone, or its
   * draw has run out), both are drawn again.
   */
  async skip(side: 0 | 1): Promise<void> {
    const kept = this.current.pictures[side === 0 ? 1 : 0]
    if (this.current.busy || this.current.status !== 'ready' || kept === undefined) return
    const run = this.run
    const at = this.now()
    this.set({ busy: true })
    let answer: DrawAnswer
    try {
      answer = await this.calls.draw(this.labels, kept.image.id)
    } catch (error) {
      if (run !== this.run) return
      if (error instanceof ApiError && error.status === 409) {
        await this.start()
        return
      }
      this.set({ busy: false, problem: inWords(error) })
      return
    }
    if (run !== this.run) return
    const [stays, fresh] = toDrawn(answer)
    if (stays === undefined || fresh === undefined) {
      this.set({ busy: false, problem: 'There\'s nothing else to draw right now.' })
      return
    }
    const pictures = side === 0 ? [fresh, stays] : [stays, fresh]
    this.set({ pictures, at, fromLibrary: answer.fromLibrary, busy: false, problem: null })
  }
}
