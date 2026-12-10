import type { GameState } from '../types/game.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  buildRelationalGameRows,
  type RelationalDragonRow,
  type RelationalGameRows,
  type RelationalInventoryRow,
  type RelationalWalletRow,
} from './relationalGameState.ts';
import {
  buildRelationalMissionRows,
  type RelationalMissionRows,
  type RelationalPlayerMissionRow,
} from './relationalMissionState.ts';

export interface RelationalGameRepository {
  load: (playerId: string) => Promise<RelationalGameRows | null>;
  upsertWallet: (row: RelationalWalletRow) => Promise<void>;
  replaceDragons: (playerId: string, rows: RelationalDragonRow[]) => Promise<void>;
  replaceInventory: (playerId: string, rows: RelationalInventoryRow[]) => Promise<void>;
  replacePlayerMissions: (playerId: string, rows: RelationalPlayerMissionRow[]) => Promise<void>;
}

export type RelationalCoreResult =
  | { kind: 'unavailable'; reason: 'NO_PLAYER' }
  | { kind: 'empty' }
  | { kind: 'loaded'; rows: RelationalGameRows }
  | { kind: 'saved' };

export function createRelationalGameService(repository: RelationalGameRepository) {
  return {
    async loadCore(playerId: string | null): Promise<RelationalCoreResult> {
      if (!playerId) return { kind: 'unavailable', reason: 'NO_PLAYER' };
      const rows = await repository.load(playerId);
      return rows ? { kind: 'loaded', rows } : { kind: 'empty' };
    },

    async saveCore(playerId: string | null, state: GameState): Promise<RelationalCoreResult> {
      if (!playerId) return { kind: 'unavailable', reason: 'NO_PLAYER' };
      const rows = buildRelationalGameRows(playerId, state);
      await repository.upsertWallet(rows.wallet);
      await repository.replaceDragons(playerId, rows.dragons);
      await repository.replaceInventory(playerId, rows.inventory);
      return { kind: 'saved' };
    },

    async saveMissions(playerId: string | null, state: GameState): Promise<RelationalCoreResult> {
      if (!playerId) return { kind: 'unavailable', reason: 'NO_PLAYER' };
      const rows: RelationalMissionRows = buildRelationalMissionRows(playerId, state);
      await repository.replacePlayerMissions(playerId, rows.playerMissions);
      return { kind: 'saved' };
    },
  };
}

type RelationalWalletDbRow = RelationalWalletRow;
type RelationalDragonDbRow = RelationalDragonRow;
type RelationalInventoryDbRow = RelationalInventoryRow;

export function createSupabaseRelationalRepository(client: SupabaseClient): RelationalGameRepository {
  return {
    async load(playerId) {
      const [walletResult, dragonsResult, inventoryResult] = await Promise.all([
        client.from('player_wallets').select('player_id,corn,stars,amf,alliance_coins,medals').eq('player_id', playerId).maybeSingle(),
        client.from('dragons').select('id,player_id,name,skin,rarity,level,custom_level,size_tier,gear,aura,skill_level,training_level,power_rating,slot_index,payload').eq('player_id', playerId),
        client.from('inventory').select('player_id,item_key,quantity,payload').eq('player_id', playerId),
      ]);
      if (walletResult.error) throw walletResult.error;
      if (dragonsResult.error) throw dragonsResult.error;
      if (inventoryResult.error) throw inventoryResult.error;
      if (!walletResult.data) return null;
      return {
        wallet: walletResult.data as RelationalWalletDbRow,
        dragons: (dragonsResult.data ?? []) as RelationalDragonDbRow[],
        inventory: (inventoryResult.data ?? []) as RelationalInventoryDbRow[],
      };
    },

    async upsertWallet(row) {
      const { error } = await client.from('player_wallets').upsert(row, { onConflict: 'player_id' });
      if (error) throw error;
    },

    async replaceDragons(playerId, rows) {
      const { error: deleteError } = await client.from('dragons').delete().eq('player_id', playerId);
      if (deleteError) throw deleteError;
      if (!rows.length) return;
      const { error: insertError } = await client.from('dragons').insert(rows);
      if (insertError) throw insertError;
    },

    async replaceInventory(playerId, rows) {
      const { error: deleteError } = await client.from('inventory').delete().eq('player_id', playerId);
      if (deleteError) throw deleteError;
      if (!rows.length) return;
      const { error: insertError } = await client.from('inventory').insert(rows);
      if (insertError) throw insertError;
    },

    async replacePlayerMissions(playerId, rows) {
      const { error: deleteError } = await client.from('player_missions').delete().eq('player_id', playerId);
      if (deleteError) throw deleteError;
      if (!rows.length) return;
      const { error: insertError } = await client.from('player_missions').insert(rows);
      if (insertError) throw insertError;
    },
  };
}

export function getRelationalGameService() {
  return null;
}
