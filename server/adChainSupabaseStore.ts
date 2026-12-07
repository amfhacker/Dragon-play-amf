import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  AD_CHAIN_LOCKED_MESSAGE_AR,
  AD_CHAIN_SOURCE,
  AD_CHAIN_TOTAL_STEPS,
  getAdChainRewardSpec,
  type AdChainSpeedupTier,
  type AdChainStatus,
} from '../src/data/adChainRewards.ts';
import type {
  AdChainSnapshotDTO,
  AdChainSlotDTO,
  ClaimAdRewardResult,
  PlayerAdChainRow,
  StartAdAttemptResult,
  WatchCompleteResult,
} from './adChainDb.ts';
import type { AdChainServerlessStore } from './adChainServerlessHandlers.ts';

interface SupabaseAdChainRow {
  player_actor_key: string;
  ad_index: number;
  status: AdChainStatus;
  distribution_date: string;
  watched_at: string | null;
  claimed_at: string | null;
  adsgram_proof: string | null;
  updated_at: string;
}

function utcDateKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function isoOrNull(value: string | null): number | null {
  return value ? Date.parse(value) : null;
}

function toPlayerRow(row: SupabaseAdChainRow): PlayerAdChainRow {
  return {
    ...row,
    watched_at: isoOrNull(row.watched_at),
    claimed_at: isoOrNull(row.claimed_at),
    updated_at: Date.parse(row.updated_at),
  };
}

function nowIso(nowMs: number): string {
  return new Date(nowMs).toISOString();
}

function pickGrandPrizeSpeedup(randomUnit = Math.random()): AdChainSpeedupTier {
  const pool: readonly AdChainSpeedupTier[] = ['6H', '12H', '24H'];
  return pool[Math.min(pool.length - 1, Math.max(0, Math.floor(randomUnit * pool.length)))];
}

function buildSnapshot(actorKey: string, dateKey: string, rows: PlayerAdChainRow[]): AdChainSnapshotDTO {
  let claimedCount = 0;
  let openAdIndex: number | null = null;
  let watchedPendingAdIndex: number | null = null;
  let totalFoodClaimed = 0;
  let totalEggsClaimed = 0;

  const slots: AdChainSlotDTO[] = rows.map((row) => {
    const reward = getAdChainRewardSpec(row.ad_index);
    if (row.status === 'CLAIMED') {
      claimedCount += 1;
      totalFoodClaimed += reward.food;
      totalEggsClaimed += reward.eggs;
    } else if (row.status === 'OPEN' && openAdIndex === null) {
      openAdIndex = row.ad_index;
    } else if (row.status === 'WATCHED' && watchedPendingAdIndex === null) {
      watchedPendingAdIndex = row.ad_index;
    }
    return {
      adIndex: row.ad_index,
      status: row.status,
      distributionDate: row.distribution_date,
      watchedAt: row.watched_at,
      claimedAt: row.claimed_at,
      reward,
    };
  });

  return {
    playerActorKey: actorKey,
    distributionDate: dateKey,
    slots,
    claimedCount,
    openAdIndex,
    watchedPendingAdIndex,
    totalFoodClaimed,
    totalEggsClaimed,
  };
}

