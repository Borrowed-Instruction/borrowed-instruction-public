// The picture game's rules (Justin's homepage, pull request 27), apart from React so they can be tested.
// `random` answers from 0 up to 1, as Math.random does.

export type GamePicture = {
  id: number
  src: string
  /** Height divided by width. */
  ratio: number
  /** Its main colour, shown while it loads; '' if unknown. */
  tone: string
  title: string
  labels: string[]
}
export type GameLabel = { label: string; count: number; waiting: boolean }
export type Point = { x: number; y: number }
export type Size = { w: number; h: number }
export type Rect = Point & Size

/** Pictures dealt, and boxes in the row. */
export const gameSize = 10
/** Pictures dealt that share a label, so there's usually an answer to find. */
const sharing = 5
/** The fewest pictures an open label needs to be the one they share. */
const sharingFewest = 3

function shuffled<T>(list: readonly T[], random: () => number): T[] {
  const out = [...list]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

/** The pictures to play with: up to five sharing one open label, the rest at random, in no order. */
export function deal(pictures: readonly GamePicture[], labels: readonly GameLabel[], random: () => number): GamePicture[] {
  const pool = pictures.filter((p) => p.src !== '')
  const carrying = (label: string) => pool.filter((p) => p.labels.includes(label))
  const shareable = labels.filter((l) => !l.waiting && carrying(l.label).length >= sharingFewest)
  const chosen = shareable[Math.floor(random() * shareable.length)]
  const together = chosen === undefined ? [] : shuffled(carrying(chosen.label), random).slice(0, sharing)
  const rest = shuffled(
    pool.filter((p) => !together.includes(p)),
    random,
  )
  return shuffled([...together, ...rest.slice(0, gameSize - together.length)], random)
}

/** A floating picture's size: the same area for every shape, growing with the window. */
export function pieceSize(roomWidth: number, ratio: number): Size {
  const side = Math.max(54, Math.min(96, roomWidth * 0.045))
  const stretch = Math.sqrt(ratio > 0 ? ratio : 1)
  return { w: side / stretch, h: side * stretch }
}

/** The nearest place to `at` that keeps a picture wholly inside the room. */
export function keepInside(at: Point, size: Size, room: Size): Point {
  return { x: Math.max(0, Math.min(room.w - size.w, at.x)), y: Math.max(0, Math.min(room.h - size.h, at.y)) }
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
const centre = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

const margin = 20
const tries = 60

/** Where the pictures start: spread out, below `top`, and off the places in `clear` while there's room. */
export function scatter(sizes: readonly Size[], room: Size, top: number, clear: readonly Rect[], random: () => number): Point[] {
  const placed: Rect[] = []
  for (const size of sizes) {
    let best: Rect | null = null
    let bestScore = -Infinity
    for (let i = 0; i < tries; i++) {
      const at = keepInside(
        { x: margin + random() * (room.w - size.w - 2 * margin), y: top + random() * (room.h - size.h - top - margin) },
        size,
        room,
      )
      const here = { ...at, ...size }
      const gap = placed.length === 0 ? 0 : Math.min(...placed.map((p) => apart(centre(p), centre(here))))
      // A place that has to stay clear counts only when nothing else was found.
      const score = clear.some((c) => overlaps(c, here)) ? gap - 1e6 : gap
      if (score > bestScore) {
        best = here
        bestScore = score
      }
    }
    placed.push(best!)
  }
  return placed.map(({ x, y }) => ({ x, y }))
}

/** How near a box a picture's middle must be dropped to go in it. */
const reach = 18

/** The box a picture dropped with its middle at `middle` goes in: that one, or the nearest empty one if it's full. Null outside every box. */
export function dropBox(boxes: readonly Rect[], full: readonly boolean[], middle: Point): number | null {
  const over = boxes.findIndex(
    (b) => middle.x >= b.x - reach && middle.x <= b.x + b.w + reach && middle.y >= b.y - reach && middle.y <= b.y + b.h + reach,
  )
  if (over < 0) return null
  if (!full[over]) return over
  let nearest: number | null = null
  boxes.forEach((b, i) => {
    if (!full[i] && (nearest === null || apart(centre(b), middle) < apart(centre(boxes[nearest]), middle))) nearest = i
  })
  return nearest
}

/** The labels every picture shares: open ones first, the most used first, then waiting ones, A→Z. */
export function sharedLabels(pictures: readonly GamePicture[], labels: readonly GameLabel[]): GameLabel[] {
  if (pictures.length === 0) return []
  return labels
    .filter((l) => pictures.every((p) => p.labels.includes(l.label)))
    .sort((a, b) => Number(a.waiting) - Number(b.waiting) || (a.waiting ? 0 : b.count - a.count) || a.label.localeCompare(b.label))
}
