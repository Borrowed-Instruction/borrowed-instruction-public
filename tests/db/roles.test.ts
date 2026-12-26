// Roles and two-factor sign-in (pull request 28), against the local Supabase: what a session that owes
// its code can't do, when a moderator's or founder's role can be used, giving and taking roles, the log's
// two doors, and what each caller gets from a moderators' or founders' route. The same sign-ins with
// real codes are in auth.test.ts.
import { randomBytes, randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildApp } from '../../src/server/app.js'
import { accessCookie } from '../../src/server/auth/cookies.js'
import { createDatabase, sql, type Database, type Transaction } from '../../src/server/db/database.js'
import { defineRoute } from '../../src/server/routes/define-route.js'
import { routes } from '../../src/server/routes/index.js'
import type { AddLabelAnswer, MyPictureAnswer } from '../../src/shared/contributing.js'
import {
  addAuthenticator,
  addPerson,
  addPicture,
  authKnowing,
  closeBiAppLogin,
  connectAsOwner,
  errorCodeOf,
  giveCode,
  openBiAppLogin,
  permissionDenied,
  removePeople,
  removePictures,
  setRole,
  type TestPerson,
} from './helpers.js'

const origin = 'http://localhost:5173'

let owner: pg.Client
let db: Database
const people: TestPerson[] = []
const pictures: string[] = []
const labels: string[] = []
const tokens = new Map<string, TestPerson>()

beforeAll(async () => {
  owner = await connectAsOwner()
  db = createDatabase({ connectionString: await openBiAppLogin(owner), maxConnections: 4 })
})

afterAll(async () => {
  await db?.close()
  await closeBiAppLogin(owner)
  await removePictures(owner, pictures)
  await removePeople(owner, people)
  await owner.query('delete from public.labels where text = any($1::text[])', [labels])
  // What these tests queued counts as dealt with, for the files that run after this one.
  await owner.query(`update public.outbox set status = 'done', done_at = now(), leased_until = null where status in ('pending', 'running')`)
  await owner.end()
})

async function person(): Promise<TestPerson> {
  const made = await addPerson(owner)
  people.push(made)
  return made
}

/** Someone with a role they can use now. */
async function holder(role: 'moderator' | 'founder', code: Parameters<typeof giveCode>[2] = {}): Promise<TestPerson> {
  const made = await person()
  await giveCode(owner, made, code)
  await setRole(owner, made, role)
  return made
}

const yes = (query: ReturnType<typeof sql>) => (tx: Transaction) => tx.query<{ yes: boolean }>(query).then((rows) => rows[0]?.yes)
const sessionCounts = yes(sql`select private.current_session_ok() as yes`)
const mayAdd = yes(sql`select private.is_active_curator() as yes`)
const mayModerate = yes(sql`select private.is_moderator() as yes`)
const mayFound = yes(sql`select private.is_founder() as yes`)
const handleOf = async (who: TestPerson) =>
  (await owner.query<{ handle: string }>('select handle from public.users where id = $1', [who.userId])).rows[0]!.handle
const roleOf = async (who: TestPerson) =>
  (await owner.query<{ role: string; since: Date | null }>('select role, role_since as since from public.users where id = $1', [who.userId])).rows[0]!

