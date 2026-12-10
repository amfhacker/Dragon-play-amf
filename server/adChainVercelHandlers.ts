import { createAdChainHandlers } from './adChainServerlessHandlers.ts';
import { createSupabaseAdChainStore, getSupabaseServerClient } from './adChainSupabaseStore.ts';
import type { AdChainServerlessRequest, AdChainServerlessResponse } from './adChainServerlessHandlers.ts';
import { PlayerAppSessionError, bearerToken, verifyPlayerAppSession } from './playerAppSession.ts';
import { withServerResolvedPlayer } from './playerIdentity.ts';

async function run(
  operation: 'get' | 'start' | 'watch' | 'claim',
  req: AdChainServerlessRequest,
  res: AdChainServerlessResponse,
) {
  const supabase = getSupabaseServerClient();
  if (!supabase) {
    return res.status(503).json({ ok: false, code: 'SUPABASE_NOT_CONFIGURED' });
  }

  try {
    const token = bearerToken(req.headers);
    if (!token) return res.status(401).json({ ok: false, code: 'MISSING_AUTHORIZATION' });
    const claims = verifyPlayerAppSession(token);
    const securedRequest = withServerResolvedPlayer(req, claims.sub);
    const store = createSupabaseAdChainStore(supabase);
    return createAdChainHandlers(store)[operation](securedRequest, res);
  } catch (error) {
    if (error instanceof PlayerAppSessionError) {
      const status = error.code === 'SESSION_SIGNING_NOT_CONFIGURED' ? 503 : 401;
      return res.status(status).json({ ok: false, code: error.code });
    }
    return res.status(500).json({ ok: false, code: 'PLAYER_IDENTITY_LOOKUP_FAILED' });
  }
}

export function handleAdChainGet(req: AdChainServerlessRequest, res: AdChainServerlessResponse) {
  return run('get', req, res);
}

export function handleAdChainStart(req: AdChainServerlessRequest, res: AdChainServerlessResponse) {
  return run('start', req, res);
}

export function handleAdChainWatch(req: AdChainServerlessRequest, res: AdChainServerlessResponse) {
  return run('watch', req, res);
}

export function handleAdChainClaim(req: AdChainServerlessRequest, res: AdChainServerlessResponse) {
  return run('claim', req, res);
}
