# تصميم ملكية الآثار وCAS لـ`egg.move_or_merge`

**الحالة حتى 2026-12-19:** هذه الوثيقة تصميم ملكية؛ أُضيف لاحقًا helper داخلي محلي محدود لـ`egg.move_or_merge` يكتب اللوحة و`player_merge_progress` فقط. لا route أو ربط React، ولا تطبيق migration أو اختبار كتابة إلى D1 الحية أو نشر. المرحلة 4 مفتوحة و`restoration: partial`.

## 1. النتيجة التنفيذية

أصبح الدمج اليدوي المصغّر مقبولًا في helper مستقل `moveOrMergePlayerEggCell()` فقط: يحول زوجًا متساويًا إلى `next` ويكتب اللوحة ومؤشرات الدمج/الفقس والقلوب في `player_merge_progress` ضمن Coordinator/CAS. لا يستهلك شحنة ولا يمنح CORN أو XP أو تقدم مهام/تحالف أو Fortune/مضاعفات. يبقى `movePlayerEggCell()` رافضًا للدمج المتساوي؛ نتيجة helper الجديد لا تعني اكتمال مكافآت الدمج.

أهم ملاحظة من مراجعة الكود: `autoMergePlayerEggItems()` يكتب حاليًا `stats.autoMergeBoosters`, `stats.totalMerges`, `competition.battlePass.xp`, `alliance.pack.coopProgress.coop_eggs` و`stats.treasury.energyEarnedToday` داخل `player_state_sections`. هذا يتعارض مع عقد v1.1 الذي يجعل تلك الأقسام إسقاطات. لذلك لا يجوز نسخ نمطه إلى الدمج اليدوي أو اعتماد نجاح اختباراته وحده برهانًا على canonical ownership. قبل توسيع intents البيض، يلزم قرار منفصل لتصحيح/ترحيل auto-merge إلى الملاك المعيارية أو إبقاء قدرته الداخلية غير متصلة بواجهة/جاهزية اللعبة.

## 2. مصفوفة المالك المثبت والمقترح

تمييز الحالة مهم: «مثبت الآن» يعني أن الشفرة/المخطط الحاليين يثبتان مصدرًا مناسبًا لنطاقه فقط؛ «مقترح» لا يعني أنه مطبق أو صالح للكتابة اليوم.

