-- The outbox runner: what /api/health reads about the queue, and two functions for the operators
-- to deal with a job that failed for good. The second of three takedowns pull requests; the runner
-- itself is the API's GET /api/jobs/run, which Vercel Cron calls every minute (decided 2026-11-09).


-- 1. The queue's health ---------------------------------------------------------------------------

-- How long the oldest job of the given kinds has been waiting past its time (a runner whose lease
-- ran out counts as waiting), and how many have failed for good. Only numbers. /api/health answers
-- "degraded" when a job has waited 10 minutes or more, or one has failed, so the uptime checker can
-- alert. For the outbox runner only.
create function private.queue_health(kinds text[])
returns table (oldest_waiting_minutes integer, failed_jobs integer)
language sql
stable
security definer
set search_path = ''
as $$
  select
    coalesce((
      select pg_catalog.floor(extract(epoch from pg_catalog.now() - min(
        case when o.status = 'pending' then o.run_after else o.leased_until end
      )) / 60)::integer
      from public.outbox as o
      where o.kind = any (kinds)
        and ((o.status = 'pending' and o.run_after <= pg_catalog.now())
             or (o.status = 'running' and o.leased_until < pg_catalog.now()))
    ), 0),
    (select count(*)::integer from public.outbox as o where o.kind = any (kinds) and o.status = 'failed')
$$;

revoke all on function private.queue_health(text[]) from public, anon, authenticated, service_role;
grant execute on function private.queue_health(text[]) to outbox_runner;

-- So counting failed jobs stays quick as the queue's history grows.
create index outbox_failed on public.outbox (kind) where status = 'failed';


-- 2. Failed jobs, for the operators ---------------------------------------------------------------
-- A job that failed for good keeps /api/health degraded until an operator deals with it: try it
-- again once the cause is fixed, or cancel it. Logged like every other operator's action.

alter table public.moderation_log drop constraint moderation_log_target_type_check;
alter table public.moderation_log add constraint moderation_log_target_type_check check (
  target_type in ('image', 'image_label', 'label', 'reading', 'blocked_hash', 'report', 'label_removal_request', 'outbox_job')
);

create function ops.retry_job(job bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'retry_job', 'outbox_job', job, reason);
  update public.outbox set status = 'pending', attempts = 0, run_after = pg_catalog.now()
  where id = job and status = 'failed';
  if not found then
    raise exception 'Job % hasn''t failed.', job using errcode = '22023';
  end if;
  return 'It will be tried again within a minute.';
end
$$;

create function ops.cancel_job(job bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'cancel_job', 'outbox_job', job, reason);
  update public.outbox set status = 'cancelled', leased_until = null
  where id = job and status in ('pending', 'failed');
  if not found then
    raise exception 'Job % isn''t waiting or failed.', job using errcode = '22023';
  end if;
  return 'Cancelled. It won''t run.';
end
$$;

-- Queues deleting cached answers by tag, first in line: for an emergency, and to prove on a preview
-- that the runner really deletes (supabase/README.md, step 8). Tags as the API uses them.
create function ops.delete_cached(tags text[], reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  job bigint;
begin
  if tags is null or pg_catalog.cardinality(tags) not between 1 and 64
     or exists (select 1 from unnest(tags) as t (tag) where t.tag !~ '^[A-Za-z0-9:%_.-]{1,200}$') then
    raise exception 'Give 1 to 64 tags, such as image:12, label:5 or home.' using errcode = '22023';
  end if;
  insert into public.outbox (kind, payload, idempotency_key, priority)
  values ('delete_cached', pg_catalog.jsonb_build_object('tags', pg_catalog.to_jsonb(tags)),
          'delete_cached:operator:' || pg_catalog.gen_random_uuid(), 0)
  returning id into job;
  perform private.log_action(operator, 'delete_cached', 'outbox_job', job, reason);
  return pg_catalog.format('Queued as job %s: the runner deletes them within a minute.', job);
end
$$;

revoke all on function ops.delete_cached(text[], text, text) from public, anon, authenticated, service_role;
revoke all on function ops.retry_job(bigint, text, text) from public, anon, authenticated, service_role;
revoke all on function ops.cancel_job(bigint, text, text) from public, anon, authenticated, service_role;
