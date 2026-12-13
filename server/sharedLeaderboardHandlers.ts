import type { SupabaseClient } from '@supabase/supabase-js';
import type { PlayerLeaderboardEntry } from '../src/types/game.ts';
import { bearerToken, PlayerAppSessionError, verifyPlayerAppSession } from './playerAppSession.ts';

const MAX_PUBLIC_ENTRIES = 100;
const PROFILE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface SharedLeaderboardRequest {
  method?: string;
  headers?: Record<string, string | string[] | undefined>;
}

export interface SharedLeaderboardResponse {
  status: (code: number) => SharedLeaderboardResponse;
  json: (value: unknown) => SharedLeaderboardResponse;
}

interface SnapshotEntry {
  player_id?: unknown;
  username?: unknown;
  power_rating?: unknown;
  league_points?: unknown;
  amf?: unknown;
  tournament_score?: unknown;
  total_feeds?: unknown;
  alliance_name?: unknown;
  dragon_count?: unknown;
  active_dragon_name?: unknown;
  active_dragon_level?: unknown;
}

interface SnapshotRow {
  season_key?: unknown;
  snapshot_at?: unknown;
  entries?: unknown;
}

export interface SharedLeaderboardSnapshot {
  seasonKey: string | null;
  snapshotAt: string | null;
  currentEntryUid: string | null;
  entries: PlayerLeaderboardEntry[];
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function publicText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return normalized ? normalized.slice(0, maxLength) : null;
}

function nonNegativeNumber(value: unknown, fallback = 0): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
    return fallback === 0 ? null : fallback;
  }
  return value;
}

function sanitizeEntries(rawEntries: unknown, currentProfileId: string): Pick<SharedLeaderboardSnapshot, 'entries' | 'currentEntryUid'> {
  if (!Array.isArray(rawEntries)) return { entries: [], currentEntryUid: null };

  const seenProfileIds = new Set<string>();
  const entries: PlayerLeaderboardEntry[] = [];
  let currentEntryUid: string | null = null;

  for (const candidate of rawEntries.slice(0, MAX_PUBLIC_ENTRIES * 2)) {
    const row = recordOf(candidate) as SnapshotEntry | null;
    if (!row || typeof row.player_id !== 'string' || !PROFILE_ID_PATTERN.test(row.player_id)) continue;
    const playerId = row.player_id.toLowerCase();
    if (seenProfileIds.has(playerId)) continue;

    const username = publicText(row.username, 40);
    const powerRating = nonNegativeNumber(row.power_rating);
    const leaguePoints = nonNegativeNumber(row.league_points);
    const amf = nonNegativeNumber(row.amf);
    if (!username || powerRating === null || leaguePoints === null || amf === null) continue;

    const uid = `leaderboard-${entries.length + 1}`;
    const allianceName = publicText(row.alliance_name, 48);
    const activeDragonName = publicText(row.active_dragon_name, 48) ?? 'تنين';
    const dragonCount = nonNegativeNumber(row.dragon_count) ?? 0;
    const activeDragonLevel = nonNegativeNumber(row.active_dragon_level, 1) ?? 1;
    const tournamentScore = nonNegativeNumber(row.tournament_score) ?? 0;
    const totalFeeds = nonNegativeNumber(row.total_feeds) ?? 0;

    entries.push({
      uid,
      username,
      powerRating,
      leaguePoints,
      AMF: amf,
      tournamentScore,
      totalFeeds,
      allianceName: allianceName ?? '',
      dragonCount,
      activeDragonName,
      activeDragonSkin: 'aqua',
      activeDragonRarity: 'COMMON',
      activeDragonLevel,
    });
    seenProfileIds.add(playerId);
    if (playerId === currentProfileId.toLowerCase()) currentEntryUid = uid;
    if (entries.length >= MAX_PUBLIC_ENTRIES) break;
  }

  return { entries, currentEntryUid };
}

export function createSharedLeaderboardHandler(deps: { supabase: SupabaseClient }) {
  return async function handleSharedLeaderboard(
    req: SharedLeaderboardRequest,
    res: SharedLeaderboardResponse,
  ): Promise<void> {
    if (req.method && req.method.toUpperCase() !== 'GET') {
      res.status(405).json({ ok: false, code: 'METHOD_NOT_ALLOWED' });
      return;
    }

    let claims;
    try {
      const token = bearerToken(req.headers);
      if (!token) {
        res.status(401).json({ ok: false, code: 'PLAYER_SESSION_REQUIRED' });
        return;
      }
      claims = verifyPlayerAppSession(token);
    } catch (error) {
      res.status(401).json({
        ok: false,
        code: error instanceof PlayerAppSessionError ? error.code : 'INVALID_PLAYER_SESSION',
      });
      return;
    }

    try {
      const { data, error } = await deps.supabase
        .from('leaderboard_snapshots')
        .select('season_key,snapshot_at,entries')
        .order('snapshot_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) {
        res.status(503).json({ ok: false, code: 'LEADERBOARD_UNAVAILABLE' });
        return;
      }

      const snapshot = data as SnapshotRow | null;
      if (!snapshot) {
        res.status(200).json({
          ok: true,
          seasonKey: null,
          snapshotAt: null,
          currentEntryUid: null,
          entries: [],
        } satisfies { ok: true } & SharedLeaderboardSnapshot);
        return;
      }

      const safeSeasonKey = publicText(snapshot.season_key, 48);
      const snapshotAt = typeof snapshot.snapshot_at === 'string' && Number.isFinite(Date.parse(snapshot.snapshot_at))
        ? new Date(snapshot.snapshot_at).toISOString()
        : null;
      const safeEntries = sanitizeEntries(snapshot.entries, claims.sub);
      res.status(200).json({
        ok: true,
        seasonKey: safeSeasonKey,
        snapshotAt,
        ...safeEntries,
      } satisfies { ok: true } & SharedLeaderboardSnapshot);
    } catch {
      res.status(503).json({ ok: false, code: 'LEADERBOARD_UNAVAILABLE' });
    }
  };
}
