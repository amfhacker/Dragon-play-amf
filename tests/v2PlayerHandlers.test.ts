import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { handleV2PlayerOperationWithClient, type V2Request, type V2Response } from '../server/v2/playerHandlers.ts';

function makeResponse() {
  const result: { statusCode?: number; body?: unknown } = {};
  const response: V2Response = {
    status(code) { result.statusCode = code; return response; },
    json(body) { result.body = body; return response; },
  };
  return { response, result };
}

function makeClient(options: { user?: string; rpcData?: unknown; rpcError?: { message: string } } = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client = {
    auth: { getUser: async (token: string) => token === 'valid-token' && options.user
      ? { data: { user: { id: options.user } }, error: null }
      : { data: { user: null }, error: new Error('invalid') } },
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return { data: options.rpcData ?? { operationId: args.p_operation_id, stateVersion: 1, delta: { missionId: 'dt_login' } }, error: options.rpcError ?? null };
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

function request(overrides: Partial<V2Request> = {}): V2Request {
  return {
    method: 'POST',
    headers: { authorization: 'Bearer valid-token', 'x-request-id': 'req_test_0001' },
    body: { operationId: 'op_test_0001', type: 'mission.daily_login.claim', payload: {}, expectedStateVersion: 0 },
    ...overrides,
  };
}

test('V2 daily reward delegates the authenticated profile and operation to one atomic RPC', async () => {
  const { client, calls } = makeClient({ user: 'profile-123' });
  const { response, result } = makeResponse();
  await handleV2PlayerOperationWithClient(request(), response, client);
  assert.equal(result.statusCode, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'v2_player_operation');
  assert.equal(calls[0].args.p_profile_id, 'profile-123');
  assert.equal(calls[0].args.p_operation_type, 'mission.daily_login.claim');
  assert.equal((result.body as { ok: boolean }).ok, true);
});

test('V2 operations reject invalid sessions without calling the RPC', async () => {
  const { client, calls } = makeClient();
  const { response, result } = makeResponse();
  await handleV2PlayerOperationWithClient(request(), response, client);
  assert.equal(result.statusCode, 401);
  assert.equal(calls.length, 0);
});

test('V2 operations do not allow clients to submit an unimplemented economic operation', async () => {
  const { client, calls } = makeClient({ user: 'profile-123' });
  const { response, result } = makeResponse();
  await handleV2PlayerOperationWithClient(request({ body: { operationId: 'op_test_0001', type: 'wallet.credit', payload: { amount: 999999 }, expectedStateVersion: 0 } }), response, client);
  assert.equal(result.statusCode, 422);
  assert.equal(calls.length, 0);
});

test('V2 RPC state conflicts are returned as HTTP 409 and are not presented as success', async () => {
  const { client } = makeClient({ user: 'profile-123', rpcData: { ok: false, code: 'STATE_VERSION_CONFLICT', stateVersion: 3 } });
  const { response, result } = makeResponse();
  await handleV2PlayerOperationWithClient(request(), response, client);
  assert.equal(result.statusCode, 409);
  assert.equal((result.body as { code: string }).code, 'STATE_VERSION_CONFLICT');
});

test('V2 operation idempotency-key reuse is rejected with conflict', async () => {
  const { client } = makeClient({ user: 'profile-123', rpcError: { message: 'OPERATION_ID_REUSED' } });
  const { response, result } = makeResponse();
  await handleV2PlayerOperationWithClient(request(), response, client);
  assert.equal(result.statusCode, 409);
  assert.equal((result.body as { code: string }).code, 'OPERATION_ID_REUSED');
});

test('V2 economy migration keeps reward, ledger, version, and receipt inside one server-only transaction', () => {
  const migration = readFileSync(resolve(process.cwd(), 'supabase/migrations/v2/202612100001_v2_daily_login_economy.sql'), 'utf8');
  assert.match(migration, /'dt_login'.*140/s);
  assert.match(migration, /create table if not exists v2\.wallet_ledger/);
  assert.match(migration, /primary key \(profile_id, mission_id, claim_date\)/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /for update/);
  assert.match(migration, /insert into v2\.player_operations/);
  assert.match(migration, /update v2\.player_state_versions/);
  assert.match(migration, /revoke all on function public\.v2_player_operation.*from public, anon, authenticated/s);
  assert.match(migration, /grant execute on function public\.v2_player_operation.*to service_role/s);
});
