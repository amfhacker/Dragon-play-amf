create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  telegram_user_id bigint not null unique,
  username text,
  first_name text not null,
  last_name text,
  language_code text,
  role text not null default 'player' check (role in ('player', 'admin')),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.player_saves (
  player_id uuid primary key references public.profiles (id) on delete cascade,
  game_state jsonb not null default '{}'::jsonb,
  state_version integer not null default 1 check (state_version > 0),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.wallets (
  player_id uuid primary key references public.profiles (id) on delete cascade,
  amf_balance numeric(30, 6) not null default 0 check (amf_balance >= 0),
  updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists profiles_role_idx on public.profiles (role);
create index if not exists profiles_telegram_user_id_idx on public.profiles (telegram_user_id);

alter table public.profiles enable row level security;
alter table public.player_saves enable row level security;
alter table public.wallets enable row level security;

create policy "players can read their own profile"
  on public.profiles for select
  to authenticated
  using ((select auth.uid()) = id);

create policy "players can update their own display profile"
  on public.profiles for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id and telegram_user_id = (select telegram_user_id from public.profiles where id = (select auth.uid())));

create policy "players can read their own save"
  on public.player_saves for select
  to authenticated
  using ((select auth.uid()) = player_id);

create policy "players can update their own save"
  on public.player_saves for update
  to authenticated
  using ((select auth.uid()) = player_id)
  with check ((select auth.uid()) = player_id);

create policy "players can read their own wallet"
  on public.wallets for select
  to authenticated
  using ((select auth.uid()) = player_id);

-- Wallet inserts and balance changes are intentionally server-only in this phase.
comment on table public.wallets is 'AMF balance; client roles may read only, trusted server operations write.';
comment on table public.player_saves is 'Temporary persistence boundary for GameState migration; validate state server-side before writes.';
