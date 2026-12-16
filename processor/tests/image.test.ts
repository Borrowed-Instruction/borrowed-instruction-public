import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { imageTypes, webWidths, type ImageType } from '../src/contract.js'
import { checkFile, makeFiles, readersLocked, sniffType, type Checked } from '../src/image.js'
import { animation, gifAnimation, limits, photoPixels, picture } from './pictures.js'

async function checked(bytes: Buffer, given = limits): Promise<Checked> {
  const result = await checkFile(bytes, given)
  if (!result.ok) throw new Error(`refused: ${result.refused}`)
  return result
}

const ftyp = (major: string, ...compatible: string[]) => {
  const size = 16 + compatible.length * 4
  const box = Buffer.alloc(size + 8)
  box.writeUInt32BE(size, 0)
  box.write('ftyp', 4, 'latin1')
  box.write(major, 8, 'latin1')
  compatible.forEach((brand, i) => box.write(brand, 16 + i * 4, 'latin1'))
  return box
}

describe('the type, from the first bytes', () => {
  it.each(imageTypes)('knows %s', async (type) => {
    expect(sniffType(await picture(type, 40, 30))).toBe(type)
  })

  it('refuses AVIF and HEIC, whatever brands they name (Sahor, 2026-11-17)', async () => {
    for (const box of [ftyp('avif'), ftyp('avis'), ftyp('mif1', 'avif', 'miaf'), ftyp('heic', 'mif1', 'heic'), ftyp('mif1', 'heic')]) {
      expect(sniffType(box)).toBeNull()
    }
    const avif = await sharp(photoPixels(40, 30, 1), { raw: { width: 40, height: 30, channels: 3 } }).avif().toBuffer()
    expect(sniffType(avif)).toBeNull()
    expect(await checkFile(avif, limits)).toEqual({ ok: false, refused: 'type' })
  })

  it('refuses GIF, still or animated (Sahor, 2026-12-13)', async () => {
    const still = await sharp(photoPixels(40, 30, 1), { raw: { width: 40, height: 30, channels: 3 } }).gif().toBuffer()
    for (const gif of [still, await gifAnimation(40, 30, 3)]) {
      expect(sniffType(gif)).toBeNull()
      expect(await checkFile(gif, limits)).toEqual({ ok: false, refused: 'type' })
    }
  })

  it('refuses everything else', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')
    const tiff = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).tiff().toBuffer()
    const bmp = Buffer.from('BM\u0000\u0000\u0000\u0000', 'latin1')
    for (const bytes of [svg, tiff, bmp, Buffer.from('%PDF-1.7'), Buffer.alloc(0), Buffer.from([0xff, 0xd8])]) {
      expect(sniffType(bytes)).toBeNull()
    }
  })

})

describe('sharp reads only BI\'s three formats', () => {
  it('checks, as it starts, that the block holds', async () => {
    expect(await readersLocked).toBe(true)
  })

  it('has every other reader switched off', async () => {
    const tiff = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).tiff().toBuffer()
    await expect(sharp(tiff).metadata()).rejects.toThrow(/unsupported image format/)
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>')
    await expect(sharp(svg).metadata()).rejects.toThrow(/unsupported image format/)
    const avif = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).avif().toBuffer()
    await expect(sharp(avif).metadata()).rejects.toThrow(/unsupported image format/)
    const gif = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#fff' } }).gif().toBuffer()
    await expect(sharp(gif).metadata()).rejects.toThrow(/unsupported image format/)
  })
})

describe('checking a file', () => {
  it.each(imageTypes)('answers the facts of a %s', async (type) => {
    const bytes = await picture(type, 120, 80)
    expect(await checkFile(bytes, limits)).toMatchObject({ ok: true, type, width: 120, height: 80, frames: 1, bytes: bytes.length })
  })

  it('counts an animation\'s frames, and gives one frame\'s size', async () => {
    expect(await checkFile(await animation(60, 40, 3), limits)).toMatchObject({ ok: true, type: 'image/webp', width: 60, height: 40, frames: 3 })
  })

  it('gives the size the right way up', async () => {
    const sideways = await sharp(await picture('image/jpeg', 200, 100)).withMetadata({ orientation: 6 }).jpeg().toBuffer()
    expect(await checkFile(sideways, limits)).toMatchObject({ ok: true, width: 100, height: 200 })
  })

  it('refuses a file over the size limit', async () => {
    const bytes = await picture('image/png', 200, 200)
    expect(await checkFile(bytes, { ...limits, bytes: bytes.length - 1 })).toEqual({ ok: false, refused: 'bytes' })
  })

  it('refuses a picture over the pixel limit, from its header alone', async () => {
    const bytes = await picture('image/jpeg', 300, 200)
    expect(await checkFile(bytes, { ...limits, pixels: 59_999 })).toEqual({ ok: false, refused: 'pixels' })
    expect(await checkFile(bytes, { ...limits, pixels: 60_000 })).toMatchObject({ ok: true })
  })

  it('refuses an animation with more pixels across its frames than the processor\'s ceiling', async () => {
    // 20 plain frames of 1600 x 1600, each its own shade: 51.2 million pixels in all.
    const frames = 20
    const plain = Buffer.alloc(1600 * 1600 * frames * 3)
    for (let i = 0; i < frames; i += 1) plain.fill(i * 12, i * 1600 * 1600 * 3, (i + 1) * 1600 * 1600 * 3)
    const bytes = await sharp(plain, { raw: { width: 1600, height: 1600 * frames, channels: 3, pageHeight: 1600 } })
      .webp({ effort: 0 })
      .toBuffer()
    expect(await checkFile(bytes, limits)).toEqual({ ok: false, refused: 'pixels' })
  })

  it('refuses an animation over the frame limit', async () => {
    const bytes = await animation(20, 20, 4)
    expect(await checkFile(bytes, { ...limits, frames: 3 })).toEqual({ ok: false, refused: 'frames' })
  })

  it('refuses a file whose first bytes and contents disagree', async () => {
    // PNG bytes behind a WebP's signature: sharp reads it as neither.
    const png = await picture('image/png', 40, 30)
    const header = Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBP', 'latin1')
    header.writeUInt32LE(png.length - 8, 4)
    const disguised = Buffer.concat([header, png.subarray(12)])
    expect((await checkFile(disguised, limits)).ok).toBe(false)
  })

  it('refuses a damaged or empty file', async () => {
    const jpeg = await picture('image/jpeg', 400, 300)
    expect(await checkFile(Buffer.alloc(0), limits)).toEqual({ ok: false, refused: 'unreadable' })
    expect(await checkFile(jpeg.subarray(0, 20), limits)).toEqual({ ok: false, refused: 'unreadable' })
  })

  it('refuses a file sharp can\'t read for the type', async () => {
    expect(await checkFile(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]), limits)).toEqual({
      ok: false,
      refused: 'unreadable',
    })
  })
})

