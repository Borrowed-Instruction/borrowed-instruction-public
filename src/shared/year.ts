// What the Year field takes (Sahor, 2026-12-24): a date written as Wikipedia writes one, such as
// 1987, c. 1920, 1920s, 1970–1975, before 1950, 19th century or 450 BC. Anything else is refused, and
// so is a year that hasn't happened. Looser typing is tidied ("circa 1920" is saved as "c. 1920"). The
// browser checks first, the API again, and the database again (private.year_is_written_properly).

/** What to say about a year that can't be saved (placeholders for Justin's words). */
export const yearMessages = {
  notAYear: 'Give a year such as 1987, c. 1920, 1920s, 1970–1975 or 19th century.',
  future: 'That year hasn\'t happened yet.',
} as const

/** The year as it's saved, or what's wrong with what was typed. */
export type ReadYear = { readonly year: string } | { readonly problem: string }

/** A date as it will be written, and whether any of it is still to come. */
type Dated = { readonly written: string; readonly future: boolean }

/** One year in a date: as written, where it falls (BC below nought), and whether it names an era or is rough. */
type Point = { readonly written: string; readonly at: number; readonly era: boolean; readonly circa: boolean }

const circaWords = /^(?:circa|ca\.?|c\.?) ?(?=\d|ad ?\d)/

/** Lower case, one space at a time, one kind of dash, and no full stops in BC, AD or CE. */
const plain = (typed: string) =>
  typed
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[‐‑‒–—―−]/g, '-')
    .replace(/[‘’]/g, '\'')
    .replace(/(^|[^a-z])b\.c\.e\./g, '$1bce')
    .replace(/(^|[^a-z])b\.c\./g, '$1bc')
    .replace(/(^|[^a-z])a\.d\./g, '$1ad')
    .replace(/(^|[^a-z])c\.e\./g, '$1ce')

/** Years before Christ from 10,000 up are written with a comma, as Wikipedia does. */
const counted = (years: number) => (years >= 10_000 ? years.toLocaleString('en-GB') : String(years))

/** A single year: 1987, c. 1920, AD 79, 79 CE, 450 BC. One below 100 needs its era, or it isn't taken. */
function readPoint(text: string): Point | null {
  const about = circaWords.exec(text)
  const rest = about ? text.slice(about[0].length) : text
  const point = (year: string, at: number, era: boolean): Point => ({ written: about ? `c. ${year}` : year, at, era, circa: about !== null })

  const bare = /^([1-9]\d{2,3})$/.exec(rest)
  if (bare) return point(bare[1]!, Number(bare[1]), false)
  const ad = /^(?:ad ?([1-9]\d{0,3})|([1-9]\d{0,3}) ?ad)$/.exec(rest)
  if (ad) return point(`AD ${ad[1] ?? ad[2]}`, Number(ad[1] ?? ad[2]), true)
  const ce = /^([1-9]\d{0,3}) ?ce$/.exec(rest)
  if (ce) return point(`${ce[1]} CE`, Number(ce[1]), true)
  const bc = /^([1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{0,5}) ?(bce?)$/.exec(rest)
  if (bc) {
    const years = Number(bc[1]!.replaceAll(',', ''))
    if (years <= 999_999) return point(`${counted(years)} ${bc[2]!.toUpperCase()}`, -years, true)
  }
  return null
}

/** "early ", "mid-" or "late ", or nothing. */
const part = (word: string | undefined) => (word === undefined ? '' : word === 'mid' ? 'mid-' : `${word} `)

function ending(n: number): string {
  if (n % 100 >= 11 && n % 100 <= 13) return 'th'
  return ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'
}

/** 19th century, mid-19th century, 5th century BC. */
function readCentury(text: string, thisYear: number): Dated | null {
  const found = /^(?:(early|mid|late)[ -])?([1-9]\d?)(st|nd|rd|th)[ -]century(?: (bce?))?$/.exec(text)
  if (!found) return null
  const [, when, digits, suffix, era] = found
  const n = Number(digits)
  if (suffix !== ending(n)) return null
  return {
    written: `${part(when)}${n}${suffix} century${era ? ` ${era.toUpperCase()}` : ''}`,
    future: !era && n > Math.ceil(thisYear / 100),
  }
}

/** 1920s, mid-1980s. */
function readDecade(text: string, thisYear: number): Dated | null {
  const found = /^(?:(early|mid|late)[ -])?([1-9]\d{1,2}0)'?s$/.exec(text)
  if (!found) return null
  return { written: `${part(found[1])}${found[2]}s`, future: Number(found[2]) > thisYear }
}

/** before 1950, after 1920. */
function readBound(text: string, thisYear: number): Dated | null {
  const found = /^(before|after) (.+)$/.exec(text)
  const point = found ? readPoint(found[2]!) : null
  if (!found || !point || point.circa) return null
  return { written: `${found[1]} ${point.written}`, future: point.at > thisYear }
}

/** A year's text without its era, to see whether the rest has a space. */
const withoutEra = (written: string) => written.replace(/AD | (?:BCE?|CE)$/, '')

/** 1970–1975 (also typed 1970-75), c. 470 – c. 540, 500–400 BC, AD 14–37, 150 BC – AD 14. */
function readRange(text: string, thisYear: number): Dated | null {
  const ends = text.split(/ ?- ?| to /)
  if (ends.length !== 2) return null
  const [first, last] = ends as [string, string]
  let start = readPoint(first)
  let end = readPoint(last)

  // An era written once covers both years: after them ("500–400 BC", "14–37 CE") or, for AD, before.
  const era = /(bce?|ce|ad)$/.exec(last)?.[1]
  const eraAfter = era && (start === null || !start.era) ? readPoint(`${first} ${era}`) : null
  if (eraAfter) start = eraAfter
  const about = circaWords.exec(last)
  const number = about ? last.slice(about[0].length) : last
  const eraBefore = !eraAfter && start?.written.includes('AD ') === true && /^[1-9]\d{0,3}$/.test(number)
  if (eraBefore) end = readPoint(`${about ? 'c. ' : ''}ad ${number}`)
  // "1970–75": a two-figure end is in the start's century.
  if (start && !start.era && start.at >= 1000 && /^\d{2}$/.test(last)) {
    end = readPoint(String(Math.floor(start.at / 100) * 100 + Number(last)))
  }
  if (!start || !end || start.at >= end.at) return null

  // Written once: AD stays before the first year, the others after the second.
  const once = eraAfter !== null || eraBefore
  const from = eraAfter && era !== 'ad' ? withoutEra(start.written) : start.written
  const to = eraBefore || (eraAfter && era === 'ad') ? withoutEra(end.written) : end.written
  // A spaced dash when either side is more than a number (Wikipedia's rule), an era written once aside.
  const spaced = [from, to].some((side) => (once ? withoutEra(side) : side).includes(' '))
  return { written: `${from}${spaced ? ' – ' : '–'}${to}`, future: start.at > thisYear || end.at > thisYear }
}

function readSingle(text: string, thisYear: number): Dated | null {
  const point = readPoint(text)
  return point ? { written: point.written, future: point.at > thisYear } : null
}

/** What was typed in the Year field, as it will be saved, or why it can't be. */
export function readYear(typed: string, thisYear = new Date().getFullYear()): ReadYear {
  const text = plain(typed)
  const dated =
    readCentury(text, thisYear) ??
    readDecade(text, thisYear) ??
    readBound(text, thisYear) ??
    readSingle(text, thisYear) ??
    readRange(text, thisYear)
  if (dated === null) return { problem: yearMessages.notAYear }
  if (dated.future) return { problem: yearMessages.future }
  return { year: dated.written }
}
