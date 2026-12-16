-- Uploads, the database's steps: what the library migration left out (decided 2026-11-08), now that
-- Cloudflare R2 exists. The first of the upload work's four pull requests. Nothing here talks to R2
-- or reads a picture: the API's routes and the processor do that, and call these functions.
--
-- An upload, step by step:
--   1. start_upload: a draft picture (status processing), its random file key, and the record of who
--      uploaded from where.
--   2. record_upload_check: the processor's two hashes go through the duplicate check. A duplicate or
--      a blocked file ends the upload there; nothing of it reaches the public bucket.
--   3. save_upload_files: what the processor made (the stored original and the web sizes).
--   4. save_upload_details: the caption and the labels.
-- The picture goes live in one step, run by whichever of 3 and 4 comes second, so completing never
-- waits for processing (Sahor, 2026-11-10). A draft left unfinished is erased by the runner.
--
-- Every function here checks that the caller is an active curator and that the draft is theirs. The
-- routes call them as the signed-in person; no app role reads or writes the tables behind them.


-- 1. Drafts ---------------------------------------------------------------------------------------

-- One row for each unfinished upload, beside its draft picture. Gone once the picture is live or the
-- upload ends. Readable by no app role.
create table public.uploads (
  image_id bigint primary key references public.images (id) on delete cascade,
  -- The file's key: a random 128-bit value, the same one its files keep once the picture is live.
  key text not null unique check (key ~ '^[0-9a-f]{32}$'),
  -- What the browser said the file is. The signed link is fixed to it; the processor reads the real
  -- type from the file's first bytes.
  declared_type text not null
    check (declared_type in ('image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif')),
  -- Step 2: the hashes, once the duplicate check has passed.
  checked_at timestamptz,
  phash bit(64),
  pdq bit(256),
  -- Step 3: the stored original, and the version of the web sizes made from it.
  files_at timestamptz,
  content_type text check (content_type in ('image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif')),
  width integer check (width > 0),
  height integer check (height > 0),
  bytes bigint check (bytes > 0),
  web_version smallint check (web_version > 0),
  tone text check (tone ~ '^#[0-9a-f]{6}$'),
  hue smallint check (hue between 0 and 359),
  -- Step 4: the labels, as the normaliser saved them and as they were typed, kept here until the
  -- picture goes live. The caption goes straight onto the draft picture.
  details_at timestamptz,
  labels jsonb check (labels is null or pg_catalog.jsonb_typeof(labels) = 'array'),
  normaliser_version smallint check (normaliser_version > 0),
  created_at timestamptz not null default now(),
  check ((checked_at is null) = (phash is null) and (checked_at is null) = (pdq is null)),
  check (files_at is null or checked_at is not null),
  check ((files_at is null) = (content_type is null) and (files_at is null) = (width is null)
         and (files_at is null) = (height is null) and (files_at is null) = (bytes is null)
         and (files_at is null) = (web_version is null)),
  check (details_at is null or checked_at is not null),
  check ((details_at is null) = (labels is null) and (details_at is null) = (normaliser_version is null))
);

comment on table public.uploads is 'Unfinished uploads. Readable by no app role.';

create index uploads_oldest on public.uploads (created_at);

alter table public.uploads enable row level security;
alter table public.uploads force row level security;

-- How each upload ended, for the operators. A file kept as evidence is found by its key.
alter table public.upload_events
  add column outcome text not null default 'started'
    check (outcome in ('started', 'live', 'duplicate', 'blocked', 'abandoned', 'failed', 'expired')),
  add column blocked_hash_id bigint,
  add column evidence_key text check (evidence_key ~ '^[0-9a-f]{32}$');

create index upload_events_blocked on public.upload_events (created_at) where outcome = 'blocked';

insert into public.settings (key, value, is_public, applies_to_existing, description) values
  ('uploads_per_day', '200', false, false, 'How many uploads one account may start in a day.'),
  ('upload_drafts_max', '5', false, false, 'How many unfinished uploads one account may have at once.'),
  ('upload_draft_hours', '2', false, false, 'An upload left unfinished for this many hours is erased.'),
  ('upload_labels_max', '6', true, false, 'The most labels given with an upload.'),
  ('upload_max_bytes', '26214400', true, false, 'The largest file an upload may be, in bytes (25 MB).'),
  ('upload_max_pixels', '40000000', true, false, 'The most pixels an uploaded picture may have.'),
  ('upload_max_frames', '200', true, false, 'The most frames an animated upload may have.');


