import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellRing,
  Flame,
  Gavel,
  Lock,
  PlayCircle,
  PlusCircle,
  ShoppingBag,
  Timer,
} from 'lucide-react';
import {
  AuctionMarketKey,
  AuctionMarketMode,
  AuctionMarketSnapshot,
  DragonAuctionRecord,
  Duck,
  GameState,
} from '../../types/game';
import { RARITY_STYLE, STORE_PACKAGES, formatCompactNumber } from '../../data/gameData';
import { CornIcon, DragonIllustration, GodIllustration, StarIcon } from '../art/DuckArt';
import { AuctionMarketFilter, DragonExchangeIndex } from '../market/DragonExchangeIndex';
import { soundFX } from '../../utils/sound';
import { AdChainCarousel } from '../ads/AdChainCarousel';
import { AdChainSnapshot } from '../../services/adsgramService';
import {
  AUCTION_FORBIDDEN_RARITY_MESSAGE,
  AUCTION_MARKET_MODE_SPECS,
  AUCTION_MARKET_SPECS,
  AutoDragonAuctionQuote,
  computeAutoDragonAuctionQuote,
  ECONOMY_LIMITS,
  calculateAuctionNetProceeds,
  calculateDragonUpgradeInvestmentAndPrice,
  getBarterStarsToEnergyPayout,
  getDragonSellCornPrice,
  getPlayerTier,
  isAllowedAuctionRarity,
  resolveAuctionMarketKey,
  resolveDragonSize,
} from '../../utils/economyEngine';

interface MarketTabProps {
  state: GameState;
  liveAuctions?: DragonAuctionRecord[];
  auctionMarkets?: AuctionMarketSnapshot[];
  currentUid?: string | null;
  isSignedIn?: boolean;
  onBidListing?: (listingId: string) => void;
  onBuyNowListing?: (listingId: string) => void;
  onSellOwnDuck: (duckId: string, cornPrice: number) => void;
  onListDragonAuction?: (duckId: string, durationMin?: number) => Promise<void> | void;
  onBidLiveAuction?: (auctionId: string, currency?: 'STARS' | 'CORN') => Promise<void> | void;
  onBuyNowLiveAuction?: (auctionId: string, currency?: 'STARS' | 'CORN') => Promise<void> | void;
  onCancelLiveAuction?: (auctionId: string) => Promise<void> | void;
  onClaimBuyerAuction?: (auctionId: string) => Promise<void> | void;
  onClaimSellerAuction?: (auctionId: string) => Promise<void> | void;
  onBuyMarketGod: (godId: string) => void;
  onBuyStorePackage: (packageId: string) => void;
  onWatchRewardedAd: (kind: 'energy' | 'stars' | 'eggs' | 'breed_speedup') => void;
  adChain?: AdChainSnapshot | null;
  adChainLoading?: boolean;
  adChainBusyIndex?: number | null;
  onWatchAdChainSlot?: (adIndex: number) => void;
  onClaimAdChainSlot?: (adIndex: number) => void;
  onRefreshAdChain?: () => void;
  onBarterTrade: (tradeType: 'CORN_TO_STARS' | 'STARS_TO_CORN' | 'CORN_TO_GOLD') => void;
  resolveDragonAuctionQuote?: (dragon: Duck | null) => AutoDragonAuctionQuote;
  onShareAuctionTelegram?: (auction: DragonAuctionRecord) => void;
  onShareMarketTelegram?: () => void;
  onToggleFollowAuction?: (auctionId: string) => Promise<void> | void;
  localNotifPermission?: 'granted' | 'denied' | 'default' | 'unsupported';
  onRequestNotificationPermission?: () => Promise<unknown> | void;
  auctionPreselect?: {
    section: 'STORE' | 'DUCKS' | 'GODS';
    dragonId?: string;
    openComposer?: boolean;
    nonce: number;
  } | null;
}

const MODE_BADGE_STYLE: Record<AuctionMarketMode, string> = {
  NORMAL: 'text-slate-300',
  ACTIVE: 'text-emerald-400',
  MAD: 'text-rose-400',
};

const AuctionCountdown: React.FC<{ endsAtMs: number; compact?: boolean }> = React.memo(
  ({ endsAtMs, compact = false }) => {
    const [nowMs, setNowMs] = useState(() => Date.now());
    useEffect(() => {
      const id = window.setInterval(() => setNowMs(Date.now()), 1000);
      return () => window.clearInterval(id);
    }, []);
    const remSec = Math.max(0, Math.floor((endsAtMs - nowMs) / 1000));
    if (remSec <= 0) {
      return <span className="font-mono-num text-xs font-black text-amber-300">انتهى</span>;
    }
    const hrs = Math.floor(remSec / 3600);
    const mins = Math.floor((remSec % 3600) / 60);
    const secs = remSec % 60;
    const text =
      hrs > 0
        ? `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
        : mins > 0
          ? `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
          : `${String(secs).padStart(2, '0')}s`;
    return (
      <span
        className={`font-mono-num ${compact ? 'text-xs' : 'text-lg'} font-black ${
          remSec <= 10 ? 'text-rose-400' : 'text-white'
        }`}
      >
        {text}
      </span>
    );
  }
);
AuctionCountdown.displayName = 'AuctionCountdown';

