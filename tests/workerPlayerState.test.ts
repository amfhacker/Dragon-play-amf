import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker, { type Env } from '../workers/api/index.ts';
import type { D1Database, D1PreparedStatement, D1Result, D1Value } from '../workers/api/db/types.ts';
import { createInitialGameState } from '../src/data/gameData.ts';
import { splitGameState } from '../src/services/relationalStateSections.ts';

const root = join(import.meta.dirname, '..');
const migration = [
  readFileSync(join(root, 'migrations/d1/0001_core.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0002_player_state_api.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0003_player_notification_preferences.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0004_player_feed_progress.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0005_player_state_section_schema_version.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0006_player_dragon_collection_kind.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0007_player_dragon_collection_position.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0008_player_egg_board.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0009_player_aggregate_versions.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0010_player_settings_version.sql'), 'utf8'),
].join('\n');
const BOT_TOKEN = 'test-bot-token-never-a-real-secret';
const URL = 'https://example.test';
const COOKIE_NAME = '__Host-dragon_session';

async function sign(keyBytes: Uint8Array, value: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', keyBytes as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value)));
}

function toHex(value: Uint8Array): string {
  return [...value].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function makeInitData(id: number): Promise<string> {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: `state-test-${id}`,
    user: JSON.stringify({ id, first_name: 'State Test', username: `state_${id}` }),
  });
  const checkString = [...params.entries()]
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secret = await sign(new TextEncoder().encode('WebAppData'), BOT_TOKEN);
  params.set('hash', toHex(await sign(secret, checkString)));
  return params.toString();
}

function makeDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(migration);
  return db;
}

function makeD1(db: DatabaseSync, beforeNextBatch?: () => void): D1Database {
  let batchQueue = Promise.resolve();
  let beforeNextBatchAction = beforeNextBatch;
  function prepare(query: string): D1PreparedStatement {
    let values: D1Value[] = [];
    const statement: D1PreparedStatement = {
      bind(...bound: D1Value[]) { values = bound; return statement; },
      async first<T>() { return (db.prepare(query).get(...values as never[]) as T | undefined) ?? null; },
      async all<T>(): Promise<D1Result<T>> {
        const results = db.prepare(query).all(...values as never[]) as T[];
        return { success: true, results, meta: { changes: 0, rows_read: results.length } };
      },
      async run<T>(): Promise<D1Result<T>> {
        try {
          const result = db.prepare(query).run(...values as never[]);
          return { success: true, meta: { changes: Number(result.changes) } };
        } catch (error) {
          throw new Error(`LOCAL_D1_STATEMENT_FAILED: ${query}`, { cause: error });
        }
      },
    };
    return statement;
  }
  return {
    prepare,
    async batch<T>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const execute = async () => {
        const beforeBatch = beforeNextBatchAction;
        beforeNextBatchAction = undefined;
        beforeBatch?.();
        db.exec('BEGIN');
        try {
          const results: D1Result<T>[] = [];
          for (let index = 0; index < statements.length; index += 1) {
            try {
              results.push(await statements[index].run<T>());
            } catch (error) {
              throw new Error(`LOCAL_D1_BATCH_STATEMENT_INDEX_${index}`, { cause: error });
            }
          }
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

function makeEnv(db: D1Database): Env {
  return { DB: db, TELEGRAM_BOT_TOKEN: BOT_TOKEN, APP_ENV: 'test', ASSETS: { async fetch() { return new Response('asset'); } } };
}

function cookieValue(response: Response): string {
  const match = response.headers.get('set-cookie')?.match(new RegExp(`^${COOKIE_NAME}=([a-f0-9]{64});`));
  assert.ok(match, 'expected secure session cookie');
  return match[1];
}

async function createPlayer(env: Env, id: number): Promise<{ playerId: string; cookie: string }> {
  const response = await worker.fetch(new Request(`${URL}/api/telegram/bootstrap`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: URL },
    body: JSON.stringify({ initData: await makeInitData(id) }),
  }), env);
  assert.equal(response.status, 200);
  const payload = await response.json() as { player: { id: string } };
  return { playerId: payload.player.id, cookie: cookieValue(response) };
}

function stateRequest(env: Env, cookie: string, body: Record<string, unknown>, origin = URL): Promise<Response> {
  return worker.fetch(new Request(`${URL}/api/player/state`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', origin, cookie: `${COOKIE_NAME}=${cookie}` },
    body: JSON.stringify(body),
  }), env);
}

function feedRequest(env: Env, cookie: string, body: Record<string, unknown>, origin = URL): Promise<Response> {
  return worker.fetch(new Request(`${URL}/api/player/intents/feed-dragon`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, cookie: `${COOKIE_NAME}=${cookie}` },
    body: JSON.stringify(body),
  }), env);
}

