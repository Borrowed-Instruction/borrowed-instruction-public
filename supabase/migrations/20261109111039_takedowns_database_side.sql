-- Takedowns, the database side: the queue of follow-up jobs (outbox), the record of every change in
-- what's visible (visibility_events), the operators' log (moderation_log), the functions Sahor and
-- Justin run to take things down, and the narrow functions the outbox runner will call. The first of
-- three takedowns pull requests; the runner and the file work follow (docs/architecture.md; product
-- docs, kept outside this repo).
--
-- There are no moderators in v1 (decided 2026-11-09). Sahor and Justin act as the operators: they run
-- the functions in the ops schema from Supabase's SQL editor, which runs as the owner, and each one
-- logs who acted and why (decided 2026-11-09). No app role can see the ops schema. Triggers give
-- every change the same follow-up, whoever makes it: a status change queues its jobs and is recorded,
-- in the same transaction. The queue, the record and the log are readable by no app role.


-- 1. The queue, the record and the log -------------------------------------------------------------

-- Follow-up work, saved in the same transaction as the change: moving or deleting files (pull request
-- 12) and deleting cached answers (pull request 11). A runner claims jobs with a lease, retries with a
-- growing wait, and marks a job failed after outbox_max_attempts.
create table public.outbox (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('hide_files', 'show_files', 'delete_files', 'quarantine_files', 'delete_cached')),
  payload jsonb not null default '{}' check (pg_catalog.jsonb_typeof(payload) = 'object'),
  -- One waiting job per key: a cache deletion for the same thing joins the one already waiting.
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 200),
  -- 0 for taking something out of view, served first; 1 for everything else.
  priority smallint not null default 1 check (priority in (0, 1)),
  -- cancelled: a later job for the same picture made it pointless, or a hold stopped a deletion.
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed', 'cancelled')),
  attempts integer not null default 0 check (attempts >= 0),
  run_after timestamptz not null default now(),
  leased_until timestamptz,
  last_error text check (char_length(last_error) <= 2000),
  created_at timestamptz not null default now(),
  done_at timestamptz,
  check ((status = 'done') = (done_at is not null)),
  check ((status = 'running') = (leased_until is not null))
);

create unique index outbox_one_waiting_per_key on public.outbox (idempotency_key) where status = 'pending';
create index outbox_waiting on public.outbox (kind, priority, id) where status in ('pending', 'running');
create index outbox_by_picture on public.outbox ((payload ->> 'image_id')) where status in ('pending', 'running');

comment on table public.outbox is 'Follow-up jobs, saved with each change. Readable by no app role.';

-- Every change in what's visible, in order: statuses, legal holds, erasures, and blocked hashes added
-- or lifted. Copied outside the database by pull request 12, so a restore from backup can replay what
-- happened since. Kept as written: only copied_at may be set, once.
create table public.visibility_events (
  seq bigint generated always as identity primary key,
  kind text not null check (kind in ('status', 'visibility', 'legal_hold', 'erased', 'hash_blocked', 'hash_lifted')),
  target_type text not null check (target_type in ('image', 'image_label', 'label', 'reading', 'blocked_hash')),
  target_id bigint not null,
  old_value text,
  new_value text,
  created_at timestamptz not null default now(),
  copied_at timestamptz
);

comment on table public.visibility_events is 'Every change in what is visible, in order. Readable by no app role.';

-- What the operators did, who, why and when. Kept as written.
create table public.moderation_log (
  id bigint generated always as identity primary key,
  operator text not null check (operator ~ '^[a-z]{2,20}$'),
  action text not null check (action ~ '^[a-z_]{3,40}$'),
  target_type text not null check (target_type in ('image', 'image_label', 'label', 'reading', 'blocked_hash', 'report', 'label_removal_request')),
  target_id bigint not null,
  reason text not null check (char_length(reason) between 1 and 2000 and reason !~ '^\s*$'),
  created_at timestamptz not null default now()
);

comment on table public.moderation_log is 'What the operators did, who and why. Readable by no app role.';

alter table public.outbox enable row level security;
alter table public.outbox force row level security;
alter table public.visibility_events enable row level security;
alter table public.visibility_events force row level security;
alter table public.moderation_log enable row level security;
alter table public.moderation_log force row level security;

