import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialGameState } from '../src/data/gameData.ts';
import type { Duck, GameState } from '../src/types/game.ts';
import { collectGameInventoryQuantities } from '../src/services/gameInventory.ts';
import { splitGameState } from '../src/services/relationalStateSections.ts';
import {
  restoreReadyWorkerGameState,
  restoreGameStateFromCoreSnapshot,
  type GameStateRestoreResult,
} from '../src/services/workerGameStateAdapter.ts';
import type { PlayerCoreStateSnapshot } from '../src/services/workerPlayerCoreState.ts';

const COMPLETE_DOMAINS = [
  'player-profile', 'wallet', 'owned-dragons', 'inventory', 'display-preferences',
  'versioned-json-sections', 'complete-egg-board-and-breeding-storage',
  'dragon-customization-vault-storage', 'server-authoritative-claims-and-progression',
  'market-and-escrow-domain-storage', 'alliance-and-competition-domain-storage',
  'react-game-state-round-trip-adapter',
];

function payloadFor(duck: Duck): Record<string, unknown> {
  return {
    maxLevel: duck.maxLevel,
    dmd: duck.dmd,
    dmdStored: duck.dmdStored,
    feedsProgress: duck.feedsProgress,
    feedsRequired: duck.feedsRequired,
    feedCost: duck.feedCost,
    feedClicksSinceReset: duck.feedClicksSinceReset ?? 0,
    costResetEndsAt: duck.costResetEndsAt ?? null,
    levelFeedsCompleted: duck.levelFeedsCompleted ?? false,
    breedingEndsAt: duck.breedingEndsAt ?? null,
    breedingNextLevel: duck.breedingNextLevel ?? null,
    lastBreedingEggAt: duck.lastBreedingEggAt ?? null,
    staked: duck.staked,
    stakeRatePerHour: duck.stakeRatePerHour,
    xl: duck.xl ?? false,
    unlockedAt: duck.unlockedAt,
    ...(duck.stakedItemId ? { stakedItemId: duck.stakedItemId } : {}),
  };
}

function rowFor(
  duck: Duck,
  collectionKind: 'ROSTER' | 'CUSTOMIZED_VAULT' = 'ROSTER',
  collectionPosition = 0,
) {
  return {
    id: duck.id,
    name: duck.name,
    skin: duck.skin,
    rarity: duck.rarity,
    level: duck.level,
    customLevel: duck.customLevel,
    sizeTier: duck.sizeTier ?? 'NORMAL',
    gear: duck.gear ?? 'none',
    aura: duck.aura ?? 'auto',
    skillLevel: duck.skillLevel,
    trainingLevel: duck.trainingLevel ?? 0,
    powerRating: duck.powerRating,
    collectionKind,
    collectionPosition,
    slotIndex: collectionKind === 'CUSTOMIZED_VAULT' ? null : duck.slotIndex,
    payload: payloadFor(duck),
  };
}

