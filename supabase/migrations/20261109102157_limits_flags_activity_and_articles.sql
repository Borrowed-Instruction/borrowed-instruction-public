-- Limits, flags, Activity and articles: what the screens need beside the library and the readings.
-- The last schema pull request before the takedowns one (docs/architecture.md, "Next: the full
-- schema"; product docs, kept outside this repo).
--
-- There are no moderators in v1 (decided 2026-11-09): every account is a curator, and Sahor and Justin
-- act as the operators. So flags and removal requests are saved for them to read in Supabase's
-- dashboard, and nobody acts on them in the app yet. Readings can't be flagged in v1 (decided
-- 2026-11-09): one nobody likes is never pinned. Every table here has row-level security, on and
-- forced, and grants only as listed in tests/db/allowlist.ts.


-- 1. Rate limits ----------------------------------------------------------------------------------
-- Kept in the database (decided 2026-11-09): one row per person, action and window, so deleting and
-- doing it again still counts, and the row's lock makes requests sent at the same moment count one by
-- one. Only private.spend_limit() writes it. Readable by no app
-- role. Old windows are cleared by the takedowns pull request's job.

create table public.rate_limits (
  user_id uuid not null references public.users (id),
  action text not null check (action in ('reading', 'like', 'label', 'flag', 'removal_request', 'duplicate_check', 'draw')),
  window_start timestamptz not null,
  n integer not null check (n > 0),
  primary key (user_id, action, window_start)
);

comment on table public.rate_limits is 'How much each person did in each window, for the limits in settings.';

alter table public.rate_limits enable row level security;
alter table public.rate_limits force row level security;

