import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createPlayerWithWallet } from '../workers/api/db/players.ts';
import { initializePlayerEggBoard } from '../workers/api/db/playerEggBoard.ts';
import {
  completePlayerDragonBreeding,
  startPlayerDragonBreeding,
  upgradePlayerDragonWithBreedingEggs,
} from '../workers/api/db/playerProgressionIntents.ts';
import { consumePlayerIntentQueue, processPlayerIntent } from '../workers/api/playerIntentQueue.ts';
import type { D1Database, D1PreparedStatement, D1Result, D1Value } from '../workers/api/db/types.ts';

const root = join(import.meta.dirname, '..');
const migrationPaths = [
  '0001_core.sql', '0002_player_state_api.sql', '0003_player_notification_preferences.sql',
  '0004_player_feed_progress.sql', '0005_player_state_section_schema_version.sql',
  '0006_player_dragon_collection_kind.sql', '0007_player_dragon_collection_position.sql',
  '0008_player_egg_board.sql', '0009_player_aggregate_versions.sql',
  '0016_player_breeding_versions.sql',
];
const migrations = migrationPaths.map((path) => readFileSync(join(root, 'migrations/d1', path), 'utf8')).join('\n');

function createDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(migrations);
  return db;
}

function createD1(db: DatabaseSync): D1Database {
  let batchQueue = Promise.resolve();
  function prepare(query: string): D1PreparedStatement {
    let values: D1Value[] = [];
    const statement: D1PreparedStatement = {
      bind(...boundValues: D1Value[]) { values = boundValues; return statement; },
      async first<T>() { return (db.prepare(query).get(...values as never[]) as T | undefined) ?? null; },
      async all<T>(): Promise<D1Result<T>> {
        const results = db.prepare(query).all(...values as never[]) as T[];
        return { success: true, results, meta: { changes: 0, rows_read: results.length } };
      },
      async run<T>(): Promise<D1Result<T>> {
        const result = db.prepare(query).run(...values as never[]);
        return { success: true, meta: { changes: Number(result.changes) } };
      },
    };
    return statement;
  }
  return {
    prepare,
    async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const execute = async () => {
        db.exec('BEGIN');
        try {
          const result: D1Result<T>[] = [];
          for (const statement of statements) result.push(await statement.run<T>());
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      };
      const pending = batchQueue.then(execute, execute);
      batchQueue = pending.then(() => undefined, () => undefined);
      return pending;
    },
  };
}

async function setupPlayer(db: DatabaseSync, d1: D1Database, options: {
  id?: string; size?: 'NORMAL' | 'XL' | 'XXL'; level?: number; feedsProgress?: number; corn?: number;
} = {}): Promise<void> {
  const id = options.id ?? 'progression-player';
  await createPlayerWithWallet(d1, { id, telegramUserId: '9007199254740993', firstName: 'Local Fixture' });
  db.prepare('UPDATE player_wallets SET corn_units = ? WHERE player_id = ?').run(options.corn ?? 5000, id);
  const level = options.level ?? 1;
  const size = options.size ?? 'NORMAL';
  const payload = {
    feedsProgress: options.feedsProgress ?? 0,
    feedsRequired: level * 100,
    levelFeedsCompleted: (options.feedsProgress ?? 0) >= level * 100,
    feedClicksSinceReset: 0,
    costResetEndsAt: null,
    breedingEndsAt: null,
    breedingNextLevel: null,
    lastBreedingEggAt: null,
  };
  db.prepare(`INSERT INTO player_dragons
    (id, player_id, name, skin, rarity, level, slot_index, size_tier, power_rating,
     payload_json, collection_kind, collection_position)
    VALUES (?, ?, 'Fixture Dragon', 'classic', 'COMMON', ?, 0, ?, 110, ?, 'ROSTER', 0)`)
    .run(`${id}-dragon`, id, level, size, JSON.stringify(payload));
  await initializePlayerEggBoard(d1, id, 1700000000000);
}

test('timed breeding charges exact fee once, then completes once into level and lucky egg', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await setupPlayer(db, d1, { feedsProgress: 100 });
  const started = await startPlayerDragonBreeding(d1, {
    playerId: 'progression-player', dragonId: 'progression-player-dragon',
    operationId: 'breeding-start-operation-001', expectedStateVersion: 0,
  }, 1700000000000);
  assert.equal(started.kind, 'committed');
  assert.equal(started.receipt.cornCost, 150);
  assert.equal(started.receipt.breedingEndsAt, 1700000000000 + 24 * 60 * 60 * 1000);
  assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get('progression-player')?.corn_units, 4850);
  assert.equal((await startPlayerDragonBreeding(d1, {
    playerId: 'progression-player', dragonId: 'progression-player-dragon',
    operationId: 'breeding-start-operation-001', expectedStateVersion: 0,
  }, 1700000000000)).kind, 'replayed');
  assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get('progression-player')?.corn_units, 4850);

  const completed = await completePlayerDragonBreeding(d1, {
    playerId: 'progression-player', dragonId: 'progression-player-dragon',
  }, 1700000000000 + 24 * 60 * 60 * 1000);
  assert.equal(completed.kind, 'committed');
  assert.equal(completed.receipt.level, 2);
  assert.ok(completed.receipt.luckyEggId);
  assert.equal(db.prepare('SELECT level, dragon_version FROM player_dragons WHERE id = ?').get('progression-player-dragon')?.level, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM player_lucky_breeding_eggs WHERE player_id = ?').get('progression-player')?.count, 1);
  const replayedCompletion = await completePlayerDragonBreeding(d1, {
    playerId: 'progression-player', dragonId: 'progression-player-dragon',
  }, 1700000000000 + 24 * 60 * 60 * 1000);
  assert.equal(replayedCompletion.kind, 'not_ready');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM player_lucky_breeding_eggs WHERE player_id = ?').get('progression-player')?.count, 1);
  db.close();
});

