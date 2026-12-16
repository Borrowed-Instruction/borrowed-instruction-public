-- People and settings: BI's own row for each account (its random username, role and status), the
-- usernames people have given up, and the settings table. The first of the four schema pull requests
-- (docs/architecture.md, "Next: the full schema"; product docs, kept outside this repo).
--
-- Every table here has row-level security, on and forced, and grants only as listed in
-- tests/db/allowlist.ts. Nobody writes these tables directly: changes go through the narrow
-- functions below, which run with their owner's rights and are on the allowlist too.


-- 1. Accounts -------------------------------------------------------------------------------------

-- One row for each account in Supabase Auth, with the same id. It isn't tied to auth.users by a
-- foreign key on purpose: deleting an account erases what it added and empties its sign-in details,
-- but this row stays (status 'deleted'), so its username is never given to anyone else.
create table public.users (
  id uuid primary key,
  -- The username: random, a word and a number, such as mei27 (decided 2026-11-08).
  handle text not null unique check (handle ~ '^[a-z][a-z0-9]{2,23}$'),
  role text not null default 'curator' check (role in ('curator', 'moderator', 'editor', 'admin')),
  -- Limited accounts can read but not add. Suspended and deleted accounts can't sign in.
  status text not null default 'active' check (status in ('active', 'limited', 'suspended', 'deleted')),
  contribution_count integer not null default 0 check (contribution_count >= 0),
  -- Blocks deleting the account while evidence is being kept.
  legal_hold boolean not null default false,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  check ((status = 'deleted') = (deleted_at is not null)),
  -- A deleted account keeps no role.
  check (status <> 'deleted' or role = 'curator')
);

comment on table public.users is
  'BI''s row for each account: its random username, role and status. Never hard-deleted.';

alter table public.users enable row level security;
alter table public.users force row level security;

-- Anyone may see usernames, next to what people added, and nothing else: not a role, a status or a
-- count, and not a deleted account's username. Everything else about an account is read through
-- private.my_account(), by its owner only.
grant select (id, handle) on public.users to anon, authenticated;

create policy usernames_are_public on public.users
  for select to anon, authenticated
  using (status <> 'deleted');

-- Usernames people have changed away from. None is given to anyone again, so nobody can pose as a
-- past user. Readable by no app role.
create table public.retired_handles (
  handle text primary key check (handle ~ '^[a-z][a-z0-9]{2,23}$'),
  user_id uuid not null references public.users (id),
  retired_at timestamptz not null default now()
);

create index retired_handles_by_user on public.retired_handles (user_id, retired_at);

comment on table public.retired_handles is 'Usernames given up. Never given to anyone again.';

alter table public.retired_handles enable row level security;
alter table public.retired_handles force row level security;


-- 2. Settings -------------------------------------------------------------------------------------

-- Thresholds and switches that change without a deploy. Anyone may read the public ones, so the
-- screens never hard-code "3". Only admins will change them, through a logged function (later).
create table public.settings (
  key text primary key check (key ~ '^[a-z][a-z_]{1,62}$'),
  value jsonb not null,
  is_public boolean not null default false,
  -- Whether a change also applies to what's already there, or only from now on.
  applies_to_existing boolean not null default false,
  description text not null,
  updated_at timestamptz not null default now()
);

comment on table public.settings is 'Thresholds and switches. The public ones are readable by anyone.';

alter table public.settings enable row level security;
alter table public.settings force row level security;

grant select (key, value) on public.settings to anon, authenticated;

create policy public_settings_are_readable on public.settings
  for select to anon, authenticated
  using (is_public);

insert into public.settings (key, value, is_public, applies_to_existing, description) values
  ('field_opens_at_images', '3', true, true, 'A field opens when this many images carry its label...'),
  ('field_opens_at_people', '2', true, true, '...added by at least this many different people.'),
  ('auto_hide_at_flags', '3', false, false,
   'Flags from this many different active accounts hide an image, or a label on one, until a moderator decides.'),
  ('uploads_enabled', 'true', true, false, 'Off pauses uploads, without a deploy.'),
  ('signups_enabled', 'true', true, false, 'Off pauses sign-ups, without a deploy.'),
  ('reading_max_chars', '1000', true, false, 'The longest a reading may be, in characters, as plain text.'),
  ('reading_pin_min_likes', '2', true, true,
   'Likes from different active accounts a reading needs before it''s pinned.'),
  ('delete_undo_seconds', '10', true, false, 'How long Undo is offered after someone deletes what they added.'),
  ('handle_draws_per_day', '3', true, false, 'How many new random usernames one account may draw in a day.');