-- Counts one more of an action for the caller, and refuses past its limit with BI429; the detail says
-- when the window ends. A refused attempt doesn't count. Nothing is counted without a caller (the
-- owner, the seed). Not callable by any app role: triggers and functions call it.
create function private.spend_limit(action text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  allowed int;
  span interval;
  starts timestamptz;
  used int;
begin
  if me is null then
    return;
  end if;
  case action
    when 'reading' then allowed := (private.setting('readings_per_day'))::int; span := interval '1 day';
    when 'like' then allowed := (private.setting('likes_per_hour'))::int; span := interval '1 hour';
    when 'label' then allowed := (private.setting('labels_per_hour'))::int; span := interval '1 hour';
    when 'flag' then allowed := (private.setting('flags_per_day'))::int; span := interval '1 day';
    when 'removal_request' then allowed := (private.setting('removal_requests_per_day'))::int; span := interval '1 day';
    when 'duplicate_check' then allowed := (private.setting('duplicate_checks_per_hour'))::int; span := interval '1 hour';
    when 'draw' then allowed := (private.setting('draws_per_minute'))::int; span := interval '1 minute';
    else raise exception 'Unknown action.' using errcode = '22023';
  end case;
  starts := pg_catalog.date_bin(span, pg_catalog.now(), timestamptz '2000-01-01 00:00+00');

  insert into public.rate_limits as l (user_id, action, window_start, n)
  values (me, spend_limit.action, starts, 1)
  on conflict on constraint rate_limits_pkey do update set n = l.n + 1
  returning l.n into used;

  if used > coalesce(allowed, 0) then
    raise exception 'That''s enough for now.' using errcode = 'BI429',
      detail = pg_catalog.to_char((starts + span) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  end if;
end
$$;

-- For triggers: counts each row added toward the action named in the trigger.
create function private.count_toward_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.spend_limit(tg_argv[0]);
  return new;
end
$$;

revoke all on function private.spend_limit(text) from public, anon, authenticated, service_role;
revoke all on function private.count_toward_limit() from public, anon, authenticated, service_role;

create trigger bi_limit_readings
  before insert on public.readings
  for each row execute function private.count_toward_limit('reading');

create trigger bi_limit_likes
  before insert on public.reading_likes
  for each row execute function private.count_toward_limit('like');

create trigger bi_limit_labels
  before insert on public.image_labels
  for each row execute function private.count_toward_limit('label');


-- 2. Flags ----------------------------------------------------------------------------------------
-- A curator flags a picture or a label on a picture, with a reason as typed, as in the prototype.
-- Readings can't be flagged in v1 (decided 2026-11-09). Flags are records: they keep the thing's id as
-- a number, without a link, so they outlast it. One open flag per person per thing. People see only
-- their own; Sahor and Justin read the rest in the dashboard until there's a back office. A label its
-- author deletes while it's flagged is kept, hidden, until the flag is closed. Category, a reporter
-- with no account, readings and whole labels are for the report form before public launch, unused
-- for now.

create table public.reports (
  id bigint generated always as identity primary key,
  target_type text not null check (target_type in ('image', 'image_label', 'reading', 'label')),
  target_id bigint not null,
  reporter_id uuid default auth.uid() references public.users (id),
  reason text not null check (
    char_length(reason) between 1 and 1000 and reason !~ '^\s' and reason !~ '\s$'
    and reason !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f]'
  ),
  category text check (category in (
    'copyright', 'intimate_image', 'child_safety', 'privacy', 'defamation', 'other_illegal', 'other'
  )),
  status text not null default 'open' check (status in ('open', 'dismissed', 'actioned')),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  check ((status = 'open') = (closed_at is null))
);

create unique index reports_one_open_per_person on public.reports (reporter_id, target_type, target_id)
  where status = 'open';
create index reports_open_by_target on public.reports (target_type, target_id) where status = 'open';

comment on table public.reports is 'Flags, and later reports from the form. Each person sees only their own.';

alter table public.reports enable row level security;
alter table public.reports force row level security;

grant select (id, target_type, target_id, reason, status, created_at) on public.reports to authenticated;
grant insert (target_type, target_id, reason) on public.reports to authenticated;

create policy own_flags on public.reports
  for select to authenticated
  using (reporter_id = (select auth.uid()) and (select private.current_session_ok()));

create policy active_curators_flag_what_they_see on public.reports
  for insert to authenticated
  with check (
    reporter_id = (select auth.uid())
    and status = 'open' and category is null
    and (select private.is_active_curator())
    and (
      (target_type = 'image' and exists (
        select 1 from public.images as i
        where i.id = reports.target_id and i.status = 'live' and i.visibility = 'public'
      ))
      or (target_type = 'image_label' and exists (
        select 1 from public.image_labels as il
        join public.images as i on i.id = il.image_id
        where il.id = reports.target_id and il.status = 'live' and i.status = 'live' and i.visibility = 'public'
      ))
    )
  );

create trigger bi_limit_flags
  before insert on public.reports
  for each row execute function private.count_toward_limit('flag');



-- 3. Label removal requests -----------------------------------------------------------------------
-- "Why should this label come off?": a curator asks for someone else's label to come off a picture,
-- with a reason. One open request per person per label on a picture. People see only their own;
-- Sahor and Justin read the rest. Like flags, a request keeps the label's id as a number, without a
-- link, so it stays the same however the label ends, and can't show whether it was kept.

create table public.label_removal_requests (
  id bigint generated always as identity primary key,
  image_label_id bigint not null,
  requested_by uuid not null default auth.uid() references public.users (id),
  reason text not null check (
    char_length(reason) between 1 and 1000 and reason !~ '^\s' and reason !~ '\s$'
    and reason !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f]'
  ),
  status text not null default 'open' check (status in ('open', 'declined', 'done')),
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  check ((status = 'open') = (closed_at is null))
);

create unique index label_removal_requests_one_open_per_person on public.label_removal_requests (requested_by, image_label_id)
  where status = 'open';
create index label_removal_requests_by_label on public.label_removal_requests (image_label_id);

comment on table public.label_removal_requests is 'Requests for a label to come off a picture. Each person sees only their own.';

alter table public.label_removal_requests enable row level security;
alter table public.label_removal_requests force row level security;

grant select (id, image_label_id, reason, status, created_at) on public.label_removal_requests to authenticated;
grant insert (image_label_id, reason) on public.label_removal_requests to authenticated;

create policy own_removal_requests on public.label_removal_requests
  for select to authenticated
  using (requested_by = (select auth.uid()) and (select private.current_session_ok()));

create policy active_curators_ask_for_labels_to_come_off on public.label_removal_requests
  for insert to authenticated
  with check (
    requested_by = (select auth.uid())
    and status = 'open'
    and (select private.is_active_curator())
    and exists (
      select 1 from public.image_labels as il
      join public.images as i on i.id = il.image_id
      where il.id = label_removal_requests.image_label_id
        and il.status = 'live' and il.added_by <> (select auth.uid())
        and i.status = 'live' and i.visibility = 'public'
    )
  );

