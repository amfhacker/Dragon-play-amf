import type { D1Database, D1PreparedStatement } from './types.ts';
import { readPlayerEggBoard } from './playerEggBoard.ts';
import { runPlayerMutationCoordinator } from './playerMutationCoordinator.ts';
import { isCanonicalPlayerSection } from './playerSectionSchemas.ts';
import { applySoftCapDamping, getEnergySoftCap } from '../../../src/utils/economyEngine.ts';
import { EGG_ITEM_META } from '../../../src/data/eggItemCatalog.ts';

const OPERATION_TYPE = 'egg-board.move.v1';
const MOVE_OR_MERGE_OPERATION_TYPE = 'egg.move_or_merge.v1';
const COORDINATOR_RECEIPT_TYPE = 'player.mutation.coordinator.v1';
const CELL_COUNT = 30;

export interface EggBoardMoveReceipt {
  boardVersion: number;
  fromIndex: number;
  toIndex: number;
}

export type EggBoardMoveResult =
  | { kind: 'moved' | 'replayed'; receipt: EggBoardMoveReceipt }
  | { kind: 'conflict'; boardVersion: number }
  | { kind: 'operation_id_reused' }
  | { kind: 'board_not_ready' }
  | { kind: 'invalid_request' }
  | { kind: 'invalid_move'; reason: 'same_cell' | 'source_empty_or_locked' | 'target_locked' | 'merge_requires_separate_intent' };

export interface EggMoveOrMergeReceipt {
  boardVersion: number;
  mergeProgressVersion: number;
  fromIndex: number;
  toIndex: number;
  resultItem: string;
}

export type EggMoveOrMergeResult =
  | { kind: 'merged' | 'replayed'; receipt: EggMoveOrMergeReceipt }
  | { kind: 'conflict'; boardVersion: number; mergeProgressVersion: number }
  | { kind: 'operation_id_reused' }
  | { kind: 'board_not_ready' }
  | { kind: 'merge_progress_not_ready' }
  | { kind: 'invalid_request' }
  | { kind: 'invalid_move'; reason: 'same_cell' | 'source_empty_or_locked' | 'target_locked' | 'items_not_matching' | 'no_next_tier' };

interface ReceiptRow {
  operation_type: unknown;
  result_json: unknown;
}

interface StoredReceipt extends EggBoardMoveReceipt {
  payloadHash: string;
}

