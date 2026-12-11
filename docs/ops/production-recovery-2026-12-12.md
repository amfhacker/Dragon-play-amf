# Production recovery baseline — 2026-12-12

## Scope and safety

This file is a **source/schema recovery baseline**, not a database-data backup. The connected GitHub repository `amfhacker/Dragon-play-amf` is public. Do not commit Telegram IDs, player rows, auth records, credentials, or raw production dumps to it. This baseline intentionally contains only migration metadata, project/version identifiers, and recovery instructions.

No production database migration was applied while preparing this baseline.

## Code recovery point

The Vercel Production code baseline observed before this database work is commit `3b17cbeb33f0eab473752d76cd9656fac6291228` on `release/v2-foundation`. It is preserved in GitHub by annotated tag [`db-update-baseline-20261212`](https://github.com/amfhacker/Dragon-play-amf/tree/db-update-baseline-20261212).

To restore the code branch pointer, check out the tag or reset the release branch to that commit after review. To undo a later code-only commit, prefer a reviewed `git revert` rather than force-pushing a shared branch. Vercel Production deployments must remain unchanged until a separately approved release.

## Supabase production reference

- Project: `dragon-play-amf`
- Project ref: `gvrehmjqovecawwgbgqk`
- Status: `ACTIVE_HEALTHY`
- PostgreSQL: `17.12.0.002`
- Current applied migration ledger from Supabase MCP:

| Applied version | Applied name |
|---|---|
| `20261201213348` | `foundation` |
| `20261202000515` | `player_saves_insert` |
| `20261202001052` | `adsgram_chain` |
| `20261204171219` | `relational_game_schema` |
| `20261204173806` | `seed_daily_missions` |
| `20261204180212` | `player_state_sections` |
| `20261205211633` | `drop_legacy_wallets` |
| `20261205211756` | `player_social_state` |
| `20261210003320` | `telegram_player_state_atomic` |
| `20261210004233` | `telegram_player_state_guarded_save` |
| `20261211000018` | `profile_identity_hardening` |

Supabase reported 2 profile rows, 2 wallet rows, 9 dragon rows, and 16 player-state-section rows at inspection time. These are aggregate counts only; this file contains no player data.

## Drift that must be resolved before another migration

The repository's migration filenames do not use the exact applied version identifiers shown above. The production-only migration `20261210004233 / telegram_player_state_guarded_save` has no matching migration file in the tracked repository. The profile hardening migration is tracked locally as `202612110001_profile_identity_hardening.sql`, while production records `20261211000018`. Earlier base migrations also have differing local/applied versions. Do not run `supabase db push`, replay the migration directory, or infer equivalence from migration names until the applied SQL is reconstructed, reviewed, and aligned with Git.

The live save RPCs are `public.save_legacy_player_state_atomic` and `public.save_legacy_player_state_atomic_impl`; the public RPC validates outer arguments and delegates to the implementation. The applied guarded-save migration should be restored to version control before changing this path.

## Database data backup limitation

Supabase's current official backup guidance says downloadable managed database backups are not available on the Free plan and recommends regular `supabase db dump` exports with off-site storage. See [Supabase Database Backups](https://supabase.com/docs/guides/platform/backups) and the [Production Checklist](https://supabase.com/docs/guides/deployment/going-into-prod).

This execution environment has no `pg_dump`, `psql`, or Supabase CLI, and no direct PostgreSQL connection string/password is configured. The available Supabase API key is not a database password. Therefore a full data dump has **not** been created or validated. GitHub is public, so do not use the game repository as a cleartext player-data archive. Before any operation that changes or migrates player data, obtain a real logical/managed backup in a private, access-controlled off-site location and perform a restore test. Schema and rollback scripts may be versioned here; player data may not.

## Recovery gates for the next changes

1. Reconstruct and commit the exact guarded-save migration from the live function definition, then reconcile all applied migration version IDs with the repository without rewriting remote history.
2. Secure and verify an off-site logical backup before destructive or data-transforming changes. Keep keys, database URLs, and player exports out of this public repository.
3. Design each schema change as a small additive migration with explicit constraints, RLS/grants, and a reviewed compensating rollback. Test it against isolated Postgres before production where possible; do not apply a migration whose expected existing schema has not been checked.
4. Apply only after verifying the exact project ref, migration contents, pre/post table/function/policy state, and the backup's restore path. Verify the migration ledger and application integration afterward.
5. Keep Vercel Production on its existing deployment until the complete release gates in the foundational plan pass.
