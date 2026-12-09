import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialGameState } from '../src/data/gameData.ts';
import {
  buildRelationalGameRows,
  type RelationalGameRows,
} from '../src/services/relationalGameState.ts';
import {
  createRelationalPlayerStateService,
  type RelationalStateLoadResult,
} from '../src/services/relationalPlayerStateService.ts';
import type { RelationalGameRepository } from '../src/services/relationalGameRepository.ts';
import {
  splitGameState,
  type RelationalSectionRow,
} from '../src/services/relationalStateSections.ts';

function makeService(
  rows: RelationalGameRows | null,
  sectionRows: RelationalSectionRow[] = [],
) {
  const repository: RelationalGameRepository = {
    async load() { return rows; },
    async upsertWallet() {},
    async replaceDragons() {},
    async replaceInventory() {},
    async replacePlayerMissions() {},
  };
  const sections = {
    async load() { return sectionRows; },
    async replace() {},
  };
  return createRelationalPlayerStateService({} as never, sections, repository);
}

function walletOnlyRows(): RelationalGameRows {
  const state = createInitialGameState();
  const rows = buildRelationalGameRows('player-1', state);
  return { ...rows, dragons: [], inventory: [] };
}

const sectionRow = (stateVersion = 3): RelationalSectionRow => ({
  section_key: 'profile',
  state_version: stateVersion,
  data: { username: 'Saved player' },
});

test('newly-created Telegram profile with only its bootstrap wallet is treated as uninitialized', async () => {
  const service = makeService(walletOnlyRows());

  const result = await service.load('player-1', { allowUninitialized: true });

  assert.deepEqual(result, { kind: 'empty' } satisfies RelationalStateLoadResult);
});

test('an existing profile with missing state rows is quarantined instead of seeded over', async () => {
  const service = makeService(walletOnlyRows());

  const result = await service.load('player-1');

  assert.deepEqual(result, {
    kind: 'incomplete',
    reason: 'STATE_ROWS_MISSING',
  } satisfies RelationalStateLoadResult);
});

test('partial relational save with state sections but no dragon rows is quarantined', async () => {
  const service = makeService(walletOnlyRows(), [sectionRow()]);

  const result = await service.load('player-1', { allowUninitialized: true });

  assert.deepEqual(result, {
    kind: 'incomplete',
    reason: 'DRAGONS_MISSING',
  } satisfies RelationalStateLoadResult);
});

test('existing profile with relational dragon rows still restores its persisted state', async () => {
  const state = createInitialGameState();
  const rows = buildRelationalGameRows('player-1', state);
  const sections = splitGameState(state);
  const sectionRows = Object.entries(sections).map(([section_key, data]) => ({
    section_key,
    state_version: 4,
    data,
  })) as RelationalSectionRow[];
  const service = makeService(rows, sectionRows);

  const result = await service.load('player-1');

  assert.equal(result.kind, 'found');
  if (result.kind === 'found') {
    assert.equal(result.stateVersion, 4);
    assert.deepEqual(result.gameState.ducks, rows.dragons.map((row) => row.payload));
  }
});
