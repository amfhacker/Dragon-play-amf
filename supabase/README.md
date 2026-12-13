# Supabase foundation and relational game schema

يستخدم المشروع حاليًا مخططًا انتقاليًا يجمع manifest كاملًا وأقسام حالة
علائقية وإسقاطات متخصصة. لا تعتبر الجداول العلائقية وحدها مصدر القراءة النشط
لكل المسارات إلى أن يكتمل cutover موثق واختباره.

تُحفظ الحالة أيضًا في ثمانية أقسام داخل `player_state_sections`:
`profile`, `eggs`, `content`, `market`, `alliance`, `competition`, `stats`,
و`settings`. توجد كذلك جداول متخصصة للعملات والتنانين والمخزون والمهام.
مسار الحفظ الذري يحدّث هذه التمثيلات معًا؛ يجب التعامل معها كإسقاطات متزامنة
إلى أن يحدد cutover مصدر حقيقة واحدًا ويثبت تطابقه.

تم تطبيق migrations `20261204171219_relational_game_schema.sql` و
`20261204173806_seed_daily_missions.sql` و
`20261204180212_player_state_sections.sql` و
`20261205211633_drop_legacy_wallets.sql` و
`20261205211756_player_social_state.sql` على مشروع `dragon-play-amf`. وهي
تنشئ أو تهيئ:

- `player_wallets` للعملات الخمس فقط: `corn`, `stars`, `amf`, `alliance_coins`, `medals`.
- `dragons` و`inventory`.
- `missions` و`player_missions`.
- `player_state_sections` لأقسام الحالة الثمانية.
- `player_social_state` لحفظ المزادات والأسواق ودليل التحالفات بشكل دائم لكل لاعب.
- `battles` و`battle_results`.
- `leaderboard_snapshots`.
- `auctions` و`auction_bids`.
- `ad_sessions` و`ad_rewards` مع مفاتيح idempotency.
- `admin_roles` و`admin_audit_log`.

تم تفعيل RLS على كل جدول جديد. قراءة بيانات اللاعب مقيدة بـ `auth.uid()`،
بينما العمليات الحساسة مثل منح المكافآت، تسوية المزادات، تعديل الأرصدة
وسجل الإدارة يجب أن تمر عبر خادم موثوق باستخدام المفتاح السري غير المكشوف
للمتصفح.

## الحالة الحالية

يحمّل `server/legacyPlayerStateHandlers.ts` الـsnapshot الكامل من
`player_state_manifests.snapshot` إذا اجتاز التحقق؛ وإلا يحاول إعادة البناء من
الأقسام العلائقية المتوافقة. الحفظ يمر عبر RPC ذرية ويحدّث snapshot والأقسام
والإسقاطات في معاملة واحدة. هذا يحمي من التعارض البنيوي، لكنه لا يثبت استحقاق
الأرصدة أو المكافآت التي يرسلها العميل؛ لذلك لا تعتبر الاقتصاد الحالي خادميًا
بشكل كامل.

تُحفظ الحالة الاجتماعية الحالية كـsnapshot خاص بكل لاعب، وليست سوقًا أو تحالفًا
مشتركًا بين الحسابات. يلزم مسار خادمي transactional وجداول مشتركة قبل وصف
المزاد أو التحالف أو التصنيف بأنه متعدد اللاعبين فعليًا.

## إعدادات Vercel والبيئات

يستخدم Vite المتغيرات `SUPABASE_URL` و`SUPABASE_PUBLISHABLE_KEY` للعميل،
ويقبل أيضًا بدائلي `NEXT_PUBLIC_SUPABASE_URL` و
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. المفتاح العام ليس سرًا؛ أما
`SUPABASE_SERVICE_ROLE_KEY` و`TELEGRAM_BOT_TOKEN` و
`TELEGRAM_SESSION_SIGNING_SECRET` فهي متغيرات خادمية فقط ولا تستخدم بادئة
`VITE_`. لا تضع أسرار Production في Preview عام؛ استخدم مشروع Supabase
معزولًا للاختبار متى أمكن.

تحتاج عملية إنشاء لاعب جديد إلى جلسة Supabase Auth مجهولة كما يظهر في
`src/services/legacyTelegramSession.ts`، بعد رفض bootstrap الأول برمز
`SUPABASE_AUTH_REQUIRED`. اللاعب الموجود يُحلّ بمعرف Telegram الموثّق دون
إنشاء جلسة Auth جديدة. لذلك يجب تفعيل Anonymous Sign-Ins في البيئة التي ستختبر
إنشاء لاعبين جدد، مع إبقاء صلاحيات الكتابة المباشرة مقيدة بـRLS.

## تنبيه قبل أي migration

ملف `docs/ops/production-recovery-2026-12-12.md` يوثق أن جسم تنفيذ
`save_legacy_player_state_atomic_impl` في المصدر المحلي لا يطابق التنفيذ الحي
المقروء من Production. تطابق أرقام migrations لا يثبت تطابق أجسام SQL. لا تشغّل
`supabase db push` أو تعِد تشغيل migrations قبل استعادة المطابقة ومراجعة المخطط
في بيئة اختبار معزولة.

## إعداد عميل المتصفح

يستخدم العميل رابط المشروع ومفتاح `publishable` فقط. لا تضع
`SUPABASE_SERVICE_ROLE_KEY` أو `TELEGRAM_BOT_TOKEN` داخل متغير يبدأ بـ `VITE_` أو
داخل الحزمة المنشورة أو مستودع GitHub.

قبل اختبار تسجيل لاعب جديد، تحقق من تفعيل **Authentication → Providers →
Anonymous Sign-Ins** في مشروع الاختبار، ومن إعداد متغيرات Vercel بأسمائها
الموثقة أعلاه لكل بيئة. لا تستخدم رابط Production كقيمة افتراضية لبيئة Preview،
ولا تضف سياسات عامة مثل `to authenticated using (true)`.

## V2: الاقتصاد الأولي

الترحيل `migrations/v2/202612090001_v2_foundation.sql` هو أساس مساحة V2،
والترحيل `migrations/v2/202612100001_v2_daily_login_economy.sql` يضيف محفظة
الذرة والنجوم، سجلًا ماليًا، مطالبة الدخول اليومية `dt_login` (١٤٠ ذرة)،
ودالة `public.v2_player_operation` المعاملاتية. لا تغيّر هذه الترحيلات جداول
Legacy. يجب تطبيق ترحيلات V2 على بيئة اختبار Supabase والتحقق منها قبل تفعيل
الواجهة أو نشرها؛ لم يجر تطبيقها على قاعدة بيانات المشروع ضمن هذا التغيير.

Anonymous Auth هوية مؤقتة فقط إلى أن يتحقق الخادم من Telegram `initData`
ويربط `telegram_user_id` الموثق بحساب Auth. لا يحتفظ عميل المتصفح بجلسة Auth؛
لذلك يجب أن يعيد مسار Telegram الموثق تهيئة الهوية عند بدء الجلسة.
