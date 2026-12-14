export interface WorkerNotificationPreferences {
  enabled: boolean;
  auctions: boolean;
  feeding: boolean;
  events: boolean;
  tasks: boolean;
}

export interface WorkerPlayerPreferences {
  muted: boolean;
  hapticsEnabled: boolean;
  dragonMotionEnabled: boolean;
  notificationPrefs: WorkerNotificationPreferences;
}

export type WorkerPlayerPreferencesPatch = {
  muted?: boolean;
  hapticsEnabled?: boolean;
  dragonMotionEnabled?: boolean;
  notificationPrefs?: Partial<WorkerNotificationPreferences>;
};

export interface WorkerPlayerPreferencesSnapshot {
  stateVersion: number;
  settings: WorkerPlayerPreferences;
}

export type ReadWorkerPlayerPreferencesResult =
  | { kind: 'loaded'; snapshot: WorkerPlayerPreferencesSnapshot }
  | { kind: 'unauthenticated' }
  | { kind: 'unavailable'; reason: 'http' | 'network' | 'invalid-response' };

export type SaveWorkerPlayerPreferencesResult =
  | { kind: 'saved'; snapshot: WorkerPlayerPreferencesSnapshot; replayed: boolean }
  | { kind: 'conflict'; snapshot: WorkerPlayerPreferencesSnapshot }
  | { kind: 'unauthenticated' }
  | { kind: 'unavailable'; reason: 'http' | 'network' | 'invalid-response' };

export interface SaveWorkerPlayerPreferencesInput {
  operationId: string;
  expectedStateVersion: number;
  preferences: WorkerPlayerPreferencesPatch;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const NOTIFICATION_KEYS = ['enabled', 'auctions', 'feeding', 'events', 'tasks'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseSettings(value: unknown): WorkerPlayerPreferences | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.muted !== 'boolean' ||
    typeof value.hapticsEnabled !== 'boolean' ||
    typeof value.dragonMotionEnabled !== 'boolean' ||
    !isRecord(value.notificationPrefs)
  ) return null;

  const notificationPrefs = value.notificationPrefs;
  if (
    Object.keys(notificationPrefs).length !== NOTIFICATION_KEYS.length ||
    Object.keys(notificationPrefs).some((key) => !NOTIFICATION_KEYS.includes(key as (typeof NOTIFICATION_KEYS)[number]) || typeof notificationPrefs[key] !== 'boolean') ||
    NOTIFICATION_KEYS.some((key) => typeof notificationPrefs[key] !== 'boolean')
  ) return null;

  return {
    muted: value.muted,
    hapticsEnabled: value.hapticsEnabled,
    dragonMotionEnabled: value.dragonMotionEnabled,
    notificationPrefs: {
      enabled: notificationPrefs.enabled as boolean,
      auctions: notificationPrefs.auctions as boolean,
      feeding: notificationPrefs.feeding as boolean,
      events: notificationPrefs.events as boolean,
      tasks: notificationPrefs.tasks as boolean,
    },
  };
}

function parseSnapshot(value: unknown): WorkerPlayerPreferencesSnapshot | null {
  if (!isRecord(value) || !Number.isSafeInteger(value.stateVersion) || Number(value.stateVersion) < 0) return null;
  const settings = parseSettings(value.settings);
  if (!settings) return null;
  return { stateVersion: Number(value.stateVersion), settings };
}

async function readJson(response: Response): Promise<unknown | null> {
  try {
    return await response.json() as unknown;
  } catch {
    return null;
  }
}

export async function readWorkerPlayerPreferences(
  fetchImpl: FetchLike = fetch,
): Promise<ReadWorkerPlayerPreferencesResult> {
  try {
    const response = await fetchImpl('/api/player/state', {
      method: 'GET',
      credentials: 'same-origin',
    });
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (!response.ok) return { kind: 'unavailable', reason: 'http' };
    const body = await readJson(response);
    if (!isRecord(body) || body.ok !== true) return { kind: 'unavailable', reason: 'invalid-response' };
    const snapshot = parseSnapshot({ stateVersion: body.stateVersion, settings: body.settings });
    return snapshot ? { kind: 'loaded', snapshot } : { kind: 'unavailable', reason: 'invalid-response' };
  } catch {
    return { kind: 'unavailable', reason: 'network' };
  }
}

export async function saveWorkerPlayerPreferences(
  input: SaveWorkerPlayerPreferencesInput,
  fetchImpl: FetchLike = fetch,
): Promise<SaveWorkerPlayerPreferencesResult> {
  try {
    const response = await fetchImpl('/api/player/state', {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (response.status === 401) return { kind: 'unauthenticated' };
    if (response.status !== 409 && !response.ok) return { kind: 'unavailable', reason: 'http' };
    const body = await readJson(response);
    if (!isRecord(body)) return { kind: 'unavailable', reason: 'invalid-response' };
    const snapshot = parseSnapshot({ stateVersion: body.stateVersion, settings: body.settings });
    if (!snapshot) return { kind: 'unavailable', reason: 'invalid-response' };
    if (response.status === 409) {
      return body.error === 'state_conflict'
        ? { kind: 'conflict', snapshot }
        : { kind: 'unavailable', reason: 'http' };
    }
    if (body.ok !== true || typeof body.replayed !== 'boolean') {
      return { kind: 'unavailable', reason: 'invalid-response' };
    }
    return { kind: 'saved', snapshot, replayed: body.replayed };
  } catch {
    return { kind: 'unavailable', reason: 'network' };
  }
}
