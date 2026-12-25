// The Year field (src/shared/year.ts; Sahor, 2026-12-24): dates as Wikipedia writes them are taken and
// tidied, and anything else is refused. The database checks the same forms (tests/db).
import { describe, expect, it } from 'vitest'
import { readYear, yearMessages } from '../../src/shared/year.js'

const read = (typed: string) => readYear(typed, 2026)

describe('the Year field', () => {
  it('takes a year, rough or exact, with or without its era', () => {
    for (const [typed, saved] of [
      ['1987', '1987'],
      [' 734 ', '734'],
      ['2026', '2026'],
      ['c. 1920', 'c. 1920'],
      ['circa 1920', 'c. 1920'],
      ['Ca.1920', 'c. 1920'],
      ['c 1920', 'c. 1920'],
      ['AD 79', 'AD 79'],
      ['79 ad', 'AD 79'],
      ['1920 CE', '1920 CE'],
      ['450BC', '450 BC'],
      ['450 B.C.E.', '450 BCE'],
      ['450B.C.', '450 BC'],
      ['79A.D.', 'AD 79'],
      ['4,000 BC', '4000 BC'],
      ['40000 bc', '40,000 BC'],
      ['c. 15,000 BC', 'c. 15,000 BC'],
    ]) {
      expect(read(typed!), typed).toEqual({ year: saved })
    }
  })

  it('takes a decade, a century, before and after', () => {
    for (const [typed, saved] of [
      ['1920s', '1920s'],
      ['1920\u2019s', '1920s'],
      ['mid 1980s', 'mid-1980s'],
      ['late-1950s', 'late 1950s'],
      ['2020s', '2020s'],
      ['19th century', '19th century'],
      ['Mid-19th Century', 'mid-19th century'],
      ['early 21st century', 'early 21st century'],
      ['5th century BC', '5th century BC'],
      ['before 1950', 'before 1950'],
      ['After 1920', 'after 1920'],
    ]) {
      expect(read(typed!), typed).toEqual({ year: saved })
    }
  })

  it('takes a range, with Wikipedia\'s dash', () => {
    for (const [typed, saved] of [
      ['1970-1975', '1970–1975'],
      ['1970 – 1975', '1970–1975'],
      ['1970-75', '1970–1975'],
      ['1970 to 1975', '1970–1975'],
      ['c. 470 - c. 540', 'c. 470 – c. 540'],
      ['c. 1920-1930', 'c. 1920 – 1930'],
      ['500-400 BC', '500–400 BC'],
      ['c. 500 - 400 BC', 'c. 500 – 400 BC'],
      ['150 bc - 50 bc', '150 BC – 50 BC'],
      ['470 BC - AD 14', '470 BC – AD 14'],
      ['AD 14-37', 'AD 14–37'],
      ['14-37 AD', 'AD 14–37'],
      ['c. AD 14 - 37', 'c. AD 14 – 37'],
      ['AD 14 - c. 37', 'AD 14 – c. 37'],
      ['14-37 CE', '14–37 CE'],
      ['14 AD - 37 AD', 'AD 14 – AD 37'],
    ]) {
      expect(read(typed!), typed).toEqual({ year: saved })
    }
  })

  it('refuses anything else', () => {
    for (const typed of [
      '', 'Unknown', 'asdfgh', 'twenty', 'n.d.', '1987abc', '1987?', '12 March 1987', '1987 1988', '--',
      '0', '1', '12', '19', '0987', '1,987', '1925s', '21th century', '1975-1970', '1970-1970', '19-87',
      'before c. 1950', '<script>', 'AD 37-14', 'AD 2030 - 500 BC', '14-37',
    ]) {
      expect(read(typed), JSON.stringify(typed)).toEqual({ problem: yearMessages.notAYear })
    }
  })

  it('refuses a year that hasn\'t happened', () => {
    for (const typed of ['2027', 'c. 2030', '2030s', '22nd century', '2020-2030', 'before 2030', '9999']) {
      expect(read(typed), typed).toEqual({ problem: yearMessages.future })
    }
  })

  it('leaves what it saves as it is when read again', () => {
    for (const typed of ['circa 1920', '1970-75', '500-400 BC', '40000 bc', 'mid 19th century', '79 ad', 'AD 14-37', '14-37 CE']) {
      const first = read(typed) as { year: string }
      expect(read(first.year), typed).toEqual(first)
    }
  })
})
