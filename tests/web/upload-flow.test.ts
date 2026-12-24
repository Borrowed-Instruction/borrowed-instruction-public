// The upload panel's steps (src/web/screens/upload/upload-flow.ts), with stand-ins for the API: what a
// chosen file may be, the calls in order, what each answer shows, and following a picture once added.
import { describe, expect, it } from 'vitest'
import {
  blockedMessage,
  completeUploadInput,
  duplicateMessage,
  typeRefusedMessage,
  noLabelsMessage,
  tooLargeMessage,
  uploadLabelsMax,
  uploadMaxBytes,
  type CheckUploadAnswer,
  type UploadStatusAnswer,
} from '../../src/shared/uploads'
import { ApiError } from '../../src/web/api'
import {
  addLabel,
  afterComplete,
  blankCaption,
  checkFile,
  completeInput,
  firstLook,
  follow,
  inWords,
  missing,
  pictureId,
  savedLabel,
  sendAndCheck,
  type FileStage,
  type Following,
  type UploadCalls,
} from '../../src/web/screens/upload/upload-flow'

const file = new Blob(['picture'], { type: 'image/jpeg' })

/** Stand-in calls that note each one made, answering as told. */
function calls(answers: { start?: () => unknown; send?: () => unknown; check?: () => unknown } = {}) {
  const made: string[] = []
  const answer = async <T>(name: string, given: (() => unknown) | undefined, fallback: T): Promise<T> => {
    made.push(name)
    if (given === undefined) return fallback
    return (await given()) as T
  }
  const stand: UploadCalls = {
    start: (type, size) =>
      answer(`start ${type} ${size}`, answers.start, {
        id: '42',
        link: 'https://r2.example/tmp/42',
        contentType: type,
        expiresAt: '2026-12-06T12:10:00Z',
        maxBytes: uploadMaxBytes,
      }),
    send: (link) => answer(`send ${link}`, answers.send, undefined),
    check: (id) => answer<CheckUploadAnswer>(`check ${id}`, answers.check, { verdict: 'ok' }),
    complete: (id) => answer(`complete ${id}`, undefined, { state: 'waiting' as const, duplicateOf: null }),
    close: (id) => answer(`close ${id}`, undefined, { closed: true }),
    status: (id) => answer(`status ${id}`, undefined, { state: 'live' as const }),
  }
  return { made, stand }
}

/** Runs the steps for the file, gathering every stage reported and every draft id heard. */
async function run(stand: UploadCalls, signal?: AbortSignal) {
  const stages: FileStage[] = []
  const drafts: Array<string | null> = []
  await sendAndCheck(file, 'image/jpeg', stand, (s) => stages.push(s), (id) => drafts.push(id), signal)
  return { stages, drafts }
}

const fail = (status: number, message: string) => () => {
  throw new ApiError(status, message)
}

describe('firstLook', () => {
  it('declares the type of a file BI takes', () => {
    expect(firstLook({ name: 'a.png', type: 'image/png', size: 10 })).toEqual({ type: 'image/png' })
    expect(firstLook({ name: 'a.webp', type: '', size: 10 })).toEqual({ type: 'image/webp' })
  })

  it('refuses before anything is sent: HEIC, GIF, an empty file, one too large, or not a picture', () => {
    expect(firstLook({ name: 'IMG_1.HEIC', type: '', size: 10 })).toEqual({ problem: typeRefusedMessage })
    expect(firstLook({ name: 'loop.gif', type: 'image/gif', size: 10 })).toEqual({ problem: typeRefusedMessage })
    expect(firstLook({ name: 'a.jpg', type: 'image/jpeg', size: 0 })).toEqual({ problem: 'That file is empty.' })
    expect(firstLook({ name: 'a.jpg', type: 'image/jpeg', size: uploadMaxBytes + 1 })).toEqual({ problem: tooLargeMessage(uploadMaxBytes) })
    expect(firstLook({ name: 'a.jpg', type: 'image/jpeg', size: uploadMaxBytes })).toEqual({ type: 'image/jpeg' })
    expect(firstLook({ name: 'notes.pdf', type: 'application/pdf', size: 10 })).toHaveProperty('problem')
  })
})

