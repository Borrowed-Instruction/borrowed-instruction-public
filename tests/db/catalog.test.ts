// Reads the database's own catalog and checks it against the allowlist (tests/db/allowlist.ts) and
// the rules in "How the server reaches the database". Runs against the local Supabase, after every
// migration has run.
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  appSchemas,
  functionGrants,
  loginRoles,
  ownerRightsFunctions,
  relationGrants,
  schemaGrants,
} from './allowlist.js'
import { connectAsOwner } from './helpers.js'

let owner: pg.Client

beforeAll(async () => {
  owner = await connectAsOwner()
  // With an empty search path, Postgres writes every name in full, schema included.
  await owner.query(`set search_path = ''`)
})

afterAll(async () => {
  await owner.end()
})

async function list(text: string, values: readonly unknown[] = [appSchemas]): Promise<string[]> {
  const result = await owner.query<{ entry: string }>(text, [...values])
  return result.rows.map((row) => row.entry).sort()
}

const sorted = (entries: readonly string[]) => [...entries].sort()

// Who a grant is to, by name. Grantee 0 is PUBLIC, meaning every role.
const granteeName = `case when a.grantee = 0 then 'public' else pg_catalog.pg_get_userbyid(a.grantee) end`

const schemaGrantsQuery = `
  select pg_catalog.format('%I %s %s', n.nspname, ${granteeName}, a.privilege_type) as entry
  from pg_catalog.pg_namespace as n
  cross join lateral pg_catalog.aclexplode(coalesce(n.nspacl, pg_catalog.acldefault('n', n.nspowner))) as a
  where n.nspname = any($1) and a.grantee <> n.nspowner`

const relationGrantsQuery = `
  select pg_catalog.format('%s %s %s', c.oid::pg_catalog.regclass, ${granteeName}, a.privilege_type) as entry
  from pg_catalog.pg_class as c
  join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
  cross join lateral pg_catalog.aclexplode(coalesce(
    c.relacl, pg_catalog.acldefault((case when c.relkind = 'S' then 's' else 'r' end)::"char", c.relowner)
  )) as a
  where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f') and a.grantee <> c.relowner
  union all
  select pg_catalog.format('%s.%I %s %s', c.oid::pg_catalog.regclass, att.attname, ${granteeName}, a.privilege_type)
  from pg_catalog.pg_attribute as att
  join pg_catalog.pg_class as c on c.oid = att.attrelid
  join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
  cross join lateral pg_catalog.aclexplode(att.attacl) as a
  where n.nspname = any($1) and att.attnum > 0 and not att.attisdropped and att.attacl is not null`

const functionGrantsQuery = `
  select pg_catalog.format('%s %s %s', p.oid::pg_catalog.regprocedure, ${granteeName}, a.privilege_type) as entry
  from pg_catalog.pg_proc as p
  join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
  cross join lateral pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) as a
  where n.nspname = any($1) and a.grantee <> p.proowner`

describe('row-level security', () => {
  it('is on, and forced, for every table in BI\'s schemas', async () => {
    const offenders = await list(`
      select c.oid::pg_catalog.regclass::text as entry
      from pg_catalog.pg_class as c
      join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
      where n.nspname = any($1) and c.relkind in ('r', 'p')
        and not (c.relrowsecurity and c.relforcerowsecurity)`)
    expect(offenders).toEqual([])
  })

  it('applies through every view, which runs as the person asking', async () => {
    // A view without security_invoker reads as its owner, who skips row-level security.
    const offenders = await list(`
      select c.oid::pg_catalog.regclass::text as entry
      from pg_catalog.pg_class as c
      join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
      where n.nspname = any($1)
        and (c.relkind = 'm' or (c.relkind = 'v' and not exists (
          select from pg_catalog.unnest(c.reloptions) as option
          where pg_catalog.lower(option) in ('security_invoker=true', 'security_invoker=on')
        )))`)
    expect(offenders).toEqual([])
  })
})

describe('grants', () => {
  it('on BI\'s schemas match the allowlist', async () => {
    expect(await list(schemaGrantsQuery)).toEqual(sorted(schemaGrants))
  })

  it('on tables, views, sequences and columns match the allowlist', async () => {
    expect(await list(relationGrantsQuery)).toEqual(sorted(relationGrants))
  })

  it('on functions match the allowlist', async () => {
    expect(await list(functionGrantsQuery)).toEqual(sorted(functionGrants))
  })

  it('are never given by default to new tables, sequences or functions', async () => {
    // Make one of each the way a migration would, look, and undo it.
    await owner.query('begin')
    try {
      await owner.query(`
        create table public.default_grants_probe (id integer primary key);
        create sequence public.default_grants_probe_sequence;
        create function public.default_grants_probe() returns integer language sql as 'select 1';
        create function private.default_grants_probe() returns integer language sql as 'select 1';`)
      const probes = (entries: string[]) => entries.filter((entry) => entry.includes('default_grants_probe'))
      expect(probes(await list(relationGrantsQuery))).toEqual([])
      expect(probes(await list(functionGrantsQuery))).toEqual([])
    } finally {
      await owner.query('rollback')
    }
  })

  it('keep Supabase Auth\'s tables away from the visitor and signed-in roles', async () => {
    const result = await owner.query<{ readable: boolean }>(`
      select bool_or(pg_catalog.has_table_privilege(role, 'auth.' || name, 'select, insert, update, delete')) as readable
      from pg_catalog.unnest(array['anon', 'authenticated']) as role,
           pg_catalog.unnest(array['users', 'sessions', 'refresh_tokens']) as name`)
    expect(result.rows[0]?.readable).toBe(false)
  })
})

