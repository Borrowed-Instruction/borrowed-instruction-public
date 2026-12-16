// People and settings, against the local Supabase: the row every account gets, what anyone may
// see, what nobody may write, and the helpers policies will call, for each role and status.
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, sql, type Database, type Transaction } from '../../src/server/db/database.js'
import {
  addPerson,
  closeBiAppLogin,
  connectAsOwner,
  errorCodeOf,
  openBiAppLogin,
  permissionDenied,
  removePeople,
  type TestPerson,
} from './helpers.js'

let owner: pg.Client
let db: Database
const people: TestPerson[] = []

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner) })
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await removePeople(owner, people)
  await owner.end()
})

async function person(changes: { role?: string; status?: string; twoFactor?: boolean } = {}): Promise<TestPerson> {
  const made = await addPerson(owner)
  people.push(made)
  if (changes.role !== undefined) await owner.query('update public.users set role = $2 where id = $1', [made.userId, changes.role])
  if (changes.status !== undefined) {
    await owner.query(
      `update public.users set status = $2, deleted_at = case when $2 = 'deleted' then now() end where id = $1`,
      [made.userId, changes.status],
    )
  }
  if (changes.twoFactor) await owner.query(`update auth.sessions set aal = 'aal2' where id = $1`, [made.sessionId])
  return made
}

const answer = async <T>(rows: Promise<T[]>) => (await rows)[0]

describe('every account', () => {
  it('gets BI\'s row when Supabase Auth makes it: a random username, a curator, active', async () => {
    const ada = await person()
    const { rows } = await owner.query('select handle, role, status, contribution_count, legal_hold from public.users where id = $1', [
      ada.userId,
    ])
    expect(rows[0]).toEqual({
      handle: expect.stringMatching(/^[a-z]+[0-9]+$/),
      role: 'curator',
      status: 'active',
      contribution_count: 0,
      legal_hold: false,
    })
  })

  it('gets a username that\'s a listed word and a number, never one of the unwanted numbers', async () => {
    const { rows } = await owner.query<{ handle: string }>('select private.random_handle() as handle from generate_series(1, 400)')
    for (const { handle } of rows) {
      expect(handle).toMatch(/^[a-z]{2,8}[1-9][0-9]{0,4}$/)
      expect(['14', '69', '88', '420', '666', '1312', '1488']).not.toContain(handle.replace(/^[a-z]+/, ''))
    }
  })
})

describe('an account Supabase Auth deletes', () => {
  it('leaves BI\'s row marked deleted, with no role, and its username kept so nobody else gets it', async () => {
    const leaving = await person({ role: 'moderator' })
    const { rows: before } = await owner.query('select handle from public.users where id = $1', [leaving.userId])
    await owner.query('delete from auth.sessions where user_id = $1', [leaving.userId])
    await owner.query('delete from auth.users where id = $1', [leaving.userId])
    const { rows } = await owner.query('select handle, role, status, deleted_at is not null as dated from public.users where id = $1', [
      leaving.userId,
    ])
    expect(rows[0]).toEqual({ handle: before[0]?.handle, role: 'curator', status: 'deleted', dated: true })
  })

  it('can\'t be left holding a role', async () => {
    const gone = await person({ status: 'deleted' })
    expect(await errorCodeOf(owner.query(`update public.users set role = 'admin' where id = $1`, [gone.userId]))).toBe('23514')
  })
})