describe('inWords', () => {
  it('shows the API\'s own message, or a plain one when BI couldn\'t be reached', () => {
    expect(inWords(new ApiError(409, 'Five unfinished uploads is the limit.'))).toBe('Five unfinished uploads is the limit.')
    expect(inWords(new TypeError('Failed to fetch'))).toBe('BI can\'t be reached right now. Try again in a moment.')
  })
})

describe('sendAndCheck', () => {
  it('starts a draft for the file\'s type and size, sends it to the signed link, then has it checked', async () => {
    const { made, stand } = calls()
    const { stages, drafts } = await run(stand)
    expect(made).toEqual(['start image/jpeg 7', 'send https://r2.example/tmp/42', 'check 42'])
    expect(stages).toEqual([{ stage: 'sending' }, { stage: 'checking' }, { stage: 'ok' }])
    expect(drafts).toEqual(['42'])
  })

  it('asks for another file when the API refuses its size or type', async () => {
    for (const status of [413, 415]) {
      const { made, stand } = calls({ start: fail(status, 'Not that one.') })
      const { stages, drafts } = await run(stand)
      expect(made).toHaveLength(1)
      expect(stages.at(-1)).toEqual({ stage: 'refused', message: 'Not that one.' })
      expect(drafts).toEqual([])
    }
  })

  it('offers to try again when a draft couldn\'t be started', async () => {
    const { stand } = calls({ start: fail(429, 'Too many uploads today.') })
    const { stages } = await run(stand)
    expect(stages.at(-1)).toEqual({ stage: 'failed', message: 'Too many uploads today.', retry: 'send' })
  })

  it('closes the draft when the file couldn\'t be sent, and starts over on a retry', async () => {
    const { made, stand } = calls({ send: fail(403, 'The picture couldn\'t be sent. Try adding it again.') })
    const { stages, drafts } = await run(stand)
    expect(made).toEqual(['start image/jpeg 7', 'send https://r2.example/tmp/42', 'close 42'])
    expect(drafts).toEqual(['42', null])
    expect(stages.at(-1)).toEqual({ stage: 'failed', message: 'The picture couldn\'t be sent. Try adding it again.', retry: 'send' })
  })

  it('keeps the draft when the check couldn\'t be made, so it can be asked again', async () => {
    const { stand } = calls({ check: fail(503, 'It can\'t be checked right now.') })
    const { stages, drafts } = await run(stand)
    expect(drafts).toEqual(['42'])
    expect(stages.at(-1)).toEqual({ stage: 'failed', message: 'It can\'t be checked right now.', retry: 'check' })
  })

  it('lets go of the draft when the check ended it', async () => {
    const { stand } = calls({ check: fail(404, 'Not found.') })
    const { stages, drafts } = await run(stand)
    expect(drafts).toEqual(['42', null])
    expect(stages.at(-1)).toEqual({ stage: 'failed', message: 'Not found.', retry: 'send' })
  })

  it('shows a duplicate, a blocked picture or a refused file, and lets go of the draft', async () => {
    const verdicts: Array<[CheckUploadAnswer, FileStage]> = [
      [{ verdict: 'duplicate', duplicateOf: '3', message: duplicateMessage }, { stage: 'duplicate', duplicateOf: 3, message: duplicateMessage }],
      [{ verdict: 'duplicate', duplicateOf: 'x', message: duplicateMessage }, { stage: 'duplicate', duplicateOf: null, message: duplicateMessage }],
      [{ verdict: 'blocked', message: blockedMessage }, { stage: 'blocked', message: blockedMessage }],
      [{ verdict: 'refused', reason: 'unreadable', message: 'That isn\'t a picture.' }, { stage: 'refused', message: 'That isn\'t a picture.' }],
    ]
    for (const [verdict, shown] of verdicts) {
      const { stand } = calls({ check: () => verdict })
      const { stages, drafts } = await run(stand)
      expect(stages.at(-1)).toEqual(shown)
      expect(drafts).toEqual(['42', null])
    }
  })

  it('ends a draft started after another file was chosen, without touching the panel\'s draft', async () => {
    const controller = new AbortController()
    const { made, stand } = calls({
      start: () => {
        controller.abort()
        return { id: '42', link: 'https://r2.example/tmp/42', contentType: 'image/jpeg', expiresAt: '2026-12-06T12:10:00Z', maxBytes: uploadMaxBytes }
      },
    })
    const { stages, drafts } = await run(stand, controller.signal)
    expect(made).toEqual(['start image/jpeg 7', 'close 42'])
    expect(drafts).toEqual([])
    expect(stages).toEqual([{ stage: 'sending' }])
  })

  it('leaves the panel\'s draft alone when a send stopped for another file fails', async () => {
    const controller = new AbortController()
    const { made, stand } = calls({
      send: () => {
        controller.abort()
        throw new DOMException('The operation was aborted.', 'AbortError')
      },
    })
    const { stages, drafts } = await run(stand, controller.signal)
    expect(made).toEqual(['start image/jpeg 7', 'send https://r2.example/tmp/42', 'close 42'])
    expect(drafts).toEqual(['42'])
    expect(stages).toEqual([{ stage: 'sending' }])
  })

  it('reports nothing more once another file is chosen', async () => {
    const controller = new AbortController()
    const { made, stand } = calls({
      send: () => {
        controller.abort()
      },
    })
    const { stages } = await run(stand, controller.signal)
    expect(made).toEqual(['start image/jpeg 7', 'send https://r2.example/tmp/42'])
    expect(stages).toEqual([{ stage: 'sending' }])
  })
})

