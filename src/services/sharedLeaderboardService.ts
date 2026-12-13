import type { PlayerLeaderboardEntry } from '../types/game.ts';
import { getLegacyTelegramSessionToken } from './legacyTelegramSession.ts';

export interface SharedLeaderboardResult {
  seasonKey: string | null;
  snapshotAt: string | null;
  currentEntryUid: string | null;
  entries: PlayerLeaderboardEntry[];
}

interface SharedLeaderboardResponse {
  ok?: boolean;
  code?: string;
  seasonKey?: string | null;
  snapshotAt?: string | null;
  currentEntryUid?: string | null;
  entries?: PlayerLeaderboardEntry[];
}

export async function loadSharedLeaderboard(): Promise<SharedLeaderboardResult> {
  const token = getLegacyTelegramSessionToken();
  if (!token) throw new Error('PLAYER_SESSION_REQUIRED');

  let response: Response;
  try {
    response = await fetch('/api/leaderboard', {
      method: 'GET',
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(12000),
    });
  } catch {
    throw new Error('LEADERBOARD_NETWORK_ERROR');
  }

  let payload: SharedLeaderboardResponse;
  try {
    payload = await response.json() as SharedLeaderboardResponse;
  } catch {
    throw new Error(`LEADERBOARD_HTTP_${response.status}`);
  }
  if (!response.ok || !payload.ok || !Array.isArray(payload.entries)) {
    throw new Error(payload.code || `LEADERBOARD_HTTP_${response.status}`);
  }

  return {
    seasonKey: payload.seasonKey ?? null,
    snapshotAt: payload.snapshotAt ?? null,
    currentEntryUid: payload.currentEntryUid ?? null,
    entries: payload.entries,
  };
}
