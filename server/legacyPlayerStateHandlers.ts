import type { SupabaseClient } from '@supabase/supabase-js';
import type { GameState } from '../src/types/game.ts';
import { buildRelationalGameRows } from '../src/services/relationalGameState.ts';
import { buildRelationalMissionRows } from '../src/services/relationalMissionState.ts';
import { RELATIONAL_SECTIONS, splitGameState } from '../src/services/relationalStateSections.ts';
import { createRelationalPlayerStateService } from '../src/services/relationalPlayerStateService.ts';
import { getSupabaseServerClient } from './adChainSupabaseStore.ts';
import { bearerToken, PlayerAppSessionError, verifyPlayerAppSession } from './playerAppSession.ts';
import type { TelegramPlayerSessionRequest, TelegramPlayerSessionResponse } from './telegramPlayerSessionHandlers.ts';

const MAX_SNAPSHOT_BYTES = 1_000_000;
const REQUIRED_SNAPSHOT_KEYS = [
  'username', 'corn', 'stars', 'AMF', 'ducks', 'activeDuckIndex', 'unlockedSlots',
  'treasury', 'weekendEventIndex', 'grid', 'eggQueue', 'godOrders', 'godCards', 'dailyTasks',
  'claimedDailyLevelRewards', 'claimedChallengeRewards', 'claimedAchievements', 'claimedSocials',
  'claimedHeartMilestones', 'claimedTreasureSteps', 'claimedHonorPacks', 'usedPromoCodes',
  'flipCoins', 'unlockedSkins', 'marketListings', 'pack', 'wallet', 'tournament', 'league',
  'battlePass', 'stats', 'muted', 'lastSavedAt',
] as const;

function jsonObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function normalizeManifestVersion(value: unknown): number | null {
  const version = typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isSafeInteger(version) && version >= 0 ? version : null;
}

export function isCompleteLegacySnapshot(value: unknown): value is GameState {
  if (!jsonObject(value) || !REQUIRED_SNAPSHOT_KEYS.every((key) => key in value)) return false;
  const arrayKeys = [
    'ducks', 'grid', 'eggQueue', 'godOrders', 'godCards', 'dailyTasks', 'claimedDailyLevelRewards',
    'claimedChallengeRewards', 'claimedAchievements', 'claimedSocials', 'claimedHeartMilestones',
    'claimedTreasureSteps', 'claimedHonorPacks', 'usedPromoCodes', 'flipCoins', 'unlockedSkins',
    'marketListings',
  ];
  if (!arrayKeys.every((key) => Array.isArray(value[key]))) return false;
  if (!Array.isArray(value.ducks) || value.ducks.length === 0) return false;
  if (!jsonObject(value.pack) || !jsonObject(value.wallet) || !jsonObject(value.tournament)
      || !jsonObject(value.league) || !jsonObject(value.stats) || !jsonObject(value.treasury)) return false;
  return [value.corn, value.stars, value.AMF].every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
}

function sessionClaims(req: TelegramPlayerSessionRequest) {
  const token = bearerToken(req.headers);
  if (!token) throw new PlayerAppSessionError();
  return verifyPlayerAppSession(token);
}

function adminClient(res: TelegramPlayerSessionResponse): SupabaseClient | null {
  const client = getSupabaseServerClient();
  if (!client) res.status(503).json({ ok: false, code: 'SUPABASE_NOT_CONFIGURED' });
  return client;
}

async function incompleteManifest(client: SupabaseClient, playerId: string): Promise<boolean> {
  const [sections, dragons, inventory, missions] = await Promise.all([
    client.from('player_state_sections').select('section_key').eq('player_id', playerId).limit(9),
    client.from('dragons').select('id').eq('player_id', playerId).limit(1),
    client.from('inventory').select('item_key').eq('player_id', playerId).limit(1),
    client.from('player_missions').select('mission_id').eq('player_id', playerId).limit(1),
  ]);
  if (sections.error || dragons.error || inventory.error || missions.error) throw new Error('PLAYER_STATE_LOOKUP_FAILED');
  return Boolean((sections.data?.length ?? 0) || (dragons.data?.length ?? 0)
    || (inventory.data?.length ?? 0) || (missions.data?.length ?? 0));
}

