import { handleTelegramPlayerSession } from '../../server/telegramPlayerSessionHandlers.ts';
import type { TelegramPlayerSessionRequest, TelegramPlayerSessionResponse } from '../../server/telegramPlayerSessionHandlers.ts';

export default function handler(req: TelegramPlayerSessionRequest, res: TelegramPlayerSessionResponse) {
  return handleTelegramPlayerSession(req, res);
}
