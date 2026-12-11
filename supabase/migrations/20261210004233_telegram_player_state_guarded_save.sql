-- Partial reconstruction for the already-applied production migration
-- telegram_player_state_guarded_save (20261210004233).
-- The wrapper body below was read from the live production function on 2026-12-12.
-- The implementation body inherited from the preceding local migration differs
-- from the live production implementation; DO NOT replay this migration yet.
-- This file is for source/history alignment only and was NOT applied in this task.

alter function public.save_legacy_player_state_atomic(
  uuid, bigint, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb
) rename to save_legacy_player_state_atomic_impl;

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
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $function$
begin
  if p_player_id is null or p_expected_version is null or p_expected_version < 0
     or jsonb_typeof(p_snapshot) is distinct from 'object'
     or jsonb_typeof(p_wallet) is distinct from 'object'
     or jsonb_typeof(p_dragons) is distinct from 'array'
     or jsonb_typeof(p_inventory) is distinct from 'array'
     or jsonb_typeof(p_player_missions) is distinct from 'array'
     or jsonb_typeof(p_sections) is distinct from 'array'
     or jsonb_typeof(p_snapshot->'ducks') is distinct from 'array' then
    return jsonb_build_object('kind', 'invalid_state');
  end if;

  return public.save_legacy_player_state_atomic_impl(
    p_player_id,
    p_expected_version,
    p_snapshot,
    p_wallet,
    p_dragons,
    p_inventory,
    p_player_missions,
    p_sections
  );
end;
$function$;

revoke all on function public.save_legacy_player_state_atomic(
  uuid, bigint, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb
) from public, anon, authenticated;
grant execute on function public.save_legacy_player_state_atomic(
  uuid, bigint, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb
) to service_role;
