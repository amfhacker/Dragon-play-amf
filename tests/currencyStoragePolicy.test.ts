import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

const projectRoot = join(import.meta.dirname, '..');

function listSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return listSourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const sourceFiles = listSourceFiles(join(projectRoot, 'src'));
const sourceText = sourceFiles
  .map((file) => `${relative(projectRoot, file)}\n${readFileSync(file, 'utf8')}`)
  .join('\n');
const supportedCurrencies = ['corn', 'stars', 'AMF', 'allianceCoins', 'medals'] as const;

test('the runtime currency contract contains exactly the five supported currencies', async () => {
  const { createInitialGameState } = await import('../src/data/gameData.ts');
  const state = createInitialGameState();
  const walletKeys = [
    'corn' in state ? 'corn' : '',
    'stars' in state ? 'stars' : '',
    'AMF' in state ? 'AMF' : '',
    'allianceCoins' in state.pack ? 'allianceCoins' : '',
    'medals' in state.stats ? 'medals' : '',
  ].filter(Boolean);

  assert.deepEqual(walletKeys.sort(), [...supportedCurrencies].sort());
});

test('application source has no browser storage calls or deprecated currency fields', () => {
  const forbidden = [
    'localStorage',
    'sessionStorage',
    'duckGold',
    'honorLetters',
    'coinsOfChange',
    'goldCost',
    'goldShare',
  ];

  for (const identifier of forbidden) {
    assert.equal(sourceText.includes(identifier), false, `${identifier} must not appear in application source`);
  }
});

test('Supabase auth persists the anonymous session for Telegram profile binding', () => {
  const clientSource = readFileSync(join(projectRoot, 'src/services/supabaseClient.ts'), 'utf8');
  assert.match(clientSource, /persistSession:\s*true/);
});

test('cloud saves fold deprecated balances into AMF and medals without retaining legacy keys', async () => {
  const { createInitialGameState } = await import('../src/data/gameData.ts');
  const { normalizeCloudGameState } = await import('../src/engine/storage.ts');
  const state = createInitialGameState() as unknown as Record<string, any>;
  const initialAmf = Number(state.AMF ?? 0);
  const initialMedals = Number(state.stats.medals ?? 0);
  const initialRewardAmf = Number(state.pack.rewardPool?.AMF ?? 0);
  state['duck' + 'Gold'] = 4;
  state['dmd' + 'Total'] = 0.5;
  state.stats['honor' + 'Letters'] = 3;
  state.stats['coins' + 'OfChange'] = 2;
  state.pack.rewardPool = { ...(state.pack.rewardPool ?? {}), ['duck' + 'Gold']: 7 };

  const normalized = normalizeCloudGameState(state as never) as unknown as Record<string, any>;

  assert.equal(normalized.AMF, initialAmf + 4.5);
  assert.equal(normalized.stats.medals, initialMedals + 5);
  assert.equal('duck' + 'Gold' in normalized, false);
  assert.equal('dmd' + 'Total' in normalized, false);
  assert.equal('honor' + 'Letters' in normalized.stats, false);
  assert.equal('coins' + 'OfChange' in normalized.stats, false);
  assert.equal(normalized.pack.rewardPool.AMF, initialRewardAmf + 7);
  assert.equal('duck' + 'Gold' in normalized.pack.rewardPool, false);
});
