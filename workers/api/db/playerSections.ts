import type { D1Database } from './types.ts';
import { isCanonicalPlayerSection } from './playerSectionSchemas.ts';

export const PLAYER_STATE_SECTIONS = [
  'profile',
  'eggs',
  'content',
  'market',
  'alliance',
  'competition',
  'stats',
  'settings',
] as const;

export type PlayerStateSection = (typeof PLAYER_STATE_SECTIONS)[number];
export const PLAYER_SECTION_SCHEMA_VERSION = 1;

export interface PlayerSectionRecord {
  player_id: string;
  section_key: PlayerStateSection;
  state_version: number;
  schema_version: number;
  data_json: string;
  updated_at: string;
}

/**
 * expectedVersion=0 inserts a missing section; otherwise only the matching version is replaced.
 * Returns false when another device has already advanced the section.
 */
export async function savePlayerSection(
  db: D1Database,
  input: {
    playerId: string;
    section: PlayerStateSection;
    expectedVersion: number;
    data: unknown;
  },
): Promise<boolean> {
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
    throw new TypeError('INVALID_EXPECTED_STATE_VERSION');
  }
  if (!isCanonicalPlayerSection(input.section, input.data)) {
    throw new TypeError('INVALID_SECTION_DATA');
  }

  const dataJson = JSON.stringify(input.data);
  if (typeof dataJson !== 'string') throw new TypeError('INVALID_SECTION_DATA');

  const result = await db.prepare(
    `INSERT INTO player_state_sections (player_id, section_key, state_version, schema_version, data_json)
     VALUES (?, ?, 1, ?, ?)
     ON CONFLICT(player_id, section_key) DO UPDATE SET
       state_version = player_state_sections.state_version + 1,
       schema_version = excluded.schema_version,
       data_json = excluded.data_json,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     WHERE player_state_sections.state_version = ?
       AND player_state_sections.schema_version = ?
       AND player_state_sections.data_json <> excluded.data_json`,
  ).bind(input.playerId, input.section, PLAYER_SECTION_SCHEMA_VERSION, dataJson,
    input.expectedVersion, PLAYER_SECTION_SCHEMA_VERSION).run();

  if (result.success && result.meta.changes === 1) return true;
  if (!result.success || result.meta.changes !== 0) return false;

  const current = await findPlayerSection(db, input.playerId, input.section);
  return current?.state_version === input.expectedVersion
    && current.schema_version === PLAYER_SECTION_SCHEMA_VERSION
    && current.data_json === dataJson;
}

export async function findPlayerSection(
  db: D1Database,
  playerId: string,
  section: PlayerStateSection,
): Promise<PlayerSectionRecord | null> {
  return db.prepare(
    `SELECT player_id, section_key, state_version, schema_version, data_json, updated_at
       FROM player_state_sections
      WHERE player_id = ? AND section_key = ?
      LIMIT 1`,
  ).bind(playerId, section).first<PlayerSectionRecord>();
}
