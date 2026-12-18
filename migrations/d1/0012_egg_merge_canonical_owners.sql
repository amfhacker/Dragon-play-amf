-- Canonical owners required by the local egg.move_or_merge transaction.
-- Deliberately does not initialize or backfill rows from legacy GameState projections,
-- inventory payload JSON, or feed progress: those values do not prove ownership.

CREATE TABLE IF NOT EXISTS player_inventory_state (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  inventory_version INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(inventory_version) = 'integer' AND inventory_version > 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS player_merge_progress (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  progress_version INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(progress_version) = 'integer' AND progress_version > 0),
  total_merges INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(total_merges) = 'integer' AND total_merges >= 0),
  total_eggs_hatched INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(total_eggs_hatched) = 'integer' AND total_eggs_hatched >= 0),
  hearts INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(hearts) = 'integer' AND hearts >= 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- season_id is an opaque key supplied by the server-side season catalog.
-- This table does not choose the active season or derive/reset season state.
CREATE TABLE IF NOT EXISTS player_battle_pass_progress (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  season_id TEXT NOT NULL CHECK (length(season_id) BETWEEN 1 AND 80),
  progress_version INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(progress_version) = 'integer' AND progress_version > 0),
  xp INTEGER NOT NULL DEFAULT 0 CHECK (typeof(xp) = 'integer' AND xp >= 0),
  catalog_version INTEGER NOT NULL
    CHECK (typeof(catalog_version) = 'integer' AND catalog_version > 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (player_id, season_id)
);