| أثر `egg.move_or_merge` | المالك الحالي المثبت بالأدلة | القرار/المالك المستهدف | migration/aggregate وإصدار CAS | حاجز الإثبات قبل قبول intent |
|---|---|---|---|---|
| صلاحية النوع و`next` و`cornValue` | `EGG_ITEM_META` في `src/data/eggItemCatalog.ts`؛ كتالوج مشترك، لا حالة لاعب | يبقى كتالوج خادم واحد؛ يضاف `catalogVersion` ثابت معروف للـWorker/receipt، ولا يرسل العميل الناتج | لا جدول لاعب؛ إصدار build/catalog registry. يسجل `catalogVersion` في receipt | fixture يثبت `egg_1 → egg_2` و`egg_10 → egg_love` و`egg_love.next = null`، ورفض version مجهول، وعدم قبول ناتج من العميل |
| اللوحة والخلايا و`board_version` | `player_egg_boards`, `player_egg_cells` في migration 0008 | تبقى مالك اللوحة؛ النقل/الدمج يزيد `board_version` مرة واحدة | موجود محليًا؛ CAS على `board_version` مع شروط الخلايا نفسها داخل batch | نجاح/رفض، نسخة قديمة، تزامن، وقراءة الخلايا بعد الكتابة |
| رصيد CORN والـledger | `player_wallets` و`wallet_ledger`؛ `wallet_version` في 0009 | يبقيان مالك الرصيد والحركة؛ حساب المنحة من الكتالوج ومصادر modifiers فقط | موجود محليًا؛ `wallet_version`؛ قيد ledger الفريد `(player_id, operation_id, currency_code)` | رصيد/ledger متسقان، لا سالبية، replay بلا قيد ثانٍ، rollback شامل |
| شحنة الدمج الآلي/الأدوات | حاليًا قيمة `stats.autoMergeBoosters` داخل projection؛ غير canonical | `inventory` الموجود يصبح مالك كميات العناصر القابلة للتكديس فقط بعد اعتماد تصنيف `item_key`، ومسارات منح/استهلاك كل الشحنات. لا تخزن نسخة ثانية في stats | إضافة `player_inventory_state(player_id, inventory_version, updated_at)` كـCAS aggregate؛ `inventory` يحتفظ بالكمية، وتحديث الكمية والنسخة ذري. لا تهاجر القيمة من JSON ولا تهيئ رصيدًا قديمًا | اختبارات قيد الكمية وعدم السالب، stale CAS، منح واستهلاك ذريان، وعدم وجود seed/backfill ضمن migration. لا يُقبل auto-merge حتى كل مصادر المنح والاستهلاك تتبع المالك نفسه |
| `totalMerges`, `totalEggsHatched`, hearts | `stats` projection؛ `player_feed_progress` يملك فقط feed-generated rollup الحالي | جدول `player_merge_progress` يكون مالك آثار merge المحددة: `progress_version`, `total_merges`, `total_eggs_hatched`, `hearts`; لا توسعة ملكية feed | إنشاء aggregate per-player additive مع FK وقيود integers nonnegative و`progress_version >= 1`; لا backfill من JSON | لكل intent تحديد أي عداد يزيد. يدوي: وفق reducer الحالي +1/+1 وhearts 12 أو 140 حسب الناتج. auto: total_merges بعدد الأزواج ولا يغير hatch/hearts وفق reducer. اختبار no-op/replay/rollback |
| `dt_merge` والتقدم اليومي | `dailyTasks` projection؛ لا daily task owner يثبت semantics الحالية | جدول `player_daily_task_progress` keyed بـ`player_id, task_id, period_key`; تعريف `task_id,target,reset_timezone` من catalog إصدار خادمي؛ المسار يزيد بحد target | `task_version` على صف التقدم؛ المفتاح الفريد يمنع صفًا ثانيًا للفترة. `period_key`/منطقة اليوم يجب حسمهما قبل migration | اختبار تغيّر اليوم على حدود timezone، target cap، claim منفصل وفريد. لا تُدرج `dt_merge` حتى تثبيت timezone ومرجع task/version |
| Battle Pass XP | `player_feed_progress.battle_pass_xp` يملك feed فقط؛ `competition.battlePass.xp` projection | migration المحلية `0014` تنشئ `player_battle_pass_progress` keyed باللاعب والموسم؛ لا season catalog/selector أو intent merge موصول بعد | `(player_id, season_id)` PK مع `progress_version`, `xp`, `catalog_version`; schema محلي فقط ولم يطبق على D1 الحية. لا نقل XP من projection | اختبارات XP للموسم الصحيح فقط، موسم مغلق/غير موجود، replay، وتنافس؛ لا تُضاف XP من الدمج قبل اختيار موسم خادمي موثوق |
| `coop_eggs` | `alliance.pack.coopProgress` projection وفي reducer الحالي fallback للعرض بقيمة 145 | لا يُعتمد الرقم 145 كحقيقة. بعد وجود نظام alliance canonical، `alliance_egg_progress` keyed بـ`alliance_id`/موسم، أو سجل مساهمات immutable مع rollup مشتق | لا migration مستقلة قبل تعريف `alliances`, membership/role, season key. إصدار CAS على aggregate المشترك + تحقق عضوية/صلاحية وقت العملية | اختبار عضو/غير عضو، تغيير العضوية المتزامن، كيان تحالف واحد، عدم إنشاء قيمة بداية ضمنية من DTO، replay لحدث المساهمة |
| Blitz وincubation وeggSurge | `blitzSecLeft`, `pack.talents`, `activeBuffs` في GameState client/current reducer؛ لا مصادر server-owned مثبتة | تحتاج ملاكًا منفصلين: `player_effects` لأثر لاعب مؤقت (وقت مطلق وsource/version)، و`alliance_talent_state` للموهبة المشتركة عند تثبيت قواعدها. blitz يحتاج تعريف هل هو حدث لاعب أم حدث عالمي | مقترح `player_effects` مع `effect_id`, `effect_key`, `starts_at`, `expires_at`, `source_operation_id`, `effects_version`; لا migration حتى تثبيت مصدر منح/إلغاء blitz وeggSurge وincubation | اختبارات زمن خادمي ثابت، حدود start/end، stale effect version، والتزامن مع الانتهاء؛ لا تعتمد countdown العميل ولا قيمة talent في JSON |
| soft-cap و`energyEarnedToday` | `wallet` يملك الرصيد؛ treasury JSON projection حالي لا يثبت عداد soft-cap canonical | عداد earned-today جزء من قواعد اقتصاد CORN ويحتاج جدولًا keyed باللاعب/عملة/period، أو قاعدة اشتقاق موثقة من ledger. لا يبقى treasury JSON مصدرًا | خياران يحتاجان حسمًا: `player_economy_periods(player_id,currency_code,period_key,earned_units,version)` أو rollup قابل لإعادة البناء من ledger. الأفضلية تحددها حدود كلفة/سياسة اليوم؛ لا migration قبل حسم period/reset | اختبار soft cap عبر عدة intents، replay، تغيير اليوم، rollback، تطابق aggregate مع ledger/مصدر الحدث |
| Fortune ownership وRNG | migration 0011 تنشئ جداول `player_god_card_state` و`player_god_cards` فقط؛ لا تهيئة أو مسار grant/activate مثبت. Reducer الحالي يفحص `owned` لا `active` | ملكية البطاقة من جداول 0011 بعد intent grant/activation موثوق؛ يجب حسم هل السلوك يتطلب `owned` أم `active` ومراجعة اختلاف reducer | `card_version` موجود؛ إضافة owner path وليس backfill. receipt يجب أن يحفظ `catalogVersion`, cardVersion المقروء، RNG outcome والنتيجة النهائية | اختبارات player بلا صف card state = fail-closed، غير مالك/غير فعال حسب القرار، RNG deterministic test seam، replay يعيد نفس النتيجة دون roll، operation ID مختلف لا يعيد استخدام عشوائية مخزنة |
| receipt و`player_state_meta` | `operation_receipts` وCoordinator؛ watermark يرفع داخل batch | receipt يوثق نتيجة الدمج، payload hash، إصدارات كل aggregates قبل/بعد، versions للكتالوج/الموسم/الأثر وقرار Fortune إن كان فعّالًا | coordinator موجود محليًا؛ كل aggregate مكتوب له statement CAS؛ وكل مصدر read-only حاسم للقرار يجب تثبيت نسخته في شروط الكتابة أو إعادة فحص ذرية قبل commit | replay مطابق يعيد نتيجة محفوظة؛ hash مختلف يرفض؛ كل الكتابات والreceipt وwatermark إما كلها أو لا شيء |

