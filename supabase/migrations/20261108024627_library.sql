-- The library: pictures and their files, labels and the links between them, blocked hashes and the
-- record of uploads. The second of the four schema pull requests (docs/architecture.md, "Next: the
-- full schema"; product docs, kept outside this repo).
--
-- Every table here has row-level security, on and forced, and grants only as listed in
-- tests/db/allowlist.ts. What anyone may do directly: read live, public pictures and their live
-- labels, and, signed in and active, add a label to a picture. Deleting their own goes through
-- private.delete_my_label(), which keeps a picture's legal hold secret. Nobody creates a
-- picture or a file row yet: the uploads' steps come with the upload work, once Cloudflare R2 exists
-- (decided 2026-11-08). Moderators' actions come with the moderation log (pull request 9). Nobody
-- replaces a picture's file in v1 (decided 2026-11-08).


-- 1. Pictures -------------------------------------------------------------------------------------

create table public.images (
  id bigint generated always as identity primary key,
  -- processing: uploaded, not yet live. quarantined: a child-safety match, hidden everywhere, its
  -- files kept as evidence and never deleted by the outbox. Nothing waits for approval (2026-11-05).
  status text not null default 'processing'
    check (status in ('processing', 'live', 'hidden', 'restricted', 'removed', 'quarantined')),
  status_changed_at timestamptz not null default now(),
  -- Set by a child-safety match, an open child-safety report or a moderator. While it's set, the
  -- picture can't be removed or deleted, nor its files or labels deleted.
  legal_hold boolean not null default false,
  -- Public in v1. Unlisted and private are kept for later.
  visibility text not null default 'public' check (visibility in ('public', 'unlisted', 'private')),
  -- The caption, fixed once uploaded: nobody edits one in v1 (decided 2026-11-05). Plain text.
  title text check (char_length(title) between 1 and 300 and title !~ '[[:cntrl:]]'),
  creator text check (char_length(creator) between 1 and 300 and creator !~ '[[:cntrl:]]'),
  year text check (char_length(year) between 1 and 60 and year !~ '[[:cntrl:]]'),
  location text check (char_length(location) between 1 and 300 and location !~ '[[:cntrl:]]'),
  -- The caption fields the uploader marked as unknown.
  unknown text[] not null default '{}'
    check (unknown <@ array['title', 'creator', 'year', 'location']::text[]),
  -- Where the picture came from, as typed. The browser makes it a link only if it's an http or
  -- https address.
  source_url text check (char_length(source_url) between 1 and 2000 and source_url !~ '[[:cntrl:]]'),
  uploaded_by uuid not null references public.users (id),
  -- The file shown now. Every file ever written stays in image_files.
  file_id bigint unique,
  -- Height divided by width, the main colour and its hue: worked out when the file is processed.
  ratio numeric(6, 4) check (ratio > 0 and ratio < 100),
  tone text check (tone ~ '^#[0-9a-f]{6}$'),
  hue smallint check (hue between 0 and 359),
  -- Kept by the triggers below.
  label_count integer not null default 0 check (label_count >= 0),
  reading_count integer not null default 0 check (reading_count >= 0),
  created_at timestamptz not null default now(),
  -- A live picture has a file and a shape.
  check (status <> 'live' or (file_id is not null and ratio is not null)),
  -- The legal-hold guard: a held picture can't be removed.
  check (not (legal_hold and status = 'removed'))
);

comment on table public.images is
  'Pictures. Only live, public ones are shown; moderators see the rest. Nobody edits a caption or replaces a file in v1.';

create index images_visible_newest on public.images (created_at desc, id desc)
  where status = 'live' and visibility = 'public';
create index images_by_uploader on public.images (uploaded_by);

-- One row for every file ever written for a picture, so hiding and removal reach them all. The
-- original is kept at f/{key}/original.ext, in the private bucket, never shown to anyone (decided
-- 2026-11-05). Web sizes are at w{web_version}/{key}/{size}.webp.
create table public.image_files (
  id bigint generated always as identity primary key,
  image_id bigint not null references public.images (id),
  -- A random 128-bit value, written as 32 hex digits, so addresses can't be guessed.
  key text not null unique check (key ~ '^[0-9a-f]{32}$'),
  -- The types the upload rules allow, read from the file's first bytes (security leak 8).
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif')),
  width integer not null check (width > 0),
  height integer not null check (height > 0),
  bytes bigint not null check (bytes > 0),
  -- Perceptual hashes, worked out when the file is processed: 64 bits for the duplicate check, and
  -- PDQ's 256 bits, which blocked_hashes copies when a picture is restricted or removed.
  phash bit(64),
  pdq bit(256),
  -- Which set of web sizes is current. Nothing until the web sizes are made.
  web_version smallint check (web_version > 0),
  created_at timestamptz not null default now(),
  unique (id, image_id)
);

comment on table public.image_files is 'Every file ever written for a picture. Only current files'' keys are readable.';

create index image_files_by_image on public.image_files (image_id);

-- The file shown must be one of the picture's own. Checked at the end of the transaction, so a
-- picture and its files can be deleted together.
alter table public.images
  add foreign key (file_id, id) references public.image_files (id, image_id)
  deferrable initially deferred;

alter table public.images enable row level security;
alter table public.images force row level security;
alter table public.image_files enable row level security;
alter table public.image_files force row level security;

-- What a screen shows, and nothing else: not the legal hold, and no hash.
grant select (
  id, status, visibility, title, creator, year, location, unknown, source_url, uploaded_by, file_id,
  ratio, tone, hue, label_count, reading_count, created_at
) on public.images to anon, authenticated;

create policy live_public_pictures on public.images
  for select to anon, authenticated
  using (status = 'live' and visibility = 'public');

create policy own_unfinished_uploads on public.images
  for select to authenticated
  using (status = 'processing' and uploaded_by = (select auth.uid()) and (select private.current_session_ok()));

create policy moderators_see_every_picture on public.images
  for select to authenticated
  using ((select private.is_moderator()));

-- Only what an image address needs: the key and the version of the web sizes.
grant select (id, image_id, key, web_version) on public.image_files to anon, authenticated;

-- The file a picture shows now, for a picture the caller may see. Earlier files, never.
create policy current_files_of_pictures_people_may_see on public.image_files
  for select to anon, authenticated
  using (exists (select 1 from public.images as i where i.file_id = image_files.id));


-- 2. Labels ---------------------------------------------------------------------------------------

create table public.labels (
  id bigint generated always as identity primary key,
  -- As the server's normaliser saved it: trimmed, single spaces, no "/" and no control characters.
  -- The normaliser sets the real limits; 100 characters is the database's backstop.
  text text not null unique
    check (char_length(text) between 1 and 100 and text ~ '^\S+( \S+)*$' and text !~ '[[:cntrl:]/]'),
  -- Labels of four or more words are sentences; their initials are used for display and suggestions
  -- only. Worked out by the database, so they always match the text.
  is_sentence boolean not null generated always as (
    pg_catalog.array_length(pg_catalog.regexp_split_to_array(text, ' '), 1) >= 4
  ) stored,
  initials text generated always as (
    case when pg_catalog.array_length(pg_catalog.regexp_split_to_array(text, ' '), 1) >= 4
      then pg_catalog.regexp_replace(text, '(\S)\S*( |$)', '\1', 'g')
    end
  ) stored,
  status text not null default 'live' check (status in ('live', 'hidden', 'removed', 'merged')),
  merged_into bigint references public.labels (id),
  -- Kept by the triggers below: live links on live pictures, and the different people who added them.
  image_count integer not null default 0 check (image_count >= 0),
  contributor_count integer not null default 0 check (contributor_count >= 0),
  -- When the field first reached its threshold (3 images from 2 people, in settings). Never cleared.
  opened_at timestamptz,
  -- Whether the normaliser may learn from this label. Moderators can take it out.
  in_vocabulary boolean not null default false,
  created_at timestamptz not null default now(),
  check ((status = 'merged') = (merged_into is not null)),
  check (merged_into <> id)
);

comment on table public.labels is 'Labels. A field is open when public.label_is_open() says so.';

-- Spellings that point at a label: merged-away labels and alternatives, so the normaliser doesn't
-- make a merged label again.
create table public.label_aliases (
  alias text primary key
    check (char_length(alias) between 1 and 100 and alias ~ '^\S+( \S+)*$' and alias !~ '[[:cntrl:]/]'),
  label_id bigint not null references public.labels (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index label_aliases_by_label on public.label_aliases (label_id);

comment on table public.label_aliases is 'Other spellings of a label, pointing at the label to use.';

-- The different people who gave each label, with how many of their links count. Counting people
-- through this table stays right when two uploads arrive at once. Kept by the triggers below;
-- readable by no app role.
create table public.label_contributors (
  label_id bigint not null references public.labels (id) on delete cascade,
  user_id uuid not null references public.users (id),
  n integer not null check (n > 0),
  primary key (label_id, user_id)
);

comment on table public.label_contributors is 'Who gave each label, for counting different people. Kept by triggers.';

-- A label on a picture.
create table public.image_labels (
  id bigint generated always as identity primary key,
  image_id bigint not null references public.images (id) on delete cascade,
  label_id bigint not null references public.labels (id),
  -- Always the person adding it: nobody may name anyone else.
  added_by uuid not null default auth.uid() references public.users (id),
  -- The text as typed, and the normaliser's version, so a better normaliser can redo the work.
  -- Readable by no app role.
  raw_text text not null check (char_length(raw_text) between 1 and 200 and raw_text !~ '[[:cntrl:]]'),
  normaliser_version smallint not null check (normaliser_version > 0),
  -- Only people add labels in v1.
  source text not null default 'human' check (source in ('human')),
  -- Where it was added: while uploading, on the opened picture, or in Reading Mode.
  context text not null check (context in ('upload', 'image', 'reading_mode')),
  status text not null default 'live' check (status in ('live', 'hidden', 'removed')),
  created_at timestamptz not null default now()
);

comment on table public.image_labels is 'Labels on pictures. Each label is on a picture at most once while live.';

create unique index image_labels_once_while_live on public.image_labels (image_id, label_id) where status = 'live';
create index image_labels_by_label on public.image_labels (label_id, added_by) where status = 'live';
create index image_labels_by_person on public.image_labels (added_by);

alter table public.labels enable row level security;
alter table public.labels force row level security;
alter table public.label_aliases enable row level security;
alter table public.label_aliases force row level security;
alter table public.label_contributors enable row level security;
alter table public.label_contributors force row level security;
alter table public.image_labels enable row level security;
alter table public.image_labels force row level security;

-- Labels: anyone may read the live ones, with their counts and whether they've opened (Home shows
-- "2 of 3 images" for a waiting field). Moderators see the rest. An active curator may add a new
-- label's text; the database fills in everything else.
grant select (id, text, is_sentence, initials, status, image_count, contributor_count, opened_at, in_vocabulary, created_at)
  on public.labels to anon, authenticated;
grant insert (text) on public.labels to authenticated;

create policy live_labels on public.labels
  for select to anon, authenticated
  using (status = 'live');

create policy moderators_see_every_label on public.labels
  for select to authenticated
  using ((select private.is_moderator()));

create policy active_curators_add_labels on public.labels
  for insert to authenticated
  with check ((select private.is_active_curator()) and status = 'live');

-- Other spellings, for the normaliser, when the label they point at may be seen.
grant select (alias, label_id) on public.label_aliases to anon, authenticated;

create policy aliases_of_labels_people_may_see on public.label_aliases
  for select to anon, authenticated
  using (exists (select 1 from public.labels as l where l.id = label_aliases.label_id));

-- Labels on pictures: anyone may read the live ones on pictures they may see, with who added them.
-- An active curator may add one to a live, public picture or their own unfinished upload. Deleting
-- their own goes through private.delete_my_label() (below), never a direct delete.
grant select (id, image_id, label_id, added_by, status, created_at) on public.image_labels to anon, authenticated;
grant insert (image_id, label_id, raw_text, normaliser_version, context) on public.image_labels to authenticated;

create policy live_labels_on_pictures_people_may_see on public.image_labels
  for select to anon, authenticated
  using (status = 'live' and exists (select 1 from public.images as i where i.id = image_labels.image_id));

create policy moderators_see_every_label_on_a_picture on public.image_labels
  for select to authenticated
  using ((select private.is_moderator()));

create policy active_curators_add_labels_to_pictures on public.image_labels
  for insert to authenticated
  with check (
    added_by = (select auth.uid())
    and status = 'live'
    and (select private.is_active_curator())
    and exists (
      select 1 from public.images as i
      where i.id = image_labels.image_id
        and ((i.status = 'live' and i.visibility = 'public')
             or (i.status = 'processing' and i.uploaded_by = (select auth.uid())))
    )
    and exists (select 1 from public.labels as l where l.id = image_labels.label_id and l.status = 'live')
  );


-- 3. Blocked hashes and the record of uploads ----------------------------------------------------

-- The hashes of restricted, quarantined and removed pictures, so they can't come back. PDQ (256
-- bits), with flipped and rotated variants. An upload that matches one is refused, whatever the
-- reason, copyright included (decided 2026-11-08), and the uploader sees a plain refusal. A
-- moderator can lift a hash, with a logged reason. Readable by no app role.
create table public.blocked_hashes (
  id bigint generated always as identity primary key,
  pdq bit(256) not null,
  variant text not null default 'original' check (variant in (
    'original', 'rotate90', 'rotate180', 'rotate270', 'flip_horizontal', 'flip_vertical', 'transpose', 'transverse'
  )),
  reason text not null check (reason in (
    'child_safety', 'intimate_image', 'copyright', 'privacy', 'defamation', 'other_illegal', 'other'
  )),
  -- The picture it came from. Kept, as a number, after the picture is erased.
  image_id bigint,
  created_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by uuid references public.users (id),
  lift_reason text check (char_length(lift_reason) between 1 and 1000),
  check ((lifted_at is null) = (lift_reason is null) and (lifted_at is null) = (lifted_by is null))
);

comment on table public.blocked_hashes is 'Hashes that may not be uploaded again. Readable by no app role.';

-- Who uploaded what, from which address and when: context for reports. Kept after the picture and
-- the account are erased, for as long as legal advice says. Readable by no app role; written by the
-- upload steps, which come with the upload work.
create table public.upload_events (
  id bigint generated always as identity primary key,
  -- The picture, as a number, kept after the picture is erased.
  image_id bigint not null,
  user_id uuid not null references public.users (id),
  ip inet,
  created_at timestamptz not null default now()
);

create index upload_events_by_image on public.upload_events (image_id);
create index upload_events_by_person on public.upload_events (user_id, created_at);

comment on table public.upload_events is 'Who uploaded what, from where and when. Readable by no app role.';

alter table public.blocked_hashes enable row level security;
alter table public.blocked_hashes force row level security;
alter table public.upload_events enable row level security;
alter table public.upload_events force row level security;


-- 4. Settings for the duplicate check -------------------------------------------------------------

-- Starting values. The upload work tests them on real pictures, since plain artworks collide easily.
insert into public.settings (key, value, is_public, applies_to_existing, description) values
  ('duplicate_max_distance', '6', false, false,
   'An upload is a duplicate of a visible picture when their 64-bit hashes differ in at most this many bits.'),
  ('blocked_max_distance',
   '{"child_safety": 31, "intimate_image": 31, "copyright": 20, "privacy": 20, "defamation": 20, "other_illegal": 20, "other": 20}',
   false, false,
   'An upload matches a blocked hash when their PDQ hashes differ in at most this many bits, for each reason.');


-- 5. The legal-hold guard -------------------------------------------------------------------------
-- A held picture can't be removed (a check on images, above), and nothing held is deleted: not the
-- picture, its files or its labels. Nothing on a quarantined picture is deleted either. These apply
-- to everyone, the owner included. People never meet them: no app role deletes directly, and
-- private.delete_my_label() keeps a held picture's labels instead of deleting them.

create function private.refuse_deleting_held_picture()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.legal_hold or old.status = 'quarantined' then
    raise exception 'This picture is held, so it can''t be deleted.' using errcode = '55000';
  end if;
  return old;
end
$$;

create function private.refuse_deleting_held_file()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.images as i
    where i.id = old.image_id and (i.legal_hold or i.status = 'quarantined')
  ) then
    raise exception 'This picture is held, so its files can''t be deleted.' using errcode = '55000';
  end if;
  return old;