function fixture() {
  const state = createInitialGameState();
  const notificationPrefs = { enabled: true, auctions: false, feeding: true, events: false, tasks: true };
  const source: GameState = {
    ...state,
    username: 'RESTORE_FIXTURE_PLAYER',
    corn: 913,
    stars: 31,
    AMF: 4.01,
    notificationPrefs,
    pack: { ...state.pack, allianceCoins: 9 },
    stats: { ...state.stats, medals: 23 },
  };
  const sections = splitGameState(source);
  const snapshot = {
    schemaVersion: 2,
    stateVersion: 17,
    profile: { username: 'telegram-handle', firstName: 'Fixture' },
    wallet: { cornUnits: 913, starsUnits: 31, amfCents: 401, allianceCoinUnits: 9, medalUnits: 23 },
    dragons: source.ducks.map((duck, index) => rowFor(duck, 'ROSTER', index)),
    inventory: [...collectGameInventoryQuantities(source)].map(([itemKey, quantityUnits]) => ({
      itemKey,
      quantityUnits,
      payload: {},
    })),
    sections: Object.fromEntries(Object.entries(sections).map(([key, data]) => [key, {
      stateVersion: 1,
      schemaVersion: 1,
      data,
    }])),
    eggBoard: {
      status: 'ready',
      reasons: [],
      snapshot: {
        schemaVersion: 1,
        boardVersion: 1,
        updatedAt: 0,
        grid: sections.eggs.grid,
        eggQueue: sections.eggs.eggQueue,
        breedingEggs: sections.eggs.breedingEggs,
        luckyBreedingEggs: sections.eggs.luckyBreedingEggs,
      },
    },
    feedProgress: null,
    restoration: { status: 'ready', supportedDomains: COMPLETE_DOMAINS, missingDomains: [] },
    preferences: {
      muted: source.muted,
      hapticsEnabled: source.hapticsEnabled ?? false,
      dragonMotionEnabled: source.dragonMotionEnabled ?? false,
      notificationPrefs,
    },
  } as unknown as PlayerCoreStateSnapshot;
  return { source, snapshot };
}

function restore(snapshot: PlayerCoreStateSnapshot): GameStateRestoreResult {
  return restoreGameStateFromCoreSnapshot(snapshot);
}

test('adapter reconstructs a non-default synthetic snapshot and preserves all persistent sections', () => {
  const { source, snapshot } = fixture();
  const result = restore(snapshot);

  assert.equal(result.kind, 'ready');
  if (result.kind !== 'ready') return;
  assert.equal(result.state.corn, 913);
  assert.equal(result.state.stars, 31);
  assert.equal(result.state.AMF, 4.01);
  assert.equal(result.state.username, 'RESTORE_FIXTURE_PLAYER');
  assert.deepEqual(result.state.ducks.map((duck, index) => rowFor(duck, 'ROSTER', index)), snapshot.dragons);
  assert.deepEqual(result.state.customizedVault, []);
  assert.deepEqual(splitGameState(result.state), splitGameState(source));
  assert.deepEqual(result.state.wallet, { connected: false, address: '' });
  assert.equal(result.state.lastSavedAt, 0);
});

test('adapter maps the canonical D1 egg board over a stale JSON eggs projection', () => {
  const { source, snapshot } = fixture();
  const eggsSection = snapshot.sections.eggs;
  const eggsData = eggsSection?.data as Record<string, unknown>;
  const grid = eggsData.grid as Array<Record<string, unknown>>;
  const changedGrid = grid.map((cell) => ({ ...cell }));
  const eggOne = changedGrid[6]?.item;
  changedGrid[6] = { ...changedGrid[6], item: changedGrid[8]?.item };
  changedGrid[8] = { ...changedGrid[8], item: eggOne };
  const staleProjection = {
    ...snapshot,
    sections: {
      ...snapshot.sections,
      eggs: { ...eggsSection, data: { ...eggsData, grid: changedGrid } },
    },
  } as PlayerCoreStateSnapshot;

  const result = restore(staleProjection);
  assert.equal(result.kind, 'ready');
  if (result.kind === 'ready') {
    assert.deepEqual(result.state.grid, source.grid);
    assert.deepEqual(result.state.eggQueue, source.eggQueue);
  }
});

test('adapter keeps restoration partial when the canonical egg board is missing', () => {
  const { snapshot } = fixture();
  const { eggBoard: _eggBoard, ...withoutBoard } = snapshot;
  assert.deepEqual(restore(withoutBoard as PlayerCoreStateSnapshot), {
    kind: 'partial', missingDomains: ['canonical-egg-board-missing'],
  });
});

