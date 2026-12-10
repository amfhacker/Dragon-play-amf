import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

test('social persistence is scoped to the signed Legacy session API', () => {
  const source = read('src/services/socialPersistenceService.ts');
  assert.match(source, /\/api\/legacy\/social-state/);
  assert.match(source, /authorization:\s*`Bearer \$\{session\.sessionToken\}`/);
  assert.doesNotMatch(source, /\.from\(['"]player_social_state['"]\)/);
  assert.doesNotMatch(source, /localStorage|sessionStorage/);
});

test('social state server derives player identity from signed session claims', () => {
  const source = read('server/legacySocialStateHandlers.ts');
  assert.match(source, /verifyPlayerAppSession/);
  assert.match(source, /verifyPlayerAppSession\(token\)\.sub/);
  assert.match(source, /playerId = sessionPlayerId\(req\)/);
  assert.doesNotMatch(source, /body\.playerId|body\.player_id/);
});

test('game controller no longer uses transient auction/alliance persistence as its save path', () => {
  const source = read('src/hooks/useGameController.ts');
  assert.doesNotMatch(source, /saveLocalAuctions\(/);
  assert.doesNotMatch(source, /saveLocalAlliances\(/);
  assert.doesNotMatch(source, /saveLocalAuctionMarkets\(/);
});
