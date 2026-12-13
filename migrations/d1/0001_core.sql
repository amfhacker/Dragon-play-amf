-- Fresh DRAGON x AMF D1 core schema.
-- This migration creates structures only; it imports no Supabase rows or credentials.

CREATE TABLE IF NOT EXISTS currency_definitions (
  code TEXT PRIMARY KEY CHECK (code IN ('CORN', 'STARS', 'AMF', 'ALLIANCE_COINS', 'MEDALS')),
  minor_unit_scale INTEGER NOT NULL CHECK (typeof(minor_unit_scale) = 'integer' AND minor_unit_scale > 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 80),
  telegram_user_id TEXT NOT NULL UNIQUE
    CHECK (length(telegram_user_id) BETWEEN 1 AND 20 AND telegram_user_id NOT GLOB '*[^0-9]*'),
  username TEXT,
  first_name TEXT NOT NULL CHECK (length(first_name) BETWEEN 1 AND 128),
  last_name TEXT,
  language_code TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'BANNED', 'CLOSED')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS players_status_updated_idx ON players(status, updated_at DESC);

-- Store only a one-way hash of the opaque session token, never the reusable token itself.
CREATE TABLE IF NOT EXISTS player_sessions (
  session_hash TEXT PRIMARY KEY CHECK (length(session_hash) BETWEEN 32 AND 128),
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS player_sessions_player_expiry_idx ON player_sessions(player_id, expires_at);

INSERT INTO currency_definitions(code, minor_unit_scale) VALUES
  ('CORN', 1),
  ('STARS', 1),
  ('AMF', 100),
  ('ALLIANCE_COINS', 1),
  ('MEDALS', 1)
ON CONFLICT(code) DO UPDATE SET minor_unit_scale = excluded.minor_unit_scale, is_active = 1;

CREATE TABLE IF NOT EXISTS player_wallets (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  corn_units INTEGER NOT NULL DEFAULT 0 CHECK (typeof(corn_units) = 'integer' AND corn_units >= 0),
  stars_units INTEGER NOT NULL DEFAULT 0 CHECK (typeof(stars_units) = 'integer' AND stars_units >= 0),
  amf_cents INTEGER NOT NULL DEFAULT 0 CHECK (typeof(amf_cents) = 'integer' AND amf_cents >= 0),
  alliance_coin_units INTEGER NOT NULL DEFAULT 0 CHECK (typeof(alliance_coin_units) = 'integer' AND alliance_coin_units >= 0),
  medal_units INTEGER NOT NULL DEFAULT 0 CHECK (typeof(medal_units) = 'integer' AND medal_units >= 0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS operation_receipts (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  operation_id TEXT NOT NULL CHECK (length(operation_id) BETWEEN 1 AND 128),
  operation_type TEXT NOT NULL CHECK (length(operation_type) BETWEEN 1 AND 80),
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (player_id, operation_id)
);
CREATE INDEX IF NOT EXISTS operation_receipts_created_idx ON operation_receipts(created_at);

CREATE TABLE IF NOT EXISTS wallet_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
  currency_code TEXT NOT NULL REFERENCES currency_definitions(code) ON DELETE RESTRICT,
  amount_units INTEGER NOT NULL CHECK (typeof(amount_units) = 'integer' AND amount_units <> 0),
  balance_after_units INTEGER NOT NULL CHECK (typeof(balance_after_units) = 'integer' AND balance_after_units >= 0),
  operation_id TEXT NOT NULL CHECK (length(operation_id) BETWEEN 1 AND 128),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 160),
  reference_type TEXT,
  reference_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (player_id, operation_id, currency_code)
);
CREATE INDEX IF NOT EXISTS wallet_ledger_player_created_idx ON wallet_ledger(player_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS wallet_ledger_reference_idx ON wallet_ledger(reference_type, reference_id);

CREATE TABLE IF NOT EXISTS player_state_sections (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  section_key TEXT NOT NULL CHECK (section_key IN ('profile', 'eggs', 'content', 'market', 'alliance', 'competition', 'stats', 'settings')),
  state_version INTEGER NOT NULL DEFAULT 1 CHECK (typeof(state_version) = 'integer' AND state_version > 0),
  data_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data_json)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (player_id, section_key)
);

CREATE TABLE IF NOT EXISTS player_dragons (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 100),
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  skin TEXT NOT NULL,
  rarity TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 1 CHECK (typeof(level) = 'integer' AND level > 0),
  custom_level INTEGER NOT NULL DEFAULT 0 CHECK (typeof(custom_level) = 'integer' AND custom_level BETWEEN 0 AND 10),
  size_tier TEXT NOT NULL DEFAULT 'NORMAL' CHECK (size_tier IN ('NORMAL', 'XL', 'XXL')),
  gear TEXT NOT NULL DEFAULT 'none',
  aura TEXT NOT NULL DEFAULT 'auto',
  skill_level INTEGER NOT NULL DEFAULT 0 CHECK (typeof(skill_level) = 'integer' AND skill_level >= 0),
  training_level INTEGER NOT NULL DEFAULT 0 CHECK (typeof(training_level) = 'integer' AND training_level >= 0),
  power_rating INTEGER NOT NULL DEFAULT 0 CHECK (typeof(power_rating) = 'integer' AND power_rating >= 0),
  slot_index INTEGER CHECK (slot_index IS NULL OR (typeof(slot_index) = 'integer' AND slot_index BETWEEN 0 AND 7)),
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS player_dragons_owner_idx ON player_dragons(player_id, updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS player_dragons_slot_unique_idx
  ON player_dragons(player_id, slot_index) WHERE slot_index IS NOT NULL;

CREATE TABLE IF NOT EXISTS inventory (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  item_key TEXT NOT NULL CHECK (length(item_key) BETWEEN 1 AND 120),
  quantity_units INTEGER NOT NULL DEFAULT 0 CHECK (typeof(quantity_units) = 'integer' AND quantity_units >= 0),
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (player_id, item_key)
);

CREATE TABLE IF NOT EXISTS missions (
  id TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 120),
  mission_version INTEGER NOT NULL DEFAULT 1 CHECK (typeof(mission_version) = 'integer' AND mission_version > 0),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description TEXT NOT NULL DEFAULT '',
  target_units INTEGER NOT NULL DEFAULT 0 CHECK (typeof(target_units) = 'integer' AND target_units >= 0),
  reward_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(reward_json)),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS missions_active_idx ON missions(active, id);

CREATE TABLE IF NOT EXISTS player_missions (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  mission_id TEXT NOT NULL REFERENCES missions(id) ON DELETE RESTRICT,
  progress_units INTEGER NOT NULL DEFAULT 0 CHECK (typeof(progress_units) = 'integer' AND progress_units >= 0),
  claimed INTEGER NOT NULL DEFAULT 0 CHECK (claimed IN (0, 1)),
  claim_operation_id TEXT UNIQUE,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  claimed_at TEXT,
  payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json)),
  PRIMARY KEY (player_id, mission_id),
  CHECK ((claimed = 0 AND claimed_at IS NULL AND claim_operation_id IS NULL) OR
         (claimed = 1 AND claimed_at IS NOT NULL AND claim_operation_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS admin_roles (
  player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('ADMIN', 'MODERATOR', 'SUPPORT')),
  granted_by TEXT REFERENCES players(id) ON DELETE SET NULL,
  granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT NOT NULL REFERENCES players(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  target_type TEXT NOT NULL CHECK (length(target_type) BETWEEN 1 AND 100),
  target_id TEXT,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 500),
  changes_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(changes_json)),
  request_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS admin_audit_created_idx ON admin_audit_log(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS admin_audit_actor_idx ON admin_audit_log(actor_id, created_at DESC);
