import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createPlayerWithWallet, findPlayerByTelegramId, findPlayerWallet, upsertVerifiedTelegramPlayer } from '../workers/api/db/players.ts';
import { findPlayerSection, savePlayerSection } from '../workers/api/db/playerSections.ts';
import { isCanonicalEggsSection, isCanonicalPlayerSection } from '../workers/api/db/playerSectionSchemas.ts';
import { createInitialGameState, createInitialGrid } from '../src/data/gameData.ts';
import type { GameState } from '../src/types/game.ts';
import { fillGridFromQueue } from '../src/engine/economyHelpers.ts';
import {
  eggBoardReadResultToSection,
  mergeGameStateSections,
  splitGameState,
} from '../src/services/relationalStateSections.ts';
import { readReadyPlayerCoreState } from '../src/services/workerPlayerCoreState.ts';
import { restoreReadyWorkerGameState } from '../src/services/workerGameStateAdapter.ts';
import type { D1Database, D1PreparedStatement, D1Result, D1Value } from '../workers/api/db/types.ts';
import { readPlayerCoreState } from '../workers/api/db/playerCoreState.ts';
import { initializePlayerEggBoard, readPlayerEggBoard } from '../workers/api/db/playerEggBoard.ts';
import { readPlayerGameSnapshot, savePlayerGameSnapshot } from '../workers/api/db/playerGameSnapshot.ts';
import { issuePlayerSession } from '../workers/api/db/sessions.ts';
import worker from '../workers/api/index.ts';
import {
  autoMergePlayerEggItems,
  movePlayerEggCell,
  moveOrMergePlayerEggCell,
  placeAllPlayerEggItems,
  placePlayerEggItem,
} from '../workers/api/db/playerEggIntents.ts';

const root = join(import.meta.dirname, '..');
const legacyMigration = [
  readFileSync(join(root, 'migrations/d1/0001_core.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0002_player_state_api.sql'), 'utf8'),
].join('\n');
const notificationMigration = readFileSync(join(root, 'migrations/d1/0003_player_notification_preferences.sql'), 'utf8');
const feedProgressMigration = readFileSync(join(root, 'migrations/d1/0004_player_feed_progress.sql'), 'utf8');
const sectionSchemaMigration = readFileSync(join(root, 'migrations/d1/0005_player_state_section_schema_version.sql'), 'utf8');
const collectionKindMigration = readFileSync(join(root, 'migrations/d1/0006_player_dragon_collection_kind.sql'), 'utf8');
const collectionPositionMigration = readFileSync(join(root, 'migrations/d1/0007_player_dragon_collection_position.sql'), 'utf8');
const eggBoardMigration = readFileSync(join(root, 'migrations/d1/0008_player_egg_board.sql'), 'utf8');
const migrationsBeforeAggregateVersions = [legacyMigration, notificationMigration, feedProgressMigration, sectionSchemaMigration, collectionKindMigration, collectionPositionMigration, eggBoardMigration].join('\n');
const aggregateVersionMigrationPath = join(root, 'migrations/d1/0009_player_aggregate_versions.sql');
const aggregateVersionMigration = existsSync(aggregateVersionMigrationPath)
  ? readFileSync(aggregateVersionMigrationPath, 'utf8')
  : '';
const playerSettingsVersionMigrationPath = join(root, 'migrations/d1/0010_player_settings_version.sql');
const playerSettingsVersionMigration = existsSync(playerSettingsVersionMigrationPath)
  ? readFileSync(playerSettingsVersionMigrationPath, 'utf8')
  : '';
const godCardStateMigrationPath = join(root, 'migrations/d1/0011_player_god_card_ownership.sql');
const godCardStateMigration = existsSync(godCardStateMigrationPath)
  ? readFileSync(godCardStateMigrationPath, 'utf8')
  : '';
const mergeInventoryMigration = readFileSync(join(root, 'migrations/d1/0012_egg_merge_canonical_owners.sql'), 'utf8');
const mergeProgressMigration = readFileSync(join(root, 'migrations/d1/0013_player_merge_progress.sql'), 'utf8');
const battlePassProgressMigration = readFileSync(join(root, 'migrations/d1/0014_player_battle_pass_progress.sql'), 'utf8');
const devPlayerGameSnapshotMigration = readFileSync(join(root, 'migrations/d1/0015_dev_player_game_snapshots.sql'), 'utf8');
const migration = [migrationsBeforeAggregateVersions, aggregateVersionMigration, playerSettingsVersionMigration,
  godCardStateMigration, mergeInventoryMigration, mergeProgressMigration, battlePassProgressMigration,
  devPlayerGameSnapshotMigration].join('\n');
const seed = readFileSync(join(root, 'seeds/dev/0001_synthetic.sql'), 'utf8');

function createDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(migration);
  return db;
}

function createD1Adapter(db: DatabaseSync): D1Database {
  let batchQueue = Promise.resolve();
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
      async all<T>(): Promise<D1Result<T>> {
        const results = db.prepare(query).all(...values as never[]) as T[];
        return { success: true, results, meta: { changes: 0, rows_read: results.length } };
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
      const execute = async () => {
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
      };
      const result = batchQueue.then(execute, execute);
      batchQueue = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}

function addPlayer(db: DatabaseSync, id = 'player-1', telegramId = '9007199254740993') {
  db.prepare('INSERT INTO players (id, telegram_user_id, first_name) VALUES (?, ?, ?)')
    .run(id, telegramId, 'Synthetic Player');
}

function addMergeProgress(db: DatabaseSync, id = 'player-1') {
  db.prepare('INSERT INTO player_merge_progress (player_id) VALUES (?)').run(id);
}

function count(db: DatabaseSync, table: string): number {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number };
  return row.count;
}

function canonicalEggsSection() {
  const openIndices = new Set([6, 7, 8, 11, 12, 13, 16, 17, 18]);
  return {
    breedingEggs: 2,
    luckyBreedingEggs: [{ id: 'lucky-egg-1', parentRarity: 'RARE', parentName: 'Test Dragon', earnedAt: 1700000000000 }],
    grid: Array.from({ length: 30 }, (_, index) => ({
      index,
      locked: !openIndices.has(index),
      item: index === 18 ? 'chest' : index === 6 ? 'egg_2' : null,
    })),
    eggQueue: ['egg_1', 'grapes'],
  };
}

function canonicalProfileSection() {
  return {
    username: 'Synthetic Player',
    activeDuckIndex: 1,
    unlockedSlots: 3,
    weekendEventIndex: 0,
    weekendEventEndsAt: 1700000000000,
  };
}

function canonicalSettingsSection() {
  return {
    notificationPrefs: { enabled: true, auctions: true, feeding: false, events: true, tasks: true },
    muted: false,
    hapticsEnabled: true,
    dragonMotionEnabled: false,
  };
}

test('the fresh D1 migrations apply to SQLite without PostgreSQL-only types or syntax', () => {
  const db = createDb();
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
  const names = new Set(tables.map((table) => table.name));

  for (const name of [
    'players', 'player_sessions', 'player_wallets', 'wallet_ledger', 'operation_receipts',
    'player_state_sections', 'player_state_meta', 'player_settings', 'player_dragons', 'inventory', 'missions', 'player_missions',
    'admin_roles', 'admin_audit_log', 'player_feed_progress',
  ]) assert.equal(names.has(name), true, `missing D1 table ${name}`);
  const progressColumns = db.prepare('PRAGMA table_info(player_feed_progress)').all() as Array<{ name: string }>;
  for (const name of ['player_id', 'progress_version', 'total_feeds', 'hearts', 'battle_pass_xp', 'updated_at']) {
    assert.ok(progressColumns.some((column) => column.name === name), `missing player_feed_progress column ${name}`);
  }
  const settingsColumns = db.prepare('PRAGMA table_info(player_settings)').all() as Array<{ name: string }>;
  for (const name of [
    'notification_enabled', 'notification_auctions', 'notification_feeding',
    'notification_events', 'notification_tasks',
  ]) assert.ok(settingsColumns.some((column) => column.name === name), `missing player_settings column ${name}`);
  db.close();
});

test('wallet and dragon aggregate version migration backfills existing rows and defaults new rows to version 1', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(migrationsBeforeAggregateVersions);
  addPlayer(db);
  db.prepare(
    `INSERT INTO player_wallets (player_id, corn_units, stars_units, amf_cents, medal_units)
     VALUES ('player-1', 480, 12, 400, 47)`,
  ).run();
  db.prepare(
    `INSERT INTO player_dragons (id, player_id, name, skin, rarity, level, slot_index, payload_json, collection_kind, collection_position)
     VALUES ('legacy-dragon', 'player-1', 'Legacy Dragon', 'classic', 'RARE', 2, 0, '{"feedsProgress":12}', 'ROSTER', 0)`,
  ).run();

  db.exec(aggregateVersionMigration);
  const walletColumns = new Set((db.prepare('PRAGMA table_info(player_wallets)').all() as Array<{ name: string }>).map(({ name }) => name));
  const dragonColumns = new Set((db.prepare('PRAGMA table_info(player_dragons)').all() as Array<{ name: string }>).map(({ name }) => name));
  assert.equal(walletColumns.has('wallet_version'), true, 'missing player_wallets.wallet_version');
  assert.equal(dragonColumns.has('dragon_version'), true, 'missing player_dragons.dragon_version');

  const existingWallet = db.prepare(
    'SELECT corn_units, stars_units, amf_cents, medal_units, wallet_version FROM player_wallets WHERE player_id = ?',
  ).get('player-1') as { corn_units: number; stars_units: number; amf_cents: number; medal_units: number; wallet_version: number };
  assert.deepEqual({ ...existingWallet }, {
    corn_units: 480, stars_units: 12, amf_cents: 400, medal_units: 47, wallet_version: 1,
  });
  const existingDragon = db.prepare(
    'SELECT level, payload_json, dragon_version FROM player_dragons WHERE id = ?',
  ).get('legacy-dragon') as { level: number; payload_json: string; dragon_version: number };
  assert.deepEqual({ ...existingDragon }, { level: 2, payload_json: '{"feedsProgress":12}', dragon_version: 1 });

  addPlayer(db, 'player-2', '9007199254740994');
  db.prepare('INSERT INTO player_wallets (player_id) VALUES (?)').run('player-2');
  db.prepare(
    `INSERT INTO player_dragons (id, player_id, name, skin, rarity, collection_kind, collection_position)
     VALUES ('new-dragon', 'player-2', 'New Dragon', 'classic', 'COMMON', 'ROSTER', 0)`,
  ).run();
  assert.equal(db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?').get('player-2')?.wallet_version, 1);
  assert.equal(db.prepare('SELECT dragon_version FROM player_dragons WHERE id = ?').get('new-dragon')?.dragon_version, 1);

  assert.throws(() => db.prepare('UPDATE player_wallets SET wallet_version = 0 WHERE player_id = ?').run('player-1'));
  assert.throws(() => db.prepare('UPDATE player_wallets SET wallet_version = 1.5 WHERE player_id = ?').run('player-1'));
  assert.throws(() => db.prepare('UPDATE player_dragons SET dragon_version = 0 WHERE id = ?').run('legacy-dragon'));
  assert.throws(() => db.prepare('UPDATE player_dragons SET dragon_version = 1.5 WHERE id = ?').run('legacy-dragon'));
  assert.equal(count(db, 'wallet_ledger'), 0);
  assert.equal(count(db, 'operation_receipts'), 0);
  db.close();
});

test('notification migration preserves existing settings and applies safe defaults', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(legacyMigration);
  db.exec(seed);
  db.prepare(
    'INSERT INTO player_settings (player_id, muted, haptics_enabled, dragon_motion_enabled) VALUES (?, ?, ?, ?)',
  ).run('seed-player-001', 1, 0, 1);
  db.exec(notificationMigration);

  const settings = db.prepare(
    'SELECT muted, haptics_enabled, dragon_motion_enabled, notification_enabled, notification_auctions, notification_feeding, notification_events, notification_tasks FROM player_settings WHERE player_id = ? LIMIT 1',
  ).get('seed-player-001') as Record<string, number>;
  assert.deepEqual({ ...settings }, {
    muted: 1, haptics_enabled: 0, dragon_motion_enabled: 1,
    notification_enabled: 1, notification_auctions: 1, notification_feeding: 1,
    notification_events: 1, notification_tasks: 1,
  });
  db.close();
});

