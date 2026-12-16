// BI's two session cookies: a short-lived access token and a long-lived refresh token.
// - HttpOnly: the page's scripts can't read them.
// - Secure: they travel only over HTTPS.
// - SameSite=Lax: other sites' requests carry them only when someone follows a plain link.
// - The __Host- prefix: only BI's own address can set them, never another subdomain or an http page.
import type { Tokens } from './supabase-auth.js'

export const accessCookie = '__Host-bi-access'
export const refreshCookie = '__Host-bi-refresh'

/** How long someone stays signed in without using BI. Every refresh starts it again. */
export const refreshLifetimeSeconds = 30 * 24 * 60 * 60

const attributes = 'Path=/; HttpOnly; Secure; SameSite=Lax'

// Browsers drop a cookie over about 4 KB, and tokens are letters, digits, dots, dashes and underscores.
const maxValueLength = 3800
const tokenShape = /^[A-Za-z0-9._-]+$/

export type SessionCookies = {
  readonly access: string | undefined
  readonly refresh: string | undefined
  /** A session cookie was there but unusable: the wrong shape, or sent twice. */
  readonly broken: boolean
}

const usable = (value: string) => value.length > 0 && value.length <= maxValueLength && tokenShape.test(value)

export function readSessionCookies(header: string | undefined): SessionCookies {
  const found = new Map<string, string[]>()
  for (const pair of (header ?? '').split(';')) {
    const at = pair.indexOf('=')
    if (at < 0) continue
    const name = pair.slice(0, at).trim()
    if (name !== accessCookie && name !== refreshCookie) continue
    found.set(name, [...(found.get(name) ?? []), pair.slice(at + 1).trim()])
  }

  let broken = false
  const only = (name: string): string | undefined => {
    const values = found.get(name)
    if (values === undefined) return undefined
    // Two cookies with one name means something else set one. Trust neither.
    const [value] = values
    if (values.length !== 1 || value === undefined || !usable(value)) {
      broken = true
      return undefined
    }
    return value
  }

  const access = only(accessCookie)
  const refresh = only(refreshCookie)
  return { access, refresh, broken }
}

function checked(value: string): string {
  if (!usable(value)) throw new Error('Supabase Auth returned a token that can\'t go in a cookie.')
  return value
}

/** The cookies that keep someone signed in. */
export function sessionCookies(tokens: Tokens): string[] {
  const accessLifetime = Math.max(0, Math.floor(tokens.expiresIn))
  return [
    `${accessCookie}=${checked(tokens.accessToken)}; ${attributes}; Max-Age=${accessLifetime}`,
    `${refreshCookie}=${checked(tokens.refreshToken)}; ${attributes}; Max-Age=${refreshLifetimeSeconds}`,
  ]
}

/** The cookies that sign someone out of this browser. */
export function clearedCookies(): string[] {
  return [`${accessCookie}=; ${attributes}; Max-Age=0`, `${refreshCookie}=; ${attributes}; Max-Age=0`]
}
