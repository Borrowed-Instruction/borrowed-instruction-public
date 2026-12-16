-- Readings, likes, saves and pairs: what people read in a picture, the readings they like, the
-- pictures they keep in My field, and the pairs they write on in Reading Mode. The third of the four
-- schema pull requests (docs/architecture.md, "Next: the full schema"; the readings spec,
-- docs/spec-readings-and-interactions.md; product docs, kept outside this repo).
--
-- Every table here has row-level security, on and forced, and grants only as listed in
-- tests/db/allowlist.ts. There are no limited or suspended accounts for now (decided 2026-11-08), so
-- every account that exists counts; a deleted account's readings, likes and pairs are erased with it.
--
-- Locks: the triggers and the functions that change a reading lock its picture first, so two changes
-- on one picture take their locks in the same order. The API changes likes and saves only by adding
-- or deleting its own rows, and never locks rows itself.


-- 1. Readings -------------------------------------------------------------------------------------

create table public.readings (
  id bigint generated always as identity primary key,
  image_id bigint not null references public.images (id) on delete cascade,
  -- Always the person writing it.
  author_id uuid not null default auth.uid() references public.users (id),
  -- Plain text, trimmed, with line breaks kept and at most one blank line in a row. No other control
  -- characters. The longest is reading_max_chars (1,000, in settings), checked by a trigger below;
  -- 5,000 is the database's backstop.
  text text not null check (
    char_length(text) between 1 and 5000
    and text !~ '^\s' and text !~ '\s$'
    and text !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f]'
    and text !~ '\n[ ]*\n[ ]*\n'
  ),
  -- deleted: its author deleted it. It's gone from every view at once, Undo can bring it back for a
  -- few seconds, and then it's erased, unless its picture is held (decided 2026-11-05).
  status text not null default 'live' check (status in ('live', 'hidden', 'removed', 'deleted')),
  -- Public in v1. Private readings are kept for later.
  visibility text not null default 'public' check (visibility in ('public', 'private')),
  -- Kept by the triggers below. Nobody likes their own reading, or one on a picture they uploaded
  -- (decided 2026-11-08), so this count is also what the pin uses.
  like_count integer not null default 0 check (like_count >= 0),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  check ((status = 'deleted') = (deleted_at is not null))
);

comment on table public.readings is 'What people read in a picture. Plain text; nobody edits one in v1.';

create index readings_by_picture on public.readings (image_id, created_at desc) where status = 'live';
create index readings_by_author on public.readings (author_id);

-- The reading pinned on each picture, decided by the triggers below.
alter table public.images add column pinned_reading_id bigint references public.readings (id) on delete set null;

alter table public.readings enable row level security;
alter table public.readings force row level security;

grant select (pinned_reading_id) on public.images to anon, authenticated;

-- Anyone may read live, public readings on pictures they may see, with who wrote them and their
-- like count. Moderators see the rest. An active curator may write one on a live, public picture.
-- Status and visibility are readable so that likes, pairs and the views below can check them.
grant select (id, image_id, author_id, text, status, visibility, like_count, created_at)
  on public.readings to anon, authenticated;
grant insert (image_id, text) on public.readings to authenticated;

create policy live_readings_on_pictures_people_may_see on public.readings
  for select to anon, authenticated
  using (
    status = 'live' and visibility = 'public'
    and exists (select 1 from public.images as i where i.id = readings.image_id)
  );

create policy moderators_see_every_reading on public.readings
  for select to authenticated
  using ((select private.is_moderator()));

create policy active_curators_write_readings on public.readings
  for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and status = 'live' and visibility = 'public'
    and (select private.is_active_curator())
    and exists (
      select 1 from public.images as i
      where i.id = readings.image_id and i.status = 'live' and i.visibility = 'public'
    )
  );

-- The longest reading, from settings, so it can change without a migration.
create function private.check_reading_length()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  longest constant int := coalesce(
    (select (s.value)::int from public.settings as s where s.key = 'reading_max_chars'),
    1000
  );
begin
  if pg_catalog.char_length(new.text) > longest then
    raise exception 'This reading is too long.' using errcode = '22001';
  end if;
  return new;
end
$$;

revoke all on function private.check_reading_length() from public, anon, authenticated, service_role;

create trigger bi_check_reading_length
  before insert on public.readings
  for each row execute function private.check_reading_length();

