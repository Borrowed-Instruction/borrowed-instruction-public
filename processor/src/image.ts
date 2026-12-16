// Reading, checking and making pictures, with sharp. This is the riskiest code BI runs, so it runs
// here, in a project holding no secrets, and takes every precaution sharp offers:
// - the type comes from the file's first bytes, and sharp must agree with it
// - sharp may read only BI's three formats: every other reader (GIF, AVIF and HEIC, SVG, TIFF, PDF and
//   the rest) is switched off, so a file that fools the first-bytes check still can't reach them
// - the limits on size, pixels and frames are checked from the header before any pixel is decoded,
//   and sharp is told them again
// - sharp's strictest setting for damaged files ('warning'), and no cache shared between requests
// - nothing is kept from the file but its pixels: no metadata, location included, and no colour
//   profile (colours are converted to sRGB first)
import { createHash } from 'node:crypto'
import sharp, { type Metadata, type Sharp, type SharpOptions } from 'sharp'
import type { Facts, ImageType, Limits, Refusal } from './contract.js'
import { differenceHash } from './dhash.js'
import { luminance, pdqHash } from './pdq.js'
import { mainColour } from './tone.js'

/** The readers sharp keeps: one for each of BI's formats, reading from memory. */
export const allowedReaders = [
  'VipsForeignLoadJpegBuffer',
  'VipsForeignLoadPngBuffer',
  'VipsForeignLoadWebpBuffer',
] as const

sharp.cache(false)
sharp.block({ operation: ['VipsForeignLoad'] })
sharp.unblock({ operation: [...allowedReaders] })

/**
 * Whether the block holds. sharp.block quietly does nothing if a later sharp renames the readers, so
 * as the processor starts it checks that an SVG, a TIFF, an AVIF and a GIF are refused. Until this
 * answers true, the processor reads nothing (it answers 503).
 */
export const readersLocked: Promise<boolean> = (async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
  const dot = () => sharp({ create: { width: 8, height: 8, channels: 3, background: '#000000' } })
  const tiff = await dot().tiff().toBuffer()
  const avif = await dot().avif({ effort: 0 }).toBuffer()
  const gif = await dot().gif().toBuffer()
  for (const bytes of [svg, tiff, avif, gif]) {
    const read = await sharp(bytes)
      .metadata()
      .then(() => true)
      .catch(() => false)
    if (read) return false
  }
  return true
})().catch(() => false)

/**
 * The processor's own ceilings. A caller's limits may be lower, never higher. An animation's frames
 * together may have at most `animationPixels` (such as 100 frames of 800 x 600): measured on
 * 2026-11-16, a GIF that size (GIF was taken then) took 8 seconds to make on a fast Mac, and a call
 * must finish well within Vercel's 60 seconds on one slower processor.
 */
export const ceilings = {
  bytes: 50 * 1024 * 1024,
  pixels: 100_000_000,
  frames: 1_000,
  animationPixels: 50_000_000,
} as const

/** How the web sizes and originals are encoded. */
export const encoding = {
  webQuality: 80,
  /** WebP's effort, 0 to 6. Animations take 2: 40% quicker, for files about 5% larger (2026-11-16). */
  webEffort: 4,
  animationWebEffort: 2,
  jpegQuality: 92,
  pngCompression: 6,
  webpQuality: 90,
} as const

/** The largest side the hashes are worked out at, as Meta's own hasher does. */
const hashSide = 512

/** The type a file's first bytes say it is, if it's one BI takes. */
export function sniffType(bytes: Uint8Array): ImageType | null {
  const at = (i: number) => bytes[i] ?? -1
  const text = (from: number, length: number) => String.fromCharCode(...bytes.subarray(from, from + length))
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg'
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, i) => at(i) === value)) return 'image/png'
  if (text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') return 'image/webp'
  // Everything else, GIF, AVIF and HEIC included, is refused.
  return null
}

/** What sharp must say each type is. */
const sharpFormat: Readonly<Record<ImageType, string>> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
}

export type Checked = Facts & {
  /** One frame's pixels, before turning it the right way up. */
  readonly framePixels: number
}

type Refused = { readonly ok: false; readonly refused: Refusal }

/** Checks a file from its first bytes and its header. Decodes no pixels. */
export async function checkFile(bytes: Uint8Array, limits: Limits): Promise<({ ok: true } & Checked) | Refused> {
  if (bytes.length === 0) return { ok: false, refused: 'unreadable' }
  if (bytes.length > limits.bytes) return { ok: false, refused: 'bytes' }
  const type = sniffType(bytes)
  if (type === null) return { ok: false, refused: 'type' }
  let meta: Metadata
  try {
    meta = await sharp(bytes, { failOn: 'warning' }).metadata()
  } catch {
    return { ok: false, refused: 'unreadable' }
  }
  if (meta.format !== sharpFormat[type]) return { ok: false, refused: 'type' }
  const width = meta.width
  const frameHeight = meta.pageHeight ?? meta.height
  if (!(width > 0) || !(frameHeight > 0)) return { ok: false, refused: 'unreadable' }
  // Only WebP can be an animation.
  const frames = type === 'image/webp' ? Math.max(1, meta.pages ?? 1) : 1
  if (frames > limits.frames) return { ok: false, refused: 'frames' }
  const framePixels = width * frameHeight
  if (framePixels > limits.pixels || framePixels * frames > ceilings.animationPixels) return { ok: false, refused: 'pixels' }
  // Orientations 5 to 8 turn the picture a quarter turn.
  const turned = (meta.orientation ?? 1) >= 5
  return {
    ok: true,
    type,
    width: turned ? frameHeight : width,
    height: turned ? width : frameHeight,
    frames,
    bytes: bytes.length,
    framePixels,
  }
}