-- A setting's value, for the functions below. Not callable by any app role.
create function private.setting(setting_key text)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select value from public.settings where key = setting_key
$$;

revoke all on function private.setting(text) from public, anon, authenticated, service_role;


-- 3. Random usernames -----------------------------------------------------------------------------

-- A free username: a word and a number. The words are short names in the style of Justin's
-- prototype, mixed with short art words; Justin can edit both lists. The number grows when names
-- run short, and skips a few numbers with unwanted meanings. Not callable by any app role.
create function private.random_handle()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  names constant text[] := array[
    'ada', 'aiko', 'alma', 'ana', 'anya', 'ari', 'arno', 'aya', 'bea', 'cai', 'dara', 'dev',
    'edda', 'eli', 'emi', 'ena', 'eva', 'ezra', 'femi', 'finn', 'gia', 'hana', 'hsu', 'ida',
    'ila', 'ines', 'ira', 'ivo', 'jae', 'jin', 'joa', 'jun', 'kai', 'kemi', 'kira', 'lea',
    'leo', 'liv', 'lou', 'luca', 'luz', 'mae', 'maia', 'mei', 'milo', 'mira', 'nia', 'nico',
    'nina', 'noa', 'nour', 'ola', 'omar', 'oona', 'otto', 'pia', 'rafa', 'ren', 'rio', 'rosa',
    'sana', 'sol', 'tai', 'tala', 'teo', 'tom', 'uma', 'una', 'vida', 'yara', 'yui', 'zara',
    'zia', 'zoe'
  ];
  art_words constant text[] := array[
    'atelier', 'azure', 'brush', 'burin', 'canvas', 'carmine', 'chalk', 'charcoal', 'chisel',
    'cobalt', 'collage', 'crayon', 'easel', 'enamel', 'etching', 'folio', 'frame', 'fresco',
    'frieze', 'gesso', 'gilt', 'glaze', 'gouache', 'graphite', 'impasto', 'indigo', 'ink',
    'intaglio', 'kaolin', 'kiln', 'lacquer', 'lapis', 'linen', 'lino', 'loom', 'madder',
    'mosaic', 'motif', 'mural', 'ochre', 'palette', 'paper', 'pastel', 'patina', 'plinth',
    'quill', 'relief', 'salon', 'sepia', 'sfumato', 'sienna', 'sketch', 'stencil', 'studio',
    'tempera', 'umber', 'umbra', 'varnish', 'vellum', 'woodcut'
  ];
  unwanted_numbers constant int[] := array[14, 69, 88, 420, 666, 1312, 1488];
  words constant text[] := names || art_words;
  largest int;
  number int;
  candidate text;
begin
  for attempt in 1..60 loop
    largest := case when attempt <= 30 then 999 when attempt <= 50 then 9999 else 99999 end;
    number := 1 + floor(random() * largest)::int;
    continue when number = any (unwanted_numbers);
    candidate := words[1 + floor(random() * pg_catalog.array_length(words, 1))::int] || number::text;
    if not exists (select from public.users where handle = candidate)
       and not exists (select from public.retired_handles where handle = candidate) then
      return candidate;
    end if;
  end loop;
  raise exception 'No free username found.';
end
$$;

revoke all on function private.random_handle() from public, anon, authenticated, service_role;


-- 4. A row for every account ----------------------------------------------------------------------

-- Supabase Auth makes the account; this makes BI's row for it, with a random username. Runs with its
-- owner's rights, inside Auth's own transaction. Two sign-ups drawing the same name at once: the
-- unique username makes one retry.
create function private.create_user_row()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  for attempt in 1..5 loop
    begin
      insert into public.users (id, handle) values (new.id, private.random_handle())
      on conflict (id) do nothing;
      return new;
    exception when unique_violation then
      if attempt = 5 then
        raise;
      end if;
    end;
  end loop;
  return new;
end
$$;

revoke all on function private.create_user_row() from public, anon, authenticated, service_role;

create trigger bi_create_user_row
  after insert on auth.users
  for each row execute function private.create_user_row();

