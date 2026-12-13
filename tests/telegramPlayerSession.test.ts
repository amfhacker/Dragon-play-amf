import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createTelegramPlayerSessionHandler } from '../server/telegramPlayerSessionHandlers.ts';
import { verifyPlayerAppSession } from '../server/playerAppSession.ts';

const BOT_TOKEN = '123456:TEST_BOT_TOKEN';
const EXISTING_PROFILE = '4f8e6d23-b627-4b8f-b34f-4f4b07f86f42';
const NEW_AUTH_USER = '6d2929ba-5bb1-48f1-9a93-c6f04f45fb90';

function makeInitData(userId: number, username = 'dragon_player'): string {
  const fields = {
    auth_date: String(Math.floor(Date.now() / 1000) - 10),
    user: JSON.stringify({ id: userId, first_name: '❀.ارحمك❀. *ليـٌِـٌٌِـωํh๋α์τ็ٌِـٌِـٌٌِـٌِش*', last_name: '👾 AMF⚛✑✇', username, language_code: 'ar' }),
  };
  const dataCheckString = Object.entries(fields)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  return new URLSearchParams({ ...fields, hash }).toString();
}

function tamperInitData(initData: string): string {
  const params = new URLSearchParams(initData);
  const hash = params.get('hash') ?? '';
  params.set('hash', `${hash.startsWith('0') ? '1' : '0'}${hash.slice(1)}`);
  return params.toString();
}

function responseRecorder() {
  const result: { statusCode: number; payload: unknown } = { statusCode: 200, payload: null };
  return {
    result,
    res: {
      status(code: number) { result.statusCode = code; return this; },
      json(payload: unknown) { result.payload = payload; return this; },
    },
  };
}

function configureSigningSecret() {
  process.env.TELEGRAM_SESSION_SIGNING_SECRET = 'test-only-player-signing-secret';
}

test('returning Telegram identity resolves the same durable profile on a fresh device without new anonymous Auth', async () => {
  configureSigningSecret();
  let authLookups = 0;
  const rpcCalls: unknown[] = [];
  const supabase = {
    async rpc(name: string, args: unknown) {
      rpcCalls.push({ name, args });
      return { data: { ok: true, profile_id: EXISTING_PROFILE, binding: 'update' }, error: null };
    },
    auth: { async getUser() { authLookups += 1; throw new Error('must not be called for returning Telegram identity'); } },
  } as unknown as SupabaseClient;
  const handler = createTelegramPlayerSessionHandler({ supabase, botToken: BOT_TOKEN });
  const { res, result } = responseRecorder();
  await handler({ method: 'POST', body: { initData: makeInitData(987654321, 'renamed_player') } }, res);

  assert.equal(result.statusCode, 200);
  assert.equal(rpcCalls.length, 1);
  assert.equal(authLookups, 0);
  const firstCallArgs = (rpcCalls[0] as { args: Record<string, unknown> }).args;
  assert.equal(firstCallArgs.p_telegram_user_id, 987654321);
  assert.equal(firstCallArgs.p_username, 'renamed_player');
  assert.equal(firstCallArgs.p_first_name, '❀.ارحمك❀. *ليـٌِـٌٌِـωํh๋α์τ็ٌِـٌِـٌٌِـٌِش*');
  assert.equal(firstCallArgs.p_last_name, '👾 AMF⚛✑✇');
  assert.equal(firstCallArgs.p_language_code, 'ar');
  const payload = result.payload as { profileId: string; binding: string; displayName: string; sessionToken: string };
  assert.equal(payload.profileId, EXISTING_PROFILE);
  assert.equal(payload.binding, 'update');
  assert.equal(payload.displayName, '❀.ارحمك❀. *ليـٌِـٌٌِـωํh๋α์τ็ٌِـٌِـٌٌِـٌِش* 👾 AMF⚛✑✇');
  const claims = verifyPlayerAppSession(payload.sessionToken);
  assert.equal(claims.sub, EXISTING_PROFILE);
  assert.equal(claims.tgid, '987654321');
});