describe('making the files', () => {
  it.each(imageTypes)('keeps a %s original in its own format, with no metadata', async (type: ImageType) => {
    const bytes = await picture(type, 700, 500)
    const made = await makeFiles(bytes, await checked(bytes), webWidths)
    const meta = await sharp(made.original.data).metadata()
    expect(sniffType(made.original.data)).toBe(type)
    expect([meta.width, meta.pageHeight ?? meta.height]).toEqual([700, 500])
    expect(meta.exif).toBeUndefined()
    expect(meta.xmp).toBeUndefined()
    expect(meta.icc).toBeUndefined()
    expect(made.original).toMatchObject({ width: 700, height: 500, frames: 1 })
  })

  it('makes each web size as WebP, never wider than the original', async () => {
    const bytes = await picture('image/jpeg', 1000, 750)
    const made = await makeFiles(bytes, await checked(bytes), webWidths)
    expect(made.web.map((size) => [size.width, size.madeWidth])).toEqual([
      [320, 320],
      [640, 640],
      [1280, 1000],
      [2048, 1000],
    ])
    // The two sizes wider than the original are one file, made once.
    expect(made.web[3]!.data).toBe(made.web[2]!.data)
    expect(Object.keys(made.ms)).toEqual(['original', 'web320', 'web640', 'web1280', 'tone'])
    for (const size of made.web) {
      const meta = await sharp(size.data).metadata()
      expect(meta.format).toBe('webp')
      expect(meta.width).toBe(size.madeWidth)
      expect(meta.height).toBe(Math.round((size.madeWidth * 750) / 1000))
      expect(meta.exif).toBeUndefined()
    }
  })

  it('drops location data from the original and the web sizes', async () => {
    const tagged = await sharp(await picture('image/jpeg', 300, 200))
      .withExif({ IFD0: { Make: 'Camera' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 30/1 0/1' } })
      .withIccProfile('p3')
      .jpeg()
      .toBuffer()
    const before = await sharp(tagged).metadata()
    expect(before.exif).toBeDefined()
    expect(before.icc).toBeDefined()
    const made = await makeFiles(tagged, await checked(tagged), [320])
    for (const data of [made.original.data, made.web[0]!.data]) {
      const meta = await sharp(data).metadata()
      expect(meta.exif).toBeUndefined()
      expect(meta.icc).toBeUndefined()
    }
  })

  it('turns a sideways photo the right way up', async () => {
    const sideways = await sharp(await picture('image/jpeg', 200, 100)).withMetadata({ orientation: 6 }).jpeg().toBuffer()
    const made = await makeFiles(sideways, await checked(sideways), [320])
    expect(made.original).toMatchObject({ width: 100, height: 200 })
    expect(made.web[0]).toMatchObject({ madeWidth: 100 })
    expect((await sharp(made.original.data).metadata()).orientation).toBeUndefined()
  })

  it('keeps an animation animated, in the original and the web sizes', async () => {
    const bytes = await animation(400, 300, 3)
    const made = await makeFiles(bytes, await checked(bytes), [320])
    expect(made.original).toMatchObject({ width: 400, height: 300, frames: 3 })
    const web = await sharp(made.web[0]!.data, { animated: true }).metadata()
    expect([web.pages, web.width, web.pageHeight]).toEqual([3, 320, 240])
  })

  it('answers the main colour of a plain picture', async () => {
    const red = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#b03a2e' } }).png().toBuffer()
    const made = await makeFiles(red, await checked(red), [320])
    // Hue (12 / 130) x 60 = 5.5, which rounds to 6.
    expect(made).toMatchObject({ tone: '#b03a2e', hue: 6 })
  })

  it('refuses to decode more pixels than were checked', async () => {
    const bytes = await picture('image/png', 300, 200)
    const real = await checked(bytes)
    await expect(makeFiles(bytes, { ...real, framePixels: 100 }, [320])).rejects.toThrow()
  })
})