describe('checkFile', () => {
  it('asks again about the file already sent', async () => {
    const { made, stand } = calls()
    const stages: FileStage[] = []
    await checkFile('42', stand, (s) => stages.push(s), () => undefined)
    expect(made).toEqual(['check 42'])
    expect(stages).toEqual([{ stage: 'checking' }, { stage: 'ok' }])
  })
})

describe('pictureId', () => {
  it('reads only a whole-number id', () => {
    expect(pictureId('3')).toBe(3)
    for (const id of [null, '', '0', '-1', '1.5', '03', 'x', '99999999999999999']) expect(pictureId(id), String(id)).toBeNull()
  })
})

describe('completeInput', () => {
  it('sends each field given, or null and marked unknown, and no link when none is typed', () => {
    const caption = { ...blankCaption, title: '  Rusty gate ', creator: '  ', year: '1971', location: 'Unknown', link: ' ' }
    expect(completeInput(caption, ['rust', 'gate'])).toEqual({
      title: 'Rusty gate',
      creator: null,
      year: '1971',
      location: null,
      unknown: ['creator', 'location'],
      link: null,
      labels: ['rust', 'gate'],
    })
    expect(completeInput({ ...caption, link: ' https://example.com/a ' }, []).link).toBe('https://example.com/a')
  })

  it('sends a caption left blank as unknown throughout', () => {
    const sent = completeInput(blankCaption, ['red'])
    expect(completeUploadInput.safeParse(sent).success).toBe(true)
    expect(sent).toMatchObject({
      title: null,
      creator: null,
      year: null,
      location: null,
      unknown: ['title', 'creator', 'year', 'location'],
    })
  })
})

describe('missing', () => {
  it('names what still stops the picture being added', () => {
    expect(missing({ stage: 'none' }, blankCaption, ['red'])).toBe('Choose a picture.')
    expect(missing({ stage: 'duplicate', duplicateOf: 3, message: duplicateMessage }, blankCaption, ['red'])).toBe('Choose a picture.')
    expect(missing({ stage: 'ok' }, blankCaption, [])).toBe(noLabelsMessage)
    expect(missing({ stage: 'checking' }, blankCaption, ['red'])).toBe('Wait for the picture to be checked.')
    expect(missing({ stage: 'sending' }, blankCaption, ['red'])).toBe('Wait for the picture to be checked.')
    expect(missing({ stage: 'failed', message: 'x', retry: 'check' }, blankCaption, ['red'])).toBe('Try the picture again, or choose another.')
  })

  it('holds it back for a year that isn\'t one', () => {
    for (const year of ['asdfgh', '19', '9999']) expect(missing({ stage: 'ok' }, { ...blankCaption, year }, ['red']), year).toBe('Check the year.')
    for (const year of ['', 'Unknown', 'circa 1920']) expect(missing({ stage: 'ok' }, { ...blankCaption, year }, ['red']), year).toBeNull()
  })

  it('holds it back for a link that isn\'t a web address, or a text that\'s too long', () => {
    expect(missing({ stage: 'ok' }, { ...blankCaption, link: 'my photos' }, ['red'])).toBe('Check the link.')
    expect(missing({ stage: 'ok' }, { ...blankCaption, title: 'x'.repeat(301) }, ['red'])).toBe('Check the title.')
    expect(missing({ stage: 'ok' }, { ...blankCaption, link: 'example.com' }, ['red'])).toBeNull()
  })

  it('lets it be added once the file is checked and a label given, whatever the caption says', () => {
    expect(missing({ stage: 'ok' }, blankCaption, ['red'])).toBeNull()
  })
})