-- The record and the log are kept as written, by everyone, the owner included.
create function private.keep_as_written()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Separate steps, since only visibility_events has copied_at.
  if tg_table_name = 'visibility_events' and tg_op = 'UPDATE' then
    if old.copied_at is null and new.copied_at is not null
       and (pg_catalog.to_jsonb(new) - 'copied_at') = (pg_catalog.to_jsonb(old) - 'copied_at') then
      return new;
    end if;
  end if;
  raise exception 'This record is kept as written.' using errcode = '55000';
end
$$;

revoke all on function private.keep_as_written() from public, anon, authenticated, service_role;

create trigger bi_keep_events_as_written
  before update or delete on public.visibility_events
  for each row execute function private.keep_as_written();

create trigger bi_keep_log_as_written
  before update or delete on public.moderation_log
  for each row execute function private.keep_as_written();

-- Nor emptied in one go.
create function private.refuse_emptying()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'This record is kept as written.' using errcode = '55000';
end
$$;

revoke all on function private.refuse_emptying() from public, anon, authenticated, service_role;

create trigger bi_never_empty_events
  before truncate on public.visibility_events
  for each statement execute function private.refuse_emptying();

create trigger bi_never_empty_log
  before truncate on public.moderation_log
  for each statement execute function private.refuse_emptying();


-- 2. Recording changes and queuing their jobs -----------------------------------------------------
-- Triggers, with their owner's rights, since no app role may write the queue or the record. Cached
-- answers are deleted by tag: image:<id>, label:<id> and home. The routes use the same tags.

create function private.record_change(kind text, target_type text, target_id bigint, old_value text, new_value text)
returns bigint
language sql
volatile
set search_path = ''
as $$
  insert into public.visibility_events (kind, target_type, target_id, old_value, new_value)
  values (kind, target_type, target_id, old_value, new_value)
  returning seq
$$;

-- Queues a job, or joins the one already waiting under the same key: a cache deletion then covers
-- both sets of tags, and the job keeps the higher priority.
create function private.queue_job(kind text, payload jsonb, idempotency_key text, priority smallint)
returns void
language sql
volatile
set search_path = ''
as $$
  insert into public.outbox as o (kind, payload, idempotency_key, priority)
  values (kind, payload, idempotency_key, priority)
  on conflict (idempotency_key) where status = 'pending' do update
  set payload = case when o.kind = 'delete_cached' then pg_catalog.jsonb_build_object('tags', (
        select pg_catalog.jsonb_agg(distinct t.tag order by t.tag)
        from pg_catalog.jsonb_array_elements_text((o.payload -> 'tags') || (excluded.payload -> 'tags')) as t (tag)
      )) else o.payload end,
      priority = least(o.priority, excluded.priority)
$$;

-- The cache tags for a picture: the picture, its live labels' fields, and Home.
create function private.picture_tags(picture bigint)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_array('image:' || picture, 'home')
    || coalesce((
      select pg_catalog.jsonb_agg('label:' || il.label_id order by il.label_id)
      from public.image_labels as il
      where il.image_id = picture and il.status = 'live'
    ), '[]'::jsonb)
$$;

-- A picture's status, visibility or legal hold changed: record it, and queue the file job and the
-- cache deletion. Taking a picture out of view comes first in the queue. Quarantining or holding a
-- picture cancels any waiting deletion of its files.
create function private.after_picture_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  seq bigint;
  keys jsonb;
  file_job text;
  urgent smallint;
