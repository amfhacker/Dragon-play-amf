import type { TelegramPlayerSessionRequest, TelegramPlayerSessionResponse } from '../../server/telegramPlayerSessionHandlers.ts';

function safeErrorClass(error: unknown): string {
  const name = error instanceof Error ? error.name : 'UnknownError';
  return /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name) ? name : 'UnknownError';
}

function safeErrorCode(error: unknown): string {
  const code = error && typeof error === 'object'
    ? (error as { code?: unknown }).code
    : undefined;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,63}$/.test(code) ? code : 'UNCLASSIFIED';
}

type ImportStage =
  | 'relational-game-state'
  | 'relational-mission-state'
  | 'relational-state-sections'
  | 'local-game-storage'
  | 'relational-game-repository'
  | 'relational-player-state-service'
  | 'supabase-server-client'
  | 'player-session'
  | 'legacy-player-state-handler';

const IMPORT_STAGES: readonly [ImportStage, () => Promise<unknown>][] = [
  ['relational-game-state', () => import('../../src/services/relationalGameState.ts')],
  ['relational-mission-state', () => import('../../src/services/relationalMissionState.ts')],
  ['relational-state-sections', () => import('../../src/services/relationalStateSections.ts')],
  ['local-game-storage', () => import('../../src/engine/storage.ts')],
  ['relational-game-repository', () => import('../../src/services/relationalGameRepository.ts')],
  ['relational-player-state-service', () => import('../../src/services/relationalPlayerStateService.ts')],
  ['supabase-server-client', () => import('../../server/adChainSupabaseStore.ts')],
  ['player-session', () => import('../../server/playerAppSession.ts')],
];

export default async function handler(req: TelegramPlayerSessionRequest, res: TelegramPlayerSessionResponse) {
  let playerStateHandlers;
  for (const [stage, load] of IMPORT_STAGES) {
    try {
      await load();
    } catch (error) {
      console.error('[player-state-api] handler import failed', {
        stage,
        errorClass: safeErrorClass(error),
        errorCode: safeErrorCode(error),
      });
      res.status(500).json({ ok: false, code: 'PLAYER_STATE_HANDLER_INIT_FAILED' });
      return;
    }
  }
  try {
    playerStateHandlers = await import('../../server/legacyPlayerStateHandlers.ts');
  } catch (error) {
    console.error('[player-state-api] handler import failed', {
      stage: 'legacy-player-state-handler',
      errorClass: safeErrorClass(error),
      errorCode: safeErrorCode(error),
    });
    res.status(500).json({ ok: false, code: 'PLAYER_STATE_HANDLER_INIT_FAILED' });
    return;
  }

  try {
    if (req.method?.toUpperCase() === 'GET') {
      await playerStateHandlers.handleLegacyPlayerStateGet(req, res);
      return;
    }
    await playerStateHandlers.handleLegacyPlayerStateSave(req, res);
  } catch (error) {
    console.error('[player-state-api] handler execution failed', {
      errorClass: safeErrorClass(error),
      errorCode: safeErrorCode(error),
    });
    res.status(500).json({ ok: false, code: 'PLAYER_STATE_HANDLER_RUNTIME_FAILED' });
  }
}
