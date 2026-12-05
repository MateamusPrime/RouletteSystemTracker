-- Cloud sync for Roulette System Tracker.
--
-- One table holds every synced record (a session, a custom placement or money
-- system, a table profile) as JSON, one row per record per user. Row-level
-- security limits each signed-in user to their own rows, so the publishable
-- key the app ships with grants nothing on its own.

create table if not exists public.records (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('session', 'placement', 'money', 'table-profile')),
  id text not null check (char_length(id) between 1 and 200),
  data jsonb,
  -- Deletions are kept as tombstones so every device learns of them.
  deleted boolean not null default false,
  -- When the edit was made on the device (ms since the epoch); the later edit wins.
  client_updated_at bigint not null default 0,
  -- When the row last changed here; devices pull what changed since their last sync.
  updated_at timestamptz not null default clock_timestamp(),
  primary key (user_id, kind, id),
  constraint records_data_size check (data is null or pg_column_size(data) < 2000000)
);

create index if not exists records_user_updated_idx on public.records (user_id, updated_at);

alter table public.records enable row level security;

drop policy if exists "read own records" on public.records;
create policy "read own records" on public.records
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "add own records" on public.records;
create policy "add own records" on public.records
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "change own records" on public.records;
create policy "change own records" on public.records
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- No delete policy: the app deletes by writing a tombstone.

-- Keep the newer edit when an older one arrives late (say, from a device that
-- was offline), and stamp every change with the server's clock.
create or replace function public.records_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.client_updated_at < old.client_updated_at then
    return null;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

drop trigger if exists records_before_write on public.records;
create trigger records_before_write
  before insert or update on public.records
  for each row execute function public.records_before_write();

grant select, insert, update on public.records to authenticated;
revoke all on public.records from anon;
