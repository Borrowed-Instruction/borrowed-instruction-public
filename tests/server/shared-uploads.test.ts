// The upload shapes and messages the API and the panel share, and the one function that builds every
// image address.
import { describe, expect, it } from 'vitest'
import { imageAddress, imageFolder, imageHosts, imageSrcSet, isImageHost } from '../../src/shared/images.js'
import { labelToSave, normaliserVersion } from '../../src/shared/normaliser.js'
import {
  completeUploadInput,
  fileType,
  imageTypes,
  isImageType,
  labelsForUpload,
  refusalMessage,
  startUploadInput,
  tooLargeMessage,
  typeRefusedMessage,
  uploadParams,
} from '../../src/shared/uploads.js'

const limits = { bytes: 26_214_400, pixels: 40_000_000, frames: 200 }
const caption = { title: 'Untitled', creator: null, year: '1972', location: null, unknown: ['creator', 'location'], link: null, labels: [] }

describe('an upload\'s year', () => {
  it('is tidied, or refused', () => {
    expect(completeUploadInput.parse({ ...caption, year: ' circa 1972 ' }).year).toBe('c. 1972')
    for (const year of ['asdfgh', '9999']) expect(completeUploadInput.safeParse({ ...caption, year }).success).toBe(false)
  })
})

describe('the types BI takes', () => {
  it('are JPEG, PNG and WebP: not GIF for now (Sahor, 2026-12-13), nor AVIF, HEIC or anything else', () => {
    expect(imageTypes).toEqual(['image/jpeg', 'image/png', 'image/webp'])
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) expect(isImageType(type)).toBe(true)
    for (const type of ['image/gif', 'image/avif', 'image/heic', 'image/svg+xml', 'text/html', 'constructor', '__proto__']) {
      expect(isImageType(type)).toBe(false)
    }
  })

  it('has one message for every type it refuses, in Justin\'s wording, naming exactly the types it takes', () => {
    expect(typeRefusedMessage).toBe(
      'This file type isn\'t supported. Please upload an image in one of the following formats: JPEG, PNG, or WebP.',
    )
    const named = { 'image/jpeg': 'JPEG', 'image/png': 'PNG', 'image/webp': 'WebP' } as const
    expect(Object.keys(named)).toEqual([...imageTypes])
    expect(typeRefusedMessage.endsWith(`${named['image/jpeg']}, ${named['image/png']}, or ${named['image/webp']}.`)).toBe(true)
    expect(typeRefusedMessage).not.toMatch(/GIF|TIFF|AVIF|HEIC/)
  })

  it('refuses GIF, AVIF, HEIC and HEIF before anything is sent, whether the browser or the name gives them away', () => {
    for (const [name, type] of [
      ['loop.gif', 'image/gif'],
      ['loop.gif', ''],
      ['photo.HEIC', 'image/heic'],
      ['photo.heic', ''],
      ['photo.heif', 'application/octet-stream'],
      ['still.avif', ''],
      ['still.jpg', 'image/avif'],
      ['loop.jpg', 'image/gif'],
    ] as const) {
      expect(fileType(name, type)).toEqual({ problem: typeRefusedMessage })
    }
  })

  it('declares the browser\'s type for a picture BI takes, or the name\'s when the browser gives none', () => {
    expect(fileType('room.jpg', 'image/jpeg')).toEqual({ type: 'image/jpeg' })
    expect(fileType('ROOM.PNG', 'IMAGE/PNG')).toEqual({ type: 'image/png' })
    expect(fileType('room.jpeg', '')).toEqual({ type: 'image/jpeg' })
    expect(fileType('room.webp', '')).toEqual({ type: 'image/webp' })
    // A converted iPhone photo may keep its old name: the processor reads the file itself.
    expect(fileType('IMG_0001.heic', 'image/jpeg')).toEqual({ type: 'image/jpeg' })
  })

  it('says the same for anything else, whatever it\'s called', () => {
    for (const [name, type] of [['shape.svg', 'image/svg+xml'], ['page.html', 'text/html'], ['noname', ''], ['x.constructor', ''], ['x.__proto__', ''], ['x.toString', '']] as const) {
      expect(fileType(name, type)).toEqual({ problem: typeRefusedMessage })
    }
  })

  it('says why the processor refused a file, with the limits it was checked against', () => {
    expect(refusalMessage('bytes', limits)).toBe('That file is larger than 25 MB.')
    expect(tooLargeMessage(limits.bytes)).toBe('That file is larger than 25 MB.')
    expect(refusalMessage('frames', limits)).toContain('200')
    expect(refusalMessage('type', limits)).toBe(typeRefusedMessage)
  })
})