## 3. migrations المحلية المثبتة والمتطلبات الباقية — غير مطبقة على D1 الحية

المigrations `0012` إلى `0014` موجودة في السلسلة المحلية ومجربة عبر SQLite، لكنها لم تُطبق على D1 الحية؛ تنشئ إصدار inventory، وتقدم الدمج، وprogress للـBattle Pass بالموسم. وجود schema لا يثبت initialization أو intents أو صحة الموسم المختار. البنود أدناه تصف حدود هذه الجداول وما بقي من شروط؛ المقترحات `0015+` تظل غير منفذة. لا حذف/إعادة تسمية أو استيراد من Supabase أو backfill من أقسام JSON أو تهيئة صامتة للاعبين الحاليين.

### 0012 — إصدارات مخزون اللاعب

- `player_inventory_state(player_id PRIMARY KEY REFERENCES players ON DELETE CASCADE, inventory_version INTEGER NOT NULL DEFAULT 1 CHECK integer >= 1, updated_at INTEGER NOT NULL ...)`.
- تبقى `inventory(player_id,item_key,quantity_units,payload_json,updated_at)` جدول الكمية القائم؛ لا تُكرر الشحنة في جدول آخر. `payload_json` ليس مصدرًا لكمية الدمج.
- migration لا تنشئ أي صفوف ولا تعدل inventory الحالية. لا backfill من `stats.autoMergeBoosters`; صف aggregate الغائب يجعل mutation `inventory_not_ready` حتى initialization خادمي صريح.
- قبل اعتمادها: حصر كل `item_key` ومصدر منحه/استهلاكه، والتحقق هل أدوات الدمج كلها عناصر تكديس بالفعل أم حالات ذات semantics أخرى.

