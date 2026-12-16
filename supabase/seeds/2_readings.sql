-- Placeholder data for the local Supabase (loaded on every `supabase db reset`) and for staging
-- (pushed with --include-seed; supabase/README.md). Never for production. Built from the front end's
-- placeholder data (src/web/placeholder/library.ts).
--
-- Like a migration, a seed file is never changed once it's on staging: Supabase's tool runs each
-- seed file only the first time it sees it. New placeholder data goes in a new file, listed in
-- config.toml. Each file is safe to run twice: nothing already there is added again, and it touches
-- only the placeholder people's rows.
--
-- The eight readings, with their likes. No pairs: they need real Reading Mode draws.

-- The readings, as in the front end, by the same people, with the front end's ids. Nobody likes their
-- own reading, or one on a picture they uploaded, so the likes are fewer than the front end shows. The
-- triggers count them and pin a reading on pictures 1, 3 and 9.
insert into public.readings (id, image_id, author_id, text, created_at)
overriding system value
select v.id, v.image_id, u.id, v.text, v.created_at
from (values
  (1, 1, 'mei', 'A runway that looks like a waiting room.', '2026-11-05 12:00+00'::timestamptz),
  (2, 1, 'arno', 'Pink as an instruction, not a colour.', '2026-11-06 12:00+00'),
  (3, 3, 'ines', 'Everyone is posing for someone outside the frame.', '2026-11-04 12:00+00'),
  (4, 3, 'kai', 'Uniforms make the bodies interchangeable.', '2026-11-05 12:00+00'),
  (5, 3, 'mei', 'The sea is doing all the talking.', '2026-11-07 12:00+00'),
  (6, 7, 'tom', '1988 is written like a date on a grave.', '2026-11-02 12:00+00'),
  (7, 9, 'arno', 'Tender or staged — I cannot decide.', '2026-11-03 12:00+00'),
  (8, 9, 'ines', 'The camera is the third person here.', '2026-11-07 12:00+00')
) as v (id, image_id, handle, text, created_at)
join public.users as u on u.handle = v.handle
  and u.id::text like '00000000-0000-4000-8000-00000000000_'
join public.images as i on i.id = v.image_id
  and i.uploaded_by::text like '00000000-0000-4000-8000-00000000000_'
on conflict (id) do nothing;

select pg_catalog.setval(
  pg_catalog.pg_get_serial_sequence('public.readings', 'id'),
  greatest((select max(id) from public.readings), 1)
);

insert into public.reading_likes (reading_id, user_id)
select v.reading_id, u.id
from (values
  (1, 'arno'), (1, 'ines'), (1, 'kai'), (1, 'tom'),
  (3, 'mei'), (3, 'arno'),
  (5, 'arno'), (5, 'kai'),
  (6, 'mei'),
  (7, 'mei'), (7, 'ines'), (7, 'tom')
) as v (reading_id, handle)
join public.users as u on u.handle = v.handle
  and u.id::text like '00000000-0000-4000-8000-00000000000_'
join public.readings as r on r.id = v.reading_id
  and r.author_id::text like '00000000-0000-4000-8000-00000000000_'
on conflict do nothing;