const AuctionMarketStatusBadge: React.FC<{
  cycleEndsAtMs?: number;
  createdAtMs?: number;
  bidCount: number;
  status: string;
  queuePosition?: number;
}> = React.memo(({ cycleEndsAtMs, createdAtMs = Date.now(), bidCount, status, queuePosition = 1 }) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  if (status === 'QUEUED') {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-mono-num font-bold text-sky-300">
        <Lock className="w-3.5 h-3.5" />
        <span>طابور #{queuePosition}</span>
      </span>
    );
  }

  if (status !== 'ACTIVE') {
    return (
      <span className="text-xs font-bold text-slate-400">
        {status === 'SOLD' ? 'تم البيع' : 'منتهي'}
      </span>
    );
  }

  if (bidCount === 0) {
    return (
      <span className="text-xs font-mono-num font-bold text-emerald-400">
        الدور #{queuePosition} · نشط
      </span>
    );
  }

  const targetMs = cycleEndsAtMs || createdAtMs + 30000;
  const diffSec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  const displaySec = diffSec > 30 ? 30 : diffSec;

  return (
    <span className="inline-flex items-center gap-1 text-xs font-mono-num font-black text-amber-300">
      <Flame className="w-3.5 h-3.5" />
      <span>ينتهي خلال {String(displaySec).padStart(2, '0')}ث</span>
    </span>
  );
});
AuctionMarketStatusBadge.displayName = 'AuctionMarketStatusBadge';

