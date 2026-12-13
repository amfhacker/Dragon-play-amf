-- Development-only, fully synthetic data. Never use as a production account or import source.

INSERT INTO players (id, telegram_user_id, username, first_name, last_name, language_code)
VALUES ('seed-player-001', '9999999999999999999', 'dragon_seed', 'لاعب تجريبي', NULL, 'ar')
ON CONFLICT(id) DO NOTHING;

INSERT INTO player_wallets (player_id)
VALUES ('seed-player-001')
ON CONFLICT(player_id) DO NOTHING;

INSERT INTO player_dragons (
  id, player_id, name, skin, rarity, level, custom_level, size_tier, gear, aura,
  skill_level, training_level, power_rating, slot_index, payload_json
)
VALUES (
  'seed-dragon-001', 'seed-player-001', 'تنين البداية التجريبي', 'classic', 'COMMON',
  1, 0, 'NORMAL', 'none', 'auto', 1, 0, 0, 0, '{"seed":true}'
)
ON CONFLICT(id) DO UPDATE SET
  name = excluded.name,
  skin = excluded.skin,
  rarity = excluded.rarity,
  level = excluded.level,
  skill_level = excluded.skill_level,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');

INSERT INTO inventory (player_id, item_key, quantity_units, payload_json)
VALUES ('seed-player-001', 'egg_1', 3, '{"seed":true}')
ON CONFLICT(player_id, item_key) DO NOTHING;

INSERT INTO missions (id, mission_version, title, description, target_units, reward_json, active)
VALUES
  ('dt_login', 1, 'تسجيل الدخول اليومي لعالم التنانين', 'استلام المكافأة', 1, '{"stars":0,"corn":140}', 1),
  ('dt_feed', 1, 'أطعم التنانين 25 مرة', 'إطعام', 25, '{"stars":0,"corn":210}', 1),
  ('dt_merge', 1, 'ادمج 15 بيضة تنين', 'إلى البيض', 15, '{"stars":0,"corn":260}', 1),
  ('dt_errands', 1, 'سلّم 5 قرابين لحراس المعبد', 'إلى المعبد', 5, '{"stars":0,"corn":310}', 1),
  ('dt_claims', 1, 'اربح 3 مواجهات في الحلبة', 'إلى الحلبة', 3, '{"stars":0,"corn":380}', 1)
ON CONFLICT(id) DO UPDATE SET
  mission_version = excluded.mission_version,
  title = excluded.title,
  description = excluded.description,
  target_units = excluded.target_units,
  reward_json = excluded.reward_json,
  active = excluded.active,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');

INSERT INTO player_missions (player_id, mission_id)
VALUES ('seed-player-001', 'dt_login')
ON CONFLICT(player_id, mission_id) DO NOTHING;
