// The screens' shapes (src/web/library.ts), made from the read routes' answers.
import { describe, expect, it } from 'vitest'
import type { FieldAnswer, LabelInUse, Picture, PictureAnswer } from '../../src/shared/library'
import { articleDate, timeAgo, toArticleBody, toFieldResult, toImage, toOpened } from '../../src/web/library'

const host = 'img-staging.borrowedinstruction.com' as const
const key = 'a'.repeat(32)

const picture: Picture = { id: 3, ratio: 0.67, tone: '#d8cfa8', hue: 49, title: null, year: '1988', file: { key, version: 1 } }
const label = (text: string, open = true): LabelInUse => ({ id: 1, text, initials: null, isSentence: false, images: 3, open })

describe('toImage', () => {
  it('builds its addresses at the answer\'s image host', () => {
    const image = toImage(picture, host)
    expect(image.src).toBe(`https://${host}/w1/${key}/640.webp`)
    expect(image.small).toBe(`https://${host}/w1/${key}/320.webp`)
    expect(image.large).toBe(`https://${host}/w1/${key}/1280.webp`)
    expect(image.srcSet.split(', ')).toHaveLength(4)
    expect(image).toMatchObject({ id: 3, ratio: 0.67, tone: '#d8cfa8', title: 'Unknown', date: '1988', labels: [] })
  })

  it('has no address without an image host, or for a key that isn\'t one', () => {
    expect(toImage(picture, null)).toMatchObject({ src: '', small: '', large: '', srcSet: '' })
    expect(toImage({ ...picture, file: { key: '../x', version: 1 } }, host)).toMatchObject({ src: '', srcSet: '' })
  })
})

describe('toOpened', () => {
  it('keeps the API\'s order and pinned reading, and the caption\'s unknowns', () => {
    const answer: PictureAnswer = {
      imageHost: host,
      picture: { ...picture, creator: null, location: 'Leeds', unknown: ['title', 'creator'], link: 'https://example.com/a' },
      labels: [label('bedroom'), label('intimacy', false)],
      readings: [
        { id: 7, author: 'mei', text: 'Second', likes: 5, at: '2026-11-25T10:00:00Z', pinned: true },
        { id: 2, author: 'arno', text: 'First', likes: 0, at: '2026-11-20T10:00:00Z', pinned: false },
      ],
    }
    const opened = toOpened(answer, Date.parse('2026-11-26T12:00:00Z'))
    expect(opened.image).toMatchObject({ title: 'Unknown', source: 'Unknown', location: 'Leeds', href: 'https://example.com/a', labels: ['bedroom', 'intimacy'] })
    expect(opened.labels.map((l) => [l.label, l.waiting])).toEqual([['bedroom', false], ['intimacy', true]])
    expect(opened.readings.map((r) => [r.id, r.pinned, r.when])).toEqual([['7', true, 'yesterday'], ['2', false, '6 days ago']])
  })
})

describe('toFieldResult', () => {
  it('reads each kind of answer', () => {
    const answers: FieldAnswer[] = [
      { kind: 'pictures', imageHost: host, labels: [label('bedroom')], pictures: [picture], next: 3 },
      { kind: 'waiting', label: { ...label('sofa', false), images: 2 } },
      { kind: 'apart', labels: [label('red'), label('sport')] },
      { kind: 'nothing', term: 'zebra' },
      { kind: 'choose', term: 'tdw', options: [label('the dog waits'), label('two dark windows')] },
    ]
    const [images, waiting, apart, nothing, choose] = answers.map(toFieldResult)
    expect(images).toMatchObject({ kind: 'images', labels: ['bedroom'], next: 3 })
    expect(images?.kind === 'images' && images.images[0]?.src).toBe(`https://${host}/w1/${key}/640.webp`)
    expect(waiting).toEqual({ kind: 'waiting', label: { label: 'sofa', count: 2, waiting: true } })
    expect(apart).toEqual({ kind: 'apart', labels: ['red', 'sport'] })
    expect(nothing).toEqual({ kind: 'nothing', term: 'zebra' })
    expect(choose).toEqual({ kind: 'choose', term: 'tdw', options: ['the dog waits', 'two dark windows'] })
  })
})

describe('toArticleBody', () => {
  it('shows a picture nobody may see any more as a grey plate', () => {
    const body = toArticleBody(
      [
        { kind: 'p', text: 'Paragraph' },
        { kind: 'image', picture, caption: 'A caption' },
        { kind: 'pair', pictures: [null, picture], caption: null },
      ],
      host,
    )
    expect(body).toEqual([
      { kind: 'p', text: 'Paragraph' },
      { kind: 'image', src: `https://${host}/w1/${key}/1280.webp`, caption: 'A caption' },
      { kind: 'pair', srcs: [null, `https://${host}/w1/${key}/1280.webp`] },
    ])
  })
})

describe('dates', () => {
  const now = Date.parse('2026-11-26T12:00:00Z')
  it('says when a reading was written as people say it', () => {
    expect(timeAgo('2026-11-26T08:00:00Z', now)).toBe('today')
    expect(timeAgo('2026-11-23T08:00:00Z', now)).toBe('3 days ago')
    expect(timeAgo('2026-11-17T08:00:00Z', now)).toBe('last week')
    expect(timeAgo('2025-10-01T08:00:00Z', now)).toBe('last year')
    expect(timeAgo('not a date', now)).toBe('')
  })

  it('gives an article\'s date in full', () => {
    expect(articleDate('2026-10-01T12:00:00Z')).toBe('1 October 2026')
  })
})
