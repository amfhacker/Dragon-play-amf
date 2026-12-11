import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const migration = readFileSync(
  new URL('../supabase/migrations/20261211000018_profile_identity_hardening.sql', import.meta.url),
  'utf8',
);

test('refreshes Telegram profile metadata on the profile resolved by stable Telegram ID', () => {
  assert.match(migration, /where telegram_user_id = p_telegram_user_id\s+for update/i);
  assert.match(
    migration,
    /update public\.profiles\s+set username = nullif\(left\(coalesce\(p_username, ''\), 64\), ''\)[\s\S]*?where id = v_profile_id;/i,
  );
  assert.match(migration, /return jsonb_build_object\('ok', true, 'profile_id', v_profile_id, 'binding', 'update'\)/i);
});

test('restricts direct client profile writes and makes profile and Telegram IDs immutable', () => {
  assert.match(migration, /revoke all on table public\.profiles from public, anon, authenticated/i);
  assert.match(migration, /grant select on table public\.profiles to authenticated/i);
  assert.match(migration, /new\.id is distinct from old\.id/i);
  assert.match(migration, /new\.telegram_user_id is distinct from old\.telegram_user_id/i);
});
