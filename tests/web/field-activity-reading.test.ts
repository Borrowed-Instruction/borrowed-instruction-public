// My field, Activity and Reading Mode in the browser (pull request 22), with stand-ins for the API: the
// answers turned into what the screens draw, Activity's look (marked seen, More, Flag), and Reading
// Mode's draws (Skip keeps one side; a kept picture that can't stay draws both again).
import { describe, expect, it } from 'vitest'
import type { ActivityAnswer, ActivityItem } from '../../src/shared/activity'
import { placeText, readPlace } from '../../src/shared/activity'
import type { LabelInUse, Picture } from '../../src/shared/library'
import type { MyFieldAnswer } from '../../src/shared/my-field'
import type { DrawAnswer, DrawnPicture } from '../../src/shared/reading-mode'
import { ApiError } from '../../src/web/api'
import { changedAgo, toActivityRows, toDrawn, toMyFieldResult } from '../../src/web/library'
import { ActivityList, type ActivityCalls } from '../../src/web/screens/activity/activity'
import { myFieldMessage } from '../../src/web/screens/my-field/my-field-message'
import { ReadingDraws } from '../../src/web/screens/reading/reading-draws'

const host = 'img-staging.borrowedinstruction.com' as const
const key = 'a'.repeat(32)
const now = Date.parse('2026-12-12T12:00:00.000Z')

const picture = (id: number): Picture => ({ id, ratio: 0.75, tone: null, hue: null, title: null, year: null, file: { key, version: 1 } })
const label = (id: number, text: string): LabelInUse => ({ id, text, initials: null, isSentence: false, images: 3, open: true })
const details = (id: number) => ({ ...picture(id), creator: null, location: null, unknown: [], link: null }) as unknown as DrawnPicture

const item = (n: number, changes: Partial<ActivityItem> = {}): ActivityItem =>
  ({
    place: `${1_765_540_000_000_000 - n}-upload-${n}`,
    kind: 'upload',
    picture: { ...details(n), title: `Picture ${n}` },
    label: null,
    labels: ['room', 'window'],
    edit: null,
    by: 'mei27',
    mine: false,
    at: '2026-12-12T11:58:00.000Z',
    flagged: false,
    ...changes,
  }) as ActivityItem

describe('places in Activity', () => {
  it('read back as written, and refuse anything else', () => {
    const place = { micros: '1765540000000001', kind: 'label' as const, id: 42 }
    expect(readPlace(placeText(place))).toEqual(place)
    for (const bad of ['', 'soon', '1-upload-0', '1-reading-3', '-1-upload-3', '1-upload-3-4', '12345678901234567890-upload-1']) {
      expect(readPlace(bad), bad).toBeNull()
    }
  })
})

describe('My field', () => {
  it('reads each kind of answer', () => {
    const answers: MyFieldAnswer[] = [
      { kind: 'pictures', imageHost: host, labels: [label(4, 'bedroom')], pictures: [picture(3)], next: 3 },
      { kind: 'nothing', term: 'zebra' },
      { kind: 'choose', term: 'tdw', options: [label(5, 'the dog waits'), label(6, 'two dark windows')] },
    ]
    const [images, nothing, choose] = answers.map(toMyFieldResult)
    expect(images).toMatchObject({ kind: 'images', labels: ['bedroom'], labelIds: [4], next: 3 })
    expect(images?.kind === 'images' && images.images[0]?.src).toBe(`https://${host}/w1/${key}/640.webp`)
    expect(nothing).toEqual({ kind: 'nothing', term: 'zebra' })
    expect(choose).toEqual({ kind: 'choose', term: 'tdw', options: ['the dog waits', 'two dark windows'] })
  })

  it('says why it shows nothing', () => {
    const empty = (labels: string[]) => ({ kind: 'images' as const, labels, labelIds: [], images: [], next: null })
    expect(myFieldMessage(empty([]), false)).toBe('Nothing saved yet. Open a picture and press Save to keep it here.')
    expect(myFieldMessage(empty(['red']), true)).toBe('Nothing in your field carries “red”.')
    expect(myFieldMessage(empty(['red', 'sport', 'sea']), true)).toBe('Nothing in your field carries “red”, “sport” and “sea” at once.')
    expect(myFieldMessage({ kind: 'nothing', term: 'zebra' }, true)).toBe('Nothing in your field carries “zebra”.')
  })
})

