// PDQ, Meta's 256-bit perceptual hash, written from its published algorithm (facebook/ThreatExchange,
// pdq/README and the C++ reference, pdqhashing.cpp), so BI needs no hash package. It's what lists of
// known harmful pictures are shared in, and what blocked_hashes keeps.
//
// The steps: luminance; two passes of box filters (Jarosz) sized so that sampling 64 x 64 points
// doesn't alias; those 64 x 64 samples; the 16 x 16 lowest frequencies of their DCT, without the
// constant one; and one bit for each, set if it's above their median. The reference does its sums in
// 32-bit floats, so this rounds to them too (Math.fround), to agree with it as closely as JavaScript
// can. Agreement with Meta's own examples is checked before any outside hash list is used; until
// then, BI's hashes only have to agree with each other.

const f = Math.fround

/** The weights the reference turns red, green and blue into luminance with. */
const lumaWeights = [f(0.299), f(0.587), f(0.114)] as const

/** Luminance, 0 to 255, from 8-bit RGB (3 channels) or grey (1 channel) pixels. */
export function luminance(pixels: Uint8Array, width: number, height: number, channels: 1 | 3): Float32Array {
  const out = new Float32Array(width * height)
  if (pixels.length !== width * height * channels) throw new Error('The pixels don\'t match the size given.')
  for (let i = 0; i < out.length; i += 1) {
    if (channels === 1) {
      out[i] = pixels[i] ?? 0
    } else {
      const r = pixels[i * 3] ?? 0
      const g = pixels[i * 3 + 1] ?? 0
      const b = pixels[i * 3 + 2] ?? 0
      out[i] = f(f(f(lumaWeights[0] * r) + f(lumaWeights[1] * g)) + f(lumaWeights[2] * b))
    }
  }
  return out
}

/** The reference's window size for filtering a length down to a smaller one. */
export function jaroszWindow(oldLength: number, newLength: number): number {
  return Math.floor((oldLength + 2 * newLength - 1) / (2 * newLength))
}

/**
 * One box filter along a vector (every `stride`th value from `start`): each output is the mean of a
 * window around it, the window shrinking at the ends. The reference's box1DFloat, phase for phase.
 */
export function box1d(input: Float32Array, output: Float32Array, start: number, length: number, stride: number, window: number): void {
  const half = Math.floor((window + 2) / 2)
  const phase1 = half - 1
  const phase2 = window - half + 1
  const phase3 = length - window
  const phase4 = half - 1
  let li = start
  let ri = start
  let oi = start
  let sum = 0
  let count = 0
  for (let i = 0; i < phase1; i += 1) {
    sum = f(sum + (input[ri] ?? 0))
    count += 1
    ri += stride
  }
  for (let i = 0; i < phase2; i += 1) {
    sum = f(sum + (input[ri] ?? 0))
    count += 1
    output[oi] = f(sum / count)
    ri += stride
    oi += stride
  }
  for (let i = 0; i < phase3; i += 1) {
    sum = f(sum + (input[ri] ?? 0))
    sum = f(sum - (input[li] ?? 0))
    output[oi] = f(sum / count)
    li += stride
    ri += stride
    oi += stride
  }
  for (let i = 0; i < phase4; i += 1) {
    sum = f(sum - (input[li] ?? 0))
    count -= 1
    output[oi] = f(sum / count)
    li += stride
    oi += stride
  }
}

/** Two passes of box filters along the rows, then the columns. The result is left in `pixels`. */
function jaroszFilter(pixels: Float32Array, width: number, height: number): void {
  const alongRows = jaroszWindow(width, 64)
  const alongColumns = jaroszWindow(height, 64)
  const scratch = new Float32Array(pixels.length)
  for (let pass = 0; pass < 2; pass += 1) {
    for (let row = 0; row < height; row += 1) box1d(pixels, scratch, row * width, width, 1, alongRows)
    for (let column = 0; column < width; column += 1) box1d(scratch, pixels, column, height, width, alongColumns)
  }
}