### 0013 — تقدم دمج اللاعب ومهامه

- `player_merge_progress(player_id PRIMARY KEY, progress_version INTEGER NOT NULL DEFAULT 1, total_merges INTEGER NOT NULL DEFAULT 0, total_eggs_hatched INTEGER NOT NULL DEFAULT 0, hearts INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, FK players)`؛ كل الأعداد integer وغير سالبة.
- لا ينسخ القيم الحالية من `player_state_sections` أو `player_feed_progress`. إن كانت هناك لاعبين سابقون، يبقى aggregate غائبًا إلى initialization مسموح ومحدد؛ لا يستنتج تاريخًا غير موثق.
- تعريف يوم/فترة المهام يحتاج قرار timezone قبل SQL. بعد الحسم: `player_daily_task_progress(player_id,task_id,period_key,task_version,progress_units,updated_at, PRIMARY KEY(player_id,task_id,period_key))`, مع uniqueness للقيم وتعريف `task_id`/الهدف خارج حالة اللاعب في catalog إصدار.
- لا تدمج `dt_merge` بهذا migration قبل معرفة timezone الذي يعتمد عليه reducer/UI، وهل يحتفظ التقدم عبر المواسم/اليوم.

### 0014 — Battle Pass per season (schema محلي موجود)

- `player_battle_pass_progress(player_id, season_id, progress_version, xp, catalog_version, updated_at, PRIMARY KEY(player_id,season_id), FK player/season catalog)`.
- يلزم catalog/season selector خادمي canonical قبل إسناد XP؛ لا تستخدم `ACTIVE_SEASON` في React وحدها كمرجع. XP يُسند إلى موسم واحد معلوم وقت العملية، لا إلى JSON `competition`. لا يكتب intent الدمج المصغّر هذا الجدول.
- لا backfill من XP الحالي أو دمج تلقائي مع `player_feed_progress`; يلزم خطة owner migration منفصلة لو أردنا الحفاظ على تقدم قائم، ولا يُستنتج من بيانات غير canonical.

### 0015+ — المجالات المشتركة/المؤقتة، بشروط قبل التصميم النهائي

- Alliance: لا تكتب `alliance_egg_progress` حتى يوجد مخطط تحالف/عضوية وFK حقيقي وقرارات membership/season. الأفضل جدول مساهمات event keyed بـ`alliance_id, operation_id` ثم rollup، أو aggregate مشترك مع `alliance_version`؛ نختار بعد تقييم متطلبات التاريخ والتدقيق.
- Effects/economy period: لا migration قبل تثبيت مصدر وتوقيت blitz/incubation/eggSurge، timezone/period لsoft-cap، ومعنى إعادة إسناد الأثر عند الانتهاء. لا نضيف جداول عامة لحقول مجهولة.
- GodCards: 0011 تحتاج initialization/grant/activation paths واختبارات CAS، لا migration لتكرار جدول الملكية. لا backfill أو تفعيل تلقائي لبطاقة Fortune.

