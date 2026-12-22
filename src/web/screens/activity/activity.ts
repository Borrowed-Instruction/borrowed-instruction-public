// Activity (pull request 22), apart from React so it can be tested: the newest rows for the panel, or
// pages of 50 for the history page; marking them seen once they've shown; and flagging a row. The API
// and the database decide everything; this only shows their answers.
import type { ActivityAnswer, ActivitySeenAnswer } from '../../../shared/activity'
import { reasonToSave, type FlagAnswer, type FlagTarget } from '../../../shared/contributing'
import { toActivityRows, type ActivityRow } from '../../library'
import { inWords } from '../focus/contributing'

/** The calls the steps make: curatorApi and contributeApi, or stand-ins in tests. */
export type ActivityCalls = {
  activity(before: string | null, limit: 20 | 50): Promise<ActivityAnswer>
  seen(until: string): Promise<ActivitySeenAnswer>
  flag(picture: number, what: FlagTarget, reason: string): Promise<FlagAnswer>
}

/** A line under a row: what happened to a flag. */
export type RowNotice = { readonly text: string; readonly failed: boolean }

export type ActivityState = {
  readonly status: 'loading' | 'ready' | 'failed'
  readonly rows: readonly ActivityRow[]
  /** The place to ask for the next page from, or null at the end. */
  readonly next: string | null
  /** A next page is on its way. */
  readonly more: boolean
  readonly notices: Readonly<Record<string, RowNotice>>
  /** The newest rows have been marked seen: the count on ≡ can go. */
  readonly markedSeen: boolean
}

/**
 * One look at Activity: the panel's newest 20, or the history page's pages of 50. Once the first rows
 * show, everything up to the newest is marked seen, and markedSeen says so.
 */
export class ActivityList {
  private current: ActivityState = { status: 'loading', rows: [], next: null, more: false, notices: {}, markedSeen: false }
  private readonly listeners = new Set<() => void>()
  /** Counts each load and close, so an answer to an earlier one is dropped (React runs effects twice in development). */
  private run = 0

  private readonly calls: ActivityCalls
  private readonly limit: 20 | 50
  private readonly now: () => number

  constructor(calls: ActivityCalls, limit: 20 | 50, now: () => number = Date.now) {
    this.calls = calls
    this.limit = limit
    this.now = now
  }

  get state(): ActivityState {
    return this.current
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(change: Partial<ActivityState>): void {
    this.current = { ...this.current, ...change }
    for (const listener of this.listeners) listener()
  }

  /** Nothing more is shown: answers to what was asked before are dropped. */
  close(): void {
    this.run += 1
  }

  /** The newest rows; then marks them seen. */
  async load(): Promise<void> {
    const run = ++this.run
    let answer: ActivityAnswer
    try {
      answer = await this.calls.activity(null, this.limit)
    } catch {
      if (run === this.run) this.set({ status: 'failed' })
      return
    }
    if (run !== this.run) return
    const rows = toActivityRows(answer, this.now())
    this.set({ status: 'ready', rows, next: answer.next })
    const newest = rows[0]
    if (newest === undefined) return
    try {
      await this.calls.seen(newest.key)
      if (run === this.run) this.set({ markedSeen: true })
    } catch {
      // The count stays as it was: it's asked for again with the account.
    }
  }

  /** The next page, joined on. One at a time. */
  async loadMore(): Promise<void> {
    const after = this.current.next
    if (after === null || this.current.more || this.current.status !== 'ready') return
    const run = this.run
    this.set({ more: true })
    try {
      const answer = await this.calls.activity(after, this.limit)
      if (run !== this.run) return
      const seen = new Set(this.current.rows.map((row) => row.key))
      const rows = toActivityRows(answer, this.now()).filter((row) => !seen.has(row.key))
      this.set({ rows: [...this.current.rows, ...rows], next: answer.next, more: false })
    } catch {
      this.set({ more: false })
    }
  }

  /**
   * Flags a row: the picture, for an upload; the label on it, for a label's row; the change to its
   * details, for an edit's. Resolves true once it's saved; the row then says Flagged.
   */
  async flag(key: string, reason: string): Promise<boolean> {
    const row = this.current.rows.find((one) => one.key === key)
    if (row === undefined || row.flagged || !row.canFlag) return false
    const checked = reasonToSave(reason)
    if ('problem' in checked) {
      this.notice(key, { text: checked.problem, failed: true })
      return false
    }
    try {
      const what: FlagTarget = row.edit !== null ? { edit: row.edit } : row.label !== null ? { label: row.label } : {}
      await this.calls.flag(row.picture, what, checked.text)
    } catch (error) {
      this.notice(key, { text: inWords(error), failed: true })
      return false
    }
    // The same picture, or the same label on it, may show in more than one row.
    const same = (one: ActivityRow) => one.picture === row.picture && one.label === row.label && one.edit === row.edit
    this.set({ rows: this.current.rows.map((one) => (same(one) ? { ...one, flagged: true } : one)) })
    this.notice(key, { text: 'Flagged. The moderators will look at it.', failed: false })
    return true
  }

  private notice(key: string, notice: RowNotice): void {
    this.set({ notices: { ...this.current.notices, [key]: notice } })
  }
}