export function createSupabaseAdChainStore(client: SupabaseClient): AdChainServerlessStore {
  async function selectRows(actorKey: string, dateKey: string): Promise<PlayerAdChainRow[]> {
    const { data, error } = await client
      .from('player_ad_chain')
      .select('player_actor_key,ad_index,status,distribution_date,watched_at,claimed_at,adsgram_proof,updated_at')
      .eq('player_actor_key', actorKey)
      .eq('distribution_date', dateKey)
      .order('ad_index', { ascending: true });
    if (error) throw error;
    return ((data ?? []) as SupabaseAdChainRow[]).map(toPlayerRow);
  }

  async function ensureDailyChainRows(actorKey: string, dateKey: string, nowMs: number) {
    const existing = await selectRows(actorKey, dateKey);
    if (existing.length === AD_CHAIN_TOTAL_STEPS) return existing;

    const rows = Array.from({ length: AD_CHAIN_TOTAL_STEPS }, (_, offset) => ({
      player_actor_key: actorKey,
      ad_index: offset + 1,
      status: (offset === 0 ? 'OPEN' : 'LOCKED') as AdChainStatus,
      distribution_date: dateKey,
      updated_at: nowIso(nowMs),
    }));
    const { error } = await client
      .from('player_ad_chain')
      .upsert(rows, {
        onConflict: 'player_actor_key,distribution_date,ad_index',
        ignoreDuplicates: true,
      });
    if (error) throw error;
    return selectRows(actorKey, dateKey);
  }

  async function previousCompleted(actorKey: string, dateKey: string, adIndex: number): Promise<boolean> {
    if (adIndex <= 1) return true;
    const { data: previous, error: previousError } = await client
      .from('player_ad_chain')
      .select('status,watched_at,claimed_at')
      .eq('player_actor_key', actorKey)
      .eq('distribution_date', dateKey)
      .eq('ad_index', adIndex - 1)
      .maybeSingle();
    if (previousError || !previous || previous.status !== 'CLAIMED' || !previous.watched_at || !previous.claimed_at) {
      return false;
    }
    const { data: distribution, error: distributionError } = await client
      .from('ad_daily_distributions')
      .select('id')
      .eq('player_actor_key', actorKey)
      .eq('distribution_date', dateKey)
      .eq('source', AD_CHAIN_SOURCE)
      .eq('ad_index', adIndex - 1)
      .maybeSingle();
    return !distributionError && Boolean(distribution);
  }

  async function getPlayerAdChain(playerActorKey: string): Promise<AdChainSnapshotDTO> {
    const dateKey = utcDateKey();
    const rows = await ensureDailyChainRows(playerActorKey, dateKey, Date.now());
    return buildSnapshot(playerActorKey, dateKey, rows);
  }

  async function attemptOpenAd(playerActorKey: string, adIndex: number): Promise<StartAdAttemptResult> {
    const nowMs = Date.now();
    const dateKey = utcDateKey(nowMs);
    const rows = await ensureDailyChainRows(playerActorKey, dateKey, nowMs);
    const row = rows[adIndex - 1];
    if (row.status === 'LOCKED' || !(await previousCompleted(playerActorKey, dateKey, adIndex))) {
      return { ok: false, allowed: false, code: 'AD_LOCKED', status: 'LOCKED', adIndex, distributionDate: dateKey, message: AD_CHAIN_LOCKED_MESSAGE_AR };
    }
    if (row.status === 'CLAIMED') {
      return { ok: false, allowed: false, code: 'AD_ALREADY_CLAIMED', status: 'CLAIMED', adIndex, distributionDate: dateKey, message: 'تم استلام مكافأة هذا الإعلان بالفعل اليوم.' };
    }
    if (row.status === 'WATCHED') {
      return { ok: true, allowed: true, code: 'READY_TO_CLAIM', status: 'WATCHED', adIndex, distributionDate: dateKey, message: 'تمت مشاهدة الإعلان مسبقاً، اضغط لاستلام المكافأة.' };
    }
    return { ok: true, allowed: true, code: 'OPEN', status: 'OPEN', adIndex, distributionDate: dateKey, message: 'الإعلان مفتوح وجاهز للمشاهدة عبر Adsgram.' };
  }

  async function recordAdWatchResult(
    playerActorKey: string,
    adIndex: number,
    params: { rewarded: boolean; adsgramProof?: string }
  ): Promise<WatchCompleteResult> {
    const nowMs = Date.now();
    const dateKey = utcDateKey(nowMs);
    let rows = await ensureDailyChainRows(playerActorKey, dateKey, nowMs);
    const row = rows[adIndex - 1];
    if (row.status === 'LOCKED' || !(await previousCompleted(playerActorKey, dateKey, adIndex))) {
      return { ok: false, rewarded: false, code: 'AD_LOCKED', status: 'LOCKED', adIndex, distributionDate: dateKey, message: AD_CHAIN_LOCKED_MESSAGE_AR, chain: buildSnapshot(playerActorKey, dateKey, rows) };
    }
    if (row.status === 'CLAIMED') {
      return { ok: false, rewarded: false, code: 'AD_ALREADY_CLAIMED', status: 'CLAIMED', adIndex, distributionDate: dateKey, message: 'تم استلام مكافأة هذا الإعلان بالفعل اليوم.', chain: buildSnapshot(playerActorKey, dateKey, rows) };
    }
    if (!params.rewarded) {
      return { ok: true, rewarded: false, code: 'SKIPPED_NO_REWARD', status: row.status, adIndex, distributionDate: dateKey, message: 'تم إغلاق الإعلان قبل اكتماله، بقي الإعلان مفتوحاً بدون مكافأة.', chain: buildSnapshot(playerActorKey, dateKey, rows) };
    }
    if (row.status === 'OPEN') {
      const proof = typeof params.adsgramProof === 'string' && params.adsgramProof.trim()
        ? params.adsgramProof.trim().slice(0, 128)
        : `adsgram_onReward_${dateKey}_${adIndex}_${nowMs}`;
      const { error } = await client
        .from('player_ad_chain')
        .update({ status: 'WATCHED', watched_at: nowIso(nowMs), adsgram_proof: proof, updated_at: nowIso(nowMs) })
        .eq('player_actor_key', playerActorKey)
        .eq('distribution_date', dateKey)
        .eq('ad_index', adIndex)
        .eq('status', 'OPEN');
      if (error) throw error;
      rows = await selectRows(playerActorKey, dateKey);
    }
    return { ok: true, rewarded: true, code: 'WATCHED', status: 'WATCHED', adIndex, distributionDate: dateKey, message: 'تم تأكيد مشاهدة الإعلان عبر Adsgram! يمكنك استلام المكافأة الآن.', chain: buildSnapshot(playerActorKey, dateKey, rows) };
  }

  async function recordAdWatchFromAdsgramWebhook(
    rawUserId: string,
    params?: { adIndex?: number; proof?: string }
  ): Promise<WatchCompleteResult> {
    const playerActorKey = rawUserId.trim().replace(/^\d+$/, (id) => `local_tg_${id}`);
    if (!playerActorKey || !/^[a-zA-Z0-9:_-]+$/.test(playerActorKey)) {
      throw new Error('INVALID_ACTOR_KEY');
    }
    const nowMs = Date.now();
    const dateKey = utcDateKey(nowMs);
    const rows = await ensureDailyChainRows(playerActorKey, dateKey, nowMs);
    const explicitIndex = params?.adIndex;
    const targetRow = explicitIndex
      ? rows[explicitIndex - 1]
      : rows.find((row) => row.status === 'OPEN') ?? rows.find((row) => row.status === 'WATCHED');

    if (!targetRow) {
      return {
        ok: true,
        rewarded: false,
        code: 'AD_ALREADY_CLAIMED',
        status: 'CLAIMED',
        adIndex: AD_CHAIN_TOTAL_STEPS,
        distributionDate: dateKey,
        message: 'تم إكمال واستلام جميع الإعلانات الـ 20 لهذا اليوم.',
        chain: buildSnapshot(playerActorKey, dateKey, rows),
      };
    }

    if (targetRow.status === 'LOCKED' || !(await previousCompleted(playerActorKey, dateKey, targetRow.ad_index))) {
      return {
        ok: false,
        rewarded: false,
        code: 'AD_LOCKED',
        status: 'LOCKED',
        adIndex: targetRow.ad_index,
        distributionDate: dateKey,
        message: AD_CHAIN_LOCKED_MESSAGE_AR,
        chain: buildSnapshot(playerActorKey, dateKey, rows),
      };
    }

    if (targetRow.status === 'CLAIMED') {
      return {
        ok: false,
        rewarded: false,
        code: 'AD_ALREADY_CLAIMED',
        status: 'CLAIMED',
        adIndex: targetRow.ad_index,
        distributionDate: dateKey,
        message: 'تم استلام مكافأة هذا الإعلان بالفعل اليوم.',
        chain: buildSnapshot(playerActorKey, dateKey, rows),
      };
    }

    const proof = params?.proof?.trim().slice(0, 128) || `adsgram_s2s_${dateKey}_${targetRow.ad_index}_${nowMs}`;
    if (targetRow.status === 'OPEN') {
      const { error } = await client
        .from('player_ad_chain')
        .update({ status: 'WATCHED', watched_at: nowIso(nowMs), adsgram_proof: proof, updated_at: nowIso(nowMs) })
        .eq('player_actor_key', playerActorKey)
        .eq('distribution_date', dateKey)
        .eq('ad_index', targetRow.ad_index)
        .eq('status', 'OPEN');
      if (error) throw error;
    }

    const updatedRows = await selectRows(playerActorKey, dateKey);
    return {
      ok: true,
      rewarded: true,
      code: 'WATCHED',
      status: 'WATCHED',
      adIndex: targetRow.ad_index,
      distributionDate: dateKey,
      message: 'تم استلام إشعار Adsgram وتأكيد مشاهدة الإعلان.',
      chain: buildSnapshot(playerActorKey, dateKey, updatedRows),
    };
  }

  async function claimAdReward(playerActorKey: string, adIndex: number): Promise<ClaimAdRewardResult> {
    const nowMs = Date.now();
    const dateKey = utcDateKey(nowMs);
    const rows = await ensureDailyChainRows(playerActorKey, dateKey, nowMs);
    const row = rows[adIndex - 1];
    if (row.status === 'LOCKED' || !(await previousCompleted(playerActorKey, dateKey, adIndex))) {
      return { ok: false, code: 'AD_LOCKED', message: AD_CHAIN_LOCKED_MESSAGE_AR, chain: buildSnapshot(playerActorKey, dateKey, rows) };
    }
    if (row.status === 'CLAIMED') {
      return { ok: false, code: 'AD_ALREADY_CLAIMED', message: 'تم استلام مكافأة هذا الإعلان بالفعل اليوم.', chain: buildSnapshot(playerActorKey, dateKey, rows) };
    }
    if (row.status !== 'WATCHED' || row.watched_at === null) {
      return { ok: false, code: 'AD_NOT_WATCHED', message: 'لا يمكن استلام المكافأة قبل تأكيد مشاهدة الإعلان كاملاً عبر Adsgram.', chain: buildSnapshot(playerActorKey, dateKey, rows) };
    }

    const { data: existingDistribution } = await client
      .from('ad_daily_distributions')
      .select('id')
      .eq('player_actor_key', playerActorKey)
      .eq('distribution_date', dateKey)
      .eq('source', AD_CHAIN_SOURCE)
      .eq('ad_index', adIndex)
      .maybeSingle();
    if (existingDistribution) {
      return { ok: false, code: 'DUPLICATE_DISTRIBUTION', message: 'تم تسجيل توزيع هذه المكافأة مسبقاً لهذا اليوم.', chain: buildSnapshot(playerActorKey, dateKey, rows) };
    }

    const spec = getAdChainRewardSpec(adIndex);
    const speedupTier: AdChainSpeedupTier | null = adIndex === AD_CHAIN_TOTAL_STEPS ? pickGrandPrizeSpeedup() : null;
    const summary = speedupTier ? `${spec.labelAr} [${speedupTier}]` : spec.labelAr;
    const { data: transaction, error: transactionError } = await client
      .from('ad_reward_transactions')
      .insert({ player_actor_key: playerActorKey, source: AD_CHAIN_SOURCE, ad_index: adIndex, distribution_date: dateKey, food_amount: spec.food, eggs_amount: spec.eggs, speedup_tier: speedupTier, metadata: { adIndex, adsgramProof: row.adsgram_proof, watchedAt: row.watched_at, speedupTier }, created_at: nowIso(nowMs) })
      .select('id')
      .single();
    if (transactionError || !transaction) throw transactionError ?? new Error('TRANSACTION_INSERT_FAILED');

    const { data: distribution, error: distributionError } = await client
      .from('ad_daily_distributions')
      .insert({ player_actor_key: playerActorKey, distribution_date: dateKey, source: AD_CHAIN_SOURCE, ad_index: adIndex, transaction_id: transaction.id, reward_summary: summary, created_at: nowIso(nowMs) })
      .select('id')
      .single();
    if (distributionError || !distribution) {
      await client.from('ad_reward_transactions').delete().eq('id', transaction.id);
      if (distributionError?.code === '23505') {
        return { ok: false, code: 'DUPLICATE_DISTRIBUTION', message: 'تم تسجيل توزيع هذه المكافأة مسبقاً لهذا اليوم.', chain: buildSnapshot(playerActorKey, dateKey, rows) };
      }
      throw distributionError ?? new Error('DISTRIBUTION_INSERT_FAILED');
    }

    const { data: claimedRow, error: claimError } = await client
      .from('player_ad_chain')
      .update({ status: 'CLAIMED', claimed_at: nowIso(nowMs), updated_at: nowIso(nowMs) })
      .eq('player_actor_key', playerActorKey)
      .eq('distribution_date', dateKey)
      .eq('ad_index', adIndex)
      .eq('status', 'WATCHED')
      .select('ad_index')
      .maybeSingle();
    if (claimError || !claimedRow) {
      await client.from('ad_daily_distributions').delete().eq('id', distribution.id);
      await client.from('ad_reward_transactions').delete().eq('id', transaction.id);
      return { ok: false, code: 'AD_NOT_WATCHED', message: 'تعذر تثبيت استلام المكافأة، أعد المحاولة.', chain: buildSnapshot(playerActorKey, dateKey, rows) };
    }

    const nextOpenAdIndex = adIndex < AD_CHAIN_TOTAL_STEPS ? adIndex + 1 : null;
    if (nextOpenAdIndex !== null) {
      await client.from('player_ad_chain').update({ status: 'OPEN', updated_at: nowIso(nowMs) }).eq('player_actor_key', playerActorKey).eq('distribution_date', dateKey).eq('ad_index', nextOpenAdIndex).eq('status', 'LOCKED');
    }
    const updatedRows = await selectRows(playerActorKey, dateKey);
    return { ok: true, code: 'CLAIMED', message: `تم استلام مكافأة الإعلان #${adIndex}: ${summary}`, transactionId: Number(transaction.id), granted: { adIndex, food: spec.food, eggs: spec.eggs, speedupTier }, nextOpenAdIndex, chain: buildSnapshot(playerActorKey, dateKey, updatedRows) };
  }

  return { getPlayerAdChain, attemptOpenAd, recordAdWatchResult, recordAdWatchFromAdsgramWebhook, claimAdReward };
}

export function getSupabaseServerClient(): SupabaseClient | null {
  const url = (process.env.SUPABASE_URL ?? '').trim();
  const secretKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!url || !secretKey) return null;
  return createClient(url, secretKey, { auth: { autoRefreshToken: false, persistSession: false } });
}

export function getSupabaseAdChainStore(): AdChainServerlessStore | null {
  const client = getSupabaseServerClient();
  return client ? createSupabaseAdChainStore(client) : null;
}