describe('a session that owes its code', () => {
  it('counts as signed out, for everything', async () => {
    const ada = await person()
    const shown = await addPicture(owner, await person())
    pictures.push(shown)
    expect(await db.asUser(ada, sessionCounts)).toBe(true)
    await addAuthenticator(owner, ada)

    expect(await db.asUser(ada, sessionCounts)).toBe(false)
    expect(await db.asUser(ada, mayAdd)).toBe(false)
    expect(await db.asUser(ada, (tx) => tx.query(sql`select handle from private.my_account()`))).toEqual([])
    expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(sql`insert into public.saves (image_id) values (${shown}::bigint)`)))).toBe(permissionDenied)
    expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(sql`select private.draw_new_handle()`)))).toBe(permissionDenied)
  })

  it('counts once the code is given', async () => {
    const ada = await person()
    await giveCode(owner, ada)
    expect(await db.asUser(ada, sessionCounts)).toBe(true)
    expect(await db.asUser(ada, mayAdd)).toBe(true)
  })

  it('isn\'t one because an app was begun and never finished', async () => {
    const ada = await person()
    const app = await addAuthenticator(owner, ada)
    await owner.query(`update auth.mfa_factors set status = 'unverified' where id = $1`, [app])
    expect(await db.asUser(ada, sessionCounts)).toBe(true)
  })

  it('doesn\'t borrow a code another session gave', async () => {
    const ada = await person()
    await giveCode(owner, ada)
    const { rows } = await owner.query<{ id: string }>(
      `insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (gen_random_uuid(), $1, now(), now(), 'aal1') returning id`,
      [ada.userId],
    )
    expect(await db.asUser({ userId: ada.userId, sessionId: rows[0]!.id }, sessionCounts)).toBe(false)
  })

  it('may have its tries at a code counted, twenty a day, and nothing else', async () => {
    const ada = await person()
    await addAuthenticator(owner, ada)
    const attempt = () => db.asUser(ada, (tx) => tx.query(sql`select private.spend_code_try()`))
    for (let i = 0; i < 20; i += 1) await attempt()
    expect(await errorCodeOf(attempt())).toBe('BI429')
  })

  it('has no tries counted for a made-up session, or one that has run out', async () => {
    const ada = await person()
    const attempt = (who: TestPerson) => errorCodeOf(db.asUser(who, (tx) => tx.query(sql`select private.spend_code_try()`)))
    expect(await attempt({ userId: ada.userId, sessionId: randomUUID() })).toBe(permissionDenied)
    const ranOut = await addPerson(owner, { sessionRanOut: true })
    people.push(ranOut)
    expect(await attempt(ranOut)).toBe(permissionDenied)
  })
})

describe('a suspended account', () => {
  it('counts as signed out at once, though Supabase Auth still knows its session', async () => {
    const ada = await person()
    const shown = await addPicture(owner, await person())
    pictures.push(shown)
    await owner.query(`insert into public.image_edits (image_id, edited_by, changes) values ($1, $2, '{"title": {"from": null, "to": "New"}}')`, [
      shown,
      ada.userId,
    ])
    // What a picture's details said before is for people who are signed in, and nobody else.
    const history = (tx: Transaction) => tx.query(sql`select id from public.image_edits where image_id = ${shown}::bigint`)
    expect(await db.asUser(ada, history)).toHaveLength(1)
    await owner.query(`update public.users set status = 'suspended' where id = $1`, [ada.userId])
    expect(await db.asUser(ada, sessionCounts)).toBe(false)
    expect(await db.asUser(ada, history)).toEqual([])
  })
})

describe('when a role can be used', () => {
  it('is for twelve hours after a code', async () => {
    expect(await db.asUser(await holder('moderator', { ago: '11 hours' }), mayModerate)).toBe(true)
    const late = await holder('founder', { ago: '13 hours' })
    expect(await db.asUser(late, mayModerate)).toBe(false)
    expect(await db.asUser(late, mayFound)).toBe(false)
    // They're still signed in, as anyone is.
    expect(await db.asUser(late, mayAdd)).toBe(true)
  })

  it('never with an authenticator app added after the role was given', async () => {
    const ada = await holder('founder', { appAdded: '-1 minute' })
    expect(await db.asUser(ada, mayModerate)).toBe(false)
  })

  it('never on a session that gave no code, and never for someone else\'s session', async () => {
    const ada = await holder('founder')
    const bea = await holder('moderator')
    const { rows } = await owner.query<{ id: string }>(
      `insert into auth.sessions (id, user_id, created_at, updated_at, aal) values (gen_random_uuid(), $1, now(), now(), 'aal1') returning id`,
      [ada.userId],
    )
    expect(await db.asUser({ userId: ada.userId, sessionId: rows[0]!.id }, mayModerate)).toBe(false)
    expect(await db.asUser({ userId: ada.userId, sessionId: bea.sessionId }, mayModerate)).toBe(false)
  })

  it('is as a founder for founders only', async () => {
    expect(await db.asUser(await holder('founder'), mayFound)).toBe(true)
    const moderator = await holder('moderator')
    expect(await db.asUser(moderator, mayFound)).toBe(false)
    expect(await db.asUser(moderator, mayModerate)).toBe(true)
  })
})

