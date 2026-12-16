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

export type VerifiedTelegramProfile = Omit<NewPlayer, 'id'>;

const STARTER_OPERATION_ID = 'player-onboarding-v1';
const STARTER_WALLET = { corn: 480, stars: 12, amfCents: 400, medals: 47 } as const;
const STARTER_DRAGONS = [
  { name: 'تنين النار الذهبي', skin: 'classic', rarity: 'COMMON', level: 1, feedsProgress: 0, feedsRequired: 100, feedCost: 1, skillLevel: 1, powerRating: 125, slotIndex: 0 },
  { name: 'تنين البحار السماوي', skin: 'aqua', rarity: 'UNCOMMON', level: 2, feedsProgress: 12, feedsRequired: 200, feedCost: 3, skillLevel: 1, powerRating: 210, slotIndex: 1 },
  { name: 'تنين السديم الليلكي', skin: 'lilac', rarity: 'RARE', level: 3, feedsProgress: 18, feedsRequired: 300, feedCost: 5, skillLevel: 2, powerRating: 310, slotIndex: 2 },
] as const;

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

/** Create/refresh identity; only a newly inserted D1 identity receives the v1 starter package. */
export async function upsertVerifiedTelegramPlayer(
  db: D1Database,
  profile: VerifiedTelegramProfile,
): Promise<PlayerRecord> {
  const newPlayerId = crypto.randomUUID();
  const now = Date.now();
  const starterDragonIds = STARTER_DRAGONS.map(() => crypto.randomUUID());
  const starterReceipt = JSON.stringify({
    version: 1,
    balances: STARTER_WALLET,
    starterDragonIds,
  });
  const statements = [
    db.prepare(
      `INSERT INTO players (id, telegram_user_id, username, first_name, last_name, language_code)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(telegram_user_id) DO UPDATE SET
         username = excluded.username,
         first_name = excluded.first_name,
         last_name = excluded.last_name,
         language_code = excluded.language_code,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE players.status = 'ACTIVE'`,
    ).bind(
      newPlayerId,
      profile.telegramUserId,
      profile.username ?? null,
      profile.firstName,
      profile.lastName ?? null,
      profile.languageCode ?? null,
    ),
    db.prepare(
      `INSERT INTO player_wallets (player_id, corn_units, stars_units, amf_cents, medal_units)
       SELECT id, ?, ?, ?, ? FROM players WHERE id = ?
       ON CONFLICT(player_id) DO NOTHING`,
    ).bind(STARTER_WALLET.corn, STARTER_WALLET.stars, STARTER_WALLET.amfCents, STARTER_WALLET.medals, newPlayerId),
    db.prepare(
      `INSERT INTO player_wallets (player_id)
       SELECT id FROM players WHERE telegram_user_id = ? AND status = 'ACTIVE'
       ON CONFLICT(player_id) DO NOTHING`,
    ).bind(profile.telegramUserId),
    ...([
      ['CORN', STARTER_WALLET.corn],
      ['STARS', STARTER_WALLET.stars],
      ['AMF', STARTER_WALLET.amfCents],
      ['MEDALS', STARTER_WALLET.medals],
    ] as const).map(([currency, amount]) => db.prepare(
      `INSERT INTO wallet_ledger
         (player_id, currency_code, amount_units, balance_after_units, operation_id, reason)
       SELECT ?, ?, ?, ?, ?, 'new-player starter grant'
       WHERE EXISTS (SELECT 1 FROM players WHERE id = ?)
         AND EXISTS (SELECT 1 FROM player_wallets WHERE player_id = ?)`,
    ).bind(newPlayerId, currency, amount, amount, STARTER_OPERATION_ID, newPlayerId, newPlayerId)),
    ...STARTER_DRAGONS.map((dragon, index) => {
      const unlockedAt = now;
      const payload = JSON.stringify({
        maxLevel: 5,
        dmd: 0,
        dmdStored: 0,
        feedsProgress: dragon.feedsProgress,
        feedsRequired: dragon.feedsRequired,
        feedCost: dragon.feedCost,
        feedClicksSinceReset: 0,
        costResetEndsAt: null,
        levelFeedsCompleted: false,
        breedingEndsAt: null,
        breedingNextLevel: null,
        lastBreedingEggAt: null,
        staked: false,
        stakeRatePerHour: 0,
        xl: false,
        unlockedAt,
      });
      return db.prepare(
        `INSERT INTO player_dragons
           (id, player_id, name, skin, rarity, level, custom_level, size_tier, gear, aura,
            skill_level, training_level, power_rating, collection_kind, collection_position, slot_index, payload_json)
         SELECT ?, id, ?, ?, ?, ?, 0, 'NORMAL', 'none', 'auto', ?, 0, ?, 'ROSTER', ?, ?, ?
           FROM players WHERE id = ?`,
      ).bind(
        starterDragonIds[index], dragon.name, dragon.skin, dragon.rarity, dragon.level,
        dragon.skillLevel, dragon.powerRating, index, dragon.slotIndex, payload, newPlayerId,
      );
    }),
    db.prepare(
      `INSERT INTO operation_receipts (player_id, operation_id, operation_type, result_json)
       SELECT ?, ?, 'player.onboarding.v1', ?
       WHERE EXISTS (SELECT 1 FROM players WHERE id = ?)`,
    ).bind(newPlayerId, STARTER_OPERATION_ID, starterReceipt, newPlayerId),
  ];
  const results = await db.batch(statements);
  if (results.length !== statements.length || results.some((result) => !result.success)) {
    throw new Error('PLAYER_BOOTSTRAP_FAILED');
  }

  const player = await findPlayerByTelegramId(db, profile.telegramUserId);
  if (!player || player.status !== 'ACTIVE') throw new Error('PLAYER_NOT_ACTIVE');
  if (!await findPlayerWallet(db, player.id)) throw new Error('PLAYER_WALLET_MISSING');
  return player;
}
