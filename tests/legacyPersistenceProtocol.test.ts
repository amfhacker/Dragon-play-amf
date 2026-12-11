import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInitialGameState } from '../src/data/gameData.ts';
import { isCompleteLegacySnapshot, normalizeManifestVersion } from '../server/legacyPlayerStateHandlers.ts';
import { createLegacyPlayerStateApiService } from '../src/services/legacyPlayerStateApiService.ts';
import { normalizeCloudGameState, writeCompactedSave } from '../src/engine/storage.ts';
import type { LegacyTelegramSession } from '../src/services/legacyTelegramSession.ts';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const profileId = '4f8e6d23-b627-4b8f-b34f-4f4b07f86f42';
const session: LegacyTelegramSession = {
  profileId,
  binding: 'update',
  displayName: 'Player One',
  sessionToken: 'signed-session-token',
  expiresAt: Date.now() + 3600_000,
};

function apiWith(fetcher: typeof fetch) {
  return createLegacyPlayerStateApiService(() => session, fetcher);
}

test('game initializer yields a complete snapshot and partial saves fail closed', () => {
  const state = createInitialGameState();
  assert.equal(isCompleteLegacySnapshot(state), true);
  const partial = { username: state.username, corn: state.corn, ducks: state.ducks };
  assert.equal(isCompleteLegacySnapshot(partial), false);
  assert.equal(isCompleteLegacySnapshot({ ...state, ducks: [] }), false);
});

test('cloud compaction preserves the required settings wallet and repairs older snapshots missing it', () => {
  const state = createInitialGameState();
  const compacted = writeCompactedSave(state);
  assert.equal(isCompleteLegacySnapshot(compacted), true);
  assert.deepEqual(compacted.wallet, state.wallet);

  const legacyWithoutWallet = { ...state, wallet: undefined } as unknown as Parameters<typeof normalizeCloudGameState>[0];
  const normalized = normalizeCloudGameState(legacyWithoutWallet);
  assert.equal(isCompleteLegacySnapshot(normalized), true);
  assert.deepEqual(normalized.wallet, createInitialGameState().wallet);
});

test('manifest bigint versions returned as strings normalize correctly', () => {
  assert.equal(normalizeManifestVersion('0'), 0);
  assert.equal(normalizeManifestVersion('12'), 12);
  assert.equal(normalizeManifestVersion('1.5'), null);
  assert.equal(normalizeManifestVersion('9007199254740992'), null);
  assert.equal(normalizeManifestVersion(-1), null);
});

test('Legacy state API binds profile to the signed session and sends optimistic version', async () => {
  const state = createInitialGameState();
  let requestedUrl = '';
  let options: RequestInit | undefined;
  const service = apiWith(async (input, init) => {
    requestedUrl = String(input);
    options = init;
    return new Response(JSON.stringify({ ok: true, result: { kind: 'saved', stateVersion: 3 } }), { status: 200 });
  });
  const result = await service.save(profileId, state, 2);
  assert.deepEqual(result, { kind: 'saved', stateVersion: 3 });
  assert.equal(requestedUrl, '/api/legacy/player-state');
  assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer signed-session-token');
  assert.deepEqual(JSON.parse(String(options?.body)), {
    state,
    expectedVersion: 2,
  });
});

test('Legacy state API surfaces network failure so caller can retain dirty unsaved state', async () => {
  const service = apiWith(async () => { throw new TypeError('network offline'); });
  await assert.rejects(service.save(profileId, createInitialGameState(), 0), /network offline/);
});

test('Legacy state API returns optimistic concurrency conflict rather than claiming a save', async () => {
  const service = apiWith(async () => new Response(JSON.stringify({
    ok: true,
    result: { kind: 'conflict', gameState: null, stateVersion: 9 },
  }), { status: 200 }));
  assert.deepEqual(await service.save(profileId, createInitialGameState(), 8), {
    kind: 'conflict', gameState: null, stateVersion: 9,
  });
});

test('Legacy API refuses a different profile id even if a session exists', async () => {
  let called = false;
  const service = apiWith(async () => {
    called = true;
    return new Response('{}');
  });
  assert.deepEqual(await service.save('different-profile-id', createInitialGameState(), 0), {
    kind: 'unavailable', reason: 'NO_CLIENT',
  });
  assert.equal(called, false);
});

test('root migration versions match the observed production ledger', () => {
  const expected = [
    '20261201213348', '20261202000515', '20261202001052', '20261204171219',
    '20261204173806', '20261204180212', '20261205211633', '20261205211756',
    '20261210003320', '20261210004233', '20261211000018',
  ].sort();
  const actual = readdirSync(join(root, 'supabase/migrations'))
    .filter((name) => /^\d{14}_.*\.sql$/.test(name))
    .map((name) => name.slice(0, 14))
    .sort();
  assert.deepEqual(actual, expected);
});

test('guarded-save migration validates outer payload types and delegates to the implementation', () => {
  const sql = read('supabase/migrations/20261210004233_telegram_player_state_guarded_save.sql');
  assert.match(sql, /rename to save_legacy_player_state_atomic_impl/i);
  assert.match(sql, /jsonb_typeof\(p_snapshot->'ducks'\) is distinct from 'array'/i);
  assert.match(sql, /return public\.save_legacy_player_state_atomic_impl\(/i);
  assert.match(sql, /grant execute on function public\.save_legacy_player_state_atomic\([\s\S]*?to service_role/i);
});

test('atomic SQL serializes same-player saves and writes snapshot, relational rows and manifest in one RPC', () => {
  const sql = read('supabase/migrations/20261210003320_telegram_player_state_atomic.sql');
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\(p_player_id::text, 0\)\)/);
  assert.match(sql, /p_expected_version <> v_current_version/);
  assert.match(sql, /insert into public\.player_state_manifests[\s\S]*?p_snapshot/);
  assert.match(sql, /delete from public\.player_state_sections[\s\S]*?insert into public\.player_state_sections/);
  assert.match(sql, /delete from public\.player_missions pm[\s\S]*?insert into public\.player_missions/);
  assert.doesNotMatch(sql, /insert into public\.missions\s*\(/i);
});

test('existing incomplete profiles are marked incomplete and cannot be initialized by a later partial save', () => {
  const sql = read('supabase/migrations/20261210003320_telegram_player_state_atomic.sql');
  assert.match(sql, /count\(s\.section_key\) = 8/);
  assert.match(sql, /if not v_manifest\.complete or v_manifest\.section_count <> 8 then/);
  assert.match(sql, /return jsonb_build_object\('kind', 'incomplete'/);
  assert.match(sql, /pending_initial_save/);
  assert.match(sql, /and not exists \(select 1 from public\.dragons d where d\.player_id = p_player_id\)/);
  assert.match(sql, /jsonb_typeof\(p_snapshot->'eggQueue'\) is distinct from 'array'/);
  assert.match(sql, /not \(p_wallet \?& array\['corn','stars','amf'\]\)/);
});

test('Telegram profile resolution prefers existing Telegram profile and creates new profile only after Auth validation', () => {
  const sql = read('supabase/migrations/20261210003320_telegram_player_state_atomic.sql');
  const existingCheck = sql.indexOf('where telegram_user_id = p_telegram_user_id');
  const createCheck = sql.indexOf('if p_auth_user_id is null then');
  assert.ok(existingCheck >= 0 && existingCheck < createCheck);
  assert.match(sql, /if p_auth_user_id is null then\s+return jsonb_build_object\('ok', true, 'needs_auth', true\)/);
  assert.match(sql, /on conflict \(telegram_user_id\) do nothing/);
});