-- A reading on a held picture is never deleted, nor one on a quarantined picture, by anyone. People
-- never meet this: their deletions go through private.delete_my_reading(), below.
create function private.refuse_deleting_held_reading()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.images as i
    where i.id = old.image_id and (i.legal_hold or i.status = 'quarantined')
  ) then
    raise exception 'This picture is held, so its readings can''t be deleted.' using errcode = '55000';
  end if;
  return old;
end
$$;

revoke all on function private.refuse_deleting_held_reading() from public, anon, authenticated, service_role;

create trigger bi_refuse_deleting_held_reading
  before delete on public.readings
  for each row execute function private.refuse_deleting_held_reading();


-- 2. Likes ----------------------------------------------------------------------------------------

-- One like per person per reading. Nobody likes their own reading, or one on a picture they uploaded
-- (decided 2026-11-08), so the uploader can't move the pin and nobody can work out whether they liked
-- a reading. Who liked is readable only by the person who liked: the count is on the reading.
create table public.reading_likes (
  reading_id bigint not null references public.readings (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.users (id),
  created_at timestamptz not null default now(),
  primary key (reading_id, user_id)
);

create index reading_likes_by_person on public.reading_likes (user_id);

comment on table public.reading_likes is 'Likes on readings. Each person sees only their own.';

alter table public.reading_likes enable row level security;
alter table public.reading_likes force row level security;

grant select (reading_id, user_id, created_at) on public.reading_likes to authenticated;
grant insert (reading_id) on public.reading_likes to authenticated;
grant delete on public.reading_likes to authenticated;

-- Each person's own likes, on readings they may see. Once a reading is deleted or hidden its likes
-- are out of sight too, whatever happens to it next, so they can't show whether a picture is held.
create policy own_likes on public.reading_likes
  for select to authenticated
  using (
    user_id = (select auth.uid()) and (select private.current_session_ok())
    and exists (select 1 from public.readings as r where r.id = reading_likes.reading_id)
  );

create policy active_curators_like_readings on public.reading_likes
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (select private.is_active_curator())
    and exists (
      select 1
      from public.readings as r
      join public.images as i on i.id = r.image_id
      where r.id = reading_likes.reading_id
        and r.status = 'live' and r.visibility = 'public'
        and r.author_id <> (select auth.uid())
        and i.status = 'live' and i.visibility = 'public'
        and i.uploaded_by <> (select auth.uid())
    )
  );

create policy active_curators_take_back_their_likes on public.reading_likes
  for delete to authenticated
  using (
    user_id = (select auth.uid()) and (select private.is_active_curator())
    and exists (select 1 from public.readings as r where r.id = reading_likes.reading_id)
  );


-- 3. Counts and the pin ---------------------------------------------------------------------------

-- Re-decides the pinned reading on the given pictures: the live, public reading with the most likes,
-- if it has at least reading_pin_min_likes (2); ties go to the earlier reading. The uploader's like
-- can't be among them. Not callable by any app role.
create function private.repin(picture_ids bigint[])
returns void
language sql
volatile
set search_path = ''
as $$
  with decided as (
    select i.id, (
      select r.id
      from public.readings as r
      where r.image_id = i.id and r.status = 'live' and r.visibility = 'public'
        and r.like_count >= coalesce((private.setting('reading_pin_min_likes'))::int, 2)
      order by r.like_count desc, r.created_at, r.id
      limit 1
    ) as pinned
    from public.images as i
    where i.id = any (picture_ids)
  )
  update public.images as i
  set pinned_reading_id = d.pinned
  from decided as d
  where i.id = d.id and i.pinned_reading_id is distinct from d.pinned
$$;

-- After likes are added or taken back: recount the readings' likes and re-decide their pictures'
-- pins. Locks the pictures first, in id order. Runs with its owner's rights, since nobody else may
-- write the counts.
create function private.count_reading_likes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed_readings bigint[];
  pictures bigint[];
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct reading_id) into changed_readings from new_likes;
  else
    select array_agg(distinct reading_id) into changed_readings from old_likes;
  end if;
  select array_agg(distinct r.image_id order by r.image_id) into pictures
  from public.readings as r where r.id = any (changed_readings);
  if pictures is null then
    return null;
  end if;

  perform 1 from public.images where id = any (pictures) order by id for no key update;

  update public.readings as r
  set like_count = (select count(*) from public.reading_likes as l where l.reading_id = r.id)
  where r.id = any (changed_readings);

  perform private.repin(pictures);
  return null;
