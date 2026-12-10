begin;

-- Profile identity and Telegram metadata are written only by trusted server code.
alter table public.profiles enable row level security;
drop policy if exists "players can update their own display profile" on public.profiles;
revoke all on table public.profiles from public, anon, authenticated;
grant select on table public.profiles to authenticated;

-- Telegram ID is the durable external identity. The profile UUID is also immutable
-- because all relational game data references it.
create or replace function public.prevent_profile_identity_change()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  if new.id is distinct from old.id then
    raise exception 'profile id is immutable' using errcode = '23514';
  end if;
  if new.telegram_user_id is distinct from old.telegram_user_id then
    raise exception 'telegram_user_id is immutable' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.prevent_profile_identity_change() from public, anon, authenticated;
drop trigger if exists profiles_identity_immutable on public.profiles;
create trigger profiles_identity_immutable
before update of id, telegram_user_id on public.profiles
for each row execute function public.prevent_profile_identity_change();

-- The resolver is the sole profile-creation/update path for Telegram sessions.
-- Lookups and returning-player binding remain keyed only by Telegram's stable ID.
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

  select id into v_profile_id
  from public.profiles
  where telegram_user_id = p_telegram_user_id
  for update;

  if v_profile_id is not null then
    update public.profiles
    set username = nullif(left(coalesce(p_username, ''), 64), ''),
        first_name = left(coalesce(nullif(p_first_name, ''), 'Player'), 128),
        last_name = nullif(left(coalesce(p_last_name, ''), 128), ''),
        language_code = nullif(left(coalesce(p_language_code, ''), 16), ''),
        updated_at = timezone('utc', now())
    where id = v_profile_id;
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

  -- In a concurrent insert race the other transaction may have created the row;
  -- still refresh the signed Telegram metadata without changing either identity.
  update public.profiles
  set username = nullif(left(coalesce(p_username, ''), 64), ''),
      first_name = left(coalesce(nullif(p_first_name, ''), 'Player'), 128),
      last_name = nullif(left(coalesce(p_last_name, ''), 128), ''),
      language_code = nullif(left(coalesce(p_language_code, ''), 16), ''),
      updated_at = timezone('utc', now())
  where id = v_profile_id;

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

commit;