describe('giving and taking roles (ops.set_role)', () => {
  const give = (who: string, role: string, reason = 'A test.', operator = 'sahor') =>
    owner.query<{ said: string }>('select ops.set_role($1, $2, $3, $4) as said', [who, role, reason, operator]).then(({ rows }) => rows[0]!.said)
  const lastEntry = async (who: TestPerson) =>
    (
      await owner.query(
        `select operator, actor_id, action, target_type, target_id, target_user, details, reason
         from public.moderation_log where target_user = $1 order by id desc limit 1`,
        [who.userId],
      )
    ).rows[0]

  it('gives a role to someone with two-factor sign-in, logs it, and signs them out', async () => {
    const ada = await person()
    await giveCode(owner, ada)
    const handle = await handleOf(ada)
    expect(await give(` ${handle.toUpperCase()} `, 'moderator')).toContain(`${handle} is now a moderator (was curator)`)
    expect(await roleOf(ada)).toEqual({ role: 'moderator', since: expect.any(Date) })
    expect(await lastEntry(ada)).toEqual({
      operator: 'sahor',
      actor_id: null,
      action: 'set_role',
      target_type: 'account',
      target_id: null,
      target_user: ada.userId,
      details: { from: 'curator', to: 'moderator' },
      reason: 'A test.',
    })
    expect((await owner.query('select id from auth.sessions where user_id = $1', [ada.userId])).rows).toEqual([])
    expect(await db.asUser(ada, sessionCounts)).toBe(false)
  })

  it('takes a role away', async () => {
    const ada = await holder('moderator')
    await give(await handleOf(ada), 'curator')
    expect(await roleOf(ada)).toEqual({ role: 'curator', since: null })
    expect((await lastEntry(ada))?.details).toEqual({ from: 'moderator', to: 'curator' })
  })

  it('gives the same role again, so an app added since counts', async () => {
    const ada = await holder('moderator', { appAdded: '-1 second' })
    await owner.query('select pg_sleep(1.1)')
    await give(await handleOf(ada), 'moderator')
    const { rows } = await owner.query<{ newer: boolean }>(
      `select u.role_since > f.created_at as newer from public.users as u join auth.mfa_factors as f on f.user_id = u.id where u.id = $1`,
      [ada.userId],
    )
    expect(rows).toEqual([{ newer: true }])
  })

  it('refuses a role without two-factor sign-in, and changes nothing', async () => {
    const ada = await person()
    await expect(give(await handleOf(ada), 'founder')).rejects.toThrow('hasn\'t turned on two-factor sign-in yet')
    // One that was begun and never finished doesn't count.
    const app = await addAuthenticator(owner, ada)
    await owner.query(`update auth.mfa_factors set status = 'unverified' where id = $1`, [app])
    await expect(give(await handleOf(ada), 'founder')).rejects.toThrow('hasn\'t turned on two-factor sign-in yet')
    expect(await roleOf(ada)).toEqual({ role: 'curator', since: null })
    expect(await lastEntry(ada)).toBeUndefined()
    expect(await db.asUser(ada, sessionCounts)).toBe(true)
  })

  it('refuses a role that doesn\'t exist, a name nobody has, an account that isn\'t active, no reason, and an unknown operator', async () => {
    const ada = await person()
    await giveCode(owner, ada)
    const handle = await handleOf(ada)
    for (const role of ['admin', 'editor', '']) await expect(give(handle, role)).rejects.toThrow('A role is curator, moderator or founder.')
    await expect(give('nobody999999', 'moderator')).rejects.toThrow('Nobody has the username nobody999999.')
    await expect(give(handle, 'moderator', '  ')).rejects.toThrow('Give a reason')
    await expect(give(handle, 'moderator', 'A test.', 'mallory')).rejects.toThrow('Unknown operator')
    await owner.query(`update public.users set status = 'suspended' where id = $1`, [ada.userId])
    await expect(give(handle, 'moderator')).rejects.toThrow('isn\'t active')
    expect((await roleOf(ada)).role).toBe('curator')
  })

  it('never leaves BI without a founder', async () => {
    const [ada, bea] = [await holder('founder'), await holder('founder')]
    await owner.query('begin')
    try {
      // Any founders this database has besides these two step aside, until the rollback.
      await owner.query(`update public.users set role = 'curator', role_since = null where role = 'founder' and id <> all($1::uuid[])`, [
        [ada.userId, bea.userId],
      ])
      await give(await handleOf(ada), 'moderator')
      await expect(give(await handleOf(bea), 'moderator')).rejects.toThrow('is the last founder')
    } finally {
      await owner.query('rollback')
    }
  })

  it('makes two founders removing each other at once wait: one stays', async () => {
    const [ada, bea] = [await holder('founder'), await holder('founder')]
    const others = (
      await owner.query<{ id: string }>(`select id from public.users where role = 'founder' and id <> all($1::uuid[])`, [[ada.userId, bea.userId]])
    ).rows
    // With another founder about, neither would be the last, and there'd be nothing to test.
    expect(others.filter(({ id }) => !people.some((known) => known.userId === id))).toEqual([])
    await owner.query(`update public.users set role = 'curator', role_since = null where id = any($1::uuid[])`, [others.map(({ id }) => id)])
    const second = await connectAsOwner()
    try {
      await owner.query('begin')
      await give(await handleOf(ada), 'curator')
      const beas = second.query('select ops.set_role($1, $2, $3, $4)', [await handleOf(bea), 'curator', 'A test.', 'justin']).then(
        () => 'done',
        (error: Error) => error.message,
      )
      await new Promise((resolve) => setTimeout(resolve, 300))
      await owner.query('commit')
      expect(await beas).toContain('is the last founder')
    } finally {
      await second.end()
    }
    expect((await roleOf(bea)).role).toBe('founder')
  })

  it('and turning off a lost phone\'s app are the owner\'s alone', async () => {
    const ada = await holder('founder')
    for (const query of [
      sql`select ops.set_role('ada27', 'founder', 'Mine now.', 'sahor')`,
      sql`select ops.turn_off_two_factor('ada27', 'Mine now.', 'sahor')`,
      sql`select ops.clear_code_tries('ada27', 'More tries.', 'sahor')`,
      sql`select private.log_action('sahor', 'set_role', 'image', 1, 'Mine now.')`,
      sql`select private.session_is_live()`,
      sql`update public.users set role = 'founder'`,
    ]) {
      expect(await errorCodeOf(db.asUser(ada, (tx) => tx.query(query)))).toBe(permissionDenied)
    }
  })
})

