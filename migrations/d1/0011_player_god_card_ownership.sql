-- Canonical player-owned god-card state. Catalog text/costs remain server-controlled.
-- No backfill is performed: legacy players without this aggregate remain incomplete
-- until a separately reviewed initialization path creates the canonical version row.
CREATE TABLE IF NOT EXISTS player_god_card_state (
  player_id TEXT PRIMARY KEY,
  card_version INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(card_version) = 'integer' AND card_version >= 1),
  updated_at INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(updated_at) = 'integer' AND updated_at >= 0),
  FOREIGN KEY (player_id) REFERENCES players(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS player_god_cards (
  player_id TEXT NOT NULL,
  god_key TEXT NOT NULL CHECK (god_key IN ('harvest', 'hype', 'fortune', 'plunder')),
  owned INTEGER NOT NULL DEFAULT 0 CHECK (owned IN (0, 1)),
  active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1) AND (active = 0 OR owned = 1)),
  updated_at INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(updated_at) = 'integer' AND updated_at >= 0),
  PRIMARY KEY (player_id, god_key),
  FOREIGN KEY (player_id) REFERENCES player_god_card_state(player_id) ON DELETE CASCADE
);