-- 2. Limits and labels, adjusted for uploads ------------------------------------------------------

-- Starting an upload counts toward uploads_per_day.
alter table public.rate_limits drop constraint rate_limits_action_check;
alter table public.rate_limits add constraint rate_limits_action_check check (
  action in ('reading', 'like', 'label', 'flag', 'removal_request', 'duplicate_check', 'draw', 'delete', 'upload')
);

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

-- Labels given with an upload are part of it: the upload counts toward its own limit, and at most
-- upload_labels_max come with it. So they don't also count toward labels_per_hour, which would stop
-- a twenty-first upload in an hour.
drop trigger bi_limit_labels on public.image_labels;

create trigger bi_limit_labels
  before insert on public.image_labels
  for each row when (new.context <> 'upload')
  execute function private.count_toward_limit('label');

-- And only the upload's own step adds them (publish_upload, below): nobody adds a label to a draft
-- directly any more, or says a label was given while uploading.
drop policy active_curators_add_labels_to_pictures on public.image_labels;

create policy active_curators_add_labels_to_pictures on public.image_labels
  for insert to authenticated
  with check (
    added_by = (select auth.uid())
    and status = 'live'
    and context <> 'upload'
    and (select private.is_active_curator())
    and exists (
      select 1 from public.images as i
      where i.id = image_labels.image_id and i.status = 'live' and i.visibility = 'public'
    )
    and exists (select 1 from public.labels as l where l.id = image_labels.label_id and l.status = 'live')
  );

-- A draft that never went live was never shown: erasing one records nothing and deletes no cached
-- answers. Otherwise every abandoned upload would clear Home's cached answer.
create or replace function private.after_picture_erased()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  seq bigint;
begin
  if old.status = 'processing' then
    return null;
  end if;
  seq := private.record_change('erased', 'image', old.id, old.status, null);
  perform private.queue_job(
    'delete_cached',
    pg_catalog.jsonb_build_object('tags', pg_catalog.jsonb_build_array('image:' || old.id, 'home')),
    'delete_cached:image:' || old.id,
    1::smallint
  );
  return null;
end
$$;


-- 3. Ending an upload, and going live -------------------------------------------------------------
-- Two helpers for the steps below. Not callable by any app role: they run inside the steps, with
-- the steps' rights.

-- The duplicate check itself, shared by the check step and going live. Blocked first, a child-safety
-- or intimate-image match before any other, so its file is kept; then a live, public picture
-- anywhere in the library whose hash is close. It replaces private.check_duplicate, which a signed-in
-- person could call with hashes of their choosing, to test what had been blocked without uploading
-- anything. Not callable by any app role.
drop function private.check_duplicate(bit, bit, bigint);

create function private.match_upload(file_phash bit(64), file_pdq bit(256))
returns table (verdict text, picture bigint, blocked_by bigint, keep boolean)
language plpgsql
stable
set search_path = ''
as $$
declare
  near constant int := coalesce((private.setting('duplicate_max_distance'))::int, 6);
  blocked_near constant jsonb := coalesce(private.setting('blocked_max_distance'), '{}'::jsonb);
  hit bigint;
  hit_reason text;
  twin bigint;
