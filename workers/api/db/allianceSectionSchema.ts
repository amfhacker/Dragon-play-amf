const SKINS = new Set([
  'aqua', 'lilac', 'classic', 'dj', 'cupid', 'pumpkin', 'gamer', 'skeleton', 'bride', 'cool',
  'pharaoh', 'royal', 'coffee', 'ninja',
]);
const RARITIES = new Set(['COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY']);
const GEARS = new Set(['none', 'crown', 'helmet', 'shades', 'wings']);
const AURAS = new Set(['auto', 'gold', 'flame', 'emerald']);
const ROLES = new Set(['LEADER', 'DEPUTY', 'ELITE', 'MEMBER']);
const TECHS = new Set([
  'tech_rally_capacity', 'tech_pyramid_siege', 'tech_march_speed', 'tech_treasury_tax',
  'tech_dragon_phalanx', 'tech_dividend_vault',
]);
const ACTION_TABS = new Set(['HQ', 'MAP', 'RESEARCH', 'MISSIONS', 'ROSTER']);
const EMBLEMS = new Set([
  'dragon_shield', 'royal_crown', 'phoenix_wing', 'sun_pyramid', 'storm_fang', 'eternal_flame',
  'obsidian_sword', 'emerald_throne',
]);
const PACK_KEYS = new Set([
  'joined', 'allianceId', 'leaderPublicId', 'leaderName', 'visibility', 'inviteCode', 'realMembers', 'packName',
  'motto', 'emblemId', 'power', 'members', 'treasuryCorn', 'messages', 'talents', 'level', 'xp', 'allianceCoins',
  'contributionTotal', 'activityPoints', 'donationsToday', 'helpsToday', 'bossLevel', 'bossHp', 'bossMaxHp',
  'bossAttacksToday', 'lastBreedHelpAt', 'claimedActivityChests', 'claimedAllianceQuests', 'questBaselines', 'gifts',
  'logs', 'coopProgress', 'claimedCoopGoals', 'memberRoles', 'kickedMemberIds', 'joinConditions',
  'convertedBlessingIds', 'swarmDragon', 'ledger', 'techLevels', 'techFunding', 'activeResearch', 'activeRally',
  'occupiedSites', 'mapCooldowns', 'notifications', 'rewardPool', 'lastDividendAt',
]);

type Dict = Record<string, unknown>;

function isRecord(value: unknown): value is Dict {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Dict, keys: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => keys.has(key));
}

function hasRequiredKeys(value: Dict, keys: readonly string[]): boolean {
  return keys.every((key) => Object.hasOwn(value, key));
}

function isText(value: unknown, max = 200, allowEmpty = false): boolean {
  return typeof value === 'string' && value.length <= max && (allowEmpty || value.length > 0);
}

function isFiniteNumber(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeNumber(value: unknown): boolean {
  return isFiniteNumber(value) && Number(value) >= 0;
}

function isNonNegativeInteger(value: unknown): boolean {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isMemberRole(value: unknown): boolean {
  return typeof value === 'string' && ROLES.has(value);
}

function isStringArray(value: unknown, max = 1000): boolean {
  return Array.isArray(value) && value.length <= max && value.every((item) => isText(item, 200, true));
}

function isNonNegativeIntegerArray(value: unknown, max = 1000): boolean {
  return Array.isArray(value) && value.length <= max && value.every(isNonNegativeInteger);
}

function isNumericRecord(value: unknown, allowed?: ReadonlySet<string>): boolean {
  return isRecord(value) && Object.entries(value).length <= 1000 && Object.entries(value).every(([key, item]) =>
    key.length > 0 && key.length <= 120 && (!allowed || allowed.has(key)) && isNonNegativeNumber(item));
}

function isExactNumericRecord(value: unknown, keys: ReadonlySet<string>): boolean {
  return isRecord(value) && hasOnlyKeys(value, keys) && [...keys].every((key) => isNonNegativeNumber(value[key]));
}

function isPackMessage(value: unknown): boolean {
  const keys = new Set(['id', 'sender', 'text', 'time', 'isSystemInvite', 'actionSubTab', 'actionLabel']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys)) return false;
  return isText(value.id, 128) && isText(value.sender, 128) && isText(value.text, 2000, true) &&
    isText(value.time, 100, true) && (!Object.hasOwn(value, 'isSystemInvite') || typeof value.isSystemInvite === 'boolean') &&
    (!Object.hasOwn(value, 'actionSubTab') || (typeof value.actionSubTab === 'string' && ACTION_TABS.has(value.actionSubTab))) &&
    (!Object.hasOwn(value, 'actionLabel') || isText(value.actionLabel, 200, true));
}

function isRealMember(value: unknown): boolean {
  const keys = new Set([
    'publicId', 'displayName', 'avatarUrl', 'role', 'rank', 'powerRating', 'donatedEnergy', 'donatedTech',
    'rallyScore', 'dailyActivity', 'online', 'lastSeenAr',
  ]);
  const required = ['publicId', 'displayName', 'role', 'rank', 'powerRating', 'donatedEnergy', 'donatedTech', 'rallyScore', 'dailyActivity', 'online', 'lastSeenAr'];
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, required)) return false;
  return isText(value.publicId, 128) && isText(value.displayName, 128) && isMemberRole(value.role) && isText(value.rank, 80, true) &&
    ['powerRating', 'donatedEnergy', 'donatedTech', 'rallyScore', 'dailyActivity'].every((key) => isNonNegativeNumber(value[key])) &&
    typeof value.online === 'boolean' && isText(value.lastSeenAr, 128, true) &&
    (!Object.hasOwn(value, 'avatarUrl') || typeof value.avatarUrl === 'string');
}