test('player settings aggregate version migration backfills existing rows and defaults new rows to version 1', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec([migrationsBeforeAggregateVersions, aggregateVersionMigration].join('\n'));
  addPlayer(db, 'legacy-settings-player', '9007199254740999');
  db.prepare(
    `INSERT INTO player_settings (
       player_id, muted, haptics_enabled, dragon_motion_enabled,
       notification_enabled, notification_auctions, notification_feeding, notification_events, notification_tasks
     ) VALUES (?, 1, 0, 1, 0, 1, 0, 1, 0)`,
  ).run('legacy-settings-player');

  db.exec(playerSettingsVersionMigration);
  const existing = db.prepare(
    `SELECT muted, haptics_enabled, dragon_motion_enabled,
            notification_enabled, notification_auctions, notification_feeding,
            notification_events, notification_tasks, settings_version
       FROM player_settings WHERE player_id = ?`,
  ).get('legacy-settings-player');
  assert.deepEqual({ ...existing }, {
    muted: 1, haptics_enabled: 0, dragon_motion_enabled: 1,
    notification_enabled: 0, notification_auctions: 1, notification_feeding: 0,
    notification_events: 1, notification_tasks: 0, settings_version: 1,
  });

  addPlayer(db, 'new-settings-player', '9007199254741000');
  db.prepare('INSERT INTO player_settings (player_id) VALUES (?)').run('new-settings-player');
  assert.equal(db.prepare('SELECT settings_version FROM player_settings WHERE player_id = ?').get('new-settings-player')?.settings_version, 1);
  assert.throws(() => db.prepare('UPDATE player_settings SET settings_version = 0 WHERE player_id = ?').run('legacy-settings-player'));
  assert.throws(() => db.prepare('UPDATE player_settings SET settings_version = 1.5 WHERE player_id = ?').run('legacy-settings-player'));
  assert.equal(count(db, 'wallet_ledger'), 0);
  assert.equal(count(db, 'operation_receipts'), 0);
  db.close();
});

test('god-card ownership schema is player-scoped, versioned, and rejects invalid ownership state', () => {
  const db = createDb();
  addPlayer(db);
  db.prepare('INSERT INTO player_god_card_state (player_id) VALUES (?)').run('player-1');
  db.prepare('INSERT INTO player_god_cards (player_id, god_key, owned, active) VALUES (?, ?, ?, ?)')
    .run('player-1', 'fortune', 1, 0);

  assert.deepEqual({ ...db.prepare(
    'SELECT god_key, owned, active FROM player_god_cards WHERE player_id = ? AND god_key = ?',
  ).get('player-1', 'fortune') }, { god_key: 'fortune', owned: 1, active: 0 });
  assert.equal(db.prepare('SELECT card_version FROM player_god_card_state WHERE player_id = ?')
    .get('player-1')?.card_version, 1);
  assert.throws(() => db.prepare(
    'INSERT INTO player_god_cards (player_id, god_key, owned, active) VALUES (?, ?, ?, ?)',
  ).run('player-1', 'unknown', 1, 0));
  assert.throws(() => db.prepare(
    'INSERT INTO player_god_cards (player_id, god_key, owned, active) VALUES (?, ?, ?, ?)',
  ).run('player-1', 'hype', 0, 1));
  assert.throws(() => db.prepare(
    'UPDATE player_god_card_state SET card_version = 0 WHERE player_id = ?',
  ).run('player-1'));
  assert.throws(() => db.prepare(
    'INSERT INTO player_god_cards (player_id, god_key, owned, active) VALUES (?, ?, ?, ?)',
  ).run('missing-player', 'fortune', 1, 0));
  assert.equal(count(db, 'wallet_ledger'), 0);
  db.close();
});

test('feed progress migration is additive and leaves existing section rows unchanged', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(legacyMigration);
  db.exec(notificationMigration);
  addPlayer(db);
  const profile = canonicalProfileSection();
  db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
     VALUES ('player-1', 'profile', 1, ?)`,
  ).run(JSON.stringify(profile));

  db.exec(feedProgressMigration);
  const saved = db.prepare(
    `SELECT state_version, data_json FROM player_state_sections
      WHERE player_id = 'player-1' AND section_key = 'profile' LIMIT 1`,
  ).get() as { state_version: number; data_json: string };
  assert.equal(saved.state_version, 1);
  assert.deepEqual(JSON.parse(saved.data_json), profile);
  assert.equal(count(db, 'player_feed_progress'), 0);
  db.close();
});

test('section schema migration assigns version 1 without changing existing payloads', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(legacyMigration);
  db.exec(notificationMigration);
  db.exec(feedProgressMigration);
  addPlayer(db);
  const profile = canonicalProfileSection();
  db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
     VALUES ('player-1', 'profile', 7, ?)`,
  ).run(JSON.stringify(profile));

  db.exec(sectionSchemaMigration);
  const saved = db.prepare(
    `SELECT state_version, schema_version, data_json FROM player_state_sections
      WHERE player_id = 'player-1' AND section_key = 'profile' LIMIT 1`,
  ).get() as { state_version: number; schema_version: number; data_json: string };
  assert.equal(saved.state_version, 7);
  assert.equal(saved.schema_version, 1);
  assert.deepEqual(JSON.parse(saved.data_json), profile);
  db.close();
});

test('dragon collection classification is explicit and fail-closed for legacy rows', () => {
  const db = createDb();
  addPlayer(db);
  const columns = db.prepare('PRAGMA table_info(player_dragons)').all() as Array<{ name: string }>;
  assert.ok(columns.some((column) => column.name === 'collection_kind'));
  assert.ok(columns.some((column) => column.name === 'collection_position'));

  db.prepare(
    `INSERT INTO player_dragons (id, player_id, name, skin, rarity, slot_index)
     VALUES ('legacy-dragon', 'player-1', 'Legacy Dragon', 'classic', 'COMMON', NULL)`,
  ).run();
  const legacy = db.prepare(
    "SELECT collection_kind FROM player_dragons WHERE id = 'legacy-dragon' LIMIT 1",
  ).get() as { collection_kind: string };
  assert.equal(legacy.collection_kind, 'UNCLASSIFIED');

  assert.throws(() => db.prepare(
    `INSERT INTO player_dragons (id, player_id, name, skin, rarity, collection_kind, slot_index)
     VALUES ('invalid-vault', 'player-1', 'Invalid Vault', 'classic', 'COMMON', 'CUSTOMIZED_VAULT', 0)`,
  ).run());
  db.prepare(
    `INSERT INTO player_dragons (id, player_id, name, skin, rarity, collection_kind, slot_index)
     VALUES ('valid-vault', 'player-1', 'Valid Vault', 'classic', 'COMMON', 'CUSTOMIZED_VAULT', NULL)`,
  ).run();
  assert.equal(db.prepare(
    "SELECT collection_kind FROM player_dragons WHERE id = 'valid-vault' LIMIT 1",
  ).get()?.collection_kind, 'CUSTOMIZED_VAULT');
  db.prepare(
    `INSERT INTO player_dragons (id, player_id, name, skin, rarity, collection_kind, collection_position, slot_index)
     VALUES ('ordered-roster-1', 'player-1', 'Ordered One', 'classic', 'COMMON', 'ROSTER', 0, 1)`,
  ).run();
  assert.throws(() => db.prepare(
    `INSERT INTO player_dragons (id, player_id, name, skin, rarity, collection_kind, collection_position, slot_index)
     VALUES ('duplicate-order', 'player-1', 'Duplicate', 'classic', 'COMMON', 'ROSTER', 0, 2)`,
  ).run());
  assert.throws(() => db.prepare(
    `INSERT INTO player_dragons (id, player_id, name, skin, rarity, collection_kind, collection_position)
     VALUES ('unclassified-order', 'player-1', 'Unclassified', 'classic', 'COMMON', 'UNCLASSIFIED', 0)`,
  ).run());
  assert.throws(() => db.prepare(
    "UPDATE player_dragons SET slot_index = 1 WHERE id = 'valid-vault'",
  ).run());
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

test('new Telegram identity receives one D1 starter wallet, ledger, receipt, and player-owned dragons', async () => {
  const db = createDb();
  const d1 = createD1Adapter(db);
  const profile = {
    telegramUserId: '9007199254740993',
    username: 'starter-test',
    firstName: 'Starter Test',
  };

  const firstPlayer = await upsertVerifiedTelegramPlayer(d1, profile);
  const firstWallet = await findPlayerWallet(d1, firstPlayer.id);
  assert.equal(firstWallet?.corn_units, 480);
  assert.equal(firstWallet?.stars_units, 12);
  assert.equal(firstWallet?.amf_cents, 400);
  assert.equal(firstWallet?.medal_units, 47);

  const dragons = db.prepare(
    'SELECT id, player_id, level, slot_index, collection_kind, collection_position, payload_json FROM player_dragons WHERE player_id = ? ORDER BY collection_position',
  ).all(firstPlayer.id) as Array<{ id: string; player_id: string; level: number; slot_index: number; collection_kind: string; collection_position: number; payload_json: string }>;
  assert.equal(dragons.length, 3);
  assert.equal(new Set(dragons.map((dragon) => dragon.id)).size, 3);
  assert.ok(dragons.every((dragon) => dragon.player_id === firstPlayer.id));
  assert.ok(dragons.every((dragon) => dragon.collection_kind === 'ROSTER'));
  assert.deepEqual(dragons.map((dragon) => [dragon.level, dragon.slot_index]), [[1, 0], [2, 1], [3, 2]]);
  assert.deepEqual(dragons.map((dragon) => dragon.collection_position), [0, 1, 2]);
  assert.ok(dragons.every((dragon) => !dragon.id.startsWith('dragon_')));
  assert.equal(JSON.parse(dragons[1].payload_json).feedsProgress, 12);

  const ledger = db.prepare(
    'SELECT currency_code, amount_units, balance_after_units FROM wallet_ledger WHERE player_id = ? ORDER BY currency_code',
  ).all(firstPlayer.id) as Array<{ currency_code: string; amount_units: number; balance_after_units: number }>;
  assert.deepEqual(ledger.map((row) => ({ ...row })), [
    { currency_code: 'AMF', amount_units: 400, balance_after_units: 400 },
    { currency_code: 'CORN', amount_units: 480, balance_after_units: 480 },
    { currency_code: 'MEDALS', amount_units: 47, balance_after_units: 47 },
    { currency_code: 'STARS', amount_units: 12, balance_after_units: 12 },
  ]);
  assert.equal(count(db, 'operation_receipts'), 1);

  const secondPlayer = await upsertVerifiedTelegramPlayer(d1, profile);
  assert.equal(secondPlayer.id, firstPlayer.id);
  assert.equal((await findPlayerWallet(d1, firstPlayer.id))?.corn_units, 480);
  assert.equal(count(db, 'player_dragons'), 3);
  assert.equal(count(db, 'wallet_ledger'), 4);
  assert.equal(count(db, 'operation_receipts'), 1);
  db.close();
});

test('existing D1 identity is not re-seeded or imported during Telegram profile refresh', async () => {
  const db = createDb();
  const d1 = createD1Adapter(db);
  await createPlayerWithWallet(d1, {
    id: 'existing-d1-player',
    telegramUserId: '9007199254740993',
    firstName: 'Existing Player',
  });

  const player = await upsertVerifiedTelegramPlayer(d1, {
    telegramUserId: '9007199254740993',
    firstName: 'Existing Player',
  });
  assert.equal(player.id, 'existing-d1-player');
  assert.equal((await findPlayerWallet(d1, player.id))?.corn_units, 0);
  assert.equal(count(db, 'player_dragons'), 0);
  assert.equal(count(db, 'wallet_ledger'), 0);
  assert.equal(count(db, 'operation_receipts'), 0);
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

test('section repository persists only canonical sections and detects stale versions', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  const profile = canonicalProfileSection();
  const updatedProfile = { ...profile, username: 'Updated Player' };
  const settings = canonicalSettingsSection();

  assert.equal(isCanonicalPlayerSection('profile', profile), true);
  assert.equal(isCanonicalPlayerSection('profile', { ...profile, unlockedSlots: 9 }), false);
  assert.equal(isCanonicalPlayerSection('profile', { ...profile, extra: 'not-allowed' }), false);
  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'profile', expectedVersion: 0, data: profile,
  }), true);
  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'profile', expectedVersion: 0, data: updatedProfile,
  }), false);
  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'profile', expectedVersion: 1, data: updatedProfile,
  }), true);
  assert.equal(isCanonicalPlayerSection('settings', settings), true);
  assert.equal(isCanonicalPlayerSection('settings', { ...settings, wallet: { connected: true, address: 'client' } }), false);
  assert.equal(isCanonicalPlayerSection('settings', {
    ...settings, notificationPrefs: { ...settings.notificationPrefs, unknown: true },
  }), false);
  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'settings', expectedVersion: 0, data: settings,
  }), true);
  await assert.rejects(savePlayerSection(d1, {
    playerId: 'player-1', section: 'stats', expectedVersion: 0, data: { hearts: 300 },
  }), /INVALID_SECTION_DATA/);

  const section = await findPlayerSection(d1, 'player-1', 'profile');
  const settingsSection = await findPlayerSection(d1, 'player-1', 'settings');
  assert.equal(section?.state_version, 2);
  assert.equal(section?.schema_version, 1);
  assert.deepEqual(JSON.parse(section?.data_json ?? '{}'), updatedProfile);
  assert.equal(settingsSection?.state_version, 1);
  assert.deepEqual(JSON.parse(settingsSection?.data_json ?? '{}'), settings);
  db.prepare("UPDATE player_state_sections SET schema_version = 7 WHERE player_id = 'player-1' AND section_key = 'profile'").run();
  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'profile', expectedVersion: 2, data: profile,
  }), false);
  assert.equal(count(db, 'player_state_sections'), 2);
  db.close();
});