end
$$;

create function private.refuse_deleting_held_label()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.images as i
    where i.id = old.image_id and (i.legal_hold or i.status = 'quarantined')
  ) then
    raise exception 'This picture is held, so its labels can''t be deleted.' using errcode = '55000';
  end if;
  return old;
end
$$;

-- Keeps the time of the last status change.
create function private.stamp_status_change()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status is distinct from old.status then
    new.status_changed_at := pg_catalog.now();
  end if;
  return new;
end
$$;

revoke all on function private.refuse_deleting_held_picture() from public, anon, authenticated, service_role;
revoke all on function private.refuse_deleting_held_file() from public, anon, authenticated, service_role;
revoke all on function private.refuse_deleting_held_label() from public, anon, authenticated, service_role;
revoke all on function private.stamp_status_change() from public, anon, authenticated, service_role;

create trigger bi_refuse_deleting_held_picture
  before delete on public.images
  for each row execute function private.refuse_deleting_held_picture();

create trigger bi_refuse_deleting_held_file
  before delete on public.image_files
  for each row execute function private.refuse_deleting_held_file();

create trigger bi_refuse_deleting_held_label
  before delete on public.image_labels
  for each row execute function private.refuse_deleting_held_label();

create trigger bi_stamp_status_change
  before update on public.images
  for each row execute function private.stamp_status_change();


