import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker, { type Env } from '../workers/api/index.ts';
import type { D1Database, D1PreparedStatement, D1Result, D1Value } from '../workers/api/db/types.ts';
import { validateTelegramInitData } from '../workers/api/telegramAuth.ts';

const root = join(import.meta.dirname, '..');
const migration = [
  readFileSync(join(root, 'migrations/d1/0001_core.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0006_player_dragon_collection_kind.sql'), 'utf8'),
  readFileSync(join(root, 'migrations/d1/0007_player_dragon_collection_position.sql'), 'utf8'),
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

async function makeInitData(userJson: string, authDate = Math.floor(Date.now() / 1000)): Promise<string> {
  const params = new URLSearchParams({ auth_date: String(authDate), query_id: 'test-query', user: userJson });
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

function makeD1(db: DatabaseSync): D1Database {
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
        const result = db.prepare(query).run(...values as never[]);
        return { success: true, meta: { changes: Number(result.changes) } };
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

function makeEnv(db: D1Database, token = BOT_TOKEN): Env {
  return { DB: db, TELEGRAM_BOT_TOKEN: token, APP_ENV: 'test', ASSETS: { async fetch() { return new Response('asset'); } } };
}

async function bootstrap(env: Env, initData: string, extra: Record<string, unknown> = {}, origin = URL) {
  return worker.fetch(new Request(`${URL}/api/telegram/bootstrap`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ initData, ...extra }),
  }), env);
}

function cookieValue(setCookie: string | null): string {
  const match = setCookie?.match(new RegExp(`^${COOKIE_NAME}=([a-f0-9]{64});`));
  assert.ok(match, 'expected secure session cookie');
  return match[1];
}

test('valid Telegram initData is verified and a large Telegram ID remains exact text', async () => {
  const id = '9007199254740993123';
  const initData = await makeInitData(`{"id":${id},"first_name":"Synthetic","username":"tester","language_code":"ar"}`);
  const verified = await validateTelegramInitData(initData, BOT_TOKEN);
  assert.equal(verified.telegramUserId, id);
  assert.equal(verified.firstName, 'Synthetic');
  assert.equal(verified.username, 'tester');
  assert.equal(verified.languageCode, 'ar');
});

test('tampered, stale, future, duplicated, and missing Telegram fields are rejected', async () => {
  const now = Math.floor(Date.now() / 1000);
  const valid = await makeInitData('{"id":12345,"first_name":"Valid"}', now);
  const changed = valid.replace('Valid', 'Other');
  await assert.rejects(validateTelegramInitData(changed, BOT_TOKEN), { code: 'INVALID_HASH' });
  await assert.rejects(validateTelegramInitData(await makeInitData('{"id":12345,"first_name":"Old"}', now - 86401), BOT_TOKEN), { code: 'EXPIRED_INIT_DATA' });
  await assert.rejects(validateTelegramInitData(await makeInitData('{"id":12345,"first_name":"Future"}', now + 60), BOT_TOKEN), { code: 'EXPIRED_INIT_DATA' });
  await assert.rejects(validateTelegramInitData(valid, ''), { code: 'INVALID_BOT_TOKEN' });
  await assert.rejects(validateTelegramInitData('query_id=x&hash=a&hash=b', BOT_TOKEN), { code: 'MISSING_USER' });
  await assert.rejects(validateTelegramInitData(await makeInitData('{"first_name":"No ID"}', now), BOT_TOKEN), { code: 'MISSING_USER' });
  await assert.rejects(validateTelegramInitData(await makeInitData('{"metadata":{"id":12345},"first_name":"Nested only"}', now), BOT_TOKEN), { code: 'MISSING_USER' });
});

