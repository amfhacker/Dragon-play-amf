import { getSupabaseServerClient } from '../../server/adChainSupabaseStore.ts';
import { createSharedLeaderboardHandler, type SharedLeaderboardRequest, type SharedLeaderboardResponse } from '../../server/sharedLeaderboardHandlers.ts';

export default async function handler(req: SharedLeaderboardRequest, res: SharedLeaderboardResponse): Promise<void> {
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    res.status(503).json({ ok: false, code: 'SUPABASE_NOT_CONFIGURED' });
    return;
  }
  await createSharedLeaderboardHandler({ supabase })(req, res);
}