describe('the routes\' input', () => {
  it('takes an id as a positive whole number, a type as a short string, and a size in whole bytes', () => {
    expect(uploadParams.safeParse({ id: '42' }).success).toBe(true)
    for (const id of ['0', '-1', '1.5', 'abc', '1'.repeat(19)]) expect(uploadParams.safeParse({ id }).success).toBe(false)
    expect(startUploadInput.safeParse({ type: 'image/png', size: 300_000 }).success).toBe(true)
    expect(startUploadInput.safeParse({ type: 'image/png', size: 300_000, extra: 1 }).success).toBe(false)
    expect(startUploadInput.safeParse({ type: 'image/png' }).success).toBe(false)
    for (const size of [0, -1, 1.5, '300000', 2 ** 53]) expect(startUploadInput.safeParse({ type: 'image/png', size }).success).toBe(false)
  })

  it('takes a caption whose every field is given or marked unknown, never both or neither', () => {
    expect(completeUploadInput.safeParse(caption).success).toBe(true)
    expect(completeUploadInput.safeParse({ ...caption, creator: 'Someone' }).success).toBe(false)
    expect(completeUploadInput.safeParse({ ...caption, unknown: ['creator'] }).success).toBe(false)
    expect(completeUploadInput.safeParse({ ...caption, unknown: ['creator', 'location', 'location'] }).success).toBe(false)
    expect(completeUploadInput.safeParse({ ...caption, title: 'line\nbreak' }).success).toBe(false)
    expect(completeUploadInput.safeParse({ ...caption, title: 'x'.repeat(301) }).success).toBe(false)
    expect(completeUploadInput.safeParse({ ...caption, labels: Array(21).fill('red') }).success).toBe(false)
  })

  it('refuses half of a character, but takes whole emoji', () => {
    expect(completeUploadInput.safeParse({ ...caption, title: 'A room \uD83D' }).success).toBe(false)
    expect(completeUploadInput.safeParse({ ...caption, title: '\uDE00 A room' }).success).toBe(false)
    expect(completeUploadInput.safeParse({ ...caption, title: 'A room \uD83D\uDE00' }).success).toBe(true)
  })
})

describe('labels given with an upload', () => {
  it('are normalised, each once, keeping the text as typed', () => {
    expect(labelsForUpload(['Bedrooms', ' bedroom ', 'Film Poster', ''])).toEqual({
      labels: [
        { text: 'bedroom', raw: 'Bedrooms' },
        { text: 'film poster', raw: 'Film Poster' },
      ],
    })
    expect(normaliserVersion).toBe(3)
  })

  it('save a curly apostrophe inside a word as a plain one, so it stays one word', () => {
    expect(labelsForUpload(['women’s red dress', 'd’Orsay', '‘red’'])).toEqual({
      labels: [
        { text: 'women\'s red dress', raw: 'women’s red dress' },
        { text: 'd\'orsay', raw: 'd’Orsay' },
        { text: 'red', raw: '‘red’' },
      ],
    })
  })

  it('are never spelling-corrected into another word: what was typed is kept, lowercased', () => {
    // Version 1 saved these as rest, soft, time, look, quiet, desk and rusty game.
    const typed = ['test', 'Sofa', 'tile', 'loom', 'quilt', 'dusk', 'rusty gate']
    expect(labelsForUpload(typed)).toEqual({
      labels: ['test', 'sofa', 'tile', 'loom', 'quilt', 'dusk', 'rusty gate'].map((text, at) => ({ text, raw: typed[at] })),
    })
  })

  it('turn a plural into its singular only when that\'s sure, and keep every other word as typed', () => {
    const saved = (typed: string) => {
      const answer = labelsForUpload([typed])
      return 'labels' in answer ? answer.labels[0]?.text : answer.problem
    }
    // Known singulars and irregular plurals.
    expect(['Bedrooms', 'Children', 'dresses', 'leaves', 'women'].map(saved)).toEqual(['bedroom', 'child', 'dress', 'leaf', 'woman'])
    // Version 1 saved these as us, tire, bore, rise, see, leave, texa, bl, ag, christma and sofa.
    const kept = ['used', 'tired', 'boring', 'rose', 'saw', 'left', 'texas', 'bling', 'aged', 'christmas', 'sofas']
    expect(kept.map(saved)).toEqual(kept)
    // Words that look plural but aren't, and adjectives, stay as they are.
    expect(['glasses', 'news', 'canvas', 'blues'].map(saved)).toEqual(['glasses', 'news', 'canvas', 'blues'])
  })

  it('keep a word rather than a dash or apostrophe on its own, and pass text in Chinese, Japanese or Korean through', () => {
    expect(labelsForUpload(['red - dress', "' hat"])).toEqual({
      labels: [{ text: 'red dress', raw: 'red - dress' }, { text: 'hat', raw: "' hat" }],
    })
    expect(labelsForUpload(['日本の  写真'])).toEqual({ labels: [{ text: '日本の 写真', raw: '日本の  写真' }] })
    // The normaliser's own limit stays as it was; the three-word rule is checked before it.
    expect(labelToSave(Array.from({ length: 25 }, (_, at) => `w${at}`).join(' ')).split(' ')).toHaveLength(20)
  })

  it('are three words at most, refused whole rather than cut', () => {
    const refused = { problem: 'Labels should be only three words.' }
    expect(labelsForUpload(['a very red dress'])).toEqual(refused)
    expect(labelsForUpload(['bedroom', 'one two three four'])).toEqual(refused)
    for (const typed of ['dress', 'red dress', 'a red dress', 'a red dress (from the back of the wardrobe)']) {
      expect(labelsForUpload([typed]), typed).toHaveProperty('labels')
    }
    // A dash or an underscore separates words, as a space does.
    expect(labelsForUpload(['well-known door'])).toHaveProperty('labels')
    expect(labelsForUpload(['well-known red door'])).toEqual(refused)
    expect(labelsForUpload(['the_red_dress_back'])).toEqual(refused)
    // Without spaces, twelve characters.
    expect(labelsForUpload(['一二三四五六七八九十甲乙'])).toHaveProperty('labels')
    expect(labelsForUpload(['一二三四五六七八九十甲乙丙'])).toEqual(refused)
  })

  it('name the problem with a label that can\'t be saved', () => {
    expect(labelsForUpload(['AC/DC'])).toHaveProperty('problem')
    expect(labelsForUpload(['!!!'])).toHaveProperty('problem')
    expect(labelsForUpload(['tab\there'])).toHaveProperty('problem')
    expect(labelsForUpload(['red \uD83D car'])).toEqual({ problem: 'A label has a broken character in it. Type it again.' })
  })

  it('keep emoji in the text as typed, and never cut one in two when quoting a label', () => {
    expect(labelsForUpload(['\uD83D\uDE00 smile'])).toEqual({ labels: [{ text: 'smile', raw: '\uD83D\uDE00 smile' }] })
    const long = `${'a'.repeat(59)}\uD83D\uDE00/`
    const answer = labelsForUpload([long])
    expect(answer).toHaveProperty('problem')
    expect('problem' in answer && answer.problem.includes('\uD83D\uDE00')).toBe(true)
  })
})

