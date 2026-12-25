// A short line about something just done that may be out of sight, such as details saved or a picture
// added: one at a time, for five seconds. Apart from React so it can be tested; Toaster shows it.

export const toastMs = 5000

export type ToastAction = { readonly label: string; readonly run: () => void }
export type ToastMessage = { readonly key: number; readonly text: string; readonly action: ToastAction | null }

/** Why a toast's time has stopped: the pointer or the keyboard is on it, or the tab is hidden. */
export type ToastHold = 'pointer' | 'focus' | 'hidden'

export type ToastTimers = { set(run: () => void, ms: number): unknown; clear(handle: unknown): void; now(): number }

const realTimers: ToastTimers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
}

export class Toasts {
  private current: ToastMessage | null = null
  private readonly listeners = new Set<() => void>()
  private readonly holds = new Set<ToastHold>()
  private timer: unknown = null
  /** How much of its time the line has left, and when the running timer started. */
  private left = 0
  private since = 0
  private key = 0
  private readonly timers: ToastTimers

  constructor(timers: ToastTimers = realTimers) {
    this.timers = timers
  }

  get state(): ToastMessage | null {
    return this.current
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private set(next: ToastMessage | null): void {
    this.current = next
    for (const listener of this.listeners) listener()
  }

  /** Shows a line, in place of any before it. */
  show(text: string, action: ToastAction | null = null): void {
    this.stop()
    this.key += 1
    this.left = toastMs
    this.set({ key: this.key, text, action })
    this.run()
  }

  dismiss(): void {
    this.stop()
    // The line goes from under the pointer, so no "left it" will follow.
    this.holds.delete('pointer')
    this.holds.delete('focus')
    if (this.current !== null) this.set(null)
  }

  /** Stops the time, until every reason for it has gone. */
  hold(why: ToastHold): void {
    this.holds.add(why)
    this.stop()
  }

  release(why: ToastHold): void {
    if (this.holds.delete(why)) this.run()
  }

  private run(): void {
    if (this.current === null || this.holds.size > 0 || this.timer !== null) return
    this.since = this.timers.now()
    this.timer = this.timers.set(() => this.dismiss(), this.left)
  }

  private stop(): void {
    if (this.timer === null) return
    this.timers.clear(this.timer)
    this.timer = null
    this.left = Math.max(0, this.left - (this.timers.now() - this.since))
  }
}

/** The app's one line. */
export const toasts = new Toasts()