function isSquadTalents(value: unknown): boolean {
  const keys = new Set(['fury', 'carapace', 'incubation', 'prestige']);
  return isExactNumericRecord(value, keys);
}

function isGift(value: unknown): boolean {
  const keys = new Set(['id', 'sender', 'titleAr', 'rarity', 'corn', 'stars', 'allianceCoins', 'claimed']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, [...keys])) return false;
  return isText(value.id, 128) && isText(value.sender, 128) && isText(value.titleAr, 300, true) &&
    ['COMMON', 'RARE', 'EPIC'].includes(String(value.rarity)) && ['corn', 'stars', 'allianceCoins'].every((key) => isNonNegativeNumber(value[key])) &&
    typeof value.claimed === 'boolean';
}

function isAllianceLog(value: unknown): boolean {
  const types = new Set(['JOIN', 'DONATE', 'BOSS', 'COOP', 'HELP', 'ROLE', 'RESEARCH', 'RALLY', 'DIVIDEND', 'DRAGON']);
  const keys = new Set(['id', 'type', 'actor', 'message', 'time', 'timestamp']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, [...keys])) return false;
  return isText(value.id, 128) && typeof value.type === 'string' && types.has(value.type) && isText(value.actor, 128, true) &&
    isText(value.message, 1000, true) && isText(value.time, 100, true) && isNonNegativeInteger(value.timestamp);
}

function isJoinConditions(value: unknown): boolean {
  const keys = new Set(['minPower', 'minDragons', 'minDragonLevel', 'autoAccept']);
  return isRecord(value) && hasOnlyKeys(value, keys) && hasRequiredKeys(value, [...keys]) &&
    ['minPower', 'minDragons', 'minDragonLevel'].every((key) => isNonNegativeNumber(value[key])) && typeof value.autoAccept === 'boolean';
}

function isDonation(value: unknown): boolean {
  const keys = new Set([
    'id', 'donorName', 'dragonName', 'skin', 'rarity', 'level', 'customLevel', 'sizeTier', 'gear', 'aura', 'skillLevel',
    'trainingLevel', 'powerAdded', 'hpAdded', 'attackAdded', 'defenseAdded', 'speedAdded', 'donatedAt',
  ]);
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, [...keys])) return false;
  return isText(value.id, 128) && isText(value.donorName, 128) && isText(value.dragonName, 100) &&
    typeof value.skin === 'string' && SKINS.has(value.skin) && typeof value.rarity === 'string' && RARITIES.has(value.rarity) &&
    isNonNegativeInteger(value.level) && isNonNegativeInteger(value.customLevel) && ['NORMAL', 'XL', 'XXL'].includes(String(value.sizeTier)) &&
    typeof value.gear === 'string' && GEARS.has(value.gear) && typeof value.aura === 'string' && AURAS.has(value.aura) &&
    ['skillLevel', 'trainingLevel', 'powerAdded', 'hpAdded', 'attackAdded', 'defenseAdded', 'speedAdded', 'donatedAt'].every((key) => isNonNegativeNumber(value[key]));
}

