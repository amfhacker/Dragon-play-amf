import { handleLegacySocialState } from '../../server/legacySocialStateHandlers.ts';
import type { TelegramPlayerSessionRequest, TelegramPlayerSessionResponse } from '../../server/telegramPlayerSessionHandlers.ts';

export default function handler(req: TelegramPlayerSessionRequest, res: TelegramPlayerSessionResponse) {
  return handleLegacySocialState(req, res);
}
