import { describe, expect, it } from 'vitest'
import { loadSettings, serverSettingNames, stagingSupabaseProject } from '../../src/server/settings.js'

const origins = (env: Record<string, string>) => [...loadSettings(env).allowedOrigins].sort()

describe('loadSettings', () => {
  it('on this machine, takes writes from the local development server only', () => {
    expect(origins({})).toEqual(['http://localhost:5173'])
  })

  it('on a preview, takes writes from that deployment and its branch address, not production', () => {
    expect(
      origins({
        VERCEL_ENV: 'preview',
        VERCEL_URL: 'borrowed-instruction-abc123-team.vercel.app',
        VERCEL_BRANCH_URL: 'borrowed-instruction-git-api-shell-team.vercel.app',
        VERCEL_PROJECT_PRODUCTION_URL: 'borrowed-instruction.vercel.app',
      }),
    ).toEqual([
      'https://borrowed-instruction-abc123-team.vercel.app',
      'https://borrowed-instruction-git-api-shell-team.vercel.app',
    ])
  })

  it('on production, also takes writes from the production address', () => {
    expect(
      origins({
        VERCEL_ENV: 'production',
        VERCEL_URL: 'borrowed-instruction-abc123-team.vercel.app',
        VERCEL_PROJECT_PRODUCTION_URL: 'borrowed-instruction.vercel.app',
      }),
    ).toEqual(['https://borrowed-instruction-abc123-team.vercel.app', 'https://borrowed-instruction.vercel.app'])
  })

  it('treats an empty setting as not set', () => {
    expect(origins({ VERCEL_ENV: 'preview', VERCEL_URL: 'a.vercel.app', VERCEL_BRANCH_URL: '' })).toEqual([
      'https://a.vercel.app',
    ])
  })

  it('ignores settings it does not read', () => {
    expect(origins({ PATH: '/usr/bin', HOME: '/Users/someone' })).toEqual(['http://localhost:5173'])
  })

  it.each([
    ['a deployment without its address', { VERCEL_ENV: 'preview' }],
    ['production without its address', { VERCEL_ENV: 'production', VERCEL_URL: 'a.vercel.app' }],
    ['an unknown environment', { VERCEL_ENV: 'staging' }],
  ])('refuses to start with %s', (_case, env) => {
    expect(() => loadSettings(env)).toThrow("The API can't start")
  })

  it.each(['https://a.vercel.app', 'a.vercel.app/path', 'a.vercel.app:443', 'evil.example, a.vercel.app', 'A.vercel.app', 'localhost'])(
    'refuses the address %s, naming the setting but not its value',
    (value) => {
      expect(() => loadSettings({ VERCEL_ENV: 'preview', VERCEL_URL: value })).toThrow(
        "The API can't start. These settings are wrong: VERCEL_URL",
      )
      try {
        loadSettings({ VERCEL_ENV: 'preview', VERCEL_URL: value })
      } catch (error) {
        expect(String(error)).not.toContain(value)
      }
    },
  )

  it('lists every setting it reads', () => {
    expect([...serverSettingNames].sort()).toEqual([
      'CLOUDFLARE_PURGE_TOKEN',
      'CLOUDFLARE_ZONE_ID',
      'CRON_SECRET',
      'DATABASE_URL',
      'IMAGE_HOST',
      'JOBS_DATABASE_URL',
      'PROCESSOR_SECRET',
      'PROCESSOR_URL',
      'R2_ACCESS_KEY_ID',
      'R2_ACCOUNT_ID',
      'R2_BUCKET_EVIDENCE',
      'R2_BUCKET_ORIGINALS',
      'R2_BUCKET_RECORD',
      'R2_BUCKET_WEB',
      'R2_SECRET_ACCESS_KEY',
      'SUPABASE_SECRET_KEY',
      'SUPABASE_URL',
      'VERCEL_BRANCH_URL',
      'VERCEL_ENV',
      'VERCEL_PROJECT_PRODUCTION_URL',
      'VERCEL_URL',
    ])
  })
})

