export const PLAYER_STATE_SECTION_KEYS = [
  'profile',
  'eggs',
  'content',
  'market',
  'alliance',
  'competition',
  'stats',
  'settings',
] as const;

const REQUIRED_RESTORATION_DOMAINS = [
  'player-profile',
  'wallet',
  'owned-dragons',
  'inventory',
  'display-preferences',
  'versioned-json-sections',
  'complete-egg-board-and-breeding-storage',
  'dragon-customization-vault-storage',
  'server-authoritative-claims-and-progression',
  'market-and-escrow-domain-storage',
  'alliance-and-competition-domain-storage',
  'react-game-state-round-trip-adapter',
] as const;

const REQUIRED_SECTION_FIELDS: Record<(typeof PLAYER_STATE_SECTION_KEYS)[number], readonly string[]> = {
  profile: ['username', 'activeDuckIndex', 'unlockedSlots', 'weekendEventIndex'],
  eggs: ['luckyBreedingEggs', 'grid', 'eggQueue'],
  content: [
    'godOrders', 'godCards', 'claimedDailyLevelRewards', 'claimedChallengeRewards', 'claimedAchievements',
    'claimedSocials', 'claimedHeartMilestones', 'claimedTreasureSteps', 'claimedHonorPacks', 'usedPromoCodes',
    'flipCoins', 'unlockedSkins',
  ],
  market: ['marketListings', 'activeEscrowBids', 'followedAuctionIds'],
  alliance: ['pack'],
  competition: ['tournament', 'league', 'battlePass'],
  stats: ['treasury', 'dailyTasks', 'stats', 'activeBuffs'],
  settings: ['muted'],
};

export interface PlayerCoreStateSnapshot {
  schemaVersion: 2;
  stateVersion: number;
  profile: { username: string | null; firstName: string };
  wallet: {
    cornUnits: number;
    starsUnits: number;
    amfCents: number;
    allianceCoinUnits: number;
    medalUnits: number;
  };
  dragons: Array<Record<string, unknown>>;
  inventory: Array<Record<string, unknown>>;
  sections: Partial<Record<(typeof PLAYER_STATE_SECTION_KEYS)[number], {
    stateVersion: number;
    schemaVersion: number;
    data: Record<string, unknown>;
  }>>;
  feedProgress?: {
    progressVersion: number;
    totalFeeds: number;
    hearts: number;
    battlePassXp: number;
  } | null;
  restoration: {
    status: 'ready';
    supportedDomains: string[];
    missingDomains: [];
  };
  preferences: {
    muted: boolean;
    hapticsEnabled: boolean;
    dragonMotionEnabled: boolean;
    notificationPrefs: {
      enabled: boolean;
      auctions: boolean;
      feeding: boolean;
      events: boolean;
      tasks: boolean;
    };
  };
}

export type PlayerCoreStateReadResult =
  | { kind: 'ready'; snapshot: PlayerCoreStateSnapshot }
  | { kind: 'partial'; missingDomains: string[] }
  | { kind: 'unauthenticated' }
  | { kind: 'unavailable'; reason: 'http' | 'network' | 'invalid-response' | 'unsupported-schema' };

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isSafeInteger(value: unknown, minimum = 0): value is number {
  return Number.isSafeInteger(value) && Number(value) >= minimum;
}

function isObjectArray(value: unknown): value is Array<Record<string, unknown>> {
  return Array.isArray(value) && value.every(isRecord);
}

function isCollectionKind(value: unknown): value is 'ROSTER' | 'CUSTOMIZED_VAULT' | 'UNCLASSIFIED' {
  return value === 'ROSTER' || value === 'CUSTOMIZED_VAULT' || value === 'UNCLASSIFIED';
}

