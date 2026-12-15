import type { D1Database } from './types.ts';
import { isCanonicalPlayerSection } from './playerSectionSchemas.ts';
import { PLAYER_SECTION_SCHEMA_VERSION } from './playerSections.ts';

const OPERATION_TYPE = 'dragon.feed.v1';
const FEED_RESET_MS = 8 * 60 * 60 * 1000;
const LEVELS: Record<number, { start: number; block: number; stages: [number, number, number]; increment: number; required: number }> = {
  1: { start: 1, block: 15, stages: [1, 2, 3], increment: 3, required: 100 },
  2: { start: 2, block: 20, stages: [2, 4, 8], increment: 2, required: 200 },
  3: { start: 3, block: 30, stages: [3, 6, 12], increment: 3, required: 300 },
  4: { start: 4, block: 40, stages: [4, 8, 16], increment: 4, required: 400 },
  5: { start: 5, block: 50, stages: [5, 10, 20], increment: 5, required: 500 },
};
const RARITY_MULTIPLIER: Record<string, number> = {
  COMMON: 1,
  UNCOMMON: 1.35,
  RARE: 1.75,
  EPIC: 2.25,
  LEGENDARY: 3,
};

interface FeedRow {
  state_version: number;
  corn_units: number;
  dragon_id: string;
  name: string;
  skin: string;
  rarity: string;
  level: number;
  size_tier: string;
  collection_kind: 'ROSTER' | 'CUSTOMIZED_VAULT' | 'UNCLASSIFIED';
  slot_index: number | null;
  payload_json: string;
}

interface ReceiptRow {
  operation_type: string;
  result_json: string;
}

interface SectionRow {
  state_version: number;
  schema_version: number;
  data_json: string;
}

interface FeedProgressRow {
  progress_version: number;
  total_feeds: number;
  hearts: number;
  battle_pass_xp: number;
}

interface FeedReceipt {
  payloadHash: string;
  stateVersion: number;
  energyCost: number;
  tapSteps: 1;
  leveledUp: boolean;
  wallet: { cornUnits: number };
  dragon: {
    id: string;
    feedsProgress: number;
    feedsRequired: number;
    feedClicksSinceReset: number;
    costResetEndsAt: number;
    feedCost: number;
    levelFeedsCompleted: boolean;
  };
  progress: { totalFeeds: number; hearts: number; battlePassXp: number };
}

export type FeedDragonResult =
  | { kind: 'committed' | 'replayed'; receipt: FeedReceipt }
  | { kind: 'conflict'; stateVersion: number }
  | { kind: 'operation_id_reused' }
  | { kind: 'not_found' }
  | { kind: 'ineligible'; reason: 'breeding' | 'level_complete' | 'locked_slot' | 'collection_not_roster' }
  | { kind: 'invalid_dragon_state' }
  | { kind: 'insufficient_energy'; requiredEnergy: number };

function integer(value: unknown, fallback: number): number | null {
  if (value === undefined || value === null) return fallback;
  return Number.isSafeInteger(value) ? Number(value) : null;
}

