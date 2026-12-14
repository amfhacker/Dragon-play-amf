import { isCanonicalAllianceSection } from './allianceSectionSchema.ts';

const EGG_ITEM_TYPES = new Set([
  'egg_1', 'egg_2', 'egg_3', 'egg_4', 'egg_5', 'egg_6', 'egg_7', 'egg_8', 'egg_9', 'egg_10',
  'egg_love', 'grapes', 'chalice', 'cornucopia', 'feast', 'chest',
]);

const DRAGON_RARITIES = new Set(['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY']);
const DUCK_SKINS = new Set([
  'aqua', 'lilac', 'classic', 'dj', 'cupid', 'pumpkin', 'gamer', 'skeleton', 'bride', 'cool',
  'pharaoh', 'royal', 'coffee', 'ninja',
]);
const EGG_GRID_SIZE = 30;
const EGGS_SECTION_KEYS = new Set(['breedingEggs', 'luckyBreedingEggs', 'grid', 'eggQueue']);
const PROFILE_SECTION_KEYS = new Set([
  'username', 'activeDuckIndex', 'unlockedSlots', 'weekendEventIndex', 'weekendEventEndsAt',
]);
const SETTINGS_SECTION_KEYS = new Set([
  'notificationPrefs', 'muted', 'hapticsEnabled', 'dragonMotionEnabled',
]);
const NOTIFICATION_PREF_KEYS = new Set(['enabled', 'auctions', 'feeding', 'events', 'tasks']);
const MAIN_TABS = new Set(['MARKET', 'EGGS', 'DUCKS', 'ARENA', 'GODS', 'TASKS']);
const GOD_IDS = new Set(['anubis', 'horus', 'dionysus', 'bastet', 'zeus']);
const GOD_KEYS = new Set(['harvest', 'hype', 'fortune', 'plunder']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => keys.has(key));
}

function hasRequiredKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => Object.hasOwn(value, key));
}

function isNonNegativeNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isNonNegativeInteger(value: unknown): boolean {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isBoundedString(value: unknown, max = 200): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}

function isStringArray(value: unknown, maxEntries = 1000): boolean {
  return Array.isArray(value) && value.length <= maxEntries && value.every((item) => typeof item === 'string' && item.length <= 200);
}

function isIntegerArray(value: unknown, maxEntries = 1000): boolean {
  return Array.isArray(value) && value.length <= maxEntries && value.every(isNonNegativeInteger);
}

function isEnum(value: unknown, values: ReadonlySet<string>): boolean {
  return typeof value === 'string' && values.has(value);
}

/** Runtime contract for the profile section emitted by splitGameState(). */
export function isCanonicalProfileSection(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !hasOnlyKeys(value, PROFILE_SECTION_KEYS)) return false;
  if (
    typeof value.username !== 'string' || value.username.length === 0 || value.username.length > 128 ||
    !Number.isSafeInteger(value.activeDuckIndex) || Number(value.activeDuckIndex) < 0 || Number(value.activeDuckIndex) > 7 ||
    !Number.isSafeInteger(value.unlockedSlots) || Number(value.unlockedSlots) < 3 || Number(value.unlockedSlots) > 8 ||
    !Number.isSafeInteger(value.weekendEventIndex) || Number(value.weekendEventIndex) < 0
  ) return false;
  return !Object.hasOwn(value, 'weekendEventEndsAt') || value.weekendEventEndsAt === undefined ||
    (Number.isSafeInteger(value.weekendEventEndsAt) && Number(value.weekendEventEndsAt) >= 0);
}