function isSwarmDragon(value: unknown): boolean {
  const keys = new Set([
    'unlocked', 'requiredDragons', 'donatedCount', 'name', 'skin', 'level', 'xp', 'inheritedPower', 'inheritedHp',
    'inheritedAttack', 'inheritedDefense', 'inheritedSpeed', 'inheritedGearIds', 'inheritedAuraIds', 'inheritedSkins',
    'upgrades', 'gearLevels', 'donations',
  ]);
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, [...keys])) return false;
  const upgradeKeys = new Set(['breath', 'armor', 'swiftness', 'fury']);
  const gearKeys = new Set(['claws', 'scales', 'wings', 'crown']);
  return typeof value.unlocked === 'boolean' && isNonNegativeInteger(value.requiredDragons) && isNonNegativeInteger(value.donatedCount) &&
    isText(value.name, 128, true) && typeof value.skin === 'string' && SKINS.has(value.skin) &&
    ['level', 'xp', 'inheritedPower', 'inheritedHp', 'inheritedAttack', 'inheritedDefense', 'inheritedSpeed'].every((key) => isNonNegativeNumber(value[key])) &&
    Array.isArray(value.inheritedGearIds) && value.inheritedGearIds.every((item) => typeof item === 'string' && GEARS.has(item)) &&
    Array.isArray(value.inheritedAuraIds) && value.inheritedAuraIds.every((item) => typeof item === 'string' && AURAS.has(item)) &&
    Array.isArray(value.inheritedSkins) && value.inheritedSkins.every((item) => typeof item === 'string' && SKINS.has(item)) &&
    isExactNumericRecord(value.upgrades, upgradeKeys) && isExactNumericRecord(value.gearLevels, gearKeys) &&
    Array.isArray(value.donations) && value.donations.length <= 1000 && value.donations.every(isDonation);
}

function isAllianceLedger(value: unknown): boolean {
  const keys = new Set([
    'techPointsPool', 'vaultAMF', 'playerEnergyDonated', 'playerAMFDonated', 'playerTechDonated', 'playerRallyContrib',
    'allianceTotalEnergyDonated', 'allianceTotalAMFDonated', 'ralliesWon', 'pyramidsCaptured', 'totalDividendsClaimed',
  ]);
  const required = [...keys].filter((key) => key !== 'totalDividendsClaimed');
  return isRecord(value) && hasOnlyKeys(value, keys) && hasRequiredKeys(value, required) &&
    [...keys].every((key) => !Object.hasOwn(value, key) || isNonNegativeNumber(value[key]));
}

function isActiveResearch(value: unknown): boolean {
  const keys = new Set(['techId', 'targetLevel', 'startedAt', 'endsAt', 'helpsReceived']);
  return isRecord(value) && hasOnlyKeys(value, keys) && hasRequiredKeys(value, [...keys]) &&
    typeof value.techId === 'string' && TECHS.has(value.techId) &&
    ['targetLevel', 'startedAt', 'endsAt', 'helpsReceived'].every((key) => isNonNegativeNumber(value[key]));
}

function isRallyDragon(value: unknown): boolean {
  const keys = new Set(['id', 'name', 'skin', 'rarity', 'level', 'power']);
  return isRecord(value) && hasOnlyKeys(value, keys) && hasRequiredKeys(value, [...keys]) && isText(value.id, 128) &&
    isText(value.name, 100) && typeof value.skin === 'string' && SKINS.has(value.skin) && typeof value.rarity === 'string' &&
    RARITIES.has(value.rarity) && isNonNegativeNumber(value.level) && isNonNegativeNumber(value.power);
}

function isRallyParticipant(value: unknown): boolean {
  const keys = new Set(['id', 'name', 'role', 'power', 'dragonsCount', 'dragons', 'joinedAt']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys)) return false;
  return isText(value.id, 128) && isText(value.name, 128) && isMemberRole(value.role) && isNonNegativeNumber(value.power) &&
    isNonNegativeInteger(value.dragonsCount) && isNonNegativeInteger(value.joinedAt) &&
    (!Object.hasOwn(value, 'dragons') || (Array.isArray(value.dragons) && value.dragons.length <= 100 && value.dragons.every(isRallyDragon)));
}