describe('the link to Supabase', () => {
  // Made-up values, shaped like the real ones, on staging's project, since they run as a preview.
  const linked = {
    SUPABASE_URL: `https://${stagingSupabaseProject}.supabase.co`,
    // Built from parts, so it doesn't look like a real key to the secret scan.
    SUPABASE_SECRET_KEY: ['sb', 'secret', 'example_only_value'].join('_'),
    DATABASE_URL: `postgresql://bi_app.${stagingSupabaseProject}:made-up@aws-0-eu-west-2.pooler.supabase.com:6543/postgres`,
  }
  const preview = { VERCEL_ENV: 'preview', VERCEL_URL: 'a.vercel.app' }

  it('is off when none of its settings are there', () => {
    expect(loadSettings(preview).supabase).toBeNull()
  })

  it('is on when all three are there', () => {
    expect(loadSettings({ ...preview, ...linked }).supabase).toEqual({
      url: `https://${stagingSupabaseProject}.supabase.co`,
      secretKey: linked.SUPABASE_SECRET_KEY,
      databaseUrl: linked.DATABASE_URL,
    })
  })

  it('refuses to start with only some of them, naming the missing ones', () => {
    expect(() => loadSettings({ ...preview, SUPABASE_URL: linked.SUPABASE_URL })).toThrow(
      'These settings go together, and these are missing: SUPABASE_SECRET_KEY, DATABASE_URL',
    )
  })

  it.each([
    ['postgres, the owner', 'postgresql://postgres:made-up@db.example.supabase.co:5432/postgres'],
    ['postgres through the pooler', 'postgresql://postgres.abcdefghijklmnop:made-up@pooler.example.com:6543/postgres'],
    ['a role named like bi_app', 'postgresql://bi_app_admin:made-up@pooler.example.com:6543/postgres'],
    ['not a database address', 'https://bi_app@example.com'],
    ['bi_app, with its own encryption setting', 'postgresql://bi_app.abcdefghijklmnop:made-up@pooler.example.com:6543/postgres?sslmode=disable'],
  ])('refuses a database address that logs in as %s, without showing it', (_case, value) => {
    const attempt = () => loadSettings({ ...preview, ...linked, DATABASE_URL: value })
    expect(attempt).toThrow('These settings are wrong: DATABASE_URL')
    try {
      attempt()
    } catch (error) {
      expect(String(error)).not.toContain('made-up')
    }
  })

  it.each([
    ['plain http on a deployment', 'http://abcdefghijklmnop.supabase.co'],
    ['a path', 'https://abcdefghijklmnop.supabase.co/auth/v1'],
    ['a user name', 'https://someone@abcdefghijklmnop.supabase.co'],
  ])('refuses a Supabase address with %s', (_case, value) => {
    expect(() => loadSettings({ ...preview, ...linked, SUPABASE_URL: value })).toThrow('SUPABASE_URL')
  })

  it('refuses a publishable or legacy key where the secret key goes', () => {
    for (const key of ['sb_publishable_example_only', 'eyJhbGciOiJIUzI1NiJ9.e30.example']) {
      expect(() => loadSettings({ ...preview, ...linked, SUPABASE_SECRET_KEY: key })).toThrow('SUPABASE_SECRET_KEY')
    }
  })

  it('allows plain http only to the local Supabase on this machine', () => {
    const local = { ...linked, SUPABASE_URL: 'http://127.0.0.1:44321' }
    expect(loadSettings(local).supabase?.url).toBe('http://127.0.0.1:44321')
  })
})

describe('the outbox runner\'s settings', () => {
  const jobsUrl = 'postgresql://bi_jobs.abcdefghijklmnop:made-up@aws-0-eu-west-2.pooler.supabase.com:6543/postgres'
  const secret = 'a'.repeat(40)

  it('are off when neither is set, and both together when they are', () => {
    expect(loadSettings({}).runner).toBeNull()
    expect(loadSettings({ JOBS_DATABASE_URL: jobsUrl, CRON_SECRET: secret }).runner).toEqual({
      databaseUrl: jobsUrl,
      cronSecret: secret,
    })
  })

  it('refuse one without the other', () => {
    expect(() => loadSettings({ CRON_SECRET: secret })).toThrow('these are missing: JOBS_DATABASE_URL')
    expect(() => loadSettings({ JOBS_DATABASE_URL: jobsUrl })).toThrow('these are missing: CRON_SECRET')
  })

  it.each([
    ['logs in as bi_app', jobsUrl.replace('bi_jobs.', 'bi_app.')],
    ['logs in as postgres', jobsUrl.replace('bi_jobs.', 'postgres.')],
    ['carries settings after a ?', `${jobsUrl}?sslmode=disable`],
  ])('refuse a runner address that %s', (_case, value) => {
    expect(() => loadSettings({ JOBS_DATABASE_URL: value, CRON_SECRET: secret })).toThrow('These settings are wrong: JOBS_DATABASE_URL')
  })

  it.each([['too short', 'short'], ['with other characters', `${'a'.repeat(32)} x`]])('refuse a secret %s', (_case, value) => {
    expect(() => loadSettings({ JOBS_DATABASE_URL: jobsUrl, CRON_SECRET: value })).toThrow('These settings are wrong: CRON_SECRET')
  })
})

