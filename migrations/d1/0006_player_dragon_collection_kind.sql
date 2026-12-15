-- Classify owned dragons without inferring legacy intent from slot_index.
-- Existing rows are explicitly UNCLASSIFIED until an authorized workflow classifies them.
ALTER TABLE player_dragons
  ADD COLUMN collection_kind TEXT NOT NULL DEFAULT 'UNCLASSIFIED'
  CHECK (collection_kind IN ('ROSTER', 'CUSTOMIZED_VAULT', 'UNCLASSIFIED'));

CREATE TRIGGER IF NOT EXISTS player_dragons_vault_slot_insert
BEFORE INSERT ON player_dragons
WHEN NEW.collection_kind = 'CUSTOMIZED_VAULT' AND NEW.slot_index IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'CUSTOMIZED_VAULT dragons cannot have a slot_index');
END;

CREATE TRIGGER IF NOT EXISTS player_dragons_vault_slot_update
BEFORE UPDATE OF collection_kind, slot_index ON player_dragons
WHEN NEW.collection_kind = 'CUSTOMIZED_VAULT' AND NEW.slot_index IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'CUSTOMIZED_VAULT dragons cannot have a slot_index');
END;
