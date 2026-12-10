import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Gavel,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import { AuctionSettlementPrompt, AuctionVisualAlert } from '../../types/game.ts';
import { RARITY_STYLE, formatCompactNumber } from '../../data/gameData.ts';
import { resolveDragonSize } from '../../utils/economyEngine.ts';
import { CornIcon, DragonIllustration, StarIcon } from '../art/DuckArt.tsx';

interface AuctionAlertOverlayProps {
  visualAlert: AuctionVisualAlert | null;
  settlementPrompt: AuctionSettlementPrompt | null;
  onDismissAlert: () => void;
  onGoToAuctionMarket: () => void;
  onApprovePrompt: (prompt: AuctionSettlementPrompt) => Promise<void>;
  onDismissPrompt: (promptId: string) => void;
}

export const AuctionAlertOverlay: React.FC<AuctionAlertOverlayProps> = ({
  visualAlert,
  settlementPrompt,
  onDismissAlert,
  onGoToAuctionMarket,
  onApprovePrompt,
  onDismissPrompt,
}) => {
  const [busy, setBusy] = useState(false);

  const isOutbid = visualAlert?.kind === 'OUTBID';
  const isCelebration = visualAlert?.kind === 'WON' || visualAlert?.kind === 'SOLD';
  const isExpired = visualAlert?.kind === 'EXPIRED_RETURN';

  const handleApprove = async () => {
    if (!settlementPrompt || busy) return;
    setBusy(true);
    try {
      await onApprovePrompt(settlementPrompt);
    } finally {
      setBusy(false);
    }
  };

  const renderPromptModal = () => {
    if (!settlementPrompt) return null;
    const { auction, kind, netCorn, netStars, taxBurned } = settlementPrompt;
    const rarityMeta = RARITY_STYLE[auction.rarity];
    const dSize = resolveDragonSize(auction.dragon);

    const isBuyerWin = kind === 'BUYER_RECEIVE_DRAGON';
    const isSellerProceeds = kind === 'SELLER_RECEIVE_PROCEEDS';
    const isSellerReclaim = kind === 'SELLER_RECLAIM_EXPIRED';

    const paidStars = Number(auction.highestBidPaidStars ?? 0);
    const paidCorn = Number(auction.highestBidPaidCorn ?? 0) || auction.currentCornPrice;

    return (
      <div
        className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget && !busy) {
            onDismissPrompt(settlementPrompt.id);
          }
        }}
      >
        <div
          className={`w-full max-w-md bg-[#151823] rounded-3xl overflow-hidden shadow-2xl border animate-auction-modal-pop ${
            isBuyerWin || isSellerProceeds
              ? 'border-amber-400/70 animate-auction-celebrate'
              : 'border-sky-400/50'
          }`}
        >
          {/* Header Banner */}
          <div
            className={`relative p-4 sm:p-5 text-center border-b border-slate-800 ${
              isBuyerWin
                ? 'bg-gradient-to-b from-emerald-900/55 via-amber-900/20 to-[#151823]'
                : isSellerProceeds
                  ? 'bg-gradient-to-b from-amber-900/55 to-[#151823]'
                  : 'bg-gradient-to-b from-slate-800/80 to-[#151823]'
            }`}
          >
            <button
              type="button"
              disabled={busy}
              onClick={() => onDismissPrompt(settlementPrompt.id)}
              aria-label="إغلاق"
              className="absolute top-3 left-3 w-8 h-8 rounded-full bg-slate-900/80 border border-slate-700/70 flex items-center justify-center text-slate-300 hover:text-white cursor-pointer disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-slate-900/80 border border-amber-400/40 mb-2">
              {isBuyerWin && <Trophy className="w-6 h-6 text-emerald-400" />}
              {isSellerProceeds && <Sparkles className="w-6 h-6 text-amber-300" />}
              {isSellerReclaim && <Clock className="w-6 h-6 text-sky-300" />}
            </div>

            <h3 className="font-display text-lg sm:text-xl font-black text-white">
              {isBuyerWin && 'مبروك! فزت بالتنين في المزاد'}
              {isSellerProceeds && 'تم بيع تنينك بنجاح!'}
              {isSellerReclaim && 'انتهى المزاد بدون مزايدات'}
            </h3>
            <p className="text-xs text-slate-300 mt-1">
              {isBuyerWin && 'وافق الآن لإضافة التنين مباشرة إلى حسابك وظهوره في قائمة التنانين.'}
              {isSellerProceeds && 'وافق الآن لإضافة صافي أرباح المزاد مباشرة إلى رصيد حسابك.'}
              {isSellerReclaim && 'لم يصل أي عرض خلال مدة المزاد (5 دقائق)، وافق لإعادة التنين إلى حسابك.'}
            </p>
          </div>

          {/* Body Content */}
          <div className="p-4 sm:p-5 space-y-4">
            {/* Dragon Showcase */}
            <div className="bg-[#1b1f2e] border border-slate-700/70 rounded-2xl p-3 flex items-center gap-3">
              <div className="w-20 h-20 rounded-2xl bg-slate-900/80 border border-slate-700/60 flex items-center justify-center shrink-0">
                <DragonIllustration
                  skin={auction.dragon.skin}
                  rarity={auction.rarity}
                  level={auction.dragon.level}
                  customLevel={auction.dragon.customLevel ?? 0}
                  showEvolutionEffects={true}
                  className="w-16 h-16 object-contain"
                />
              </div>

              <div className="flex-1 min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-black text-base text-white truncate">
                    {auction.dragon.name}
                  </span>
                  <span
                    className={`text-[10px] font-black px-2 py-0.5 rounded-md border ${rarityMeta.border} ${rarityMeta.bg} ${rarityMeta.color}`}
                  >
                    {rarityMeta.labelAr}
                  </span>
                </div>

                <div className="text-xs text-slate-300 font-mono-num flex items-center gap-2 flex-wrap">
                  <span>المستوى {auction.dragon.level}</span>
                  {dSize !== 'NORMAL' && <span className="text-amber-300 font-bold">· {dSize}</span>}
                  {typeof auction.dragon.powerRating === 'number' && (
                    <span>· القوة {formatCompactNumber(auction.dragon.powerRating)}</span>
                  )}
                </div>

                {isBuyerWin && (
                  <div className="text-[11px] text-emerald-300 font-bold">
                    البائع: {auction.sellerName}
                  </div>
                )}
                {isSellerProceeds && (
                  <div className="text-[11px] text-amber-300 font-bold">
                    المشتري الفائز: {auction.highestBidderName || 'مزايد'}
                  </div>
                )}
              </div>
            </div>

            {/* Financial / Action Details */}
            {isBuyerWin && (
              <div className="bg-emerald-950/35 border border-emerald-500/35 rounded-2xl p-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-[11px] text-emerald-200/80 font-bold">السعر النهائي المدفوع</div>
                  <div className="text-xs text-slate-300 mt-0.5">سيظهر التنين في تبويب التنانين فور الموافقة</div>
                </div>
                <div className="flex items-center gap-1.5 font-mono-num text-lg font-black text-white shrink-0">
                  {paidStars > 0 ? (
                    <>
                      <span>{paidStars.toLocaleString()}</span>
                      <StarIcon className="w-5 h-5 text-yellow-300" />
                    </>
                  ) : (
                    <>
                      <span>{formatCompactNumber(paidCorn)}</span>
                      <CornIcon className="w-5 h-5 text-amber-400" />
                    </>
                  )}
                </div>
              </div>
            )}

            {isSellerProceeds && (
              <div className="bg-amber-950/30 border border-amber-500/35 rounded-2xl p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs text-slate-300">
                  <span>عمولة السوق (20%)</span>
                  <span className="font-mono-num font-bold text-rose-300">
                    -{taxBurned.toLocaleString()} {netStars > 0 ? '★' : '⚡'}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-amber-500/20">
                  <span className="text-sm font-black text-amber-200">صافي الربح المستحق</span>
                  <div className="flex items-center gap-1.5 font-mono-num text-xl font-black text-white">
                    {netStars > 0 ? (
                      <>
                        <span>+{netStars.toLocaleString()}</span>
                        <StarIcon className="w-5 h-5 text-yellow-300" />
                      </>
                    ) : (
                      <>
                        <span>+{formatCompactNumber(netCorn)}</span>
                        <CornIcon className="w-5 h-5 text-amber-400" />
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={handleApprove}
                className={`flex-1 min-h-[48px] px-4 py-2.5 rounded-2xl font-black text-sm flex items-center justify-center gap-2 transition-all cursor-pointer disabled:opacity-60 ${
                  isBuyerWin
                    ? 'bg-gradient-to-r from-emerald-400 to-green-500 text-slate-950 hover:brightness-105'
                    : isSellerProceeds
                      ? 'bg-gradient-to-r from-amber-400 to-yellow-500 text-slate-950 hover:brightness-105'
                      : 'bg-gradient-to-r from-sky-400 to-indigo-500 text-slate-950 hover:brightness-105'
                }`}
              >
                <CheckCircle2 className="w-5 h-5" />
                <span>
                  {busy
                    ? 'جاري الإضافة لحسابك...'
                    : isBuyerWin
                      ? 'موافقة واستلام التنين'
                      : isSellerProceeds
                        ? 'موافقة واستلام السعر'
                        : 'موافقة واسترجاع التنين'}
                </span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={() => onDismissPrompt(settlementPrompt.id)}
                className="min-h-[44px] px-4 py-2.5 rounded-2xl bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-slate-300 font-bold text-xs cursor-pointer disabled:opacity-50"
              >
                لاحقاً
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Screen-Edge Visual Effect Overlay */}
      {visualAlert && (
        <div
          aria-hidden="true"
          className={`pointer-events-none fixed inset-0 z-40 transition-opacity ${
            isOutbid
              ? 'border-[3px] border-rose-500/80 animate-auction-outbid'
              : isCelebration
                ? 'border-[3px] border-amber-400/80 animate-auction-celebrate'
                : isExpired
                  ? 'border-2 border-sky-400/60'
                  : 'border-2 border-slate-400/40'
          }`}
        />
      )}

      {/* Visual Alert Floating Notification */}
      {visualAlert && !settlementPrompt && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-[45] w-[94vw] max-w-md animate-auction-modal-pop">
          <div
            className={`rounded-2xl p-3 sm:p-3.5 shadow-2xl border backdrop-blur-md flex items-center gap-3 ${
              isOutbid
                ? 'bg-gradient-to-r from-rose-950/95 via-[#1d1422]/95 to-amber-950/95 border-rose-400/75'
                : isCelebration
                  ? 'bg-gradient-to-r from-emerald-950/95 via-[#181d29]/95 to-amber-950/95 border-amber-400/75'
                  : 'bg-[#151925]/95 border-slate-600/80'
            }`}
          >
            <div
              className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 border ${
                isOutbid
                  ? 'bg-rose-500/20 border-rose-400/50 text-rose-300'
                  : isCelebration
                    ? 'bg-amber-400/20 border-amber-400/50 text-amber-300'
                    : 'bg-slate-800 border-slate-700 text-sky-300'
              }`}
            >
              {isOutbid ? (
                <AlertTriangle className="w-5 h-5" />
              ) : isCelebration ? (
                <Trophy className="w-5 h-5" />
              ) : (
                <Gavel className="w-5 h-5" />
              )}
            </div>

            <div className="flex-1 min-w-0">
              <div className="text-xs sm:text-sm font-black text-white truncate">
                {visualAlert.message}
              </div>
              {visualAlert.subMessage && (
                <div className="text-[11px] text-slate-200/90 mt-0.5 line-clamp-2">
                  {visualAlert.subMessage}
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  onDismissAlert();
                  onGoToAuctionMarket();
                }}
                className="px-2.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-[11px] flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <span>للمزاد</span>
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onDismissAlert}
                aria-label="إغلاق التنبيه"
                className="w-7 h-7 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-300 flex items-center justify-center cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Settlement Approval Popup Modal */}
      {renderPromptModal()}
    </>
  );
};