describe('Cloudflare R2\'s settings, and the image address\'s', () => {
  // Made up, in the shapes Cloudflare gives.
  const r2 = {
    R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    R2_ACCESS_KEY_ID: 'fedcba9876543210fedcba9876543210',
    R2_SECRET_ACCESS_KEY: 'ab'.repeat(32),
    R2_BUCKET_ORIGINALS: 'bi-staging-originals',
    R2_BUCKET_WEB: 'bi-staging-web',
    R2_BUCKET_EVIDENCE: 'bi-staging-evidence',
    R2_BUCKET_RECORD: 'bi-staging-record',
  }
  const images = {
    IMAGE_HOST: 'img-staging.borrowedinstruction.com',
    CLOUDFLARE_ZONE_ID: '89abcdef0123456789abcdef01234567',
    // A token in Cloudflare's newer shape: a prefix, 40 characters and a checksum.
    CLOUDFLARE_PURGE_TOKEN: `cfat_${'Q7'.repeat(20)}abc123`,
  }
  const both = { ...r2, ...images }

  it('are off when none is set, and all ten together when they are', () => {
    expect(loadSettings({}).storage).toBeNull()
    expect(loadSettings({}).images).toBeNull()
    const loaded = loadSettings(both)
    expect(loaded.storage).toEqual({
      accountId: r2.R2_ACCOUNT_ID,
      accessKeyId: r2.R2_ACCESS_KEY_ID,
      secretAccessKey: r2.R2_SECRET_ACCESS_KEY,
      buckets: {
        originals: 'bi-staging-originals',
        web: 'bi-staging-web',
        evidence: 'bi-staging-evidence',
        record: 'bi-staging-record',
      },
    })
    expect(loaded.images).toEqual({
      host: 'img-staging.borrowedinstruction.com',
      zoneId: images.CLOUDFLARE_ZONE_ID,
      purgeToken: images.CLOUDFLARE_PURGE_TOKEN,
    })
    // An older token: 40 letters and digits.
    expect(loadSettings({ ...both, CLOUDFLARE_PURGE_TOKEN: 'a1B2'.repeat(10) }).images?.purgeToken).toBe('a1B2'.repeat(10))
  })

  it('refuse some without the rest, naming what\'s missing and no values', () => {
    const { R2_SECRET_ACCESS_KEY: _secret, R2_BUCKET_RECORD: _record, ...some } = both
    expect(() => loadSettings(some)).toThrow('these are missing: R2_SECRET_ACCESS_KEY, R2_BUCKET_RECORD')
    const { CLOUDFLARE_PURGE_TOKEN: _token, ...noToken } = both
    expect(() => loadSettings(noToken)).toThrow('these are missing: CLOUDFLARE_PURGE_TOKEN')
  })

  it('refuse R2 without the image address, and the image address without R2', () => {
    // Files public at the image address must be clearable from Cloudflare\'s cache when they\'re taken down.
    expect(() => loadSettings(r2)).toThrow(
      'R2 and the image address go together, and these are missing: IMAGE_HOST, CLOUDFLARE_ZONE_ID, CLOUDFLARE_PURGE_TOKEN',
    )
    expect(() => loadSettings(images)).toThrow('R2 and the image address go together, and these are missing: R2_ACCOUNT_ID')
  })

  it('let the image host alone through on this machine, for the screens, and nowhere else', () => {
    const local = loadSettings({ IMAGE_HOST: images.IMAGE_HOST })
    expect(local.imageHost).toBe('img-staging.borrowedinstruction.com')
    expect(local.images).toBeNull()
    expect(local.storage).toBeNull()
    expect(loadSettings(both).imageHost).toBe('img-staging.borrowedinstruction.com')
    expect(loadSettings({}).imageHost).toBeNull()
    // A deployment needs all ten or none: the host alone would show files nothing can clear.
    const preview = { VERCEL_ENV: 'preview', VERCEL_URL: 'bi-git-x.vercel.app' }
    expect(() => loadSettings({ ...preview, IMAGE_HOST: images.IMAGE_HOST })).toThrow(
      'these are missing: CLOUDFLARE_ZONE_ID, CLOUDFLARE_PURGE_TOKEN',
    )
    // With R2 on this machine, the image address's settings are all needed too.
    expect(() => loadSettings({ ...r2, IMAGE_HOST: images.IMAGE_HOST })).toThrow(
      'these are missing: CLOUDFLARE_ZONE_ID, CLOUDFLARE_PURGE_TOKEN',
    )
  })

  it('refuse the same bucket twice, so the public one never doubles as a private one', () => {
    expect(() => loadSettings({ ...both, R2_BUCKET_ORIGINALS: 'bi-staging-web' })).toThrow('must be different')
  })

  it.each([
    ['R2_ACCOUNT_ID', 'not-an-id'],
    ['R2_BUCKET_WEB', 'Has Spaces'],
    ['R2_BUCKET_WEB', 'bucket/../other'],
    ['R2_SECRET_ACCESS_KEY', 'short'],
    // Only BI's own image hosts, the ones the page's security policy allows.
    ['IMAGE_HOST', 'img.example.com'],
    ['IMAGE_HOST', 'https://img-staging.borrowedinstruction.com'],
    ['IMAGE_HOST', 'img-staging.borrowedinstruction.com/w1'],
    ['CLOUDFLARE_ZONE_ID', 'not-a-zone'],
    ['CLOUDFLARE_ZONE_ID', '89ABCDEF0123456789ABCDEF01234567'],
    ['CLOUDFLARE_PURGE_TOKEN', 'too-short'],
    ['CLOUDFLARE_PURGE_TOKEN', `${'a'.repeat(40)} x`],
  ])('refuse a wrong %s without repeating it', (name, value) => {
    expect(() => loadSettings({ ...both, [name]: value })).toThrow(`These settings are wrong: ${name}`)
    try {
      loadSettings({ ...both, [name]: value })
    } catch (error) {
      expect(String(error)).not.toContain(value)
    }
  })
})

