-- Putthink app economy v4 (same project; preserve site tables).
-- Preserves: data_room_requests, contact_messages, press_kit_downloads, field_tests, traction_metrics
-- Drops: showcase / HOF stack
-- Rebuilds: profiles + invite/grant/guidance economy

begin;

-- ---------------------------------------------------------------------------
-- 1) Drop showcase / HOF (app feature removed)
-- ---------------------------------------------------------------------------
drop function if exists public.induct_hof_month() cascade;
drop table if exists public.hall_of_fame cascade;
drop table if exists public.showcase_likes cascade;
drop table if exists public.putt_showcase cascade;

-- Storage bucket objects + bucket (ignore if missing)
do $$
begin
  delete from storage.objects where bucket_id = 'putt-showcase';
  delete from storage.buckets where id = 'putt-showcase';
exception when others then
  raise notice 'storage putt-showcase cleanup skipped: %', sqlerrm;
end $$;

-- ---------------------------------------------------------------------------
-- 2) Drop old invite/credit helpers that conflict
-- ---------------------------------------------------------------------------
drop table if exists public.invite_rewards cascade;
drop table if exists public.credit_ledger cascade;
drop table if exists public.invite_codes cascade;

-- profiles will be rebuilt; site auth users keep auth.users rows
drop table if exists public.profiles cascade;

-- ---------------------------------------------------------------------------
-- 3) Config
-- ---------------------------------------------------------------------------
create table if not exists public.app_config (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

insert into public.app_config (key, value) values
  ('base_free_runs', '9'::jsonb),
  ('invitee_bonus_runs', '0'::jsonb),
  ('inviter_bonus_runs', '9'::jsonb),
  ('grant_size', '3'::jsonb),
  ('grant_ttl_days', '7'::jsonb),
  ('invite_cap', 'null'::jsonb),
  ('invite_code_attempts_max', '8'::jsonb),
  ('invite_code_lock_minutes', '30'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- 4) Core tables
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  apple_user_id text,
  base_remaining int not null default 0 check (base_remaining >= 0),
  bonus_remaining int not null default 0 check (bonus_remaining >= 0),
  referred_by uuid references public.profiles (id) on delete set null,
  invite_code_locked boolean not null default false,
  first_guidance_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index profiles_apple_user_id_idx on public.profiles (apple_user_id)
  where apple_user_id is not null;

create table public.invite_codes (
  code text primary key,
  user_id uuid not null unique references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint invite_codes_code_format check (code ~ '^[2-9A-HJ-NP-Z]{8}$')
);

create table public.invite_edges (
  invitee_id uuid primary key references public.profiles (id) on delete cascade,
  inviter_id uuid not null references public.profiles (id) on delete cascade,
  registered_at timestamptz not null default now(),
  constraint invite_edges_no_self check (invitee_id <> inviter_id)
);

create table public.invite_rewards (
  id uuid primary key default gen_random_uuid(),
  inviter_id uuid not null references public.profiles (id) on delete cascade,
  invitee_id uuid not null references public.profiles (id) on delete cascade,
  amount int not null check (amount > 0),
  anomaly_flag boolean not null default false,
  granted_at timestamptz not null default now(),
  unique (inviter_id, invitee_id)
);

create table public.grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  device_id text not null,
  granted int not null check (granted > 0),
  settled int not null default 0 check (settled >= 0),
  deducted_base int not null default 0 check (deducted_base >= 0),
  deducted_bonus int not null default 0 check (deducted_bonus >= 0),
  expires_at timestamptz not null,
  returned_at timestamptz,
  created_at timestamptz not null default now(),
  constraint grants_settled_le_granted check (settled <= granted),
  constraint grants_deduct_sum check (deducted_base + deducted_bonus = granted)
);

create index grants_user_active_idx on public.grants (user_id)
  where returned_at is null;

create table public.guidance_events (
  session_id text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  consumed boolean not null default false,
  counted_as_first boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.account_tombstones (
  apple_hash text primary key,
  base_remaining_at_delete int not null check (base_remaining_at_delete >= 0),
  consumed_base_lifetime int not null default 0,
  deleted_at timestamptz not null default now()
);

create table public.idempotency_keys (
  key text primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  response_json jsonb not null,
  created_at timestamptz not null default now()
);

create table public.invite_attempt_limits (
  bucket text primary key,
  failures int not null default 0,
  locked_until timestamptz
);

-- ---------------------------------------------------------------------------
-- 5) RLS — default deny; users read own; writes via Edge (service role)
-- ---------------------------------------------------------------------------
alter table public.app_config enable row level security;
alter table public.profiles enable row level security;
alter table public.invite_codes enable row level security;
alter table public.invite_edges enable row level security;
alter table public.invite_rewards enable row level security;
alter table public.grants enable row level security;
alter table public.guidance_events enable row level security;
alter table public.account_tombstones enable row level security;
alter table public.idempotency_keys enable row level security;
alter table public.invite_attempt_limits enable row level security;

create policy profiles_select_own on public.profiles
  for select to authenticated using ((select auth.uid()) = id);

create policy invite_codes_select_own on public.invite_codes
  for select to authenticated using ((select auth.uid()) = user_id);

create policy invite_edges_select_own on public.invite_edges
  for select to authenticated
  using ((select auth.uid()) = invitee_id or (select auth.uid()) = inviter_id);

create policy invite_rewards_select_own on public.invite_rewards
  for select to authenticated
  using ((select auth.uid()) = inviter_id or (select auth.uid()) = invitee_id);

create policy grants_select_own on public.grants
  for select to authenticated using ((select auth.uid()) = user_id);

create policy guidance_events_select_own on public.guidance_events
  for select to authenticated using ((select auth.uid()) = user_id);

-- no client policies on tombstones / idempotency / attempt limits / app_config

commit;
