import type { SupabaseClient } from '@supabase/supabase-js';
import type { AuctionMarketSnapshot, DragonAuctionRecord, RealAllianceDirectoryItem } from '../types/game.ts';
import { getSupabaseBrowserClient } from './supabaseClient.ts';

export type SocialSnapshot = {
  auctions: DragonAuctionRecord[];
  auctionMarkets: AuctionMarketSnapshot[];
  allianceDirectory: RealAllianceDirectoryItem[];
};

const EMPTY_SNAPSHOT: SocialSnapshot = { auctions: [], auctionMarkets: [], allianceDirectory: [] };

export function createSocialPersistenceService(client: SupabaseClient) {
  return {
    async load(playerId: string): Promise<SocialSnapshot> {
      const { data, error } = await client
        .from('player_social_state')
        .select('auctions,auction_markets,alliance_directory')
        .eq('player_id', playerId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return EMPTY_SNAPSHOT;
      return {
        auctions: (data.auctions ?? []) as DragonAuctionRecord[],
        auctionMarkets: (data.auction_markets ?? []) as AuctionMarketSnapshot[],
        allianceDirectory: (data.alliance_directory ?? []) as RealAllianceDirectoryItem[],
      };
    },
    async save(playerId: string, snapshot: SocialSnapshot): Promise<void> {
      const { error } = await client.from('player_social_state').upsert({
        player_id: playerId,
        auctions: snapshot.auctions.slice(0, 60),
        auction_markets: snapshot.auctionMarkets.slice(0, 12),
        alliance_directory: snapshot.allianceDirectory.slice(0, 60),
        updated_at: new Date().toISOString(),
      }, { onConflict: 'player_id' });
      if (error) throw error;
    },
  };
}

export function getSocialPersistenceService() {
  const client = getSupabaseBrowserClient();
  return client ? createSocialPersistenceService(client) : null;
}
