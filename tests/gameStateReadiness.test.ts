import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CORE_STATE_SUPPORTED_DOMAINS,
  GAME_STATE_RESTORE_GAPS,
  describeGameStateReadiness,
} from '../workers/api/db/gameStateReadiness.ts';

const allSectionNames = ['profile', 'eggs', 'content', 'market', 'alliance', 'competition', 'stats', 'settings'];

test('core-state cannot be promoted to a restorable GameState by client-like section snapshots', () => {
  const sections = Object.fromEntries(allSectionNames.map((sectionKey) => [sectionKey, {
    stateVersion: 1,
    schemaVersion: 1,
    data: { arbitrary: true, wallet: { cornUnits: 999999 }, owned: ['forged-dragon'] },
  }]));

  const readiness = describeGameStateReadiness(sections);

  assert.equal(readiness.status, 'partial');
  assert.deepEqual(readiness.supportedDomains, CORE_STATE_SUPPORTED_DOMAINS);
  assert.deepEqual(readiness.missingDomains, GAME_STATE_RESTORE_GAPS);
  assert.ok(readiness.missingDomains.length > 0);
});
