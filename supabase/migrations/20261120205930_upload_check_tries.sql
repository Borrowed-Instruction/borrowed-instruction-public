-- Caps how many times one draft's file is sent to the processor to be checked (the security review of
-- pull request 15, 2026-11-20). Before this, the check route read the draft, called the processor, and
-- only then took the draft's lock: a person could send the same check many times at once, or keep
-- retrying a file the processor fails on, and each try kept the processor busy for up to 30 seconds.
-- Now the route claims a try first, under the draft's lock, and commits before calling the processor:
-- at most three tries per draft, so with uploads_per_day the processor's work per person is bounded.

alter table public.uploads
  add column check_tries smallint not null default 0 check (check_tries between 0 and 3);

comment on column public.uploads.check_tries is 'How many times the file was sent to the processor to be checked. At most 3.';

-- Step 2, first part. Claims one try at checking the caller's own unchecked draft and answers its file
-- key. Refuses a draft already checked, and a fourth try (BI409, with a message for people).
create function private.begin_upload_check(upload bigint)
returns table (file_key text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  draft_key text;
  already timestamptz;
  tries smallint;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  select u.key, u.checked_at, u.check_tries into draft_key, already, tries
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
  if tries >= 3 then
    raise exception 'That picture couldn''t be checked. Try adding it again later.' using errcode = 'BI409';
  end if;

  update public.uploads as u set check_tries = u.check_tries + 1 where u.image_id = upload;
  return query select draft_key;
end
$$;

revoke all on function private.begin_upload_check(bigint) from public, anon, authenticated, service_role;
grant execute on function private.begin_upload_check(bigint) to authenticated;
