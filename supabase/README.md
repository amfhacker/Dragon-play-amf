# Supabase foundation and relational game schema

يستخدم المشروع الآن الحفظ العلائقي كمصدر الحالة الدائم. يحتفظ جدول
`player_saves` بالهوية وإصدار الحالة ووقت التحديث فقط؛ وقد أُزيل العمود
`game_state` نهائيًا في migration `20261204180212_player_state_sections.sql`.

تُحفظ الحالة في ثمانية أقسام مستقلة داخل `player_state_sections`:
`profile`, `eggs`, `content`, `market`, `alliance`, `competition`, `stats`,
و`settings`. أما العملات والتنانين والمخزون والمهام فتُحفظ في جداولها
المتخصصة، ويعيد التطبيق تركيب `GameState` عند التحميل.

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

مسار اللعبة الحالي يستخدم `relationalGameRepository.ts` و
`relationalPlayerStateService.ts` للحالة الأساسية، و
`socialPersistenceService.ts` للمزادات والتحالفات. لا يقرأ أو يكتب
`player_saves.game_state`. لا يُستخدم `localStorage` أو `sessionStorage`؛
والحالة غير المرتبطة بهوية مصادق عليها تبقى في الذاكرة فقط. الحالة الاجتماعية
تُحفظ كسnapshot سحابي لكل لاعب؛ أما التسوية التنافسية بين لاعبين فتحتاج مسارًا
خادميًا transactional قبل تشغيل اقتصاد متعدد اللاعبين بالكامل.

## إعداد عميل المتصفح

يستخدم العميل رابط المشروع ومفتاح `publishable` فقط. لا تضع
`SUPABASE_SERVICE_ROLE_KEY` أو `TELEGRAM_BOT_TOKEN` داخل متغير يبدأ بـ `VITE_` أو
داخل الحزمة المنشورة أو مستودع GitHub.

قبل تفعيل مسار جلسة العميل في النشر:

1. افتح **Authentication → Providers** في مشروع `dragon-play-amf`.
2. فعّل **Anonymous Sign-Ins**. الجلسة المجهولة المؤقتة تسمح بربط
   `profiles.id` و`player_saves.player_id` و`player_wallets.player_id` مع
   `auth.uid()`.
3. أبقِ سياسات RLS الحالية مفعّلة. المستخدم المجهول يستخدم دور قاعدة البيانات
   `authenticated`، لذلك يجب أن تتضمن السياسات دائمًا شرط ملكية الصف؛ لا تضف
   سياسة عامة من نوع `to authenticated using (true)`.
4. أضف المفتاح العام إلى بيئة النشر باسم
   `VITE_SUPABASE_PUBLISHABLE_KEY`، وأضف `VITE_SUPABASE_URL` بعنوان مشروع
   Supabase الصحيح.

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
