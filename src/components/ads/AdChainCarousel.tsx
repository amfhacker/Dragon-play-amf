import React from 'react';
import { Check, Gift, Lock, Play, Zap } from 'lucide-react';
import {
  AD_CHAIN_REWARD_SCHEDULE,
  AD_CHAIN_TOTAL_STEPS,
  AdChainSlot,
  AdChainSnapshot,
} from '../../services/adsgramService.ts';
import { CornIcon } from '../art/DuckArt.tsx';

interface AdChainCarouselProps {
  adChain: AdChainSnapshot | null;
  loading?: boolean;
  busyIndex?: number | null;
  hasDragonLoverPass?: boolean;
  onWatchSlot: (adIndex: number) => void;
  onClaimSlot: (adIndex: number) => void;
  onRetryLoad?: () => void;
}

function EggRewardIcon({ className = 'w-6 h-6' }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="adChainEggGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#fde68a" />
          <stop offset="55%" stopColor="#f59e0b" />
          <stop offset="100%" stopColor="#b45309" />
        </linearGradient>
      </defs>
      <path
        d="M16 3C10.5 3 6.5 11.2 6.5 18.8C6.5 24.8 10.6 29 16 29C21.4 29 25.5 24.8 25.5 18.8C25.5 11.2 21.5 3 16 3Z"
        fill="url(#adChainEggGrad)"
        stroke="#fef3c7"
        strokeWidth="1.3"
      />
      <ellipse cx="12.5" cy="12" rx="2.1" ry="4" transform="rotate(-14 12.5 12)" fill="#fffbeb" fillOpacity="0.55" />
    </svg>
  );
}

