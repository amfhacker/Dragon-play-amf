-- V2 daily login reward: additive, server-only economy tables and atomic operation RPC.
-- The reward matches the existing canonical dt_login mission (140 corn).

create table if not exists v2.mission_definitions (
  mission_id text primary key,
  title text not null,
  reward jsonb not null default '{}'::jsonb,
  active boolean not null default true
);

insert into v2.mission_definitions (mission_id, title, reward, active)
values ('dt_login', 'تسجيل الدخول اليومي لعالم التنانين', '{"stars":0,"corn":140}'::jsonb, true)
on conflict (mission_id) do nothing;

create table if not exists v2.wallets (
  profile_id uuid primary key,
  corn_balance bigint not null default 0 check (corn_balance >= 0),
  stars_balance bigint not null default 0 check (stars_balance >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists v2.wallet_ledger (
  ledger_id bigint generated always as identity primary key,
  profile_id uuid not null,
  operation_id text not null unique,
  currency text not null check (currency in ('corn', 'stars')),
  amount bigint not null check (amount <> 0),
  balance_before bigint not null check (balance_before >= 0),
  balance_after bigint not null check (balance_after >= 0),
  reason text not null,
  created_at timestamptz not null default now(),
  check (balance_after = balance_before + amount)
);

create table if not exists v2.daily_mission_claims (
  profile_id uuid not null,
  mission_id text not null references v2.mission_definitions(mission_id),
  claim_date date not null,
  operation_id text not null unique,
  reward jsonb not null,
  created_at timestamptz not null default now(),
  primary key (profile_id, mission_id, claim_date)
);

create index if not exists v2_wallet_ledger_profile_created_idx
  on v2.wallet_ledger (profile_id, created_at desc);

alter table v2.mission_definitions enable row level security;
alter table v2.wallets enable row level security;
alter table v2.wallet_ledger enable row level security;
alter table v2.daily_mission_claims enable row level security;

create or replace function public.v2_player_operation(
  p_profile_id uuid,
  p_operation_id text,
  p_operation_type text,
  p_payload jsonb,
  p_expected_state_version bigint
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, v2
as $$
declare
  v_existing v2.player_operations%rowtype;
  v_state_version bigint;
  v_next_version bigint;
  v_claim_date date := (now() at time zone 'utc')::date;
  v_reward jsonb;
  v_corn_reward bigint;
  v_stars_reward bigint;
  v_balance_before bigint;
  v_balance_after bigint;
  v_stars_before bigint;
  v_stars_after bigint;
  v_result jsonb;
begin
  if p_profile_id is null or p_operation_id is null or p_operation_id !~ '^[a-zA-Z0-9:_-]{8,128}$' then
    raise exception 'INVALID_OPERATION_REQUEST' using errcode = '22023';
  end if;
  if p_operation_type not in ('player.heartbeat', 'mission.daily_login.claim') then
    raise exception 'OPERATION_NOT_IMPLEMENTED' using errcode = '22023';
  end if;
  if p_expected_state_version is null or p_expected_state_version < 0 then
    raise exception 'INVALID_OPERATION_REQUEST' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_operation_id, 0));
  insert into v2.player_state_versions (profile_id, state_version)
  values (p_profile_id, 0)
  on conflict (profile_id) do nothing;
  select state_version into v_state_version
  from v2.player_state_versions where profile_id = p_profile_id for update;

  -- Check after locking so simultaneous retries of the same operation replay its result.
  select * into v_existing from v2.player_operations where operation_id = p_operation_id;
  if found then
    if v_existing.profile_id <> p_profile_id
      or v_existing.operation_type <> p_operation_type
      or v_existing.expected_state_version <> p_expected_state_version
      or v_existing.payload <> coalesce(p_payload, '{}'::jsonb) then
      raise exception 'OPERATION_ID_REUSED' using errcode = '22023';
    end if;
    if v_existing.result is not null then return v_existing.result; end if;
  end if;

  if v_state_version <> p_expected_state_version then
    return jsonb_build_object('ok', false, 'code', 'STATE_VERSION_CONFLICT', 'stateVersion', v_state_version);
  end if;

  v_next_version := v_state_version + 1;
  if p_operation_type = 'player.heartbeat' then
    v_result := jsonb_build_object(
      'operationId', p_operation_id,
      'stateVersion', v_next_version,
      'delta', jsonb_build_object('acknowledged', true)
    );
  else
    select reward into v_reward from v2.mission_definitions
    where mission_id = 'dt_login' and active;
    if v_reward is null then raise exception 'MISSION_UNAVAILABLE' using errcode = '22023'; end if;
    v_corn_reward := coalesce((v_reward->>'corn')::bigint, 0);
    v_stars_reward := coalesce((v_reward->>'stars')::bigint, 0);
    if v_corn_reward < 0 or v_stars_reward < 0 or (v_corn_reward = 0 and v_stars_reward = 0) then
      raise exception 'INVALID_MISSION_REWARD' using errcode = '22023';
    end if;
    if exists (
      select 1 from v2.daily_mission_claims
      where profile_id = p_profile_id and mission_id = 'dt_login' and claim_date = v_claim_date
    ) then
      raise exception 'DAILY_REWARD_ALREADY_CLAIMED' using errcode = '23505';
    end if;

    insert into v2.wallets (profile_id) values (p_profile_id) on conflict (profile_id) do nothing;
    select corn_balance, stars_balance into v_balance_before, v_stars_before from v2.wallets
    where profile_id = p_profile_id for update;
    v_balance_after := v_balance_before + v_corn_reward;
    v_stars_after := v_stars_before + v_stars_reward;
    update v2.wallets set corn_balance = v_balance_after, updated_at = now()
    where profile_id = p_profile_id;
    if v_corn_reward > 0 then
      insert into v2.wallet_ledger (profile_id, operation_id, currency, amount, balance_before, balance_after, reason)
      values (p_profile_id, p_operation_id, 'corn', v_corn_reward, v_balance_before, v_balance_after, 'mission:dt_login');
    end if;
    if v_stars_reward > 0 then
      insert into v2.wallet_ledger (profile_id, operation_id, currency, amount, balance_before, balance_after, reason)
      values (p_profile_id, p_operation_id || ':stars', 'stars', v_stars_reward, v_stars_before, v_stars_after, 'mission:dt_login');
      update v2.wallets set stars_balance = v_stars_after where profile_id = p_profile_id;
    end if;
    insert into v2.daily_mission_claims (profile_id, mission_id, claim_date, operation_id, reward)
    values (p_profile_id, 'dt_login', v_claim_date, p_operation_id, v_reward);
    v_result := jsonb_build_object(
      'operationId', p_operation_id,
      'stateVersion', v_next_version,
      'delta', jsonb_build_object('missionId', 'dt_login', 'reward', v_reward,
        'wallet', jsonb_build_object('corn', v_balance_after, 'stars', (select stars_balance from v2.wallets where profile_id = p_profile_id)))
    );
  end if;

  insert into v2.player_operations (
    operation_id, profile_id, operation_type, payload, expected_state_version, result, completed_at
  ) values (
    p_operation_id, p_profile_id, p_operation_type, coalesce(p_payload, '{}'::jsonb),
    p_expected_state_version, v_result, now()
  );
  update v2.player_state_versions set state_version = v_next_version, updated_at = now()
  where profile_id = p_profile_id;
  return v_result;
end;
$$;

revoke all on function public.v2_player_operation(uuid, text, text, jsonb, bigint) from public, anon, authenticated;
grant execute on function public.v2_player_operation(uuid, text, text, jsonb, bigint) to service_role;
grant usage on schema v2 to service_role;
grant select, insert, update on v2.mission_definitions, v2.wallets, v2.wallet_ledger,
  v2.daily_mission_claims, v2.player_operations, v2.player_state_versions to service_role;
grant usage, select on sequence v2.wallet_ledger_ledger_id_seq to service_role;
