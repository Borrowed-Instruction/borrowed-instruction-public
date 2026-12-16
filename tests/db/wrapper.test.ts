// The database wrapper, against the local Supabase: who each entry point is in the database, what
// it can reach, that nothing leaks from one transaction to the next on a shared connection, and
// that bi_app can do nothing outside it.
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDatabase, sql, type Database, type Transaction } from '../../src/server/db/database.js'
import {
  addPerson,
  closeBiAppLogin,
  connectAsBiApp,
  connectAsOwner,
  errorCodeOf,
  openBiAppLogin,
  permissionDenied,
  removePeople,
  type TestPerson,
} from './helpers.js'

let owner: pg.Client
let connectionString: string
let db: Database
let ada: TestPerson
let bea: TestPerson
const people: TestPerson[] = []

// A throwaway schema, made for these tests and dropped after: one table, readable by everyone
// where a row has no owner, and by its owner where it has one.
const probeSetup = `
  create schema bi_test;
  grant usage on schema bi_test to anon, authenticated;
  create table bi_test.probe (id integer primary key, owner_id uuid, note text not null);
  alter table bi_test.probe enable row level security;
  alter table bi_test.probe force row level security;
  grant select on bi_test.probe to anon, authenticated;
  grant insert on bi_test.probe to authenticated;
  create policy public_rows on bi_test.probe for select to anon, authenticated
    using (owner_id is null);
  create policy own_rows on bi_test.probe for select to authenticated
    using (owner_id = auth.uid() and private.current_session_ok());
  create policy add_own_rows on bi_test.probe for insert to authenticated
    with check (owner_id = auth.uid() and private.current_session_ok());`

beforeAll(async () => {
  owner = await connectAsOwner()
  await owner.query('drop schema if exists bi_test cascade')
  await owner.query(probeSetup)
  ada = await addPerson(owner)
  bea = await addPerson(owner)
  people.push(ada, bea)
  await owner.query(
    `insert into bi_test.probe (id, owner_id, note) values
       (1, null, 'everyone'), (2, $1, 'ada''s'), (3, $2, 'bea''s')`,
    [ada.userId, bea.userId],
  )
  connectionString = await openBiAppLogin(owner)
  db = createDatabase({ connectionString })
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await owner.query('drop schema if exists bi_test cascade')
  await removePeople(owner, people)
  await owner.end()
})

type Who = { login: string; role: string; sub: string | null; claims: string; readOnly: string }

const whoAmI = (tx: Transaction) =>
  tx.query<Who>(sql`
    select session_user as login,
           current_user as role,
           auth.uid()::text as sub,
           current_setting('request.jwt.claim.sub', true) as claims,
           current_setting('transaction_read_only') as "readOnly"`)

const notes = async (tx: Transaction) =>
  (await tx.query<{ note: string }>(sql`select note from bi_test.probe where id < 100 order by id`)).map(
    (row) => row.note,
  )

describe('outside the wrapper', () => {
  it('bi_app logs in but can read nothing, run nothing and make nothing', async () => {
    const client = await connectAsBiApp(connectionString)
    try {
      expect((await client.query('select current_user as role')).rows[0]).toEqual({ role: 'bi_app' })
      expect(await errorCodeOf(client.query('select note from bi_test.probe'))).toBe(permissionDenied)
      expect(await errorCodeOf(client.query('select private.current_session_ok()'))).toBe(permissionDenied)
      expect(await errorCodeOf(client.query('create temporary table scratch (id integer)'))).toBe(permissionDenied)
      expect(await errorCodeOf(client.query('create table public.scratch (id integer)'))).toBe(permissionDenied)
    } finally {
      await client.end()
    }
  })

  it('bi_app can\'t become any role but the visitor and signed-in ones', async () => {
    const client = await connectAsBiApp(connectionString)
    try {
      for (const role of ['postgres', 'service_role', 'authenticator', 'supabase_admin', 'bi_jobs']) {
        expect(await errorCodeOf(client.query(`set role ${role}`)), role).toBe(permissionDenied)
      }
    } finally {
      await client.end()
    }
  })
})

describe('asAnonCached', () => {
  it('reads as anon, read-only, with no person', async () => {
    const [who] = await db.asAnonCached(whoAmI)
    expect(who).toEqual({ login: 'bi_app', role: 'anon', sub: null, claims: '', readOnly: 'on' })
  })

  it('sees only what everyone may see', async () => {
    expect(await db.asAnonCached(notes)).toEqual(['everyone'])
  })

  it('can\'t write, even where a grant would allow it', async () => {
    const attempt = db.asAnonCached((tx) =>
      tx.query(sql`insert into bi_test.probe (id, owner_id, note) values (10, null, 'no')`),
    )
    expect(await errorCodeOf(attempt)).toBe('25006') // read-only transaction
  })
})

describe('asAnonAction', () => {
  it('acts as anon, with no person', async () => {
    const [who] = await db.asAnonAction(whoAmI)
    expect(who).toEqual({ login: 'bi_app', role: 'anon', sub: null, claims: '', readOnly: 'off' })
  })

  it('can only do what anon is granted', async () => {
    const attempt = db.asAnonAction((tx) =>
      tx.query(sql`insert into bi_test.probe (id, owner_id, note) values (11, null, 'no')`),
    )
    expect(await errorCodeOf(attempt)).toBe(permissionDenied)
  })
})

