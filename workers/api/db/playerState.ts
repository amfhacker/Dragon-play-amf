import type { D1Database } from './types.ts';

export interface PlayerPreferences {
  muted: boolean;
  hapticsEnabled: boolean;
  dragonMotionEnabled: boolean;
  notificationPrefs: PlayerNotificationPreferences;
}

export interface PlayerNotificationPreferences {
  enabled: boolean;
  auctions: boolean;
  feeding: boolean;
  events: boolean;
  tasks: boolean;
}

export type PlayerPreferencesPatch = {
  muted?: boolean;
  hapticsEnabled?: boolean;
  dragonMotionEnabled?: boolean;
  notificationPrefs?: Partial<PlayerNotificationPreferences>;
}

export interface PlayerStateSnapshot {
  stateVersion: number;
  settings: PlayerPreferences;
}

export type SavePlayerPreferencesResult =
  | { kind: 'saved'; snapshot: PlayerStateSnapshot }
  | { kind: 'replayed'; snapshot: PlayerStateSnapshot }
  | { kind: 'conflict'; snapshot: PlayerStateSnapshot }
  | { kind: 'operation_id_reused' };

interface PlayerStateRow {
  state_version: number;
  muted: number;
  haptics_enabled: number;
  dragon_motion_enabled: number;
  notification_enabled: number;
  notification_auctions: number;
  notification_feeding: number;
  notification_events: number;
  notification_tasks: number;
}

interface ReceiptRow {
  operation_type: string;
  result_json: string;
}

interface StoredReceipt {
  payloadHash: string;
  stateVersion: number;
  settings: PlayerPreferences;
}

const OPERATION_TYPE = 'player.preferences.update';
const DEFAULT_SETTINGS: PlayerPreferences = {
  muted: false,
  hapticsEnabled: true,
  dragonMotionEnabled: false,
  notificationPrefs: { enabled: true, auctions: true, feeding: true, events: true, tasks: true },
};

export function isNotificationPreferencesPatch(value: unknown): value is Partial<PlayerNotificationPreferences> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const preferences = value as Record<string, unknown>;
  const allowedKeys = new Set(['enabled', 'auctions', 'feeding', 'events', 'tasks']);
  const entries = Object.entries(preferences);
  return entries.length > 0 && entries.every(([key, preference]) =>
    allowedKeys.has(key) && typeof preference === 'boolean');
}

function isNotificationPreferences(value: unknown): value is PlayerNotificationPreferences {
  return isNotificationPreferencesPatch(value) &&
    ['enabled', 'auctions', 'feeding', 'events', 'tasks'].every((key) => Object.hasOwn(value, key));
}

function snapshotFromRow(row: PlayerStateRow | null): PlayerStateSnapshot | null {
  if (!row) return null;
  return {
    stateVersion: Number(row.state_version),
    settings: {
      muted: Number(row.muted) === 1,
      hapticsEnabled: Number(row.haptics_enabled) === 1,
      dragonMotionEnabled: Number(row.dragon_motion_enabled) === 1,
      notificationPrefs: {
        enabled: Number(row.notification_enabled) === 1,
        auctions: Number(row.notification_auctions) === 1,
        feeding: Number(row.notification_feeding) === 1,
        events: Number(row.notification_events) === 1,
        tasks: Number(row.notification_tasks) === 1,
      },
    },
  };
}