test('React restore gate returns GameState only for a complete snapshot and preserves partial status', () => {
  const { source, snapshot } = fixture();
  const ready = restoreReadyWorkerGameState({ kind: 'ready', snapshot });
  assert.equal(ready.kind, 'ready');
  if (ready.kind === 'ready') assert.deepEqual(splitGameState(ready.state), splitGameState(source));

  const partial = restoreReadyWorkerGameState({ kind: 'partial', missingDomains: ['market-storage'] });
  assert.deepEqual(partial, { kind: 'partial', missingDomains: ['market-storage'] });
  assert.deepEqual(restoreReadyWorkerGameState({ kind: 'unauthenticated' }), { kind: 'unauthenticated' });
});

test('adapter separates customized vault rows from roster by collectionKind', () => {
  const { snapshot } = fixture();
  const vaultDragon = { ...createInitialGameState().ducks[0], id: 'vault-dragon', customLevel: 10, slotIndex: null };
  const changed = {
    ...snapshot,
    dragons: [...snapshot.dragons, rowFor(vaultDragon, 'CUSTOMIZED_VAULT', 0)],
  } as PlayerCoreStateSnapshot;
  const result = restore(changed);

  assert.equal(result.kind, 'ready');
  if (result.kind === 'ready') {
    assert.equal(result.state.ducks.length, snapshot.dragons.length);
    assert.equal(result.state.customizedVault?.length, 1);
    assert.equal(result.state.customizedVault?.[0]?.id, 'vault-dragon');
  }
});

test('adapter restores roster order from collectionPosition, independent of DTO row order', () => {
  const { snapshot } = fixture();
  const shuffled = { ...snapshot, dragons: [...snapshot.dragons].reverse() } as PlayerCoreStateSnapshot;
  const result = restore(shuffled);

  assert.equal(result.kind, 'ready');
  if (result.kind === 'ready') {
    assert.deepEqual(result.state.ducks.map((dragon) => dragon.id), snapshot.dragons.map((dragon) => dragon.id));
  }
});

test('adapter keeps unpositioned legacy collections partial and rejects duplicate positions', () => {
  const { snapshot } = fixture();
  const legacyRows = snapshot.dragons.map(({ collectionPosition: _position, ...dragon }) => dragon);
  const legacy = { ...snapshot, dragons: legacyRows } as PlayerCoreStateSnapshot;
  assert.deepEqual(restore(legacy), {
    kind: 'partial',
    missingDomains: ['dragon-roster-order-not-persisted'],
  });

  const duplicate = {
    ...snapshot,
    dragons: [snapshot.dragons[0], { ...snapshot.dragons[1], collectionPosition: snapshot.dragons[0].collectionPosition }, ...snapshot.dragons.slice(2)],
  } as PlayerCoreStateSnapshot;
  assert.deepEqual(restore(duplicate), { kind: 'invalid', reason: 'duplicate-dragon-collection-position' });
});

test('adapter refuses partial snapshots and missing canonical sections without producing a base state', () => {
  const { snapshot } = fixture();
  const partial = {
    ...snapshot,
    restoration: { status: 'partial', supportedDomains: COMPLETE_DOMAINS, missingDomains: ['egg-board'] },
  } as unknown as PlayerCoreStateSnapshot;
  const missingEggs = {
    ...snapshot,
    sections: Object.fromEntries(Object.entries(snapshot.sections).filter(([key]) => key !== 'eggs')),
  } as PlayerCoreStateSnapshot;

  assert.equal(restore(partial).kind, 'partial');
  assert.deepEqual(restore(missingEggs), { kind: 'partial', missingDomains: ['section:eggs'] });
});

test('adapter refuses ready when the server omits the React round-trip capability', () => {
  const { snapshot } = fixture();
  const withoutAdapter = {
    ...snapshot,
    restoration: {
      ...snapshot.restoration,
      supportedDomains: COMPLETE_DOMAINS.filter((domain) => domain !== 'react-game-state-round-trip-adapter'),
    },
  } as PlayerCoreStateSnapshot;

  const result = restore(withoutAdapter);
  assert.equal(result.kind, 'partial');
  if (result.kind === 'partial') assert.ok(result.missingDomains.includes('react-game-state-round-trip-adapter'));
});