function isActiveRally(value: unknown): boolean {
  const keys = new Set([
    'id', 'targetId', 'targetNameAr', 'targetType', 'coords', 'requiredPower', 'maxSlots', 'prepMinutes', 'startedAt',
    'marchEndsAt', 'lootMultiplier', 'participants', 'status', 'helpUsedCount',
  ]);
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, [...keys])) return false;
  const coords = value.coords;
  return isText(value.id, 128) && isText(value.targetId, 128) && isText(value.targetNameAr, 200, true) &&
    ['PYRAMID', 'MONSTER', 'EVENT'].includes(String(value.targetType)) && isRecord(coords) && hasOnlyKeys(coords, new Set(['x', 'y'])) &&
    isFiniteNumber(coords.x) && isFiniteNumber(coords.y) &&
    ['requiredPower', 'maxSlots', 'prepMinutes', 'startedAt', 'marchEndsAt', 'lootMultiplier', 'helpUsedCount'].every((key) => isNonNegativeNumber(value[key])) &&
    Array.isArray(value.participants) && value.participants.length <= 1000 && value.participants.every(isRallyParticipant) &&
    ['GATHERING', 'READY', 'RESOLVED'].includes(String(value.status));
}

function isOccupiedSite(value: unknown): boolean {
  const keys = new Set(['targetId', 'nameAr', 'coords', 'occupiedAt', 'expiresAt', 'hourlyCornVault', 'hourlyTechPts', 'lastHarvestAt']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, [...keys])) return false;
  const coords = value.coords;
  return isText(value.targetId, 128) && isText(value.nameAr, 200, true) && isRecord(coords) && hasOnlyKeys(coords, new Set(['x', 'y'])) &&
    isFiniteNumber(coords.x) && isFiniteNumber(coords.y) &&
    ['occupiedAt', 'expiresAt', 'hourlyCornVault', 'hourlyTechPts', 'lastHarvestAt'].every((key) => isNonNegativeNumber(value[key]));
}

function isAllianceNotification(value: unknown): boolean {
  const categories = new Set(['RALLY_STARTED', 'RALLY_READY', 'RESEARCH_DONE', 'LEVEL_UP', 'PYRAMID_CAPTURED', 'DIVIDEND_READY']);
  const keys = new Set(['id', 'category', 'titleAr', 'bodyAr', 'createdAt', 'read', 'targetSubTab', 'inviteText']);
  if (!isRecord(value) || !hasOnlyKeys(value, keys) || !hasRequiredKeys(value, ['id', 'category', 'titleAr', 'bodyAr', 'createdAt', 'read', 'targetSubTab'])) return false;
  return isText(value.id, 128) && typeof value.category === 'string' && categories.has(value.category) &&
    isText(value.titleAr, 300, true) && isText(value.bodyAr, 1000, true) && isNonNegativeInteger(value.createdAt) &&
    typeof value.read === 'boolean' && typeof value.targetSubTab === 'string' && ACTION_TABS.has(value.targetSubTab) &&
    (!Object.hasOwn(value, 'inviteText') || isText(value.inviteText, 1000, true));
}

function isRewardPool(value: unknown): boolean {
  const keys = new Set(['corn', 'allianceCoins', 'stars', 'AMF', 'cycleNumber']);
  return isRecord(value) && hasOnlyKeys(value, keys) && hasRequiredKeys(value, [...keys]) &&
    ['corn', 'allianceCoins', 'stars', 'AMF', 'cycleNumber'].every((key) => isNonNegativeNumber(value[key]));
}

