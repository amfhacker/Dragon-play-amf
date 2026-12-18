import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { initializePlayerEggBoard } from '../workers/api/db/playerEggBoard.ts';
import { runPlayerMutationCoordinator } from '../workers/api/db/playerMutationCoordinator.ts';
import type { D1Database, D1PreparedStatement, D1Result, D1Value } from '../workers/api/db/types.ts';

const root = join(import.meta.dirname, '..');
const migrations = [
  readFileSync(join(root, 'migrations/d1/0001_core.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0002_player_state_api.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0003_player_notification_preferences.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0004_player_feed_progress.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0005_player_state_section_schema_version.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0006_player_dragon_collection_kind.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0007_player_dragon_collection_position.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0008_player_egg_board.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0009_player_aggregate_versions.sql'), 'utf8'),
].join('\n');

function createDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(migrations);
  db.prepare('INSERT INTO players (id, telegram_user_id, first_name) VALUES (?, ?, ?)')
    .run('player-1', '9007199254740993', 'Synthetic Player');
  return db;
}

function createD1(db: DatabaseSync): D1Database {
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

async function preparePlayerDomains(d1: D1Database, db: DatabaseSync): Promise<void> {
  await initializePlayerEggBoard(d1, 'player-1', 1700000000123);
  db.prepare(`INSERT INTO player_feed_progress
    (player_id, progress_version, total_feeds, hearts, battle_pass_xp)
    VALUES ('player-1', 1, 0, 300, 0)`).run();
}

function eggBoardWrite(d1: D1Database, expectedVersion: number): D1PreparedStatement {
  return d1.prepare(`UPDATE player_egg_boards
    SET board_version = board_version + 1, updated_at = 1700000000456
    WHERE player_id = 'player-1' AND board_version = ?`).bind(expectedVersion);
}

function eggCellsWrite(d1: D1Database, nextBoardVersion: number): D1PreparedStatement {
  return d1.prepare(`UPDATE player_egg_cells
    SET item_type = CASE cell_index WHEN 6 THEN 'grapes' WHEN 7 THEN 'egg_1' END
    WHERE player_id = 'player-1' AND cell_index IN (6, 7)
      AND EXISTS (SELECT 1 FROM player_egg_boards WHERE player_id = 'player-1' AND board_version = ?)`)
    .bind(nextBoardVersion);
}

function feedProgressWrite(d1: D1Database, expectedVersion: number): D1PreparedStatement {
  return d1.prepare(`UPDATE player_feed_progress
    SET progress_version = progress_version + 1, total_feeds = total_feeds + 1
    WHERE player_id = 'player-1' AND progress_version = ?`).bind(expectedVersion);
}

function plan(d1: D1Database, overrides: Partial<Parameters<typeof runPlayerMutationCoordinator>[1]> = {}) {
  const defaultWrites = [
    { domain: 'eggBoard', statement: eggBoardWrite(d1, 1), expectedChanges: 1 },
    { domain: 'eggBoard', statement: eggCellsWrite(d1, 2), expectedChanges: 2 },
    { domain: 'feedProgress', statement: feedProgressWrite(d1, 1), expectedChanges: 1 },
  ];
  const writes = overrides.writes ?? defaultWrites;
  const domains = [...new Set(writes.map((write) => write.domain))];
  return {
    playerId: 'player-1',
    operationId: 'multi-domain-operation-0001',
    operationType: 'test.multi_domain.v1',
    payloadHash: 'a'.repeat(64),
    result: { accepted: true, domains: ['eggBoard', 'feedProgress'] },
    expectedVersions: Object.fromEntries(domains.map((domain) => [domain, 1])),
    domainVersionsAfter: Object.fromEntries(domains.map((domain) => [domain, 2])),
    writes,
    ...overrides,
  };
}

test('coordinator commits two domain aggregates with one player watermark and replays without writes', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await preparePlayerDomains(d1, db);

  const input = plan(d1);
  assert.deepEqual(await runPlayerMutationCoordinator(d1, input), {
    kind: 'committed', result: input.result,
  });
  assert.equal(db.prepare('SELECT board_version FROM player_egg_boards WHERE player_id = ?').get('player-1')?.board_version, 2);
  assert.equal(db.prepare('SELECT item_type FROM player_egg_cells WHERE player_id = ? AND cell_index = 6').get('player-1')?.item_type, 'grapes');
  assert.equal(db.prepare('SELECT item_type FROM player_egg_cells WHERE player_id = ? AND cell_index = 7').get('player-1')?.item_type, 'egg_1');
  assert.equal(db.prepare('SELECT progress_version FROM player_feed_progress WHERE player_id = ?').get('player-1')?.progress_version, 2);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1')?.state_version, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts').get()?.count, 1);

  assert.deepEqual(await runPlayerMutationCoordinator(d1, input), {
    kind: 'replayed', result: input.result,
  });
  assert.equal(db.prepare('SELECT board_version FROM player_egg_boards WHERE player_id = ?').get('player-1')?.board_version, 2);
  assert.equal(db.prepare('SELECT progress_version FROM player_feed_progress WHERE player_id = ?').get('player-1')?.progress_version, 2);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1')?.state_version, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts').get()?.count, 1);
  db.close();
});