test('adapter refuses inventory it cannot represent in GameState and unclassified dragons', () => {
  const { snapshot } = fixture();
  const inventory = { ...snapshot, inventory: [{ itemKey: 'mystery_inventory_item', quantityUnits: 1, payload: {} }] } as PlayerCoreStateSnapshot;
  const unclassified = {
    ...snapshot,
    dragons: [{ ...snapshot.dragons[0], collectionKind: 'UNCLASSIFIED' }],
  } as PlayerCoreStateSnapshot;

  assert.deepEqual(restore(inventory), { kind: 'partial', missingDomains: ['inventory-item-game-state-mapping'] });
  assert.deepEqual(restore(unclassified), { kind: 'partial', missingDomains: ['dragon-collection-classification'] });
});

test('adapter validates the canonical inventory count index without replacing grid or queue order', () => {
  const { source, snapshot } = fixture();
  const missing = { ...snapshot, inventory: snapshot.inventory.slice(1) } as PlayerCoreStateSnapshot;
  const mismatch = {
    ...snapshot,
    inventory: snapshot.inventory.map((item, index) => index === 0 ? { ...item, quantityUnits: Number(item.quantityUnits) + 1 } : item),
  } as PlayerCoreStateSnapshot;
  const payload = {
    ...snapshot,
    inventory: snapshot.inventory.map((item, index) => index === 0 ? { ...item, payload: { custom: true } } : item),
  } as PlayerCoreStateSnapshot;
  const duplicate = {
    ...snapshot,
    inventory: [...snapshot.inventory, snapshot.inventory[0]],
  } as PlayerCoreStateSnapshot;

  assert.deepEqual(restore(missing), { kind: 'partial', missingDomains: ['inventory-game-state-records'] });
  assert.deepEqual(restore(mismatch), { kind: 'invalid', reason: 'inventory-game-state-conflict' });
  assert.deepEqual(restore(payload), { kind: 'partial', missingDomains: ['inventory-payload-game-state-mapping'] });
  assert.deepEqual(restore(duplicate), { kind: 'invalid', reason: 'duplicate-inventory-item-key' });

  const restored = restore(snapshot);
  assert.equal(restored.kind, 'ready');
  if (restored.kind === 'ready') {
    assert.deepEqual(restored.state.grid, source.grid);
    assert.deepEqual(restored.state.eggQueue, source.eggQueue);
  }
});

test('adapter rejects incomplete dragon payloads, conflicting settings, and wallet-section balances', () => {
  const { snapshot } = fixture();
  const firstDragon = snapshot.dragons[0] as Record<string, unknown>;
  const payload = { ...(firstDragon.payload as Record<string, unknown>) };
  delete payload.feedCost;
  const missingDuckField = {
    ...snapshot,
    dragons: [{ ...firstDragon, payload }, ...snapshot.dragons.slice(1)],
  } as PlayerCoreStateSnapshot;
  const settings = snapshot.sections.settings;
  const conflictingSettings = {
    ...snapshot,
    sections: {
      ...snapshot.sections,
      settings: { ...settings, data: { ...(settings?.data as Record<string, unknown>), muted: true } },
    },
  } as PlayerCoreStateSnapshot;
  const conflictingWallet = {
    ...snapshot,
    wallet: { ...snapshot.wallet, medalUnits: snapshot.wallet.medalUnits + 1 },
  } as PlayerCoreStateSnapshot;

  assert.deepEqual(restore(missingDuckField), { kind: 'invalid', reason: 'invalid-dragon-record' });
  assert.deepEqual(restore(conflictingSettings), { kind: 'invalid', reason: 'settings-preferences-conflict' });
  assert.deepEqual(restore(conflictingWallet), { kind: 'invalid', reason: 'wallet-section-balance-conflict' });
});
