import type { GameState } from '../types/game.ts';
import { normalizeCloudGameState } from '../engine/storage.ts';
import { isCanonicalPlayerSection } from '../../workers/api/db/playerSectionSchemas.ts';
import { splitGameState } from './relationalStateSections.ts';

export type ReadWorkerGameSnapshotResult =
  | { kind: 'loaded'; snapshotVersion: number; state: GameState; trust: 'untrusted-client-snapshot' }
  | { kind: 'empty' }
  | { kind: 'unauthenticated' }
  | { kind: 'unavailable'; reason: 'http' | 'network' | 'invalid-response' | 'unsupported-schema' };

export type SaveWorkerGameSnapshotResult =
  | { kind: 'saved'; snapshotVersion: number; replayed: boolean }
  | { kind: 'conflict'; snapshotVersion: number }
  | { kind: 'unauthenticated' }
  | { kind: 'unavailable'; reason: 'http' | 'network' | 'invalid-response' };

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeVersion(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function parseGameState(value: unknown): GameState | null {
  if (!isRecord(value) || value.schemaVersion !== 3 || typeof value.username !== 'string' ||
      !['corn', 'stars', 'AMF'].every((key) => typeof value[key] === 'number' &&
        Number.isFinite(value[key]) && Number(value[key]) >= 0) ||
      !Array.isArray(value.ducks) || !Array.isArray(value.grid) || value.grid.length !== 30 ||
      !Array.isArray(value.eggQueue) || !Array.isArray(value.godOrders) || !Array.isArray(value.godCards) ||
      !Array.isArray(value.dailyTasks) || !Array.isArray(value.claimedDailyLevelRewards) ||
      !Array.isArray(value.claimedChallengeRewards) || !Array.isArray(value.claimedAchievements) ||
      !Array.isArray(value.claimedSocials) || !Array.isArray(value.claimedHeartMilestones) ||
      !Array.isArray(value.claimedTreasureSteps) || !Array.isArray(value.claimedHonorPacks) ||
      !Array.isArray(value.usedPromoCodes) || !Array.isArray(value.flipCoins) ||
      !Array.isArray(value.unlockedSkins) || !Array.isArray(value.marketListings) ||
      !isRecord(value.pack) || !isRecord(value.tournament) || !isRecord(value.league) ||
      !isRecord(value.battlePass) || !isRecord(value.stats) || typeof value.muted !== 'boolean') return null;
  const normalized = normalizeCloudGameState(value as unknown as GameState);
  const state = {
    ...normalized,
    wallet: { connected: false, address: '' },
    lastSavedAt: typeof value.lastSavedAt === 'number' && Number.isFinite(value.lastSavedAt)
      ? value.lastSavedAt
      : 0,
  } as GameState;
  const sections = splitGameState(state);
  if (!Object.entries(sections).every(([section, data]) => isCanonicalPlayerSection(section, data))) return null;
  return state;
}

async function readJson(response: Response): Promise<unknown | null> {
  try {
    return await response.json() as unknown;
  } catch {
    return null;
  }
}

export async function readWorkerGameSnapshot(
  fetcher: FetchLike = fetch,
): Promise<ReadWorkerGameSnapshotResult> {
  try {
    const response = await fetcher('/api/player/dev-game-snapshot', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (!response.ok) return { kind: 'unavailable', reason: 'http' };
    const body = await readJson(response);
    if (!isRecord(body) || body.ok !== true || body.trust !== 'untrusted-client-snapshot' ||
        body.snapshotSchemaVersion !== 1 || !safeVersion(body.snapshotVersion)) {
      return { kind: 'unavailable', reason: 'invalid-response' };
    }
    if (body.snapshotVersion === 0 && body.snapshot === null) return { kind: 'empty' };
    if (!isRecord(body.snapshot)) return { kind: 'unavailable', reason: 'invalid-response' };
    if (body.snapshot.schemaVersion !== 3) return { kind: 'unavailable', reason: 'unsupported-schema' };
    const state = parseGameState(body.snapshot);
    return state
      ? { kind: 'loaded', snapshotVersion: body.snapshotVersion, state, trust: 'untrusted-client-snapshot' }
      : { kind: 'unavailable', reason: 'invalid-response' };
  } catch {
    return { kind: 'unavailable', reason: 'network' };
  }
}

export async function saveWorkerGameSnapshot(
  state: GameState,
  expectedSnapshotVersion: number,
  operationId: string = globalThis.crypto?.randomUUID?.() ?? `snapshot-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  fetcher: FetchLike = fetch,
): Promise<SaveWorkerGameSnapshotResult> {
  if (!safeVersion(expectedSnapshotVersion) || !parseGameState(state)) {
    return { kind: 'unavailable', reason: 'invalid-response' };
  }
  try {
    const response = await fetcher('/api/player/dev-game-snapshot', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operationId, expectedSnapshotVersion, snapshot: state }),
    });
    if (response.status === 401) return { kind: 'unauthenticated' };
    const body = await readJson(response);
    if (response.status === 409 && isRecord(body) && body.error === 'snapshot_conflict' && safeVersion(body.snapshotVersion)) {
      return { kind: 'conflict', snapshotVersion: body.snapshotVersion };
    }
    if (!response.ok) return { kind: 'unavailable', reason: 'http' };
    if (!isRecord(body) || body.ok !== true || body.trust !== 'untrusted-client-snapshot' ||
        !safeVersion(body.snapshotVersion) || typeof body.replayed !== 'boolean') {
      return { kind: 'unavailable', reason: 'invalid-response' };
    }
    return { kind: 'saved', snapshotVersion: body.snapshotVersion, replayed: body.replayed };
  } catch {
    return { kind: 'unavailable', reason: 'network' };
  }
}