create trigger bi_limit_removal_requests
  before insert on public.label_removal_requests
  for each row execute function private.count_toward_limit('removal_request');


-- 4. Activity -------------------------------------------------------------------------------------
-- What changed: uploads, and labels added to pictures afterwards (a label given while uploading is
-- part of its upload), newest first, with who did each. A view, not a table: it reads only live rows
-- on live, public pictures, so it follows visibility by itself. Readings stay out of it in v1. It
-- runs as the person asking. Where a label was added is now readable, for this, and only an uploader
-- may say a label was given while uploading, on their own picture that's still processing.

grant select (context) on public.image_labels to anon, authenticated;

drop policy active_curators_add_labels_to_pictures on public.image_labels;

create policy active_curators_add_labels_to_pictures on public.image_labels
  for insert to authenticated
  with check (
    added_by = (select auth.uid())
    and status = 'live'
    and (select private.is_active_curator())
    and exists (
      select 1 from public.images as i
      where i.id = image_labels.image_id
        and ((i.status = 'live' and i.visibility = 'public' and image_labels.context <> 'upload')
             or (i.status = 'processing' and i.uploaded_by = (select auth.uid())))
    )
    and exists (select 1 from public.labels as l where l.id = image_labels.label_id and l.status = 'live')
  );

create view public.activity with (security_invoker = true) as
  select 'upload'::text as kind, i.id as image_id, null::bigint as image_label_id, null::bigint as label_id,
         i.uploaded_by as done_by, i.created_at as happened_at
  from public.images as i
  where i.status = 'live' and i.visibility = 'public'
  union all
  select 'label'::text, il.image_id, il.id, il.label_id, il.added_by, il.created_at
  from public.image_labels as il
  join public.images as i on i.id = il.image_id
  join public.labels as l on l.id = il.label_id
  where il.status = 'live' and il.context <> 'upload' and l.status = 'live'
    and i.status = 'live' and i.visibility = 'public';

grant select on public.activity to anon, authenticated;

-- Each person's "seen until" time, for the count on the menu.
create table public.activity_reads (
  user_id uuid primary key default auth.uid() references public.users (id),
  seen_until timestamptz not null
);

comment on table public.activity_reads is 'When each person last looked at Activity. Each sees only their own.';

alter table public.activity_reads enable row level security;
alter table public.activity_reads force row level security;

grant select (user_id, seen_until) on public.activity_reads to authenticated;
grant insert (seen_until) on public.activity_reads to authenticated;
grant update (seen_until) on public.activity_reads to authenticated;

create policy own_activity_read on public.activity_reads
  for select to authenticated
  using (user_id = (select auth.uid()) and (select private.current_session_ok()));

create policy active_curators_mark_activity_seen on public.activity_reads
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select private.is_active_curator()) and seen_until <= pg_catalog.now());

create policy active_curators_mark_activity_seen_again on public.activity_reads
  for update to authenticated
  using (user_id = (select auth.uid()) and (select private.is_active_curator()))
  with check (user_id = (select auth.uid()) and seen_until <= pg_catalog.now());


-- 5. Articles -------------------------------------------------------------------------------------
-- Published articles, for Home's article row, All articles and an article. The body is the design
-- system's blocks: paragraph and quote ({"kind": "p" or "quote", "text"}), a picture
-- ({"kind": "image", "image_id", "caption"}) and a pair ({"kind": "pair", "image_ids", "caption"}),
-- checked by private.article_body_ok().
-- A picture shows only while it's live and public; the API checks. Anyone reads published articles.
-- Nobody writes them in the app yet: Sahor and Justin add them in the dashboard until there's an
-- editor screen.

