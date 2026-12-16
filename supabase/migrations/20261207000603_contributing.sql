-- Contributing on a picture: deleting your own picture. Pull request 21 (docs/architecture.md, "Next:
-- the alpha's signed-in side"; product docs, kept outside this repo).
--
-- Everything else people do on an opened picture (labels, readings, likes, saves, flags, asking for a
-- label to come off, deleting their own labels and readings) the database already allows, through
-- its policies and functions. This adds the one thing it didn't.
--
-- Decided by Sahor on 2026-12-07: deleting your own picture erases it at once, after a warning in the
-- app, with everything on it, other people's labels, readings, likes, saves and pairs included, and
-- with no Undo. Its files are deleted by the runner, and its hash isn't blocked, so it can be
-- uploaded again. A legal hold, or an open flag on it or one of its labels, keeps it: it's hidden
-- instead, the uploader is told it's deleted all the same (as for a held label), and the clean-up
-- erases it once nothing keeps it. The operators can hold, remove or quarantine a kept picture, but
-- not restore it. Only a legal hold, quarantine or an open flag keeps it: once its flags are closed
-- the clean-up erases it whatever its status, restricted or removed included (supabase/OPERATORS.md).
--
-- Nothing here makes a table. The one new function people call runs with its owner's rights, answers
-- only about the caller's own picture, and is on the allowlist in tests/db/allowlist.ts. So is the
-- trigger that makes a flag wait for a delete happening at the same moment (section 4).


-- 1. Pictures their uploader deleted --------------------------------------------------------------
-- Set when the uploader deleted a picture that something kept. Readable by no app role.

alter table public.images add column author_deleted_at timestamptz;

comment on column public.images.author_deleted_at is
  'When its uploader deleted it, if a hold or an open flag kept it. The clean-up erases it once nothing keeps it.';


-- 2. Helpers --------------------------------------------------------------------------------------
-- Not callable by any app role: they run inside the functions below, with those functions' rights.

-- Whether something keeps a picture from being erased: a legal hold, quarantine, or an open flag on
-- it or on any label on it.
create function private.picture_is_kept(picture bigint)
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
$$;

-- Erases a picture: its files' rows first (each queues its file's deletion), then the picture, which
-- takes everything on it with it and records the erasure. The caller has locked the picture and
-- checked that nothing keeps it; the delete triggers refuse a held one anyway.
create function private.erase_picture(picture bigint)
returns boolean
language plpgsql
volatile
set search_path = ''
as $$
declare
  gone integer;
begin
  delete from public.image_files where image_id = picture;
  delete from public.images where id = picture;
  get diagnostics gone = row_count;
  return gone > 0;
end
$$;

revoke all on function private.picture_is_kept(bigint) from public, anon, authenticated, service_role;
revoke all on function private.erase_picture(bigint) from public, anon, authenticated, service_role;


-- 3. Deleting your own picture --------------------------------------------------------------------
-- Only the caller's own live, public picture; anything else answers false, so a missing picture and
-- someone else's look the same. It counts as a deletion (deletions_per_hour), before anything is
-- looked up, so trying ids costs the same. The picture is locked first: someone adding a label to it
-- at the same moment waits, then finds it gone.

create function private.delete_my_picture(picture bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  found_id bigint;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  perform private.spend_limit('delete');

  select i.id into found_id
  from public.images as i
  where i.id = picture and i.uploaded_by = me and i.status = 'live' and i.visibility = 'public'
  for update;
  if found_id is null then
    return false;
  end if;

  if private.picture_is_kept(found_id) then
    update public.images set status = 'hidden', author_deleted_at = pg_catalog.now() where id = found_id;
  else
    perform private.erase_picture(found_id);
  end if;
  return true;
end
$$;

revoke all on function private.delete_my_picture(bigint) from public, anon, authenticated, service_role;
grant execute on function private.delete_my_picture(bigint) to authenticated;


-- 4. A flag and a delete at the same moment ------------------------------------------------------
-- A flag on a picture, or on a label on it, locks the picture (for key share, which only a delete or
-- a FOR UPDATE waits on) before it's saved. A delete that has the picture locked makes the flag wait,
-- then find it gone, and refuse it as the policy refuses a flag on anything that can't be seen
-- (42501), so a picture that isn't there and a hidden one still answer the same. A delete that comes
-- second waits for the flag, then sees it and keeps the picture. Without this, a flag could be saved
-- against a picture erased at that moment (the policy's check sees the picture as it was when the
-- flag began), with nothing left for the operators to look at. Runs with its owner's rights: no app
-- role may lock pictures.

create function private.lock_flagged_picture()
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
  else
    return new;
  end if;
  if not found then
    raise exception 'That can''t be flagged.' using errcode = '42501';
  end if;
  return new;
end
$$;

revoke all on function private.lock_flagged_picture() from public, anon, authenticated, service_role;

create trigger bi_lock_flagged_picture
  before insert on public.reports
  for each row execute function private.lock_flagged_picture();


-- 5. The clean-up erases kept pictures once nothing keeps them ------------------------------------
-- Every minute, with the runner. Up to 50 a run, in id order (as pictures are always locked), each
-- locked and looked at again, so a hold or a flag that arrives at the same moment still keeps it.
-- One that someone else has locked waits for the next run. Each is erased on its own (a block with
-- its own savepoint): if erasing one meets someone's like or label at the same moment and Postgres
-- breaks the deadlock by stopping the clean-up, only that picture waits for the next run, not the
-- rest of the minute's clean-up. Answers one more count.

drop function private.run_cleanups();

create function private.run_cleanups()
returns table (
  readings_erased integer, draws_deleted integer, limits_pruned integer, uploads_expired integer, pictures_erased integer
)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  draws_kept constant interval := pg_catalog.make_interval(
    mins => coalesce((private.setting('reading_draw_valid_minutes'))::int, 60)
  );
  waiting bigint;
  locked bigint;
begin
  readings_erased := private.purge_deleted_readings();
  delete from public.reading_mode_draws where created_at < pg_catalog.now() - draws_kept;
  get diagnostics draws_deleted = row_count;
  delete from public.rate_limits where window_start < pg_catalog.now() - interval '1 day';
  get diagnostics limits_pruned = row_count;
  uploads_expired := private.expire_uploads();

  pictures_erased := 0;
  for waiting in
    select i.id from public.images as i
    where i.author_deleted_at is not null
    order by i.id
    limit 50
  loop
    begin
      select i.id into locked from public.images as i where i.id = waiting for update skip locked;
      if locked is not null and not private.picture_is_kept(locked) then
        if private.erase_picture(locked) then
          pictures_erased := pictures_erased + 1;
        end if;
      end if;
    exception when deadlock_detected or lock_not_available then
      -- Left for the next run.
      null;
    end;
  end loop;
  return next;
end
$$;

revoke all on function private.run_cleanups() from public, anon, authenticated, service_role;
grant execute on function private.run_cleanups() to outbox_runner;


-- 6. The operators can't restore a picture its uploader deleted -----------------------------------
-- As before, with one more refusal: the uploader asked for it to go, and only a hold or a flag keeps
-- it for now. Hiding, removing and quarantining it still work.

create or replace function ops.restore_picture(picture bigint, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform private.log_action(operator, 'restore_picture', 'image', picture, reason);
  if exists (select 1 from public.images where id = picture and author_deleted_at is not null) then
    raise exception 'Picture % was deleted by its uploader, so it can''t come back. It goes once nothing keeps it.', picture
      using errcode = '22023';
  end if;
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

revoke all on function ops.restore_picture(bigint, text, text) from public, anon, authenticated, service_role;