**قاعدة تنفيذية:** لا ينشأ migration واحد بعنوان «merge rewards» يحول projections إلى حقيقة بالجملة. نفصل المجالات وملاكها ومصادر إنشائها/استهلاكها، ونختبر كل schema من قاعدة فارغة ومن upgrade لقاعدة synthetic موجودة. لا تستخدم قاعدة حيّة أو seed بيانات المستخدم.

## 4. نموذج CAS ومعاملة الدمج المقصودة

مدخل داخلي بعد تثبيت القرار: `operationId`, `expectedBoardVersion`, و`fromIndex/toIndex`؛ versions الأخرى تأتي من snapshot موثوق خادميًا ولا يختارها العميل. هوية اللاعب من الجلسة عند إنشاء route مستقبلية.

قائمة الإصدارات المطلوبة تتحدد بحسب الآثار المفعلّة في العملية. للدمج بلا modifiers ولا Fortune: `eggBoard`, `wallet`, `inventory` إذا استهلكت شحنة، `mergeProgress`, `battlePass:<season>`, و`dailyTask:<task>/<period>` إذا تحديث المهمة متفق عليه. `allianceEggs:<alliance>` يدخل فقط إذا كان اللاعب عضوًا موثوقًا وكان ذلك الأثر ضمن العقد. `effects` و`godCards` read-set يجب التحقق من ثباته أثناء الكتابة حتى لا تُسجل مكافأة على modifier تغير قبل commit.

المعاملة الذرية تشمل: CAS اللوحة وتحديث الخليتين، كل aggregates المكتوبة وإصداراتها، خصم العنصر إن وجد، wallet/ledger عند CORN غير صفري، task/pass/alliance progress، receipt مع `payloadHash` وcatalog/modifier versions، و`player_state_meta` watermark مرة واحدة. كل update مشروط بالإصدار القديم وبقيم/ملكية الصفوف التي بُني عليها الحساب. أي `expectedChanges` غير مطابق يسبب rollback للدفعة كلها. لا يُعد `domainVersionsBefore/After` في JSON receipt بديلًا عن CAS SQL predicates.

**قيد مهم:** Coordinator الحالي يضيف حراسًا لعدد الصفوف وإيصالًا وwatermark، لكنه لا يثبت CAS لكل aggregate وحده. كل statement يجب أن يحمل predicate النسخة الخاصة به. كما أن قراءة state متعددة الاستعلامات قبل batch لا تنشئ snapshot متسقًا بذاتها؛ يجب إما تضمين شروط read-set في statements أو تصميم transaction/guards تمنع قبول قرار بني على owner تغيّر.

## 5. خطة اختبارات SQLite قبل فتح التنفيذ

تُكتب المواصفات والاختبارات على `DatabaseSync(':memory:')` مع migrations المحلية فقط. لا Cloudflare API ولا D1 حية. اختبارات القبول المصغر أضيفت بجانب اختبارات `tests/d1Schema.test.ts` مع حفظ رفض الحالات غير الصالحة.

### A. اختبارات migration/الملكية

1. migration من قاعدة فارغة ينشئ الجداول والـFK/PK/check/unique/indexes؛ لا inserts تلقائية في aggregates ولا backfill من JSON.
2. upgrade بعد 0001–0011 مع synthetic player وJSON projections متضاربة: migrations لا تختار projection مصدرًا ولا تنسخ رقمًا منها؛ بيانات legacy تبقى كما هي.
3. منع الكميات السالبة/الكسرية، نسخ CAS صفرية/كسرية، orphan player، duplicate player-season/task-period/alliance-operation.
4. inventory item واحد فقط يملك الشحنة؛ لا صفان يمثلان نفس charge ولا payload يغيّر quantity canonical.
5. لا صف `player_god_card_state` يعني Fortune unknown/uninitialized وليس owned=false كترقية صامتة؛ grant/active constraints تختبر منفصلة بعد وجود المسار.
6. migration لا تزرع `coop_eggs=145` أو task/pass/effect rows تلقائيًا.

### B. اختبارات intent وCAS/replay بعد تنفيذ المالك

