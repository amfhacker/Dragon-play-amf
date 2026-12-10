-- Durable Telegram identity resolution and atomic Legacy player-state persistence.
-- This migration is code-only until explicitly applied to a Supabase project.

create table if not exists public.player_state_manifests (
  player_id uuid primary key references public.profiles(id) on delete cascade,
  state_version bigint not null default 0 check (state_version >= 0),
  section_count smallint not null default 0 check (section_count between 0 and 8),
  complete boolean not null default false,
  snapshot jsonb,
  updated_at timestamptz not null default timezone('utc', now()),
  check (snapshot is null or jsonb_typeof(snapshot) = 'object')
);

alter table public.player_state_manifests enable row level security;
revoke all on public.player_state_manifests from public, anon, authenticated;
grant all on public.player_state_manifests to service_role;

-- Existing profiles are classified before the new save path is enabled. Incomplete
-- records are retained and marked incomplete; they are never silently initialized.
insert into public.player_state_manifests
  (player_id, state_version, section_count, complete, snapshot, updated_at)
select
  p.id,
  coalesce(max(s.state_version), 0)::bigint,
  count(s.section_key)::smallint,
  (
    count(s.section_key) = 8
    and count(distinct s.state_version) = 1
    and exists (select 1 from public.player_wallets w where w.player_id = p.id)
    and exists (select 1 from public.dragons d where d.player_id = p.id)
  ),
  null,
  timezone('utc', now())
from public.profiles p
left join public.player_state_sections s on s.player_id = p.id
group by p.id
on conflict (player_id) do nothing;