describe('functions', () => {
  it('that run with their owner\'s rights match the allowlist', async () => {
    const found = await list(`
      select p.oid::pg_catalog.regprocedure::text as entry
      from pg_catalog.pg_proc as p
      join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
      where n.nspname = any($1) and p.prosecdef`)
    expect(found).toEqual(sorted(ownerRightsFunctions))
  })

  it('all set an empty search_path', async () => {
    const offenders = await list(`
      select p.oid::pg_catalog.regprocedure::text as entry
      from pg_catalog.pg_proc as p
      join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
      where n.nspname = any($1)
        and not ('search_path=""' = any(coalesce(p.proconfig, '{}')))`)
    expect(offenders).toEqual([])
  })
})

describe('ownership', () => {
  it('is postgres\'s, for every table, view, sequence, function and the private schema', async () => {
    const offenders = await list(`
      select pg_catalog.format('%s owned by %s', c.oid::pg_catalog.regclass, pg_catalog.pg_get_userbyid(c.relowner)) as entry
      from pg_catalog.pg_class as c
      join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
      where n.nspname = any($1) and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
        and c.relowner <> 'postgres'::pg_catalog.regrole
      union all
      select pg_catalog.format('%s owned by %s', p.oid::pg_catalog.regprocedure, pg_catalog.pg_get_userbyid(p.proowner))
      from pg_catalog.pg_proc as p
      join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
      where n.nspname = any($1) and p.proowner <> 'postgres'::pg_catalog.regrole
      union all
      select pg_catalog.format('schema %s owned by %s', n.nspname, pg_catalog.pg_get_userbyid(n.nspowner))
      from pg_catalog.pg_namespace as n
      where n.nspname = 'private' and n.nspowner <> 'postgres'::pg_catalog.regrole`)
    expect(offenders).toEqual([])
  })
})

describe('the roles that log in', () => {
  const names = Object.keys(loginRoles)

  it('exist, log in, inherit nothing, and hold no special powers', async () => {
    const result = await owner.query<{ rolname: string; ok: boolean }>(
      `select rolname,
              rolcanlogin and not rolinherit and not rolsuper and not rolcreaterole
                and not rolcreatedb and not rolreplication and not rolbypassrls as ok
       from pg_catalog.pg_roles where rolname = any($1)`,
      [names],
    )
    expect(Object.fromEntries(result.rows.map((row) => [row.rolname, row.ok]))).toEqual(
      Object.fromEntries(names.map((name) => [name, true])),
    )
  })

  it('may only switch to the roles on the allowlist, without inheriting them', async () => {
    const found = await list(
      `select pg_catalog.format('%s -> %s inherit=%s set=%s admin=%s',
                pg_catalog.pg_get_userbyid(m.member), pg_catalog.pg_get_userbyid(m.roleid),
                m.inherit_option::text, m.set_option::text, m.admin_option::text) as entry
       from pg_catalog.pg_auth_members as m
       where pg_catalog.pg_get_userbyid(m.member) = any($1)`,
      [names],
    )
    const expected = Object.entries(loginRoles).flatMap(([role, switchesTo]) =>
      switchesTo.map((target) => `${role} -> ${target} inherit=false set=true admin=false`),
    )
    expect(found).toEqual(sorted(expected))
  })

  it('can\'t be acted as by any other role', async () => {
    // Postgres gives the role that creates a role the power to manage it, but not to act as it.
    const offenders = await list(
      `select pg_catalog.format('%s -> %s', pg_catalog.pg_get_userbyid(m.member), pg_catalog.pg_get_userbyid(m.roleid)) as entry
       from pg_catalog.pg_auth_members as m
       where pg_catalog.pg_get_userbyid(m.roleid) = any($1) and (m.inherit_option or m.set_option)`,
      [names],
    )
    expect(offenders).toEqual([])
  })

  it('hold no privileges of their own, anywhere in the database', async () => {
    const offenders = await list(
      `with login_role as (select oid from pg_catalog.pg_roles where rolname = any($1))
       select pg_catalog.format('table %s', c.oid::pg_catalog.regclass) as entry
       from pg_catalog.pg_class as c cross join lateral pg_catalog.aclexplode(c.relacl) as a
       where a.grantee in (select oid from login_role)
       union all
       select pg_catalog.format('function %s', p.oid::pg_catalog.regprocedure)
       from pg_catalog.pg_proc as p cross join lateral pg_catalog.aclexplode(p.proacl) as a
       where a.grantee in (select oid from login_role)
       union all
       select pg_catalog.format('schema %s', n.nspname)
       from pg_catalog.pg_namespace as n cross join lateral pg_catalog.aclexplode(n.nspacl) as a
       where a.grantee in (select oid from login_role)
       union all
       select pg_catalog.format('database %s', d.datname)
       from pg_catalog.pg_database as d cross join lateral pg_catalog.aclexplode(d.datacl) as a
       where a.grantee in (select oid from login_role)`,
      [names],
    )
    expect(offenders).toEqual([])
  })

  it('and the roles they switch to, can\'t make temporary tables or schemas', async () => {
    const offenders = await list(
      `select pg_catalog.format('%s %s', role, privilege) as entry
       from pg_catalog.unnest($1::text[]) as role, pg_catalog.unnest(array['TEMPORARY', 'CREATE']) as privilege
       where pg_catalog.has_database_privilege(role, pg_catalog.current_database(), privilege)`,
      [[...names, ...new Set(['anon', 'authenticated', ...Object.values(loginRoles).flat()])]],
    )
    expect(offenders).toEqual([])
  })
})
