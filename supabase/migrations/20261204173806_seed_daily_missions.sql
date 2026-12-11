-- Canonical daily mission definitions used by the current game rules.
insert into public.missions (id, title, description, target, reward, active)
values
  ('dt_login', 'تسجيل الدخول اليومي لعالم التنانين', 'استلام المكافأة', 1, '{"stars":0,"corn":140}'::jsonb, true),
  ('dt_feed', 'أطعم التنانين 25 مرة', 'إطعام', 25, '{"stars":0,"corn":210}'::jsonb, true),
  ('dt_merge', 'ادمج 15 بيضة تنين', 'إلى البيض', 15, '{"stars":0,"corn":260}'::jsonb, true),
  ('dt_errands', 'سلّم 5 قرابين لحراس المعبد', 'إلى المعبد', 5, '{"stars":0,"corn":310}'::jsonb, true),
  ('dt_claims', 'اربح 3 مواجهات في الحلبة', 'إلى الحلبة', 3, '{"stars":0,"corn":380}'::jsonb, true)
on conflict (id) do update set
  title = excluded.title,
  description = excluded.description,
  target = excluded.target,
  reward = excluded.reward,
  active = excluded.active,
  updated_at = timezone('utc', now());