test('section CAS allows one concurrent writer without changing canonical player watermark or receipts', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  const profile = canonicalProfileSection();
  const [left, right] = await Promise.all([
    savePlayerSection(d1, {
      playerId: 'player-1', section: 'profile', expectedVersion: 0,
      data: { ...profile, username: 'Concurrent Left' },
    }),
    savePlayerSection(d1, {
      playerId: 'player-1', section: 'profile', expectedVersion: 0,
      data: { ...profile, username: 'Concurrent Right' },
    }),
  ]);

  assert.deepEqual([left, right].sort(), [false, true]);
  const saved = await findPlayerSection(d1, 'player-1', 'profile');
  assert.equal(saved?.state_version, 1);
  assert.ok(['Concurrent Left', 'Concurrent Right'].includes(JSON.parse(saved?.data_json ?? '{}').username));
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1'), undefined);
  assert.equal(count(db, 'operation_receipts'), 0);
  db.close();
});

test('schema, section, board, and player watermark versions remain distinct', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);

  const profile = canonicalProfileSection();
  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'profile', expectedVersion: 0, data: profile,
  }), true);
  let savedProfile = await findPlayerSection(d1, 'player-1', 'profile');
  assert.deepEqual(
    { schemaVersion: savedProfile?.schema_version, sectionVersion: savedProfile?.state_version },
    { schemaVersion: 1, sectionVersion: 1 },
  );
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1'), undefined);

  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'profile', expectedVersion: 1,
    data: { ...profile, username: 'Updated Player' },
  }), true);
  savedProfile = await findPlayerSection(d1, 'player-1', 'profile');
  assert.deepEqual(
    { schemaVersion: savedProfile?.schema_version, sectionVersion: savedProfile?.state_version },
    { schemaVersion: 1, sectionVersion: 2 },
  );
  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'profile', expectedVersion: 2,
    data: { ...profile, username: 'Updated Player' },
  }), true);
  assert.equal((await findPlayerSection(d1, 'player-1', 'profile'))?.state_version, 2);
  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'profile', expectedVersion: 1, data: profile,
  }), false);
  assert.equal((await findPlayerSection(d1, 'player-1', 'profile'))?.state_version, 2);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1'), undefined);

  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  const boardBefore = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(boardBefore.snapshot?.schemaVersion, 1);
  assert.equal(boardBefore.snapshot?.boardVersion, 1);
  const move = await movePlayerEggCell(d1, {
    playerId: 'player-1', operationId: 'egg-move-version-check-1',
    expectedBoardVersion: 1, fromIndex: 6, toIndex: 13,
  });
  assert.equal(move.kind, 'moved');
  const boardAfter = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(boardAfter.snapshot?.schemaVersion, 1);
  assert.equal(boardAfter.snapshot?.boardVersion, 2);

  // The transitional JSON section remains outside the watermark; the canonical egg intent advances it once.
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1')?.state_version, 1);
  db.close();
});

test('all eight canonical GameState sections round-trip through local D1 and malformed alliance fails closed', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  const sections = splitGameState(createInitialGameState());
  const supported = ['profile', 'eggs', 'content', 'market', 'alliance', 'competition', 'stats', 'settings'] as const;

  for (const section of supported) {
    assert.equal(isCanonicalPlayerSection(section, sections[section]), true);
    assert.equal(await savePlayerSection(d1, {
      playerId: 'player-1', section, expectedVersion: 0, data: sections[section],
    }), true);
    const saved = await findPlayerSection(d1, 'player-1', section);
    assert.equal(saved?.state_version, 1);
    assert.deepEqual(JSON.parse(saved?.data_json ?? '{}'), JSON.parse(JSON.stringify(sections[section])));
  }

  assert.equal(isCanonicalPlayerSection('alliance', { ...sections.alliance, unexpected: true }), false);
  await assert.rejects(savePlayerSection(d1, {
    playerId: 'player-1', section: 'alliance', expectedVersion: 0,
    data: { ...sections.alliance, unexpected: true },
  }), /INVALID_SECTION_DATA/);
  assert.equal(count(db, 'player_state_sections'), supported.length);
  db.close();
});

test('canonical eggs section round-trips through local D1 and rejects malformed writes', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  const eggs = canonicalEggsSection();

  assert.equal(isCanonicalEggsSection(eggs), true);
  assert.equal(isCanonicalEggsSection({ ...eggs, breedingEggs: undefined }), true);
  assert.equal(await savePlayerSection(d1, {
    playerId: 'player-1', section: 'eggs', expectedVersion: 0, data: eggs,
  }), true);
  const saved = await findPlayerSection(d1, 'player-1', 'eggs');
  assert.equal(saved?.state_version, 1);
  assert.deepEqual(JSON.parse(saved?.data_json ?? '{}'), eggs);

  const invalidSections: unknown[] = [
    { ...eggs, extra: true },
    { ...eggs, grid: eggs.grid.slice(0, 29) },
    { ...eggs, grid: eggs.grid.map((cell, index) => index === 1 ? { ...cell, index: 0 } : cell) },
    { ...eggs, grid: [...eggs.grid].reverse() },
    { ...eggs, eggQueue: ['not-an-egg'] },
    { ...eggs, grid: eggs.grid.map((cell) => cell.index === 0 ? { ...cell, item: 'egg_1' } : cell) },
    { ...eggs, grid: eggs.grid.map((cell) => cell.index === 0 ? { ...cell, justMerged: false } : cell) },
  ];

  for (const data of invalidSections) {
    assert.equal(isCanonicalEggsSection(data), false);
    await assert.rejects(savePlayerSection(d1, {
      playerId: 'player-1', section: 'eggs', expectedVersion: 1, data,
    }), /INVALID_SECTION_DATA/);
  }

  assert.equal(count(db, 'player_state_sections'), 1);
  assert.deepEqual(JSON.parse((await findPlayerSection(d1, 'player-1', 'eggs'))?.data_json ?? '{}'), eggs);
  db.close();
});

test('actual local D1 core-state reader remains fail-closed through React DTO and restore adapter', async () => {
  const db = createDb();
  const d1 = createD1Adapter(db);
  await createPlayerWithWallet(d1, {
    id: 'integration-player',
    telegramUserId: '9007199254740994',
    firstName: 'Local Integration Fixture',
  });

  const sections = splitGameState(createInitialGameState());
  const sectionKeys = ['profile', 'eggs', 'content', 'market', 'alliance', 'competition', 'stats', 'settings'] as const;
  for (const section of sectionKeys) {
    assert.equal(await savePlayerSection(d1, {
      playerId: 'integration-player', section, expectedVersion: 0, data: sections[section],
    }), true);
  }
  const initializedEggBoard = await initializePlayerEggBoard(d1, 'integration-player', 1700000000000);
  assert.equal(initializedEggBoard.initialization, 'initialized');

  const countsBefore = {
    players: count(db, 'players'),
    wallets: count(db, 'player_wallets'),
    dragons: count(db, 'player_dragons'),
    ledger: count(db, 'wallet_ledger'),
    receipts: count(db, 'operation_receipts'),
    eggBoards: count(db, 'player_egg_boards'),
    eggCells: count(db, 'player_egg_cells'),
    eggQueue: count(db, 'player_egg_queue'),
    breeding: count(db, 'player_breeding_state'),
    luckyEggs: count(db, 'player_lucky_breeding_eggs'),
  };
  const snapshot = await readPlayerCoreState(d1, 'integration-player');
  assert.ok(snapshot);
  assert.equal(snapshot.restoration.status, 'partial');
  assert.ok(snapshot.restoration.supportedDomains.includes('player-egg-board-canonical-read'));
  assert.deepEqual(Object.keys(snapshot.sections).sort(), [...sectionKeys].sort());
  assert.ok(snapshot.restoration.missingDomains.includes('react-game-state-round-trip-adapter'));
  assert.ok(snapshot.restoration.missingDomains.includes('complete-egg-board-and-breeding-storage'));
  assert.equal(snapshot.eggBoard.status, 'ready');
  assert.deepEqual(snapshot.eggBoard.reasons, []);
  assert.equal(snapshot.eggBoard.snapshot?.boardVersion, 1);
  assert.deepEqual(snapshot.eggBoard.snapshot?.grid.map((cell) => cell.index),
    Array.from({ length: 30 }, (_, index) => index));
  assert.deepEqual(snapshot.eggBoard.snapshot?.eggQueue, ['egg_2', 'egg_1', 'egg_3', 'egg_1', 'grapes']);

  const readResult = await readReadyPlayerCoreState(async () => new Response(JSON.stringify({
    ok: true,
    coreState: snapshot,
  }), { status: 200, headers: { 'content-type': 'application/json' } }));
  assert.equal(readResult.kind, 'partial');

  const restoreResult = restoreReadyWorkerGameState(readResult);
  assert.equal(restoreResult.kind, 'partial');
  if (restoreResult.kind === 'partial' && readResult.kind === 'partial') {
    assert.deepEqual(restoreResult.missingDomains, readResult.missingDomains);
  }

  assert.deepEqual({
    players: count(db, 'players'),
    wallets: count(db, 'player_wallets'),
    dragons: count(db, 'player_dragons'),
    ledger: count(db, 'wallet_ledger'),
    receipts: count(db, 'operation_receipts'),
    eggBoards: count(db, 'player_egg_boards'),
    eggCells: count(db, 'player_egg_cells'),
    eggQueue: count(db, 'player_egg_queue'),
    breeding: count(db, 'player_breeding_state'),
    luckyEggs: count(db, 'player_lucky_breeding_eggs'),
  }, countsBefore);
  db.close();
});


