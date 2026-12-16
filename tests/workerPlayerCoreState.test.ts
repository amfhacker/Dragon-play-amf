import assert from 'node:assert/strict';
import test from 'node:test';
import { readReadyPlayerCoreState } from '../src/services/workerPlayerCoreState.ts';

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 2,
    stateVersion: 0,
    profile: { username: null, firstName: 'Test' },
    wallet: { cornUnits: 0, starsUnits: 0, amfCents: 0, allianceCoinUnits: 0, medalUnits: 0 },
    dragons: [],
    inventory: [],
    sections: {},
    restoration: { status: 'ready', supportedDomains: ['all-game-state'], missingDomains: [] },
    preferences: {
      muted: false, hapticsEnabled: true, dragonMotionEnabled: false,
      notificationPrefs: { enabled: true, auctions: true, feeding: true, events: true, tasks: true },
    },
    ...overrides,
  };
}

function response(coreState: unknown, status = 200): Response {
  return new Response(JSON.stringify({ ok: true, coreState }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const COMPLETE_RESTORE_DOMAINS = [
  'player-profile', 'wallet', 'owned-dragons', 'inventory', 'display-preferences',
  'versioned-json-sections', 'complete-egg-board-and-breeding-storage',
  'dragon-customization-vault-storage', 'server-authoritative-claims-and-progression',
  'market-and-escrow-domain-storage', 'alliance-and-competition-domain-storage',
  'react-game-state-round-trip-adapter',
];

test('core-state client uses same-origin GET and fails closed on incomplete ready coverage', async () => {
  let request: { input: RequestInfo | URL; init?: RequestInit } | undefined;
  const result = await readReadyPlayerCoreState(async (input, init) => {
    request = { input, init };
    return response(snapshot());
  });

  assert.equal(request?.input, '/api/player/core-state');
  assert.equal(request?.init?.method, 'GET');
  assert.equal(request?.init?.credentials, 'same-origin');
  assert.equal(result.kind, 'partial');
  if (result.kind === 'partial') {
    assert.ok(result.missingDomains.includes('player-profile'));
    assert.ok(result.missingDomains.includes('section:profile'));
  }
});

test('core-state client reports missing canonical section fields even when server says ready', async () => {
  const result = await readReadyPlayerCoreState(async () => response(snapshot({
    restoration: { status: 'ready', supportedDomains: COMPLETE_RESTORE_DOMAINS, missingDomains: [] },
    sections: { profile: { stateVersion: 1, schemaVersion: 1, data: { username: 'Test' } } },
  })));

  assert.equal(result.kind, 'partial');
  if (result.kind === 'partial') {
    assert.ok(result.missingDomains.includes('section:profile.activeDuckIndex'));
    assert.ok(result.missingDomains.includes('section:eggs'));
  }
});

test('core-state client requires the React round-trip capability before accepting ready', async () => {
  const result = await readReadyPlayerCoreState(async () => response(snapshot({
    restoration: {
      status: 'ready',
      supportedDomains: COMPLETE_RESTORE_DOMAINS.filter((domain) => domain !== 'react-game-state-round-trip-adapter'),
      missingDomains: [],
    },
    sections: {},
  })));

  assert.equal(result.kind, 'partial');
  if (result.kind === 'partial') assert.ok(result.missingDomains.includes('react-game-state-round-trip-adapter'));
});

test('core-state coverage does not require optional section fields to be stored', async () => {
  const result = await readReadyPlayerCoreState(async () => response(snapshot({
    restoration: { status: 'ready', supportedDomains: COMPLETE_RESTORE_DOMAINS, missingDomains: [] },
    sections: {
      profile: {
        stateVersion: 1, schemaVersion: 1,
        data: { username: 'Test', activeDuckIndex: 0, unlockedSlots: 3, weekendEventIndex: 0 },
      },
      settings: { stateVersion: 1, schemaVersion: 1, data: { muted: false } },
    },
  })));

  assert.equal(result.kind, 'partial');
  if (result.kind === 'partial') {
    assert.ok(!result.missingDomains.includes('section:profile.weekendEventEndsAt'));
    assert.ok(!result.missingDomains.includes('section:settings.hapticsEnabled'));
  }
});

test('core-state client fails closed on partial restoration and does not return its data', async () => {
  const partial = snapshot({
    restoration: {
      status: 'partial',
      supportedDomains: ['player-profile', 'wallet'],
      missingDomains: ['eggs', 'market'],
    },
    wallet: { cornUnits: 999999, starsUnits: 0, amfCents: 0, allianceCoinUnits: 0, medalUnits: 0 },
  });
  const result = await readReadyPlayerCoreState(async () => response(partial));

  assert.deepEqual(result, { kind: 'partial', missingDomains: ['eggs', 'market'] });
});

test('core-state client marks missing dragon collection classification as partial', async () => {
  const result = await readReadyPlayerCoreState(async () => response(snapshot({
    restoration: { status: 'ready', supportedDomains: COMPLETE_RESTORE_DOMAINS, missingDomains: [] },
    dragons: [{ id: 'dragon-1', collectionKind: 'ROSTER' }, { id: 'dragon-2' }],
  })));

  assert.equal(result.kind, 'partial');
  if (result.kind === 'partial') assert.ok(result.missingDomains.includes('dragon-collection-classification'));
});

test('core-state client marks UNCLASSIFIED dragons as partial', async () => {
  const result = await readReadyPlayerCoreState(async () => response(snapshot({
    restoration: { status: 'ready', supportedDomains: COMPLETE_RESTORE_DOMAINS, missingDomains: [] },
    dragons: [{ id: 'dragon-1', collectionKind: 'UNCLASSIFIED' }],
  })));

  assert.equal(result.kind, 'partial');
  if (result.kind === 'partial') assert.ok(result.missingDomains.includes('dragon-collection-classification'));
});

test('core-state client rejects unknown schema and malformed ready snapshots', async () => {
  const oldSchema = await readReadyPlayerCoreState(async () => response(snapshot({ schemaVersion: 1 })));
  const unknownSchema = await readReadyPlayerCoreState(async () => response(snapshot({ schemaVersion: 3 })));
  const malformed = await readReadyPlayerCoreState(async () => response(snapshot({
    wallet: { cornUnits: -1, starsUnits: 0, amfCents: 0, allianceCoinUnits: 0, medalUnits: 0 },
  })));
  const unknownSection = await readReadyPlayerCoreState(async () => response(snapshot({
    sections: { forged: { stateVersion: 1, data: {} } },
  })));
  const unknownSectionSchema = await readReadyPlayerCoreState(async () => response(snapshot({
    sections: { stats: { stateVersion: 1, schemaVersion: 2, data: {} } },
  })));
  const invalidNotificationPrefs = await readReadyPlayerCoreState(async () => response(snapshot({
    preferences: {
      muted: false, hapticsEnabled: true, dragonMotionEnabled: false,
      notificationPrefs: { enabled: true, auctions: true, feeding: 'yes', events: true, tasks: true },
    },
  })));

  assert.deepEqual(oldSchema, { kind: 'unavailable', reason: 'unsupported-schema' });
  assert.deepEqual(unknownSchema, { kind: 'unavailable', reason: 'unsupported-schema' });
  assert.deepEqual(malformed, { kind: 'unavailable', reason: 'invalid-response' });
  assert.deepEqual(unknownSection, { kind: 'unavailable', reason: 'invalid-response' });
  assert.deepEqual(unknownSectionSchema, { kind: 'unavailable', reason: 'invalid-response' });
  assert.deepEqual(invalidNotificationPrefs, { kind: 'unavailable', reason: 'invalid-response' });
});

test('core-state client distinguishes unauthorized, HTTP, network, and invalid JSON responses', async () => {
  assert.deepEqual(
    await readReadyPlayerCoreState(async () => response({}, 401)),
    { kind: 'unauthenticated' },
  );
  assert.deepEqual(
    await readReadyPlayerCoreState(async () => response({}, 503)),
    { kind: 'unavailable', reason: 'http' },
  );
  assert.deepEqual(
    await readReadyPlayerCoreState(async () => { throw new Error('offline'); }),
    { kind: 'unavailable', reason: 'network' },
  );
  assert.deepEqual(
    await readReadyPlayerCoreState(async () => new Response('not-json', { status: 200 })),
    { kind: 'unavailable', reason: 'invalid-response' },
  );
});
