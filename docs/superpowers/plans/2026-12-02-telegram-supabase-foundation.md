# Telegram Supabase Foundation Implementation Plan

> **For agentic workers:** تنفيذ Native داخل الجلسة الحالية.

**Goal:** إضافة أساس خادمي آمن للتحقق من مستخدم Telegram وتهيئة جداول Supabase للحساب والحفظ والمحفظة دون إزالة الحفظ المحلي الحالي.

**Architecture:** دالة تحقق مستقلة في `server/telegramAuth.ts` تستخدم HMAC-SHA256 حسب وثيقة Telegram. يستهلكها مسار Express `POST /api/telegram/verify` ولا يعمل إلا عند وجود `TELEGRAM_BOT_TOKEN`. يضاف migration أولي لـ Supabase مع RLS وسياسات ملكية اللاعب، بينما تبقى مزامنة GameState لمرحلة لاحقة.

**Tech Stack:** Node.js crypto، Express، TypeScript، PostgreSQL/Supabase migrations، node:test.

**Spec:** متطلبات نقل اللعبة من localStorage إلى Telegram + Supabase الواردة في طلب المستخدم.

## Global Constraints

- لا نثق بـ `initDataUnsafe` في قرارات أمنية.
- لا نضع Bot Token أو Supabase service role في الواجهة أو GitHub.
- كل جدول في schema المكشوف يفعّل RLS.
- لا نحذف `localStorage` قبل اكتمال مسار القراءة والكتابة الخادمي.
- لا نطبق migration على مشروع Supabase حقيقي قبل مراجعة المستخدم وامتلاك معرف المشروع.

## Review Focus

- توقيع HMAC صحيح مع ترتيب الحقول — يغطيه اختبار valid initData.
- تغيير أي حقل أو hash — يغطيه اختبار tampered data.
- بيانات قديمة — يغطيه اختبار auth_date expiry.
- غياب user أو bot token — يغطيه اختبار input validation.
- عدم كشف token في الرد أو السجل — يغطيه اختبار route behavior ومراجعة المصدر.

### Task 1: Telegram initData verifier

**Files:**
- Create: `server/telegramAuth.ts`
- Test: `tests/telegramAuth.test.ts`

**Interfaces:**
- Produces `validateTelegramInitData(rawInitData: string, botToken: string, nowMs?: number, maxAgeSeconds?: number): TelegramAuthUser`
- Throws `TelegramAuthError` with stable codes: `EMPTY_INIT_DATA`, `INVALID_BOT_TOKEN`, `INVALID_HASH`, `EXPIRED_INIT_DATA`, `MISSING_USER`.

- [ ] Write failing tests for valid, tampered, expired, missing-user, and empty-token cases.
- [ ] Run `node --test tests/telegramAuth.test.ts` and verify failure because module is missing.
- [ ] Implement HMAC-SHA256 verification and age check.
- [ ] Run the focused test and full tests.

### Task 2: Express verification endpoint

**Files:**
- Modify: `server.ts`
- Modify: `.env.example`
- Test: `tests/telegramAuth.test.ts` or a focused route test if the existing server harness supports it.

**Interfaces:**
- `POST /api/telegram/verify` accepts `{ initData: string }`.
- Uses `TELEGRAM_BOT_TOKEN` server-side.
- Returns `{ ok: true, user: { id, username, firstName, lastName, languageCode } }` without returning raw initData or token.
- Returns `503` when the token is not configured and `401` for invalid data.

- [ ] Add endpoint behavior tests or a route-level pure handler test.
- [ ] Implement the smallest route integration.
- [ ] Run lint, tests, and build.

### Task 3: Supabase foundation migration

**Files:**
- Create: `supabase/migrations/20261201213348_foundation.sql`
- Create: `supabase/README.md`

**Interfaces:**
- Tables: `profiles`, `player_saves`, `wallets`.
- Each player is identified by a verified `telegram_id`.
- RLS allows a player to read/update only their own save and wallet; wallet balance updates are reserved for server-side operations.
- Admin role is stored in `profiles.role`, but no client policy grants admin writes in this phase.

- [ ] Add tables, indexes, constraints, and RLS policies.
- [ ] Add documentation explaining that the migration is not applied automatically.
- [ ] Review SQL for exposed-table and service-role issues.

### Task 4: Verification and handoff

- [ ] Run `npm install --legacy-peer-deps` using the repository's current dependency ranges.
- [ ] Run `npm run lint`.
- [ ] Run `node --test tests/*.test.ts`.
- [ ] Run `npm run build`.
- [ ] Inspect `git diff` and report remaining integration requirements: Supabase project URL, publishable key, Telegram bot token, and user approval before applying migration.
