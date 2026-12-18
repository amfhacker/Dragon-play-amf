import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const root = join(import.meta.dirname, '..');
const migrationsDir = join(root, 'migrations/d1');
const ownerMigrationPrefix = '0012_';

function migrationNames(): string[] {
  return readdirSync(migrationsDir)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort();
}

function applyMigrations(db: DatabaseSync, scope: 'all' | 'before-owners' | 'owners' = 'all'): void {
  const names = migrationNames().filter((name) => {
    const isOwnerMigration = name >= ownerMigrationPrefix;
    if (scope === 'before-owners') return !isOwnerMigration;
    if (scope === 'owners') return isOwnerMigration;
    return true;
  });
  for (const name of names) db.exec(readFileSync(join(migrationsDir, name), 'utf8'));
}

function addPlayer(db: DatabaseSync): void {
  db.prepare('INSERT INTO players (id, telegram_user_id, first_name) VALUES (?, ?, ?)')
    .run('schema-player', '9007199254740993', 'Schema Test Player');
}

test('egg merge canonical owner migrations are additive and do not backfill projections', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  applyMigrations(db, 'before-owners');
  addPlayer(db);
  db.prepare('INSERT INTO player_wallets (player_id, corn_units) VALUES (?, ?)').run('schema-player', 9);
  db.prepare('INSERT INTO inventory (player_id, item_key, quantity_units, payload_json) VALUES (?, ?, ?, ?)')
    .run('schema-player', 'auto_merge_booster', 3, '{"legacy":"preserve"}');
  db.prepare('INSERT INTO player_feed_progress (player_id, progress_version, total_feeds, hearts, battle_pass_xp) VALUES (?, ?, ?, ?, ?)')
    .run('schema-player', 1, 4, 44, 12);
  db.prepare('INSERT INTO player_state_sections (player_id, section_key, data_json) VALUES (?, ?, ?)')
    .run('schema-player', 'stats', JSON.stringify({ stats: { autoMergeBoosters: 99, totalMerges: 7, hearts: 700 } }));
  db.prepare('INSERT INTO player_state_sections (player_id, section_key, data_json) VALUES (?, ?, ?)')
    .run('schema-player', 'competition', JSON.stringify({ battlePass: { xp: 1234 } }));
  applyMigrations(db, 'owners');

  const expectedTables = [
    'player_inventory_state',
    'player_merge_progress',
    'player_battle_pass_progress',
  ];
  const actualTables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(({ name }) => name));
  for (const table of expectedTables) assert.equal(actualTables.has(table), true, `missing ${table}`);

  for (const table of expectedTables) {
    assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count, 0,
      `${table} must remain uninitialized; migration cannot infer canonical values from projections`);
  }
  assert.deepEqual({ ...db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get('schema-player') as object },
    { corn_units: 9 });
  assert.deepEqual({ ...db.prepare('SELECT item_key, quantity_units, payload_json FROM inventory WHERE player_id = ?').get('schema-player') as object },
    { item_key: 'auto_merge_booster', quantity_units: 3, payload_json: '{"legacy":"preserve"}' });
  assert.deepEqual({ ...db.prepare('SELECT total_feeds, hearts, battle_pass_xp FROM player_feed_progress WHERE player_id = ?').get('schema-player') as object },
    { total_feeds: 4, hearts: 44, battle_pass_xp: 12 });
  assert.equal(JSON.parse((db.prepare("SELECT data_json FROM player_state_sections WHERE player_id = ? AND section_key = 'stats'")
    .get('schema-player') as { data_json: string }).data_json).stats.totalMerges, 7);
  assert.equal(JSON.parse((db.prepare("SELECT data_json FROM player_state_sections WHERE player_id = ? AND section_key = 'competition'")
    .get('schema-player') as { data_json: string }).data_json).battlePass.xp, 1234);
  db.close();
});

test('egg merge canonical owners enforce versions, nonnegative counters, player scope, and season uniqueness', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  applyMigrations(db);
  addPlayer(db);

  db.prepare('INSERT INTO player_inventory_state (player_id) VALUES (?)').run('schema-player');
  db.prepare('INSERT INTO player_merge_progress (player_id) VALUES (?)').run('schema-player');
  db.prepare(`INSERT INTO player_battle_pass_progress (player_id, season_id, catalog_version)
    VALUES (?, ?, ?)`).run('schema-player', 'season-test-v1', 1);

  assert.deepEqual({ ...db.prepare('SELECT inventory_version FROM player_inventory_state WHERE player_id = ?')
    .get('schema-player') as object }, { inventory_version: 1 });
  assert.deepEqual({ ...db.prepare('SELECT progress_version, total_merges, total_eggs_hatched, hearts FROM player_merge_progress WHERE player_id = ?')
    .get('schema-player') as object }, { progress_version: 1, total_merges: 0, total_eggs_hatched: 0, hearts: 0 });
  assert.deepEqual({ ...db.prepare('SELECT progress_version, xp, catalog_version FROM player_battle_pass_progress WHERE player_id = ? AND season_id = ?')
    .get('schema-player', 'season-test-v1') as object }, { progress_version: 1, xp: 0, catalog_version: 1 });

  assert.throws(() => db.prepare('UPDATE player_inventory_state SET inventory_version = 0 WHERE player_id = ?').run('schema-player'));
  assert.throws(() => db.prepare('UPDATE player_merge_progress SET progress_version = 0 WHERE player_id = ?').run('schema-player'));
  assert.throws(() => db.prepare('UPDATE player_merge_progress SET total_merges = -1 WHERE player_id = ?').run('schema-player'));
  assert.throws(() => db.prepare('UPDATE player_merge_progress SET hearts = 1.5 WHERE player_id = ?').run('schema-player'));
  assert.throws(() => db.prepare('UPDATE player_battle_pass_progress SET xp = -1 WHERE player_id = ?').run('schema-player'));
  assert.throws(() => db.prepare('INSERT INTO player_inventory_state (player_id) VALUES (?)').run('missing-player'));
  assert.throws(() => db.prepare(`INSERT INTO player_battle_pass_progress (player_id, season_id)
    VALUES (?, ?)`).run('schema-player', 'season-test-v1'));
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts').get()?.count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wallet_ledger').get()?.count, 0);
  db.close();
});
