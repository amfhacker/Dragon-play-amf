import type { D1Database } from './types.ts';
import { PLAYER_SECTION_SCHEMA_VERSION, PLAYER_STATE_SECTIONS, type PlayerStateSection } from './playerSections.ts';
import { describeGameStateReadiness, type GameStateReadiness } from './gameStateReadiness.ts';
import { isCanonicalPlayerSection } from './playerSectionSchemas.ts';
import { readPlayerEggBoard, type EggBoardReadResult } from './playerEggBoard.ts';

export interface PlayerCoreStateSection {
  stateVersion: number;
  schemaVersion: number;
  data: unknown;
}

export interface PlayerFeedProgress {
  progressVersion: number;
  totalFeeds: number;
  hearts: number;
  battlePassXp: number;
}

export interface PlayerCoreStateSnapshot {
  schemaVersion: 2;
  stateVersion: number;
  profile: {
    username: string | null;
    firstName: string;
  };
  wallet: {
    cornUnits: number;
    starsUnits: number;
    amfCents: number;
    allianceCoinUnits: number;
    medalUnits: number;
  };
  dragons: Array<Record<string, unknown> & { collectionKind: 'ROSTER' | 'CUSTOMIZED_VAULT' | 'UNCLASSIFIED' }>;
  inventory: Array<Record<string, unknown>>;
  sections: Partial<Record<PlayerStateSection, PlayerCoreStateSection>>;
  feedProgress: PlayerFeedProgress | null;
  eggBoard: EggBoardReadResult;
  restoration: GameStateReadiness;
  preferences: {
    muted: boolean;
    hapticsEnabled: boolean;
    dragonMotionEnabled: boolean;
    notificationPrefs: {
      enabled: boolean;
      auctions: boolean;
      feeding: boolean;
      events: boolean;
      tasks: boolean;
    };
  };
}

interface PlayerCoreStateRow {
  username: string | null;
  first_name: string;
  state_version: number;
  corn_units: number;
  stars_units: number;
  amf_cents: number;
  alliance_coin_units: number;
  medal_units: number;
  muted: number;
  haptics_enabled: number;
  dragon_motion_enabled: number;
  notification_enabled: number;
  notification_auctions: number;
  notification_feeding: number;
  notification_events: number;
  notification_tasks: number;
  dragons_json: string;
  inventory_json: string;
  sections_json: string;
  feed_progress_json: string;
}

function parseJsonArray(serialized: string): Array<Record<string, unknown>> {
  const value: unknown = JSON.parse(serialized);
  if (!Array.isArray(value) || value.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw new Error('PLAYER_CORE_STATE_CORRUPT');
  }
  return value as Array<Record<string, unknown>>;
}

function parseDragonArray(serialized: string): PlayerCoreStateSnapshot['dragons'] {
  const dragons = parseJsonArray(serialized);
  if (dragons.some((dragon) => dragon.collectionKind !== 'ROSTER' &&
      dragon.collectionKind !== 'CUSTOMIZED_VAULT' && dragon.collectionKind !== 'UNCLASSIFIED')) {
    throw new Error('PLAYER_CORE_STATE_CORRUPT');
  }
  return dragons as PlayerCoreStateSnapshot['dragons'];
}

function parseSections(serialized: string): Partial<Record<PlayerStateSection, PlayerCoreStateSection>> {
  const rows: unknown = JSON.parse(serialized);
  if (!Array.isArray(rows)) throw new Error('PLAYER_CORE_STATE_CORRUPT');
  const result: Partial<Record<PlayerStateSection, PlayerCoreStateSection>> = {};
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('PLAYER_CORE_STATE_CORRUPT');
    const section = row as Record<string, unknown>;
    if (
      typeof section.sectionKey !== 'string' ||
      !(PLAYER_STATE_SECTIONS as readonly string[]).includes(section.sectionKey) ||
      !Number.isSafeInteger(section.stateVersion) || Number(section.stateVersion) < 1 ||
      section.schemaVersion !== PLAYER_SECTION_SCHEMA_VERSION ||
      !section.data || typeof section.data !== 'object' || Array.isArray(section.data)
    ) throw new Error('PLAYER_CORE_STATE_CORRUPT');
    if (!isCanonicalPlayerSection(section.sectionKey, section.data)) throw new Error('PLAYER_CORE_STATE_CORRUPT');
    result[section.sectionKey as PlayerStateSection] = {
      stateVersion: Number(section.stateVersion),
      schemaVersion: PLAYER_SECTION_SCHEMA_VERSION,
      data: section.data,
    };
  }
  return result;
}

function parseFeedProgress(serialized: string): PlayerFeedProgress | null {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new Error('PLAYER_CORE_STATE_CORRUPT');
  }
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('PLAYER_CORE_STATE_CORRUPT');
  const progress = value as Record<string, unknown>;
  const keys = ['progressVersion', 'totalFeeds', 'hearts', 'battlePassXp'];
  if (Object.keys(progress).length !== keys.length || keys.some((key) => !Object.hasOwn(progress, key)) ||
      !Number.isSafeInteger(progress.progressVersion) || Number(progress.progressVersion) < 1 ||
      !Number.isSafeInteger(progress.totalFeeds) || Number(progress.totalFeeds) < 0 ||
      !Number.isSafeInteger(progress.hearts) || Number(progress.hearts) < 0 ||
      !Number.isSafeInteger(progress.battlePassXp) || Number(progress.battlePassXp) < 0) {
    throw new Error('PLAYER_CORE_STATE_CORRUPT');
  }
  return {
    progressVersion: Number(progress.progressVersion),
    totalFeeds: Number(progress.totalFeeds),
    hearts: Number(progress.hearts),
    battlePassXp: Number(progress.battlePassXp),
  };
}

