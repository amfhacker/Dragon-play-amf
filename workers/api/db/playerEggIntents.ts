import type { D1Database, D1PreparedStatement } from './types.ts';
import { readPlayerEggBoard } from './playerEggBoard.ts';
import { runPlayerMutationCoordinator } from './playerMutationCoordinator.ts';

const OPERATION_TYPE = 'egg-board.move.v1';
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
 * Equal-item merges are deliberately rejected until their server-side rewards and rules exist.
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
