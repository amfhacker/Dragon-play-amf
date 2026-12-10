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

export default async function handler(req: TelegramPlayerSessionRequest, res: TelegramPlayerSessionResponse) {
  let playerStateHandlers;
  try {
    playerStateHandlers = await import('../../server/legacyPlayerStateHandlers.ts');
  } catch (error) {
    console.error('[player-state-api] handler import failed', {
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
