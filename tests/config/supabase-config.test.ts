// The local Supabase must be set up like staging and production where it matters for security.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { passwordRules } from '../../src/shared/account.js'

const configPath = fileURLToPath(new URL('../../supabase/config.toml', import.meta.url))

// Reads "key = value" lines under each [section]. Enough for the few settings checked here.
function readSettings(text: string): Map<string, string> {
  const settings = new Map<string, string>()
  let section = ''
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    const header = /^\[([^\]]+)\]$/.exec(line)
    if (header?.[1]) {
      section = header[1]
      continue
    }
    const setting = /^([a-z_]+)\s*=\s*(.+)$/.exec(line)
    if (setting?.[1] && setting[2]) settings.set(`${section}.${setting[1]}`, setting[2])
  }
  return settings
}

const settings = readSettings(readFileSync(configPath, 'utf8'))

describe('supabase/config.toml', () => {
  it('keeps the Data API off, so the browser can never query the database', () => {
    expect(settings.get('api.enabled')).toBe('false')
  })

  it('doesn\'t open new tables to the Data API\'s roles', () => {
    expect(settings.get('api.auto_expose_new_tables')).toBe('false')
  })

  it('keeps sign-ups off: in the alpha, accounts come only from invites', () => {
    expect(settings.get('auth.enable_signup')).toBe('false')
    expect(settings.get('auth.enable_anonymous_sign_ins')).toBe('false')
  })

  it('asks for passwords as long as the API does, and leaves the current-password check to BI', () => {
    expect(settings.get('auth.minimum_password_length')).toBe(String(passwordRules.minCharacters))
    expect(settings.get('auth.email.secure_password_change')).toBe('false')
  })

  it('takes codes from an authenticator app, and no other second step', () => {
    expect(settings.get('auth.mfa.totp.enroll_enabled')).toBe('true')
    expect(settings.get('auth.mfa.totp.verify_enabled')).toBe('true')
    for (const other of ['phone', 'web_authn']) {
      expect(settings.get(`auth.mfa.${other}.enroll_enabled`) ?? 'false', other).toBe('false')
      expect(settings.get(`auth.mfa.${other}.verify_enabled`) ?? 'false', other).toBe('false')
    }
  })

  it('uses ports below the range macOS lends to apps for outgoing connections', () => {
    // From 49152 up, any app's connection can take a port first and stop Supabase starting.
    const ports = [...settings.entries()]
      .filter(([name]) => /(^|\.)(port|shadow_port)$/.test(name))
      .map(([name, value]) => [name, Number(value)] as const)
    expect(ports.length).toBeGreaterThan(4)
    expect(ports.filter(([, port]) => !(port > 1024 && port < 49152))).toEqual([])
  })

  it('sends email links to BI\'s own page, with the token after the #', () => {
    expect(settings.get('auth.site_url')).toBe('"http://localhost:5173"')
    for (const kind of ['invite', 'recovery']) {
      const path = settings.get(`auth.email.template.${kind}.content_path`)?.replaceAll('"', '').replace('./supabase/', '')
      const template = readFileSync(fileURLToPath(new URL(`../../supabase/${path}`, import.meta.url)), 'utf8')
      expect(template, kind).toContain(`{{ .SiteURL }}/confirm#token_hash={{ .TokenHash }}&amp;type=${kind}`)
    }
  })

  it('runs no Supabase services BI doesn\'t use', () => {
    for (const service of ['realtime', 'storage', 'edge_runtime']) {
      expect(settings.get(`${service}.enabled`), service).toBe('false')
    }
  })
})