1. نجاح `egg_1 → egg_2`: `from` يصبح فارغًا، الهدف الناتج من الكتالوج، كل إصدارات المجالات المكتوبة +1 مرة، والـreceipt يطابق الحالة المعاد قراءتها.
2. `egg_love` بلا next، خلية مقفلة/فارغة، نفس الخلية، نوعين مختلفين: النتيجة المحددة لكل حالة، ولا كتابة اقتصادية عند الرفض. النقل/التبديل يظل بلا مكافآت.
3. CORN: قيمة `cornValue` من catalogVersion المثبت × multipliers خادمية فقط؛ اختبار rounding وsoft-cap؛ ledger واحد يساوي delta والرصيد بعد العملية.
4. modifiers: عند غياب canonical/expired/stale source رفض fail-closed أو تطبيق قاعدة موثقة؛ اختبارات الحدود الزمنية والنسخة لا تقرأ client countdown.
5. XP والمهمة والعدادات/hearts: التأثيرات الدقيقة من قواعد reducer المؤكدة لكل نوع merge، لا حقول JSON projections؛ تحقق source operation id/season/period.
6. item/charge: مع شحنة واحدة تخصم مرة، من دون شحنة لا merge، rollback إذا لم يتأثر صف inventory المتوقع.
7. Fortune: result/RNG محفوظ في receipt؛ replay يرد نفس outcome ولا يعيد random؛ owner uninitialized/غير مملوك يمنع bonus.
8. replay مطابق: نفس receipt والنتيجة، دون زيادة نسخ أو ledger أو event/task progression مرة ثانية.
9. نفس operationId مع request hash مختلف: `operation_id_reused` بلا أي كتابة.
10. stale CAS: طلبان على نفس `board_version`/versions المشتركة؛ واحد فقط ينجح والآخر conflict، ولا receipt/ledger/آثار جزئية للخاسر.
11. منافسة على aggregate مشترك: لاعبان في alliance واحدة لا يتجاوزان CAS؛ لاعب خارجها لا يستطيع تعديل التقدم.
12. rollback fault injection في كل نقطة كتابة (board، inventory، wallet، progress، task/pass، alliance، ledger، receipt/watermark): snapshot كامل قبل وبعد مطابق عند الفشل.
13. no-op / invalid move / no next: لا تغير `board_version`, versions الأخرى, player watermark, inventory, wallet, task, pass, alliance, أو receipts.
14. قراءة بعد الكتابة: استعلامات جداول الملكية تعيد النتيجة، ثم DTO projection يُشتق منها؛ اختبار عدم التطابق يرفض/يعيد partial ولا يصلح JSON بصمت.

**بوابة القبول المصغّر (2026-12-19):** اجتازت SQLite محليًا كتابة board + `player_merge_progress` فقط مع CAS مستقلين وreceipt. بقي اختبار `egg_love` بلا next مرفوضًا دون كتابة. هذا الاستثناء لا يزيل بوابة الآثار الكاملة: CORN/ledger، الشحنات إن عادت ضمن القواعد، XP/المهام/coop/Fortune/modifiers، وربط API/React وround-trip العام تظل خارج القبول.

## 6. قرارات مطلوبة قبل تحويل المقترح إلى migrations منفذة

- ما المنطقة الزمنية ومفتاح اليوم الذي يحددان `dt_merge` وearned-today soft-cap؟
- هل Battle Pass للموسم الحالي فقط أم يمكن أن تتعايش مواسم مفتوحة؟ وما مصدر تعريف season/version server-side؟
- هل `coop_eggs` يجب أن يبدأ من 145 فعلًا أم أن 145 fallback عرضي في reducer؟ لا نعتمده دون دليل منتج/قواعد.
- ما المصدر الدائم لتفعيل/انتهاء blitz، incubation talent، وeggSurge، وهل كلٌ منها لاعب أم تحالف أم حدث عالمي؟
- هل Fortune يعمل عند `owned` أم `active`؟ الكود الحالي يختبر owned، و`0011` يميز الحقلين؛ يلزم قرار قبل توصيله.
- هل كل booster قيمة تكديسية تمثلها `inventory`، وما كل مسارات grant/consume (صندوق، talents، season ticket)؟
- هل الحفاظ على تقدم legacy مطلوب في D1 dev؟ لا يوجد تفويض أو مصدر canonical لعمل backfill الآن؛ هذا التصميم يفترض no-backfill/no-copy ويحتاج قرارًا منفصلًا قبل أي تهيئة.