test('egg board migration applies from an empty database and enforces board, cell, and FIFO constraints', () => {
  const db = createDb();
  assert.equal(count(db, 'players'), 0);
  assert.equal(count(db, 'player_egg_boards'), 0);
  assert.equal(count(db, 'player_egg_cells'), 0);
  assert.equal(count(db, 'player_egg_queue'), 0);
  assert.equal(count(db, 'player_breeding_state'), 0);
  assert.equal(count(db, 'player_lucky_breeding_eggs'), 0);

  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(({ name }) => name));
  for (const name of ['player_egg_boards', 'player_egg_cells', 'player_egg_queue', 'player_breeding_state', 'player_lucky_breeding_eggs']) {
    assert.equal(tables.has(name), true, `missing egg-domain table ${name}`);
  }

  addPlayer(db);
  db.prepare('INSERT INTO player_egg_boards (player_id) VALUES (?)').run('player-1');
  const board = db.prepare('SELECT schema_version, board_version, updated_at FROM player_egg_boards WHERE player_id = ? LIMIT 1')
    .get('player-1') as { schema_version: number; board_version: number; updated_at: number };
  assert.deepEqual({ schema_version: board.schema_version, board_version: board.board_version }, { schema_version: 1, board_version: 1 });
  assert.equal(Number.isInteger(board.updated_at), true);
  assert.ok(board.updated_at >= 0);

  const insertCell = db.prepare('INSERT INTO player_egg_cells (player_id, cell_index, item_type, locked) VALUES (?, ?, ?, ?)');
  for (let index = 0; index < 30; index += 1) {
    insertCell.run('player-1', index, index === 0 ? 'egg_1' : null, index === 0 ? 0 : 1);
  }
  assert.equal(count(db, 'player_egg_cells'), 30);
  assert.throws(() => insertCell.run('player-1', 0, null, 0), /UNIQUE|PRIMARY KEY/);
  assert.throws(() => insertCell.run('player-1', 30, null, 0));
  assert.throws(() => insertCell.run('player-1', 31, 'unknown_item', 0));
  assert.throws(() => insertCell.run('player-1', 31, 'egg_1', 1));
  assert.throws(() => db.prepare('UPDATE player_egg_boards SET board_version = 0 WHERE player_id = ?').run('player-1'));
  assert.throws(() => db.prepare('UPDATE player_egg_boards SET schema_version = 1.5 WHERE player_id = ?').run('player-1'));

  addPlayer(db, 'player-2', '9007199254740994');
  assert.throws(() => insertCell.run('player-2', 0, null, 0), /FOREIGN KEY/);
  assert.throws(() => insertCell.run('missing-player', 0, null, 0), /FOREIGN KEY/);

  const insertQueue = db.prepare('INSERT INTO player_egg_queue (player_id, queue_position, item_type) VALUES (?, ?, ?)');
  insertQueue.run('player-1', 1, 'grapes');
  insertQueue.run('player-1', 0, 'egg_1');
  assert.deepEqual(
    (db.prepare('SELECT queue_position, item_type FROM player_egg_queue WHERE player_id = ? ORDER BY queue_position')
      .all('player-1') as Array<{ queue_position: number; item_type: string }>).map((row) => [row.queue_position, row.item_type]),
    [[0, 'egg_1'], [1, 'grapes']],
  );
  assert.throws(() => insertQueue.run('player-1', 1, 'egg_2'), /UNIQUE|PRIMARY KEY/);
  assert.throws(() => insertQueue.run('player-1', 1000, 'egg_2'));
  assert.throws(() => insertQueue.run('player-1', 2, 'unknown_item'));
  assert.throws(() => insertQueue.run('player-2', 0, 'egg_1'), /FOREIGN KEY/);
  db.close();
});

test('breeding counters and lucky egg rows enforce owner, type, identity, and per-player limits', () => {
  const db = createDb();
  addPlayer(db);
  addPlayer(db, 'player-2', '9007199254740994');

  db.prepare('INSERT INTO player_breeding_state (player_id, legacy_breeding_eggs) VALUES (?, ?)').run('player-1', 0);
  db.prepare('INSERT INTO player_breeding_state (player_id, legacy_breeding_eggs) VALUES (?, ?)').run('player-2', 2);
  assert.equal(count(db, 'player_breeding_state'), 2);
  assert.throws(() => db.prepare('INSERT INTO player_breeding_state (player_id, legacy_breeding_eggs) VALUES (?, ?)').run('missing-player', 1), /FOREIGN KEY/);
  assert.throws(() => db.prepare('UPDATE player_breeding_state SET legacy_breeding_eggs = -1 WHERE player_id = ?').run('player-1'));
  assert.throws(() => db.prepare('UPDATE player_breeding_state SET legacy_breeding_eggs = 1.5 WHERE player_id = ?').run('player-1'));

  const insertLuckyEgg = db.prepare(
    'INSERT INTO player_lucky_breeding_eggs (player_id, egg_id, parent_rarity, parent_name, earned_at) VALUES (?, ?, ?, ?, ?)',
  );
  insertLuckyEgg.run('player-1', 'lucky-1', 'RARE', 'Parent Dragon', 1700000000000);
  assert.throws(() => insertLuckyEgg.run('player-1', 'lucky-1', 'RARE', 'Parent Dragon', 1700000000001), /UNIQUE|PRIMARY KEY/);
  assert.throws(() => insertLuckyEgg.run('player-1', 'bad-rarity', 'MYTHIC', 'Parent Dragon', 1700000000000));
  assert.throws(() => insertLuckyEgg.run('player-1', 'empty-parent', 'RARE', '', 1700000000000));
  assert.throws(() => insertLuckyEgg.run('player-1', 'fractional-time', 'RARE', 'Parent Dragon', 1.5));
  assert.throws(() => insertLuckyEgg.run('player-1', 'negative-time', 'RARE', 'Parent Dragon', -1));
  assert.throws(() => insertLuckyEgg.run('missing-player', 'orphan-egg', 'RARE', 'Parent Dragon', 1700000000000), /FOREIGN KEY/);

  for (let index = 0; index < 1000; index += 1) {
    insertLuckyEgg.run('player-2', `lucky-${index}`, 'COMMON', 'Parent', index);
  }
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS count FROM player_lucky_breeding_eggs WHERE player_id = ? LIMIT 1').get('player-2') as { count: number }).count,
    1000,
  );
  assert.equal(count(db, 'player_lucky_breeding_eggs'), 1001);
  assert.throws(() => insertLuckyEgg.run('player-2', 'lucky-over-limit', 'COMMON', 'Parent', 1000), /limit exceeded/);
  insertLuckyEgg.run('player-1', 'player-one-independent-limit', 'EPIC', 'Other Parent', 1700000000002);
  assert.equal(count(db, 'player_lucky_breeding_eggs'), 1002);
  db.close();
});

test('egg board reader returns only a complete canonical 30-cell snapshot and restores FIFO order', async () => {
  const db = createDb();
  addPlayer(db);
  db.prepare('INSERT INTO player_egg_boards (player_id) VALUES (?)').run('player-1');
  const insertCell = db.prepare(
    'INSERT INTO player_egg_cells (player_id, cell_index, item_type, locked) VALUES (?, ?, ?, ?)',
  );
  for (let index = 0; index < 30; index += 1) {
    insertCell.run('player-1', index, index === 4 ? 'egg_2' : null, index === 0 ? 1 : 0);
  }
  db.prepare('INSERT INTO player_breeding_state (player_id, legacy_breeding_eggs) VALUES (?, ?)')
    .run('player-1', 3);
  db.prepare(
    'INSERT INTO player_lucky_breeding_eggs (player_id, egg_id, parent_rarity, parent_name, earned_at) VALUES (?, ?, ?, ?, ?)',
  ).run('player-1', 'lucky-1', 'RARE', 'Parent Dragon', 1700000000000);
  const insertQueue = db.prepare(
    'INSERT INTO player_egg_queue (player_id, queue_position, item_type) VALUES (?, ?, ?)',
  );
  insertQueue.run('player-1', 8, 'grapes');
  insertQueue.run('player-1', 2, 'egg_1');

  const read = await readPlayerEggBoard(createD1Adapter(db), 'player-1');
  assert.equal(read.status, 'ready');
  assert.deepEqual(read.reasons, []);
  assert.ok(read.snapshot);
  assert.equal(read.snapshot.grid.length, 30);
  assert.deepEqual(read.snapshot.grid.map((cell) => cell.index), Array.from({ length: 30 }, (_, index) => index));
  assert.equal(read.snapshot.grid[0]?.locked, true);
  assert.equal(read.snapshot.grid[4]?.item, 'egg_2');
  assert.deepEqual(read.snapshot.eggQueue, ['egg_1', 'grapes']);
  assert.equal(read.snapshot.breedingEggs, 3);
  assert.deepEqual(read.snapshot.luckyBreedingEggs, [{
    id: 'lucky-1', parentRarity: 'RARE', parentName: 'Parent Dragon', earnedAt: 1700000000000,
  }]);
  db.close();
});

test('egg board reader fails closed for a missing cell and does not repair source rows', async () => {
  const db = createDb();
  addPlayer(db);
  db.prepare('INSERT INTO player_egg_boards (player_id) VALUES (?)').run('player-1');
  const insertCell = db.prepare(
    'INSERT INTO player_egg_cells (player_id, cell_index, item_type, locked) VALUES (?, ?, NULL, 0)',
  );
  for (let index = 0; index < 30; index += 1) insertCell.run('player-1', index);
  db.prepare('DELETE FROM player_egg_cells WHERE player_id = ? AND cell_index = ?').run('player-1', 12);
  db.prepare('INSERT INTO player_breeding_state (player_id, legacy_breeding_eggs) VALUES (?, 0)').run('player-1');
  const countsBefore = count(db, 'player_egg_cells');

  const read = await readPlayerEggBoard(createD1Adapter(db), 'player-1');
  assert.equal(read.status, 'partial');
  assert.ok(read.reasons.includes('invalid-cell-grid'));
  assert.equal(read.snapshot?.grid.length, 0);
  assert.equal(count(db, 'player_egg_cells'), countsBefore);
  assert.equal(count(db, 'player_egg_boards'), 1);
  db.close();
});

test('egg board reader reports missing initialization and unsupported schema instead of inventing defaults', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  const missing = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(missing.status, 'partial');
  assert.equal(missing.snapshot, null);
  assert.ok(missing.reasons.includes('missing-board'));
  assert.ok(missing.reasons.includes('missing-breeding-state'));

  db.prepare('INSERT INTO player_egg_boards (player_id, schema_version) VALUES (?, 2)').run('player-1');
  db.prepare('INSERT INTO player_breeding_state (player_id, legacy_breeding_eggs) VALUES (?, 0)').run('player-1');
  const unsupported = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(unsupported.status, 'partial');
  assert.ok(unsupported.reasons.includes('unsupported-schema-version'));
  db.close();
});

test('egg board initializer writes the loaded game defaults atomically and reads back 30 ordered cells', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  const loadedDefaults = createInitialGameState();
  const filledDefaults = fillGridFromQueue(loadedDefaults.grid, loadedDefaults.eggQueue);

  const result = await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  assert.equal(result.status, 'ready');
  assert.equal(result.initialization, 'initialized');
  assert.deepEqual(result.reasons, []);
  assert.ok(result.snapshot);
  assert.equal(result.snapshot.updatedAt, 1700000000123);
  assert.deepEqual(result.snapshot.grid, filledDefaults.grid.map(({ index, item, locked }) => ({ index, item, locked })));
  assert.deepEqual(result.snapshot.eggQueue, filledDefaults.eggQueue);
  assert.equal(result.snapshot.breedingEggs, loadedDefaults.breedingEggs);
  assert.deepEqual(result.snapshot.luckyBreedingEggs, loadedDefaults.luckyBreedingEggs);
  assert.equal(result.snapshot.grid.length, 30);
  assert.deepEqual(result.snapshot.grid.map((cell) => cell.index), Array.from({ length: 30 }, (_, index) => index));
  assert.deepEqual(result.snapshot.grid.filter((cell) => !cell.locked).map((cell) => cell.index), createInitialGrid().filter((cell) => !cell.locked).map((cell) => cell.index));
  assert.equal(count(db, 'player_egg_cells'), 30);
  assert.equal(count(db, 'player_egg_queue'), filledDefaults.eggQueue.length);
  assert.equal(count(db, 'player_breeding_state'), 1);
  db.close();
});

