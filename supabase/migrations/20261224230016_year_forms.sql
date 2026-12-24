-- The Year field takes dates written as Wikipedia writes them (Sahor, 2026-12-24): 1987, c. 1920,
-- 1920s, 1970–1975, before 1950, 19th century, 450 BC. src/shared/year.ts tidies what people type
-- into these forms, and here a new or changed year is checked again. Years saved before stay as they
-- are, and an operator's undo can put one back.

-- Whether a year is in one of those forms and isn't still to come.
create function private.year_is_written_properly(year text)
returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  before_christ constant text := '([1-9][0-9]{0,3}|[1-9][0-9]{1,2},[0-9]{3})';
  point constant text := '(c\. )?([1-9][0-9]{2,3}|AD [1-9][0-9]{0,3}|[1-9][0-9]{0,3} CE|' || before_christ || ' BCE?)';
  -- Ranges with the era written once: 500–400 BC, AD 14–37, 14–37 CE.
  both_before_christ constant text := '(c\. )?' || before_christ || '( – |–)(c\. )?' || before_christ || ' BCE?';
  short constant text := '[1-9][0-9]{0,3}';
  both_ad constant text := '(c\. )?AD ' || short || '( – |–)(c\. )?' || short;
  both_ce constant text := '(c\. )?' || short || '( – |–)(c\. )?' || short || ' CE';
  part constant text := '(early |mid-|late )?';
  this_year constant int := extract(year from pg_catalog.now() at time zone 'utc')::int;
  dated text;
begin
  if year is null or year !~ ('^(' || point || '(( – |–)' || point || ')?'
       || '|' || both_before_christ
       || '|' || both_ad
       || '|' || both_ce
       || '|(before|after) ' || point
       || '|' || part || '[1-9][0-9]{1,2}0s'
       || '|' || part || '[1-9][0-9]?(st|nd|rd|th) century( BCE?)?)$') then
    return false;
  end if;
  -- Nothing that hasn't happened yet. Years before Christ are left out of the count.
  if year ~ ('^' || both_before_christ || '$') then
    return true;
  end if;
  dated := pg_catalog.regexp_replace(year, before_christ || ' BCE?', '', 'g');
  if exists (
    select 1 from pg_catalog.regexp_matches(dated, '[0-9]{3,4}', 'g') as m (digits)
    where m.digits[1]::int > this_year
  ) then
    return false;
  end if;
  return coalesce(pg_catalog.substring(dated, '([0-9]+)(?:st|nd|rd|th) century$')::int <= (this_year + 99) / 100, true);
end
$$;

revoke all on function private.year_is_written_properly(text) from public, anon, authenticated, service_role;

-- An upload's details are written on its picture while it's still processing.
create function private.refuse_odd_upload_year()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not private.year_is_written_properly(new.year) then
    raise exception 'Give a year such as 1987, c. 1920, 1920s, 1970–1975 or 19th century.' using errcode = '23514';
  end if;
  return new;
end
$$;

revoke all on function private.refuse_odd_upload_year() from public, anon, authenticated, service_role;

create trigger bi_refuse_odd_year
before update of year on public.images
for each row
when (old.status = 'processing' and new.year is not null and new.year is distinct from old.year)
execute function private.refuse_odd_upload_year();

-- A person's change to a picture's details is recorded as it's made, in the same transaction, so
-- refusing the record undoes the change. An operator's undo, which may put back a year saved before
-- this rule, isn't checked.
create function private.refuse_odd_edited_year()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not private.year_is_written_properly(new.changes -> 'year' ->> 'to') then
    raise exception 'Give a year such as 1987, c. 1920, 1920s, 1970–1975 or 19th century.' using errcode = '23514';
  end if;
  return new;
end
$$;

revoke all on function private.refuse_odd_edited_year() from public, anon, authenticated, service_role;

create trigger bi_refuse_odd_year
before insert on public.image_edits
for each row
when (new.by_operator is null and new.changes -> 'year' ->> 'to' is not null)
execute function private.refuse_odd_edited_year();
