import type { GameState } from '../types/game.ts';

/**
 * Derives the aggregate inventory table from canonical GameState fields.
 * Spatial/order data stays in eggs.grid and eggs.eggQueue; this map is only a count index.
 */
export function collectGameInventoryQuantities(state: GameState): Map<string, number> {
  const quantities = new Map<string, number>();
  const increment = (itemKey: string, quantity = 1) => {
    if (quantity > 0) quantities.set(itemKey, (quantities.get(itemKey) ?? 0) + quantity);
  };

  for (const cell of state.grid) {
    if (cell.item) increment(cell.item);
  }
  for (const item of state.eggQueue) increment(item);
  increment('breeding_eggs', state.breedingEggs ?? 0);
  increment('auto_merge_boosters', state.stats.autoMergeBoosters);
  increment('hammer_boosters', state.stats.hammerBoosters);
  increment('breed_speedup_6h', state.stats.breedSpeedup6h ?? 0);
  increment('breed_speedup_12h', state.stats.breedSpeedup12h ?? 0);
  increment('breed_speedup_24h', state.stats.breedSpeedup24h ?? 0);

  return quantities;
}