/** Runtime contract for presentation-only settings; wallet connector state is excluded. */
export function isCanonicalSettingsSection(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !hasOnlyKeys(value, SETTINGS_SECTION_KEYS)) return false;
  if (typeof value.muted !== 'boolean') return false;
  if (
    (Object.hasOwn(value, 'hapticsEnabled') && value.hapticsEnabled !== undefined && typeof value.hapticsEnabled !== 'boolean') ||
    (Object.hasOwn(value, 'dragonMotionEnabled') && value.dragonMotionEnabled !== undefined && typeof value.dragonMotionEnabled !== 'boolean')
  ) return false;
  const notificationPrefs = value.notificationPrefs;
  if (!Object.hasOwn(value, 'notificationPrefs') || notificationPrefs === undefined) return true;
  if (!isRecord(notificationPrefs) || !hasOnlyKeys(notificationPrefs, NOTIFICATION_PREF_KEYS)) return false;
  return [...NOTIFICATION_PREF_KEYS].every((key) => typeof notificationPrefs[key] === 'boolean');
}

/** Runtime contract for the persisted eggs section emitted by splitGameState(). */
export function isCanonicalEggsSection(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !hasOnlyKeys(value, EGGS_SECTION_KEYS)) return false;
  if (
    Object.hasOwn(value, 'breedingEggs') && value.breedingEggs !== undefined &&
    !isNonNegativeInteger(value.breedingEggs)
  ) return false;
  if (!Array.isArray(value.luckyBreedingEggs) || !Array.isArray(value.grid) || value.grid.length !== EGG_GRID_SIZE) return false;
  if (!Array.isArray(value.eggQueue) || value.eggQueue.length > 1000 || !value.eggQueue.every((item) => isEnum(item, EGG_ITEM_TYPES))) return false;

  const eggIds = new Set<string>();
  for (const egg of value.luckyBreedingEggs) {
    if (!isRecord(egg) || !hasOnlyKeys(egg, new Set(['id', 'parentRarity', 'parentName', 'earnedAt']))) return false;
    if (
      !isBoundedString(egg.id, 128) || eggIds.has(egg.id) || !isEnum(egg.parentRarity, DRAGON_RARITIES) ||
      !isBoundedString(egg.parentName, 100) || !isNonNegativeInteger(egg.earnedAt)
    ) return false;
    eggIds.add(egg.id);
  }

  const seenIndices = new Set<number>();
  for (const [position, cell] of value.grid.entries()) {
    if (!isRecord(cell) || !hasOnlyKeys(cell, new Set(['index', 'item', 'locked', 'justMerged']))) return false;
    if (
      !Number.isSafeInteger(cell.index) || Number(cell.index) < 0 || Number(cell.index) >= EGG_GRID_SIZE ||
      Number(cell.index) !== position || seenIndices.has(Number(cell.index)) || typeof cell.locked !== 'boolean' ||
      (cell.item !== null && !isEnum(cell.item, EGG_ITEM_TYPES)) ||
      (Object.hasOwn(cell, 'justMerged') && typeof cell.justMerged !== 'boolean') ||
      (cell.locked === true && cell.item !== null)
    ) return false;
    seenIndices.add(Number(cell.index));
  }
  return seenIndices.size === EGG_GRID_SIZE;
}

const CONTENT_KEYS = new Set([
  'godOrders', 'godCards', 'claimedDailyLevelRewards', 'claimedChallengeRewards', 'claimedAchievements',
  'claimedSocials', 'claimedHeartMilestones', 'claimedTreasureSteps', 'claimedHonorPacks', 'usedPromoCodes',
  'flipCoins', 'unlockedSkins',
]);

function isGodOrder(value: unknown): boolean {
  if (!isRecord(value) || !hasOnlyKeys(value, new Set(['id', 'godId', 'name', 'wantedItem', 'cornReward', 'trophyPoints']))) return false;
  return isBoundedString(value.id, 128) && isEnum(value.godId, GOD_IDS) && isBoundedString(value.name) &&
    isEnum(value.wantedItem, EGG_ITEM_TYPES) && isNonNegativeInteger(value.cornReward) && isNonNegativeInteger(value.trophyPoints);
}

