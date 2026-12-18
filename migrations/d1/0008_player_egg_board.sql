-- Canonical player-owned egg board and breeding state.
-- Schema only: no bootstrap, seed, or data import.

CREATE TABLE IF NOT EXISTS player_egg_boards (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  schema_version INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(schema_version) = 'integer' AND schema_version > 0),
  board_version INTEGER NOT NULL DEFAULT 1
    CHECK (typeof(board_version) = 'integer' AND board_version > 0),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    CHECK (typeof(updated_at) = 'integer' AND updated_at >= 0)
);

CREATE TABLE IF NOT EXISTS player_egg_cells (
  player_id TEXT NOT NULL REFERENCES player_egg_boards(player_id) ON DELETE CASCADE,
  cell_index INTEGER NOT NULL
    CHECK (typeof(cell_index) = 'integer' AND cell_index BETWEEN 0 AND 29),
  item_type TEXT
    CHECK (item_type IS NULL OR item_type IN (
      'egg_1', 'egg_2', 'egg_3', 'egg_4', 'egg_5',
      'egg_6', 'egg_7', 'egg_8', 'egg_9', 'egg_10',
      'egg_love', 'grapes', 'chalice', 'cornucopia', 'feast', 'chest'
    )),
  locked INTEGER NOT NULL CHECK (locked IN (0, 1)),
  PRIMARY KEY (player_id, cell_index),
  CHECK (locked = 0 OR item_type IS NULL)
);

CREATE INDEX IF NOT EXISTS player_egg_cells_player_item_idx
  ON player_egg_cells(player_id, item_type, cell_index);

CREATE TABLE IF NOT EXISTS player_egg_queue (
  player_id TEXT NOT NULL REFERENCES player_egg_boards(player_id) ON DELETE CASCADE,
  queue_position INTEGER NOT NULL
    CHECK (typeof(queue_position) = 'integer' AND queue_position BETWEEN 0 AND 999),
  item_type TEXT NOT NULL CHECK (item_type IN (
    'egg_1', 'egg_2', 'egg_3', 'egg_4', 'egg_5',
    'egg_6', 'egg_7', 'egg_8', 'egg_9', 'egg_10',
    'egg_love', 'grapes', 'chalice', 'cornucopia', 'feast', 'chest'
  )),
  PRIMARY KEY (player_id, queue_position)
);

CREATE TABLE IF NOT EXISTS player_breeding_state (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  legacy_breeding_eggs INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(legacy_breeding_eggs) = 'integer' AND legacy_breeding_eggs >= 0),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    CHECK (typeof(updated_at) = 'integer' AND updated_at >= 0)
);

CREATE TABLE IF NOT EXISTS player_lucky_breeding_eggs (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  egg_id TEXT NOT NULL CHECK (length(egg_id) BETWEEN 1 AND 120),
  parent_rarity TEXT NOT NULL CHECK (parent_rarity IN ('COMMON', 'UNCOMMON', 'RARE', 'EPIC', 'LEGENDARY')),
  parent_name TEXT NOT NULL CHECK (length(parent_name) BETWEEN 1 AND 100),
  earned_at INTEGER NOT NULL CHECK (typeof(earned_at) = 'integer' AND earned_at >= 0),
  PRIMARY KEY (player_id, egg_id)
);

CREATE INDEX IF NOT EXISTS player_lucky_breeding_eggs_player_earned_idx
  ON player_lucky_breeding_eggs(player_id, earned_at, egg_id);

CREATE TRIGGER IF NOT EXISTS player_lucky_breeding_eggs_limit_insert
BEFORE INSERT ON player_lucky_breeding_eggs
WHEN (SELECT COUNT(*) FROM player_lucky_breeding_eggs WHERE player_id = NEW.player_id) >= 1000
BEGIN
  SELECT RAISE(ABORT, 'player lucky breeding egg limit exceeded');
END;
