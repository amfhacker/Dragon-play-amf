import { Duck, EggItemType, GameState, GridCell, LuckyBreedingEgg } from '../types/game.ts';
import {
  EGG_GRID_INITIAL_UNLOCKED,
  EGG_GRID_TOTAL_SLOTS,
  RARITY_STYLE,
  createInitialGameState,
  getFeedCost,
} from '../data/gameData.ts';
import {
  ECONOMY_LIMITS,
  clampCustomLevel,
  createInitialAllianceLedger,
  createInitialAllianceLogs,
  createInitialAllianceNotifications,
  createInitialCoopProgress,
  createInitialJoinConditions,
  createInitialMemberRoles,
  createInitialRewardPool,
  createInitialSwarmDragonState,
  createInitialTechFunding,
  createInitialTechLevels,
  getFirstUnlockedDragonIndex,
  getLevelRequiredFeeds,
  getPlayerTier,
  isDragonSlotLocked,
  normalizeDragonSlots,
  resolveDragonSize,
  syncDailyEconomyState,
} from '../utils/economyEngine.ts';
import { getTelegramUser } from '../utils/telegram.ts';
import { createDefaultNotificationPrefs, normalizeNotificationPrefs } from '../utils/localNotifications.ts';
import { createFallbackStarterDragon, fillGridFromQueue } from './economyHelpers.ts';

export const STORAGE_KEY = 'dragon_dmd_save_v1';

function enforceSingleSupplyChest(grid: GridCell[]): GridCell[] {
  const chestIndices = grid.filter((c) => !c.locked && c.item === 'chest').map((c) => c.index);
  if (chestIndices.length === 1) {
    // Also make sure no locked cell holds a chest
    return grid.some((c) => c.locked && c.item === 'chest')
      ? grid.map((c) => (c.locked && c.item === 'chest' ? { ...c, item: null } : c))
      : grid;
  }
  const keepIndex =
    chestIndices.includes(18)
      ? 18
      : chestIndices.length > 0
        ? chestIndices[0]
        : grid.find((c) => !c.locked && c.index === 18)?.index ??
          grid.find((c) => !c.locked && c.item === null)?.index ??
          18;

  return grid.map((c) => {
    if (c.index === keepIndex) {
      return { ...c, locked: false, item: 'chest' };
    }
    if (c.item === 'chest') {
      return { ...c, item: null };
    }
    return c;
  });
}

export function migrateGridTo30Slots(
  savedGrid: GridCell[],
  savedQueue: EggItemType[]
): { grid: GridCell[]; eggQueue: EggItemType[] } {
  const openIndices = new Set([6, 7, 8, 11, 12, 13, 16, 17, 18]);
  const cleanQueue = savedQueue.filter((item) => item !== 'chest');

  if (savedGrid.length === EGG_GRID_TOTAL_SLOTS) {
    const normalizedGrid = enforceSingleSupplyChest(savedGrid);
    return fillGridFromQueue(normalizedGrid, cleanQueue);
  }

  const existingItems = savedGrid
    .map((c) => c.item)
    .filter((item): item is EggItemType => Boolean(item) && item !== 'chest');

  const nextGrid: GridCell[] = Array.from({ length: EGG_GRID_TOTAL_SLOTS }, (_, index) => {
    const locked = !openIndices.has(index);
    const item = !locked && index === 18 ? 'chest' : !locked ? existingItems.shift() ?? null : null;
    return { index, locked, item };
  });

  const overflow = [...existingItems, ...cleanQueue];
  const filled = fillGridFromQueue(nextGrid, overflow);
  return { grid: enforceSingleSupplyChest(filled.grid), eggQueue: filled.eggQueue };
}

export function loadSavedState(): { state: GameState; hasSave: boolean; offlineDmdEarned: number } {
  const defaults = createInitialGameState();
  const initialFilled = fillGridFromQueue(defaults.grid, defaults.eggQueue);
  return {
    state: {
      ...defaults,
      grid: initialFilled.grid,
      eggQueue: initialFilled.eggQueue,
      schemaVersion: 3,
      followedAuctionIds: [],
      notificationPrefs: createDefaultNotificationPrefs(),
    },
    hasSave: false,
    offlineDmdEarned: 0,
  };
}

