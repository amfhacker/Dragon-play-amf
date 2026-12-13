import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { recordTrustedLeaderboardScoreEvent } from '../server/leaderboardScoreStore.ts';

const PLAYER_ID = '4f8e6d23-b627-4b8f-b34f-4f4b07f86f42';

function mockClient(result: { data: unknown; error: unknown }) {
  const calls: Array<{ functionName: string; args: Record<string, unknown> }> = [];
  const client = {
    async rpc(functionName: string, args: Record<string, unknown>) {
      calls.push({ functionName, args });
      return result;
    },
  } as unknown as Pick<SupabaseClient, 'rpc'>;
  return { client, calls };
}

const validEvent = {
  operationId: 'battle-result:match-001:league_points',
  playerId: PLAYER_ID,
  seasonKey: '2026-12',
  metric: 'league_points' as const,
  delta: 25,
};

test('trusted leaderboard score adapter sends only the server-side RPC contract', async () => {
  const { client, calls } = mockClient({ data: true, error: null });
  const recorded = await recordTrustedLeaderboardScoreEvent(client, validEvent);

  assert.equal(recorded, true);
  assert.deepEqual(calls, [{
    functionName: 'record_leaderboard_score_event',
    args: {
      p_operation_id: validEvent.operationId,
      p_player_id: PLAYER_ID,
      p_season_key: '2026-12',
      p_metric: 'league_points',
      p_delta: 25,
    },
  }]);
});

test('trusted leaderboard score adapter preserves idempotent duplicate response', async () => {
  const { client } = mockClient({ data: false, error: null });
  assert.equal(await recordTrustedLeaderboardScoreEvent(client, validEvent), false);
});

test('trusted leaderboard score adapter rejects invalid identity, season, metric, and numeric input before RPC', async () => {
  const { client, calls } = mockClient({ data: true, error: null });

  await assert.rejects(recordTrustedLeaderboardScoreEvent(client, { ...validEvent, playerId: 'telegram-123' }), /INVALID_PLAYER_ID/);
  await assert.rejects(recordTrustedLeaderboardScoreEvent(client, { ...validEvent, seasonKey: '../prod' }), /INVALID_LEADERBOARD_SEASON/);
  await assert.rejects(recordTrustedLeaderboardScoreEvent(client, { ...validEvent, metric: 'unknown' as never }), /INVALID_LEADERBOARD_METRIC/);
  await assert.rejects(recordTrustedLeaderboardScoreEvent(client, { ...validEvent, delta: Number.NaN }), /INVALID_LEADERBOARD_DELTA/);
  await assert.rejects(recordTrustedLeaderboardScoreEvent(client, { ...validEvent, metric: 'total_feeds', delta: 1.5 }), /TOTAL_FEEDS_DELTA_MUST_BE_INTEGER/);
  assert.equal(calls.length, 0);
});

test('trusted leaderboard score adapter hides database errors and rejects malformed RPC results', async () => {
  const failed = mockClient({ data: null, error: new Error('private database detail') });
  await assert.rejects(recordTrustedLeaderboardScoreEvent(failed.client, validEvent), /^Error: LEADERBOARD_SCORE_EVENT_WRITE_FAILED$/);

  const malformed = mockClient({ data: null, error: null });
  await assert.rejects(recordTrustedLeaderboardScoreEvent(malformed.client, validEvent), /^Error: LEADERBOARD_SCORE_EVENT_INVALID_RESPONSE$/);
});