function findMissingRestoreCoverage(value: Record<string, unknown>): string[] | null {
  const restoration = value.restoration;
  const sections = value.sections;
  if (!isRecord(restoration) || restoration.status !== 'ready' ||
      !isStringArray(restoration.supportedDomains) || !Array.isArray(restoration.missingDomains) ||
      !restoration.missingDomains.every((domain) => typeof domain === 'string') || !isRecord(sections)) return null;

  const missing = new Set<string>(restoration.missingDomains as string[]);
  for (const domain of REQUIRED_RESTORATION_DOMAINS) {
    if (!restoration.supportedDomains.includes(domain)) missing.add(domain);
  }

  for (const sectionKey of PLAYER_STATE_SECTION_KEYS) {
    const section = sections[sectionKey];
    if (section === undefined) {
      missing.add(`section:${sectionKey}`);
      continue;
    }
    if (!isRecord(section) || !isRecord(section.data) || section.schemaVersion !== 1 ||
        !isSafeInteger(section.stateVersion, 1)) return null;
    const expectedFields = REQUIRED_SECTION_FIELDS[sectionKey];
    const actualFields = Object.keys(section.data);
    if (actualFields.some((field) => !expectedFields.includes(field))) return null;
    for (const field of expectedFields) {
      if (!Object.hasOwn(section.data, field)) missing.add(`section:${sectionKey}.${field}`);
    }
  }

  if (!isObjectArray(value.dragons)) return null;
  if (value.dragons.some((dragon) => !isCollectionKind(dragon.collectionKind))) {
    if (value.dragons.some((dragon) => dragon.collectionKind !== undefined && !isCollectionKind(dragon.collectionKind))) return null;
    missing.add('dragon-collection-classification');
  } else if (value.dragons.some((dragon) => dragon.collectionKind === 'UNCLASSIFIED')) {
    missing.add('dragon-collection-classification');
  }

  return [...missing];
}