export async function handleLegacyPlayerStateGet(
  req: TelegramPlayerSessionRequest,
  res: TelegramPlayerSessionResponse,
): Promise<void> {
  if (req.method && req.method.toUpperCase() !== 'GET') {
    res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED' });
    return;
  }
  let claims;
  try {
    claims = sessionClaims(req);
  } catch (error) {
    res.status(401).json({ ok: false, code: error instanceof PlayerAppSessionError ? error.code : 'INVALID_PLAYER_SESSION' });
    return;
  }
  const client = adminClient(res);
  if (!client) return;

  try {
    const { data: manifest, error } = await client
      .from('player_state_manifests')
      .select('state_version,section_count,complete,snapshot')
      .eq('player_id', claims.sub)
      .maybeSingle();
    if (error) {
      res.status(503).json({ ok: false, code: 'PLAYER_STATE_SCHEMA_NOT_READY' });
      return;
    }

    if (!manifest) {
      res.json({ ok: true, result: { kind: 'incomplete', reason: 'STATE_ROWS_MISSING' } });
      return;
    }

    const manifestVersion = normalizeManifestVersion(manifest.state_version);
    if (manifestVersion === null) {
      res.json({ ok: true, result: { kind: 'incomplete', reason: 'STATE_ROWS_MISSING' } });
      return;
    }
    const isPendingNewPlayer = manifestVersion === 0 && manifest.section_count === 0
      && !manifest.complete && jsonObject(manifest.snapshot)
      && manifest.snapshot.pending_initial_save === true;
    if (isPendingNewPlayer) {
      if (await incompleteManifest(client, claims.sub)) {
        res.json({ ok: true, result: { kind: 'incomplete', reason: 'STATE_ROWS_MISSING' } });
        return;
      }
      res.json({ ok: true, result: { kind: 'empty' } });
      return;
    }

    if (!manifest.complete || manifest.section_count !== 8) {
      res.json({ ok: true, result: { kind: 'incomplete', reason: 'STATE_ROWS_MISSING' } });
      return;
    }

    if (manifest.snapshot !== null && manifest.snapshot !== undefined) {
      if (!isCompleteLegacySnapshot(manifest.snapshot)) {
        res.json({ ok: true, result: { kind: 'incomplete', reason: 'STATE_ROWS_MISSING' } });
        return;
      }
      res.json({ ok: true, result: { kind: 'found', gameState: manifest.snapshot, stateVersion: Number(manifest.state_version) } });
      return;
    }

    const { data: sections, error: sectionsError } = await client
      .from('player_state_sections')
      .select('section_key,state_version')
      .eq('player_id', claims.sub)
      .limit(9);
    if (sectionsError || sections?.length !== 8
        || sections.some((row) => Number(row.state_version) !== manifestVersion)) {
      res.json({ ok: true, result: { kind: 'incomplete', reason: 'STATE_ROWS_MISSING' } });
      return;
    }

    const legacyLoader = createRelationalPlayerStateService(client);
    const loaded = await legacyLoader.load(claims.sub);
    if (loaded.kind !== 'found' || loaded.stateVersion !== manifestVersion) {
      res.json({ ok: true, result: { kind: 'incomplete', reason: loaded.kind === 'incomplete' ? loaded.reason : 'STATE_ROWS_MISSING' } });
      return;
    }
    res.json({ ok: true, result: loaded });
  } catch {
    res.status(503).json({ ok: false, code: 'PLAYER_STATE_LOAD_FAILED' });
  }
}

export async function handleLegacyPlayerStateSave(
  req: TelegramPlayerSessionRequest,
  res: TelegramPlayerSessionResponse,
): Promise<void> {
  if (req.method && req.method.toUpperCase() !== 'POST') {
    res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED' });
    return;
  }
  let claims;
  try {
    claims = sessionClaims(req);
  } catch (error) {
    res.status(401).json({ ok: false, code: error instanceof PlayerAppSessionError ? error.code : 'INVALID_PLAYER_SESSION' });
    return;
  }
  const client = adminClient(res);
  if (!client) return;

  const body = jsonObject(req.body) ? req.body : {};
  const state = body.state;
  const expectedVersion = body.expectedVersion;
  if (!isCompleteLegacySnapshot(state) || !Number.isSafeInteger(expectedVersion)
      || typeof expectedVersion !== 'number' || expectedVersion < 0) {
    res.status(400).json({ ok: false, code: 'INVALID_PLAYER_STATE' });
    return;
  }
  let encodedState: string;
  try {
    encodedState = JSON.stringify(state);
  } catch {
    res.status(400).json({ ok: false, code: 'INVALID_PLAYER_STATE' });
    return;
  }
  if (Buffer.byteLength(encodedState, 'utf8') > MAX_SNAPSHOT_BYTES) {
    res.status(413).json({ ok: false, code: 'PLAYER_STATE_TOO_LARGE' });
    return;
  }

  try {
    const gameRows = buildRelationalGameRows(claims.sub, state);
    const missionRows = buildRelationalMissionRows(claims.sub, state).playerMissions;
    const sections = splitGameState(state);
    const sectionRows = RELATIONAL_SECTIONS.map((section_key) => ({ section_key, data: sections[section_key] }));
    const { data, error } = await client.rpc('save_legacy_player_state_atomic', {
      p_player_id: claims.sub,
      p_expected_version: expectedVersion,
      p_snapshot: state,
      p_wallet: gameRows.wallet,
      p_dragons: gameRows.dragons.map(({ player_id: _playerId, ...row }) => row),
      p_inventory: gameRows.inventory.map(({ player_id: _playerId, ...row }) => row),
      p_player_missions: missionRows.map(({ player_id: _playerId, ...row }) => row),
      p_sections: sectionRows,
    });
    if (error) {
      res.status(409).json({ ok: false, code: 'PLAYER_STATE_SAVE_REJECTED' });
      return;
    }
    const result = jsonObject(data) ? data : {};
    if (result.kind === 'saved' && Number.isSafeInteger(result.stateVersion)) {
      res.json({ ok: true, result: { kind: 'saved', stateVersion: result.stateVersion } });
      return;
    }
    if (result.kind === 'conflict') {
      res.json({ ok: true, result: { kind: 'conflict', gameState: null, stateVersion: result.stateVersion ?? null } });
      return;
    }
    const code = result.kind === 'incomplete' ? 'PLAYER_STATE_INCOMPLETE'
      : result.kind === 'player_not_found' ? 'PLAYER_PROFILE_NOT_FOUND'
        : result.kind === 'invalid_state' || result.kind === 'invalid_sections' ? 'INVALID_PLAYER_STATE'
          : 'PLAYER_STATE_SAVE_REJECTED';
    res.status(result.kind === 'incomplete' || result.kind === 'conflict' ? 409 : 400).json({ ok: false, code });
  } catch {
    res.status(503).json({ ok: false, code: 'PLAYER_STATE_SAVE_FAILED' });
  }
}
