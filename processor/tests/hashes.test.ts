import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { differenceHash, hammingDistance } from '../src/dhash.js'
import { checkFile, hashFile } from '../src/image.js'
import { box1d, jaroszWindow, luminance, pdqHash } from '../src/pdq.js'
import { hueOf, mainColour } from '../src/tone.js'
import { limits, picture } from './pictures.js'

async function hashes(bytes: Buffer) {
  const checked = await checkFile(bytes, limits)
  if (!checked.ok) throw new Error(`refused: ${checked.refused}`)
  return hashFile(bytes, checked)
}

const ones = (hex: string) => hammingDistance(hex, '0'.repeat(hex.length))

describe('PDQ, step by step', () => {
  it('sizes the filter windows as the reference does', () => {
    expect(jaroszWindow(512, 64)).toBe(4)
    expect(jaroszWindow(64, 64)).toBe(1)
    expect(jaroszWindow(1, 64)).toBe(1)
    expect(jaroszWindow(1000, 64)).toBe(8)
  })

  it('box-filters a vector as the reference does, the window shrinking at the ends', () => {
    const input = new Float32Array([1, 2, 3, 4, 5])
    const output = new Float32Array(5)
    box1d(input, output, 0, 5, 1, 3)
    expect([...output]).toEqual([1.5, 2, 3, 4, 4.5])
  })

  it('box-filters every `stride`th value, leaving the others alone', () => {
    const input = new Float32Array([1, 9, 2, 9, 3, 9])
    const output = new Float32Array(6)
    box1d(input, output, 0, 3, 2, 3)
    expect([...output]).toEqual([1.5, 0, 2, 0, 2.5, 0])
  })

  it('weighs red, green and blue as the reference does', () => {
    const luma = luminance(new Uint8Array([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 10, 10]), 4, 1, 3)
    expect(luma[0]).toBeCloseTo(76.245, 3)
    expect(luma[1]).toBeCloseTo(149.685, 3)
    expect(luma[2]).toBeCloseTo(29.07, 3)
    expect(luma[3]).toBeCloseTo(10, 4)
  })

  it('sets exactly half the bits, those above the median, for a detailed picture', async () => {
    const { pdq, pdqQuality } = await hashes(await picture('image/png', 600, 400, 3))
    expect(pdq).toMatch(/^[0-9a-f]{64}$/)
    expect(ones(pdq)).toBe(128)
    expect(pdqQuality).toBeGreaterThanOrEqual(50)
  })

  it('rates a plain picture as too plain to rely on', () => {
    const flat = new Float32Array(100 * 100).fill(128)
    expect(pdqHash(flat, 100, 100).quality).toBe(0)
  })

  it('refuses luminance of the wrong size', () => {
    expect(() => pdqHash(new Float32Array(10), 4, 4)).toThrow()
    expect(() => differenceHash(new Float32Array(10), 4, 4)).toThrow()
  })
})

