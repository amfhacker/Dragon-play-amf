import assert from 'node:assert/strict';
import test from 'node:test';
import type { D1Database } from '../workers/api/db/types.ts';
import worker, { type Env } from '../workers/api/index.ts';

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
