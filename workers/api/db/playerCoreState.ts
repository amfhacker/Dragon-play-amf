import type { D1Database } from './types.ts';

export interface PlayerCoreStateSnapshot {
  schemaVersion: 1;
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
  dragons: Array<Record<string, unknown>>;
  inventory: Array<Record<string, unknown>>;
  preferences: {
    muted: boolean;
    hapticsEnabled: boolean;
    dragonMotionEnabled: boolean;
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
  dragons_json: string;
  inventory_json: string;
}

function parseJsonArray(serialized: string): Array<Record<string, unknown>> {
  const value: unknown = JSON.parse(serialized);
  if (!Array.isArray(value) || value.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw new Error('PLAYER_CORE_STATE_CORRUPT');
  }
  return value as Array<Record<string, unknown>>;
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
            COALESCE((
              SELECT json_group_array(json_object(
                'id', d.id, 'name', d.name, 'skin', d.skin, 'rarity', d.rarity,
                'level', d.level, 'customLevel', d.custom_level, 'sizeTier', d.size_tier,
                'gear', d.gear, 'aura', d.aura, 'skillLevel', d.skill_level,
                'trainingLevel', d.training_level, 'powerRating', d.power_rating,
                'slotIndex', d.slot_index, 'payload', json(d.payload_json)
              ))
                FROM (
                  SELECT id, name, skin, rarity, level, custom_level, size_tier,
                         gear, aura, skill_level, training_level, power_rating,
                         slot_index, payload_json
                    FROM player_dragons
                   WHERE player_id = p.id
                   ORDER BY slot_index, id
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
            ), '[]') AS inventory_json
       FROM players AS p
       JOIN player_wallets AS w ON w.player_id = p.id
       LEFT JOIN player_state_meta AS m ON m.player_id = p.id
       LEFT JOIN player_settings AS s ON s.player_id = p.id
      WHERE p.id = ? AND p.status = 'ACTIVE'
      LIMIT 1`,
  ).bind(playerId).first<PlayerCoreStateRow>();

  if (!row) return null;
  return {
    schemaVersion: 1,
    stateVersion: Number(row.state_version),
    profile: { username: row.username, firstName: row.first_name },
    wallet: {
      cornUnits: Number(row.corn_units),
      starsUnits: Number(row.stars_units),
      amfCents: Number(row.amf_cents),
      allianceCoinUnits: Number(row.alliance_coin_units),
      medalUnits: Number(row.medal_units),
    },
    dragons: parseJsonArray(row.dragons_json),
    inventory: parseJsonArray(row.inventory_json),
    preferences: {
      muted: Number(row.muted) === 1,
      hapticsEnabled: Number(row.haptics_enabled) === 1,
      dragonMotionEnabled: Number(row.dragon_motion_enabled) === 1,
    },
  };
}