describe('asUser', () => {
  it('acts as authenticated, as the verified person', async () => {
    const [who] = await db.asUser(ada, whoAmI)
    expect(who).toEqual({ login: 'bi_app', role: 'authenticated', sub: ada.userId, claims: '', readOnly: 'off' })
  })

  it('sees what everyone sees, and the person\'s own rows', async () => {
    expect(await db.asUser(ada, notes)).toEqual(['everyone', 'ada\'s'])
    expect(await db.asUser(bea, notes)).toEqual(['everyone', 'bea\'s'])
  })

  it('may add a row of the person\'s own, and no one else\'s', async () => {
    await db.asUser(ada, (tx) =>
      tx.query(sql`insert into bi_test.probe (id, owner_id, note) values (100, ${ada.userId}, 'added')`),
    )
    const forBea = db.asUser(ada, (tx) =>
      tx.query(sql`insert into bi_test.probe (id, owner_id, note) values (101, ${bea.userId}, 'no')`),
    )
    expect(await errorCodeOf(forBea)).toBe(permissionDenied)
  })

  it('refuses anything that isn\'t a user id and a session id', async () => {
    await expect(db.asUser({ userId: 'ada', sessionId: ada.sessionId }, whoAmI)).rejects.toThrow(TypeError)
    await expect(db.asUser({ userId: ada.userId, sessionId: '' }, whoAmI)).rejects.toThrow(TypeError)
  })
})

describe('the session check in the database', () => {
  const check = (tx: Transaction) =>
    tx.query<{ ok: boolean }>(sql`select private.current_session_ok() as ok`).then((rows) => rows[0]?.ok)

  it('passes a live session that belongs to the person', async () => {
    expect(await db.asUser(ada, check)).toBe(true)
  })

  it('fails a session that doesn\'t exist, so made-up ids see only public rows', async () => {
    const madeUp = { userId: ada.userId, sessionId: crypto.randomUUID() }
    expect(await db.asUser(madeUp, check)).toBe(false)
    expect(await db.asUser(madeUp, notes)).toEqual(['everyone'])
  })

  it('fails someone else\'s session', async () => {
    expect(await db.asUser({ userId: ada.userId, sessionId: bea.sessionId }, check)).toBe(false)
  })

  it('fails a session that has run out, or a person who is banned or deleted', async () => {
    const ranOut = await addPerson(owner, { sessionRanOut: true })
    const banned = await addPerson(owner, { banned: true })
    const deleted = await addPerson(owner, { deleted: true })
    people.push(ranOut, banned, deleted)
    for (const person of [ranOut, banned, deleted]) {
      expect(await db.asUser(person, check)).toBe(false)
    }
  })

  it('fails at once when the session is ended', async () => {
    const leaving = await addPerson(owner)
    people.push(leaving)
    expect(await db.asUser(leaving, check)).toBe(true)
    await owner.query('delete from auth.sessions where id = $1', [leaving.sessionId])
    expect(await db.asUser(leaving, check)).toBe(false)
  })
})

describe('one shared connection', () => {
  it('carries nothing from one transaction to the next', async () => {
    const single = createDatabase({ connectionString, maxConnections: 1 })
    try {
      const pid = (tx: Transaction) =>
        tx.query<{ pid: number }>(sql`select pg_backend_pid() as pid`).then((rows) => rows[0]?.pid)
      const first = await single.asUser(ada, pid)
      const [afterAda] = await single.asAnonCached(whoAmI)
      const second = await single.asAnonCached(pid)
      expect(second).toBe(first)
      expect(afterAda).toEqual({ login: 'bi_app', role: 'anon', sub: null, claims: '', readOnly: 'on' })
    } finally {
      await single.close()
    }
  })

  it('keeps people apart when their requests take turns on it', async () => {
    const single = createDatabase({ connectionString, maxConnections: 1 })
    try {
      const slowWhoAmI = async (tx: Transaction) => {
        await tx.query(sql`select pg_sleep(0.05)`)
        return (await whoAmI(tx))[0]?.sub
      }
      const subs = await Promise.all([
        single.asUser(ada, slowWhoAmI),
        single.asUser(bea, slowWhoAmI),
        single.asAnonCached(slowWhoAmI),
        single.asUser(ada, slowWhoAmI),
      ])
      expect(subs).toEqual([ada.userId, bea.userId, null, ada.userId])
    } finally {
      await single.close()
    }
  })
})

describe('each transaction', () => {
  it('has its own time limits', async () => {
    const limits = await db.asAnonCached((tx) =>
      tx.query(sql`
        select current_setting('statement_timeout') as statement,
               current_setting('lock_timeout') as lock,
               current_setting('idle_in_transaction_session_timeout') as idle`),
    )
    expect(limits).toEqual([{ statement: '5s', lock: '2s', idle: '10s' }])
  })

  it('is undone, whole, when its work fails', async () => {
    const failing = db.asUser(ada, async (tx) => {
      await tx.query(sql`insert into bi_test.probe (id, owner_id, note) values (102, ${ada.userId}, 'undone')`)
      throw new Error('the work failed')
    })
    await expect(failing).rejects.toThrow('the work failed')
    expect(await db.asUser(ada, notes)).not.toContain('undone')
  })

  it('can\'t be used after its work is done', async () => {
    let leaked: Transaction | undefined
    await db.asAnonCached(async (tx) => {
      leaked = tx
    })
    await expect(leaked?.query(sql`select 1`)).rejects.toThrow('has ended')
  })

  it('can\'t open a second transaction inside the first', async () => {
    const nested = db.asAnonCached(() => db.asUser(ada, whoAmI))
    await expect(nested).rejects.toThrow('already open')
  })

  it('takes only queries made with the sql tag', async () => {
    const forged = { text: 'select 1', values: [] }
    await expect(db.asAnonCached((tx) => tx.query(forged))).rejects.toThrow('sql tag')
  })
})