begin
  if new.legal_hold is distinct from old.legal_hold then
    perform private.record_change('legal_hold', 'image', new.id, old.legal_hold::text, new.legal_hold::text);
  end if;
  if new.status = 'quarantined' or new.legal_hold then
    update public.outbox set status = 'cancelled'
    where kind = 'delete_files' and status = 'pending' and payload ->> 'image_id' = new.id::text;
  end if;
  if new.visibility is distinct from old.visibility then
    perform private.record_change('visibility', 'image', new.id, old.visibility, new.visibility);
  end if;
  if new.status is not distinct from old.status and new.visibility is not distinct from old.visibility then
    return null;
  end if;

  urgent := case when new.status in ('hidden', 'restricted', 'removed', 'quarantined')
                   or new.visibility is distinct from old.visibility then 0 else 1 end;
  if new.status is distinct from old.status then
    seq := private.record_change('status', 'image', new.id, old.status, new.status);
    select coalesce(pg_catalog.jsonb_agg(f.key order by f.id), '[]'::jsonb) into keys
    from public.image_files as f where f.image_id = new.id;
    file_job := case
      when new.status = 'quarantined' then 'quarantine_files'
      when new.status = 'removed' then 'delete_files'
      when new.status in ('hidden', 'restricted') and old.status in ('live', 'processing') then 'hide_files'
      when new.status = 'live' and old.status in ('hidden', 'restricted', 'quarantined') then 'show_files'
    end;
    if file_job is not null then
      perform private.queue_job(
        file_job,
        pg_catalog.jsonb_build_object('image_id', new.id, 'keys', keys, 'from', old.status, 'to', new.status),
        file_job || ':image:' || new.id || ':' || seq,
        urgent
      );
    end if;
  end if;
  perform private.queue_job(
    'delete_cached', pg_catalog.jsonb_build_object('tags', private.picture_tags(new.id)), 'delete_cached:image:' || new.id, urgent
  );
  return null;
end
$$;

-- A picture was erased: record it. Its files' rows go with it, and each queues its file's deletion.
create function private.after_picture_erased()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  seq bigint;
begin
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

create function private.after_file_erased()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.queue_job(
    'delete_files',
    pg_catalog.jsonb_build_object('image_id', old.image_id, 'keys', pg_catalog.jsonb_build_array(old.key)),
    'delete_files:file:' || old.id,
    1::smallint
  );
  return null;
end
$$;

-- A label on a picture, a label or a reading changed status, or was erased: record it, and delete the
-- cached answers that show it.
create function private.after_writing_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target text;
  tags jsonb;
  seq bigint;
begin
  if tg_op = 'UPDATE' then
    if new.status is not distinct from old.status then
      return null;
    end if;
  end if;
  -- Ids never change, so OLD names the row for both an update and an erasure.
  if tg_table_name = 'image_labels' then
    target := 'image_label';
    tags := pg_catalog.jsonb_build_array('image:' || old.image_id, 'label:' || old.label_id, 'home');
  elsif tg_table_name = 'labels' then
    target := 'label';
    tags := pg_catalog.jsonb_build_array('label:' || old.id, 'home');
  else
    target := 'reading';
    tags := pg_catalog.jsonb_build_array('image:' || old.image_id, 'home');
  end if;
  if tg_op = 'DELETE' then
    seq := private.record_change('erased', target, old.id, old.status, null);
  else
    seq := private.record_change('status', target, old.id, old.status, new.status);
  end if;
  perform private.queue_job(
    'delete_cached', pg_catalog.jsonb_build_object('tags', tags), 'delete_cached:' || target || ':' || old.id,
    case when tg_op = 'UPDATE' and new.status in ('hidden', 'removed') then 0 else 1 end::smallint
  );
  return null;
end
$$;

-- A hash was blocked, or lifted: record it.
create function private.after_hash_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    perform private.record_change('hash_blocked', 'blocked_hash', new.id, null, new.reason);
  elsif tg_op = 'DELETE' then
    perform private.record_change('erased', 'blocked_hash', old.id, old.reason, null);
  elsif old.lifted_at is null and new.lifted_at is not null then
    perform private.record_change('hash_lifted', 'blocked_hash', new.id, new.reason, null);
  elsif old.lifted_at is not null and new.lifted_at is null then
    perform private.record_change('hash_blocked', 'blocked_hash', new.id, null, new.reason);
  end if;
  return null;
end
$$;

revoke all on function private.record_change(text, text, bigint, text, text) from public, anon, authenticated, service_role;
revoke all on function private.queue_job(text, jsonb, text, smallint) from public, anon, authenticated, service_role;
revoke all on function private.picture_tags(bigint) from public, anon, authenticated, service_role;
revoke all on function private.after_picture_change() from public, anon, authenticated, service_role;
revoke all on function private.after_picture_erased() from public, anon, authenticated, service_role;
revoke all on function private.after_file_erased() from public, anon, authenticated, service_role;
revoke all on function private.after_writing_change() from public, anon, authenticated, service_role;
revoke all on function private.after_hash_change() from public, anon, authenticated, service_role;

