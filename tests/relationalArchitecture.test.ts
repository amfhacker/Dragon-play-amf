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

test('the game controller restores canonical D1 state first and never hydrates a client snapshot', () => {
  const source = read('src/hooks/useGameController.ts');
  assert.doesNotMatch(source, /getRelationalGameService/);
  assert.doesNotMatch(source, /relationalGameService\.saveCore/);
  assert.doesNotMatch(source, /relationalGameService\.saveMissions/);
  assert.match(source, /readReadyPlayerCoreState\(\)/);
  assert.match(source, /restoreReadyWorkerGameState\(coreStateResult\)/);
  assert.match(source, /setCloudStateReadiness\('d1-partial'\)/);
  assert.doesNotMatch(source, /readWorkerGameSnapshot\(\)/);
});

test('health metadata does not advertise removed local persistence', () => {
  const source = read('server.ts');
  assert.doesNotMatch(source, /storage:\s*['"]localStorage['"]/);
  assert.doesNotMatch(source, /adChainStorage:\s*['"]sqlite['"]/);
});
