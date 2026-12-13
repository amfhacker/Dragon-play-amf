import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AllianceEmblemId,
  AllianceJoinConditions,
  AllianceMemberRole,
  AllianceTechId,
  AllianceVisibility,
  AppScreen,
  AuctionMarketSnapshot,
  AuctionSettlementPrompt,
  AuctionVisualAlert,
  BreedingSpeedupTier,
  CompetitionParticipantEntry,
  DragonAuctionRecord,
  Duck,
  DuckAuraId,
  DuckGearId,
  DuckSkinId,
  GameState,
  LocalNotificationPrefs,
  LuckyBreedingEgg,
  MainTab,
  PlayerLeaderboardEntry,
  RealAllianceDirectoryItem,
  RealAllianceMemberSnapshot,
  RewardBundle,
  SquadTalentKey,
  SwarmDragonGearSlot,
  SwarmDragonUpgradeKey,
} from '../types/game.ts';
import { RARITY_STYLE, WEEKEND_EVENTS, getFeedCost } from '../data/gameData.ts';
import {
  ALLIANCE_DONATION_TIERS,
  AUCTION_FORBIDDEN_RARITY_MESSAGE,
  AUCTION_MARKET_MODE_SPECS,
  AUCTION_MARKET_SPECS,
  AllianceCoopMissionMeta,
  AllianceDonationKind,
  AllianceQuestMeta,
  AllianceShopOffer,
  AutoDragonAuctionQuote,
  calculateAuctionNetProceeds,
  computeAutoDragonAuctionQuote,
  createInitialAllianceLedger,
  createInitialAllianceLogs,
  createInitialAllianceNotifications,
  createInitialCoopProgress,
  createInitialRewardPool,
  createInitialSwarmDragonState,
  createInitialTechFunding,
  createInitialTechLevels,
  normalizeDragonAuctionRecords,
  resolveAuctionMarketKey,
  resolveLiveAuctionMarketSnapshots,
  ECONOMY_LIMITS,
  RelicForgeOffer,
  getFirstUnlockedDragonIndex,
  getLevelRequiredFeeds,
  getPlayerTier,
  isAllowedAuctionRarity,
  isDragonSlotLocked,
  normalizeDragonSlots,
  resolveDragonSize,
} from '../utils/economyEngine.ts';
import {
  buildTelegramAuctionDeepLink,
  getTelegramLaunchTarget,
  getTelegramUser,
  initTelegramWebApp,
  setTelegramHapticsEnabled,
  shareViaTelegram,
  subscribeTelegramLifecycle,
  triggerTelegramHaptic,
} from '../utils/telegram.ts';
import { bootstrapLegacyTelegramSession, LegacyTelegramSessionError } from '../services/legacyTelegramSession.ts';
import { getLegacyPlayerStateApiService } from '../services/legacyPlayerStateApiService.ts';
import { getSocialPersistenceService, type SocialSnapshot } from '../services/socialPersistenceService.ts';
import { loadSharedLeaderboard } from '../services/sharedLeaderboardService.ts';
import {
  cancelScheduledNotification,
  flushDueScheduledNotifications,
  getLocalNotificationPermissionState,
  isAppBackgrounded,
  LocalNotificationPermissionState,
  normalizeNotificationPrefs,
  NotificationTargetTab,
  registerNotificationServiceWorker,
  requestLocalNotificationPermission,
  scheduleLocalNotification,
  sendLocalNotification,
  subscribeNotificationNavigation,
} from '../utils/localNotifications.ts';
import { soundFX } from '../utils/sound.ts';
import {
  CentralActionReceipt,
  CentralGameAction,
  HapticKind,
  SoundEffectKind,
  evaluateCentralAction,
  evaluateDeadlineTick,
  fillGridFromQueue,
  getOrCreateLocalPlayerId,
  loadLocalAlliances,
  loadLocalAuctionMarkets,
  loadLocalAuctions,
  loadSavedState,
  saveLocalAlliances as saveTransientAlliances,
  saveLocalAuctionMarkets as saveTransientAuctionMarkets,
  saveLocalAuctions as saveTransientAuctions,
  withBurnedEnergy,
  withBurnedStars,
  withEarnedEnergy,
  withEarnedStars,
  writeCompactedSave,
} from '../engine/index.ts';
import {
  AdChainSnapshot,
  claimSequentialAdReward,
  fetchAdChainState,
  watchSequentialAd,
} from '../services/adsgramService.ts';

function buildDefaultAuctionMarkets(nowMs = Date.now()): AuctionMarketSnapshot[] {
  const keys: Array<'UNCOMMON' | 'RARE' | 'EPIC' | 'LEGENDARY'> = [
    'UNCOMMON',
    'RARE',
    'EPIC',
    'LEGENDARY',
  ];
  return keys.map((key) => {
    const spec = AUCTION_MARKET_SPECS[key];
    return {
      ...spec,
      marketMode: 'NORMAL',
      marketModeLabelAr: AUCTION_MARKET_MODE_SPECS.NORMAL.labelAr,
      currentCornPrice: spec.minCorn,
      currentStarsPrice: spec.minStars,
      queueLength: 0,
      activeAuctionId: null,
      pricesFrozen: false,
      lastTickAtMs: nowMs,
      nextTickAtMs: nowMs + spec.tickIntervalMs,
      lastDailyAtMs: nowMs,
      lastSaleAtMs: 0,
      lastPriceChangePct: 0,
      lastPriceDirection: 'FLAT',
      totalPurchases: 0,
      momentumPoints: 0,
    };
  });
}

export type ActiveModal = null | 'TOURNAMENT' | 'PASS' | 'WALLET' | 'PAUSE' | 'RANKINGS';
export type GodsSubTab = 'TREASURES' | 'TASKS' | 'GODS' | 'SHOP';
export type PlayerSessionStatus =
  | { kind: 'checking' }
  | { kind: 'ready' }
  | { kind: 'error'; code: string };

function playReceiptSound(sound?: SoundEffectKind) {
  if (!sound) return;
  if (typeof sound === 'object' && 'mergeTier' in sound) {
    soundFX.playMerge(sound.mergeTier);
    return;
  }
  switch (sound) {
    case 'tapFeed':
      soundFX.playTapFeed();
      break;
    case 'levelUp':
      soundFX.playLevelUp();
      break;
    case 'godConfirm':
      soundFX.playGodConfirm();
      break;
    case 'chestOpen':
      soundFX.playChestOpen();
      break;
    case 'claim':
      soundFX.playClaim();
      break;
    case 'tabSwitch':
      soundFX.playTabSwitch();
      break;
    case 'victory':
      soundFX.playVictory();
      break;
    case 'critHit':
      soundFX.playCritHit();
      break;
    case 'error':
      soundFX.playError();
      break;
  }
}

function playReceiptHaptic(haptic?: HapticKind) {
  if (haptic) triggerTelegramHaptic(haptic);
}