export const MarketTab: React.FC<MarketTabProps> = ({
  state,
  liveAuctions = [],
  auctionMarkets = [],
  currentUid = null,
  isSignedIn = true,
  onSellOwnDuck,
  onListDragonAuction,
  onBidLiveAuction,
  onBuyNowLiveAuction,
  onCancelLiveAuction,
  onClaimBuyerAuction,
  onClaimSellerAuction,
  onBuyMarketGod,
  onBuyStorePackage,
  adChain = null,
  adChainLoading = false,
  adChainBusyIndex = null,
  onWatchAdChainSlot,
  onClaimAdChainSlot,
  onRefreshAdChain,
  onBarterTrade,
  resolveDragonAuctionQuote,
  onShareAuctionTelegram,
  onShareMarketTelegram,
  onToggleFollowAuction,
  localNotifPermission = 'default',
  onRequestNotificationPermission,
  auctionPreselect = null,
}) => {
  const [section, setSection] = useState<'STORE' | 'DUCKS' | 'GODS'>('STORE');
  const [rarityTab, setRarityTab] = useState<AuctionMarketFilter>('ALL');
  const [confirmSellId, setConfirmSellId] = useState<string | null>(null);

  // Live P2P Auction Composer State (unlocked slots only, requires >1 unlocked dragon)
  const unlockedCount = state.ducks.filter((d, i) => (d.slotIndex ?? i) < state.unlockedSlots).length;
  const eligibleDragons = state.ducks.filter(
    (d, i) => !d.breedingEndsAt && (d.slotIndex ?? i) < state.unlockedSlots && unlockedCount > 1
  );
  const [showListComposer, setShowListComposer] = useState(false);
  const [selectedDuckId, setSelectedDuckId] = useState<string>('');
  const [composerError, setComposerError] = useState<string | null>(null);
  const [busyAuctionId, setBusyAuctionId] = useState<string | null>(null);

  useEffect(() => {
    if (!auctionPreselect) return;
    setSection(auctionPreselect.section);
    if (auctionPreselect.section === 'DUCKS') {
      setShowListComposer(auctionPreselect.openComposer !== false);
      setComposerError(null);
      if (auctionPreselect.dragonId) {
        setSelectedDuckId(auctionPreselect.dragonId);
      }
    }
  }, [auctionPreselect?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeDraftDragon =
    eligibleDragons.find((d) => d.id === selectedDuckId) ?? eligibleDragons[0] ?? null;

  const resolvedDraftMarketKey: AuctionMarketKey = activeDraftDragon
    ? resolveAuctionMarketKey(activeDraftDragon.rarity)
    : 'UNCOMMON';

  const getMarketSnapshot = (key: AuctionMarketKey): AuctionMarketSnapshot => {
    const found = auctionMarkets.find((m) => m.marketKey === key);
    if (found) return found;
    const spec = AUCTION_MARKET_SPECS[key];
    const hasLots = liveAuctions.some(
      (a) => (a.marketKey ?? a.rarity) === key && (a.status === 'ACTIVE' || a.status === 'QUEUED')
    );
    return {
      ...spec,
      marketMode: 'NORMAL',
      marketModeLabelAr: AUCTION_MARKET_MODE_SPECS.NORMAL.labelAr,
      currentCornPrice: spec.minCorn,
      currentStarsPrice: spec.minStars,
      queueLength: liveAuctions.filter(
        (a) => (a.marketKey ?? a.rarity) === key && (a.status === 'ACTIVE' || a.status === 'QUEUED')
      ).length,
      activeAuctionId:
        liveAuctions.find((a) => (a.marketKey ?? a.rarity) === key && a.status === 'ACTIVE')?.id ?? null,
      pricesFrozen: hasLots,
      lastTickAtMs: Date.now(),
      nextTickAtMs: Date.now() + spec.tickIntervalMs,
      lastDailyAtMs: Date.now(),
      lastSaleAtMs: 0,
      lastPriceChangePct: 0,
      lastPriceDirection: 'FLAT',
      totalPurchases: 0,
    };
  };

  useEffect(() => {
    if (!activeDraftDragon) return;
    if (activeDraftDragon.id !== selectedDuckId) {
      setSelectedDuckId(activeDraftDragon.id);
    }
    if (!isAllowedAuctionRarity(activeDraftDragon.rarity)) {
      setComposerError(AUCTION_FORBIDDEN_RARITY_MESSAGE);
    } else {
      setComposerError(null);
    }
  }, [activeDraftDragon?.id, activeDraftDragon?.rarity]); // eslint-disable-line react-hooks/exhaustive-deps

  const playerTier = getPlayerTier(state);
  const barterStarsPayout = getBarterStarsToEnergyPayout(playerTier);

  const visibleLiveAuctions = liveAuctions.filter((a) => {
    const mKey = (a.marketKey ?? a.rarity) as AuctionMarketKey;
    if (rarityTab === 'MY_MARKET') {
      return Boolean(
        currentUid &&
          (a.sellerUid === currentUid || a.highestBidderUid === currentUid || a.winnerUid === currentUid)
      );
    }
    if (rarityTab === 'ALL') {
      return a.status === 'ACTIVE';
    }
    return mKey === rarityTab && a.status === 'ACTIVE';
  });

  const queuedInSelectedMarket =
    rarityTab === 'ALL'
      ? liveAuctions.filter((a) => a.status === 'QUEUED')
      : rarityTab === 'MY_MARKET'
        ? []
        : liveAuctions.filter((a) => (a.marketKey ?? a.rarity) === rarityTab && a.status === 'QUEUED');

  const renderAuctionComposer = () => {
    const isForbiddenCommon = Boolean(activeDraftDragon && !isAllowedAuctionRarity(activeDraftDragon.rarity));
    const quote = resolveDragonAuctionQuote
      ? resolveDragonAuctionQuote(activeDraftDragon)
      : computeAutoDragonAuctionQuote(activeDraftDragon, auctionMarkets, liveAuctions);

    const autoStartCorn = quote.startCornPrice;
    const autoStartStars = quote.startStarsPrice || quote.buyNowStars;
    const netEstimate = { net: quote.netCornProceeds };
    const activeMode = quote.marketMode;
    const modeSpec = AUCTION_MARKET_MODE_SPECS[activeMode];

    return (
      <div className="bg-[#181b24] border border-slate-800 rounded-3xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black text-white flex items-center gap-1.5">
              <Gavel className="w-4 h-4 text-amber-400" />
              <span>عرض تنين للبيع</span>
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              السعر ونوع السوق يتحددان تلقائياً حسب حركة السوق · مدة المزاد 5 دقائق · عمولة 20%
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              soundFX.playTabSwitch();
              setShowListComposer((v) => !v);
            }}
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 shrink-0 cursor-pointer"
          >
            <PlusCircle className="w-3.5 h-3.5" />
            <span>{showListComposer ? 'إغلاق' : 'اعرض تنين'}</span>
          </button>
        </div>

        {showListComposer && (
          <div className="pt-2 border-t border-slate-800/80 space-y-3">
            {eligibleDragons.length === 0 ? (
              <p className="text-xs text-amber-300 text-center py-2">
                تحتاج إلى تنينين مفتوحين على الأقل لعرض أحدهما في المزاد.
              </p>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-44 overflow-y-auto">
                  {eligibleDragons.map((d) => {
                    const selected = activeDraftDragon?.id === d.id;
                    const dSize = resolveDragonSize(d);
                    const dRarity = RARITY_STYLE[d.rarity];
                    const forbidden = !isAllowedAuctionRarity(d.rarity);
                    return (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => {
                          if (forbidden) {
                            soundFX.playError();
                            setComposerError(AUCTION_FORBIDDEN_RARITY_MESSAGE);
                          } else {
                            soundFX.playTabSwitch();
                            setComposerError(null);
                          }
                          setSelectedDuckId(d.id);
                        }}
                        className={`p-2.5 rounded-xl border text-right flex items-center gap-2.5 cursor-pointer transition-colors ${
                          selected
                            ? forbidden
                              ? 'bg-rose-950/50 border-rose-500'
                              : 'bg-amber-400/15 border-amber-400'
                            : 'bg-slate-900/70 border-slate-800 hover:border-slate-600'
                        }`}
                      >
                        <DragonIllustration
                          skin={d.skin}
                          rarity={d.rarity}
                          level={d.level}
                          customLevel={d.customLevel}
                          showEvolutionEffects={true}
                          className="w-10 h-10 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-black text-white truncate">
                            {d.name} {dSize !== 'NORMAL' ? `(${dSize})` : ''}
                          </div>
                          <div className="text-[11px] font-mono-num text-slate-400 mt-0.5">
                            <span className={`font-bold ${dRarity.color}`}>{dRarity.labelAr}</span>
                            {' · '}المستوى {d.level}
                            {forbidden && (
                              <span className="text-rose-400 font-bold"> · غير متاح</span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {(isForbiddenCommon || composerError) && (
                  <div
                    role="alert"
                    className="rounded-xl bg-rose-950/80 border border-rose-500/70 p-3 flex items-center gap-2 text-xs font-black text-rose-200"
                  >
                    <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                    <span>{composerError || AUCTION_FORBIDDEN_RARITY_MESSAGE}</span>
                  </div>
                )}

                {activeDraftDragon && !isForbiddenCommon && (
                  <div className="rounded-2xl bg-slate-900/80 border border-slate-800 p-3 space-y-2 text-xs font-mono-num">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">حالة السوق التلقائية</span>
                      <span className={`font-black ${MODE_BADGE_STYLE[activeMode]}`}>
                        {modeSpec.labelAr} · الدور #{quote.queuePosition}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-400">سعر بدء المزايدة التلقائي</span>
                      <span className="font-bold text-white">
                        {autoStartCorn.toLocaleString()} corn · {autoStartStars.toLocaleString()} ★
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-800">
                      <span className="text-slate-400">صافي الربح (بعد عمولة 20%)</span>
                      <span className="font-black text-emerald-400">
                        +{netEstimate.net.toLocaleString()} corn
                      </span>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  disabled={!activeDraftDragon || busyAuctionId === 'CREATE'}
                  onClick={async () => {
                    if (!activeDraftDragon) return;
                    if (!isAllowedAuctionRarity(activeDraftDragon.rarity)) {
                      soundFX.playError();
                      setComposerError(AUCTION_FORBIDDEN_RARITY_MESSAGE);
                      if (onListDragonAuction) {
                        await onListDragonAuction(activeDraftDragon.id, 5);
                      }
                      return;
                    }
                    if (!onListDragonAuction) return;
                    setBusyAuctionId('CREATE');
                    try {
                      await onListDragonAuction(activeDraftDragon.id, 5);
                      setShowListComposer(false);
                    } finally {
                      setBusyAuctionId(null);
                    }
                  }}
                  className={`w-full min-h-[44px] py-2.5 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 ${
                    isForbiddenCommon
                      ? 'bg-rose-900/70 border border-rose-500/60 text-rose-200 cursor-pointer'
                      : activeDraftDragon && busyAuctionId !== 'CREATE'
                        ? 'bg-gradient-to-b from-amber-400 to-yellow-500 text-slate-950 hover:brightness-105 cursor-pointer'
                        : 'bg-slate-800 text-slate-500 cursor-not-allowed'
                  }`}
                >
                  <Gavel className="w-4 h-4" />
                  <span>
                    {isForbiddenCommon
                      ? AUCTION_FORBIDDEN_RARITY_MESSAGE
                      : busyAuctionId === 'CREATE'
                        ? 'جارٍ العرض...'
                        : `اعرض ${activeDraftDragon ? activeDraftDragon.name : 'التنين'} في المزاد`}
                  </span>
                </button>
              </>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderLiveAuctionCard = (a: DragonAuctionRecord) => {
    const st = RARITY_STYLE[a.rarity];
    const mKey = (a.marketKey ?? a.rarity) as AuctionMarketKey;
    const spec = AUCTION_MARKET_SPECS[mKey] ?? AUCTION_MARKET_SPECS.UNCOMMON;
    const liveMarket = getMarketSnapshot(mKey);
    const cardMode: AuctionMarketMode =
      a.marketMode ?? liveMarket.marketMode ?? (liveMarket.isMadMarket ? 'MAD' : 'NORMAL');
    const cardModeLabel = AUCTION_MARKET_MODE_SPECS[cardMode].labelAr;
    const nowMs = Date.now();
    const expired = nowMs >= a.endsAtMs;
    const isSeller = Boolean(currentUid && a.sellerUid === currentUid);
    const isHighestBidder = Boolean(currentUid && a.highestBidderUid === currentUid);
    const bidCost = a.currentCornPrice;
    const buyCornCost = a.buyNowCorn ?? Math.round(a.currentCornPrice * (1 + spec.buyNowCornRate));
    const isSold = a.status === 'SOLD' || a.auctionPhase === 'SOLD';
    const isQueued = a.status === 'QUEUED';
    const canCancel =
      isSeller &&
      !a.sellerClaimed &&
      a.bidCount === 0 &&
      (a.status === 'ACTIVE' || a.status === 'QUEUED' || a.status === 'CANCELLED');
    const canBuyerClaim =
      !a.buyerClaimed &&
      isHighestBidder &&
      a.bidCount > 0 &&
      (isSold || (a.status === 'ACTIVE' && expired));
    const canSellerClaim =
      isSeller &&
      !a.sellerClaimed &&
      (isSold || (a.status === 'ACTIVE' && expired && a.bidCount > 0));
    const dSize = a.dragon.sizeTier ?? 'NORMAL';
    const busy = busyAuctionId === a.id;

    return (
      <div key={a.id} className={`rounded-3xl border realistic-card ${st.border} p-4 space-y-3`}>
        {/* Dragon Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1 flex-1 min-w-0">
            <div className="text-base font-black text-white truncate">{a.dragon.name}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-mono-num text-slate-400">
              <span className={`font-black ${st.color}`}>{st.labelAr}</span>
              <span>·</span>
              <span>المستوى {a.dragon.level}{dSize !== 'NORMAL' ? ` (${dSize})` : ''}</span>
              <span>·</span>
              <span className={`font-bold ${MODE_BADGE_STYLE[cardMode]}`}>{cardModeLabel}</span>
            </div>
            <div className="text-[11px] text-slate-400 font-mono-num flex flex-wrap items-center gap-2 pt-0.5">
              <span>البائع: {a.sellerName}</span>
              <span>·</span>
              {a.highestBidderName ? (
                <span className="text-amber-300 font-bold">المتصدر: {a.highestBidderName}</span>
              ) : (
                <span>بدون مزايدات</span>
              )}
              {isSeller && <span className="text-amber-300 font-black">· عرضك</span>}
            </div>
          </div>

          <DragonIllustration
            skin={a.dragon.skin}
            rarity={a.rarity}
            level={a.dragon.level}
            customLevel={a.dragon.customLevel ?? 0}
            showEvolutionEffects={true}
            className="w-16 h-16 shrink-0 object-contain"
          />
        </div>

        {/* Price & Status Row */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-slate-800/80">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5">
              <StarIcon className="w-4 h-4 text-yellow-300" />
              <span className="text-base font-black text-yellow-200 font-mono-num">
                {formatCompactNumber(a.currentStarsPrice || spec.minStars)} ★
              </span>
            </div>
            <span className="text-slate-600 font-bold">|</span>
            <div className="flex items-center gap-1.5">
              <CornIcon className="w-4 h-4 text-amber-400" />
              <span className="text-base font-black text-amber-300 font-mono-num">
                {formatCompactNumber(a.currentCornPrice)} ⚡
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <AuctionMarketStatusBadge
              cycleEndsAtMs={a.cycleEndsAtMs}
              createdAtMs={a.createdAtMs}
              bidCount={a.bidCount}
              status={a.status}
              queuePosition={a.queuePosition}
            />
            <span className="inline-flex items-center gap-1 text-xs text-slate-400 font-mono-num">
              <Timer className="w-3.5 h-3.5" />
              <AuctionCountdown endsAtMs={a.endsAtMs} compact />
            </span>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap gap-2">
          {isQueued && (
            <div className="w-full text-xs text-sky-300 font-bold text-center py-1">
              في قائمة الانتظار (الدور #{a.queuePosition ?? 2}) — سيظهر تلقائياً عند انتهاء العرض السابق.
            </div>
          )}

          {!isSeller && a.status === 'ACTIVE' && !expired && !isSold && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full">
              {/* زر مزايدة بنجوم */}
              <button
                type="button"
                disabled={!isSignedIn || isHighestBidder || state.stars < (a.currentStarsPrice || spec.minStars) || busy}
                onClick={async () => {
                  if (!onBidLiveAuction) return;
                  setBusyAuctionId(a.id);
                  try {
                    await onBidLiveAuction(a.id, 'STARS');
                  } finally {
                    setBusyAuctionId(null);
                  }
                }}
                className={`min-h-[44px] py-2 px-3 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                  isSignedIn && !isHighestBidder && state.stars >= (a.currentStarsPrice || spec.minStars) && !busy
                    ? 'bg-gradient-to-r from-amber-400 to-yellow-500 text-slate-950 hover:brightness-105 cursor-pointer'
                    : 'bg-slate-800 text-slate-500 cursor-not-allowed'
                }`}
              >
                <StarIcon className="w-4 h-4 text-slate-950" />
                <span className="font-mono-num">
                  {isHighestBidder && a.lastBidCurrency === 'STARS'
                    ? 'أنت المتصدر ★'
                    : `مزايدة بنجوم (${formatCompactNumber(a.currentStarsPrice || spec.minStars)} ★)`}
                </span>
              </button>

              {/* زر مزايدة بـ corn */}
              <button
                type="button"
                disabled={!isSignedIn || isHighestBidder || state.corn < a.currentCornPrice || busy}
                onClick={async () => {
                  if (!onBidLiveAuction) return;
                  setBusyAuctionId(a.id);
                  try {
                    await onBidLiveAuction(a.id, 'CORN');
                  } finally {
                    setBusyAuctionId(null);
                  }
                }}
                className={`min-h-[44px] py-2 px-3 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                  isSignedIn && !isHighestBidder && state.corn >= a.currentCornPrice && !busy
                    ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 cursor-pointer'
                    : 'bg-slate-800 text-slate-500 cursor-not-allowed'
                }`}
              >
                <CornIcon className="w-4 h-4 text-slate-950" />
                <span className="font-mono-num">
                  {isHighestBidder && a.lastBidCurrency === 'CORN'
                    ? 'أنت المتصدر ⚡'
                    : `مزايدة بـ corn (${formatCompactNumber(a.currentCornPrice)} ⚡)`}
                </span>
              </button>
            </div>
          )}

          {canBuyerClaim && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (!onClaimBuyerAuction) return;
                setBusyAuctionId(a.id);
                try {
                  await onClaimBuyerAuction(a.id);
                } finally {
                  setBusyAuctionId(null);
                }
              }}
              className="w-full min-h-[44px] py-2 px-3 rounded-xl bg-gradient-to-r from-emerald-400 to-green-500 text-slate-950 font-black text-xs cursor-pointer"
            >
              استلم التنين الآن
            </button>
          )}

          {canSellerClaim && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (!onClaimSellerAuction) return;
                setBusyAuctionId(a.id);
                try {
                  await onClaimSellerAuction(a.id);
                } finally {
                  setBusyAuctionId(null);
                }
              }}
              className="w-full min-h-[44px] py-2 px-3 rounded-xl bg-gradient-to-r from-amber-400 to-yellow-500 text-slate-950 font-black text-xs cursor-pointer"
            >
              استلام أرباح البيع
            </button>
          )}

          {canCancel && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                if (!onCancelLiveAuction) return;
                setBusyAuctionId(a.id);
                try {
                  await onCancelLiveAuction(a.id);
                } finally {
                  setBusyAuctionId(null);
                }
              }}
              className="w-full min-h-[40px] py-2 px-3 rounded-xl bg-slate-800 border border-slate-700 hover:border-rose-400 text-slate-200 font-bold text-xs cursor-pointer transition-colors"
            >
              {expired || a.status === 'CANCELLED' ? 'استرجاع التنين' : 'إلغاء العرض'}
            </button>
          )}

          {onToggleFollowAuction &&
            !isSeller &&
            (a.status === 'ACTIVE' || a.status === 'QUEUED') && (() => {
              const isFollowing = (state.followedAuctionIds ?? []).includes(a.id);
              const watcherCount = a.watcherCount ?? 0;
              return (
                <button
                  type="button"
                  onClick={() => void onToggleFollowAuction(a.id)}
                  className={`w-full min-h-[40px] py-2 px-3 rounded-xl border font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    isFollowing
                      ? 'bg-amber-500/15 border-amber-400/50 text-amber-300 hover:bg-amber-500/25'
                      : 'bg-slate-800/80 border-slate-700 text-slate-200 hover:border-amber-400/50'
                  }`}
                >
                  {isFollowing ? (
                    <BellRing className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                  ) : (
                    <Bell className="w-3.5 h-3.5 text-slate-300 shrink-0" />
                  )}
                  <span>
                    {isFollowing ? 'تتابع المزاد — تنبيهات مفعّلة ✓' : 'متابعة التنين والتنبيه عند المزايدة'}
                  </span>
                  {watcherCount > 0 && (
                    <span className="font-mono-num text-[10px] text-slate-400">({watcherCount})</span>
                  )}
                </button>
              );
            })()}

          {onShareAuctionTelegram && (
            <button
              type="button"
              onClick={() => onShareAuctionTelegram(a)}
              className="w-full min-h-[38px] py-2 px-3 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-300 font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              title="مشاركة المزاد في تيليجرام"
            >
              <span>📤 مشاركة المزاد في تيليجرام</span>
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col max-w-4xl mx-auto px-3 sm:px-5 py-3 overflow-y-auto">
      <div className="flex items-center justify-center gap-3 sm:gap-6 mb-3 shrink-0 min-w-0">
        <button
          onClick={() => {
            soundFX.playTabSwitch();
            setSection('STORE');
          }}
          className={`min-h-[40px] flex-1 min-w-0 px-0.5 text-center font-display text-[11px] sm:text-xl leading-tight font-black tracking-wide transition-colors cursor-pointer ${
            section === 'STORE'
              ? 'text-amber-300 border-b-2 border-amber-400'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          المتجر والحزم
        </button>
        <button
          onClick={() => {
            soundFX.playTabSwitch();
            setSection('DUCKS');
          }}
          className={`min-h-[40px] flex-1 min-w-0 px-0.5 text-center font-display text-[11px] sm:text-xl leading-tight font-black tracking-wide transition-colors cursor-pointer ${
            section === 'DUCKS'
              ? 'text-amber-300 border-b-2 border-amber-400'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          مزادات التنانين
        </button>
        <button
          onClick={() => {
            soundFX.playTabSwitch();
            setSection('GODS');
          }}
          className={`min-h-[40px] flex-1 min-w-0 px-0.5 text-center font-display text-[11px] sm:text-xl leading-tight font-black tracking-wide transition-colors cursor-pointer ${
            section === 'GODS'
              ? 'text-amber-300 border-b-2 border-amber-400'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          بطاقات البركات
        </button>
      </div>

      {section === 'STORE' ? (
        <div className="space-y-4 pb-6">
          {/* Store Packages */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between px-1">
              <h3 className="text-sm font-black text-white flex items-center gap-1.5">
                <ShoppingBag className="w-4 h-4 text-amber-400" />
                <span>حزم المتجر الرسمية</span>
              </h3>
              <span className="font-mono-num text-[11px] font-bold text-amber-300">
                10,000 ★ = $200
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {STORE_PACKAGES.map((pkg) => (
                <div
                  key={pkg.id}
                  className="bg-[#181b24] border border-slate-800 hover:border-amber-400/50 rounded-3xl p-4 flex flex-col justify-between gap-3 transition-all"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className="px-2 py-0.5 rounded-md bg-amber-400/15 border border-amber-400/40 text-amber-300 text-[10px] font-black">
                        {pkg.tag}
                      </span>
                      <span className="font-mono-num text-xs font-bold text-amber-300">
                        متاح فوري
                      </span>
                    </div>
                    <h4 className="text-sm font-black text-white">{pkg.title}</h4>
                    <div className="flex flex-wrap items-center gap-2 mt-2.5 text-[11px] font-mono-num font-bold">
                      <span className="text-indigo-300 flex items-center gap-1">
                        <StarIcon className="w-3.5 h-3.5" /> +{pkg.starsReward.toLocaleString()}
                      </span>
                      <span className="text-emerald-400 flex items-center gap-1">
                        <CornIcon className="w-3.5 h-3.5" /> +{pkg.energyReward.toLocaleString()}
                      </span>
                    </div>
                  </div>

                  <button
                    onClick={() => onBuyStorePackage(pkg.id)}
                    className="w-full min-h-[44px] py-2.5 rounded-xl bg-gradient-to-b from-[#facc15] to-[#eab308] text-slate-950 font-black text-xs hover:brightness-105 cursor-pointer font-mono-num"
                  >
                    اقتناء · ${pkg.priceUsd.toFixed(2)}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* سلسلة الإعلانات المتسلسلة (20 إعلان يومياً) */}
          <AdChainCarousel
            adChain={adChain}
            loading={adChainLoading}
            busyIndex={adChainBusyIndex}
            hasDragonLoverPass={state.battlePass.premiumUnlocked}
            onWatchSlot={(idx) => onWatchAdChainSlot?.(idx)}
            onClaimSlot={(idx) => onClaimAdChainSlot?.(idx)}
            onRetryLoad={onRefreshAdChain}
          />
        </div>
      ) : section === 'GODS' ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-6">
          {state.godCards.map((god) => (
            <div
              key={god.id}
              className="bg-[#181b24] border border-slate-800 rounded-2xl p-4 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3">
                <GodIllustration godId={god.godKey} className="w-16 h-16 shrink-0" />
                <div>
                  <div className="font-display text-sm font-black text-white">{god.name}</div>
                  <div className="text-xs text-slate-400">{god.subtitle}</div>
                </div>
              </div>
              {god.owned ? (
                <span className="px-3 py-1.5 rounded-xl bg-emerald-500/20 text-emerald-300 text-xs font-extrabold">
                  مفعّلة
                </span>
              ) : (
                <button
                  disabled={state.stars < god.starCost}
                  onClick={() => {
                    soundFX.playGodConfirm();
                    onBuyMarketGod(god.id);
                  }}
                  className={`min-h-[44px] px-3.5 py-2 rounded-xl font-black text-xs flex items-center gap-1 shrink-0 ${
                    state.stars >= god.starCost
                      ? 'bg-indigo-500 text-white hover:bg-indigo-400 cursor-pointer'
                      : 'bg-slate-800 text-slate-500 cursor-not-allowed'
                  }`}
                >
                  <StarIcon className="w-3.5 h-3.5" />
                  <span className="font-mono-num">{god.starCost}</span>
                </button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <>
          {onRequestNotificationPermission && (
            <div className="mb-3 bg-[#181b24] border border-amber-400/25 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2.5">
              <div className="flex items-center gap-2 min-w-0">
                <BellRing
                  className={`w-4 h-4 shrink-0 ${
                    localNotifPermission === 'granted' && state.notificationPrefs?.enabled !== false
                      ? 'text-emerald-400'
                      : 'text-amber-300'
                  }`}
                />
                <div className="min-w-0">
                  <div className="text-xs font-black text-white truncate">
                    تنبيهات المزايدات الفورية (حتى خارج التطبيق)
                  </div>
                  <div className="text-[10px] text-slate-400 truncate">
                    {localNotifPermission === 'granted' && state.notificationPrefs?.enabled !== false
                      ? `مفعّلة · تتابع ${(state.followedAuctionIds ?? []).length} مزاد حالياً`
                      : 'فعّل الإشعارات المحلية لتلقي تنبيه فور أي مزايدة على تنين تتابعه'}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void onRequestNotificationPermission()}
                className={`min-h-[36px] px-3 py-1.5 rounded-xl font-black text-[11px] shrink-0 cursor-pointer border ${
                  localNotifPermission === 'granted' && state.notificationPrefs?.enabled !== false
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-amber-400 text-slate-950 border-amber-300 hover:bg-amber-300'
                }`}
              >
                {localNotifPermission === 'granted' && state.notificationPrefs?.enabled !== false
                  ? 'مُفعّلة ✓'
                  : 'تفعيل 🔔'}
              </button>
            </div>
          )}

          <DragonExchangeIndex
            liveAuctions={liveAuctions}
            auctionMarkets={auctionMarkets}
            selectedRarity={rarityTab}
            onSelectRarity={(r) => {
              soundFX.playTabSwitch();
              setRarityTab(r);
            }}
            onShareMarketTelegram={onShareMarketTelegram}
          />

          <div className="mb-3">{renderAuctionComposer()}</div>

          {rarityTab === 'MY_MARKET' ? (
            <div className="space-y-4 pb-6">
              {visibleLiveAuctions.length > 0 && (
                <div className="space-y-2.5">
                  <h3 className="text-sm font-black text-amber-300 px-1">مزاداتي ومزايداتي الجارية</h3>
                  {visibleLiveAuctions.map(renderLiveAuctionCard)}
                </div>
              )}

              {/* Quick Resource Barter Exchange */}
              <div className="bg-[#181b24] border border-amber-400/30 rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-black text-amber-300">مقايضة الموارد (الرتبة {playerTier})</h3>
                  <span className="font-mono-num text-[11px] font-bold text-emerald-300">
                    1 ★ = 500 طعام تنين
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2">
                  <button
                    disabled={state.stars < 10}
                    onClick={() => onBarterTrade('STARS_TO_CORN')}
                    className={`min-h-[44px] py-2.5 px-3 rounded-xl font-black text-xs flex items-center justify-between border ${
                      state.stars >= 10
                        ? 'bg-slate-900 border-slate-700 hover:border-emerald-400 text-white cursor-pointer'
                        : 'bg-slate-900/50 border-slate-800 text-slate-500 cursor-not-allowed'
                    }`}
                  >
                    <span className="flex items-center gap-1 font-mono-num">
                      <StarIcon className="w-3.5 h-3.5" /> 10 نجوم
                    </span>
                    <span className="flex items-center gap-1 text-emerald-400 font-mono-num">
                      ← +{formatCompactNumber(barterStarsPayout)} <CornIcon className="w-3.5 h-3.5" />
                    </span>
                  </button>
                </div>
              </div>

              <div className="bg-[#181b24] border border-slate-800 rounded-2xl p-4">
                <div className="flex items-center justify-between gap-2 mb-2.5">
                  <h3 className="text-sm font-black text-white">البيع الفوري للخزينة (طعام تنين)</h3>
                  <span className="text-[11px] font-bold text-emerald-400">50% من سعر سوق المزاد</span>
                </div>
                <div className="space-y-2.5">
                  {eligibleDragons.map((d) => {
                    const sellPrice = getDragonSellCornPrice(d, playerTier, auctionMarkets, liveAuctions);
                    const dSize = resolveDragonSize(d);
                    const isHalfAuction = isAllowedAuctionRarity(d.rarity);
                    return (
                      <div
                        key={d.id}
                        className="rounded-xl bg-slate-900/80 border border-slate-800 p-3 flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2.5">
                          <DragonIllustration
                            skin={d.skin}
                            rarity={d.rarity}
                            level={d.level}
                            customLevel={d.customLevel}
                            showEvolutionEffects={true}
                            className="w-12 h-12"
                          />
                          <div>
                            <div className="text-xs font-extrabold text-white flex items-center gap-1">
                              <span>{d.name}</span>
                              {dSize !== 'NORMAL' && (
                                <span className="px-1 py-0.5 rounded bg-amber-400/20 text-amber-300 font-mono-num text-[9px] font-black">
                                  {dSize}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono-num text-amber-300">
                              {RARITY_STYLE[d.rarity].labelAr} · LVL {d.level} · ★{d.customLevel}
                              {isHalfAuction ? ' · نصف سعر المزاد' : ''}
                            </div>
                          </div>
                        </div>
                        {confirmSellId === d.id ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              onClick={() => {
                                soundFX.playClaim();
                                onSellOwnDuck(d.id, sellPrice);
                                setConfirmSellId(null);
                              }}
                              className="min-h-[44px] px-3 py-2 rounded-xl bg-rose-500 text-white font-black text-xs hover:bg-rose-400 cursor-pointer flex items-center gap-1"
                            >
                              <CornIcon className="w-3.5 h-3.5" />
                              <span className="font-mono-num">تأكيد ({formatCompactNumber(sellPrice)})</span>
                            </button>
                            <button
                              onClick={() => {
                                soundFX.playTabSwitch();
                                setConfirmSellId(null);
                              }}
                              className="min-h-[44px] px-2.5 py-2 rounded-xl bg-slate-800 text-slate-300 font-bold text-xs hover:text-white cursor-pointer"
                            >
                              إلغاء
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => {
                              soundFX.playTabSwitch();
                              setConfirmSellId(d.id);
                            }}
                            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-emerald-500 text-slate-950 font-black text-xs hover:bg-emerald-400 cursor-pointer flex items-center gap-1"
                          >
                            <CornIcon className="w-3.5 h-3.5" />
                            <span className="font-mono-num">بيع {formatCompactNumber(sellPrice)}</span>
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3 pb-6">
              {queuedInSelectedMarket.length > 0 && (
                <div className="flex items-center justify-between text-xs text-sky-300 font-bold px-1">
                  <span>في قائمة الانتظار: {queuedInSelectedMarket.length} تنين</span>
                  <span className="text-slate-400 font-mono-num">الأسعار مثبّتة</span>
                </div>
              )}

              {visibleLiveAuctions.length > 0 ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs font-black text-slate-300 px-1">
                    <span>
                      العروض النشطة ({visibleLiveAuctions.length})
                      {rarityTab !== 'ALL' && ` · ${AUCTION_MARKET_SPECS[rarityTab].titleAr}`}
                    </span>
                    {rarityTab !== 'ALL' && (
                      <button
                        type="button"
                        onClick={() => setRarityTab('ALL')}
                        className="text-amber-300 hover:underline cursor-pointer font-bold"
                      >
                        عرض الكل
                      </button>
                    )}
                  </div>
                  {visibleLiveAuctions.map(renderLiveAuctionCard)}
                </div>
              ) : (
                <div className="rounded-3xl bg-[#181b24] border border-slate-800 p-6 text-center space-y-2">
                  <Gavel className="w-8 h-8 text-slate-500 mx-auto" />
                  <div className="text-sm font-black text-white">
                    لا توجد تنانين معروضة حالياً
                  </div>
                  <p className="text-xs text-slate-400">
                    يمكنك عرض تنين من قائمتك، والسوق يحدد السعر والحالة تلقائياً.
                  </p>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};