test('coordinator rolls back every earlier domain write and watermark when a later CAS step is stale', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await preparePlayerDomains(d1, db);
  const input = plan(d1, {
    operationId: 'multi-domain-stale-operation',
    writes: [
      { domain: 'eggBoard', statement: eggBoardWrite(d1, 1), expectedChanges: 1 },
      { domain: 'feedProgress', statement: feedProgressWrite(d1, 99), expectedChanges: 1 },
    ],
  });
  const cellsBefore = db.prepare(`SELECT cell_index, item_type, locked FROM player_egg_cells
    WHERE player_id = 'player-1' ORDER BY cell_index`).all();

  await assert.rejects(runPlayerMutationCoordinator(d1, input));
  assert.equal(db.prepare('SELECT board_version FROM player_egg_boards WHERE player_id = ?').get('player-1')?.board_version, 1);
  assert.deepEqual(db.prepare(`SELECT cell_index, item_type, locked FROM player_egg_cells
    WHERE player_id = 'player-1' ORDER BY cell_index`).all(), cellsBefore);
  assert.equal(db.prepare('SELECT progress_version FROM player_feed_progress WHERE player_id = ?').get('player-1')?.progress_version, 1);
  assert.equal(db.prepare('SELECT total_feeds FROM player_feed_progress WHERE player_id = ?').get('player-1')?.total_feeds, 0);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1'), undefined);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts').get()?.count, 0);
  db.close();
});

test('independent aggregate writers both commit without using the player watermark as global CAS', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await preparePlayerDomains(d1, db);
  const eggPlan = plan(d1, {
    operationId: 'independent-egg-operation',
    payloadHash: 'b'.repeat(64),
    result: { domain: 'eggBoard' },
    writes: [{ domain: 'eggBoard', statement: eggBoardWrite(d1, 1), expectedChanges: 1 }],
  });
  const feedPlan = plan(d1, {
    operationId: 'independent-feed-operation',
    payloadHash: 'c'.repeat(64),
    result: { domain: 'feedProgress' },
    writes: [{ domain: 'feedProgress', statement: feedProgressWrite(d1, 1), expectedChanges: 1 }],
  });

  const results = await Promise.all([
    runPlayerMutationCoordinator(d1, eggPlan),
    runPlayerMutationCoordinator(d1, feedPlan),
  ]);
  assert.deepEqual(results.map((result) => result.kind), ['committed', 'committed']);
  assert.equal(db.prepare('SELECT board_version FROM player_egg_boards WHERE player_id = ?').get('player-1')?.board_version, 2);
  assert.equal(db.prepare('SELECT progress_version FROM player_feed_progress WHERE player_id = ?').get('player-1')?.progress_version, 2);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1')?.state_version, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts').get()?.count, 2);
  db.close();
});

test('concurrent writers for the same aggregate allow one winner and roll back the loser watermark', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await preparePlayerDomains(d1, db);
  const left = plan(d1, {
    operationId: 'same-aggregate-left',
    payloadHash: 'e'.repeat(64),
    result: { writer: 'left' },
    writes: [{ domain: 'eggBoard', statement: eggBoardWrite(d1, 1), expectedChanges: 1 }],
  });
  const right = plan(d1, {
    operationId: 'same-aggregate-right',
    payloadHash: 'f'.repeat(64),
    result: { writer: 'right' },
    writes: [{ domain: 'eggBoard', statement: eggBoardWrite(d1, 1), expectedChanges: 1 }],
  });

  const results = await Promise.allSettled([
    runPlayerMutationCoordinator(d1, left),
    runPlayerMutationCoordinator(d1, right),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(db.prepare('SELECT board_version FROM player_egg_boards WHERE player_id = ?').get('player-1')?.board_version, 2);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1')?.state_version, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts').get()?.count, 1);
  db.close();
});