test('local SQLite egg-board read round-trips through canonical eggs section and GameState mapping', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  const base = createInitialGameState();
  const initialized = await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  const read = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(initialized.status, 'ready');
  assert.equal(read.status, 'ready');

  const section = eggBoardReadResultToSection(read);
  assert.ok(section);
  assert.equal(isCanonicalPlayerSection('eggs', section), true);
  const restored = mergeGameStateSections(base, { eggs: section });
  const roundTripped = splitGameState(restored).eggs;

  assert.deepEqual(roundTripped, section);
  assert.equal((roundTripped.grid as Array<{ index: number }>).length, 30);
  assert.deepEqual((roundTripped.grid as Array<{ index: number }>).map(({ index }) => index),
    Array.from({ length: 30 }, (_, index) => index));
  assert.deepEqual(roundTripped.eggQueue, ['egg_2', 'egg_1', 'egg_3', 'egg_1', 'grapes']);
  assert.equal(roundTripped.breedingEggs, 0);
  assert.deepEqual(roundTripped.luckyBreedingEggs, []);
  assert.deepEqual((roundTripped.grid as Array<{ index: number; item: string | null }>)
    .filter(({ item }) => item !== null).map(({ index, item }) => [index, item]), [
    [6, 'egg_1'], [7, 'egg_1'], [8, 'egg_2'], [11, 'egg_2'], [12, 'egg_3'],
    [13, 'grapes'], [16, 'chalice'], [17, 'egg_1'], [18, 'chest'],
  ]);
  db.close();
});

test('egg board initializer is idempotent and does not overwrite an existing complete board', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  const first = await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  assert.equal(first.initialization, 'initialized');
  db.prepare('UPDATE player_egg_cells SET item_type = ? WHERE player_id = ? AND cell_index = ?')
    .run('egg_4', 'player-1', 6);

  const second = await initializePlayerEggBoard(d1, 'player-1', 1700000000999);
  assert.equal(second.status, 'ready');
  assert.equal(second.initialization, 'already-initialized');
  assert.equal(second.snapshot?.updatedAt, 1700000000123);
  assert.equal(second.snapshot?.grid[6]?.item, 'egg_4');
  assert.equal(count(db, 'player_egg_cells'), 30);
  assert.equal(count(db, 'player_egg_queue'), 5);
  db.close();
});

test('egg board initializer refuses a partial footprint without adding or repairing rows', async () => {
  const db = createDb();
  addPlayer(db);
  db.prepare('INSERT INTO player_egg_boards (player_id) VALUES (?)').run('player-1');
  db.prepare('INSERT INTO player_egg_cells (player_id, cell_index, item_type, locked) VALUES (?, 0, NULL, 0)')
    .run('player-1');
  const before = {
    boards: count(db, 'player_egg_boards'),
    cells: count(db, 'player_egg_cells'),
    queue: count(db, 'player_egg_queue'),
    breeding: count(db, 'player_breeding_state'),
  };

  const result = await initializePlayerEggBoard(createD1Adapter(db), 'player-1', 1700000000123);
  assert.equal(result.status, 'partial');
  assert.equal(result.initialization, 'refused-partial');
  assert.ok(result.reasons.includes('invalid-cell-grid'));
  assert.deepEqual({
    boards: count(db, 'player_egg_boards'),
    cells: count(db, 'player_egg_cells'),
    queue: count(db, 'player_egg_queue'),
    breeding: count(db, 'player_breeding_state'),
  }, before);
  db.close();
});

test('egg board initializer refuses pre-existing breeding state without creating a board', async () => {
  const db = createDb();
  addPlayer(db);
  db.prepare('INSERT INTO player_breeding_state (player_id, legacy_breeding_eggs) VALUES (?, ?)')
    .run('player-1', 4);
  const result = await initializePlayerEggBoard(createD1Adapter(db), 'player-1', 1700000000123);
  assert.equal(result.status, 'partial');
  assert.equal(result.initialization, 'refused-partial');
  assert.equal(result.snapshot, null);
  assert.equal(count(db, 'player_breeding_state'), 1);
  assert.equal(count(db, 'player_egg_boards'), 0);
  assert.equal(count(db, 'player_egg_cells'), 0);
  db.close();
});

test('egg board initializer rolls back every local write when a batch statement fails', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  const failingD1: D1Database = {
    ...d1,
    async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      db.exec('BEGIN');
      try {
        const results: D1Result<T>[] = [];
        for (const [index, statement] of statements.entries()) {
          if (index === 8) throw new Error('injected local batch failure');
          results.push(await statement.run<T>());
        }
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };

  await assert.rejects(initializePlayerEggBoard(failingD1, 'player-1', 1700000000123), /injected local batch failure/);
  assert.equal(count(db, 'player_egg_boards'), 0);
  assert.equal(count(db, 'player_egg_cells'), 0);
  assert.equal(count(db, 'player_egg_queue'), 0);
  assert.equal(count(db, 'player_breeding_state'), 0);
  assert.equal(count(db, 'player_lucky_breeding_eggs'), 0);
  db.close();
});

test('egg place-one consumes FIFO, reads back canonical state, and replays without a second write', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare('UPDATE player_egg_cells SET item_type = NULL WHERE player_id = ? AND cell_index = ?')
    .run('player-1', 6);

  const input = {
    playerId: 'player-1', operationId: 'egg-place-one-operation-01',
    expectedBoardVersion: 1, targetIndex: 6, now: 1700000000456,
  };
  assert.deepEqual(await placePlayerEggItem(d1, input), {
    kind: 'placed', receipt: { boardVersion: 2, item: 'egg_2', targetIndex: 6 },
  });
  const after = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(after.status, 'ready');
  assert.equal(after.snapshot?.boardVersion, 2);
  assert.equal(after.snapshot?.grid[6]?.item, 'egg_2');
  assert.deepEqual(after.snapshot?.eggQueue, ['egg_1', 'egg_3', 'egg_1', 'grapes']);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1')?.state_version, 1);
  assert.deepEqual(await placePlayerEggItem(d1, input), {
    kind: 'replayed', receipt: { boardVersion: 2, item: 'egg_2', targetIndex: 6 },
  });
  assert.deepEqual(await placePlayerEggItem(d1, { ...input, targetIndex: 7 }), { kind: 'operation_id_reused' });
  assert.equal((await readPlayerEggBoard(d1, 'player-1')).snapshot?.boardVersion, 2);
  assert.equal(count(db, 'operation_receipts'), 1);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1')?.state_version, 1);
  db.close();
});

test('egg place-one chooses the lowest empty unlocked cell and refuses an invalid explicit target', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare('UPDATE player_egg_cells SET item_type = NULL WHERE player_id = ? AND cell_index IN (?, ?)')
    .run('player-1', 6, 7);

  assert.deepEqual(await placePlayerEggItem(d1, {
    playerId: 'player-1', operationId: 'egg-place-one-default-001', expectedBoardVersion: 1,
  }), { kind: 'placed', receipt: { boardVersion: 2, item: 'egg_2', targetIndex: 6 } });
  assert.deepEqual(await placePlayerEggItem(d1, {
    playerId: 'player-1', operationId: 'egg-place-one-invalid-001', expectedBoardVersion: 2, targetIndex: 8,
  }), { kind: 'invalid_target' });
  const after = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(after.snapshot?.grid[7]?.item, null);
  assert.deepEqual(after.snapshot?.eggQueue, ['egg_1', 'egg_3', 'egg_1', 'grapes']);
  assert.equal(count(db, 'operation_receipts'), 1);
  db.close();
});

test('egg place-one permits one same-version writer and rolls back if queue consumption is ignored', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare('UPDATE player_egg_cells SET item_type = NULL WHERE player_id = ? AND cell_index IN (?, ?)')
    .run('player-1', 6, 7);

  const [left, right] = await Promise.all([
    placePlayerEggItem(d1, { playerId: 'player-1', operationId: 'egg-place-race-left-001', expectedBoardVersion: 1, targetIndex: 6 }),
    placePlayerEggItem(d1, { playerId: 'player-1', operationId: 'egg-place-race-right-01', expectedBoardVersion: 1, targetIndex: 7 }),
  ]);
  assert.deepEqual([left.kind, right.kind].sort(), ['conflict', 'placed']);
  assert.equal((await readPlayerEggBoard(d1, 'player-1')).snapshot?.boardVersion, 2);
  assert.equal(count(db, 'operation_receipts'), 1);

  const rollbackDb = createDb();
  addPlayer(rollbackDb);
  const rollbackD1 = createD1Adapter(rollbackDb);
  await initializePlayerEggBoard(rollbackD1, 'player-1', 1700000000123);
  rollbackDb.prepare('UPDATE player_egg_cells SET item_type = NULL WHERE player_id = ? AND cell_index = ?')
    .run('player-1', 6);
  rollbackDb.exec(`CREATE TRIGGER test_ignore_egg_queue_delete BEFORE DELETE ON player_egg_queue
    BEGIN SELECT RAISE(IGNORE); END`);
  await assert.rejects(placePlayerEggItem(rollbackD1, {
    playerId: 'player-1', operationId: 'egg-place-rollback-001', expectedBoardVersion: 1, targetIndex: 6,
  }));
  const afterFailure = await readPlayerEggBoard(rollbackD1, 'player-1');
  assert.equal(afterFailure.snapshot?.boardVersion, 1);
  assert.equal(afterFailure.snapshot?.grid[6]?.item, null);
  assert.deepEqual(afterFailure.snapshot?.eggQueue, ['egg_2', 'egg_1', 'egg_3', 'egg_1', 'grapes']);
  assert.equal(count(rollbackDb, 'operation_receipts'), 0);
  assert.equal(rollbackDb.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1')?.state_version ?? 0, 0);
  db.close();
  rollbackDb.close();
});

test('egg-board move intent is idempotent, rejects reused IDs and invalid game moves without extra writes', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);

  const input = {
    playerId: 'player-1',
    operationId: 'egg-move-operation-0001',
    expectedBoardVersion: 1,
    fromIndex: 6,
    toIndex: 13,
    now: 1700000000456,
  };
  const first = await movePlayerEggCell(d1, input);
  assert.deepEqual(first, {
    kind: 'moved', receipt: { boardVersion: 2, fromIndex: 6, toIndex: 13 },
  });
  const afterMove = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(afterMove.snapshot?.boardVersion, 2);
  assert.equal(afterMove.snapshot?.grid[6]?.item, 'grapes');
  assert.equal(afterMove.snapshot?.grid[13]?.item, 'egg_1');
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1')?.state_version, 1);
  const receiptRow = db.prepare('SELECT result_json FROM operation_receipts WHERE operation_id = ?')
    .get(input.operationId) as { result_json: string };
  const receiptEnvelope = JSON.parse(receiptRow.result_json) as Record<string, unknown>;
  assert.equal(receiptEnvelope.coordinator, 'player.mutation.coordinator.v1');
  assert.deepEqual(receiptEnvelope.domainVersionsBefore, { eggBoard: 1 });
  assert.deepEqual(receiptEnvelope.domainVersionsAfter, { eggBoard: 2 });
  assert.deepEqual(receiptEnvelope.result, { boardVersion: 2, fromIndex: 6, toIndex: 13 });

  assert.deepEqual(await movePlayerEggCell(d1, input), {
    kind: 'replayed', receipt: { boardVersion: 2, fromIndex: 6, toIndex: 13 },
  });
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1')?.state_version, 1);
  assert.deepEqual(await movePlayerEggCell(d1, { ...input, toIndex: 8 }), { kind: 'operation_id_reused' });
  assert.deepEqual(await movePlayerEggCell(d1, {
    ...input, operationId: 'egg-move-operation-0002', fromIndex: 7, toIndex: 18,
  }), { kind: 'conflict', boardVersion: 2 });
  assert.deepEqual(await movePlayerEggCell(d1, {
    ...input, operationId: 'egg-move-operation-0003', expectedBoardVersion: 2, fromIndex: 7, toIndex: 13,
  }), { kind: 'invalid_move', reason: 'merge_requires_separate_intent' });
  assert.deepEqual(await movePlayerEggCell(d1, {
    ...input, operationId: 'egg-move-operation-0004', expectedBoardVersion: 2, fromIndex: 7, toIndex: 0,
  }), { kind: 'invalid_move', reason: 'target_locked' });
  assert.deepEqual(await movePlayerEggCell(d1, {
    ...input, operationId: 'egg-move-operation-0005', expectedBoardVersion: 2, fromIndex: 0, toIndex: 8,
  }), { kind: 'invalid_move', reason: 'source_empty_or_locked' });
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1')?.state_version, 1);
  assert.equal(count(db, 'operation_receipts'), 1);
  assert.equal((await readPlayerEggBoard(d1, 'player-1')).snapshot?.boardVersion, 2);
  db.close();
});

