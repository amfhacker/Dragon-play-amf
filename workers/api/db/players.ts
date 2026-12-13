import type { D1Database } from './types.ts';

export interface PlayerRecord {
  id: string;
  telegram_user_id: string;
  username: string | null;
  first_name: string;
  last_name: string | null;
  language_code: string | null;
  status: 'ACTIVE' | 'BANNED' | 'CLOSED';
  created_at: string;
  updated_at: string;
}

export interface PlayerWalletRecord {
  player_id: string;
  corn_units: number;
  stars_units: number;
  amf_cents: number;
  alliance_coin_units: number;
  medal_units: number;
  updated_at: string;
}

export interface NewPlayer {
  id: string;
  telegramUserId: string;
  username?: string | null;
  firstName: string;
  lastName?: string | null;
  languageCode?: string | null;
}

export async function findPlayerByTelegramId(
  db: D1Database,
  telegramUserId: string,
): Promise<PlayerRecord | null> {
  return db.prepare(
    `SELECT id, telegram_user_id, username, first_name, last_name, language_code,
            status, created_at, updated_at
       FROM players
      WHERE telegram_user_id = ?
      LIMIT 1`,
  ).bind(telegramUserId).first<PlayerRecord>();
}

export async function findPlayerWallet(
  db: D1Database,
  playerId: string,
): Promise<PlayerWalletRecord | null> {
  return db.prepare(
    `SELECT player_id, corn_units, stars_units, amf_cents,
            alliance_coin_units, medal_units, updated_at
       FROM player_wallets
      WHERE player_id = ?
      LIMIT 1`,
  ).bind(playerId).first<PlayerWalletRecord>();
}

/** Create the identity and zero-balance wallet together; callers must pass a verified Telegram ID. */
export async function createPlayerWithWallet(db: D1Database, input: NewPlayer): Promise<void> {
  const results = await db.batch([
    db.prepare(
      `INSERT INTO players (id, telegram_user_id, username, first_name, last_name, language_code)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).bind(
      input.id,
      input.telegramUserId,
      input.username ?? null,
      input.firstName,
      input.lastName ?? null,
      input.languageCode ?? null,
    ),
    db.prepare('INSERT INTO player_wallets (player_id) VALUES (?)').bind(input.id),
  ]);

  if (results.length !== 2 || results.some((result) => !result.success || result.meta.changes !== 1)) {
    throw new Error('PLAYER_CREATE_FAILED');
  }
}
