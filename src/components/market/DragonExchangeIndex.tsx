import React, { useMemo } from 'react';
import { ArrowDownRight, ArrowUpRight, Flame, Lock, Minus, TrendingUp } from 'lucide-react';
import {
  AuctionMarketKey,
  AuctionMarketMode,
  AuctionMarketSnapshot,
  DragonAuctionRecord,
} from '../../types/game.ts';
import { RARITY_STYLE, formatCompactNumber } from '../../data/gameData.ts';
import { AUCTION_MARKET_MODE_SPECS, AUCTION_MARKET_SPECS } from '../../utils/economyEngine.ts';

export type AuctionMarketFilter = 'ALL' | AuctionMarketKey | 'MY_MARKET';

interface DragonExchangeIndexProps {
  liveAuctions: DragonAuctionRecord[];
  auctionMarkets?: AuctionMarketSnapshot[];
  selectedRarity: AuctionMarketFilter;
  onSelectRarity: (rarity: AuctionMarketFilter) => void;
  onShareMarketTelegram?: () => void;
}

const RARITY_MARKETS: Array<{
  key: AuctionMarketKey;
  shortLabel: string;
  colorClass: string;
}> = [
  { key: 'UNCOMMON', shortLabel: 'نادر', colorClass: RARITY_STYLE.UNCOMMON.color },
  { key: 'RARE', shortLabel: 'ملحمي', colorClass: RARITY_STYLE.RARE.color },
  { key: 'EPIC', shortLabel: 'أسطوري', colorClass: RARITY_STYLE.EPIC.color },
  { key: 'LEGENDARY', shortLabel: 'خرافي', colorClass: RARITY_STYLE.LEGENDARY.color },
];

const MODE_TEXT_STYLE: Record<AuctionMarketMode, string> = {
  NORMAL: 'text-slate-300',
  ACTIVE: 'text-emerald-400',
  MAD: 'text-rose-400',
};

