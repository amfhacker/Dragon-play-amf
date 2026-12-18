-- Canonical player-owned merge counters/hearts required by egg.merge intents.
-- Deliberately no backfill from stats, alliance, or other JSON projections.
-- Daily task periods and timezone-sensitive counters are intentionally excluded.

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