-- 6. Counts ---------------------------------------------------------------------------------------
-- Kept by triggers, and right when two changes arrive at once: the rows are locked first, pictures
-- then labels, each in id order, so two changes can't deadlock; then everything is counted afresh.
-- The locks are "no key update", which doesn't wait for the share locks that adding a link takes on
-- its picture and label. A label counts live links on live pictures only.
--
-- The order holds within one statement. So whoever adds several labels at once (an upload) makes
-- the new labels in one statement, in text order, and adds the links in one statement; and whoever
-- changes several pictures at once locks them in id order first. Locks taken by separate
-- statements, in different orders, can deadlock (tests/db/library.test.ts shows it).

-- Recounts the given labels, for the given (label, person) pairs: who gave each label, how many
-- pictures carry it, and whether its field has opened. Not callable by any app role.
create function private.recount_labels(pair_labels bigint[], pair_people uuid[])
returns void
language plpgsql
volatile
set search_path = ''
as $$
declare
  opens_at_images constant int := coalesce((private.setting('field_opens_at_images'))::int, 3);
  opens_at_people constant int := coalesce((private.setting('field_opens_at_people'))::int, 2);
begin
  perform 1 from public.labels where id = any (pair_labels) order by id for no key update;

  -- Each person's count for each label, afresh: a person whose links no longer count is dropped.
  -- The rows deleted and the rows written are never the same ones.
  with pairs as (
    select distinct t.l as label_id, t.u as user_id from unnest(pair_labels, pair_people) as t (l, u)
  ), counted as (
    select p.label_id, p.user_id, (
      select count(*)
      from public.image_labels as il
      join public.images as i on i.id = il.image_id
      where il.label_id = p.label_id and il.added_by = p.user_id and il.status = 'live' and i.status = 'live'
    ) as n
    from pairs as p
  ), dropped as (
    delete from public.label_contributors as c
    using counted
    where c.label_id = counted.label_id and c.user_id = counted.user_id and counted.n = 0
  )
  insert into public.label_contributors (label_id, user_id, n)
    select label_id, user_id, n from counted where n > 0
  on conflict (label_id, user_id) do update set n = excluded.n;

  update public.labels as l
  set image_count = c.images,
      contributor_count = c.people,
      opened_at = coalesce(
        l.opened_at,
        case when c.images >= opens_at_images and c.people >= opens_at_people then pg_catalog.now() end
      )
  from (
    select x.id,
      (select count(*)
       from public.image_labels as il
       join public.images as i on i.id = il.image_id
       where il.label_id = x.id and il.status = 'live' and i.status = 'live') as images,
      (select count(*) from public.label_contributors as lc where lc.label_id = x.id) as people
    from (select distinct unnest(pair_labels) as id) as x
  ) as c
  where l.id = c.id;
