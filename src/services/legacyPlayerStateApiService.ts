import type { GameState } from '../types/game.ts';
import type {
  RelationalStateLoadResult,
  RelationalStateSaveResult,
} from './relationalPlayerStateService.ts';
import { getOrBootstrapLegacyTelegramSession, type LegacyTelegramSession } from './legacyTelegramSession.ts';

interface ApiEnvelope<T> {
  ok?: boolean;
  code?: string;
  result?: T;
}

async function readEnvelope<T>(response: Response): Promise<ApiEnvelope<T>> {
  try {
    return await response.json() as ApiEnvelope<T>;
  } catch {
    throw new Error(`PLAYER_API_HTTP_${response.status}`);
  }
}

export function createLegacyPlayerStateApiService(
  getSession: () => LegacyTelegramSession | null | Promise<LegacyTelegramSession> = getOrBootstrapLegacyTelegramSession,
  fetcher: typeof fetch = fetch,
) {
  return {
    async load(playerId: string | null, _options: { allowUninitialized?: boolean } = {}): Promise<RelationalStateLoadResult> {
      const session = await getSession();
      if (!playerId || !session || session.profileId !== playerId) {
        return { kind: 'unavailable', reason: 'NO_CLIENT' };
      }
      const response = await fetcher('/api/legacy/player-state', {
        method: 'GET',
        headers: { authorization: `Bearer ${session.sessionToken}` },
        signal: AbortSignal.timeout(20000),
      });
      const payload = await readEnvelope<RelationalStateLoadResult>(response);
      if (!response.ok || !payload.ok || !payload.result) {
        throw new Error(payload.code || `PLAYER_LOAD_HTTP_${response.status}`);
      }
      return payload.result;
    },

    async save(
      playerId: string | null,
      state: GameState,
      currentVersion: number | null,
    ): Promise<RelationalStateSaveResult> {
      const session = await getSession();
      if (!playerId || !session || session.profileId !== playerId) {
        return { kind: 'unavailable', reason: 'NO_CLIENT' };
      }
      const response = await fetcher('/api/legacy/player-state', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.sessionToken}`,
        },
        body: JSON.stringify({ state, expectedVersion: currentVersion ?? 0 }),
        signal: AbortSignal.timeout(25000),
      });
      const payload = await readEnvelope<RelationalStateSaveResult>(response);
      if (!response.ok || !payload.ok || !payload.result) {
        throw new Error(payload.code || `PLAYER_SAVE_HTTP_${response.status}`);
      }
      return payload.result;
    },
  };
}

export function getLegacyPlayerStateApiService() {
  return createLegacyPlayerStateApiService();
}
