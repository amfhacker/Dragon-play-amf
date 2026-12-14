-- Secure state API foundation: a global player version and non-economic preferences only.
-- No Supabase data is imported by this migration.

CREATE TABLE IF NOT EXISTS player_state_meta (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  state_version INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(state_version) = 'integer' AND state_version >= 0),
  last_operation_id TEXT,
  last_payload_hash TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (
    (last_operation_id IS NULL AND last_payload_hash IS NULL) OR
    (last_operation_id IS NOT NULL AND length(last_operation_id) BETWEEN 1 AND 128 AND
     last_payload_hash IS NOT NULL AND length(last_payload_hash) = 64 AND
     last_payload_hash NOT GLOB '*[^0-9a-f]*')
  )
);

INSERT INTO player_state_meta (player_id, state_version)
SELECT p.id, COALESCE(MAX(s.state_version), 0)
  FROM players AS p
  LEFT JOIN player_state_sections AS s ON s.player_id = p.id
 GROUP BY p.id
ON CONFLICT(player_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS player_settings (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  muted INTEGER NOT NULL DEFAULT 0 CHECK (muted IN (0, 1)),
  haptics_enabled INTEGER NOT NULL DEFAULT 1 CHECK (haptics_enabled IN (0, 1)),
  dragon_motion_enabled INTEGER NOT NULL DEFAULT 0 CHECK (dragon_motion_enabled IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
