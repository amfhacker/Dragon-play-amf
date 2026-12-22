import type { GameState, Duck, DragonSize, DuckGearId, DuckAuraId, DuckSkinId, Rarity } from '../types/game.ts';
import type { PlayerCoreStateReadResult, PlayerCoreStateSnapshot } from './workerPlayerCoreState.ts';
import { isCanonicalPlayerSection } from '../../workers/api/db/playerSectionSchemas.ts';
import { collectGameInventoryQuantities } from './gameInventory.ts';
import { eggBoardReadResultToSection } from './relationalStateSections.ts';

const SECTION_KEYS = [
  'profile', 'eggs', 'content', 'market', 'alliance', 'competition', 'stats', 'settings',
] as const;
const REQUIRED_RESTORE_DOMAINS = [
  'player-profile', 'wallet', 'owned-dragons', 'inventory', 'display-preferences',
  'versioned-json-sections', 'complete-egg-board-and-breeding-storage',
  'dragon-customization-vault-storage', 'server-authoritative-claims-and-progression',
  'market-and-escrow-domain-storage', 'alliance-and-competition-domain-storage',
  'react-game-state-round-trip-adapter',
] as const;

type SectionKey = (typeof SECTION_KEYS)[number];
type RecordValue = Record<string, unknown>;

const SKINS = new Set<DuckSkinId>([
  'aqua', 'lilac', 'classic', 'dj', 'cupid', 'pumpkin', 'gamer', 'skeleton', 'bride', 'cool',
  'pharaoh', 'royal', 'coffee', 'ninja',
]);
const RARITIES = new Set<Rarity>(['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY']);
const SIZES = new Set<DragonSize>(['NORMAL', 'XL', 'XXL']);
const GEARS = new Set<DuckGearId>(['none', 'crown', 'helmet', 'shades', 'wings']);
const AURAS = new Set<DuckAuraId>(['auto', 'gold', 'flame', 'emerald']);
const DRAGON_KEYS = new Set([
  'id', 'name', 'skin', 'rarity', 'level', 'customLevel', 'sizeTier', 'gear', 'aura', 'skillLevel',
  'trainingLevel', 'powerRating', 'collectionKind', 'collectionPosition', 'slotIndex', 'payload',
]);
const DRAGON_PAYLOAD_KEYS = new Set([
  'maxLevel', 'dmd', 'dmdStored', 'feedsProgress', 'feedsRequired', 'feedCost', 'feedClicksSinceReset',
  'costResetEndsAt', 'levelFeedsCompleted', 'breedingEndsAt', 'breedingNextLevel', 'lastBreedingEggAt',
  'staked', 'stakeRatePerHour', 'stakedItemId', 'xl', 'unlockedAt',
]);
const REQUIRED_DRAGON_PAYLOAD_KEYS = [
  'maxLevel', 'dmd', 'dmdStored', 'feedsProgress', 'feedsRequired', 'feedCost', 'feedClicksSinceReset',
  'costResetEndsAt', 'levelFeedsCompleted', 'breedingEndsAt', 'breedingNextLevel', 'lastBreedingEggAt',
  'staked', 'stakeRatePerHour', 'xl', 'unlockedAt',
] as const;

export type GameStateRestoreResult =
  | { kind: 'ready'; state: GameState }
  | { kind: 'partial'; missingDomains: string[] }
  | { kind: 'invalid'; reason: string };

export type WorkerGameStateRestoreResult = GameStateRestoreResult
  | { kind: 'unauthenticated' }
  | { kind: 'unavailable'; reason: string };

export function restoreReadyWorkerGameState(
  result: PlayerCoreStateReadResult,
): WorkerGameStateRestoreResult {
  if (result.kind === 'unauthenticated') return result;
  if (result.kind === 'unavailable') return result;
  if (result.kind === 'partial') return result;
  return restoreGameStateFromCoreSnapshot(result.snapshot);
}