end
$$;

-- Recounts the live labels on the given pictures. Not callable by any app role.
create function private.recount_pictures(picture_ids bigint[])
returns void
language sql
volatile
set search_path = ''
as $$
  update public.images as i
  set label_count = (select count(*) from public.image_labels as il where il.image_id = i.id and il.status = 'live')
  where i.id = any (picture_ids)
$$;

-- After labels are added to, deleted from or changed on pictures. Runs with its owner's rights,
-- since nobody else may write the counts.
create function private.count_image_labels()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  changed_pictures bigint[];
  pair_labels bigint[];
  pair_people uuid[];
begin
  if tg_op = 'INSERT' then
    select array_agg(image_id order by image_id), array_agg(label_id), array_agg(added_by)
    into changed_pictures, pair_labels, pair_people
    from new_links;
  elsif tg_op = 'DELETE' then
    select array_agg(image_id order by image_id), array_agg(label_id), array_agg(added_by)
    into changed_pictures, pair_labels, pair_people
    from old_links;
  else
    select array_agg(image_id order by image_id), array_agg(label_id), array_agg(added_by)
    into changed_pictures, pair_labels, pair_people
    from (select image_id, label_id, added_by from new_links
          union all
          select image_id, label_id, added_by from old_links) as changed;
  end if;
  if changed_pictures is null then
    return null;
  end if;
  perform 1 from public.images where id = any (changed_pictures) order by id for no key update;
  perform private.recount_labels(pair_labels, pair_people);
  perform private.recount_pictures(changed_pictures);
  return null;
