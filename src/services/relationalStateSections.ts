import type { GameState } from '../types/game.ts';

export const RELATIONAL_SECTIONS = [
  'profile',
  'eggs',
  'content',
  'market',
  'alliance',
  'competition',
  'stats',
  'settings',
] as const;

export type RelationalSectionKey = (typeof RELATIONAL_SECTIONS)[number];
export type RelationalSectionData = Record<string, unknown>;

const SECTION_GAME_STATE_KEYS: Record<RelationalSectionKey, readonly (keyof GameState)[]> = {
  profile: ['username', 'activeDuckIndex', 'unlockedSlots', 'weekendEventIndex', 'weekendEventEndsAt'],
  eggs: ['breedingEggs', 'luckyBreedingEggs', 'grid', 'eggQueue'],
  content: [
    'godOrders', 'godCards', 'claimedDailyLevelRewards', 'claimedChallengeRewards', 'claimedAchievements',
    'claimedSocials', 'claimedHeartMilestones', 'claimedTreasureSteps', 'claimedHonorPacks', 'usedPromoCodes',
    'flipCoins', 'unlockedSkins',
  ],
  market: ['marketListings', 'activeEscrowBids', 'followedAuctionIds'],
  alliance: ['pack'],
  competition: ['tournament', 'league', 'battlePass'],
  stats: ['treasury', 'dailyTasks', 'stats', 'activeBuffs'],
  settings: ['notificationPrefs', 'muted', 'hapticsEnabled', 'dragonMotionEnabled'],
};

export type RelationalSectionRow = {
  section_key: RelationalSectionKey;
  state_version: number;
  data: RelationalSectionData;
};

type PersistedGridCell = Omit<GameState['grid'][number], 'justMerged'>;

function splitPersistedGrid(state: GameState): PersistedGridCell[] {
  return state.grid.map(({ justMerged: _justMerged, ...cell }) => cell);
}

export function splitGameState(state: GameState): Record<RelationalSectionKey, RelationalSectionData> {
  return {
    profile: {
      username: state.username,
      activeDuckIndex: state.activeDuckIndex,
      unlockedSlots: state.unlockedSlots,
      weekendEventIndex: state.weekendEventIndex,
      weekendEventEndsAt: state.weekendEventEndsAt,
    },
    eggs: {
      breedingEggs: state.breedingEggs,
      luckyBreedingEggs: state.luckyBreedingEggs ?? [],
      grid: splitPersistedGrid(state),
      eggQueue: state.eggQueue,
    },
    content: {
      godOrders: state.godOrders,
      godCards: state.godCards,
      claimedDailyLevelRewards: state.claimedDailyLevelRewards,
      claimedChallengeRewards: state.claimedChallengeRewards,
      claimedAchievements: state.claimedAchievements,
      claimedSocials: state.claimedSocials,
      claimedHeartMilestones: state.claimedHeartMilestones,
      claimedTreasureSteps: state.claimedTreasureSteps,
      claimedHonorPacks: state.claimedHonorPacks,
      usedPromoCodes: state.usedPromoCodes,
      flipCoins: state.flipCoins,
      unlockedSkins: state.unlockedSkins,
    },
    market: {
      marketListings: state.marketListings,
      activeEscrowBids: state.activeEscrowBids ?? [],
      followedAuctionIds: state.followedAuctionIds ?? [],
    },
    alliance: { pack: state.pack },
    competition: {
      tournament: state.tournament,
      league: state.league,
      battlePass: state.battlePass,
    },
    stats: {
      treasury: state.treasury,
      dailyTasks: state.dailyTasks,
      stats: state.stats,
      activeBuffs: state.activeBuffs,
    },
    settings: {
      notificationPrefs: state.notificationPrefs,
      muted: state.muted,
      hapticsEnabled: state.hapticsEnabled,
      dragonMotionEnabled: state.dragonMotionEnabled,
    },
  };
}

function assignSection(
  target: GameState,
  section: RelationalSectionKey,
  data: RelationalSectionData,
): GameState {
  const allowedKeys = SECTION_GAME_STATE_KEYS[section];
  const allowedData = Object.fromEntries(
    Object.entries(data).filter(([key]) => allowedKeys.includes(key as keyof GameState)),
  );
  return Object.assign(target, allowedData);
}

export function mergeGameStateSections(
  base: GameState,
  sections: Partial<Record<RelationalSectionKey, RelationalSectionData>>,
): GameState {
  let state = { ...base };
  const profile = sections.profile;
  if (profile) state = assignSection(state, 'profile', profile);
  const eggs = sections.eggs;
  if (eggs) state = assignSection(state, 'eggs', eggs);
  const content = sections.content;
  if (content) state = assignSection(state, 'content', content);
  const market = sections.market;
  if (market) state = assignSection(state, 'market', market);
  const alliance = sections.alliance;
  if (alliance) state = assignSection(state, 'alliance', alliance);
  const competition = sections.competition;
  if (competition) state = assignSection(state, 'competition', competition);
  const stats = sections.stats;
  if (stats) state = assignSection(state, 'stats', stats);
  const settings = sections.settings;
  if (settings) state = assignSection(state, 'settings', settings);
  return state;
}