function isSafeIntegerAtLeast(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

function isCellIndex(value: unknown): value is number {
  return isSafeIntegerAtLeast(value, 0) && value < CELL_COUNT;
}

function isMoveReceipt(value: unknown): value is EggBoardMoveReceipt {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const receipt = value as Partial<EggBoardMoveReceipt>;
  return isSafeIntegerAtLeast(receipt.boardVersion, 1) &&
    isCellIndex(receipt.fromIndex) && isCellIndex(receipt.toIndex);
}

async function hashPayload(payload: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function findReceipt(db: D1Database, playerId: string, operationId: string): Promise<ReceiptRow | null> {
  return db.prepare(
    `SELECT operation_type, result_json
       FROM operation_receipts
      WHERE player_id = ? AND operation_id = ?
      LIMIT 1`,
  ).bind(playerId, operationId).first<ReceiptRow>();
}

function parseReceipt(row: ReceiptRow | null): StoredReceipt | null {
  if (!row || row.operation_type !== OPERATION_TYPE || typeof row.result_json !== 'string') return null;
  try {
    const raw = JSON.parse(row.result_json) as Record<string, unknown>;
    if (raw.coordinator === COORDINATOR_RECEIPT_TYPE) {
      if (typeof raw.payloadHash !== 'string' || !/^[0-9a-f]{64}$/.test(raw.payloadHash) ||
          !raw.domainVersionsBefore || typeof raw.domainVersionsBefore !== 'object' ||
          !raw.domainVersionsAfter || typeof raw.domainVersionsAfter !== 'object' ||
          !isMoveReceipt(raw.result)) return null;
      return { ...raw.result, payloadHash: raw.payloadHash } as StoredReceipt;
    }

    // Accept receipts written by the earlier local-only intent format during rollout.
    const legacy = raw as Partial<StoredReceipt>;
    if (
      typeof legacy.payloadHash !== 'string' || !/^[0-9a-f]{64}$/.test(legacy.payloadHash) ||
      !isMoveReceipt(legacy)
    ) return null;
    return legacy as StoredReceipt;
  } catch {
    return null;
  }
}

/**
 * Moves an item into an empty unlocked cell or swaps it with a different item.
 * Equal-item merges use the separate narrow moveOrMergePlayerEggCell intent below.
 * The caller must derive playerId from a verified server session; this helper is not an HTTP route.
 */
export async function movePlayerEggCell(
  db: D1Database,
  input: {
    playerId: string;
    operationId: string;
    expectedBoardVersion: number;
    fromIndex: number;
    toIndex: number;
    now?: number;
  },
): Promise<EggBoardMoveResult> {
  if (
    typeof input.playerId !== 'string' || input.playerId.length === 0 ||
    typeof input.operationId !== 'string' || input.operationId.length < 16 || input.operationId.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/.test(input.operationId) ||
    !isSafeIntegerAtLeast(input.expectedBoardVersion, 0) || input.expectedBoardVersion === Number.MAX_SAFE_INTEGER ||
    !isCellIndex(input.fromIndex) || !isCellIndex(input.toIndex) ||
    (input.now !== undefined && !isSafeIntegerAtLeast(input.now, 0))
  ) return { kind: 'invalid_request' };

  const payloadHash = await hashPayload(JSON.stringify({
    operationType: OPERATION_TYPE,
    expectedBoardVersion: input.expectedBoardVersion,
    fromIndex: input.fromIndex,
    toIndex: input.toIndex,
  }));
  const priorReceiptRow = await findReceipt(db, input.playerId, input.operationId);
  if (priorReceiptRow) {
    const priorReceipt = parseReceipt(priorReceiptRow);
    if (!priorReceipt || priorReceipt.payloadHash !== payloadHash) return { kind: 'operation_id_reused' };
    const { boardVersion, fromIndex, toIndex } = priorReceipt;
    return { kind: 'replayed', receipt: { boardVersion, fromIndex, toIndex } };
  }

  const board = await readPlayerEggBoard(db, input.playerId);
  if (board.status !== 'ready' || !board.snapshot) return { kind: 'board_not_ready' };
  if (board.snapshot.boardVersion !== input.expectedBoardVersion) {
    return { kind: 'conflict', boardVersion: board.snapshot.boardVersion };
  }
  if (input.fromIndex === input.toIndex) return { kind: 'invalid_move', reason: 'same_cell' };

  const source = board.snapshot.grid[input.fromIndex];
  const target = board.snapshot.grid[input.toIndex];
  if (!source || source.locked || !source.item) return { kind: 'invalid_move', reason: 'source_empty_or_locked' };
  if (!target || target.locked) return { kind: 'invalid_move', reason: 'target_locked' };
  if (target.item && target.item === source.item) {
    return { kind: 'invalid_move', reason: 'merge_requires_separate_intent' };
  }

  const nextVersion = input.expectedBoardVersion + 1;
  const now = input.now ?? Date.now();
  const nextSourceItem = target.item;
  const nextTargetItem = source.item;
  const operationMarker = `EXISTS (
    SELECT 1 FROM player_state_meta
     WHERE player_id = ? AND last_operation_id = ? AND last_payload_hash = ?
  )`;
  const markerBinds = [input.playerId, input.operationId, payloadHash] as const;

  const boardWrite: D1PreparedStatement = db.prepare(
    `UPDATE player_egg_boards
        SET board_version = board_version + 1, updated_at = ?
      WHERE player_id = ? AND schema_version = 1 AND board_version = ?
        AND ${operationMarker}
        AND NOT EXISTS (SELECT 1 FROM operation_receipts WHERE player_id = ? AND operation_id = ?)
        AND EXISTS (
          SELECT 1 FROM player_egg_cells
           WHERE player_id = ? AND cell_index = ? AND item_type IS ? AND locked = 0
        )
        AND EXISTS (
          SELECT 1 FROM player_egg_cells
           WHERE player_id = ? AND cell_index = ? AND item_type IS ? AND locked = 0
        )`,
  ).bind(
    now, input.playerId, input.expectedBoardVersion,
    ...markerBinds,
    input.playerId, input.operationId,
    input.playerId, input.fromIndex, source.item,
    input.playerId, input.toIndex, target.item,
  );
  const cellsWrite: D1PreparedStatement = db.prepare(
    `UPDATE player_egg_cells
        SET item_type = CASE cell_index WHEN ? THEN ? WHEN ? THEN ? ELSE item_type END
      WHERE player_id = ? AND cell_index IN (?, ?)
        AND EXISTS (
          SELECT 1 FROM player_egg_boards WHERE player_id = ? AND board_version = ?
        )
        AND ${operationMarker}`,
  ).bind(
    input.fromIndex, nextSourceItem, input.toIndex, nextTargetItem,
    input.playerId, input.fromIndex, input.toIndex, input.playerId, nextVersion, ...markerBinds,
  );

  let outcome;
  try {
    outcome = await runPlayerMutationCoordinator(db, {
      playerId: input.playerId,
      operationId: input.operationId,
      operationType: OPERATION_TYPE,
      payloadHash,
      result: { boardVersion: nextVersion, fromIndex: input.fromIndex, toIndex: input.toIndex },
      expectedVersions: { eggBoard: input.expectedBoardVersion },
      domainVersionsAfter: { eggBoard: nextVersion },
      writes: [
        { domain: 'eggBoard', statement: boardWrite, expectedChanges: 1 },
        { domain: 'eggBoard', statement: cellsWrite, expectedChanges: 2 },
      ],
    });
  } catch (error) {
    const receiptAfterFailure = await findReceipt(db, input.playerId, input.operationId);
    if (receiptAfterFailure) {
      const priorReceipt = parseReceipt(receiptAfterFailure);
      if (!priorReceipt || priorReceipt.payloadHash !== payloadHash) return { kind: 'operation_id_reused' };
      const { boardVersion, fromIndex, toIndex } = priorReceipt;
      return { kind: 'replayed', receipt: { boardVersion, fromIndex, toIndex } };
    }
    const latestAfterFailure = await readPlayerEggBoard(db, input.playerId);
    if (latestAfterFailure.status === 'ready' && latestAfterFailure.snapshot &&
        latestAfterFailure.snapshot.boardVersion !== input.expectedBoardVersion) {
      return { kind: 'conflict', boardVersion: latestAfterFailure.snapshot.boardVersion };
    }
    throw error;
  }

  if (outcome.kind === 'operation_id_reused') return { kind: 'operation_id_reused' };
  if (!isMoveReceipt(outcome.result)) throw new Error('EGG_BOARD_MOVE_RECEIPT_INVALID');
  const receipt = {
    boardVersion: outcome.result.boardVersion,
    fromIndex: outcome.result.fromIndex,
    toIndex: outcome.result.toIndex,
  };
  return outcome.kind === 'replayed'
    ? { kind: 'replayed', receipt }
    : { kind: 'moved', receipt };
}

/**
 * Performs the deliberately narrow manual-merge contract: board cells plus
 * player_merge_progress only. No booster, wallet, pass, task, alliance, Fortune,
 * or modifier state is read or written by this intent.
 */
export async function moveOrMergePlayerEggCell(
  db: D1Database,
  input: {
    playerId: string;
    operationId: string;
    expectedBoardVersion: number;
    expectedMergeProgressVersion: number;
    fromIndex: number;
    toIndex: number;
    now?: number;
  },
): Promise<EggMoveOrMergeResult> {
  if (
    typeof input.playerId !== 'string' || input.playerId.length === 0 ||
    typeof input.operationId !== 'string' || input.operationId.length < 16 || input.operationId.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/.test(input.operationId) ||
    !isSafeIntegerAtLeast(input.expectedBoardVersion, 1) || input.expectedBoardVersion === Number.MAX_SAFE_INTEGER ||
    !isSafeIntegerAtLeast(input.expectedMergeProgressVersion, 1) || input.expectedMergeProgressVersion === Number.MAX_SAFE_INTEGER ||
    !isCellIndex(input.fromIndex) || !isCellIndex(input.toIndex) ||
    (input.now !== undefined && !isSafeIntegerAtLeast(input.now, 0))
  ) return { kind: 'invalid_request' };

  const payloadHash = await hashPayload(JSON.stringify({
    operationType: MOVE_OR_MERGE_OPERATION_TYPE,
    expectedBoardVersion: input.expectedBoardVersion,
    expectedMergeProgressVersion: input.expectedMergeProgressVersion,
    fromIndex: input.fromIndex,
    toIndex: input.toIndex,
  }));
  const prior = await findReceipt(db, input.playerId, input.operationId);
  if (prior) {
    if (prior.operation_type !== MOVE_OR_MERGE_OPERATION_TYPE || typeof prior.result_json !== 'string') {
      return { kind: 'operation_id_reused' };
    }
    try {
      const envelope = JSON.parse(prior.result_json) as Record<string, unknown>;
      const result = envelope.result as Partial<EggMoveOrMergeReceipt> | undefined;
      if (envelope.coordinator !== COORDINATOR_RECEIPT_TYPE || envelope.payloadHash !== payloadHash ||
          !result || !isSafeIntegerAtLeast(result.boardVersion, 1) ||
          !isSafeIntegerAtLeast(result.mergeProgressVersion, 1) || !isCellIndex(result.fromIndex) ||
          !isCellIndex(result.toIndex) || typeof result.resultItem !== 'string') {
        return { kind: 'operation_id_reused' };
      }
      return { kind: 'replayed', receipt: result as EggMoveOrMergeReceipt };
    } catch {
      return { kind: 'operation_id_reused' };
    }
  }

  const board = await readPlayerEggBoard(db, input.playerId);
  if (board.status !== 'ready' || !board.snapshot) return { kind: 'board_not_ready' };
  const progress = await db.prepare(
    `SELECT progress_version, total_merges, total_eggs_hatched, hearts
       FROM player_merge_progress WHERE player_id = ? LIMIT 1`,
  ).bind(input.playerId).first<{
    progress_version: number; total_merges: number; total_eggs_hatched: number; hearts: number;
  }>();
  if (!progress) return { kind: 'merge_progress_not_ready' };
  if (board.snapshot.boardVersion !== input.expectedBoardVersion ||
      progress.progress_version !== input.expectedMergeProgressVersion) {
    return { kind: 'conflict', boardVersion: board.snapshot.boardVersion, mergeProgressVersion: progress.progress_version };
  }
  if (input.fromIndex === input.toIndex) return { kind: 'invalid_move', reason: 'same_cell' };

  const source = board.snapshot.grid[input.fromIndex];
  const target = board.snapshot.grid[input.toIndex];
  if (!source || source.locked || !source.item) return { kind: 'invalid_move', reason: 'source_empty_or_locked' };
  if (!target || target.locked) return { kind: 'invalid_move', reason: 'target_locked' };
  if (!target.item || target.item !== source.item) return { kind: 'invalid_move', reason: 'items_not_matching' };
  const resultItem = EGG_ITEM_META[source.item]?.next;
  if (!resultItem) return { kind: 'invalid_move', reason: 'no_next_tier' };
  const nextBoardVersion = input.expectedBoardVersion + 1;
  const nextProgressVersion = input.expectedMergeProgressVersion + 1;
  const heartDelta = resultItem === 'egg_love' ? 140 : 12;
  const now = input.now ?? Date.now();
  const operationMarker = `EXISTS (
    SELECT 1 FROM player_state_meta
     WHERE player_id = ? AND last_operation_id = ? AND last_payload_hash = ?
  )`;
  const markerBinds = [input.playerId, input.operationId, payloadHash] as const;
  const boardWrite = db.prepare(
    `UPDATE player_egg_boards SET board_version = board_version + 1, updated_at = ?
      WHERE player_id = ? AND schema_version = 1 AND board_version = ? AND ${operationMarker}
        AND EXISTS (SELECT 1 FROM player_egg_cells WHERE player_id = ? AND cell_index = ? AND item_type = ? AND locked = 0)
        AND EXISTS (SELECT 1 FROM player_egg_cells WHERE player_id = ? AND cell_index = ? AND item_type = ? AND locked = 0)`,
  ).bind(now, input.playerId, input.expectedBoardVersion, ...markerBinds,
    input.playerId, input.fromIndex, source.item, input.playerId, input.toIndex, target.item);
  const cellsWrite = db.prepare(
    `UPDATE player_egg_cells SET item_type = CASE cell_index WHEN ? THEN NULL WHEN ? THEN ? ELSE item_type END
      WHERE player_id = ? AND cell_index IN (?, ?) AND EXISTS (
        SELECT 1 FROM player_egg_boards WHERE player_id = ? AND board_version = ?
      ) AND ${operationMarker}`,
  ).bind(input.fromIndex, input.toIndex, resultItem, input.playerId, input.fromIndex, input.toIndex,
    input.playerId, nextBoardVersion, ...markerBinds);
  const progressWrite = db.prepare(
    `UPDATE player_merge_progress
        SET progress_version = progress_version + 1, total_merges = total_merges + 1,
            total_eggs_hatched = total_eggs_hatched + 1, hearts = hearts + ?, updated_at = ?
      WHERE player_id = ? AND progress_version = ? AND total_merges = ?
        AND total_eggs_hatched = ? AND hearts = ? AND ${operationMarker}`,
  ).bind(heartDelta, now, input.playerId, input.expectedMergeProgressVersion,
    progress.total_merges, progress.total_eggs_hatched, progress.hearts, ...markerBinds);
  const receipt = {
    boardVersion: nextBoardVersion,
    mergeProgressVersion: nextProgressVersion,
    fromIndex: input.fromIndex,
    toIndex: input.toIndex,
    resultItem,
  };

  try {
    const outcome = await runPlayerMutationCoordinator(db, {
      playerId: input.playerId,
      operationId: input.operationId,
      operationType: MOVE_OR_MERGE_OPERATION_TYPE,
      payloadHash,
      result: receipt,
      expectedVersions: { eggBoard: input.expectedBoardVersion, mergeProgress: input.expectedMergeProgressVersion },
      domainVersionsAfter: { eggBoard: nextBoardVersion, mergeProgress: nextProgressVersion },
      writes: [
        { domain: 'eggBoard', statement: boardWrite, expectedChanges: 1 },
        { domain: 'eggBoard', statement: cellsWrite, expectedChanges: 2 },
        { domain: 'mergeProgress', statement: progressWrite, expectedChanges: 1 },
      ],
    });
    if (outcome.kind === 'operation_id_reused') return { kind: 'operation_id_reused' };
    const result = outcome.result as EggMoveOrMergeReceipt;
    return outcome.kind === 'replayed' ? { kind: 'replayed', receipt: result } : { kind: 'merged', receipt: result };
  } catch (error) {
    const [latestBoard, latestProgress] = await Promise.all([
      readPlayerEggBoard(db, input.playerId),
      db.prepare('SELECT progress_version FROM player_merge_progress WHERE player_id = ? LIMIT 1')
        .bind(input.playerId).first<{ progress_version: number }>(),
    ]);
    if (latestBoard.status === 'ready' && latestBoard.snapshot && latestProgress &&
        (latestBoard.snapshot.boardVersion !== input.expectedBoardVersion ||
         latestProgress.progress_version !== input.expectedMergeProgressVersion)) {
      return { kind: 'conflict', boardVersion: latestBoard.snapshot.boardVersion, mergeProgressVersion: latestProgress.progress_version };
    }
    throw error;
  }
}


const PLACE_ONE_OPERATION_TYPE = 'egg.place_one.v1';

export interface EggPlaceOneReceipt {
  boardVersion: number;
  item: string;
  targetIndex: number;
}

export type EggPlaceOneResult =
  | { kind: 'placed' | 'replayed'; receipt: EggPlaceOneReceipt }
  | { kind: 'conflict'; boardVersion: number }
  | { kind: 'operation_id_reused' }
  | { kind: 'board_not_ready' }
  | { kind: 'invalid_request' | 'invalid_target' | 'no_items' | 'no_space' };

function isPlaceOneReceipt(value: unknown): value is EggPlaceOneReceipt {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const receipt = value as Partial<EggPlaceOneReceipt>;
  return isSafeIntegerAtLeast(receipt.boardVersion, 1) && isCellIndex(receipt.targetIndex) &&
    typeof receipt.item === 'string' && receipt.item.length > 0;
}

function parsePlaceOneReceipt(row: ReceiptRow | null, payloadHash: string): EggPlaceOneReceipt | null | 'reused' {
  if (!row) return null;
  if (row.operation_type !== PLACE_ONE_OPERATION_TYPE || typeof row.result_json !== 'string') return 'reused';
  try {
    const raw = JSON.parse(row.result_json) as Record<string, unknown>;
    const result = raw.coordinator === COORDINATOR_RECEIPT_TYPE ? raw.result : raw;
    if (raw.payloadHash !== payloadHash || !isPlaceOneReceipt(result)) return 'reused';
    return result;
  } catch {
    return 'reused';
  }
}

/** Places the FIFO head into one validated empty cell; this intent has no economy side effects. */
export async function placePlayerEggItem(
  db: D1Database,
  input: {
    playerId: string;
    operationId: string;
    expectedBoardVersion: number;
    targetIndex?: number;
    now?: number;
  },
): Promise<EggPlaceOneResult> {
  if (
    typeof input.playerId !== 'string' || input.playerId.length === 0 ||
    typeof input.operationId !== 'string' || input.operationId.length < 16 || input.operationId.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/.test(input.operationId) ||
    !isSafeIntegerAtLeast(input.expectedBoardVersion, 0) || input.expectedBoardVersion === Number.MAX_SAFE_INTEGER ||
    (input.targetIndex !== undefined && !isCellIndex(input.targetIndex)) ||
    (input.now !== undefined && !isSafeIntegerAtLeast(input.now, 0))
  ) return { kind: 'invalid_request' };

  const payloadHash = await hashPayload(JSON.stringify({
    operationType: PLACE_ONE_OPERATION_TYPE,
    expectedBoardVersion: input.expectedBoardVersion,
    targetIndex: input.targetIndex ?? null,
  }));
  const prior = parsePlaceOneReceipt(await findReceipt(db, input.playerId, input.operationId), payloadHash);
  if (prior === 'reused') return { kind: 'operation_id_reused' };
  if (prior) return { kind: 'replayed', receipt: prior };

  const board = await readPlayerEggBoard(db, input.playerId);
  if (board.status !== 'ready' || !board.snapshot) return { kind: 'board_not_ready' };
  if (board.snapshot.boardVersion !== input.expectedBoardVersion) {
    return { kind: 'conflict', boardVersion: board.snapshot.boardVersion };
  }
  const targetIndex = input.targetIndex ?? board.snapshot.grid.findIndex((cell) => !cell.locked && cell.item === null);
  if (targetIndex < 0) return { kind: 'no_space' };
  const target = board.snapshot.grid[targetIndex];
  if (!target || target.locked || target.item !== null) return { kind: 'invalid_target' };
  const item = board.snapshot.eggQueue[0];
  if (!item) return { kind: 'no_items' };

  const nextVersion = input.expectedBoardVersion + 1;
  const now = input.now ?? Date.now();
  const operationMarker = `EXISTS (
    SELECT 1 FROM player_state_meta
     WHERE player_id = ? AND last_operation_id = ? AND last_payload_hash = ?
  )`;
  const markerBinds = [input.playerId, input.operationId, payloadHash] as const;
  const boardWrite = db.prepare(
    `UPDATE player_egg_boards SET board_version = board_version + 1, updated_at = ?
      WHERE player_id = ? AND schema_version = 1 AND board_version = ? AND ${operationMarker}`,
  ).bind(now, input.playerId, input.expectedBoardVersion, ...markerBinds);
  const cellWrite = db.prepare(
    `UPDATE player_egg_cells SET item_type = ?
      WHERE player_id = ? AND cell_index = ? AND item_type IS NULL AND locked = 0
        AND EXISTS (SELECT 1 FROM player_egg_boards WHERE player_id = ? AND board_version = ?)
        AND ${operationMarker}`,
  ).bind(item, input.playerId, targetIndex, input.playerId, nextVersion, ...markerBinds);
  const queueDelete = db.prepare(
    `DELETE FROM player_egg_queue WHERE player_id = ? AND queue_position = 0 AND item_type = ?
        AND EXISTS (SELECT 1 FROM player_egg_boards WHERE player_id = ? AND board_version = ?)
        AND ${operationMarker}`,
  ).bind(input.playerId, item, input.playerId, nextVersion, ...markerBinds);
  const writes = [
    { domain: 'eggBoard', statement: boardWrite, expectedChanges: 1 },
    { domain: 'eggBoard', statement: cellWrite, expectedChanges: 1 },
    { domain: 'eggBoard', statement: queueDelete, expectedChanges: 1 },
  ];
  if (board.snapshot.eggQueue.length > 1) {
    writes.push({
      domain: 'eggBoard',
      statement: db.prepare(
        `UPDATE player_egg_queue SET queue_position = queue_position - 1
          WHERE player_id = ? AND queue_position > 0
            AND EXISTS (SELECT 1 FROM player_egg_boards WHERE player_id = ? AND board_version = ?)
            AND ${operationMarker}`,
      ).bind(input.playerId, input.playerId, nextVersion, ...markerBinds),
      expectedChanges: board.snapshot.eggQueue.length - 1,
    });
  }
  const receipt: EggPlaceOneReceipt = { boardVersion: nextVersion, item, targetIndex };
  try {
    const outcome = await runPlayerMutationCoordinator(db, {
      playerId: input.playerId,
      operationId: input.operationId,
      operationType: PLACE_ONE_OPERATION_TYPE,
      payloadHash,
      result: { boardVersion: receipt.boardVersion, item: receipt.item, targetIndex: receipt.targetIndex },
      expectedVersions: { eggBoard: input.expectedBoardVersion },
      domainVersionsAfter: { eggBoard: nextVersion },
      writes,
    });
    if (outcome.kind === 'operation_id_reused') return outcome;
    return { kind: outcome.kind === 'replayed' ? 'replayed' : 'placed', receipt: outcome.result as unknown as EggPlaceOneReceipt };
  } catch (error) {
    const raced = parsePlaceOneReceipt(await findReceipt(db, input.playerId, input.operationId), payloadHash);
    if (raced === 'reused') return { kind: 'operation_id_reused' };
    if (raced) return { kind: 'replayed', receipt: raced };
    const latest = await readPlayerEggBoard(db, input.playerId);
    if (latest.status === 'ready' && latest.snapshot && latest.snapshot.boardVersion !== input.expectedBoardVersion) {
      return { kind: 'conflict', boardVersion: latest.snapshot.boardVersion };
    }
    throw error;
  }
}


const PLACE_ALL_OPERATION_TYPE = 'egg.place_all.v1';

type EggPlaceAllPlacement = { item: string; targetIndex: number };

export interface EggPlaceAllReceipt {
  boardVersion: number;
  placements: EggPlaceAllPlacement[];
}

export type EggPlaceAllResult =
  | { kind: 'placed' | 'replayed'; receipt: EggPlaceAllReceipt }
  | { kind: 'conflict'; boardVersion: number }
  | { kind: 'operation_id_reused' }
  | { kind: 'board_not_ready' }
  | { kind: 'invalid_request' | 'no_items' | 'no_space' };

function isPlaceAllReceipt(value: unknown): value is EggPlaceAllReceipt {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const receipt = value as Partial<EggPlaceAllReceipt>;
  if (!isSafeIntegerAtLeast(receipt.boardVersion, 1) || !Array.isArray(receipt.placements) || receipt.placements.length === 0) return false;
  return receipt.placements.every((placement) => {
    if (placement === null || typeof placement !== 'object' || Array.isArray(placement)) return false;
    const item = placement as Partial<EggPlaceAllPlacement>;
    return typeof item.item === 'string' && item.item.length > 0 && isCellIndex(item.targetIndex);
  });
}

function parsePlaceAllReceipt(row: ReceiptRow | null, payloadHash: string): EggPlaceAllReceipt | null | 'reused' {
  if (!row) return null;
  if (row.operation_type !== PLACE_ALL_OPERATION_TYPE || typeof row.result_json !== 'string') return 'reused';
  try {
    const raw = JSON.parse(row.result_json) as Record<string, unknown>;
    const result = raw.coordinator === COORDINATOR_RECEIPT_TYPE ? raw.result : raw;
    if (raw.payloadHash !== payloadHash || !isPlaceAllReceipt(result)) return 'reused';
    return result;
  } catch {
    return 'reused';
  }
}

/** Places as many FIFO items as fit, in ascending open-cell order, with no economy side effects. */
export async function placeAllPlayerEggItems(
  db: D1Database,
  input: {
    playerId: string;
    operationId: string;
    expectedBoardVersion: number;
    now?: number;
  },
): Promise<EggPlaceAllResult> {
  if (
    typeof input.playerId !== 'string' || input.playerId.length === 0 ||
    typeof input.operationId !== 'string' || input.operationId.length < 16 || input.operationId.length > 128 ||
    !/^[A-Za-z0-9._:-]+$/.test(input.operationId) ||
    !isSafeIntegerAtLeast(input.expectedBoardVersion, 0) || input.expectedBoardVersion === Number.MAX_SAFE_INTEGER ||
    (input.now !== undefined && !isSafeIntegerAtLeast(input.now, 0))
  ) return { kind: 'invalid_request' };

  const payloadHash = await hashPayload(JSON.stringify({
    operationType: PLACE_ALL_OPERATION_TYPE,
    expectedBoardVersion: input.expectedBoardVersion,
  }));
  const prior = parsePlaceAllReceipt(await findReceipt(db, input.playerId, input.operationId), payloadHash);
  if (prior === 'reused') return { kind: 'operation_id_reused' };
  if (prior) return { kind: 'replayed', receipt: prior };

  const board = await readPlayerEggBoard(db, input.playerId);
  if (board.status !== 'ready' || !board.snapshot) return { kind: 'board_not_ready' };
  if (board.snapshot.boardVersion !== input.expectedBoardVersion) {
    return { kind: 'conflict', boardVersion: board.snapshot.boardVersion };
  }

  const availableCells = board.snapshot.grid.filter((cell) => !cell.locked && cell.item === null);
  if (availableCells.length === 0) return { kind: 'no_space' };
  if (board.snapshot.eggQueue.length === 0) return { kind: 'no_items' };
  const placements: EggPlaceAllPlacement[] = board.snapshot.eggQueue
    .slice(0, availableCells.length)
    .map((item, index) => ({ item, targetIndex: availableCells[index]!.index }));
  if (placements.length === 0) return { kind: 'no_items' };

  const nextVersion = input.expectedBoardVersion + 1;
  const now = input.now ?? Date.now();
  const operationMarker = `EXISTS (
    SELECT 1 FROM player_state_meta
     WHERE player_id = ? AND last_operation_id = ? AND last_payload_hash = ?
  )`;
  const markerBinds = [input.playerId, input.operationId, payloadHash] as const;
  const cellCases = placements.map(() => 'WHEN ? THEN ?').join(' ');
  const cellIndices = placements.map(({ targetIndex }) => targetIndex);
  const cellBindings = placements.flatMap(({ targetIndex, item }) => [targetIndex, item]);
  const boardWrite = db.prepare(
    `UPDATE player_egg_boards SET board_version = board_version + 1, updated_at = ?
      WHERE player_id = ? AND schema_version = 1 AND board_version = ? AND ${operationMarker}`,
  ).bind(now, input.playerId, input.expectedBoardVersion, ...markerBinds);
  const cellsWrite = db.prepare(
    `UPDATE player_egg_cells SET item_type = CASE cell_index ${cellCases} ELSE item_type END
      WHERE player_id = ? AND cell_index IN (${cellIndices.map(() => '?').join(', ')})
        AND item_type IS NULL AND locked = 0
        AND EXISTS (SELECT 1 FROM player_egg_boards WHERE player_id = ? AND board_version = ?)
        AND ${operationMarker}`,
  ).bind(
    ...cellBindings, input.playerId, ...cellIndices, input.playerId, nextVersion, ...markerBinds,
  );
  const writes: Array<{ domain: string; statement: D1PreparedStatement; expectedChanges: number }> = [
    { domain: 'eggBoard', statement: boardWrite, expectedChanges: 1 },
    { domain: 'eggBoard', statement: cellsWrite, expectedChanges: placements.length },
  ];
  for (const [queuePosition, { item }] of placements.entries()) {
    writes.push({
      domain: 'eggBoard',
      statement: db.prepare(
        `DELETE FROM player_egg_queue WHERE player_id = ? AND queue_position = ? AND item_type = ?
          AND EXISTS (SELECT 1 FROM player_egg_boards WHERE player_id = ? AND board_version = ?)
          AND ${operationMarker}`,
      ).bind(input.playerId, queuePosition, item, input.playerId, nextVersion, ...markerBinds),
      expectedChanges: 1,
    });
  }
  const remainingCount = board.snapshot.eggQueue.length - placements.length;
  if (remainingCount > 0) {
    writes.push({
      domain: 'eggBoard',
      statement: db.prepare(
        `UPDATE player_egg_queue SET queue_position = queue_position - ?
          WHERE player_id = ? AND queue_position >= ?
            AND EXISTS (SELECT 1 FROM player_egg_boards WHERE player_id = ? AND board_version = ?)
            AND ${operationMarker}`,
      ).bind(placements.length, input.playerId, placements.length, input.playerId, nextVersion, ...markerBinds),
      expectedChanges: remainingCount,
    });
  }

  const receipt: EggPlaceAllReceipt = { boardVersion: nextVersion, placements };
  try {
    const outcome = await runPlayerMutationCoordinator(db, {
      playerId: input.playerId,
      operationId: input.operationId,
      operationType: PLACE_ALL_OPERATION_TYPE,
      payloadHash,
      result: {
        boardVersion: receipt.boardVersion,
        placements: receipt.placements.map(({ item, targetIndex }) => ({ item, targetIndex })),
      },
      expectedVersions: { eggBoard: input.expectedBoardVersion },
      domainVersionsAfter: { eggBoard: nextVersion },
      writes,
    });
    if (outcome.kind === 'operation_id_reused') return outcome;
    return { kind: outcome.kind === 'replayed' ? 'replayed' : 'placed', receipt: outcome.result as unknown as EggPlaceAllReceipt };
  } catch (error) {
    const raced = parsePlaceAllReceipt(await findReceipt(db, input.playerId, input.operationId), payloadHash);
    if (raced === 'reused') return { kind: 'operation_id_reused' };
    if (raced) return { kind: 'replayed', receipt: raced };
    const latest = await readPlayerEggBoard(db, input.playerId);
    if (latest.status === 'ready' && latest.snapshot && latest.snapshot.boardVersion !== input.expectedBoardVersion) {
      return { kind: 'conflict', boardVersion: latest.snapshot.boardVersion };
    }
    throw error;
  }
}

const AUTO_MERGE_OPERATION_TYPE = 'egg.auto_merge.v1';
export interface EggAutoMergePair {
  item: string;
  fromIndex: number;
  toIndex: number;
}

export interface EggAutoMergeReceipt {
  boardVersion: number;
  walletVersion: number;
  merges: EggAutoMergePair[];
  cornDelta: number;
  mergesPerformed: number;
}

export type EggAutoMergeResult =
  | { kind: 'merged' | 'replayed'; receipt: EggAutoMergeReceipt }
  | { kind: 'conflict'; boardVersion: number; walletVersion?: number }
  | { kind: 'operation_id_reused' | 'board_not_ready' | 'invalid_request' | 'no_pairs' | 'no_booster' };

interface AutoMergeSectionRow { state_version: number; schema_version: number; data_json: string }
interface AutoMergeWalletRow { corn_units: number; wallet_version: number }

function isAutoMergeReceipt(value: unknown): value is EggAutoMergeReceipt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const receipt = value as Partial<EggAutoMergeReceipt>;
  return isSafeIntegerAtLeast(receipt.boardVersion, 1) && isSafeIntegerAtLeast(receipt.walletVersion, 1) &&
    isSafeIntegerAtLeast(receipt.cornDelta, 0) && isSafeIntegerAtLeast(receipt.mergesPerformed, 1) &&
    Array.isArray(receipt.merges) && receipt.merges.length === receipt.mergesPerformed &&
    receipt.merges.every((merge) => !!merge && typeof merge.item === 'string' && merge.item.length > 0 &&
      isCellIndex(merge.fromIndex) && isCellIndex(merge.toIndex));
}

function autoMergeDomainReceipt(row: ReceiptRow | null, payloadHash: string): EggAutoMergeReceipt | null | 'reused' {
  if (!row) return null;
  if (row.operation_type !== AUTO_MERGE_OPERATION_TYPE || typeof row.result_json !== 'string') return 'reused';
  try {
    const raw = JSON.parse(row.result_json) as Record<string, unknown>;
    const result = raw.coordinator === COORDINATOR_RECEIPT_TYPE ? raw.result : raw;
    if (raw.payloadHash !== payloadHash || !isAutoMergeReceipt(result)) return 'reused';
    return result;
  } catch { return 'reused'; }
}

/** Executes up to six ordered, non-overlapping pairs and all v1 rewards atomically; internal only. */
export async function autoMergePlayerEggItems(
  db: D1Database,
  input: {
    playerId: string;
    operationId: string;
    expectedBoardVersion: number;
    expectedWalletVersion: number;
    expectedSections: { profile: number; stats: number; competition: number; alliance: number };
    now?: number;
  },
): Promise<EggAutoMergeResult> {
  if (typeof input.playerId !== 'string' || input.playerId.length === 0 || input.playerId.length > 80 ||
      typeof input.operationId !== 'string' || input.operationId.length < 16 || input.operationId.length > 128 ||
      !/^[A-Za-z0-9._:-]+$/.test(input.operationId) ||
      !isSafeIntegerAtLeast(input.expectedBoardVersion, 1) || input.expectedBoardVersion === Number.MAX_SAFE_INTEGER ||
      !isSafeIntegerAtLeast(input.expectedWalletVersion, 1) || input.expectedWalletVersion === Number.MAX_SAFE_INTEGER ||
      !input.expectedSections || !['profile', 'stats', 'competition', 'alliance'].every((key) =>
        isSafeIntegerAtLeast(input.expectedSections[key as keyof typeof input.expectedSections], 1) &&
        input.expectedSections[key as keyof typeof input.expectedSections] < Number.MAX_SAFE_INTEGER) ||
      (input.now !== undefined && !isSafeIntegerAtLeast(input.now, 0))) return { kind: 'invalid_request' };

  const payloadHash = await hashPayload(JSON.stringify({
    operationType: AUTO_MERGE_OPERATION_TYPE,
    expectedBoardVersion: input.expectedBoardVersion,
    expectedWalletVersion: input.expectedWalletVersion,
    expectedSections: {
      profile: input.expectedSections.profile,
      stats: input.expectedSections.stats,
      competition: input.expectedSections.competition,
      alliance: input.expectedSections.alliance,
    },
  }));
  const prior = autoMergeDomainReceipt(await findReceipt(db, input.playerId, input.operationId), payloadHash);
  if (prior === 'reused') return { kind: 'operation_id_reused' };
  if (prior) return { kind: 'replayed', receipt: prior };

  const board = await readPlayerEggBoard(db, input.playerId);
  if (board.status !== 'ready' || !board.snapshot) return { kind: 'board_not_ready' };
  const wallet = await db.prepare(
    'SELECT corn_units, wallet_version FROM player_wallets WHERE player_id = ? LIMIT 1',
  ).bind(input.playerId).first<AutoMergeWalletRow>();
  if (!wallet) return { kind: 'board_not_ready' };
  if (board.snapshot.boardVersion !== input.expectedBoardVersion || wallet.wallet_version !== input.expectedWalletVersion) {
    return { kind: 'conflict', boardVersion: board.snapshot.boardVersion, walletVersion: wallet.wallet_version };
  }

  const sectionRows: Record<'profile' | 'stats' | 'competition' | 'alliance', AutoMergeSectionRow | null> = {
    profile: await db.prepare('SELECT state_version, schema_version, data_json FROM player_state_sections WHERE player_id = ? AND section_key = ?')
      .bind(input.playerId, 'profile').first<AutoMergeSectionRow>(),
    stats: await db.prepare('SELECT state_version, schema_version, data_json FROM player_state_sections WHERE player_id = ? AND section_key = ?')
      .bind(input.playerId, 'stats').first<AutoMergeSectionRow>(),
    competition: await db.prepare('SELECT state_version, schema_version, data_json FROM player_state_sections WHERE player_id = ? AND section_key = ?')
      .bind(input.playerId, 'competition').first<AutoMergeSectionRow>(),
    alliance: await db.prepare('SELECT state_version, schema_version, data_json FROM player_state_sections WHERE player_id = ? AND section_key = ?')
      .bind(input.playerId, 'alliance').first<AutoMergeSectionRow>(),
  };
  const sections: Record<'profile' | 'stats' | 'competition' | 'alliance', Record<string, any>> = {} as never;
  for (const key of ['profile', 'stats', 'competition', 'alliance'] as const) {
    const row = sectionRows[key];
    if (!row || row.schema_version !== 1 || row.state_version !== input.expectedSections[key]) {
      return { kind: 'conflict', boardVersion: board.snapshot.boardVersion, walletVersion: wallet.wallet_version };
    }
    try { sections[key] = JSON.parse(row.data_json) as Record<string, any>; } catch { return { kind: 'board_not_ready' }; }
    if (!isCanonicalPlayerSection(key, sections[key])) return { kind: 'board_not_ready' };
  }

  const stats = sections.stats.stats as Record<string, any>;
  const competition = sections.competition.battlePass as Record<string, any>;
  const pack = sections.alliance.pack as Record<string, any>;
  const coopProgress = pack.coopProgress as Record<string, any> | undefined;
  if (!Number.isSafeInteger(stats.autoMergeBoosters) || stats.autoMergeBoosters < 0 ||
      !Number.isSafeInteger(stats.totalMerges) || stats.totalMerges < 0 ||
      !Number.isSafeInteger(competition.xp) || competition.xp < 0 ||
      !Number.isSafeInteger(coopProgress?.coop_eggs ?? 145) || (coopProgress?.coop_eggs ?? 145) < 0 ||
      !Number.isSafeInteger(sections.stats.treasury?.energyEarnedToday ?? 0) ||
      !Number.isSafeInteger(sections.profile.unlockedSlots) || !Number.isSafeInteger(wallet.corn_units) ||
      wallet.corn_units < 0) return { kind: 'board_not_ready' };
  if (stats.autoMergeBoosters === 0) return { kind: 'no_booster' };

  const buckets = new Map<keyof typeof EGG_ITEM_META, number[]>();
  for (const cell of board.snapshot.grid) {
    if (!cell.locked && cell.item && EGG_ITEM_META[cell.item].next) {
      const indices = buckets.get(cell.item) ?? [];
      indices.push(cell.index);
      buckets.set(cell.item, indices);
    }
  }
  const merges: EggAutoMergePair[] = [];
  let rawCorn = 0;
  for (const [itemType, indices] of buckets) {
    const nextItem = EGG_ITEM_META[itemType].next;
    if (!nextItem) continue;
    for (let i = 0; i + 1 < indices.length && merges.length < 6; i += 2) {
      merges.push({ item: nextItem, fromIndex: indices[i]!, toIndex: indices[i + 1]! });
      rawCorn += EGG_ITEM_META[nextItem].cornValue;
    }
    if (merges.length === 6) break;
  }
  if (merges.length === 0) return { kind: 'no_pairs' };

  const playerLevels = await db.prepare(
    'SELECT level FROM player_dragons WHERE player_id = ? ORDER BY id',
  ).bind(input.playerId).all<{ level: number }>();
  const totalLevels = (playerLevels.results ?? []).reduce((sum, row) => sum + Math.max(1, row.level), 0);
  const unlockedSlots = sections.profile.unlockedSlots;
  const playerTier = Math.max(1, Math.min(10, 1 + Math.floor(totalLevels / 4 + Math.max(0, unlockedSlots - 3))));
  const cornDelta = applySoftCapDamping(
    rawCorn, wallet.corn_units, getEnergySoftCap(playerTier), sections.stats.treasury?.energyEarnedToday ?? 0,
  ).finalGain;
  if (!Number.isSafeInteger(wallet.corn_units + cornDelta) ||
      !Number.isSafeInteger(stats.totalMerges + merges.length) ||
      !Number.isSafeInteger(competition.xp + 8 * merges.length) ||
      !Number.isSafeInteger((coopProgress?.coop_eggs ?? 145) + merges.length) ||
      !Number.isSafeInteger((sections.stats.treasury?.energyEarnedToday ?? 0) + cornDelta)) {
    return { kind: 'board_not_ready' };
  }
  const nextBoardVersion = input.expectedBoardVersion + 1;
  const nextWalletVersion = input.expectedWalletVersion + 1;
  const nextVersions = {
    stats: input.expectedSections.stats + 1,
    competition: input.expectedSections.competition + 1,
    alliance: input.expectedSections.alliance + 1,
  };
  const updatedSections = {
    stats: {
      ...sections.stats,
      stats: { ...stats, autoMergeBoosters: stats.autoMergeBoosters - 1, totalMerges: stats.totalMerges + merges.length },
      treasury: { ...sections.stats.treasury, energyEarnedToday: (sections.stats.treasury?.energyEarnedToday ?? 0) + cornDelta },
    },
    competition: { ...sections.competition, battlePass: { ...competition, xp: competition.xp + 8 * merges.length } },
    alliance: {
      ...sections.alliance,
      pack: { ...pack, coopProgress: { ...(coopProgress ?? {}), coop_eggs: (coopProgress?.coop_eggs ?? 145) + merges.length } },
    },
  };
  const operationMarker = `EXISTS (SELECT 1 FROM player_state_meta
    WHERE player_id = ? AND last_operation_id = ? AND last_payload_hash = ?)`;
  const markerBinds = [input.playerId, input.operationId, payloadHash] as const;
  const writes: Array<{ domain: string; statement: D1PreparedStatement; expectedChanges: number }> = [];
  writes.push({
    domain: 'eggBoard', expectedChanges: 1,
    statement: db.prepare(`UPDATE player_egg_boards SET board_version = board_version + 1, updated_at = ?
      WHERE player_id = ? AND board_version = ? AND ${operationMarker}
        AND EXISTS (SELECT 1 FROM player_state_sections WHERE player_id = ? AND section_key = 'profile'
          AND state_version = ? AND schema_version = 1)`)
      .bind(input.now ?? Date.now(), input.playerId, input.expectedBoardVersion, ...markerBinds,
        input.playerId, input.expectedSections.profile),
  });
  for (const merge of merges) {
    writes.push({
      domain: 'eggBoard', expectedChanges: 2,
      statement: db.prepare(`UPDATE player_egg_cells
        SET item_type = CASE cell_index WHEN ? THEN NULL WHEN ? THEN ? ELSE item_type END
        WHERE player_id = ? AND cell_index IN (?, ?) AND locked = 0
          AND EXISTS (SELECT 1 FROM player_egg_boards WHERE player_id = ? AND board_version = ?)
          AND ${operationMarker}`)
        .bind(merge.fromIndex, merge.toIndex, merge.item, input.playerId, merge.fromIndex, merge.toIndex,
          input.playerId, nextBoardVersion, ...markerBinds),
    });
  }
  writes.push({
    domain: 'wallet', expectedChanges: 1,
    statement: db.prepare(`UPDATE player_wallets SET corn_units = corn_units + ?, wallet_version = wallet_version + 1,
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE player_id = ? AND wallet_version = ?
      AND corn_units = ? AND ${operationMarker}`)
      .bind(cornDelta, input.playerId, input.expectedWalletVersion, wallet.corn_units, ...markerBinds),
  });
  for (const key of ['stats', 'competition', 'alliance'] as const) {
    writes.push({
      domain: `section:${key}`, expectedChanges: 1,
      statement: db.prepare(`UPDATE player_state_sections SET state_version = state_version + 1, data_json = ?,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE player_id = ? AND section_key = ?
        AND state_version = ? AND schema_version = 1 AND ${operationMarker}`)
        .bind(JSON.stringify(updatedSections[key]), input.playerId, key, input.expectedSections[key], ...markerBinds),
    });
  }
  writes.push({
    domain: 'wallet', expectedChanges: 1,
    statement: db.prepare(`INSERT INTO wallet_ledger
      (player_id, currency_code, amount_units, balance_after_units, operation_id, reason, reference_type, reference_id)
      SELECT ?, 'CORN', ?, ?, ?, 'egg.auto_merge', 'operation', ?
      WHERE EXISTS (SELECT 1 FROM player_wallets WHERE player_id = ? AND wallet_version = ?)
        AND ${operationMarker}`)
      .bind(input.playerId, cornDelta, wallet.corn_units + cornDelta, input.operationId, input.operationId,
        input.playerId, nextWalletVersion, ...markerBinds),
  });

  const receipt: EggAutoMergeReceipt = {
    boardVersion: nextBoardVersion, walletVersion: nextWalletVersion, merges, cornDelta, mergesPerformed: merges.length,
  };
  try {
    const outcome = await runPlayerMutationCoordinator(db, {
      playerId: input.playerId, operationId: input.operationId, operationType: AUTO_MERGE_OPERATION_TYPE,
      payloadHash, result: receipt as unknown as import('./playerMutationCoordinator.ts').JsonValue,
      expectedVersions: {
        eggBoard: input.expectedBoardVersion, wallet: input.expectedWalletVersion,
        'section:profile': input.expectedSections.profile,
        'section:stats': input.expectedSections.stats, 'section:competition': input.expectedSections.competition,
        'section:alliance': input.expectedSections.alliance,
      },
      domainVersionsAfter: {
        eggBoard: nextBoardVersion, wallet: nextWalletVersion,
        'section:profile': input.expectedSections.profile,
        'section:stats': nextVersions.stats, 'section:competition': nextVersions.competition,
        'section:alliance': nextVersions.alliance,
      },
      writes,
    });
    if (outcome.kind === 'operation_id_reused') return outcome;
    const result = outcome.result as unknown as EggAutoMergeReceipt;
    return outcome.kind === 'replayed' ? { kind: 'replayed', receipt: result } : { kind: 'merged', receipt: result };
  } catch (error) {
    const raced = autoMergeDomainReceipt(await findReceipt(db, input.playerId, input.operationId), payloadHash);
    if (raced === 'reused') return { kind: 'operation_id_reused' };
    if (raced) return { kind: 'replayed', receipt: raced };
    const latest = await readPlayerEggBoard(db, input.playerId);
    const latestWallet = await db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?')
      .bind(input.playerId).first<{ wallet_version: number }>();
    const latestSections = await db.prepare(
      `SELECT section_key, state_version FROM player_state_sections
        WHERE player_id = ? AND section_key IN ('profile', 'stats', 'competition', 'alliance')`,
    ).bind(input.playerId).all<{ section_key: 'profile' | 'stats' | 'competition' | 'alliance'; state_version: number }>();
    const sectionConflict = (latestSections.results ?? []).some((row) =>
      row.state_version !== input.expectedSections[row.section_key]);
    if (latest.status === 'ready' && latest.snapshot &&
        (latest.snapshot.boardVersion !== input.expectedBoardVersion || latestWallet?.wallet_version !== input.expectedWalletVersion || sectionConflict)) {
      return { kind: 'conflict', boardVersion: latest.snapshot.boardVersion, walletVersion: latestWallet?.wallet_version };
    }
    throw error;
  }
}
