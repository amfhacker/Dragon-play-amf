-- Add a settings-local CAS token; existing preferences receive baseline version 1.
-- This changes no preference values and imports no external player data.
ALTER TABLE player_settings
  ADD COLUMN settings_version INTEGER NOT NULL DEFAULT 1
  CHECK (typeof(settings_version) = 'integer' AND settings_version >= 1);
