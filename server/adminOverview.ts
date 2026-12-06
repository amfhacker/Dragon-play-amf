import type { SupabaseClient } from '@supabase/supabase-js';

export interface AdminOverview {
  players: number;
  saves: number;
  adChainSlots: number;
  rewardTransactions: number;
  dailyDistributions: number;
}

async function countRows(supabase: SupabaseClient, table: string): Promise<number> {
  const { count, error } = await supabase.from(table).select('*', { count: 'exact', head: true });
  if (error) throw error;
  return count ?? 0;
}

export async function getAdminOverview(supabase: SupabaseClient): Promise<AdminOverview> {
  const [players, saves, adChainSlots, rewardTransactions, dailyDistributions] = await Promise.all([
    countRows(supabase, 'profiles'),
    countRows(supabase, 'player_saves'),
    countRows(supabase, 'player_ad_chain'),
    countRows(supabase, 'ad_reward_transactions'),
    countRows(supabase, 'ad_daily_distributions'),
  ]);

  return { players, saves, adChainSlots, rewardTransactions, dailyDistributions };
}
