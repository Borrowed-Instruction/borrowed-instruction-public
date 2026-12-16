-- Accounts: typing your own username, and knowing when a session has just come from an email link,
-- so that an invite or a password reset can set a password without the old one. Pull request 19
-- (docs/architecture.md, "Next: the alpha's signed-in side"; product docs, kept outside this repo).
--
-- Decided by Sahor on 2026-11-28: a typed username keeps the database's rule (lowercase letters and
-- digits, 3 to 24, starting with a letter), a short list of names nobody may take, the same daily
-- limit as drawing a random one (3 changes a day, drawn or typed, together), and a name given up is
-- never given to anyone, its old owner included.
--
-- Nothing here makes a table. The functions run with their owner's rights, are narrow, answer only
-- about the caller, and are on the allowlist in tests/db/allowlist.ts.


-- 1. Names nobody may take ------------------------------------------------------------------------

-- Whether a username is kept back: one of these words, alone or followed by digits (admin, admin2,
-- staff99), so nobody can pose as BI or as the people running it. Not callable by any app role.
create function private.handle_is_reserved(handle text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.regexp_replace(handle_is_reserved.handle, '[0-9]+$', '') = any (array[
    'admin', 'moderator', 'mod', 'support', 'help', 'official', 'staff', 'team', 'system', 'root',
    'bi', 'borrowed', 'instruction', 'borrowedinstruction', 'deleted', 'anonymous', 'null'
  ])
$$;

revoke all on function private.handle_is_reserved(text) from public, anon, authenticated, service_role;


-- 2. Typing your own username ---------------------------------------------------------------------

-- Gives the caller the username they typed. Capitals are made lowercase; the API has already
-- checked its shape, and this checks again. The old name is retired, never to be given out again.
-- Refused for a session that isn't live, or an account that's suspended or deleted (42501); a name
-- that isn't the right shape (22023); one that's taken, retired (the caller's own old names
-- included) or kept back (BI409, one answer for all three); and more than the day's changes (BI429).
-- Typing your current name changes nothing and counts for nothing.
create function private.set_my_handle(wanted text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  changes_per_day constant int := coalesce((private.setting('handle_draws_per_day'))::int, 3);
  new_handle constant text := pg_catalog.lower(wanted);
  old_handle text;
begin
  if me is null or not private.current_session_ok() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if new_handle is null or new_handle !~ '^[a-z][a-z0-9]{2,23}$' then
    raise exception 'A username is 3 to 24 letters and digits, starting with a letter.' using errcode = '22023';
  end if;
  select handle into old_handle from public.users where id = me and status in ('active', 'limited') for update;
  if old_handle is null then
    raise exception 'This account can''t change its username.' using errcode = '42501';
  end if;
  if new_handle = old_handle then
    return old_handle;
  end if;
  if private.handle_is_reserved(new_handle)
     or exists (select from public.retired_handles as r where r.handle = new_handle) then
    raise exception 'That username isn''t available.' using errcode = 'BI409';
  end if;
  if (select count(*) from public.retired_handles as r
      where r.user_id = me and r.retired_at > pg_catalog.now() - interval '1 day') >= changes_per_day then
    raise exception 'Too many new usernames today.' using errcode = 'BI429';
  end if;
  insert into public.retired_handles (handle, user_id) values (old_handle, me);
  begin
    update public.users set handle = new_handle where id = me;
  exception when unique_violation then
    raise exception 'That username isn''t available.' using errcode = 'BI409';
  end;
  -- Someone giving up this very name at this moment: the update above waited for their change to
  -- commit, so it shows now. Look again, so a name given up is never taken by anyone else.
  if exists (select from public.retired_handles as r where r.handle = new_handle) then
    raise exception 'That username isn''t available.' using errcode = 'BI409';
  end if;
  return new_handle;
end
$$;

revoke all on function private.set_my_handle(text) from public, anon, authenticated, service_role;
grant execute on function private.set_my_handle(text) to authenticated;

-- One limit for both ways of changing a username.
update public.settings
set description = 'How many times a day one account may change its username, drawn at random or typed.',
    updated_at = pg_catalog.now()
where key = 'handle_draws_per_day';


-- 3. A session that has just come from an email link ----------------------------------------------

-- Whether the caller's session was made by an email link (an invitation or a password reset) in the
-- last hour. Only such a session may set a password without the current one: an invited person has
-- none yet, and someone resetting theirs has forgotten it. Supabase Auth records how each session
-- was made in auth.mfa_amr_claims; both links are recorded as 'otp' (checked against Auth 2.197 on
-- 2026-11-28), and the names Auth may use for them in future are allowed too. A password sign-in is
-- 'password', and never counts. The session must also be live (private.current_session_ok).
create function private.signed_in_by_email_link()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.current_session_ok() and exists (
    select 1
    from auth.mfa_amr_claims as c
    where c.session_id = (
        nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id'
      )::uuid
      and c.authentication_method in ('otp', 'invite', 'recovery')
      and c.created_at > pg_catalog.now() - interval '1 hour'
  )
$$;

revoke all on function private.signed_in_by_email_link() from public, anon, authenticated, service_role;
grant execute on function private.signed_in_by_email_link() to authenticated;
