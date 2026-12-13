import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSharedLeaderboardHandler } from '../server/sharedLeaderboardHandlers.ts';
import { issuePlayerAppSession } from '../server/playerAppSession.ts';

const PROFILE_ID = '4f8e6d23-b627-4b8f-b34f-4f4b07f86f42';
const OTHER_PROFILE_ID = '6d2929ba-5bb1-48f1-9a93-c6f04f45fb90';

function responseRecorder() {
  const result: { statusCode: number; payload: unknown } = { statusCode: 200, payload: null };
  return {
    result,
    res: {
      status(code: number) { result.statusCode = code; return this; },
      json(payload: unknown) { result.payload = payload; return this; },
    },
  };
}

function configureSigningSecret() {
  process.env.TELEGRAM_SESSION_SIGNING_SECRET = 'test-only-shared-leaderboard-secret';
}

function createSupabaseMock(result: { data: unknown; error: unknown }) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const query: Record<string, (...args: unknown[]) => unknown> = {};
  query.select = (...args) => { calls.push({ method: 'select', args }); return query; };
  query.order = (...args) => { calls.push({ method: 'order', args }); return query; };
  query.limit = (...args) => { calls.push({ method: 'limit', args }); return query; };
  query.maybeSingle = async (...args) => { calls.push({ method: 'maybeSingle', args }); return result; };
  const supabase = {
    from(table: string) {
      calls.push({ method: 'from', args: [table] });
      return query;
    },
  } as unknown as SupabaseClient;
  return { supabase, calls };
}

function validRequest() {
  const session = issuePlayerAppSession(PROFILE_ID, '987654321', 'update');
  return { method: 'GET', headers: { authorization: `Bearer ${session.token}` } };
}

test('shared leaderboard rejects absent or invalid player sessions before querying Supabase', async () => {
  configureSigningSecret();
  const { supabase, calls } = createSupabaseMock({ data: null, error: null });
  const handler = createSharedLeaderboardHandler({ supabase });

  const missing = responseRecorder();
  await handler({ method: 'GET' }, missing.res);
  assert.equal(missing.result.statusCode, 401);
  assert.deepEqual(missing.result.payload, { ok: false, code: 'PLAYER_SESSION_REQUIRED' });

  const invalid = responseRecorder();
  await handler({ method: 'GET', headers: { authorization: 'Bearer not-a-signed-session' } }, invalid.res);
  assert.equal(invalid.result.statusCode, 401);
  assert.equal(calls.length, 0);
});

test('shared leaderboard returns only sanitized snapshot fields and matches current player privately', async () => {
  configureSigningSecret();
  const { supabase, calls } = createSupabaseMock({
    error: null,
    data: {
      season_key: 'tournament_4',
      snapshot_at: '2026-12-12T00:00:00.000Z',
      entries: [
        {
          player_id: PROFILE_ID,
          telegram_user_id: '987654321',
          username: ' Dragon\u0000 Tamer ',
          power_rating: 1250,
          league_points: 80,
          amf: 4.5,
          tournament_score: 22,
          total_feeds: 100,
          alliance_name: 'AMF Dragon',
          dragon_count: 2,
          active_dragon_name: 'Ember',
          private_note: 'must not escape the endpoint',
        },
        {
          player_id: OTHER_PROFILE_ID,
          username: 'Second Player',
          power_rating: 990,
          league_points: 31,
          amf: 1,
          tournament_score: 9,
          total_feeds: 50,
          dragon_count: 1,
        },
        {
          player_id: PROFILE_ID,
          username: 'Duplicate',
          power_rating: 9999,
          league_points: 9999,
          amf: 9999,
        },
        {
          player_id: 'not-a-profile-id',
          username: 'Invalid row',
          power_rating: 1,
          league_points: 1,
          amf: 1,
        },
      ],
    },
  });
  const handler = createSharedLeaderboardHandler({ supabase });
  const { res, result } = responseRecorder();
  await handler(validRequest(), res);

  assert.equal(result.statusCode, 200);
  assert.deepEqual(calls.map((call) => call.method), ['from', 'select', 'order', 'limit', 'maybeSingle']);
  assert.deepEqual(calls[0].args, ['leaderboard_snapshots']);
  assert.deepEqual(calls[1].args, ['season_key,snapshot_at,entries']);
  assert.deepEqual(calls[3].args, [1]);
  const payload = result.payload as {
    ok: boolean;
    seasonKey: string | null;
    snapshotAt: string | null;
    currentEntryUid: string | null;
    entries: Array<Record<string, unknown>>;
  };
  assert.equal(payload.ok, true);
  assert.equal(payload.seasonKey, 'tournament_4');
  assert.equal(payload.currentEntryUid, 'leaderboard-1');
  assert.equal(payload.entries.length, 2);
  assert.equal(payload.entries[0].username, 'Dragon Tamer');
  assert.equal(payload.entries[0].powerRating, 1250);
  assert.equal(payload.entries[1].username, 'Second Player');
  assert.equal('player_id' in payload.entries[0], false);
  assert.equal('telegram_user_id' in payload.entries[0], false);
  assert.equal('private_note' in payload.entries[0], false);
});

test('shared leaderboard returns an explicit empty result when no snapshot exists', async () => {
  configureSigningSecret();
  const { supabase } = createSupabaseMock({ data: null, error: null });
  const handler = createSharedLeaderboardHandler({ supabase });
  const { res, result } = responseRecorder();
  await handler(validRequest(), res);

  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.payload, {
    ok: true,
    seasonKey: null,
    snapshotAt: null,
    currentEntryUid: null,
    entries: [],
  });
});

test('shared leaderboard fails closed when the snapshot query fails', async () => {
  configureSigningSecret();
  const { supabase } = createSupabaseMock({ data: null, error: new Error('database unavailable') });
  const handler = createSharedLeaderboardHandler({ supabase });
  const { res, result } = responseRecorder();
  await handler(validRequest(), res);

  assert.equal(result.statusCode, 503);
  assert.deepEqual(result.payload, { ok: false, code: 'LEADERBOARD_UNAVAILABLE' });
});