function isRecord(value: unknown): value is RecordValue {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(record: RecordValue, key: string): boolean {
  return Object.hasOwn(record, key);
}

function safeInteger(value: unknown, minimum = 0): value is number {
  return Number.isSafeInteger(value) && Number(value) >= minimum;
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function nullableEpoch(value: unknown): value is number | null {
  return value === null || safeInteger(value);
}

function readSection(
  snapshot: PlayerCoreStateSnapshot,
  key: SectionKey,
): RecordValue | null {
  const section = snapshot.sections[key];
  if (!section || section.schemaVersion !== 1 || !safeInteger(section.stateVersion, 1) ||
      !isRecord(section.data) || !isCanonicalPlayerSection(key, section.data)) return null;
  return section.data;
}

function parseDragon(value: RecordValue): {
  duck: Duck;
  collectionKind: 'ROSTER' | 'CUSTOMIZED_VAULT';
  collectionPosition: number;
} | null {
  if (Object.keys(value).some((key) => !DRAGON_KEYS.has(key)) ||
      [...DRAGON_KEYS].some((key) => !hasOwn(value, key))) return null;
  const payload = value.payload;
  if (!isRecord(payload) || Object.keys(payload).some((key) => !DRAGON_PAYLOAD_KEYS.has(key)) ||
      REQUIRED_DRAGON_PAYLOAD_KEYS.some((key) => !hasOwn(payload, key))) return null;
  if (
    typeof value.id !== 'string' || value.id.length === 0 || value.id.length > 128 ||
    typeof value.name !== 'string' || value.name.length === 0 || value.name.length > 100 ||
    typeof value.skin !== 'string' || !SKINS.has(value.skin as DuckSkinId) ||
    typeof value.rarity !== 'string' || !RARITIES.has(value.rarity as Rarity) ||
    !safeInteger(value.level, 1) || !safeInteger(value.customLevel) || value.customLevel > 10 ||
    typeof value.sizeTier !== 'string' || !SIZES.has(value.sizeTier as DragonSize) ||
    typeof value.gear !== 'string' || !GEARS.has(value.gear as DuckGearId) ||
    typeof value.aura !== 'string' || !AURAS.has(value.aura as DuckAuraId) ||
    !safeInteger(value.skillLevel, 1) || !safeInteger(value.trainingLevel) ||
    !finiteNonNegative(value.powerRating) ||
    (value.collectionKind !== 'ROSTER' && value.collectionKind !== 'CUSTOMIZED_VAULT') ||
    !safeInteger(value.collectionPosition) ||
    (value.collectionKind === 'ROSTER' && value.customLevel === 10) ||
    (value.collectionKind === 'CUSTOMIZED_VAULT' && value.customLevel !== 10) ||
    !(value.slotIndex === null || safeInteger(value.slotIndex, 0) && value.slotIndex <= 7) ||
    !safeInteger(payload.maxLevel, 1) || Number(payload.maxLevel) < Number(value.level) ||
    !finiteNonNegative(payload.dmd) || !finiteNonNegative(payload.dmdStored) ||
    !safeInteger(payload.feedsProgress) || !safeInteger(payload.feedsRequired, 1) ||
    Number(payload.feedsProgress) > Number(payload.feedsRequired) || !finiteNonNegative(payload.feedCost) ||
    !safeInteger(payload.feedClicksSinceReset) || !nullableEpoch(payload.costResetEndsAt) ||
    typeof payload.levelFeedsCompleted !== 'boolean' || !nullableEpoch(payload.breedingEndsAt) ||
    !(payload.breedingNextLevel === null || safeInteger(payload.breedingNextLevel, 1)) ||
    !nullableEpoch(payload.lastBreedingEggAt) || typeof payload.staked !== 'boolean' ||
    !finiteNonNegative(payload.stakeRatePerHour) || typeof payload.xl !== 'boolean' ||
    !safeInteger(payload.unlockedAt) ||
    (hasOwn(payload, 'stakedItemId') && typeof payload.stakedItemId !== 'string') ||
    (value.collectionKind === 'CUSTOMIZED_VAULT' && value.slotIndex !== null)
  ) return null;

  const duck: Duck = {
    id: value.id,
    name: value.name,
    skin: value.skin as DuckSkinId,
    rarity: value.rarity as Rarity,
    level: value.level,
    maxLevel: payload.maxLevel,
    customLevel: value.customLevel,
    dmd: payload.dmd,
    dmdStored: payload.dmdStored,
    slotIndex: value.slotIndex as number | null,
    feedCost: payload.feedCost,
    feedsProgress: payload.feedsProgress,
    feedsRequired: payload.feedsRequired,
    feedClicksSinceReset: payload.feedClicksSinceReset,
    costResetEndsAt: payload.costResetEndsAt,
    levelFeedsCompleted: payload.levelFeedsCompleted,
    breedingEndsAt: payload.breedingEndsAt,
    breedingNextLevel: payload.breedingNextLevel,
    lastBreedingEggAt: payload.lastBreedingEggAt,
    staked: payload.staked,
    stakeRatePerHour: payload.stakeRatePerHour,
    ...(hasOwn(payload, 'stakedItemId') ? { stakedItemId: payload.stakedItemId as string } : {}),
    xl: payload.xl,
    sizeTier: value.sizeTier as DragonSize,
    gear: value.gear as DuckGearId,
    aura: value.aura as DuckAuraId,
    skillLevel: value.skillLevel,
    trainingLevel: value.trainingLevel,
    powerRating: value.powerRating,
    unlockedAt: payload.unlockedAt,
  };
  return { duck, collectionKind: value.collectionKind, collectionPosition: value.collectionPosition };
}

function settingsAgree(settings: RecordValue, snapshot: PlayerCoreStateSnapshot): boolean {
  const prefs = snapshot.preferences;
  if (settings.muted !== prefs.muted) return false;
  for (const key of ['hapticsEnabled', 'dragonMotionEnabled'] as const) {
    if (hasOwn(settings, key) && settings[key] !== prefs[key]) return false;
  }
  if (hasOwn(settings, 'notificationPrefs')) {
    const sectionPrefs = settings.notificationPrefs;
    if (!isRecord(sectionPrefs) ||
        (['enabled', 'auctions', 'feeding', 'events', 'tasks'] as const).some((key) =>
          sectionPrefs[key] !== prefs.notificationPrefs[key])) return false;
  }
  return true;
}

function validateInventory(snapshotInventory: Array<Record<string, unknown>>, state: GameState): GameStateRestoreResult | null {
  const expected = collectGameInventoryQuantities(state);
  const actual = new Map<string, number>();
  for (const item of snapshotInventory) {
    const keys = Object.keys(item);
    if (keys.length !== 3 || !hasOwn(item, 'itemKey') || !hasOwn(item, 'quantityUnits') || !hasOwn(item, 'payload') ||
        typeof item.itemKey !== 'string' || item.itemKey.length === 0 || item.itemKey.length > 120 ||
        !safeInteger(item.quantityUnits, 1) || !isRecord(item.payload)) {
      return { kind: 'invalid', reason: 'malformed-inventory-record' };
    }
    if (actual.has(item.itemKey)) return { kind: 'invalid', reason: 'duplicate-inventory-item-key' };
    if (Object.keys(item.payload).length > 0) {
      return { kind: 'partial', missingDomains: ['inventory-payload-game-state-mapping'] };
    }
    if (!expected.has(item.itemKey)) {
      return { kind: 'partial', missingDomains: ['inventory-item-game-state-mapping'] };
    }
    if (expected.get(item.itemKey) !== item.quantityUnits) {
      return { kind: 'invalid', reason: 'inventory-game-state-conflict' };
    }
    actual.set(item.itemKey, item.quantityUnits);
  }
  if ([...expected.keys()].some((itemKey) => !actual.has(itemKey))) {
    return { kind: 'partial', missingDomains: ['inventory-game-state-records'] };
  }
  return null;
}

/**
 * Rebuilds the persistent GameState only from a server-declared complete snapshot.
 * It never merges into createInitialGameState() or fills missing gameplay fields locally.
 */
export function restoreGameStateFromCoreSnapshot(
  snapshot: PlayerCoreStateSnapshot,
): GameStateRestoreResult {
  if (!snapshot || snapshot.schemaVersion !== 2 || !safeInteger(snapshot.stateVersion) ||
      !isRecord(snapshot.restoration) || !Array.isArray(snapshot.restoration.supportedDomains) ||
      !Array.isArray(snapshot.restoration.missingDomains) ||
      !snapshot.restoration.missingDomains.every((domain) => typeof domain === 'string') || !Array.isArray(snapshot.dragons) ||
      !Array.isArray(snapshot.inventory) || !isRecord(snapshot.wallet) || !isRecord(snapshot.preferences) ||
      !isRecord(snapshot.profile) ||
      !(snapshot.profile.username === null || typeof snapshot.profile.username === 'string') ||
      typeof snapshot.profile.firstName !== 'string') {
    return { kind: 'invalid', reason: 'malformed-core-state-snapshot' };
  }
  const uncoveredDomains = REQUIRED_RESTORE_DOMAINS.filter((domain) =>
    !snapshot.restoration.supportedDomains.includes(domain));
  if (snapshot.restoration.status !== 'ready' || snapshot.restoration.missingDomains.length > 0 || uncoveredDomains.length > 0) {
    return {
      kind: 'partial',
      missingDomains: [...snapshot.restoration.missingDomains, ...uncoveredDomains, 'server-restoration-not-ready'],
    };
  }
  const notificationPrefs = snapshot.preferences.notificationPrefs;
  if (Object.keys(snapshot.wallet).length !== 5 ||
      ['cornUnits', 'starsUnits', 'amfCents', 'allianceCoinUnits', 'medalUnits']
        .some((key) => !safeInteger(snapshot.wallet[key as keyof typeof snapshot.wallet])) ||
      typeof snapshot.preferences.muted !== 'boolean' || typeof snapshot.preferences.hapticsEnabled !== 'boolean' ||
      typeof snapshot.preferences.dragonMotionEnabled !== 'boolean' ||
      !isRecord(notificationPrefs) || Object.keys(notificationPrefs).length !== 5 ||
      (['enabled', 'auctions', 'feeding', 'events', 'tasks'] as const)
        .some((key) => typeof notificationPrefs[key] !== 'boolean') ||
      (snapshot.dragons.some((dragon) => !isRecord(dragon)) || snapshot.inventory.some((item) => !isRecord(item)))) {
    return { kind: 'invalid', reason: 'malformed-core-state-snapshot' };
  }
  if (!isRecord(snapshot.sections) || Object.keys(snapshot.sections).some((key) => !(SECTION_KEYS as readonly string[]).includes(key))) {
    return { kind: 'invalid', reason: 'unknown-or-invalid-section' };
  }

  const sections = Object.fromEntries(SECTION_KEYS.map((key) => [key, readSection(snapshot, key)])) as Record<SectionKey, RecordValue | null>;
  const missingSections = SECTION_KEYS.filter((key) => sections[key] === null).map((key) => `section:${key}`);
  if (missingSections.length > 0) return { kind: 'partial', missingDomains: missingSections };
  if (!snapshot.eggBoard || snapshot.eggBoard.status !== 'ready') {
    return {
      kind: 'partial',
      missingDomains: snapshot.eggBoard?.status === 'partial'
        ? snapshot.eggBoard.reasons.map((reason) => `egg-board:${reason}`)
        : ['canonical-egg-board-missing'],
    };
  }
  const canonicalEggs = eggBoardReadResultToSection(snapshot.eggBoard);
  if (!canonicalEggs) return { kind: 'invalid', reason: 'invalid-canonical-egg-board' };
  sections.eggs = canonicalEggs;

  if (snapshot.dragons.some((dragon) => dragon.collectionKind === 'UNCLASSIFIED')) {
    return { kind: 'partial', missingDomains: ['dragon-collection-classification'] };
  }
  const missingOrderDomains = new Set<string>();
  for (const dragon of snapshot.dragons) {
    if (!isRecord(dragon)) continue;
    if (dragon.collectionKind === 'ROSTER' && (!hasOwn(dragon, 'collectionPosition') || dragon.collectionPosition === null)) {
      missingOrderDomains.add('dragon-roster-order-not-persisted');
    }
    if (dragon.collectionKind === 'CUSTOMIZED_VAULT' &&
        (!hasOwn(dragon, 'collectionPosition') || dragon.collectionPosition === null)) {
      missingOrderDomains.add('dragon-vault-order-not-persisted');
    }
  }
  if (missingOrderDomains.size > 0) {
    return { kind: 'partial', missingDomains: [...missingOrderDomains].sort() };
  }

  const profile = sections.profile as RecordValue;
  const eggs = sections.eggs as RecordValue;
  const content = sections.content as RecordValue;
  const market = sections.market as RecordValue;
  const alliance = sections.alliance as RecordValue;
  const competition = sections.competition as RecordValue;
  const stats = sections.stats as RecordValue;
  const settings = sections.settings as RecordValue;
  if (snapshot.feedProgress !== undefined && snapshot.feedProgress !== null) {
    const feed = snapshot.feedProgress;
    const gameStats = stats.stats as RecordValue;
    const battlePass = competition.battlePass as RecordValue;
    if (!safeInteger(feed.progressVersion, 1) || !safeInteger(feed.totalFeeds) || !safeInteger(feed.hearts) ||
        !safeInteger(feed.battlePassXp) || gameStats.totalFeeds !== feed.totalFeeds ||
        gameStats.hearts !== feed.hearts || battlePass.xp !== feed.battlePassXp) {
      return { kind: 'invalid', reason: 'feed-progress-section-conflict' };
    }
  }
  if (!settingsAgree(settings, snapshot)) return { kind: 'invalid', reason: 'settings-preferences-conflict' };
  if (!isRecord(alliance.pack) || !finiteNonNegative(alliance.pack.allianceCoins) ||
      alliance.pack.allianceCoins !== snapshot.wallet.allianceCoinUnits ||
      !isRecord(stats.stats) || stats.stats.medals !== snapshot.wallet.medalUnits) {
    return { kind: 'invalid', reason: 'wallet-section-balance-conflict' };
  }
  if (!safeInteger(snapshot.wallet.amfCents)) {
    return { kind: 'invalid', reason: 'invalid-amf-cents' };
  }

  const parsedDragons = snapshot.dragons.map((dragon) => isRecord(dragon) ? parseDragon(dragon) : null);
  if (parsedDragons.some((dragon) => dragon === null)) return { kind: 'invalid', reason: 'invalid-dragon-record' };
  const ids = new Set<string>();
  const slotIndices = new Set<number>();
  const collectionPositions = new Set<string>();
  const decoded = parsedDragons as NonNullable<(typeof parsedDragons)[number]>[];
  for (const entry of decoded) {
    if (ids.has(entry.duck.id)) return { kind: 'invalid', reason: 'duplicate-dragon-id' };
    ids.add(entry.duck.id);
    const collectionKey = `${entry.collectionKind}:${entry.collectionPosition}`;
    if (collectionPositions.has(collectionKey)) return { kind: 'invalid', reason: 'duplicate-dragon-collection-position' };
    collectionPositions.add(collectionKey);
    if (entry.collectionKind === 'ROSTER' && entry.duck.slotIndex !== null) {
      if (slotIndices.has(entry.duck.slotIndex)) return { kind: 'invalid', reason: 'duplicate-dragon-slot' };
      slotIndices.add(entry.duck.slotIndex);
    }
    if (entry.duck.staked || entry.duck.stakeRatePerHour !== 0 || entry.duck.dmdStored !== 0) {
      return { kind: 'partial', missingDomains: ['unsupported-legacy-dragon-staking-state'] };
    }
  }

  const rosterEntries = decoded.filter((entry) => entry.collectionKind === 'ROSTER')
    .sort((left, right) => left.collectionPosition - right.collectionPosition);
  const vaultEntries = decoded.filter((entry) => entry.collectionKind === 'CUSTOMIZED_VAULT')
    .sort((left, right) => left.collectionPosition - right.collectionPosition);
  const roster = rosterEntries.map((entry) => entry.duck);
  const vault = vaultEntries.map((entry) => entry.duck);
  const unlockedSlots = profile.unlockedSlots as number;
  if (roster.some((duck) => duck.slotIndex !== null && duck.slotIndex >= unlockedSlots)) {
    return { kind: 'invalid', reason: 'dragon-in-locked-slot' };
  }
  const orderedRoster = roster;
  const orderedVault = vault;
  const activeDuckIndex = profile.activeDuckIndex as number;
  if (!orderedRoster[activeDuckIndex] || orderedRoster[activeDuckIndex].slotIndex === null) {
    return { kind: 'invalid', reason: 'active-dragon-index-unresolved' };
  }
  const state = {
    schemaVersion: 3,
    username: profile.username as string,
    activeDuckIndex: profile.activeDuckIndex as number,
    unlockedSlots: profile.unlockedSlots as number,
    weekendEventIndex: profile.weekendEventIndex as number,
    weekendEventEndsAt: profile.weekendEventEndsAt as number | undefined,
    corn: snapshot.wallet.cornUnits,
    stars: snapshot.wallet.starsUnits,
    AMF: snapshot.wallet.amfCents / 100,
    ...eggs,
    ducks: orderedRoster,
    customizedVault: orderedVault,
    ...content,
    ...market,
    pack: alliance.pack,
    ...competition,
    ...stats,
    notificationPrefs: snapshot.preferences.notificationPrefs,
    muted: snapshot.preferences.muted,
    hapticsEnabled: snapshot.preferences.hapticsEnabled,
    dragonMotionEnabled: snapshot.preferences.dragonMotionEnabled,
    wallet: { connected: false, address: '' },
    lastSavedAt: 0,
  } as unknown as GameState;

  const inventoryResult = validateInventory(snapshot.inventory, state);
  if (inventoryResult) return inventoryResult;

  return { kind: 'ready', state };
}
