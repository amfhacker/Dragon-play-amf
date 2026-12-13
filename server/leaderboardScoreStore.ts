import type { SupabaseClient } from '@supabase/supabase-js';

export const LEADERBOARD_SCORE_METRICS = [
  'power_rating',
  'league_points',
  'amf',
  'tournament_score',
  'total_feeds',
] as const;

export type LeaderboardScoreMetric = (typeof LEADERBOARD_SCORE_METRICS)[number];

export interface TrustedLeaderboardScoreEvent {
  operationId: string;
  playerId: string;
  seasonKey: string;
  metric: LeaderboardScoreMetric;
  delta: number;
}

const SEASON_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,47}$/;

/**
 * Server-only persistence adapter. Call only after the API/RPC handler has
 * authenticated the player and computed the metric delta from trusted inputs.
 * Never pass a client-supplied score delta through this helper.
 */
export async function recordTrustedLeaderboardScoreEvent(
  supabase: Pick<SupabaseClient, 'rpc'>,
  event: TrustedLeaderboardScoreEvent,
): Promise<boolean> {
  if (!event.operationId || event.operationId.length > 200) {
    throw new Error('INVALID_OPERATION_ID');
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.playerId)) {
    throw new Error('INVALID_PLAYER_ID');
  }
  if (!SEASON_KEY_PATTERN.test(event.seasonKey)) {
    throw new Error('INVALID_LEADERBOARD_SEASON');
  }
  if (!LEADERBOARD_SCORE_METRICS.includes(event.metric)) {
    throw new Error('INVALID_LEADERBOARD_METRIC');
  }
  if (!Number.isFinite(event.delta) || Math.abs(event.delta) > 1_000_000_000) {
    throw new Error('INVALID_LEADERBOARD_DELTA');
  }
  if (event.metric === 'total_feeds' && !Number.isInteger(event.delta)) {
    throw new Error('TOTAL_FEEDS_DELTA_MUST_BE_INTEGER');
  }

  const { data, error } = await supabase.rpc('record_leaderboard_score_event', {
    p_operation_id: event.operationId,
    p_player_id: event.playerId,
    p_season_key: event.seasonKey,
    p_metric: event.metric,
    p_delta: event.delta,
  });
  if (error) throw new Error('LEADERBOARD_SCORE_EVENT_WRITE_FAILED');
  if (typeof data !== 'boolean') throw new Error('LEADERBOARD_SCORE_EVENT_INVALID_RESPONSE');
  return data;
}