test('XL egg upgrade spends level-scaled inventory atomically and resets canonical progression', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await setupPlayer(db, d1, { size: 'XL' });
  db.prepare('UPDATE player_breeding_state SET legacy_breeding_eggs = 4 WHERE player_id = ?').run('progression-player');
  const upgraded = await upgradePlayerDragonWithBreedingEggs(d1, {
    playerId: 'progression-player', dragonId: 'progression-player-dragon',
    operationId: 'xl-upgrade-operation-0001', expectedStateVersion: 0,
  });
  assert.equal(upgraded.kind, 'committed');
  assert.equal(upgraded.receipt.breedingEggCost, 4);
  const dragon = db.prepare('SELECT level, power_rating, dragon_version, payload_json FROM player_dragons WHERE id = ?')
    .get('progression-player-dragon') as { level: number; power_rating: number; dragon_version: number; payload_json: string };
  assert.equal(dragon.level, 2);
  assert.equal(dragon.power_rating, 170);
  assert.equal(dragon.dragon_version, 2);
  assert.equal(JSON.parse(dragon.payload_json).feedsRequired, 200);
  assert.equal(JSON.parse(dragon.payload_json).feedCost, 3);
  assert.equal(db.prepare('SELECT legacy_breeding_eggs, breeding_eggs_version FROM player_breeding_state WHERE player_id = ?')
    .get('progression-player')?.legacy_breeding_eggs, 0);
  assert.equal(db.prepare('SELECT breeding_eggs_version FROM player_breeding_state WHERE player_id = ?')
    .get('progression-player')?.breeding_eggs_version, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ?')
    .get('progression-player')?.count, 1);
  db.close();
});

test('two concurrent XL egg upgrades cannot spend the same inventory or advance the dragon twice', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await setupPlayer(db, d1, { size: 'XXL' });
  db.prepare('UPDATE player_breeding_state SET legacy_breeding_eggs = 8 WHERE player_id = ?').run('progression-player');
  const results = await Promise.all([
    upgradePlayerDragonWithBreedingEggs(d1, {
      playerId: 'progression-player', dragonId: 'progression-player-dragon',
      operationId: 'xxl-upgrade-operation-0001', expectedStateVersion: 0,
    }, 1700000000100),
    upgradePlayerDragonWithBreedingEggs(d1, {
      playerId: 'progression-player', dragonId: 'progression-player-dragon',
      operationId: 'xxl-upgrade-operation-0002', expectedStateVersion: 0,
    }, 1700000000200),
  ]);
  assert.deepEqual(results.map((result) => result.kind).sort(), ['committed', 'conflict']);
  assert.equal(db.prepare('SELECT level FROM player_dragons WHERE id = ?').get('progression-player-dragon')?.level, 2);
  assert.equal(db.prepare('SELECT legacy_breeding_eggs FROM player_breeding_state WHERE player_id = ?')
    .get('progression-player')?.legacy_breeding_eggs, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ?')
    .get('progression-player')?.count, 1);
  db.close();
});

test('local Queue consumer applies the D1 intent once and safely replays duplicate delivery', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await setupPlayer(db, d1, { feedsProgress: 100 });
  const queued = {
    schemaVersion: 1 as const,
    kind: 'dragon.breeding.start.v1' as const,
    playerId: 'progression-player',
    dragonId: 'progression-player-dragon',
    operationId: 'queued-breeding-start-0001',
    expectedStateVersion: 0,
    acceptedAt: 1700000000000,
  };
  const effects: string[] = [];
  const message = () => ({
    body: queued,
    ack() { effects.push('ack'); },
    retry() { effects.push('retry'); },
  });

  await consumePlayerIntentQueue({ messages: [message()] }, (payload) =>
    processPlayerIntent(d1, payload, 1700000000000));
  await consumePlayerIntentQueue({ messages: [message()] }, (payload) =>
    processPlayerIntent(d1, payload, 1700000001000));

  assert.deepEqual(effects, ['ack', 'ack']);
  assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?')
    .get('progression-player')?.corn_units, 4850);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ? AND operation_id = ?')
    .get('progression-player', queued.operationId)?.count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ? AND operation_id = ?')
    .get('progression-player', queued.operationId)?.count, 1);
  db.close();
});