test('bootstrap creates one player, returns HttpOnly cookie, rotates sessions, ignores client identity, and guards admin', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const id = '9007199254740993';
  const initData = await makeInitData(`{"id":${id},"first_name":"Synthetic Player","username":"first"}`);

  const firstResponse = await bootstrap(env, initData, { playerId: 'attacker-chosen-id' });
  assert.equal(firstResponse.status, 200);
  const first = await firstResponse.json() as { player: { id: string; telegramUserId: string } };
  assert.equal(first.player.telegramUserId, id);
  assert.notEqual(first.player.id, 'attacker-chosen-id');
  assert.equal('token' in first, false);
  const firstToken = cookieValue(firstResponse.headers.get('set-cookie'));
  assert.match(firstResponse.headers.get('set-cookie') ?? '', /HttpOnly; Secure; SameSite=Lax/);
  const sessionRow = db.prepare('SELECT session_hash FROM player_sessions LIMIT 1').get() as { session_hash: string };
  assert.notEqual(sessionRow.session_hash, firstToken);

  const current = await worker.fetch(new Request(`${URL}/api/session`, {
    headers: { cookie: `${COOKIE_NAME}=${firstToken}` },
  }), env);
  assert.equal(current.status, 200);
  assert.equal((await current.json() as { player: { id: string } }).player.id, first.player.id);

  const adminDenied = await worker.fetch(new Request(`${URL}/api/admin/me`, {
    headers: { cookie: `${COOKIE_NAME}=${firstToken}` },
  }), env);
  assert.equal(adminDenied.status, 403);

  const secondInitData = await makeInitData(`{"id":${id},"first_name":"Renamed","username":"second"}`);
  const secondResponse = await bootstrap(env, secondInitData);
  assert.equal(secondResponse.status, 200);
  const second = await secondResponse.json() as { player: { id: string; username: string } };
  const secondToken = cookieValue(secondResponse.headers.get('set-cookie'));
  assert.equal(second.player.id, first.player.id);
  assert.equal(second.player.username, 'second');
  assert.notEqual(secondToken, firstToken);
  assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM players').get() as { n: number }).n), 1);
  assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM player_wallets').get() as { n: number }).n), 1);

  const previousSession = await worker.fetch(new Request(`${URL}/api/session`, {
    headers: { cookie: `${COOKIE_NAME}=${firstToken}` },
  }), env);
  assert.equal(previousSession.status, 401);
  const crossSiteLogout = await worker.fetch(new Request(`${URL}/api/session/logout`, {
    method: 'POST', headers: { origin: 'https://evil.example', cookie: `${COOKIE_NAME}=${secondToken}` },
  }), env);
  assert.equal(crossSiteLogout.status, 403);
  const logout = await worker.fetch(new Request(`${URL}/api/session/logout`, {
    method: 'POST', headers: { origin: URL, cookie: `${COOKIE_NAME}=${secondToken}` },
  }), env);
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie') ?? '', /Max-Age=0/);
  const loggedOut = await worker.fetch(new Request(`${URL}/api/session`, {
    headers: { cookie: `${COOKIE_NAME}=${secondToken}` },
  }), env);
  assert.equal(loggedOut.status, 401);
  db.close();
});

test('bootstrap rejects invalid initData, missing secret, oversized payload, foreign Origin, and wrong methods safely', async () => {
  const db = makeDatabase();
  const env = makeEnv(makeD1(db));
  const signed = await makeInitData('{"id":12345,"first_name":"Test"}');
  const tampered = `${signed.slice(0, -1)}${signed.endsWith('0') ? '1' : '0'}`;
  assert.equal((await bootstrap(env, tampered)).status, 401);
  assert.equal((await bootstrap(makeEnv(makeD1(db), ''), 'anything')).status, 503);
  const tooLarge = await worker.fetch(new Request(`${URL}/api/telegram/bootstrap`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: URL }, body: JSON.stringify({ initData: 'x'.repeat(17000) }),
  }), env);
  assert.equal(tooLarge.status, 413);
  const oversizedStream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ initData: 'x'.repeat(17000) })));
      controller.close();
    },
  });
  const streamedRequest = new Request(`${URL}/api/telegram/bootstrap`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: URL },
    body: oversizedStream,
    duplex: 'half',
  } as RequestInit & { duplex: 'half' });
  assert.equal(streamedRequest.headers.has('content-length'), false);
  assert.equal((await worker.fetch(streamedRequest, env)).status, 413);
  assert.equal((await bootstrap(env, signed, {}, 'https://evil.example')).status, 403);
  const wrongMethod = await worker.fetch(new Request(`${URL}/api/telegram/bootstrap`, { headers: { origin: URL } }), env);
  assert.equal(wrongMethod.status, 405);
  const noAuth = await worker.fetch(new Request(`${URL}/api/session`), env);
  assert.equal(noAuth.status, 401);
  db.close();
});

test('bootstrap refuses a closed player and does not reopen or update that account', async () => {
  const db = makeDatabase();
  const d1 = makeD1(db);
  db.prepare("INSERT INTO players (id, telegram_user_id, first_name, status) VALUES ('closed-player', '7123456789', 'Original', 'CLOSED')").run();
  const initData = await makeInitData('{"id":7123456789,"first_name":"Attacker Update"}');
  const response = await bootstrap(makeEnv(d1), initData);
  assert.equal(response.status, 403);
  const player = db.prepare("SELECT id, first_name, status FROM players WHERE telegram_user_id='7123456789'").get() as { id: string; first_name: string; status: string };
  assert.equal(player.id, 'closed-player');
  assert.equal(player.first_name, 'Original');
  assert.equal(player.status, 'CLOSED');
  db.close();
});
