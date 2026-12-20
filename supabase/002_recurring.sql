-- HomeSpend: recurring expenses (daily milk, rent, newspaper, maid salary ...).
-- Run once in the same Supabase project, after schema.sql: SQL Editor > New query > paste > Run.
-- Safe to run again. Adds only hs_ objects; Tudo's tables are not touched.

-- A recurring expense is a bill template plus a schedule.
create table if not exists public.hs_recurring (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.hs_households (id) on delete cascade,
  title text not null check (length(title) between 1 and 80),
  shop text check (length(shop) <= 80),
  note text check (length(note) <= 500),
  lines jsonb not null check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 50),
  freq text not null check (freq in ('daily', 'weekly', 'monthly')),
  weekdays int[] not null default '{}' check (weekdays <@ array[0, 1, 2, 3, 4, 5, 6]),  -- 0 = Sunday
  monthday int check (monthday between 1 and 31),
  start_date date not null,
  end_date date check (end_date is null or end_date >= start_date),
  paused boolean not null default false,
  last_run date,  -- entries have been created up to and including this day
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists hs_recurring_household on public.hs_recurring (household_id);

-- One row per day an entry was created. A day stays here after its bill is deleted,
-- so deleting a day's entry (the milkman didn't come) is never undone by the next run.
create table if not exists public.hs_recurring_log (
  recurring_id uuid not null references public.hs_recurring (id) on delete cascade,
  occ_date date not null,
  household_id uuid not null references public.hs_households (id) on delete cascade,
  bill_id uuid references public.hs_bills (id) on delete set null,
  primary key (recurring_id, occ_date)
);

alter table public.hs_bills add column if not exists recurring_id uuid references public.hs_recurring (id) on delete set null;
alter table public.hs_bills drop constraint if exists hs_bills_source_check;
alter table public.hs_bills add constraint hs_bills_source_check check (source in ('manual', 'scan', 'recurring'));

alter table public.hs_recurring enable row level security;
alter table public.hs_recurring_log enable row level security;
do $$
declare t text;
begin
  foreach t in array array['hs_recurring', 'hs_recurring_log'] loop
    execute format('drop policy if exists "Household members" on public.%I', t);
    execute format('create policy "Household members" on public.%I for all to authenticated using ((select public.hs_is_member(household_id))) with check ((select public.hs_is_member(household_id)))', t);
    execute format('drop policy if exists "Two-step when enabled" on public.%I', t);
    execute format('create policy "Two-step when enabled" on public.%I as restrictive for all to authenticated using ((select public.hs_aal_ok())) with check ((select public.hs_aal_ok()))', t);
  end loop;
end $$;
grant select, insert, update, delete on public.hs_recurring, public.hs_recurring_log to authenticated;
revoke all on public.hs_recurring, public.hs_recurring_log from anon;
revoke truncate, trigger, references on public.hs_recurring, public.hs_recurring_log from authenticated;

create or replace function public.hs_rec_due(freq text, weekdays int[], monthday int, d date)
returns boolean language sql immutable set search_path = '' as $$
  select case freq
    when 'daily' then true
    when 'weekly' then extract(dow from d)::int = any (weekdays)
    when 'monthly' then extract(day from d)::int = least(coalesce(monthday, 1), extract(day from (date_trunc('month', d) + interval '1 month - 1 day'))::int)
    else false end;
$$;

-- Creates the entries that are due, up to and including upto (the caller's today).
-- Runs with the caller's rights, so row level security applies. Looks back at most 92 days.
create or replace function public.hs_run_recurring(hid uuid, upto date)
returns int language plpgsql security invoker set search_path = '' as $$
declare
  r public.hs_recurring;
  d date; stop date; bid uuid; n int := 0; ls jsonb;
begin
  if not public.hs_is_member(hid) then raise exception 'Not a member of this household'; end if;
  upto := least(upto, current_date + 1);
  for r in select * from public.hs_recurring where household_id = hid and not paused and start_date <= upto order by created_at loop
    d := greatest(r.start_date, coalesce(r.last_run + 1, r.start_date), upto - 92);
    stop := least(upto, coalesce(r.end_date, upto));
    -- drop categories that were deleted since the template was saved
    select coalesce(jsonb_agg(case when x ? 'category_id' and not exists (select 1 from public.hs_categories c where c.id::text = x ->> 'category_id' and c.household_id = hid)
                                   then x - 'category_id' else x end), '[]'::jsonb)
      into ls from jsonb_array_elements(r.lines) x;
    while d <= stop and n < 500 loop
      if public.hs_rec_due(r.freq, r.weekdays, r.monthday, d) then
        insert into public.hs_recurring_log (recurring_id, occ_date, household_id) values (r.id, d, hid) on conflict do nothing;
        if found then
          bid := public.hs_save_bill(jsonb_build_object('household_id', hid, 'bill_date', d, 'shop', r.shop, 'note', r.note, 'source', 'recurring', 'lines', ls));
          update public.hs_bills set recurring_id = r.id, created_by = coalesce(r.created_by, created_by) where id = bid;
          update public.hs_recurring_log set bill_id = bid where recurring_id = r.id and occ_date = d;
          n := n + 1;
        end if;
      end if;
      d := d + 1;
    end loop;
    if d - 1 > coalesce(r.last_run, r.start_date - 1) then
      update public.hs_recurring set last_run = d - 1 where id = r.id;
    end if;
  end loop;
  return n;
end $$;

revoke all on function public.hs_rec_due(text, int[], int, date), public.hs_run_recurring(uuid, date) from public, anon;
grant execute on function public.hs_rec_due(text, int[], int, date), public.hs_run_recurring(uuid, date) to authenticated;