function isPack(value: unknown): boolean {
  const required = ['joined', 'packName', 'power', 'members', 'treasuryCorn', 'messages'];
  if (!isRecord(value) || !hasOnlyKeys(value, PACK_KEYS) || !hasRequiredKeys(value, required)) return false;
  if (typeof value.joined !== 'boolean' || !isText(value.packName, 128, true) || !isNonNegativeNumber(value.power) ||
      !isNonNegativeInteger(value.members) || !isNonNegativeNumber(value.treasuryCorn) ||
      !Array.isArray(value.messages) || value.messages.length > 1000 || !value.messages.every(isPackMessage)) return false;

  const optionalStrings = ['allianceId', 'leaderPublicId', 'leaderName', 'inviteCode', 'motto'];
  if (optionalStrings.some((key) => Object.hasOwn(value, key) && !isText(value[key], 300, true))) return false;
  if (Object.hasOwn(value, 'visibility') && !['PUBLIC', 'SECRET'].includes(String(value.visibility))) return false;
  if (Object.hasOwn(value, 'emblemId') && !EMBLEMS.has(String(value.emblemId))) return false;
  const numericKeys = [
    'level', 'xp', 'allianceCoins', 'contributionTotal', 'activityPoints', 'donationsToday', 'helpsToday', 'bossLevel',
    'bossHp', 'bossMaxHp', 'bossAttacksToday', 'lastBreedHelpAt', 'lastDividendAt',
  ];
  if (numericKeys.some((key) => Object.hasOwn(value, key) && !isNonNegativeNumber(value[key]))) return false;
  if (Object.hasOwn(value, 'realMembers') && (!Array.isArray(value.realMembers) || value.realMembers.length > 1000 || !value.realMembers.every(isRealMember))) return false;
  if (Object.hasOwn(value, 'talents') && !isSquadTalents(value.talents)) return false;
  if (Object.hasOwn(value, 'claimedActivityChests') && !isNonNegativeIntegerArray(value.claimedActivityChests)) return false;
  if (Object.hasOwn(value, 'claimedAllianceQuests') && !isStringArray(value.claimedAllianceQuests)) return false;
  if (Object.hasOwn(value, 'questBaselines')) {
    const baselines = value.questBaselines;
    if (!isRecord(baselines) || !hasOnlyKeys(baselines, new Set(['feeds', 'merges', 'errands'])) ||
        !hasRequiredKeys(baselines, ['feeds', 'merges', 'errands']) || !['feeds', 'merges', 'errands'].every((key) => isNonNegativeNumber(baselines[key]))) return false;
  }
  if (Object.hasOwn(value, 'gifts') && (!Array.isArray(value.gifts) || value.gifts.length > 1000 || !value.gifts.every(isGift))) return false;
  if (Object.hasOwn(value, 'logs') && (!Array.isArray(value.logs) || value.logs.length > 1000 || !value.logs.every(isAllianceLog))) return false;
  if (Object.hasOwn(value, 'coopProgress') && !isNumericRecord(value.coopProgress)) return false;
  if (Object.hasOwn(value, 'claimedCoopGoals') && !isStringArray(value.claimedCoopGoals)) return false;
  if (Object.hasOwn(value, 'memberRoles')) {
    const roles = value.memberRoles;
    if (!isRecord(roles) || Object.entries(roles).length > 1000 || Object.entries(roles).some(([id, role]) => !id || !isMemberRole(role))) return false;
  }
  if (Object.hasOwn(value, 'kickedMemberIds') && !isStringArray(value.kickedMemberIds)) return false;
  if (Object.hasOwn(value, 'joinConditions') && !isJoinConditions(value.joinConditions)) return false;
  if (Object.hasOwn(value, 'convertedBlessingIds') && !isStringArray(value.convertedBlessingIds)) return false;
  if (Object.hasOwn(value, 'swarmDragon') && !isSwarmDragon(value.swarmDragon)) return false;
  if (Object.hasOwn(value, 'ledger') && !isAllianceLedger(value.ledger)) return false;
  if (Object.hasOwn(value, 'techLevels') && !isExactNumericRecord(value.techLevels, TECHS)) return false;
  if (Object.hasOwn(value, 'techFunding') && !isExactNumericRecord(value.techFunding, TECHS)) return false;
  if (Object.hasOwn(value, 'activeResearch') && value.activeResearch !== null && !isActiveResearch(value.activeResearch)) return false;
  if (Object.hasOwn(value, 'activeRally') && value.activeRally !== null && !isActiveRally(value.activeRally)) return false;
  if (Object.hasOwn(value, 'occupiedSites') && (!Array.isArray(value.occupiedSites) || value.occupiedSites.length > 1000 || !value.occupiedSites.every(isOccupiedSite))) return false;
  if (Object.hasOwn(value, 'mapCooldowns') && !isNumericRecord(value.mapCooldowns)) return false;
  if (Object.hasOwn(value, 'notifications') && (!Array.isArray(value.notifications) || value.notifications.length > 1000 || !value.notifications.every(isAllianceNotification))) return false;
  if (Object.hasOwn(value, 'rewardPool') && !isRewardPool(value.rewardPool)) return false;
  return true;
}

/** Runtime contract for the complete alliance section; unknown nested keys fail closed. */
export function isCanonicalAllianceSection(value: unknown): value is Dict {
  return isRecord(value) && hasOnlyKeys(value, new Set(['pack'])) && hasRequiredKeys(value, ['pack']) && isPack(value.pack);
}