describe('a lost phone (ops.turn_off_two_factor)', () => {
  it('takes the app off and signs them out, and the role does nothing until it\'s given again', async () => {
    const ada = await holder('founder')
    const handle = await handleOf(ada)
    const { rows } = await owner.query<{ said: string }>('select ops.turn_off_two_factor($1, $2, $3) as said', [handle, 'Lost phone, a test.', 'justin'])
    expect(rows[0]?.said).toContain(`ops.set_role('${handle}', 'founder', …)`)
    expect((await owner.query('select id from auth.mfa_factors where user_id = $1', [ada.userId])).rows).toEqual([])
    expect((await owner.query('select id from auth.sessions where user_id = $1', [ada.userId])).rows).toEqual([])
    expect((await roleOf(ada)).role).toBe('founder')
    const logged = await owner.query(`select operator, action, target_user from public.moderation_log where target_user = $1`, [ada.userId])
    expect(logged.rows).toEqual([{ operator: 'justin', action: 'turn_off_two_factor', target_user: ada.userId }])
  })

  it('says so when there\'s nothing to turn off', async () => {
    const ada = await person()
    await expect(owner.query('select ops.turn_off_two_factor($1, $2, $3)', [await handleOf(ada), 'A test.', 'sahor'])).rejects.toThrow('no two-factor sign-in')
  })
})

