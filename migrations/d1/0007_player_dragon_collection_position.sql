-- Persist the user-visible order independently from roster slot assignment.
-- Existing rows remain NULL: their original reserve/vault order is not inferable.
ALTER TABLE player_dragons
  ADD COLUMN collection_position INTEGER
  CHECK (collection_position IS NULL OR (typeof(collection_position) = 'integer' AND collection_position >= 0));

CREATE UNIQUE INDEX IF NOT EXISTS player_dragons_collection_position_unique_idx
  ON player_dragons(player_id, collection_kind, collection_position)
  WHERE collection_position IS NOT NULL AND collection_kind <> 'UNCLASSIFIED';

CREATE TRIGGER IF NOT EXISTS player_dragons_unclassified_position_insert
BEFORE INSERT ON player_dragons
WHEN NEW.collection_kind = 'UNCLASSIFIED' AND NEW.collection_position IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'UNCLASSIFIED dragons cannot have a collection_position');
END;

CREATE TRIGGER IF NOT EXISTS player_dragons_unclassified_position_update
BEFORE UPDATE OF collection_kind, collection_position ON player_dragons
WHEN NEW.collection_kind = 'UNCLASSIFIED' AND NEW.collection_position IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'UNCLASSIFIED dragons cannot have a collection_position');
END;
