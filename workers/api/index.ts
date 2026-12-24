import { findAuthenticatedPlayer, issuePlayerSession, revokePlayerSession } from './db/sessions.ts';
import { upsertVerifiedTelegramPlayer } from './db/players.ts';
import { readPlayerCoreState } from './db/playerCoreState.ts';
import { feedDragon } from './db/feedDragon.ts';
import { readPlayerGameSnapshot, savePlayerGameSnapshot } from './db/playerGameSnapshot.ts';
import { isNotificationPreferencesPatch, readPlayerState, savePlayerPreferences } from './db/playerState.ts';
import type { PlayerPreferencesPatch } from './db/playerState.ts';
import type { D1Database } from './db/types.ts';
import {
  consumePlayerIntentQueue,
  isPlayerIntentMessage,
  processPlayerIntent,
} from './playerIntentQueue.ts';
import type { PlayerIntentMessage, QueueBatch, QueueProducer } from './playerIntentQueue.ts';
import { processMaturedPlayerBreeding } from './playerBreedingScheduler.ts';
import { TelegramAuthError, validateTelegramInitData } from './telegramAuth.ts';

export interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
  DB?: D1Database;
  APP_ENV?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_INIT_DATA_MAX_AGE_SECONDS?: string;
  PLAYER_INTENTS?: QueueProducer;
}

const SESSION_TTL_SECONDS = 24 * 60 * 60;
const MAX_BOOTSTRAP_BODY_BYTES = 16 * 1024;
const MAX_PLAYER_STATE_BODY_BYTES = 4 * 1024;
const MAX_PLAYER_GAME_SNAPSHOT_BODY_BYTES = 512 * 1024;
const SESSION_COOKIE = '__Host-dragon_session';

function json(body: unknown, status = 200, extraHeaders: HeadersInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extraHeaders,
    },
  });
}

function sessionCookieToken(request: Request): string | null {
  const cookie = request.headers.get('cookie') ?? '';
  for (const item of cookie.split(';')) {
    const separator = item.indexOf('=');
    if (separator < 0 || item.slice(0, separator).trim() !== SESSION_COOKIE) continue;
    const token = item.slice(separator + 1).trim();
    return /^[a-f0-9]{64}$/.test(token) ? token : null;
  }
  return null;
}

function hasSameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin || origin !== new URL(request.url).origin) return false;
  const fetchSite = request.headers.get('sec-fetch-site');
  return fetchSite === null || fetchSite === 'same-origin' || fetchSite === 'none';
}

function sessionCookie(token: string, maxAge: number): string {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

async function readBodyWithinLimit(request: Request, maxBytes: number): Promise<string | null> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(decoder.decode(value, { stream: true }));
  }
  chunks.push(decoder.decode());
  return chunks.join('');
}

function requireDatabase(env: Env): D1Database | null {
  return env.DB ?? null;
}

function isGameStateSnapshotCandidate(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  const nonNegative = (entry: unknown) => typeof entry === 'number' && Number.isFinite(entry) && entry >= 0;
  return state.schemaVersion === 3 && typeof state.username === 'string' &&
    nonNegative(state.corn) && nonNegative(state.stars) && nonNegative(state.AMF) &&
    Array.isArray(state.ducks) && Array.isArray(state.grid) && state.grid.length === 30 &&
    Array.isArray(state.eggQueue) && Array.isArray(state.dailyTasks) &&
    Array.isArray(state.godOrders) && Array.isArray(state.godCards) &&
    Array.isArray(state.claimedAchievements) && state.stats !== null && typeof state.stats === 'object' &&
    state.pack !== null && typeof state.pack === 'object';
}

