import type { AuctionMarketSnapshot, DragonAuctionRecord, RealAllianceDirectoryItem } from '../types/game.ts';
import { getOrBootstrapLegacyTelegramSession } from './legacyTelegramSession.ts';

export type SocialSnapshot = {
  auctions: DragonAuctionRecord[];
  auctionMarkets: AuctionMarketSnapshot[];
  allianceDirectory: RealAllianceDirectoryItem[];
};

const EMPTY_SNAPSHOT: SocialSnapshot = { auctions: [], auctionMarkets: [], allianceDirectory: [] };

export function createSocialPersistenceService() {
  async function request(method: 'GET' | 'POST', snapshot?: SocialSnapshot) {
    const session = await getOrBootstrapLegacyTelegramSession();
    const response = await fetch('/api/legacy/social-state', {
      method,
      headers: {
        authorization: `Bearer ${session.sessionToken}`,
        ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
      },
      ...(method === 'POST' ? { body: JSON.stringify({ snapshot }) } : {}),
      signal: AbortSignal.timeout(method === 'POST' ? 15000 : 20000),
    });
    let payload: { ok?: boolean; code?: string; snapshot?: SocialSnapshot };
    try {
      payload = await response.json() as typeof payload;
    } catch {
      throw new Error(`SOCIAL_STATE_HTTP_${response.status}`);
    }
    if (!response.ok || !payload.ok) throw new Error(payload.code || `SOCIAL_STATE_HTTP_${response.status}`);
    return payload;
  }

  return {
    async load(playerId: string): Promise<SocialSnapshot> {
      const session = await getOrBootstrapLegacyTelegramSession();
      if (session.profileId !== playerId) throw new Error('PLAYER_SESSION_REQUIRED');
      const result = await request('GET');
      return result.snapshot ?? EMPTY_SNAPSHOT;
    },
    async save(playerId: string, snapshot: SocialSnapshot): Promise<void> {
      const session = await getOrBootstrapLegacyTelegramSession();
      if (session.profileId !== playerId) throw new Error('PLAYER_SESSION_REQUIRED');
      await request('POST', snapshot);
    },
  };
}

export function getSocialPersistenceService() {
  return createSocialPersistenceService();
}
