import type { D1Database } from './types.ts';

interface SnapshotRow {
  snapshot_schema_version: number;
  game_schema_version: number;
  snapshot_version: number;
  snapshot_json: string;
  last_operation_id: string;
  last_payload_hash: string;
}

export interface PlayerGameSnapshot {
  snapshotVersion: number;
  gameSchemaVersion: 3;
  snapshot: Record<string, unknown>;
}

export type SavePlayerGameSnapshotResult =
  | { kind: 'saved'; snapshotVersion: number }
  | { kind: 'replayed'; snapshotVersion: number }
  | { kind: 'conflict'; snapshotVersion: number }
  | { kind: 'operation_id_reused' };

export async function readPlayerGameSnapshot(
  db: D1Database,
  playerId: string,
): Promise<PlayerGameSnapshot | null> {
  const row = await db.prepare(
    `SELECT snapshot_schema_version, game_schema_version, snapshot_version, snapshot_json,
            last_operation_id, last_payload_hash
       FROM dev_player_game_snapshots
      WHERE player_id = ?
      LIMIT 1`,
  ).bind(playerId).first<SnapshotRow>();
  if (!row) return null;
  if (row.snapshot_schema_version !== 1 || row.game_schema_version !== 3 ||
      !Number.isSafeInteger(row.snapshot_version) || row.snapshot_version < 1) {
    throw new Error('PLAYER_GAME_SNAPSHOT_CORRUPT');
  }
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(row.snapshot_json);
  } catch {
    throw new Error('PLAYER_GAME_SNAPSHOT_CORRUPT');
  }
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new Error('PLAYER_GAME_SNAPSHOT_CORRUPT');
  }
  return {
    snapshotVersion: row.snapshot_version,
    gameSchemaVersion: 3,
    snapshot: snapshot as Record<string, unknown>,
  };
}

export async function savePlayerGameSnapshot(
  db: D1Database,
  input: {
    playerId: string;
    operationId: string;
    expectedSnapshotVersion: number;
    snapshotJson: string;
    payloadHash: string;
  },
): Promise<SavePlayerGameSnapshotResult> {
  const current = await db.prepare(
    `SELECT snapshot_version, last_operation_id, last_payload_hash
       FROM dev_player_game_snapshots
      WHERE player_id = ?
      LIMIT 1`,
  ).bind(input.playerId).first<Pick<SnapshotRow, 'snapshot_version' | 'last_operation_id' | 'last_payload_hash'>>();

  if (current?.last_operation_id === input.operationId) {
    return current.last_payload_hash === input.payloadHash
      ? { kind: 'replayed', snapshotVersion: current.snapshot_version }
      : { kind: 'operation_id_reused' };
  }

  let result;
  if (input.expectedSnapshotVersion === 0) {
    result = await db.prepare(
      `INSERT OR IGNORE INTO dev_player_game_snapshots (
         player_id, snapshot_schema_version, game_schema_version, snapshot_version,
         snapshot_json, last_operation_id, last_payload_hash
       ) VALUES (?, 1, 3, 1, ?, ?, ?)`,
    ).bind(input.playerId, input.snapshotJson, input.operationId, input.payloadHash).run();
  } else {
    result = await db.prepare(
      `UPDATE dev_player_game_snapshots
          SET snapshot_version = snapshot_version + 1,
              snapshot_json = ?,
              last_operation_id = ?,
              last_payload_hash = ?,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE player_id = ? AND snapshot_version = ?
          AND snapshot_schema_version = 1 AND game_schema_version = 3`,
    ).bind(input.snapshotJson, input.operationId, input.payloadHash,
      input.playerId, input.expectedSnapshotVersion).run();
  }

  if (result.success && result.meta.changes === 1) {
    return { kind: 'saved', snapshotVersion: input.expectedSnapshotVersion + 1 };
  }

  const after = await db.prepare(
    `SELECT snapshot_version, last_operation_id, last_payload_hash
       FROM dev_player_game_snapshots
      WHERE player_id = ?
      LIMIT 1`,
  ).bind(input.playerId).first<Pick<SnapshotRow, 'snapshot_version' | 'last_operation_id' | 'last_payload_hash'>>();
  if (after?.last_operation_id === input.operationId) {
    return after.last_payload_hash === input.payloadHash
      ? { kind: 'replayed', snapshotVersion: after.snapshot_version }
      : { kind: 'operation_id_reused' };
  }
  return { kind: 'conflict', snapshotVersion: after?.snapshot_version ?? 0 };
}
