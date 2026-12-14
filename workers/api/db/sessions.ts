import type { D1Database } from './types.ts';
import type { PlayerRecord } from './players.ts';

export interface AuthenticatedPlayer extends PlayerRecord {
  session_expires_at: string;
}

export interface IssuedSession {
  token: string;
  expiresAt: string;
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return bytesToHex(new Uint8Array(digest));
}

export async function issuePlayerSession(
  db: D1Database,
  playerId: string,
  nowMs = Date.now(),
  ttlSeconds = 60 * 60 * 24,
): Promise<IssuedSession> {
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 60 * 60 * 24 * 7) {
    throw new Error('INVALID_SESSION_TTL');
  }
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = bytesToHex(tokenBytes);
  const sessionHash = await hashToken(token);
  const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();
  const now = new Date(nowMs).toISOString();
  const results = await db.batch([
    db.prepare(
      `UPDATE player_sessions
          SET revoked_at = ?
        WHERE player_id = ? AND revoked_at IS NULL`,
    ).bind(now, playerId),
    db.prepare(
      `INSERT INTO player_sessions (session_hash, player_id, expires_at)
       VALUES (?, ?, ?)`,
    ).bind(sessionHash, playerId, expiresAt),
  ]);
  if (results.length !== 2 || results.some((result) => !result.success) || results[1].meta.changes !== 1) {
    throw new Error('SESSION_ISSUE_FAILED');
  }
  return { token, expiresAt };
}

export async function findAuthenticatedPlayer(
  db: D1Database,
  token: string,
  nowMs = Date.now(),
): Promise<AuthenticatedPlayer | null> {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const sessionHash = await hashToken(token);
  const now = new Date(nowMs).toISOString();
  return db.prepare(
    `SELECT p.id, p.telegram_user_id, p.username, p.first_name, p.last_name, p.language_code,
            p.status, p.created_at, p.updated_at, s.expires_at AS session_expires_at
       FROM player_sessions s
       JOIN players p ON p.id = s.player_id
      WHERE s.session_hash = ?
        AND s.revoked_at IS NULL
        AND s.expires_at > ?
        AND p.status = 'ACTIVE'
      LIMIT 1`,
  ).bind(sessionHash, now).first<AuthenticatedPlayer>();
}

export async function revokePlayerSession(
  db: D1Database,
  token: string,
  nowMs = Date.now(),
): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/.test(token)) return false;
  const sessionHash = await hashToken(token);
  const result = await db.prepare(
    `UPDATE player_sessions
        SET revoked_at = ?
      WHERE session_hash = ? AND revoked_at IS NULL`,
  ).bind(new Date(nowMs).toISOString(), sessionHash).run();
  return result.success && result.meta.changes === 1;
}
