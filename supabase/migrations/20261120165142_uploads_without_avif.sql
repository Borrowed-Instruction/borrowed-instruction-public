-- AVIF pictures aren't taken (Sahor, 2026-11-17): a large one needs nearly all of a processor
-- function's 2 GB of memory to make. BI takes JPEG, PNG, WebP and GIF. The upload route refuses an
-- AVIF with a clear message, the processor refuses one by its first bytes, and here the database
-- refuses one too. No picture or draft has ever been an AVIF (no seed uses one, and no real upload
-- has been made), so the checks below hold for every row already there.

-- The types a draft may be declared as, and the stored original's type.
alter table public.uploads drop constraint uploads_declared_type_check;
alter table public.uploads add constraint uploads_declared_type_check
  check (declared_type in ('image/jpeg', 'image/png', 'image/webp', 'image/gif'));

alter table public.uploads drop constraint uploads_content_type_check;
alter table public.uploads add constraint uploads_content_type_check
  check (content_type in ('image/jpeg', 'image/png', 'image/webp', 'image/gif'));

alter table public.image_files drop constraint image_files_content_type_check;
alter table public.image_files add constraint image_files_content_type_check
  check (content_type in ('image/jpeg', 'image/png', 'image/webp', 'image/gif'));

-- Step 1, as in 20261111185323_uploads.sql, without AVIF among the types it takes.
create or replace function private.start_upload(declared text, visitor_ip inet)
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
     or declared not in ('image/jpeg', 'image/png', 'image/webp', 'image/gif') then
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
