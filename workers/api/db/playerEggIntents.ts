import type { D1Database } from './types.ts';
import { readPlayerEggBoard } from './playerEggBoard.ts';

const OPERATION_TYPE = 'egg-board.move.v1';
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
    const value = JSON.parse(row.result_json) as Partial<StoredReceipt>;
    if (
      typeof value.payloadHash !== 'string' || !/^[0-9a-f]{64}$/.test(value.payloadHash) ||
      !isSafeIntegerAtLeast(value.boardVersion, 1) ||
      !isCellIndex(value.fromIndex) || !isCellIndex(value.toIndex)
    ) return null;
    return value as StoredReceipt;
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
    !isSafeIntegerAtLeast(input.expectedBoardVersion, 0) ||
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
  const storedReceipt: StoredReceipt = {
    payloadHash,
    boardVersion: nextVersion,
    fromIndex: input.fromIndex,
    toIndex: input.toIndex,
  };
  const resultJson = JSON.stringify(storedReceipt);
  const nextSourceItem = target.item;
  const nextTargetItem = source.item;
  const results = await db.batch([
    db.prepare(
      `UPDATE player_egg_boards
          SET board_version = board_version + 1, updated_at = ?
        WHERE player_id = ? AND schema_version = 1 AND board_version = ?
          AND NOT EXISTS (
            SELECT 1 FROM operation_receipts WHERE player_id = ? AND operation_id = ?
          )
          AND EXISTS (
            SELECT 1 FROM player_egg_cells
             WHERE player_id = ? AND cell_index = ? AND item_type IS ? AND locked = 0
          )
          AND EXISTS (
            SELECT 1 FROM player_egg_cells
             WHERE player_id = ? AND cell_index = ? AND item_type IS ? AND locked = 0
          )`,
    ).bind(
      now,
      input.playerId,
      input.expectedBoardVersion,
      input.playerId,
      input.operationId,
      input.playerId,
      input.fromIndex,
      source.item,
      input.playerId,
      input.toIndex,
      target.item,
    ),
    db.prepare(
      `UPDATE player_egg_cells
          SET item_type = CASE cell_index WHEN ? THEN ? WHEN ? THEN ? ELSE item_type END
        WHERE player_id = ? AND cell_index IN (?, ?)
          AND EXISTS (
            SELECT 1 FROM player_egg_boards WHERE player_id = ? AND board_version = ?
          )`,
    ).bind(
      input.fromIndex,
      nextSourceItem,
      input.toIndex,
      nextTargetItem,
      input.playerId,
      input.fromIndex,
      input.toIndex,
      input.playerId,
      nextVersion,
    ),
    db.prepare(
      `INSERT INTO operation_receipts (player_id, operation_id, operation_type, result_json)
       SELECT ?, ?, ?, ?
        WHERE changes() = 2
          AND EXISTS (
            SELECT 1 FROM player_egg_boards WHERE player_id = ? AND board_version = ?
          )`,
    ).bind(input.playerId, input.operationId, OPERATION_TYPE, resultJson, input.playerId, nextVersion),
  ]);

  if (results[0]?.meta.changes === 1) {
    if (results[1]?.meta.changes !== 2 || results[2]?.meta.changes !== 1) {
      throw new Error('EGG_BOARD_MOVE_ATOMIC_WRITE_INVARIANT_FAILED');
    }
    return {
      kind: 'moved',
      receipt: { boardVersion: nextVersion, fromIndex: input.fromIndex, toIndex: input.toIndex },
    };
  }

  const receiptAfterRace = await findReceipt(db, input.playerId, input.operationId);
  if (receiptAfterRace) {
    const priorReceipt = parseReceipt(receiptAfterRace);
    if (!priorReceipt || priorReceipt.payloadHash !== payloadHash) return { kind: 'operation_id_reused' };
    const { boardVersion, fromIndex, toIndex } = priorReceipt;
    return { kind: 'replayed', receipt: { boardVersion, fromIndex, toIndex } };
  }

  const latest = await readPlayerEggBoard(db, input.playerId);
  return latest.status === 'ready' && latest.snapshot
    ? { kind: 'conflict', boardVersion: latest.snapshot.boardVersion }
    : { kind: 'board_not_ready' };
}
