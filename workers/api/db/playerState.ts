import type { D1Database } from './types.ts';
import { runPlayerMutationCoordinator, type CoordinatedDomainWrite, type JsonValue } from './playerMutationCoordinator.ts';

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
  /** Internal canonical settings CAS token; the existing HTTP DTO does not expose it yet. */
  settingsVersion: number;
  settings: PlayerPreferences;
}

export type SavePlayerPreferencesResult =
  | { kind: 'saved'; snapshot: PlayerStateSnapshot }
  | { kind: 'replayed'; snapshot: PlayerStateSnapshot }
  | { kind: 'conflict'; snapshot: PlayerStateSnapshot }
  | { kind: 'operation_id_reused' };

interface PlayerStateRow {
  state_version: number;
  settings_version: number;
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
  settingsVersion: number;
  settings: PlayerPreferences;
}

const OPERATION_TYPE = 'player.preferences.update';
const COORDINATOR_RECEIPT_TYPE = 'player.mutation.coordinator.v1';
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
    settingsVersion: Number(row.settings_version),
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

function defaultSnapshot(): PlayerStateSnapshot {
  return {
    stateVersion: 0,
    settingsVersion: 0,
    settings: { ...DEFAULT_SETTINGS, notificationPrefs: { ...DEFAULT_SETTINGS.notificationPrefs } },
  };
}

export async function readPlayerState(db: D1Database, playerId: string): Promise<PlayerStateSnapshot | null> {
  const row = await db.prepare(
    `SELECT COALESCE(m.state_version, 0) AS state_version,
            COALESCE(s.settings_version, 0) AS settings_version,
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isVersionMap(value: unknown): boolean {
  return isRecord(value) && Object.entries(value).every(([domain, version]) =>
    domain.length > 0 && domain.length <= 80 && Number.isSafeInteger(version) && Number(version) >= 0,
  );
}

function parseStoredReceipt(row: ReceiptRow | null): StoredReceipt | null {
  if (!row || row.operation_type !== OPERATION_TYPE) return null;
  try {
    const decoded: unknown = JSON.parse(row.result_json);
    if (!isRecord(decoded)) return null;
    let value = decoded;
    let envelopePayloadHash: string | null = null;
    if (decoded.coordinator !== undefined) {
      if (decoded.coordinator !== COORDINATOR_RECEIPT_TYPE || decoded.operationType !== OPERATION_TYPE ||
          typeof decoded.payloadHash !== 'string' || !isVersionMap(decoded.domainVersionsBefore) ||
          !isVersionMap(decoded.domainVersionsAfter) || !isRecord(decoded.result)) return null;
      value = decoded.result;
      envelopePayloadHash = decoded.payloadHash;
    }
    const payloadHash = envelopePayloadHash ?? value.payloadHash;
    const stateVersion = value.stateVersion;
    const settingsVersion = value.settingsVersion;
    const settings = value.settings;
    if (typeof payloadHash !== 'string' || !Number.isSafeInteger(stateVersion) || Number(stateVersion) < 0 ||
        (settingsVersion !== undefined && (!Number.isSafeInteger(settingsVersion) || Number(settingsVersion) < 0)) ||
        !isRecord(settings) || typeof settings.muted !== 'boolean' ||
        typeof settings.hapticsEnabled !== 'boolean' || typeof settings.dragonMotionEnabled !== 'boolean' ||
        (settings.notificationPrefs !== undefined && !isNotificationPreferences(settings.notificationPrefs))) return null;
    return {
      payloadHash,
      stateVersion: Number(stateVersion),
      settingsVersion: Number(settingsVersion ?? 0),
      settings: {
        muted: settings.muted,
        hapticsEnabled: settings.hapticsEnabled,
        dragonMotionEnabled: settings.dragonMotionEnabled,
        notificationPrefs: settings.notificationPrefs ?? { ...DEFAULT_SETTINGS.notificationPrefs },
      },
    };
  } catch {
    return null;
  }
}

function snapshotFromReceipt(receipt: StoredReceipt): PlayerStateSnapshot {
  return {
    stateVersion: receipt.stateVersion,
    settingsVersion: receipt.settingsVersion,
    settings: receipt.settings,
  };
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
  if (!current) return { kind: 'conflict', snapshot: defaultSnapshot() };
  const nextSettings: PlayerPreferences = {
    ...current.settings,
    ...normalizedPreferences,
    notificationPrefs: { ...current.settings.notificationPrefs, ...normalizedPreferences.notificationPrefs },
  };
  const nextSnapshot: PlayerStateSnapshot = {
    stateVersion: input.expectedStateVersion + 1,
    settingsVersion: current.settingsVersion + 1,
    settings: nextSettings,
  };
  const coordinatorResult: Record<string, JsonValue> = {
    stateVersion: nextSnapshot.stateVersion,
    settingsVersion: nextSnapshot.settingsVersion,
    settings: {
      muted: nextSettings.muted,
      hapticsEnabled: nextSettings.hapticsEnabled,
      dragonMotionEnabled: nextSettings.dragonMotionEnabled,
      notificationPrefs: { ...nextSettings.notificationPrefs },
    },
  };
  const settingsDomain = `settings:${input.playerId}`;
  const settingsWrite: CoordinatedDomainWrite = {
    domain: settingsDomain,
    statement: db.prepare(
      `INSERT INTO player_settings (
         player_id, muted, haptics_enabled, dragon_motion_enabled,
         notification_enabled, notification_auctions, notification_feeding,
         notification_events, notification_tasks, settings_version
       )
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE (? = 0 AND NOT EXISTS (SELECT 1 FROM player_settings WHERE player_id = ?))
           OR (? > 0 AND EXISTS (SELECT 1 FROM player_settings WHERE player_id = ?))
       ON CONFLICT(player_id) DO UPDATE SET
         muted = excluded.muted,
         haptics_enabled = excluded.haptics_enabled,
         dragon_motion_enabled = excluded.dragon_motion_enabled,
         notification_enabled = excluded.notification_enabled,
         notification_auctions = excluded.notification_auctions,
         notification_feeding = excluded.notification_feeding,
         notification_events = excluded.notification_events,
         notification_tasks = excluded.notification_tasks,
         settings_version = excluded.settings_version,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE player_settings.settings_version = ?`,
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
      nextSnapshot.settingsVersion,
      current.settingsVersion,
      input.playerId,
      current.settingsVersion,
      input.playerId,
      current.settingsVersion,
    ),
    expectedChanges: 1,
  };

  let outcome;
  try {
    outcome = await runPlayerMutationCoordinator<Record<string, JsonValue>>(db, {
      playerId: input.playerId,
      operationId: input.operationId,
      operationType: OPERATION_TYPE,
      payloadHash,
      result: coordinatorResult,
      expectedPlayerStateVersion: input.expectedStateVersion,
      expectedVersions: { [settingsDomain]: current.settingsVersion },
      domainVersionsAfter: { [settingsDomain]: nextSnapshot.settingsVersion },
      writes: [settingsWrite],
    });
  } catch (error) {
    const latest = await readPlayerState(db, input.playerId);
    if (!latest || latest.stateVersion !== input.expectedStateVersion ||
        latest.settingsVersion !== current.settingsVersion) {
      return { kind: 'conflict', snapshot: latest ?? defaultSnapshot() };
    }
    throw error;
  }

  if (outcome.kind === 'operation_id_reused') return { kind: 'operation_id_reused' };
  const snapshot = outcome.result as unknown as PlayerStateSnapshot;
  return outcome.kind === 'replayed'
    ? { kind: 'replayed', snapshot }
    : { kind: 'saved', snapshot };
}
