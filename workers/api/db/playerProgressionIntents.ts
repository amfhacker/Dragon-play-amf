import type { D1Database } from './types.ts';
import { runPlayerMutationCoordinator, type JsonValue } from './playerMutationCoordinator.ts';

const START_BREEDING_TYPE = 'dragon.breeding.start.v1';
const UPGRADE_WITH_EGGS_TYPE = 'dragon.level.upgrade_eggs.v1';
const COMPLETE_BREEDING_TYPE = 'dragon.breeding.complete.v1';
const BREEDING_DURATION_MS = 24 * 60 * 60 * 1000;
const REQUIRED_FEEDS: Record<number, number> = { 1: 100, 2: 200, 3: 300, 4: 400, 5: 500 };
const BASE_BREEDING_COST: Record<number, number> = { 1: 150, 2: 400, 3: 900, 4: 1800 };
const RARITY_MULTIPLIER: Record<string, number> = {
  COMMON: 1,
  UNCOMMON: 2.5,
  RARE: 6,
  EPIC: 15,
  LEGENDARY: 35,
};
const RARITY_FEED_MULTIPLIER: Record<string, number> = {
  COMMON: 1,
  UNCOMMON: 1.35,
  RARE: 1.75,
  EPIC: 2.25,
  LEGENDARY: 3,
};

interface ReceiptRow {
  operation_type: string;
  result_json: string;
}

interface DragonRow {
  state_version: number;
  dragon_id: string;
  dragon_version: number;
  name: string;
  rarity: string;
  level: number;
  size_tier: string;
  slot_index: number | null;
  power_rating: number;
  payload_json: string;
  corn_units: number;
  wallet_version: number;
}

interface BreedingStateRow {
  legacy_breeding_eggs: number;
  breeding_eggs_version: number;
  lucky_eggs_version: number;
}

export interface ProgressionReceipt {
  dragonId: string;
  level: number;
  powerRating: number;
  cornCost?: number;
  breedingEggCost?: number;
  breedingEndsAt: number | null;
  luckyEggId?: string;
}

export type ProgressionResult =
  | { kind: 'committed' | 'replayed'; receipt: ProgressionReceipt }
  | { kind: 'conflict'; stateVersion: number }
  | { kind: 'operation_id_reused' }
  | { kind: 'not_found' }
  | { kind: 'not_ready' }
  | { kind: 'ineligible'; reason: 'locked_slot' | 'level_complete' | 'feeding_incomplete' | 'breeding_active' | 'not_xl' | 'insufficient_energy' | 'insufficient_breeding_eggs' | 'invalid_dragon_state' };