test('core state reads wallet, dragons, inventory, and preferences from the authenticated D1 player only', async () => {
  const db = makeDatabase();
  const d1 = makeD1(db);
  const env = makeEnv(d1);
  const unauthenticated = await worker.fetch(new Request(`${URL}/api/player/core-state`), env);
  assert.equal(unauthenticated.status, 401);

  const owner = await createPlayer(env, 918270010);
  const other = await createPlayer(env, 918270011);
  db.prepare('UPDATE player_wallets SET corn_units = 321, amf_cents = 875 WHERE player_id = ?').run(owner.playerId);
  db.prepare(
    `INSERT INTO inventory (player_id, item_key, quantity_units, payload_json)
     VALUES (?, 'egg_4', 2, '{"source":"test"}')`,
  ).run(owner.playerId);
  const canonicalSections = splitGameState(createInitialGameState());
  db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
     VALUES (?, 'stats', 2, ?)`,
  ).run(owner.playerId, JSON.stringify(canonicalSections.stats));
  db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
     VALUES (?, 'eggs', 1, ?)`,
  ).run(owner.playerId, JSON.stringify(canonicalSections.eggs));
  db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
     VALUES (?, 'stats', 1, '{"totalFeeds":999}')`,
  ).run(other.playerId);

  const response = await worker.fetch(new Request(
    `${URL}/api/player/core-state?playerId=${encodeURIComponent(other.playerId)}`,
    { headers: { cookie: `${COOKIE_NAME}=${owner.cookie}` } },
  ), env);
  assert.equal(response.status, 200);
  const payload = await response.json() as {
    ok: boolean;
    coreState: {
      schemaVersion: number;
      stateVersion: number;
      profile: { username: string | null };
      wallet: { cornUnits: number; amfCents: number };
      dragons: Array<{ id: string; level: number; collectionKind: string; collectionPosition: number | null; payload: { feedsRequired: number } }>;
      inventory: Array<{ itemKey: string; quantityUnits: number; payload: { source: string } }>;
      sections: Record<string, { stateVersion: number; schemaVersion: number; data: Record<string, unknown> }>;
      feedProgress: null;
      restoration: { status: 'partial'; supportedDomains: string[]; missingDomains: string[] };
      preferences: {
        muted: boolean; hapticsEnabled: boolean; dragonMotionEnabled: boolean;
        notificationPrefs: { enabled: boolean; auctions: boolean; feeding: boolean; events: boolean; tasks: boolean };
      };
    };
  };
  assert.equal(payload.ok, true);
  assert.equal(payload.coreState.schemaVersion, 2);
  assert.equal(payload.coreState.stateVersion, 0);
  assert.equal(payload.coreState.profile.username, 'state_918270010');
  assert.deepEqual(payload.coreState.wallet, {
    cornUnits: 321,
    starsUnits: 12,
    amfCents: 875,
    allianceCoinUnits: 0,
    medalUnits: 47,
  });
  assert.deepEqual(payload.coreState.dragons.map((dragon) => dragon.level), [1, 2, 3]);
  assert.ok(payload.coreState.dragons.every((dragon) => dragon.collectionKind === 'ROSTER'));
  assert.deepEqual(payload.coreState.dragons.map((dragon) => dragon.collectionPosition), [0, 1, 2]);
  assert.ok(payload.coreState.dragons.every((dragon) => dragon.payload.feedsRequired > 0));
  assert.ok(payload.coreState.dragons.every((dragon) => Boolean(
    db.prepare('SELECT 1 FROM player_dragons WHERE player_id = ? AND id = ? LIMIT 1')
      .get(owner.playerId, dragon.id),
  )));
  assert.ok(payload.coreState.dragons.every((dragon) => !db.prepare(
    'SELECT 1 FROM player_dragons WHERE player_id = ? AND id = ? LIMIT 1',
  ).get(other.playerId, dragon.id)));
  assert.deepEqual(payload.coreState.inventory, [
    { itemKey: 'egg_4', quantityUnits: 2, payload: { source: 'test' } },
  ]);
  assert.deepEqual(payload.coreState.sections, {
    eggs: { stateVersion: 1, schemaVersion: 1, data: canonicalSections.eggs },
    stats: { stateVersion: 2, schemaVersion: 1, data: canonicalSections.stats },
  });
  assert.equal(payload.coreState.feedProgress, null);
  assert.deepEqual(payload.coreState.preferences, {
    muted: false,
    hapticsEnabled: true,
    dragonMotionEnabled: false,
    notificationPrefs: { enabled: true, auctions: true, feeding: true, events: true, tasks: true },
  });
  assert.equal(payload.coreState.restoration.status, 'partial');
  assert.ok(payload.coreState.restoration.missingDomains.includes('react-game-state-round-trip-adapter'));
  assert.ok(payload.coreState.restoration.missingDomains.includes('dragon-customization-vault-storage'));
  db.close();
});

test('core state fails closed when an owned D1 section is partial or malformed', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const owner = await createPlayer(env, 918270012);
  db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
     VALUES (?, 'stats', 1, '{"totalFeeds":11,"hearts":388}')`,
  ).run(owner.playerId);

  const response = await worker.fetch(new Request(`${URL}/api/player/core-state`, {
    headers: { cookie: `${COOKIE_NAME}=${owner.cookie}` },
  }), env);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, error: 'state_corrupt' });
  db.close();
});

test('core state fails closed when a section schema version is unsupported', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const owner = await createPlayer(env, 918270014);
  const stats = splitGameState(createInitialGameState()).stats;
  db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
     VALUES (?, 'stats', 1, ?)`,
  ).run(owner.playerId, JSON.stringify(stats));
  db.prepare("UPDATE player_state_sections SET schema_version = 7 WHERE player_id = ? AND section_key = 'stats'")
    .run(owner.playerId);

  const response = await worker.fetch(new Request(`${URL}/api/player/core-state`, {
    headers: { cookie: `${COOKIE_NAME}=${owner.cookie}` },
  }), env);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, error: 'state_corrupt' });
  db.close();
});

test('core state fails closed when feed progress contradicts a canonical section snapshot', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const owner = await createPlayer(env, 918270013);
  const stats = splitGameState(createInitialGameState()).stats;
  db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
     VALUES (?, 'stats', 1, ?)`,
  ).run(owner.playerId, JSON.stringify(stats));
  db.prepare(
    `INSERT INTO player_feed_progress (player_id, progress_version, total_feeds, hearts, battle_pass_xp)
     VALUES (?, 1, 1, 308, 3)`,
  ).run(owner.playerId);

  const response = await worker.fetch(new Request(`${URL}/api/player/core-state`, {
    headers: { cookie: `${COOKIE_NAME}=${owner.cookie}` },
  }), env);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { ok: false, error: 'state_corrupt' });
  db.close();
});

