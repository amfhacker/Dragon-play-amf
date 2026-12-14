import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialGameState } from '../src/data/gameData.ts';
import { isCanonicalPlayerSection } from '../workers/api/db/playerSectionSchemas.ts';
import {
  mergeGameStateSections,
  splitGameState,
  type RelationalSectionKey,
  type RelationalSectionRow,
} from '../src/services/relationalStateSections.ts';

test('splits GameState into eight independently persisted sections', () => {
  const state = createInitialGameState();
  const sections = splitGameState(state);

  assert.deepEqual(Object.keys(sections).sort(), [
    'alliance', 'competition', 'content', 'eggs', 'market', 'profile', 'settings', 'stats',
  ]);
  assert.equal((sections.profile.username as string), state.username);
  assert.deepEqual(sections.eggs.grid, state.grid);
  assert.deepEqual((sections.alliance.pack), state.pack);
});

test('profile, eggs, and settings validators accept their actual splitGameState output', () => {
  const sections = splitGameState(createInitialGameState());

  assert.equal(isCanonicalPlayerSection('profile', sections.profile), true);
  assert.equal(isCanonicalPlayerSection('eggs', sections.eggs), true);
  assert.equal(isCanonicalPlayerSection('settings', sections.settings), true);
  assert.equal(Object.hasOwn(sections.settings, 'wallet'), false);
  assert.equal(isCanonicalPlayerSection('settings', { ...sections.settings, wallet: { connected: true } }), false);
  assert.equal(isCanonicalPlayerSection('stats', sections.stats), false);
});

test('merges persisted sections back into a base GameState', () => {
  const state = createInitialGameState();
  const merged = mergeGameStateSections(state, {
    profile: { username: 'Relational Player' },
    settings: { muted: true },
  });

  assert.equal(merged.username, 'Relational Player');
  assert.equal(merged.muted, true);
  assert.deepEqual(merged.grid, state.grid);
});

test('merge ignores fields outside each section and cannot override currency or wallet connector state', () => {
  const state = createInitialGameState();
  const originalWallet = { ...state.wallet };
  const merged = mergeGameStateSections(state, {
    profile: { username: 'Relational Player', corn: 999999 },
    settings: { muted: true, corn: 888888, wallet: { connected: true, address: 'untrusted' } },
  });

  assert.equal(merged.username, 'Relational Player');
  assert.equal(merged.muted, true);
  assert.equal(merged.corn, state.corn);
  assert.deepEqual(merged.wallet, originalWallet);
});

test('restores a complete GameState from all eight persisted relational section rows', () => {
  const state = createInitialGameState();
  const sections = splitGameState(state);
  const rows = (Object.keys(sections) as RelationalSectionKey[]).map((section_key) => ({
    section_key,
    state_version: 7,
    data: sections[section_key],
  })) satisfies RelationalSectionRow[];

  const restored = mergeGameStateSections(
    state,
    Object.fromEntries(rows.map((row) => [row.section_key, row.data])),
  );

  assert.deepEqual(
    JSON.parse(JSON.stringify(splitGameState(restored))),
    JSON.parse(JSON.stringify(sections)),
  );
});
