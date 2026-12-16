-- The file work: what the outbox runner needs to move and delete pictures' files in Cloudflare R2,
-- and to copy the record of changes (visibility_events) outside the database. The third of three
-- takedowns pull requests. The work itself is the API's (src/server/jobs); these are the runner's
-- narrow functions, for outbox_runner only.


-- 1. A last look before deleting files ------------------------------------------------------------

-- claim_jobs never hands out deleting a held or quarantined picture's files, but a picture can be
-- held or quarantined after its job was claimed. The runner asks again right before it deletes.
-- True only while the job is still this runner's, and its picture (if it still exists) is neither
-- held nor quarantined. If it is, the job is cancelled, as a waiting one is when a hold is set, and
-- nothing is deleted. Only true or false.
create function private.start_deleting_files(job bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  picture bigint;
  kept boolean;
begin
  select (o.payload ->> 'image_id')::bigint into picture
  from public.outbox as o
  where o.id = job and o.kind = 'delete_files' and o.status = 'running' and o.leased_until >= pg_catalog.now()
  for update;
  if not found then
    return false;
  end if;
  -- The job's row stays locked until this answers, so nothing else takes or cancels it meanwhile.
  select (i.legal_hold or i.status = 'quarantined') into kept
  from public.images as i where i.id = picture;
  if coalesce(kept, false) then
    update public.outbox set status = 'cancelled', leased_until = null where id = job;
    return false;
  end if;
  return true;
end
$$;


-- 2. Copying the record outside the database ------------------------------------------------------

-- The oldest changes not yet copied out, in order. The runner writes each to the record bucket,
-- then marks it.
create function private.events_to_copy(how_many integer)
returns table (seq bigint, kind text, target_type text, target_id bigint, old_value text, new_value text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if how_many is null or how_many not between 1 and 200 then
    raise exception 'Ask for between 1 and 200 events.' using errcode = '22023';
  end if;
  return query
    select e.seq, e.kind, e.target_type, e.target_id, e.old_value, e.new_value, e.created_at
    from public.visibility_events as e
    where e.copied_at is null
    order by e.seq
    limit how_many;
end
$$;

-- Marks changes as copied out. Only copied_at is set, once (the record is kept as written). Answers
-- how many were marked.
create function private.mark_events_copied(seqs bigint[])
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  marked integer;
begin
  if seqs is null or pg_catalog.cardinality(seqs) not between 1 and 200 then
    raise exception 'Mark between 1 and 200 events.' using errcode = '22023';
  end if;
  update public.visibility_events as e set copied_at = pg_catalog.now()
  where e.seq = any (seqs) and e.copied_at is null;
  get diagnostics marked = row_count;
  return marked;
end
$$;

-- How long the oldest change has waited to be copied out, in minutes. Only a number, for
-- /api/health.
create function private.events_waiting_minutes()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select pg_catalog.floor(extract(epoch from pg_catalog.now() - min(e.created_at)) / 60)::integer
    from public.visibility_events as e
    where e.copied_at is null
  ), 0)
$$;

-- So finding what isn't copied yet stays quick as the record grows.
create index visibility_events_not_copied on public.visibility_events (seq) where copied_at is null;

revoke all on function private.start_deleting_files(bigint) from public, anon, authenticated, service_role;
revoke all on function private.events_to_copy(integer) from public, anon, authenticated, service_role;
revoke all on function private.mark_events_copied(bigint[]) from public, anon, authenticated, service_role;
revoke all on function private.events_waiting_minutes() from public, anon, authenticated, service_role;
grant execute on function private.start_deleting_files(bigint) to outbox_runner;
grant execute on function private.events_to_copy(integer) to outbox_runner;
grant execute on function private.mark_events_copied(bigint[]) to outbox_runner;
grant execute on function private.events_waiting_minutes() to outbox_runner;


-- 3. Holds and erasures stop file work already under way ------------------------------------------

-- When a picture is held or quarantined, the takedowns migration cancels its waiting file deletions.
-- One the runner has already claimed is cancelled here too, so its next look
-- (start_deleting_files) answers no, and one whose runner stopped doesn't wait for ever.
create function private.stop_deletions_when_kept()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.outbox set status = 'cancelled', leased_until = null
  where kind = 'delete_files' and status = 'running' and payload ->> 'image_id' = new.id::text;
  return null;
end
$$;

create trigger bi_stop_deletions_when_kept
  after update on public.images
  for each row
  when (new.legal_hold or new.status = 'quarantined')
  execute function private.stop_deletions_when_kept();

-- When a picture is erased, its waiting hide, show and quarantine jobs are pointless: only deleting
-- its files is left (queued as each file's row goes). Cancelled, so a late retry can't bring a file
-- back for a picture that no longer exists.
create function private.cancel_file_jobs_when_erased()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.outbox set status = 'cancelled'
  where kind in ('hide_files', 'show_files', 'quarantine_files') and status = 'pending'
    and payload ->> 'image_id' = old.id::text;
  return null;
end
$$;

create trigger bi_cancel_file_jobs_when_erased
  after delete on public.images
  for each row execute function private.cancel_file_jobs_when_erased();

revoke all on function private.stop_deletions_when_kept() from public, anon, authenticated, service_role;
revoke all on function private.cancel_file_jobs_when_erased() from public, anon, authenticated, service_role;

-- The operators can also cancel a job whose runner stopped and whose lease has run out, which nothing
-- else would clear.
create or replace function ops.cancel_job(job bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'cancel_job', 'outbox_job', job, reason);
  update public.outbox set status = 'cancelled', leased_until = null
  where id = job
    and (status in ('pending', 'failed') or (status = 'running' and leased_until < pg_catalog.now()));
  if not found then
    raise exception 'Job % isn''t waiting or failed.', job using errcode = '22023';
  end if;
  return 'Cancelled. It won''t run.';
end
$$;

revoke all on function ops.cancel_job(bigint, text, text) from public, anon, authenticated, service_role;