function isGodCard(value: unknown): boolean {
  if (!isRecord(value) || !hasOnlyKeys(value, new Set(['id', 'godKey', 'name', 'subtitle', 'bonusDesc', 'amfCost', 'starCost', 'owned', 'active']))) return false;
  return isBoundedString(value.id, 128) && isEnum(value.godKey, GOD_KEYS) && isBoundedString(value.name) &&
    typeof value.subtitle === 'string' && value.subtitle.length <= 200 && typeof value.bonusDesc === 'string' &&
    value.bonusDesc.length <= 500 && isNonNegativeNumber(value.amfCost) && isNonNegativeNumber(value.starCost) &&
    typeof value.owned === 'boolean' && typeof value.active === 'boolean';
}

function isFlipCoinPack(value: unknown): boolean {
  if (!isRecord(value) || !hasOnlyKeys(value, new Set(['id', 'name', 'collectionName', 'count', 'totalSkins', 'unlockedSkins', 'possibleSkins']))) return false;
  const validSkins = (skins: unknown) => Array.isArray(skins) && skins.length <= 100 && skins.every((skin) => isEnum(skin, DUCK_SKINS));
  return isBoundedString(value.id, 128) && isBoundedString(value.name) && isBoundedString(value.collectionName) &&
    isNonNegativeInteger(value.count) && isNonNegativeInteger(value.totalSkins) &&
    validSkins(value.unlockedSkins) && validSkins(value.possibleSkins);
}

/** Runtime contract for progression/claim content; excludes wallet balances and arbitrary fields. */
export function isCanonicalContentSection(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || !hasOnlyKeys(value, CONTENT_KEYS) || !hasRequiredKeys(value, [...CONTENT_KEYS])) return false;
  return Array.isArray(value.godOrders) && value.godOrders.length <= 100 && value.godOrders.every(isGodOrder) &&
    Array.isArray(value.godCards) && value.godCards.length <= 100 && value.godCards.every(isGodCard) &&
    isIntegerArray(value.claimedDailyLevelRewards) && isIntegerArray(value.claimedChallengeRewards) &&
    isStringArray(value.claimedAchievements) && isStringArray(value.claimedSocials) &&
    isIntegerArray(value.claimedHeartMilestones) && isIntegerArray(value.claimedTreasureSteps) &&
    isStringArray(value.claimedHonorPacks) && isStringArray(value.usedPromoCodes) &&
    Array.isArray(value.flipCoins) && value.flipCoins.length <= 100 && value.flipCoins.every(isFlipCoinPack) &&
    Array.isArray(value.unlockedSkins) && value.unlockedSkins.length <= 100 && value.unlockedSkins.every((skin) => isEnum(skin, DUCK_SKINS));
}

function isMarketListing(value: unknown): boolean {
  const keys = new Set([
    'id', 'duckName', 'skin', 'rarity', 'level', 'xl', 'dmd', 'seller', 'lastBidder', 'cornPrice', 'starPrice',
    'timeLeftSec', 'endsAt', 'isUserBid', 'rivalSniped', 'soldStatus', 'soldAt',
  ]);
  if (!isRecord(value) || !hasOnlyKeys(value, keys)) return false;
  return isBoundedString(value.id, 128) && isBoundedString(value.duckName, 100) && isEnum(value.skin, DUCK_SKINS) &&
    isEnum(value.rarity, DRAGON_RARITIES) && Number.isSafeInteger(value.level) && Number(value.level) > 0 &&
    (!Object.hasOwn(value, 'xl') || typeof value.xl === 'boolean') && isNonNegativeNumber(value.dmd) &&
    isBoundedString(value.seller, 128) && (!Object.hasOwn(value, 'lastBidder') || typeof value.lastBidder === 'string') &&
    isNonNegativeNumber(value.cornPrice) && isNonNegativeNumber(value.starPrice) && isNonNegativeNumber(value.timeLeftSec) &&
    (!Object.hasOwn(value, 'endsAt') || isNonNegativeNumber(value.endsAt)) && typeof value.isUserBid === 'boolean' &&
    (!Object.hasOwn(value, 'rivalSniped') || typeof value.rivalSniped === 'boolean') &&
    (!Object.hasOwn(value, 'soldStatus') || isEnum(value.soldStatus, new Set(['ACTIVE', 'SOLD_OTHER', 'SOLD_YOU']))) &&
    (!Object.hasOwn(value, 'soldAt') || isNonNegativeNumber(value.soldAt));
}