async function snapshotPayloadHash(snapshotJson: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshotJson));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function handleApi(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);

  if (pathname === '/api/health') {
    if (request.method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET' });
    return json({
      ok: true,
      service: 'dragon-amf-worker',
      environment: env.APP_ENV ?? 'local',
      stage: 'telegram-identity',
      persistence: env.DB ? 'd1-binding-configured' : 'not-configured',
      timestamp: new Date().toISOString(),
    });
  }

  if (pathname === '/api/telegram/bootstrap') {
    if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
    if (!hasSameOrigin(request)) return json({ ok: false, error: 'origin_rejected' }, 403);
    if (!env.DB) return json({ ok: false, error: 'service_unavailable' }, 503);
    if (!env.TELEGRAM_BOT_TOKEN) return json({ ok: false, error: 'auth_not_configured' }, 503);
    const contentLength = Number(request.headers.get('content-length') ?? 0);
    if (contentLength > MAX_BOOTSTRAP_BODY_BYTES) return json({ ok: false, error: 'request_too_large' }, 413);

    let body: unknown;
    try {
      const rawBody = await readBodyWithinLimit(request, MAX_BOOTSTRAP_BODY_BYTES);
      if (rawBody === null) return json({ ok: false, error: 'request_too_large' }, 413);
      body = JSON.parse(rawBody) as unknown;
    } catch {
      return json({ ok: false, error: 'invalid_json' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }
    const initData = (body as Record<string, unknown>).initData;
    if (typeof initData !== 'string' || initData.length > MAX_BOOTSTRAP_BODY_BYTES) {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }

    const configuredMaxAge = env.TELEGRAM_INIT_DATA_MAX_AGE_SECONDS === undefined
      ? 24 * 60 * 60
      : Number(env.TELEGRAM_INIT_DATA_MAX_AGE_SECONDS);
    if (!Number.isSafeInteger(configuredMaxAge) || configuredMaxAge < 60 || configuredMaxAge > 24 * 60 * 60) {
      return json({ ok: false, error: 'auth_not_configured' }, 503);
    }

    try {
      const verifiedUser = await validateTelegramInitData(
        initData,
        env.TELEGRAM_BOT_TOKEN,
        Date.now(),
        configuredMaxAge,
      );
      const player = await upsertVerifiedTelegramPlayer(env.DB, verifiedUser);
      const session = await issuePlayerSession(env.DB, player.id, Date.now(), SESSION_TTL_SECONDS);
      return json({
        ok: true,
        player: {
          id: player.id,
          telegramUserId: player.telegram_user_id,
          username: player.username,
          firstName: player.first_name,
          status: player.status,
        },
        session: { expiresAt: session.expiresAt },
      }, 200, { 'set-cookie': sessionCookie(session.token, SESSION_TTL_SECONDS) });
    } catch (error) {
      if (error instanceof TelegramAuthError) {
        const status = error.code === 'INVALID_HASH' || error.code === 'EXPIRED_INIT_DATA' ? 401 : 400;
        return json({ ok: false, error: error.code.toLowerCase() }, status);
      }
      if (error instanceof Error && error.message === 'PLAYER_NOT_ACTIVE') {
        return json({ ok: false, error: 'player_not_active' }, 403);
      }
      return json({ ok: false, error: 'bootstrap_failed' }, 500);
    }
  }

  if (pathname === '/api/player/core-state') {
    if (request.method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET' });
    if (!env.DB) return json({ ok: false, error: 'service_unavailable' }, 503);
    const token = sessionCookieToken(request);
    if (!token) return json({ ok: false, error: 'unauthorized' }, 401);
    const player = await findAuthenticatedPlayer(env.DB, token);
    if (!player) return json({ ok: false, error: 'unauthorized' }, 401);
    let coreState;
    try {
      coreState = await readPlayerCoreState(env.DB, player.id);
    } catch (error) {
      if (error instanceof Error && error.message === 'PLAYER_CORE_STATE_CORRUPT') {
        return json({ ok: false, error: 'state_corrupt' }, 500);
      }
      throw error;
    }
    if (!coreState) return json({ ok: false, error: 'state_unavailable' }, 409);
    return json({ ok: true, coreState });
  }

  // Development-only convenience persistence. Client snapshots are explicitly untrusted
  // and must never be used to authorize economy, ownership, rewards, or restoration readiness.
  if (pathname === '/api/player/dev-game-snapshot') {
    if (env.APP_ENV !== 'dev') return json({ ok: false, error: 'not_found' }, 404);
    if (request.method !== 'GET' && request.method !== 'PUT') {
      return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET, PUT' });
    }
    if (request.method === 'PUT' && !hasSameOrigin(request)) {
      return json({ ok: false, error: 'origin_rejected' }, 403);
    }
    if (!env.DB) return json({ ok: false, error: 'service_unavailable' }, 503);
    const token = sessionCookieToken(request);
    if (!token) return json({ ok: false, error: 'unauthorized' }, 401);
    const player = await findAuthenticatedPlayer(env.DB, token);
    if (!player) return json({ ok: false, error: 'unauthorized' }, 401);

    if (request.method === 'GET') {
      try {
        const stored = await readPlayerGameSnapshot(env.DB, player.id);
        return json({
          ok: true,
          trust: 'untrusted-client-snapshot',
          snapshotSchemaVersion: 1,
          snapshotVersion: stored?.snapshotVersion ?? 0,
          snapshot: stored?.snapshot ?? null,
        });
      } catch (error) {
        if (error instanceof Error && error.message === 'PLAYER_GAME_SNAPSHOT_CORRUPT') {
          return json({ ok: false, error: 'snapshot_corrupt' }, 500);
        }
        throw error;
      }
    }

    const contentLength = Number(request.headers.get('content-length') ?? 0);
    if (contentLength > MAX_PLAYER_GAME_SNAPSHOT_BODY_BYTES) {
      return json({ ok: false, error: 'request_too_large' }, 413);
    }
    let body: unknown;
    try {
      const rawBody = await readBodyWithinLimit(request, MAX_PLAYER_GAME_SNAPSHOT_BODY_BYTES);
      if (rawBody === null) return json({ ok: false, error: 'request_too_large' }, 413);
      body = JSON.parse(rawBody) as unknown;
    } catch {
      return json({ ok: false, error: 'invalid_json' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }
    const input = body as Record<string, unknown>;
    const allowed = new Set(['operationId', 'expectedSnapshotVersion', 'snapshot']);
    if (Object.keys(input).some((key) => !allowed.has(key)) ||
        typeof input.operationId !== 'string' || input.operationId.length < 16 || input.operationId.length > 128 ||
        !/^[A-Za-z0-9._:-]+$/.test(input.operationId) ||
        !Number.isSafeInteger(input.expectedSnapshotVersion) || Number(input.expectedSnapshotVersion) < 0 ||
        !isGameStateSnapshotCandidate(input.snapshot)) {
      return json({ ok: false, error: 'invalid_snapshot' }, 422);
    }
    const snapshotJson = JSON.stringify(input.snapshot);
    if (new TextEncoder().encode(snapshotJson).byteLength > MAX_PLAYER_GAME_SNAPSHOT_BODY_BYTES) {
      return json({ ok: false, error: 'request_too_large' }, 413);
    }
    const payloadHash = await snapshotPayloadHash(snapshotJson);
    const result = await savePlayerGameSnapshot(env.DB, {
      playerId: player.id,
      operationId: input.operationId,
      expectedSnapshotVersion: Number(input.expectedSnapshotVersion),
      snapshotJson,
      payloadHash,
    });
    if (result.kind === 'operation_id_reused') {
      return json({ ok: false, error: 'operation_id_reused' }, 409);
    }
    if (result.kind === 'conflict') {
      return json({
        ok: false,
        error: 'snapshot_conflict',
        snapshotVersion: result.snapshotVersion,
        trust: 'untrusted-client-snapshot',
      }, 409);
    }
    return json({
      ok: true,
      snapshotVersion: result.snapshotVersion,
      replayed: result.kind === 'replayed',
      trust: 'untrusted-client-snapshot',
    });
  }

  if (pathname === '/api/player/intents/feed-dragon') {
    if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
    if (!hasSameOrigin(request)) return json({ ok: false, error: 'origin_rejected' }, 403);
    if (!env.DB) return json({ ok: false, error: 'service_unavailable' }, 503);
    const token = sessionCookieToken(request);
    if (!token) return json({ ok: false, error: 'unauthorized' }, 401);
    const player = await findAuthenticatedPlayer(env.DB, token);
    if (!player) return json({ ok: false, error: 'unauthorized' }, 401);

    const contentLength = Number(request.headers.get('content-length') ?? 0);
    if (contentLength > 2048) return json({ ok: false, error: 'request_too_large' }, 413);
    let body: unknown;
    try {
      const rawBody = await readBodyWithinLimit(request, 2048);
      if (rawBody === null) return json({ ok: false, error: 'request_too_large' }, 413);
      body = JSON.parse(rawBody) as unknown;
    } catch {
      return json({ ok: false, error: 'invalid_json' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }
    const input = body as Record<string, unknown>;
    const allowedKeys = new Set(['operationId', 'expectedStateVersion', 'dragonId']);
    if (
      Object.keys(input).some((key) => !allowedKeys.has(key)) ||
      typeof input.operationId !== 'string' || input.operationId.length < 16 ||
      input.operationId.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(input.operationId) ||
      !Number.isSafeInteger(input.expectedStateVersion) || Number(input.expectedStateVersion) < 0 ||
      typeof input.dragonId !== 'string' || input.dragonId.length < 1 || input.dragonId.length > 100
    ) return json({ ok: false, error: 'invalid_request' }, 400);

    const result = await feedDragon(env.DB, {
      playerId: player.id,
      operationId: input.operationId,
      expectedStateVersion: Number(input.expectedStateVersion),
      dragonId: input.dragonId,
    });
    if (result.kind === 'conflict') {
      return json({ ok: false, error: 'state_conflict', stateVersion: result.stateVersion }, 409);
    }
    if (result.kind === 'operation_id_reused') return json({ ok: false, error: 'operation_id_reused' }, 409);
    if (result.kind === 'not_found') return json({ ok: false, error: 'dragon_not_found' }, 404);
    if (result.kind === 'invalid_dragon_state') return json({ ok: false, error: 'invalid_dragon_state' }, 409);
    if (result.kind === 'ineligible') return json({ ok: false, error: result.reason }, 409);
    if (result.kind === 'insufficient_energy') {
      return json({ ok: false, error: 'insufficient_energy', requiredEnergy: result.requiredEnergy }, 422);
    }
    return json({ ok: true, replayed: result.kind === 'replayed', receipt: result.receipt });
  }

  if (pathname === '/api/player/intents') {
    if (env.APP_ENV !== 'dev') return json({ ok: false, error: 'not_found' }, 404);
    if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
    if (!hasSameOrigin(request)) return json({ ok: false, error: 'origin_rejected' }, 403);
    if (!env.DB || !env.PLAYER_INTENTS) return json({ ok: false, error: 'queue_unavailable' }, 503);
    const token = sessionCookieToken(request);
    if (!token) return json({ ok: false, error: 'unauthorized' }, 401);
    const player = await findAuthenticatedPlayer(env.DB, token);
    if (!player) return json({ ok: false, error: 'unauthorized' }, 401);

    const rawBody = await readBodyWithinLimit(request, 2048);
    if (rawBody === null) return json({ ok: false, error: 'request_too_large' }, 413);
    let body: unknown;
    try {
      body = JSON.parse(rawBody) as unknown;
    } catch {
      return json({ ok: false, error: 'invalid_json' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }
    const input = body as Record<string, unknown>;
    const allowed = new Set(['kind', 'operationId', 'dragonId', 'expectedStateVersion']);
    if (Object.keys(input).some((key) => !allowed.has(key)) ||
        (input.kind !== 'dragon.breeding.start.v1' && input.kind !== 'dragon.upgrade.breeding-eggs.v1') ||
        typeof input.operationId !== 'string' || input.operationId.length < 16 || input.operationId.length > 128 ||
        !/^[A-Za-z0-9._:-]+$/.test(input.operationId) ||
        typeof input.dragonId !== 'string' || input.dragonId.length < 1 || input.dragonId.length > 100 ||
        !Number.isSafeInteger(input.expectedStateVersion) || Number(input.expectedStateVersion) < 0) {
      return json({ ok: false, error: 'invalid_intent' }, 400);
    }
    const message: PlayerIntentMessage = {
      schemaVersion: 1,
      kind: input.kind,
      playerId: player.id,
      dragonId: input.dragonId,
      operationId: input.operationId,
      expectedStateVersion: Number(input.expectedStateVersion),
      acceptedAt: Date.now(),
    };
    if (!isPlayerIntentMessage(message)) return json({ ok: false, error: 'invalid_intent' }, 400);
    try {
      await env.PLAYER_INTENTS.send(message, { contentType: 'json' });
    } catch {
      return json({ ok: false, error: 'queue_unavailable' }, 503);
    }
    return json({ ok: true, accepted: true, operationId: message.operationId }, 202);
  }

  if (pathname === '/api/player/state') {
    if (request.method !== 'GET' && request.method !== 'PUT') {
      return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET, PUT' });
    }
    if (request.method === 'PUT' && !hasSameOrigin(request)) {
      return json({ ok: false, error: 'origin_rejected' }, 403);
    }
    if (!env.DB) return json({ ok: false, error: 'service_unavailable' }, 503);
    const token = sessionCookieToken(request);
    if (!token) return json({ ok: false, error: 'unauthorized' }, 401);
    const player = await findAuthenticatedPlayer(env.DB, token);
    if (!player) return json({ ok: false, error: 'unauthorized' }, 401);

    if (request.method === 'GET') {
      const snapshot = await readPlayerState(env.DB, player.id);
      if (!snapshot) return json({ ok: false, error: 'unauthorized' }, 401);
      return json({ ok: true, stateVersion: snapshot.stateVersion, settings: snapshot.settings });
    }

    const contentLength = Number(request.headers.get('content-length') ?? 0);
    if (contentLength > MAX_PLAYER_STATE_BODY_BYTES) return json({ ok: false, error: 'request_too_large' }, 413);
    let body: unknown;
    try {
      const rawBody = await readBodyWithinLimit(request, MAX_PLAYER_STATE_BODY_BYTES);
      if (rawBody === null) return json({ ok: false, error: 'request_too_large' }, 413);
      body = JSON.parse(rawBody) as unknown;
    } catch {
      return json({ ok: false, error: 'invalid_json' }, 400);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }

    const input = body as Record<string, unknown>;
    const allowedTopLevel = new Set(['operationId', 'expectedStateVersion', 'preferences']);
    if (Object.keys(input).some((key) => !allowedTopLevel.has(key))) {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }
    if (
      typeof input.operationId !== 'string' ||
      input.operationId.length < 16 ||
      input.operationId.length > 128 ||
      !/^[A-Za-z0-9._:-]+$/.test(input.operationId) ||
      !Number.isSafeInteger(input.expectedStateVersion) ||
      Number(input.expectedStateVersion) < 0 ||
      !input.preferences ||
      typeof input.preferences !== 'object' ||
      Array.isArray(input.preferences)
    ) {
      return json({ ok: false, error: 'invalid_request' }, 400);
    }

    const preferences = input.preferences as Record<string, unknown>;
    const allowedPreferences = new Set(['muted', 'hapticsEnabled', 'dragonMotionEnabled', 'notificationPrefs']);
    const entries = Object.entries(preferences);
    if (
      entries.length === 0 ||
      entries.some(([key, value]) => {
        if (!allowedPreferences.has(key)) return true;
        return key === 'notificationPrefs'
          ? !isNotificationPreferencesPatch(value)
          : typeof value !== 'boolean';
      })
    ) {
      return json({ ok: false, error: 'invalid_preferences' }, 400);
    }

    const result = await savePlayerPreferences(env.DB, {
      playerId: player.id,
      operationId: input.operationId,
      expectedStateVersion: Number(input.expectedStateVersion),
      preferences: preferences as PlayerPreferencesPatch,
    });
    if (result.kind === 'operation_id_reused') {
      return json({ ok: false, error: 'operation_id_reused' }, 409);
    }
    if (result.kind === 'conflict') {
      return json({
        ok: false,
        error: 'state_conflict',
        stateVersion: result.snapshot.stateVersion,
        settings: result.snapshot.settings,
      }, 409);
    }
    return json({
      ok: true,
      stateVersion: result.snapshot.stateVersion,
      settings: result.snapshot.settings,
      replayed: result.kind === 'replayed',
    });
  }

  if (pathname === '/api/session' || pathname === '/api/session/logout' || pathname === '/api/admin/me') {
    if (pathname === '/api/session' && request.method !== 'GET') {
      return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET' });
    }
    if (pathname === '/api/session/logout' && request.method !== 'POST') {
      return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'POST' });
    }
    if (pathname === '/api/session/logout' && !hasSameOrigin(request)) {
      return json({ ok: false, error: 'origin_rejected' }, 403);
    }
    if (pathname === '/api/admin/me' && request.method !== 'GET') {
      return json({ ok: false, error: 'method_not_allowed' }, 405, { allow: 'GET' });
    }
    if (!env.DB) return json({ ok: false, error: 'service_unavailable' }, 503);
    const token = sessionCookieToken(request);
    if (!token) return json({ ok: false, error: 'unauthorized' }, 401);

    if (pathname === '/api/session/logout') {
      const revoked = await revokePlayerSession(env.DB, token);
      return revoked
        ? json({ ok: true }, 200, { 'set-cookie': sessionCookie('', 0) })
        : json({ ok: false, error: 'unauthorized' }, 401);
    }

    const player = await findAuthenticatedPlayer(env.DB, token);
    if (!player) return json({ ok: false, error: 'unauthorized' }, 401);
    if (pathname === '/api/admin/me') {
      const admin = await env.DB.prepare(
        `SELECT role FROM admin_roles WHERE player_id = ? LIMIT 1`,
      ).bind(player.id).first<{ role: string }>();
      return admin
        ? json({ ok: true, playerId: player.id, role: admin.role })
        : json({ ok: false, error: 'forbidden' }, 403);
    }
    return json({
      ok: true,
      player: {
        id: player.id,
        telegramUserId: player.telegram_user_id,
        username: player.username,
        firstName: player.first_name,
        status: player.status,
      },
      expiresAt: player.session_expires_at,
    });
  }

  return json({ ok: false, error: 'not_found' }, 404);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) return handleApi(request, env);
    return env.ASSETS.fetch(request);
  },
  async queue(batch: QueueBatch<unknown>, env: Env): Promise<void> {
    if (!env.DB) {
      for (const message of batch.messages) message.retry({ delaySeconds: 30 });
      return;
    }
    await consumePlayerIntentQueue(batch, async (message) => processPlayerIntent(env.DB as D1Database, message));
  },
  async scheduled(
    _controller: { scheduledTime: number; cron: string },
    env: Env,
    context: { waitUntil(promise: Promise<unknown>): void },
  ): Promise<void> {
    if (env.APP_ENV !== 'dev' || !env.DB) return;
    context.waitUntil(processMaturedPlayerBreeding(env.DB, Date.now()));
  },
};