test('optional player watermark CAS rejects a stale expectedStateVersion without partial writes', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await preparePlayerDomains(d1, db);
  const first = plan(d1, {
    operationId: 'watermark-cas-first-writer',
    expectedPlayerStateVersion: 0,
    writes: [{ domain: 'feedProgress', statement: feedProgressWrite(d1, 1), expectedChanges: 1 }],
  });
  assert.deepEqual(await runPlayerMutationCoordinator(d1, first), { kind: 'committed', result: first.result });

  const stale = plan(d1, {
    operationId: 'watermark-cas-stale-writer',
    expectedPlayerStateVersion: 0,
    writes: [{ domain: 'eggBoard', statement: eggBoardWrite(d1, 1), expectedChanges: 1 }],
  });
  await assert.rejects(runPlayerMutationCoordinator(d1, stale));
  assert.equal(db.prepare('SELECT board_version FROM player_egg_boards WHERE player_id = ?').get('player-1')?.board_version, 1);
  assert.equal(db.prepare('SELECT progress_version FROM player_feed_progress WHERE player_id = ?').get('player-1')?.progress_version, 2);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1')?.state_version, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts').get()?.count, 1);
  db.close();
});

test('coordinator rejects operation ID reuse with a different payload without changing state', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await preparePlayerDomains(d1, db);
  const input = plan(d1);
  await runPlayerMutationCoordinator(d1, input);

  const reused = plan(d1, { payloadHash: 'd'.repeat(64) });
  assert.deepEqual(await runPlayerMutationCoordinator(d1, reused), { kind: 'operation_id_reused' });
  assert.equal(db.prepare('SELECT board_version FROM player_egg_boards WHERE player_id = ?').get('player-1')?.board_version, 2);
  assert.equal(db.prepare('SELECT progress_version FROM player_feed_progress WHERE player_id = ?').get('player-1')?.progress_version, 2);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get('player-1')?.state_version, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts').get()?.count, 1);
  db.close();
});

test('receipt records domain versions before and after the committed operation', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await preparePlayerDomains(d1, db);
  const input = plan(d1, {
    operationId: 'versioned-receipt-operation',
    expectedVersions: { eggBoard: 1, feedProgress: 1 },
    domainVersionsAfter: { eggBoard: 2, feedProgress: 2 },
  });

  assert.deepEqual(await runPlayerMutationCoordinator(d1, input), {
    kind: 'committed', result: input.result,
  });
  const receipt = db.prepare('SELECT result_json FROM operation_receipts WHERE operation_id = ?')
    .get('versioned-receipt-operation') as { result_json: string };
  const envelope = JSON.parse(receipt.result_json) as Record<string, unknown>;
  assert.deepEqual(envelope.domainVersionsBefore, { eggBoard: 1, feedProgress: 1 });
  assert.deepEqual(envelope.domainVersionsAfter, { eggBoard: 2, feedProgress: 2 });
  db.close();
});

test('coordinator rejects a write without its expected domain version before changing state', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await preparePlayerDomains(d1, db);
  const input = plan(d1, {
    operationId: 'missing-domain-version-operation',
    expectedVersions: {},
    domainVersionsAfter: {},
    writes: [{ domain: 'eggBoard', statement: eggBoardWrite(d1, 1), expectedChanges: 1 }],
  });

  await assert.rejects(runPlayerMutationCoordinator(d1, input), /EXPECTED_VERSION/);
  assert.equal(db.prepare('SELECT board_version FROM player_egg_boards WHERE player_id = ?')
    .get('player-1')?.board_version, 1);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?')
    .get('player-1'), undefined);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts').get()?.count, 0);
  db.close();
});

test('coordinator rejects a domain version transition that is not exactly one increment', async () => {
  const db = createDb();
  const d1 = createD1(db);
  await preparePlayerDomains(d1, db);
  const input = plan(d1, {
    operationId: 'invalid-domain-version-transition',
    writes: [{ domain: 'eggBoard', statement: eggBoardWrite(d1, 1), expectedChanges: 1 }],
    expectedVersions: { eggBoard: 1 },
    domainVersionsAfter: { eggBoard: 3 },
  });

  await assert.rejects(runPlayerMutationCoordinator(d1, input), /DOMAIN_VERSION_TRANSITION/);
  assert.equal(db.prepare('SELECT board_version FROM player_egg_boards WHERE player_id = ?')
    .get('player-1')?.board_version, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts').get()?.count, 0);
  db.close();
});
