-- Persist non-economic notification preferences for player state.
-- Existing rows receive conservative, enabled defaults; no external data is imported.
ALTER TABLE player_settings ADD COLUMN notification_enabled INTEGER NOT NULL DEFAULT 1 CHECK (notification_enabled IN (0, 1));
ALTER TABLE player_settings ADD COLUMN notification_auctions INTEGER NOT NULL DEFAULT 1 CHECK (notification_auctions IN (0, 1));
ALTER TABLE player_settings ADD COLUMN notification_feeding INTEGER NOT NULL DEFAULT 1 CHECK (notification_feeding IN (0, 1));
ALTER TABLE player_settings ADD COLUMN notification_events INTEGER NOT NULL DEFAULT 1 CHECK (notification_events IN (0, 1));
ALTER TABLE player_settings ADD COLUMN notification_tasks INTEGER NOT NULL DEFAULT 1 CHECK (notification_tasks IN (0, 1));
