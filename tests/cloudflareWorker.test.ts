import assert from 'node:assert/strict';
import test from 'node:test';
import type { D1Database } from '../workers/api/db/types.ts';
import worker, { type Env } from '../workers/api/index.ts';
import type { PlayerIntentMessage } from '../workers/api/playerIntentQueue.ts';

function envForTests(environment = 'test', withDatabase = false) {
  const forwarded: string[] = [];
  const env: Env = {
    APP_ENV: environment,
    ASSETS: {
      async fetch(request) {
        forwarded.push(new URL(request.url).pathname);
        return new Response(`asset:${new URL(request.url).pathname}`, {
          headers: { 'content-type': 'text/plain' },
        });
      },
    },
  };
  if (withDatabase) env.DB = {} as D1Database;
  return { env, forwarded };
}

test('GET /api/health returns non-sensitive schema foundation status', async () => {
  const { env } = envForTests('dev', true);
  const response = await worker.fetch(new Request('https://example.test/api/health'), env);
  const body = await response.json() as Record<string, unknown>;

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(body.ok, true);
  assert.equal(body.environment, 'dev');
  assert.equal(body.stage, 'telegram-identity');
  assert.equal(body.persistence, 'd1-binding-configured');
  assert.equal(typeof body.timestamp, 'string');
});

test('unknown API routes return JSON 404 and never fall through to the SPA', async () => {
  const { env, forwarded } = envForTests();
  const response = await worker.fetch(new Request('https://example.test/api/not-built'), env);

  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { ok: false, error: 'not_found' });
  assert.deepEqual(forwarded, []);
});

test('development snapshot endpoint is not exposed outside the dev environment', async () => {
  for (const environment of ['test', 'production', 'local']) {
    const { env } = envForTests(environment, true);
    const response = await worker.fetch(
      new Request('https://example.test/api/player/dev-game-snapshot'),
      env,
    );
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { ok: false, error: 'not_found' });
  }
});

test('health check rejects methods other than GET', async () => {
  const { env } = envForTests();
  const response = await worker.fetch(
    new Request('https://example.test/api/health', { method: 'POST' }),
    env,
  );

  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET');
});

test('non-API routes are served by Static Assets, including direct SPA paths', async () => {
  const { env, forwarded } = envForTests();
  const response = await worker.fetch(new Request('https://example.test/admin/players'), env);

  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'asset:/admin/players');
  assert.deepEqual(forwarded, ['/admin/players']);
});

test('intent intake derives player identity from the Worker session and queues only the allow-listed payload', async () => {
  const sent: PlayerIntentMessage[] = [];
  const token = 'a'.repeat(64);
  const { env } = envForTests('dev', true);
  env.DB = {
    prepare(query: string) {
      return {
        bind() { return this; },
        async first() {
          if (query.includes('FROM player_sessions')) {
            return {
              id: 'player-from-session', telegram_user_id: '123', username: null,
              first_name: 'Test', last_name: null, language_code: null, status: 'ACTIVE',
              created_at: '', updated_at: '', session_expires_at: '2099-01-01T00:00:00.000Z',
            };
          }
          return null;
        },
        async all() { return { success: true, results: [], meta: { changes: 0 } }; },
        async run() { return { success: true, meta: { changes: 0 } }; },
      };
    },
    async batch() { return []; },
  } as unknown as D1Database;
  env.PLAYER_INTENTS = { async send(message) { sent.push(message); } };

  const response = await worker.fetch(new Request('https://example.test/api/player/intents', {
    method: 'POST',
    headers: {
      origin: 'https://example.test',
      cookie: `__Host-dragon_session=${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      kind: 'dragon.breeding.start.v1', operationId: 'breeding-start-intake-001',
      dragonId: 'dragon-1', expectedStateVersion: 3,
    }),
  }), env);

  assert.equal(response.status, 202);
  assert.deepEqual(await response.json(), { ok: true, accepted: true, operationId: 'breeding-start-intake-001' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].playerId, 'player-from-session');
  assert.equal(sent[0].expectedStateVersion, 3);
  assert.equal(sent[0].kind, 'dragon.breeding.start.v1');
});

test('intent intake rejects unauthenticated, cross-origin, and client-supplied identity/payload fields', async () => {
  const sent: PlayerIntentMessage[] = [];
  const { env } = envForTests('dev', true);
  env.DB = {
    prepare(query: string) {
      return {
        bind() { return this; },
        async first() {
          return query.includes('FROM player_sessions') ? {
            id: 'player-from-session', telegram_user_id: '123', username: null,
            first_name: 'Test', last_name: null, language_code: null, status: 'ACTIVE',
            created_at: '', updated_at: '', session_expires_at: '2099-01-01T00:00:00.000Z',
          } : null;
        },
        async all() { return { success: true, results: [], meta: { changes: 0 } }; },
        async run() { return { success: true, meta: { changes: 0 } }; },
      };
    },
    async batch() { return []; },
  } as unknown as D1Database;
  env.PLAYER_INTENTS = { async send(message) { sent.push(message); } };
  const path = 'https://example.test/api/player/intents';
  const unauthenticated = await worker.fetch(new Request(path, {
    method: 'POST', headers: { origin: 'https://example.test', 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'dragon.breeding.start.v1', operationId: 'breeding-start-intake-002', dragonId: 'dragon-1', expectedStateVersion: 0 }),
  }), env);
  assert.equal(unauthenticated.status, 401);

  const crossOrigin = await worker.fetch(new Request(path, {
    method: 'POST', headers: { origin: 'https://attacker.test', 'content-type': 'application/json' }, body: '{}',
  }), env);
  assert.equal(crossOrigin.status, 403);

  const clientIdentity = await worker.fetch(new Request(path, {
    method: 'POST',
    headers: { origin: 'https://example.test', cookie: `__Host-dragon_session=${'a'.repeat(64)}`, 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'dragon.breeding.start.v1', operationId: 'breeding-start-intake-003', dragonId: 'dragon-1', expectedStateVersion: 0, playerId: 'forged-player' }),
  }), env);
  assert.equal(clientIdentity.status, 400);
  assert.deepEqual(sent, []);
});