describe('Activity rows', () => {
  it('say what changed, by whom and when, with the picture\'s small size', () => {
    const answer: ActivityAnswer = {
      imageHost: host,
      items: [item(1, { kind: 'label', label: { id: 9, text: 'window' }, place: '1765540000000000-label-77' }), item(2)],
      next: null,
    }
    const [labelRow, uploadRow] = toActivityRows(answer, now)
    expect(labelRow).toMatchObject({ key: '1765540000000000-label-77', kind: 'label', picture: 1, label: 9, detail: ['Label: window'], by: 'mei27', when: '2 minutes ago' })
    expect(uploadRow).toMatchObject({ kind: 'upload', picture: 2, label: null, detail: ['Labels: room · window'] })
    expect(uploadRow?.src).toBe(`https://${host}/w1/${key}/320.webp`)
  })

  it('show each detail before and after, with no Flag on your own change and no name for a gone account', () => {
    const edit = (id: number, changes: Partial<ActivityItem>) =>
      item(id, {
        kind: 'edit',
        place: `1765540000000000-edit-${id}`,
        labels: [],
        edit: {
          id,
          changes: [
            { field: 'year', from: '1987', to: '1988' },
            { field: 'title', from: null, to: 'A room' },
            { field: 'link', from: 'https://example.com/', to: null },
          ],
        },
        ...changes,
      })
    const [theirs, mine, gone] = toActivityRows({ imageHost: host, items: [edit(1, {}), edit(2, { mine: true }), edit(3, { by: '' })], next: null }, now)
    expect(theirs).toMatchObject({
      kind: 'edit',
      edit: 1,
      label: null,
      canFlag: true,
      by: 'mei27',
      detail: ['Year: 1987 → 1988', 'Title: Unknown → A room', 'Link: https://example.com/ → none'],
    })
    expect(mine?.canFlag).toBe(false)
    expect(gone).toMatchObject({ by: '', canFlag: true })
  })

  it('say when as people say it', () => {
    expect(changedAgo('2026-12-12T11:59:40.000Z', now)).toBe('just now')
    expect(changedAgo('2026-12-12T09:00:00.000Z', now)).toBe('3 hours ago')
    expect(changedAgo('not a date', now)).toBe('')
  })
})

/** Stand-in calls for Activity: each answers as told, and notes what was called. */
function activityCalls(pages: ActivityAnswer[], changes: Partial<ActivityCalls> = {}) {
  const made: string[] = []
  const calls: ActivityCalls = {
    activity: async (before, limit) => {
      made.push(`activity ${before} ${limit}`)
      return pages.shift() ?? { imageHost: host, items: [], next: null }
    },
    seen: async (until) => {
      made.push(`seen ${until}`)
      return { seen: true }
    },
    flag: async (picture, what, reason) => {
      made.push(`flag ${picture} ${JSON.stringify(what)} ${reason}`)
      return { flagged: true }
    },
    ...changes,
  }
  return { calls, made }
}

