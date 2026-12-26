-- Roles and two-factor sign-in: the moderator and founder roles, given only to accounts that sign in
-- with a code from an authenticator app, and a log that can name the account that acted. Pull request
-- 28 (docs/architecture.md, "Next: three levels of access"; product docs, kept outside this repo).
--
-- Decided by Sahor on 2026-12-26: founders can do everything a moderator can, never the other way
-- round; Sahor and Justin are the founders, and nobody is a moderator yet. No app role gains a table
-- or a column here, and the three new commands (ops.set_role, ops.turn_off_two_factor and
-- ops.clear_code_tries) run only from Supabase's SQL editor, like the rest of ops.


-- 1. The session check ----------------------------------------------------------------------------

-- What private.current_session_ok() checked until now: the session named in the claims exists in
-- Supabase Auth, belongs to the signed-in person, hasn't run out, and the person isn't banned or
-- deleted there. On its own it says yes to a session that still owes its code, so only
-- private.spend_code_try() uses it directly. Not callable by any app role.
create function private.session_is_live()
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

revoke all on function private.session_is_live() from public, anon, authenticated, service_role;

-- A session counts only if it's live, BI's own row for the account isn't suspended or deleted, and,
-- for someone with an authenticator app, its code has been given. Until then they are signed out as
-- far as every policy and function is concerned: a password alone opens nothing.
create or replace function private.current_session_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.session_is_live()
    and exists (
      select 1 from public.users as u
      where u.id = auth.uid() and u.status not in ('suspended', 'deleted')
    )
    and (
      not exists (
        select 1 from auth.mfa_factors as f
        where f.user_id = auth.uid() and f.status = 'verified'
      )
      or exists (
        select 1 from auth.sessions as s
        where s.id = (
            nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id'
          )::uuid
          and s.user_id = auth.uid()
          and s.aal = 'aal2'
      )
    )
$$;

comment on function private.current_session_ok() is
  'True only if the session named in the claims is live, belongs to the signed-in person, owes no code, and their account isn''t suspended or deleted.';


-- 2. The roles ------------------------------------------------------------------------------------

-- Three levels, each with everything below it: curator (everyone), moderator, founder. "founder"
-- replaces "admin", and "editor", which nothing used, goes. Nobody holds either; if someone did, they
-- would be a curator until a role is given again.
alter table public.users drop constraint users_role_check;
update public.users set role = 'curator' where role in ('editor', 'admin');
alter table public.users add constraint users_role_check check (role in ('curator', 'moderator', 'founder'));

-- When the role was given. The authenticator app must be older (private.is_moderator, below).
alter table public.users add column role_since timestamptz;
update public.users set role_since = pg_catalog.now() where role <> 'curator';
alter table public.users add constraint users_role_since_check check ((role = 'curator') = (role_since is null));

comment on column public.users.role_since is
  'When a moderator or founder was given their role. Null for a curator. Set only by ops.set_role.';

create or replace function private.mark_user_deleted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.users
  set status = 'deleted', role = 'curator', role_since = null, deleted_at = coalesce(deleted_at, pg_catalog.now())
  where id = old.id;
  return old;
end
$$;

insert into public.settings (key, value, is_public, applies_to_existing, description) values
  ('role_code_hours', '12', false, true,
   'How many hours a moderator or founder can use their role after giving a code, before it''s asked for again.');

