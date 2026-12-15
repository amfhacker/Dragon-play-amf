-- Track section payload schema separately from the row's concurrency state_version.
-- Existing canonical rows are assigned schema version 1 without changing their payload.
ALTER TABLE player_state_sections
  ADD COLUMN schema_version INTEGER NOT NULL DEFAULT 1
  CHECK (typeof(schema_version) = 'integer' AND schema_version > 0);
