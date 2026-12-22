import assert from 'node:assert/strict';
import test from 'node:test';
import { createInitialGameState } from '../src/data/gameData.ts';
import { writeCompactedSave } from '../src/engine/storage.ts';
import { readWorkerGameSnapshot, saveWorkerGameSnapshot } from '../src/services/workerGameSnapshot.ts';

const state = writeCompactedSave(createInitialGameState());

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('snapshot client restores the complete synthetic GameState and labels its trust boundary', async () => {
  const result = await readWorkerGameSnapshot(async (input, init) => {
    assert.equal(input, '/api/player/dev-game-snapshot');
    assert.equal(init?.method, 'GET');
    assert.equal(init?.credentials, 'same-origin');
    return response({
      ok: true,
      trust: 'untrusted-client-snapshot',
      snapshotSchemaVersion: 1,
      snapshotVersion: 7,
      snapshot: state,
    });
  });
  assert.equal(result.kind, 'loaded');
  if (result.kind !== 'loaded') return;
  assert.equal(result.trust, 'untrusted-client-snapshot');
  assert.equal(result.snapshotVersion, 7);
  assert.equal(result.state.corn, state.corn);
  assert.deepEqual(result.state.grid, state.grid);
  assert.equal(result.state.wallet.connected, false);
});

test('snapshot client distinguishes empty, unauthenticated, and malformed snapshots', async () => {
  assert.deepEqual(await readWorkerGameSnapshot(async () => response({
    ok: true, trust: 'untrusted-client-snapshot', snapshotSchemaVersion: 1, snapshotVersion: 0, snapshot: null,
  })), { kind: 'empty' });
  assert.deepEqual(await readWorkerGameSnapshot(async () => response({}, 401)), { kind: 'unauthenticated' });
  assert.deepEqual(await readWorkerGameSnapshot(async () => response({
    ok: true, trust: 'untrusted-client-snapshot', snapshotSchemaVersion: 1, snapshotVersion: 2,
    snapshot: { ...state, grid: [] },
  })), { kind: 'unavailable', reason: 'invalid-response' });
  assert.deepEqual(await readWorkerGameSnapshot(async () => response({
    ok: true, trust: 'untrusted-client-snapshot', snapshotSchemaVersion: 99, snapshotVersion: 2, snapshot: state,
  })), { kind: 'unavailable', reason: 'invalid-response' });
});

test('snapshot client rejects nested non-canonical GameState sections before React hydration', async () => {
  const malformedSnapshots = [
    { ...state, stats: { ...state.stats, totalFeeds: -1 } },
    { ...state, grid: state.grid.map((cell, index) => index === 0 ? { ...cell, index: 1 } : cell) },
    { ...state, unlockedSlots: 99 },
  ];

  for (const snapshot of malformedSnapshots) {
    const result = await readWorkerGameSnapshot(async () => response({
      ok: true,
      trust: 'untrusted-client-snapshot',
      snapshotSchemaVersion: 1,
      snapshotVersion: 2,
      snapshot,
    }));
    assert.deepEqual(result, { kind: 'unavailable', reason: 'invalid-response' });
  }
});

test('snapshot client sends the full state and reports CAS save, conflict, and auth outcomes', async () => {
  let captured: Record<string, unknown> = {};
  const saved = await saveWorkerGameSnapshot(state, 4, 'dev-snapshot-operation-0001', async (_input, init) => {
    captured = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return response({
      ok: true, snapshotVersion: 5, replayed: false, trust: 'untrusted-client-snapshot',
    });
  });
  assert.deepEqual(saved, { kind: 'saved', snapshotVersion: 5, replayed: false });
  assert.equal(captured.expectedSnapshotVersion, 4);
  assert.equal(captured.operationId, 'dev-snapshot-operation-0001');
  assert.deepEqual(captured.snapshot, state);
  assert.deepEqual(await saveWorkerGameSnapshot(state, 4, 'dev-snapshot-operation-0002', async () => response({
    ok: false, error: 'snapshot_conflict', snapshotVersion: 5, trust: 'untrusted-client-snapshot',
  }, 409)), { kind: 'conflict', snapshotVersion: 5 });
  assert.deepEqual(await saveWorkerGameSnapshot(state, 4, 'dev-snapshot-operation-0003', async () => response({}, 401)), {
    kind: 'unauthenticated',
  });
});

test('snapshot client refuses to send a non-canonical GameState to the Worker', async () => {
  let requested = false;
  const invalidState = { ...state, stats: { ...state.stats, totalFeeds: -1 } };
  const result = await saveWorkerGameSnapshot(invalidState, 4, 'dev-snapshot-operation-0004', async () => {
    requested = true;
    return response({});
  });

  assert.deepEqual(result, { kind: 'unavailable', reason: 'invalid-response' });
  assert.equal(requested, false);
});
