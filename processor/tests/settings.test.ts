import { describe, expect, it } from 'vitest'
import { callerAllowed, loadSettings } from '../src/settings.js'
import { account } from './pictures.js'

const staging = '1'.repeat(64)
const production = '2'.repeat(64)

describe('settings', () => {
  it('is null until there is a secret and the account id', () => {
    expect(loadSettings({})).toBeNull()
    expect(loadSettings({ STAGING_SECRET: staging })).toBeNull()
    expect(loadSettings({ R2_ACCOUNT_ID: account })).toBeNull()
    expect(loadSettings({ STAGING_SECRET: '', R2_ACCOUNT_ID: account })).toBeNull()
    expect(loadSettings({ STAGING_SECRET: staging, R2_ACCOUNT_ID: account })).not.toBeNull()
  })

  it('refuses to start with a malformed setting', () => {
    expect(() => loadSettings({ STAGING_SECRET: 'short', R2_ACCOUNT_ID: account })).toThrow('STAGING_SECRET')
    expect(() => loadSettings({ PRODUCTION_SECRET: 'A'.repeat(64), R2_ACCOUNT_ID: account })).toThrow('PRODUCTION_SECRET')
    expect(() => loadSettings({ STAGING_SECRET: staging, R2_ACCOUNT_ID: 'acct' })).toThrow('R2_ACCOUNT_ID')
    expect(() => loadSettings({ STAGING_SECRET: staging, PRODUCTION_SECRET: staging, R2_ACCOUNT_ID: account })).toThrow('differ')
  })

  it('lets in a caller with either secret, and nobody else', () => {
    const settings = loadSettings({ STAGING_SECRET: staging, PRODUCTION_SECRET: production, R2_ACCOUNT_ID: account })!
    expect(callerAllowed(`Bearer ${staging}`, settings)).toBe(true)
    expect(callerAllowed(`Bearer ${production}`, settings)).toBe(true)
    for (const header of [null, '', staging, `Bearer ${staging} `, `bearer ${staging}`, `Bearer ${'3'.repeat(64)}`, `Bearer ${'x'.repeat(400)}`]) {
      expect(callerAllowed(header, settings)).toBe(false)
    }
  })
})