/** Runtime contract for client market view state; authoritative auction settlement is server-owned. */
export function isCanonicalMarketSection(value: unknown): value is Record<string, unknown> {
  const keys = new Set(['marketListings', 'activeEscrowBids', 'followedAuctionIds']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, [...keys])) return false;
  const validBids = Array.isArray(value.activeEscrowBids) && value.activeEscrowBids.length <= 1000 && value.activeEscrowBids.every((bid) => {
    if (!isRecord(bid) || !hasOnlyKeys(bid, new Set(['auctionId', 'amount', 'currency', 'placedAt']))) return false;
    return isBoundedString(bid.auctionId, 128) && isNonNegativeNumber(bid.amount) && isNonNegativeInteger(bid.placedAt) &&
      (!Object.hasOwn(bid, 'currency') || isEnum(bid.currency, new Set(['CORN', 'STARS'])));
  });
  return Array.isArray(value.marketListings) && value.marketListings.length <= 1000 && value.marketListings.every(isMarketListing) &&
    validBids && isStringArray(value.followedAuctionIds, 1000);
}

function isTournament(value: unknown): boolean {
  const keys = new Set(['score', 'claimedMilestones', 'resetSeconds', 'resetAt', 'cycleId', 'cycleNumber']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys)) return false;
  return isNonNegativeInteger(value.score) && isIntegerArray(value.claimedMilestones, 100) && isNonNegativeNumber(value.resetSeconds) &&
    (!Object.hasOwn(value, 'resetAt') || isNonNegativeInteger(value.resetAt)) &&
    (!Object.hasOwn(value, 'cycleId') || typeof value.cycleId === 'string') &&
    (!Object.hasOwn(value, 'cycleNumber') || isNonNegativeInteger(value.cycleNumber));
}

/** Runtime contract for competition state. */
export function isCanonicalCompetitionSection(value: unknown): value is Record<string, unknown> {
  const keys = new Set(['tournament', 'league', 'battlePass']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, [...keys])) return false;
  const league = value.league;
  const battlePass = value.battlePass;
  return isTournament(value.tournament) && isRecord(league) && hasOnlyKeys(league, new Set(['points', 'wins', 'racesWon', 'winStreak', 'dailyClaimed'])) &&
    isNonNegativeInteger(league.points) && isNonNegativeInteger(league.wins) && isNonNegativeInteger(league.racesWon) &&
    isNonNegativeInteger(league.winStreak) && typeof league.dailyClaimed === 'boolean' && isRecord(battlePass) &&
    hasOnlyKeys(battlePass, new Set(['xp', 'premiumUnlocked', 'claimedFree', 'claimedPremium'])) &&
    isNonNegativeInteger(battlePass.xp) && typeof battlePass.premiumUnlocked === 'boolean' &&
    isIntegerArray(battlePass.claimedFree, 100) && isIntegerArray(battlePass.claimedPremium, 100);
}

function isTreasury(value: unknown): boolean {
  const keys = new Set([
    'reserveUsd', 'opsUsd', 'storeRevenueUsd', 'adRevenueUsd', 'adsWatchedToday', 'claimedAdIds', 'maxAdsPerDay',
    'totalPurchases', 'dailyDateKey', 'barterStarsToday', 'barterAMFToday', 'arenaFullWinsToday', 'energyEarnedToday',
    'energyBurnedToday', 'starsEarnedToday', 'starsBurnedToday', 'invitesClaimedToday',
  ]);
  const requiredNumbers = ['reserveUsd', 'opsUsd', 'storeRevenueUsd', 'adRevenueUsd', 'adsWatchedToday', 'maxAdsPerDay', 'totalPurchases'];
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, requiredNumbers)) return false;
  if (requiredNumbers.some((key) => !isNonNegativeNumber(value[key]))) return false;
  const optionalCounters = [...keys].filter((key) => !requiredNumbers.includes(key) && key !== 'claimedAdIds' && key !== 'dailyDateKey');
  return optionalCounters.every((key) => !Object.hasOwn(value, key) || isNonNegativeNumber(value[key])) &&
    (!Object.hasOwn(value, 'claimedAdIds') || isStringArray(value.claimedAdIds, 1000)) &&
    (!Object.hasOwn(value, 'dailyDateKey') || typeof value.dailyDateKey === 'string');
}

