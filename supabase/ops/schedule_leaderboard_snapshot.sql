-- Run only after the additive producer migration has been reviewed and applied
-- to an isolated/staging database, and after pg_cron is enabled there.
-- This script replaces only this named job; it does not touch other Cron jobs.

DO $$
BEGIN
  IF to_regnamespace('cron') IS NULL THEN
    RAISE EXCEPTION 'pg_cron is not enabled; enable it before scheduling leaderboard snapshots';
  END IF;
END;
$$;

SELECT cron.unschedule(jobid)
FROM cron.job
WHERE jobname = 'dragon-amf-leaderboard-snapshot-hourly';

SELECT cron.schedule(
  'dragon-amf-leaderboard-snapshot-hourly',
  '7 * * * *',
  $job$
    SELECT public.generate_leaderboard_snapshot(
      to_char(timezone('UTC', now()), 'YYYY-MM')
    );
  $job$
);
