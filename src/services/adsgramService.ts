import {
  AD_CHAIN_LOCKED_MESSAGE_AR,
  AD_CHAIN_REWARD_SCHEDULE,
  AD_CHAIN_SOURCE,
  AD_CHAIN_TOTAL_STEPS,
  AdChainRewardSpec,
  AdChainSpeedupTier,
  AdChainStatus,
  calculateAdChainTotals,
  getAdChainRewardSpec,
} from '../data/adChainRewards.ts';
import { getOrBootstrapLegacyTelegramSession } from './legacyTelegramSession.ts';

export type { AdChainRewardSpec, AdChainSpeedupTier, AdChainStatus };
export {
  AD_CHAIN_LOCKED_MESSAGE_AR,
  AD_CHAIN_REWARD_SCHEDULE,
  AD_CHAIN_SOURCE,
  AD_CHAIN_TOTAL_STEPS,
  calculateAdChainTotals,
  getAdChainRewardSpec,
};

export interface AdChainSlot {
  adIndex: number;
  status: AdChainStatus;
  distributionDate: string;
  watchedAt: number | null;
  claimedAt: number | null;
  reward: AdChainRewardSpec;
}

export interface AdChainSnapshot {
  playerActorKey: string;
  distributionDate: string;
  slots: AdChainSlot[];
  claimedCount: number;
  openAdIndex: number | null;
  watchedPendingAdIndex: number | null;
  totalFoodClaimed: number;
  totalEggsClaimed: number;
}

export interface AdsgramShowResult {
  done: boolean;
  description?: string;
  state?: 'load' | 'render' | 'playing' | 'destroy';
  error?: boolean;
}

export interface AdsgramAdController {
  show: () => Promise<AdsgramShowResult>;
  addEventListener?: (event: 'onReward' | 'onError' | 'onSkip' | 'onBannerNotFound', cb: () => void) => void;
  removeEventListener?: (event: 'onReward' | 'onError' | 'onSkip' | 'onBannerNotFound', cb: () => void) => void;
}

declare global {
  interface Window {
    Adsgram?: {
      init: (config: { blockId: string; debug?: boolean }) => AdsgramAdController;
    };
  }
}

export interface WatchSequentialAdResult {
  ok: boolean;
  rewarded: boolean;
  skipped?: boolean;
  code: string;
  status: AdChainStatus;
  message: string;
  chain?: AdChainSnapshot;
}

export interface ClaimSequentialAdResult {
  ok: boolean;
  code: string;
  message: string;
  transactionId?: number;
  granted?: {
    adIndex: number;
    food: number;
    eggs: number;
    speedupTier: AdChainSpeedupTier | null;
  };
  nextOpenAdIndex?: number | null;
  chain: AdChainSnapshot;
}

const ADSGRAM_SDK_URL = 'https://sad.adsgram.ai/js/sad.min.js';
let adsgramLoadPromise: Promise<boolean> | null = null;

export function getAdsgramBlockId(): string {
  const envId = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_ADSGRAM_BLOCK_ID;
  return (envId ?? '').trim();
}

export async function ensureAdsgramSdkLoaded(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (window.Adsgram && typeof window.Adsgram.init === 'function') {
    return true;
  }
  if (adsgramLoadPromise) return adsgramLoadPromise;

  adsgramLoadPromise = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${ADSGRAM_SDK_URL}"]`
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.Adsgram)), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = ADSGRAM_SDK_URL;
    script.async = true;
    script.onload = () => resolve(Boolean(window.Adsgram));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
  });

  return adsgramLoadPromise;
}

/**
 * تحقق محلي أولي من قاعدة القفل المتسلسل قبل استدعاء الخادم أو Adsgram.
 * لا يُفتح الإعلان التالي إلا إذا كان الإعلان السابق WATCHED ثم CLAIMED.
 */