describe('addLabel', () => {
  it('adds a label as typed, and nothing for nothing typed', () => {
    expect(addLabel(['red'], '  Rusty gate ')).toEqual({ labels: ['red', 'Rusty gate'] })
    expect(addLabel(['red'], '   ')).toBeNull()
  })

  it('refuses one too many, one already given, and one that can\'t be saved', () => {
    const full = Array.from({ length: uploadLabelsMax }, (_, i) => `label${i}`)
    expect(addLabel(full, 'more')).toEqual({ problem: `${uploadLabelsMax} is the limit.` })
    expect(addLabel(['red'], 'RED')).toEqual({ problem: 'That label is already given.' })
    expect(addLabel([], 'a\u0007b')).toHaveProperty('problem')
  })

  it('shows a label as it will be saved', () => {
    expect(savedLabel('  RED ')).toBe('red')
  })
})

describe('afterComplete', () => {
  it('follows a picture still being made, and shows the rest at once', () => {
    expect(afterComplete('42', { state: 'waiting', duplicateOf: null })).toEqual({ state: 'adding', id: '42' })
    expect(afterComplete('42', { state: 'live', duplicateOf: null })).toEqual({ state: 'live', id: 42 })
    expect(afterComplete('42', { state: 'duplicate', duplicateOf: '3' })).toEqual({ state: 'duplicate', id: 3, message: duplicateMessage })
    expect(afterComplete('42', { state: 'blocked', duplicateOf: null })).toEqual({ state: 'blocked', message: blockedMessage })
  })
})

describe('follow', () => {
  /** A clock that moves on by each wait, and status answers in turn (the last one repeated). */
  function clocked(answers: Array<UploadStatusAnswer['state'] | Error>) {
    let time = 0
    const asked: string[] = []
    const reported: Following[] = []
    const status = async (id: string): Promise<UploadStatusAnswer> => {
      asked.push(id)
      const next = answers.length > 1 ? answers.shift() : answers[0]
      if (next instanceof Error) throw next
      return { state: next ?? 'waiting' }
    }
    const wait = async (ms: number) => {
      time += ms
    }
    return { asked, reported, status, wait, now: () => time, report: (f: Following) => reported.push(f) }
  }

  it('asks every 2 seconds until the picture is live', async () => {
    const c = clocked(['waiting', 'waiting', 'live'])
    await follow('42', c.status, c.report, { wait: c.wait, now: c.now })
    expect(c.asked).toEqual(['42', '42', '42'])
    expect(c.now()).toBe(6_000)
    expect(c.reported).toEqual([{ state: 'live', id: 42 }])
  })

  it('says when the picture couldn\'t be added', async () => {
    const c = clocked(['waiting', 'gone'])
    await follow('42', c.status, c.report, { wait: c.wait, now: c.now })
    expect(c.reported).toEqual([{ state: 'gone' }])
  })

  it('asks again after a failed ask', async () => {
    const c = clocked([new Error('offline'), 'live'])
    await follow('42', c.status, c.report, { wait: c.wait, now: c.now })
    expect(c.asked).toHaveLength(2)
    expect(c.reported).toEqual([{ state: 'live', id: 42 }])
  })

  it('stops after 2 minutes and says it\'s taking longer', async () => {
    const c = clocked(['waiting'])
    await follow('42', c.status, c.report, { wait: c.wait, now: c.now })
    expect(c.asked).toHaveLength(60)
    expect(c.reported).toEqual([{ state: 'slow' }])
  })

  it('reports nothing once stopped', async () => {
    const controller = new AbortController()
    const c = clocked(['waiting'])
    const status = async (id: string) => {
      controller.abort()
      return c.status(id)
    }
    await follow('42', status, c.report, { signal: controller.signal, wait: c.wait, now: c.now })
    expect(c.asked).toHaveLength(1)
    expect(c.reported).toEqual([])
  })
})