-- Whether an article's body is a list of the design system's blocks, each in its shape: text where
-- there's text, a picture id or nothing where there's a picture, two of them for a pair, and an
-- optional caption. Not callable by any app role.
create function private.article_body_ok(body jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_typeof(body) = 'array'
    and pg_catalog.octet_length(body::text) <= 200000
    and not exists (
      select 1
      from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(body) = 'array' then body else '[]' end) as b (block)
      where coalesce(pg_catalog.jsonb_typeof(b.block), 'missing') <> 'object'
        or coalesce(pg_catalog.jsonb_typeof(b.block -> 'kind'), 'missing') <> 'string'
        or not coalesce(
          (b.block ->> 'kind' in ('p', 'quote')
            and coalesce(pg_catalog.jsonb_typeof(b.block -> 'text'), 'missing') = 'string'
            and (b.block - 'kind' - 'text') = '{}'::jsonb)
          or (b.block ->> 'kind' = 'image'
            and coalesce(pg_catalog.jsonb_typeof(b.block -> 'image_id'), 'null') in ('number', 'null')
            and coalesce(pg_catalog.jsonb_typeof(b.block -> 'caption'), 'string') = 'string'
            and (b.block - 'kind' - 'image_id' - 'caption') = '{}'::jsonb)
          or (b.block ->> 'kind' = 'pair'
            and coalesce(pg_catalog.jsonb_typeof(b.block -> 'image_ids'), 'missing') = 'array'
            and case when pg_catalog.jsonb_typeof(b.block -> 'image_ids') = 'array'
                  then pg_catalog.jsonb_array_length(b.block -> 'image_ids') = 2
                    and not pg_catalog.jsonb_path_exists(b.block -> 'image_ids', 'strict $[*] ? (@.type() != "number" && @.type() != "null")')
                  else false end
            and coalesce(pg_catalog.jsonb_typeof(b.block -> 'caption'), 'string') = 'string'
            and (b.block - 'kind' - 'image_ids' - 'caption') = '{}'::jsonb),
          false
        )
    )
$$;

revoke all on function private.article_body_ok(jsonb) from public, anon, authenticated, service_role;

create table public.articles (
  id bigint generated always as identity primary key,
  title text not null check (char_length(title) between 1 and 200 and title !~ '[[:cntrl:]]'),
  subtitle text check (char_length(subtitle) between 1 and 300 and subtitle !~ '[[:cntrl:]]'),
  category text check (char_length(category) between 1 and 60 and category !~ '[[:cntrl:]]'),
  author_name text not null check (char_length(author_name) between 1 and 120 and author_name !~ '[[:cntrl:]]'),
  cover_image_id bigint references public.images (id) on delete set null,
  body jsonb not null default '[]' check (private.article_body_ok(body)),
  status text not null default 'draft' check (status in ('draft', 'published')),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'published') = (published_at is not null))
);

create index articles_newest on public.articles (published_at desc, id desc) where status = 'published';

comment on table public.articles is 'Articles. Anyone reads the published ones; nobody writes them in the app yet.';

alter table public.articles enable row level security;
alter table public.articles force row level security;

grant select (id, title, subtitle, category, author_name, cover_image_id, body, status, published_at)
  on public.articles to anon, authenticated;

create policy published_articles on public.articles
  for select to anon, authenticated
  using (status = 'published' and published_at <= pg_catalog.now());


-- 6. Earlier functions, extended ------------------------------------------------------------------
-- The duplicate check and the Reading Mode draw count toward their limits (and so write: the check
-- is no longer marked stable). A label its author deletes while it's flagged is kept, hidden, as on a
-- held picture, with the same answer. Their grants stay as they were.