test('feed intent debits D1 once, advances the owned dragon, and replays an identical operation', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const owner = await createPlayer(env, 918270020);
  const other = await createPlayer(env, 918270021);
  const dragonId = String(db.prepare(
    'SELECT id FROM player_dragons WHERE player_id = ? ORDER BY slot_index LIMIT 1',
  ).get(owner.playerId)?.id);
  const otherDragonId = String(db.prepare(
    'SELECT id FROM player_dragons WHERE player_id = ? ORDER BY slot_index LIMIT 1',
  ).get(other.playerId)?.id);
  const unauthenticated = await feedRequest(env, '', {
    operationId: 'feed-unauthenticated-001', expectedStateVersion: 0, dragonId,
  });
  assert.equal(unauthenticated.status, 401);

  const body = { operationId: 'feed-operation-owner-001', expectedStateVersion: 0, dragonId };
  const response = await feedRequest(env, owner.cookie, body);
  assert.equal(response.status, 200);
  const first = await response.json() as {
    ok: boolean; replayed: boolean;
    receipt: {
      stateVersion: number; energyCost: number; wallet: { cornUnits: number };
      dragon: { feedsProgress: number }; progress: { totalFeeds: number; hearts: number; battlePassXp: number };
    };
  };
  assert.equal(first.ok, true);
  assert.equal(first.replayed, false);
  assert.equal(first.receipt.stateVersion, 1);
  assert.equal(first.receipt.energyCost, 1);
  assert.equal(first.receipt.wallet.cornUnits, 479);
  assert.equal(first.receipt.dragon.feedsProgress, 1);
  assert.deepEqual(first.receipt.progress, { totalFeeds: 1, hearts: 308, battlePassXp: 3 });

  const replayResponse = await feedRequest(env, owner.cookie, body);
  assert.equal(replayResponse.status, 200);
  const replay = await replayResponse.json() as typeof first;
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.receipt, first.receipt);

  const reused = await feedRequest(env, owner.cookie, { ...body, dragonId: otherDragonId });
  assert.equal(reused.status, 409);
  assert.equal((await reused.json() as { error: string }).error, 'operation_id_reused');
  const conflict = await feedRequest(env, owner.cookie, {
    operationId: 'feed-operation-owner-002', expectedStateVersion: 0, dragonId,
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json() as { stateVersion: number }).stateVersion, 1);
  const foreign = await feedRequest(env, owner.cookie, {
    operationId: 'feed-operation-owner-003', expectedStateVersion: 1, dragonId: otherDragonId,
  });
  assert.equal(foreign.status, 404);

  assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.corn_units, 479);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ? AND operation_id = ?').get(owner.playerId, body.operationId)?.count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ? AND operation_id = ?').get(owner.playerId, body.operationId)?.count, 1);
  const savedProgress = db.prepare(
    'SELECT progress_version, total_feeds, hearts, battle_pass_xp FROM player_feed_progress WHERE player_id = ? LIMIT 1',
  ).get(owner.playerId) as { progress_version: number; total_feeds: number; hearts: number; battle_pass_xp: number };
  assert.deepEqual({ ...savedProgress }, { progress_version: 1, total_feeds: 1, hearts: 308, battle_pass_xp: 3 });
  assert.equal(db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.wallet_version, 2);
  assert.equal(db.prepare('SELECT dragon_version FROM player_dragons WHERE player_id = ? AND id = ?').get(owner.playerId, dragonId)?.dragon_version, 2);
  const storedReceipt = JSON.parse(String(db.prepare(
    'SELECT result_json FROM operation_receipts WHERE player_id = ? AND operation_id = ? LIMIT 1',
  ).get(owner.playerId, body.operationId)?.result_json)) as {
    coordinator: string;
    domainVersionsBefore: Record<string, number>;
    domainVersionsAfter: Record<string, number>;
    result: unknown;
  };
  assert.equal(storedReceipt.coordinator, 'player.mutation.coordinator.v1');
  assert.deepEqual(storedReceipt.domainVersionsBefore, {
    [`wallet:${owner.playerId}`]: 1,
    [`dragon:${dragonId}`]: 1,
    [`feedProgress:${owner.playerId}`]: 0,
  });
  assert.deepEqual(storedReceipt.domainVersionsAfter, {
    [`wallet:${owner.playerId}`]: 2,
    [`dragon:${dragonId}`]: 2,
    [`feedProgress:${owner.playerId}`]: 1,
  });
  assert.deepEqual(storedReceipt.result, first.receipt);
  const legacyResultJson = JSON.stringify(storedReceipt.result);
  assert.ok(legacyResultJson);
  db.prepare('UPDATE operation_receipts SET result_json = ? WHERE player_id = ? AND operation_id = ?')
    .run(legacyResultJson, owner.playerId, body.operationId);
  const legacyReplayResponse = await feedRequest(env, owner.cookie, body);
  assert.equal(legacyReplayResponse.status, 200);
  const legacyReplay = await legacyReplayResponse.json() as typeof first;
  assert.equal(legacyReplay.replayed, true);
  assert.deepEqual(legacyReplay.receipt, first.receipt);
  assert.equal(db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.wallet_version, 2);
  assert.equal(db.prepare('SELECT dragon_version FROM player_dragons WHERE player_id = ? AND id = ?').get(owner.playerId, dragonId)?.dragon_version, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ? AND operation_id = ?').get(owner.playerId, body.operationId)?.count, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM player_state_sections WHERE player_id = ?').get(owner.playerId)?.count, 0);
  const restoredResponse = await worker.fetch(new Request(`${URL}/api/player/core-state`, {
    headers: { cookie: `${COOKIE_NAME}=${owner.cookie}` },
  }), env);
  assert.equal(restoredResponse.status, 200);
  const restored = await restoredResponse.json() as {
    coreState: {
      stateVersion: number;
      sections: Record<string, unknown>;
      feedProgress: { progressVersion: number; totalFeeds: number; hearts: number; battlePassXp: number } | null;
    };
  };
  assert.equal(restored.coreState.stateVersion, 1);
  assert.deepEqual(restored.coreState.sections, {});
  assert.deepEqual(restored.coreState.feedProgress, {
    progressVersion: 1, totalFeeds: 1, hearts: 308, battlePassXp: 3,
  });
  db.close();
});

