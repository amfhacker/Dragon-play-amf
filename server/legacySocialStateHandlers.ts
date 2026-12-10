import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseServerClient } from './adChainSupabaseStore.ts';
import { bearerToken, PlayerAppSessionError, verifyPlayerAppSession } from './playerAppSession.ts';
import type { TelegramPlayerSessionRequest, TelegramPlayerSessionResponse } from './telegramPlayerSessionHandlers.ts';

const EMPTY_SOCIAL = { auctions: [], auctionMarkets: [], allianceDirectory: [] };
const MAX_SOCIAL_BYTES = 500_000;

function sessionPlayerId(req: TelegramPlayerSessionRequest): string {
  const token = bearerToken(req.headers);
  if (!token) throw new PlayerAppSessionError();
  return verifyPlayerAppSession(token).sub;
}

function getAdminClient(res: TelegramPlayerSessionResponse): SupabaseClient | null {
  const client = getSupabaseServerClient();
  if (!client) res.status(503).json({ ok: false, code: 'SUPABASE_NOT_CONFIGURED' });
  return client;
}

export async function handleLegacySocialState(
  req: TelegramPlayerSessionRequest,
  res: TelegramPlayerSessionResponse,
): Promise<void> {
  const method = req.method?.toUpperCase() ?? 'GET';
  if (method !== 'GET' && method !== 'POST') {
    res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED' });
    return;
  }
  let playerId: string;
  try {
    playerId = sessionPlayerId(req);
  } catch (error) {
    res.status(401).json({ ok: false, code: error instanceof PlayerAppSessionError ? error.code : 'INVALID_PLAYER_SESSION' });
    return;
  }
  const client = getAdminClient(res);
  if (!client) return;

  if (method === 'GET') {
    const { data, error } = await client
      .from('player_social_state')
      .select('auctions,auction_markets,alliance_directory')
      .eq('player_id', playerId)
      .maybeSingle();
    if (error) {
      res.status(503).json({ ok: false, code: 'SOCIAL_STATE_LOAD_FAILED' });
      return;
    }
    res.json({ ok: true, snapshot: data ? {
      auctions: data.auctions ?? [],
      auctionMarkets: data.auction_markets ?? [],
      allianceDirectory: data.alliance_directory ?? [],
    } : EMPTY_SOCIAL });
    return;
  }

  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? req.body as Record<string, unknown>
    : {};
  const snapshot = body.snapshot && typeof body.snapshot === 'object' && !Array.isArray(body.snapshot)
    ? body.snapshot as Record<string, unknown>
    : null;
  if (!snapshot || !Array.isArray(snapshot.auctions) || !Array.isArray(snapshot.auctionMarkets)
      || !Array.isArray(snapshot.allianceDirectory)) {
    res.status(400).json({ ok: false, code: 'INVALID_SOCIAL_STATE' });
    return;
  }
  const savedSnapshot = {
    auctions: snapshot.auctions.slice(0, 60),
    auction_markets: snapshot.auctionMarkets.slice(0, 12),
    alliance_directory: snapshot.allianceDirectory.slice(0, 60),
    updated_at: new Date().toISOString(),
  };
  if (Buffer.byteLength(JSON.stringify(savedSnapshot), 'utf8') > MAX_SOCIAL_BYTES) {
    res.status(413).json({ ok: false, code: 'SOCIAL_STATE_TOO_LARGE' });
    return;
  }
  const { error } = await client.from('player_social_state').upsert({
    player_id: playerId,
    ...savedSnapshot,
  }, { onConflict: 'player_id' });
  if (error) {
    res.status(503).json({ ok: false, code: 'SOCIAL_STATE_SAVE_FAILED' });
    return;
  }
  res.json({ ok: true });
}
