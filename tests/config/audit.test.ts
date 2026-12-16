import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { judge, maxExceptionDays, readExceptions, type Exception } from '../../scripts/audit.js'

const advisory = (id: string, name: string, severity: string) => ({
  source: 1,
  name,
  dependency: name,
  title: `${name} has a flaw`,
  url: `https://github.com/advisories/${id}`,
  severity,
  range: '<=1.0.0',
})

/** A report shaped like npm 11's `npm audit --json`. */
const report = (...found: ReturnType<typeof advisory>[]) => ({
  auditReportVersion: 2,
  vulnerabilities: Object.fromEntries([
    ...found.map((a) => [a.name, { name: a.name, severity: a.severity, via: [a] }]),
    // A package that's only affected through another one names it, not the advisory.
    ['vite', { name: 'vite', severity: 'high', via: found.map((a) => a.name) }],
  ]),
  metadata: {},
})

const exception: Exception = {
  advisory: 'GHSA-fc5q-39xc-vjpf',
  package: 'picomatch',
  reason: 'Only used by the build and test tools, on patterns in the repo.',
  by: 'Sahor',
  accepted: '2026-11-17',
  expires: '2026-12-01',
}

const picomatch = advisory('GHSA-fc5q-39xc-vjpf', 'picomatch', 'high')

describe('the package audit', () => {
  it('passes when nothing is found', () => {
    expect(judge(report(), [], '2026-11-17').ok).toBe(true)
  })

  it('fails on a high or critical advisory', () => {
    for (const severity of ['high', 'critical']) {
      const verdict = judge(report(advisory('GHSA-aaaa-bbbb-cccc', 'left-pad', severity)), [], '2026-11-17')
      expect(verdict.ok).toBe(false)
      expect(verdict.lines.join('\n')).toContain('GHSA-aaaa-bbbb-cccc')
    }
  })

  it('lets a moderate or low advisory through, as --audit-level=high does', () => {
    expect(judge(report(advisory('GHSA-aaaa-bbbb-cccc', 'left-pad', 'moderate')), [], '2026-11-17').ok).toBe(true)
  })

  it('lets an accepted advisory through until its exception expires, and not after', () => {
    expect(judge(report(picomatch), [exception], '2026-11-17').ok).toBe(true)
    expect(judge(report(picomatch), [exception], '2026-12-01').ok).toBe(true)
    const expired = judge(report(picomatch), [exception], '2026-12-02')
    expect(expired.ok).toBe(false)
    expect(expired.lines.join('\n')).toContain('EXPIRED')
  })

  it('fails on an advisory of a severity it doesn\'t know', () => {
    expect(judge(report(advisory('GHSA-aaaa-bbbb-cccc', 'left-pad', 'severe')), [], '2026-11-17').ok).toBe(false)
  })

  it('accepts an advisory only in the package its exception names', () => {
    const elsewhere = advisory('GHSA-fc5q-39xc-vjpf', 'other-glob', 'high')
    expect(judge(report(picomatch, elsewhere), [exception], '2026-11-17').ok).toBe(false)
  })

  it('prints each finding on one line, whatever the report holds', () => {
    const sneaky = { ...advisory('GHSA-aaaa-bbbb-cccc', 'left-pad', 'high'), title: 'flaw\n::stop-commands::x' }
    const verdict = judge(report(sneaky), [], '2026-11-17')
    expect(verdict.lines.every((line) => !/[\r\n]/.test(line))).toBe(true)
  })

  it('still fails on any other advisory while one is accepted', () => {
    const verdict = judge(report(picomatch, advisory('GHSA-aaaa-bbbb-cccc', 'left-pad', 'critical')), [exception], '2026-11-17')
    expect(verdict.ok).toBe(false)
  })

  it('fails on an expired exception even once the advisory is gone, so it gets removed', () => {
    expect(judge(report(), [exception], '2026-12-02').ok).toBe(false)
    const unneeded = judge(report(), [exception], '2026-11-20')
    expect(unneeded.ok).toBe(true)
    expect(unneeded.lines.join('\n')).toContain('No longer needed')
    // The processor's packages share the exceptions, and may never have had the package.
    expect(judge(report(), [exception], '2026-11-20', false).lines.join('\n')).not.toContain('No longer needed')
    expect(judge(report(), [exception], '2026-12-02', false).ok).toBe(false)
  })

  it('fails when the report can\'t be read', () => {
    for (const broken of [null, {}, { auditReportVersion: 1, vulnerabilities: {} }, { auditReportVersion: 2, vulnerabilities: { x: { via: 'no' } } }]) {
      expect(judge(broken, [], '2026-11-17').ok).toBe(false)
    }
  })
})

describe('the exceptions file', () => {
  it('is well formed, and every exception lasts at most a month', () => {
    const today = new Date().toISOString().slice(0, 10)
    const file = readExceptions(JSON.parse(readFileSync(new URL('../../audit-exceptions.json', import.meta.url), 'utf8')), today)
    expect(file.length).toBeGreaterThanOrEqual(0)
  })

  it('refuses an exception that lasts too long, has no reason, or isn\'t an advisory', () => {
    const bad: Record<string, unknown>[] = [
      { ...exception, expires: '2027-12-01' },
      { ...exception, reason: 'ok' },
      { ...exception, advisory: 'CVE-2026-1' },
      { ...exception, expires: '2026-02-30' },
      { ...exception, expires: '2026-11-16' },
      { ...exception, note: 'extra' },
      { ...exception, by: 'Claude' },
      // Dated ahead, as a mistyped year would be: it would otherwise last until then.
      { ...exception, accepted: '2027-06-01', expires: '2027-06-30' },
    ]
    for (const entry of bad) expect(() => readExceptions({ exceptions: [entry] }, '2026-11-17')).toThrow()
    expect(() => readExceptions({}, '2026-11-17')).toThrow()
    expect(readExceptions({ exceptions: [exception] }, '2026-11-17')).toEqual([exception])
    expect(maxExceptionDays).toBe(31)
  })
})