describe('the two hashes, on real files', () => {
  it('give the same answer every time', async () => {
    const bytes = await picture('image/jpeg', 800, 600, 5)
    expect(await hashes(bytes)).toEqual(await hashes(bytes))
  })

  it('barely change when the picture is resized, recompressed or saved in another format', async () => {
    const original = await picture('image/png', 1600, 1200, 7)
    const base = await hashes(original)
    const copies = [
      await sharp(original).resize(800).jpeg({ quality: 70 }).toBuffer(),
      await sharp(original).resize(400).webp({ quality: 60 }).toBuffer(),
      await sharp(original).jpeg({ quality: 40 }).toBuffer(),
    ]
    for (const copy of copies) {
      const hashed = await hashes(copy)
      // The duplicate check's default distance is 6; PDQ's usual match threshold is 31 of 256.
      expect(hammingDistance(hashed.phash, base.phash)).toBeLessThanOrEqual(6)
      expect(hammingDistance(hashed.pdq, base.pdq)).toBeLessThanOrEqual(31)
    }
  })

  it('differ by about half their bits for different pictures', async () => {
    const seeds = [11, 12, 13, 14]
    const all = await Promise.all(seeds.map(async (seed) => hashes(await picture('image/jpeg', 640, 480, seed))))
    for (let i = 0; i < all.length; i += 1) {
      for (let j = i + 1; j < all.length; j += 1) {
        expect(hammingDistance(all[i]!.phash, all[j]!.phash)).toBeGreaterThan(6)
        expect(hammingDistance(all[i]!.pdq, all[j]!.pdq)).toBeGreaterThan(64)
      }
    }
  })

  it('hash a picture the right way up, whichever way the camera stored it', async () => {
    const upright = await picture('image/jpeg', 600, 400, 21)
    // The same picture stored on its side, with the EXIF tag that says to turn it back.
    const sideways = await sharp(upright).rotate(270).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer()
    const a = await hashes(upright)
    const b = await hashes(sideways)
    expect(hammingDistance(a.phash, b.phash)).toBeLessThanOrEqual(6)
    expect(hammingDistance(a.pdq, b.pdq)).toBeLessThanOrEqual(31)
  })

  it('works on tiny pictures', async () => {
    const tiny = await picture('image/png', 5, 3, 2)
    const { phash, pdq } = await hashes(tiny)
    expect(phash).toMatch(/^[0-9a-f]{16}$/)
    expect(pdq).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('the difference hash', () => {
  it('says, cell by cell, whether each is brighter than the next', () => {
    // Brightness falling from left to right: every cell is brighter than the one to its right.
    const width = 90
    const falling = new Float32Array(width * 80).map((_, i) => 255 - ((i % width) * 255) / width)
    expect(differenceHash(falling, width, 80)).toBe('ffffffffffffffff')
    const rising = new Float32Array(width * 80).map((_, i) => ((i % width) * 255) / width)
    expect(differenceHash(rising, width, 80)).toBe('0000000000000000')
  })

  it('counts differing bits', () => {
    expect(hammingDistance('00', 'ff')).toBe(8)
    expect(hammingDistance('a0', 'a1')).toBe(1)
    expect(() => hammingDistance('0', '00')).toThrow()
  })
})

describe('the main colour', () => {
  const solid = (r: number, g: number, b: number, a = 255) => new Uint8Array(32 * 32 * 4).map((_, i) => [r, g, b, a][i % 4] ?? 0)

  it('is the colour of a plain picture, with its hue', () => {
    expect(mainColour(solid(200, 30, 30))).toEqual({ tone: '#c81e1e', hue: 0 })
    expect(mainColour(solid(30, 200, 30))).toEqual({ tone: '#1ec81e', hue: 120 })
    expect(mainColour(solid(30, 30, 200))).toEqual({ tone: '#1e1ec8', hue: 240 })
    expect(mainColour(solid(90, 90, 90))).toEqual({ tone: '#5a5a5a', hue: 0 })
  })

  it('leaves out mostly transparent pixels, and is mid grey when nothing is visible', () => {
    expect(mainColour(solid(200, 30, 30, 100))).toEqual({ tone: '#808080', hue: 0 })
  })

  it('takes the fullest box of colours, averaged', () => {
    const pixels = solid(250, 250, 250)
    // A third of the picture is red: still less than the white.
    for (let i = 0; i < 300; i += 1) pixels.set([200, 20, 20, 255], i * 4)
    expect(mainColour(pixels).tone).toBe('#fafafa')
    for (let i = 0; i < 700; i += 1) pixels.set([200, 20, 20, 255], i * 4)
    expect(mainColour(pixels).tone).toBe('#c81414')
  })

  it('works out hues as the prototype does', () => {
    expect(hueOf(255, 128, 0)).toBe(30)
    expect(hueOf(255, 0, 255)).toBe(300)
    // 359.8 rounds to 360, which is 0 again.
    expect(hueOf(255, 0, 1)).toBe(0)
  })
})