end
$$;

-- After pictures change: when one goes live or stops being live, its labels are recounted. Runs with
-- its owner's rights, like the one above.
create function private.count_after_picture_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  pair_labels bigint[];
  pair_people uuid[];
begin
  select array_agg(il.label_id), array_agg(il.added_by)
  into pair_labels, pair_people
  from new_pictures as n
  join old_pictures as o on o.id = n.id
  join public.image_labels as il on il.image_id = n.id and il.status = 'live'
  where (n.status = 'live') <> (o.status = 'live');
  if pair_labels is not null then
    perform private.recount_labels(pair_labels, pair_people);
  end if;
  return null;
end
$$;

revoke all on function private.recount_labels(bigint[], uuid[]) from public, anon, authenticated, service_role;
revoke all on function private.recount_pictures(bigint[]) from public, anon, authenticated, service_role;
revoke all on function private.count_image_labels() from public, anon, authenticated, service_role;
revoke all on function private.count_after_picture_status() from public, anon, authenticated, service_role;

create trigger bi_count_added_labels
  after insert on public.image_labels
  referencing new table as new_links
  for each statement execute function private.count_image_labels();

create trigger bi_count_deleted_labels
  after delete on public.image_labels
  referencing old table as old_links
  for each statement execute function private.count_image_labels();