function validateFeedProgressConsistency(
  sections: Partial<Record<PlayerStateSection, PlayerCoreStateSection>>,
  progress: PlayerFeedProgress | null,
): void {
  if (!progress) return;
  const statsSection = sections.stats?.data as Record<string, unknown> | undefined;
  const stats = statsSection?.stats as Record<string, unknown> | undefined;
  const competition = sections.competition?.data as Record<string, unknown> | undefined;
  const battlePass = competition?.battlePass as Record<string, unknown> | undefined;
  if ((statsSection && (stats?.totalFeeds !== progress.totalFeeds || stats?.hearts !== progress.hearts)) ||
      (competition && battlePass?.xp !== progress.battlePassXp)) {
    throw new Error('PLAYER_CORE_STATE_CORRUPT');
  }
}

/** Read only the authenticated player's relational core state; never accepts a client player ID. */
export async function readPlayerCoreState(
  db: D1Database,
  playerId: string,
): Promise<PlayerCoreStateSnapshot | null> {
  const row = await db.prepare(
    `SELECT p.username, p.first_name,
            COALESCE(m.state_version, 0) AS state_version,
            w.corn_units, w.stars_units, w.amf_cents,
            w.alliance_coin_units, w.medal_units,
            COALESCE(s.muted, 0) AS muted,
            COALESCE(s.haptics_enabled, 1) AS haptics_enabled,
            COALESCE(s.dragon_motion_enabled, 0) AS dragon_motion_enabled,
            COALESCE(s.notification_enabled, 1) AS notification_enabled,
            COALESCE(s.notification_auctions, 1) AS notification_auctions,
            COALESCE(s.notification_feeding, 1) AS notification_feeding,
            COALESCE(s.notification_events, 1) AS notification_events,
            COALESCE(s.notification_tasks, 1) AS notification_tasks,
            COALESCE((
              SELECT json_group_array(json_object(
                'id', d.id, 'name', d.name, 'skin', d.skin, 'rarity', d.rarity,
                'level', d.level, 'customLevel', d.custom_level, 'sizeTier', d.size_tier,
                'gear', d.gear, 'aura', d.aura, 'skillLevel', d.skill_level,
                'trainingLevel', d.training_level, 'powerRating', d.power_rating,
                'collectionKind', d.collection_kind,
                'collectionPosition', d.collection_position,
                'slotIndex', d.slot_index, 'payload', json(d.payload_json)
              ))
                FROM (
                  SELECT id, name, skin, rarity, level, custom_level, size_tier,
                         gear, aura, skill_level, training_level, power_rating, collection_kind,
                         collection_position, slot_index, payload_json
                    FROM player_dragons
                   WHERE player_id = p.id
                   ORDER BY collection_kind, collection_position, id
                ) AS d
            ), '[]') AS dragons_json,
            COALESCE((
              SELECT json_group_array(json_object(
                'itemKey', i.item_key, 'quantityUnits', i.quantity_units,
                'payload', json(i.payload_json)
              ))
                FROM (
                  SELECT item_key, quantity_units, payload_json
                    FROM inventory
                   WHERE player_id = p.id
                   ORDER BY item_key
                ) AS i
            ), '[]') AS inventory_json,
            COALESCE((
              SELECT json_group_array(json_object(
                'sectionKey', s.section_key,
                'stateVersion', s.state_version,
                'schemaVersion', s.schema_version,
                'data', json(s.data_json)
              ))
                FROM (
                  SELECT section_key, state_version, schema_version, data_json
                    FROM player_state_sections
                   WHERE player_id = p.id
                   ORDER BY section_key
                ) AS s
            ), '[]') AS sections_json,
            COALESCE((
              SELECT json_object(
                'progressVersion', f.progress_version, 'totalFeeds', f.total_feeds,
                'hearts', f.hearts, 'battlePassXp', f.battle_pass_xp
              ) FROM player_feed_progress AS f WHERE f.player_id = p.id LIMIT 1
            ), 'null') AS feed_progress_json
       FROM players AS p
       JOIN player_wallets AS w ON w.player_id = p.id
       LEFT JOIN player_state_meta AS m ON m.player_id = p.id
       LEFT JOIN player_settings AS s ON s.player_id = p.id
      WHERE p.id = ? AND p.status = 'ACTIVE'
      LIMIT 1`,
  ).bind(playerId).first<PlayerCoreStateRow>();

  if (!row) return null;
  const eggBoard = await readPlayerEggBoard(db, playerId);
  const sections = parseSections(row.sections_json);
  const feedProgress = parseFeedProgress(row.feed_progress_json);
  validateFeedProgressConsistency(sections, feedProgress);
  return {
    schemaVersion: 2,
    stateVersion: Number(row.state_version),
    profile: { username: row.username, firstName: row.first_name },
    wallet: {
      cornUnits: Number(row.corn_units),
      starsUnits: Number(row.stars_units),
      amfCents: Number(row.amf_cents),
      allianceCoinUnits: Number(row.alliance_coin_units),
      medalUnits: Number(row.medal_units),
    },
    dragons: parseDragonArray(row.dragons_json),
    inventory: parseJsonArray(row.inventory_json),
    sections,
    feedProgress,
    eggBoard,
    restoration: describeGameStateReadiness(sections),
    preferences: {
      muted: Number(row.muted) === 1,
      hapticsEnabled: Number(row.haptics_enabled) === 1,
      dragonMotionEnabled: Number(row.dragon_motion_enabled) === 1,
      notificationPrefs: {
        enabled: Number(row.notification_enabled) === 1,
        auctions: Number(row.notification_auctions) === 1,
        feeding: Number(row.notification_feeding) === 1,
        events: Number(row.notification_events) === 1,
        tasks: Number(row.notification_tasks) === 1,
      },
    },
  };
}