describe('too many codes (ops.clear_code_tries)', () => {
  it('lets someone try again the same day, logged, and changes nothing else', async () => {
    const ada = await person()
    await addAuthenticator(owner, ada)
    const attempt = () => db.asUser(ada, (tx) => tx.query(sql`select private.spend_code_try()`))
    await attempt()
    await owner.query(`update public.rate_limits set n = 20 where user_id = $1 and action = 'code'`, [ada.userId])
    await owner.query(`insert into public.rate_limits (user_id, action, window_start, n) values ($1, 'like', now(), 5)`, [ada.userId])
    expect(await errorCodeOf(attempt())).toBe('BI429')

    const handle = await handleOf(ada)
    const { rows } = await owner.query<{ said: string }>('select ops.clear_code_tries($1, $2, $3) as said', [handle, 'Not them, a test.', 'sahor'])
    expect(rows[0]?.said).toContain(`${handle} can try codes again`)
    await attempt()
    const counts = await owner.query('select action, n from public.rate_limits where user_id = $1 order by action', [ada.userId])
    expect(counts.rows).toEqual([{ action: 'code', n: 1 }, { action: 'like', n: 5 }])
    const logged = await owner.query(`select operator, action from public.moderation_log where target_user = $1`, [ada.userId])
    expect(logged.rows).toEqual([{ operator: 'sahor', action: 'clear_code_tries' }])
    // They still owe the code.
    expect(await db.asUser(ada, sessionCounts)).toBe(false)
  })

  it('refuses a name nobody has, someone with nothing to clear, and an unknown operator', async () => {
    const ada = await person()
    const handle = await handleOf(ada)
    const clear = (who: string, operator: string) => owner.query('select ops.clear_code_tries($1, $2, $3)', [who, 'A test.', operator])
    await expect(clear('nobody999999', 'sahor')).rejects.toThrow('Nobody has the username')
    await expect(clear(handle, 'sahor')).rejects.toThrow('hasn\'t tried any codes lately')
    await db.asUser(ada, (tx) => tx.query(sql`select private.spend_code_try()`))
    await expect(clear(handle, 'mallory')).rejects.toThrow('Unknown operator')
  })
})

describe('the log\'s two doors', () => {
  /** Runs one entry as the owner's functions do for a signed-in person, and undoes it. */
  async function logAs(who: TestPerson | null, operator: string | null): Promise<Record<string, unknown> | string | undefined> {
    await owner.query('begin')
    try {
      if (who !== null) {
        await owner.query(`select pg_catalog.set_config('request.jwt.claims', $1, true)`, [
          JSON.stringify({ sub: who.userId, session_id: who.sessionId, role: 'authenticated' }),
        ])
      }
      await owner.query(`select private.log_action($1, 'hide_picture', 'image', 1, ' A test. ')`, [operator])
      return (await owner.query('select operator, actor_id, reason from public.moderation_log order by id desc limit 1')).rows[0] as Record<string, unknown>
    } catch (error) {
      return (error as { code?: string }).code
    } finally {
      await owner.query('rollback')
    }
  }

  it('take an operator\'s name with nobody signed in', async () => {
    expect(await logAs(null, 'sahor')).toEqual({ operator: 'sahor', actor_id: null, reason: 'A test.' })
    expect(await logAs(null, 'mallory')).toBe('22023')
    expect(await logAs(null, null)).toBe('22023')
  })

  it('take a moderator or founder from their session, and never a typed name', async () => {
    const moderator = await holder('moderator')
    expect(await logAs(moderator, null)).toEqual({ operator: null, actor_id: moderator.userId, reason: 'A test.' })
    expect(await logAs(await holder('founder'), 'sahor')).toBe(permissionDenied)
  })

  it('are shut to everyone else', async () => {
    expect(await logAs(await person(), null)).toBe(permissionDenied)
    expect(await logAs(await holder('founder', { ago: '13 hours' }), null)).toBe(permissionDenied)
  })
})

