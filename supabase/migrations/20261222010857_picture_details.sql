-- Editing a picture's details, flagging readings and three-word labels. Pull request 26
-- (docs/architecture.md, "Next: 25, Justin's changes and the viewing layout"; product docs, kept
-- outside this repo).
--
-- Decided by Sahor on 2026-12-21: anyone signed in can edit a picture's details, and every change is
-- kept in a history that signed-in people see in Activity and can flag. Readings can be flagged (they
-- couldn't, decided 2026-11-09). A label is three words at most.
--
-- One new table, image_edits, with row-level security on and forced. It holds old and new values, so
-- operators can hide an edit and put the old values back (supabase/OPERATORS.md). One new function
-- people call, private.edit_picture_details, runs with its owner's rights and is on the allowlist in
-- tests/db/allowlist.ts, with everything else granted here.


-- 1. The history of a picture's details ----------------------------------------------------------

-- Whether an edit's changes are in their shape: one or more of the five fields, each with the value
-- before and after, as text or null (unknown, or no link), within the columns' limits and with no
-- control characters. Not callable by any app role.
create function private.edit_changes_ok(changes jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_typeof(changes) = 'object'
    and changes <> '{}'::jsonb
    and not exists (
      select 1
      from pg_catalog.jsonb_each(case when pg_catalog.jsonb_typeof(changes) = 'object' then changes else '{}' end) as c (field, change)
      where c.field not in ('title', 'creator', 'year', 'location', 'link')
        or pg_catalog.jsonb_typeof(c.change) <> 'object'
        or not (c.change ? 'from' and c.change ? 'to')
        or (c.change - 'from' - 'to') <> '{}'::jsonb
        or exists (
          select 1
          from pg_catalog.jsonb_each(case when pg_catalog.jsonb_typeof(c.change) = 'object' then c.change else '{}' end) as v (side, value)
          where pg_catalog.jsonb_typeof(v.value) not in ('string', 'null')
            or (pg_catalog.jsonb_typeof(v.value) = 'string' and (
              pg_catalog.char_length(v.value #>> '{}') not between 1 and
                case c.field when 'year' then 60 when 'link' then 2000 else 300 end
              or (v.value #>> '{}') ~ '[[:cntrl:]]'
            ))
        )
    )
$$;

revoke all on function private.edit_changes_ok(jsonb) from public, anon, authenticated, service_role;

create table public.image_edits (
  id bigint generated always as identity primary key,
  image_id bigint not null references public.images (id) on delete cascade,
  -- Who made it: a person, or an operator putting values back. A deleted account's edits stay, and
  -- no longer name it.
  edited_by uuid references public.users (id),
  by_operator text check (by_operator ~ '^[a-z]{2,20}$'),
  changes jsonb not null check (private.edit_changes_ok(changes)),
  -- Out of Activity: an operator hid it.
  hidden boolean not null default false,
  created_at timestamptz not null default now(),
  check ((edited_by is null) <> (by_operator is null))
);

create index image_edits_by_picture on public.image_edits (image_id, id);

comment on table public.image_edits is 'Every change to a picture''s details. Signed-in people read it while the picture is visible.';

alter table public.image_edits enable row level security;
alter table public.image_edits force row level security;

-- Only the functions below write it: no app role has insert, update or delete.
grant select (id, image_id, edited_by, by_operator, changes, hidden, created_at) on public.image_edits to authenticated;

create policy history_of_pictures_people_may_see on public.image_edits
  for select to authenticated
  using (
    not hidden
    and (select private.current_session_ok())
    and exists (
      select 1 from public.images as i
      where i.id = image_edits.image_id and i.status = 'live' and i.visibility = 'public'
    )
  );


-- 2. Limits ----------------------------------------------------------------------------------------

alter table public.rate_limits drop constraint rate_limits_action_check;
alter table public.rate_limits add constraint rate_limits_action_check check (
  action in ('reading', 'like', 'label', 'flag', 'removal_request', 'duplicate_check', 'draw', 'delete', 'upload', 'edit')
);

insert into public.settings (key, value, is_public, applies_to_existing, description) values
  ('edits_per_day', '20', false, false, 'How many times one account may save a change to a picture''s details in a day.');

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


-- 3. Saving a change to a picture's details -----------------------------------------------------
-- A field left null and not marked unknown stays as it is; a link is taken off only when asked. Only
-- a live, public picture that isn't held: anything else answers 'gone', as a picture that isn't there
-- does. Each save counts toward edits_per_day, before anything is looked up, so trying ids costs the
-- same. The picture is locked first, so two saves at once go one after the other. Only what changed
-- is written and recorded; if nothing did, nothing is. Its cached answers are cleared.

create function private.edit_picture_details(
  picture bigint, new_title text, new_creator text, new_year text, new_location text, new_link text,
  marked_unknown text[], remove_link boolean
)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  unknowns constant text[] := coalesce(marked_unknown, '{}'::text[]);
  no_link constant boolean := coalesce(remove_link, false);
  now_is record;
  next_title text;
  next_creator text;
  next_year text;
  next_location text;
  next_link text;
  next_unknown text[];
  changed jsonb := '{}'::jsonb;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  perform private.spend_limit('edit');

  if not (unknowns <@ array['title', 'creator', 'year', 'location']::text[])
     or pg_catalog.cardinality(unknowns) <> (select count(distinct m.field) from unnest(unknowns) as m (field))
     or (new_title is not null and 'title' = any (unknowns))
     or (new_creator is not null and 'creator' = any (unknowns))
     or (new_year is not null and 'year' = any (unknowns))
     or (new_location is not null and 'location' = any (unknowns))
     or (new_link is not null and no_link) then
    raise exception 'Give a value or mark it unknown, not both.' using errcode = '22023';
  end if;
  -- A new link is an http or https address. One saved before stays as it was.
  if new_link is not null and new_link !~* '^https?://' then
    raise exception 'A link starts with http:// or https://.' using errcode = '22023';
  end if;

  select i.id, i.title, i.creator, i.year, i.location, i.source_url, i.unknown into now_is from public.images as i
  where i.id = picture and i.status = 'live' and i.visibility = 'public' and not i.legal_hold
  for no key update;
  if not found then
    return 'gone';
  end if;

  next_title := case when 'title' = any (unknowns) then null else coalesce(new_title, now_is.title) end;
  next_creator := case when 'creator' = any (unknowns) then null else coalesce(new_creator, now_is.creator) end;
  next_year := case when 'year' = any (unknowns) then null else coalesce(new_year, now_is.year) end;
  next_location := case when 'location' = any (unknowns) then null else coalesce(new_location, now_is.location) end;
  next_link := case when no_link then null else coalesce(new_link, now_is.source_url) end;
  next_unknown := array(
    select f.field
    from unnest(array['title', 'creator', 'year', 'location']) with ordinality as f (field, n)
    where f.field = any (unknowns)
       or (f.field = any (now_is.unknown) and case f.field
             when 'title' then new_title when 'creator' then new_creator
             when 'year' then new_year else new_location end is null)
    order by f.n
  );

  if next_title is distinct from now_is.title then
    changed := changed || pg_catalog.jsonb_build_object('title', pg_catalog.jsonb_build_object('from', now_is.title, 'to', next_title));
  end if;
  if next_creator is distinct from now_is.creator then
    changed := changed || pg_catalog.jsonb_build_object('creator', pg_catalog.jsonb_build_object('from', now_is.creator, 'to', next_creator));
  end if;
  if next_year is distinct from now_is.year then
    changed := changed || pg_catalog.jsonb_build_object('year', pg_catalog.jsonb_build_object('from', now_is.year, 'to', next_year));
  end if;
  if next_location is distinct from now_is.location then
    changed := changed || pg_catalog.jsonb_build_object('location', pg_catalog.jsonb_build_object('from', now_is.location, 'to', next_location));
  end if;
  if next_link is distinct from now_is.source_url then
    changed := changed || pg_catalog.jsonb_build_object('link', pg_catalog.jsonb_build_object('from', now_is.source_url, 'to', next_link));
  end if;
  if changed = '{}'::jsonb then
    return 'unchanged';
  end if;

  update public.images as i
  set title = next_title, creator = next_creator, year = next_year, location = next_location,
      source_url = next_link, unknown = next_unknown
  where i.id = now_is.id;
  insert into public.image_edits (image_id, edited_by, changes) values (now_is.id, me, changed);
  perform private.queue_job(
    'delete_cached', pg_catalog.jsonb_build_object('tags', private.picture_tags(now_is.id)), 'delete_cached:image:' || now_is.id, 1::smallint
  );
  return 'saved';
end
$$;

revoke all on function private.edit_picture_details(bigint, text, text, text, text, text, text[], boolean)
  from public, anon, authenticated, service_role;
grant execute on function private.edit_picture_details(bigint, text, text, text, text, text, text[], boolean)
  to authenticated;


-- 4. Flags on readings and on edits ---------------------------------------------------------------
-- A reading that's live and public on a live, public picture, and an edit people can see, may be
-- flagged by anyone but its author. Flags don't change anything: a flagged reading still shows, and
-- its likes and pin stay.

alter table public.reports drop constraint reports_target_type_check;
alter table public.reports add constraint reports_target_type_check check (
  target_type in ('image', 'image_label', 'reading', 'label', 'image_edit')
);

drop policy active_curators_flag_what_they_see on public.reports;

create policy active_curators_flag_what_they_see on public.reports
  for insert to authenticated
  with check (
    reporter_id = (select auth.uid())
    and status = 'open' and category is null
    and (select private.is_active_curator())
    and (
      (target_type = 'image' and exists (
        select 1 from public.images as i
        where i.id = reports.target_id and i.status = 'live' and i.visibility = 'public'
      ))
      or (target_type = 'image_label' and exists (
        select 1 from public.image_labels as il
        join public.images as i on i.id = il.image_id
        where il.id = reports.target_id and il.status = 'live' and i.status = 'live' and i.visibility = 'public'
      ))
      or (target_type = 'reading' and exists (
        select 1 from public.readings as r
        join public.images as i on i.id = r.image_id
        where r.id = reports.target_id and r.status = 'live' and r.visibility = 'public'
          and r.author_id <> (select auth.uid())
          and i.status = 'live' and i.visibility = 'public'
      ))
      or (target_type = 'image_edit' and exists (
        select 1 from public.image_edits as e
        join public.images as i on i.id = e.image_id
        where e.id = reports.target_id and not e.hidden and e.edited_by is distinct from (select auth.uid())
          and i.status = 'live' and i.visibility = 'public'
      ))
    )
  );

-- As before (contributing, 2026-12-07), for readings and edits too: the picture they're on is locked
-- before the flag is saved, so a delete at the same moment can't lose it.
create or replace function private.lock_flagged_picture()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.target_type = 'image' then
    perform 1 from public.images as i where i.id = new.target_id for key share;
  elsif new.target_type = 'image_label' then
    perform 1 from public.image_labels as il
    join public.images as i on i.id = il.image_id
    where il.id = new.target_id
    for key share of i;
  elsif new.target_type = 'reading' then
    perform 1 from public.readings as r
    join public.images as i on i.id = r.image_id
    where r.id = new.target_id
    for key share of i;
  elsif new.target_type = 'image_edit' then
    perform 1 from public.image_edits as e
    join public.images as i on i.id = e.image_id
    where e.id = new.target_id
    for key share of i;
  else
    return new;
  end if;
  if not found then
    raise exception 'That can''t be flagged.' using errcode = '42501';
  end if;
  return new;
end
$$;

-- As before, and an open flag on one of its readings or edits keeps a picture too.
create or replace function private.picture_is_kept(picture bigint)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.images as i
    where i.id = picture and (i.legal_hold or i.status = 'quarantined')
  )
  or exists (
    select 1 from public.reports as f
    where f.status = 'open' and f.target_type = 'image' and f.target_id = picture
  )
  or exists (
    select 1 from public.reports as f
    join public.image_labels as il on il.id = f.target_id
    where f.status = 'open' and f.target_type = 'image_label' and il.image_id = picture
  )
  or exists (
    select 1 from public.reports as f
    join public.readings as r on r.id = f.target_id
    where f.status = 'open' and f.target_type = 'reading' and r.image_id = picture
  )
  or exists (
    select 1 from public.reports as f
    join public.image_edits as e on e.id = f.target_id
    where f.status = 'open' and f.target_type = 'image_edit' and e.image_id = picture
  )
$$;

-- As before (takedowns), but a reading with an open flag keeps its text until the flag is closed. Its
-- author sees it gone at once, as with any deletion.
create or replace function private.purge_deleted_readings()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  undo_window constant interval := pg_catalog.make_interval(
    secs => coalesce((private.setting('delete_undo_seconds'))::int, 10)
  );
  due bigint[];
  erased integer;
begin
  select array_agg(r.id) into due
  from public.readings as r
  join public.images as i on i.id = r.image_id
  where r.status = 'deleted' and r.deleted_at <= pg_catalog.now() - undo_window
    and not i.legal_hold and i.status <> 'quarantined'
    and not exists (
      select 1 from public.reports as f where f.status = 'open' and f.target_type = 'reading' and f.target_id = r.id
    );
  if due is null then
    return 0;
  end if;
  perform 1 from public.images
  where id in (select image_id from public.readings where id = any (due))
  order by id for no key update;
  delete from public.readings as r
  where r.id = any (due) and r.status = 'deleted'
    and not exists (
      select 1 from public.reports as f where f.status = 'open' and f.target_type = 'reading' and f.target_id = r.id
    );
  get diagnostics erased = row_count;
  return erased;
end
$$;


-- 5. Labels of three words at most ----------------------------------------------------------------
-- A backstop for the rule the app applies (src/shared/labels.ts), checked only when a label's text is
-- written: a label saved before stays, and its counts still change. Words are what spaces separate;
-- writing without spaces (Chinese, Japanese, Korean) is limited to 12 characters instead.

create function private.label_is_short(label text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.array_length(pg_catalog.regexp_split_to_array(label, ' '), 1) <= 3
    and (label !~ '[\u3400-\u9fff\uac00-\ud7af\u3040-\u30ff\uf900-\ufaff]' or pg_catalog.char_length(label) <= 12)
$$;

revoke all on function private.label_is_short(text) from public, anon, authenticated, service_role;
-- Whoever adds a label runs the trigger below. It only answers about the text it's given.
grant execute on function private.label_is_short(text) to authenticated;

create function private.refuse_long_label()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not private.label_is_short(new.text) then
    raise exception 'Labels should be only three words.' using errcode = '23514';
  end if;
  return new;
end
$$;

revoke all on function private.refuse_long_label() from public, anon, authenticated, service_role;

create trigger bi_refuse_long_label
  before insert or update of text on public.labels
  for each row execute function private.refuse_long_label();

-- As before (uploads, 2026-11-11), and each label given with an upload is three words at most,
-- checked now, while the person can still be told.
create or replace function private.save_upload_details(
  upload bigint, new_title text, new_creator text, new_year text, new_location text,
  marked_unknown text[], link text, given_labels jsonb, normaliser smallint
)
returns table (state text, duplicate_of bigint)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  most_labels constant int := coalesce((private.setting('upload_labels_max'))::int, 6);
  unknowns constant text[] := coalesce(marked_unknown, '{}'::text[]);
  was_checked timestamptz;
  were_made timestamptz;
  were_saved timestamptz;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  select u.checked_at, u.files_at, u.details_at into was_checked, were_made, were_saved
  from public.uploads as u
  join public.images as i on i.id = u.image_id
  where u.image_id = upload and i.status = 'processing' and i.uploaded_by = me
  for update of u;
  if not found then
    raise exception 'That upload isn''t there.' using errcode = 'BI404';
  end if;
  if was_checked is null then
    raise exception 'That upload hasn''t been checked yet.' using errcode = 'BI409';
  end if;
  if were_saved is not null then
    raise exception 'That upload''s details were already saved.' using errcode = 'BI409';
  end if;

  if not (unknowns <@ array['title', 'creator', 'year', 'location']::text[])
     or pg_catalog.cardinality(unknowns) <> (select count(distinct m.field) from unnest(unknowns) as m (field))
     or (new_title is null) <> ('title' = any (unknowns))
     or (new_creator is null) <> ('creator' = any (unknowns))
     or (new_year is null) <> ('year' = any (unknowns))
     or (new_location is null) <> ('location' = any (unknowns)) then
    raise exception 'Give each of the title, creator, year and location, or mark it unknown.' using errcode = '22023';
  end if;

  -- The link is kept as typed, and the browser makes it a link only if it's an http or https
  -- address. Anything else that names a scheme (javascript:, data:) is refused here as well.
  if link is not null and link ~* '^\s*[a-z][a-z0-9+.-]*:' and link !~* '^https?://' then
    raise exception 'A link starts with http:// or https://.' using errcode = '22023';
  end if;

  if normaliser is null or normaliser < 1
     or given_labels is null or pg_catalog.jsonb_typeof(given_labels) <> 'array'
     or pg_catalog.jsonb_array_length(given_labels) > most_labels then
    raise exception 'Give at most % labels.', most_labels using errcode = '22023';
  end if;
  -- The same rules as the labels table and the text as typed, checked now: the picture may go live
  -- later, in the other step, where the person can no longer be told.
  if exists (
    select 1 from pg_catalog.jsonb_array_elements(given_labels) as g (item)
    where pg_catalog.jsonb_typeof(g.item) <> 'object'
       or pg_catalog.jsonb_typeof(g.item -> 'text') is distinct from 'string'
       or pg_catalog.jsonb_typeof(g.item -> 'raw') is distinct from 'string'
       or char_length(g.item ->> 'text') not between 1 and 100
       or (g.item ->> 'text') !~ '^\S+( \S+)*$'
       or (g.item ->> 'text') ~ '[[:cntrl:]/]'
       or not private.label_is_short(g.item ->> 'text')
       or char_length(g.item ->> 'raw') not between 1 and 200
       or (g.item ->> 'raw') ~ '[[:cntrl:]]'
  ) or (
    select count(*) <> count(distinct g.item ->> 'text')
    from pg_catalog.jsonb_array_elements(given_labels) as g (item)
  ) then
    raise exception 'One of the labels can''t be saved.' using errcode = '22023';
  end if;

  update public.images as i
  set title = new_title, creator = new_creator, year = new_year, location = new_location,
      unknown = unknowns, source_url = link
  where i.id = upload;

  update public.uploads as u
  set details_at = pg_catalog.now(), labels = given_labels, normaliser_version = normaliser
  where u.image_id = upload;

  if were_made is not null then
    return query select p.verdict, p.duplicate_of from private.publish_upload(upload) as p;
    return;
  end if;
  return query select 'waiting'::text, null::bigint;
end
$$;


-- 6. Activity ----------------------------------------------------------------------------------------
-- Changes to details too, while the edit is shown. Activity is for signed-in people only, and so are
-- edits, so a visitor no longer reads this view (nothing did).

revoke select on public.activity from anon;

create or replace view public.activity with (security_invoker = true) as
  select 'upload'::text as kind, i.id as image_id, null::bigint as image_label_id, null::bigint as label_id,
         i.uploaded_by as done_by, i.created_at as happened_at, null::bigint as image_edit_id
  from public.images as i
  where i.status = 'live' and i.visibility = 'public'
  union all
  select 'label'::text, il.image_id, il.id, il.label_id, il.added_by, il.created_at, null::bigint
  from public.image_labels as il
  join public.images as i on i.id = il.image_id
  join public.labels as l on l.id = il.label_id
  where il.status = 'live' and il.context <> 'upload' and l.status = 'live'
    and i.status = 'live' and i.visibility = 'public'
  union all
  select 'edit'::text, e.image_id, null::bigint, null::bigint, e.edited_by, e.created_at, e.id
  from public.image_edits as e
  join public.images as i on i.id = e.image_id
  where not e.hidden and i.status = 'live' and i.visibility = 'public';


-- 7. The operators' commands for edits ---------------------------------------------------------------
-- As the others (supabase/OPERATORS.md): each takes a reason and the operator's name and logs itself
-- first. Hiding and showing an edit is recorded as a change in what's visible.

alter table public.moderation_log drop constraint moderation_log_target_type_check;
alter table public.moderation_log add constraint moderation_log_target_type_check check (
  target_type in ('image', 'image_label', 'label', 'reading', 'blocked_hash', 'report', 'label_removal_request', 'outbox_job', 'setting', 'image_edit')
);

alter table public.visibility_events drop constraint visibility_events_target_type_check;
alter table public.visibility_events add constraint visibility_events_target_type_check check (
  target_type in ('image', 'image_label', 'label', 'reading', 'blocked_hash', 'image_edit')
);

create function ops.hide_picture_edit(edit bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'hide_picture_edit', 'image_edit', edit, reason);
  update public.image_edits set hidden = true where id = edit and not hidden;
  if not found then
    raise exception 'Edit % isn''t shown.', edit using errcode = '22023';
  end if;
  perform private.record_change('status', 'image_edit', edit, 'shown', 'hidden');
  return 'Hidden from Activity. The picture keeps its details: revert it too to take them back.';
end
$$;

create function ops.restore_picture_edit(edit bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'restore_picture_edit', 'image_edit', edit, reason);
  -- An operator's own entry, written by a revert, holds the text that was taken away: it stays out.
  update public.image_edits set hidden = false where id = edit and hidden and by_operator is null;
  if not found then
    raise exception 'Edit % isn''t hidden, or is an operator''s own entry.', edit using errcode = '22023';
  end if;
  perform private.record_change('status', 'image_edit', edit, 'hidden', 'shown');
  return 'Shown in Activity again. The picture''s details don''t change.';
end
$$;

-- Puts back what an edit replaced, in each field that still holds what the edit wrote; one changed
-- again since stays as it is. The edit is hidden, and the history gets the operator's own entry, also
-- hidden, since its "before" is the text being taken away. Later edits can show that text as their
-- "before" too: hide those as well (supabase/OPERATORS.md).
create function ops.revert_picture_edit(edit bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  entry record;
  now_is record;
  item record;
  current_value text;
  back jsonb := '{}'::jsonb;
  kept text[] := '{}'::text[];
  done text[];
begin
  perform private.log_action(operator, 'revert_picture_edit', 'image_edit', edit, reason);
  select e.id, e.image_id, e.changes into entry from public.image_edits as e where e.id = edit;
  if not found then
    raise exception 'There''s no edit %.', edit using errcode = '22023';
  end if;
  select i.title, i.creator, i.year, i.location, i.source_url into now_is from public.images as i
  where i.id = entry.image_id for no key update;

  for item in
    select f.field, entry.changes -> f.field as change
    from unnest(array['title', 'creator', 'year', 'location', 'link']) with ordinality as f (field, n)
    where entry.changes ? f.field
    order by f.n
  loop
    current_value := case item.field
      when 'title' then now_is.title when 'creator' then now_is.creator when 'year' then now_is.year
      when 'location' then now_is.location else now_is.source_url end;
    if current_value is not distinct from (item.change ->> 'to') then
      back := back || pg_catalog.jsonb_build_object(
        item.field, pg_catalog.jsonb_build_object('from', item.change -> 'to', 'to', item.change -> 'from'));
    else
      kept := kept || item.field;
    end if;
  end loop;
  if back = '{}'::jsonb then
    raise exception 'Nothing to put back: what edit % wrote has been changed again since.', edit using errcode = '22023';
  end if;

  update public.images as i set
    title = case when back ? 'title' then back -> 'title' ->> 'to' else i.title end,
    creator = case when back ? 'creator' then back -> 'creator' ->> 'to' else i.creator end,
    year = case when back ? 'year' then back -> 'year' ->> 'to' else i.year end,
    location = case when back ? 'location' then back -> 'location' ->> 'to' else i.location end,
    source_url = case when back ? 'link' then back -> 'link' ->> 'to' else i.source_url end,
    unknown = array(
      select f.field
      from unnest(array['title', 'creator', 'year', 'location']) with ordinality as f (field, n)
      where case when back ? f.field then back -> f.field ->> 'to' is null else f.field = any (i.unknown) end
      order by f.n
    )
  where i.id = entry.image_id;

  update public.image_edits set hidden = true where id = edit and not hidden;
  if found then
    perform private.record_change('status', 'image_edit', edit, 'shown', 'hidden');
  end if;
  insert into public.image_edits (image_id, by_operator, changes, hidden)
  values (entry.image_id, operator, back, true);
  perform private.queue_job(
    'delete_cached', pg_catalog.jsonb_build_object('tags', private.picture_tags(entry.image_id)),
    'delete_cached:image:' || entry.image_id, 0::smallint
  );

  done := array(select k from pg_catalog.jsonb_object_keys(back) as k order by k);
  return pg_catalog.format(
    'Put back: %s.%s The edit is hidden from Activity.',
    pg_catalog.array_to_string(done, ', '),
    case when pg_catalog.cardinality(kept) > 0
      then pg_catalog.format(' Left as they are, changed again since: %s.', pg_catalog.array_to_string(kept, ', '))
      else '' end
  );
end
$$;

revoke all on function ops.hide_picture_edit(bigint, text, text) from public, anon, authenticated, service_role;
revoke all on function ops.restore_picture_edit(bigint, text, text) from public, anon, authenticated, service_role;
revoke all on function ops.revert_picture_edit(bigint, text, text) from public, anon, authenticated, service_role;
