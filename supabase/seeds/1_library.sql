-- Placeholder data for the local Supabase (loaded on every `supabase db reset`) and for staging
-- (pushed with --include-seed; supabase/README.md). Never for production. Built from the front end's
-- placeholder data (src/web/placeholder/library.ts).
--
-- Like a migration, a seed file is never changed once it's on staging: Supabase's tool runs each
-- seed file only the first time it sees it. New placeholder data goes in a new file, listed in
-- config.toml. Each file is safe to run twice: nothing already there is added again, and it touches
-- only the placeholder people's rows.
--
-- The library: ten pictures with unknown captions and twelve labels, given by five placeholder
-- people. The picture files aren't here: the front end has them, and storage comes with the upload
-- work.

-- Five placeholder people. They have no account in Supabase Auth, so nobody can sign in as them.
-- Their usernames are the prototype's sample authors. Random usernames always end in a number, so
-- none can clash.
insert into public.users (id, handle) values
  ('00000000-0000-4000-8000-000000000001', 'mei'),
  ('00000000-0000-4000-8000-000000000002', 'arno'),
  ('00000000-0000-4000-8000-000000000003', 'ines'),
  ('00000000-0000-4000-8000-000000000004', 'kai'),
  ('00000000-0000-4000-8000-000000000005', 'tom')
on conflict do nothing;

-- The ten pictures, with the front end's ids, so the screens can move to live data without
-- renumbering. Each person uploaded two. Captions are unknown, as in the placeholder data.
insert into public.images (id, status, unknown, uploaded_by, tone, hue, created_at)
overriding system value
values
  (1, 'processing', '{title,creator,year,location}', '00000000-0000-4000-8000-000000000001', '#8a86b8', 245, '2026-11-01 10:00+00'),
  (2, 'processing', '{title,creator,year,location}', '00000000-0000-4000-8000-000000000002', '#b03a2e', 6, '2026-11-01 09:00+00'),
  (3, 'processing', '{title,creator,year,location}', '00000000-0000-4000-8000-000000000003', '#d8cfa8', 49, '2026-11-01 08:00+00'),
  (4, 'processing', '{title,creator,year,location}', '00000000-0000-4000-8000-000000000004', '#3f8f94', 184, '2026-11-01 07:00+00'),
  (5, 'processing', '{title,creator,year,location}', '00000000-0000-4000-8000-000000000005', '#9a1f24', 358, '2026-11-01 06:00+00'),
  (6, 'processing', '{title,creator,year,location}', '00000000-0000-4000-8000-000000000001', '#d9cbb4', 37, '2026-11-01 05:00+00'),
  (7, 'processing', '{title,creator,year,location}', '00000000-0000-4000-8000-000000000002', '#cfcac2', 37, '2026-11-01 04:00+00'),
  (8, 'processing', '{title,creator,year,location}', '00000000-0000-4000-8000-000000000003', '#e6e2da', 40, '2026-11-01 03:00+00'),
  (9, 'processing', '{title,creator,year,location}', '00000000-0000-4000-8000-000000000004', '#5a5a5a', null, '2026-11-01 02:00+00'),
  (10, 'processing', '{title,creator,year,location}', '00000000-0000-4000-8000-000000000005', '#b8b8d8', 240, '2026-11-01 01:00+00')
on conflict (id) do nothing;

select pg_catalog.setval(
  pg_catalog.pg_get_serial_sequence('public.images', 'id'),
  greatest((select max(id) from public.images), 1)
);

-- Their files, as the placeholder files in src/web/assets/placeholders are. The keys are made from
-- the files' names rather than drawn at random: these are stand-ins, not stored anywhere.
insert into public.image_files (image_id, key, content_type, width, height, bytes, web_version)
select v.image_id, pg_catalog.md5('bi placeholder ' || v.name), v.content_type, v.width, v.height, v.bytes, 1
from (values
  (1, 'm01', 'image/webp', 1080, 1350, 160456),
  (2, 'm02', 'image/jpeg', 714, 429, 23909),
  (3, 'm03', 'image/jpeg', 1069, 720, 97661),
  (4, 'm04', 'image/jpeg', 810, 1080, 324294),
  (5, 'm05', 'image/jpeg', 1213, 1213, 860068),
  (6, 'm06', 'image/jpeg', 1280, 1600, 367036),
  (7, 'm07', 'image/jpeg', 362, 755, 76049),
  (8, 'm08', 'image/png', 1106, 1366, 637351),
  (9, 'm09', 'image/jpeg', 1600, 1600, 639456),
  (10, 'm10', 'image/png', 1526, 1142, 2149028)
) as v (image_id, name, content_type, width, height, bytes)
where exists (
    select 1 from public.images as i
    where i.id = v.image_id and i.uploaded_by::text like '00000000-0000-4000-8000-00000000000_'
  )
  and not exists (select 1 from public.image_files as f where f.image_id = v.image_id);

-- Live, each showing its file.
update public.images as i
set file_id = f.id, ratio = round(f.height::numeric / f.width, 4), status = 'live'
from public.image_files as f
where f.image_id = i.id and i.id between 1 and 10 and i.status = 'processing'
  and i.uploaded_by::text like '00000000-0000-4000-8000-00000000000_';

-- The labels, each given by the picture's uploader. masculinity, body and bedroom reach 3 pictures
-- from at least 2 people, so the triggers open their fields; the rest wait, as in the front end.
insert into public.labels (text) values
  ('masculinity'), ('film poster'), ('bedroom'), ('body'), ('performance'), ('red'), ('intimacy'),
  ('hand'), ('sport'), ('sculpture'), ('uniform'), ('portrait')
on conflict (text) do nothing;

insert into public.image_labels (image_id, label_id, added_by, raw_text, normaliser_version, context)
select v.image_id, l.id, i.uploaded_by, v.label, 1, 'upload'
from (values
  (1, 'masculinity'), (1, 'film poster'), (1, 'bedroom'), (1, 'body'),
  (2, 'masculinity'), (2, 'performance'), (2, 'red'), (2, 'body'),
  (3, 'masculinity'), (3, 'bedroom'), (3, 'intimacy'),
  (4, 'masculinity'), (4, 'hand'), (4, 'body'),
  (5, 'masculinity'), (5, 'red'), (5, 'sport'),
  (6, 'masculinity'), (6, 'body'), (6, 'sport'),
  (7, 'masculinity'), (7, 'body'), (7, 'sculpture'),
  (8, 'masculinity'), (8, 'uniform'), (8, 'performance'),
  (9, 'masculinity'), (9, 'portrait'), (9, 'sculpture'),
  (10, 'masculinity'), (10, 'bedroom'), (10, 'portrait')
) as v (image_id, label)
join public.labels as l on l.text = v.label
join public.images as i on i.id = v.image_id
where i.uploaded_by::text like '00000000-0000-4000-8000-00000000000_'
on conflict (image_id, label_id) where status = 'live' do nothing;