describe('moderators\' and founders\' routes', () => {
  let ran = 0
  const handler = () => ((ran += 1), { ok: true })
  const testRoutes = [
    defineRoute({ method: 'GET', path: '/api/test/moderators', caller: 'moderator', handler }),
    defineRoute({ method: 'POST', path: '/api/test/moderators', caller: 'moderator', handler }),
    defineRoute({ method: 'GET', path: '/api/test/founders', caller: 'founder', handler }),
    defineRoute({ method: 'POST', path: '/api/test/founders', caller: 'founder', handler }),
  ]
  const signIn = (who: TestPerson) => {
    const token = randomBytes(16).toString('hex')
    tokens.set(token, who)
    return `${accessCookie}=${token}`
  }
  const ask = async (method: 'GET' | 'POST', path: string, cookie: string | null) => {
    const app = buildApp(testRoutes, { allowedOrigins: new Set([origin]) }, { auth: authKnowing(tokens), db })
    const response = await app.request(path, {
      method,
      headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie === null ? {} : { Cookie: cookie }) },
      ...(method === 'POST' ? { body: '{}' } : {}),
    })
    return [response.status, ((await response.json()) as { error?: string }).error ?? 'ok'] as const
  }
  const signInFirst = [401, 'Sign in first.']
  const notFound = [404, 'Not found.']
  const codeFirst = [403, 'Give the code from your authenticator app first.']
  const ok = [200, 'ok']

  it.each<[string, () => Promise<TestPerson | null>, readonly (string | number)[], readonly (string | number)[]]>([
    ['a visitor', async () => null, signInFirst, signInFirst],
    ['a curator', () => person(), notFound, notFound],
    ['a moderator', () => holder('moderator'), ok, notFound],
    ['a founder', () => holder('founder'), ok, ok],
    ['a moderator whose code is too old', () => holder('moderator', { ago: '13 hours' }), codeFirst, notFound],
    ['a founder whose code is too old', () => holder('founder', { ago: '13 hours' }), codeFirst, codeFirst],
    [
      'someone whose role was just taken away',
      async () => {
        const ada = await holder('founder')
        await setRole(owner, ada, 'curator')
        return ada
      },
      notFound,
      notFound,
    ],
    [
      'a suspended founder',
      async () => {
        const ada = await holder('founder')
        await owner.query(`update public.users set status = 'suspended' where id = $1`, [ada.userId])
        return ada
      },
      signInFirst,
      signInFirst,
    ],
  ])('answer %s', async (_case, make, moderators, founders) => {
    const who = await make()
    const cookie = who === null ? null : signIn(who)
    for (const method of ['GET', 'POST'] as const) {
      ran = 0
      expect(await ask(method, '/api/test/moderators', cookie)).toEqual(moderators)
      expect(await ask(method, '/api/test/founders', cookie)).toEqual(founders)
      expect(ran).toBe([moderators, founders].filter((answer) => answer === ok).length)
    }
  })
})

describe('the library, to a founder', () => {
  it('looks the same as to everyone: what\'s hidden stays out of the ordinary screens', async () => {
    const founder = await holder('founder')
    const token = randomBytes(16).toString('hex')
    tokens.set(token, founder)
    const app = buildApp(routes, { allowedOrigins: new Set([origin]) }, { auth: authKnowing(tokens), db })
    const send = (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: `${accessCookie}=${token}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })

    const uploader = await person()
    const [shown, hidden] = [await addPicture(owner, uploader), await addPicture(owner, uploader, { status: 'hidden' })]
    pictures.push(shown, hidden)
    const word = `roletest${Math.floor(Math.random() * 1e9)}`
    labels.push(word)
    await owner.query(`insert into public.labels (text, status) values ($1, 'hidden')`, [word])
    const { rows } = await owner.query<{ id: string }>(
      `insert into public.readings (image_id, author_id, text, status) values ($1, $2, 'A hidden reading.', 'hidden') returning id`,
      [shown, uploader.userId],
    )
    const reading = rows[0]!.id
    await owner.query('insert into public.reading_likes (reading_id, user_id) values ($1, $2)', [reading, founder.userId])

    // The database lets a founder read them, for the moderation desk.
    expect(await db.asUser(founder, (tx) => tx.query(sql`select id from public.readings where id = ${reading}::bigint`))).toHaveLength(1)
    expect(await db.asUser(founder, (tx) => tx.query(sql`select id from public.images where id = ${hidden}::bigint`))).toHaveLength(1)

    // The ordinary routes don't show them.
    expect((await send('GET', `/api/me/images/${hidden}`)).status).toBe(404)
    const mine = (await (await send('GET', `/api/me/images/${shown}`)).json()) as MyPictureAnswer
    expect(mine.liked).toEqual([])
    expect((await send('PUT', `/api/readings/${reading}/like`, {})).status).toBe(404)
    // A hidden label is refused in the same words as for anyone (finding 7, 2026-12-26).
    const refused = await send('POST', `/api/images/${shown}/labels`, { text: word })
    expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([400, 'That label can\'t be added.'])
    const added = await send('POST', `/api/images/${shown}/labels`, { text: `${word}x` })
    labels.push(`${word}x`)
    expect(((await added.json()) as AddLabelAnswer).outcome).toBe('waiting')
  })
})
