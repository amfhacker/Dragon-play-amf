import type { Duck, GameState } from '../types/game.ts';
import { collectGameInventoryQuantities } from './gameInventory.ts';

export interface RelationalWalletRow {
  player_id: string;
  corn: number;
  stars: number;
  amf: number;
  alliance_coins: number;
  medals: number;
}

export interface RelationalDragonRow {
  id: string;
  player_id: string;
  name: string;
  skin: Duck['skin'];
  rarity: Duck['rarity'];
  level: number;
  custom_level: number;
  size_tier: NonNullable<Duck['sizeTier']>;
  gear: NonNullable<Duck['gear']>;
  aura: NonNullable<Duck['aura']>;
  skill_level: number;
  training_level: number;
  power_rating: number;
  slot_index: number | null;
  payload: Duck;
}

export interface RelationalInventoryRow {
  player_id: string;
  item_key: string;
  quantity: number;
  payload: Record<string, never>;
}

export interface RelationalGameRows {
  wallet: RelationalWalletRow;
  dragons: RelationalDragonRow[];
  inventory: RelationalInventoryRow[];
}

function toDragonRow(playerId: string, dragon: Duck): RelationalDragonRow {
  return {
    id: dragon.id,
    player_id: playerId,
    name: dragon.name,
    skin: dragon.skin,
    rarity: dragon.rarity,
    level: dragon.level,
    custom_level: dragon.customLevel,
    size_tier: dragon.sizeTier ?? 'NORMAL',
    gear: dragon.gear ?? 'none',
    aura: dragon.aura ?? 'auto',
    skill_level: dragon.skillLevel,
    training_level: dragon.trainingLevel ?? 0,
    power_rating: dragon.powerRating,
    slot_index: dragon.slotIndex,
    payload: dragon,
  };
}

export function buildRelationalGameRows(playerId: string, state: GameState): RelationalGameRows {
  const itemQuantities = collectGameInventoryQuantities(state);

  return {
    wallet: {
      player_id: playerId,
      corn: state.corn,
      stars: state.stars,
      amf: state.AMF,
      alliance_coins: state.pack.allianceCoins ?? 0,
      medals: state.stats.medals,
    },
    dragons: [...state.ducks, ...(state.customizedVault ?? [])].map((dragon) =>
      toDragonRow(playerId, dragon),
    ),
    inventory: [...itemQuantities.entries()].map(([item_key, quantity]) => ({
      player_id: playerId,
      item_key,
      quantity,
      payload: {},
    })),
  };
}