end
$$;

-- After readings are written, deleted or change status: recount each picture's live readings and
-- re-decide its pin. Locks the pictures first, in id order. Runs with its owner's rights.
create function private.count_readings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  pictures bigint[];
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct image_id order by image_id) into pictures from new_readings;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct image_id order by image_id) into pictures from old_readings;
  else
    -- Only a change of status or visibility matters; the like trigger updates the counts itself.
    select array_agg(distinct n.image_id order by n.image_id) into pictures
    from new_readings as n
    join old_readings as o on o.id = n.id
    where n.status is distinct from o.status or n.visibility is distinct from o.visibility;
  end if;
  if pictures is null then
    return null;
  end if;

  perform 1 from public.images where id = any (pictures) order by id for no key update;

  update public.images as i
  set reading_count = (
    select count(*) from public.readings as r
    where r.image_id = i.id and r.status = 'live' and r.visibility = 'public'
  )
  where i.id = any (pictures);

  perform private.repin(pictures);
  return null;
end
$$;

revoke all on function private.repin(bigint[]) from public, anon, authenticated, service_role;
revoke all on function private.count_reading_likes() from public, anon, authenticated, service_role;
revoke all on function private.count_readings() from public, anon, authenticated, service_role;

create trigger bi_count_added_likes
  after insert on public.reading_likes
  referencing new table as new_likes
  for each statement execute function private.count_reading_likes();

create trigger bi_count_taken_back_likes
  after delete on public.reading_likes
  referencing old table as old_likes
  for each statement execute function private.count_reading_likes();

create trigger bi_count_written_readings
  after insert on public.readings
  referencing new table as new_readings
  for each statement execute function private.count_readings();

create trigger bi_count_deleted_readings
  after delete on public.readings
  referencing old table as old_readings
  for each statement execute function private.count_readings();

create trigger bi_count_changed_readings
  after update on public.readings
  referencing new table as new_readings old table as old_readings
  for each statement execute function private.count_readings();


-- 4. Deleting your own reading --------------------------------------------------------------------
-- Deleting is permanent (decided 2026-11-05), with Undo for delete_undo_seconds (10). The reading is
-- marked deleted at once, which takes it out of every view and every count, likes kept in case of
-- Undo. Afterwards private.purge_deleted_readings() erases it with its likes, unless its picture is
-- held: then it's kept for moderators. The answers are the same either way, so nobody can use them
-- to learn that a picture is held.