function parseReadySnapshot(value: unknown): PlayerCoreStateSnapshot | null {
  if (!isRecord(value) || value.schemaVersion !== 2) return null;
  if (!isSafeInteger(value.stateVersion)) return null;
  if (!isRecord(value.profile) ||
      !(value.profile.username === null || typeof value.profile.username === 'string') ||
      typeof value.profile.firstName !== 'string') return null;
  const wallet = value.wallet;
  if (!isRecord(wallet) || [
    'cornUnits', 'starsUnits', 'amfCents', 'allianceCoinUnits', 'medalUnits',
  ].some((key) => !isSafeInteger(wallet[key]))) return null;
  if (!isObjectArray(value.dragons) || !isObjectArray(value.inventory)) return null;
  if (value.dragons.some((dragon) => dragon.collectionKind !== undefined && !isCollectionKind(dragon.collectionKind))) return null;
  if (!isRecord(value.sections)) return null;
  let feedProgress: PlayerCoreStateSnapshot['feedProgress'] = null;
  if (value.feedProgress !== undefined && value.feedProgress !== null) {
    if (!isRecord(value.feedProgress) ||
        !isSafeInteger(value.feedProgress.progressVersion, 1) ||
        !isSafeInteger(value.feedProgress.totalFeeds) ||
        !isSafeInteger(value.feedProgress.hearts) ||
        !isSafeInteger(value.feedProgress.battlePassXp) ||
        Object.keys(value.feedProgress).length !== 4) return null;
    feedProgress = {
      progressVersion: value.feedProgress.progressVersion,
      totalFeeds: value.feedProgress.totalFeeds,
      hearts: value.feedProgress.hearts,
      battlePassXp: value.feedProgress.battlePassXp,
    };
  }

  const sections: PlayerCoreStateSnapshot['sections'] = {};
  for (const [key, rawSection] of Object.entries(value.sections)) {
    if (!(PLAYER_STATE_SECTION_KEYS as readonly string[]).includes(key) || !isRecord(rawSection) ||
        !isSafeInteger(rawSection.stateVersion, 1) || rawSection.schemaVersion !== 1 || !isRecord(rawSection.data)) return null;
    sections[key as (typeof PLAYER_STATE_SECTION_KEYS)[number]] = {
      stateVersion: rawSection.stateVersion,
      schemaVersion: rawSection.schemaVersion,
      data: rawSection.data,
    };
  }

  if (!isRecord(value.restoration) || value.restoration.status !== 'ready' ||
      !isStringArray(value.restoration.supportedDomains) ||
      !Array.isArray(value.restoration.missingDomains) || value.restoration.missingDomains.length !== 0) return null;
  const preferences = value.preferences;
  if (!isRecord(preferences) ||
      typeof preferences.muted !== 'boolean' ||
      typeof preferences.hapticsEnabled !== 'boolean' ||
      typeof preferences.dragonMotionEnabled !== 'boolean' ||
      !isRecord(preferences.notificationPrefs)) return null;
  const notificationPrefs = preferences.notificationPrefs;
  const notificationKeys = ['enabled', 'auctions', 'feeding', 'events', 'tasks'];
  if (Object.keys(notificationPrefs).length !== notificationKeys.length ||
      Object.keys(notificationPrefs).some((key) => !notificationKeys.includes(key)) ||
      notificationKeys.some((key) => typeof notificationPrefs[key] !== 'boolean')) return null;

  return {
    schemaVersion: 2,
    stateVersion: value.stateVersion,
    profile: { username: value.profile.username, firstName: value.profile.firstName },
    wallet: {
      cornUnits: wallet.cornUnits as number,
      starsUnits: wallet.starsUnits as number,
      amfCents: wallet.amfCents as number,
      allianceCoinUnits: wallet.allianceCoinUnits as number,
      medalUnits: wallet.medalUnits as number,
    },
    dragons: value.dragons,
    inventory: value.inventory,
    sections,
    feedProgress,
    restoration: {
      status: 'ready',
      supportedDomains: value.restoration.supportedDomains,
      missingDomains: [],
    },
    preferences: {
      muted: preferences.muted,
      hapticsEnabled: preferences.hapticsEnabled,
      dragonMotionEnabled: preferences.dragonMotionEnabled,
      notificationPrefs: {
        enabled: notificationPrefs.enabled as boolean,
        auctions: notificationPrefs.auctions as boolean,
        feeding: notificationPrefs.feeding as boolean,
        events: notificationPrefs.events as boolean,
        tasks: notificationPrefs.tasks as boolean,
      },
    },
  };
}

export async function readReadyPlayerCoreState(
  fetcher: FetchLike = fetch,
): Promise<PlayerCoreStateReadResult> {
  let response: Response;
  try {
    response = await fetcher('/api/player/core-state', {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
    });
  } catch {
    return { kind: 'unavailable', reason: 'network' };
  }

  if (response.status === 401) return { kind: 'unauthenticated' };
  if (!response.ok) return { kind: 'unavailable', reason: 'http' };

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { kind: 'unavailable', reason: 'invalid-response' };
  }
  if (!isRecord(payload) || payload.ok !== true || !isRecord(payload.coreState)) {
    return { kind: 'unavailable', reason: 'invalid-response' };
  }

  const coreState = payload.coreState;
  if (coreState.schemaVersion !== 2) return { kind: 'unavailable', reason: 'unsupported-schema' };
  if (isRecord(coreState.restoration) && coreState.restoration.status === 'partial' &&
      isStringArray(coreState.restoration.missingDomains)) {
    return { kind: 'partial', missingDomains: coreState.restoration.missingDomains };
  }

  const snapshot = parseReadySnapshot(coreState);
  if (!snapshot) return { kind: 'unavailable', reason: 'invalid-response' };

  const missingCoverage = findMissingRestoreCoverage(coreState);
  if (missingCoverage === null) return { kind: 'unavailable', reason: 'invalid-response' };
  if (missingCoverage.length > 0) return { kind: 'partial', missingDomains: missingCoverage };
  return { kind: 'ready', snapshot };
}
