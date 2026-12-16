-- The read routes (pull request 17, planned 2026-11-25): what the public screens read, as anyone.
-- Nothing here is new data. It adds one view, so a single place decides which labels are listed.
--
-- No new index: on 4,000 made-up pictures with 4 labels each, a two-label search took under 3 ms,
-- and Postgres used the existing image_labels_by_label rather than a (label_id, image_id) index
-- (checked with EXPLAIN on 2026-11-26).

-- Labels in use: live labels that at least one visible picture carries, with whether each field is
-- open. A live label that only hidden, held or quarantined pictures carry isn't listed, so the
-- public lists can't show it exists (security review of pull request 7). Open means what
-- public.label_is_open() says: it reached its threshold once, it's live, and a visible picture
-- carries it. Runs as the person asking, so row-level security applies through it.
create view public.labels_in_use with (security_invoker = true) as
  select
    l.id, l.text, l.is_sentence, l.initials, l.image_count, l.contributor_count,
    (l.opened_at is not null) as is_open
  from public.labels as l
  where l.status = 'live'
    and exists (
      select 1
      from public.image_labels as il
      join public.images as i on i.id = il.image_id
      where il.label_id = l.id and il.status = 'live' and i.status = 'live' and i.visibility = 'public'
    );

grant select on public.labels_in_use to anon, authenticated;