إلى أن تُحسم هذه الأسئلة من مصدر منتج/قواعد موثوق، لا يصح الادعاء بأن التصميم المكتوب migration نهائيًا. اختبارات SQLite يمكن تثبت invariants الهيكلية والسلوك المقرر فقط، ولا تخترع قواعد زمن أو ملكية.


## تنفيذ محلي محدود — 2026-12-19

- intent الداخلي `moveOrMergePlayerEggCell()` يعمل فقط على دمج زوج متساوٍ من كتالوج البيض عند وجود `next`; يكتب خلية المصدر والهدف و`player_merge_progress` ضمن `runPlayerMutationCoordinator()` مع CAS مستقل لـ`eggBoard` و`mergeProgress`.
- آثار النطاق هي `total_merges +1`, `total_eggs_hatched +1`, وزيادة القلوب وفق نوع الناتج. لا booster/charge، ولا CORN/ledger أو XP أو task أو alliance/coop أو Fortune أو modifiers. لا تستخدم JSON projections كمالكين. `movePlayerEggCell()` لا يزال مخصصًا للحركة/التبديل.
- اختبارات SQLite على `DatabaseSync(':memory:')` أثبتت نجاحًا وقراءة بعد الكتابة، replay ورفض operationId المعاد بحمولة مختلفة، فائزًا واحدًا في السباق ورفض CAS قديم، rollback للوحة والخلايا والتقدم وwatermark/receipt بعد fault injection، ورفض no-next دون كتابة. لا تثبت هذه الاختبارات تطبيق migrations على D1 أو ربط React/API.
- نتيجة هذه الإضافة: **قبول intent المصغّر فقط**. بقية مصفوفة الآثار وخيارات catalog version والبوابات المذكورة في هذا التصميم تظل متطلبات مفتوحة قبل دمج أي مكافآت إضافية أو إعلان جاهزية المرحلة 4.

## متابعة 2026-12-19 — اختبار عدم المساس بمالكي الآثار الأخرى

أضيف اختبار SQLite يهيئ بيانات موجودة في `player_wallets` و`wallet_ledger` و`player_feed_progress` و`player_battle_pass_progress` وملكية Fortune وإسقاطات `stats`/`competition`/`alliance`، ثم يقارنها قبل وبعد `moveOrMergePlayerEggCell()`. النتيجة `egg_2` ولا تتغير هذه المالكيات/الإسقاطات؛ وهذا يختبر حد النطاق الحالي ولا يعتمد مكافأة CORN أو XP أو Fortune. اختبارات D1 المحلية أصبحت 64/64، والمجموعة العامة 186/186؛ lint/build/dry-run و`git diff --check` نجحت. لم تتغير migrations أو كود الإنتاج، ولم يحدث نشر أو قراءة/كتابة D1 حية.

التصنيف الحالي: wallet/ledger مالك CORN لكنه غير مستخدم في هذا النطاق؛ `player_feed_progress` مالك feed فقط؛ `player_battle_pass_progress` schema 0014 محلي keyed بالموسم لكنه بلا selector موصول بالدمج؛ `player_god_cards` schema ملكية بلا مسار grant/init موثوق. `dt_merge` بلا daily owner/timezone محسوم، وcoop/modifiers/soft-cap بلا مصدر تشغيل canonical كافٍ. لا يثبت الاختبار هذه المجالات غير الموجودة ولا يحسم قواعد المنتج؛ تبقى محظورة من intent إلى أن يثبت المالك والقواعد والـCAS باختبارات منفصلة.