test('egg.move_or_merge writes board and canonical merge progress without requiring a charge', async () => {
  const db = createDb();
  addPlayer(db);
  addMergeProgress(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare('UPDATE player_egg_cells SET item_type = ? WHERE player_id = ? AND cell_index = ?')
    .run('egg_1', 'player-1', 13);

  const input = {
    playerId: 'player-1', operationId: 'egg-manual-merge-next-0001',
    expectedBoardVersion: 1, expectedMergeProgressVersion: 1, fromIndex: 6, toIndex: 13,
  };
  const result = await moveOrMergePlayerEggCell(d1, input);
  assert.deepEqual(result, {
    kind: 'merged', receipt: { boardVersion: 2, mergeProgressVersion: 2, fromIndex: 6, toIndex: 13, resultItem: 'egg_2' },
  });
  const after = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(after.snapshot?.boardVersion, 2);
  assert.equal(after.snapshot?.grid[6]?.item, null);
  assert.equal(after.snapshot?.grid[13]?.item, 'egg_2');
  assert.deepEqual({ ...db.prepare(`SELECT progress_version, total_merges, total_eggs_hatched, hearts
    FROM player_merge_progress WHERE player_id = ?`).get('player-1') as object },
  { progress_version: 2, total_merges: 1, total_eggs_hatched: 1, hearts: 12 });
  assert.equal(count(db, 'operation_receipts'), 1);
  const mergeReceiptRow = db.prepare('SELECT result_json FROM operation_receipts WHERE operation_id = ?')
    .get(input.operationId) as { result_json: string };
  const mergeReceiptEnvelope = JSON.parse(mergeReceiptRow.result_json) as Record<string, unknown>;
  assert.deepEqual(mergeReceiptEnvelope.domainVersionsBefore, { eggBoard: 1, mergeProgress: 1 });
  assert.deepEqual(mergeReceiptEnvelope.domainVersionsAfter, { eggBoard: 2, mergeProgress: 2 });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory WHERE player_id = ?').get('player-1')?.count, 0);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1')?.state_version, 1);
  assert.deepEqual(await moveOrMergePlayerEggCell(d1, input), { kind: 'replayed', receipt: result.receipt });
  assert.deepEqual(await moveOrMergePlayerEggCell(d1, { ...input, toIndex: 8 }), { kind: 'operation_id_reused' });
  assert.equal(count(db, 'operation_receipts'), 1);
  db.close();
});

test('egg.move_or_merge leaves wallet, feed/pass progress, Fortune ownership, and JSON projections untouched', async () => {
  const db = createDb();
  addPlayer(db);
  addMergeProgress(db);
  db.prepare(`INSERT INTO player_wallets
    (player_id, corn_units, stars_units, amf_cents, alliance_coin_units, medal_units)
    VALUES (?, ?, ?, ?, ?, ?)`).run('player-1', 450, 7, 125, 3, 9);
  db.prepare(`INSERT INTO player_feed_progress
    (player_id, progress_version, total_feeds, hearts, battle_pass_xp)
    VALUES (?, ?, ?, ?, ?)`).run('player-1', 4, 12, 188, 31);
  db.prepare(`INSERT INTO player_battle_pass_progress
    (player_id, season_id, progress_version, xp, catalog_version)
    VALUES (?, ?, ?, ?, ?)`).run('player-1', 'test-season', 2, 640, 1);
  db.prepare('INSERT INTO player_god_card_state (player_id, card_version, updated_at) VALUES (?, ?, ?)')
    .run('player-1', 3, 1700000000000);
  db.prepare(`INSERT INTO player_god_cards (player_id, god_key, owned, active, updated_at)
    VALUES (?, ?, ?, ?, ?)`).run('player-1', 'fortune', 1, 1, 1700000000000);
  for (const [sectionKey, data] of [
    ['stats', { autoMergeBoosters: 4, totalMerges: 15, hearts: 222 }],
    ['competition', { battlePass: { xp: 640 } }],
    ['alliance', { pack: { coopProgress: { coop_eggs: 145 } } }],
  ] as const) {
    db.prepare(`INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
      VALUES (?, ?, ?, ?)`).run('player-1', sectionKey, 7, JSON.stringify(data));
  }

  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare('UPDATE player_egg_cells SET item_type = ? WHERE player_id = ? AND cell_index IN (?, ?)')
    .run('egg_1', 'player-1', 6, 13);
  const snapshotOutOfScopeOwners = () => ({
    wallet: db.prepare(`SELECT corn_units, stars_units, amf_cents, alliance_coin_units, medal_units, wallet_version
      FROM player_wallets WHERE player_id = ?`).get('player-1'),
    walletLedgerCount: db.prepare('SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ?').get('player-1'),
    feedProgress: db.prepare(`SELECT progress_version, total_feeds, hearts, battle_pass_xp
      FROM player_feed_progress WHERE player_id = ?`).get('player-1'),
    battlePass: db.prepare(`SELECT season_id, progress_version, xp, catalog_version
      FROM player_battle_pass_progress WHERE player_id = ?`).get('player-1'),
    godCardState: db.prepare('SELECT card_version, updated_at FROM player_god_card_state WHERE player_id = ?')
      .get('player-1'),
    godCards: db.prepare('SELECT god_key, owned, active, updated_at FROM player_god_cards WHERE player_id = ?')
      .all('player-1'),
    projections: db.prepare(`SELECT section_key, state_version, data_json FROM player_state_sections
      WHERE player_id = ? ORDER BY section_key`).all('player-1'),
  });
  const before = snapshotOutOfScopeOwners();

  const result = await moveOrMergePlayerEggCell(d1, {
    playerId: 'player-1', operationId: 'egg-merge-owner-boundary-01',
    expectedBoardVersion: 1, expectedMergeProgressVersion: 1, fromIndex: 6, toIndex: 13,
  });

  assert.equal(result.kind, 'merged');
  if (result.kind === 'merged') assert.equal(result.receipt.resultItem, 'egg_2');
  assert.deepEqual(snapshotOutOfScopeOwners(), before);
  db.close();
});

test('egg.move_or_merge permits one same-version writer and reports stale board/progress CAS', async () => {
  const db = createDb();
  addPlayer(db);
  addMergeProgress(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare('UPDATE player_egg_cells SET item_type = ? WHERE player_id = ? AND cell_index = ?')
    .run('egg_1', 'player-1', 13);

  const [left, right] = await Promise.all([
    moveOrMergePlayerEggCell(d1, { playerId: 'player-1', operationId: 'egg-merge-race-left-001', expectedBoardVersion: 1, expectedMergeProgressVersion: 1, fromIndex: 6, toIndex: 13 }),
    moveOrMergePlayerEggCell(d1, { playerId: 'player-1', operationId: 'egg-merge-race-right-01', expectedBoardVersion: 1, expectedMergeProgressVersion: 1, fromIndex: 7, toIndex: 18 }),
  ]);
  assert.deepEqual([left.kind, right.kind].sort(), ['conflict', 'merged']);
  assert.equal(count(db, 'operation_receipts'), 1);
  assert.equal((await readPlayerEggBoard(d1, 'player-1')).snapshot?.boardVersion, 2);
  assert.equal(db.prepare('SELECT total_merges FROM player_merge_progress WHERE player_id = ?').get('player-1')?.total_merges, 1);

  const stale = await moveOrMergePlayerEggCell(d1, {
    playerId: 'player-1', operationId: 'egg-merge-stale-cas-001', expectedBoardVersion: 1,
    expectedMergeProgressVersion: 1, fromIndex: 7, toIndex: 18,
  });
  assert.deepEqual(stale, { kind: 'conflict', boardVersion: 2, mergeProgressVersion: 2 });
  assert.equal(count(db, 'operation_receipts'), 1);
  db.close();
});

test('egg.move_or_merge rolls back board, cells, progress, watermark and receipt on injected batch failure', async () => {
  const db = createDb();
  addPlayer(db);
  addMergeProgress(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare('UPDATE player_egg_cells SET item_type = ? WHERE player_id = ? AND cell_index = ?')
    .run('egg_1', 'player-1', 13);
  const failingD1: D1Database = {
    ...d1,
    async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      db.exec('BEGIN');
      try {
        const results: D1Result<T>[] = [];
        for (const [index, statement] of statements.entries()) {
          if (index === 10) throw new Error('injected merge failure after progress CAS');
          results.push(await statement.run<T>());
        }
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  await assert.rejects(moveOrMergePlayerEggCell(failingD1, {
    playerId: 'player-1', operationId: 'egg-merge-rollback-001', expectedBoardVersion: 1,
    expectedMergeProgressVersion: 1, fromIndex: 6, toIndex: 13,
  }), /injected merge failure after progress CAS/);
  const after = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(after.snapshot?.boardVersion, 1);
  assert.equal(after.snapshot?.grid[6]?.item, 'egg_1');
  assert.equal(after.snapshot?.grid[13]?.item, 'egg_1');
  assert.deepEqual({ ...db.prepare(`SELECT progress_version, total_merges, total_eggs_hatched, hearts
    FROM player_merge_progress WHERE player_id = ?`).get('player-1') as object },
  { progress_version: 1, total_merges: 0, total_eggs_hatched: 0, hearts: 0 });
  assert.equal(count(db, 'operation_receipts'), 0);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1'), undefined);
  db.close();
});

test('egg-board move intent refuses matching items without a next tier and performs no write', async () => {
  const db = createDb();
  addPlayer(db);
  addMergeProgress(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare('UPDATE player_egg_cells SET item_type = ? WHERE player_id = ? AND cell_index IN (?, ?)')
    .run('egg_love', 'player-1', 6, 13);

  const result = await moveOrMergePlayerEggCell(d1, {
    playerId: 'player-1', operationId: 'egg-manual-merge-max-0001',
    expectedBoardVersion: 1, expectedMergeProgressVersion: 1, fromIndex: 6, toIndex: 13,
  });

  assert.deepEqual(result, { kind: 'invalid_move', reason: 'no_next_tier' });
  const after = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(after.snapshot?.boardVersion, 1);
  assert.equal(after.snapshot?.grid[6]?.item, 'egg_love');
  assert.equal(after.snapshot?.grid[13]?.item, 'egg_love');
  assert.equal(count(db, 'operation_receipts'), 0);
  assert.equal(db.prepare('SELECT progress_version FROM player_merge_progress WHERE player_id = ?')
    .get('player-1')?.progress_version, 1);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1'), undefined);
  db.close();
});

test('egg-board move intent allows exactly one same-version concurrent writer', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);

  const [left, right] = await Promise.all([
    movePlayerEggCell(d1, {
      playerId: 'player-1', operationId: 'egg-move-concurrent-left',
      expectedBoardVersion: 1, fromIndex: 6, toIndex: 13,
    }),
    movePlayerEggCell(d1, {
      playerId: 'player-1', operationId: 'egg-move-concurrent-right',
      expectedBoardVersion: 1, fromIndex: 7, toIndex: 18,
    }),
  ]);

  assert.deepEqual([left.kind, right.kind].sort(), ['conflict', 'moved']);
  assert.equal(count(db, 'operation_receipts'), 1);
  assert.equal((await readPlayerEggBoard(d1, 'player-1')).snapshot?.boardVersion, 2);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1')?.state_version, 1);
  db.close();
});

test('egg-board move intent replays a matching operation ID submitted concurrently', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  const input = {
    playerId: 'player-1', operationId: 'egg-move-replay-race-0001',
    expectedBoardVersion: 1, fromIndex: 6, toIndex: 13,
  };

  const results = await Promise.all([
    movePlayerEggCell(d1, input),
    movePlayerEggCell(d1, input),
  ]);
  assert.deepEqual(results.map((result) => result.kind).sort(), ['moved', 'replayed']);
  assert.equal(count(db, 'operation_receipts'), 1);
  assert.equal((await readPlayerEggBoard(d1, 'player-1')).snapshot?.boardVersion, 2);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1')?.state_version, 1);
  db.close();
});

test('egg-board move intent batch failure rolls back board version, both cells, and receipt', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  const failingD1: D1Database = {
    ...d1,
    async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      db.exec('BEGIN');
      try {
        const results: D1Result<T>[] = [];
        for (const [index, statement] of statements.entries()) {
          if (index === 6) throw new Error('injected egg move failure after board CAS');
          results.push(await statement.run<T>());
        }
        db.exec('COMMIT');
        return results;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };

  await assert.rejects(movePlayerEggCell(failingD1, {
    playerId: 'player-1', operationId: 'egg-move-rollback-0001',
    expectedBoardVersion: 1, fromIndex: 6, toIndex: 13,
  }), /injected egg move failure after board CAS/);
  const afterFailure = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(afterFailure.snapshot?.boardVersion, 1);
  assert.equal(afterFailure.snapshot?.grid[6]?.item, 'egg_1');
  assert.equal(afterFailure.snapshot?.grid[13]?.item, 'grapes');
  assert.equal(count(db, 'operation_receipts'), 0);
  db.close();
});

test('egg-board ignored cell update aborts the entire batch including board and player versions', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.exec(`CREATE TRIGGER test_ignore_egg_cell_update BEFORE UPDATE ON player_egg_cells
    WHEN OLD.cell_index = 13 BEGIN SELECT RAISE(IGNORE); END`);

  await assert.rejects(movePlayerEggCell(d1, {
    playerId: 'player-1', operationId: 'egg-move-ignore-cells-0001',
    expectedBoardVersion: 1, fromIndex: 6, toIndex: 13,
  }));

  const after = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(after.snapshot?.boardVersion, 1);
  assert.equal(after.snapshot?.grid[6]?.item, 'egg_1');
  assert.equal(after.snapshot?.grid[13]?.item, 'grapes');
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1'), undefined);
  assert.equal(count(db, 'operation_receipts'), 0);
  db.close();
});


test('egg place-all fills available unlocked cells in ascending order from the FIFO queue and replays once', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare('UPDATE player_egg_cells SET item_type = NULL WHERE player_id = ? AND locked = 0')
    .run('player-1');

  const before = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(before.status, 'ready');
  const availableIndices = before.snapshot!.grid.filter((cell) => !cell.locked && cell.item === null)
    .map((cell) => cell.index);
  const queue = before.snapshot!.eggQueue;
  const expectedCount = Math.min(availableIndices.length, queue.length);
  const input = {
    playerId: 'player-1', operationId: 'egg-place-all-operation-01',
    expectedBoardVersion: 1, now: 1700000000456,
  };

  const expectedPlacements = Array.from({ length: expectedCount }, (_, index) => ({
    item: queue[index]!, targetIndex: availableIndices[index]!,
  }));
  assert.deepEqual(await placeAllPlayerEggItems(d1, input), {
    kind: 'placed', receipt: { boardVersion: 2, placements: expectedPlacements },
  });
  const after = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(after.status, 'ready');
  assert.equal(after.snapshot?.boardVersion, 2);
  for (const placement of expectedPlacements) {
    assert.equal(after.snapshot?.grid[placement.targetIndex]?.item, placement.item);
  }
  assert.deepEqual(after.snapshot?.eggQueue, queue.slice(expectedCount));
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1')?.state_version, 1);

  assert.deepEqual(await placeAllPlayerEggItems(d1, input), {
    kind: 'replayed', receipt: { boardVersion: 2, placements: expectedPlacements },
  });
  assert.deepEqual(await placeAllPlayerEggItems(d1, { ...input, expectedBoardVersion: 0 }), {
    kind: 'operation_id_reused',
  });
  assert.equal((await readPlayerEggBoard(d1, 'player-1')).snapshot?.boardVersion, 2);
  assert.equal(count(db, 'operation_receipts'), 1);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1')?.state_version, 1);
  db.close();
});

