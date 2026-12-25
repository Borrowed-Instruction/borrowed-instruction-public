// The app's toast: one line at a time, for five seconds, waiting while it's being read or unseen.
import { describe, expect, it } from 'vitest'
import { toastMs, Toasts } from '../../src/web/design-system/Toast/toasts'

/** A clock the tests move by hand. */
function clock() {
  let now = 0
  let waiting: { at: number; run: () => void } | null = null
  return {
    timers: {
      set: (run: () => void, ms: number) => (waiting = { at: now + ms, run }),
      clear: (handle: unknown) => {
        if (waiting === handle) waiting = null
      },
      now: () => now,
    },
    pass(ms: number) {
      now += ms
      if (waiting && waiting.at <= now) {
        const due = waiting
        waiting = null
        due.run()
      }
    },
  }
}

const made = () => {
  const time = clock()
  return { time, toasts: new Toasts(time.timers) }
}

describe('a toast', () => {
  it('shows for five seconds', () => {
    const { toasts, time } = made()
    toasts.show('Details saved.')
    expect(toasts.state).toMatchObject({ text: 'Details saved.', action: null })
    time.pass(toastMs - 1)
    expect(toasts.state).not.toBeNull()
    time.pass(1)
    expect(toasts.state).toBeNull()
  })

  it('gives way to the next, which has its own five seconds', () => {
    const { toasts, time } = made()
    toasts.show('Details saved.')
    time.pass(toastMs - 1)
    toasts.show('Added.')
    time.pass(toastMs - 1)
    expect(toasts.state?.text).toBe('Added.')
    time.pass(1)
    expect(toasts.state).toBeNull()
  })

  it('waits while the pointer is on it, then has what was left', () => {
    const { toasts, time } = made()
    toasts.show('Added.')
    time.pass(2000)
    toasts.hold('pointer')
    time.pass(60_000)
    expect(toasts.state).not.toBeNull()
    toasts.release('pointer')
    time.pass(toastMs - 2001)
    expect(toasts.state).not.toBeNull()
    time.pass(1)
    expect(toasts.state).toBeNull()
  })

  it('doesn\'t start while the tab is hidden', () => {
    const { toasts, time } = made()
    toasts.hold('hidden')
    toasts.show('Details saved.')
    time.pass(60_000)
    expect(toasts.state).not.toBeNull()
    toasts.release('hidden')
    time.pass(toastMs)
    expect(toasts.state).toBeNull()
  })

  it('forgets the pointer once it\'s gone', () => {
    const { toasts, time } = made()
    toasts.show('Added.')
    toasts.hold('pointer')
    toasts.dismiss()
    toasts.show('Details saved.')
    time.pass(toastMs)
    expect(toasts.state).toBeNull()
  })
})
