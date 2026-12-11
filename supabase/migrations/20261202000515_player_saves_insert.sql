create policy "players can insert their own save"
  on public.player_saves for insert
  to authenticated
  with check ((select auth.uid()) = player_id);

grant select, insert, update on public.player_saves to authenticated;
