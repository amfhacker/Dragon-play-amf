import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readWorkerPlayerPreferences,
  saveWorkerPlayerPreferences,
} from '../src/services/workerPlayerPreferences.ts';

const settings = {
  muted: false,
  hapticsEnabled: true,
  dragonMotionEnabled: false,
  notificationPrefs: { enabled: true, auctions: true, feeding: true, events: true, tasks: true },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('worker preferences client reads a validated same-origin settings snapshot', async () => {
  let request: { input: RequestInfo | URL; init?: RequestInit } | undefined;
  const result = await readWorkerPlayerPreferences(async (input, init) => {
    request = { input, init };
    return jsonResponse({ ok: true, stateVersion: 4, settings });
  });

  assert.equal(request?.input, '/api/player/state');
  assert.equal(request?.init?.method, 'GET');
  assert.equal(request?.init?.credentials, 'same-origin');
  assert.deepEqual(result, { kind: 'loaded', snapshot: { stateVersion: 4, settings } });
});

test('worker preferences client rejects incomplete or unknown preference values', async () => {
  const missingKey = await readWorkerPlayerPreferences(async () => jsonResponse({
    ok: true,
    stateVersion: 0,
    settings: { ...settings, notificationPrefs: { enabled: true, auctions: true, feeding: true, events: true } },
  }));
  const unknownKey = await readWorkerPlayerPreferences(async () => jsonResponse({
    ok: true,
    stateVersion: 0,
    settings: { ...settings, notificationPrefs: { ...settings.notificationPrefs, wallet: true } },
  }));
  assert.deepEqual(missingKey, { kind: 'unavailable', reason: 'invalid-response' });
  assert.deepEqual(unknownKey, { kind: 'unavailable', reason: 'invalid-response' });
});

test('worker preferences client distinguishes authentication, HTTP, and network read failures', async () => {
  assert.deepEqual(await readWorkerPlayerPreferences(async () => jsonResponse({}, 401)), { kind: 'unauthenticated' });
  assert.deepEqual(await readWorkerPlayerPreferences(async () => jsonResponse({}, 503)), { kind: 'unavailable', reason: 'http' });
  assert.deepEqual(await readWorkerPlayerPreferences(async () => { throw new Error('offline'); }), { kind: 'unavailable', reason: 'network' });
});

test('worker preferences client writes only supplied preferences with operation and version tokens', async () => {
  let request: { input: RequestInfo | URL; init?: RequestInit } | undefined;
  const input = {
    operationId: 'settings:test-operation-0001',
    expectedStateVersion: 4,
    preferences: { muted: true, notificationPrefs: { feeding: false } },
  };
  const result = await saveWorkerPlayerPreferences(input, async (url, init) => {
    request = { input: url, init };
    return jsonResponse({ ok: true, stateVersion: 5, settings: { ...settings, muted: true, notificationPrefs: { ...settings.notificationPrefs, feeding: false } }, replayed: false });
  });

  assert.equal(request?.input, '/api/player/state');
  assert.equal(request?.init?.method, 'PUT');
  assert.equal(request?.init?.credentials, 'same-origin');
  assert.deepEqual(JSON.parse(String(request?.init?.body)), input);
  assert.deepEqual(result, {
    kind: 'saved',
    snapshot: { stateVersion: 5, settings: { ...settings, muted: true, notificationPrefs: { ...settings.notificationPrefs, feeding: false } } },
    replayed: false,
  });
});

test('worker preferences client reports version conflict without treating it as a save', async () => {
  const result = await saveWorkerPlayerPreferences({
    operationId: 'settings:test-operation-0002',
    expectedStateVersion: 4,
    preferences: { muted: true },
  }, async () => jsonResponse({ ok: false, error: 'state_conflict', stateVersion: 6, settings }, 409));

  assert.deepEqual(result, { kind: 'conflict', snapshot: { stateVersion: 6, settings } });
});
