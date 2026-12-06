import test from 'node:test';
import assert from 'node:assert/strict';
import { getAdminOverview } from '../server/adminOverview.ts';

test('returns aggregate player and reward counts for an authorized admin', async () => {
  const counts: Record<string, number> = {
    profiles: 4,
    player_saves: 3,
    player_ad_chain: 20,
    ad_reward_transactions: 2,
    ad_daily_distributions: 2,
  };
  const supabase = {
    from(table: string) {
      return {
        select() {
          return Promise.resolve({ count: counts[table] ?? 0, error: null });
        },
      };
    },
  } as any;

  assert.deepEqual(await getAdminOverview(supabase), {
    players: 4,
    saves: 3,
    adChainSlots: 20,
    rewardTransactions: 2,
    dailyDistributions: 2,
  });
});