export async function readPlayerState(db: D1Database, playerId: string): Promise<PlayerStateSnapshot | null> {
  const row = await db.prepare(
    `SELECT COALESCE(m.state_version, 0) AS state_version,
            COALESCE(s.muted, 0) AS muted,
            COALESCE(s.haptics_enabled, 1) AS haptics_enabled,
            COALESCE(s.dragon_motion_enabled, 0) AS dragon_motion_enabled,
            COALESCE(s.notification_enabled, 1) AS notification_enabled,
            COALESCE(s.notification_auctions, 1) AS notification_auctions,
            COALESCE(s.notification_feeding, 1) AS notification_feeding,
            COALESCE(s.notification_events, 1) AS notification_events,
            COALESCE(s.notification_tasks, 1) AS notification_tasks
       FROM players AS p
       LEFT JOIN player_state_meta AS m ON m.player_id = p.id
       LEFT JOIN player_settings AS s ON s.player_id = p.id
      WHERE p.id = ?
      LIMIT 1`,
  ).bind(playerId).first<PlayerStateRow>();
  return snapshotFromRow(row);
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

function parseStoredReceipt(row: ReceiptRow | null): StoredReceipt | null {
  if (!row || row.operation_type !== OPERATION_TYPE) return null;
  try {
    const value = JSON.parse(row.result_json) as Partial<StoredReceipt>;
    if (
      typeof value.payloadHash !== 'string' ||
      !Number.isSafeInteger(value.stateVersion) ||
      !value.settings ||
      typeof value.settings.muted !== 'boolean' ||
      typeof value.settings.hapticsEnabled !== 'boolean' ||
      typeof value.settings.dragonMotionEnabled !== 'boolean' ||
      (value.settings.notificationPrefs !== undefined && !isNotificationPreferences(value.settings.notificationPrefs))
    ) return null;
    return {
      ...(value as StoredReceipt),
      settings: {
        ...value.settings,
        notificationPrefs: value.settings.notificationPrefs ?? DEFAULT_SETTINGS.notificationPrefs,
      },
    };
  } catch {
    return null;
  }
}

function snapshotFromReceipt(receipt: StoredReceipt): PlayerStateSnapshot {
  return { stateVersion: receipt.stateVersion, settings: receipt.settings };
}

export async function savePlayerPreferences(
  db: D1Database,
  input: {
    playerId: string;
    operationId: string;
    expectedStateVersion: number;
    preferences: PlayerPreferencesPatch;
  },
): Promise<SavePlayerPreferencesResult> {
  const normalizedPreferences: PlayerPreferencesPatch = {
    ...input.preferences,
    ...(input.preferences.notificationPrefs
      ? { notificationPrefs: Object.fromEntries(Object.entries(input.preferences.notificationPrefs).sort(([left], [right]) => left.localeCompare(right))) }
      : {}),
  };
  const preferenceEntries = Object.entries(normalizedPreferences).sort(([left], [right]) => left.localeCompare(right));
  const payloadHash = await hashPayload(JSON.stringify({
    expectedStateVersion: input.expectedStateVersion,
    preferences: preferenceEntries,
  }));

  const priorReceiptRow = await findReceipt(db, input.playerId, input.operationId);
  if (priorReceiptRow) {
    const priorReceipt = parseStoredReceipt(priorReceiptRow);
    if (!priorReceipt || priorReceipt.payloadHash !== payloadHash) return { kind: 'operation_id_reused' };
    return { kind: 'replayed', snapshot: snapshotFromReceipt(priorReceipt) };
  }

  const current = await readPlayerState(db, input.playerId);
  if (!current) return { kind: 'conflict', snapshot: { stateVersion: 0, settings: DEFAULT_SETTINGS } };
  const nextSettings: PlayerPreferences = {
    ...current.settings,
    ...normalizedPreferences,
    notificationPrefs: { ...current.settings.notificationPrefs, ...normalizedPreferences.notificationPrefs },
  };
  const nextVersion = input.expectedStateVersion + 1;
  const resultJson = JSON.stringify({ payloadHash, stateVersion: nextVersion, settings: nextSettings });

  const marker = `EXISTS (
    SELECT 1 FROM player_state_meta
     WHERE player_id = ? AND state_version = ? AND last_operation_id = ? AND last_payload_hash = ?
  )`;
  const noReceipt = `NOT EXISTS (
    SELECT 1 FROM operation_receipts
     WHERE player_id = ? AND operation_id = ?
  )`;
  const results = await db.batch([
    db.prepare(
      `INSERT INTO player_state_meta (player_id, state_version)
       VALUES (?, 0)
       ON CONFLICT(player_id) DO NOTHING`,
    ).bind(input.playerId),
    db.prepare(
      `UPDATE player_state_meta
          SET state_version = state_version + 1,
              last_operation_id = ?,
              last_payload_hash = ?,
              updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE player_id = ? AND state_version = ?`,
    ).bind(input.operationId, payloadHash, input.playerId, input.expectedStateVersion),
    db.prepare(
      `INSERT INTO player_settings (
         player_id, muted, haptics_enabled, dragon_motion_enabled,
         notification_enabled, notification_auctions, notification_feeding, notification_events, notification_tasks
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE ${marker} AND ${noReceipt}
       ON CONFLICT(player_id) DO UPDATE SET
         muted = excluded.muted,
         haptics_enabled = excluded.haptics_enabled,
         dragon_motion_enabled = excluded.dragon_motion_enabled,
         notification_enabled = excluded.notification_enabled,
         notification_auctions = excluded.notification_auctions,
         notification_feeding = excluded.notification_feeding,
         notification_events = excluded.notification_events,
         notification_tasks = excluded.notification_tasks,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE ${marker} AND ${noReceipt}`,
    ).bind(
      input.playerId,
      Number(nextSettings.muted),
      Number(nextSettings.hapticsEnabled),
      Number(nextSettings.dragonMotionEnabled),
      Number(nextSettings.notificationPrefs.enabled),
      Number(nextSettings.notificationPrefs.auctions),
      Number(nextSettings.notificationPrefs.feeding),
      Number(nextSettings.notificationPrefs.events),
      Number(nextSettings.notificationPrefs.tasks),
      input.playerId,
      nextVersion,
      input.operationId,
      payloadHash,
      input.playerId,
      input.operationId,
      input.playerId,
      nextVersion,
      input.operationId,
      payloadHash,
      input.playerId,
      input.operationId,
    ),
    db.prepare(
      `INSERT INTO operation_receipts (player_id, operation_id, operation_type, result_json)
       SELECT ?, ?, ?, ?
        WHERE ${marker} AND ${noReceipt}`,
    ).bind(
      input.playerId,
      input.operationId,
      OPERATION_TYPE,
      resultJson,
      input.playerId,
      nextVersion,
      input.operationId,
      payloadHash,
      input.playerId,
      input.operationId,
    ),
  ]);

  if (results[1]?.meta.changes === 1) {
    if (results[2]?.meta.changes !== 1 || results[3]?.meta.changes !== 1) {
      throw new Error('PLAYER_STATE_ATOMIC_WRITE_INVARIANT_FAILED');
    }
    return { kind: 'saved', snapshot: { stateVersion: nextVersion, settings: nextSettings } };
  }

  const receiptAfterRace = await findReceipt(db, input.playerId, input.operationId);
  if (receiptAfterRace) {
    const parsed = parseStoredReceipt(receiptAfterRace);
    if (!parsed || parsed.payloadHash !== payloadHash) return { kind: 'operation_id_reused' };
    return { kind: 'replayed', snapshot: snapshotFromReceipt(parsed) };
  }

  const latest = await readPlayerState(db, input.playerId);
  return { kind: 'conflict', snapshot: latest ?? { stateVersion: 0, settings: DEFAULT_SETTINGS } };
}
