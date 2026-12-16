-- The database foundation: the roles that log in, nothing granted by default, and the session check.
-- Why and how: docs/security.md, "How the server reaches the database", and docs/architecture.md,
-- "Database roles" (product docs, kept outside this repo). The checks that keep it true are in
-- tests/db/catalog.test.ts.
--
-- Runs as postgres, which owns everything it makes here. No passwords: the login roles get theirs
-- outside the repo, set by Sahor in each environment.


-- 1. Nothing is reachable by default -------------------------------------------------------------

-- Supabase lets anon, authenticated and service_role use every new table, sequence and function
-- that postgres makes in public. Even with "expose new tables" off, they keep TRUNCATE, which
-- ignores row-level security. Take all of it away: each grant is written out in the migration that
-- makes the object, and must match tests/db/allowlist.ts.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated, service_role;

-- Postgres lets everyone run a new function, in any schema, unless this is revoked.
alter default privileges for role postgres revoke execute on functions from public;

-- The same for anything already there. (A new project's public schema is empty.)
revoke all on all tables in schema public from anon, authenticated, service_role;
revoke all on all sequences in schema public from anon, authenticated, service_role;
revoke all on all functions in schema public from public, anon, authenticated, service_role;


-- 2. The roles that log in -----------------------------------------------------------------------

-- bi_app: the website's role, used by the API through the pooler. It holds nothing itself and
-- inherits nothing. It can only switch to anon or authenticated, which the API's database wrapper
-- does for one transaction at a time (src/server/db/database.ts).
-- bi_jobs: the outbox runner's role. Its grants arrive with the outbox.
-- metrics_reader: for outside tools such as Grafana. Its grants arrive with the metrics views.
do $$
declare
  role_name text;
begin
  foreach role_name in array array['bi_app', 'bi_jobs', 'metrics_reader'] loop
    if not exists (select from pg_catalog.pg_roles where rolname = role_name) then
      execute pg_catalog.format(
        'create role %I with login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls',
        role_name
      );
    else
      -- Made before this migration ran (or by an earlier run on a local copy). Only a superuser
      -- can take superuser or replication away, so stop if it has either, or belongs to any role
      -- other than the two bi_app may switch to.
      if exists (
        select from pg_catalog.pg_roles
        where rolname = role_name and (rolsuper or rolreplication)
      ) or exists (
        select from pg_catalog.pg_auth_members as m
        where m.member = role_name::pg_catalog.regrole
          and not (role_name = 'bi_app' and pg_catalog.pg_get_userbyid(m.roleid) in ('anon', 'authenticated'))
      ) then
        raise exception 'The role % already exists with powers it must not have. Fix it by hand first.', role_name;
      end if;
      execute pg_catalog.format(
        'alter role %I with login noinherit nocreatedb nocreaterole nobypassrls',
        role_name
      );
    end if;
  end loop;
end
$$;

-- bi_app may become anon or authenticated, but never holds their privileges as itself.
grant anon to bi_app with inherit false, set true;
grant authenticated to bi_app with inherit false, set true;

comment on role bi_app is
  'BI''s API. Holds nothing; switches to anon or authenticated inside the database wrapper.';
comment on role bi_jobs is 'BI''s outbox runner. Grants arrive with the outbox.';
comment on role metrics_reader is 'Outside tools. May read the metrics views only, once they exist.';


-- 3. No temporary tables for the API's roles -----------------------------------------------------

-- Temporary tables outlive a transaction on a pooled connection, and an unqualified name finds
-- them first. Postgres gives them to everyone (PUBLIC). Give them back to every role that has them
-- now, except the API's roles, then take them from PUBLIC.
do $$
declare
  role_name text;
begin
  for role_name in
    select rolname
    from pg_catalog.pg_roles
    where rolname not like 'pg\_%'
      and rolname not in ('anon', 'authenticated', 'bi_app', 'bi_jobs', 'metrics_reader')
      and not rolsuper
      and pg_catalog.has_database_privilege(oid, pg_catalog.current_database(), 'TEMPORARY')
  loop
    execute pg_catalog.format(
      'grant temporary on database %I to %I', pg_catalog.current_database(), role_name
    );
  end loop;
  execute pg_catalog.format('revoke temporary on database %I from public', pg_catalog.current_database());
end
$$;


-- 4. The session check -------------------------------------------------------------------------

-- Functions that only the database itself uses live here, out of public.
create schema private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

-- Postgres can't check a token's signature, so policies don't trust the claims alone. This checks
-- that the session the API names exists in Supabase Auth, belongs to the signed-in person, hasn't
-- run out, and that the person isn't banned or deleted. Ending someone's sessions cuts them off
-- at once. Runs with its owner's rights to read auth.sessions; returns only true or false.
create function private.current_session_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from auth.sessions as s
    join auth.users as u on u.id = s.user_id
    where s.id = (
        nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id'
      )::uuid
      and s.user_id = auth.uid()
      and (s.not_after is null or s.not_after > pg_catalog.now())
      and (u.banned_until is null or u.banned_until <= pg_catalog.now())
      and u.deleted_at is null
  )
$$;

comment on function private.current_session_ok() is
  'True only if the session named in the claims is live and belongs to the signed-in person.';

revoke all on function private.current_session_ok() from public, anon, authenticated, service_role;
grant execute on function private.current_session_ok() to authenticated;