export function canOpenAdInChain(
  slots: readonly AdChainSlot[],
  adIndex: number
): { allowed: boolean; reason?: string } {
  if (!Number.isInteger(adIndex) || adIndex < 1 || adIndex > AD_CHAIN_TOTAL_STEPS) {
    return { allowed: false, reason: 'رقم الإعلان غير صالح.' };
  }
  const current = slots.find((s) => s.adIndex === adIndex);
  if (!current || current.status === 'LOCKED') {
    return { allowed: false, reason: AD_CHAIN_LOCKED_MESSAGE_AR };
  }
  if (current.status === 'CLAIMED') {
    return { allowed: false, reason: 'تم استلام مكافأة هذا الإعلان بالفعل اليوم.' };
  }
  if (adIndex > 1) {
    const prev = slots.find((s) => s.adIndex === adIndex - 1);
    if (!prev || prev.status !== 'CLAIMED' || prev.watchedAt === null) {
      return { allowed: false, reason: AD_CHAIN_LOCKED_MESSAGE_AR };
    }
  }
  return { allowed: true };
}

export async function fetchAdChainState(): Promise<AdChainSnapshot> {
  const res = await fetch('/api/ad-chain', {
    method: 'GET',
    headers: await getAdsgramAuthHeaders(),
  });
  const data = (await res.json()) as { ok: boolean; chain?: AdChainSnapshot; message?: string };
  if (!res.ok || !data.ok || !data.chain) {
    throw new Error(data.message || 'تعذر تحميل حالة سلسلة الإعلانات');
  }
  return data.chain;
}

export async function verifyCanStartSequentialAd(
  adIndex: number
): Promise<{
  ok: boolean;
  allowed: boolean;
  code: string;
  status: AdChainStatus;
  message: string;
}> {
  const res = await fetch('/api/ad-chain/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await getAdsgramAuthHeaders()) },
    body: JSON.stringify({ adIndex }),
  });
  return (await res.json()) as {
    ok: boolean;
    allowed: boolean;
    code: string;
    status: AdChainStatus;
    message: string;
  };
}

export function hasTelegramLaunchParams(): boolean {
  if (typeof window === 'undefined') return false;
  const tgInitData = window.Telegram?.WebApp?.initData;
  if (typeof tgInitData === 'string' && tgInitData.trim().length > 0) {
    return true;
  }
  const hash = window.location.hash || '';
  const search = window.location.search || '';
  if (hash.includes('tgWebAppData=') || search.includes('tgWebAppData=')) {
    return true;
  }
  return false;
}

async function getAdsgramAuthHeaders(): Promise<Record<string, string>> {
  const session = await getOrBootstrapLegacyTelegramSession();
  return { Authorization: `Bearer ${session.sessionToken}` };
}

/**
 * يعرض إعلان Adsgram AI ولا يُرجع rewarded=true إلا عند تحقق حدث onReward الفعلي.
 * إذا تخطى اللاعب الإعلان أو أغلقه أو لم يُفتح داخل تيليجرام، يُرجع rewarded=false بدون أي مكافأة.
 */