test('new Telegram identity requires validated Auth then creates one durable profile', async () => {
  configureSigningSecret();
  const calls: Array<Record<string, unknown>> = [];
  let authLookups = 0;
  const supabase = {
    async rpc(_name: string, args: Record<string, unknown>) {
      calls.push(args);
      if (args.p_auth_user_id === null) return { data: { ok: true, needs_auth: true }, error: null };
      return { data: { ok: true, profile_id: NEW_AUTH_USER, binding: 'create' }, error: null };
    },
    auth: {
      async getUser(token: string) {
        authLookups += 1;
        assert.equal(token, 'valid-supabase-access-token');
        return { data: { user: { id: NEW_AUTH_USER } }, error: null };
      },
    },
  } as unknown as SupabaseClient;
  const handler = createTelegramPlayerSessionHandler({ supabase, botToken: BOT_TOKEN });
  const { res, result } = responseRecorder();
  await handler({
    method: 'POST',
    body: { initData: makeInitData(123456789) },
    headers: { authorization: 'Bearer valid-supabase-access-token' },
  }, res);

  assert.equal(result.statusCode, 200);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].p_auth_user_id, null);
  assert.equal(calls[1].p_auth_user_id, NEW_AUTH_USER);
  for (const call of calls) {
    assert.equal(call.p_username, 'dragon_player');
    assert.equal(call.p_first_name, '❀.ارحمك❀. *ليـٌِـٌٌِـωํh๋α์τ็ٌِـٌِـٌٌِـٌِش*');
    assert.equal(call.p_last_name, '👾 AMF⚛✑✇');
    assert.equal(call.p_language_code, 'ar');
  }
  assert.equal(authLookups, 1);
  const payload = result.payload as { profileId: string; binding: string; sessionToken: string };
  assert.equal(payload.profileId, NEW_AUTH_USER);
  assert.equal(payload.binding, 'create');
  assert.equal(verifyPlayerAppSession(payload.sessionToken).sub, NEW_AUTH_USER);
});

test('new Telegram identity without Supabase Auth session does not create a profile', async () => {
  const supabase = {
    async rpc() { return { data: { ok: true, needs_auth: true }, error: null }; },
    auth: { async getUser() { throw new Error('must not be called'); } },
  } as unknown as SupabaseClient;
  const handler = createTelegramPlayerSessionHandler({ supabase, botToken: BOT_TOKEN });
  const { res, result } = responseRecorder();
  await handler({ method: 'POST', body: { initData: makeInitData(44221100) } }, res);
  assert.equal(result.statusCode, 428);
  assert.deepEqual(result.payload, { ok: false, code: 'SUPABASE_AUTH_REQUIRED' });
});

test('missing or modified Telegram initData is rejected before any Supabase lookup or write', async () => {
  configureSigningSecret();
  let rpcCalls = 0;
  let authLookups = 0;
  const supabase = {
    async rpc() { rpcCalls += 1; throw new Error('must not reach profile resolution'); },
    auth: { async getUser() { authLookups += 1; throw new Error('must not reach Auth lookup'); } },
  } as unknown as SupabaseClient;
  const handler = createTelegramPlayerSessionHandler({ supabase, botToken: BOT_TOKEN });

  const missing = responseRecorder();
  await handler({ method: 'POST', body: {} }, missing.res);
  assert.equal(missing.result.statusCode, 400);
  assert.deepEqual(missing.result.payload, { ok: false, code: 'MISSING_TELEGRAM_INIT_DATA' });

  const tampered = responseRecorder();
  await handler({ method: 'POST', body: { initData: tamperInitData(makeInitData(44221100)) } }, tampered.res);
  assert.equal(tampered.result.statusCode, 401);
  assert.deepEqual(tampered.result.payload, { ok: false, code: 'INVALID_HASH' });
  assert.equal(rpcCalls, 0);
  assert.equal(authLookups, 0);
});