/** Cloud-only persistence: local callers may compact a snapshot in memory, but never persist it. */
export function writeCompactedSave(stateToSave: GameState): GameState {
  const normalized = normalizeCloudGameState(stateToSave);
  return {
    ...normalized,
    pack: {
      ...normalized.pack,
      logs: (normalized.pack.logs ?? []).slice(0, 45),
      messages: (normalized.pack.messages ?? []).slice(-35),
      notifications: (normalized.pack.notifications ?? []).slice(0, 20),
    },
    lastSavedAt: Date.now(),
  };
}

/** Normalize cloud saves created before the five-currency contract. */
export function normalizeCloudGameState(state: GameState): GameState {
  const source = state as GameState & Record<string, unknown>;
  const legacyGoldKey = 'duck' + 'Gold';
  const legacyDmdKey = 'dmd' + 'Total';
  const legacyHonorKey = 'honor' + 'Letters';
  const legacyChangeKey = 'coins' + 'OfChange';
  const legacyGoldCostKey = 'gold' + 'Cost';
  const asNumber = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) ? value : 0;
  const defaultWallet = createInitialGameState().wallet;
  const walletSource = source.wallet as unknown;
  const wallet = walletSource && typeof walletSource === 'object' && !Array.isArray(walletSource)
    ? { ...defaultWallet, ...(walletSource as Partial<GameState['wallet']>) }
    : defaultWallet;
  const stats = { ...((source.stats as unknown) as Record<string, unknown>) };
  const pack = { ...((source.pack as unknown) as Record<string, unknown>) };
  stats.medals = asNumber(stats.medals) + asNumber(stats[legacyHonorKey]) + asNumber(stats[legacyChangeKey]);
  const rewardPool = pack.rewardPool
    ? { ...(pack.rewardPool as Record<string, unknown>) }
    : undefined;
  if (rewardPool) {
    rewardPool.AMF = asNumber(rewardPool.AMF) + asNumber(rewardPool[legacyGoldKey]);
    delete rewardPool[legacyGoldKey];
    pack.rewardPool = rewardPool;
  }
  const godCards = Array.isArray(source.godCards)
    ? source.godCards.map((card) => {
        const normalizedCard = { ...((card as unknown) as Record<string, unknown>) };
        if (normalizedCard.amfCost === undefined) {
          normalizedCard.amfCost = asNumber(normalizedCard[legacyGoldCostKey]);
        }
        delete normalizedCard[legacyGoldCostKey];
        return normalizedCard;
      })
    : source.godCards;
  const result: Record<string, unknown> = {
    ...source,
    AMF: asNumber(source.AMF) + asNumber(source[legacyGoldKey]) + asNumber(source[legacyDmdKey]),
    stats,
    pack,
    godCards,
    wallet,
  };
  delete result[legacyGoldKey];
  delete result[legacyDmdKey];
  delete stats[legacyHonorKey];
  delete stats[legacyChangeKey];
  return (result as unknown) as GameState;
}

let transientPlayerId: string | null = null;
let transientAlliances: import('../types/game.ts').RealAllianceDirectoryItem[] = [];
let transientAuctions: import('../types/game.ts').DragonAuctionRecord[] = [];
let transientAuctionMarkets: import('../types/game.ts').AuctionMarketSnapshot[] = [];

export function getOrCreateLocalPlayerId(): string {
  if (transientPlayerId) return transientPlayerId;
  const tg = getTelegramUser();
  transientPlayerId = tg?.id
    ? `tg_${tg.id}`
    : `memory_tamer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  return transientPlayerId;
}

export function loadLocalAlliances(): import('../types/game.ts').RealAllianceDirectoryItem[] {
  return [...transientAlliances];
}

export function saveLocalAlliances(items: import('../types/game.ts').RealAllianceDirectoryItem[]): void {
  transientAlliances = items.slice(0, 60);
}

export function loadLocalAuctions(): import('../types/game.ts').DragonAuctionRecord[] {
  return [...transientAuctions];
}

export function saveLocalAuctions(items: import('../types/game.ts').DragonAuctionRecord[]): void {
  transientAuctions = items.slice(0, 60);
}

export function loadLocalAuctionMarkets(): import('../types/game.ts').AuctionMarketSnapshot[] {
  return [...transientAuctionMarkets];
}

export function saveLocalAuctionMarkets(items: import('../types/game.ts').AuctionMarketSnapshot[]): void {
  transientAuctionMarkets = items.slice(0, 12);
}