test('feed intent rejects unsupported section schemas without writing player data', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const owner = await createPlayer(env, 918270025);
  const dragonId = String(db.prepare(
    'SELECT id FROM player_dragons WHERE player_id = ? ORDER BY slot_index LIMIT 1',
  ).get(owner.playerId)?.id);
  const stats = splitGameState(createInitialGameState()).stats;
  db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
     VALUES (?, 'stats', 1, ?)`,
  ).run(owner.playerId, JSON.stringify(stats));
  db.prepare("UPDATE player_state_sections SET schema_version = 8 WHERE player_id = ? AND section_key = 'stats'")
    .run(owner.playerId);

  const response = await feedRequest(env, owner.cookie, {
    operationId: 'feed-unsupported-schema-0001', expectedStateVersion: 0, dragonId,
  });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { ok: false, error: 'invalid_dragon_state' });
  assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.corn_units, 480);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ? AND operation_id = ?')
    .get(owner.playerId, 'feed-unsupported-schema-0001')?.count, 0);
  db.close();
});

test('feed intent updates owned counters inside existing canonical stats and competition snapshots', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const owner = await createPlayer(env, 918270026);
  const dragonId = String(db.prepare(
    'SELECT id FROM player_dragons WHERE player_id = ? ORDER BY slot_index LIMIT 1',
  ).get(owner.playerId)?.id);
  const sections = splitGameState(createInitialGameState());
  db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
     VALUES (?, 'stats', 3, ?)`,
  ).run(owner.playerId, JSON.stringify(sections.stats));
  db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, data_json)
     VALUES (?, 'competition', 6, ?)`,
  ).run(owner.playerId, JSON.stringify(sections.competition));

  const response = await feedRequest(env, owner.cookie, {
    operationId: 'feed-canonical-sections-0001', expectedStateVersion: 0, dragonId,
  });
  assert.equal(response.status, 200);
  const savedStats = JSON.parse(String(db.prepare(
    "SELECT data_json FROM player_state_sections WHERE player_id = ? AND section_key = 'stats' LIMIT 1",
  ).get(owner.playerId)?.data_json)) as typeof sections.stats;
  const savedCompetition = JSON.parse(String(db.prepare(
    "SELECT data_json FROM player_state_sections WHERE player_id = ? AND section_key = 'competition' LIMIT 1",
  ).get(owner.playerId)?.data_json)) as typeof sections.competition;
  assert.deepEqual(savedStats, {
    ...sections.stats,
    stats: { ...sections.stats.stats as Record<string, unknown>, totalFeeds: 1, hearts: 308 },
  });
  assert.deepEqual(savedCompetition, {
    ...sections.competition,
    battlePass: { ...sections.competition.battlePass as Record<string, unknown>, xp: 3 },
  });
  assert.equal(Number(db.prepare(
    "SELECT state_version FROM player_state_sections WHERE player_id = ? AND section_key = 'stats' LIMIT 1",
  ).get(owner.playerId)?.state_version), 4);
  assert.equal(Number(db.prepare(
    "SELECT state_version FROM player_state_sections WHERE player_id = ? AND section_key = 'competition' LIMIT 1",
  ).get(owner.playerId)?.state_version), 7);
  const storedReceipt = JSON.parse(String(db.prepare(
    'SELECT result_json FROM operation_receipts WHERE player_id = ? AND operation_id = ? LIMIT 1',
  ).get(owner.playerId, 'feed-canonical-sections-0001')?.result_json)) as {
    domainVersionsBefore: Record<string, number>;
    domainVersionsAfter: Record<string, number>;
  };
  assert.deepEqual(storedReceipt.domainVersionsBefore, {
    [`wallet:${owner.playerId}`]: 1,
    [`dragon:${dragonId}`]: 1,
    [`feedProgress:${owner.playerId}`]: 0,
    'projection:stats': 3,
    'projection:competition': 6,
  });
  assert.deepEqual(storedReceipt.domainVersionsAfter, {
    [`wallet:${owner.playerId}`]: 2,
    [`dragon:${dragonId}`]: 2,
    [`feedProgress:${owner.playerId}`]: 1,
    'projection:stats': 4,
    'projection:competition': 7,
  });

  const restored = await worker.fetch(new Request(`${URL}/api/player/core-state`, {
    headers: { cookie: `${COOKIE_NAME}=${owner.cookie}` },
  }), env);
  assert.equal(restored.status, 200);
  const result = await restored.json() as { coreState: { feedProgress: { totalFeeds: number; hearts: number; battlePassXp: number } } };
  assert.deepEqual(result.coreState.feedProgress, { totalFeeds: 1, hearts: 308, battlePassXp: 3, progressVersion: 1 });
  db.close();
});

test('feed intent local wallet and dragon CAS conflicts preserve the competing aggregate and roll back feed writes', async () => {
  for (const staleDomain of ['wallet', 'dragon'] as const) {
    const db = makeDatabase();
    const bootstrapEnv = makeEnv(makeD1(db));
    const owner = await createPlayer(bootstrapEnv, staleDomain === 'wallet' ? 918270033 : 918270034);
    const dragonId = String(db.prepare(
      'SELECT id FROM player_dragons WHERE player_id = ? AND slot_index = 0 LIMIT 1',
    ).get(owner.playerId)?.id);
    const env = makeEnv(makeD1(db, () => {
      if (staleDomain === 'wallet') {
        db.prepare('UPDATE player_wallets SET corn_units = corn_units - 1, wallet_version = wallet_version + 1 WHERE player_id = ?')
          .run(owner.playerId);
      } else {
        const currentPayload = JSON.parse(String(db.prepare(
          'SELECT payload_json FROM player_dragons WHERE player_id = ? AND id = ? LIMIT 1',
        ).get(owner.playerId, dragonId)?.payload_json)) as Record<string, unknown>;
        db.prepare('UPDATE player_dragons SET payload_json = ?, dragon_version = dragon_version + 1 WHERE player_id = ? AND id = ?')
          .run(JSON.stringify({ ...currentPayload, concurrentMarker: true }), owner.playerId, dragonId);
      }
    }));
    const operationId = `feed-stale-${staleDomain}-version-001`;
    const response = await feedRequest(env, owner.cookie, { operationId, expectedStateVersion: 0, dragonId });
    assert.equal(response.status, 409);
    assert.equal((await response.json() as { error: string }).error, 'state_conflict');
    assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get(owner.playerId)?.state_version ?? 0, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM player_feed_progress WHERE player_id = ?').get(owner.playerId)?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ? AND operation_id = ?').get(owner.playerId, operationId)?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ? AND operation_id = ?').get(owner.playerId, operationId)?.count, 0);
    if (staleDomain === 'wallet') {
      assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.corn_units, 479);
      assert.equal(db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.wallet_version, 2);
      assert.equal(db.prepare('SELECT dragon_version FROM player_dragons WHERE player_id = ? AND id = ?').get(owner.playerId, dragonId)?.dragon_version, 1);
    } else {
      assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.corn_units, 480);
      assert.equal(db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.wallet_version, 1);
      const preservedDragon = JSON.parse(String(db.prepare(
        'SELECT payload_json FROM player_dragons WHERE player_id = ? AND id = ? LIMIT 1',
      ).get(owner.playerId, dragonId)?.payload_json)) as { feedsProgress: number; concurrentMarker: boolean };
      assert.equal(db.prepare('SELECT dragon_version FROM player_dragons WHERE player_id = ? AND id = ?').get(owner.playerId, dragonId)?.dragon_version, 2);
      assert.equal(preservedDragon.feedsProgress, 0);
      assert.equal(preservedDragon.concurrentMarker, true);
    }
    db.close();
  }
});

test('feed intent rolls back an earlier stats projection when either projection CAS is stale', async () => {
  for (const staleSection of ['stats', 'competition'] as const) {
    const db = makeDatabase();
    const bootstrapEnv = makeEnv(makeD1(db));
    const owner = await createPlayer(bootstrapEnv, staleSection === 'stats' ? 918270035 : 918270036);
    const dragonId = String(db.prepare(
      'SELECT id FROM player_dragons WHERE player_id = ? AND slot_index = 0 LIMIT 1',
    ).get(owner.playerId)?.id);
    const sections = splitGameState(createInitialGameState());
    db.prepare('INSERT INTO player_state_sections (player_id, section_key, state_version, data_json) VALUES (?, \'stats\', 3, ?)')
      .run(owner.playerId, JSON.stringify(sections.stats));
    db.prepare('INSERT INTO player_state_sections (player_id, section_key, state_version, data_json) VALUES (?, \'competition\', 6, ?)')
      .run(owner.playerId, JSON.stringify(sections.competition));
    const env = makeEnv(makeD1(db, () => {
      db.prepare('UPDATE player_state_sections SET state_version = state_version + 1 WHERE player_id = ? AND section_key = ?')
        .run(owner.playerId, staleSection);
    }));
    const operationId = `feed-stale-projection-${staleSection}-001`;
    const response = await feedRequest(env, owner.cookie, { operationId, expectedStateVersion: 0, dragonId });
    assert.equal(response.status, 409);
    assert.equal((await response.json() as { error: string }).error, 'state_conflict');
    assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.corn_units, 480);
    assert.equal(db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.wallet_version, 1);
    assert.equal(db.prepare('SELECT dragon_version FROM player_dragons WHERE player_id = ? AND id = ?').get(owner.playerId, dragonId)?.dragon_version, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM player_feed_progress WHERE player_id = ?').get(owner.playerId)?.count, 0);
    assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get(owner.playerId)?.state_version ?? 0, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ? AND operation_id = ?').get(owner.playerId, operationId)?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ? AND operation_id = ?').get(owner.playerId, operationId)?.count, 0);
    assert.equal(db.prepare("SELECT state_version FROM player_state_sections WHERE player_id = ? AND section_key = 'stats'").get(owner.playerId)?.state_version, staleSection === 'stats' ? 4 : 3);
    assert.equal(db.prepare("SELECT state_version FROM player_state_sections WHERE player_id = ? AND section_key = 'competition'").get(owner.playerId)?.state_version, staleSection === 'competition' ? 7 : 6);
    const savedStats = JSON.parse(String(db.prepare("SELECT data_json FROM player_state_sections WHERE player_id = ? AND section_key = 'stats'").get(owner.playerId)?.data_json));
    assert.deepEqual(savedStats, sections.stats);
    db.close();
  }
});

test('feed intent grants the server-defined completion XP once at the level boundary', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const owner = await createPlayer(env, 918270024);
  const dragon = db.prepare(
    'SELECT id, payload_json FROM player_dragons WHERE player_id = ? ORDER BY slot_index LIMIT 1',
  ).get(owner.playerId) as { id: string; payload_json: string };
  const payload = JSON.parse(dragon.payload_json) as Record<string, unknown>;
  payload.feedsProgress = 99;
  db.prepare('UPDATE player_dragons SET payload_json = ? WHERE id = ?').run(JSON.stringify(payload), dragon.id);
  db.prepare(
    `INSERT INTO player_feed_progress (player_id, progress_version, total_feeds, hearts, battle_pass_xp)
     VALUES (?, 2, 8, 91, 67)`,
  ).run(owner.playerId);

  const response = await feedRequest(env, owner.cookie, {
    operationId: 'feed-level-boundary-0001', expectedStateVersion: 0, dragonId: dragon.id,
  });
  assert.equal(response.status, 200);
  const result = await response.json() as { receipt: { dragon: { feedsProgress: number; levelFeedsCompleted: boolean }; progress: { totalFeeds: number; hearts: number; battlePassXp: number } } };
  assert.equal(result.receipt.dragon.feedsProgress, 100);
  assert.equal(result.receipt.dragon.levelFeedsCompleted, true);
  assert.deepEqual(result.receipt.progress, { totalFeeds: 9, hearts: 99, battlePassXp: 100 });
  const savedProgress = db.prepare(
    'SELECT progress_version, total_feeds, hearts, battle_pass_xp FROM player_feed_progress WHERE player_id = ? LIMIT 1',
  ).get(owner.playerId) as { progress_version: number; total_feeds: number; hearts: number; battle_pass_xp: number };
  assert.deepEqual({ ...savedProgress }, { progress_version: 3, total_feeds: 9, hearts: 99, battle_pass_xp: 100 });
  db.close();
});

test('feed intent rolls back wallet, dragon, progress, state version, and receipt when a batch write fails', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const owner = await createPlayer(env, 918270025);
  const dragonId = String(db.prepare(
    'SELECT id FROM player_dragons WHERE player_id = ? ORDER BY slot_index LIMIT 1',
  ).get(owner.playerId)?.id);
  db.exec(`CREATE TRIGGER test_fail_feed_progress BEFORE INSERT ON player_feed_progress
    BEGIN SELECT RAISE(ABORT, 'test forced D1 batch failure'); END`);

  await assert.rejects(feedRequest(env, owner.cookie, {
    operationId: 'feed-batch-failure-0001', expectedStateVersion: 0, dragonId,
  }));
  assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ? LIMIT 1').get(owner.playerId)?.corn_units, 480);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ? LIMIT 1').get(owner.playerId)?.state_version ?? 0, 0);
  assert.equal(db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.wallet_version, 1);
  assert.equal(db.prepare('SELECT dragon_version FROM player_dragons WHERE player_id = ? AND id = ?').get(owner.playerId, dragonId)?.dragon_version, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ? AND reason = \'dragon feeding\'').get(owner.playerId)?.count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ? AND operation_id = ?').get(owner.playerId, 'feed-batch-failure-0001')?.count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM player_feed_progress WHERE player_id = ?').get(owner.playerId)?.count, 0);
  const payload = JSON.parse(String(db.prepare('SELECT payload_json FROM player_dragons WHERE player_id = ? AND id = ? LIMIT 1').get(owner.playerId, dragonId)?.payload_json)) as { feedsProgress: number };
  assert.equal(payload.feedsProgress, 0);
  db.close();
});

test('feed intent rejects a stale feed-progress CAS and rolls back every other domain write', async () => {
  const db = makeDatabase();
  const bootstrapEnv = makeEnv(makeD1(db));
  const owner = await createPlayer(bootstrapEnv, 918270032);
  const dragonId = String(db.prepare(
    'SELECT id FROM player_dragons WHERE player_id = ? AND slot_index = 0 LIMIT 1',
  ).get(owner.playerId)?.id);
  db.prepare(
    `INSERT INTO player_feed_progress (player_id, progress_version, total_feeds, hearts, battle_pass_xp)
     VALUES (?, 1, 0, 300, 0)`,
  ).run(owner.playerId);
  const env = makeEnv(makeD1(db, () => {
    db.prepare('UPDATE player_feed_progress SET progress_version = 2 WHERE player_id = ?').run(owner.playerId);
  }));

  const response = await feedRequest(env, owner.cookie, {
    operationId: 'feed-stale-progress-version-001', expectedStateVersion: 0, dragonId,
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { error: string }).error, 'state_conflict');
  assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.corn_units, 480);
  assert.equal(db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.wallet_version, 1);
  assert.equal(db.prepare('SELECT dragon_version FROM player_dragons WHERE player_id = ? AND id = ?').get(owner.playerId, dragonId)?.dragon_version, 1);
  assert.equal(db.prepare('SELECT progress_version FROM player_feed_progress WHERE player_id = ?').get(owner.playerId)?.progress_version, 2);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get(owner.playerId)?.state_version ?? 0, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ? AND reason = \'dragon feeding\'').get(owner.playerId)?.count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ? AND operation_id = ?').get(owner.playerId, 'feed-stale-progress-version-001')?.count, 0);
  const payload = JSON.parse(String(db.prepare(
    'SELECT payload_json FROM player_dragons WHERE player_id = ? AND id = ? LIMIT 1',
  ).get(owner.playerId, dragonId)?.payload_json)) as { feedsProgress: number };
  assert.equal(payload.feedsProgress, 0);
  db.close();
});

test('feed intent rejects a dragon in a slot beyond the three D1-supported open slots', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const owner = await createPlayer(env, 918270023);
  const dragonId = String(db.prepare(
    'SELECT id FROM player_dragons WHERE player_id = ? AND slot_index = 0 LIMIT 1',
  ).get(owner.playerId)?.id);
  db.prepare('UPDATE player_dragons SET slot_index = 3 WHERE player_id = ? AND id = ?').run(owner.playerId, dragonId);

  const response = await feedRequest(env, owner.cookie, {
    operationId: 'feed-locked-slot-0001', expectedStateVersion: 0, dragonId,
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { error: string }).error, 'locked_slot');
  assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ? LIMIT 1').get(owner.playerId)?.corn_units, 480);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ? AND reason = 'dragon feeding'").get(owner.playerId)?.count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ? AND operation_id = ?').get(owner.playerId, 'feed-locked-slot-0001')?.count, 0);
  db.close();
});

test('feed intent rejects vault and unclassified dragons without economic or progress writes', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  for (const [playerNumber, collectionKind, operationId] of [
    [918270030, 'CUSTOMIZED_VAULT', 'feed-vault-00001'],
    [918270031, 'UNCLASSIFIED', 'feed-unclassified-00001'],
  ] as const) {
    const owner = await createPlayer(env, playerNumber);
    const dragonId = String(db.prepare(
      'SELECT id FROM player_dragons WHERE player_id = ? AND slot_index = 0 LIMIT 1',
    ).get(owner.playerId)?.id);
    db.prepare(
      `UPDATE player_dragons
          SET collection_kind = ?, slot_index = NULL,
              collection_position = CASE WHEN ? = 'UNCLASSIFIED' THEN NULL ELSE collection_position END
        WHERE player_id = ? AND id = ?`,
    ).run(collectionKind, collectionKind, owner.playerId, dragonId);

    const response = await feedRequest(env, owner.cookie, {
      operationId, expectedStateVersion: 0, dragonId,
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json() as { error: string }).error, 'collection_not_roster');
    assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ? LIMIT 1').get(owner.playerId)?.corn_units, 480);
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ? AND reason = 'dragon feeding'").get(owner.playerId)?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ? AND operation_id = ?').get(owner.playerId, operationId)?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM player_feed_progress WHERE player_id = ?').get(owner.playerId)?.count, 0);
  }
  db.close();
});

test('feed intent rejects client reward claims, insufficient energy, and concurrent stale versions', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const owner = await createPlayer(env, 918270022);
  const dragonId = String(db.prepare(
    'SELECT id FROM player_dragons WHERE player_id = ? ORDER BY slot_index LIMIT 1',
  ).get(owner.playerId)?.id);
  const forged = await feedRequest(env, owner.cookie, {
    operationId: 'feed-forged-claim-0001', expectedStateVersion: 0, dragonId, isCrit: true,
  });
  assert.equal(forged.status, 400);

  db.prepare('UPDATE player_wallets SET corn_units = 0 WHERE player_id = ?').run(owner.playerId);
  const poor = await feedRequest(env, owner.cookie, {
    operationId: 'feed-no-energy-000001', expectedStateVersion: 0, dragonId,
  });
  assert.equal(poor.status, 422);
  assert.equal((await poor.json() as { error: string }).error, 'insufficient_energy');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ? AND currency_code = \'CORN\'').get(owner.playerId)?.count, 1);

  db.prepare('UPDATE player_wallets SET corn_units = 10 WHERE player_id = ?').run(owner.playerId);
  const attempts = await Promise.all([
    feedRequest(env, owner.cookie, { operationId: 'feed-race-operation-0001', expectedStateVersion: 0, dragonId }),
    feedRequest(env, owner.cookie, { operationId: 'feed-race-operation-0002', expectedStateVersion: 0, dragonId }),
  ]);
  assert.deepEqual(attempts.map((result) => result.status).sort(), [200, 409]);
  assert.equal(db.prepare('SELECT corn_units FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.corn_units, 9);
  assert.equal(db.prepare('SELECT state_version FROM player_state_meta WHERE player_id = ?').get(owner.playerId)?.state_version, 1);
  assert.equal(db.prepare('SELECT wallet_version FROM player_wallets WHERE player_id = ?').get(owner.playerId)?.wallet_version, 2);
  assert.equal(db.prepare('SELECT dragon_version FROM player_dragons WHERE player_id = ? AND id = ?').get(owner.playerId, dragonId)?.dragon_version, 2);
  assert.equal(db.prepare('SELECT progress_version FROM player_feed_progress WHERE player_id = ?').get(owner.playerId)?.progress_version, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM wallet_ledger WHERE player_id = ? AND currency_code = \'CORN\'').get(owner.playerId)?.count, 2);
  db.close();
});

test('player state API requires a session and returns safe default preferences only', async () => {
  const db = makeDatabase();
  const d1 = makeD1(db);
  const env = makeEnv(d1);
  const unauthenticated = await worker.fetch(new Request(`${URL}/api/player/state`), env);
  assert.equal(unauthenticated.status, 401);

  const { cookie } = await createPlayer(env, 918270001);
  const response = await worker.fetch(new Request(`${URL}/api/player/state`, {
    headers: { cookie: `${COOKIE_NAME}=${cookie}` },
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    stateVersion: 0,
    settings: {
      muted: false, hapticsEnabled: true, dragonMotionEnabled: false,
      notificationPrefs: { enabled: true, auctions: true, feeding: true, events: true, tasks: true },
    },
  });
  db.close();
});

test('preference save is versioned and idempotent and cannot write wallet state', async () => {
  const db = makeDatabase();
  const d1 = makeD1(db);
  const env = makeEnv(d1);
  const { playerId, cookie } = await createPlayer(env, 918270002);
  const body = {
    operationId: 'settings-operation-0001',
    expectedStateVersion: 0,
    preferences: {
      muted: true,
      hapticsEnabled: false,
      notificationPrefs: { enabled: false, auctions: true, feeding: false, events: true, tasks: false },
    },
  };
  const saved = await stateRequest(env, cookie, body);
  assert.equal(saved.status, 200);
  assert.deepEqual(await saved.json(), {
    ok: true,
    stateVersion: 1,
    settings: {
      muted: true, hapticsEnabled: false, dragonMotionEnabled: false,
      notificationPrefs: { enabled: false, auctions: true, feeding: false, events: true, tasks: false },
    },
    replayed: false,
  });

  const replay = await stateRequest(env, cookie, body);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), {
    ok: true,
    stateVersion: 1,
    settings: {
      muted: true, hapticsEnabled: false, dragonMotionEnabled: false,
      notificationPrefs: { enabled: false, auctions: true, feeding: false, events: true, tasks: false },
    },
    replayed: true,
  });
  assert.equal(Number((db.prepare("SELECT COUNT(*) AS n FROM operation_receipts WHERE player_id = ? AND operation_type = 'player.preferences.update'").get(playerId) as { n: number }).n), 1);
  const wallet = db.prepare('SELECT corn_units, stars_units FROM player_wallets WHERE player_id = ? LIMIT 1').get(playerId) as { corn_units: number; stars_units: number };
  assert.deepEqual({ ...wallet }, { corn_units: 480, stars_units: 12 });

  const attemptedWalletWrite = await stateRequest(env, cookie, {
    operationId: 'settings-operation-0002',
    expectedStateVersion: 1,
    preferences: { wallet: { corn: 999999 } },
  });
  assert.equal(attemptedWalletWrite.status, 400);
  assert.equal((await attemptedWalletWrite.json() as { error: string }).error, 'invalid_preferences');
  const invalidNotificationPreference = await stateRequest(env, cookie, {
    operationId: 'settings-invalid-notification-0001',
    expectedStateVersion: 1,
    preferences: { notificationPrefs: { events: 'yes', wallet: true } },
  });
  assert.equal(invalidNotificationPreference.status, 400);
  assert.equal((await invalidNotificationPreference.json() as { error: string }).error, 'invalid_preferences');

  const reorderedRetry = await stateRequest(env, cookie, {
    operationId: body.operationId,
    expectedStateVersion: body.expectedStateVersion,
    preferences: {
      notificationPrefs: { tasks: false, events: true, feeding: false, auctions: true, enabled: false },
      hapticsEnabled: false,
      muted: true,
    },
  });
  assert.equal(reorderedRetry.status, 200);
  assert.equal((await reorderedRetry.json() as { replayed: boolean }).replayed, true);
  assert.equal(Number((db.prepare('SELECT notification_events FROM player_settings WHERE player_id = ? LIMIT 1').get(playerId) as { notification_events: number }).notification_events), 1);
  db.close();
});

test('state version conflict and operation ID reuse are rejected without overwriting newer state', async () => {
  const db = makeDatabase();
  const d1 = makeD1(db);
  const env = makeEnv(d1);
  const { cookie } = await createPlayer(env, 918270003);
  const first = await stateRequest(env, cookie, {
    operationId: 'settings-operation-0003',
    expectedStateVersion: 0,
    preferences: { muted: true },
  });
  assert.equal(first.status, 200);

  const reused = await stateRequest(env, cookie, {
    operationId: 'settings-operation-0003',
    expectedStateVersion: 0,
    preferences: { muted: false },
  });
  assert.equal(reused.status, 409);
  assert.equal((await reused.json() as { error: string }).error, 'operation_id_reused');

  const conflict = await stateRequest(env, cookie, {
    operationId: 'settings-operation-0004',
    expectedStateVersion: 0,
    preferences: { hapticsEnabled: false },
  });
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), {
    ok: false,
    error: 'state_conflict',
    stateVersion: 1,
    settings: {
      muted: true, hapticsEnabled: true, dragonMotionEnabled: false,
      notificationPrefs: { enabled: true, auctions: true, feeding: true, events: true, tasks: true },
    },
  });
  db.close();
});

test('same-version concurrent updates allow exactly one writer and reject cross-origin writes', async () => {
  const db = makeDatabase();
  const d1 = makeD1(db);
  const env = makeEnv(d1);
  const { playerId, cookie } = await createPlayer(env, 918270004);
  const [left, right] = await Promise.all([
    stateRequest(env, cookie, {
      operationId: 'settings-concurrent-left',
      expectedStateVersion: 0,
      preferences: { muted: true },
    }),
    stateRequest(env, cookie, {
      operationId: 'settings-concurrent-right',
      expectedStateVersion: 0,
      preferences: { dragonMotionEnabled: true },
    }),
  ]);
  assert.deepEqual([left.status, right.status].sort(), [200, 409]);
  assert.equal(Number((db.prepare("SELECT COUNT(*) AS n FROM operation_receipts WHERE player_id = ? AND operation_type = 'player.preferences.update'").get(playerId) as { n: number }).n), 1);

  const crossOrigin = await stateRequest(env, cookie, {
    operationId: 'settings-cross-origin-0001',
    expectedStateVersion: 1,
    preferences: { muted: false },
  }, 'https://evil.example');
  assert.equal(crossOrigin.status, 403);
  db.close();
});


test('preference save rolls back watermark and receipt when the settings write is skipped', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const { playerId, cookie } = await createPlayer(env, 918270005);
  db.exec(`CREATE TRIGGER ignore_player_settings_insert
    BEFORE INSERT ON player_settings
    BEGIN SELECT RAISE(IGNORE); END;`);

  await assert.rejects(stateRequest(env, cookie, {
    operationId: 'settings-atomic-failure-0001',
    expectedStateVersion: 0,
    preferences: { muted: true },
  }));

  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM player_settings WHERE player_id = ?').get(playerId)?.count, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM player_state_meta WHERE player_id = ?').get(playerId)?.count, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM operation_receipts WHERE player_id = ? AND operation_type = 'player.preferences.update'").get(playerId)?.count, 0);
  db.close();
});

test('preference mutations advance the local settings version once and replay does not advance it', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const { playerId, cookie } = await createPlayer(env, 918270006);
  const firstBody = {
    operationId: 'settings-domain-version-0001',
    expectedStateVersion: 0,
    preferences: { muted: true },
  };

  const first = await stateRequest(env, cookie, firstBody);
  assert.equal(first.status, 200);
  assert.equal(db.prepare('SELECT settings_version FROM player_settings WHERE player_id = ?').get(playerId)?.settings_version, 1);
  const afterFirst = db.prepare('SELECT state_version, last_operation_id FROM player_state_meta WHERE player_id = ?')
    .get(playerId) as { state_version: number; last_operation_id: string };
  assert.equal(afterFirst.state_version, 1);
  assert.equal(afterFirst.last_operation_id, firstBody.operationId);
  const replay = await stateRequest(env, cookie, firstBody);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json() as { replayed: boolean }).replayed, true);
  assert.equal(db.prepare('SELECT settings_version FROM player_settings WHERE player_id = ?').get(playerId)?.settings_version, 1);
  const receipt = JSON.parse(String(db.prepare(
    'SELECT result_json FROM operation_receipts WHERE player_id = ? AND operation_id = ? LIMIT 1',
  ).get(playerId, firstBody.operationId)?.result_json)) as {
    payloadHash: string;
    result: { stateVersion: number; settingsVersion: number; settings: unknown };
  };
  const legacyReceipt = JSON.stringify({ ...receipt.result, payloadHash: receipt.payloadHash });
  db.prepare('UPDATE operation_receipts SET result_json = ? WHERE player_id = ? AND operation_id = ?')
    .run(legacyReceipt, playerId, firstBody.operationId);
  const legacyReplay = await stateRequest(env, cookie, firstBody);
  assert.equal(legacyReplay.status, 200);
  assert.equal((await legacyReplay.json() as { replayed: boolean }).replayed, true);
  assert.equal(db.prepare('SELECT settings_version FROM player_settings WHERE player_id = ?').get(playerId)?.settings_version, 1);

  const second = await stateRequest(env, cookie, {
    operationId: 'settings-domain-version-0002',
    expectedStateVersion: 1,
    preferences: { hapticsEnabled: false },
  });
  assert.equal(second.status, 200);
  assert.equal(db.prepare('SELECT settings_version FROM player_settings WHERE player_id = ?').get(playerId)?.settings_version, 2);
  db.close();
});