create or replace function public.resolve_telegram_player_profile(
  p_telegram_user_id bigint,
  p_auth_user_id uuid,
  p_username text,
  p_first_name text,
  p_last_name text,
  p_language_code text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_profile_id uuid;
begin
  if p_telegram_user_id is null or p_telegram_user_id <= 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TELEGRAM_ID');
  end if;

  -- Existing Telegram identity always wins. Never rebind a durable profile to a
  -- newly-created anonymous Auth UUID from another browser/device.
  select id into v_profile_id
  from public.profiles
  where telegram_user_id = p_telegram_user_id
  for update;

  if v_profile_id is not null then
    return jsonb_build_object('ok', true, 'profile_id', v_profile_id, 'binding', 'update');
  end if;

  if p_auth_user_id is null then
    return jsonb_build_object('ok', true, 'needs_auth', true);
  end if;

  if exists (
    select 1 from public.profiles
    where id = p_auth_user_id and telegram_user_id <> p_telegram_user_id
  ) then
    return jsonb_build_object('ok', false, 'code', 'AUTH_USER_ALREADY_BOUND');
  end if;

  insert into public.profiles (
    id, telegram_user_id, username, first_name, last_name, language_code, updated_at
  ) values (
    p_auth_user_id,
    p_telegram_user_id,
    nullif(left(coalesce(p_username, ''), 64), ''),
    left(coalesce(nullif(p_first_name, ''), 'Player'), 128),
    nullif(left(coalesce(p_last_name, ''), 128), ''),
    nullif(left(coalesce(p_language_code, ''), 16), ''),
    timezone('utc', now())
  )
  on conflict (telegram_user_id) do nothing;

  select id into v_profile_id
  from public.profiles
  where telegram_user_id = p_telegram_user_id;

  if v_profile_id is null then
    return jsonb_build_object('ok', false, 'code', 'PROFILE_CREATE_FAILED');
  end if;

  if v_profile_id = p_auth_user_id then
    insert into public.player_wallets (player_id)
    values (v_profile_id)
    on conflict (player_id) do nothing;
    insert into public.player_state_manifests
      (player_id, state_version, section_count, complete, snapshot, updated_at)
    values (
      v_profile_id,
      0,
      0,
      false,
      '{"pending_initial_save": true}'::jsonb,
      timezone('utc', now())
    )
    on conflict (player_id) do nothing;
    return jsonb_build_object('ok', true, 'profile_id', v_profile_id, 'binding', 'create');
  end if;

  return jsonb_build_object('ok', true, 'profile_id', v_profile_id, 'binding', 'update');
end;
$$;

revoke all on function public.resolve_telegram_player_profile(bigint, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.resolve_telegram_player_profile(bigint, uuid, text, text, text, text) to service_role;

create or replace function public.save_legacy_player_state_atomic(
  p_player_id uuid,
  p_expected_version bigint,
  p_snapshot jsonb,
  p_wallet jsonb,
  p_dragons jsonb,
  p_inventory jsonb,
  p_player_missions jsonb,
  p_sections jsonb
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_manifest public.player_state_manifests%rowtype;
  v_has_manifest boolean;
  v_current_version bigint;
  v_new_version bigint;
  v_rows integer;
  v_expected_dragons integer;
begin
  if p_player_id is null or p_expected_version is null or p_expected_version < 0
     or jsonb_typeof(p_snapshot) is distinct from 'object'
     or jsonb_typeof(p_wallet) is distinct from 'object'
     or jsonb_typeof(p_dragons) is distinct from 'array'
     or jsonb_typeof(p_inventory) is distinct from 'array'
     or jsonb_typeof(p_player_missions) is distinct from 'array'
     or jsonb_typeof(p_sections) is distinct from 'array' then
    return jsonb_build_object('kind', 'invalid_state');
  end if;

  if not coalesce(p_snapshot ?& array[
       'username','corn','stars','AMF','ducks','activeDuckIndex','unlockedSlots','treasury',
       'weekendEventIndex','grid','eggQueue','godOrders','godCards','dailyTasks',
       'claimedDailyLevelRewards','claimedChallengeRewards','claimedAchievements','claimedSocials',
       'claimedHeartMilestones','claimedTreasureSteps','claimedHonorPacks','usedPromoCodes',
       'flipCoins','unlockedSkins','marketListings','pack','wallet','tournament','league',
       'battlePass','stats','muted','lastSavedAt'
     ], false)
     or jsonb_typeof(p_snapshot->'ducks') is distinct from 'array'
     or case when jsonb_typeof(p_snapshot->'ducks') = 'array'
          then jsonb_array_length(p_snapshot->'ducks') = 0 else true end
     or jsonb_typeof(p_snapshot->'grid') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'eggQueue') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'godOrders') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'godCards') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'dailyTasks') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'claimedDailyLevelRewards') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'claimedChallengeRewards') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'claimedAchievements') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'claimedSocials') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'claimedHeartMilestones') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'claimedTreasureSteps') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'claimedHonorPacks') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'usedPromoCodes') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'flipCoins') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'unlockedSkins') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'marketListings') is distinct from 'array'
     or jsonb_typeof(p_snapshot->'pack') is distinct from 'object'
     or jsonb_typeof(p_snapshot->'wallet') is distinct from 'object'
     or jsonb_typeof(p_snapshot->'stats') is distinct from 'object'
     or jsonb_typeof(p_snapshot->'treasury') is distinct from 'object'
     or jsonb_typeof(p_snapshot->'league') is distinct from 'object'
     or jsonb_typeof(p_snapshot->'tournament') is distinct from 'object'
     or jsonb_typeof(p_snapshot->'battlePass') is distinct from 'object'
     or not (p_wallet ?& array['corn','stars','amf'])
     or jsonb_typeof(p_wallet->'corn') is distinct from 'number'
     or jsonb_typeof(p_wallet->'stars') is distinct from 'number'
     or jsonb_typeof(p_wallet->'amf') is distinct from 'number'
     or jsonb_typeof(p_snapshot->'corn') is distinct from 'number'
     or jsonb_typeof(p_snapshot->'stars') is distinct from 'number'
     or jsonb_typeof(p_snapshot->'AMF') is distinct from 'number'
     or case when jsonb_typeof(p_dragons) = 'array'
          then jsonb_array_length(p_dragons) = 0
            or case when jsonb_typeof(p_snapshot->'ducks') = 'array'
                 then jsonb_array_length(p_dragons) <> jsonb_array_length(p_snapshot->'ducks') else true end
          else true end
     or case when jsonb_typeof(p_sections) = 'array'
          then jsonb_array_length(p_sections) <> 8 else true end then
    return jsonb_build_object('kind', 'invalid_state');
  end if;

  if not exists (select 1 from public.profiles p where p.id = p_player_id) then
    return jsonb_build_object('kind', 'player_not_found');
  end if;

  -- Serialize concurrent saves, including two first saves with no manifest row.
  perform pg_advisory_xact_lock(hashtextextended(p_player_id::text, 0));

  select * into v_manifest
  from public.player_state_manifests
  where player_id = p_player_id
  for update;
  v_has_manifest := found;

  if v_has_manifest then
    if not v_manifest.complete or v_manifest.section_count <> 8 then
      if v_manifest.state_version = 0 and v_manifest.section_count = 0
         and not v_manifest.complete
         and v_manifest.snapshot->>'pending_initial_save' = 'true'
         and p_expected_version = 0
         and not exists (select 1 from public.player_state_sections s where s.player_id = p_player_id)
         and not exists (select 1 from public.dragons d where d.player_id = p_player_id)
         and not exists (select 1 from public.inventory i where i.player_id = p_player_id)
         and not exists (select 1 from public.player_missions m where m.player_id = p_player_id) then
        v_current_version := 0;
      else
        return jsonb_build_object('kind', 'incomplete', 'stateVersion', v_manifest.state_version);
      end if;
    else
      v_current_version := v_manifest.state_version;
      if p_expected_version <> v_current_version then
        return jsonb_build_object('kind', 'conflict', 'stateVersion', v_current_version);
      end if;
    end if;
  else
    -- No manifest is valid only for a new, genuinely uninitialized profile created
    -- after this migration. Existing data without a manifest is quarantined.
    if p_expected_version <> 0
       or exists (select 1 from public.player_state_sections s where s.player_id = p_player_id)
       or exists (select 1 from public.dragons d where d.player_id = p_player_id)
       or exists (select 1 from public.inventory i where i.player_id = p_player_id)
       or exists (select 1 from public.player_missions m where m.player_id = p_player_id)
       or exists (select 1 from public.player_wallets w where w.player_id = p_player_id) then
      return jsonb_build_object('kind', 'incomplete', 'stateVersion', null);
    end if;
    v_current_version := 0;
  end if;

  if (select count(distinct x.section_key) from jsonb_to_recordset(p_sections) as x(section_key text, data jsonb)) <> 8
     or exists (
       select 1 from jsonb_to_recordset(p_sections) as x(section_key text, data jsonb)
       where x.section_key not in ('profile','eggs','content','market','alliance','competition','stats','settings')
          or jsonb_typeof(x.data) is distinct from 'object'
     ) then
    return jsonb_build_object('kind', 'invalid_sections');
  end if;

  if v_current_version >= 2147483647 then
    return jsonb_build_object('kind', 'version_limit');
  end if;

  v_new_version := v_current_version + 1;
  v_expected_dragons := jsonb_array_length(p_dragons);

  insert into public.player_wallets (player_id, corn, stars, amf, alliance_coins, medals, updated_at)
  values (
    p_player_id,
    (p_wallet->>'corn')::numeric,
    (p_wallet->>'stars')::numeric,
    (p_wallet->>'amf')::numeric,
    coalesce((p_wallet->>'alliance_coins')::numeric, 0),
    coalesce((p_wallet->>'medals')::numeric, 0),
    timezone('utc', now())
  )
  on conflict (player_id) do update set
    corn = excluded.corn,
    stars = excluded.stars,
    amf = excluded.amf,
    alliance_coins = excluded.alliance_coins,
    medals = excluded.medals,
    updated_at = excluded.updated_at;

  insert into public.dragons (
    id, player_id, name, skin, rarity, level, custom_level, size_tier, gear, aura,
    skill_level, training_level, power_rating, slot_index, payload, updated_at
  )
  select x.id, p_player_id, x.name, x.skin, x.rarity, x.level, x.custom_level,
         x.size_tier, x.gear, x.aura, x.skill_level, x.training_level,
         x.power_rating, x.slot_index, x.payload, timezone('utc', now())
  from jsonb_to_recordset(p_dragons) as x(
    id text, name text, skin text, rarity text, level integer, custom_level integer,
    size_tier text, gear text, aura text, skill_level integer, training_level integer,
    power_rating numeric, slot_index integer, payload jsonb
  )
  on conflict (id) do update set
    name = excluded.name,
    skin = excluded.skin,
    rarity = excluded.rarity,
    level = excluded.level,
    custom_level = excluded.custom_level,
    size_tier = excluded.size_tier,
    gear = excluded.gear,
    aura = excluded.aura,
    skill_level = excluded.skill_level,
    training_level = excluded.training_level,
    power_rating = excluded.power_rating,
    slot_index = excluded.slot_index,
    payload = excluded.payload,
    updated_at = excluded.updated_at
  where public.dragons.player_id = p_player_id;
  get diagnostics v_rows = row_count;
  if v_rows <> v_expected_dragons then
    raise exception 'DRAGON_OWNER_CONFLICT' using errcode = '23505';
  end if;

  -- Never delete dragon rows retained by auction history; auctions.dragon_id uses
  -- ON DELETE RESTRICT and those payloads remain part of the player's record.
  delete from public.dragons d
  where d.player_id = p_player_id
    and not exists (
      select 1 from jsonb_to_recordset(p_dragons) as x(id text)
      where x.id = d.id
    )
    and not exists (select 1 from public.auctions a where a.dragon_id = d.id);

  insert into public.inventory (player_id, item_key, quantity, payload, updated_at)
  select p_player_id, x.item_key, x.quantity, coalesce(x.payload, '{}'::jsonb), timezone('utc', now())
  from jsonb_to_recordset(p_inventory) as x(item_key text, quantity numeric, payload jsonb)
  on conflict (player_id, item_key) do update set
    quantity = excluded.quantity,
    payload = excluded.payload,
    updated_at = excluded.updated_at;

  delete from public.inventory i
  where i.player_id = p_player_id
    and not exists (
      select 1 from jsonb_to_recordset(p_inventory) as x(item_key text)
      where x.item_key = i.item_key
    );

  -- Preserve shared mission definitions. Refresh only each player's progress rows.
  delete from public.player_missions pm
  using public.missions m
  where pm.player_id = p_player_id and pm.mission_id = m.id;

  insert into public.player_missions (player_id, mission_id, progress, claimed, payload)
  select p_player_id, x.mission_id, x.progress, x.claimed, coalesce(x.payload, '{}'::jsonb)
  from jsonb_to_recordset(p_player_missions) as x(
    mission_id text, progress numeric, claimed boolean, payload jsonb
  )
  join public.missions m on m.id = x.mission_id
  on conflict (player_id, mission_id) do update set
    progress = excluded.progress,
    claimed = excluded.claimed,
    payload = excluded.payload;

  delete from public.player_state_sections where player_id = p_player_id;
  insert into public.player_state_sections (player_id, section_key, state_version, data, updated_at)
  select p_player_id, x.section_key, v_new_version::integer, x.data, timezone('utc', now())
  from jsonb_to_recordset(p_sections) as x(section_key text, data jsonb);

  insert into public.player_state_manifests
    (player_id, state_version, section_count, complete, snapshot, updated_at)
  values (p_player_id, v_new_version, 8, true, p_snapshot, timezone('utc', now()))
  on conflict (player_id) do update set
    state_version = excluded.state_version,
    section_count = excluded.section_count,
    complete = true,
    snapshot = excluded.snapshot,
    updated_at = excluded.updated_at;

  return jsonb_build_object('kind', 'saved', 'stateVersion', v_new_version);
end;
$$;

revoke all on function public.save_legacy_player_state_atomic(uuid, bigint, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.save_legacy_player_state_atomic(uuid, bigint, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) to service_role;
