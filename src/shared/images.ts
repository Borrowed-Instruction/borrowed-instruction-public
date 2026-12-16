// Where a picture's web sizes are loaded from: the one place that builds image addresses, in the
// browser and the API alike. The host is the image address, a custom domain on the web bucket in
// Cloudflare R2 (pull request 16); the rest comes from the picture's file.
import { webWidths } from '../../processor/src/contract.js'

export { webWidths }

/**
 * Every image address BI serves pictures from: staging's, for previews and this machine, and
 * production's (from the alpha, pull request 23). The page's Content Security Policy lets images
 * load from these and no other (vercel.json, img-src; a test keeps the two the same), and the API's
 * IMAGE_HOST must be one of them: production's on production, and staging's everywhere else.
 */
export const imageHosts = ['img-staging.borrowedinstruction.com', 'img.borrowedinstruction.com'] as const

export type ImageHost = (typeof imageHosts)[number]

/** Production's image address. Only production may use it (src/server/settings.ts). */
export const productionImageHost: ImageHost = 'img.borrowedinstruction.com'

const fileKey = /^[0-9a-f]{32}$/

export function isImageHost(host: string): host is ImageHost {
  return (imageHosts as readonly string[]).includes(host)
}

/**
 * The folder one set of a picture's web sizes is served from, with no scheme, as Cloudflare's cache
 * clearing takes it: {host}/w{version}/{key}/. Everything under it is that file's, and nothing else's.
 * Throws on anything odd.
 */
export function imageFolder(host: string, key: string, version: number): string {
  if (!isImageHost(host)) throw new Error('That isn\'t an image host.')
  if (!fileKey.test(key)) throw new Error('That isn\'t a file key.')
  if (!Number.isInteger(version) || version < 1 || version > 999) throw new Error('That isn\'t a version of the web sizes.')
  return `${host}/w${version}/${key}/`
}

/** The address of one web size: https://{host}/w{version}/{key}/{width}.webp. Throws on anything odd. */
export function imageAddress(host: string, key: string, version: number, width: number): string {
  if (!(webWidths as readonly number[]).includes(width)) throw new Error('That isn\'t one of the web widths.')
  return `https://${imageFolder(host, key, version)}${width}.webp`
}

/** Every web size of one picture, for an <img> srcset. Sizes wider than the picture repeat its own width. */
export function imageSrcSet(host: string, key: string, version: number): string {
  return webWidths.map((width) => `${imageAddress(host, key, version, width)} ${width}w`).join(', ')
}