test('egg place-all returns no-op results without writes when the queue is empty or no cell is available', async () => {
  const emptyQueueDb = createDb();
  addPlayer(emptyQueueDb);
  const emptyQueueD1 = createD1Adapter(emptyQueueDb);
  await initializePlayerEggBoard(emptyQueueD1, 'player-1', 1700000000123);
  emptyQueueDb.prepare('UPDATE player_egg_cells SET item_type = NULL WHERE player_id = ? AND locked = 0')
    .run('player-1');
  emptyQueueDb.prepare('DELETE FROM player_egg_queue WHERE player_id = ?').run('player-1');

  assert.deepEqual(await placeAllPlayerEggItems(emptyQueueD1, {
    playerId: 'player-1', operationId: 'egg-place-all-empty-queue-01', expectedBoardVersion: 1,
  }), { kind: 'no_items' });
  assert.equal((await readPlayerEggBoard(emptyQueueD1, 'player-1')).snapshot?.boardVersion, 1);
  assert.equal(count(emptyQueueDb, 'operation_receipts'), 0);
  assert.equal(emptyQueueDb.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1'), undefined);

  const noSpaceDb = createDb();
  addPlayer(noSpaceDb);
  const noSpaceD1 = createD1Adapter(noSpaceDb);
  await initializePlayerEggBoard(noSpaceD1, 'player-1', 1700000000123);
  noSpaceDb.prepare('UPDATE player_egg_cells SET item_type = ? WHERE player_id = ? AND locked = 0')
    .run('egg_1', 'player-1');

  assert.deepEqual(await placeAllPlayerEggItems(noSpaceD1, {
    playerId: 'player-1', operationId: 'egg-place-all-no-space-001', expectedBoardVersion: 1,
  }), { kind: 'no_space' });
  assert.equal((await readPlayerEggBoard(noSpaceD1, 'player-1')).snapshot?.boardVersion, 1);
  assert.equal(count(noSpaceDb, 'operation_receipts'), 0);
  assert.equal(noSpaceDb.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1'), undefined);
  emptyQueueDb.close();
  noSpaceDb.close();
});

test('egg place-all permits one same-version writer and conflicts the competing operation', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare('UPDATE player_egg_cells SET item_type = NULL WHERE player_id = ? AND locked = 0')
    .run('player-1');

  const [left, right] = await Promise.all([
    placeAllPlayerEggItems(d1, {
      playerId: 'player-1', operationId: 'egg-place-all-race-left-01', expectedBoardVersion: 1,
    }),
    placeAllPlayerEggItems(d1, {
      playerId: 'player-1', operationId: 'egg-place-all-race-right-1', expectedBoardVersion: 1,
    }),
  ]);
  assert.deepEqual([left.kind, right.kind].sort(), ['conflict', 'placed']);
  assert.equal((await readPlayerEggBoard(d1, 'player-1')).snapshot?.boardVersion, 2);
  assert.equal(count(db, 'operation_receipts'), 1);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1')?.state_version, 1);
  db.close();
});

test('egg place-all rolls back board, cells, queue, receipt, and watermark when FIFO deletion fails', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare('UPDATE player_egg_cells SET item_type = NULL WHERE player_id = ? AND locked = 0')
    .run('player-1');
  const before = await readPlayerEggBoard(d1, 'player-1');
  const queueBefore = before.snapshot?.eggQueue;
  const cellsBefore = before.snapshot?.grid.map(({ index, item }) => [index, item]);
  db.exec(`CREATE TRIGGER test_ignore_egg_place_all_queue_delete BEFORE DELETE ON player_egg_queue
    BEGIN SELECT RAISE(IGNORE); END`);

  await assert.rejects(placeAllPlayerEggItems(d1, {
    playerId: 'player-1', operationId: 'egg-place-all-rollback-01', expectedBoardVersion: 1,
  }));
  const after = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(after.snapshot?.boardVersion, 1);
  assert.deepEqual(after.snapshot?.eggQueue, queueBefore);
  assert.deepEqual(after.snapshot?.grid.map(({ index, item }) => [index, item]), cellsBefore);
  assert.equal(count(db, 'operation_receipts'), 0);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1'), undefined);
  db.close();
});

function seedAutoMergePlayer(
  db: DatabaseSync,
  items: Array<{ index: number; item: string }>,
  boosterCount = 1,
): void {
  const state = createInitialGameState();
  const sections = splitGameState(state);
  (sections.stats.stats as Record<string, unknown>).autoMergeBoosters = boosterCount;
  (sections.stats.stats as Record<string, unknown>).totalMerges = 4;
  (sections.competition.battlePass as Record<string, unknown>).xp = 10;
  const coopProgress = (sections.alliance.pack as Record<string, unknown>).coopProgress as Record<string, unknown>;
  coopProgress.coop_eggs = 145;

  db.prepare('INSERT INTO player_wallets (player_id, corn_units) VALUES (?, 0)').run('player-1');
  for (const [section, data] of Object.entries({
    profile: sections.profile,
    stats: sections.stats,
    competition: sections.competition,
    alliance: sections.alliance,
  })) {
    db.prepare(`INSERT INTO player_state_sections (player_id, section_key, state_version, schema_version, data_json)
      VALUES (?, ?, 1, 1, ?)`).run('player-1', section, JSON.stringify(data));
  }
  db.prepare('UPDATE player_egg_cells SET locked = 1, item_type = NULL WHERE player_id = ?').run('player-1');
  const setCell = db.prepare(
    'UPDATE player_egg_cells SET locked = 0, item_type = ? WHERE player_id = ? AND cell_index = ?',
  );
  for (const { index, item } of items) setCell.run(item, 'player-1', index);
}

function readSectionData(db: DatabaseSync, section: string): Record<string, any> {
  const row = db.prepare('SELECT data_json FROM player_state_sections WHERE player_id = ? AND section_key = ?')
    .get('player-1', section) as { data_json: string };
  return JSON.parse(row.data_json) as Record<string, any>;
}

test('egg auto-merge pairs cells by first-seen item order, ascending indices, and a six-pair batch cap', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  seedAutoMergePlayer(db, [
    { index: 0, item: 'egg_1' }, { index: 1, item: 'grapes' },
    { index: 2, item: 'egg_1' }, { index: 3, item: 'grapes' },
    { index: 4, item: 'egg_1' }, { index: 5, item: 'grapes' },
    { index: 6, item: 'egg_1' }, { index: 7, item: 'grapes' },
    { index: 8, item: 'egg_1' }, { index: 9, item: 'grapes' },
    { index: 10, item: 'egg_1' }, { index: 11, item: 'grapes' },
    { index: 13, item: 'grapes' }, { index: 15, item: 'grapes' },
    { index: 17, item: 'egg_love' }, { index: 19, item: 'chest' },
  ]);
  const input = {
    playerId: 'player-1', operationId: 'egg-auto-merge-order-01', expectedBoardVersion: 1,
    expectedWalletVersion: 1, expectedSections: { profile: 1, stats: 1, competition: 1, alliance: 1 },
  };

  const result = await autoMergePlayerEggItems(d1, input);
  assert.equal(result.kind, 'merged');
  if (result.kind !== 'merged') throw new Error('expected merged result');
  assert.deepEqual(result.receipt.merges, [
    { item: 'egg_2', fromIndex: 0, toIndex: 2 },
    { item: 'egg_2', fromIndex: 4, toIndex: 6 },
    { item: 'egg_2', fromIndex: 8, toIndex: 10 },
    { item: 'chalice', fromIndex: 1, toIndex: 3 },
    { item: 'chalice', fromIndex: 5, toIndex: 7 },
    { item: 'chalice', fromIndex: 9, toIndex: 11 },
  ]);
  const after = await readPlayerEggBoard(d1, 'player-1');
  assert.equal(after.snapshot?.boardVersion, 2);
  assert.equal(after.snapshot?.grid[0]?.item, null);
  assert.equal(after.snapshot?.grid[2]?.item, 'egg_2');
  assert.equal(after.snapshot?.grid[12]?.locked, true);
  assert.equal(after.snapshot?.grid[13]?.item, 'grapes');
  assert.equal(after.snapshot?.grid[17]?.item, 'egg_love');
  assert.equal(after.snapshot?.grid[19]?.item, 'chest');
  assert.equal((db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get('player-1') as { corn_units: number }).corn_units, 285);
  assert.equal((db.prepare('SELECT amount_units FROM wallet_ledger WHERE player_id = ?').get('player-1') as { amount_units: number }).amount_units, 285);
  assert.equal(readSectionData(db, 'stats').stats.autoMergeBoosters, 0);
  assert.equal(readSectionData(db, 'stats').stats.totalMerges, 10);
  assert.equal(readSectionData(db, 'competition').battlePass.xp, 58);
  assert.equal(readSectionData(db, 'alliance').pack.coopProgress.coop_eggs, 151);
  db.close();
});