export async function showAdsgramRewardedAd(
  blockId = getAdsgramBlockId()
): Promise<{ rewarded: boolean; proof?: string; reason?: string }> {
  if (!blockId) {
    return {
      rewarded: false,
      reason: 'معرّف Adsgram Block ID غير مُعدّ (VITE_ADSGRAM_BLOCK_ID).',
    };
  }
  if (!hasTelegramLaunchParams()) {
    return {
      rewarded: false,
      reason: 'يجب فتح اللعبة داخل تطبيق تيليجرام (Telegram Mini App) لمشاهدة إعلانات Adsgram.',
    };
  }
  const sdkReady = await ensureAdsgramSdkLoaded();
  if (!sdkReady || !window.Adsgram) {
    return {
      rewarded: false,
      reason: 'تعذر تحميل Adsgram AI SDK.',
    };
  }

  let controller: AdsgramAdController | null = null;
  let onRewardFired = false;
  let skippedOrErrored = false;

  const handleReward = () => {
    onRewardFired = true;
  };
  const handleSkipOrError = () => {
    skippedOrErrored = true;
  };

  try {
    controller = window.Adsgram.init({ blockId });
    controller.addEventListener?.('onReward', handleReward);
    controller.addEventListener?.('onSkip', handleSkipOrError);
    controller.addEventListener?.('onError', handleSkipOrError);

    const result = await controller.show();
    const completed = !skippedOrErrored && (onRewardFired || (result?.done === true && !result?.error));
    if (!completed) {
      return {
        rewarded: false,
        reason: 'لم تكتمل مشاهدة الإعلان، لم يتم احتساب المكافأة.',
      };
    }
    return {
      rewarded: true,
      proof: `adsgram:${blockId}:${Date.now()}`,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : '';
    if (errMsg.toLowerCase().includes('launch parameters')) {
      return {
        rewarded: false,
        reason: 'يجب فتح اللعبة داخل تطبيق تيليجرام (Telegram Mini App) لمشاهدة إعلانات Adsgram.',
      };
    }
    return {
      rewarded: false,
      reason: 'تم إغلاق الإعلان قبل انتهائه.',
    };
  } finally {
    controller?.removeEventListener?.('onReward', handleReward);
    controller?.removeEventListener?.('onSkip', handleSkipOrError);
    controller?.removeEventListener?.('onError', handleSkipOrError);
  }
}

export async function reportAdWatchCompletion(
  adIndex: number,
  rewarded: boolean,
  adsgramProof?: string
): Promise<WatchSequentialAdResult> {
  const res = await fetch('/api/ad-chain/watch-complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await getAdsgramAuthHeaders()) },
    body: JSON.stringify({
      adIndex,
      rewarded,
      adsgramProof,
    }),
  });
  return (await res.json()) as WatchSequentialAdResult;
}

export async function claimSequentialAdReward(
  adIndex: number
): Promise<ClaimSequentialAdResult> {
  const res = await fetch('/api/ad-chain/claim', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(await getAdsgramAuthHeaders()) },
    body: JSON.stringify({ adIndex }),
  });
  return (await res.json()) as ClaimSequentialAdResult;
}

/**
 * التدفق الكامل لمشاهدة إعلان في السلسلة:
 * 1) يتحقق من القفل المتسلسل على الخادم قبل فتح Adsgram.
 * 2) إن كان مقفلاً، لا يفتح Adsgram ويعرض "شاهد الإعلان السابق أولاً واستلم مكافأته".
 * 3) يعرض الإعلان عبر Adsgram ولا ينقله لحالة WATCHED إلا بعد onReward.
 * 4) الإغلاق أو التخطي يبقي الإعلان OPEN بدون مكافأة.
 */
export async function watchSequentialAd(
  adIndex: number,
  customWatchProvider?: () => Promise<{ rewarded: boolean; proof?: string; reason?: string }>
): Promise<WatchSequentialAdResult> {
  const gate = await verifyCanStartSequentialAd(adIndex);
  if (!gate.allowed) {
    return {
      ok: false,
      rewarded: false,
      code: gate.code,
      status: gate.status,
      message: gate.message || AD_CHAIN_LOCKED_MESSAGE_AR,
    };
  }

  if (gate.status === 'WATCHED') {
    const chain = await fetchAdChainState();
    return {
      ok: true,
      rewarded: true,
      code: 'WATCHED',
      status: 'WATCHED',
      message: gate.message,
      chain,
    };
  }

  const showOutcome = customWatchProvider
    ? await customWatchProvider()
    : await showAdsgramRewardedAd();

  const completion = await reportAdWatchCompletion(
    adIndex,
    showOutcome.rewarded,
    showOutcome.proof
  );

  if (!completion.rewarded) {
    return {
      ...completion,
      ok: false,
      skipped: true,
      message: showOutcome.reason || completion.message,
    };
  }

  return completion;
}