/** The first frame, the right way up, with only BI's readers and the checked limits. */
function firstFrame(bytes: Uint8Array, checked: Checked): Sharp {
  return sharp(bytes, { failOn: 'warning', autoOrient: true, limitInputPixels: checked.framePixels })
}

/** Every frame, for an animation; otherwise the one. */
function allFrames(bytes: Uint8Array, checked: Checked): Sharp {
  const options: SharpOptions = { failOn: 'warning', autoOrient: true, limitInputPixels: checked.framePixels * checked.frames }
  return sharp(bytes, checked.frames > 1 ? { ...options, animated: true } : options)
}

export type Hashes = { readonly sha256: string; readonly phash: string; readonly pdq: string; readonly pdqQuality: number }

/** The file's SHA-256 and its two picture hashes, from the first frame. Throws if it can't be decoded. */
export async function hashFile(bytes: Uint8Array, checked: Checked): Promise<Hashes> {
  const { data, info } = await firstFrame(bytes, checked)
    .resize(hashSide, hashSide, { fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
  if (info.channels !== 3) throw new Error(`Expected 3 channels for hashing, got ${info.channels}.`)
  const luma = luminance(data, info.width, info.height, 3)
  const pdq = pdqHash(luma, info.width, info.height)
  return {
    sha256: sha256(bytes),
    phash: differenceHash(luma, info.width, info.height),
    pdq: pdq.hex,
    pdqQuality: pdq.quality,
  }
}

export function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export type Made = {
  readonly original: { readonly data: Uint8Array; readonly width: number; readonly height: number; readonly frames: number }
  readonly web: readonly { readonly width: number; readonly madeWidth: number; readonly data: Uint8Array }[]
  readonly tone: string
  readonly hue: number
  readonly ms: Readonly<Record<string, number>>
}

/** The original, re-encoded in its own format, and each web size as WebP. Throws if it can't be decoded. */
export async function makeFiles(bytes: Uint8Array, checked: Checked, widths: readonly number[]): Promise<Made> {
  const ms: Record<string, number> = {}
  const timed = async <T>(step: string, work: () => Promise<T>): Promise<T> => {
    const start = performance.now()
    try {
      return await work()
    } finally {
      ms[step] = Math.round(performance.now() - start)
    }
  }

  const original = await timed('original', () => encodeOriginal(allFrames(bytes, checked).toColourspace('srgb'), checked.type))
  const web: Made['web'][number][] = []
  // Every web size wider than the original is the original's width: it's made once and used for each.
  const madeAt = new Map<number, { data: Uint8Array; width: number }>()
  const effort = checked.frames > 1 ? encoding.animationWebEffort : encoding.webEffort
  for (const width of widths) {
    const target = Math.min(width, checked.width)
    const made =
      madeAt.get(target) ??
      (await timed(`web${width}`, async () => {
        const { data, info } = await allFrames(bytes, checked)
          .resize({ width: target })
          .toColourspace('srgb')
          .webp({ quality: encoding.webQuality, effort })
          .toBuffer({ resolveWithObject: true })
        return { data, width: info.width }
      }))
    madeAt.set(target, made)
    web.push({ width, madeWidth: made.width, data: made.data })
  }
  const colour = await timed('tone', async () => {
    const { data, info } = await firstFrame(bytes, checked)
      .resize(32, 32, { fit: 'fill' })
      .toColourspace('srgb')
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    if (info.channels !== 4) throw new Error(`Expected 4 channels for the main colour, got ${info.channels}.`)
    return mainColour(data)
  })
  return {
    original: {
      data: original.data,
      width: original.info.width,
      height: original.info.pageHeight ?? original.info.height,
      frames: original.info.pages ?? 1,
    },
    web,
    tone: colour.tone,
    hue: colour.hue,
    ms,
  }
}

function encodeOriginal(pipeline: Sharp, type: ImageType) {
  switch (type) {
    case 'image/jpeg':
      return pipeline.jpeg({ quality: encoding.jpegQuality }).toBuffer({ resolveWithObject: true })
    case 'image/png':
      return pipeline.png({ compressionLevel: encoding.pngCompression }).toBuffer({ resolveWithObject: true })
    case 'image/webp':
      return pipeline.webp({ quality: encoding.webpQuality }).toBuffer({ resolveWithObject: true })
  }
}
