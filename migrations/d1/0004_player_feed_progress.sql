-- Store the server-owned feed projection separately from full GameState sections.
-- This keeps partial counters out of canonical stats/content/competition snapshots.
CREATE TABLE IF NOT EXISTS player_feed_progress (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  progress_version INTEGER NOT NULL CHECK (typeof(progress_version) = 'integer' AND progress_version > 0),
  total_feeds INTEGER NOT NULL CHECK (typeof(total_feeds) = 'integer' AND total_feeds >= 0),
  hearts INTEGER NOT NULL CHECK (typeof(hearts) = 'integer' AND hearts >= 0),
  battle_pass_xp INTEGER NOT NULL CHECK (typeof(battle_pass_xp) = 'integer' AND battle_pass_xp >= 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
