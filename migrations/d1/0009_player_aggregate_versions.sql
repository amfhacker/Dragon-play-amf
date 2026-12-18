-- Add aggregate-local CAS tokens. Existing D1 rows receive the baseline version 1;
-- no player data is copied, imported, or otherwise transformed by this migration.
ALTER TABLE player_wallets
  ADD COLUMN wallet_version INTEGER NOT NULL DEFAULT 1
  CHECK (typeof(wallet_version) = 'integer' AND wallet_version >= 1);

ALTER TABLE player_dragons
  ADD COLUMN dragon_version INTEGER NOT NULL DEFAULT 1
  CHECK (typeof(dragon_version) = 'integer' AND dragon_version >= 1);
