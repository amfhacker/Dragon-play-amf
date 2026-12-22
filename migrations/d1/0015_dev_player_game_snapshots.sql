-- Explicitly untrusted, development-only whole-GameState snapshot storage.
-- This is not a canonical source for real-player economy or readiness.
CREATE TABLE IF NOT EXISTS dev_player_game_snapshots (
  player_id TEXT PRIMARY KEY NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  snapshot_schema_version INTEGER NOT NULL CHECK (snapshot_schema_version = 1),
  game_schema_version INTEGER NOT NULL CHECK (game_schema_version = 3),
  snapshot_version INTEGER NOT NULL CHECK (typeof(snapshot_version) = 'integer' AND snapshot_version > 0),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  last_operation_id TEXT NOT NULL CHECK (length(last_operation_id) BETWEEN 16 AND 128),
  last_payload_hash TEXT NOT NULL CHECK (length(last_payload_hash) = 64),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