/** 64 x 64 samples, at the centre of each cell. */
function decimate(pixels: Float32Array, width: number, height: number): Float32Array {
  const out = new Float32Array(64 * 64)
  for (let i = 0; i < 64; i += 1) {
    const row = Math.floor(((i + 0.5) * height) / 64)
    for (let j = 0; j < 64; j += 1) {
      const column = Math.floor(((j + 0.5) * width) / 64)
      out[i * 64 + j] = pixels[row * width + column] ?? 0
    }
  }
  return out
}

/** The reference's quality metric: how much detail the 64 x 64 samples have, 0 to 100. */
function quality(samples: Float32Array): number {
  let gradients = 0
  const at = (i: number, j: number) => samples[i * 64 + j] ?? 0
  for (let i = 0; i < 63; i += 1) {
    for (let j = 0; j < 64; j += 1) gradients += Math.abs(Math.trunc(f(f(at(i, j) - at(i + 1, j)) * 100) / 255))
  }
  for (let i = 0; i < 64; i += 1) {
    for (let j = 0; j < 63; j += 1) gradients += Math.abs(Math.trunc(f(f(at(i, j) - at(i, j + 1)) * 100) / 255))
  }
  return Math.min(100, Math.trunc(gradients / 90))
}

// The DCT's matrix: 16 rows (frequencies 1 to 16), 64 columns.
const dctMatrix = (() => {
  const matrix = new Float32Array(16 * 64)
  const scale = Math.sqrt(2 / 64)
  for (let i = 0; i < 16; i += 1) {
    for (let j = 0; j < 64; j += 1) matrix[i * 64 + j] = scale * Math.cos((Math.PI / 2 / 64) * (i + 1) * (2 * j + 1))
  }
  return matrix
})()

/** D A Dᵀ: the 16 x 16 lowest frequencies, without the constant one. */
function dct16(samples: Float32Array): Float32Array {
  const d = (i: number, k: number) => dctMatrix[i * 64 + k] ?? 0
  const half = new Float32Array(16 * 64)
  for (let i = 0; i < 16; i += 1) {
    for (let j = 0; j < 64; j += 1) {
      let sum = 0
      for (let k = 0; k < 64; k += 1) sum = f(sum + f(d(i, k) * (samples[k * 64 + j] ?? 0)))
      half[i * 64 + j] = sum
    }
  }
  const out = new Float32Array(16 * 16)
  for (let i = 0; i < 16; i += 1) {
    for (let j = 0; j < 16; j += 1) {
      let sum = 0
      for (let k = 0; k < 64; k += 1) sum = f(sum + f((half[i * 64 + k] ?? 0) * d(j, k)))
      out[i * 16 + j] = sum
    }
  }
  return out
}

export type PdqHash = {
  /** 64 hex digits, in the reference's order: its sixteen 16-bit words, last first. */
  readonly hex: string
  /** 0 to 100. Below 50, PDQ can't tell the picture apart reliably. */
  readonly quality: number
}

/**
 * PDQ's hash of a picture's luminance. The picture should be at most 512 pixels on its longer side,
 * as Meta's own Python hasher makes it first: the hash barely changes, and it's far quicker.
 */
export function pdqHash(luma: Float32Array, width: number, height: number): PdqHash {
  if (width < 1 || height < 1 || luma.length !== width * height) throw new Error('The luminance doesn\'t match the size given.')
  const pixels = new Float32Array(luma)
  jaroszFilter(pixels, width, height)
  const samples = decimate(pixels, width, height)
  const frequencies = dct16(samples)
  // The reference's median (Torben's method) is the 128th smallest of the 256.
  const median = [...frequencies].sort((a, b) => a - b)[127] ?? 0
  const words = new Uint16Array(16)
  for (let k = 0; k < 256; k += 1) {
    if ((frequencies[k] ?? 0) > median) words[k >> 4] = (words[k >> 4] ?? 0) | (1 << (k & 15))
  }
  let hex = ''
  for (let w = 15; w >= 0; w -= 1) hex += (words[w] ?? 0).toString(16).padStart(4, '0')
  return { hex, quality: quality(samples) }
}
