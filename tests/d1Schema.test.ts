import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createPlayerWithWallet, findPlayerByTelegramId, findPlayerWallet } from '../workers/api/db/players.ts';
import { findPlayerSection, savePlayerSection } from '../workers/api/db/playerSections.ts';
import type { D1Database, D1PreparedStatement, D1Result, D1Value } from '../workers/api/db/types.ts';

const root = join(import.meta.dirname, '..');
const migration = [
  readFileSync(join(root, 'migrations/d1/0001_core.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0002_player_state_api.sql'), 'utf8'),
].join('\n');
const seed = readFileSync(join(root, 'seeds/dev/0001_synthetic.sql'), 'utf8');

function createDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(migration);
  return db;
}

function createD1Adapter(db: DatabaseSync): D1Database {
  function prepare(query: string): D1PreparedStatement {
    let values: D1Value[] = [];
    const statement: D1PreparedStatement = {
      bind(...boundValues: D1Value[]) {
        values = boundValues;
        return statement;
      },
      async first<T>() {
        return (db.prepare(query).get(...values as never[]) as T | undefined) ?? null;
      },
      async run<T>(): Promise<D1Result<T>> {
        const result = db.prepare(query).run(...values as never[]);
        return {
          success: true,
          meta: { changes: Number(result.changes) },
        };
      },
    };
    return statement;
  }

  return {
    prepare,
    async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      db.exec('BEGIN');
      try {
        const results: D1Result<T>[] = [];
        for (const statement of statements) results.push(await statement.run<T>());
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

function addPlayer(db: DatabaseSync, id = 'player-1', telegramId = '9007199254740993') {
  db.prepare('INSERT INTO players (id, telegram_user_id, first_name) VALUES (?, ?, ?)')
    .run(id, telegramId, 'Synthetic Player');
}

function count(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
  return row.count;
}

test('the fresh D1 migrations apply to SQLite without PostgreSQL-only types or syntax', () => {
  const db = createDb();
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
  const names = new Set(tables.map((table) => table.name));

  for (const name of [
    'players', 'player_sessions', 'player_wallets', 'wallet_ledger', 'operation_receipts',
    'player_state_sections', 'player_state_meta', 'player_settings', 'player_dragons', 'inventory', 'missions', 'player_missions',
    'admin_roles', 'admin_audit_log',
  ]) assert.equal(names.has(name), true, `missing D1 table ${name}`);
  db.close();
});

test('development seed is synthetic, creates no admin, and is safe to re-run', () => {
  const db = createDb();
  db.exec(seed);
  db.prepare("UPDATE player_dragons SET skin = 'aqua', skill_level = 3 WHERE id = 'seed-dragon-001'").run();
  db.exec(seed);

  assert.equal(count(db, 'players'), 1);
  assert.equal(count(db, 'player_wallets'), 1);
  assert.equal(count(db, 'player_dragons'), 1);
  assert.equal(count(db, 'inventory'), 1);
  assert.equal(count(db, 'missions'), 5);
  assert.equal(count(db, 'player_missions'), 1);
  assert.equal(count(db, 'admin_roles'), 0);
  const dragon = db.prepare("SELECT skin, skill_level FROM player_dragons WHERE id = 'seed-dragon-001'")
    .get() as { skin: string; skill_level: number };
  assert.equal(dragon.skin, 'classic');
  assert.equal(dragon.skill_level, 1);
  const player = db.prepare("SELECT telegram_user_id FROM players WHERE id = 'seed-player-001'")
    .get() as { telegram_user_id: string };
  assert.equal(player.telegram_user_id, '9999999999999999999');
  db.close();
});

test('player identity keeps large Telegram IDs as text and creates its wallet atomically', async () => {
  const db = createDb();
  const d1 = createD1Adapter(db);
  await createPlayerWithWallet(d1, {
    id: 'repo-player-1',
    telegramUserId: '9007199254740993',
    firstName: 'Repository Test',
  });

  const player = await findPlayerByTelegramId(d1, '9007199254740993');
  const wallet = await findPlayerWallet(d1, 'repo-player-1');
  assert.equal(player?.id, 'repo-player-1');
  assert.equal(player?.telegram_user_id, '9007199254740993');
  assert.equal(wallet?.amf_cents, 0);

  await assert.rejects(createPlayerWithWallet(d1, {
    id: 'repo-player-2',
    telegramUserId: '9007199254740993',
    firstName: 'Duplicate',
  }));
  assert.equal(await findPlayerByTelegramId(d1, '9007199254740993').then((row) => row?.id), 'repo-player-1');
  assert.equal(count(db, 'player_wallets'), 1);
  db.close();
});

test('wallet constraints reject negative, fractional, and orphan balances', () => {
  const db = createDb();
  addPlayer(db);
  assert.throws(() => db.prepare('INSERT INTO player_wallets (player_id, corn_units) VALUES (?, ?)').run('player-1', -1));
  assert.throws(() => db.prepare('INSERT INTO player_wallets (player_id, corn_units) VALUES (?, ?)').run('player-1', 1.5));
  assert.throws(() => db.prepare('INSERT INTO player_wallets (player_id) VALUES (?)').run('missing-player'));
  db.close();
});

test('state sections enforce allowed keys, valid JSON, and positive versions', () => {
  const db = createDb();
  addPlayer(db);
  assert.throws(() => db.prepare('INSERT INTO player_state_sections (player_id, section_key, data_json) VALUES (?, ?, ?)').run('player-1', 'unknown', '{}'));
  assert.throws(() => db.prepare('INSERT INTO player_state_sections (player_id, section_key, data_json) VALUES (?, ?, ?)').run('player-1', 'profile', '{bad json'));
  assert.throws(() => db.prepare('INSERT INTO player_state_sections (player_id, section_key, state_version) VALUES (?, ?, ?)').run('player-1', 'profile', 0));
  db.close();
});

test('receipts and ledger operation keys prevent duplicate economic operations', () => {
  const db = createDb();
  addPlayer(db);
  db.prepare('INSERT INTO operation_receipts (player_id, operation_id, operation_type, result_json) VALUES (?, ?, ?, ?)')
    .run('player-1', 'op-1', 'REWARD', '{"ok":true}');
  assert.throws(() => db.prepare('INSERT INTO operation_receipts (player_id, operation_id, operation_type, result_json) VALUES (?, ?, ?, ?)')
    .run('player-1', 'op-1', 'REWARD', '{"ok":true}'));

  const insertLedger = db.prepare('INSERT INTO wallet_ledger (player_id, currency_code, amount_units, balance_after_units, operation_id, reason) VALUES (?, ?, ?, ?, ?, ?)');
  insertLedger.run('player-1', 'CORN', 10, 10, 'op-1', 'synthetic test');
  assert.throws(() => insertLedger.run('player-1', 'CORN', 10, 20, 'op-1', 'duplicate test'));
  assert.throws(() => insertLedger.run('player-1', 'CORN', -10, -1, 'op-2', 'negative balance'));
  db.close();
});

test('section repository detects stale versions instead of overwriting newer state', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);

  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'profile', expectedVersion: 0, data: { tutorial: false },
  }), true);
  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'profile', expectedVersion: 0, data: { tutorial: true },
  }), false);
  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'profile', expectedVersion: 1, data: { tutorial: true },
  }), true);

  const section = await findPlayerSection(d1, 'player-1', 'profile');
  assert.equal(section?.state_version, 2);
  assert.deepEqual(JSON.parse(section?.data_json ?? '{}'), { tutorial: true });
  db.close();
});
