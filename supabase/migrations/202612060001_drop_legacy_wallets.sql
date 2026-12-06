-- The legacy wallet table is no longer used by the application.
-- Player balances are stored in public.player_wallets instead.
drop table if exists public.wallets;
