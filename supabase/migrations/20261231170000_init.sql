-- The browser talks straight to this database, so every access rule lives here.
-- Clients can only add, read and delete their own items. Everything else goes
-- through the functions below, which check who is calling.

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,20}$')
);

-- Each connection has two rows, one per direction, so lookups stay simple.
create table public.connections (
  user_id uuid not null references public.profiles on delete cascade,
  friend_id uuid not null references public.profiles on delete cascade,
  primary key (user_id, friend_id),
  check (user_id <> friend_id)
);
create index on public.connections (friend_id);

create table public.invites (
  token_hash text primary key,
  user_id uuid not null references public.profiles on delete cascade,
  expires_at timestamptz not null default now() + interval '7 days'
);
create index on public.invites (user_id);

create table public.items (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid() references public.profiles on delete cascade,
  name text not null check (name = btrim(name) and char_length(name) between 1 and 120),
  note text check (char_length(note) <= 500),
  -- Restricting the protocol keeps javascript: links out of other people's pages.
  url text check (url ~* '^https?://' and char_length(url) <= 2000),
  created_at timestamptz not null default now()
);
create index on public.items (owner_id);

-- Kept apart from items, because the owner can read items but must never learn
-- that one was reserved.
create table public.reservations (
  item_id bigint primary key references public.items on delete cascade,
  user_id uuid not null references public.profiles on delete cascade
);
create index on public.reservations (user_id);

-- Close everything first: some projects grant new tables to the API by default.
alter table public.profiles enable row level security;
alter table public.connections enable row level security;
alter table public.invites enable row level security;
alter table public.items enable row level security;
alter table public.reservations enable row level security;
revoke all on public.profiles, public.connections, public.invites, public.items,
  public.reservations from anon, authenticated;

grant select, delete, insert (name, note, url) on public.items to authenticated;
create policy "People manage their own items" on public.items
  to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

-- Supabase Auth needs an email, so the app signs people up with
-- <username>@users.hoshi.invalid. The username comes from that address, which
-- Auth keeps unique. Any other address is refused.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.email is null or new.email not like '%@users.hoshi.invalid' then
    raise exception 'invalid_username';
  end if;
  insert into public.profiles (id, username)
  values (new.id, split_part(new.email, '@', 1));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.list_people()
returns table (username text, items bigint)
language sql stable security definer set search_path = ''
as $$
  select p.username, count(i.id)
  from public.connections c
  join public.profiles p on p.id = c.friend_id
  left join public.items i on i.owner_id = p.id
  where c.user_id = auth.uid()
  group by p.id
  order by p.username;
$$;

-- Status is null on your own list: owners never learn about reservations.
-- Visitors see "taken", without learning by whom. Strangers get the same error
-- as unknown names, so nobody can probe who has an account.
create function public.get_list(p_username text)
returns table (id bigint, name text, note text, url text, status text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_owner uuid;
begin
  select p.id into v_owner from public.profiles p
  where p.username = p_username and (p.id = auth.uid() or exists (
    select from public.connections c
    where c.user_id = auth.uid() and c.friend_id = p.id));
  if v_owner is null then
    raise exception 'person_not_found';
  end if;

  return query
    select i.id, i.name, i.note, i.url,
      case
        when v_owner = auth.uid() then null
        when r.user_id is null then 'free'
        when r.user_id = auth.uid() then 'mine'
        else 'taken'
      end
    from public.items i
    left join public.reservations r on r.item_id = i.id
    where i.owner_id = v_owner
    order by i.id desc;
end;
$$;

-- The primary key on item_id lets only one of two simultaneous calls win.
create function public.reserve_item(p_item bigint) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.reservations (item_id, user_id)
  select i.id, auth.uid()
  from public.items i
  join public.connections c on c.friend_id = i.owner_id and c.user_id = auth.uid()
  where i.id = p_item
  on conflict do nothing;
  if not found then
    raise exception 'item_unavailable';
  end if;
end;
$$;

create function public.release_item(p_item bigint) returns void
language sql security definer set search_path = ''
as $$
  delete from public.reservations where item_id = p_item and user_id = auth.uid();
$$;

-- An invite works for anyone who has the link until it expires. Only the
-- token's hash is stored.
create function public.create_invite() returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  insert into public.invites (token_hash, user_id)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), auth.uid());
  return v_token;
end;
$$;

-- Returns who sent the invite.
create function public.get_invite(p_token text) returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_inviter public.profiles;
begin
  select p.* into v_inviter
  from public.invites i join public.profiles p on p.id = i.user_id
  where i.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
    and i.expires_at > now();
  if v_inviter.id is null then
    raise exception 'invite_not_found';
  end if;
  if v_inviter.id = auth.uid() then
    raise exception 'own_invite';
  end if;
  return v_inviter.username;
end;
$$;

create function public.accept_invite(p_token text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_username text := public.get_invite(p_token);
begin
  insert into public.connections (user_id, friend_id)
  select pair.a, pair.b
  from public.profiles p
  cross join lateral (values (auth.uid(), p.id), (p.id, auth.uid())) as pair (a, b)
  where p.username = v_username
  on conflict do nothing;
  return v_username;
end;
$$;

-- Also releases the reservations between the two, so no item stays blocked.
create function public.remove_person(p_username text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_friend uuid;
begin
  select p.id into v_friend
  from public.profiles p
  join public.connections c on c.friend_id = p.id and c.user_id = auth.uid()
  where p.username = p_username;
  if v_friend is null then
    raise exception 'person_not_found';
  end if;

  delete from public.connections
  where (user_id, friend_id) in ((auth.uid(), v_friend), (v_friend, auth.uid()));
  delete from public.reservations r using public.items i
  where i.id = r.item_id
    and (i.owner_id, r.user_id) in ((auth.uid(), v_friend), (v_friend, auth.uid()));
end;
$$;

-- Postgres lets everyone call new functions, so close them and open one by one.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function
  public.list_people(),
  public.get_list(text),
  public.reserve_item(bigint),
  public.release_item(bigint),
  public.create_invite(),
  public.get_invite(text),
  public.accept_invite(text),
  public.remove_person(text)
to authenticated;