-- Marks the caller's own live reading on a picture they may see as deleted. True if there was one.
create function private.delete_my_reading(reading bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  picture bigint;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select r.image_id into picture
  from public.readings as r
  join public.images as i on i.id = r.image_id
  where r.id = reading and r.author_id = me and r.status = 'live'
    and i.status = 'live' and i.visibility = 'public';
  if picture is null then
    return false;
  end if;
  perform 1 from public.images where id = picture for no key update;
  update public.readings set status = 'deleted', deleted_at = pg_catalog.now()
  where id = reading and status = 'live';
  return found;
end
$$;

-- Brings back the caller's own reading, with its likes, within delete_undo_seconds of deleting it.
-- True if it came back.
create function private.undo_delete_my_reading(reading bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  undo_window constant interval := pg_catalog.make_interval(
    secs => coalesce((private.setting('delete_undo_seconds'))::int, 10)
  );
  picture bigint;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select r.image_id into picture
  from public.readings as r
  join public.images as i on i.id = r.image_id
  where r.id = reading and r.author_id = me and r.status = 'deleted'
    and r.deleted_at > pg_catalog.now() - undo_window
    and i.status = 'live' and i.visibility = 'public';
  if picture is null then
    return false;
  end if;
  perform 1 from public.images where id = picture for no key update;
  update public.readings set status = 'live', deleted_at = null
  where id = reading and status = 'deleted';
  return found;
end
$$;

-- Erases readings deleted by their authors once Undo has run out, with their likes and any pair they
-- recorded, except on held or quarantined pictures. Answers how many. For the outbox runner (pull
-- request 9), which gets its grant then; not callable by any app role.
create function private.purge_deleted_readings()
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
    and not i.legal_hold and i.status <> 'quarantined';
  if due is null then
    return 0;
  end if;
  perform 1 from public.images
  where id in (select image_id from public.readings where id = any (due))
  order by id for no key update;
  delete from public.readings where id = any (due) and status = 'deleted';
  get diagnostics erased = row_count;
  return erased;
end
$$;

revoke all on function private.delete_my_reading(bigint) from public, anon, authenticated, service_role;
revoke all on function private.undo_delete_my_reading(bigint) from public, anon, authenticated, service_role;
revoke all on function private.purge_deleted_readings() from public, anon, authenticated, service_role;
grant execute on function private.delete_my_reading(bigint) to authenticated;
grant execute on function private.undo_delete_my_reading(bigint) to authenticated;


-- 5. Saves ----------------------------------------------------------------------------------------

-- My field: the pictures someone keeps. Private: readable only by the person who saved, moderators
-- included. Follows visibility: a hidden picture drops out, and comes back if restored.
create table public.saves (
  user_id uuid not null default auth.uid() references public.users (id),
  image_id bigint not null references public.images (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, image_id)
);

create index saves_newest_first on public.saves (user_id, created_at desc);
create index saves_by_picture on public.saves (image_id);

comment on table public.saves is 'My field. Readable only by the person who saved.';

alter table public.saves enable row level security;
alter table public.saves force row level security;

grant select (user_id, image_id, created_at) on public.saves to authenticated;
grant insert (image_id) on public.saves to authenticated;
grant delete on public.saves to authenticated;

create policy own_saves_of_pictures_they_may_see on public.saves
  for select to authenticated
  using (
    user_id = (select auth.uid()) and (select private.current_session_ok())
    and exists (
      select 1 from public.images as i
      where i.id = saves.image_id and i.status = 'live' and i.visibility = 'public'
    )
  );

create policy active_curators_save_pictures on public.saves
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (select private.is_active_curator())
    and exists (
      select 1 from public.images as i
      where i.id = saves.image_id and i.status = 'live' and i.visibility = 'public'
    )
  );

create policy active_curators_unsave on public.saves
  for delete to authenticated
  using (user_id = (select auth.uid()) and (select private.is_active_curator()));


-- 6. Reading Mode: draws and pairs ----------------------------------------------------------------
-- Pairs feed Most Paired, a public ranking. So the server draws the pictures, saves each draw for
-- reading_draw_valid_minutes (60), and records a pair only if it was drawn for that person in that
-- time (decided 2026-11-08). Draws are deleted after that by the outbox runner (pull request 9).

create table public.reading_mode_draws (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.users (id),
  -- The two pictures, the smaller id first.
  image_a bigint not null references public.images (id) on delete cascade,
  image_b bigint not null references public.images (id) on delete cascade,
  -- The field it was drawn from; empty when drawn from the whole library.
  label_ids bigint[] not null default '{}',
  fell_back boolean not null default false,
  -- Whether writing on this pair counts toward Most Paired: a draw from the whole library, or from a
  -- field of at least pair_min_field_pictures (10). A smaller field could be made to give one pair.
  counts_for_pairs boolean not null,
  created_at timestamptz not null default now(),
  check (image_a < image_b)
);

create index reading_mode_draws_by_person on public.reading_mode_draws (user_id, created_at desc);

comment on table public.reading_mode_draws is 'Reading Mode draws, kept for an hour as the proof for pairs.';

-- A label or reading written in Reading Mode while both pictures were on screen.
create table public.pair_events (
  id bigint generated always as identity primary key,
  image_a bigint not null references public.images (id) on delete cascade,
  image_b bigint not null references public.images (id) on delete cascade,
  written_by uuid not null default auth.uid() references public.users (id),
  -- What was written: one label on a picture, or one reading. Erased with it.
  image_label_id bigint unique references public.image_labels (id) on delete cascade,
  reading_id bigint unique references public.readings (id) on delete cascade,
  created_at timestamptz not null default now(),
  check (image_a < image_b),
  check (num_nonnulls(image_label_id, reading_id) = 1)
);

create index pair_events_by_pair on public.pair_events (image_a, image_b);
create index pair_events_by_person on public.pair_events (written_by);

comment on table public.pair_events is 'Pairs written on in Reading Mode. Counted by public.pairs.';

alter table public.reading_mode_draws enable row level security;
alter table public.reading_mode_draws force row level security;
alter table public.pair_events enable row level security;
alter table public.pair_events force row level security;

-- Draws: each person may read their own, so recording a pair can check them. Only
-- private.draw_reading_pair() makes them.
grant select (id, user_id, image_a, image_b, counts_for_pairs, created_at) on public.reading_mode_draws to authenticated;

create policy own_draws on public.reading_mode_draws
  for select to authenticated
  using (user_id = (select auth.uid()) and (select private.current_session_ok()));

-- Pairs: anyone may read them where both pictures and what was written may be seen, to count them.
-- What was written is public anyway, with who wrote it.
grant select (id, image_a, image_b, written_by, image_label_id, reading_id, created_at)
  on public.pair_events to anon, authenticated;
grant insert (image_a, image_b, image_label_id, reading_id) on public.pair_events to authenticated;

create policy pairs_people_may_see on public.pair_events
  for select to anon, authenticated
  using (
    exists (select 1 from public.images as a where a.id = pair_events.image_a)
    and exists (select 1 from public.images as b where b.id = pair_events.image_b)
    and (
      exists (select 1 from public.image_labels as il where il.id = pair_events.image_label_id)
      or exists (select 1 from public.readings as r where r.id = pair_events.reading_id)
    )
  );

-- A pair drawn for the caller within the hour, by a draw that counts for pairs, with a label or
-- reading the caller wrote after the draw, still live, on one of its two pictures.
create policy active_curators_record_drawn_pairs on public.pair_events
  for insert to authenticated
  with check (
    written_by = (select auth.uid())
    and (select private.is_active_curator())
    and exists (
      select 1
      from public.reading_mode_draws as d
      where d.user_id = (select auth.uid())
        and d.image_a = pair_events.image_a and d.image_b = pair_events.image_b
        and d.counts_for_pairs
        and d.created_at > pg_catalog.now() - pg_catalog.make_interval(mins => (
          select (s.value)::int from public.settings as s where s.key = 'reading_draw_valid_minutes'
        ))
        and (
          exists (
            select 1 from public.image_labels as il
            join public.labels as l on l.id = il.label_id and l.status = 'live'
            where il.id = pair_events.image_label_id and il.added_by = (select auth.uid())
              and il.status = 'live' and il.image_id in (d.image_a, d.image_b) and il.created_at >= d.created_at
          )
          or exists (
            select 1 from public.readings as r
            where r.id = pair_events.reading_id and r.author_id = (select auth.uid())
              and r.status = 'live' and r.image_id in (d.image_a, d.image_b) and r.created_at >= d.created_at
          )
        )
    )
  );

-- Draws pictures for Reading Mode and saves the draw. With no picture kept, two pictures; with one
-- kept (Skip on the other side), one new picture beside it, and the kept one must be from the
-- caller's own draw within the hour. From the pictures carrying every label of the field (at most
-- ten, each an open field), or from the whole library if a label isn't open or the field has too
-- few pictures, and then from_library says so. Avoids the
-- pictures of the caller's last ten draws when it can. Only live, public pictures. Answers the two
-- pictures (the kept one first, if any) and whether it fell back to the library; nothing if the
-- library is too small. Runs with its owner's rights, to save the draw; refused unless the caller is
-- an active curator.
create function private.draw_reading_pair(field bigint[], keep bigint)
returns table (first_image bigint, second_image bigint, from_library boolean)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  valid_for constant interval := pg_catalog.make_interval(
    mins => coalesce((private.setting('reading_draw_valid_minutes'))::int, 60)
  );
  wanted constant int := case when keep is null then 2 else 1 end;
  labels constant bigint[] := coalesce(field, '{}');
  recent bigint[];
  in_field bigint[];
  pool bigint[];
  picked bigint[];
  fell boolean := false;
  counts boolean := true;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if pg_catalog.cardinality(labels) > 10 then
    raise exception 'Too many labels.' using errcode = '22023';
  end if;
  if keep is not null and not exists (
    select 1
    from public.reading_mode_draws as d
    join public.images as i on i.id = keep
    where d.user_id = me and d.created_at > pg_catalog.now() - valid_for
      and keep in (d.image_a, d.image_b)
      and i.status = 'live' and i.visibility = 'public'
  ) then
    raise exception 'That picture wasn''t drawn for you.' using errcode = '22023';
  end if;

  select coalesce(array_agg(shown), '{}') into recent
  from (
    select d.image_a, d.image_b from public.reading_mode_draws as d
    where d.user_id = me order by d.id desc limit 10
  ) as last_draws
  cross join lateral unnest(array[last_draws.image_a, last_draws.image_b]) as shown;

  -- Only open fields: a label anyone just made, on pictures of their choosing, isn't one.
  select coalesce(array_agg(i.id), '{}') into in_field
  from public.images as i
  where i.status = 'live' and i.visibility = 'public' and i.id is distinct from keep
    and pg_catalog.cardinality(labels) > 0
    and (select bool_and(public.label_is_open(x)) from unnest(labels) as x)
    and (
      select count(distinct il.label_id)
      from public.image_labels as il
      join public.labels as l on l.id = il.label_id
      where il.image_id = i.id and il.status = 'live' and l.status = 'live' and il.label_id = any (labels)
    ) = pg_catalog.cardinality(labels);

  if pg_catalog.cardinality(in_field) >= wanted then
    pool := in_field;
    counts := pg_catalog.cardinality(in_field) >= coalesce((private.setting('pair_min_field_pictures'))::int, 10);
  else
    fell := pg_catalog.cardinality(labels) > 0;
    select coalesce(array_agg(i.id), '{}') into pool
    from public.images as i
    where i.status = 'live' and i.visibility = 'public' and i.id is distinct from keep;
  end if;

  -- Pictures not shown lately first, then the rest, at random within each.
  select array_agg(candidate) into picked
  from (
    select candidate from unnest(pool) as candidate
    order by candidate = any (recent), pg_catalog.random()
    limit wanted
  ) as chosen;
  if pg_catalog.cardinality(picked) is distinct from wanted then
    return;
  end if;

  insert into public.reading_mode_draws (user_id, image_a, image_b, label_ids, fell_back, counts_for_pairs)
  values (
    me,
    least(coalesce(keep, picked[2]), picked[1]),
    greatest(coalesce(keep, picked[2]), picked[1]),
    case when fell then '{}' else labels end,
    fell,
    counts
  );

  return query select coalesce(keep, picked[2]), picked[1], fell;
