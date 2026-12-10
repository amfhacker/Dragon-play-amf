import React, { useEffect, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { DuckSkinId, EggItemType, Rarity } from '../../types/game.ts';
import { RARITY_STYLE } from '../../data/gameData.ts';
import { CornIcon, DragonIllustration, ItemIcon, StarIcon } from '../art/DuckArt.tsx';
import { soundFX } from '../../utils/sound.ts';

export interface LuckyEggHatchOutcome {
  eggId: string;
  parentName: string;
  parentRarity: Rarity;
  prizeKind: 'FOOD' | 'DRAGON' | 'STARS';
  prizeTitle: string;
  cornDelta: number;
  starsDelta: number;
  hatchedRarity?: Rarity;
  hatchedSkin?: DuckSkinId;
  hatchedDragonName?: string;
}

interface LuckyEggHatchOverlayProps {
  outcome: LuckyEggHatchOutcome | null;
  onClose: () => void;
}

const EGG_BY_RARITY: Record<Rarity, EggItemType> = {
  COMMON: 'egg_3',
  UNCOMMON: 'egg_5',
  RARE: 'egg_7',
  EPIC: 'egg_9',
  LEGENDARY: 'egg_10',
};

const SPARK_COUNT = 12;

export const LuckyEggHatchOverlay: React.FC<LuckyEggHatchOverlayProps> = ({ outcome, onClose }) => {
  const [phase, setPhase] = useState<'CRACKING' | 'REVEALED'>('CRACKING');

  useEffect(() => {
    if (!outcome) return;
    setPhase('CRACKING');
    const timer = setTimeout(() => {
      setPhase('REVEALED');
      if (outcome.prizeKind === 'DRAGON' || outcome.starsDelta >= 1000) {
        soundFX.playLevelUp();
      } else {
        soundFX.playChestOpen();
      }
    }, 760);
    return () => clearTimeout(timer);
  }, [outcome]);

  if (!outcome) return null;

  const eggItem = EGG_BY_RARITY[outcome.parentRarity] ?? 'egg_10';
  const parentRarityMeta = RARITY_STYLE[outcome.parentRarity] ?? RARITY_STYLE.COMMON;
  const rewardRarityMeta = outcome.hatchedRarity
    ? RARITY_STYLE[outcome.hatchedRarity]
    : parentRarityMeta;

  const handleBackdropOrSkip = () => {
    if (phase === 'CRACKING') {
      setPhase('REVEALED');
      return;
    }
    onClose();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="فقس بيضة الحظ"
      onClick={handleBackdropOrSkip}
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => {
          e.stopPropagation();
          if (phase === 'CRACKING') setPhase('REVEALED');
        }}
        className="relative w-full max-w-sm rounded-3xl realistic-card border border-amber-400/55 p-6 text-center overflow-hidden"
      >
        {/* Top Close */}
        <button
          type="button"
          aria-label="إغلاق"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          className="absolute top-3 left-3 z-20 w-9 h-9 rounded-xl bg-slate-900/80 border border-slate-700/70 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>

        {/* PHASE 1: EGG CRACKING ANTICIPATION */}
        {phase === 'CRACKING' ? (
          <div className="py-6 flex flex-col items-center space-y-4">
            <div className="px-3 py-1 rounded-xl bg-amber-400/15 border border-amber-400/40 text-[11px] font-black text-amber-300">
              تفقيس بيضة الحظ · {outcome.parentName}
            </div>

            <div className="relative w-40 h-40 flex items-center justify-center">
              <div
                aria-hidden="true"
                className="absolute inset-2 rounded-2xl bg-gradient-to-b from-amber-400/35 via-rose-500/20 to-transparent blur-xl animate-pulse"
              />
              <div className="relative z-10 animate-egg-hatch-shake">
                <ItemIcon item={eggItem} className="w-32 h-32 drop-shadow-[0_12px_28px_rgba(250,204,21,0.5)]" />
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-base font-black text-white">جاري فقس البيضة...</div>
              <div className="text-[11px] text-slate-400">انقر للتخطي وكشف المكافأة فوراً</div>
            </div>
          </div>
        ) : (
          /* PHASE 2: DYNAMIC PARTICLE BURST & REWARD REVEAL */
          <div className="relative py-3 flex flex-col items-center space-y-4">
            {/* Radial Flash + 12 Custom Burst Particles */}
            <div className="pointer-events-none absolute top-28 left-1/2 -translate-x-1/2 -translate-y-1/2 w-56 h-56">
              <div
                aria-hidden="true"
                className="absolute inset-6 rounded-2xl bg-gradient-to-tr from-amber-400/55 via-emerald-400/35 to-sky-400/45 blur-md animate-hatch-flash"
              />
              {Array.from({ length: SPARK_COUNT }, (_, idx) => {
                const colors = [
                  'bg-amber-300',
                  'bg-emerald-400',
                  'bg-sky-300',
                  'bg-rose-400',
                ];
                const colorClass = colors[idx % colors.length];
                return (
                  <span
                    key={idx}
                    aria-hidden="true"
                    className={`absolute top-1/2 left-1/2 w-2.5 h-2.5 rounded-sm rotate-45 shadow ${colorClass} hatch-spark-${idx}`}
                  />
                );
              })}
            </div>

            <div className="relative z-10 flex items-center gap-1.5 px-3 py-1 rounded-xl bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 text-[11px] font-black">
              <Sparkles className="w-3.5 h-3.5" />
              <span>تم الفقس بنجاح!</span>
            </div>

            {/* Dynamic Reward Visual by Prize Kind */}
            <div className="relative z-10 animate-hatch-reward-reveal flex flex-col items-center space-y-3 w-full">
              {outcome.prizeKind === 'FOOD' && (
                <>
                  <div className="relative w-36 h-36 flex items-center justify-center">
                    <div
                      aria-hidden="true"
                      className="absolute inset-2 rounded-2xl bg-gradient-to-b from-amber-400/30 to-emerald-500/15 blur-xl"
                    />
                    <CornIcon className="relative z-10 w-24 h-24 drop-shadow-[0_10px_24px_rgba(250,204,21,0.5)]" />
                  </div>
                  <div className="space-y-1">
                    <div className="inline-block px-2.5 py-0.5 rounded-lg bg-amber-400/20 border border-amber-400/45 text-[11px] font-black text-amber-300">
                      طعام تنين مباشر 🍖
                    </div>
                    <div className="font-mono-num text-3xl font-black text-white">
                      +{outcome.cornDelta.toLocaleString()} ⚡
                    </div>
                  </div>
                </>
              )}

              {outcome.prizeKind === 'DRAGON' && (
                <>
                  <div className="relative w-40 h-40 flex items-center justify-center">
                    <div
                      aria-hidden="true"
                      className={`absolute inset-1 rounded-2xl bg-gradient-to-b ${rewardRarityMeta.glow} blur-xl`}
                    />
                    <DragonIllustration
                      skin={outcome.hatchedSkin ?? 'classic'}
                      rarity={outcome.hatchedRarity ?? outcome.parentRarity}
                      level={1}
                      customLevel={0}
                      showEvolutionEffects={true}
                      mood="fever"
                      className="relative z-10 w-36 h-36"
                    />
                  </div>
                  <div className="space-y-1">
                    <div
                      className={`inline-block px-2.5 py-0.5 rounded-lg border text-[11px] font-black ${rewardRarityMeta.bg} ${rewardRarityMeta.border} ${rewardRarityMeta.color}`}
                    >
                      تنين جديد · المستوى 1 · {rewardRarityMeta.labelAr}
                    </div>
                    <div className="text-lg font-black text-white">
                      {outcome.hatchedDragonName ?? 'تنين الحظ'}
                    </div>
                    <div className="text-[11px] text-emerald-300 font-bold">
                      تمت إضافته إلى مجموعتك فوراً!
                    </div>
                  </div>
                </>
              )}

              {outcome.prizeKind === 'STARS' && (
                <>
                  <div className="relative w-36 h-36 flex items-center justify-center">
                    <div
                      aria-hidden="true"
                      className="absolute inset-2 rounded-2xl bg-gradient-to-b from-amber-300/35 to-yellow-500/15 blur-xl"
                    />
                    <StarIcon className="relative z-10 w-24 h-24 drop-shadow-[0_10px_24px_rgba(250,204,21,0.55)]" />
                  </div>
                  <div className="space-y-1">
                    <div className="inline-block px-2.5 py-0.5 rounded-lg bg-amber-400/20 border border-amber-400/50 text-[11px] font-black text-amber-200">
                      مكافأة نجوم التخصيص ⭐
                    </div>
                    <div className="font-mono-num text-3xl font-black text-amber-300">
                      +{outcome.starsDelta.toLocaleString()} ★
                    </div>
                  </div>
                </>
              )}

              <div className="text-[11px] text-slate-400">
                من بيضة حظ: {outcome.parentName} ({parentRarityMeta.labelAr})
              </div>
            </div>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
              className="relative z-10 w-full min-h-[46px] py-2.5 px-5 rounded-xl bg-gradient-to-b from-[#facc15] to-[#eab308] text-slate-950 font-black text-sm hover:brightness-105 cursor-pointer shadow-lg"
            >
              استلام وإغلاق ✨
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
