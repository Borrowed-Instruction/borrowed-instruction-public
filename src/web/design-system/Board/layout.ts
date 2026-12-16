// Column-packing layout for a field, ported from the prototype (design/prototype/.../layout.js).
// The Rearrange modes decide the order; the seed decides the sizes and the shuffle.

import type { RearrangeMode } from '../RearrangeControl/RearrangeControl'

/* Matches --bi-grid-gutter. */
const GUTTER = 30
const LADDERS = { wide: [16, 12, 9, 6, 4], mid: [12, 9, 7, 5, 4], narrow: [8, 6, 4, 3] }

/** `tone` is the picture's main colour, worked out when it was processed (#rrggbb, or '' if unknown). `srcSet`, when given, lists its sizes. */
export type LayoutImage = { id: number; src: string; srcSet?: string; ratio: number; tone: string; title: string; date: string }
export type Piece<T extends LayoutImage> = T & { x: number; y: number; w: number; h: number }

function seededRandom(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** The zoom steps, in columns, for a field this wide. */
export function ladderFor(width: number) {
  return width < 700 ? LADDERS.narrow : width < 1100 ? LADDERS.mid : LADDERS.wide
}

/* A filled-in date as a sortable number: the first 4-digit year, then month and day if given. Unknown sorts last. */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
function dateKey(raw: string) {
  const s = raw.toLowerCase()
  const y = s.match(/\b(\d{4})s?\b/)
  if (!y) return null
  let m = 0
  let d = 0
  const num = s.match(/\d{4}[-/.](\d{1,2})(?:[-/.](\d{1,2}))?/)
  if (num) {
    m = +num[1]
    d = +(num[2] || 0)
  } else {
    const mi = MONTHS.findIndex((k) => s.includes(k))
    if (mi >= 0) m = mi + 1
    const dd = s.match(/\b(\d{1,2})\b/)
    if (dd && m) d = +dd[1]
  }
  return +y[1] * 10000 + m * 100 + d
}

/* A colour as [bucket, lightness]. Buckets: 0 white · 1 red · 2 orange · 3 yellow · 4 green · 5 blue · 6 indigo · 7 purple · 8 black. */
function colourKey(hex: string | undefined): [number, number] {
  const h = (hex ?? '').replace('#', '')
  if (h.length < 6) return [9, 0]
  const r = parseInt(h.slice(0, 2), 16) / 255
  const g = parseInt(h.slice(2, 4), 16) / 255
  const b = parseInt(h.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  let hue = 0
  let s = 0
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1))
    hue = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
    hue = (hue * 60 + 360) % 360
  }
  if (l > 0.9 || (s < 0.15 && l >= 0.5)) return [0, l]
  if (l < 0.12 || s < 0.15) return [8, l]
  const bucket = hue < 15 || hue >= 340 ? 1 : hue < 45 ? 2 : hue < 70 ? 3 : hue < 165 ? 4 : hue < 225 ? 5 : hue < 260 ? 6 : 7
  return [bucket, l]
}

function orderBy(list: LayoutImage[], mode: RearrangeMode, rand: () => number) {
  const idx = list.map((_, i) => i)
  if (mode === 'name') return idx.sort((a, b) => list[a].title.localeCompare(list[b].title) || a - b)
  if (mode === 'time')
    return idx.sort((a, b) => {
      const x = dateKey(list[a].date)
      const y = dateKey(list[b].date)
      if (x === null && y === null) return a - b
      if (x === null) return 1
      if (y === null) return -1
      return x - y || a - b
    })
  if (mode === 'colour')
    return idx.sort((a, b) => {
      const x = colourKey(list[a].tone)
      const y = colourKey(list[b].tone)
      return x[0] - y[0] || y[1] - x[1] || a - b
    })
  return idx.sort(() => rand() - 0.5)
}

/** Places every picture (by colour, it reads each picture's tone): each gets a random span of 1–4 twelfths of the field, then drops into the columns.
    Random fills the lowest gap; the sorted modes read left to right, then wrap, so the field stays staggered. */
export function layoutField<T extends LayoutImage>(
  list: T[],
  { width, cols, seed, mode }: { width: number; cols: number; seed: number; mode: RearrangeMode },
) {
  const rand = seededRandom(seed)
  const colW = (width - (cols - 1) * GUTTER) / cols
  const heights = new Array<number>(cols).fill(0)
  const order = orderBy(list, mode, rand)
  const fractions = [1 / 12, 2 / 12, 3 / 12, 4 / 12]
  const pieces = list.map((i) => ({ ...i, x: 0, y: 0, w: 0, h: 0, span: 1 }))

  order.forEach((i) => {
    const piece = pieces[i]
    const roll = rand()
    const frac = roll < 0.14 ? fractions[3] : roll < 0.46 ? fractions[2] : roll < 0.86 ? fractions[1] : fractions[0]
    piece.span = Math.max(1, Math.min(cols, Math.round(frac * cols)))
    piece.w = Math.round(piece.span * colW + (piece.span - 1) * GUTTER)
    piece.h = Math.round(piece.w * piece.ratio)
  })

  let cursor = 0
  order.forEach((i) => {
    const piece = pieces[i]
    let bestX = 0
    let bestY = Infinity
    if (mode === 'random') {
      for (let x = 0; x <= cols - piece.span; x++) {
        let y = 0
        for (let c = x; c < x + piece.span; c++) y = Math.max(y, heights[c])
        const jitter = rand() < 0.4
        if (y < bestY - 1 || (Math.abs(y - bestY) <= 1 && jitter)) {
          bestY = y
          bestX = x
        }
      }
    } else {
      if (cursor + piece.span > cols) cursor = 0
      bestX = cursor
      bestY = 0
      for (let c = bestX; c < bestX + piece.span; c++) bestY = Math.max(bestY, heights[c])
      cursor += piece.span
    }
    piece.x = Math.round(bestX * (colW + GUTTER))
    piece.y = bestY
    const bottom = bestY + piece.h + GUTTER + Math.round(rand() * 22)
    for (let c = bestX; c < bestX + piece.span; c++) heights[c] = bottom
  })

  return { pieces: pieces as Piece<T>[], height: Math.max(...heights, 300) }
}
