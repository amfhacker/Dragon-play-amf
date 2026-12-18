-- CAS aggregate version for canonical player inventory rows.
-- The inventory table remains the owner of item quantities. This migration does
-- not initialize or backfill from legacy payload JSON or GameState projections.

CREATE TABLE IF NOT EXISTS player_inventory_state (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  inventory_version INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(inventory_version) = 'integer' AND inventory_version > 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
