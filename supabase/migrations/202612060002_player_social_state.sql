create table if not exists public.player_social_state (
  player_id uuid primary key references public.profiles(id) on delete cascade,
  auctions jsonb not null default '[]'::jsonb,
  auction_markets jsonb not null default '[]'::jsonb,
  alliance_directory jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default timezone('utc', now())
);

alter table public.player_social_state enable row level security;

drop policy if exists player_social_state_owner on public.player_social_state;
create policy player_social_state_owner on public.player_social_state
  for all to authenticated
  using ((select auth.uid()) = player_id)
  with check ((select auth.uid()) = player_id);

grant select, insert, update, delete on public.player_social_state to authenticated;
