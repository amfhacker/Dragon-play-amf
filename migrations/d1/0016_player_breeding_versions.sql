-- Add aggregate-local CAS tokens for breeding-egg inventory and lucky-egg ownership.
-- Existing rows receive version 1; this schema change does not insert or copy player data.
ALTER TABLE player_breeding_state
  ADD COLUMN breeding_eggs_version INTEGER NOT NULL DEFAULT 1
  CHECK (typeof(breeding_eggs_version) = 'integer' AND breeding_eggs_version >= 1);

ALTER TABLE player_breeding_state
  ADD COLUMN lucky_eggs_version INTEGER NOT NULL DEFAULT 1
  CHECK (typeof(lucky_eggs_version) = 'integer' AND lucky_eggs_version >= 1);