end
$$;

revoke all on function private.draw_reading_pair(bigint[], bigint) from public, anon, authenticated, service_role;
grant execute on function private.draw_reading_pair(bigint[], bigint) to authenticated;


-- 7. Counting, for Home ---------------------------------------------------------------------------
-- Worked out when read, from what visitors may see. Each counts different people, leaving out the
-- uploader. Both run as the person asking.

-- Most Paired: for each pair, the different people who wrote on it, leaving out anyone who uploaded
-- either picture. Both pictures must be live and public, and what was written still live.
create view public.pairs with (security_invoker = true) as
  select p.image_a, p.image_b, count(distinct p.written_by)::integer as writers
  from public.pair_events as p
  join public.images as a on a.id = p.image_a and a.status = 'live' and a.visibility = 'public'
  join public.images as b on b.id = p.image_b and b.status = 'live' and b.visibility = 'public'
  left join public.image_labels as il on il.id = p.image_label_id
  left join public.labels as l on l.id = il.label_id
  left join public.readings as r on r.id = p.reading_id
  where ((il.status = 'live' and l.status = 'live') or (r.status = 'live' and r.visibility = 'public'))
    and p.written_by <> a.uploaded_by and p.written_by <> b.uploaded_by
  group by p.image_a, p.image_b;