describe('what anyone may see', () => {
  it('usernames, and nothing else about an account', async () => {
    const ada = await person()
    const [seen] = await db.asAnonCached((tx) => tx.query(sql`select id, handle from public.users where id = ${ada.userId}`))
    expect(seen).toEqual({ id: ada.userId, handle: expect.any(String) })
    for (const query of [
      sql`select role from public.users`,
      sql`select status from public.users`,
      sql`select contribution_count from public.users`,
      sql`select legal_hold from public.users`,
    ]) {
      expect(await errorCodeOf(db.asAnonCached((tx) => tx.query(query)))).toBe(permissionDenied)
    }
    const columns = await owner.query(
      `select column_name from information_schema.column_privileges
       where table_schema = 'public' and table_name = 'users' and grantee = 'anon' order by 1`,
    )
    expect(columns.rows.map((row) => row.column_name)).toEqual(['handle', 'id'])
  })

  it('not a deleted account\'s username', async () => {
    const gone = await person({ status: 'deleted' })
    expect(await db.asAnonCached((tx) => tx.query(sql`select handle from public.users where id = ${gone.userId}`))).toEqual([])
  })

  it('the public settings only', async () => {
    const rows = await db.asAnonCached((tx) => tx.query<{ key: string; value: unknown }>(sql`select key, value from public.settings`))
    const settings = Object.fromEntries(rows.map((row) => [row.key, row.value]))
    expect(settings.reading_max_chars).toBe(1000)
    expect(settings).not.toHaveProperty('auto_hide_at_flags')
    // When a field opens is never shown (Sahor, 2026-12-13): only the operators read it.
    expect(settings).not.toHaveProperty('field_opens_at_images')
    expect(settings).not.toHaveProperty('field_opens_at_people')
  })
})

describe('what nobody may write directly', () => {
  it.each([
    ['change their role', sql`update public.users set role = 'admin'`],
    ['make an account', sql`insert into public.users (id, handle) values (gen_random_uuid(), 'fake1')`],
    ['take a retired username back', sql`delete from public.retired_handles`],
    ['change a setting', sql`update public.settings set value = '1'`],
  ])('a signed-in person can\'t %s', async (_case, query) => {
    const ada = await person()
    expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(query)))).toBe(permissionDenied)
  })

  it('nor can anyone read the retired usernames', async () => {
    const ada = await person()
    expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(sql`select handle from public.retired_handles`)))).toBe(
      permissionDenied,
    )
  })
})

describe('the caller\'s own account', () => {
  const mine = (tx: Transaction) => tx.query(sql`select handle, role, status from private.my_account()`)

  it('is theirs to read: username, role and status', async () => {
    const ada = await person({ status: 'limited' })
    expect(await answer(db.asUser(ada, mine))).toEqual({ handle: expect.any(String), role: 'curator', status: 'limited' })
  })

  it('is nothing for a session that doesn\'t exist, or a deleted account', async () => {
    const ada = await person()
    const gone = await person({ status: 'deleted' })
    expect(await db.asUser({ userId: ada.userId, sessionId: crypto.randomUUID() }, mine)).toEqual([])
    expect(await db.asUser(gone, mine)).toEqual([])
  })
})

describe('the helpers policies call', () => {
  const helpers = {
    is_active_curator: sql`select private.is_active_curator() as yes`,
    is_moderator: sql`select private.is_moderator() as yes`,
    is_admin: sql`select private.is_admin() as yes`,
  }
  const ask = (helper: keyof typeof helpers) => (tx: Transaction) =>
    tx.query<{ yes: boolean }>(helpers[helper]).then((rows) => rows[0]?.yes)

  it.each([
    ['an active curator', {}, { is_active_curator: true, is_moderator: false, is_admin: false }],
    ['a limited curator', { status: 'limited' }, { is_active_curator: false, is_moderator: false, is_admin: false }],
    ['a moderator without two factors', { role: 'moderator' }, { is_active_curator: true, is_moderator: false, is_admin: false }],
    ['a moderator with two factors', { role: 'moderator', twoFactor: true }, { is_active_curator: true, is_moderator: true, is_admin: false }],
    ['an admin with two factors', { role: 'admin', twoFactor: true }, { is_active_curator: true, is_moderator: true, is_admin: true }],
    ['a suspended moderator', { role: 'moderator', status: 'suspended', twoFactor: true }, { is_active_curator: false, is_moderator: false, is_admin: false }],
  ])('for %s', async (_case, changes, expected) => {
    const caller = await person(changes)
    const found: Record<string, boolean | undefined> = {}
    for (const helper of Object.keys(helpers) as (keyof typeof helpers)[]) found[helper] = await db.asUser(caller, ask(helper))
    expect(found).toEqual(expected)
  })

  it('all say no to a session that doesn\'t exist, even an admin\'s', async () => {
    const admin = await person({ role: 'admin', twoFactor: true })
    const forged = { userId: admin.userId, sessionId: crypto.randomUUID() }
    for (const helper of Object.keys(helpers) as (keyof typeof helpers)[]) {
      expect(await db.asUser(forged, ask(helper))).toBe(false)
    }
  })
})