describe('the picture processor\'s settings', () => {
  // A made-up secret, shaped like the real one.
  const secret = 'e'.repeat(64)

  it('are off when neither is set, and both together when they are', () => {
    expect(loadSettings({}).processor).toBeNull()
    expect(loadSettings({ PROCESSOR_URL: 'https://bi-processor.vercel.app', PROCESSOR_SECRET: secret }).processor).toEqual({
      url: 'https://bi-processor.vercel.app',
      secret,
    })
    expect(loadSettings({ PROCESSOR_URL: 'https://bi-processor.vercel.app/', PROCESSOR_SECRET: secret }).processor?.url).toBe(
      'https://bi-processor.vercel.app',
    )
  })

  it('refuse one without the other, naming what\'s missing and no values', () => {
    expect(() => loadSettings({ PROCESSOR_SECRET: secret })).toThrow('PROCESSOR_URL')
    expect(() => loadSettings({ PROCESSOR_SECRET: secret })).not.toThrow(secret)
    expect(() => loadSettings({ PROCESSOR_URL: 'https://bi-processor.vercel.app' })).toThrow('PROCESSOR_SECRET')
  })

  it('take only an https address with nothing after the host, and a secret of 64 hex digits', () => {
    for (const url of [
      'http://bi-processor.vercel.app',
      'https://bi-processor.vercel.app/api',
      'https://bi-processor.vercel.app?x=1',
      'https://user:pass@bi-processor.vercel.app',
      'https://bi-processor.vercel.app:8443',
      'bi-processor.vercel.app',
    ]) {
      expect(() => loadSettings({ PROCESSOR_URL: url, PROCESSOR_SECRET: secret })).toThrow('PROCESSOR_URL')
    }
    expect(() => loadSettings({ PROCESSOR_URL: 'https://bi-processor.vercel.app', PROCESSOR_SECRET: 'short' })).toThrow('PROCESSOR_SECRET')
  })
})