-- Most Readings: for each live, public picture, the different people with a live reading on it,
-- leaving out its uploader.
create view public.picture_readers with (security_invoker = true) as
  select i.id as image_id, count(distinct r.author_id)::integer as readers
  from public.images as i
  join public.readings as r on r.image_id = i.id
  where i.status = 'live' and i.visibility = 'public'
    and r.status = 'live' and r.visibility = 'public' and r.author_id <> i.uploaded_by
  group by i.id;

grant select on public.pairs to anon, authenticated;
grant select on public.picture_readers to anon, authenticated;


-- 8. Settings -------------------------------------------------------------------------------------
-- The limits are starting values from the readings spec, enforced with rate limits (pull request 9).

insert into public.settings (key, value, is_public, applies_to_existing, description) values
  ('reading_draw_valid_minutes', '60', true, false,
   'How long a Reading Mode draw stays valid, so writing on that pair counts toward Most Paired.'),
  ('readings_per_day', '20', false, false, 'How many readings one account may write in a day.'),
  ('likes_per_hour', '60', false, false, 'How many likes one account may give in an hour.'),
  ('draws_per_minute', '30', false, false, 'How many Reading Mode draws one account may make in a minute.'),
  ('pair_min_field_pictures', '10', false, false,
   'A Reading Mode draw from a field counts toward Most Paired only if the field has at least this many pictures.');