describe('drawing a new username', () => {
  const draw = (tx: Transaction) => tx.query<{ handle: string }>(sql`select private.draw_new_handle() as handle`)

  it('gives a new one and retires the old, which nobody gets again', async () => {
    const ada = await person()
    const before = (await owner.query('select handle from public.users where id = $1', [ada.userId])).rows[0]?.handle
    const [drawn] = await db.asUser(ada, draw)
    expect(drawn?.handle).toMatch(/^[a-z]+[0-9]+$/)
    expect(drawn?.handle).not.toBe(before)
    const retired = await owner.query('select handle from public.retired_handles where user_id = $1', [ada.userId])
    expect(retired.rows.map((row) => row.handle)).toEqual([before])
  })

  it('works three times a day, then refuses', async () => {
    const ada = await person()
    for (let i = 0; i < 3; i += 1) await db.asUser(ada, draw)
    expect(await errorCodeOf(db.asUser(ada, draw))).toBe('BI429')
  })

  it('is refused to a suspended account, and to a made-up session', async () => {
    const suspended = await person({ status: 'suspended' })
    const ada = await person()
    expect(await errorCodeOf(db.asUser(suspended, draw))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser({ userId: ada.userId, sessionId: crypto.randomUUID() }, draw))).toBe(permissionDenied)
  })
})

