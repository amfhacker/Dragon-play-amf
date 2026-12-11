import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const migration = readFileSync(
  join(process.cwd(), 'supabase/migrations/20261204171219_relational_game_schema.sql'),
  'utf8',
);

const requiredTables = [
  'player_wallets',
  'dragons',
  'inventory',
  'missions',
  'player_missions',
  'battles',
  'battle_results',
  'leaderboard_snapshots',
  'auctions',
  'auction_bids',
  'ad_sessions',
  'ad_rewards',
  'admin_roles',
  'admin_audit_log',
] as const;

test('relational migration declares every planned game table', () => {
  for (const table of requiredTables) {
    assert.match(migration, new RegExp(`create table if not exists public\\.${table}\\b`, 'i'), table);
  }
});

test('relational migration enables RLS for every planned game table', () => {
  for (const table of requiredTables) {
    assert.match(migration, new RegExp(`alter table public\\.${table} enable row level security`, 'i'), table);
  }
});

test('relational migration keeps currency columns within the five-currency contract', () => {
  assert.match(migration, /corn\s+numeric/i);
  assert.match(migration, /stars\s+numeric/i);
  assert.match(migration, /amf\s+numeric/i);
  assert.match(migration, /alliance_coins\s+numeric/i);
  assert.match(migration, /medals\s+numeric/i);
  assert.doesNotMatch(migration, /duck_gold|honor_letters|coins_of_change|gram|dmd_total/i);
});

test('relational migration includes ownership and idempotency protections', () => {
  assert.match(migration, /references public\.profiles\(id\)/i);
  assert.match(migration, /idempotency_key\s+text\s+not null\s+unique/i);
  assert.match(migration, /state\s+text\s+not null/i);
});
