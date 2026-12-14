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

export type RelationalSectionRow = {
  section_key: RelationalSectionKey;
  state_version: number;
  data: RelationalSectionData;
};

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
      grid: state.grid,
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

function assign<T extends Record<string, unknown>>(target: T, data: RelationalSectionData): T {
  return Object.assign(target, data);
}

export function mergeGameStateSections(
  base: GameState,
  sections: Partial<Record<RelationalSectionKey, RelationalSectionData>>,
): GameState {
  let state = { ...base };
  const profile = sections.profile;
  if (profile) state = assign(state, profile) as GameState;
  const eggs = sections.eggs;
  if (eggs) state = assign(state, eggs) as GameState;
  const content = sections.content;
  if (content) state = assign(state, content) as GameState;
  const market = sections.market;
  if (market) state = assign(state, market) as GameState;
  const alliance = sections.alliance;
  if (alliance) state = assign(state, alliance) as GameState;
  const competition = sections.competition;
  if (competition) state = assign(state, competition) as GameState;
  const stats = sections.stats;
  if (stats) state = assign(state, stats) as GameState;
  const settings = sections.settings;
  if (settings) state = assign(state, settings) as GameState;
  return state;
}