describe('each environment keeps to its own (pull request 23)', () => {
  // Made up, in the shapes the services give. Production's project is made up; staging's is its own.
  const productionProject = 'abcdefghijklmnopqrst'
  const pooler = 'aws-0-eu-west-2.pooler.supabase.com:6543/postgres'
  const supabaseOf = (project: string) => ({
    SUPABASE_URL: `https://${project}.supabase.co`,
    SUPABASE_SECRET_KEY: ['sb', 'secret', 'example_only_value'].join('_'),
    DATABASE_URL: `postgresql://bi_app.${project}:made-up@${pooler}`,
  })
  const runnerOf = (project: string) => ({
    JOBS_DATABASE_URL: `postgresql://bi_jobs.${project}:made-up@${pooler}`,
    CRON_SECRET: 'a'.repeat(40),
  })
  const r2 = (prefix: string) => ({
    R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
    R2_ACCESS_KEY_ID: 'fedcba9876543210fedcba9876543210',
    R2_SECRET_ACCESS_KEY: 'ab'.repeat(32),
    R2_BUCKET_ORIGINALS: `${prefix}originals`,
    R2_BUCKET_WEB: `${prefix}web`,
    R2_BUCKET_EVIDENCE: `${prefix}evidence`,
    R2_BUCKET_RECORD: `${prefix}record`,
  })
  const images = (host: string) => ({
    IMAGE_HOST: host,
    CLOUDFLARE_ZONE_ID: '89abcdef0123456789abcdef01234567',
    CLOUDFLARE_PURGE_TOKEN: `cfat_${'Q7'.repeat(20)}abc123`,
  })
  const processor = { PROCESSOR_URL: 'https://bi-processor.vercel.app', PROCESSOR_SECRET: 'e'.repeat(64) }
  const productionApp = {
    VERCEL_ENV: 'production',
    VERCEL_URL: 'borrowed-instruction-abc123-team.vercel.app',
    VERCEL_PROJECT_PRODUCTION_URL: 'borrowedinstruction.com',
  }
  const previewApp = { VERCEL_ENV: 'preview', VERCEL_URL: 'borrowed-instruction-git-x-team.vercel.app' }
  const production = {
    ...productionApp,
    ...supabaseOf(productionProject),
    ...runnerOf(productionProject),
    ...r2('bi-production-'),
    ...images('img.borrowedinstruction.com'),
    ...processor,
  }
  const staging = {
    ...previewApp,
    ...supabaseOf(stagingSupabaseProject),
    ...runnerOf(stagingSupabaseProject),
    ...r2('bi-staging-'),
    ...images('img-staging.borrowedinstruction.com'),
    ...processor,
  }

  it('lets production start with all its settings, and takes writes from borrowedinstruction.com', () => {
    const loaded = loadSettings(production)
    expect(loaded.imageHost).toBe('img.borrowedinstruction.com')
    expect(loaded.storage?.buckets.web).toBe('bi-production-web')
    expect([...loaded.allowedOrigins]).toContain('https://borrowedinstruction.com')
    expect(loadSettings(staging).imageHost).toBe('img-staging.borrowedinstruction.com')
  })

  it('keeps production\'s image address to production, and staging\'s to everywhere else', () => {
    expect(() => loadSettings({ ...production, ...images('img-staging.borrowedinstruction.com') })).toThrow(
      "This setting belongs to staging: IMAGE_HOST",
    )
    expect(() => loadSettings({ ...staging, ...images('img.borrowedinstruction.com') })).toThrow(
      "This setting belongs to production: IMAGE_HOST",
    )
    // On this machine too, alone (for the screens) or with R2.
    expect(() => loadSettings({ IMAGE_HOST: 'img.borrowedinstruction.com' })).toThrow('This setting belongs to production: IMAGE_HOST')
    expect(() => loadSettings({ ...r2('bi-staging-'), ...images('img.borrowedinstruction.com') })).toThrow(
      'This setting belongs to production: IMAGE_HOST',
    )
  })

  it('keeps production\'s buckets to production, and staging\'s to everywhere else, naming each wrong one', () => {
    expect(() => loadSettings({ ...production, R2_BUCKET_EVIDENCE: 'bi-staging-evidence' })).toThrow(
      "These buckets aren't production's (bi-production-…): R2_BUCKET_EVIDENCE",
    )
    expect(() => loadSettings({ ...staging, ...r2('bi-production-') })).toThrow(
      "These buckets aren't staging's (bi-staging-…): R2_BUCKET_ORIGINALS, R2_BUCKET_WEB, R2_BUCKET_EVIDENCE, R2_BUCKET_RECORD",
    )
    expect(() => loadSettings({ ...r2('other-'), ...images('img-staging.borrowedinstruction.com') })).toThrow("aren't staging's")
    // Each by its exact name: two swapped would put evidence in the unlocked originals bucket.
    expect(() =>
      loadSettings({ ...production, R2_BUCKET_ORIGINALS: 'bi-production-evidence', R2_BUCKET_EVIDENCE: 'bi-production-originals' }),
    ).toThrow("These buckets aren't production's (bi-production-…): R2_BUCKET_ORIGINALS, R2_BUCKET_EVIDENCE")
    expect(() => loadSettings({ ...production, R2_BUCKET_WEB: 'bi-production-web2' })).toThrow('R2_BUCKET_WEB')
  })

  it('needs one Supabase project behind a deployment\'s address and both its logins', () => {
    const other = 'zyxwvutsrqponmlkjihg'
    expect(() => loadSettings({ ...production, SUPABASE_URL: `https://${other}.supabase.co` })).toThrow(
      'These settings must name one Supabase project: SUPABASE_URL, DATABASE_URL, JOBS_DATABASE_URL',
    )
    expect(() => loadSettings({ ...staging, JOBS_DATABASE_URL: runnerOf(other).JOBS_DATABASE_URL })).toThrow(
      'must name one Supabase project',
    )
    // A login without its project, as only this machine's database takes.
    expect(() => loadSettings({ ...staging, DATABASE_URL: 'postgresql://bi_app:made-up@db.example.com:5432/postgres' })).toThrow(
      'must name one Supabase project',
    )
    // An address that isn't Supabase's own.
    expect(() => loadSettings({ ...staging, SUPABASE_URL: 'https://auth.example.com' })).toThrow('must name one Supabase project')
    // A whole set swapped: staging's on production, or production's on a preview.
    expect(() => loadSettings({ ...production, ...supabaseOf(stagingSupabaseProject), ...runnerOf(stagingSupabaseProject) })).toThrow(
      "These settings name staging's Supabase project: SUPABASE_URL, DATABASE_URL, JOBS_DATABASE_URL",
    )
    expect(() => loadSettings({ ...staging, ...supabaseOf(productionProject), ...runnerOf(productionProject) })).toThrow(
      "These settings don't name staging's Supabase project: SUPABASE_URL, DATABASE_URL, JOBS_DATABASE_URL",
    )
    // This machine's local Supabase has no project in its names.
    expect(
      loadSettings({
        SUPABASE_URL: 'http://127.0.0.1:44321',
        SUPABASE_SECRET_KEY: supabaseOf(productionProject).SUPABASE_SECRET_KEY,
        DATABASE_URL: 'postgresql://bi_app:made-up@127.0.0.1:44322/postgres',
      }).supabase,
    ).not.toBeNull()
  })

  it('lets production have every setting or none, naming what\'s missing and no values', () => {
    // None: as before the alpha, when the screens say BI can't be reached.
    expect(loadSettings(productionApp).supabase).toBeNull()
    const { PROCESSOR_URL: _url, PROCESSOR_SECRET: _secret, JOBS_DATABASE_URL: _jobs, CRON_SECRET: _cron, ...noProcessor } = production
    expect(() => loadSettings(noProcessor)).toThrow(
      'Production needs every setting or none, and these are missing: JOBS_DATABASE_URL, CRON_SECRET, PROCESSOR_URL, PROCESSOR_SECRET',
    )
    expect(() => loadSettings({ ...productionApp, ...supabaseOf(productionProject) })).toThrow('Production needs every setting or none')
    try {
      loadSettings(noProcessor)
    } catch (error) {
      expect(String(error)).not.toContain('made-up')
    }
    // A preview may still leave groups out.
    expect(loadSettings({ ...previewApp, ...supabaseOf(stagingSupabaseProject) }).processor).toBeNull()
  })
})