test('egg auto-merge performs no writes without a pair or booster', async () => {
  for (const scenario of [
    { id: 'egg-auto-merge-no-pair-01', items: [{ index: 0, item: 'egg_1' }], boosters: 1 },
    { id: 'egg-auto-merge-no-booster-01', items: [{ index: 0, item: 'egg_1' }, { index: 1, item: 'egg_1' }], boosters: 0 },
  ]) {
    const db = createDb();
    addPlayer(db);
    const d1 = createD1Adapter(db);
    await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
    seedAutoMergePlayer(db, scenario.items, scenario.boosters);
    assert.deepEqual(await autoMergePlayerEggItems(d1, {
      playerId: 'player-1', operationId: scenario.id, expectedBoardVersion: 1,
      expectedWalletVersion: 1, expectedSections: { profile: 1, stats: 1, competition: 1, alliance: 1 },
    }), { kind: scenario.boosters ? 'no_pairs' : 'no_booster' });
    assert.equal((await readPlayerEggBoard(d1, 'player-1')).snapshot?.boardVersion, 1);
    assert.equal((db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?').get('player-1') as { wallet_version: number }).wallet_version, 1);
    assert.equal((db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get('player-1') as { corn_units: number }).corn_units, 0);
    assert.equal(count(db, 'wallet_ledger'), 0);
    assert.equal(count(db, 'operation_receipts'), 0);
    assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1'), undefined);
    db.close();
  }
});

test('egg auto-merge applies server soft-cap damping to summed CORN and records only the damped reward', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  seedAutoMergePlayer(db, [{ index: 0, item: 'egg_1' }, { index: 1, item: 'egg_1' }]);
  db.prepare('UPDATE player_wallets SET corn_units = 5000 WHERE player_id = ?').run('player-1');
  const result = await autoMergePlayerEggItems(d1, {
    playerId: 'player-1', operationId: 'egg-auto-merge-soft-cap-01', expectedBoardVersion: 1,
    expectedWalletVersion: 1, expectedSections: { profile: 1, stats: 1, competition: 1, alliance: 1 },
  });
  assert.equal(result.kind, 'merged');
  if (result.kind !== 'merged') throw new Error('expected merged result');
  assert.equal(result.receipt.cornDelta, 16);
  assert.equal((db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get('player-1') as { corn_units: number }).corn_units, 5016);
  assert.equal((db.prepare('SELECT amount_units FROM wallet_ledger WHERE player_id = ?').get('player-1') as { amount_units: number }).amount_units, 16);
  assert.equal(readSectionData(db, 'stats').treasury.energyEarnedToday, 16);
  assert.equal(readSectionData(db, 'stats').stats.totalEggsHatched, 0);
  assert.equal(readSectionData(db, 'stats').stats.hearts, 300);
  db.close();
});

test('egg auto-merge replays once and rejects a reused operation id with changed payload', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  seedAutoMergePlayer(db, [{ index: 0, item: 'egg_1' }, { index: 1, item: 'egg_1' }]);
  const input = {
    playerId: 'player-1', operationId: 'egg-auto-merge-replay-01', expectedBoardVersion: 1,
    expectedWalletVersion: 1, expectedSections: { profile: 1, stats: 1, competition: 1, alliance: 1 },
  };
  const first = await autoMergePlayerEggItems(d1, input);
  assert.equal(first.kind, 'merged');
  assert.deepEqual(await autoMergePlayerEggItems(d1, input), { kind: 'replayed', receipt: (first as any).receipt });
  assert.deepEqual(await autoMergePlayerEggItems(d1, { ...input, expectedWalletVersion: 2 }), { kind: 'operation_id_reused' });
  assert.equal((db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get('player-1') as { corn_units: number }).corn_units, 20);
  assert.equal(count(db, 'wallet_ledger'), 1);
  assert.equal(count(db, 'operation_receipts'), 1);
  db.close();
});

test('egg auto-merge allows one same-version writer and conflicts its competitor', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  seedAutoMergePlayer(db, [{ index: 0, item: 'egg_1' }, { index: 1, item: 'egg_1' }]);
  const common = { playerId: 'player-1', expectedBoardVersion: 1, expectedWalletVersion: 1,
    expectedSections: { profile: 1, stats: 1, competition: 1, alliance: 1 } };
  const results = await Promise.all([
    autoMergePlayerEggItems(d1, { ...common, operationId: 'egg-auto-merge-race-left-01' }),
    autoMergePlayerEggItems(d1, { ...common, operationId: 'egg-auto-merge-race-right-01' }),
  ]);
  assert.deepEqual(results.map(({ kind }) => kind).sort(), ['conflict', 'merged']);
  assert.equal((await readPlayerEggBoard(d1, 'player-1')).snapshot?.boardVersion, 2);
  assert.equal((db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get('player-1') as { corn_units: number }).corn_units, 20);
  assert.equal(count(db, 'wallet_ledger'), 1);
  assert.equal(count(db, 'operation_receipts'), 1);
  db.close();
});

test('egg auto-merge rolls back board, wallet, sections, ledger, receipt, and watermark on a failed coordinated write', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  seedAutoMergePlayer(db, [{ index: 0, item: 'egg_1' }, { index: 1, item: 'egg_1' }]);
  const beforeCells = (await readPlayerEggBoard(d1, 'player-1')).snapshot?.grid.map(({ index, item }) => [index, item]);
  db.exec(`CREATE TRIGGER test_ignore_auto_merge_stats BEFORE UPDATE ON player_state_sections
    WHEN OLD.section_key = 'stats' BEGIN SELECT RAISE(IGNORE); END`);
  await assert.rejects(autoMergePlayerEggItems(d1, {
    playerId: 'player-1', operationId: 'egg-auto-merge-rollback-01', expectedBoardVersion: 1,
    expectedWalletVersion: 1, expectedSections: { profile: 1, stats: 1, competition: 1, alliance: 1 },
  }));
  assert.equal((await readPlayerEggBoard(d1, 'player-1')).snapshot?.boardVersion, 1);
  assert.deepEqual((await readPlayerEggBoard(d1, 'player-1')).snapshot?.grid.map(({ index, item }) => [index, item]), beforeCells);
  assert.equal((db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get('player-1') as { corn_units: number }).corn_units, 0);
  assert.equal((db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?').get('player-1') as { wallet_version: number }).wallet_version, 1);
  assert.equal(count(db, 'wallet_ledger'), 0);
  assert.equal(count(db, 'operation_receipts'), 0);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1'), undefined);
  db.close();
});


test('development game snapshot round-trips full JSON with CAS, idempotent replay, and operation-id protection', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  const firstSnapshot = JSON.stringify({ schemaVersion: 3, corn: 730, stars: 18, ducks: [{ id: 'dragon-a' }] });
  const first = await savePlayerGameSnapshot(d1, {
    playerId: 'player-1', operationId: 'dev-snapshot-write-first-001', expectedSnapshotVersion: 0,
    snapshotJson: firstSnapshot, payloadHash: 'a'.repeat(64),
  });
  assert.deepEqual(first, { kind: 'saved', snapshotVersion: 1 });
  assert.deepEqual(await readPlayerGameSnapshot(d1, 'player-1'), {
    snapshotVersion: 1,
    gameSchemaVersion: 3,
    snapshot: JSON.parse(firstSnapshot),
  });
  assert.deepEqual(await savePlayerGameSnapshot(d1, {
    playerId: 'player-1', operationId: 'dev-snapshot-write-first-001', expectedSnapshotVersion: 0,
    snapshotJson: firstSnapshot, payloadHash: 'a'.repeat(64),
  }), { kind: 'replayed', snapshotVersion: 1 });
  assert.deepEqual(await savePlayerGameSnapshot(d1, {
    playerId: 'player-1', operationId: 'dev-snapshot-write-first-001', expectedSnapshotVersion: 0,
    snapshotJson: JSON.stringify({ schemaVersion: 3, corn: 999999 }), payloadHash: 'b'.repeat(64),
  }), { kind: 'operation_id_reused' });

  const secondSnapshot = JSON.stringify({ schemaVersion: 3, corn: 735, stars: 18, ducks: [{ id: 'dragon-a' }] });
  assert.deepEqual(await savePlayerGameSnapshot(d1, {
    playerId: 'player-1', operationId: 'dev-snapshot-write-second-002', expectedSnapshotVersion: 1,
    snapshotJson: secondSnapshot, payloadHash: 'c'.repeat(64),
  }), { kind: 'saved', snapshotVersion: 2 });
  assert.deepEqual(await savePlayerGameSnapshot(d1, {
    playerId: 'player-1', operationId: 'dev-snapshot-write-stale-003', expectedSnapshotVersion: 1,
    snapshotJson: firstSnapshot, payloadHash: 'a'.repeat(64),
  }), { kind: 'conflict', snapshotVersion: 2 });
  assert.deepEqual(await readPlayerGameSnapshot(d1, 'player-1'), {
    snapshotVersion: 2,
    gameSchemaVersion: 3,
    snapshot: JSON.parse(secondSnapshot),
  });
  db.close();
});

test('dev Worker snapshot endpoint authenticates and round-trips full GameState using local SQLite', async () => {
  const db = createDb();
  addPlayer(db);
  const d1 = createD1Adapter(db);
  const session = await issuePlayerSession(d1, 'player-1');
  const env = {
    APP_ENV: 'dev',
    DB: d1,
    ASSETS: { async fetch() { return new Response('asset'); } },
  };
  const cookie = `__Host-dragon_session=${session.token}`;
  const url = 'https://example.test/api/player/dev-game-snapshot';

  const unauthenticated = await worker.fetch(new Request(url), { ...env, DB: d1 });
  assert.equal(unauthenticated.status, 401);

  const before = createInitialGameState();
  const snapshot = { ...before, corn: 731, username: 'SQLite round-trip', wallet: { connected: false, address: '' } };
  const write = await worker.fetch(new Request(url, {
    method: 'PUT',
    headers: {
      cookie,
      origin: 'https://example.test',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ operationId: 'dev-route-round-trip-op-001', expectedSnapshotVersion: 0, snapshot }),
  }), env);
  assert.equal(write.status, 200);
  assert.equal((await write.json() as { snapshotVersion: number }).snapshotVersion, 1);

  const read = await worker.fetch(new Request(url, { headers: { cookie } }), env);
  assert.equal(read.status, 200);
  const body = await read.json() as { trust: string; snapshotVersion: number; snapshot: GameState };
  assert.equal(body.trust, 'untrusted-client-snapshot');
  assert.equal(body.snapshotVersion, 1);
  assert.equal(body.snapshot.corn, 731);
  assert.equal(body.snapshot.username, 'SQLite round-trip');
  assert.deepEqual(body.snapshot.grid, snapshot.grid);

  const rejectedOrigin = await worker.fetch(new Request(url, {
    method: 'PUT',
    headers: { cookie, origin: 'https://attacker.test', 'content-type': 'application/json' },
    body: JSON.stringify({ operationId: 'dev-route-round-trip-op-002', expectedSnapshotVersion: 1, snapshot }),
  }), env);
  assert.equal(rejectedOrigin.status, 403);
  assert.equal((await readPlayerGameSnapshot(d1, 'player-1'))?.snapshotVersion, 1);
  db.close();
});