describe('image addresses', () => {
  const key = 'a'.repeat(32)
  const host = 'img-staging.borrowedinstruction.com'

  it('are built in one place, from a host, a key, a version and a width', () => {
    expect(imageAddress(host, key, 1, 640)).toBe(`https://img-staging.borrowedinstruction.com/w1/${key}/640.webp`)
    expect(imageSrcSet(host, key, 1)).toBe(
      [320, 640, 1280, 2048].map((width) => `https://${host}/w1/${key}/${width}.webp ${width}w`).join(', '),
    )
    // The folder Cloudflare's cache is cleared by: every web size of that file, and nothing else's.
    expect(imageFolder(host, key, 1)).toBe(`${host}/w1/${key}/`)
  })

  it('come only from BI\'s own image hosts, the ones the page\'s security policy allows', () => {
    // Staging's, and production's from the alpha (pull request 23).
    expect(imageHosts).toEqual(['img-staging.borrowedinstruction.com', 'img.borrowedinstruction.com'])
    expect(isImageHost(host)).toBe(true)
    expect(isImageHost('img.borrowedinstruction.com')).toBe(true)
    for (const other of [
      'img.example.com',
      'img-staging.borrowedinstruction.com.example.com',
      'img.borrowedinstruction.com.example.com',
      'IMG-STAGING.borrowedinstruction.com',
      'IMG.borrowedinstruction.com',
      'borrowedinstruction.com',
      '',
    ]) {
      expect(isImageHost(other)).toBe(false)
      expect(() => imageAddress(other, key, 1, 640)).toThrow('That isn\'t an image host.')
      expect(() => imageFolder(other, key, 1)).toThrow('That isn\'t an image host.')
    }
  })

  it('refuse anything odd', () => {
    expect(() => imageAddress(`${host}/x`, key, 1, 640)).toThrow()
    expect(() => imageAddress(host, 'nope', 1, 640)).toThrow()
    expect(() => imageAddress(host, 'A'.repeat(32), 1, 640)).toThrow()
    expect(() => imageAddress(host, `${key}/..`, 1, 640)).toThrow()
    expect(() => imageAddress(host, key, 0, 640)).toThrow()
    expect(() => imageAddress(host, key, 1.5, 640)).toThrow()
    expect(() => imageAddress(host, key, 1, 500)).toThrow()
    expect(() => imageFolder(host, key, 1000)).toThrow()
  })
})
