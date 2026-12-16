import { X509Certificate } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { connectionFor } from '../../src/server/db/database.js'
import {
  supabaseRootCertificate,
  supabaseRootCertificateFingerprint,
} from '../../src/server/db/supabase-root-certificate.js'

describe('the database connection', () => {
  it('is encrypted anywhere but this machine, and the server must prove it\'s Supabase\'s', () => {
    const pooler = 'postgresql://bi_app.abcdefghijklmnop:made-up@aws-0-eu-west-2.pooler.supabase.com:6543/postgres'
    expect(connectionFor(pooler).ssl).toEqual({ ca: supabaseRootCertificate, rejectUnauthorized: true })
  })

  it('isn\'t encrypted to the local Supabase', () => {
    expect(connectionFor('postgresql://bi_app:made-up@127.0.0.1:44322/postgres').ssl).toBe(false)
  })

  it('refuses an address that tries to set its own encryption', () => {
    const pooler = 'postgresql://bi_app.abc:made-up@aws-0-eu-west-2.pooler.supabase.com:6543/postgres'
    expect(() => connectionFor(`${pooler}?sslmode=disable`)).toThrow('must not carry settings')
    expect(() => connectionFor(`${pooler}#sslmode=disable`)).toThrow('must not carry settings')
  })

  it.each(['127.1', '0x7f000001', '0.0.0.0', '127.0.0.1.example.com', 'localhost.example.com'])(
    'encrypts and checks %s, which only looks local',
    (host) => {
      expect(connectionFor(`postgresql://bi_app:made-up@${host}:6543/postgres`).ssl).not.toBe(false)
    },
  )
})

describe('Supabase\'s root certificate', () => {
  const certificate = new X509Certificate(supabaseRootCertificate)

  it('is the one whose fingerprint was checked', () => {
    expect(certificate.fingerprint256).toBe(supabaseRootCertificateFingerprint)
    expect(certificate.subject).toContain('CN=Supabase Root 2021 CA')
    expect(certificate.ca).toBe(true)
  })

  it('has more than 90 days left: replace it from Supabase\'s dashboard before then', () => {
    const daysLeft = (new Date(certificate.validTo).getTime() - Date.now()) / 86_400_000
    expect(daysLeft).toBeGreaterThan(90)
  })
})
