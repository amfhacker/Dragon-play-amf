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

## Migration source alignment still required before another migration

The tracked root migration filenames now use the exact version identifiers in the production ledger above, and a source file exists for `20261210004233 / telegram_player_state_guarded_save`. This is **identifier alignment only**, not proof that every historical local SQL body is byte-for-byte the SQL previously applied in production. A comparison of whitespace-normalized function bodies found that the local `telegram_player_state_atomic` save function differs from the live `save_legacy_player_state_atomic_impl`; therefore the checked-in guarded-save reconstruction is not yet sufficient to certify a clean database rebuild. Do not run `supabase db push`, replay the migration directory, or apply this reconstructed migration until the implementation body and the rest of the historical SQL have been reconciled against production.

The live public RPC validates outer argument types and delegates to `public.save_legacy_player_state_atomic_impl`. Its wrapper definition was read from production and recorded in the reconstructed migration, but the implementation's body is not yet source-equivalent to the local pre-guard migration. The file is a recovery aid, not an authorization or instruction to execute DDL.

## Database data backup limitation

Supabase's current official backup guidance says downloadable managed database backups are not available on the Free plan and recommends regular `supabase db dump` exports with off-site storage. See [Supabase Database Backups](https://supabase.com/docs/guides/platform/backups) and the [Production Checklist](https://supabase.com/docs/guides/deployment/going-into-prod).

This execution environment has no `pg_dump`, `psql`, or Supabase CLI, and no direct PostgreSQL connection string/password is configured. The available Supabase API key is not a database password. Therefore a full data dump has **not** been created or validated. GitHub is public, so do not use the game repository as a cleartext player-data archive. Before any operation that changes or migrates player data, obtain a real logical/managed backup in a private, access-controlled off-site location and perform a restore test. Schema and rollback scripts may be versioned here; player data may not.

## Verified-player transfer assessment — 2026-12-12

At the user's explicit direction, the transfer was assessed without creating a backup. Read-only checks found 2 Telegram-verified profiles; both already have complete manifests, all 8 expected state sections, valid snapshots accepted by the current Legacy load-handler contract, and matching wallet/dragon summaries. The database contains 9 dragons, 22 inventory rows, 10 player-mission rows, and 0 rows in the legacy `player_saves` table. No verified profile was incomplete. The new relational/manifest state is therefore already populated for these players; there was no old `player_saves` row left to copy, and no DML or DDL was needed or executed. These are aggregate counts only; no Telegram IDs or player payloads are recorded here.

This verifies the production data's compatibility with the current branch's load contract, not that the branch has been deployed to Vercel Production. Production deployment remains unchanged and requires its own release decision.

## Recovery gates for the next changes

1. Reconcile each historical migration's SQL body with the deployed schema and restore the exact guarded-save implementation before treating a fresh database rebuild as reproducible. Migration filenames are already aligned; do not rewrite the remote ledger.
2. The user explicitly waived a backup for the requested player-data transfer on 2026-12-12. No transfer write was needed after the read-only checks above. Keep keys, database URLs, and player exports out of this public repository; warn about the absence of a recovery copy before any future data-changing operation.
3. Design each schema change as a small additive migration with explicit constraints, RLS/grants, and a reviewed compensating rollback. Test it against isolated Postgres before production where possible; do not apply a migration whose expected existing schema has not been checked.
4. Apply only after verifying the exact project ref, migration contents, pre/post table/function/policy state, and the backup's restore path. Verify the migration ledger and application integration afterward.
5. Keep Vercel Production on its existing deployment until the complete release gates in the foundational plan pass.
