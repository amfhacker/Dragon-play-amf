import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const projectRoot = join(import.meta.dirname, '..');
const read = (relativePath: string) => readFileSync(join(projectRoot, relativePath), 'utf8');

test('Telegram bootstrap initializes only the relational player wallet', () => {
  const source = read('server/telegramServerlessHandlers.ts');
  assert.doesNotMatch(source, /from\('wallets'\)/);
  assert.match(source, /from\('player_wallets'\)/);
});

test('legacy wallets table has an explicit removal migration', () => {
  const migration = read('supabase/migrations/202612060001_drop_legacy_wallets.sql');
  assert.match(migration, /drop\s+table\s+if\s+exists\s+public\.wallets/i);
});

test('the game controller delegates a save to the development D1 snapshot service', () => {
  const source = read('src/hooks/useGameController.ts');
  assert.doesNotMatch(source, /getRelationalGameService/);
  assert.doesNotMatch(source, /relationalGameService\.saveCore/);
  assert.doesNotMatch(source, /relationalGameService\.saveMissions/);
  assert.match(source, /saveWorkerGameSnapshot\(snapshot, cloudStateVersionRef\.current\)/);
  assert.match(source, /readWorkerGameSnapshot\(\)/);
});

test('health metadata does not advertise removed local persistence', () => {
  const source = read('server.ts');
  assert.doesNotMatch(source, /storage:\s*['"]localStorage['"]/);
  assert.doesNotMatch(source, /adChainStorage:\s*['"]sqlite['"]/);
});
