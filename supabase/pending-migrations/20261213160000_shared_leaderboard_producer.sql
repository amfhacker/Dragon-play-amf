-- Server-authoritative leaderboard score ledger and snapshot producer.
-- This migration is additive. It deliberately does not derive official scores
-- from client-submitted GameState/player_state_sections.

create table if not exists public.leaderboard_score_events (
  id bigint generated always as identity primary key,
  operation_id text not null,
  player_id uuid not null references public.profiles(id) on delete cascade,
  season_key text not null,
  metric text not null check (
    metric in ('power_rating', 'league_points', 'amf', 'tournament_score', 'total_feeds')
  ),
  delta numeric not null check (abs(delta) <= 1000000000),
  created_at timestamptz not null default timezone('utc', now()),
  constraint leaderboard_score_events_operation_metric_key unique (operation_id, metric),
  constraint leaderboard_score_events_operation_id_check check (length(operation_id) between 1 and 200),
  constraint leaderboard_score_events_season_key_check check (season_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,47}$'),
  constraint leaderboard_score_events_total_feeds_integer_check check (
    metric <> 'total_feeds' or delta = trunc(delta)
  )
);

create index if not exists leaderboard_score_events_player_season_metric_idx
  on public.leaderboard_score_events(player_id, season_key, metric);
create index if not exists leaderboard_score_events_season_metric_player_idx
  on public.leaderboard_score_events(season_key, metric, player_id);

alter table public.leaderboard_score_events enable row level security;
revoke all on public.leaderboard_score_events from public, anon, authenticated, service_role;

-- The only supported write interface is service-to-service. Callers must first
-- verify a signed player session and calculate the score delta on the server.
create or replace function public.record_leaderboard_score_event(
  p_operation_id text,
  p_player_id uuid,
  p_season_key text,
  p_metric text,
  p_delta numeric
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth, pg_temp
as $$
declare
  v_existing public.leaderboard_score_events%rowtype;
  v_current_total numeric;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'SERVICE_ROLE_REQUIRED' using errcode = '42501';
  end if;
  if p_operation_id is null or length(p_operation_id) not between 1 and 200 then
    raise exception 'INVALID_OPERATION_ID' using errcode = '22023';
  end if;
  if p_player_id is null
    or p_season_key is null
    or p_season_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,47}$'
    or p_metric is null
    or p_metric not in ('power_rating', 'league_points', 'amf', 'tournament_score', 'total_feeds')
    or p_delta is null
    or abs(p_delta) > 1000000000 then
    raise exception 'INVALID_LEADERBOARD_SCORE_EVENT' using errcode = '22023';
  end if;
  if p_metric = 'total_feeds' and p_delta <> trunc(p_delta) then
    raise exception 'TOTAL_FEEDS_DELTA_MUST_BE_INTEGER' using errcode = '22023';
  end if;

  -- Serialize idempotency-key checks and score-total checks independently.
  perform pg_advisory_xact_lock(hashtextextended(p_operation_id || ':' || p_metric, 0));
  select * into v_existing
  from public.leaderboard_score_events
  where operation_id = p_operation_id and metric = p_metric;
  if found then
    if v_existing.player_id <> p_player_id
      or v_existing.season_key <> p_season_key
      or v_existing.delta <> p_delta then
      raise exception 'LEADERBOARD_OPERATION_ID_REUSED' using errcode = '22023';
    end if;
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    p_player_id::text || ':' || p_season_key || ':' || p_metric, 0
  ));
  select coalesce(sum(delta), 0) into v_current_total
  from public.leaderboard_score_events
  where player_id = p_player_id and season_key = p_season_key and metric = p_metric;
  if v_current_total + p_delta < 0 then
    raise exception 'LEADERBOARD_SCORE_CANNOT_BE_NEGATIVE' using errcode = '22023';
  end if;

  insert into public.leaderboard_score_events(operation_id, player_id, season_key, metric, delta)
  values (p_operation_id, p_player_id, p_season_key, p_metric, p_delta);
  return true;
end;
$$;

revoke all on function public.record_leaderboard_score_event(text, uuid, text, text, numeric)
  from public, anon, authenticated;
grant execute on function public.record_leaderboard_score_event(text, uuid, text, text, numeric)
  to service_role;

-- Appends an immutable snapshot for the requested season. Only the migration
-- owner (used by the scheduled database job) can execute this function.
create or replace function public.generate_leaderboard_snapshot(p_season_key text)
returns bigint
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_entries jsonb;
  v_snapshot_id bigint;
begin
  if p_season_key is null or p_season_key !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,47}$' then
    raise exception 'INVALID_LEADERBOARD_SEASON' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('leaderboard-snapshot:' || p_season_key, 0));

  with totals as (
    select
      e.player_id,
      coalesce(sum(e.delta) filter (where e.metric = 'power_rating'), 0) as power_rating,
      coalesce(sum(e.delta) filter (where e.metric = 'league_points'), 0) as league_points,
      coalesce(sum(e.delta) filter (where e.metric = 'amf'), 0) as amf,
      coalesce(sum(e.delta) filter (where e.metric = 'tournament_score'), 0) as tournament_score,
      coalesce(sum(e.delta) filter (where e.metric = 'total_feeds'), 0) as total_feeds
    from public.leaderboard_score_events e
    where e.season_key = p_season_key
    group by e.player_id
  ), eligible as (
    select
      t.player_id,
      coalesce(nullif(btrim(p.username), ''), nullif(btrim(p.first_name), ''), 'Dragon Tamer') as username,
      t.power_rating,
      t.league_points,
      t.amf,
      t.tournament_score,
      t.total_feeds
    from totals t
    join public.profiles p on p.id = t.player_id
    where t.power_rating <> 0
      or t.league_points <> 0
      or t.amf <> 0
      or t.tournament_score <> 0
      or t.total_feeds <> 0
    order by t.power_rating desc, t.league_points desc, t.tournament_score desc,
      t.total_feeds desc, t.player_id
    limit 100
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'player_id', player_id,
        'username', username,
        'power_rating', power_rating,
        'league_points', league_points,
        'amf', amf,
        'tournament_score', tournament_score,
        'total_feeds', total_feeds
      ) order by power_rating desc, league_points desc, tournament_score desc,
        total_feeds desc, player_id
    ),
    '[]'::jsonb
  ) into v_entries
  from eligible;

  insert into public.leaderboard_snapshots(season_key, snapshot_at, entries, generated_by)
  values (p_season_key, timezone('utc', now()), v_entries, null)
  returning id into v_snapshot_id;

  return v_snapshot_id;
end;
$$;

revoke all on function public.generate_leaderboard_snapshot(text)
  from public, anon, authenticated, service_role;