begin
  if file_pdq is not null then
    select b.id, b.reason into hit, hit_reason
    from public.blocked_hashes as b
    where b.lifted_at is null
      and pg_catalog.bit_count(b.pdq # file_pdq) <= coalesce((blocked_near ->> b.reason)::int, 0)
    order by (b.reason in ('child_safety', 'intimate_image')) desc, b.id
    limit 1;
    if hit is not null then
      return query select 'blocked'::text, null::bigint, hit, hit_reason in ('child_safety', 'intimate_image');
      return;
    end if;
  end if;

  if file_phash is not null then
    select i.id into twin
    from public.images as i
    join public.image_files as f on f.id = i.file_id
    where i.status = 'live' and i.visibility = 'public'
      and f.phash is not null
      and pg_catalog.bit_count(f.phash # file_phash) <= near
    order by pg_catalog.bit_count(f.phash # file_phash), i.id
    limit 1;
    if twin is not null then
      return query select 'duplicate'::text, twin, null::bigint, false;
      return;
    end if;
  end if;

  return query select 'none'::text, null::bigint, null::bigint, false;
end
$$;

-- Erases a draft: its picture and its row here go, the record of the upload says how it ended, and
-- a job deletes whatever files were written for it. A file that matched a blocked child-safety or
-- intimate-image hash is moved to the evidence bucket instead, at once, and the record keeps its key.
-- Deleting waits 15 minutes, until the signed link has run out and any processing has ended, so
-- nothing is written after the files were deleted. A draft under a legal hold stays, and nothing says
-- so. Answers whether the draft was erased.
create function private.erase_upload(picture bigint, file_key text, how text, blocked_by bigint, keep boolean)
returns boolean
language plpgsql
volatile
set search_path = ''
as $$
declare
  job constant text := case when keep then 'quarantine_files' else 'delete_files' end;
  job_key constant text := job || ':upload:' || picture;
  gone integer;
begin
  delete from public.images as i where i.id = picture and i.status = 'processing' and not i.legal_hold;
  get diagnostics gone = row_count;
  if gone = 0 then
    return false;
  end if;

  update public.upload_events as e
  set outcome = how, blocked_hash_id = blocked_by, evidence_key = case when keep then file_key end
  where e.image_id = picture;

  -- Queued after the picture is gone: erasing a picture cancels its waiting file jobs.
  perform private.queue_job(
    job,
    pg_catalog.jsonb_build_object('image_id', picture, 'keys', pg_catalog.jsonb_build_array(file_key)),
    job_key,
    (case when keep then 0 else 1 end)::smallint
  );
  if not keep then
    update public.outbox as o
    set run_after = pg_catalog.now() + interval '15 minutes'
    where o.idempotency_key = job_key and o.status = 'pending';
  end if;
  return true;
end
$$;

-- Makes a finished draft live, unless the duplicate check now says otherwise, in which case the
-- upload ends as it would have at the check. Going live: the file's row, the labels and their
-- links, then the picture's status. Answers live, duplicate (with the picture already there) or
-- blocked. New labels are made in one statement, in text order, and the links in one statement, as
-- the count triggers need (two uploads sharing labels would deadlock otherwise).
create function private.publish_upload(upload bigint)
returns table (verdict text, duplicate_of bigint)
language plpgsql
volatile
set search_path = ''
as $$
declare
  uploader uuid;
  d_key text;
  d_type text;
  d_width integer;
  d_height integer;
  d_bytes bigint;
  d_phash bit(64);
  d_pdq bit(256);
  d_version smallint;
  d_tone text;
  d_hue smallint;
  d_labels jsonb;
  d_normaliser smallint;
  file bigint;
  m_verdict text;
  m_picture bigint;
  m_hash bigint;
  m_keep boolean;
begin
  -- One upload goes live at a time, so the check below sees every picture that went live before.
  perform pg_catalog.pg_advisory_xact_lock(7216001);

  select i.uploaded_by into uploader
  from public.images as i
  where i.id = upload and i.status = 'processing'
  for no key update;
  if not found then
    raise exception 'That upload isn''t there.' using errcode = 'BI404';
  end if;

  select u.key, u.content_type, u.width, u.height, u.bytes, u.phash, u.pdq, u.web_version, u.tone, u.hue,
         u.labels, u.normaliser_version
  into d_key, d_type, d_width, d_height, d_bytes, d_phash, d_pdq, d_version, d_tone, d_hue, d_labels, d_normaliser
  from public.uploads as u
  where u.image_id = upload and u.files_at is not null and u.details_at is not null;
  if not found then
    raise exception 'That upload isn''t ready.' using errcode = 'BI409';
  end if;

  -- The duplicate check again, now: the same picture may have gone live since this one was checked
  -- (even from the same person's other upload), or its file may have been blocked.
  select m.verdict, m.picture, m.blocked_by, m.keep into m_verdict, m_picture, m_hash, m_keep
  from private.match_upload(d_phash, d_pdq) as m;
  if m_verdict <> 'none' then
    perform private.erase_upload(upload, d_key, m_verdict, m_hash, m_keep);
    return query select m_verdict, m_picture;
    return;
  end if;

  insert into public.image_files (image_id, key, content_type, width, height, bytes, phash, pdq, web_version)
  values (upload, d_key, d_type, d_width, d_height, d_bytes, d_phash, d_pdq, d_version)
  returning id into file;

  -- A spelling that points at another label makes no label of its own.
  insert into public.labels (text)
  select g.label_text
  from (
    select distinct e.item ->> 'text' as label_text
    from pg_catalog.jsonb_array_elements(d_labels) as e (item)
  ) as g
  where not exists (select 1 from public.label_aliases as a where a.alias = g.label_text)
  order by g.label_text
  on conflict (text) do nothing;

  -- Each typed label, as the label it stands for: through an alias, or a merged label's
  -- replacement. Only live labels are linked; a hidden or removed one is passed over without a
  -- word, as for any refused label. Two spellings of one label make one link.
  insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
  select upload, r.label_id, uploader, min(r.raw), d_normaliser, 'upload'
  from (
    select coalesce(a.label_id, case when l.status = 'merged' then l.merged_into else l.id end) as label_id,
           e.item ->> 'raw' as raw
    from pg_catalog.jsonb_array_elements(d_labels) as e (item)
    left join public.label_aliases as a on a.alias = e.item ->> 'text'
    left join public.labels as l on l.text = e.item ->> 'text'
  ) as r
  join public.labels as target on target.id = r.label_id and target.status = 'live'
  group by r.label_id
  order by r.label_id;

  update public.images as i
  set file_id = file,
      ratio = least(greatest(round(d_height::numeric / d_width, 4), 0.0001), 99.9999),
      tone = d_tone,
      hue = d_hue,
      status = 'live'
  where i.id = upload;

  update public.upload_events as e set outcome = 'live' where e.image_id = upload;
  delete from public.uploads as u where u.image_id = upload;
  return query select 'live'::text, null::bigint;
end
$$;

revoke all on function private.match_upload(bit, bit) from public, anon, authenticated, service_role;
revoke all on function private.erase_upload(bigint, text, text, bigint, boolean) from public, anon, authenticated, service_role;
revoke all on function private.publish_upload(bigint) from public, anon, authenticated, service_role;


-- 4. The steps ------------------------------------------------------------------------------------

-- Step 1. Starts an upload for the caller: a draft picture, a new file key, and the record of the
-- upload with the visitor's address (which the API reads from Vercel, never from the browser).
-- Refused while uploads are paused, past uploads_per_day, or with upload_drafts_max unfinished.
create function private.start_upload(declared text, visitor_ip inet)
returns table (upload_id bigint, file_key text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  most_open constant int := coalesce((private.setting('upload_drafts_max'))::int, 5);
  picture bigint;
  new_key text;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if coalesce((private.setting('uploads_enabled'))::boolean, false) is not true then
    raise exception 'Uploads are paused.' using errcode = 'BI503';
  end if;
  if declared is null
     or declared not in ('image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif') then
    raise exception 'That kind of file can''t be uploaded.' using errcode = '22023';
  end if;

  -- One start at a time for each person, so two at once can't both slip under the cap.
  perform 1 from public.users as p where p.id = me for no key update;
  if (select count(*) from public.images as i where i.uploaded_by = me and i.status = 'processing') >= most_open then
    raise exception 'Finish or close an upload first.' using errcode = 'BI409';
  end if;
  perform private.spend_limit('upload');

  insert into public.images (uploaded_by) values (me) returning id into picture;
  -- 128 random bits, as 32 hex digits.
  new_key := pg_catalog.md5(pg_catalog.gen_random_uuid()::text || pg_catalog.gen_random_uuid()::text);
  insert into public.uploads (image_id, key, declared_type) values (picture, new_key, declared);
  insert into public.upload_events (image_id, user_id, ip) values (picture, me, visitor_ip);

  return query select picture, new_key;
end
$$;

-- The caller's own draft, for the routes: its key, the type it was declared as, and how far it has
-- got. No row for anyone else's, or one that's finished or gone.
create function private.my_upload(upload bigint)
returns table (file_key text, declared_type text, checked boolean, files_made boolean, details_saved boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select u.key, u.declared_type, u.checked_at is not null, u.files_at is not null, u.details_at is not null
  from public.uploads as u
  join public.images as i on i.id = u.image_id
  where u.image_id = upload and i.status = 'processing' and i.uploaded_by = auth.uid()
    and private.is_active_curator()
$$;

-- Step 2. Takes the processor's two hashes through the duplicate check, counted toward
-- duplicate_checks_per_hour. Answers:
--   blocked: the file matches a blocked hash. Never which, or why. The upload ends, and a
--     child-safety or intimate-image match is kept as evidence.
--   duplicate: a live, public picture anywhere in the library is the same picture; its id. The
--     upload ends.
--   none: the hashes are saved, and the upload goes on.
-- The route commits before it answers, so the count holds even for a refusal.
create function private.record_upload_check(upload bigint, file_phash bit(64), file_pdq bit(256))
returns table (verdict text, duplicate_of bigint)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  draft_key text;
  already timestamptz;
  found_verdict text;
  hit bigint;
  keep_file boolean;
  twin bigint;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if file_phash is null or file_pdq is null then
    raise exception 'Both hashes are needed.' using errcode = '22023';
  end if;

  select u.key, u.checked_at into draft_key, already
  from public.uploads as u
  join public.images as i on i.id = u.image_id
  where u.image_id = upload and i.status = 'processing' and i.uploaded_by = me
  for update of u;
  if not found then
    raise exception 'That upload isn''t there.' using errcode = 'BI404';
  end if;
  if already is not null then
    raise exception 'That upload was already checked.' using errcode = 'BI409';
  end if;
  perform private.spend_limit('duplicate_check');

  select m.verdict, m.picture, m.blocked_by, m.keep into found_verdict, twin, hit, keep_file
  from private.match_upload(file_phash, file_pdq) as m;
  if found_verdict <> 'none' then
    perform private.erase_upload(upload, draft_key, found_verdict, hit, keep_file);
    return query select found_verdict, twin;
    return;
  end if;

  update public.uploads as u
  set checked_at = pg_catalog.now(), phash = file_phash, pdq = file_pdq
  where u.image_id = upload;
  return query select 'none'::text, null::bigint;
end
$$;

-- Step 3. Saves what the processor made: the stored original's type, size and shape, the version of
-- the web sizes, and the main colour. Answers waiting, until the details are saved too; or, once
-- they are, what going live answered: live, duplicate or blocked.
create function private.save_upload_files(
  upload bigint, stored_type text, stored_width integer, stored_height integer, stored_bytes bigint,
  made_web_version smallint, main_tone text, main_hue smallint
)
returns table (state text, duplicate_of bigint)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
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
  if were_made is not null then
    raise exception 'That upload''s files were already saved.' using errcode = 'BI409';
  end if;
  if stored_type is null or stored_width is null or stored_height is null or stored_bytes is null
     or made_web_version is null then
    raise exception 'The file''s type, size, shape and version are needed.' using errcode = '22023';
  end if;
  if stored_width::bigint * stored_height > coalesce((private.setting('upload_max_pixels'))::bigint, 40000000) then
    raise exception 'That picture is too large.' using errcode = '22023';
  end if;

  update public.uploads as u
  set files_at = pg_catalog.now(), content_type = stored_type, width = stored_width, height = stored_height,
      bytes = stored_bytes, web_version = made_web_version, tone = main_tone, hue = main_hue
  where u.image_id = upload;

  if were_saved is not null then
    return query select p.verdict, p.duplicate_of from private.publish_upload(upload) as p;
    return;
  end if;
  return query select 'waiting'::text, null::bigint;
end
$$;

-- Step 4. Saves the caption and the labels, once the duplicate check has passed. Each of the title,
-- creator, year and location is either given or marked unknown. The labels are a list of
-- {"text": as the normaliser saved it, "raw": as typed}, at most upload_labels_max, each text once.
-- Answers waiting, until the files are made too; or, once they are, what going live answered: live,
-- duplicate or blocked. It never waits for processing.
create function private.save_upload_details(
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

-- Ends the caller's own unfinished upload: they closed the panel, or (failed) the processor couldn't
-- make its files. The same answer whether or not there was one. It queues one job, for an upload
-- that already counted toward uploads_per_day.
create function private.abandon_upload(upload bigint, failed boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  draft_key text;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  select u.key into draft_key
  from public.uploads as u
  join public.images as i on i.id = u.image_id
  where u.image_id = upload and i.status = 'processing' and i.uploaded_by = me
  for update of u;
  if found then
    perform private.erase_upload(upload, draft_key, case when failed then 'failed' else 'abandoned' end, null, false);
  end if;
end
$$;

revoke all on function private.start_upload(text, inet) from public, anon, authenticated, service_role;
revoke all on function private.my_upload(bigint) from public, anon, authenticated, service_role;
revoke all on function private.record_upload_check(bigint, bit, bit) from public, anon, authenticated, service_role;
revoke all on function private.save_upload_files(bigint, text, integer, integer, bigint, smallint, text, smallint)
  from public, anon, authenticated, service_role;
revoke all on function private.save_upload_details(bigint, text, text, text, text, text[], text, jsonb, smallint)
  from public, anon, authenticated, service_role;
revoke all on function private.abandon_upload(bigint, boolean) from public, anon, authenticated, service_role;
grant execute on function private.start_upload(text, inet) to authenticated;
grant execute on function private.my_upload(bigint) to authenticated;
grant execute on function private.record_upload_check(bigint, bit, bit) to authenticated;
grant execute on function private.save_upload_files(bigint, text, integer, integer, bigint, smallint, text, smallint)
  to authenticated;
grant execute on function private.save_upload_details(bigint, text, text, text, text, text[], text, jsonb, smallint)
  to authenticated;
grant execute on function private.abandon_upload(bigint, boolean) to authenticated;


-- 5. The sweeper ----------------------------------------------------------------------------------

-- Erases uploads left unfinished for upload_draft_hours, up to 200 at a time, and answers how many.
-- A draft under a legal hold is left alone.
-- Their files are deleted by the jobs it queues. Not callable by any app role: the clean-ups run it.
create function private.expire_uploads()
returns integer
language plpgsql
volatile
set search_path = ''
as $$
declare
  kept constant interval := pg_catalog.make_interval(
    hours => coalesce((private.setting('upload_draft_hours'))::int, 2)
  );
  old_draft record;
  erased integer := 0;
begin
  for old_draft in
    select u.image_id as picture, u.key as file_key
    from public.uploads as u
    join public.images as i on i.id = u.image_id
    where u.created_at < pg_catalog.now() - kept and i.status = 'processing' and not i.legal_hold
    order by u.image_id
    limit 200
    for update of u skip locked
  loop
    -- One draft that can't be erased mustn't stop the rest of the clean-ups, every minute.
    begin
      if private.erase_upload(old_draft.picture, old_draft.file_key, 'expired', null, false) then
        erased := erased + 1;
      end if;
    exception when others then
      raise warning 'Upload % couldn''t be swept away: %', old_draft.picture, sqlerrm;
    end;
  end loop;
  return erased;
end
$$;

revoke all on function private.expire_uploads() from public, anon, authenticated, service_role;

-- The clean-ups, each minute, now with the sweeper. Made again because its answer gains a column.
drop function private.run_cleanups();

create function private.run_cleanups()
returns table (readings_erased integer, draws_deleted integer, limits_pruned integer, uploads_expired integer)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  draws_kept constant interval := pg_catalog.make_interval(
    mins => coalesce((private.setting('reading_draw_valid_minutes'))::int, 60)
  );
begin
  readings_erased := private.purge_deleted_readings();
  delete from public.reading_mode_draws where created_at < pg_catalog.now() - draws_kept;
  get diagnostics draws_deleted = row_count;
  delete from public.rate_limits where window_start < pg_catalog.now() - interval '1 day';
  get diagnostics limits_pruned = row_count;
  uploads_expired := private.expire_uploads();
  return next;
end
$$;

revoke all on function private.run_cleanups() from public, anon, authenticated, service_role;
grant execute on function private.run_cleanups() to outbox_runner;