export const DragonExchangeIndex: React.FC<DragonExchangeIndexProps> = ({
  liveAuctions,
  auctionMarkets = [],
  selectedRarity,
  onSelectRarity,
  onShareMarketTelegram,
}) => {
  const analytics = useMemo(() => {
    const activeAuctions = liveAuctions.filter((a) => a.status === 'ACTIVE');
    const queuedAuctions = liveAuctions.filter((a) => a.status === 'QUEUED');
    const soldAuctions = liveAuctions.filter((a) => a.status === 'SOLD');
    const marketSample = [...activeAuctions, ...soldAuctions];

    const getMarketState = (key: AuctionMarketKey): AuctionMarketSnapshot => {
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
        activeAuctionId: activeAuctions.find((a) => (a.marketKey ?? a.rarity) === key)?.id ?? null,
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

    const scopedMarkets =
      selectedRarity !== 'ALL' && selectedRarity !== 'MY_MARKET'
        ? [getMarketState(selectedRarity)]
        : RARITY_MARKETS.map((m) => getMarketState(m.key));

    const scopedSample =
      selectedRarity !== 'ALL' && selectedRarity !== 'MY_MARKET'
        ? marketSample.filter((a) => (a.marketKey ?? a.rarity) === selectedRarity)
        : marketSample;

    let totalMarketRatio = 0;
    let netTradeDeltaPct = 0;
    for (const m of scopedMarkets) {
      totalMarketRatio += m.currentCornPrice / Math.max(1, m.minCorn);
      netTradeDeltaPct += m.lastPriceChangePct || 0;
    }

    const avgRatio = scopedMarkets.length > 0 ? totalMarketRatio / scopedMarkets.length : 1;
    const avgTradeDeltaPct = scopedMarkets.length > 0 ? netTradeDeltaPct / scopedMarkets.length : 0;
    const indexPoints = Number((1000 * avgRatio).toFixed(2));
    const changePct =
      Math.abs(avgTradeDeltaPct) >= 0.05
        ? Number(avgTradeDeltaPct.toFixed(1))
        : Number(((avgRatio - 1) * 100).toFixed(1));
    const trend: 'UP' | 'DOWN' | 'FLAT' =
      changePct > 0.05 ? 'UP' : changePct < -0.05 ? 'DOWN' : 'FLAT';

    const chronological = [...scopedSample].sort(
      (a, b) => (a.createdAtMs ?? a.endsAtMs) - (b.createdAtMs ?? b.endsAtMs)
    );

    const series: Array<{ value: number }> = [];
    if (chronological.length === 0) {
      for (let i = 0; i < 8; i += 1) {
        series.push({ value: i === 7 ? indexPoints : 1000 });
      }
    } else {
      series.push({ value: 1000 });
      let runningRatioSum = 0;
      chronological.forEach((a, idx) => {
        const mKey = (a.marketKey ?? a.rarity) as AuctionMarketKey;
        const spec = AUCTION_MARKET_SPECS[mKey] ?? AUCTION_MARKET_SPECS.UNCOMMON;
        const pointRatio = (a.currentCornPrice / Math.max(1, spec.minCorn)) * 1000;
        runningRatioSum += pointRatio;
        series.push({ value: Number((runningRatioSum / (idx + 1)).toFixed(2)) });
      });
      while (series.length < 6) {
        series.unshift({ value: 1000 });
      }
    }

    const cards = RARITY_MARKETS.map((r) => {
      const m = getMarketState(r.key);
      const mode: AuctionMarketMode = m.marketMode ?? (m.isMadMarket ? 'MAD' : 'NORMAL');
      const modeLabel = m.marketModeLabelAr ?? AUCTION_MARKET_MODE_SPECS[mode].labelAr;
      return {
        ...r,
        mode,
        modeLabel,
        price: m.currentCornPrice,
        stars: m.currentStarsPrice,
        queueLength: m.queueLength,
        pricesFrozen: m.pricesFrozen || m.queueLength > 0,
      };
    });

    return {
      indexPoints,
      changePct,
      trend,
      activeCount: activeAuctions.length,
      queuedCount: queuedAuctions.length,
      series,
      cards,
    };
  }, [liveAuctions, auctionMarkets, selectedRarity]);

  const svgW = 560;
  const svgH = 72;
  const padX = 4;
  const padY = 8;
  const values = analytics.series.map((p) => p.value);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(20, maxVal - minVal);
  const yMin = minVal - span * 0.15;
  const yMax = maxVal + span * 0.15;
  const plotH = svgH - padY * 2;

  const coords = analytics.series.map((pt, i) => {
    const x =
      analytics.series.length > 1
        ? padX + (i / (analytics.series.length - 1)) * (svgW - padX * 2)
        : svgW / 2;
    const y = padY + (1 - (pt.value - yMin) / Math.max(1, yMax - yMin)) * plotH;
    return { x, y };
  });

  const linePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaPath =
    coords.length > 0
      ? `M ${coords[0].x.toFixed(1)},${(padY + plotH).toFixed(1)} L ${coords
          .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
          .join(' L ')} L ${coords[coords.length - 1].x.toFixed(1)},${(padY + plotH).toFixed(1)} Z`
      : '';

  const strokeColor =
    analytics.trend === 'UP' ? '#34d399' : analytics.trend === 'DOWN' ? '#fb7185' : '#fbbf24';

  return (
    <section
      aria-label="حركة سوق التنانين"
      className="rounded-3xl bg-[#121621] border border-slate-800/90 p-4 space-y-3.5 mb-3"
    >
      {/* Top Bar: Title + Scope Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <TrendingUp className="w-3.5 h-3.5 text-amber-400" />
            <span className="font-black text-white text-sm">حركة سوق التنانين</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-num">
              {analytics.activeCount} نشط · {analytics.queuedCount} بالانتظار
            </span>
          </div>
          <div className="flex items-baseline gap-2.5 mt-1">
            <span className="font-mono-num text-xl font-black text-white">
              {analytics.indexPoints.toLocaleString('en-US', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              })}
            </span>
            <span
              className={`font-mono-num text-xs font-black inline-flex items-center gap-0.5 ${
                analytics.trend === 'UP'
                  ? 'text-emerald-400'
                  : analytics.trend === 'DOWN'
                    ? 'text-rose-400'
                    : 'text-amber-300'
              }`}
            >
              {analytics.trend === 'UP' ? (
                <ArrowUpRight className="w-3.5 h-3.5" />
              ) : analytics.trend === 'DOWN' ? (
                <ArrowDownRight className="w-3.5 h-3.5" />
              ) : (
                <Minus className="w-3 h-3" />
              )}
              {analytics.trend === 'UP'
                ? `+${analytics.changePct.toFixed(1)}%`
                : analytics.trend === 'DOWN'
                  ? `${analytics.changePct.toFixed(1)}%`
                  : 'مستقر'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {onShareMarketTelegram && (
            <button
              type="button"
              onClick={onShareMarketTelegram}
              className="min-h-[34px] px-2.5 py-1 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors"
              title="مشاركة السوق"
            >
              <span>📤 مشاركة السوق</span>
            </button>
          )}
          <div className="flex items-center gap-1 p-1 bg-slate-900/90 border border-slate-800 rounded-xl">
            <button
              type="button"
              onClick={() => onSelectRarity('ALL')}
              className={`min-h-[34px] px-3 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                selectedRarity === 'ALL'
                  ? 'bg-slate-800 text-amber-300'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              كل الأسواق
            </button>
            <button
              type="button"
              onClick={() => onSelectRarity('MY_MARKET')}
              className={`min-h-[34px] px-3 py-1 rounded-lg text-[11px] font-bold transition-colors cursor-pointer whitespace-nowrap ${
                selectedRarity === 'MY_MARKET'
                  ? 'bg-slate-800 text-amber-300'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              صفقاتي
            </button>
          </div>
        </div>
      </div>

      {/* Minimal Trend Sparkline */}
      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        className="w-full h-16 overflow-visible"
        role="img"
        aria-label="حركة أسعار المزاد"
      >
        <defs>
          <linearGradient id="drxSparkGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={strokeColor} stopOpacity="0.24" />
            <stop offset="100%" stopColor={strokeColor} stopOpacity="0.0" />
          </linearGradient>
        </defs>
        {areaPath && <path d={areaPath} fill="url(#drxSparkGrad)" />}
        {linePoints && (
          <polyline
            fill="none"
            stroke={strokeColor}
            strokeWidth="2.25"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={linePoints}
          />
        )}
      </svg>

      {/* 4 Rarity Markets — Each Automatically Shifts Between Normal / Active / Mad */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-800/80">
        {analytics.cards.map((c) => {
          const active = selectedRarity === c.key;
          return (
            <button
              key={c.key}
              type="button"
              onClick={() => onSelectRarity(active ? 'ALL' : c.key)}
              className={`min-h-[68px] px-3 py-2 rounded-xl border text-right transition-colors cursor-pointer flex flex-col justify-between ${
                active
                  ? 'bg-slate-800 border-amber-400/70'
                  : 'bg-slate-900/55 border-slate-800/80 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between gap-1 w-full">
                <span className={`text-xs font-black ${c.colorClass}`}>{c.shortLabel}</span>
                <span
                  className={`text-[10.5px] font-bold inline-flex items-center gap-0.5 ${MODE_TEXT_STYLE[c.mode]}`}
                >
                  {c.mode === 'MAD' && <Flame className="w-3 h-3 shrink-0" />}
                  <span>{c.modeLabel}</span>
                </span>
              </div>

              <div className="flex items-baseline justify-between gap-1 w-full mt-1 font-mono-num">
                <span className="text-xs font-black text-white">{formatCompactNumber(c.price)}</span>
                <span className="text-[10.5px] font-bold text-indigo-300">
                  {formatCompactNumber(c.stars)} ★
                </span>
              </div>

              <div className="flex items-center justify-between w-full mt-0.5 text-[10px] font-mono-num">
                <span className={c.pricesFrozen ? 'text-sky-300 inline-flex items-center gap-0.5' : 'text-slate-400'}>
                  {c.pricesFrozen ? (
                    <>
                      <Lock className="w-2.5 h-2.5" /> بالطابور ({c.queueLength})
                    </>
                  ) : (
                    'جاهز للعرض'
                  )}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
