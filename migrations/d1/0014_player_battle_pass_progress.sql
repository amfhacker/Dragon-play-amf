-- Canonical player-owned Battle Pass progress keyed by an opaque season id.
-- The server-side season catalog chooses the active season and catalog version;
-- this table does not reset or infer season state and has no projection backfill.

CREATE TABLE IF NOT EXISTS player_battle_pass_progress (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  season_id TEXT NOT NULL CHECK (length(season_id) BETWEEN 1 AND 80),
  progress_version INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(progress_version) = 'integer' AND progress_version > 0),
  xp INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(xp) = 'integer' AND xp >= 0),
  catalog_version INTEGER NOT NULL
    CHECK (typeof(catalog_version) = 'integer' AND catalog_version > 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (player_id, season_id)
);
