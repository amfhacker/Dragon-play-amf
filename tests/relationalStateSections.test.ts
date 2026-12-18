import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialGameState } from '../src/data/gameData.ts';
import type { GameState } from '../src/types/game.ts';
import { isCanonicalPlayerSection } from '../workers/api/db/playerSectionSchemas.ts';
import {
  eggBoardReadResultToSection,
  mergeGameStateSections,
  splitGameState,
  type RelationalSectionKey,
  type RelationalSectionRow,
} from '../src/services/relationalStateSections.ts';

test('splits GameState into eight independently persisted sections', () => {
  const state = createInitialGameState();
  state.grid[0] = { ...state.grid[0], justMerged: true };
  const sections = splitGameState(state);

  assert.deepEqual(Object.keys(sections).sort(), [
    'alliance', 'competition', 'content', 'eggs', 'market', 'profile', 'settings', 'stats',
  ]);
  assert.equal((sections.profile.username as string), state.username);
  assert.deepEqual(sections.eggs.grid, state.grid.map(({ justMerged: _justMerged, ...cell }) => cell));
  assert.equal(Object.hasOwn((sections.eggs.grid as Record<string, unknown>[])[0], 'justMerged'), false);
  assert.equal(state.grid[0].justMerged, true);
  assert.deepEqual((sections.alliance.pack), state.pack);
});

test('all eight canonical section validators accept actual splitGameState output and reject malformed data', () => {
  const sections = splitGameState(createInitialGameState());

  for (const section of ['profile', 'eggs', 'content', 'market', 'alliance', 'competition', 'stats', 'settings'] as const) {
    assert.equal(isCanonicalPlayerSection(section, sections[section]), true, `${section} should match its canonical contract`);
  }
  assert.equal(Object.hasOwn(sections.settings, 'wallet'), false);
  assert.equal(isCanonicalPlayerSection('settings', { ...sections.settings, wallet: { connected: true } }), false);
  assert.equal(isCanonicalPlayerSection('content', { ...sections.content, unexpected: true }), false);
  assert.equal(isCanonicalPlayerSection('alliance', { ...sections.alliance, extra: true }), false);
  assert.equal(isCanonicalPlayerSection('alliance', {
    pack: { ...(sections.alliance.pack as Record<string, unknown>), techLevels: { tech_rally_capacity: 'invalid' } },
  }), false);
  assert.equal(isCanonicalPlayerSection('stats', {
    ...sections.stats,
    dailyTasks: [{ id: 'bad', progress: 'not-a-number' }],
  }), false);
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

test('round-trips a local GameState fixture through all eight section mappings (not a D1 restore)', () => {
  const state = createInitialGameState();
  state.grid[0] = { ...state.grid[0], justMerged: true };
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

  assert.equal(state.grid[0].justMerged, true);
  assert.equal(Object.hasOwn(restored.grid[0], 'justMerged'), false);
  assert.deepEqual(
    JSON.parse(JSON.stringify(splitGameState(restored))),
    JSON.parse(JSON.stringify(sections)),
  );
});

test('egg-board adapter emits only canonical eggs data from a ready snapshot', () => {
  const state = createInitialGameState();
  const eggs = splitGameState(state).eggs;
  const result = eggBoardReadResultToSection({
    status: 'ready',
    reasons: [],
    snapshot: {
      schemaVersion: 1,
      boardVersion: 2,
      updatedAt: 1700000000000,
      breedingEggs: eggs.breedingEggs as number,
      luckyBreedingEggs: eggs.luckyBreedingEggs as NonNullable<GameState['luckyBreedingEggs']>,
      grid: eggs.grid as GameState['grid'],
      eggQueue: eggs.eggQueue as GameState['eggQueue'],
    },
  });
  assert.deepEqual(result, eggs);
  assert.equal(isCanonicalPlayerSection('eggs', result), true);

  assert.equal(eggBoardReadResultToSection({
    status: 'partial', reasons: ['missing-board'], snapshot: null,
  }), null);
  assert.equal(eggBoardReadResultToSection({
    status: 'ready', reasons: [], snapshot: {
      schemaVersion: 1,
      boardVersion: 2,
      updatedAt: 1700000000000,
      breedingEggs: 0,
      luckyBreedingEggs: [],
      grid: [null] as unknown as GameState['grid'],
      eggQueue: [],
    },
  }), null);
});
