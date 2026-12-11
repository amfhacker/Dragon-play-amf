-- Split non-core player state into independently versioned relational sections.
create table if not exists public.player_state_sections (
  player_id uuid not null references public.profiles(id) on delete cascade,
  section_key text not null check (section_key in ('profile','eggs','content','market','alliance','competition','stats','settings')),
  state_version integer not null default 1 check (state_version > 0),
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default timezone('utc', now()),
  primary key (player_id, section_key)
);

alter table public.player_state_sections enable row level security;
create policy player_state_sections_owner on public.player_state_sections for all to authenticated
  using ((select auth.uid()) = player_id)
  with check ((select auth.uid()) = player_id);
grant select, insert, update, delete on public.player_state_sections to authenticated;

-- The application no longer reads or writes the legacy monolithic snapshot.
alter table public.player_saves drop column if exists game_state;
