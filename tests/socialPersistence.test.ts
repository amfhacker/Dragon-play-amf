import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

test('social persistence uses the cloud player_social_state table', () => {
  const source = read('src/services/socialPersistenceService.ts');
  assert.match(source, /from\(['"]player_social_state['"]\)/);
  assert.doesNotMatch(source, /localStorage|sessionStorage/);
});

test('game controller no longer uses transient auction/alliance persistence as its save path', () => {
  const source = read('src/hooks/useGameController.ts');
  assert.doesNotMatch(source, /saveLocalAuctions\(/);
  assert.doesNotMatch(source, /saveLocalAlliances\(/);
  assert.doesNotMatch(source, /saveLocalAuctionMarkets\(/);
});
