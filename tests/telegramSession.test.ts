import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTelegramBootstrapRequest } from '../src/services/telegramSessionRequest.ts';

test('builds a Worker bootstrap request with Telegram initData and no Supabase bearer', () => {
  assert.deepEqual(
    buildTelegramBootstrapRequest('raw-telegram-init-data'),
    {
      body: JSON.stringify({ initData: 'raw-telegram-init-data' }),
      headers: {
        'content-type': 'application/json',
      },
    }
  );
  assert.equal('authorization' in (buildTelegramBootstrapRequest('raw-telegram-init-data')?.headers ?? {}), false);
});

test('does not build a request when Telegram initData is empty', () => {
  assert.equal(buildTelegramBootstrapRequest(''), null);
});

test('reuses a valid Worker HttpOnly session before requesting Telegram initData', async () => {
  const calls: Array<{ url: string | URL | Request; init?: RequestInit }> = [];
  const fetcher = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({
      ok: true,
      player: { id: 'd1-player-1' },
      expiresAt: '2030-01-01T00:00:00.000Z',
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const { bootstrapTelegramSession } = await import('../src/services/telegramSession.ts');
  const session = await bootstrapTelegramSession(fetcher);
  assert.deepEqual(session, {
    ok: true,
    playerId: 'd1-player-1',
    source: 'existing-session',
    expiresAt: '2030-01-01T00:00:00.000Z',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/session');
  assert.equal(calls[0].init?.credentials, 'same-origin');
});

test('does not bootstrap from an invalid or non-401 Worker response', async () => {
  const { bootstrapTelegramSession } = await import('../src/services/telegramSession.ts');
  let calls = 0;
  const result = await bootstrapTelegramSession(async () => {
    calls += 1;
    return new Response(JSON.stringify({ ok: false }), { status: 503 });
  });
  assert.equal(result, null);
  assert.equal(calls, 1);
});

test('sends only Telegram initData to Worker after a 401 session check', async () => {
  const { bootstrapTelegramSession } = await import('../src/services/telegramSession.ts');
  const calls: Array<{ url: string | URL | Request; init?: RequestInit }> = [];
  const fetcher = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url, init });
    if (calls.length === 1) return new Response(JSON.stringify({ ok: false }), { status: 401 });
    return new Response(JSON.stringify({ ok: true, player: { id: 'd1-player-2' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const result = await bootstrapTelegramSession(fetcher, () => 'signed-telegram-init-data');
  assert.equal(result?.playerId, 'd1-player-2');
  assert.equal(result?.source, 'telegram-bootstrap');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, '/api/telegram/bootstrap');
  assert.equal(calls[1].init?.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), { initData: 'signed-telegram-init-data' });
  assert.equal('authorization' in (calls[1].init?.headers as Record<string, string>), false);
});