create trigger bi_record_picture_change
  after update on public.images
  for each row execute function private.after_picture_change();

create trigger bi_record_picture_erased
  after delete on public.images
  for each row execute function private.after_picture_erased();

create trigger bi_queue_file_deletion
  after delete on public.image_files
  for each row execute function private.after_file_erased();

create trigger bi_record_label_on_picture_change
  after update or delete on public.image_labels
  for each row execute function private.after_writing_change();

create trigger bi_record_label_change
  after update or delete on public.labels
  for each row execute function private.after_writing_change();

create trigger bi_record_reading_change
  after update or delete on public.readings
  for each row execute function private.after_writing_change();

create trigger bi_record_hash_change
  after insert or update or delete on public.blocked_hashes
  for each row execute function private.after_hash_change();


-- 3. Lifted hashes and labels kept after their author deleted them --------------------------------

-- An operator lifts a blocked hash by name, since operators act outside the app's accounts.
alter table public.blocked_hashes
  add column lifted_by_operator text check (lifted_by_operator ~ '^[a-z]{2,20}$');
alter table public.blocked_hashes drop constraint blocked_hashes_check;
alter table public.blocked_hashes add constraint blocked_hashes_lifted_with_reason check (
  (lifted_at is null) = (lift_reason is null)
  and (lifted_at is null or lifted_by is not null or lifted_by_operator is not null)
);

-- When a label's author deleted it but it was kept (a legal hold, or an open flag), so it can be
-- erased once nothing keeps it. Readable by no app role.
alter table public.image_labels add column author_deleted_at timestamptz;

create or replace function private.delete_my_label(picture bigint, label bigint)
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
  perform private.spend_limit('delete');

  select il.id, i.legal_hold or exists (
    select 1 from public.reports as f
    where f.target_type = 'image_label' and f.target_id = il.id and f.status = 'open'
  )
  into link, held
  from public.image_labels as il
  join public.images as i on i.id = il.image_id
  where il.image_id = picture and il.label_id = label and il.added_by = me and il.status = 'live'
    and ((i.status = 'live' and i.visibility = 'public') or (i.status = 'processing' and i.uploaded_by = me));

  if link is null then
    return false;
  end if;
  if held then
    update public.image_labels set status = 'removed', author_deleted_at = pg_catalog.now() where id = link;
  else
    delete from public.image_labels where id = link;
  end if;
  return true;
end
$$;


-- 3b. Deleting and Undo count toward a limit ------------------------------------------------------
-- Each deletion and each Undo queues work and is recorded for good, so they're limited like adding
-- things: deletions_per_hour (60) for deleting your own reading or label, and Undo.

