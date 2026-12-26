// Justin's homepage (pull request 27): the picture game's rules, the pair behind Home, and Reading Mode
// going on with it.
import { describe, expect, it } from 'vitest'
import type { HomeAnswer } from '../../src/shared/library'
import type { DrawAnswer } from '../../src/shared/reading-mode'
import { ApiError } from '../../src/web/api'
import {
  deal,
  dropBox,
  keepInside,
  pieceSize,
  scatter,
  sharedLabels,
  type GameLabel,
  type GamePicture,
  type Rect,
} from '../../src/web/design-system/PictureGame/game'
import { toDrawn } from '../../src/web/library'
import { homeData } from '../../src/web/screens/home/home-data'
import { randomPair, shownPair } from '../../src/web/screens/home/home-pair'
import { pairIsFresh } from '../../src/web/screens/reading/drawn-pair'
import { ReadingDraws } from '../../src/web/screens/reading/reading-draws'

/** Random numbers that come out the same every run. */
function seeded(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
}

const picture = (id: number, labels: string[] = [], ratio = 1): GamePicture => ({ id, src: `/${id}.webp`, ratio, tone: '', title: `P${id}`, labels })
const label = (text: string, count: number, waiting = false): GameLabel => ({ label: text, count, waiting })
const many = (n: number, labels: (id: number) => string[] = () => []) => Array.from({ length: n }, (_, i) => picture(i + 1, labels(i + 1)))
const ids = (list: readonly { id: number }[]) => list.map((p) => p.id)

describe('the pictures dealt', () => {
  it('are ten different ones, with some that share an open label', () => {
    const pictures = many(30, (id) => (id <= 4 ? ['room'] : id <= 12 ? ['soon'] : ['one-off ' + id]))
    const labels = [label('room', 4), label('soon', 8, true)]
    for (let seed = 1; seed <= 50; seed++) {
      const dealt = deal(pictures, labels, seeded(seed))
      expect(new Set(ids(dealt)).size).toBe(10)
      expect(dealt.filter((p) => p.labels.includes('room')).length).toBe(4)
    }
  })

  it('take at most five on purpose, and fill up when nothing is shared', () => {
    const dealt = deal(many(30, (id) => (id <= 25 ? [] : ['room'])), [label('room', 5)], seeded(3))
    expect(dealt.filter((p) => p.labels.includes('room'))).toHaveLength(5)
    expect(deal(many(30), [], seeded(3))).toHaveLength(10)
  })

  it('are as many as there are, leaving out any without an address', () => {
    expect(ids(deal(many(4), [], seeded(1))).sort()).toEqual([1, 2, 3, 4])
    expect(deal([{ ...picture(1), src: '' }], [], seeded(1))).toEqual([])
    expect(deal([], [label('room', 3)], seeded(1))).toEqual([])
  })
})

describe('the floating pictures', () => {
  it('have the same area whatever their shape, within limits', () => {
    const tall = pieceSize(1440, 2)
    const square = pieceSize(1440, 1)
    expect(tall.h / tall.w).toBeCloseTo(2)
    expect(tall.w * tall.h).toBeCloseTo(square.w * square.h)
    expect(pieceSize(400, 1).w).toBe(54)
    expect(pieceSize(5000, 1).w).toBe(96)
  })

  it('start inside the page, below the masthead, and off the row and the dock', () => {
    for (const room of [
      { w: 1280, h: 800 },
      { w: 1920, h: 1080 },
    ]) {
      const clear: Rect[] = [
        { x: 0, y: 420, w: room.w, h: 110 },
        { x: 0, y: room.h - 90, w: 340, h: 90 },
      ]
      for (let seed = 1; seed <= 30; seed++) {
        const sizes = Array.from({ length: 10 }, (_, i) => pieceSize(room.w, 0.6 + i * 0.1))
        scatter(sizes, room, 110, clear, seeded(seed)).forEach((at, i) => {
          const { w, h } = sizes[i]
          expect(at.x).toBeGreaterThanOrEqual(0)
          expect(at.x + w).toBeLessThanOrEqual(room.w)
          expect(at.y).toBeGreaterThanOrEqual(110)
          expect(at.y + h).toBeLessThanOrEqual(room.h)
          for (const c of clear) expect(at.x < c.x + c.w && c.x < at.x + w && at.y < c.y + c.h && c.y < at.y + h).toBe(false)
        })
      }
    }
  })

  it('still get a place in a window with no clear one, and stay inside when it shrinks', () => {
    expect(scatter([{ w: 60, h: 60 }], { w: 300, h: 200 }, 110, [{ x: 0, y: 0, w: 300, h: 200 }], seeded(1))).toHaveLength(1)
    expect(keepInside({ x: 900, y: -5 }, { w: 60, h: 60 }, { w: 500, h: 400 })).toEqual({ x: 440, y: 0 })
  })
})

describe('a dropped picture', () => {
  const boxes: Rect[] = [0, 1, 2].map((i) => ({ x: i * 90, y: 100, w: 76, h: 76 }))
  it('goes in the box it is over or near, and nowhere otherwise', () => {
    expect(dropBox(boxes, [false, false, false], { x: 128, y: 138 })).toBe(1)
    expect(dropBox(boxes, [false, false, false], { x: 38, y: 90 })).toBe(0)
    expect(dropBox(boxes, [false, false, false], { x: 38, y: 60 })).toBeNull()
  })
  it('goes in the nearest empty box when that one is full, and nowhere when all are', () => {
    expect(dropBox(boxes, [true, false, false], { x: 38, y: 138 })).toBe(1)
    expect(dropBox(boxes, [true, true, false], { x: 38, y: 138 })).toBe(2)
    expect(dropBox(boxes, [true, true, true], { x: 38, y: 138 })).toBeNull()
  })
})

