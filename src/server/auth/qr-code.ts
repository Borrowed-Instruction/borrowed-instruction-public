// The QR code Supabase Auth makes when someone adds an authenticator app. Auth answers it as an SVG
// of about 460 KB, one <rect> for each square. BI never passes markup on, so this reads the squares
// with a real parser (parse5) and answers only which ones are black, for the page to draw itself.
import { parseFragment } from 'parse5'

/** The smallest and largest QR codes there are, in squares a side, without the white border. */
const sides = { fewest: 21, most: 177 } as const

type Node = { readonly nodeName?: string; readonly attrs?: readonly { name: string; value: string }[]; readonly childNodes?: readonly Node[] }

/**
 * The code's rows, top to bottom, each a string of 1 (black) and 0 (white). Null if the picture isn't
 * the full grid of squares this expects: then the screen shows only the key to type.
 */
export function qrRows(svg: string): string[] | null {
  const rects: { x: number; y: number; side: number; black: boolean }[] = []
  const waiting: Node[] = [parseFragment(svg) as unknown as Node]
  for (let node = waiting.pop(); node !== undefined; node = waiting.pop()) {
    if (node.nodeName === 'rect') {
      const read = (name: string) => node.attrs?.find((attribute) => attribute.name === name)?.value ?? ''
      const [x, y, width, height] = [Number(read('x')), Number(read('y')), Number(read('width')), Number(read('height'))] as const
      const fill = read('style').split(';')[0]
      if (width !== height || (fill !== 'fill:black' && fill !== 'fill:white')) return null
      rects.push({ x, y, side: width, black: fill === 'fill:black' })
    }
    waiting.push(...(node.childNodes ?? []))
  }

  const side = Math.sqrt(rects.length)
  const square = rects[0]?.side ?? 0
  if (!Number.isInteger(side) || side < sides.fewest || side > sides.most || !(square > 0)) return null
  const left = rects.reduce((least, rect) => Math.min(least, rect.x), Infinity)
  const top = rects.reduce((least, rect) => Math.min(least, rect.y), Infinity)

  const cells = new Array<string | undefined>(rects.length)
  for (const rect of rects) {
    const column = (rect.x - left) / square
    const row = (rect.y - top) / square
    if (rect.side !== square || !Number.isInteger(column) || !Number.isInteger(row) || column >= side || row >= side) return null
    const place = row * side + column
    if (cells[place] !== undefined) return null
    cells[place] = rect.black ? '1' : '0'
  }
  return Array.from({ length: side }, (_, row) => cells.slice(row * side, (row + 1) * side).join(''))
}