function isDailyTask(value: unknown): boolean {
  const keys = new Set(['id', 'title', 'progress', 'target', 'rewardStars', 'rewardEnergy', 'claimed', 'actionTab', 'actionLabel']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys)) return false;
  return isBoundedString(value.id, 128) && typeof value.title === 'string' && value.title.length <= 200 &&
    isNonNegativeNumber(value.progress) && isNonNegativeNumber(value.target) && isNonNegativeNumber(value.rewardStars) &&
    isNonNegativeNumber(value.rewardEnergy) && typeof value.claimed === 'boolean' &&
    (!Object.hasOwn(value, 'actionTab') || isEnum(value.actionTab, MAIN_TABS)) && typeof value.actionLabel === 'string' && value.actionLabel.length <= 200;
}

function isGameStats(value: unknown): boolean {
  const numericKeys = new Set([
    'totalFeeds', 'totalMerges', 'totalErrands', 'totalTasksClaimed', 'totalEggsHatched', 'totalDucksMerged', 'hearts',
    'medals', 'keys', 'wheelSpins', 'traderDeals', 'dailyPassDay', 'autoMergeBoosters', 'hammerBoosters',
    'breedSpeedup6h', 'breedSpeedup12h', 'breedSpeedup24h', 'snackChestReadyAt', 'snackChestDiscountOpensLeft',
    'extraChestReadyAt', 'extraChestOpensCount',
  ]);
  const required = [...numericKeys].slice(0, 14);
  const keys = new Set([...numericKeys, 'dailyPassClaimedToday']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, [...required, 'dailyPassClaimedToday'])) return false;
  return [...numericKeys].every((key) => !Object.hasOwn(value, key) || isNonNegativeNumber(value[key])) &&
    typeof value.dailyPassClaimedToday === 'boolean';
}

function isActiveBuffs(value: unknown): boolean {
  const keys = new Set(['duelFuryUntil', 'critEdgeUntil', 'eggSurgeUntil']);
  return isRecord(value) && hasOnlyKeys(value, keys) && hasRequiredKeys(value, [...keys]) &&
    [...keys].every((key) => isNonNegativeInteger(value[key]));
}

/** Runtime contract for counters, tasks, and treasury snapshot; excludes account wallet balances. */
export function isCanonicalStatsSection(value: unknown): value is Record<string, unknown> {
  const keys = new Set(['treasury', 'dailyTasks', 'stats', 'activeBuffs']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, [...keys])) return false;
  return isTreasury(value.treasury) && Array.isArray(value.dailyTasks) && value.dailyTasks.length <= 100 &&
    value.dailyTasks.every(isDailyTask) && isGameStats(value.stats) && isActiveBuffs(value.activeBuffs);
}

/** All eight section contracts fail closed for unknown keys, values, or section names. */
export function isCanonicalPlayerSection(section: string, value: unknown): boolean {
  if (section === 'profile') return isCanonicalProfileSection(value);
  if (section === 'eggs') return isCanonicalEggsSection(value);
  if (section === 'content') return isCanonicalContentSection(value);
  if (section === 'market') return isCanonicalMarketSection(value);
  if (section === 'alliance') return isCanonicalAllianceSection(value);
  if (section === 'competition') return isCanonicalCompetitionSection(value);
  if (section === 'stats') return isCanonicalStatsSection(value);
  if (section === 'settings') return isCanonicalSettingsSection(value);
  return false;
}