describe('the shared labels', () => {
  const labels = [label('arm', 3), label('body', 9), label('soon', 2, true), label('zoo', 3)]
  it('are those on every picture, the most used first, with waiting ones last', () => {
    const shared = sharedLabels([picture(1, ['zoo', 'soon', 'arm', 'body']), picture(2, ['body', 'arm', 'soon', 'zoo', 'other'])], labels)
    expect(shared.map((l) => l.label)).toEqual(['body', 'arm', 'zoo', 'soon'])
  })
  it('are none with nothing in the boxes, nothing in common, or a label no longer listed', () => {
    expect(sharedLabels([], labels)).toEqual([])
    expect(sharedLabels([picture(1, ['arm']), picture(2, ['zoo'])], labels)).toEqual([])
    expect(sharedLabels([picture(1, ['gone'])], labels)).toEqual([])
  })
})

const host = 'img-staging.borrowedinstruction.com' as const
const file = (id: number) => ({ key: String(id).padStart(32, '0'), version: 1 })
const plain = (id: number) => ({ id, ratio: 1, tone: null, hue: null, title: `P${id}`, year: null, file: file(id) })
const draw = (a: number, b: number): DrawAnswer => ({
  imageHost: host,
  pictures: [a, b].map((id) => ({ ...plain(id), creator: null, location: null, unknown: [], link: null, labels: [] })),
  fromLibrary: false,
})

describe("Home's data", () => {
  it('works from an answer cached before its pictures had labels', () => {
    const answer = { imageHost: host, mostLabeled: [], mostReadings: [], mostPaired: [], mostImages: [], articles: [], pictures: [plain(1)] }
    expect(homeData(answer as unknown as HomeAnswer, { labels: [] }).images).toMatchObject([{ id: 1, labels: [] }])
  })
})

describe('the pair behind Home', () => {
  const images = toDrawn(draw(1, 2)).map((d) => d.image)
  const three = [...images, { ...images[0], id: 3 }]

  it('is two different pictures for a visitor, or none when there are too few', () => {
    for (let seed = 1; seed <= 50; seed++) expect(new Set(ids(randomPair(three, seeded(seed)))).size).toBe(2)
    expect(randomPair(images.slice(0, 1), seeded(1))).toEqual([])
    expect(randomPair(images.map((im) => ({ ...im, src: '' })), seeded(1))).toEqual([])
  })

  it('is the drawn pair for someone signed in, never shown to anyone else, and the random one once the draw has failed', () => {
    const drawn = { pictures: toDrawn(draw(8, 9)), at: 0 }
    const picked = images
    expect(ids(shownPair({ account: 'signedIn', drawn, gaveUp: false, picked }))).toEqual([8, 9])
    expect(ids(shownPair({ account: 'signedOut', drawn, gaveUp: false, picked }))).toEqual([1, 2])
    expect(shownPair({ account: 'loading', drawn: null, gaveUp: false, picked })).toEqual([])
    expect(shownPair({ account: 'signedIn', drawn: null, gaveUp: false, picked })).toEqual([])
    expect(ids(shownPair({ account: 'signedIn', drawn: null, gaveUp: true, picked }))).toEqual([1, 2])
  })

  it('is too old to go on with after 50 minutes', () => {
    const minute = 60_000
    expect(pairIsFresh({ pictures: [], at: 0 }, 49 * minute)).toBe(true)
    expect(pairIsFresh({ pictures: [], at: 0 }, 50 * minute)).toBe(false)
  })
})

describe('Reading Mode opened from Home', () => {
  it('goes on with the pair behind Home without a draw, and Skip keeps the right picture', async () => {
    const asked: Array<number | null> = []
    let now = 100
    const draws = new ReadingDraws(
      {
        draw: async (_labels, keep) => {
          asked.push(keep)
          return draw(8, 11)
        },
      },
      [],
      () => now,
    )
    // React opens it twice in development.
    await draws.open({ pictures: toDrawn(draw(3, 8)), at: 40 })
    draws.close()
    await draws.open({ pictures: toDrawn(draw(3, 8)), at: 40 })
    expect(asked).toEqual([])
    expect(draws.state).toMatchObject({ status: 'ready', at: 40, busy: false })
    now = 200
    await draws.skip(0)
    expect(asked).toEqual([8])
    expect(draws.state.pictures.map((p) => p.image.id)).toEqual([11, 8])
    expect(draws.state.at).toBe(200)
  })

  it('draws two without a pair, and two again when the server refuses the one kept', async () => {
    const answers = [
      () => draw(1, 2),
      () => {
        throw new ApiError(409, 'Draw again.')
      },
      () => draw(5, 6),
    ]
    const draws = new ReadingDraws({ draw: async () => answers.shift()!() }, [])
    await draws.open(null)
    expect(draws.state.pictures.map((p) => p.image.id)).toEqual([1, 2])
    await draws.skip(1)
    expect(draws.state.pictures.map((p) => p.image.id)).toEqual([5, 6])
  })
})
