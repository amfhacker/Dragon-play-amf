const EGG_ITEM_TYPES = new Set([
  'egg_1', 'egg_2', 'egg_3', 'egg_4', 'egg_5', 'egg_6', 'egg_7', 'egg_8', 'egg_9', 'egg_10',
  'egg_love', 'grapes', 'chalice', 'cornucopia', 'feast', 'chest',
]);

const DRAGON_RARITIES = new Set(['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY']);
const EGG_GRID_SIZE = 30;
const EGGS_SECTION_KEYS = new Set(['breedingEggs', 'luckyBreedingEggs', 'grid', 'eggQueue']);
const PROFILE_SECTION_KEYS = new Set([
  'username', 'activeDuckIndex', 'unlockedSlots', 'weekendEventIndex', 'weekendEventEndsAt',
]);
const SETTINGS_SECTION_KEYS = new Set([
  'notificationPrefs', 'muted', 'hapticsEnabled', 'dragonMotionEnabled',
]);
const NOTIFICATION_PREF_KEYS = new Set(['enabled', 'auctions', 'feeding', 'events', 'tasks']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isEggItem(value: unknown): boolean {
  return typeof value === 'string' && EGG_ITEM_TYPES.has(value);
}

/** Runtime contract for the profile section emitted by splitGameState(). */
export function isCanonicalProfileSection(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || Object.keys(value).some((key) => !PROFILE_SECTION_KEYS.has(key))) return false;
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
  if (!isRecord(value) || Object.keys(value).some((key) => !SETTINGS_SECTION_KEYS.has(key))) return false;
  if (typeof value.muted !== 'boolean') return false;
  if (
    (Object.hasOwn(value, 'hapticsEnabled') && value.hapticsEnabled !== undefined && typeof value.hapticsEnabled !== 'boolean') ||
    (Object.hasOwn(value, 'dragonMotionEnabled') && value.dragonMotionEnabled !== undefined && typeof value.dragonMotionEnabled !== 'boolean')
  ) return false;
  const notificationPrefs = value.notificationPrefs;
  if (!Object.hasOwn(value, 'notificationPrefs') || notificationPrefs === undefined) return true;
  if (!isRecord(notificationPrefs) || Object.keys(notificationPrefs).some((key) => !NOTIFICATION_PREF_KEYS.has(key))) {
    return false;
  }
  return [...NOTIFICATION_PREF_KEYS].every((key) => typeof notificationPrefs[key] === 'boolean');
}

/** Unimplemented sections fail closed until a canonical validator is added. */
export function isCanonicalPlayerSection(section: string, value: unknown): boolean {
  if (section === 'profile') return isCanonicalProfileSection(value);
  if (section === 'eggs') return isCanonicalEggsSection(value);
  if (section === 'settings') return isCanonicalSettingsSection(value);
  return false;
}

/** Runtime contract for the persisted eggs section emitted by splitGameState(). */
export function isCanonicalEggsSection(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value) || Object.keys(value).some((key) => !EGGS_SECTION_KEYS.has(key))) return false;

  if (
    Object.hasOwn(value, 'breedingEggs') &&
    value.breedingEggs !== undefined &&
    (!Number.isSafeInteger(value.breedingEggs) || Number(value.breedingEggs) < 0)
  ) return false;

  if (!Array.isArray(value.luckyBreedingEggs) || !Array.isArray(value.grid) || value.grid.length !== EGG_GRID_SIZE) {
    return false;
  }
  if (!Array.isArray(value.eggQueue) || !value.eggQueue.every(isEggItem)) return false;

  const eggIds = new Set<string>();
  for (const egg of value.luckyBreedingEggs) {
    if (!isRecord(egg) || Object.keys(egg).some((key) => !['id', 'parentRarity', 'parentName', 'earnedAt'].includes(key))) {
      return false;
    }
    if (
      typeof egg.id !== 'string' || egg.id.length === 0 || eggIds.has(egg.id) ||
      typeof egg.parentRarity !== 'string' || !DRAGON_RARITIES.has(egg.parentRarity) ||
      typeof egg.parentName !== 'string' || egg.parentName.length === 0 ||
      !Number.isSafeInteger(egg.earnedAt) || Number(egg.earnedAt) < 0
    ) return false;
    eggIds.add(egg.id);
  }

  const seenIndices = new Set<number>();
  for (const [position, cell] of value.grid.entries()) {
    if (!isRecord(cell) || Object.keys(cell).some((key) => !['index', 'item', 'locked', 'justMerged'].includes(key))) {
      return false;
    }
    if (
      !Number.isSafeInteger(cell.index) || Number(cell.index) < 0 || Number(cell.index) >= EGG_GRID_SIZE ||
      Number(cell.index) !== position ||
      seenIndices.has(Number(cell.index)) || typeof cell.locked !== 'boolean' ||
      (cell.item !== null && !isEggItem(cell.item)) ||
      (Object.hasOwn(cell, 'justMerged') && typeof cell.justMerged !== 'boolean') ||
      (cell.locked === true && cell.item !== null)
    ) return false;
    seenIndices.add(Number(cell.index));
  }

  return seenIndices.size === EGG_GRID_SIZE;
}
