-- Placeholder data for the local Supabase (loaded on every `supabase db reset`) and for staging
-- (pushed with --include-seed; supabase/README.md). Never for production. Built from the front end's
-- placeholder data (src/web/placeholder/library.ts).
--
-- Like a migration, a seed file is never changed once it's on staging: Supabase's tool runs each
-- seed file only the first time it sees it. New placeholder data goes in a new file, listed in
-- config.toml. Each file is safe to run twice: nothing already there is added again, and it touches
-- only the placeholder people's rows.
--
-- The four placeholder articles.

-- The four placeholder articles, as in the front end: layout placeholders only, with field names for
-- text and grey plates for pictures (a picture block with no picture).
insert into public.articles (id, title, subtitle, category, author_name, body, status, published_at)
overriding system value
select v.id, 'Title', 'Subtitle', 'Category', 'Author',
  '[{"kind": "p", "text": "Paragraph"},
    {"kind": "image", "image_id": null, "caption": "Caption"},
    {"kind": "p", "text": "Paragraph"},
    {"kind": "quote", "text": "Pull quote"},
    {"kind": "p", "text": "Paragraph"},
    {"kind": "pair", "image_ids": [null, null], "caption": "Caption"},
    {"kind": "p", "text": "Paragraph"}]'::jsonb,
  'published', v.published_at
from (values
  (1, '2026-10-01 12:00+00'::timestamptz),
  (2, '2026-10-08 12:00+00'),
  (3, '2026-10-15 12:00+00'),
  (4, '2026-10-22 12:00+00')
) as v (id, published_at)
on conflict (id) do nothing;

select pg_catalog.setval(
  pg_catalog.pg_get_serial_sequence('public.articles', 'id'),
  greatest((select max(id) from public.articles), 1)
);