create or replace function private.check_duplicate(file_phash bit(64), file_pdq bit(256), uploading bigint)
returns table (verdict text, image_id bigint)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  near constant int := coalesce((private.setting('duplicate_max_distance'))::int, 6);
  blocked_near constant jsonb := coalesce(private.setting('blocked_max_distance'), '{}'::jsonb);
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  perform private.spend_limit('duplicate_check');

  if file_pdq is not null and exists (
    select 1 from public.blocked_hashes as b
    where b.lifted_at is null
      and pg_catalog.bit_count(b.pdq # file_pdq) <= coalesce((blocked_near ->> b.reason)::int, 0)
  ) then
    return query select 'blocked'::text, null::bigint;
    return;
  end if;

  if file_phash is not null then
    return query
      select 'duplicate'::text, i.id
      from public.images as i
      join public.image_files as f on f.id = i.file_id
      where i.status = 'live' and i.visibility = 'public'
        and i.id is distinct from uploading
        and f.phash is not null
        and pg_catalog.bit_count(f.phash # file_phash) <= near
      order by pg_catalog.bit_count(f.phash # file_phash), i.id
      limit 1;
    if found then
      return;
    end if;
  end if;

  return query select 'none'::text, null::bigint;
end
$$;

create or replace function private.draw_reading_pair(field bigint[], keep bigint)
returns table (first_image bigint, second_image bigint, from_library boolean)
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  valid_for constant interval := pg_catalog.make_interval(
    mins => coalesce((private.setting('reading_draw_valid_minutes'))::int, 60)
  );
  wanted constant int := case when keep is null then 2 else 1 end;
  labels constant bigint[] := coalesce(field, '{}');
  recent bigint[];
  in_field bigint[];
  pool bigint[];
  picked bigint[];
  fell boolean := false;
  counts boolean := true;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  perform private.spend_limit('draw');
  if pg_catalog.cardinality(labels) > 10 then
    raise exception 'Too many labels.' using errcode = '22023';
  end if;
  if keep is not null and not exists (
    select 1
    from public.reading_mode_draws as d
    join public.images as i on i.id = keep
    where d.user_id = me and d.created_at > pg_catalog.now() - valid_for
      and keep in (d.image_a, d.image_b)
      and i.status = 'live' and i.visibility = 'public'
  ) then
    raise exception 'That picture wasn''t drawn for you.' using errcode = '22023';
  end if;

  select coalesce(array_agg(shown), '{}') into recent
  from (
    select d.image_a, d.image_b from public.reading_mode_draws as d
    where d.user_id = me order by d.id desc limit 10
  ) as last_draws
  cross join lateral unnest(array[last_draws.image_a, last_draws.image_b]) as shown;

  -- Only open fields: a label anyone just made, on pictures of their choosing, isn't one.
  select coalesce(array_agg(i.id), '{}') into in_field
  from public.images as i
  where i.status = 'live' and i.visibility = 'public' and i.id is distinct from keep
    and pg_catalog.cardinality(labels) > 0
    and (select bool_and(public.label_is_open(x)) from unnest(labels) as x)
    and (
      select count(distinct il.label_id)
      from public.image_labels as il
      join public.labels as l on l.id = il.label_id
      where il.image_id = i.id and il.status = 'live' and l.status = 'live' and il.label_id = any (labels)
    ) = pg_catalog.cardinality(labels);

  if pg_catalog.cardinality(in_field) >= wanted then
    pool := in_field;
    counts := pg_catalog.cardinality(in_field) >= coalesce((private.setting('pair_min_field_pictures'))::int, 10);
  else
    fell := pg_catalog.cardinality(labels) > 0;
    select coalesce(array_agg(i.id), '{}') into pool
    from public.images as i
    where i.status = 'live' and i.visibility = 'public' and i.id is distinct from keep;
  end if;

  -- Pictures not shown lately first, then the rest, at random within each.
  select array_agg(candidate) into picked
  from (
    select candidate from unnest(pool) as candidate
    order by candidate = any (recent), pg_catalog.random()
    limit wanted
  ) as chosen;
  if pg_catalog.cardinality(picked) is distinct from wanted then
    return;
  end if;

  insert into public.reading_mode_draws (user_id, image_a, image_b, label_ids, fell_back, counts_for_pairs)
  values (
    me,
    least(coalesce(keep, picked[2]), picked[1]),
    greatest(coalesce(keep, picked[2]), picked[1]),
    case when fell then '{}' else labels end,
    fell,
    counts
  );

  return query select coalesce(keep, picked[2]), picked[1], fell;
end
$$;

create or replace function private.delete_my_label(picture bigint, label bigint)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  me constant uuid := auth.uid();
  link bigint;
  held boolean;
begin
  if not private.is_active_curator() then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  select il.id, i.legal_hold or exists (
    select 1 from public.reports as f
    where f.target_type = 'image_label' and f.target_id = il.id and f.status = 'open'
  )
  into link, held
  from public.image_labels as il
  join public.images as i on i.id = il.image_id
  where il.image_id = picture and il.label_id = label and il.added_by = me and il.status = 'live'
    and ((i.status = 'live' and i.visibility = 'public') or (i.status = 'processing' and i.uploaded_by = me));

  if link is null then
    return false;
  end if;
  if held then
    update public.image_labels set status = 'removed' where id = link;
  else
    delete from public.image_labels where id = link;
  end if;
  return true;
end
$$;


-- 7. Settings -------------------------------------------------------------------------------------

insert into public.settings (key, value, is_public, applies_to_existing, description) values
  ('labels_per_hour', '120', false, false, 'How many labels one account may add to pictures in an hour.'),
  ('flags_per_day', '20', false, false, 'How many flags one account may raise in a day.'),
  ('removal_requests_per_day', '20', false, false, 'How many label removal requests one account may make in a day.'),
  ('duplicate_checks_per_hour', '60', false, false, 'How many duplicate checks one account may run in an hour.');