describe('a look at Activity', () => {
  it('loads the newest rows, then marks them seen up to the newest', async () => {
    const { calls, made } = activityCalls([{ imageHost: host, items: [item(1), item(2)], next: null }])
    const list = new ActivityList(calls, 20, () => now)
    await list.load()
    expect(list.state.status).toBe('ready')
    expect(list.state.rows).toHaveLength(2)
    expect(list.state.markedSeen).toBe(true)
    expect(made).toEqual(['activity null 20', `seen ${item(1).place}`])
  })

  it('marks nothing seen when there\'s nothing, or when it couldn\'t be marked', async () => {
    const empty = activityCalls([{ imageHost: host, items: [], next: null }])
    const list = new ActivityList(empty.calls, 20, () => now)
    await list.load()
    expect(list.state.markedSeen).toBe(false)
    expect(empty.made).toEqual(['activity null 20'])

    const refused = activityCalls([{ imageHost: host, items: [item(1)], next: null }], {
      seen: async () => {
        throw new ApiError(429, 'That\'s enough for now.')
      },
    })
    const other = new ActivityList(refused.calls, 20, () => now)
    await other.load()
    expect(other.state.status).toBe('ready')
    expect(other.state.markedSeen).toBe(false)
  })

  it('joins later pages on, once each, without repeats', async () => {
    const { calls, made } = activityCalls([
      { imageHost: host, items: [item(1), item(2)], next: item(2).place },
      { imageHost: host, items: [item(2), item(3)], next: null },
    ])
    const list = new ActivityList(calls, 50, () => now)
    await list.load()
    await Promise.all([list.loadMore(), list.loadMore()])
    expect(list.state.rows.map((row) => row.picture)).toEqual([1, 2, 3])
    expect(list.state.next).toBeNull()
    expect(made.filter((call) => call.startsWith('activity'))).toEqual(['activity null 50', `activity ${item(2).place} 50`])
  })

  it('drops an answer that arrives after it closed', async () => {
    let answer: (value: ActivityAnswer) => void = () => undefined
    const { calls } = activityCalls([], { activity: () => new Promise((resolve) => (answer = resolve)) })
    const list = new ActivityList(calls, 20, () => now)
    const loading = list.load()
    list.close()
    answer({ imageHost: host, items: [item(1)], next: null })
    await loading
    expect(list.state.status).toBe('loading')
  })

  it('flags the picture for an upload\'s row and the label for a label\'s, and says so', async () => {
    const labelled = item(1, { kind: 'label', label: { id: 9, text: 'window' }, place: '1765540000000000-label-77' })
    const { calls, made } = activityCalls([{ imageHost: host, items: [labelled, item(2), item(2, { place: '1765530000000000-upload-2' })], next: null }])
    const list = new ActivityList(calls, 20, () => now)
    await list.load()
    expect(await list.flag(labelled.place, 'Wrong label.')).toBe(true)
    expect(await list.flag(item(2).place, 'Not right.')).toBe(true)
    expect(made).toContain('flag 1 {"label":9} Wrong label.')
    expect(made).toContain('flag 2 {} Not right.')
    // The same picture in another row says Flagged too, and isn't flagged again.
    expect(list.state.rows.map((row) => row.flagged)).toEqual([true, true, true])
    expect(await list.flag('1765530000000000-upload-2', 'Again.')).toBe(false)
    expect(list.state.notices[item(2).place]).toEqual({ text: 'Flagged. The moderators will look at it.', failed: false })
  })

  it('flags a change to the details by its own id, apart from the picture\'s other rows', async () => {
    const change = (id: number, extra: Partial<ActivityItem> = {}) =>
      item(1, { kind: 'edit', place: `1765540000000000-edit-${id}`, edit: { id, changes: [] }, ...extra })
    const { calls, made } = activityCalls([{ imageHost: host, items: [change(5), change(6, { mine: true }), item(1)], next: null }])
    const list = new ActivityList(calls, 20, () => now)
    await list.load()
    expect(await list.flag('1765540000000000-edit-6', 'Mine.')).toBe(false)
    expect(await list.flag('1765540000000000-edit-5', 'Wrong year.')).toBe(true)
    expect(made).toContain('flag 1 {"edit":5} Wrong year.')
    expect(list.state.rows.map((row) => row.flagged)).toEqual([true, false, false])
  })

  it('says why a flag wasn\'t saved', async () => {
    const { calls } = activityCalls([{ imageHost: host, items: [item(1)], next: null }], {
      flag: async () => {
        throw new ApiError(429, 'That\'s as many flags as you can make for now. Try again in 20 minutes.')
      },
    })
    const list = new ActivityList(calls, 20, () => now)
    await list.load()
    expect(await list.flag(item(1).place, '   ')).toBe(false)
    expect(list.state.notices[item(1).place]?.failed).toBe(true)
    expect(await list.flag(item(1).place, 'Not right.')).toBe(false)
    expect(list.state.notices[item(1).place]).toEqual({ text: 'That\'s as many flags as you can make for now. Try again in 20 minutes.', failed: true })
    expect(list.state.rows[0]?.flagged).toBe(false)
  })
})

