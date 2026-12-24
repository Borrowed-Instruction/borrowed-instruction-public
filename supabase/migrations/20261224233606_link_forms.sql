-- A picture's source link is a web address: http or https, a host with a dot in it, no spaces, and
-- no name or password before the host (Sahor, 2026-12-24). src/shared/link.ts is the same rule, and
-- adds https:// when it's left off. Links saved before stay.

create function private.link_is_a_web_address(link text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(link ~* '^https?://[^/?#[:space:]@]+\.[^/?#[:space:]@]+([/?#][^[:space:]]*)?$', false)
$$;

revoke all on function private.link_is_a_web_address(text) from public, anon, authenticated, service_role;

-- An upload's details are written on its picture while it's still processing.
create function private.refuse_odd_upload_link()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not private.link_is_a_web_address(new.source_url) then
    raise exception 'Give a web address, such as https://example.com.' using errcode = '23514';
  end if;
  return new;
end
$$;

revoke all on function private.refuse_odd_upload_link() from public, anon, authenticated, service_role;

create trigger bi_refuse_odd_link
before update of source_url on public.images
for each row
when (old.status = 'processing' and new.source_url is not null and new.source_url is distinct from old.source_url)
execute function private.refuse_odd_upload_link();

-- A person's change is recorded as it's made, in the same transaction, so refusing the record undoes
-- the change. An operator's undo, which may put back a link saved before this rule, isn't checked.
create function private.refuse_odd_edited_link()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if not private.link_is_a_web_address(new.changes -> 'link' ->> 'to') then
    raise exception 'Give a web address, such as https://example.com.' using errcode = '23514';
  end if;
  return new;
end
$$;

revoke all on function private.refuse_odd_edited_link() from public, anon, authenticated, service_role;

create trigger bi_refuse_odd_link
before insert on public.image_edits
for each row
when (new.by_operator is null and new.changes -> 'link' ->> 'to' is not null)
execute function private.refuse_odd_edited_link();