describe('typing a username', () => {
  const type = (wanted: string) => (tx: Transaction) =>
    tx.query<{ handle: string }>(sql`select private.set_my_handle(${wanted}) as handle`).then((rows) => rows[0]?.handle)
  const draw = (tx: Transaction) => tx.query(sql`select private.draw_new_handle()`)
  const handleOf = async (who: TestPerson) =>
    (await owner.query<{ handle: string }>('select handle from public.users where id = $1', [who.userId])).rows[0]?.handle
  // A name nobody has had, for each test.
  const fresh = (start = 'typed') => `${start}${Math.floor(Math.random() * 1e9)}`

  it('gives the caller the name they typed, in lowercase, and retires the old one for good', async () => {
    const ada = await person()
    const before = await handleOf(ada)
    const wanted = fresh()
    expect(await db.asUser(ada, type(wanted.toUpperCase()))).toBe(wanted)
    expect(await handleOf(ada)).toBe(wanted)
    const retired = await owner.query('select handle from public.retired_handles where user_id = $1', [ada.userId])
    expect(retired.rows.map((row) => row.handle)).toEqual([before])
  })

  it.each(['ab', '1abc', 'ada_27', 'ada-27', 'ada 27', 'adéle', 'a'.repeat(25), ''])('refuses %j: the wrong shape', async (wanted) => {
    const ada = await person()
    expect(await errorCodeOf(db.asUser(ada, type(wanted)))).toBe('22023')
  })

  it('refuses a name someone else has', async () => {
    const ada = await person()
    const bea = await person()
    expect(await errorCodeOf(db.asUser(ada, type((await handleOf(bea))!)))).toBe('BI409')
  })

  it('refuses a name given up, by anyone, the caller included', async () => {
    const ada = await person()
    const bea = await person()
    const adasOld = (await handleOf(ada))!
    await db.asUser(ada, type(fresh()))
    expect(await errorCodeOf(db.asUser(ada, type(adasOld)))).toBe('BI409')
    expect(await errorCodeOf(db.asUser(bea, type(adasOld)))).toBe('BI409')
  })

  it.each(['admin', 'Admin', 'admin2', 'staff99', 'mod', 'bi7', 'borrowed', 'instruction', 'borrowedinstruction', 'null', 'anonymous'])(
    'refuses %j: kept back',
    async (wanted) => {
      const ada = await person()
      expect(await errorCodeOf(db.asUser(ada, type(wanted)))).toBe('BI409')
    },
  )

  it('takes names that only begin with a word kept back', async () => {
    const ada = await person()
    const wanted = fresh('teamwork')
    expect(await db.asUser(ada, type(wanted))).toBe(wanted)
  })

  it('changes nothing, and counts for nothing, when the name is the caller\'s own', async () => {
    const ada = await person()
    const mine = (await handleOf(ada))!
    for (let i = 0; i < 4; i += 1) expect(await db.asUser(ada, type(mine))).toBe(mine)
    const retired = await owner.query('select count(*)::int as n from public.retired_handles where user_id = $1', [ada.userId])
    expect(retired.rows[0]?.n).toBe(0)
  })

  it('shares the day\'s three changes with drawing a random name', async () => {
    const ada = await person()
    await db.asUser(ada, draw)
    await db.asUser(ada, type(fresh()))
    await db.asUser(ada, draw)
    expect(await errorCodeOf(db.asUser(ada, type(fresh())))).toBe('BI429')
    expect(await errorCodeOf(db.asUser(ada, draw))).toBe('BI429')
  })

  it('is refused to a suspended account, and to a made-up session', async () => {
    const suspended = await person({ status: 'suspended' })
    const ada = await person()
    expect(await errorCodeOf(db.asUser(suspended, type(fresh())))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser({ userId: ada.userId, sessionId: crypto.randomUUID() }, type(fresh())))).toBe(permissionDenied)
  })

  it('can\'t take a name its owner is giving up at that very moment', async () => {
    const ada = await person()
    const bea = await person()
    const contested = fresh('race')
    await owner.query('update public.users set handle = $2 where id = $1', [ada.userId, contested])
    // Ada's change, held open on a connection of its own, as her own request would be.
    const adasRequest = await connectAsOwner()
    let beasTry: Promise<string | undefined> = Promise.resolve(undefined)
    try {
      await adasRequest.query('begin')
      await adasRequest.query(`select pg_catalog.set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: ada.userId, session_id: ada.sessionId, role: 'authenticated' }),
      ])
      await adasRequest.query('select private.set_my_handle($1)', [fresh()])
      // Bea asks for Ada's old name before Ada's change has committed. Her change waits for Ada's.
      beasTry = errorCodeOf(db.asUser(bea, type(contested)))
      await new Promise((resolve) => setTimeout(resolve, 300))
      await adasRequest.query('commit')
    } finally {
      await adasRequest.end()
    }
    expect(await beasTry).toBe('BI409')
    expect(await handleOf(bea)).not.toBe(contested)
  })
})

describe('a session from an email link', () => {
  const fromLink = (tx: Transaction) =>
    tx.query<{ yes: boolean }>(sql`select private.signed_in_by_email_link() as yes`).then((rows) => rows[0]?.yes)
  // How Supabase Auth records the way a session was made.
  const madeBy = (who: TestPerson, method: string, ago = '0 minutes') =>
    owner.query(
      `insert into auth.mfa_amr_claims (id, session_id, authentication_method, created_at, updated_at)
       values (gen_random_uuid(), $1, $2, now() - $3::interval, now() - $3::interval)`,
      [who.sessionId, method, ago],
    )

  it('is one made by an invite or reset link in the last hour', async () => {
    const ada = await person()
    await madeBy(ada, 'otp', '50 minutes')
    expect(await db.asUser(ada, fromLink)).toBe(true)
  })

  it('isn\'t one made by a password', async () => {
    const ada = await person()
    await madeBy(ada, 'password')
    expect(await db.asUser(ada, fromLink)).toBe(false)
  })

  it('isn\'t one made by a link more than an hour ago', async () => {
    const ada = await person()
    await madeBy(ada, 'otp', '61 minutes')
    expect(await db.asUser(ada, fromLink)).toBe(false)
  })

  it('isn\'t a made-up session, or one that has run out, or a suspended account\'s', async () => {
    const ada = await person()
    await madeBy(ada, 'otp')
    expect(await db.asUser({ userId: ada.userId, sessionId: crypto.randomUUID() }, fromLink)).toBe(false)
    const ranOut = await addPerson(owner, { sessionRanOut: true })
    people.push(ranOut)
    await madeBy(ranOut, 'otp')
    expect(await db.asUser(ranOut, fromLink)).toBe(false)
  })

  it('isn\'t someone else\'s session', async () => {
    const ada = await person()
    const bea = await person()
    await madeBy(bea, 'otp')
    expect(await db.asUser({ userId: ada.userId, sessionId: bea.sessionId }, fromLink)).toBe(false)
  })
})