function isSafeInteger(value: unknown, min = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

function parsePayload(serialized: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(serialized);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function isOperationId(value: string): boolean {
  return value.length >= 16 && value.length <= 128 && /^[A-Za-z0-9._:-]+$/.test(value);
}

async function hashPayload(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function findReceipt(db: D1Database, playerId: string, operationId: string): Promise<ReceiptRow | null> {
  return db.prepare(
    `SELECT operation_type, result_json FROM operation_receipts
      WHERE player_id = ? AND operation_id = ? LIMIT 1`,
  ).bind(playerId, operationId).first<ReceiptRow>();
}

function replayReceipt(
  row: ReceiptRow | null,
  operationType: string,
  payloadHash: string,
): ProgressionResult | null {
  if (!row) return null;
  if (row.operation_type !== operationType) return { kind: 'operation_id_reused' };
  try {
    const envelope = JSON.parse(row.result_json) as Record<string, unknown>;
    const result = envelope.result as Partial<ProgressionReceipt> | undefined;
    if (envelope.coordinator !== 'player.mutation.coordinator.v1' ||
        envelope.operationType !== operationType || envelope.payloadHash !== payloadHash ||
        !result || typeof result.dragonId !== 'string' || !isSafeInteger(result.level, 1) ||
        !isSafeInteger(result.powerRating) ||
        !(result.breedingEndsAt === null || isSafeInteger(result.breedingEndsAt)) ||
        (result.cornCost !== undefined && !isSafeInteger(result.cornCost)) ||
        (result.breedingEggCost !== undefined && !isSafeInteger(result.breedingEggCost)) ||
        (result.luckyEggId !== undefined && typeof result.luckyEggId !== 'string')) {
      return { kind: 'operation_id_reused' };
    }
    return { kind: 'replayed', receipt: result as ProgressionReceipt };
  } catch {
    return { kind: 'operation_id_reused' };
  }
}

function breedingCost(level: number, rarity: string, size: string): number | null {
  const base = BASE_BREEDING_COST[level];
  const rarityMultiplier = RARITY_MULTIPLIER[rarity];
  const sizeMultiplier = size === 'XXL' ? 2.2 : size === 'XL' ? 1.5 : size === 'NORMAL' ? 1 : null;
  if (base === undefined || rarityMultiplier === undefined || sizeMultiplier === null) return null;
  return Math.max(100, Math.round(base * rarityMultiplier * sizeMultiplier));
}

function resetDragonProgress(
  payload: Record<string, unknown>,
  nextLevel: number,
  powerRating: number,
  rarity: string,
  size: string,
): Record<string, unknown> {
  const required = REQUIRED_FEEDS[nextLevel];
  const rarityMultiplier = RARITY_FEED_MULTIPLIER[rarity];
  const sizeMultiplier = size === 'XXL' ? 2.2 : size === 'XL' ? 1.5 : size === 'NORMAL' ? 1 : null;
  if (!required || rarityMultiplier === undefined || sizeMultiplier === null) {
    throw new Error('PLAYER_PROGRESSION_INVALID_NEXT_LEVEL');
  }
  return {
    ...payload,
    feedsProgress: 0,
    feedsRequired: required,
    levelFeedsCompleted: false,
    feedClicksSinceReset: 0,
    costResetEndsAt: null,
    feedCost: Math.max(1, Math.round(nextLevel * rarityMultiplier * sizeMultiplier)),
    breedingEndsAt: null,
    breedingNextLevel: null,
    lastBreedingEggAt: null,
    powerRating,
  };
}

async function currentStateVersion(db: D1Database, playerId: string): Promise<number> {
  const row = await db.prepare(
    'SELECT state_version FROM player_state_meta WHERE player_id = ? LIMIT 1',
  ).bind(playerId).first<{ state_version: number }>();
  return Number(row?.state_version ?? 0);
}

async function readDragon(db: D1Database, playerId: string, dragonId: string): Promise<DragonRow | null> {
  return db.prepare(
    `SELECT COALESCE(m.state_version, 0) AS state_version,
            d.id AS dragon_id, d.dragon_version, d.name, d.rarity, d.level,
            d.size_tier, d.slot_index, d.power_rating, d.payload_json,
            w.corn_units, w.wallet_version
       FROM players p
       JOIN player_wallets w ON w.player_id = p.id
       JOIN player_dragons d ON d.player_id = p.id
       LEFT JOIN player_state_meta m ON m.player_id = p.id
      WHERE p.id = ? AND p.status = 'ACTIVE' AND d.id = ?
      LIMIT 1`,
  ).bind(playerId, dragonId).first<DragonRow>();
}

function lockedSlot(row: DragonRow): boolean {
  // Purchased slot unlocks are not canonical in D1 yet; only the three default slots are writable.
  return !Number.isSafeInteger(row.slot_index) || Number(row.slot_index) < 0 || Number(row.slot_index) >= 3;
}

function isDragonStateVersioned(row: DragonRow): boolean {
  return isSafeInteger(Number(row.dragon_version), 1) && isSafeInteger(Number(row.wallet_version), 1) &&
    isSafeInteger(Number(row.power_rating)) && isSafeInteger(Number(row.level), 1);
}

export async function startPlayerDragonBreeding(
  db: D1Database,
  input: { playerId: string; dragonId: string; operationId: string; expectedStateVersion: number },
  now = Date.now(),
): Promise<ProgressionResult> {
  if (!input.playerId || input.playerId.length > 80 || !input.dragonId || input.dragonId.length > 100 ||
      !isOperationId(input.operationId) || !isSafeInteger(input.expectedStateVersion) || !isSafeInteger(now)) {
    return { kind: 'ineligible', reason: 'invalid_dragon_state' };
  }
  const payloadHash = await hashPayload({ operationType: START_BREEDING_TYPE, dragonId: input.dragonId, expectedStateVersion: input.expectedStateVersion });
  const replay = replayReceipt(await findReceipt(db, input.playerId, input.operationId), START_BREEDING_TYPE, payloadHash);
  if (replay) return replay;

  const row = await readDragon(db, input.playerId, input.dragonId);
  if (!row) return { kind: 'not_found' };
  if (Number(row.state_version) !== input.expectedStateVersion) {
    return { kind: 'conflict', stateVersion: Number(row.state_version) };
  }
  if (!isDragonStateVersioned(row)) return { kind: 'ineligible', reason: 'invalid_dragon_state' };
  if (lockedSlot(row)) return { kind: 'ineligible', reason: 'locked_slot' };
  if (row.level >= 5) return { kind: 'ineligible', reason: 'level_complete' };

  const payload = parsePayload(row.payload_json);
  const feedsProgress = payload ? Number(payload.feedsProgress ?? 0) : NaN;
  const feedsRequired = payload ? Number(payload.feedsRequired ?? REQUIRED_FEEDS[row.level]) : NaN;
  const endsAt = payload ? Number(payload.breedingEndsAt ?? 0) : NaN;
  if (!payload || !Number.isSafeInteger(feedsProgress) || !Number.isSafeInteger(feedsRequired) ||
      feedsRequired !== REQUIRED_FEEDS[row.level] || feedsProgress < feedsRequired ||
      !Number.isSafeInteger(endsAt) || endsAt < 0) {
    return { kind: 'ineligible', reason: 'feeding_incomplete' };
  }
  if (endsAt > 0) return { kind: 'ineligible', reason: 'breeding_active' };
  const cost = breedingCost(row.level, row.rarity, row.size_tier);
  const corn = Number(row.corn_units);
  if (cost === null || !Number.isSafeInteger(corn) || corn < 0) {
    return { kind: 'ineligible', reason: 'invalid_dragon_state' };
  }
  if (corn < cost) return { kind: 'ineligible', reason: 'insufficient_energy' };

  const nextEndsAt = now + BREEDING_DURATION_MS;
  const nextPayload = { ...payload, breedingEndsAt: nextEndsAt, breedingNextLevel: row.level + 1, lastBreedingEggAt: null };
  const receipt: ProgressionReceipt = {
    dragonId: row.dragon_id,
    level: row.level,
    powerRating: row.power_rating,
    cornCost: cost,
    breedingEndsAt: nextEndsAt,
  };
  const walletDomain = `wallet:${input.playerId}`;
  const dragonDomain = `dragon:${input.dragonId}`;
  try {
    const outcome = await runPlayerMutationCoordinator(db, {
      playerId: input.playerId,
      operationId: input.operationId,
      operationType: START_BREEDING_TYPE,
      payloadHash,
      result: receipt as unknown as JsonValue,
      expectedPlayerStateVersion: input.expectedStateVersion,
      expectedVersions: { [walletDomain]: Number(row.wallet_version), [dragonDomain]: Number(row.dragon_version) },
      domainVersionsAfter: { [walletDomain]: Number(row.wallet_version) + 1, [dragonDomain]: Number(row.dragon_version) + 1 },
      writes: [
        {
          domain: walletDomain,
          statement: db.prepare(
            `UPDATE player_wallets SET corn_units = corn_units - ?, wallet_version = wallet_version + 1,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              WHERE player_id = ? AND wallet_version = ? AND corn_units >= ?`,
          ).bind(cost, input.playerId, row.wallet_version, cost),
          expectedChanges: 1,
        },
        {
          domain: dragonDomain,
          statement: db.prepare(
            `UPDATE player_dragons SET payload_json = ?, dragon_version = dragon_version + 1,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              WHERE player_id = ? AND id = ? AND dragon_version = ?`,
          ).bind(JSON.stringify(nextPayload), input.playerId, input.dragonId, row.dragon_version),
          expectedChanges: 1,
        },
        {
          domain: walletDomain,
          statement: db.prepare(
            `INSERT INTO wallet_ledger
               (player_id, currency_code, amount_units, balance_after_units, operation_id, reason, reference_type, reference_id)
             SELECT ?, 'CORN', ?, ?, ?, 'dragon breeding gate', 'dragon', ?
              WHERE EXISTS (SELECT 1 FROM player_wallets WHERE player_id = ? AND corn_units = ? AND wallet_version = ?)`,
          ).bind(input.playerId, -cost, corn - cost, input.operationId, input.dragonId,
            input.playerId, corn - cost, Number(row.wallet_version) + 1),
          expectedChanges: 1,
        },
      ],
    });
    return outcome.kind === 'operation_id_reused'
      ? outcome
      : { kind: outcome.kind, receipt: outcome.result as unknown as ProgressionReceipt };
  } catch (error) {
    const latestStateVersion = await currentStateVersion(db, input.playerId);
    if (latestStateVersion !== input.expectedStateVersion) return { kind: 'conflict', stateVersion: latestStateVersion };
    throw new Error('PLAYER_BREEDING_START_TRANSIENT_FAILURE', { cause: error });
  }
}

export async function upgradePlayerDragonWithBreedingEggs(
  db: D1Database,
  input: { playerId: string; dragonId: string; operationId: string; expectedStateVersion: number },
  now = Date.now(),
): Promise<ProgressionResult> {
  if (!input.playerId || input.playerId.length > 80 || !input.dragonId || input.dragonId.length > 100 ||
      !isOperationId(input.operationId) || !isSafeInteger(input.expectedStateVersion) || !isSafeInteger(now)) {
    return { kind: 'ineligible', reason: 'invalid_dragon_state' };
  }
  const payloadHash = await hashPayload({ operationType: UPGRADE_WITH_EGGS_TYPE, dragonId: input.dragonId, expectedStateVersion: input.expectedStateVersion });
  const replay = replayReceipt(await findReceipt(db, input.playerId, input.operationId), UPGRADE_WITH_EGGS_TYPE, payloadHash);
  if (replay) return replay;

  const row = await readDragon(db, input.playerId, input.dragonId);
  if (!row) return { kind: 'not_found' };
  if (Number(row.state_version) !== input.expectedStateVersion) return { kind: 'conflict', stateVersion: Number(row.state_version) };
  if (!isDragonStateVersioned(row)) return { kind: 'ineligible', reason: 'invalid_dragon_state' };
  if (lockedSlot(row)) return { kind: 'ineligible', reason: 'locked_slot' };
  if (row.level >= 5) return { kind: 'ineligible', reason: 'level_complete' };
  if (row.size_tier !== 'XL' && row.size_tier !== 'XXL') return { kind: 'ineligible', reason: 'not_xl' };

  const breedingState = await db.prepare(
    `SELECT legacy_breeding_eggs, breeding_eggs_version
       FROM player_breeding_state WHERE player_id = ? LIMIT 1`,
  ).bind(input.playerId).first<{ legacy_breeding_eggs: number; breeding_eggs_version: number }>();
  if (!breedingState || !isSafeInteger(Number(breedingState.legacy_breeding_eggs)) ||
      !isSafeInteger(Number(breedingState.breeding_eggs_version), 1)) return { kind: 'not_ready' };
  const cost = row.level * (row.size_tier === 'XXL' ? 8 : 4);
  if (breedingState.legacy_breeding_eggs < cost) return { kind: 'ineligible', reason: 'insufficient_breeding_eggs' };

  const payload = parsePayload(row.payload_json);
  if (!payload) return { kind: 'ineligible', reason: 'invalid_dragon_state' };
  const nextLevel = Math.min(5, row.level + 1);
  const nextPower = Number(row.power_rating) + 30 + nextLevel * 15;
  if (!isSafeInteger(nextPower)) return { kind: 'ineligible', reason: 'invalid_dragon_state' };
  const nextPayload = resetDragonProgress(payload, nextLevel, nextPower, row.rarity, row.size_tier);
  const receipt: ProgressionReceipt = {
    dragonId: row.dragon_id,
    level: nextLevel,
    powerRating: nextPower,
    breedingEggCost: cost,
    breedingEndsAt: null,
  };
  const dragonDomain = `dragon:${input.dragonId}`;
  const eggsDomain = `breedingEggs:${input.playerId}`;
  try {
    const outcome = await runPlayerMutationCoordinator(db, {
      playerId: input.playerId,
      operationId: input.operationId,
      operationType: UPGRADE_WITH_EGGS_TYPE,
      payloadHash,
      result: receipt as unknown as JsonValue,
      expectedPlayerStateVersion: input.expectedStateVersion,
      expectedVersions: {
        [dragonDomain]: Number(row.dragon_version),
        [eggsDomain]: Number(breedingState.breeding_eggs_version),
      },
      domainVersionsAfter: {
        [dragonDomain]: Number(row.dragon_version) + 1,
        [eggsDomain]: Number(breedingState.breeding_eggs_version) + 1,
      },
      writes: [
        {
          domain: dragonDomain,
          statement: db.prepare(
            `UPDATE player_dragons SET level = ?, power_rating = ?, payload_json = ?,
                    dragon_version = dragon_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              WHERE player_id = ? AND id = ? AND dragon_version = ?`,
          ).bind(nextLevel, nextPower, JSON.stringify(nextPayload), input.playerId, input.dragonId, row.dragon_version),
          expectedChanges: 1,
        },
        {
          domain: eggsDomain,
          statement: db.prepare(
            `UPDATE player_breeding_state
                SET legacy_breeding_eggs = legacy_breeding_eggs - ?, breeding_eggs_version = breeding_eggs_version + 1,
                    updated_at = ?
              WHERE player_id = ? AND breeding_eggs_version = ? AND legacy_breeding_eggs >= ?`,
          ).bind(cost, now, input.playerId, breedingState.breeding_eggs_version, cost),
          expectedChanges: 1,
        },
      ],
    });
    return outcome.kind === 'operation_id_reused'
      ? outcome
      : { kind: outcome.kind, receipt: outcome.result as unknown as ProgressionReceipt };
  } catch (error) {
    const latestStateVersion = await currentStateVersion(db, input.playerId);
    if (latestStateVersion !== input.expectedStateVersion) return { kind: 'conflict', stateVersion: latestStateVersion };
    throw new Error('PLAYER_DRAGON_EGG_UPGRADE_TRANSIENT_FAILURE', { cause: error });
  }
}

export async function completePlayerDragonBreeding(
  db: D1Database,
  input: { playerId: string; dragonId: string },
  now = Date.now(),
): Promise<ProgressionResult> {
  if (!input.playerId || input.playerId.length > 80 || !input.dragonId || input.dragonId.length > 100 || !isSafeInteger(now)) {
    return { kind: 'ineligible', reason: 'invalid_dragon_state' };
  }
  const row = await readDragon(db, input.playerId, input.dragonId);
  if (!row) return { kind: 'not_found' };
  if (!isDragonStateVersioned(row)) return { kind: 'ineligible', reason: 'invalid_dragon_state' };
  const payload = parsePayload(row.payload_json);
  const endsAt = payload ? Number(payload.breedingEndsAt) : NaN;
  const scheduledLevel = payload
    ? payload.breedingNextLevel === null || payload.breedingNextLevel === undefined
      ? Number(row.level) + 1
      : Number(payload.breedingNextLevel)
    : NaN;
  if (!payload || !isSafeInteger(endsAt, 1) || !isSafeInteger(scheduledLevel, 1) || scheduledLevel > 5) {
    return { kind: 'not_ready' };
  }
  if (now < endsAt) return { kind: 'not_ready' };

  const breedingState = await db.prepare(
    `SELECT lucky_eggs_version FROM player_breeding_state WHERE player_id = ? LIMIT 1`,
  ).bind(input.playerId).first<{ lucky_eggs_version: number }>();
  if (!breedingState || !isSafeInteger(Number(breedingState.lucky_eggs_version), 1)) return { kind: 'not_ready' };

  const operationKey = await hashPayload({ playerId: input.playerId, dragonId: input.dragonId, endsAt });
  const operationId = `breed.complete.${operationKey}`;
  const payloadHash = await hashPayload({ operationType: COMPLETE_BREEDING_TYPE, dragonId: input.dragonId, endsAt });
  const replay = replayReceipt(await findReceipt(db, input.playerId, operationId), COMPLETE_BREEDING_TYPE, payloadHash);
  if (replay) return replay;

  const nextLevel = Math.min(5, scheduledLevel);
  const nextPower = Number(row.power_rating) + 30 + nextLevel * 15;
  if (!isSafeInteger(nextPower)) return { kind: 'ineligible', reason: 'invalid_dragon_state' };
  const nextPayload = resetDragonProgress(payload, nextLevel, nextPower, row.rarity, row.size_tier);
  const luckyEggId = `lbe.${operationKey}`;
  const receipt: ProgressionReceipt = {
    dragonId: row.dragon_id,
    level: nextLevel,
    powerRating: nextPower,
    breedingEndsAt: null,
    luckyEggId,
  };
  const dragonDomain = `dragon:${input.dragonId}`;
  const eggsDomain = `luckyEggs:${input.playerId}`;
  try {
    const outcome = await runPlayerMutationCoordinator(db, {
      playerId: input.playerId,
      operationId,
      operationType: COMPLETE_BREEDING_TYPE,
      payloadHash,
      result: receipt as unknown as JsonValue,
      expectedVersions: {
        [dragonDomain]: Number(row.dragon_version),
        [eggsDomain]: Number(breedingState.lucky_eggs_version),
      },
      domainVersionsAfter: {
        [dragonDomain]: Number(row.dragon_version) + 1,
        [eggsDomain]: Number(breedingState.lucky_eggs_version) + 1,
      },
      writes: [
        {
          domain: dragonDomain,
          statement: db.prepare(
            `UPDATE player_dragons SET level = ?, power_rating = ?, payload_json = ?,
                    dragon_version = dragon_version + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
              WHERE player_id = ? AND id = ? AND dragon_version = ?
                AND CAST(json_extract(payload_json, '$.breedingEndsAt') AS INTEGER) = ?`,
          ).bind(nextLevel, nextPower, JSON.stringify(nextPayload), input.playerId, input.dragonId, row.dragon_version, endsAt),
          expectedChanges: 1,
        },
        {
          domain: eggsDomain,
          statement: db.prepare(
            `UPDATE player_breeding_state SET lucky_eggs_version = lucky_eggs_version + 1,
                    updated_at = ?
              WHERE player_id = ? AND lucky_eggs_version = ?`,
          ).bind(now, input.playerId, breedingState.lucky_eggs_version),
          expectedChanges: 1,
        },
        {
          domain: eggsDomain,
          statement: db.prepare(
            `INSERT INTO player_lucky_breeding_eggs (player_id, egg_id, parent_rarity, parent_name, earned_at)
             SELECT ?, ?, ?, ?, ?
              WHERE EXISTS (SELECT 1 FROM player_dragons WHERE player_id = ? AND id = ? AND dragon_version = ?)
                AND EXISTS (SELECT 1 FROM player_breeding_state WHERE player_id = ? AND lucky_eggs_version = ?)`,
          ).bind(input.playerId, luckyEggId, row.rarity, row.name, now, input.playerId, input.dragonId,
            Number(row.dragon_version) + 1, input.playerId, Number(breedingState.lucky_eggs_version) + 1),
          expectedChanges: 1,
        },
      ],
    });
    return outcome.kind === 'operation_id_reused'
      ? outcome
      : { kind: outcome.kind, receipt: outcome.result as unknown as ProgressionReceipt };
  } catch (error) {
    const priorAfterRace = replayReceipt(await findReceipt(db, input.playerId, operationId), COMPLETE_BREEDING_TYPE, payloadHash);
    if (priorAfterRace) return priorAfterRace;
    throw new Error('PLAYER_BREEDING_COMPLETION_TRANSIENT_FAILURE', { cause: error });
  }
}

export async function listMaturedPlayerBreeding(
  db: D1Database,
  now = Date.now(),
  limit = 100,
): Promise<Array<{ playerId: string; dragonId: string }>> {
  if (!isSafeInteger(now) || !isSafeInteger(limit, 1) || limit > 100) throw new Error('INVALID_BREEDING_SCAN_LIMIT');
  const result = await db.prepare(
    `SELECT d.player_id AS playerId, d.id AS dragonId
       FROM player_dragons d
      WHERE json_type(d.payload_json, '$.breedingEndsAt') IN ('integer', 'real')
        AND CAST(json_extract(d.payload_json, '$.breedingEndsAt') AS INTEGER) <= ?
      ORDER BY CAST(json_extract(d.payload_json, '$.breedingEndsAt') AS INTEGER), d.player_id, d.id
      LIMIT ?`,
  ).bind(now, limit).all<{ playerId: string; dragonId: string }>();
  if (!result.success) throw new Error('PLAYER_BREEDING_SCAN_FAILED');
  return result.results ?? [];
}
