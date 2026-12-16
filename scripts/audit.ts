// The package audit's rules. scripts/audit-run.ts runs it (npm run audit:packages [folder]). Like
// `npm audit --audit-level=high`, it fails on any high or critical advisory (or one of a severity it
// doesn't know), except one listed in audit-exceptions.json for that package, until that exception's
// expiry date. An exception that has expired, one that's malformed or dated ahead, and an audit that
// can't be read all fail too. It uses no packages.

export type Exception = {
  /** The advisory's GitHub id, such as GHSA-fc5q-39xc-vjpf. */
  readonly advisory: string
  readonly package: string
  /** Why it's safe to accept for now. */
  readonly reason: string
  /** Who accepted it: always Sahor, who approves every exception. */
  readonly by: string
  /** YYYY-MM-DD. */
  readonly accepted: string
  /** YYYY-MM-DD: the last day it's accepted, at most 31 days after `accepted`. */
  readonly expires: string
}

export type Verdict = { readonly ok: boolean; readonly lines: readonly string[] }

/** The longest an exception may last before it's looked at again. */
export const maxExceptionDays = 31

/** The severities that pass, as with --audit-level=high. Any other, unknown ones included, fails. */
const passing = new Set(['info', 'low', 'moderate'])
const advisoryId = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/
const day = /^\d{4}-\d{2}-\d{2}$/

const daysBetween = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000
const validDay = (text: unknown): text is string =>
  typeof text === 'string' && day.test(text) && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text

/**
 * Checks the exceptions file. Throws, naming the problem, if it's wrong: an exception must be accepted
 * by Sahor, not dated after `today` (YYYY-MM-DD), and last at most maxExceptionDays.
 */
export function readExceptions(json: unknown, today: string): Exception[] {
  const list = (json as { exceptions?: unknown } | null)?.exceptions
  if (!Array.isArray(list)) throw new Error('audit-exceptions.json must hold { "exceptions": [...] }.')
  return list.map((item: unknown, i) => {
    const entry = (item ?? {}) as Record<string, unknown>
    const keys = ['advisory', 'package', 'reason', 'by', 'accepted', 'expires']
    if (typeof item !== 'object' || item === null || Object.keys(entry).some((key) => !keys.includes(key))) {
      throw new Error(`Exception ${i + 1} must have exactly these fields: ${keys.join(', ')}.`)
    }
    const { advisory, package: name, reason, by, accepted, expires } = entry
    if (typeof advisory !== 'string' || !advisoryId.test(advisory)) throw new Error(`Exception ${i + 1}: advisory must be a GHSA id.`)
    if (typeof name !== 'string' || name === '') throw new Error(`Exception ${i + 1}: package is missing.`)
    if (typeof reason !== 'string' || reason.length < 20) throw new Error(`Exception ${i + 1}: give a reason.`)
    if (by !== 'Sahor') throw new Error(`Exception ${i + 1}: only Sahor accepts an exception.`)
    if (!validDay(accepted) || !validDay(expires)) throw new Error(`Exception ${i + 1}: accepted and expires must be dates, YYYY-MM-DD.`)
    if (accepted > today) throw new Error(`Exception ${i + 1}: it's dated ${accepted}, after today.`)
    const length = daysBetween(accepted, expires)
    if (length < 0 || length > maxExceptionDays) {
      throw new Error(`Exception ${i + 1}: it may last at most ${maxExceptionDays} days from when it was accepted.`)
    }
    return { advisory, package: name, reason, by, accepted, expires }
  })
}

type Advisory = { readonly id: string; readonly name: string; readonly title: string; readonly severity: string }

/** Text from the report or the file, made safe to print: one line, no control characters. */
const plain = (text: string) =>
  [...text]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0
      return code < 32 || code === 127 ? ' ' : character
    })
    .join('')
    .slice(0, 300)

/** Every advisory in an `npm audit --json` report (auditReportVersion 2), once for each package it's in. */
function advisories(report: unknown): Advisory[] | null {
  const vulnerabilities = (report as { auditReportVersion?: unknown; vulnerabilities?: unknown } | null)?.vulnerabilities
  if ((report as { auditReportVersion?: unknown } | null)?.auditReportVersion !== 2) return null
  if (typeof vulnerabilities !== 'object' || vulnerabilities === null) return null
  const found = new Map<string, Advisory>()
  for (const vulnerability of Object.values(vulnerabilities as Record<string, { via?: unknown }>)) {
    if (!Array.isArray(vulnerability?.via)) return null
    // An entry names either an advisory (an object) or another package it gets one through (a name).
    for (const via of vulnerability.via as unknown[]) {
      if (typeof via === 'string') continue
      const { url, name, title, severity } = (via ?? {}) as Record<string, unknown>
      if (typeof url !== 'string' || typeof severity !== 'string') return null
      const id = /\/advisories\/(GHSA-[a-z0-9-]+)$/.exec(url)?.[1] ?? url
      found.set(`${id} ${String(name)}`, { id, name: String(name), title: String(title), severity })
    }
  }
  return [...found.values()]
}

/**
 * Whether the audit passes, and what to print. `today` is YYYY-MM-DD, in UTC. `noteUnused` says which
 * exceptions no longer match anything: only for the app's own packages, since the exceptions are
 * shared with the processor's, which may never have had the package.
 */
export function judge(report: unknown, exceptions: readonly Exception[], today: string, noteUnused = true): Verdict {
  const lines: string[] = []
  let ok = true
  const found = advisories(report)
  if (found === null) return { ok: false, lines: ['npm audit\'s report couldn\'t be read, so nothing was checked.'] }
  for (const exception of exceptions) {
    if (today > exception.expires) {
      ok = false
      lines.push(`EXPIRED on ${exception.expires}: the exception for ${exception.advisory} (${plain(exception.package)}). Fix it, or ask Sahor to accept it again.`)
    }
  }
  const covers = (exception: Exception, advisory: Advisory) => exception.advisory === advisory.id && exception.package === advisory.name
  for (const advisory of found) {
    if (passing.has(advisory.severity)) continue
    const what = `${plain(advisory.severity)}, ${plain(advisory.id)} in ${plain(advisory.name)}`
    const exception = exceptions.find((candidate) => covers(candidate, advisory))
    if (exception === undefined) {
      ok = false
      lines.push(`FAILS: ${what}: ${plain(advisory.title)}`)
    } else if (today <= exception.expires) {
      lines.push(`Accepted until ${exception.expires} (${plain(exception.by)}): ${what}. ${plain(exception.reason)}`)
    }
  }
  for (const exception of noteUnused ? exceptions : []) {
    if (!found.some((advisory) => covers(exception, advisory))) {
      lines.push(`No longer needed: the exception for ${exception.advisory} (${plain(exception.package)}). Remove it from audit-exceptions.json.`)
    }
  }
  if (ok) lines.push('No high or critical advisories but those accepted.')
  return { ok, lines }
}
