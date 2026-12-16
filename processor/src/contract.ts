// What BI's API and the processor say to each other. The API builds its calls from these shapes and
// signs its links for exactly these paths and headers. Nothing here is secret.

/**
 * The only types BI takes, read from a file's first bytes. Not AVIF (Sahor, 2026-11-17): a large one
 * needs nearly all of a function's memory to make. Nor HEIC or HEIF in the alpha (Sahor, 2026-11-29),
 * nor GIF for now (Sahor, 2026-12-13): the upload panel and the API refuse them all with one message.
 */
export const imageTypes = ['image/jpeg', 'image/png', 'image/webp'] as const
export type ImageType = (typeof imageTypes)[number]

/** An original is kept in its own format, at f/{key}/original.{extension}. */
export const originalExtension: Readonly<Record<ImageType, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

/** The widths the web sizes are made at, at w{version}/{key}/{width}.webp. Never wider than the original. */
export const webWidths = [320, 640, 1280, 2048] as const

/** Sent with each web size. A file's address changes whenever its content could, so it's kept a year. */
export const webFileHeaders = {
  'Content-Type': 'image/webp',
  'Cache-Control': 'public, max-age=31536000, immutable',
} as const

/** Sent with the original, which is never served. */
export const originalHeaders = (type: ImageType) => ({ 'Content-Type': type }) as const

/** The upload's limits, from the database's settings. The processor has its own ceilings above them. */
export type Limits = {
  /** The largest file, in bytes (upload_max_bytes). */
  readonly bytes: number
  /** The most pixels in one frame (upload_max_pixels). */
  readonly pixels: number
  /** The most frames in an animation (upload_max_frames). */
  readonly frames: number
}

/**
 * POST /api/inspect: read the upload, check it, and answer its facts and hashes. Nothing is written.
 * `upload` is a signed GET link to tmp/{key}/upload in the originals bucket.
 */
export type InspectRequest = { readonly upload: string; readonly limits: Limits }

/**
 * POST /api/make: read the upload again and write the original and the web sizes. Only once the
 * duplicate check has passed. `sha256` is what inspect answered: if the file has changed since (the
 * uploader's link can still write to it), nothing is written.
 */
export type MakeRequest = {
  readonly upload: string
  readonly limits: Limits
  readonly sha256: string
  /** A signed PUT link to f/{key}/original.{extension}, in the originals bucket. */
  readonly original: string
  /** A signed PUT link for each web size, to w{version}/{key}/{width}.webp, in the web bucket. */
  readonly web: readonly { readonly width: number; readonly link: string }[]
}

/**
 * Why a file was refused. These are answers about the file, not failures:
 * - type: not JPEG, PNG or WebP (so GIF, AVIF, HEIC, SVG and the rest), or not what its first bytes say
 * - bytes, pixels, frames: over a limit
 * - unreadable: damaged, or empty
 * - missing: nothing was uploaded there
 * - changed: the file isn't the one inspect read
 */
export const refusals = ['type', 'bytes', 'pixels', 'frames', 'unreadable', 'missing', 'changed'] as const
export type Refusal = (typeof refusals)[number]

export type Refused = { readonly ok: false; readonly refused: Refusal }

/** A picture's facts. Width and height are one frame's, the right way up. */
export type Facts = {
  readonly type: ImageType
  readonly width: number
  readonly height: number
  readonly frames: number
  readonly bytes: number
}

export type InspectAnswer =
  | (Facts & {
      readonly ok: true
      /** The upload's SHA-256, in hex: make is handed it back. */
      readonly sha256: string
      /** The 64-bit difference hash, in hex, for the duplicate check (bit(64)). */
      readonly phash: string
      /** PDQ's 256-bit hash, in hex, for blocked files (bit(256)). */
      readonly pdq: string
      /** PDQ's quality, 0 to 100. Below 50, the picture is too plain for PDQ to tell apart reliably. */
      readonly pdqQuality: number
      /** How long each step took, in milliseconds. */
      readonly ms: Readonly<Record<string, number>>
    })
  | Refused

export type MakeAnswer =
  | (Facts & {
      readonly ok: true
      /** Each web size written, and the width it was made at (never wider than the original). */
      readonly web: readonly { readonly width: number; readonly madeWidth: number; readonly bytes: number }[]
      /** The main colour, as #rrggbb. */
      readonly tone: string
      /** The main colour's hue, 0 to 359. */
      readonly hue: number
      readonly ms: Readonly<Record<string, number>>
    })
  | Refused