create trigger bi_count_changed_labels
  after update on public.image_labels
  referencing new table as new_links old table as old_links
  for each statement execute function private.count_image_labels();

create trigger bi_count_after_picture_status
  after update on public.images
  referencing new table as new_pictures old table as old_pictures
  for each statement execute function private.count_after_picture_status();


-- 7. Reading the library --------------------------------------------------------------------------

-- Live, public pictures, with what an image address needs. Runs as the person asking, so row-level
-- security applies through it.
create view public.visible_images with (security_invoker = true) as
  select
    i.id, i.title, i.creator, i.year, i.location, i.unknown, i.source_url, i.uploaded_by,
    f.key as file_key, f.web_version, i.ratio, i.tone, i.hue, i.label_count, i.reading_count, i.created_at
  from public.images as i
  join public.image_files as f on f.id = i.file_id
  where i.status = 'live' and i.visibility = 'public';

grant select on public.visible_images to anon, authenticated;

-- Whether a label's field is open: it has reached its threshold once, the label is live, and at
-- least one of its pictures can be seen. The one place this is decided, for search, chips, Home, the
-- sitemap and indexing. Runs as the person asking.
create function public.label_is_open(label bigint)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.labels as l
    where l.id = label
      and l.status = 'live'
      and l.opened_at is not null
      and exists (
        select 1
        from public.image_labels as il
        join public.images as i on i.id = il.image_id
        where il.label_id = l.id and il.status = 'live' and i.status = 'live' and i.visibility = 'public'
      )
  )