export function useGameController() {
  const [initialLoaded] = useState(() => loadSavedState());
  const [playerSaveService] = useState(() => getLegacyPlayerStateApiService());
  const [screen, setScreen] = useState<AppScreen>('TITLE');
  const [activeTab, setActiveTab] = useState<MainTab>('DUCKS');
  const [godsInitialSubTab, setGodsInitialSubTab] = useState<GodsSubTab>('GODS');
  const [marketPreselect, setMarketPreselect] = useState<{
    section: 'STORE' | 'DUCKS' | 'GODS';
    dragonId?: string;
    openComposer?: boolean;
    nonce: number;
  } | null>(null);
  const [modal, setModal] = useState<ActiveModal>(null);
  const [passInitialTab, setPassInitialTab] = useState<'SEASON' | 'DAILY'>('SEASON');
  const [state, setState] = useState<GameState>(initialLoaded.state);
  const [telegramDisplayName, setTelegramDisplayName] = useState<string | null>(null);
  const displayState = useMemo<GameState>(
    () => telegramDisplayName ? { ...state, username: telegramDisplayName } : state,
    [state, telegramDisplayName]
  );
  const visiblePlayerName = telegramDisplayName ?? state.username;
  const [hasSave, setHasSave] = useState<boolean>(initialLoaded.hasSave);
  const [sessionStatus, setSessionStatus] = useState<PlayerSessionStatus>({ kind: 'checking' });
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const retrySession = useCallback(() => setSessionAttempt((attempt) => attempt + 1), []);
  const [sharedLeaderboardState, setSharedLeaderboardState] = useState<{
    kind: 'idle' | 'loading' | 'ready' | 'error';
    entries: PlayerLeaderboardEntry[];
    currentEntryUid: string | null;
  }>({ kind: 'idle', entries: [], currentEntryUid: null });
  const [sharedLeaderboardRefresh, setSharedLeaderboardRefresh] = useState(0);
  const refreshSharedLeaderboard = useCallback(
    () => setSharedLeaderboardRefresh((attempt) => attempt + 1),
    []
  );
  const [offlineNoticeShown, setOfflineNoticeShown] = useState(false);
  const [timedBonusReadyAt, setTimedBonusReadyAt] = useState<number>(0);
  const [extraChestReadyAt, setExtraChestReadyAt] = useState<number>(() => initialLoaded.state.stats.extraChestReadyAt ?? 0);
  const [blitzEndsAt, setBlitzEndsAt] = useState<number>(0);
  const [cooldownNowMs, setCooldownNowMs] = useState<number>(() => Date.now());
  const [toast, setToast] = useState<string | null>(null);
  const [auctionVisualAlert, setAuctionVisualAlert] = useState<AuctionVisualAlert | null>(null);
  const [dismissedAuctionPromptIds, setDismissedAuctionPromptIds] = useState<string[]>([]);
  const [localNotifPermission, setLocalNotifPermission] = useState<LocalNotificationPermissionState>(
    () => getLocalNotificationPermissionState()
  );

  // Transient session state; durable state is loaded from Supabase.
  const [tgUserInfo] = useState<{ id?: number; username?: string } | null>(() => {
    const u = getTelegramUser();
    return u ? { id: u.id, username: u.username } : null;
  });
  const tgVerified = Boolean(tgUserInfo);
  const [verifiedPublicUid] = useState<string>(() => getOrCreateLocalPlayerId());
  const [liveAuctions, setLiveAuctions] = useState<DragonAuctionRecord[]>(() =>
    loadLocalAuctions()
  );
  const [auctionMarkets, setAuctionMarkets] = useState<AuctionMarketSnapshot[]>(() => {
    const saved = loadLocalAuctionMarkets();
    return saved.length > 0 ? saved : buildDefaultAuctionMarkets();
  });
  const [allianceDirectory, setAllianceDirectory] = useState<RealAllianceDirectoryItem[]>(() =>
    loadLocalAlliances()
  );

  const effectiveCurrentUid = verifiedPublicUid;
  const isOnlineAuthed = true;

  const [adChain, setAdChain] = useState<AdChainSnapshot | null>(null);
  const [adChainLoading, setAdChainLoading] = useState<boolean>(false);
  const [adChainBusyIndex, setAdChainBusyIndex] = useState<number | null>(null);

  const selfPowerTotal = useMemo(
    () => Math.max(1, Math.round(state.ducks.reduce((acc, d) => acc + (d.powerRating ?? 100), 0))),
    [state.ducks]
  );

  const leaderboardPlayers = useMemo<PlayerLeaderboardEntry[]>(() => {
    const active = state.ducks[state.activeDuckIndex] ?? state.ducks[0];
    return [
      {
        uid: effectiveCurrentUid,
        username: visiblePlayerName,
        avatarUrl: active?.skin ?? 'aqua',
        powerRating: selfPowerTotal,
        leaguePoints: state.league.points,
        AMF: state.AMF,
        tournamentScore: state.tournament.score,
        totalFeeds: state.stats.totalFeeds,
        allianceName: state.pack.joined ? state.pack.packName : '',
        dragonCount: state.ducks.length,
        activeDragonName: active?.name ?? 'تنين البداية',
        activeDragonSkin: active?.skin ?? 'aqua',
        activeDragonRarity: active?.rarity ?? 'COMMON',
        activeDragonLevel: active?.level ?? 1,
      },
    ];
  }, [
    effectiveCurrentUid,
    selfPowerTotal,
    visiblePlayerName,
    state.ducks,
    state.activeDuckIndex,
    state.league.points,
    state.AMF,
    state.tournament.score,
    state.stats.totalFeeds,
    state.pack.joined,
    state.pack.packName,
  ]);

  const competitionParticipants = useMemo<CompetitionParticipantEntry[]>(
    () => [
      {
        publicId: effectiveCurrentUid,
        name: visiblePlayerName,
        score: state.tournament.score,
        powerRating: selfPowerTotal,
      },
    ],
    [effectiveCurrentUid, visiblePlayerName, state.tournament.score, selfPowerTotal]
  );

  const feedChallenges = leaderboardPlayers;

  const competitionMeta = useMemo(
    () => ({
      cycleNumber: state.tournament.cycleNumber ?? 1,
      endsAt: state.tournament.resetAt ?? Date.now() + 86400000,
      activeEventIndex: state.weekendEventIndex ?? 0,
      eventEndsAt: state.weekendEventEndsAt ?? Date.now() + 43200000,
    }),
    [
      state.tournament.cycleNumber,
      state.tournament.resetAt,
      state.weekendEventIndex,
      state.weekendEventEndsAt,
    ]
  );

  const latestStateRef = useRef<GameState>(state);
  latestStateRef.current = state;
  const auctionMarketsRef = useRef<AuctionMarketSnapshot[]>(auctionMarkets);
  auctionMarketsRef.current = auctionMarkets;
  const liveAuctionsRef = useRef<DragonAuctionRecord[]>(liveAuctions);
  liveAuctionsRef.current = liveAuctions;
  const prevAuctionsMapRef = useRef<Map<string, DragonAuctionRecord>>(new Map());
  const notifiedOutbidKeysRef = useRef<Set<string>>(new Set());
  const notifiedEndedKeysRef = useRef<Set<string>>(new Set());
  const blitzEndsAtRef = useRef<number>(blitzEndsAt);
  blitzEndsAtRef.current = blitzEndsAt;
  const effectiveUidRef = useRef<string | null>(effectiveCurrentUid);
  effectiveUidRef.current = effectiveCurrentUid;
  const dirtySaveRef = useRef<boolean>(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveInFlightRef = useRef(false);
  const saveGenerationRef = useRef(0);
  const saveRetryAttemptRef = useRef(0);
  const cloudPlayerIdRef = useRef<string | null>(null);
  const cloudStateVersionRef = useRef<number | null>(null);
  const cloudSaveReadyRef = useRef(false);
  const [socialPersistence] = useState(() => getSocialPersistenceService());
  const socialStateReadyRef = useRef(false);
  const socialSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const allianceDirectoryRef = useRef<RealAllianceDirectoryItem[]>(allianceDirectory);
  allianceDirectoryRef.current = allianceDirectory;
  const persistSocialSnapshot = useCallback((patch: Partial<SocialSnapshot>) => {
    const snapshot: SocialSnapshot = {
      auctions: patch.auctions ?? liveAuctionsRef.current,
      auctionMarkets: patch.auctionMarkets ?? auctionMarketsRef.current,
      allianceDirectory: patch.allianceDirectory ?? allianceDirectoryRef.current,
    };
    saveTransientAuctions(snapshot.auctions);
    saveTransientAuctionMarkets(snapshot.auctionMarkets);
    saveTransientAlliances(snapshot.allianceDirectory);
    const playerId = cloudPlayerIdRef.current;
    if (socialPersistence && playerId && socialStateReadyRef.current) {
      const saveWithRetry = async () => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          try {
            await socialPersistence.save(playerId, snapshot);
            return;
          } catch (error) {
            if (attempt === 2) throw error;
            await new Promise((resolve) => setTimeout(resolve, 500 * (2 ** attempt)));
          }
        }
      };
      socialSaveQueueRef.current = socialSaveQueueRef.current
        .catch(() => undefined)
        .then(saveWithRetry)
        .catch((error: unknown) => {
          console.warn('[social state save] request failed after retries', error);
          setToast('تعذر حفظ بيانات المزاد أو التحالف مؤقتًا؛ حاول مجددًا عند عودة الاتصال.');
        });
    }
  }, [socialPersistence]);
  const lastAllianceDonateAtRef = useRef<number>(0);
  const prevReadyTaskIdsRef = useRef<Set<string>>(
    new Set(
      initialLoaded.state.dailyTasks
        .filter((t) => !t.claimed && t.progress >= t.target)
        .map((t) => t.id)
    )
  );
  const prevCostResetMapRef = useRef<Map<string, number>>(
    new Map(
      initialLoaded.state.ducks
        .filter((d) => Boolean(d.costResetEndsAt && d.costResetEndsAt > Date.now()))
        .map((d) => [d.id, d.costResetEndsAt as number])
    )
  );
  const prevBreedingMapRef = useRef<Map<string, number>>(
    new Map(
      initialLoaded.state.ducks
        .filter((d) => Boolean(d.breedingEndsAt && d.breedingEndsAt > Date.now()))
        .map((d) => [d.id, d.breedingEndsAt as number])
    )
  );
  const prevEventIndexRef = useRef<number>(
    initialLoaded.state.weekendEventIndex ?? 0
  );

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  const commitState = useCallback((next: GameState) => {
    latestStateRef.current = next;
    setState(next);
  }, []);

  // Conditional 1s ticker ONLY while timedBonus, extraChest, or blitz countdown is active
  useEffect(() => {
    const now = Date.now();
    if (timedBonusReadyAt <= now && blitzEndsAt <= now && extraChestReadyAt <= now) return;
    setCooldownNowMs(now);
    const id = setInterval(() => {
      const t = Date.now();
      setCooldownNowMs(t);
      if (t >= timedBonusReadyAt && t >= blitzEndsAt && t >= extraChestReadyAt) {
        clearInterval(id);
      }
    }, 1000);
    return () => clearInterval(id);
  }, [timedBonusReadyAt, blitzEndsAt, extraChestReadyAt]);

  const timedBonusReadyIn =
    timedBonusReadyAt > cooldownNowMs ? Math.ceil((timedBonusReadyAt - cooldownNowMs) / 1000) : 0;
  const extraChestReadyIn =
    extraChestReadyAt > cooldownNowMs ? Math.ceil((extraChestReadyAt - cooldownNowMs) / 1000) : 0;
  const blitzSecLeft =
    blitzEndsAt > cooldownNowMs ? Math.ceil((blitzEndsAt - cooldownNowMs) / 1000) : 0;

  // Auto-drop queued eggs when slots are free on the 30-slot grid
  useEffect(() => {
    if (state.eggQueue.length === 0) return;
    const hasFreeSlot = state.grid.some((c) => !c.locked && c.item === null);
    if (!hasFreeSlot) return;
    setState((prev) => {
      const filled = fillGridFromQueue(prev.grid, prev.eggQueue);
      if (filled.placedCount === 0) return prev;
      return {
        ...prev,
        grid: filled.grid,
        eggQueue: filled.eggQueue,
      };
    });
  }, [state.eggQueue, state.grid]);

  // === CENTRAL CLIENT ACTION DISPATCHER ===
  const runCentralAction = useCallback(
    (action: CentralGameAction, opts?: { silentToast?: boolean }): CentralActionReceipt => {
      const nowTs = Date.now();
      const currentBlitzLeft =
        blitzEndsAtRef.current > nowTs ? Math.ceil((blitzEndsAtRef.current - nowTs) / 1000) : 0;

      const outcome = evaluateCentralAction(latestStateRef.current, action, {
        nowTs,
        blitzSecLeft: currentBlitzLeft,
        effectiveCurrentUid: effectiveUidRef.current,
      });

      if (outcome.receipt.stateChanged && outcome.nextState !== latestStateRef.current) {
        commitState(outcome.nextState);
      }

      if (outcome.receipt.blitzEndsAt) {
        blitzEndsAtRef.current = outcome.receipt.blitzEndsAt;
        setBlitzEndsAt(outcome.receipt.blitzEndsAt);
      }
      if (outcome.receipt.timedBonusReadyAt) {
        setTimedBonusReadyAt(outcome.receipt.timedBonusReadyAt);
      }
      if (outcome.receipt.extraChestReadyAt) {
        setExtraChestReadyAt(outcome.receipt.extraChestReadyAt);
      }

      playReceiptSound(outcome.receipt.sound);
      playReceiptHaptic(outcome.receipt.haptic);

      if (!opts?.silentToast && outcome.receipt.message) {
        showToast(outcome.receipt.message);
      }

      return outcome.receipt;
    },
    [commitState, showToast]
  );

  const handleNotificationNavigate = useCallback(
    (targetTab: NotificationTargetTab) => {
      setScreen('PLAYING');
      if (targetTab === 'AUCTIONS') {
        setActiveTab('MARKET');
        setMarketPreselect({ section: 'DUCKS', nonce: Date.now() });
      } else if (targetTab === 'SWARM') {
        setActiveTab('GODS');
        setGodsInitialSubTab('GODS');
      } else if (targetTab === 'DUCKS') {
        setActiveTab('DUCKS');
      } else if (targetTab === 'TASKS') {
        setActiveTab('TASKS');
      } else if (targetTab === 'ARENA') {
        setActiveTab('ARENA');
      }
    },
    []
  );

  // === SERVER SNAPSHOT MERGE ===
  const detectAndNotifyAuctionEvents = useCallback(
    (list: DragonAuctionRecord[], uid: string | null): boolean => {
      const currentPrefs = normalizeNotificationPrefs(latestStateRef.current.notificationPrefs);
      const followedSet = new Set(latestStateRef.current.followedAuctionIds ?? []);
      const prevEscrow = latestStateRef.current.activeEscrowBids ?? [];
      let alertTriggered = false;

      for (const auc of list) {
        const prevAuc = prevAuctionsMapRef.current.get(auc.id);
        const escrowMatch = prevEscrow.find((eb) => eb.auctionId === auc.id);
        const isSeller = Boolean(uid && auc.sellerUid === uid);
        const wasHighestBidder = Boolean(uid && prevAuc?.highestBidderUid === uid);
        const isFollowed = followedSet.has(auc.id);
        const isParticipant =
          isSeller ||
          Boolean(escrowMatch) ||
          wasHighestBidder ||
          Boolean(uid && auc.highestBidderUid === uid) ||
          Boolean(uid && auc.winnerUid === uid);

        // 0. New bid alert on a followed auction (local push notification even while browsing elsewhere / exited)
        if (
          isFollowed &&
          auc.status === 'ACTIVE' &&
          prevAuc &&
          auc.bidCount > prevAuc.bidCount &&
          (!uid || auc.highestBidderUid !== uid)
        ) {
          const bidPriceText =
            auc.lastBidCurrency === 'CORN'
              ? `${auc.currentCornPrice.toLocaleString()} ⚡`
              : `${auc.currentStarsPrice.toLocaleString()} ★`;
          const followBidTag = `follow_bid:${auc.id}:${auc.bidCount}`;
          if (isAppBackgrounded()) {
            void sendLocalNotification(
              {
                tag: followBidTag,
                title: `🔔 مزايدة جديدة على ${auc.dragon.name}`,
                body: `السعر الحالي وصل إلى ${bidPriceText}${auc.highestBidderName ? ` · المتصدر: ${auc.highestBidderName}` : ''}`,
                category: 'auctions',
                targetTab: 'AUCTIONS',
                auctionId: auc.id,
              },
              currentPrefs,
              handleNotificationNavigate
            );
          } else if (!isParticipant) {
            showToast(`🔔 مزايدة جديدة على ${auc.dragon.name} (${bidPriceText})`);
          }
        }

        if (!uid || !isParticipant) continue;

        // 1. Outbid event (active auction where user was leading or holds escrow, now someone else leads)
        if (
          auc.status === 'ACTIVE' &&
          (wasHighestBidder || Boolean(escrowMatch)) &&
          auc.highestBidderUid &&
          auc.highestBidderUid !== uid
        ) {
          const outbidKey = `outbid:${auc.id}:${auc.bidCount}:${auc.highestBidderUid}`;
          if (!notifiedOutbidKeysRef.current.has(outbidKey)) {
            notifiedOutbidKeysRef.current.add(outbidKey);
            const refundText = escrowMatch
              ? escrowMatch.currency === 'CORN'
                ? `${escrowMatch.amount.toLocaleString()} ⚡`
                : `${escrowMatch.amount.toLocaleString()} ★`
              : '';
            soundFX.playAuctionAlert();
            triggerTelegramHaptic('warning');
            setAuctionVisualAlert({
              id: outbidKey,
              kind: 'OUTBID',
              auctionId: auc.id,
              dragonName: auc.dragon.name,
              rarity: auc.rarity,
              skin: auc.dragon.skin,
              message: `تم تجاوز سعرك على ${auc.dragon.name}!`,
              subMessage: refundText
                ? `المتصدر الحالي: ${auc.highestBidderName} · تم إرجاع ${refundText} لمحفظتك`
                : `المتصدر الحالي: ${auc.highestBidderName}`,
              createdAt: Date.now(),
            });
            void sendLocalNotification(
              {
                tag: outbidKey,
                title: `🚨 تم تجاوز سعرك على ${auc.dragon.name}`,
                body: refundText
                  ? `المتصدر: ${auc.highestBidderName} · تم إرجاع ${refundText} لمحفظتك`
                  : `المتصدر الحالي: ${auc.highestBidderName}`,
                category: 'auctions',
                targetTab: 'AUCTIONS',
                auctionId: auc.id,
              },
              currentPrefs,
              handleNotificationNavigate
            );
            alertTriggered = true;
          }
          continue;
        }

        // 2. Auction ended: Winner needs popup approval to receive dragon
        if (auc.status === 'SOLD' && auc.winnerUid === uid && !auc.buyerClaimed) {
          const endKey = `ended:won:${auc.id}`;
          if (!notifiedEndedKeysRef.current.has(endKey)) {
            notifiedEndedKeysRef.current.add(endKey);
            soundFX.playVictory();
            triggerTelegramHaptic('success');
            setAuctionVisualAlert({
              id: endKey,
              kind: 'WON',
              auctionId: auc.id,
              dragonName: auc.dragon.name,
              rarity: auc.rarity,
              skin: auc.dragon.skin,
              message: `مبروك! فزت بمزاد ${auc.dragon.name}`,
              subMessage: 'وافق الآن من الإشعار المنبثق لإضافة التنين لحسابك',
              createdAt: Date.now(),
            });
            void sendLocalNotification(
              {
                tag: endKey,
                title: `🏆 مبروك! فزت بمزاد ${auc.dragon.name}`,
                body: 'افتح التطبيق الآن للموافقة واستلام التنين في مجموعتك.',
                category: 'auctions',
                targetTab: 'AUCTIONS',
                auctionId: auc.id,
              },
              currentPrefs,
              handleNotificationNavigate
            );
            alertTriggered = true;
          }
          continue;
        }

        // 3. Auction ended: Seller sold dragon and needs popup approval to receive proceeds
        if (auc.status === 'SOLD' && isSeller && !auc.sellerClaimed) {
          const endKey = `ended:sold:${auc.id}`;
          if (!notifiedEndedKeysRef.current.has(endKey)) {
            notifiedEndedKeysRef.current.add(endKey);
            soundFX.playChestOpen();
            triggerTelegramHaptic('success');
            setAuctionVisualAlert({
              id: endKey,
              kind: 'SOLD',
              auctionId: auc.id,
              dragonName: auc.dragon.name,
              rarity: auc.rarity,
              skin: auc.dragon.skin,
              message: `تم بيع ${auc.dragon.name} في المزاد!`,
              subMessage: 'وافق الآن من الإشعار المنبثق لإضافة الأرباح لحسابك',
              createdAt: Date.now(),
            });
            void sendLocalNotification(
              {
                tag: endKey,
                title: `💰 تم بيع ${auc.dragon.name} في المزاد!`,
                body: 'افتح التطبيق الآن للموافقة وتحصيل أرباح البيع.',
                category: 'auctions',
                targetTab: 'AUCTIONS',
                auctionId: auc.id,
              },
              currentPrefs,
              handleNotificationNavigate
            );
            alertTriggered = true;
          }
          continue;
        }

        // 4. Auction ended: 0 bids expired -> seller needs popup approval to reclaim dragon
        if (
          auc.status === 'CANCELLED' &&
          auc.settlementType === 'EXPIRED' &&
          isSeller &&
          !auc.sellerClaimed
        ) {
          const endKey = `ended:expired:${auc.id}`;
          if (!notifiedEndedKeysRef.current.has(endKey)) {
            notifiedEndedKeysRef.current.add(endKey);
            soundFX.playTabSwitch();
            triggerTelegramHaptic('medium');
            setAuctionVisualAlert({
              id: endKey,
              kind: 'EXPIRED_RETURN',
              auctionId: auc.id,
              dragonName: auc.dragon.name,
              rarity: auc.rarity,
              skin: auc.dragon.skin,
              message: `انتهت مدة مزاد ${auc.dragon.name} بدون مزايدات`,
              subMessage: 'وافق لإرجاع التنين إلى قائمة التنانين في حسابك',
              createdAt: Date.now(),
            });
            alertTriggered = true;
          }
          continue;
        }

        // 5. Auction ended and user lost to another bidder
        if (
          auc.status === 'SOLD' &&
          auc.winnerUid !== uid &&
          (Boolean(escrowMatch) || wasHighestBidder)
        ) {
          const endKey = `ended:lost:${auc.id}`;
          if (!notifiedEndedKeysRef.current.has(endKey)) {
            notifiedEndedKeysRef.current.add(endKey);
            soundFX.playAuctionAlert();
            triggerTelegramHaptic('warning');
            setAuctionVisualAlert({
              id: endKey,
              kind: 'ENDED_LOST',
              auctionId: auc.id,
              dragonName: auc.dragon.name,
              rarity: auc.rarity,
              skin: auc.dragon.skin,
              message: `انتهى مزاد ${auc.dragon.name} لصالح ${auc.highestBidderName}`,
              subMessage: 'تمت إعادة قيمة عرضك إلى محفظتك تلقائياً',
              createdAt: Date.now(),
            });
            alertTriggered = true;
          }
        }
      }

      prevAuctionsMapRef.current = new Map(list.map((a) => [a.id, a]));
      return alertTriggered;
    },
    [handleNotificationNavigate, showToast]
  );

  const checkAndRefundOutbidEscrow = useCallback(
    (list: DragonAuctionRecord[], uid: string | null, silentToast = false) => {
      if (!uid) return;
      const escrow = latestStateRef.current.activeEscrowBids ?? [];
      if (escrow.length === 0) return;

      let refundStars = 0;
      let refundCorn = 0;
      const remainingEscrow = escrow.filter((eb) => {
        const match = list.find((a) => a.id === eb.auctionId);
        if (!match) return true;
        const outbidOrCancelled =
          (match.highestBidderUid && match.highestBidderUid !== uid) ||
          match.status === 'CANCELLED' ||
          (match.status === 'SOLD' && match.winnerUid !== uid);
        if (outbidOrCancelled) {
          if (eb.currency === 'CORN') {
            refundCorn += eb.amount;
          } else {
            refundStars += eb.amount;
          }
          return false;
        }
        return true;
      });

      if (refundStars > 0 || refundCorn > 0) {
        setState((prev) => {
          const next = {
            ...prev,
            stars: prev.stars + refundStars,
            corn: prev.corn + refundCorn,
            activeEscrowBids: remainingEscrow,
          };
          latestStateRef.current = next;
          return next;
        });
        if (!silentToast) {
          const parts: string[] = [];
          if (refundStars > 0) parts.push(`${refundStars.toLocaleString()} ★`);
          if (refundCorn > 0) parts.push(`${refundCorn.toLocaleString()}⚡`);
          showToast(`تمت إعادة ${parts.join(' و ')} لمحفظتك بعد تخطي عرضك في المزاد!`);
        }
      }
    },
    [showToast]
  );

  const flushSaveNow = useCallback((stateToSave?: GameState) => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    dirtySaveRef.current = true;
    if (!cloudSaveReadyRef.current || !cloudPlayerIdRef.current || saveInFlightRef.current) return;
    try {
      const snapshot = writeCompactedSave(stateToSave ?? latestStateRef.current);
      const playerId = cloudPlayerIdRef.current;
      const generation = saveGenerationRef.current;
      saveInFlightRef.current = true;
      void playerSaveService
        .save(playerId, snapshot, cloudStateVersionRef.current)
        .then((result) => {
          if (result.kind === 'saved') {
            cloudStateVersionRef.current = result.stateVersion;
            saveRetryAttemptRef.current = 0;
            if (saveGenerationRef.current === generation) dirtySaveRef.current = false;
            setHasSave(true);
            return;
          }
          if (result.kind === 'conflict') {
            cloudSaveReadyRef.current = false;
            setSessionStatus({ kind: 'error', code: 'PLAYER_STATE_VERSION_CONFLICT' });
            showToast('تعارضت نسخة الحفظ؛ أوقفنا الكتابة لحماية بيانات الحساب. أعد فتح اللعبة لتحميل أحدث نسخة.');
            return;
          }
          throw new Error('PLAYER_SAVE_UNAVAILABLE');
        })
        .catch((error: unknown) => {
          dirtySaveRef.current = true;
          const code = error instanceof Error ? error.message : 'PLAYER_SAVE_FAILED';
          showToast('تعذر حفظ التغييرات الآن؛ ستتم إعادة المحاولة تلقائيًا.');
          saveRetryAttemptRef.current += 1;
          if (cloudSaveReadyRef.current && !saveRetryTimerRef.current) {
            const delay = Math.min(60_000, 1_000 * (2 ** Math.min(saveRetryAttemptRef.current - 1, 6)));
            saveRetryTimerRef.current = setTimeout(() => {
              saveRetryTimerRef.current = null;
              flushSaveNow();
            }, delay);
          }
          console.warn('[player save] request failed; state retained for retry', { code });
        })
        .finally(() => {
          saveInFlightRef.current = false;
          if (dirtySaveRef.current && saveGenerationRef.current !== generation
              && cloudSaveReadyRef.current && !saveRetryTimerRef.current) {
            saveRetryTimerRef.current = setTimeout(() => {
              saveRetryTimerRef.current = null;
              flushSaveNow();
            }, 250);
          }
        });
    } catch (error) {
      dirtySaveRef.current = true;
      showToast('تعذر تجهيز الحفظ؛ لم تُحذف التغييرات من الذاكرة.');
      console.warn('[player save] snapshot compaction failed', error);
    }
  }, [playerSaveService, showToast]);

  // Telegram identity is verified by the server before its display name is applied.
  useEffect(() => initTelegramWebApp(), []);

  useEffect(() => {
    let cancelled = false;
    cloudSaveReadyRef.current = false;
    socialStateReadyRef.current = false;
    setSessionStatus({ kind: 'checking' });

    void bootstrapLegacyTelegramSession()
      .then(async (bootstrap) => {
        if (cancelled) return;

        const cloud = await playerSaveService.load(bootstrap.profileId, {
          allowUninitialized: bootstrap.binding === 'create',
        });
        if (cancelled) return;
        if (cloud.kind === 'incomplete') {
          cloudPlayerIdRef.current = null;
          setSessionStatus({ kind: 'error', code: `PLAYER_${cloud.reason}` });
          return;
        }
        if (cloud.kind === 'unavailable') {
          cloudPlayerIdRef.current = null;
          setSessionStatus({ kind: 'error', code: `PLAYER_${cloud.reason}` });
          return;
        }

        if (socialPersistence) {
          try {
            const social = await socialPersistence.load(bootstrap.profileId);
            if (cancelled) return;
            setLiveAuctions(social.auctions);
            liveAuctionsRef.current = social.auctions;
            const restoredAuctionMarkets = social.auctionMarkets.length ? social.auctionMarkets : buildDefaultAuctionMarkets();
            setAuctionMarkets(restoredAuctionMarkets);
            auctionMarketsRef.current = restoredAuctionMarkets;
            setAllianceDirectory(social.allianceDirectory);
            allianceDirectoryRef.current = social.allianceDirectory;
            socialStateReadyRef.current = true;
          } catch (error) {
            console.warn('[social state load] failed; writes are disabled to protect existing data', error);
          }
        }
        if (cloud.kind === 'found') {
          cloudPlayerIdRef.current = bootstrap.profileId;
          cloudStateVersionRef.current = cloud.stateVersion;
          const restored = writeCompactedSave(cloud.gameState);
          latestStateRef.current = restored;
          setState(restored);
          setHasSave(true);
          dirtySaveRef.current = false;
        } else if (cloud.kind === 'empty') {
          const freshState = writeCompactedSave(initialLoaded.state);
          let initialSave: Awaited<ReturnType<typeof playerSaveService.save>> | null = null;
          let initialSaveAttempt = 0;
          while (!cancelled && !initialSave) {
            try {
              const result = await playerSaveService.save(bootstrap.profileId, freshState, null);
              if (result.kind === 'saved' || result.kind === 'conflict') initialSave = result;
              else throw new Error('PLAYER_INITIAL_SAVE_UNAVAILABLE');
            } catch (error) {
              initialSaveAttempt += 1;
              console.warn('[player initial save] failed; state retained for retry', error);
              const delay = Math.min(60_000, 1_000 * (2 ** Math.min(initialSaveAttempt - 1, 6)));
              await new Promise((resolve) => setTimeout(resolve, delay));
            }
          }
          if (cancelled) return;
          if (initialSave?.kind === 'conflict') {
            const winner = await playerSaveService.load(bootstrap.profileId);
            if (winner.kind !== 'found') {
              cloudPlayerIdRef.current = null;
              setSessionStatus({ kind: 'error', code: 'PLAYER_INITIAL_SAVE_CONFLICT' });
              return;
            }
            cloudPlayerIdRef.current = bootstrap.profileId;
            cloudStateVersionRef.current = winner.stateVersion;
            const restored = writeCompactedSave(winner.gameState);
            latestStateRef.current = restored;
            setState(restored);
            setHasSave(true);
            dirtySaveRef.current = false;
          } else if (initialSave?.kind === 'saved') {
            cloudPlayerIdRef.current = bootstrap.profileId;
            cloudStateVersionRef.current = initialSave.stateVersion;
            latestStateRef.current = freshState;
            setState(freshState);
            setHasSave(true);
            dirtySaveRef.current = false;
          } else {
            cloudPlayerIdRef.current = null;
            setSessionStatus({ kind: 'error', code: 'PLAYER_INITIAL_SAVE_FAILED' });
            return;
          }
        } else {
          cloudPlayerIdRef.current = null;
          setSessionStatus({ kind: 'error', code: 'PLAYER_STATE_UNAVAILABLE' });
          return;
        }

        setTelegramDisplayName(bootstrap.displayName);
        cloudSaveReadyRef.current = true;
        setSessionStatus({ kind: 'ready' });
        try {
          const chain = await fetchAdChainState();
          if (!cancelled) setAdChain(chain);
        } catch {
          // AdsGram chain can be refreshed from the UI after session setup.
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        cloudPlayerIdRef.current = null;
        cloudSaveReadyRef.current = false;
        const apiCode = error instanceof Error ? error.message : '';
        const safeApiCode = /^(?:PLAYER|SUPABASE|SESSION|INVALID|METHOD)_[A-Z0-9_]{1,56}$/.test(apiCode)
          ? apiCode
          : 'PLAYER_STATE_LOAD_FAILED';
        setSessionStatus({
          kind: 'error',
          code: error instanceof LegacyTelegramSessionError ? error.code : safeApiCode,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [initialLoaded.state, playerSaveService, sessionAttempt, socialPersistence]);

  useEffect(() => {
    if (sessionStatus.kind !== 'ready') {
      setSharedLeaderboardState({ kind: 'idle', entries: [], currentEntryUid: null });
      return;
    }

    let cancelled = false;
    setSharedLeaderboardState((current) => ({ ...current, kind: 'loading' }));
    void loadSharedLeaderboard()
      .then((snapshot) => {
        if (cancelled) return;
        setSharedLeaderboardState({
          kind: 'ready',
          entries: snapshot.entries,
          currentEntryUid: snapshot.currentEntryUid,
        });
      })
      .catch(() => {
        if (cancelled) return;
        setSharedLeaderboardState({ kind: 'error', entries: [], currentEntryUid: null });
      });

    return () => { cancelled = true; };
  }, [sessionStatus.kind, sharedLeaderboardRefresh]);

  // Telegram Launch Target (e.g. ?tgWebAppStartParam=dragon_auctions / ducks / tasks / arena / swarm)
  useEffect(() => {
    const target = getTelegramLaunchTarget();
    if (target) {
      handleNotificationNavigate(target);
    }
  }, [handleNotificationNavigate]);

  // Register Notification Service Worker, Handle Click Navigation, & Telegram Lifecycle
  useEffect(() => {
    void registerNotificationServiceWorker();
    const unsubNav = subscribeNotificationNavigation((targetTab) => {
      handleNotificationNavigate(targetTab);
    });

    const unsubLifecycle = subscribeTelegramLifecycle({
      onActivated: () => {
        setLocalNotifPermission(getLocalNotificationPermissionState());
        void flushDueScheduledNotifications(
          normalizeNotificationPrefs(latestStateRef.current.notificationPrefs),
          handleNotificationNavigate
        );
      },
      onDeactivated: () => {
        const prefs = normalizeNotificationPrefs(latestStateRef.current.notificationPrefs);
        const unclaimed = latestStateRef.current.dailyTasks.filter(
          (t) => !t.claimed && t.progress >= t.target
        );
        if (unclaimed.length > 0) {
          scheduleLocalNotification(
            {
              id: 'tasks_unclaimed_reminder',
              tag: `tasks_unclaimed:${new Date().toDateString()}`,
              title: `🎯 لديك ${unclaimed.length} مهام جاهزة للاستلام!`,
              body: 'لا تنس استلام مكافآتك اليومية قبل انتهاء اليوم.',
              category: 'tasks',
              targetTab: 'TASKS',
              triggerAt: Date.now() + 10 * 60 * 1000,
            },
            prefs,
            handleNotificationNavigate
          );
        }
      },
    });

    return () => {
      unsubNav();
      unsubLifecycle();
    };
  }, [handleNotificationNavigate]);

  // Schedule & fire local notifications for Feeding Cost Reset, Breeding, Events, and Tasks
  useEffect(() => {
    const prefs = normalizeNotificationPrefs(state.notificationPrefs);
    const now = Date.now();

    // 1. Feeding cost reset timers & completion detection
    const currentResetMap = new Map<string, number>();
    for (const d of state.ducks) {
      if (d.costResetEndsAt && d.costResetEndsAt > now) {
        currentResetMap.set(d.id, d.costResetEndsAt);
        scheduleLocalNotification(
          {
            id: `feed_reset:${d.id}`,
            tag: `feed_reset:${d.id}:${d.costResetEndsAt}`,
            title: `🍖 تجدد وقت إطعام ${d.name}!`,
            body: 'عادت تكلفة الإطعام إلى الحد الأساسي ويمكنك إطعام تنينك الآن.',
            category: 'feeding',
            targetTab: 'DUCKS',
            triggerAt: d.costResetEndsAt,
          },
          prefs,
          handleNotificationNavigate
        );
      } else {
        cancelScheduledNotification(`feed_reset:${d.id}`);
        const prevEnd = prevCostResetMapRef.current.get(d.id);
        if (prevEnd && now >= prevEnd) {
          void sendLocalNotification(
            {
              tag: `feed_reset_done:${d.id}:${prevEnd}`,
              title: `🍖 تجدد وقت إطعام ${d.name}!`,
              body: 'تمت إعادة ضبط تكلفة الإطعام للحد الأساسي.',
              category: 'feeding',
              targetTab: 'DUCKS',
            },
            prefs,
            handleNotificationNavigate
          );
        }
      }
    }
    prevCostResetMapRef.current = currentResetMap;

    // 2. Dragon breeding gate completion timers
    const currentBreedMap = new Map<string, number>();
    for (const d of state.ducks) {
      if (d.breedingEndsAt && d.breedingEndsAt > now) {
        currentBreedMap.set(d.id, d.breedingEndsAt);
        scheduleLocalNotification(
          {
            id: `breed_done:${d.id}`,
            tag: `breed_done:${d.id}:${d.breedingEndsAt}`,
            title: `✨ اكتمل تطوير ${d.name}!`,
            body: 'انتهت مدة بوابة الترقية وأصبح تنينك أقوى الآن.',
            category: 'feeding',
            targetTab: 'DUCKS',
            triggerAt: d.breedingEndsAt,
          },
          prefs,
          handleNotificationNavigate
        );
      } else {
        cancelScheduledNotification(`breed_done:${d.id}`);
        const prevEnd = prevBreedingMapRef.current.get(d.id);
        if (prevEnd && now >= prevEnd) {
          void sendLocalNotification(
            {
              tag: `breed_done_fire:${d.id}:${prevEnd}`,
              title: `✨ اكتمل تطوير ${d.name}!`,
              body: 'انتهت بوابة الترقية وارتفع مستوى التنين.',
              category: 'feeding',
              targetTab: 'DUCKS',
            },
            prefs,
            handleNotificationNavigate
          );
        }
      }
    }
    prevBreedingMapRef.current = currentBreedMap;

    // 3. Events (Weekend/Live event rotation, Timed Bonus, Extra Chest, Tournament)
    const eventEndsAt = state.weekendEventEndsAt ?? competitionMeta.eventEndsAt;
    if (eventEndsAt && eventEndsAt > now + 5000) {
      const nextEventIdx = ((state.weekendEventIndex ?? 0) + 1) % WEEKEND_EVENTS.length;
      scheduleLocalNotification(
        {
          id: 'live_event_rotation',
          tag: `live_event:${eventEndsAt}`,
          title: `🎉 حدث جديد متاح الآن: ${WEEKEND_EVENTS[nextEventIdx]?.title ?? 'مضاعف التنانين'}`,
          body: 'ادخل الآن للاستفادة من مكافآت ومضاعفات الحدث المباشر!',
          category: 'events',
          targetTab: 'TASKS',
          triggerAt: eventEndsAt,
        },
        prefs,
        handleNotificationNavigate
      );
    }

    if (prevEventIndexRef.current !== state.weekendEventIndex) {
      prevEventIndexRef.current = state.weekendEventIndex;
      const curEvent = WEEKEND_EVENTS[state.weekendEventIndex % WEEKEND_EVENTS.length];
      void sendLocalNotification(
        {
          tag: `event_started:${state.weekendEventIndex}:${Math.floor(now / 60000)}`,
          title: `🎉 انطلق حدث: ${curEvent?.title ?? 'حدث خاص'}`,
          body: curEvent?.desc || 'مكافآت إضافية نشطة الآن في عالم التنانين!',
          category: 'events',
          targetTab: 'TASKS',
        },
        prefs,
        handleNotificationNavigate
      );
    }

    if (timedBonusReadyAt > now + 5000) {
      scheduleLocalNotification(
        {
          id: 'timed_bonus_ready',
          tag: `timed_bonus:${timedBonusReadyAt}`,
          title: '⚡ الهدية المؤقتة جاهزة للاستلام!',
          body: 'افتح اللعبة لاستلام طاقة إضافية مجانية لتنانينك.',
          category: 'events',
          targetTab: 'DUCKS',
          triggerAt: timedBonusReadyAt,
        },
        prefs,
        handleNotificationNavigate
      );
    }

    if (extraChestReadyAt > now + 5000) {
      scheduleLocalNotification(
        {
          id: 'extra_chest_ready',
          tag: `extra_chest:${extraChestReadyAt}`,
          title: '🎁 الصندوق الإضافي جاهز للفتح!',
          body: 'افتح صندوق المكافآت الآن قبل بدء الدورة التالية.',
          category: 'events',
          targetTab: 'DUCKS',
          triggerAt: extraChestReadyAt,
        },
        prefs,
        handleNotificationNavigate
      );
    }

    // 4. Daily tasks newly completed notification
    const nextReadySet = new Set<string>();
    const newlyCompletedTitles: string[] = [];
    for (const task of state.dailyTasks) {
      if (!task.claimed && task.progress >= task.target) {
        nextReadySet.add(task.id);
        if (!prevReadyTaskIdsRef.current.has(task.id)) {
          newlyCompletedTitles.push(task.title);
        }
      }
    }
    prevReadyTaskIdsRef.current = nextReadySet;

    if (newlyCompletedTitles.length > 0 && isAppBackgrounded()) {
      void sendLocalNotification(
        {
          tag: `task_ready:${newlyCompletedTitles[0]}:${Math.floor(now / 60000)}`,
          title: `🎯 مهمة مكتملة: ${newlyCompletedTitles[0]}`,
          body: 'مهمتك جاهزة الآن — افتح تبويب المهام لاستلام المكافأة!',
          category: 'tasks',
          targetTab: 'TASKS',
        },
        prefs,
        handleNotificationNavigate
      );
    }
  }, [
    state.ducks,
    state.dailyTasks,
    state.weekendEventIndex,
    state.weekendEventEndsAt,
    state.notificationPrefs,
    competitionMeta.eventEndsAt,
    timedBonusReadyAt,
    extraChestReadyAt,
    handleNotificationNavigate,
  ]);

  // Auction expiry watcher for the current session
  useEffect(() => {
    if (screen !== 'PLAYING') return;
    const expiryWatchId = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      const curList = liveAuctionsRef.current;
      const hasExpired = curList.some((a) => a.status === 'ACTIVE' && now >= a.endsAtMs);
      if (!hasExpired) return;
      const updated = curList.map((a) => {
        if (a.status !== 'ACTIVE' || now < a.endsAtMs) return a;
        if (a.bidCount > 0 && a.highestBidderUid) {
          return {
            ...a,
            status: 'SOLD' as const,
            winnerUid: a.highestBidderUid,
            settlementType: 'BID' as const,
            auctionPhase: 'SOLD' as const,
          };
        }
        return {
          ...a,
          status: 'CANCELLED' as const,
          settlementType: 'EXPIRED' as const,
          auctionPhase: 'CANCELLED' as const,
        };
      });
      const normalized = normalizeDragonAuctionRecords(updated, auctionMarketsRef.current);
      setLiveAuctions(normalized);
      persistSocialSnapshot({ auctions: normalized });
      const alerted = detectAndNotifyAuctionEvents(normalized, effectiveUidRef.current);
      checkAndRefundOutbidEscrow(normalized, effectiveUidRef.current, alerted);
    }, 2000);
    return () => clearInterval(expiryWatchId);
  }, [screen, checkAndRefundOutbidEscrow, detectAndNotifyAuctionEvents]);

  useEffect(() => {
    if (!auctionVisualAlert) return;
    const t = setTimeout(() => setAuctionVisualAlert(null), 6500);
    return () => clearTimeout(t);
  }, [auctionVisualAlert]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2800);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    soundFX.muted = state.muted;
  }, [state.muted]);

  useEffect(() => {
    setTelegramHapticsEnabled(state.hapticsEnabled ?? true);
  }, [state.hapticsEnabled]);

  useEffect(() => {
    saveGenerationRef.current += 1;
    dirtySaveRef.current = true;
    if (!saveTimerRef.current) {
      saveTimerRef.current = setTimeout(() => {
        saveTimerRef.current = null;
        if (dirtySaveRef.current) {
          flushSaveNow();
        }
      }, 300);
    }
  }, [state, flushSaveNow]);

  useEffect(() => {
    const onUnload = () => {
      if (document.visibilityState === 'hidden' || dirtySaveRef.current) {
        flushSaveNow();
      }
    };
    window.addEventListener('pagehide', onUnload);
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('visibilitychange', onUnload);
    return () => {
      window.removeEventListener('pagehide', onUnload);
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('visibilitychange', onUnload);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (saveRetryTimerRef.current) clearTimeout(saveRetryTimerRef.current);
      if (dirtySaveRef.current) flushSaveNow();
    };
  }, [flushSaveNow]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (screen !== 'PLAYING') return;
      if (e.key === 'Escape') {
        setModal((prev) => (prev ? null : 'PAUSE'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [screen]);

  // 5-second pure deadline watcher
  useEffect(() => {
    if (screen !== 'PLAYING') return;
    const interval = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const nowTs = Date.now();
      setState((prevRaw) => evaluateDeadlineTick(prevRaw, nowTs));
    }, 5000);
    return () => clearInterval(interval);
  }, [screen]);

  // === NAVIGATION HELPERS ===
  const navigateToTab = useCallback((tab: MainTab, godsSubTab?: GodsSubTab) => {
    soundFX.playTabSwitch();
    if (godsSubTab) {
      setGodsInitialSubTab(godsSubTab);
    }
    setActiveTab(tab);
  }, []);

  const openDragonAuctionFor = useCallback(
    (dragonId?: string) => {
      if (dragonId) {
        const targetDragon = latestStateRef.current.ducks.find((d) => d.id === dragonId);
        if (targetDragon && !isAllowedAuctionRarity(targetDragon.rarity)) {
          soundFX.playError();
          showToast(AUCTION_FORBIDDEN_RARITY_MESSAGE);
          return;
        }
      }
      soundFX.playTabSwitch();
      setMarketPreselect({
        section: 'DUCKS',
        dragonId,
        openComposer: true,
        nonce: Date.now(),
      });
      setActiveTab('MARKET');
    },
    [showToast]
  );

  const openAuctionMarketView = useCallback(() => {
    soundFX.playTabSwitch();
    setMarketPreselect({
      section: 'DUCKS',
      openComposer: false,
      nonce: Date.now(),
    });
    setActiveTab('MARKET');
  }, []);

  const openPassModal = useCallback((tab: 'SEASON' | 'DAILY') => {
    soundFX.playTabSwitch();
    setPassInitialTab(tab);
    setModal('PASS');
  }, []);

  const handleStartGame = useCallback(() => {
    setScreen('PLAYING');
    if (!offlineNoticeShown && initialLoaded.offlineDmdEarned > 0.0005) {
      setOfflineNoticeShown(true);
      showToast(`🐉 تم حفظ +${initialLoaded.offlineDmdEarned.toFixed(2)} AMF في محفظتك بنجاح!`);
    }
  }, [initialLoaded.offlineDmdEarned, offlineNoticeShown, showToast]);

  // === IN-MEMORY ALLIANCE & BATTLE HANDLERS ===
  const handleRefreshAlliances = useCallback(() => {
    setAllianceDirectory(loadLocalAlliances());
  }, []);

  const handleCreateAlliance = async (data: {
    packName: string;
    motto: string;
    emblemId: AllianceEmblemId;
    visibility?: AllianceVisibility;
    joinConditions: AllianceJoinConditions;
  }): Promise<boolean> => {
    const cleanName = data.packName.trim().slice(0, 28);
    if (cleanName.length < 3) {
      soundFX.playError();
      showToast('اسم السرب يجب أن يكون 3 أحرف على الأقل.');
      return false;
    }
    const cur = latestStateRef.current;
    if (cur.pack.joined) {
      soundFX.playError();
      showToast('أنت منضم بالفعل إلى سرب، غادره أولاً.');
      return false;
    }
    const visibility: AllianceVisibility = data.visibility === 'SECRET' ? 'SECRET' : 'PUBLIC';
    const allianceId = `ally_${Date.now().toString(36)}`;
    const inviteCode = `DRG-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const totalPower = Math.max(
      100,
      Math.round(cur.ducks.reduce((acc, d) => acc + (d.powerRating ?? 100), 0))
    );
    const selfMember: RealAllianceMemberSnapshot = {
      publicId: effectiveCurrentUid,
      displayName: cur.username,
      avatarUrl: cur.ducks[cur.activeDuckIndex]?.skin ?? 'aqua',
      role: 'LEADER',
      rank: 'قائد السرب',
      powerRating: totalPower,
      donatedEnergy: 0,
      donatedTech: 0,
      rallyScore: 0,
      dailyActivity: 0,
      online: true,
      lastSeenAr: 'متصل الآن',
    };

    const newDirectoryItem: RealAllianceDirectoryItem = {
      id: allianceId,
      packName: cleanName,
      motto: data.motto.trim().slice(0, 72) || 'وحدة التنانين تفتح أبواب المجد وعرش AMF',
      emblemId: data.emblemId,
      visibility,
      leaderName: cur.username,
      level: 1,
      memberCount: 1,
      onlineCount: 1,
      maxMembers: 20,
      power: totalPower,
      treasuryCorn: 0,
      bossLevel: 1,
      joinConditions: data.joinConditions,
    };
    const nextDirectory = [newDirectoryItem, ...loadLocalAlliances().filter((a) => a.id !== allianceId)];
    persistSocialSnapshot({ allianceDirectory: nextDirectory });
    setAllianceDirectory(nextDirectory);

    let grantedEnergy = 0;
    const energyGrant = withEarnedEnergy(cur, 260);
    grantedEnergy = energyGrant.corn - cur.corn;
    const nextState: GameState = {
      ...cur,
      corn: energyGrant.corn,
      treasury: energyGrant.treasury,
      pack: {
        ...cur.pack,
        joined: true,
        allianceId,
        packName: newDirectoryItem.packName,
        motto: newDirectoryItem.motto,
        emblemId: data.emblemId,
        visibility,
        inviteCode,
        leaderPublicId: effectiveCurrentUid,
        leaderName: cur.username,
        level: 1,
        xp: 0,
        members: 1,
        power: totalPower,
        treasuryCorn: 0,
        bossLevel: 1,
        bossHp: 12500,
        bossMaxHp: 12500,
        joinConditions: data.joinConditions,
        memberRoles: { [effectiveCurrentUid]: 'LEADER' },
        realMembers: [selfMember],
        allianceCoins: (cur.pack.allianceCoins ?? 60) + 60,
        questBaselines: cur.pack.questBaselines ?? {
          feeds: cur.stats.totalFeeds,
          merges: cur.stats.totalMerges,
          errands: cur.stats.totalErrands,
        },
        swarmDragon: cur.pack.swarmDragon ?? createInitialSwarmDragonState(),
        ledger: cur.pack.ledger ?? createInitialAllianceLedger(),
        techLevels: cur.pack.techLevels ?? createInitialTechLevels(),
        techFunding: cur.pack.techFunding ?? createInitialTechFunding(),
        coopProgress: cur.pack.coopProgress ?? createInitialCoopProgress(),
        rewardPool: cur.pack.rewardPool ?? createInitialRewardPool(),
        notifications: cur.pack.notifications ?? createInitialAllianceNotifications(),
        logs: cur.pack.logs ?? createInitialAllianceLogs(),
      },
    };
    commitState(nextState);
    flushSaveNow(nextState);
    soundFX.playGodConfirm();
    triggerTelegramHaptic('success');
    showToast(
      visibility === 'SECRET'
        ? `🔒 تم تأسيس السرب السري "${cleanName}"! رمز الدعوة: ${inviteCode} (+${grantedEnergy} طعام)`
        : `👑 تم تأسيس سرب "${cleanName}" بنجاح (+${grantedEnergy} طعام)!`
    );
    return true;
  };

  const handleJoinAllianceById = async (allianceId: string, _inviteCode?: string): Promise<boolean> => {
    const cur = latestStateRef.current;
    if (cur.pack.joined) {
      soundFX.playError();
      showToast('أنت منضم بالفعل إلى سرب، غادره أولاً.');
      return false;
    }
    const dir = loadLocalAlliances();
    const target = dir.find((a) => a.id === allianceId) ?? dir[0];
    if (!target) {
      soundFX.playError();
      showToast('لم يتم العثور على هذا السرب محلياً — يمكنك تأسيس سرب جديد!');
      return false;
    }
    const totalPower = Math.max(
      100,
      Math.round(cur.ducks.reduce((acc, d) => acc + (d.powerRating ?? 100), 0))
    );
    const selfMember: RealAllianceMemberSnapshot = {
      publicId: effectiveCurrentUid,
      displayName: cur.username,
      avatarUrl: cur.ducks[cur.activeDuckIndex]?.skin ?? 'aqua',
      role: 'MEMBER',
      rank: 'عضو',
      powerRating: totalPower,
      donatedEnergy: 0,
      donatedTech: 0,
      rallyScore: 0,
      dailyActivity: 0,
      online: true,
      lastSeenAr: 'متصل الآن',
    };
    const nextDir = dir.map((a) =>
      a.id === target.id
        ? { ...a, memberCount: Math.min(a.maxMembers, a.memberCount + 1), power: a.power + totalPower }
        : a
    );
    persistSocialSnapshot({ allianceDirectory: nextDir });
    setAllianceDirectory(nextDir);

    const energyGrant = withEarnedEnergy(cur, 260);
    const grantedEnergy = energyGrant.corn - cur.corn;
    const nextState: GameState = {
      ...cur,
      corn: energyGrant.corn,
      treasury: energyGrant.treasury,
      pack: {
        ...cur.pack,
        joined: true,
        allianceId: target.id,
        packName: target.packName,
        motto: target.motto,
        emblemId: target.emblemId,
        visibility: target.visibility,
        leaderName: target.leaderName,
        level: target.level,
        members: target.memberCount + 1,
        power: target.power + totalPower,
        joinConditions: target.joinConditions,
        memberRoles: { [effectiveCurrentUid]: 'MEMBER' },
        realMembers: [selfMember],
        allianceCoins: (cur.pack.allianceCoins ?? 60) + 60,
        questBaselines: cur.pack.questBaselines ?? {
          feeds: cur.stats.totalFeeds,
          merges: cur.stats.totalMerges,
          errands: cur.stats.totalErrands,
        },
      },
    };
    commitState(nextState);
    flushSaveNow(nextState);
    soundFX.playGodConfirm();
    triggerTelegramHaptic('success');
    showToast(`🛡️ انضممت إلى "${target.packName}" (+${grantedEnergy} طعام و +60 عملة سرب)!`);
    return true;
  };

  const handleJoinAllianceByCode = async (inviteCode: string): Promise<boolean> => {
    const cleanCode = inviteCode.trim().toUpperCase();
    if (!cleanCode) {
      soundFX.playError();
      showToast('أدخل رمز الدعوة السري أولاً.');
      return false;
    }
    const dir = loadLocalAlliances();
    const target = dir[0];
    if (!target) {
      soundFX.playError();
      showToast('لا توجد أسراب محلية بهذا الرمز حالياً.');
      return false;
    }
    return handleJoinAllianceById(target.id, cleanCode);
  };

  const handleLeavePack = () => {
    const cur = latestStateRef.current;
    if (!cur.pack.joined) return;
    if (cur.pack.allianceId) {
      const nextDir = loadLocalAlliances().filter((a) => a.id !== cur.pack.allianceId);
      persistSocialSnapshot({ allianceDirectory: nextDir });
      setAllianceDirectory(nextDir);
    }
    runCentralAction({ type: 'LEAVE_PACK_LOCAL' });
  };

  const handlePromoteDemoteMember = (memberId: string, direction: 'UP' | 'DOWN') => {
    const cur = latestStateRef.current;
    const member = (cur.pack.realMembers ?? []).find((m) => m.publicId === memberId);
    if (!member || member.role === 'LEADER') return;
    const order: AllianceMemberRole[] = ['MEMBER', 'ELITE', 'DEPUTY'];
    const idx = order.indexOf(member.role);
    const nextIdx = direction === 'UP' ? Math.min(order.length - 1, idx + 1) : Math.max(0, idx - 1);
    const nextRole = order[nextIdx];
    const nextMembers = (cur.pack.realMembers ?? []).map((m) =>
      m.publicId === memberId ? { ...m, role: nextRole } : m
    );
    commitState({
      ...cur,
      pack: {
        ...cur.pack,
        realMembers: nextMembers,
        memberRoles: { ...(cur.pack.memberRoles ?? {}), [memberId]: nextRole },
      },
    });
    soundFX.playGodConfirm();
    showToast(`${direction === 'UP' ? '⬆️ تمت ترقية' : '⬇️ تم خفض'} ${member.displayName}!`);
  };

  const handleKickMember = (memberId: string) => {
    const cur = latestStateRef.current;
    const member = (cur.pack.realMembers ?? []).find((m) => m.publicId === memberId);
    if (!member) return;
    if (member.role === 'LEADER') {
      soundFX.playError();
      showToast('لا يمكن طرد قائد السرب!');
      return;
    }
    const nextMembers = (cur.pack.realMembers ?? []).filter((m) => m.publicId !== memberId);
    commitState({
      ...cur,
      pack: {
        ...cur.pack,
        realMembers: nextMembers,
        members: Math.max(1, nextMembers.length),
      },
    });
    soundFX.playTabSwitch();
    showToast(`تم طرد ${member.displayName} من السرب.`);
  };

  const handleTransferLeadership = (targetPublicId: string) => {
    const cur = latestStateRef.current;
    const member = (cur.pack.realMembers ?? []).find((m) => m.publicId === targetPublicId);
    if (!member || member.role === 'LEADER') return;
    const nextMembers = (cur.pack.realMembers ?? []).map((m) => {
      if (m.publicId === targetPublicId) return { ...m, role: 'LEADER' as const };
      if (m.publicId === effectiveCurrentUid) return { ...m, role: 'DEPUTY' as const };
      return m;
    });
    commitState({
      ...cur,
      pack: {
        ...cur.pack,
        leaderPublicId: targetPublicId,
        leaderName: member.displayName,
        realMembers: nextMembers,
      },
    });
    soundFX.playGodConfirm();
    showToast(`👑 تم نقل قيادة السرب إلى ${member.displayName}!`);
  };

  const handleUpdateAllianceIdentity = (
    nextName: string,
    nextMotto: string,
    emblemId: AllianceEmblemId,
    visibility?: AllianceVisibility
  ) => {
    const receipt = runCentralAction({
      type: 'UPDATE_ALLIANCE_IDENTITY_LOCAL',
      packName: nextName,
      motto: nextMotto,
      emblemId,
      visibility,
    });
    if (receipt.ok && latestStateRef.current.pack.allianceId) {
      const p = latestStateRef.current.pack;
      const nextDir = loadLocalAlliances().map((a) =>
        a.id === p.allianceId
          ? {
              ...a,
              packName: p.packName,
              motto: p.motto ?? a.motto,
              emblemId: p.emblemId ?? a.emblemId,
              visibility: p.visibility ?? a.visibility,
            }
          : a
      );
      persistSocialSnapshot({ allianceDirectory: nextDir });
      setAllianceDirectory(nextDir);
    }
  };

  const handleUpdateJoinConditions = (joinConditions: AllianceJoinConditions) => {
    const receipt = runCentralAction({
      type: 'UPDATE_JOIN_CONDITIONS_LOCAL',
      joinConditions,
    });
    if (receipt.ok && latestStateRef.current.pack.allianceId) {
      const p = latestStateRef.current.pack;
      const nextDir = loadLocalAlliances().map((a) =>
        a.id === p.allianceId && p.joinConditions ? { ...a, joinConditions: p.joinConditions } : a
      );
      persistSocialSnapshot({ allianceDirectory: nextDir });
      setAllianceDirectory(nextDir);
    }
  };

  const handleRegenerateSecretCode = () => {
    const cur = latestStateRef.current;
    if (!cur.pack.joined) return;
    const newCode = `DRG-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    commitState({
      ...cur,
      pack: {
        ...cur.pack,
        inviteCode: newCode,
      },
    });
    soundFX.playGodConfirm();
    triggerTelegramHaptic('success');
    showToast(`🔑 تم تجديد رمز الدعوة السري: ${newCode}`);
  };

  const handleSendPackMessage = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    runCentralAction({ type: 'APPEND_PACK_CHAT_LOCAL', text: clean }, { silentToast: true });
  };

  const runAllianceSharedAction = useCallback(
    (action: CentralGameAction, opts?: { silentToast?: boolean }) =>
      runCentralAction(action, opts),
    [runCentralAction]
  );

  const handleDonateAlliance = (kind: AllianceDonationKind) => {
    const nowTs = Date.now();
    const receipt = runCentralAction({
      type: 'DONATE_ALLIANCE',
      kind,
      lastDonateAt: lastAllianceDonateAtRef.current,
    });
    if (receipt.ok) {
      lastAllianceDonateAtRef.current = nowTs;
    }
  };

  const handleAttackAllianceBoss = () => {
    runCentralAction({ type: 'ATTACK_ALLIANCE_BOSS' });
  };

  const handleBattleResult = useCallback(
    (
      won: boolean,
      rewardCorn: number,
      rewardStars: number,
      leaguePts: number,
      xp: number,
      rewardMedals = 0
    ) => {
      runCentralAction(
        {
          type: 'BATTLE_RESULT',
          won,
          rewardCorn,
          rewardStars,
          leaguePts,
          xp,
          rewardMedals,
        },
        { silentToast: true }
      );
    },
    [runCentralAction]
  );

  const resolvedAuctionMarkets = useMemo(
    () => resolveLiveAuctionMarketSnapshots(auctionMarkets, liveAuctions),
    [auctionMarkets, liveAuctions]
  );

  const resolveDragonAuctionQuote = useCallback(
    (dragon: Duck | null): AutoDragonAuctionQuote =>
      computeAutoDragonAuctionQuote(dragon, resolvedAuctionMarkets, liveAuctions),
    [resolvedAuctionMarkets, liveAuctions]
  );

  const handleShareAuctionTelegram = useCallback((auction: DragonAuctionRecord) => {
    const priceText = `${auction.currentCornPrice.toLocaleString()} corn`;
    const text = `🔥 مزاد تنين أونلاين: ${auction.dragon.name} (${auction.rarity}) بسعر ${priceText} في ${auction.marketMode} Market!`;
    const url = buildTelegramAuctionDeepLink();
    shareViaTelegram(text, url);
  }, []);

  const handleShareMarketTelegram = useCallback(() => {
    const text = `📈 تابع حركة سوق تنانين AMF اللحظية وتعرف على أسعار التنانين والمزادات النشطة!`;
    const url = buildTelegramAuctionDeepLink();
    shareViaTelegram(text, url);
  }, []);

  // === IN-MEMORY DRAGON AUCTION HANDLERS ===
  const handleListDragonAuction = async (
    duckId: string,
    durationMin = 5
  ) => {
    const cur = latestStateRef.current;
    const dragon = cur.ducks.find((d) => d.id === duckId);
    const unlockedCount = cur.ducks.filter(
      (d, i) => !isDragonSlotLocked(d, cur.unlockedSlots) && (d.slotIndex ?? i) < cur.unlockedSlots
    ).length;
    if (!dragon || dragon.breedingEndsAt || isDragonSlotLocked(dragon, cur.unlockedSlots) || unlockedCount <= 1) {
      soundFX.playError();
      showToast('التنين غير متاح للمزاد (تأكد من وجود تنين مفتوح آخر وعدم انشغاله بالتزاوج).');
      return;
    }
    if (!isAllowedAuctionRarity(dragon.rarity)) {
      soundFX.playError();
      showToast(AUCTION_FORBIDDEN_RARITY_MESSAGE);
      return;
    }

    const activeCount = liveAuctionsRef.current.filter(
      (a) => a.sellerUid === effectiveCurrentUid && (a.status === 'ACTIVE' || a.status === 'QUEUED')
    ).length;
    if (activeCount >= 5) {
      soundFX.playError();
      showToast('الحد الأقصى 5 مزادات نشطة بنفس الوقت.');
      return;
    }

    const nowMs = Date.now();
    const quote = computeAutoDragonAuctionQuote(dragon, auctionMarketsRef.current, liveAuctionsRef.current);
    const auctionId = `auc_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const newAuction: DragonAuctionRecord = {
      id: auctionId,
      sellerUid: effectiveCurrentUid,
      sellerName: cur.username,
      dragon: {
        id: dragon.id,
        name: dragon.name,
        skin: dragon.skin,
        rarity: dragon.rarity,
        level: dragon.level,
        customLevel: dragon.customLevel ?? 0,
        sizeTier: resolveDragonSize(dragon),
        gear: dragon.gear ?? 'none',
        aura: dragon.aura ?? 'auto',
        skillLevel: dragon.skillLevel ?? 1,
        trainingLevel: dragon.trainingLevel ?? 0,
        powerRating: dragon.powerRating,
      },
      rarity: dragon.rarity,
      marketKey: quote.marketKey,
      marketMode: quote.marketMode,
      queueSeq: nowMs,
      queuePosition: quote.queuePosition,
      commissionRate: 0.2,
      startCornPrice: quote.startCornPrice,
      currentCornPrice: quote.startCornPrice,
      startStarsPrice: quote.startStarsPrice,
      currentStarsPrice: quote.startStarsPrice,
      buyNowCorn: quote.buyNowCorn,
      buyNowStars: quote.buyNowStars,
      highestBidderUid: '',
      highestBidderName: '',
      bidCount: 0,
      status: quote.queuePosition > 1 ? 'QUEUED' : 'ACTIVE',
      winnerUid: '',
      settlementType: 'NONE',
      sellerClaimed: false,
      buyerClaimed: false,
      endsAtMs: nowMs + Math.max(1, durationMin) * 60 * 1000,
      createdAtMs: nowMs,
    };

    const nextAuctions = normalizeDragonAuctionRecords(
      [newAuction, ...liveAuctionsRef.current],
      auctionMarketsRef.current
    );
    setLiveAuctions(nextAuctions);
    persistSocialSnapshot({ auctions: nextAuctions });
    persistSocialSnapshot({ auctionMarkets: auctionMarketsRef.current });

    const remainingDucks = normalizeDragonSlots(
      cur.ducks.filter((d) => d.id !== duckId),
      cur.unlockedSlots
    );
    const safeIdx = Math.min(cur.activeDuckIndex, Math.max(0, remainingDucks.length - 1));
    const nextState: GameState = {
      ...cur,
      ducks: remainingDucks,
      activeDuckIndex: isDragonSlotLocked(remainingDucks[safeIdx], cur.unlockedSlots)
        ? getFirstUnlockedDragonIndex(remainingDucks, cur.unlockedSlots)
        : safeIdx,
    };
    commitState(nextState);
    flushSaveNow(nextState);
    soundFX.playGodConfirm();
    triggerTelegramHaptic('success');
    showToast(
      newAuction.status === 'QUEUED'
        ? `تم إدراج ${dragon.name} في طابور الانتظار (#${newAuction.queuePosition ?? 2})`
        : `تم عرض ${dragon.name} في المزاد المحلي!`
    );
  };

  const handleBidLiveAuction = async (
    auctionId: string,
    currency: 'STARS' | 'CORN' = 'STARS'
  ) => {
    const auc = liveAuctionsRef.current.find((a) => a.id === auctionId);
    if (!auc || auc.sellerUid === effectiveCurrentUid) return;
    if (auc.status === 'QUEUED') {
      soundFX.playError();
      showToast('التنين ما زال في طابور الانتظار ويُعرض حسب الأسبقية.');
      return;
    }

    const cur = latestStateRef.current;
    const mSpec = AUCTION_MARKET_SPECS[resolveAuctionMarketKey(auc.rarity)];
    if (currency === 'CORN') {
      const bidPrice = auc.currentCornPrice;
      if (cur.corn < bidPrice) {
        soundFX.playError();
        showToast(`تحتاج ${bidPrice.toLocaleString()}⚡ للمزايدة!`);
        return;
      }
      const nextCorn = Math.round(bidPrice * (1 + mSpec.tenMinRate));
      const updated = liveAuctionsRef.current.map((a) =>
        a.id === auctionId
          ? {
              ...a,
              currentCornPrice: nextCorn,
              highestBidderUid: effectiveCurrentUid,
              highestBidderName: cur.username,
              highestBidPaidCorn: bidPrice,
              lastBidCurrency: 'CORN' as const,
              bidCount: a.bidCount + 1,
            }
          : a
      );
      setLiveAuctions(updated);
      persistSocialSnapshot({ auctions: updated });
      const nextState: GameState = {
        ...cur,
        corn: Math.max(0, cur.corn - bidPrice),
        activeEscrowBids: [
          ...(cur.activeEscrowBids ?? []).filter((e) => e.auctionId !== auctionId),
          { auctionId, amount: bidPrice, currency: 'CORN', placedAt: Date.now() },
        ],
        followedAuctionIds: cur.followedAuctionIds?.includes(auctionId)
          ? cur.followedAuctionIds
          : [...(cur.followedAuctionIds ?? []), auctionId].slice(-50),
      };
      commitState(nextState);
      flushSaveNow(nextState);
      soundFX.playTapFeed();
      showToast(`عرضك ${bidPrice.toLocaleString()}⚡ أصبح الأعلى الآن!`);
    } else {
      const bidPrice = auc.currentStarsPrice || mSpec.minStars;
      if (cur.stars < bidPrice) {
        soundFX.playError();
        showToast(`تحتاج ${bidPrice.toLocaleString()} ★ للمزايدة!`);
        return;
      }
      const nextStars = Math.max(bidPrice + 1, Math.round(bidPrice * (1 + mSpec.tenMinRate)));
      const updated = liveAuctionsRef.current.map((a) =>
        a.id === auctionId
          ? {
              ...a,
              currentStarsPrice: nextStars,
              highestBidderUid: effectiveCurrentUid,
              highestBidderName: cur.username,
              highestBidPaidStars: bidPrice,
              lastBidCurrency: 'STARS' as const,
              bidCount: a.bidCount + 1,
            }
          : a
      );
      setLiveAuctions(updated);
      persistSocialSnapshot({ auctions: updated });
      const nextState: GameState = {
        ...cur,
        stars: Math.max(0, cur.stars - bidPrice),
        activeEscrowBids: [
          ...(cur.activeEscrowBids ?? []).filter((e) => e.auctionId !== auctionId),
          { auctionId, amount: bidPrice, currency: 'STARS', placedAt: Date.now() },
        ],
        followedAuctionIds: cur.followedAuctionIds?.includes(auctionId)
          ? cur.followedAuctionIds
          : [...(cur.followedAuctionIds ?? []), auctionId].slice(-50),
      };
      commitState(nextState);
      flushSaveNow(nextState);
      soundFX.playTapFeed();
      showToast(`عرضك ${bidPrice.toLocaleString()} ★ أصبح الأعلى الآن!`);
    }
  };

  const handleBuyNowLiveAuction = async (auctionId: string, currency: 'STARS' | 'CORN' = 'STARS') => {
    const auc = liveAuctionsRef.current.find((a) => a.id === auctionId);
    if (!auc || auc.sellerUid === effectiveCurrentUid || auc.status !== 'ACTIVE') return;

    const cur = latestStateRef.current;
    const buyCornPrice = auc.buyNowCorn ?? Math.round(auc.currentCornPrice * 1.04);
    if (currency === 'CORN') {
      if (cur.corn < buyCornPrice) {
        soundFX.playError();
        showToast(`تحتاج ${buyCornPrice.toLocaleString()} ⚡ للشراء الفوري!`);
        return;
      }
    } else if (cur.stars < auc.buyNowStars) {
      soundFX.playError();
      showToast(`تحتاج ${auc.buyNowStars.toLocaleString()} ★ للشراء الفوري!`);
      return;
    }

    const updated = liveAuctionsRef.current.map((a) =>
      a.id === auctionId
        ? {
            ...a,
            status: 'SOLD' as const,
            winnerUid: effectiveCurrentUid,
            settlementType: currency === 'CORN' ? ('BUY_NOW_CORN' as const) : ('BUY_NOW' as const),
            buyerClaimed: true,
            highestBidderUid: effectiveCurrentUid,
            highestBidderName: cur.username,
          }
        : a
    );
    const normalized = normalizeDragonAuctionRecords(updated, auctionMarketsRef.current);
    setLiveAuctions(normalized);
    persistSocialSnapshot({ auctions: normalized });

    const sz = auc.dragon.sizeTier ?? 'NORMAL';
    const lv = Math.max(1, Math.min(5, auc.dragon.level));
    const reqFeeds = getLevelRequiredFeeds(lv);
    const wonDragon: Duck = {
      id: `dragon_p2p_${Date.now()}`,
      name: auc.dragon.name,
      skin: auc.dragon.skin,
      rarity: auc.rarity,
      level: lv,
      maxLevel: 5,
      customLevel: auc.dragon.customLevel ?? 0,
      dmd: 0,
      dmdStored: 0,
      slotIndex: null,
      feedCost: getFeedCost(lv, auc.rarity, getPlayerTier(cur), 0, {
        sizeTier: sz,
        xl: sz !== 'NORMAL',
      }),
      feedsProgress: lv >= 5 ? reqFeeds : 0,
      feedsRequired: reqFeeds,
      feedClicksSinceReset: 0,
      costResetEndsAt: null,
      levelFeedsCompleted: lv >= 5,
      breedingEndsAt: null,
      breedingNextLevel: null,
      lastBreedingEggAt: null,
      staked: false,
      stakeRatePerHour: 0,
      xl: sz !== 'NORMAL',
      sizeTier: sz,
      gear: auc.dragon.gear,
      aura: auc.dragon.aura,
      skillLevel: auc.dragon.skillLevel ?? 1,
      trainingLevel: auc.dragon.trainingLevel ?? 0,
      powerRating: auc.dragon.powerRating ?? RARITY_STYLE[auc.rarity].basePower + lv * 25,
      unlockedAt: Date.now(),
    };
    const escrowMatch = (cur.activeEscrowBids ?? []).find((e) => e.auctionId === auctionId);
    const refundAmt = escrowMatch?.amount ?? 0;
    const nextState: GameState = {
      ...cur,
      corn:
        currency === 'CORN'
          ? Math.max(0, cur.corn + refundAmt - buyCornPrice)
          : cur.corn + refundAmt,
      stars: currency === 'STARS' ? Math.max(0, cur.stars - auc.buyNowStars) : cur.stars,
      treasury:
        currency === 'CORN'
          ? withBurnedEnergy(cur.treasury, buyCornPrice)
          : withBurnedStars(cur.treasury, auc.buyNowStars),
      activeEscrowBids: (cur.activeEscrowBids ?? []).filter((e) => e.auctionId !== auctionId),
      ducks: normalizeDragonSlots([...cur.ducks, wonDragon], cur.unlockedSlots),
    };
    commitState(nextState);
    flushSaveNow(nextState);
    soundFX.playVictory();
    triggerTelegramHaptic('success');
    showToast(`مبروك! اشتريت ${auc.dragon.name} فوراً وأُضيف لمجموعتك 🐉`);
  };

  const handleCancelLiveAuction = async (auctionId: string) => {
    const auc = liveAuctionsRef.current.find((a) => a.id === auctionId);
    if (!auc || auc.sellerUid !== effectiveCurrentUid || auc.bidCount > 0) {
      soundFX.playError();
      showToast('لا يمكن إلغاء المزاد بعد وجود مزايدات.');
      return;
    }
    const updated = liveAuctionsRef.current.filter((a) => a.id !== auctionId);
    const normalized = normalizeDragonAuctionRecords(updated, auctionMarketsRef.current);
    setLiveAuctions(normalized);
    persistSocialSnapshot({ auctions: normalized });

    const returnedId = auc.dragon.id || `dragon_ret_${Date.now()}`;
    const latest = latestStateRef.current;
    const sz = auc.dragon.sizeTier ?? 'NORMAL';
    const lv = Math.max(1, Math.min(5, auc.dragon.level));
    const reqFeeds = getLevelRequiredFeeds(lv);
    const returnedDragon: Duck = {
      id: returnedId,
      name: auc.dragon.name,
      skin: auc.dragon.skin,
      rarity: auc.rarity,
      level: lv,
      maxLevel: 5,
      customLevel: auc.dragon.customLevel ?? 0,
      dmd: 0,
      dmdStored: 0,
      slotIndex: null,
      feedCost: getFeedCost(lv, auc.rarity, getPlayerTier(latest), 0, {
        sizeTier: sz,
        xl: sz !== 'NORMAL',
      }),
      feedsProgress: 0,
      feedsRequired: reqFeeds,
      feedClicksSinceReset: 0,
      costResetEndsAt: null,
      levelFeedsCompleted: false,
      breedingEndsAt: null,
      breedingNextLevel: null,
      lastBreedingEggAt: null,
      staked: false,
      stakeRatePerHour: 0,
      xl: sz !== 'NORMAL',
      sizeTier: sz,
      gear: auc.dragon.gear,
      aura: auc.dragon.aura,
      skillLevel: auc.dragon.skillLevel ?? 1,
      trainingLevel: auc.dragon.trainingLevel ?? 0,
      powerRating: auc.dragon.powerRating ?? RARITY_STYLE[auc.rarity].basePower + lv * 25,
      unlockedAt: Date.now(),
    };
    const nextDucks = latest.ducks.some((d) => d.id === returnedId)
      ? normalizeDragonSlots(latest.ducks, latest.unlockedSlots)
      : normalizeDragonSlots([...latest.ducks, returnedDragon], latest.unlockedSlots);
    const retIdx = nextDucks.findIndex((d) => d.id === returnedId);
    const nextState: GameState = {
      ...latest,
      ducks: nextDucks,
      activeDuckIndex:
        retIdx >= 0 && !isDragonSlotLocked(nextDucks[retIdx], latest.unlockedSlots)
          ? retIdx
          : latest.activeDuckIndex,
    };
    commitState(nextState);
    flushSaveNow(nextState);
    soundFX.playTabSwitch();
    triggerTelegramHaptic('success');
    showToast(`تم استرجاع ${auc.dragon.name} إلى قائمة التنانين في حسابك.`);
  };

  const handleClaimBuyerAuction = async (auctionId: string) => {
    const auc = liveAuctionsRef.current.find((a) => a.id === auctionId);
    if (!auc) return;
    const updated = liveAuctionsRef.current.map((a) =>
      a.id === auctionId
        ? { ...a, buyerClaimed: true, status: a.sellerClaimed ? ('CLAIMED' as const) : ('SOLD' as const) }
        : a
    );
    const normalized = normalizeDragonAuctionRecords(updated, auctionMarketsRef.current);
    prevAuctionsMapRef.current = new Map(normalized.map((a) => [a.id, a]));
    setLiveAuctions(normalized);
    persistSocialSnapshot({ auctions: normalized });

    const wonDragonId = auc.dragon.id || `dragon_won_p2p_${Date.now()}`;
    const latest = latestStateRef.current;
    const sz = auc.dragon.sizeTier ?? 'NORMAL';
    const lv = Math.max(1, Math.min(5, auc.dragon.level));
    const reqFeeds = getLevelRequiredFeeds(lv);
    const wonDragon: Duck = {
      id: wonDragonId,
      name: auc.dragon.name,
      skin: auc.dragon.skin,
      rarity: auc.rarity,
      level: lv,
      maxLevel: 5,
      customLevel: auc.dragon.customLevel ?? 0,
      dmd: 0,
      dmdStored: 0,
      slotIndex: null,
      feedCost: getFeedCost(lv, auc.rarity, getPlayerTier(latest), 0, {
        sizeTier: sz,
        xl: sz !== 'NORMAL',
      }),
      feedsProgress: lv >= 5 ? reqFeeds : 0,
      feedsRequired: reqFeeds,
      feedClicksSinceReset: 0,
      costResetEndsAt: null,
      levelFeedsCompleted: lv >= 5,
      breedingEndsAt: null,
      breedingNextLevel: null,
      lastBreedingEggAt: null,
      staked: false,
      stakeRatePerHour: 0,
      xl: sz !== 'NORMAL',
      sizeTier: sz,
      gear: auc.dragon.gear,
      aura: auc.dragon.aura,
      skillLevel: auc.dragon.skillLevel ?? 1,
      trainingLevel: auc.dragon.trainingLevel ?? 0,
      powerRating: auc.dragon.powerRating ?? RARITY_STYLE[auc.rarity].basePower + lv * 25,
      unlockedAt: Date.now(),
    };
    const nextDucks = latest.ducks.some((d) => d.id === wonDragonId)
      ? normalizeDragonSlots(latest.ducks, latest.unlockedSlots)
      : normalizeDragonSlots([...latest.ducks, wonDragon], latest.unlockedSlots);
    const wonIdx = nextDucks.findIndex((d) => d.id === wonDragonId);
    const nextState: GameState = {
      ...latest,
      activeEscrowBids: (latest.activeEscrowBids ?? []).filter((e) => e.auctionId !== auctionId),
      ducks: nextDucks,
      activeDuckIndex:
        wonIdx >= 0 && !isDragonSlotLocked(nextDucks[wonIdx], latest.unlockedSlots)
          ? wonIdx
          : latest.activeDuckIndex,
    };
    commitState(nextState);
    flushSaveNow(nextState);
    soundFX.playVictory();
    triggerTelegramHaptic('success');
    showToast(`تمت الموافقة وإضافة ${auc.dragon.name} إلى حسابك! 🐉`);
  };

  const handleClaimSellerAuction = async (auctionId: string) => {
    const auc = liveAuctionsRef.current.find((a) => a.id === auctionId);
    if (!auc || auc.sellerClaimed) return;
    const isBuyNowStars = auc.settlementType === 'BUY_NOW';
    const isStarBidWin =
      !isBuyNowStars && auc.settlementType !== 'BUY_NOW_CORN' && Boolean(auc.highestBidPaidStars);
    const grossStars = isBuyNowStars
      ? auc.buyNowStars
      : isStarBidWin
        ? Number(auc.highestBidPaidStars || 0)
        : 0;
    const grossCorn =
      grossStars > 0
        ? 0
        : auc.highestBidPaidCorn && auc.highestBidPaidCorn > 0
          ? auc.highestBidPaidCorn
          : auc.settlementType === 'BUY_NOW_CORN'
            ? (auc.buyNowCorn ?? auc.currentCornPrice)
            : auc.currentCornPrice;

    const updated = liveAuctionsRef.current.map((a) =>
      a.id === auctionId
        ? { ...a, sellerClaimed: true, status: a.buyerClaimed ? ('CLAIMED' as const) : ('SOLD' as const) }
        : a
    );
    const normalized = normalizeDragonAuctionRecords(updated, auctionMarketsRef.current);
    prevAuctionsMapRef.current = new Map(normalized.map((a) => [a.id, a]));
    setLiveAuctions(normalized);
    persistSocialSnapshot({ auctions: normalized });

    const latest = latestStateRef.current;
    if (grossStars > 0) {
      const { net, taxBurned } = calculateAuctionNetProceeds(grossStars);
      const nextState: GameState = {
        ...latest,
        stars: latest.stars + net,
        treasury: withEarnedStars(latest.treasury, net),
      };
      commitState(nextState);
      flushSaveNow(nextState);
      soundFX.playChestOpen();
      triggerTelegramHaptic('success');
      showToast(`تمت إضافة صافي +${net.toLocaleString()} ★ لحسابك (عمولة 20%: ${taxBurned.toLocaleString()} ★)`);
    } else {
      const { net, taxBurned } = calculateAuctionNetProceeds(grossCorn);
      const grant = withEarnedEnergy(latest, net, true);
      const nextState: GameState = {
        ...latest,
        corn: grant.corn,
        treasury: withBurnedEnergy(grant.treasury, taxBurned),
      };
      commitState(nextState);
      flushSaveNow(nextState);
      soundFX.playChestOpen();
      triggerTelegramHaptic('success');
      showToast(`تمت إضافة صافي +${net.toLocaleString()}⚡ لحسابك (عمولة 20%: ${taxBurned.toLocaleString()}⚡)`);
    }
  };

  // === RETURNED VALUE-BEARING WRAPPERS (strictly from committed receipt) ===
  const handleFeedDuck = useCallback(
    (duckId: string, comboMultiplier = 1, isCrit = false) => {
      const receipt = runCentralAction({ type: 'FEED_DUCK', duckId, comboMultiplier, isCrit });
      if (!receipt.ok) return null;
      return {
        burnedEnergy: Number(receipt.extra?.burnedEnergy ?? 0),
        tapSteps: Number(receipt.extra?.tapSteps ?? 1),
        leveledUp: Boolean(receipt.extra?.leveledUp),
      };
    },
    [runCentralAction]
  );

  const handleAutoMergeBoard = useCallback(() => {
    const receipt = runCentralAction({ type: 'AUTO_MERGE_BOARD' });
    return Number(receipt.extra?.mergesPerformed ?? 0);
  }, [runCentralAction]);

  const handleFlipCoin = useCallback(
    (packId: string): DuckSkinId | null => {
      const receipt = runCentralAction({ type: 'FLIP_COIN', packId });
      if (!receipt.ok) return null;
      return (receipt.extra?.pickedSkin as DuckSkinId) ?? null;
    },
    [runCentralAction]
  );

  const handleSpinWheel = useCallback(
    (mega: boolean): { segmentIndex: number; label: string; commitReward: () => void } | null => {
      const receipt = runCentralAction({ type: 'SPIN_WHEEL_PREPARE', mega }, { silentToast: true });
      if (!receipt.ok || receipt.extra?.segmentIndex === undefined) return null;
      const segmentIndex = Number(receipt.extra.segmentIndex);
      const label = String(receipt.extra.label ?? '');
      const bundle = receipt.extra.bundle as RewardBundle;
      let committed = false;
      return {
        segmentIndex,
        label,
        commitReward: () => {
          if (committed) return;
          committed = true;
          runCentralAction({ type: 'SPIN_WHEEL_COMMIT', bundle, label });
        },
      };
    },
    [runCentralAction]
  );

  const handleRedeemPromo = useCallback(
    (code: string): { ok: boolean; message: string } => {
      const receipt = runCentralAction({ type: 'REDEEM_PROMO', code }, { silentToast: true });
      return {
        ok: receipt.ok,
        message: receipt.message || (receipt.ok ? 'تم التفعيل بنجاح!' : 'تعذر تفعيل الرمز.'),
      };
    },
    [runCentralAction]
  );

  const handleSpendArenaEntry = useCallback(
    (cost: number): boolean => {
      const receipt = runCentralAction({ type: 'SPEND_ARENA_ENTRY', cost });
      return receipt.ok;
    },
    [runCentralAction]
  );

  const handleClaimBestTask = useCallback(() => {
    const receipt = runCentralAction({ type: 'CLAIM_BEST_TASK' });
    if (receipt.extra?.openTasksTab) {
      setActiveTab('TASKS');
    }
  }, [runCentralAction]);

  const pendingAuctionPrompt = useMemo<AuctionSettlementPrompt | null>(() => {
    if (screen !== 'PLAYING' || !effectiveCurrentUid) return null;

    for (const auc of liveAuctions) {
      if (auc.status === 'SOLD' && auc.winnerUid === effectiveCurrentUid && !auc.buyerClaimed) {
        const id = `prompt:buyer:${auc.id}`;
        if (!dismissedAuctionPromptIds.includes(id)) {
          return {
            id,
            kind: 'BUYER_RECEIVE_DRAGON',
            auction: auc,
            netCorn: 0,
            netStars: 0,
            taxBurned: 0,
          };
        }
      }

      if (auc.status === 'SOLD' && auc.sellerUid === effectiveCurrentUid && !auc.sellerClaimed) {
        const id = `prompt:seller:${auc.id}`;
        if (!dismissedAuctionPromptIds.includes(id)) {
          const isBuyNowStars = auc.settlementType === 'BUY_NOW';
          const isBuyNowCorn = auc.settlementType === 'BUY_NOW_CORN';
          const isStarBidWin =
            !isBuyNowStars &&
            !isBuyNowCorn &&
            Boolean(auc.highestBidPaidStars && auc.highestBidPaidStars > 0);
          const grossStars = isBuyNowStars
            ? auc.buyNowStars
            : isStarBidWin
              ? Number(auc.highestBidPaidStars || 0)
              : 0;
          const grossCorn =
            grossStars > 0
              ? 0
              : auc.highestBidPaidCorn && auc.highestBidPaidCorn > 0
                ? auc.highestBidPaidCorn
                : isBuyNowCorn
                  ? (auc.buyNowCorn ?? auc.currentCornPrice)
                  : auc.currentCornPrice;

          if (grossStars > 0) {
            const { net, taxBurned } = calculateAuctionNetProceeds(grossStars);
            return {
              id,
              kind: 'SELLER_RECEIVE_PROCEEDS',
              auction: auc,
              netCorn: 0,
              netStars: net,
              taxBurned,
            };
          }
          const { net, taxBurned } = calculateAuctionNetProceeds(grossCorn);
          return {
            id,
            kind: 'SELLER_RECEIVE_PROCEEDS',
            auction: auc,
            netCorn: net,
            netStars: 0,
            taxBurned,
          };
        }
      }

      if (
        auc.status === 'CANCELLED' &&
        auc.settlementType === 'EXPIRED' &&
        auc.sellerUid === effectiveCurrentUid &&
        !auc.sellerClaimed
      ) {
        const id = `prompt:reclaim:${auc.id}`;
        if (!dismissedAuctionPromptIds.includes(id)) {
          return {
            id,
            kind: 'SELLER_RECLAIM_EXPIRED',
            auction: auc,
            netCorn: 0,
            netStars: 0,
            taxBurned: 0,
          };
        }
      }
    }

    return null;
  }, [screen, effectiveCurrentUid, liveAuctions, dismissedAuctionPromptIds]);

  const dismissAuctionVisualAlert = useCallback(() => {
    setAuctionVisualAlert(null);
  }, []);

  const dismissAuctionSettlementPrompt = useCallback((promptId: string) => {
    setDismissedAuctionPromptIds((prev) => (prev.includes(promptId) ? prev : [...prev, promptId]));
  }, []);

  const approveAuctionSettlementPrompt = useCallback(
    async (prompt: AuctionSettlementPrompt) => {
      if (prompt.kind === 'BUYER_RECEIVE_DRAGON') {
        await handleClaimBuyerAuction(prompt.auction.id);
        setActiveTab('DUCKS');
      } else if (prompt.kind === 'SELLER_RECEIVE_PROCEEDS') {
        await handleClaimSellerAuction(prompt.auction.id);
      } else {
        await handleCancelLiveAuction(prompt.auction.id);
        setActiveTab('DUCKS');
      }
      setAuctionVisualAlert(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [liveAuctions, effectiveCurrentUid]
  );

  const handleRequestNotificationPermission = useCallback(async () => {
    const nextPerm = await requestLocalNotificationPermission();
    setLocalNotifPermission(nextPerm);
    if (nextPerm === 'granted') {
      runCentralAction({ type: 'UPDATE_NOTIFICATION_PREFS', prefs: { enabled: true } }, { silentToast: true });
      showToast('تم تفعيل الإشعارات المحلية وتنبيهات تيليجرام بنجاح 🔔');
      await sendLocalNotification(
        {
          tag: `notif_enabled:${Date.now()}`,
          title: '🔔 إشعارات DRAGON × AMF مفعّلة!',
          body: 'ستصلك تنبيهات المزايدات، تجدد وقت الإطعام، الأحداث، والمهام حتى عند خروجك من التطبيق.',
          category: 'auctions',
          targetTab: 'AUCTIONS',
          forceWhenVisible: true,
        },
        normalizeNotificationPrefs({ ...latestStateRef.current.notificationPrefs, enabled: true }),
        handleNotificationNavigate
      );
    } else if (nextPerm === 'denied') {
      showToast('تم رفض إذن إشعارات المتصفح — ستعمل تنبيهات تيليجرام التلقائية عند الخروج.');
    } else {
      runCentralAction({ type: 'UPDATE_NOTIFICATION_PREFS', prefs: { enabled: true } }, { silentToast: true });
      showToast('تم تفعيل التنبيهات الذكية داخل تيليجرام 🔔');
    }
    return nextPerm;
  }, [handleNotificationNavigate, runCentralAction, showToast]);

  const handleUpdateNotificationPrefs = useCallback(
    (patch: Partial<LocalNotificationPrefs>) => {
      runCentralAction({ type: 'UPDATE_NOTIFICATION_PREFS', prefs: patch }, { silentToast: true });
    },
    [runCentralAction]
  );

  const handleToggleFollowAuction = useCallback(
    async (auctionId: string) => {
      const receipt = runCentralAction(
        { type: 'TOGGLE_FOLLOW_AUCTION', auctionId },
        { silentToast: true }
      );
      const nextFollow = Boolean(receipt.extra?.following);

      if (
        nextFollow &&
        getLocalNotificationPermissionState() === 'default'
      ) {
        const perm = await requestLocalNotificationPermission();
        setLocalNotifPermission(perm);
      }

      showToast(
        nextFollow
          ? 'تمت متابعة التنين — ستصلك إشعارات فورية عند أي مزايدة جديدة 🔔'
          : 'تم إلغاء متابعة تنبيهات هذا التنين'
      );
    },
    [runCentralAction, showToast]
  );

  const handleSendTestNotification = useCallback(async () => {
    const perm = await requestLocalNotificationPermission();
    setLocalNotifPermission(perm);
    const prefs = normalizeNotificationPrefs({
      ...latestStateRef.current.notificationPrefs,
      enabled: true,
    });
    const res = await sendLocalNotification(
      {
        tag: `test_notif:${Date.now()}`,
        title: '🐉 تنبيه تجريبي · DRAGON × AMF',
        body: 'الإشعارات المحلية نشطة وجاهزة لتنبيهك بالمزادات والأحداث والمهام وتجدد الإطعام!',
        category: 'auctions',
        targetTab: 'AUCTIONS',
        forceWhenVisible: true,
        renotify: true,
      },
      prefs,
      handleNotificationNavigate
    );
    if (!res.delivered) {
      showToast('تم تفعيل التنبيهات داخل التطبيق — تحقّق من أذونات الإشعارات في نظام الجهاز 🔔');
    } else {
      showToast('تم إرسال الإشعار التجريبي بنجاح 🔔');
    }
  }, [handleNotificationNavigate, showToast]);

  const handleRefreshAdChain = useCallback(async () => {
    setAdChainLoading(true);
    try {
      const chain = await fetchAdChainState();
      setAdChain(chain);
    } catch {
      // ignore transient network error
    } finally {
      setAdChainLoading(false);
    }
  }, []);

  useEffect(() => {
    void handleRefreshAdChain();
    const onFocus = () => {
      void handleRefreshAdChain();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [handleRefreshAdChain]);

  const handleWatchAdChainSlot = useCallback(
    async (adIndex: number) => {
      if (adChainBusyIndex !== null) return;
      setAdChainBusyIndex(adIndex);
      try {
        const res = await watchSequentialAd(adIndex);
        if (res.chain) {
          setAdChain(res.chain);
        }
        if (!res.rewarded) {
          soundFX.playError();
          showToast(res.message);
          return;
        }
        soundFX.playGodConfirm();
        triggerTelegramHaptic('light');
        showToast(res.message);
      } catch {
        soundFX.playError();
        showToast('تعذر الاتصال بخادم الإعلانات.');
      } finally {
        setAdChainBusyIndex(null);
      }
    },
    [adChainBusyIndex, showToast]
  );

  const handleClaimAdChainSlot = useCallback(
    async (adIndex: number) => {
      if (adChainBusyIndex !== null) return;
      setAdChainBusyIndex(adIndex);
      try {
        const res = await claimSequentialAdReward(adIndex);
        if (res.chain) {
          setAdChain(res.chain);
        }
        if (!res.ok || !res.granted) {
          soundFX.playError();
          showToast(res.message);
          return;
        }
        runCentralAction({
          type: 'GRANT_AD_CHAIN_REWARD',
          adIndex: res.granted.adIndex,
          adId: String(res.granted.adIndex),
          food: res.granted.food,
          eggs: res.granted.eggs,
          speedupTier: res.granted.speedupTier,
        });
      } catch {
        soundFX.playError();
        showToast('تعذر استلام مكافأة الإعلان.');
      } finally {
        setAdChainBusyIndex(null);
      }
    },
    [adChainBusyIndex, runCentralAction, showToast]
  );

  const claimableDailyCount = state.dailyTasks.filter(
    (t) => !t.claimed && t.progress >= t.target
  ).length;

  return {
    screen,
    setScreen,
    activeTab,
    setActiveTab,
    navigateToTab,
    openDragonAuctionFor,
    openAuctionMarketView,
    marketPreselect,
    godsInitialSubTab,
    setGodsInitialSubTab,
    modal,
    setModal,
    passInitialTab,
    setPassInitialTab,
    openPassModal,
    state: displayState,
    hasSave,
    sessionStatus,
    retrySession,
    toast,
    showToast,
    auctionVisualAlert,
    dismissAuctionVisualAlert,
    pendingAuctionPrompt,
    dismissAuctionSettlementPrompt,
    approveAuctionSettlementPrompt,
    localNotifPermission,
    handleRequestNotificationPermission,
    handleUpdateNotificationPrefs,
    handleToggleFollowAuction,
    handleSendTestNotification,
    timedBonusReadyIn,
    extraChestReadyIn,
    blitzSecLeft,
    tgVerified,
    tgUserInfo,
    effectiveCurrentUid,
    isOnlineAuthed,
    adChain,
    adChainLoading,
    adChainBusyIndex,
    handleRefreshAdChain,
    handleWatchAdChainSlot,
    handleClaimAdChainSlot,
    sharedLeaderboardPlayers: sharedLeaderboardState.entries,
    sharedLeaderboardStatus: sharedLeaderboardState.kind,
    sharedLeaderboardCurrentUid: sharedLeaderboardState.currentEntryUid,
    refreshSharedLeaderboard,
    leaderboardPlayers,
    liveAuctions,
    auctionMarkets: resolvedAuctionMarkets,
    allianceDirectory,
    competitionParticipants,
    competitionMeta,
    feedChallenges,
    claimableDailyCount,
    runCentralAction,
    handleStartGame,
    // Dragons / Vault / Custom
    handleSelectDuck: (index: number) => runCentralAction({ type: 'SELECT_DUCK', index }),
    handleFeedDuck,
    handleStartBreeding: (duckId: string) => runCentralAction({ type: 'START_BREEDING', duckId }),
    handleUseBreedingSpeedup: (duckId: string, tier: BreedingSpeedupTier) =>
      runCentralAction({ type: 'USE_BREEDING_SPEEDUP', duckId, tier }),
    handleHatchLuckyBreedingEgg: (eggId: string) =>
      runCentralAction({ type: 'HATCH_LUCKY_BREEDING_EGG', eggId }),
    handleUpgradeXlWithEggs: (duckId: string) => runCentralAction({ type: 'UPGRADE_XL_EGGS', duckId }),
    handleUpgradeStarCustomization: (duckId: string, steps = 1) =>
      runCentralAction({ type: 'UPGRADE_STAR_CUSTOMIZATION', duckId, steps }),
    handleUpgradeDuckSkill: (duckId: string) => runCentralAction({ type: 'UPGRADE_DUCK_SKILL', duckId }),
    handleTrainDragon: (duckId: string) => runCentralAction({ type: 'TRAIN_DRAGON', duckId }),
    handleUpgradeSquadTalent: (talentKey: SquadTalentKey) =>
      runAllianceSharedAction({ type: 'UPGRADE_SQUAD_TALENT', talentKey }),
    handleForgeRelic: (offerId: RelicForgeOffer['id']) =>
      runCentralAction({ type: 'FORGE_RELIC', offerId }),
    handleUnlockSlot: (slotIndex: number) => runCentralAction({ type: 'UNLOCK_DRAGON_SLOT', slotIndex }),
    handleAssignSlot: (duckId: string, slotIndex: number) =>
      runCentralAction({ type: 'ASSIGN_DRAGON_SLOT', duckId, slotIndex }),
    handleMergeDucks: (duckIds: string[]) => runCentralAction({ type: 'MERGE_DUCKS', duckIds }),
    handleCustomizeDuck: (duckId: string, gear: DuckGearId, aura: DuckAuraId) =>
      runCentralAction({ type: 'CUSTOMIZE_DUCK', duckId, gear, aura }),
    handleChangeDragonSkin: (duckId: string, skin: DuckSkinId) =>
      runCentralAction({ type: 'CHANGE_DRAGON_SKIN', duckId, skin }),
    handleClaimTimedBonus: () => runCentralAction({ type: 'CLAIM_TIMED_BONUS' }),
    handleClaimExtraChest: () => runCentralAction({ type: 'CLAIM_EXTRA_CHEST' }),
    handleClaimBestTask,
    // Eggs & Temple
    handleMergeCells: (fromIndex: number, toIndex: number) =>
      runCentralAction({ type: 'MERGE_CELLS', fromIndex, toIndex }),
    handleStartBlitz: () => runCentralAction({ type: 'START_BLITZ' }),
    handleAutoMergeBoard,
    handleUseHammerOnCell: (cellIndex: number) => runCentralAction({ type: 'USE_HAMMER_CELL', cellIndex }),
    handlePlaceQueuedEgg: (targetIndex?: number) =>
      runCentralAction({ type: 'PLACE_QUEUED_EGG', targetIndex }),
    handlePlaceAllQueuedEggs: () => runCentralAction({ type: 'PLACE_ALL_QUEUED_EGGS' }),
    handleSellGridItem: (cellIndex: number) => runCentralAction({ type: 'SELL_GRID_ITEM', cellIndex }),
    handleSellQueuedEgg: (queueIndex: number) => runCentralAction({ type: 'SELL_QUEUED_EGG', queueIndex }),
    handleDeliverToGod: (orderId: string, cellIndex?: number) =>
      runCentralAction({ type: 'DELIVER_TO_GOD', orderId, cellIndex }),
    handleOpenSnackChest: (cellIndex: number, earlyOpen?: boolean) =>
      runCentralAction({ type: 'OPEN_SNACK_CHEST', cellIndex, earlyOpen }),
    handleUnlockGridSlot: (cellIndex: number) => runCentralAction({ type: 'UNLOCK_GRID_SLOT', cellIndex }),
    // Arena
    handleSpendArenaEntry,
    handleRefundArenaEntry: (amount: number) =>
      runCentralAction({ type: 'REFUND_ARENA_ENTRY', amount }),
    handleBattleResult,
    handleRaceResult: (
      place: number,
      rewardCorn: number,
      rewardStars: number,
      leaguePts: number,
      xp: number
    ) =>
      runCentralAction(
        { type: 'RACE_RESULT', place, rewardCorn, rewardStars, leaguePts, xp },
        { silentToast: true }
      ),
    handleClaimDailyLeague: () => runCentralAction({ type: 'CLAIM_DAILY_LEAGUE' }),
    handleRotateWeekendEvent: () => runCentralAction({ type: 'ROTATE_WEEKEND_EVENT' }),
    // Alliance
    handleRefreshAlliances,
    handleCreateAlliance,
    handleJoinAllianceById,
    handleJoinAllianceByCode,
    handleLeavePack,
    handlePromoteDemoteMember,
    handleKickMember,
    handleTransferLeadership,
    handleUpdateAllianceIdentity,
    handleUpdateJoinConditions,
    handleRegenerateSecretCode,
    handleSendPackMessage,
    handleDonateAlliance,
    handleFundAllianceTech: (
      techId: AllianceTechId,
      mode: 'ENERGY_SMALL' | 'ENERGY_CONVOY' | 'POOL'
    ) => runAllianceSharedAction({ type: 'FUND_ALLIANCE_TECH', techId, mode }),
    handleConvertBlessingToResearch: (godId: string, targetTechId: AllianceTechId) =>
      runAllianceSharedAction({ type: 'CONVERT_BLESSING_TO_RESEARCH', godId, targetTechId }),
    handleStartAllianceResearch: (techId: AllianceTechId) =>
      runAllianceSharedAction({ type: 'START_ALLIANCE_RESEARCH', techId }),
    handleSpeedupAllianceResearch: (mode: 'FREE' | 'GOLD_6H' | 'AMF_24H') =>
      runAllianceSharedAction({ type: 'SPEEDUP_ALLIANCE_RESEARCH', mode }),
    handleStartAllianceRally: (
      targetId: string,
      prepMinutes: number,
      selectedDragonIds?: string[]
    ) => runAllianceSharedAction({ type: 'START_ALLIANCE_RALLY', targetId, prepMinutes, selectedDragonIds }),
    handleDispatchDragonToRally: (dragonId: string) =>
      runAllianceSharedAction({ type: 'DISPATCH_DRAGON_TO_RALLY', dragonId }),
    handleReinforceRally: (mode: 'ALLY_CALL' | 'SELF_BOOST') =>
      runAllianceSharedAction({ type: 'REINFORCE_RALLY', mode }),
    handleSpeedupRally: (mode: 'ALLY_HELP' | 'RESOURCE_BOOST' | 'FAST_MARCH') =>
      runAllianceSharedAction({ type: 'SPEEDUP_RALLY', mode }),
    handleResolveAllianceRally: () => runAllianceSharedAction({ type: 'RESOLVE_ALLIANCE_RALLY' }),
    handleHarvestOccupiedSite: (targetId: string) =>
      runAllianceSharedAction({ type: 'HARVEST_OCCUPIED_SITE', targetId }),
    handleMarkNotificationRead: (notifId: string | 'ALL') =>
      runCentralAction({ type: 'MARK_NOTIFICATION_READ', notifId }, { silentToast: true }),
    handleSendQuickAllianceInvite: (
      text: string,
      actionSubTab: 'HQ' | 'MAP' | 'RESEARCH' | 'MISSIONS' | 'ROSTER' = 'MAP',
      actionLabel = 'مشاركة فورية'
    ) =>
      runCentralAction({
        type: 'SEND_QUICK_ALLIANCE_INVITE',
        text,
        actionSubTab,
        actionLabel,
      }),
    handleDistributeAllianceDividends: () =>
      runAllianceSharedAction({ type: 'DISTRIBUTE_ALLIANCE_DIVIDENDS' }),
    handleHelpAllies: () => runCentralAction({ type: 'HELP_ALLIES' }),
    handleAllianceBreedSpeedup: () => runCentralAction({ type: 'ALLIANCE_BREED_SPEEDUP' }),
    handleAttackAllianceBoss,
    handleSupportCoopGoal: (coopId: AllianceCoopMissionMeta['id']) =>
      runAllianceSharedAction({ type: 'SUPPORT_COOP_GOAL', coopId }),
    handleClaimCoopGoal: (coopId: AllianceCoopMissionMeta['id']) =>
      runAllianceSharedAction({ type: 'CLAIM_COOP_GOAL', coopId }),
    handleDonateDragonToSwarm: (dragonId: string) =>
      runAllianceSharedAction({ type: 'DONATE_DRAGON_TO_SWARM', dragonId }),
    handleTrainSwarmDragon: () => runAllianceSharedAction({ type: 'TRAIN_SWARM_DRAGON' }),
    handleUpgradeSwarmDragonSkill: (key: SwarmDragonUpgradeKey) =>
      runAllianceSharedAction({ type: 'UPGRADE_SWARM_SKILL', key }),
    handleUpgradeSwarmDragonGear: (slot: SwarmDragonGearSlot) =>
      runAllianceSharedAction({ type: 'UPGRADE_SWARM_GEAR', slot }),
    handleSelectSwarmDragonSkin: (skin: DuckSkinId) =>
      runAllianceSharedAction({ type: 'SELECT_SWARM_SKIN', skin }, { silentToast: true }),
    handleClaimAllianceQuest: (questId: AllianceQuestMeta['id']) =>
      runCentralAction({ type: 'CLAIM_ALLIANCE_QUEST', questId }),
    handleClaimActivityChest: (threshold: number) =>
      runCentralAction({ type: 'CLAIM_ACTIVITY_CHEST', threshold }),
    handleClaimAllianceGift: (giftId: string) =>
      runAllianceSharedAction({ type: 'CLAIM_ALLIANCE_GIFT', giftId }),
    handleClaimAllAllianceGifts: () => runAllianceSharedAction({ type: 'CLAIM_ALL_ALLIANCE_GIFTS' }),
    handleBuyAllianceShopOffer: (offerId: AllianceShopOffer['id']) =>
      runCentralAction({ type: 'BUY_ALLIANCE_SHOP_OFFER', offerId }),
    handleActivateGod: (godId: string, payWith: 'AMF' | 'stars') =>
      runCentralAction({ type: 'ACTIVATE_GOD', godId, payWith }),
    // Market & Auctions
    handleBuyStorePackage: (packageId: string) =>
      runCentralAction({ type: 'BUY_STORE_PACKAGE', packageId }),
    handleWatchRewardedAd: (kind: 'energy' | 'stars' | 'eggs' | 'breed_speedup', adId?: string) =>
      runCentralAction({ type: 'WATCH_REWARDED_AD', kind, adId }),
    handleSellOwnDragon: (duckId: string, cornPrice: number) =>
      runCentralAction({ type: 'SELL_OWN_DRAGON', duckId, cornPrice }),
    handleBarterTrade: (tradeType: 'STARS_TO_CORN' | 'CORN_TO_MEDALS') =>
      runCentralAction({ type: 'BARTER_TRADE', tradeType }),
    handleListDragonAuction,
    handleBidLiveAuction,
    handleBuyNowLiveAuction,
    handleCancelLiveAuction,
    handleClaimBuyerAuction,
    handleClaimSellerAuction,
    resolveDragonAuctionQuote,
    handleShareAuctionTelegram,
    handleShareMarketTelegram,
    // Tasks, Trader, Passes, System
    handleBuyTraderDeal: () => runCentralAction({ type: 'BUY_TRADER_DEAL' }),
    handleClaimDailyTask: (taskId: string) => runCentralAction({ type: 'CLAIM_DAILY_TASK', taskId }),
    handleClaimDailyLevelReward: (rewardId: number, cornReward: number, eggsReward: number) =>
      runCentralAction({ type: 'CLAIM_DAILY_LEVEL_REWARD', rewardId, cornReward, eggsReward }),
    handleClaimDailyPassDay: () => runCentralAction({ type: 'CLAIM_DAILY_PASS_DAY' }),
    handleUnlockBattlePassPremium: () => runCentralAction({ type: 'UNLOCK_BATTLE_PASS_PREMIUM' }),
    handleClaimBattlePassReward: (level: number, track: 'FREE' | 'PREMIUM') =>
      runCentralAction({ type: 'CLAIM_BATTLE_PASS_REWARD', level, track }),
    handleClaimTournamentMilestone: (scoreThreshold: number) =>
      runCentralAction({ type: 'CLAIM_TOURNAMENT_MILESTONE', scoreThreshold }),
    handleClaimTreasureStep: (threshold: number, stepNumber: number) =>
      runCentralAction({ type: 'CLAIM_TREASURE_STEP', threshold, stepNumber }),
    handleClaimHonorPack: (packId: string) => runCentralAction({ type: 'CLAIM_HONOR_PACK', packId }),
    handleClaimAchievement: (id: string) => runCentralAction({ type: 'CLAIM_ACHIEVEMENT', id }),
    handleClaimHeartMilestone: (threshold: number) =>
      runCentralAction({ type: 'CLAIM_HEART_MILESTONE', threshold }),
    handleClaimSocial: (id: string) => runCentralAction({ type: 'CLAIM_SOCIAL', id }),
    handleInviteFriendSim: (premium = false) =>
      runCentralAction({ type: 'INVITE_FRIEND_SIM', premium }),
    handleInstantSummonDragon: (rarity: 'UNCOMMON' | 'RARE') =>
      runCentralAction({ type: 'INSTANT_SUMMON_DRAGON', rarity }),
    handleFlipCoin,
    handleSpinWheel,
    handleRedeemPromo,
    handleToggleWalletConnect: () =>
      runCentralAction({ type: 'TOGGLE_WALLET_CONNECT' }, { silentToast: true }),
    handleToggleMute: () => runCentralAction({ type: 'TOGGLE_MUTE' }, { silentToast: true }),
    handleToggleHaptics: () => runCentralAction({ type: 'TOGGLE_HAPTICS' }, { silentToast: true }),
    handleToggleDragonMotion: () =>
      runCentralAction({ type: 'TOGGLE_DRAGON_MOTION' }, { silentToast: true }),
  };
}
