-- Pull request 24, Justin's wording and GIF out (2026-12-13).
--
-- 1. GIF isn't taken for now (Sahor): BI takes JPEG, PNG and WebP. A new draft can't be a GIF. The
--    tables' own checks still allow one, since a GIF draft or picture may already be there and stays
--    valid; nothing makes a new one, because start_upload refuses it and the processor no longer
--    reads GIF.
-- 2. A field opens once 3 people have given its label (Sahor), never shown anywhere: it was 3 pictures
--    from 2 people. Pictures stay 3, which 3 people always give, since each label on a picture is
--    added by one person. A field already open stays open: opened_at is set once and never cleared.
-- 3. Only the operators read the two numbers: nothing outside the database needs them any more, since
--    the API stopped sending them, so they stop being public.
-- 4. ops.set_field_threshold changes the number of people from the SQL editor, logged like every
--    operator command, and opens at once every waiting field the new number lets open.

-- 1. Step 1 of an upload, as in 20261120165142_uploads_without_avif.sql, without GIF among the types
-- it takes.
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
     or declared not in ('image/jpeg', 'image/png', 'image/webp') then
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

-- 2 and 3. Three people, and the numbers kept for the operators.
update public.settings
set value = '3'::jsonb,
    description = 'A field opens once this many different people have given its label (never shown). Change it with ops.set_field_threshold.',
    updated_at = pg_catalog.now()
where key = 'field_opens_at_people';

update public.settings
set is_public = false, updated_at = pg_catalog.now()
where key in ('field_opens_at_images', 'field_opens_at_people');

-- 4. The log can name a setting. Its id is the new value: the log keeps only numbers as ids.
alter table public.moderation_log drop constraint moderation_log_target_type_check;
alter table public.moderation_log add constraint moderation_log_target_type_check check (
  target_type in ('image', 'image_label', 'label', 'reading', 'blocked_hash', 'report', 'label_removal_request', 'outbox_job', 'setting')
);

-- Changes how many different people must give a label before its field opens; at least
-- field_opens_at_images pictures (3) must still carry it. Lowering it opens every
-- waiting field that now has enough, through the same recount the triggers use (opened_at is never
-- written by hand), and clears the cached label lists, Home and searches so they show at once.
-- Raising it opens nothing new and closes nothing already open.
create function ops.set_field_threshold(people int, reason text, operator text)
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  was int;
  pictures int;
  pair_labels bigint[];
  pair_people uuid[];
  opened int := 0;
begin
  if people is null or people not between 1 and 100 then
    raise exception 'Give a number of people from 1 to 100.' using errcode = '22023';
  end if;
  perform private.log_action(operator, 'set_field_threshold', 'setting', people, reason);

  select (s.value)::int into was from public.settings as s where s.key = 'field_opens_at_people' for update;
  pictures := coalesce((private.setting('field_opens_at_images'))::int, 3);
  update public.settings
  set value = pg_catalog.to_jsonb(people), updated_at = pg_catalog.now()
  where key = 'field_opens_at_people';
  if not found then
    raise exception 'The setting field_opens_at_people is missing.' using errcode = 'P0002';
  end if;

  -- Every waiting field, with everyone who gave its label: recounting them sets opened_at for each
  -- that the new number lets open.
  select pg_catalog.array_agg(c.label_id order by c.label_id, c.user_id),
         pg_catalog.array_agg(c.user_id order by c.label_id, c.user_id)
  into pair_labels, pair_people
  from public.label_contributors as c
  join public.labels as l on l.id = c.label_id
  where l.opened_at is null and l.status = 'live';

  if pair_labels is not null then
    perform private.recount_labels(pair_labels, pair_people);
    select count(*) into opened
    from public.labels as l
    where l.id = any (pair_labels) and l.opened_at is not null;
  end if;

  if opened > 0 then
    insert into public.outbox (kind, payload, idempotency_key, priority)
    values ('delete_cached', pg_catalog.jsonb_build_object('tags', pg_catalog.to_jsonb(array['labels', 'home', 'field'])),
            'delete_cached:field_threshold:' || pg_catalog.gen_random_uuid(), 0);
  end if;

  return pg_catalog.format(
    'A field now opens once %s people have given its label, on at least %s pictures (it was %s people). %s waiting field%s opened.',
    people, pictures, coalesce(was::text, 'unset'), opened, case when opened = 1 then '' else 's' end
  );
end
$$;
revoke all on function ops.set_field_threshold(int, text, text) from public, anon, authenticated, service_role;
