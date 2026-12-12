-- HomeSpend database setup. Run once in the Tudo Supabase project: SQL Editor > New query > paste > Run.
--
-- Isolation from Tudo:
--   * Every object here is new and starts with hs_ (tables, functions) or "hs:" (storage policies).
--   * Nothing here reads, changes, or adds triggers to Tudo's tables (tudo_state, tudo_log, tudo_history)
--     or Tudo's functions. Running this file again is safe; it only creates or replaces hs_ objects.
--   * Bill photos go to their own private storage bucket (hs-bills). Tudo does not use storage.
--   * Accounts (auth.users) are shared: the same email and password sign in to both apps.
--
-- Access model: a household has members. Members can read and write everything in their household and nothing else.

create table if not exists public.hs_households (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 60),
  invite_code text not null unique,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.hs_members (
  household_id uuid not null references public.hs_households (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  display_name text check (length(display_name) <= 60),
  joined_at timestamptz not null default now(),
  primary key (household_id, user_id)
);
create index if not exists hs_members_user on public.hs_members (user_id);

create table if not exists public.hs_categories (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.hs_households (id) on delete cascade,
  name text not null check (length(name) between 1 and 40),
  icon text check (length(icon) <= 8),
  color text check (color ~ '^#[0-9A-Fa-f]{6}$'),
  budget numeric(12, 2) check (budget >= 0),
  sort int not null default 0,
  archived boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists hs_categories_name on public.hs_categories (household_id, lower(name));

create table if not exists public.hs_shops (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.hs_households (id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  created_at timestamptz not null default now()
);
create unique index if not exists hs_shops_name on public.hs_shops (household_id, lower(name));

-- One row per product, so the same item bought at different shops can be compared.
-- aliases holds other spellings seen on bills (stored in lower case), used to match future bills.
create table if not exists public.hs_items (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.hs_households (id) on delete cascade,
  name text not null check (length(name) between 1 and 120),
  base_unit text check (base_unit in ('kg', 'l', 'pc')),
  aliases text[] not null default '{}',
  created_at timestamptz not null default now()
);
create unique index if not exists hs_items_name on public.hs_items (household_id, lower(name));

create table if not exists public.hs_bills (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.hs_households (id) on delete cascade,
  shop_id uuid references public.hs_shops (id) on delete set null,
  bill_date date not null,
  total numeric(12, 2) not null default 0,
  note text check (length(note) <= 500),
  photo_path text check (length(photo_path) <= 200),
  source text not null default 'manual' check (source in ('manual', 'scan')),
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists hs_bills_date on public.hs_bills (household_id, bill_date desc);

-- Each line carries its own category, because one bill often mixes groceries, cleaning supplies and baby items.
create table if not exists public.hs_lines (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.hs_bills (id) on delete cascade,
  household_id uuid not null references public.hs_households (id) on delete cascade,
  item_id uuid references public.hs_items (id) on delete set null,
  name text not null check (length(name) between 1 and 160),
  category_id uuid references public.hs_categories (id) on delete set null,
  qty numeric(10, 3) not null default 1 check (qty > 0),
  pack_size numeric(12, 3) check (pack_size > 0),
  pack_unit text check (pack_unit in ('g', 'kg', 'ml', 'l', 'pc')),
  amount numeric(12, 2) not null check (amount between -10000000 and 10000000),
  sort int not null default 0
);
create index if not exists hs_lines_bill on public.hs_lines (bill_id);
create index if not exists hs_lines_household on public.hs_lines (household_id);
create index if not exists hs_lines_item on public.hs_lines (item_id);

-- ---------- helpers ----------
create or replace function public.hs_is_member(hid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hs_members m where m.household_id = hid and m.user_id = auth.uid());
$$;

create or replace function public.hs_is_owner(hid uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hs_members m where m.household_id = hid and m.user_id = auth.uid() and m.role = 'owner');
$$;

-- Same rule as Tudo: if two-step sign-in is on for the account, data opens only after the code was entered.
create or replace function public.hs_aal_ok()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      or not exists (select 1 from auth.mfa_factors where user_id = auth.uid() and status = 'verified');
$$;

-- Storage folder names are text: <household id>/<bill id>.jpg
create or replace function public.hs_is_member_folder(folder text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hs_members m where m.household_id::text = folder and m.user_id = auth.uid());
$$;

revoke all on function public.hs_is_member(uuid), public.hs_is_owner(uuid), public.hs_aal_ok(), public.hs_is_member_folder(text) from public, anon;
grant execute on function public.hs_is_member(uuid), public.hs_is_owner(uuid), public.hs_aal_ok(), public.hs_is_member_folder(text) to authenticated;

-- ---------- row level security ----------
alter table public.hs_households enable row level security;
alter table public.hs_members enable row level security;
alter table public.hs_categories enable row level security;
alter table public.hs_shops enable row level security;
alter table public.hs_items enable row level security;
alter table public.hs_bills enable row level security;
alter table public.hs_lines enable row level security;

drop policy if exists "Members read" on public.hs_households;
create policy "Members read" on public.hs_households for select to authenticated using ((select public.hs_is_member(id)));
drop policy if exists "Owner renames" on public.hs_households;
create policy "Owner renames" on public.hs_households for update to authenticated
  using ((select public.hs_is_owner(id))) with check ((select public.hs_is_owner(id)));

drop policy if exists "Members read" on public.hs_members;
create policy "Members read" on public.hs_members for select to authenticated using ((select public.hs_is_member(household_id)));
drop policy if exists "Leave or remove" on public.hs_members;
create policy "Leave or remove" on public.hs_members for delete to authenticated
  using (user_id = (select auth.uid()) or (select public.hs_is_owner(household_id)));
drop policy if exists "Own name" on public.hs_members;
create policy "Own name" on public.hs_members for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

do $$
declare t text;
begin
  foreach t in array array['hs_categories', 'hs_shops', 'hs_items', 'hs_bills'] loop
    execute format('drop policy if exists "Household members" on public.%I', t);
    execute format('create policy "Household members" on public.%I for all to authenticated using ((select public.hs_is_member(household_id))) with check ((select public.hs_is_member(household_id)))', t);
  end loop;
  foreach t in array array['hs_households', 'hs_members', 'hs_categories', 'hs_shops', 'hs_items', 'hs_bills', 'hs_lines'] loop
    execute format('drop policy if exists "Two-step when enabled" on public.%I', t);
    execute format('create policy "Two-step when enabled" on public.%I as restrictive for all to authenticated using ((select public.hs_aal_ok())) with check ((select public.hs_aal_ok()))', t);
  end loop;
end $$;

-- A line must belong to a bill of the same household.
drop policy if exists "Household members" on public.hs_lines;
create policy "Household members" on public.hs_lines for all to authenticated
  using ((select public.hs_is_member(household_id)))
  with check ((select public.hs_is_member(household_id))
    and exists (select 1 from public.hs_bills b where b.id = bill_id and b.household_id = hs_lines.household_id));

grant usage on schema public to authenticated;
grant select, update on public.hs_households to authenticated;
grant select, update (display_name), delete on public.hs_members to authenticated;
grant select, insert, update, delete on public.hs_categories, public.hs_shops, public.hs_items, public.hs_bills, public.hs_lines to authenticated;
revoke all on public.hs_households, public.hs_members, public.hs_categories, public.hs_shops, public.hs_items, public.hs_bills, public.hs_lines from anon;
revoke truncate, trigger, references on public.hs_households, public.hs_members, public.hs_categories, public.hs_shops, public.hs_items, public.hs_bills, public.hs_lines from authenticated;

-- ---------- households ----------
create or replace function public.hs_new_code()
returns text language sql volatile set search_path = '' as $$
  select upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10));
$$;
revoke all on function public.hs_new_code() from public, anon, authenticated;

create or replace function public.hs_create_household(hname text, me text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if not public.hs_aal_ok() then raise exception 'Enter your authenticator code first'; end if;
  if exists (select 1 from public.hs_members where user_id = auth.uid()) then
    raise exception 'You are already in a household';
  end if;
  insert into public.hs_households (name, invite_code, created_by)
    values (left(coalesce(nullif(trim(hname), ''), 'Home'), 60), public.hs_new_code(), auth.uid()) returning id into hid;
  insert into public.hs_members (household_id, user_id, role, display_name) values (hid, auth.uid(), 'owner', left(nullif(trim(me), ''), 60));
  insert into public.hs_categories (household_id, name, icon, color, sort) values
    (hid, 'Groceries', '🛒', '#2740CB', 1),
    (hid, 'Vegetables & Fruits', '🥦', '#018102', 2),
    (hid, 'Milk & Dairy', '🥛', '#13A8B1', 3),
    (hid, 'Baby care', '🍼', '#C80B92', 4),
    (hid, 'Household & Cleaning', '🧽', '#843CF3', 5),
    (hid, 'Utilities', '💡', '#D8B220', 6),
    (hid, 'Rent', '🏠', '#D75054', 7),
    (hid, 'Food delivery', '🍱', '#FBA21B', 8),
    (hid, 'Medical', '💊', '#5AAE48', 9),
    (hid, 'Others', '📦', '#6B7280', 10);
  return hid;
end $$;

create or replace function public.hs_join_household(code text, me text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if not public.hs_aal_ok() then raise exception 'Enter your authenticator code first'; end if;
  if exists (select 1 from public.hs_members where user_id = auth.uid()) then
    raise exception 'You are already in a household';
  end if;
  select id into hid from public.hs_households where invite_code = upper(trim(code));
  if hid is null then raise exception 'That invite code is not valid'; end if;
  if (select count(*) from public.hs_members where household_id = hid) >= 8 then raise exception 'This household is full'; end if;
  insert into public.hs_members (household_id, user_id, role, display_name) values (hid, auth.uid(), 'member', left(nullif(trim(me), ''), 60));
  return hid;
end $$;

create or replace function public.hs_rotate_code(hid uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare c text := public.hs_new_code();
begin
  if not public.hs_is_owner(hid) or not public.hs_aal_ok() then raise exception 'Only the household owner can do this'; end if;
  update public.hs_households set invite_code = c where id = hid;
  return c;
end $$;

-- Owners only see the invite code through this function (members read the household row, which includes it;
-- that is fine inside a household).
revoke all on function public.hs_create_household(text, text), public.hs_join_household(text, text), public.hs_rotate_code(uuid) from public, anon;
grant execute on function public.hs_create_household(text, text), public.hs_join_household(text, text), public.hs_rotate_code(uuid) to authenticated;

-- ---------- save a bill in one step ----------
-- Runs with the caller's rights, so row level security applies to every statement.
-- p: { id?, household_id, bill_date, shop?, note?, photo_path?, source?, lines: [{ name, alias?, category_id?, qty?, pack_size?, pack_unit?, amount }] }
create or replace function public.hs_save_bill(p jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  hid uuid := (p ->> 'household_id')::uuid;
  bid uuid := coalesce(nullif(p ->> 'id', '')::uuid, gen_random_uuid());
  sid uuid; iid uuid; ln jsonb; i int := 0; tot numeric := 0; nm text; al text; pu text;
begin
  if not public.hs_is_member(hid) then raise exception 'Not a member of this household'; end if;
  if jsonb_array_length(coalesce(p -> 'lines', '[]'::jsonb)) = 0 then raise exception 'Add at least one item'; end if;
  if jsonb_array_length(p -> 'lines') > 300 then raise exception 'Too many lines on one bill'; end if;
  if exists (select 1 from public.hs_bills where id = bid and household_id <> hid) then raise exception 'Bill not found'; end if;

  if coalesce(trim(p ->> 'shop'), '') <> '' then
    select id into sid from public.hs_shops where household_id = hid and lower(name) = lower(trim(p ->> 'shop'));
    if sid is null then
      insert into public.hs_shops (household_id, name) values (hid, left(trim(p ->> 'shop'), 80)) returning id into sid;
    end if;
  end if;

  insert into public.hs_bills (id, household_id, shop_id, bill_date, note, photo_path, source, created_by)
  values (bid, hid, sid, (p ->> 'bill_date')::date, nullif(trim(p ->> 'note'), ''), nullif(p ->> 'photo_path', ''),
          coalesce(nullif(p ->> 'source', ''), 'manual'), auth.uid())
  on conflict (id) do update set shop_id = excluded.shop_id, bill_date = excluded.bill_date, note = excluded.note,
    photo_path = coalesce(excluded.photo_path, public.hs_bills.photo_path), updated_at = now();

  delete from public.hs_lines where bill_id = bid;

  for ln in select * from jsonb_array_elements(p -> 'lines') loop
    nm := left(coalesce(nullif(trim(ln ->> 'name'), ''), 'Item'), 160);
    al := lower(trim(coalesce(ln ->> 'alias', '')));
    pu := nullif(ln ->> 'pack_unit', '');
    select id into iid from public.hs_items
      where household_id = hid and (lower(name) = lower(nm) or lower(nm) = any (aliases)) limit 1;
    if iid is null then
      insert into public.hs_items (household_id, name, base_unit)
      values (hid, left(nm, 120), case pu when 'g' then 'kg' when 'kg' then 'kg' when 'ml' then 'l' when 'l' then 'l' when 'pc' then 'pc' end)
      returning id into iid;
    end if;
    if al <> '' and al <> lower(nm) then
      update public.hs_items set aliases = array (select distinct x from unnest(aliases || al) x where x <> '')
        where id = iid and not (al = any (aliases));
    end if;
    insert into public.hs_lines (bill_id, household_id, item_id, name, category_id, qty, pack_size, pack_unit, amount, sort)
    values (bid, hid, iid, nm, nullif(ln ->> 'category_id', '')::uuid,
            coalesce(nullif(ln ->> 'qty', '')::numeric, 1), nullif(ln ->> 'pack_size', '')::numeric, pu,
            round((ln ->> 'amount')::numeric, 2), i);
    tot := tot + round((ln ->> 'amount')::numeric, 2);
    i := i + 1;
  end loop;

  update public.hs_bills set total = tot where id = bid;
  return bid;
end $$;

-- Merge two items (the same product spelled differently). Lines of src move to dst; src's names become aliases of dst.
create or replace function public.hs_merge_items(src uuid, dst uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare s public.hs_items; d public.hs_items;
begin
  select * into s from public.hs_items where id = src;
  select * into d from public.hs_items where id = dst;
  if s.id is null or d.id is null or s.household_id <> d.household_id or src = dst then raise exception 'Items not found'; end if;
  update public.hs_lines set item_id = dst where item_id = src;
  update public.hs_items set aliases = array (select distinct x from unnest(d.aliases || s.aliases || lower(s.name)) x where x <> '' and x <> lower(d.name))
    where id = dst;
  delete from public.hs_items where id = src;
end $$;

revoke all on function public.hs_save_bill(jsonb), public.hs_merge_items(uuid, uuid) from public, anon;
grant execute on function public.hs_save_bill(jsonb), public.hs_merge_items(uuid, uuid) to authenticated;

-- ---------- bill photos ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('hs-bills', 'hs-bills', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;

drop policy if exists "hs: members read bill photos" on storage.objects;
create policy "hs: members read bill photos" on storage.objects for select to authenticated
  using (bucket_id = 'hs-bills' and (select public.hs_is_member_folder((storage.foldername(name))[1])) and (select public.hs_aal_ok()));
drop policy if exists "hs: members add bill photos" on storage.objects;
create policy "hs: members add bill photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'hs-bills' and (select public.hs_is_member_folder((storage.foldername(name))[1])) and (select public.hs_aal_ok()));
drop policy if exists "hs: members replace bill photos" on storage.objects;
create policy "hs: members replace bill photos" on storage.objects for update to authenticated
  using (bucket_id = 'hs-bills' and (select public.hs_is_member_folder((storage.foldername(name))[1])) and (select public.hs_aal_ok()));
drop policy if exists "hs: members delete bill photos" on storage.objects;
create policy "hs: members delete bill photos" on storage.objects for delete to authenticated
  using (bucket_id = 'hs-bills' and (select public.hs_is_member_folder((storage.foldername(name))[1])) and (select public.hs_aal_ok()));