const pair = (a: number, b: number, fromLibrary = false): DrawAnswer => ({
  imageHost: host,
  pictures: [
    { ...details(a), labels: [label(1, 'room')] },
    { ...details(b), labels: [] },
  ],
  fromLibrary,
})

describe('Reading Mode draws', () => {
  it('turn a draw into two pictures, each with its labels and an opened picture\'s answer for Write', () => {
    const [left, right] = toDrawn(pair(3, 8))
    expect(left?.image).toMatchObject({ id: 3, labels: ['room'] })
    expect(right?.image.labels).toEqual([])
    expect(left?.cached).toMatchObject({ imageHost: host, picture: { id: 3 }, labels: [label(1, 'room')], readings: [] })
  })

  it('draw two from the field\'s labels, and say when they came from the library', async () => {
    const made: string[] = []
    const draws = new ReadingDraws(
      {
        draw: async (labels, keep) => {
          made.push(`draw ${labels.join(',')} ${keep}`)
          return pair(3, 8, true)
        },
      },
      [4, 5],
    )
    await draws.start()
    expect(draws.state).toMatchObject({ status: 'ready', fromLibrary: true, busy: false, problem: null })
    expect(draws.state.pictures.map((p) => p.image.id)).toEqual([3, 8])
    expect(made).toEqual(['draw 4,5 null'])
  })

  it('say when the library has too few pictures for two', async () => {
    const draws = new ReadingDraws({ draw: async () => ({ imageHost: host, pictures: [], fromLibrary: false }) }, [])
    await draws.start()
    expect(draws.state.status).toBe('empty')
  })

  it('keep the other side on Skip, and swap only the side skipped', async () => {
    const made: string[] = []
    const answers = [pair(3, 8), pair(8, 11), pair(11, 20)]
    const draws = new ReadingDraws(
      {
        draw: async (_labels, keep) => {
          made.push(`keep ${keep}`)
          return answers.shift()!
        },
      },
      [],
    )
    await draws.start()
    await draws.skip(0)
    expect(draws.state.pictures.map((p) => p.image.id)).toEqual([11, 8])
    await draws.skip(1)
    expect(draws.state.pictures.map((p) => p.image.id)).toEqual([11, 20])
    expect(made).toEqual(['keep null', 'keep 8', 'keep 11'])
  })

  it('draw both again when the kept picture can\'t stay, and say why a draw failed', async () => {
    const answers: Array<() => DrawAnswer> = [
      () => pair(3, 8),
      () => {
        throw new ApiError(409, 'That picture can\'t stay. Draw again.')
      },
      () => pair(30, 31),
      () => {
        throw new ApiError(429, 'That\'s as many draws as you can make for now. Try again in 1 minute.')
      },
    ]
    const draws = new ReadingDraws({ draw: async () => answers.shift()!() }, [])
    await draws.start()
    await draws.skip(1)
    expect(draws.state.pictures.map((p) => p.image.id)).toEqual([30, 31])
    await draws.skip(0)
    expect(draws.state.pictures.map((p) => p.image.id)).toEqual([30, 31])
    expect(draws.state.problem).toBe('That\'s as many draws as you can make for now. Try again in 1 minute.')
    expect(draws.state.busy).toBe(false)
  })

  it('wait for one draw before the next, and drop answers after closing', async () => {
    let answer: (value: DrawAnswer) => void = () => undefined
    let asked = 0
    const draws = new ReadingDraws(
      {
        draw: () => {
          asked += 1
          return new Promise((resolve) => (answer = resolve))
        },
      },
      [],
    )
    const starting = draws.start()
    await draws.skip(0)
    expect(asked).toBe(1)
    draws.close()
    answer(pair(3, 8))
    await starting
    expect(draws.state.status).toBe('loading')
  })
})
