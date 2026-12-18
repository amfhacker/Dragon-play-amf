import type { D1Database } from './types.ts';
import { runPlayerMutationCoordinator, type CoordinatedDomainWrite } from './playerMutationCoordinator.ts';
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
  wallet_version: number;
  dragon_id: string;
  name: string;
  skin: string;
  rarity: string;
  level: number;
  size_tier: string;
  collection_kind: 'ROSTER' | 'CUSTOMIZED_VAULT' | 'UNCLASSIFIED';
  slot_index: number | null;
  payload_json: string;
  dragon_version: number;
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
    const stored = parseObject(row.result_json);
    if (!stored) return null;
    let receiptData = stored;
    if (stored.coordinator !== undefined) {
      const validVersionMap = (value: unknown): boolean => value !== null && typeof value === 'object' &&
        !Array.isArray(value) && Object.entries(value).every(([domain, version]) =>
          domain.length > 0 && domain.length <= 80 && Number.isSafeInteger(version) && Number(version) >= 0,
        );
      if (stored.coordinator !== 'player.mutation.coordinator.v1' ||
          stored.operationType !== OPERATION_TYPE || stored.payloadHash !== payloadHash ||
          !validVersionMap(stored.domainVersionsBefore) || !validVersionMap(stored.domainVersionsAfter)) return null;
      const result = stored.result;
      if (!result || typeof result !== 'object' || Array.isArray(result)) return null;
      receiptData = result as Record<string, unknown>;
    }
    const receipt = receiptData as Partial<FeedReceipt>;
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
    `SELECT COALESCE(m.state_version, 0) AS state_version, w.corn_units, w.wallet_version,
            d.id AS dragon_id, d.name, d.skin, d.rarity, d.level, d.size_tier, d.collection_kind,
            d.slot_index, d.payload_json, d.dragon_version
       FROM players p
       JOIN player_wallets w ON w.player_id = p.id
       JOIN player_dragons d ON d.player_id = p.id
       LEFT JOIN player_state_meta m ON m.player_id = p.id
      WHERE p.id = ? AND p.status = 'ACTIVE' AND d.id = ?
      LIMIT 1`,
  ).bind(input.playerId, input.dragonId).first<FeedRow>();
  if (!row) return { kind: 'not_found' };
  const walletVersion = integer(row.wallet_version, -1);
  const dragonVersion = integer(row.dragon_version, -1);
  if (walletVersion === null || walletVersion < 1 || dragonVersion === null || dragonVersion < 1) {
    return { kind: 'invalid_dragon_state' };
  }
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
  const statsVersion = statsSection?.state_version ?? 0;
  const competitionVersion = competitionSection?.state_version ?? 0;
  const statsSchemaVersion = statsSection?.schema_version ?? 0;
  const competitionSchemaVersion = competitionSection?.schema_version ?? 0;
  const walletDomain = `wallet:${input.playerId}`;
  const dragonDomain = `dragon:${input.dragonId}`;
  const progressDomain = `feedProgress:${input.playerId}`;
  const expectedVersions: Record<string, number> = {
    [walletDomain]: walletVersion,
    [dragonDomain]: dragonVersion,
    [progressDomain]: progressVersion,
  };
  const domainVersionsAfter: Record<string, number> = {
    ...expectedVersions,
    [walletDomain]: walletVersion + 1,
    [dragonDomain]: dragonVersion + 1,
    [progressDomain]: progressVersion + 1,
  };
  const writes: CoordinatedDomainWrite[] = [
    {
      domain: walletDomain,
      statement: db.prepare(
        `UPDATE player_wallets SET corn_units = corn_units - ?, wallet_version = wallet_version + 1,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE player_id = ? AND wallet_version = ? AND corn_units >= ?`,
      ).bind(energyCost, input.playerId, walletVersion, energyCost),
      expectedChanges: 1,
    },
    {
      domain: dragonDomain,
      statement: db.prepare(
        `UPDATE player_dragons SET payload_json = ?, dragon_version = dragon_version + 1,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE id = ? AND player_id = ? AND dragon_version = ?`,
      ).bind(JSON.stringify(nextPayload), input.dragonId, input.playerId, dragonVersion),
      expectedChanges: 1,
    },
    {
      domain: progressDomain,
      statement: db.prepare(
        `INSERT INTO player_feed_progress
           (player_id, progress_version, total_feeds, hearts, battle_pass_xp)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(player_id) DO UPDATE SET
           progress_version = excluded.progress_version, total_feeds = excluded.total_feeds,
           hearts = excluded.hearts, battle_pass_xp = excluded.battle_pass_xp,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE player_feed_progress.progress_version = ?`,
      ).bind(input.playerId, progressVersion + 1, totalFeeds + 1, hearts + heartsGain,
        battlePassXp + battlePassXpGain, progressVersion),
      expectedChanges: 1,
    },
  ];
  if (statsSection && nextStatsData) {
    const projectionDomain = 'projection:stats';
    expectedVersions[projectionDomain] = statsVersion;
    domainVersionsAfter[projectionDomain] = statsVersion + 1;
    writes.push({
      domain: projectionDomain,
      statement: db.prepare(
        `UPDATE player_state_sections
            SET state_version = state_version + 1, schema_version = ?, data_json = ?,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE player_id = ? AND section_key = 'stats' AND state_version = ? AND schema_version = ?`,
      ).bind(statsSchemaVersion, JSON.stringify(nextStatsData), input.playerId, statsVersion, statsSchemaVersion),
      expectedChanges: 1,
    });
  }
  if (competitionSection && nextCompetitionData) {
    const projectionDomain = 'projection:competition';
    expectedVersions[projectionDomain] = competitionVersion;
    domainVersionsAfter[projectionDomain] = competitionVersion + 1;
    writes.push({
      domain: projectionDomain,
      statement: db.prepare(
        `UPDATE player_state_sections
            SET state_version = state_version + 1, schema_version = ?, data_json = ?,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE player_id = ? AND section_key = 'competition' AND state_version = ? AND schema_version = ?`,
      ).bind(competitionSchemaVersion, JSON.stringify(nextCompetitionData), input.playerId, competitionVersion, competitionSchemaVersion),
      expectedChanges: 1,
    });
  }
  writes.push({
    domain: walletDomain,
    statement: db.prepare(
      `INSERT INTO wallet_ledger
         (player_id, currency_code, amount_units, balance_after_units, operation_id, reason, reference_type, reference_id)
       SELECT ?, 'CORN', ?, ?, ?, 'dragon feeding', 'dragon', ?
        WHERE EXISTS (
          SELECT 1 FROM player_wallets
           WHERE player_id = ? AND corn_units = ? AND wallet_version = ?
        )`,
    ).bind(input.playerId, -energyCost, currentCorn - energyCost, input.operationId, input.dragonId,
      input.playerId, currentCorn - energyCost, walletVersion + 1),
    expectedChanges: 1,
  });

  const coordinatorResult = {
    ...receipt,
    wallet: { ...receipt.wallet },
    dragon: { ...receipt.dragon },
    progress: { ...receipt.progress },
  };
  let outcome;
  try {
    outcome = await runPlayerMutationCoordinator(db, {
      playerId: input.playerId,
      operationId: input.operationId,
      operationType: OPERATION_TYPE,
      payloadHash,
      result: coordinatorResult,
      expectedPlayerStateVersion: input.expectedStateVersion,
      expectedVersions,
      domainVersionsAfter,
      writes,
    });
  } catch (error) {
    const [latestMeta, latestWallet, latestDragon, latestProgress, latestStats, latestCompetition] = await Promise.all([
      db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ? LIMIT 1')
        .bind(input.playerId).first<{ state_version: number }>(),
      db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ? LIMIT 1')
        .bind(input.playerId).first<{ wallet_version: number }>(),
      db.prepare('SELECT dragon_version FROM player_dragons WHERE player_id = ? AND id = ? LIMIT 1')
        .bind(input.playerId, input.dragonId).first<{ dragon_version: number }>(),
      readFeedProgress(db, input.playerId),
      readSection(db, input.playerId, 'stats'),
      readSection(db, input.playerId, 'competition'),
    ]);
    const latestStateVersion = Number(latestMeta?.state_version ?? 0);
    const sectionToken = (section: SectionRow | null): string | null => section
      ? `${section.state_version}:${section.schema_version}`
      : null;
    const expectedStatsToken = sectionToken(statsSection);
    const expectedCompetitionToken = sectionToken(competitionSection);
    const changedSinceRead = latestStateVersion !== input.expectedStateVersion ||
      Number(latestWallet?.wallet_version ?? 0) !== walletVersion ||
      Number(latestDragon?.dragon_version ?? 0) !== dragonVersion ||
      Number(latestProgress?.progress_version ?? 0) !== progressVersion ||
      sectionToken(latestStats) !== expectedStatsToken ||
      sectionToken(latestCompetition) !== expectedCompetitionToken;
    if (changedSinceRead) return { kind: 'conflict', stateVersion: latestStateVersion };
    throw error;
  }
  if (outcome.kind === 'operation_id_reused') return { kind: 'operation_id_reused' };
  return { kind: outcome.kind, receipt: outcome.result as FeedReceipt };
}