-- Whether the caller may moderate now: an active moderator or founder, on a session that gave a code
-- from their authenticator app in the last role_code_hours. All of it is read from Auth's own record
-- of the session, never from the claims.
--
-- The authenticator must have been added before the role was given. If someone's phone is lost and
-- its entry is removed, whoever has their password could add a phone of their own: they would then
-- have the account, but not the role, until a founder gives it again.
create or replace function private.is_moderator()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.current_session_ok() and exists (
    select 1
    from public.users as u
    join auth.sessions as s on s.user_id = u.id
    join auth.mfa_factors as f on f.id = s.factor_id and f.user_id = u.id
    join auth.mfa_amr_claims as c on c.session_id = s.id
    where u.id = auth.uid()
      and u.role in ('moderator', 'founder')
      and u.status = 'active'
      and s.id = (nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id')::uuid
      and s.aal = 'aal2'
      and f.factor_type = 'totp'
      and f.status = 'verified'
      and f.created_at < u.role_since
      and c.authentication_method = 'totp'
      and c.updated_at > pg_catalog.now()
        - pg_catalog.make_interval(hours => coalesce((private.setting('role_code_hours'))::int, 12))
  )
$$;

-- The same, for a founder only: roles, settings, articles, and removing a picture for good.
drop function private.is_admin();

create function private.is_founder()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_moderator()
    and exists (select 1 from public.users as u where u.id = auth.uid() and u.role = 'founder')
$$;

revoke all on function private.is_founder() from public, anon, authenticated, service_role;
grant execute on function private.is_founder() to authenticated;

-- The caller's own account, for GET /api/me and for the API's check of a moderator or founder route.
-- two_factor: an authenticator app is on. role_ready: their role can be used on this session now.
-- Nothing for a session that doesn't count, or a deleted account.
drop function private.my_account();

create function private.my_account()
returns table (handle text, role text, status text, two_factor boolean, role_ready boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select u.handle, u.role, u.status,
    exists (select 1 from auth.mfa_factors as f where f.user_id = u.id and f.status = 'verified'),
    private.is_moderator()
  from public.users as u
  where u.id = auth.uid() and u.status <> 'deleted' and private.current_session_ok()
$$;

revoke all on function private.my_account() from public, anon, authenticated, service_role;
grant execute on function private.my_account() to authenticated;

-- Nobody may call themselves founder, either.
create or replace function private.handle_is_reserved(handle text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.regexp_replace(handle_is_reserved.handle, '[0-9]+$', '') = any (array[
    'admin', 'moderator', 'mod', 'support', 'help', 'official', 'staff', 'team', 'system', 'root',
    'bi', 'borrowed', 'instruction', 'borrowedinstruction', 'deleted', 'anonymous', 'null', 'founder'
  ])
$$;


-- 3. A limit on codes -----------------------------------------------------------------------------

-- A code has six digits, and Supabase Auth limits tries only per internet address (15 calls a minute,
-- its documentation says), never per account. So BI counts them per account. Every code counts, right
-- or wrong. ops.clear_code_tries (below) starts someone's day again.
alter table public.rate_limits drop constraint rate_limits_action_check;
alter table public.rate_limits add constraint rate_limits_action_check check (
  action in ('reading', 'like', 'label', 'flag', 'removal_request', 'duplicate_check', 'draw', 'delete', 'upload', 'edit', 'code')
);

insert into public.settings (key, value, is_public, applies_to_existing, description) values
  ('code_tries_per_day', '20', false, false,
   'How many codes from an authenticator app one account may try in a day, right or wrong.');

create or replace function private.spend_limit(action text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  allowed int;
  span interval;
  starts timestamptz;
  used int;
begin
  if me is null then
    return;
  end if;
  case action
    when 'reading' then allowed := (private.setting('readings_per_day'))::int; span := interval '1 day';
    when 'like' then allowed := (private.setting('likes_per_hour'))::int; span := interval '1 hour';
    when 'label' then allowed := (private.setting('labels_per_hour'))::int; span := interval '1 hour';
    when 'flag' then allowed := (private.setting('flags_per_day'))::int; span := interval '1 day';
    when 'removal_request' then allowed := (private.setting('removal_requests_per_day'))::int; span := interval '1 day';
    when 'duplicate_check' then allowed := (private.setting('duplicate_checks_per_hour'))::int; span := interval '1 hour';
    when 'draw' then allowed := (private.setting('draws_per_minute'))::int; span := interval '1 minute';
    when 'delete' then allowed := (private.setting('deletions_per_hour'))::int; span := interval '1 hour';
    when 'upload' then allowed := (private.setting('uploads_per_day'))::int; span := interval '1 day';
    when 'edit' then allowed := (private.setting('edits_per_day'))::int; span := interval '1 day';
    when 'code' then allowed := (private.setting('code_tries_per_day'))::int; span := interval '1 day';
    else raise exception 'Unknown action.' using errcode = '22023';
  end case;
  starts := pg_catalog.date_bin(span, pg_catalog.now(), timestamptz '2000-01-01 00:00+00');

  insert into public.rate_limits as l (user_id, action, window_start, n)
  values (me, spend_limit.action, starts, 1)
  on conflict on constraint rate_limits_pkey do update set n = l.n + 1
  returning l.n into used;

  if used > coalesce(allowed, 0) then
    raise exception 'That''s enough for now.' using errcode = 'BI429',
      detail = pg_catalog.to_char((starts + span) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  end if;
end
$$;

-- Counts one try at a code, before the API asks Supabase Auth to check it. The one thing a session
-- that still owes its code may do in the database. Refused for a session that isn't live (42501).
create function private.spend_code_try()
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not private.session_is_live() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  perform private.spend_limit('code');
end
$$;

revoke all on function private.spend_code_try() from public, anon, authenticated, service_role;
grant execute on function private.spend_code_try() to authenticated;


-- 4. The log --------------------------------------------------------------------------------------

-- Until now every entry was an operator's, by name, about something with a number. An entry can now
-- also be a signed-in moderator's or founder's (actor_id), be about an account (target_user), and hold
-- details, such as a role before and after. Accounts are named by id with no foreign key, like every
-- other target, so the log outlasts what it's about. What's in it already doesn't change.
alter table public.moderation_log alter column operator drop not null;
alter table public.moderation_log alter column target_id drop not null;
alter table public.moderation_log
  add column actor_id uuid,
  add column target_user uuid,
  add column details jsonb;

alter table public.moderation_log drop constraint moderation_log_target_type_check;
alter table public.moderation_log add constraint moderation_log_target_type_check check (
  target_type in ('image', 'image_label', 'label', 'reading', 'blocked_hash', 'report', 'label_removal_request', 'outbox_job', 'setting', 'image_edit', 'account')
);
alter table public.moderation_log add constraint moderation_log_one_actor check (
  (operator is null) <> (actor_id is null)
);
alter table public.moderation_log add constraint moderation_log_one_target check (
  (target_type = 'account') = (target_user is not null) and (target_type = 'account') = (target_id is null)
);
alter table public.moderation_log add constraint moderation_log_details_check check (
  details is null or (pg_catalog.jsonb_typeof(details) = 'object' and pg_catalog.pg_column_size(details) <= 8192)
);

comment on table public.moderation_log is
  'What operators, moderators and founders did, to what, and why. Readable by no app role.';

-- Decides who is acting, checks the reason, and writes the log. Two doors, never both:
--   nobody signed in (Supabase's SQL editor): an operator's name, as in the operators setting;
--   someone signed in: a moderator or founder whose role is ready now, named by their session. A
--   typed name is refused, so nobody can sign as someone else.
-- A command only founders may use checks private.is_founder() itself, as well. Not callable by any
-- app role.
drop function private.log_action(text, text, text, bigint, text);

create function private.log_action(
  operator text,
  action text,
  target_type text,
  target_id bigint,
  reason text,
  target_user uuid default null,
  details jsonb default null
)
returns void
language plpgsql
volatile
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
begin
  if me is null then
    if operator is null or not coalesce(private.setting('operators') ? operator, false) then
      raise exception 'Unknown operator: use your own name, as in the operators setting.' using errcode = '22023';
    end if;
  else
    if operator is not null then
      raise exception 'Someone signed in acts as themselves, not under a typed name.' using errcode = '42501';
    end if;
    if not private.is_moderator() then
      raise exception 'Only a moderator or founder can do this.' using errcode = '42501';
    end if;
  end if;
  if reason is null or reason ~ '^\s*$' then
    raise exception 'Give a reason: it goes in the log.' using errcode = '22023';
  end if;
  insert into public.moderation_log (operator, actor_id, action, target_type, target_id, target_user, details, reason)
  values (operator, me, action, target_type, target_id, target_user, details, pg_catalog.btrim(reason));
end
$$;

revoke all on function private.log_action(text, text, text, bigint, text, uuid, jsonb) from public, anon, authenticated, service_role;


-- 5. Giving and taking roles ----------------------------------------------------------------------

-- Gives an account a role (moderator or founder), or takes it away (curator). A role is refused to an
-- account that hasn't turned on two-factor sign-in, and the last founder can't be removed. It ends
-- the person's sessions, so the change counts at once: they sign in again. Giving someone the role
-- they already have is allowed: that's how a role comes back after a lost phone.
create function ops.set_role(username text, role text, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  wanted constant text := pg_catalog.lower(pg_catalog.btrim(username));
  person uuid;
  old_role text;
  account_status text;
begin
  if set_role.role is null or set_role.role not in ('curator', 'moderator', 'founder') then
    raise exception 'A role is curator, moderator or founder.' using errcode = '22023';
  end if;
  -- Changes to founders wait for each other, so two founders can't remove one another at once.
  perform 1 from public.users as u where u.role = 'founder' order by u.id for update;
  select u.id, u.role, u.status into person, old_role, account_status
  from public.users as u where u.handle = wanted for update;
  if person is null or account_status = 'deleted' then
    raise exception 'Nobody has the username %.', wanted using errcode = '22023';
  end if;
  if set_role.role <> 'curator' then
    if account_status <> 'active' then
      raise exception '%''s account isn''t active.', wanted using errcode = '22023';
    end if;
    if not exists (
      select from auth.mfa_factors as f
      where f.user_id = person and f.factor_type = 'totp' and f.status = 'verified'
    ) then
      raise exception '% hasn''t turned on two-factor sign-in yet: that comes first, in the Account panel.', wanted
        using errcode = '22023';
    end if;
  end if;
  if old_role = 'founder' and set_role.role <> 'founder' and not exists (
    select from public.users as u where u.role = 'founder' and u.status = 'active' and u.id <> person
  ) then
    raise exception '% is the last founder: make someone else a founder first.', wanted using errcode = '22023';
  end if;

  perform private.log_action(
    operator, 'set_role', 'account', null, reason, person,
    pg_catalog.jsonb_build_object('from', old_role, 'to', set_role.role)
  );
  update public.users as u
  set role = set_role.role,
      role_since = case when set_role.role = 'curator' then null else pg_catalog.clock_timestamp() end
  where u.id = person;
  delete from auth.sessions as s where s.user_id = person;
  return pg_catalog.format('%s is now a %s (was %s). They sign in again to use it.', wanted, set_role.role, old_role);
end
$$;

-- For someone who has lost their phone, once you're sure it's really them: takes their authenticator
-- app off and ends their sessions, so they can sign in with their password and add a new one. If they
-- are a moderator or founder, the role stays in name but does nothing until ops.set_role gives it
-- again, after they've added the new one.
create function ops.turn_off_two_factor(username text, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  wanted constant text := pg_catalog.lower(pg_catalog.btrim(username));
  person uuid;
  held_role text;
begin
  select u.id, u.role into person, held_role
  from public.users as u where u.handle = wanted and u.status <> 'deleted' for update;
  if person is null then
    raise exception 'Nobody has the username %.', wanted using errcode = '22023';
  end if;
  if not exists (select from auth.mfa_factors as f where f.user_id = person) then
    raise exception '% has no two-factor sign-in to turn off.', wanted using errcode = '22023';
  end if;
  perform private.log_action(operator, 'turn_off_two_factor', 'account', null, reason, person);
  delete from auth.sessions as s where s.user_id = person;
  delete from auth.mfa_factors as f where f.user_id = person;
  return pg_catalog.format('Two-factor sign-in is off for %s, and they''re signed out everywhere.', wanted)
    || case when held_role = 'curator' then ''
       else pg_catalog.format(' Once they''ve added a new one, give the role again: ops.set_role(''%s'', ''%s'', …).', wanted, held_role) end;
end
$$;

-- For someone told they've tried too many codes today. If it wasn't them, whoever it was has their
-- password: they sign in as soon as this is done, and change it.
create function ops.clear_code_tries(username text, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  wanted constant text := pg_catalog.lower(pg_catalog.btrim(username));
  person uuid;
begin
  select u.id into person from public.users as u where u.handle = wanted and u.status <> 'deleted';
  if person is null then
    raise exception 'Nobody has the username %.', wanted using errcode = '22023';
  end if;
  delete from public.rate_limits as l where l.user_id = person and l.action = 'code';
  if not found then
    raise exception '% hasn''t tried any codes lately.', wanted using errcode = '22023';
  end if;
  perform private.log_action(operator, 'clear_code_tries', 'account', null, reason, person);
  return pg_catalog.format('%s can try codes again. If those tries weren''t theirs, they should change their password now.', wanted);
end
$$;

revoke all on function ops.set_role(text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function ops.turn_off_two_factor(text, text, text) from public, anon, authenticated, service_role;
revoke all on function ops.clear_code_tries(text, text, text) from public, anon, authenticated, service_role;