alter table public.rate_limits drop constraint rate_limits_action_check;
alter table public.rate_limits add constraint rate_limits_action_check check (
  action in ('reading', 'like', 'label', 'flag', 'removal_request', 'duplicate_check', 'draw', 'delete')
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

create or replace function private.delete_my_reading(reading bigint)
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
  perform private.spend_limit('delete');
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

create or replace function private.undo_delete_my_reading(reading bigint)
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
  perform private.spend_limit('delete');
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

-- Erases what authors deleted on a picture while something kept it, now that nothing does: labels
-- with no open flag. Readings are erased by private.purge_deleted_readings() on its next run. Does
-- nothing while the picture is held. Not callable by any app role.
create function private.erase_kept_deletions(picture bigint)
returns integer
language plpgsql
volatile
set search_path = ''
as $$
declare
  erased integer;
begin
  if exists (select 1 from public.images where id = picture and (legal_hold or status = 'quarantined')) then
    return 0;
  end if;
  delete from public.image_labels as il
  where il.image_id = picture and il.author_deleted_at is not null
    and not exists (
      select 1 from public.reports as f
      where f.target_type = 'image_label' and f.target_id = il.id and f.status = 'open'
    );
  get diagnostics erased = row_count;
  return erased;
end
$$;

revoke all on function private.erase_kept_deletions(bigint) from public, anon, authenticated, service_role;


-- 4. The operators' functions ---------------------------------------------------------------------
-- In their own schema, which no app role can use. Sahor and Justin run them from Supabase's SQL
-- editor, which runs as the owner. Each takes a reason and the operator's name, checked against the
-- operators setting, and logs itself first; its triggers then queue the jobs and record the change.
-- supabase/OPERATORS.md is the runbook.

create schema ops;
comment on schema ops is 'Takedown functions for the operators, run from the SQL editor. No app role can use it.';

-- Checks the operator and the reason, and writes the log. Not callable by any app role.
create function private.log_action(operator text, action text, target_type text, target_id bigint, reason text)
returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  if operator is null or not coalesce(private.setting('operators') ? operator, false) then
    raise exception 'Unknown operator: use your own name, as in the operators setting.' using errcode = '22023';
  end if;
  if reason is null or reason ~ '^\s*$' then
    raise exception 'Give a reason: it goes in the log.' using errcode = '22023';
  end if;
  insert into public.moderation_log (operator, action, target_type, target_id, reason)
  values (operator, action, target_type, target_id, pg_catalog.btrim(reason));
end
$$;

revoke all on function private.log_action(text, text, text, bigint, text) from public, anon, authenticated, service_role;

-- Blocks the hashes of a picture's files, unless already blocked for it.
create function private.block_picture_hashes(picture bigint, category text)
returns integer
language plpgsql
volatile
set search_path = ''
as $$
declare
  blocked integer;
begin
  insert into public.blocked_hashes (pdq, reason, image_id)
  select f.pdq, category, picture
  from public.image_files as f
  where f.image_id = picture and f.pdq is not null
    and not exists (
      select 1 from public.blocked_hashes as b
      where b.image_id = picture and b.pdq = f.pdq and b.lifted_at is null
    );
  get diagnostics blocked = row_count;
  return blocked;
end
$$;

revoke all on function private.block_picture_hashes(bigint, text) from public, anon, authenticated, service_role;

create function ops.hide_picture(picture bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'hide_picture', 'image', picture, reason);
  update public.images set status = 'hidden' where id = picture and status in ('live', 'restricted');
  if not found then
    raise exception 'Picture % isn''t live or restricted.', picture using errcode = '22023';
  end if;
  return 'Hidden. Its files leave public view when the runner next runs.';
end
$$;

create function ops.restrict_picture(picture bigint, category text, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  blocked integer;
begin
  perform private.log_action(operator, 'restrict_picture', 'image', picture, reason);
  update public.images set status = 'restricted' where id = picture and status in ('live', 'hidden');
  if not found then
    raise exception 'Picture % isn''t live or hidden.', picture using errcode = '22023';
  end if;
  blocked := private.block_picture_hashes(picture, category);
  return pg_catalog.format('Restricted, with %s hash(es) blocked as %s.', blocked, category);
end
$$;

create function ops.remove_picture(picture bigint, category text, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  blocked integer;
begin
  perform private.log_action(operator, 'remove_picture', 'image', picture, reason);
  if exists (select 1 from public.images where id = picture and legal_hold) then
    raise exception 'Picture % is under a legal hold, so it can''t be removed.', picture using errcode = '55000';
  end if;
  update public.images set status = 'removed' where id = picture and status in ('live', 'hidden', 'restricted');
  if not found then
    raise exception 'Picture % isn''t live, hidden or restricted.', picture using errcode = '22023';
  end if;
  blocked := private.block_picture_hashes(picture, category);
  return pg_catalog.format('Removed, with %s hash(es) blocked as %s. Its files are deleted when the runner next runs.', blocked, category);
end
$$;

create function ops.quarantine_picture(picture bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  blocked integer;
begin
  perform private.log_action(operator, 'quarantine_picture', 'image', picture, reason);
  update public.images set status = 'quarantined', legal_hold = true
  where id = picture and status <> 'quarantined';
  if not found then
    raise exception 'Picture % doesn''t exist, or is already quarantined.', picture using errcode = '22023';
  end if;
  blocked := private.block_picture_hashes(picture, 'child_safety');
  return pg_catalog.format('Quarantined and held, with %s hash(es) blocked. Its files move to the evidence store when the runner next runs.', blocked);
end
$$;

create function ops.restore_picture(picture bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'restore_picture', 'image', picture, reason);
  if exists (
    select 1 from public.visibility_events
    where target_type = 'image' and target_id = picture and kind = 'status' and new_value = 'removed'
  ) then
    raise exception 'Picture % was removed, so it can''t come back.', picture using errcode = '22023';
  end if;
  update public.images set status = 'live'
  where id = picture and status in ('hidden', 'restricted', 'quarantined') and file_id is not null;
  if not found then
    raise exception 'Picture % isn''t hidden, restricted or quarantined. A removed picture can''t come back.', picture using errcode = '22023';
  end if;
  update public.blocked_hashes
  set lifted_at = pg_catalog.now(), lift_reason = pg_catalog.btrim(restore_picture.reason), lifted_by_operator = operator
  where image_id = picture and lifted_at is null;
  return 'Restored, and its hashes lifted. Its files return to public view when the runner next runs.';
end
$$;

create function ops.set_legal_hold(picture bigint, hold boolean, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  erased integer := 0;
begin
  perform private.log_action(operator, case when hold then 'set_legal_hold' else 'lift_legal_hold' end, 'image', picture, reason);
  if hold and exists (select 1 from public.images where id = picture and status = 'removed') then
    raise exception 'Picture % is removed: quarantine it instead, to keep its files.', picture using errcode = '22023';
  end if;
  update public.images set legal_hold = hold where id = picture and legal_hold is distinct from hold;
  if not found then
    raise exception 'Picture % doesn''t exist, or its hold is already %.', picture, case when hold then 'set' else 'lifted' end
      using errcode = '22023';
  end if;
  if not hold then
    erased := private.erase_kept_deletions(picture);
  end if;
  return case when hold then 'Held: nothing on it can be removed or deleted.'
    else pg_catalog.format('Hold lifted. %s label(s) their authors had deleted are now erased; deleted readings follow on the next clean-up.', erased) end;
end
$$;

create function ops.hide_label_on_picture(image_label bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'hide_label_on_picture', 'image_label', image_label, reason);
  update public.image_labels set status = 'hidden' where id = image_label and status = 'live';
  if not found then
    raise exception 'Label on a picture % isn''t live.', image_label using errcode = '22023';
  end if;
  return 'Hidden.';
end
$$;

create function ops.restore_label_on_picture(image_label bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'restore_label_on_picture', 'image_label', image_label, reason);
  update public.image_labels set status = 'live'
  where id = image_label and status = 'hidden' and author_deleted_at is null;
  if not found then
    raise exception 'Label on a picture % isn''t hidden by an operator.', image_label using errcode = '22023';
  end if;
  return 'Restored.';
end
$$;

create function ops.hide_label(label bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'hide_label', 'label', label, reason);
  update public.labels set status = 'hidden' where id = label and status = 'live';
  if not found then
    raise exception 'Label % isn''t live.', label using errcode = '22023';
  end if;
  return 'Hidden everywhere: its field closes, and it leaves every picture.';
end
$$;

create function ops.restore_label(label bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'restore_label', 'label', label, reason);
  update public.labels set status = 'live' where id = label and status = 'hidden';
  if not found then
    raise exception 'Label % isn''t hidden.', label using errcode = '22023';
  end if;
  return 'Restored.';
end
$$;

create function ops.hide_reading(reading bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'hide_reading', 'reading', reading, reason);
  perform 1 from public.images where id = (select image_id from public.readings where id = reading) for no key update;
  update public.readings set status = 'hidden' where id = reading and status = 'live';
  if not found then
    raise exception 'Reading % isn''t live.', reading using errcode = '22023';
  end if;
  return 'Hidden, and unpinned if it was pinned.';
end
$$;

create function ops.restore_reading(reading bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'restore_reading', 'reading', reading, reason);
  perform 1 from public.images where id = (select image_id from public.readings where id = reading) for no key update;
  update public.readings set status = 'live' where id = reading and status = 'hidden';
  if not found then
    raise exception 'Reading % isn''t hidden.', reading using errcode = '22023';
  end if;
  return 'Restored.';
end
$$;

create function ops.lift_blocked_hash(blocked_hash bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'lift_blocked_hash', 'blocked_hash', blocked_hash, reason);
  update public.blocked_hashes
  set lifted_at = pg_catalog.now(), lift_reason = pg_catalog.btrim(lift_blocked_hash.reason), lifted_by_operator = operator
  where id = blocked_hash and lifted_at is null;
  if not found then
    raise exception 'Blocked hash % isn''t blocked.', blocked_hash using errcode = '22023';
  end if;
  return 'Lifted: that file can be uploaded again.';
end
$$;

create function ops.close_flag(flag bigint, outcome text, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  flagged_type text;
  flagged bigint;
  erased integer := 0;
begin
  perform private.log_action(operator, 'close_flag', 'report', flag, reason);
  if outcome not in ('dismissed', 'actioned') then
    raise exception 'The outcome is dismissed or actioned.' using errcode = '22023';
  end if;
  update public.reports set status = outcome, closed_at = pg_catalog.now()
  where id = flag and status = 'open'
  returning target_type, target_id into flagged_type, flagged;
  if not found then
    raise exception 'Flag % isn''t open.', flag using errcode = '22023';
  end if;
  if flagged_type = 'image_label' then
    delete from public.image_labels as il
    where il.id = flagged and il.author_deleted_at is not null
      and not exists (select 1 from public.images as i where i.id = il.image_id and (i.legal_hold or i.status = 'quarantined'))
      and not exists (
        select 1 from public.reports as f
        where f.target_type = 'image_label' and f.target_id = il.id and f.status = 'open'
      );
    get diagnostics erased = row_count;
  end if;
  return case when erased > 0 then 'Closed, and the label its author had deleted is now erased.' else 'Closed.' end;
end
$$;

create function ops.close_removal_request(request bigint, outcome text, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'close_removal_request', 'label_removal_request', request, reason);
  if outcome not in ('declined', 'done') then
    raise exception 'The outcome is declined or done.' using errcode = '22023';
  end if;
  update public.label_removal_requests set status = outcome, closed_at = pg_catalog.now()
  where id = request and status = 'open';
  if not found then
    raise exception 'Request % isn''t open.', request using errcode = '22023';
  end if;
  return 'Closed.';
end
$$;

do $$
declare
  fn regprocedure;
begin
  for fn in
    select p.oid::regprocedure from pg_catalog.pg_proc as p
    join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
    where n.nspname = 'ops'
  loop
    execute pg_catalog.format('revoke all on function %s from public, anon, authenticated, service_role', fn);
  end loop;
end
$$;


-- 5. For the outbox runner ------------------------------------------------------------------------
-- The runner logs in as bi_jobs, which holds nothing itself and may only switch to outbox_runner,
-- the way bi_app switches to anon or authenticated. outbox_runner may only call these functions.

create role outbox_runner nologin noinherit;
grant outbox_runner to bi_jobs with inherit false, set true;
grant usage on schema private to outbox_runner;

-- Claims up to how_many jobs of the given kinds that are due, or whose runner's lease ran out, for
-- two minutes. Two runners never get the same job.
create function private.claim_jobs(kinds text[], how_many integer)
returns table (job_id bigint, kind text, payload jsonb, attempts integer)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  most constant int := coalesce((private.setting('outbox_max_attempts'))::int, 8);
  file_jobs constant text[] := array['hide_files', 'show_files', 'delete_files', 'quarantine_files'];
begin
  if how_many is null or how_many not between 1 and 100 then
    raise exception 'Claim between 1 and 100 jobs.' using errcode = '22023';
  end if;

  -- A job whose runner stopped mid-way at its last attempt is failed, for an alert.
  update public.outbox as stuck
  set status = 'failed', leased_until = null,
      last_error = coalesce(stuck.last_error, 'Its runner stopped before finishing, too many times.')
  where stuck.status = 'running' and stuck.leased_until < pg_catalog.now() and stuck.attempts >= most;

  -- Only a picture's latest change of status needs its files moved: an older waiting one is cancelled,
  -- so a late retry can't undo a newer one.
  update public.outbox as old_job set status = 'cancelled'
  where old_job.status = 'pending' and old_job.kind = any (file_jobs) and old_job.payload ? 'to'
    and exists (
      select 1 from public.outbox as newer
      where newer.kind = any (file_jobs) and newer.payload ? 'to' and newer.status <> 'cancelled'
        and newer.payload ->> 'image_id' = old_job.payload ->> 'image_id' and newer.id > old_job.id
    );

  return query
    update public.outbox as o
    set status = 'running', attempts = o.attempts + 1, leased_until = pg_catalog.now() + interval '2 minutes'
    where o.id in (
      select w.id from public.outbox as w
      where w.kind = any (kinds)
        and ((w.status = 'pending' and w.run_after <= pg_catalog.now())
             or (w.status = 'running' and w.leased_until < pg_catalog.now()))
        -- Never a held or quarantined picture's files deleted.
        and not (w.kind = 'delete_files' and exists (
          select 1 from public.images as i
          where i.id = (w.payload ->> 'image_id')::bigint and (i.legal_hold or i.status = 'quarantined')
        ))
        -- One file job per picture at a time.
        and not (w.kind = any (file_jobs) and exists (
          select 1 from public.outbox as r
          where r.status = 'running' and r.leased_until >= pg_catalog.now() and r.kind = any (file_jobs)
            and r.payload ->> 'image_id' = w.payload ->> 'image_id' and r.id <> w.id
        ))
      order by w.priority, w.id
      limit how_many
      for update skip locked
    )
    returning o.id, o.kind, o.payload, o.attempts;
end
$$;

-- Marks a claimed job done.
create function private.finish_job(job bigint)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  update public.outbox set status = 'done', done_at = pg_catalog.now(), leased_until = null, last_error = null
  where id = job and status = 'running';
  if not found then
    raise exception 'Job % isn''t running.', job using errcode = '22023';
  end if;
end
$$;

-- Marks a claimed job failed this time: it waits longer after each attempt (2, 4, 8… minutes, at
-- most an hour), and after outbox_max_attempts it's failed for good, for an alert.
create function private.fail_job(job bigint, error text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  most constant int := coalesce((private.setting('outbox_max_attempts'))::int, 8);
begin
  update public.outbox as o
  set status = case when o.attempts >= most then 'failed' else 'pending' end,
      run_after = pg_catalog.now() + pg_catalog.make_interval(mins => least(power(2, least(o.attempts, 6))::int, 60)),
      leased_until = null,
      last_error = pg_catalog.left(coalesce(error, 'No error given.'), 2000)
  where o.id = job and o.status = 'running';
  if not found then
    raise exception 'Job % isn''t running.', job using errcode = '22023';
  end if;
end
$$;

-- The clean-ups, each minute: readings deleted once Undo has run out, Reading Mode draws past their
-- hour, and rate-limit windows that have ended.
create function private.run_cleanups()
returns table (readings_erased integer, draws_deleted integer, limits_pruned integer)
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
  return next;
end
$$;

revoke all on function private.claim_jobs(text[], integer) from public, anon, authenticated, service_role;
revoke all on function private.finish_job(bigint) from public, anon, authenticated, service_role;
revoke all on function private.fail_job(bigint, text) from public, anon, authenticated, service_role;
revoke all on function private.run_cleanups() from public, anon, authenticated, service_role;
grant execute on function private.claim_jobs(text[], integer) to outbox_runner;
grant execute on function private.finish_job(bigint) to outbox_runner;
grant execute on function private.fail_job(bigint, text) to outbox_runner;
grant execute on function private.run_cleanups() to outbox_runner;


-- 6. Settings -------------------------------------------------------------------------------------

insert into public.settings (key, value, is_public, applies_to_existing, description) values
  ('operators', '["sahor", "justin"]', false, false,
   'The names the operators sign the log with, when they run the takedown functions.'),
  ('outbox_max_attempts', '8', false, false, 'After this many attempts, a job is marked failed, for an alert.'),
  ('deletions_per_hour', '60', false, false, 'How many of their own readings and labels one account may delete, or bring back with Undo, in an hour.');
