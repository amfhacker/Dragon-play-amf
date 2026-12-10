import { handleLegacyPlayerStateGet, handleLegacyPlayerStateSave } from '../../server/legacyPlayerStateHandlers.ts';
import type { TelegramPlayerSessionRequest, TelegramPlayerSessionResponse } from '../../server/telegramPlayerSessionHandlers.ts';

export default function handler(req: TelegramPlayerSessionRequest, res: TelegramPlayerSessionResponse) {
  return req.method?.toUpperCase() === 'GET'
    ? handleLegacyPlayerStateGet(req, res)
    : handleLegacyPlayerStateSave(req, res);
}
