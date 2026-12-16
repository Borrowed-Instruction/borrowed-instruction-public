// Test pictures, made in memory: photo-like (smooth shapes, edges and a little grain), different for
// each seed and the same every run. No picture files are kept in the repo.
import sharp from 'sharp'
import type { ImageType } from '../src/contract.js'

/** A small, repeatable random number generator. */
function random(seed: number): () => number {
  let state = (seed * 2_654_435_761) >>> 0 || 1
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 4_294_967_296
  }
}

/** RGB pixels, width x height x 3. */
export function photoPixels(width: number, height: number, seed: number): Buffer {
  const next = random(seed)
  const waves = Array.from({ length: 3 }, () => ({ fx: 1 + next() * 6, fy: 1 + next() * 6, phase: next() * 6.28 }))
  const boxes = Array.from({ length: 6 }, () => ({
    x: next(),
    y: next(),
    w: 0.1 + next() * 0.35,
    h: 0.1 + next() * 0.35,
    colour: [next() * 255, next() * 255, next() * 255],
  }))
  const grain = random(seed + 1)
  const pixels = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const u = x / width
      const v = y / height
      const rgb = waves.map(({ fx, fy, phase }) => 128 + 90 * Math.sin(u * fx * 3.14 + phase) * Math.cos(v * fy * 3.14 + phase))
      for (const box of boxes) {
        if (u >= box.x && u < box.x + box.w && v >= box.y && v < box.y + box.h) {
          for (let c = 0; c < 3; c += 1) rgb[c] = ((rgb[c] ?? 0) + (box.colour[c] ?? 0) * 2) / 3
        }
      }
      for (let c = 0; c < 3; c += 1) {
        pixels[(y * width + x) * 3 + c] = Math.max(0, Math.min(255, Math.round((rgb[c] ?? 0) + (grain() - 0.5) * 12)))
      }
    }
  }
  return pixels
}

/** A picture, encoded as the given type. */
export async function picture(type: ImageType, width: number, height: number, seed = 1): Promise<Buffer> {
  const image = sharp(photoPixels(width, height, seed), { raw: { width, height, channels: 3 } })
  switch (type) {
    case 'image/jpeg':
      return image.jpeg({ quality: 90 }).toBuffer()
    case 'image/png':
      return image.png().toBuffer()
    case 'image/webp':
      return image.webp({ quality: 85 }).toBuffer()
  }
}

/** An animation of `frames` frames, as WebP, the one kind BI takes (GIF isn't, for now: Sahor, 2026-12-13). */
export async function animation(width: number, height: number, frames: number, seed = 1): Promise<Buffer> {
  return stacked(width, height, frames, seed).webp({ quality: 80, delay: 100 }).toBuffer()
}

/** The same animation as a GIF, which BI refuses. */
export async function gifAnimation(width: number, height: number, frames: number, seed = 1): Promise<Buffer> {
  return stacked(width, height, frames, seed).gif({ delay: 100 }).toBuffer()
}

function stacked(width: number, height: number, frames: number, seed: number) {
  const pixels = Buffer.concat(Array.from({ length: frames }, (_, i) => photoPixels(width, height, seed + i * 7)))
  return sharp(pixels, { raw: { width, height: height * frames, channels: 3, pageHeight: height } })
}

export const account = '0123456789abcdef0123456789abcdef'
export const fileKey = 'a'.repeat(32)

/** A link shaped like one aws4fetch signs. */
export function signed(bucket: string, path: string, account_ = account): string {
  const query = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': 'key/20261112/auto/s3/aws4_request',
    'X-Amz-Date': '20261112T120000Z',
    'X-Amz-Expires': '600',
    'X-Amz-SignedHeaders': 'host',
    'X-Amz-Signature': 'b'.repeat(64),
  })
  return `https://${account_}.r2.cloudflarestorage.com/${bucket}/${path}?${query.toString()}`
}

export const links = {
  upload: (key = fileKey) => signed('bi-staging-originals', `tmp/${key}/upload`),
  original: (extension: string, key = fileKey) => signed('bi-staging-originals', `f/${key}/original.${extension}`),
  web: (width: number, key = fileKey, version = 1) => signed('bi-staging-web', `w${version}/${key}/${width}.webp`),
}

export const limits = { bytes: 25 * 1024 * 1024, pixels: 40_000_000, frames: 200 } as const