function parsePayload(json: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(json);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function getFeedCost(level: number, rarity: string, size: string, clicks: number): number | null {
  const rule = LEVELS[level];
  const rarityMult = RARITY_MULTIPLIER[rarity];
  const sizeMult = size === 'XXL' ? 2.2 : size === 'XL' ? 1.5 : size === 'NORMAL' ? 1 : null;
  if (!rule || rarityMult === undefined || sizeMult === null) return null;
  const base = clicks < rule.block
    ? rule.stages[0]
    : clicks < rule.block * 2
      ? rule.stages[1]
      : clicks < rule.block * 3
        ? rule.stages[2]
        : rule.stages[2] + (clicks - rule.block * 3 + 1) * rule.increment;
  return Math.max(1, Math.round(base * rarityMult * sizeMult));
}

async function hashPayload(payload: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function findReceipt(db: D1Database, playerId: string, operationId: string): Promise<ReceiptRow | null> {
  return db.prepare(
    `SELECT operation_type, result_json FROM operation_receipts
      WHERE player_id = ? AND operation_id = ? LIMIT 1`,
  ).bind(playerId, operationId).first<ReceiptRow>();
}

async function readSection(db: D1Database, playerId: string, section: 'stats' | 'competition'): Promise<SectionRow | null> {
  return db.prepare(
    `SELECT state_version, schema_version, data_json FROM player_state_sections
      WHERE player_id = ? AND section_key = ? LIMIT 1`,
  ).bind(playerId, section).first<SectionRow>();
}

async function readFeedProgress(db: D1Database, playerId: string): Promise<FeedProgressRow | null> {
  return db.prepare(
    `SELECT progress_version, total_feeds, hearts, battle_pass_xp
       FROM player_feed_progress WHERE player_id = ? LIMIT 1`,
  ).bind(playerId).first<FeedProgressRow>();
}

function parseObject(serialized: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(serialized);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function replayReceipt(row: ReceiptRow, payloadHash: string): FeedReceipt | null {
  if (row.operation_type !== OPERATION_TYPE) return null;
  try {
    const receipt = JSON.parse(row.result_json) as Partial<FeedReceipt>;
    if (
      receipt.payloadHash !== payloadHash ||
      !Number.isSafeInteger(receipt.stateVersion) ||
      !Number.isSafeInteger(receipt.energyCost) ||
      !receipt.wallet || !Number.isSafeInteger(receipt.wallet.cornUnits) ||
      !receipt.dragon || typeof receipt.dragon.id !== 'string'
    ) return null;
    return receipt as FeedReceipt;
  } catch {
    return null;
  }
}

export async function feedDragon(
  db: D1Database,
  input: { playerId: string; operationId: string; expectedStateVersion: number; dragonId: string },
  now = Date.now(),
): Promise<FeedDragonResult> {
  const payloadHash = await hashPayload(JSON.stringify({
    operationType: OPERATION_TYPE,
    expectedStateVersion: input.expectedStateVersion,
    dragonId: input.dragonId,
  }));
  const prior = await findReceipt(db, input.playerId, input.operationId);
  if (prior) {
    const receipt = replayReceipt(prior, payloadHash);
    return receipt ? { kind: 'replayed', receipt } : { kind: 'operation_id_reused' };
  }

  const row = await db.prepare(
    `SELECT COALESCE(m.state_version, 0) AS state_version, w.corn_units,
            d.id AS dragon_id, d.name, d.skin, d.rarity, d.level, d.size_tier, d.collection_kind,
            d.slot_index, d.payload_json
       FROM players p
       JOIN player_wallets w ON w.player_id = p.id
       JOIN player_dragons d ON d.player_id = p.id
       LEFT JOIN player_state_meta m ON m.player_id = p.id
      WHERE p.id = ? AND p.status = 'ACTIVE' AND d.id = ?
      LIMIT 1`,
  ).bind(input.playerId, input.dragonId).first<FeedRow>();
  if (!row) return { kind: 'not_found' };
  if (Number(row.state_version) !== input.expectedStateVersion) {
    return { kind: 'conflict', stateVersion: Number(row.state_version) };
  }
  if (row.collection_kind !== 'ROSTER') {
    return { kind: 'ineligible', reason: 'collection_not_roster' };
  }
  // D1 does not yet persist purchased slot unlocks; only the three default slots are eligible.
  if (!Number.isSafeInteger(row.slot_index) || Number(row.slot_index) < 0 || Number(row.slot_index) >= 3) {
    return { kind: 'ineligible', reason: 'locked_slot' };
  }

  const payload = parsePayload(row.payload_json);
  if (!payload) return { kind: 'invalid_dragon_state' };
  const level = Number(row.level);
  const rule = LEVELS[level];
  const feedsProgress = integer(payload.feedsProgress, 0);
  const feedsRequired = integer(payload.feedsRequired, rule?.required ?? 0);
  const rawClicks = integer(payload.feedClicksSinceReset, 0);
  const rawResetAt = integer(payload.costResetEndsAt, 0);
  const breedingEndsAt = integer(payload.breedingEndsAt, 0);
  if (
    !rule || feedsProgress === null || feedsRequired !== rule.required ||
    rawClicks === null || rawResetAt === null || breedingEndsAt === null ||
    feedsProgress < 0 || feedsProgress > feedsRequired || rawClicks < 0
  ) return { kind: 'invalid_dragon_state' };
  if (breedingEndsAt > now) return { kind: 'ineligible', reason: 'breeding' };
  if (feedsProgress >= feedsRequired) return { kind: 'ineligible', reason: 'level_complete' };

  const [statsSection, competitionSection, feedProgressRow] = await Promise.all([
    readSection(db, input.playerId, 'stats'),
    readSection(db, input.playerId, 'competition'),
    readFeedProgress(db, input.playerId),
  ]);
  const statsData = statsSection ? parseObject(statsSection.data_json) : null;
  const competitionData = competitionSection ? parseObject(competitionSection.data_json) : null;
  if ((statsSection && (statsSection.schema_version !== PLAYER_SECTION_SCHEMA_VERSION || !statsData || !isCanonicalPlayerSection('stats', statsData))) ||
      (competitionSection && (competitionSection.schema_version !== PLAYER_SECTION_SCHEMA_VERSION || !competitionData || !isCanonicalPlayerSection('competition', competitionData)))) {
    return { kind: 'invalid_dragon_state' };
  }
  const statsSnapshot = statsData?.stats as Record<string, unknown> | undefined;
  const battlePassData = competitionData?.battlePass as Record<string, unknown> | undefined;
  const sectionTotalFeeds = statsSection ? integer(statsSnapshot?.totalFeeds, -1) : null;
  const sectionHearts = statsSection ? integer(statsSnapshot?.hearts, -1) : null;
  const sectionBattlePassXp = competitionSection ? integer(battlePassData?.xp, -1) : null;
  const progressVersion = feedProgressRow ? Number(feedProgressRow.progress_version) : 0;
  const storedTotalFeeds = feedProgressRow ? integer(feedProgressRow.total_feeds, -1) : null;
  const storedHearts = feedProgressRow ? integer(feedProgressRow.hearts, -1) : null;
  const storedBattlePassXp = feedProgressRow ? integer(feedProgressRow.battle_pass_xp, -1) : null;
  if (feedProgressRow && (!Number.isSafeInteger(progressVersion) || progressVersion < 1 ||
      storedTotalFeeds === null || storedHearts === null || storedBattlePassXp === null ||
      storedTotalFeeds < 0 || storedHearts < 0 || storedBattlePassXp < 0)) {
    return { kind: 'invalid_dragon_state' };
  }
  if (statsSection && (sectionTotalFeeds === null || sectionHearts === null || sectionTotalFeeds < 0 || sectionHearts < 0)) {
    return { kind: 'invalid_dragon_state' };
  }
  if (competitionSection && (sectionBattlePassXp === null || sectionBattlePassXp < 0)) {
    return { kind: 'invalid_dragon_state' };
  }
  if (feedProgressRow && ((statsSection && (storedTotalFeeds !== sectionTotalFeeds || storedHearts !== sectionHearts)) ||
      (competitionSection && storedBattlePassXp !== sectionBattlePassXp))) {
    return { kind: 'invalid_dragon_state' };
  }
  const totalFeeds = storedTotalFeeds ?? sectionTotalFeeds ?? 0;
  const hearts = storedHearts ?? sectionHearts ?? 300;
  const battlePassXp = storedBattlePassXp ?? sectionBattlePassXp ?? 0;
  if (totalFeeds === null || hearts === null || battlePassXp === null || totalFeeds < 0 || hearts < 0 || battlePassXp < 0) {
    return { kind: 'invalid_dragon_state' };
  }

  const clicks = rawResetAt > now ? rawClicks : 0;
  const energyCost = getFeedCost(level, row.rarity, row.size_tier, clicks);
  if (energyCost === null) return { kind: 'invalid_dragon_state' };
  const currentCorn = Number(row.corn_units);
  if (!Number.isSafeInteger(currentCorn) || currentCorn < energyCost) {
    return { kind: 'insufficient_energy', requiredEnergy: energyCost };
  }

  // V1 deliberately has one server-defined tap: client combo/critical claims are not accepted.
  // Harvest-card discounts remain disabled until card ownership is modeled in D1.
  const nextProgress = Math.min(feedsRequired, feedsProgress + 1);
  const nextClicks = clicks + 1;
  const resetAt = rawResetAt > now ? rawResetAt : now + FEED_RESET_MS;
  const nextCost = getFeedCost(level, row.rarity, row.size_tier, nextClicks);
  if (nextCost === null) return { kind: 'invalid_dragon_state' };
  const heartsGain = row.skin === 'cupid' ? 14 : 8;
  const battlePassXpGain = 3 + (nextProgress >= feedsRequired ? 30 : 0);
  if (!Number.isSafeInteger(totalFeeds + 1) || !Number.isSafeInteger(hearts + heartsGain) ||
      !Number.isSafeInteger(battlePassXp + battlePassXpGain)) {
    return { kind: 'invalid_dragon_state' };
  }
  const nextStatsData = statsData && statsSnapshot ? {
    ...statsData,
    stats: { ...statsSnapshot, totalFeeds: totalFeeds + 1, hearts: hearts + heartsGain },
  } : null;
  const nextCompetitionData = competitionData && battlePassData ? {
    ...competitionData,
    battlePass: { ...battlePassData, xp: battlePassXp + battlePassXpGain },
  } : null;
  const stateVersion = input.expectedStateVersion + 1;
  const nextPayload = {
    ...payload,
    feedsProgress: nextProgress,
    feedsRequired,
    feedClicksSinceReset: nextClicks,
    costResetEndsAt: resetAt,
    feedCost: nextCost,
    levelFeedsCompleted: nextProgress >= feedsRequired,
  };
  const receipt: FeedReceipt = {
    payloadHash,
    stateVersion,
    energyCost,
    tapSteps: 1,
    leveledUp: nextProgress >= feedsRequired,
    wallet: { cornUnits: currentCorn - energyCost },
    dragon: {
      id: row.dragon_id,
      feedsProgress: nextProgress,
      feedsRequired,
      feedClicksSinceReset: nextClicks,
      costResetEndsAt: resetAt,
      feedCost: nextCost,
      levelFeedsCompleted: nextProgress >= feedsRequired,
    },
    progress: {
      totalFeeds: totalFeeds + 1,
      hearts: hearts + heartsGain,
      battlePassXp: battlePassXp + battlePassXpGain,
    },
  };
  const resultJson = JSON.stringify(receipt);
  const marker = `EXISTS (
    SELECT 1 FROM player_state_meta
     WHERE player_id = ? AND state_version = ? AND last_operation_id = ? AND last_payload_hash = ?
  )`;
  const noReceipt = `NOT EXISTS (
    SELECT 1 FROM operation_receipts WHERE player_id = ? AND operation_id = ?
  )`;
  const markerBinds = [input.playerId, stateVersion, input.operationId, payloadHash] as const;
  const noReceiptBinds = [input.playerId, input.operationId] as const;
  const statsVersion = statsSection?.state_version ?? 0;
  const competitionVersion = competitionSection?.state_version ?? 0;
  const statsSchemaVersion = statsSection?.schema_version ?? 0;
  const competitionSchemaVersion = competitionSection?.schema_version ?? 0;

  const results = await db.batch([
    db.prepare(
      `INSERT INTO player_state_meta (player_id, state_version)
       VALUES (?, 0) ON CONFLICT(player_id) DO NOTHING`,
    ).bind(input.playerId),
    db.prepare(
      `UPDATE player_state_meta
          SET state_version = state_version + 1, last_operation_id = ?, last_payload_hash = ?,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE player_id = ? AND state_version = ?
          AND ((? = 0 AND NOT EXISTS (
                 SELECT 1 FROM player_state_sections WHERE player_id = ? AND section_key = 'stats'
               )) OR EXISTS (
                 SELECT 1 FROM player_state_sections WHERE player_id = ? AND section_key = 'stats' AND state_version = ? AND schema_version = ?
               ))
          AND ((? = 0 AND NOT EXISTS (
                 SELECT 1 FROM player_state_sections WHERE player_id = ? AND section_key = 'competition'
               )) OR EXISTS (
                 SELECT 1 FROM player_state_sections WHERE player_id = ? AND section_key = 'competition' AND state_version = ? AND schema_version = ?
               ))`,
    ).bind(input.operationId, payloadHash, input.playerId, input.expectedStateVersion,
      statsVersion, input.playerId, input.playerId, statsVersion, statsSchemaVersion,
      competitionVersion, input.playerId, input.playerId, competitionVersion, competitionSchemaVersion),
    db.prepare(
      `UPDATE player_wallets SET corn_units = corn_units - ?,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE player_id = ? AND corn_units >= ? AND ${marker} AND ${noReceipt}`,
    ).bind(energyCost, input.playerId, energyCost, ...markerBinds, ...noReceiptBinds),
    db.prepare(
      `UPDATE player_dragons SET payload_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND player_id = ? AND ${marker} AND ${noReceipt}`,
    ).bind(JSON.stringify(nextPayload), input.dragonId, input.playerId, ...markerBinds, ...noReceiptBinds),
    db.prepare(
      `INSERT INTO player_feed_progress
         (player_id, progress_version, total_feeds, hearts, battle_pass_xp)
       SELECT ?, ?, ?, ?, ? WHERE ${marker} AND ${noReceipt}
       ON CONFLICT(player_id) DO UPDATE SET
         progress_version = excluded.progress_version, total_feeds = excluded.total_feeds,
         hearts = excluded.hearts, battle_pass_xp = excluded.battle_pass_xp,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE player_feed_progress.progress_version = ?`,
    ).bind(input.playerId, progressVersion + 1, totalFeeds + 1, hearts + heartsGain,
      battlePassXp + battlePassXpGain, ...markerBinds, ...noReceiptBinds, progressVersion),
    db.prepare(
      `UPDATE player_state_sections
          SET state_version = ?, schema_version = ?, data_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE player_id = ? AND section_key = 'stats' AND state_version = ? AND schema_version = ?
          AND ${marker} AND ${noReceipt}`,
    ).bind(statsVersion + 1, statsSchemaVersion, JSON.stringify(nextStatsData), input.playerId, statsVersion, statsSchemaVersion, ...markerBinds, ...noReceiptBinds),
    db.prepare(
      `UPDATE player_state_sections
          SET state_version = ?, schema_version = ?, data_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE player_id = ? AND section_key = 'competition' AND state_version = ? AND schema_version = ?
          AND ${marker} AND ${noReceipt}`,
    ).bind(competitionVersion + 1, competitionSchemaVersion, JSON.stringify(nextCompetitionData), input.playerId, competitionVersion, competitionSchemaVersion, ...markerBinds, ...noReceiptBinds),
    db.prepare(
      `INSERT INTO wallet_ledger
         (player_id, currency_code, amount_units, balance_after_units, operation_id, reason, reference_type, reference_id)
       SELECT ?, 'CORN', ?, ?, ?, 'dragon feeding', 'dragon', ?
        WHERE ${marker} AND ${noReceipt}
          AND EXISTS (SELECT 1 FROM player_wallets WHERE player_id = ? AND corn_units = ?)`,
    ).bind(input.playerId, -energyCost, currentCorn - energyCost, input.operationId, input.dragonId,
      ...markerBinds, ...noReceiptBinds, input.playerId, currentCorn - energyCost),
    db.prepare(
      `INSERT INTO operation_receipts (player_id, operation_id, operation_type, result_json)
       SELECT ?, ?, ?, ? WHERE ${marker}
         AND EXISTS (SELECT 1 FROM player_wallets WHERE player_id = ? AND corn_units = ?)
         AND EXISTS (SELECT 1 FROM player_dragons WHERE id = ? AND player_id = ? AND payload_json = ?)`,
    ).bind(input.playerId, input.operationId, OPERATION_TYPE, resultJson, ...markerBinds,
      input.playerId, currentCorn - energyCost, input.dragonId, input.playerId, JSON.stringify(nextPayload)),
  ]);

  if (results[1]?.meta.changes === 1) {
    if (results[2]?.meta.changes !== 1 || results[3]?.meta.changes !== 1 ||
        results[4]?.meta.changes !== 1 || results[5]?.meta.changes !== (statsSection ? 1 : 0) ||
        results[6]?.meta.changes !== (competitionSection ? 1 : 0) ||
        results[7]?.meta.changes !== 1 || results[8]?.meta.changes !== 1) {
      throw new Error('FEED_DRAGON_ATOMIC_WRITE_INVARIANT_FAILED');
    }
    return { kind: 'committed', receipt };
  }

  const racedReceipt = await findReceipt(db, input.playerId, input.operationId);
  if (racedReceipt) {
    const replayed = replayReceipt(racedReceipt, payloadHash);
    return replayed ? { kind: 'replayed', receipt: replayed } : { kind: 'operation_id_reused' };
  }
  const latest = await db.prepare(
    `SELECT state_version FROM player_state_meta WHERE player_id = ? LIMIT 1`,
  ).bind(input.playerId).first<{ state_version: number }>();
  return { kind: 'conflict', stateVersion: Number(latest?.state_version ?? 0) };
}
