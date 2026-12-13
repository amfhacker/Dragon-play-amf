import { handleTelegramBootstrap } from '../../server/telegramServerlessHandlers.ts';
import type { ServerlessRequest, ServerlessResponse } from '../../server/telegramServerlessHandlers.ts';
import { handleTelegramPlayerSession } from '../../server/telegramPlayerSessionHandlers.ts';
import { getSupabaseServerClient } from '../../server/adChainSupabaseStore.ts';
import { createSharedLeaderboardHandler } from '../../server/sharedLeaderboardHandlers.ts';

export default async function handler(req: ServerlessRequest, res: ServerlessResponse): Promise<void> {
  if (req.query?.dispatch === 'player-session') {
    await handleTelegramPlayerSession(req, res);
    return;
  }
  if (req.query?.dispatch === 'leaderboard') {
    const supabase = getSupabaseServerClient();
    if (!supabase) {
      res.status(503).json({ ok: false, code: 'SUPABASE_NOT_CONFIGURED' });
      return;
    }
    await createSharedLeaderboardHandler({ supabase })(req, res);
    return;
  }
  await handleTelegramBootstrap(req, res);
}