-- An account deleted in Supabase Auth itself (in the dashboard, say) marks BI's row deleted, with no
-- role, and keeps its username so nobody else gets it. BI's own account deletion does the same,
-- after erasing what the account added.
create function private.mark_user_deleted()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.users
  set status = 'deleted', role = 'curator', deleted_at = coalesce(deleted_at, pg_catalog.now())
  where id = old.id;
  return old;
end
$$;

revoke all on function private.mark_user_deleted() from public, anon, authenticated, service_role;

create trigger bi_mark_user_deleted
  after delete on auth.users
  for each row execute function private.mark_user_deleted();

-- Accounts made before this migration (on staging, the test person) get their row now, one at a
-- time, so no two are given the same name.
do $$
declare
  account record;
begin
  for account in select id from auth.users where id not in (select id from public.users) loop
    insert into public.users (id, handle) values (account.id, private.random_handle());
  end loop;
end
$$;


-- 5. Who is asking --------------------------------------------------------------------------------
-- These run with their owner's rights, so they can read the account and Auth's session, and answer
-- only about the caller, whose session the database checks itself (private.current_session_ok).

-- The caller's username, role and status, for GET /api/me. Nothing for a session that isn't live,
-- or a deleted account.
create function private.my_account()
returns table (handle text, role text, status text)
language sql
stable
security definer
set search_path = ''
as $$
  select u.handle, u.role, u.status
  from public.users as u
  where u.id = auth.uid() and u.status <> 'deleted' and private.current_session_ok()
$$;

-- Whether the caller may add things: signed in, with a live session, and active.
create function private.is_active_curator()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.users as u
    where u.id = auth.uid() and u.status = 'active' and private.current_session_ok()
  )
$$;

-- Whether the caller may moderate: an active moderator or admin, signed in with two factors. The
-- level comes from Auth's own record of the session, never from the claims.
create function private.is_moderator()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.users as u
    join auth.sessions as s on s.user_id = u.id
    where u.id = auth.uid()
      and u.role in ('moderator', 'admin')
      and u.status = 'active'
      and s.id = (nullif(pg_catalog.current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id')::uuid
      and s.aal = 'aal2'
      and private.current_session_ok()
  )
$$;

-- The same, for an admin only: settings and roles.
create function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.is_moderator()
    and exists (select 1 from public.users as u where u.id = auth.uid() and u.role = 'admin')
$$;

-- Draws a new random username for the caller, a few times a day at most (handle_draws_per_day).
-- The old one is retired, never to be given out again. Refused for a session that isn't live, or an
-- account that's suspended or deleted. Too many draws: SQLSTATE BI429.
create function private.draw_new_handle()
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  draws_per_day constant int := coalesce((private.setting('handle_draws_per_day'))::int, 3);
  old_handle text;
  new_handle text;
begin
  if me is null or not private.current_session_ok() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select handle into old_handle from public.users where id = me and status in ('active', 'limited') for update;
  if old_handle is null then
    raise exception 'This account can''t change its username.' using errcode = '42501';
  end if;
  if (select count(*) from public.retired_handles
      where user_id = me and retired_at > pg_catalog.now() - interval '1 day') >= draws_per_day then
    raise exception 'Too many new usernames today.' using errcode = 'BI429';
  end if;
  insert into public.retired_handles (handle, user_id) values (old_handle, me);
  for attempt in 1..5 loop
    begin
      new_handle := private.random_handle();
      update public.users set handle = new_handle where id = me;
      return new_handle;
    exception when unique_violation then
      if attempt = 5 then
        raise;
      end if;
    end;
  end loop;
  return new_handle;
end
$$;

revoke all on function private.my_account() from public, anon, authenticated, service_role;
revoke all on function private.is_active_curator() from public, anon, authenticated, service_role;
revoke all on function private.is_moderator() from public, anon, authenticated, service_role;
revoke all on function private.is_admin() from public, anon, authenticated, service_role;
revoke all on function private.draw_new_handle() from public, anon, authenticated, service_role;

grant execute on function private.my_account() to authenticated;
grant execute on function private.is_active_curator() to authenticated;
grant execute on function private.is_moderator() to authenticated;
grant execute on function private.is_admin() to authenticated;
grant execute on function private.draw_new_handle() to authenticated;