$$;

revoke all on function public.label_is_open(bigint) from public, anon, authenticated, service_role;
grant execute on function public.label_is_open(bigint) to anon, authenticated;

-- The duplicate check, for an upload: is the file blocked, a duplicate of a visible picture, or
-- neither? It answers only that, with the visible picture's id for a duplicate, never anything about
-- hidden pictures or which hash matched. It scans exactly, so it never misses the closest match.
-- Runs with its owner's rights, to read the hashes; refused unless the caller is an active curator.
-- The upload work adds a limit on how often it's called, so it can't be used to test variants.
create function private.check_duplicate(file_phash bit(64), file_pdq bit(256), uploading bigint)
returns table (verdict text, image_id bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  near constant int := coalesce((private.setting('duplicate_max_distance'))::int, 6);
  blocked_near constant jsonb := coalesce(private.setting('blocked_max_distance'), '{}'::jsonb);
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  if file_pdq is not null and exists (
    select 1 from public.blocked_hashes as b
    where b.lifted_at is null
      and pg_catalog.bit_count(b.pdq # file_pdq) <= coalesce((blocked_near ->> b.reason)::int, 0)
  ) then
    return query select 'blocked'::text, null::bigint;
    return;
  end if;

  if file_phash is not null then
    return query
      select 'duplicate'::text, i.id
      from public.images as i
      join public.image_files as f on f.id = i.file_id
      where i.status = 'live' and i.visibility = 'public'
        and i.id is distinct from uploading
        and f.phash is not null
        and pg_catalog.bit_count(f.phash # file_phash) <= near
      order by pg_catalog.bit_count(f.phash # file_phash), i.id
      limit 1;
    if found then
      return;
    end if;
  end if;

  return query select 'none'::text, null::bigint;
end
$$;

revoke all on function private.check_duplicate(bit, bit, bigint) from public, anon, authenticated, service_role;
grant execute on function private.check_duplicate(bit, bit, bigint) to authenticated;

-- Takes the caller's own label off a picture they may see, permanently (decided 2026-11-05), and
-- answers whether there was one. On a held picture the label is kept for moderators instead, marked
-- removed, which only they can see; the answer is the same either way, so nobody can use it to
-- learn that a picture is held. Runs with its owner's rights; refused unless the caller is an active
-- curator. The counts follow, through the triggers.
create function private.delete_my_label(picture bigint, label bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  link bigint;
  held boolean;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  select il.id, i.legal_hold
  into link, held
  from public.image_labels as il
  join public.images as i on i.id = il.image_id
  where il.image_id = picture and il.label_id = label and il.added_by = me and il.status = 'live'
    and ((i.status = 'live' and i.visibility = 'public') or (i.status = 'processing' and i.uploaded_by = me));

  if link is null then
    return false;
  end if;
  if held then
    update public.image_labels set status = 'removed' where id = link;
  else
    delete from public.image_labels where id = link;
  end if;
  return true;
end
$$;

revoke all on function private.delete_my_label(bigint, bigint) from public, anon, authenticated, service_role;
grant execute on function private.delete_my_label(bigint, bigint) to authenticated;
