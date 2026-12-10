import { handleTelegramBootstrap } from '../../server/telegramServerlessHandlers.ts';
import type { ServerlessRequest, ServerlessResponse } from '../../server/telegramServerlessHandlers.ts';
import { handleTelegramPlayerSession } from '../../server/telegramPlayerSessionHandlers.ts';

export default async function handler(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (req.query?.dispatch === 'player-session') {
    await handleTelegramPlayerSession(req, res);
    return;
  }
  await handleTelegramBootstrap(req, res);
}