export const AdChainCarousel: React.FC<AdChainCarouselProps> = ({
  adChain,
  loading = false,
  busyIndex = null,
  hasDragonLoverPass = false,
  onWatchSlot,
  onClaimSlot,
  onRetryLoad,
}) => {
  const slots: AdChainSlot[] = adChain?.slots ?? AD_CHAIN_REWARD_SCHEDULE.map((reward) => ({
    adIndex: reward.adIndex,
    status: reward.adIndex === 1 ? 'OPEN' : 'LOCKED',
    distributionDate: '',
    watchedAt: null,
    claimedAt: null,
    reward,
  }));

  const claimedCount = adChain?.claimedCount ?? 0;

  return (
    <section
      aria-label="شاهد الإعلانات واكسب المال"
      className="bg-[#181b24] border border-slate-800 rounded-2xl p-4 space-y-3"
    >
      {/* العنوان والوصف كما هو مطلوب تماماً */}
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <h3 className="text-base font-black text-white leading-snug">
            شاهد الإعلانات واكسب المال
          </h3>
          <p className="text-xs text-slate-300 leading-relaxed">
            شاهد الإعلانات التي يقدمها شركاؤنا واكسب ما يصل إلى 6610 يومياً. لا حاجة لانتظار الإعلانات لمالكي تذكرة محب التنين
          </p>
        </div>

        <div className="shrink-0 text-left font-mono tabular-nums text-xs font-bold text-amber-300 whitespace-nowrap pt-0.5">
          {claimedCount} / {AD_CHAIN_TOTAL_STEPS}
          {hasDragonLoverPass && (
            <span className="block text-[10px] font-semibold text-emerald-400">
              تذكرة محب التنين
            </span>
          )}
        </div>
      </div>

      {/* شريط التقدم التسلسلي */}
      <div className="h-1.5 w-full rounded-full bg-slate-900 overflow-hidden">
        <div
          className="h-full bg-amber-400 transition-transform duration-200 origin-right"
          style={{ width: `${Math.round((claimedCount / AD_CHAIN_TOTAL_STEPS) * 100)}%` }}
        />
      </div>

      {loading && !adChain ? (
        <div className="flex gap-2.5 overflow-x-auto pb-2" aria-busy="true">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="min-w-[116px] h-[142px] shrink-0 rounded-xl bg-slate-900/80 border border-slate-800 animate-pulse"
            />
          ))}
        </div>
      ) : !adChain && onRetryLoad ? (
        <div className="flex items-center justify-between gap-3 rounded-xl bg-slate-900/70 border border-slate-800 p-3">
          <span className="text-xs text-slate-300">تعذر مزامنة سلسلة الإعلانات الحالية.</span>
          <button
            type="button"
            onClick={onRetryLoad}
            className="min-h-[40px] px-4 py-1.5 rounded-lg bg-white text-slate-950 text-xs font-black whitespace-nowrap shrink-0 cursor-pointer"
          >
            إعادة المحاولة
          </button>
        </div>
      ) : (
        /* العرض الأفقي للبطاقات العشرين بجانب بعضها قابلة للتمرير */
        <div className="flex items-stretch gap-2.5 overflow-x-auto pb-2 snap-x">
          {slots.map((slot) => {
            const isOpen = slot.status === 'OPEN';
            const isWatched = slot.status === 'WATCHED';
            const isClaimed = slot.status === 'CLAIMED';
            const isLocked = slot.status === 'LOCKED';
            const isBusy = busyIndex === slot.adIndex;
            const isGrandPrize = slot.adIndex === AD_CHAIN_TOTAL_STEPS;
            const hasFood = slot.reward.food > 0;
            const hasEggs = slot.reward.eggs > 0;

            return (
              <div
                key={slot.adIndex}
                className={`min-w-[122px] max-w-[128px] shrink-0 snap-start rounded-xl border p-2.5 flex flex-col justify-between gap-2.5 transition-colors ${
                  isClaimed
                    ? 'bg-slate-900/90 border-amber-400/40'
                    : isWatched
                      ? 'bg-[#202533] border-amber-400'
                      : isOpen
                        ? 'bg-[#212636] border-slate-600'
                        : 'bg-slate-900/60 border-slate-800/90 opacity-75'
                }`}
              >
                {/* رأس البطاقة: رقم الإعلان + أيقونة المكافأة والرقم فوق البطاقة */}
                <div className="flex flex-col items-center text-center gap-1.5">
                  <div className="w-full flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                    <span>#{slot.adIndex}</span>
                    {isGrandPrize && (
                      <span className="text-amber-300 font-bold flex items-center gap-0.5">
                        <Zap className="w-3 h-3" />
                        كبرى
                      </span>
                    )}
                  </div>

                  {/* أيقونة المكافأة والرقم */}
                  <div className="flex items-center justify-center gap-1.5 min-h-[34px]">
                    {hasFood && (
                      <div className="flex items-center gap-1">
                        <CornIcon className="w-6 h-6 shrink-0" />
                        <span className="font-mono tabular-nums text-sm font-black text-white">
                          {slot.reward.food}
                        </span>
                      </div>
                    )}
                    {hasEggs && (
                      <div className="flex items-center gap-1">
                        <EggRewardIcon className="w-6 h-6 shrink-0" />
                        <span className="font-mono tabular-nums text-sm font-black text-amber-300">
                          {slot.reward.eggs}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="text-[11px] font-bold text-slate-300 leading-tight min-h-[28px] flex items-center justify-center">
                    {isGrandPrize ? '1500 طعام + 3 بيض + مسرّع تزاوج' : slot.reward.labelAr}
                  </div>
                </div>

                {/* زر الحالة: مفتوحة (زر أبيض مشاهدة) / تمت المشاهدة (استلام) / مقفلة (قفل رمادي) / مستلمة (علامة صح صفراء) */}
                {isClaimed ? (
                  <div
                    className="w-full min-h-[42px] rounded-lg bg-slate-800/80 border border-amber-400/30 flex items-center justify-center gap-1.5 text-amber-400 font-black text-xs"
                    aria-label={`الإعلان ${slot.adIndex} مستلم`}
                  >
                    <Check className="w-4 h-4 stroke-[3] text-amber-400" />
                    <span>✅ مستلم</span>
                  </div>
                ) : isWatched ? (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onClaimSlot(slot.adIndex)}
                    className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer disabled:opacity-60"
                  >
                    <Gift className="w-3.5 h-3.5 shrink-0" />
                    <span>{isBusy ? 'جاري الاستلام...' : 'استلام'}</span>
                  </button>
                ) : isOpen ? (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => onWatchSlot(slot.adIndex)}
                    className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-white hover:bg-slate-100 text-slate-950 font-black text-xs flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60 shadow-sm"
                  >
                    <Play className="w-3.5 h-3.5 fill-slate-950 shrink-0" />
                    <span>{isBusy ? 'جاري العرض...' : 'مشاهدة'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onWatchSlot(slot.adIndex)}
                    aria-label={`الإعلان ${slot.adIndex} مقفل`}
                    className="w-full min-h-[42px] px-3 py-2 rounded-lg bg-slate-800/90 border border-slate-700 text-slate-400 font-bold text-xs flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer hover:bg-slate-800"
                  >
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    <span>مقفل</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
