// A picture's main colour (images.tone) and its hue (images.hue), worked out as Justin's prototype
// does it (design/prototype/project/ui_kits/borrowed-instruction/layout.js, dominantColour): the
// picture at 32 x 32, mostly transparent pixels left out, colours sorted into 512 boxes (3 bits of
// each channel), and the average colour of the fullest box. The hue is the HSL hue of that colour,
// which the prototype sorts by colour with.

export type Tone = { readonly tone: string; readonly hue: number }

/** From 32 x 32 RGBA pixels (any size works). A picture with no visible pixel is mid grey. */
export function mainColour(rgba: Uint8Array): Tone {
  if (rgba.length % 4 !== 0) throw new Error('The pixels aren\'t RGBA.')
  const count = new Uint32Array(512)
  const red = new Float64Array(512)
  const green = new Float64Array(512)
  const blue = new Float64Array(512)
  for (let i = 0; i < rgba.length; i += 4) {
    if ((rgba[i + 3] ?? 0) < 128) continue
    const r = rgba[i] ?? 0
    const g = rgba[i + 1] ?? 0
    const b = rgba[i + 2] ?? 0
    const box = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5)
    count[box] = (count[box] ?? 0) + 1
    red[box] = (red[box] ?? 0) + r
    green[box] = (green[box] ?? 0) + g
    blue[box] = (blue[box] ?? 0) + b
  }
  // The fullest box; on a tie, the lowest-numbered, as the prototype's sort leaves it.
  let best = -1
  for (let box = 0; box < 512; box += 1) {
    if ((count[box] ?? 0) > 0 && (best === -1 || (count[box] ?? 0) > (count[best] ?? 0))) best = box
  }
  if (best === -1) return { tone: '#808080', hue: 0 }
  const n = count[best] ?? 1
  const channels = [red[best] ?? 0, green[best] ?? 0, blue[best] ?? 0].map((sum) => Math.round(sum / n))
  const tone = `#${channels.map((v) => v.toString(16).padStart(2, '0')).join('')}`
  return { tone, hue: hueOf(channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0) }
}

/** The HSL hue, 0 to 359, as the prototype's hexToHsl works it out. Greys are 0. */
export function hueOf(r8: number, g8: number, b8: number): number {
  const r = r8 / 255
  const g = g8 / 255
  const b = b8 / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  if (d === 0) return 0
  const sector = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return Math.round((sector * 60 + 360) % 360) % 360
}
