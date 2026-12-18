# Cloudflare — المرحلة 4: حفظ اللاعب والاقتصاد

## الحالة الحالية

**المرحلة الرابعة غير مكتملة والواجهة غير جاهزة للعب الحقيقي.** يوفّر Worker قراءة محدودة للحالة الأساسية من D1، ومسار تفضيلات العرض، وintent خادميًا واحدًا لإطعام التنين. React يقرأ ويحفظ إعدادات العرض المحدودة بعد جلسة Worker، لكنه لا يستعيد GameState كاملة ولا يربط intents باللعب. لم تُنقل حالة اللعبة الكاملة أو الاقتصاد من Supabase، ولم تُقبل snapshots من العميل.

## ما أُضيف في هذا الجزء

- `GET /api/player/state` و`PUT /api/player/state` محميان بجلسة Worker في cookie `__Host-dragon_session`. يستخرج Worker هوية اللاعب من الجلسة ولا يقبل `playerId` من الطلب.
- عقد `PUT` محدود بـ`muted`, `hapticsEnabled`, `dragonMotionEnabled` وكائن `notificationPrefs` ذي المفاتيح المنطقية `enabled`, `auctions`, `feeding`, `events`, `tasks`. يرفض الحقول الإضافية مثل `wallet` أو الملكيات، ويشترط `Origin` نفسه وحجم body محدودًا.
- `GET /api/player/core-state` محمي بالجلسة ويقرأ ملف اللاعب ومحفظته وتنانينه ومخزونه وتفضيلاته من D1 في استعلام واحد. مصدر الهوية هو الجلسة فقط؛ أي `playerId` يرسله العميل يُتجاهل. AMF يُعاد بوحدة `amfCents` الصحيحة، والقراءة لا تكتب شيئًا.
- يضيف `0002_player_state_api.sql` جدول إصدار عام لحالة اللاعب وجدول إعدادات، وتوسّع `0003_player_notification_preferences.sql` الأعمدة لتفضيلات الإشعارات بخيارات افتراضية آمنة؛ طُبقت 0003 على `dragon-amf-dev` في 2026-12-14 دون نسخ بيانات لاعب. تُهيأ قيمة الإصدار من أقسام D1 الموجودة، إن وجدت. لا ينقل أي شيء من Supabase.
- تحفظ العملية عبر D1 `batch()` وCAS على `state_version`. يحمل كل طلب `operationId` و`expectedStateVersion`. يحفظ الإيصال بصمة SHA-256 للطلب والنتيجة؛ إعادة الطلب المطابقة تعيد النتيجة دون زيادة الإصدار، وإعادة استخدام المعرف بمحتوى مختلف تُرفض، والنسخة القديمة تعيد `409 state_conflict` مع الإصدار/الإعدادات الحالية.
- لا يكتب مسارا القراءة والتفضيلات إلى المحفظة أو `wallet_ledger`. نُفذ intent واحد للإطعام؛ بقية العمليات الاقتصادية والكتابة الكاملة لحالة اللعبة ما زالت غير منفذة.

## الاختبارات المحلية

- آخر تحقق محلي مسجل: `npm test` **99/99**، و`npm run test:d1` **11/11** على SQLite محلي/في الذاكرة، بما فيها اختبار upgrade يحفظ إعدادات لاعب قديم ويضيف defaults للإشعارات.
- `npm run lint` ناجح، و`npm run build` ناجح؛ توجد تحذيرات غير مانعة عن حجم حزمة JavaScript (نحو 1.04 MB قبل gzip) وعن إعداد Vite الحالي.
- `npm run cf:dry-run` ناجح ويعرض binding D1 `dragon-amf-dev` وStatic Assets و`APP_ENV=dev`.

هذه الاختبارات المحلية لا تعني اكتمال قبول المرحلة أو جاهزية اللاعب.

## نشر التأسيس على Cloudflare dev والتحقق

في 2026-12-14 رُفعت نسخة Worker إلى `dragon-amf-dev` عبر Cloudflare API. احتُفظ بالأصول المنشورة والـsecret bindings السابقة (`keep_assets` و`keep_bindings` من نوع `secret_text`) دون إرسال قيمة السر أو تغييرها. أُعيد تثبيت bindings صراحةً على D1 التطويرية، Static Assets، و`APP_ENV=dev`، مع إعداد SPA و`/api/*`.

نتائج الفحص بعد النشر:

- `GET /api/health`: **200**؛ أعاد `environment=dev` و`persistence=d1-binding-configured`.
- `GET /api/player/state` بلا cookie: **401** كما هو متوقع.
- `GET /`: **200**؛ أعادت واجهة HTML من Static Assets.
- قراءة D1 dev فقط أكدت تسجيل `0002_player_state_api.sql` ووجود `player_state_meta` و`player_settings` و`operation_receipts` إلى جانب الجداول السابقة.
- بقيت الأعداد دون إضافة حساب اختبار: لاعب واحد، محفظة واحدة، وصفر جلسات. لم يُنفذ bootstrap ولم تُكتب بيانات اختبار.

نجاح فحوص المسارات العامة لا يثبت توقيع Telegram حقيقيًا أو وجود جلسة مستخدم صالحة. لا يزال اختبار WebView حقيقيًا غير منفذ.

## ما لم يُنجز بعد — بوابة المرحلة 4

1. اكتمل جزء مصافحة الجلسة فقط: يتحقق React من cookie Worker أولًا، ثم يرسل Telegram initData عند غياب جلسة صالحة؛ أزيل إنشاء Supabase anonymous والتحميل/الحفظ الآلي من مسار bootstrap. لا تزال استعادة الحالة والكتابة غير مربوطة، لذا لا يُعد هذا البند مكتملًا.
2. تعريف مصدر حقيقة كامل لـGameState، وربط الأقسام غير الاقتصادية بأمان من دون قبول حقول ملكية أو مكافآت من العميل.
3. نقل كل عملية اقتصاد/ملكية مؤثرة إلى intent خادمي محدد: تحقق الأهلية والرصيد والملكية، ثم كتابة ذرية لـD1 مع receipt وledger وتحديث الحالة.
4. استعادة حالة اللعب الفعلية بعد إعادة التحميل/مسح التخزين، ومزامنة متعددة الأجهزة والتعارض وoffline، ثم اختبارات round-trip من D1 إلى React.
5. التحقق من دخول حقيقي عبر Telegram WebView على Android/iOS/Desktop. محاولة فحص سابقة حُجبت عند Cloudflare edge برمز 1010؛ لم تُنشأ جلسة أو لاعب تجريبي.

إلى أن تُنجز هذه البنود، الرابط المنشور يصلح لمعاينة الواجهة فقط؛ ليس تجربة لعب مكتملة، ويجب عدم إعلان المرحلة 4 مكتملة.

## حدود البيئة والبيانات

- أي تعديل بنية أو Worker في هذا المسار يقتصر على `dragon-amf-dev` وفرع `feat/rebuild-body-soul`.
- لا يُرحّل أو يُنسخ أي سجل من Supabase، ولا يتغير Production أو `main` أو DNS أو بوت الإنتاج.
- سر Telegram الموجود في بيئة dev يظل Worker Secret؛ لا يُحفظ في Git أو ملفات الواجهة أو هذا التوثيق. لا تستخدم سر بوت الإنتاج داخل Worker dev.

## خريطة GameState وحدود intents المنفذة

| المجال | حقول الحالة الحالية | وجهة الحقيقة المقترحة |
|---|---|---|
| اللاعب | `username` والهوية | `players` وWorker session؛ `playerId` لا يأتي من العميل |
| الأرصدة | `corn`, `stars`, `AMF` | `player_wallets` بأعداد صحيحة؛ AMF بوحدات cents |
| التنانين | `ducks`, `unlockedSlots`, `activeDuckIndex`, `customizedVault` | `player_dragons` مع أعمدة حالة واضحة؛ اختيار التبويب/التنين العرضي منفصل عن الملكية |
| لوحة البيض | `grid`, `eggQueue`, بيض التزاوج | جداول لوحة/طابور مخصصة؛ لا يخزن العميل snapshot اقتصاديًا عامًا |
| المهام والمطالبات | `dailyTasks` وحقول `claimed*` و`usedPromoCodes` | تعريفات ومطالبات خادمية بإصدارات وقيود منع تكرار؛ لا تكفي flags محلية |
| التقدم | `treasury`, `tournament`, `league`, `battlePass`, `stats`, `activeBuffs`, `godCards` | جداول/قراءات خادمية حسب المجال؛ قيم المكافآت والتوقيت تحسب من قواعد موثوقة |
| المجتمع والسوق | `pack`, `marketListings`, `activeEscrowBids` | أنظمة مشتركة منفصلة؛ تبقى خارج هذا القطع حتى اكتمال الملكية والتسوية |
| التفضيلات | `muted`, `hapticsEnabled`, `dragonMotionEnabled`, `notificationPrefs` | `player_settings` مع migration 0003 محليًا؛ لا أثر اقتصادي لها |

تهيئة D1 الحالية لا تكافئ `GameState` كاملة في React. onboarding في Worker ينشئ المحفظة الابتدائية وثلاثة تنانين بداية بمستويات 1 و2 و3، لكنه لا يهيئ لوحة البيض والمهام والمحتوى والإحصاءات كاملة. معرّفات التنانين الثابتة في عميل React لا تصلح كمفاتيح عالمية في D1؛ ينشئ الخادم معرّفات مستقلة لكل لاعب.

`FEED_DUCK` في reducer العميل يحدّث آثارًا تتجاوز المحفظة وتقدم التنين، مثل الإحصاءات والمهام والطابور. intent الخادمي ينفذ ضغطة واحدة ولا يقبل `comboMultiplier` أو `isCrit`. أضيف لاحقًا تحديث جزئي لـ`totalFeeds` و`hearts` وbattle pass؛ تبقى المهام والطابور والتحالف وبطاقة الحصاد خارج هذا النطاق.

## قرار مصدر الحقيقة

مصدر الحقيقة للحالة الدائمة والاقتصاد هو D1 فقط بعد اكتمال النقل. React يحتفظ بنسخة عرض/ذاكرة مؤقتة ويصدر intents محددة؛ لا يرسل snapshot لـ`GameState` ليتم اعتماده كما هو. Worker يستخرج هوية اللاعب من الجلسة، يقرأ الحالة، يتحقق من الملكية والأهلية والقواعد، ثم يحفظ التغيير ذريًا. إعدادات العرض غير الحساسة يمكن أن تبقى محلية للتشغيل الفوري، مع D1 مزامنةً عبر مسار التفضيلات الموجود؛ أما الرصيد والملكية والتقدم المؤثر فليس لها كتابة محلية موثوقة.

هذا القرار لا يعني أن المخطط الحالي يضم كل المجالات: جداول 0001 تغطي أساس اللاعب والجلسات والمحفظة والتنانين والمخزون والمهام والـledger، بينما تحتاج المجالات الإضافية إلى تصميم migrations قبل ربطها. لا يُنفذ نقل أو استيراد من Supabase.

## حالة اللاعب الجديد والـonboarding

أُضيف إلى فرع التطوير onboarding أساسي للاعب الذي يُنشأ حديثًا في D1: يبدأ بـ480 CORN و12 STARS و400 AMF cents (أي 4 AMF) و47 MEDALS، مع أربع قيود دفترية وإيصال `player.onboarding.v1`، وثلاثة تنانين بداية من القيم الموجودة في `createInitialGameState()` (المستويات 1 و2 و3). يولّد Worker معرفًا مستقلًا لكل تنين، وتتم الكتابات ضمن D1 `batch()` واحدة. إعادة bootstrap للحساب نفسه لا تعيد منح الأرصدة أو التنانين.

هذه التهيئة لا تُطبّق على سجلات اللاعبين الموجودة مسبقًا ولا تستورد بيانات Supabase. كما أنها نواة onboarding وليست نسخة كاملة من `GameState`: لوحة البيض والمهام والمحتوى والإحصاءات غير النقدية والمنافسات والإعدادات والاجتماعيات ما زالت تحتاج مخططًا/قراءةً خادمية قبل ربط React. لن تُنسخ قيم `treasury` الافتراضية في العميل (مثل الإيرادات والاحتياطيات) إلى حساب اللاعب؛ فهي قيم عرض/اختبار مشتركة وليست أرصدة لاعب.

ينبغي فصل بيانات الحساب الخاصة باللاعب عن تعريفات المحتوى المشتركة. تعريفات التنانين والتكلفة والقواعد الثابتة تكون كتالوجًا مشتركًا مُراجعًا بإصدار في كود/بيانات الخادم، بينما مستوى التنين وخبرته وملكيته وحالة البيضة موارد مملوكة للاعب في D1. وبالمثل، تعريف المهمة أو العنصر مشترك؛ أما التقدم والكمية والمطالبة فخاصة باللاعب. إذا تغير الكتالوج، تُدار ترقية بياناته عمدًا ولا تُستبدل ملكيات اللاعبين تلقائيًا.

## حواجز تنفيذ intents الاقتصادية

كل فعل اقتصادي يُصمم كـintent محدد يتضمن نوع الفعل ومدخلاته الدنيا و`operationId` ونسخة الحالة المتوقعة عند الحاجة؛ لا يتضمن رصيدًا نهائيًا أو قيمة مكافأة يحددها العميل. Worker يتحقق من الجلسة والملكية والأهلية والتكلفة وحدود المدخلات، ويستخدم قواعد الخادم لاختيار النتائج العشوائية أو النقاد بدل قبول `isCrit` و`comboMultiplier` من React. أي خصم/منح يكتب في `wallet_ledger` ويحدّث المحفظة والسجل/الإيصال ضمن كتابة ذرية مناسبة، مع قيد يمنع الرصيد السالب.

الاختبارات المطلوبة قبل اعتماد كل intent: أول تنفيذ، replay مطابق دون أثر مكرر، إعادة استخدام `operationId` بمحتوى مختلف، طلبان متزامنان على النسخة نفسها، رفض ملكية/أهلية غير صحيحة، عدم سالبية الرصيد، وتطابق قراءة الحالة بعد الكتابة. يبدأ التنفيذ مجالًا واحدًا كل مرة؛ لا تُربط الواجهة بالمجال قبل اجتياز اختباراته.


## تحديث 2026-12-14 — قراءة الحالة الأساسية من D1

أضيف `GET /api/player/core-state` إلى Worker؛ يستخرج اللاعب من cookie الجلسة، ويعيد DTO بإصدار مخطط واضح يتضمن الاسم، أرصدة D1 بوحدات صحيحة، التنانين المملوكة، المخزون، التفضيلات، و`stateVersion`. جرى توسيعه ليشمل أقسام `player_state_sections` المسجلة لذلك اللاعب مع `stateVersion` وبيانات JSON الموثوقة. يجمع القراءة باستعلام D1 واحد، ولا يقبل معرف لاعب أو snapshot من React. يتطلب ربط React بهذا المسار مرحلة لاحقة بعد استكمال الكتابات الخادمية؛ هذا ليس بعدُ GameState كاملًا.

نُشر التغيير إلى `dragon-amf-dev` بتاريخ `2026-12-14T15:09:46Z` مع الاحتفاظ بالأصول وsecret bindings القائمة، ودون تغيير Migration أو قاعدة البيانات. بعد النشر نجح `/api/health`، وظلت `/` تعرض الواجهة، وأعاد `/api/player/core-state` بلا cookie `401 unauthorized`. أعادت قراءة D1 فقط الأعداد نفسها: لاعب واحد، محفظة واحدة، صفر جلسات، تنين واحد، صفر قيود ledger وصفر إيصالات؛ `rows_written=0` و`changed_db=false`. لم ننفذ bootstrap لإجراء اختبار authenticated على البيئة الحية كيلا ننشئ لاعبًا تجريبيًا؛ يغطي الاختبار المحلي المسار الموثق عبر SQLite.

اجتازت النسخة محليًا `npm test` ‏82/82، و`npm run test:d1` ‏9/9، و`npm run lint`، و`npm run build`، و`npm run cf:dry-run`. تحذيرات حجم حزمة React وVite/Wrangler باقية وغير مانعة. ما زالت كتابة GameState الكاملة والـintents الاقتصادية وربط React واختبارات Telegram WebView أعمالًا مفتوحة؛ رابط dev للمعاينة فقط.


## تحديث 2026-12-14 — intent الإطعام الأول

أضيف `POST /api/player/intents/feed-dragon` في Worker. الطلب يقبل `operationId` و`expectedStateVersion` و`dragonId` فقط. Worker يستخرج هوية اللاعب من الجلسة، ويتحقق من ملكية التنين ونسخة الحالة والأهلية والرصيد، ثم يحسب تكلفة ضغطة واحدة من المستوى والندرة والحجم وعدّاد الإطعام في D1. لا يقبل الطلب `isCrit` أو `comboMultiplier` أو مكافآت يحددها العميل.

تُحفظ المحفظة وتقدم التنين و`wallet_ledger` والإيصال وإصدار الحالة في D1 ضمن `batch()` مع CAS. يعيد replay المطابق الإيصال السابق بلا خصم مكرر، ويرفض إعادة استخدام المعرف بحمولة مختلفة. يرفض المسار أيضًا تغذية خانة رقمها 3 أو أكثر؛ عدد الخانات المفتوحة المشتراة لم يُنقل إلى D1، لذا لا يمكن اعتماد فتحها حتى يُصمم تخزينها الخادمي.

لم يكن intent الإطعام الأول يحدّث الإحصاءات أو المهام أو battle pass أو التحالف أو قائمة البيض. أضيف تحديث جزئي لاحق للإحصاءات وXP battle pass كما يوثق قسم «آثار feed المحدودة داخل D1» أدناه؛ المهام والتحالف وقائمة البيض وبطاقة الحصاد ما زالت خارج التنفيذ. intent غير مربوط بـReact؛ لذلك لا تزال الواجهة للمعاينة فقط.

بعد إضافة شرط الخانة المقفلة اجتازت الاختبارات المحلية `npm test` **85/85** و`npm run test:d1` **9/9**، كما نجح `npm run lint` و`npm run build` و`npm run cf:dry-run`. بقي تحذير حجم حزمة React وإعداد Vite غير مانعين.

أُرسل بعد النشر طلب `POST` بلا cookie إلى المسار على dev، فأعاد **401 unauthorized** قبل إنشاء إيصال أو تنفيذ intent. لم يُنفذ bootstrap أو طلب authenticated، ولم تُكتب بيانات D1. كان الإصدار الأسبق قبل إضافة شرط الخانة المقفلة يحمل Deployment ID `f8f36d17905242b0919f76d2713ac24d`؛ بيانات النشر الأحدث أدناه.


### نشر feed intent إلى dev والتحقق

صُحح بيان Deployment ID السابق: نسخة Worker التي تضم شرط الخانة المقفلة نُشرت في `2026-12-14T15:30:31Z`، وDeployment ID هو `5acb67cf25844a1bb299107ab245c2bf`. استخدم الرفع endpoint استبدال محتوى Worker فقط؛ لم يغير إعدادات Worker أو bindings أو الأصول.

بعد النشر أعاد `/api/health` **200** مع `environment=dev`، وأعاد `GET /api/player/core-state` بلا cookie **401**، كما أعاد `POST /api/player/intents/feed-dragon` بلا cookie **401**. قراءة D1 للعدادات بقيت: لاعب 1، محفظة 1، جلسات 0، تنين 1، ledger 0، وإيصالات 0؛ أظهرت الاستجابة `rows_written=0` و`changed_db=false`.

أكدت قراءة إعدادات Worker بقاء `APP_ENV=dev` و`DB` مربوطًا بقاعدة `dragon-amf-dev` و`ASSETS` ووجود binding سر Telegram باسمه فقط؛ لم تُقرأ قيمة السر. لم يُنفذ bootstrap أو أي طلب authenticated على dev.

## تحديث 2026-12-14 — مصافحة جلسة Worker من React

- يطلب العميل `GET /api/session` مع `credentials: same-origin` أولًا؛ عند غياب الجلسة (`401`) فقط يرسل `POST /api/telegram/bootstrap` محتويًا على Telegram initData. لا يرسل `Authorization: Bearer` ولا ينشئ Supabase anonymous.
- استجابة bootstrap الفعلية تعيد `player.id`؛ جرى تصحيح عقد العميل ليتعامل مع هذا الشكل بدل `profileId`/`binding` غير الموجودين في Worker response.
- فُصلت المصافحة عن استعادة اللعب: لا يستدعي hook خدمات قراءة أو كتابة الحالة/المجتمع بعد المصادقة، ولا يفعّل cloud save. تبقى واجهة اللعب للمعاينة وحالة الذاكرة المحلية، ولا تثبت المصادقة وحدها صلاحية الاقتصاد أو ملكية اللاعب داخل واجهة اللعبة.
- أضيفت اختبارات لعقد الطلب بلا bearer، واستعادة جلسة موجودة، وعدم محاولة bootstrap عند خطأ Worker غير 401، وإرسال initData إلى Worker بعد 401. تحقق `npm test` ‏88/88 و`npm run test:d1` ‏9/9 و`npm run lint` و`npm run build` و`npm run cf:dry-run` و`git diff --check` محليًا.
- لم تُنشر هذه الواجهة المعدلة إلى dev: استدعاء bootstrap قد ينشئ لاعبًا عند تشغيل Mini App لأول مرة، ولم يُحدد/يُنفذ اختبار Telegram حقيقي على D1. لا توجد كتابة حية أو bootstrap حي ضمن هذا التغيير.

## تحديث 2026-12-14 — قراءة أقسام D1

- يضم DTO `core-state` الآن الأقسام المسجلة في D1 فقط، ويرفض بنية القسم الفاسدة أو المفاتيح غير المعروفة. الاختبار يثبت قراءة `stats` و`eggs` بإصداراتها وبياناتها من اللاعب المصادق عليه، دون تسريب قسم لاعب آخر.
- هذا لا يهيئ defaults كاملة للاعب الجديد ولا يحول DTO إلى `GameState` ولا يغير أي سجل حي. أضاف تحديث لاحق كتابة محدودة لـstats وbattle pass خلال feed، بينما المهام اليومية والتحالف لم يُنمذجا بعد في D1.
- اجتازت النسخة المحلية `npm test` ‏88/88 و`npm run test:d1` ‏9/9، وlint/build/`cf:dry-run` و`git diff --check`. نشر Worker read-only محدود ببيئة dev فقط؛ لا يتضمن نشر static assets ولا تنفيذ bootstrap.
- نُشر Worker content-only في `2026-12-14T15:51:52Z`، Deployment ID `7504ab3e-870b-4ae5-813a-e19a39283edd`، دون تغيير config/metadata أو static assets. بعد النشر: `/api/health` ‏200 و`/` ‏200، و`/api/session` و`/api/player/core-state` بلا cookie ‏401. بقيت bindings: `APP_ENV`, `DB` إلى قاعدة `dragon-amf-dev`, `ASSETS` واسم secret binding فقط؛ لم تُقرأ قيمة السر. بقيت عدادات D1: لاعب 1، محفظة 1، جلسات 0، تنانين 1، ledger 0، إيصالات 0؛ `rows_written=0`, `changed_db=false`.


## تحديث 2026-12-14 — آثار feed المحدودة داخل D1

- عُدّل intent `feed-dragon` ليحدّث أيضًا `stats.totalFeeds` و`stats.hearts` و`content.battlePass.xp` على الخادم. عند غياب القسمين تُستخدم قيم بدء اللعبة المعلنة في `createInitialGameState()` لهذه الحقول فقط: totalFeeds=0 وhearts=300 وbattlePass.xp=0؛ وعند وجود قسم مسجل، تُرفض بيانات الحقول المطلوبة المفقودة أو غير الصحيحة بدل استبدالها بصمت. لا تقبل العملية XP أو مكافآت من العميل.
- وفق قواعد feed الحالية، تزيد القلوب 8 (أو 14 لجلد cupid)، ويُمنح 3 XP، مع 30 إضافية فقط عند بلوغ feedsRequired. تُحفظ نسخ الأقسام مع البيانات والإيصال والمحفظة والتنين وledger ضمن batch واحدة، مع CAS على إصدار اللاعب وإصداري stats/content؛ فشل أي statement يسبب rollback، وتعيد المحاولة المطابقة الإيصال السابق دون زيادة ثانية.
- توسعت الاختبارات للتحقق من قراءة الأقسام بعد الكتابة عبر `core-state`، replay بلا double-count، حد إكمال المستوى وإضافة XP مرة واحدة، تزامن النسخة القديمة، وفشل batch مع rollback شامل. `npm test` ‏90/90، و`npm run test:d1` ‏9/9، وlint وbuild و`cf:dry-run` و`git diff --check` ناجحة. تحذيرات حجم bundle وVite غير مانعة.
- تبقى خارج intent: تقدم المهام `dt_feed`، قائمة/لوحة البيض، أثر التحالف، وخصم بطاقة الحصاد؛ لا توجد لها جميعًا قواعد/ملكية خادمية كافية. كما أن إنشاء `content` أو `stats` الجزئي لا يهيئ GameState كاملة؛ React غير مربوط بالاستعادة أو intent. أثناء بناء واختبار هذه الدفعة لم يجر bootstrap أو كتابة حية؛ تفاصيل نشر Worker content-only لاحقًا موثقة في القسم التالي.
- هذا تقدم محدود لا يكمل بوابة المرحلة 4: ما زالت defaults/round-trip الكامل لـGameState، وربط React الآمن، بقية intents الاقتصادية، والتجربة الحقيقية في Telegram WebView غير منجزة. لا تُعلن الواجهة جاهزة للعب الحقيقي.

### نشر Worker آثار feed إلى Cloudflare dev والتحقق

بعد commit `102b0a7` رُفع bundle Worker (`index.js`) عبر endpoint استبدال محتوى Worker فقط. Deployment ID هو `5d43c13f95fe4b54a03227f99b409d2d`؛ لم يُعد رفع static assets ولم تُرسل metadata للإعدادات أو bindings. فحص settings بعد النشر أكد بقاء `APP_ENV` و`ASSETS` و`DB` على D1 `dragon-amf-dev`، ووجود اسم secret binding فقط دون قراءة قيمته. لم تُغيّر routes أو DNS أو secrets.

بعد النشر أعاد `GET /api/health` ‏200 مع `environment=dev`، والجذر `/` ‏200، و`GET /api/session` و`GET /api/player/core-state` بلا cookie ‏401. أعاد `POST /api/player/intents/feed-dragon` بلا cookie ومع `Origin` مطابق ‏401. لا يُجرى اختبار مصادق حي لأن bootstrap قد ينشئ لاعبًا. بقيت العدادات بعد الفحص: لاعب 1، محفظة 1، جلسات 0، تنين 1، ledger 0، إيصالات 0؛ `rows_written=0` و`changed_db=false`. لم يحدث bootstrap أو أي كتابة D1.

التغيير خاص بالـWorker؛ الواجهة لم تُنشر ولم تُربط بالـintent أو استعادة الحالة، وTelegram WebView لم يُختبر. رابط dev إن استُخدم يظل للمعاينة فقط، وليس تجربة لعب حقيقية.


## تحديث 2026-12-14 — حارس صريح لاستعادة GameState

- أضيف إلى DTO `core-state` حقل `restoration` يعلن حالة `partial` فقط، ويسرد المجالات الموجودة حاليًا والفجوات المعروفة. هذا إعلان capability خادمي لا يمكن لبيانات الأقسام الواردة من العميل ترقيته؛ الحالة لا تصبح `ready` لمجرد وجود snapshots أو مفاتيح تحمل أسماء الأقسام.
- يذكر العقد صراحةً غياب مخططات أقسام موثوقة، واستعادة لوحة/تزاوج البيض، و`customizedVault`، ومطالبات/تقدم خادمي كامل، وتخزين السوق/الضمان والتحالف/المنافسة، ومحوّل round-trip إلى React. لذلك لا يُربط `core-state` تلقائيًا بـGameState ولا يعد هذا التغيير استعادة فعلية.
- أضيف اختبار حارس يستخدم بيانات أقسام تبدو مكتملة وتتضمن أرصدة/ملكية ملفقة، ويتأكد أن readiness تظل `partial`. كما يتحقق اختبار Worker من حالة لاعب onboarding الحقيقي محليًا. الاختبارات محلية على SQLite ولا تنشئ لاعبًا حيًا أو تكتب إلى D1 dev.
- التحقق المحلي: `npm test` ‏91/91، و`npm run test:d1` ‏9/9، و`npm run lint`، و`npm run build`، و`npm run cf:dry-run`، و`git diff --check` ناجحة. تحذيرات حجم bundle وVite غير مانعة كما سبق.
- تبقى بوابة المرحلة 4 مفتوحة بالكامل للاستعادة والاقتصاد والواجهة: لم يُنفذ bootstrap حي، ولم تُربط React بالاستعادة أو feed intent، ولم يُختبر Telegram WebView. هذا الحارس يمنع إعلان جاهزية زائفة ولا يغيّر D1 أو بيانات Supabase.


### نشر حارس الاستعادة إلى Cloudflare dev

نُشر Worker content-only بتاريخ `2026-12-14T16:17:36Z`، Deployment ID `c04ba84a3f7e4093bfe9c0e78e34d9eb`. استُخدم endpoint `Replace Worker Script Content` دون إرسال metadata إعدادات أو assets. قبل النشر وبعده، أظهرت قراءة إعدادات Worker بقاء bindings `APP_ENV`, `ASSETS`, `DB` إلى `dragon-amf-dev` واسم secret binding كما هي؛ لم تُقرأ قيمة السر.

بعد النشر أعاد `/api/health` و`/` الحالة 200، وأعاد `/api/session` و`/api/player/core-state` بلا cookie الحالة 401. قراءة D1 كانت read-only وأعادت: لاعب 1، محفظة 1، جلسات 0، تنانين 1، ledger 0، إيصالات 0، أقسام 0؛ كل الاستعلامات أظهرت `rows_written=0` و`changed_db=false`. لم يحدث bootstrap أو طلب authenticated أو أي تغيير بيانات.


## تحديث 2026-12-14 — قارئ core-state آمن في React (قراءة فقط)

- أضيف `src/services/workerPlayerCoreState.ts` لقارئ `GET /api/player/core-state` باستخدام `credentials: same-origin` وطلب GET فقط. يتحقق runtime من إصدار المخطط، وحدود الأعداد الصحيحة، وحقول التفضيلات، ومفاتيح الأقسام، وشكل DTO؛ إذا أعلن الخادم `restoration: partial` يعيد القارئ الفجوات فقط ولا يعيد بيانات الحالة لتُدمج عرضيًا.
- رُبط hook المصافحة في `src/hooks/useGameController.ts` بقراءة DTO بعد نجاح جلسة Worker، ويعرض حالة تشخيصية `d1-partial` أو فشل الاتصال. يوضح `src/App.tsx` هذه الحالات للمستخدم بتنبيه «للمعاينة فقط». لا تُدمج بيانات الأقسام في `GameState`، ولا يُفعّل `cloudSaveReadyRef` أو intent أو أي مسار كتابة. وحتى لو أصبحت استجابة D1 `ready` لاحقًا، تسجل الواجهة `d1-ready-unmapped` لأن محول GameState round-trip لم يُنفذ.
- أضيفت `tests/workerPlayerCoreState.test.ts` بأربع حالات: GET same-origin مع cookie credentials، رفض الحالة الجزئية وعدم إرجاع بياناتها، رفض schema/محفظة/قسم غير صالح، وتمييز 401/HTTP/شبكة/JSON تالف.
- التحقق المحلي بعد التغيير: `npm test` **95/95**، و`npm run test:d1` **9/9**، و`npm run lint`، و`npm run build`، و`npm run cf:dry-run`، و`git diff --check` ناجحة. بقي تحذير chunk أكبر من 500KB وتحذير إعداد Vite غير مانعين.
- الفرع `feat/rebuild-body-soul`؛ لا migration أو تغيير في عقد Worker أو commit جديد. الفحوص محلية/SQLite؛ لم يُنشر Worker أو assets ولم يُجر فحص health أو استعلام حي إلى D1 dev في هذه الدفعة، ولم يحدث bootstrap أو seed أو كتابة حية أو أي قراءة/كتابة من Supabase. `cf:dry-run` أكد binding `dragon-amf-dev` و`APP_ENV=dev` فقط.
- هذه الدفعة تحقق حماية عميل القراءة فقط ولا تحقق الاستعادة: لا توجد مخططات GameState كاملة أو adapter React يعيد حالة اللعبة، ولا intents كاملة، ولا تزال بوابات round-trip الفعلي وTelegram WebView مفتوحة. لا تعلن هذه النتيجة جاهزية اللعب أو `restoration: ready`.

## سجل 2026-12-14 — رفع قارئ core-state إلى GitHub وCloudflare dev

- **الهدف والحالة قبل/بعد:** قبل هذه الدفعة كان الفرع البعيد `feat/rebuild-body-soul` عند `504459808e48513cb426237a6793ec10e2330d87`، بينما كانت دفعة قارئ React والتنبيه والاختبارات محلية فقط؛ وآخر Worker dev كان إصدار `c04ba84a-3f7e-4093-bfe9-c0e78e34d9eb`. بعد التحقق، رُفعت التغييرات إلى الفرع ونُشرت الواجهة المحدّثة إلى `dragon-amf-dev`. المرحلة 4 لا تزال مفتوحة و`restoration: partial`؛ لا تعني هذه الدفعة جاهزية اللعب.
- **Git والملفات والعقود:** أُنشئ commit `6e79e182fa796fd4eb627e41759727be194a3b2d` (`feat: add guarded D1 core-state client`) ودُفع إلى `origin/feat/rebuild-body-soul`؛ تحقق `git ls-remote` من تطابق HEAD البعيد والمحلي، والشجرة نظيفة. يشمل الملفات `src/App.tsx` و`src/hooks/useGameController.ts` و`src/services/workerPlayerCoreState.ts` و`tests/workerPlayerCoreState.test.ts` و`docs/cloudflare-phase-4.md`. لا migrations ولا تغيير في عقد Worker/API. لا تغيير على `main` أو DNS أو Production، ولا قراءة أو كتابة Supabase.
- **الفحوص:** قبل الرفع نجحت `npm test` ‏95/95، و`npm run test:d1` ‏9/9، و`npm run lint`، و`npm run build`، و`npm run cf:dry-run`، و`git diff --check`. التحذيرات غير المانعة: chunk أكبر من 500KB وإعداد Vite/Wrangler.
- **بيئة النشر:** نُشر `dragon-amf-dev` مع `--keep-vars`؛ Deployment ID `958b0886-dba8-4f5d-804d-f6e4c6153060`، وVersion ID `3c97b801-801a-4132-81cc-4cbed46e4b13` عند 2026-12-14T17:21:23Z. رُفعت ثلاثة static assets متغيرة. بعد النشر أكدت قراءة إعدادات Cloudflare بقاء `APP_ENV=dev` و`ASSETS` و`DB` مرتبطًا بـ`dragon-amf-dev` (database ID `597c6b72-eea6-40d9-9948-a4f7b1dc11c1`) ووجود secret binding `TELEGRAM_BOT_TOKEN` باسمه/نوعه فقط؛ لم تُقرأ قيمة السر ولم تُرسل. ظهر تحذير Wrangler بأن Preview URLs ستُفعّل افتراضيًا لعدم التصريح بها في `wrangler.jsonc`؛ يلزم التحقق/الحسم في دفعة منفصلة قبل اعتماد إعدادها.
- **Health وD1:** فحوص GET بعد النشر إلى `/api/health` والجذر `/` و`/api/session` و`/api/player/core-state` عادت جميعها `403` ورمز Cloudflare edge `1010`؛ لذلك لم يُثبت نجاح health ولم تُختبر استجابة Worker عبر الرابط العام. لم يحدث bootstrap أو طلب مصادق أو seed أو migration أو intent. استعلام D1 واحد read-only فقط، SELECT مع `LIMIT 1`، أعاد: players=1، wallets=1، sessions=0، dragons=1، ledger=0، receipts=0. استعلام عدّ مركب سابق فشل بخطأ SQLite متعلق بحد compound SELECT ولم يكتب بيانات؛ الاستعلام اللاحق نجح. لم تظهر أي كتابة D1.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت بوابة GitHub والدفع، والنشر إلى بيئة dev وفحص binding وقراءة D1 فقط. لم تجتز بوابة health لأن edge أعاد 1010، ولا مصادقة Telegram WebView، ولا round-trip الكامل أو ربط GameState/كل intents؛ واجهة المعاينة لا تزال محروسة وتعرض التنبيه. قبل أي smoke مصادق، يلزم أولًا حل 1010 والتأكد من إعداد Preview URLs ثم استخدام التفويض المحدد السابق وحده (bootstrap محتمل مرة واحدة ثم GET وإعادة تحميل، دون feed أو معاملات أخرى). لا تبدأ المرحلة 5 قبل إغلاق بوابات المرحلة 4 بالأدلة.


## سجل 2026-12-14 — تحقق canonical محلي لقسم eggs

- **الهدف والحالة قبل/بعد:** قبل الدفعة كان `savePlayerSection` يقبل JSON عامًا لأي قسم، بما فيه eggs؛ لم توجد مصادقة runtime لشبكة البيض. بعد الدفعة يرفض helper كتابة قسم eggs ما لم يطابق بنية `splitGameState()` المعروفة: عداد بيض التزاوج الاختياري، قائمة البيض المحظوظ، شبكة 30 خانة مرتبة 0–29، وطابور عناصر من قائمة الأنواع الرسمية. المرحلة 4 لا تزال مفتوحة و`restoration` يظل `partial`.
- **Git والعقود:** الفرع `feat/rebuild-body-soul`؛ commit `0fa2ae1da58ae7197c67a9a3bd6ad3039c7c1c1c`، وتحقق `git ls-remote` من تطابق HEAD البعيد. الملفات: `workers/api/db/playerSectionSchemas.ts` و`workers/api/db/playerSections.ts` و`tests/d1Schema.test.ts`. لا migration ولا API route جديدة ولا تغيير في عقد Worker العام؛ لا استدعاء من React، والتحقق يخص helper الداخلي وحده.
- **الاختبارات المحلية:** `npm test` ‏96/96؛ `npm run test:d1` ‏10/10 مع round-trip لقسم eggs في SQLite محلي ورفض شبكات ناقصة/مكررة/معاد ترتيبها وطابور غير معروف/بيانات على خانة مقفلة؛ `npm run lint` و`npm run build` و`npm run cf:dry-run` و`git diff --check` ناجحة. بقي تحذير إعداد Vite وحجم حزمة JS أكبر من 500KB.
- **البيئة والنشر وD1:** نُفذ dry-run فقط، أكد binding المقصود `dragon-amf-dev` و`APP_ENV=dev`؛ لم يحدث نشر ولا يوجد Deployment ID جديد. اختبارات D1 كتبت في قاعدة SQLite داخل الذاكرة فقط؛ لم تجر قراءة أو كتابة مباشرة لقاعدة Cloudflare D1 الحية، ولم يحدث bootstrap أو seed أو intent أو migration. لم يُعاد فحص health في هذه الدفعة؛ آخر نتيجة موثقة للرابط العام كانت 403/edge 1010، وظلت النسخة المنشورة السابقة `958b0886-dba8-4f5d-804d-f6e4c6153060`.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت هذه الدفعة تحقق عقد قسم eggs وround-trip SQLite محلي ورفع commit إلى فرع التطوير فقط. لم يجتز/ينفذ أي اختبار D1 حي، ولم تُربط كتابة الأقسام بمسار API أو React؛ بقية الأقسام السبعة بلا مخططات canonical مكتملة، وما زال round-trip كامل GameState والـintents واستعادة React ومصادقة Telegram WebView مفتوحًا. لا تغيّر الجاهزية ولا تبرر تجربة لعب حقيقية أو بدء المرحلة 5. الخطوة التالية: إتمام العقود الخادمية لبقية المجالات ثم مسارات intents محددة واختباراتها المحلية؛ حل edge 1010 مستقلًا قبل الاختبار المصادق المحدود المفوض.


## سجل 2026-12-14 — فحص dev عبر workers.dev وpreview (قراءة فقط)

- **الهدف والحالة قبل/بعد:** الهدف معرفة ما إذا كان Worker dev نفسه صحيًا رغم نتيجة 1010 الموثقة على الرابط الذي فُحص سابقًا. قبل هذا الفحص كان health العام غير مثبت؛ بعده ثبت أن Worker يستجيب عبر رابط `workers.dev` المباشر ورابط preview المرتبط بالنسخة المنشورة، لكن سبب 1010 على الرابط السابق لم يُحسم. لا تغيير كود، ولا رفع جديد، والمرحلة 4 لا تزال مفتوحة.
- **الفرع وcommit:** الفحص أُجري على `feat/rebuild-body-soul` عند HEAD `83190f73b8d37220fe9e8f7934d238ac5b4bc7f0`؛ لا commit شفرة جديد. فحص Cloudflare read-only أظهر أن `workers.dev` وpreviews مفعّلان لـ`dragon-amf-dev` وأن النسخة 100% هي `3c97b801-801a-4132-81cc-4cbed46e4b13`.
- **الاختبارات والعقود:** أُرسلت طلبات GET فقط إلى `https://dragon-amf-dev.aa775891378.workers.dev/` و`/api/health` و`/api/session` و`/api/player/core-state`، وإلى نسخة preview `https://3c97b801-dragon-amf-dev.aa775891378.workers.dev/` والمسارات نفسها. الجذر أعاد 200 وHTML اللعبة؛ `/api/health` أعاد 200 مع `environment=dev` و`persistence=d1-binding-configured`؛ `/api/session` و`/api/player/core-state` أعادا 401 بلا cookie، كما يُتوقع. لا طلب POST/PUT ولا تغيير عقد.
- **البيئة وDeployment ID:** Worker `dragon-amf-dev` في الحساب المحدد للمشروع؛ Deployment ID ما زال `958b0886-dba8-4f5d-804d-f6e4c6153060`، Version ID `3c97b801-801a-4132-81cc-4cbed46e4b13`. لم يتغير `workers.dev` أو Preview URL أو إعداد Wrangler خلال الفحص.
- **فحوص D1 والكتابة:** لم يُنفذ استعلام D1 في هذه الدفعة؛ health أكد إعداد binding فقط، ولا يثبت نجاح استعلام فعلي أو سلامة الاستعادة. لا bootstrap أو seed أو طلب مصادق أو كتابة D1. آخر عدادات D1 موثقة سابقًا بقيت read-only: لاعب 1، محفظة 1، جلسات 0، تنين 1، ledger 0، receipts 0؛ لم تُعد قراءتها هنا. لا Supabase ولا قراءة/كشف لأي قيمة secret.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتاز health والجذر عبر رابط Worker/preview فقط. المصادقة الفعلية، وقراءة core-state المصادق عليها، وربط React، وround-trip الكامل، والـintents واختبارات التزامن والتكرار ما زالت مفتوحة؛ 401 بلا جلسة ليس اختبار Telegram. نتيجة 1010 السابقة تظل غير محلولة للرابط الذي سببها، وإن كان Worker نفسه قابلًا للوصول عبر `workers.dev`. لا smoke مصادق قبل تحقق جاهزية النسخة وحدود التفويض. الخطوة التالية: تحديد أي رابط واجهة سيستخدمه اختبار dev وحصر سبب 1010 لذلك الرابط، ثم متابعة schemas/intents محليًا؛ لا نشر إعدادات أو تغيير DNS/Production.


## سجل 2026-12-14 — تحقق canonical محلي لقسم profile

- **الهدف والحالة قبل/بعد:** قبل الدفعة لم يكن `savePlayerSection` يتحقق من شكل بيانات الأقسام، عدا عقد eggs المضاف سابقًا؛ بعد الدفعة يقبل helper داخليًا `profile` و`eggs` فقط بعد اجتياز مدققيهما، ويرفض الأقسام غير المنفذة مثل `stats` بـ`INVALID_SECTION_DATA`. عقد profile يحصر المفاتيح المسموحة في `username` و`activeDuckIndex` و`unlockedSlots` و`weekendEventIndex` و`weekendEventEndsAt`، مع حدود runtime للأسماء والأعداد. تبقى المرحلة 4 مفتوحة و`restoration: partial`.
- **الفرع وGit:** الفرع `feat/rebuild-body-soul`؛ commit الشفرة `765e06f3dd0bae47911b410dc8b5a84d04674014` (`feat: validate canonical profile sections`)، أُنشئ بعد نجاح الفحوص. لا تعديل على `main`.
- **الملفات والعقود:** `workers/api/db/playerSectionSchemas.ts` و`workers/api/db/playerSections.ts` و`tests/d1Schema.test.ts` و`tests/relationalStateSections.test.ts`. أضيف تحقق profile واختيار fail-closed للقسم canonical؛ اختُبرت مخرجات `profile` و`eggs` الفعلية من `createInitialGameState()`/`splitGameState()`، ورفض `settings` و`stats` غير المدعومين. لا migration ولا API route عامة ولا تغيير في عقد Worker؛ helper ليس مسار كتابة API ولا مربوطًا بـReact.
- **الاختبارات المحلية:** `npm test` **97/97**، و`npm run test:d1` **10/10** على SQLite محلي/في الذاكرة؛ نجح `npm run lint` و`npm run build` و`npm run cf:dry-run` و`git diff --check`. البناء نجح مع تحذير إعداد Vite الحالي وتحذير chunk أكبر من 500KB؛ لم يمنعا البناء.
- **البيئة والنشر:** لم يحدث نشر إلى `dragon-amf-dev` ولا يوجد Deployment ID جديد؛ `cf:dry-run` فقط أظهر `DB=dragon-amf-dev` و`APP_ENV=dev`. لم يُجر health check جديد في هذه الدفعة؛ آخر تحقق حي موثق سابقًا عبر workers.dev أعاد `/api/health` والجذر 200 والمسارات المحمية بلا جلسة 401. لا bootstrap أو seed أو اختبار مصادق أو migration أو فحص D1 حي في هذه الدفعة.
- **D1 والكتابة:** اختبارات D1 كتبت إلى SQLite محلي معزول فقط؛ لم تحدث قراءة أو كتابة لقاعدة Cloudflare D1 الحية. لا تغيير على Supabase ولا قراءة لقيمة أي secret.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتاز التغيير عقدي profile وeggs محليًا ومنع حفظ الأقسام غير الموثقة عبر helper. بقية الأقسام لا تملك مدققات canonical، ولا helper مربوط بمسار API/React؛ استعادة GameState الكاملة وround-trip وintents المتبقية والتزامن والتكرار ومصادقة Telegram WebView ما زالت مفتوحة. لا تتغير الجاهزية ولا يبدأ الانتقال للمرحلة 5. الخطوة التالية: إكمال عقود المجالات التالية واحدًا تلو الآخر باختبارات محلية، مع إبقاء `restoration: partial` وعدم توسيع أي كتابة D1 حية دون التفويض المحدد.


## سجل 2026-12-14 — عقد canonical لتفضيلات العرض في settings

- **الهدف والحالة قبل/بعد:** قبل الدفعة كان `splitGameState()` يضع كائن حالة موصل المحفظة المحلي `wallet` (`connected`/`address`) داخل قسم `settings`، وكان حفظ الأقسام غير المدعومة يُرفض. بعد الدفعة يستبعد التقسيم حالة الموصل من القسم، ويقبل helper قسم `settings` فقط إذا اقتصرت بياناته على `muted` و`hapticsEnabled` و`dragonMotionEnabled` و`notificationPrefs` ذات المفاتيح المنطقية المعروفة؛ ويرفض `wallet` والحقول/المفاتيح المجهولة. لا تغيير في أرصدة D1 أو `wallet_ledger`؛ المرحلة 4 لا تزال مفتوحة و`restoration: partial`.
- **الفرع وGit:** الفرع `feat/rebuild-body-soul`؛ commit الشفرة `e1396dc74d6cfe0c8837d0a1eea3842314f227b0` (`feat: validate presentation settings sections`) أُنشئ بعد الفحوص الناجحة. لم يُدفع بعد؛ سيُرفع بعد توثيق هذه الدفعة والتحقق النهائي.
- **الملفات والعقود:** `src/services/relationalStateSections.ts` و`workers/api/db/playerSectionSchemas.ts` و`tests/d1Schema.test.ts` و`tests/relationalStateSections.test.ts`. أضيف مدقق runtime لتفضيلات العرض واستُبعد `wallet` connector state من `splitGameState()`؛ اختبار الحالة الأصلية يقبل settings بعد الفصل ويرفض wallet. لا migration ولا API route جديدة ولا تغيير في عقد Worker، ولا يوجد ربط بـReact أو مسار كتابة عام.
- **الاختبارات المحلية:** `npm test` **97/97**، و`npm run test:d1` **10/10** على SQLite محلي/في الذاكرة؛ نجح `npm run lint` و`npm run build` و`npm run cf:dry-run` و`git diff --check`. ظهرت تحذيرات Vite/Wrangler وحجم chunk غير مانعة.
- **البيئة والنشر:** لم يحدث نشر إلى `dragon-amf-dev` ولا يوجد Deployment ID جديد؛ أكد dry-run فقط `DB=dragon-amf-dev` و`APP_ENV=dev`. لم يُجر health check حي جديد؛ آخر تحقق حي موثق سابقًا على workers.dev أعاد health والجذر 200 والمسارات المحمية بلا جلسة 401. لا bootstrap أو seed أو migration.
- **D1 والكتابة:** اختبار SQLite محلي فقط؛ لم تحدث قراءة أو كتابة إلى Cloudflare D1 الحية، ولم يُنفذ اختبار مصادق أو intent أو bootstrap. لا اتصال بـSupabase ولا قراءة لقيمة secret.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتاز هذا النطاق فصل بيانات الموصل المحلي عن القسم وتحقق تفضيلات العرض محليًا فقط. helper غير مربوط بـAPI أو React؛ لم تُختبر استعادة settings من D1 حي، وبقية domains والـround-trip الكامل والـintents ومصادقة Telegram WebView مفتوحة. تبقى `restoration: partial` ولا تبدأ المرحلة 5. الخطوة التالية: متابعة عقود أقسام غير اقتصادية أخرى وبياناتها الفعلية، مع عدم قبول snapshots عامة أو توسيع الكتابة الحية دون التفويض المحدد.


## سجل 2026-12-14 — تقييد حقول دمج أقسام GameState

- **الهدف والحالة قبل/بعد:** قبل الدفعة كانت `mergeGameStateSections()` تستخدم `Object.assign()` مع كل مفاتيح القسم، ما يسمح لحقل من قسم مثل `profile` أو `settings` أن يتجاوز مجالات أخرى (مثال: `corn` أو `wallet`). بعد الدفعة يمرر الدمج فقط مفاتيح GameState المخصصة صراحةً لكل قسم؛ اختبار حقن `corn` و`wallet` يثبت بقاء رصيد الأساس وحالة موصل المحفظة كما هما. تبقى المرحلة 4 مفتوحة و`restoration: partial`.
- **الفرع وGit:** الفرع `feat/rebuild-body-soul`؛ commit الشفرة `6badbaad6bf6602c9bc88b62aeeb34224b9bf1d3` (`fix: constrain relational state merge fields`) أُنشئ بعد نجاح الفحوص. لا تعديل على `main`، وسيُدفع بعد تثبيت هذا السجل.
- **الملفات والعقود:** `src/services/relationalStateSections.ts` و`tests/relationalStateSections.test.ts`. أضيفت allowlists علوية للحقول المسموح دمجها لكل قسم؛ لا migration ولا تغيير في عقد Worker/API، ولا تغيير في عمليات أو بيانات D1. هذا القيد البنيوي لا يتحقق من أنواع/قيم الحقول الداخلية ولا يحول الأقسام إلى snapshot موثوق.
- **حدود المسار:** جرى التحقق أن hook الحالي لا يستخدم خدمة الحفظ القديمة عمليًا؛ يحقن تنفيذًا يعيد `NO_CLIENT` ويستورد فقط أنواع نتائج الخدمة. التغيير في merge helper لا يربط React باستعادة D1 ولا يستدعي Supabase أو ينقل بيانات منه.
- **الاختبارات المحلية:** `npm test` **98/98**، و`npm run test:d1` **10/10**؛ نجح `npm run lint` و`npm run build` و`npm run cf:dry-run` و`git diff --check`. بقيت تحذيرات Vite/Wrangler وحجم chunk غير مانعة.
- **البيئة وD1:** لم يحدث نشر أو health check حي جديد؛ dry-run فقط أكد `DB=dragon-amf-dev` و`APP_ENV=dev`. لم تحدث قراءة أو كتابة إلى Cloudflare D1 الحية؛ اختبارات D1 تستخدم SQLite محليًا وفي الذاكرة. لا bootstrap أو seed أو intent أو migration أو اتصال بـSupabase، ولم تُقرأ قيمة secret.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتاز الاختبار منع تجاوز مفاتيح الأقسام المجاورة فقط. ما زالت القيم nested بحاجة إلى مخططات canonical موثوقة، ومعظم الأقسام غير مدعوم، ولا توجد استعادة React كاملة أو round-trip من D1، كما تظل مصادقة Telegram WebView والـintents الناقصة مفتوحة. لا تتغير الجاهزية ولا تبدأ المرحلة 5. التالي: الاستمرار في عقود المجالات بحذر ثم بناء adapter لا يدمج أي JSON قبل تحقق القسم كاملًا.


## سجل 2026-12-14 — حفظ notificationPrefs بعقد محدود في D1 محليًا

- **الهدف والحالة قبل/بعد:** كان عقد `/api/player/state` يحفظ ثلاثة إعدادات عرض فقط، بينما يحتوي `splitGameState()` على `notificationPrefs` منطقية. أُضيفت أعمدة D1 وإدخال/قراءة/تحقق API لهذه التفضيلات، وأصبح DTO وعميل core-state يعيدان القيم الخمس. الحالة قبل/بعد ما زالت `restoration: partial` والمرحلة 4 مفتوحة؛ لا يعني دعم التفضيلات استعادة GameState أو جاهزية اللعب.
- **الفرع وGit:** `feat/rebuild-body-soul`؛ commit الشفرة `2f538dde9415ca890b0497a85f81c93e1edafee6` (`feat: persist notification preferences in D1`). لا تغيير على `main`.
- **الملفات والعقود:** أضيفت `migrations/d1/0003_player_notification_preferences.sql` بأعمدة `notification_enabled`, `notification_auctions`, `notification_feeding`, `notification_events`, `notification_tasks` وقيود Boolean/default=1؛ توسعت `workers/api/db/playerState.ts`, `workers/api/db/playerCoreState.ts`, `workers/api/index.ts` و`src/services/workerPlayerCoreState.ts`. يقبل PUT فقط هذه المفاتيح المنطقية الخمسة داخل `notificationPrefs` (أو subset صالح منها) إضافةً إلى التفضيلات الثلاث القائمة، ويرفض المفتاح/القيمة غير الصحيحة؛ يتم دمج الـsubset مع الإعدادات الحالية. جرى تطبيع ترتيب المفاتيح المتداخلة في payload hashing حتى يعيد retry ذو JSON key order مختلف النتيجة نفسها دون كتابة إضافية. الاختبارات المعدلة: `tests/d1Schema.test.ts`, `tests/workerPlayerState.test.ts`, `tests/workerPlayerCoreState.test.ts`. لا تغير أرصدة أو ledger أو ملكيات، ولا تستورد أي بيانات من Supabase.
- **الفحوص المحلية:** `npm test` **99/99**؛ `npm run test:d1` **11/11** على SQLite محلي/في الذاكرة. يتضمن الاختبار الجديد تطبيق migration 0003 فوق مخطط 0001/0002 مع player_settings قائم، وإثبات الحفاظ على القيم القديمة وإضافة defaults للإشعارات. `npm run lint`, `npm run build`, `npm run cf:dry-run`, و`git diff --check` ناجحة. تحذيرا Vite وحجم حزمة JavaScript غير مانعين.
- **البيئة وDeployment ID:** لم يُنشر Worker أو assets ولم تُطبّق migration 0003 على Cloudflare D1 الحية؛ لا يوجد Deployment ID جديد. `cf:dry-run` محلي وأكد `DB=dragon-amf-dev` و`APP_ENV=dev`. لم يُعد فحص health بعد هذه التغييرات؛ آخر Deployment موثق يبقى `958b0886-dba8-4f5d-804d-f6e4c6153060` (Version `3c97b801-801a-4132-81cc-4cbed46e4b13`).
- **D1 وعمليات الكتابة:** اختبارات SQLite المحلية كتبت إلى قاعدة مؤقتة فقط، بما فيها migration upgrade. لا قراءة ولا كتابة إلى Cloudflare D1 الحية في هذه الدفعة؛ لا bootstrap أو seed أو طلب مصادق أو intent حي، ولا تغيير على Supabase أو secrets. قبل نشر Worker الذي يقرأ الأعمدة الجديدة، يلزم تطبيق migration 0003 على `dragon-amf-dev` فقط والتحقق من نجاحها، ثم نشر الكود إلى الفرع/البيئة التطويرية المقصودين. لم يُنفذ ذلك بعد.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت الدفعة مخطط الإشعارات وقراءة/كتابة محلية ورفض البيانات غير الصالحة وreplay مع اختلاف ترتيب المفاتيح؛ لا تعني اختبارات SQLite قبول live D1. لم تُربط كتابة التفضيلات بواجهة إعدادات React، ولا تُدمج preferences في GameState أو restore adapter. مصادقة Telegram WebView وقراءة الحالة الكاملة من D1 وربط React وintents المتبقية واختبارات round-trip والتزامن/التكرار ما زالت مفتوحة. الخطوة التالية: دفع commit بعد تحديث هذا السجل وصفحة Notion المرجعية نفسها؛ ثم إن تقرر النشر لاحقًا فالتسلسل هو migration إضافية في dev، تحققها، ثم deploy وفحوص GET/health، دون bootstrap أو كتابة مصادقة إضافية بلا تفويض محدد. لا تبدأ المرحلة 5 ولا تعلن `restoration: ready` أو جاهزية اللعب الحقيقي.


### تأكيد الرفع بعد هذا السجل

بعد كتابة سجل الدفعة، دُفع commit الشفرة `2f538dde9415ca890b0497a85f81c93e1edafee6` وcommit التوثيق `20b92d1de66d4b9d633d4b7059706480d12002ad` إلى `origin/feat/rebuild-body-soul`؛ أعاد `git ls-remote` القيمة نفسها لـHEAD البعيد والمحلي عند `20b92d1de66d4b9d633d4b7059706480d12002ad`، وكانت الشجرة نظيفة. لم يحدث deploy أو migration حيّة؛ الخطوة التالية المحتملة هي تطبيق migration 0003 على `dragon-amf-dev` ثم نشر Worker وفحصه، بعد ترتيب الدفعة وتوثيقها. هذا التصويب لا يغلق بوابات المرحلة 4 ولا يبدأ المرحلة 5.


## سجل 2026-12-14 — تطبيق notificationPrefs ونشر Worker إلى Cloudflare dev

- **الهدف والحالة قبل/بعد:** كان كود `notificationPrefs` مرفوعًا إلى GitHub، لكن 0003 لم تكن مطبقة على D1 وWorker/واجهة dev ما زالا على النسخة السابقة. طُبقت migration الإضافية على `dragon-amf-dev` ثم نُشرت النسخة المطابقة؛ المرحلة 4 لا تزال مفتوحة و`restoration: partial`، والواجهة ليست جاهزة للعب الحقيقي.
- **الفرع وGit:** `feat/rebuild-body-soul` عند HEAD `1888b3649ad50cecbec59dc101e4fdc06e07c8dd`، والتحقق بعد الرفع أكد تطابق `git ls-remote` مع المحلي وشجرة نظيفة. تتضمن الشفرة المنشورة commit `2f538dde9415ca890b0497a85f81c93e1edafee6`؛ لا تغيير على `main`.
- **الملفات والعقود:** migration `0003_player_notification_preferences.sql`، إضافة إلى Worker/API/core-state وعميل React واختباراته كما في السجل السابق. لا تغيير إضافي في الشفرة خلال هذه الدفعة. يتطلب Worker الأعمدة الجديدة قبل تشغيل استعلاماته.
- **المigration وD1:** أكد `wrangler d1 migrations list dragon-amf-dev --remote --env dev` قبل التطبيق أن 0003 هي الوحيدة المعلقة. نفذ `wrangler d1 migrations apply dragon-amf-dev --remote --env dev` ستة أوامر بنجاح، وسجل D1 0003 بحالة ناجحة؛ بعد التطبيق أعاد Wrangler `No migrations to apply`. هذه كتابة مخطط/سجل migration في D1 dev. لم يُجر bootstrap أو seed أو اختبار مصادق، ولم تُكتب بيانات لاعب أو wallet/ledger/session. فحص schema لاحق عبر SELECT إلى `pragma_table_info('player_settings')` أكد الأعمدة الخمسة؛ `rows_written=0` و`changed_db=false` في ذلك الاستعلام read-only.
- **البناء والنشر:** نجح `npm run build`؛ بقي تحذير Vite وتحذير bundle الأكبر من 500KB. نُشر Worker وStatic Assets إلى `dragon-amf-dev` عبر Wrangler مع `--keep-vars`، وربط الإخراج `DB=dragon-amf-dev`, `ASSETS`, و`APP_ENV=dev`. Deployment ID `9847ca8f-4ddb-438b-ae54-341ada0ac64b`، Version ID `f624197e-fd9a-4715-87a9-166a73bdda1b`، عند `2026-12-14T18:17:52Z`. رُفع أصلان ثابتان (`/index.html` وbundle JavaScript). لم تتغير DNS أو Production أو رابط/بوت Telegram الإنتاجي.
- **Health والمسارات:** بعد النشر أرسلت GET فقط عبر `workers.dev`: `/` **200**، `/api/health` **200** مع `environment=dev` و`persistence=d1-binding-configured`، و`/api/session`, `/api/player/state`, `/api/player/core-state` بلا cookie أعادت **401 unauthorized** كما هو متوقع. لا طلب مصادق أو POST/PUT ولا اختبار Telegram WebView في هذه الدفعة.
- **الاختبارات:** قبل النشر نجحت `npm test` **99/99**، `npm run test:d1` **11/11** على SQLite محلي/في الذاكرة، `npm run lint`, `npm run build`, `npm run cf:dry-run`, و`git diff --check`. تحقق النشر لا يضيف دليلًا على round-trip مصادق.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت هذه الدفعة migration additive، والتحقق من الأعمدة، ونشر dev، وفحوص GET/health. تبقى الاستعادة الكاملة من D1، وربط React بـGameState وواجهة الإعدادات، واكتمال intents، واختبارات round-trip والتزامن والتكرار، ومصادقة Telegram WebView مفتوحة. لم يُستخدم تفويض bootstrap السابق لأن النسخة لا تزال partial، ولا يجيز أي كتابة إضافية. التالي استكمال مخططات/adapter وعقود D1/intents محليًا ثم إعادة تقييم جاهزية smoke المصادق المحدود؛ لا تبدأ المرحلة 5 ولا تعلن `restoration: ready` أو جاهزية لعب حقيقي.

## سجل 2026-12-15 — ربط إعدادات العرض في React بمسارات Worker

- **الهدف والحالة قبل/بعد:** كان API تفضيلات العرض موجودًا لكن React لا يقرأه ولا يرسل تغييرات شاشة الإعدادات إليه. أضيف عميل متحقق لـ`GET/PUT /api/player/state` وربط toggles الصوت/الاهتزاز/حركة التنين والإشعارات بكتابة محدودة ذات `operationId` و`expectedStateVersion` متسلسل؛ بعد المصادقة تُحمّل إعدادات العرض فقط من D1. الحالة باقية `restoration: partial`، ولم تُربط حالة GameState أو intents.
- **الفرع وGit:** `feat/rebuild-body-soul`؛ commit الشفرة `0d99b9f4fcf1dfc64ade8ac17900e42ee7f77333` (`feat: persist player preferences from React`). لا تغيير على `main`.
- **الملفات والعقود:** `src/services/workerPlayerPreferences.ts` عميل يرفض snapshots المشوهة/المفاتيح غير المعروفة، ويستخدم same-origin credentials؛ `src/hooks/useGameController.ts` يحمل الإعدادات بعد نجاح جلسة Worker ويكتب subset الإعدادات عبر queue مع version tokens؛ `tests/workerPlayerPreferences.test.ts` اختبارات للقراءة والكتابة والتعارض والفشل. لا migration ولا تغيير في عقد Worker؛ لم يُفعّل حفظ GameState السحابي ولم تُقبل كتابة wallet/dragon/claims.
- **الاختبارات المحلية:** `npm test` **104/104**؛ `npm run test:d1` **11/11** باستخدام SQLite محلي/في الذاكرة؛ `npm run lint`, `npm run build`, `npm run cf:dry-run`, و`git diff --check` ناجحة. بقي تحذير إعداد Vite الأصلي وتحذير bundle أكبر من 500KB، وكلاهما غير مانع.
- **البيئة والنشر:** نُشر Worker والأصول إلى `dragon-amf-dev` فقط عبر `npx wrangler deploy --env dev --keep-vars`. Deployment ID `55ec913a-34d1-4e14-8529-b9d23b6b91fb`؛ Version ID `a7598355-6e57-4369-abf4-1fc234fdc19b` عند `2026-12-14T21:13:09Z` (2026-12-15 بالتوقيت المحلي). لا تغيير في DNS أو Production أو `main` أو بوت/رابط Telegram الإنتاجي.
- **Health وD1:** فحوص GET فقط بعد النشر: `/` **200**، `/api/health` **200** مع `environment=dev` و`persistence=d1-binding-configured`، و`/api/session`, `/api/player/state`, `/api/player/core-state` بلا cookie **401** كما هو متوقع. `wrangler d1 migrations list dragon-amf-dev --remote --env dev` أعاد `No migrations to apply` (قراءة قائمة migrations فقط). لم ينفذ SQL حي ولا bootstrap أو seed أو GET مصادق أو PUT/intent؛ لم تُكتب صفوف أو بيانات D1 في هذه الدفعة. الاختبارات كتبت إلى SQLite المعزول فقط.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتاز عميل إعدادات العرض واختباراته والنشر وفحوص المسارات العامة؛ هذا لا يثبت تحميل GameState ولا مصادقة Telegram WebView. تبقى schemas canonical لمعظم الأقسام، حفظ جميع المجالات، adapter round-trip، ربط React بـGameState/intents، واختبارات القراءة بعد كتابة/التزامن/التكرار لكل مجال ومصافحة WebView مفتوحة. لا يستخدم هذا النشر التفويض السابق للـbootstrap؛ لا يبدأ المرحلة 5 ولا تتغير `restoration: partial`. الخطوة التالية تحديد عقد canonical لبيانات dragon/inventory/egg ثم تصميم adapter غير قابل للخلط مع defaults المحلية واختبار round-trip كامل على D1 محلي قبل تفعيل أي ربط لعب.


## سجل 2026-12-15 — عقود canonical لسبعة أقسام حالة ونشر dev

- **الهدف والحالة قبل/بعد:** كان `savePlayerSection` يقبل profile وeggs وsettings فقط ويرفض الأقسام الأخرى لغياب عقود موثوقة. أضيفت validators runtime محدودة للـ`content` و`market` و`competition` و`stats`، وبقي `alliance` مرفوضًا fail-closed. صارت مخرجات `splitGameState(createInitialGameState())` تطابق عقود سبعة أقسام من ثمانية؛ هذا يثبت صلاحية بيانات fixture محلية ولا يثبت استعادة لاعب كامل. المرحلة 4 ما زالت مفتوحة و`restoration: partial`.
- **الفرع وGit:** `feat/rebuild-body-soul`؛ commit الشفرة `829f258bec50d7eba11c5238e175a4c92cae2c07` (`feat: validate canonical D1 state sections`). يتبعه commit توثيق هذا السجل. لا تغيير على `main` أو Supabase.
- **الملفات والعقود:** `workers/api/db/playerSectionSchemas.ts`، `tests/relationalStateSections.test.ts`، `tests/d1Schema.test.ts`. لا migration ولا API route عامة جديدة ولا تغيير في عقد Worker الخارجي؛ المدققات تخص helper الداخلي، ولا تُفعّل intent أو كتابة sections عامة عبر API. اختبار split/merge المحلي أعيدت تسميته صراحةً كيلا يُفهم على أنه استعادة D1.
- **الاختبارات المحلية:** `npm test` ‏105/105؛ `npm run test:d1` ‏12/12 على SQLite محلي/في الذاكرة، وتشمل حفظًا وقراءة لكل قسم مدعوم ورفض قسم alliance والبيانات المشوهة. نجحت `npm run lint` و`npm run build` و`npm run cf:dry-run` و`git diff --check`. تحذيرات Vite/chunk size غير مانعة.
- **بيئة النشر:** نُشرت الشفرة إلى `dragon-amf-dev` فقط بتاريخ `2026-12-14T21:21:18Z`. Deployment ID `6c46d16d-f954-49ec-a035-591016a6ea98`؛ Version ID `4cc7da5b-1a0d-4342-b710-f0ea9ef48f67`. أظهر dry-run binding `DB` إلى `dragon-amf-dev` و`APP_ENV=dev`. لا تغيير في `main` أو Production أو DNS أو إعدادات/رابط بوت Telegram.
- **Health والمسارات:** GET فقط بعد النشر إلى `/` و`/api/health` أعادا 200؛ health أكد `environment=dev` و`persistence=d1-binding-configured`. أعادت `/api/session` و`/api/player/state` و`/api/player/core-state` بلا cookie ‏401 كما هو متوقع. فحص `wrangler d1 migrations list dragon-amf-dev --remote --env dev` قراءة فقط وأعاد `No migrations to apply`. لم يحدث استعلام بيانات D1 أو bootstrap أو seed أو GET مصادق أو PUT أو intent؛ لم تُكتب بيانات إلى D1 الحية. جميع اختبارات SQLite منفصلة محلية.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت هذه الدفعة عقودًا محلية وround-trip لكل من الأقسام السبعة المدعومة وفحوص نشر dev العامة؛ لم يُغلق عقد alliance، ولم يوجد adapter يضم wallet/dragons/sections إلى GameState أو يميز vault، ولا تغطية كاملة للملكية/المطالبات أو intents السوق والتحالف/المنافسة. لا ربط React بالاستعادة ولا قراءة مصادق عليها ولا Telegram WebView ولا اختبار round-trip حي؛ لذلك لا إعلان جاهزية ولا انتقال للمرحلة 5. الخطوة التالية: عقد alliance والـdragon-vault/البيض، ثم adapter fail-closed واختبارات D1 محلية للقراءة والكتابة المتزامنة قبل أي ربط لعب أو اختبار مصادق.


## سجل 2026-12-15 — عقد canonical لقسم alliance ونشر dev

- **الهدف والحالة قبل/بعد:** اكتمل مدقق runtime للقسم الثامن `alliance` بعد إضافة عقود الأقسام السبعة السابقة. يقبل helper داخليًا الشكل المتداخل المعروف لـ`PackState` ويرفض المفاتيح والأنواع غير المعروفة. مخرجات fixture من `splitGameState(createInitialGameState())` اجتازت الأقسام الثمانية؛ لا يعني هذا أن D1 يحوي snapshots كاملة أو أن React يستعيدها. ظلت readiness `partial`، وأعيد توصيف فجوة الحارس بأنها `section-schema-versioning-and-read-path-validation`.
- **الفرع وGit:** `feat/rebuild-body-soul`؛ commit الشفرة `f6f103256fb7eb15e774fd271b4ea8913278babc` (`feat: validate complete alliance state sections`)، ويتبعه commit توثيق هذا السجل. لا تغيير على `main`.
- **الملفات والعقود:** أضيف `workers/api/db/allianceSectionSchema.ts` وربط بـ`workers/api/db/playerSectionSchemas.ts`؛ تحديث `workers/api/db/gameStateReadiness.ts` و`tests/d1Schema.test.ts` و`tests/relationalStateSections.test.ts`. لا migration ولا API route عامة جديدة ولا تغيير في عقد Worker. `savePlayerSection` ما زال helper داخليًا غير مربوط بـReact؛ لم يُفعّل مسار كتابة جديد.
- **الاختبارات المحلية:** `npm test` ‏105/105؛ `npm run test:d1` ‏12/12 على SQLite محلي/في الذاكرة، وتحقق round-trip للأقسام الثمانية ورفض alliance المشوه. نجحت `npm run lint` و`npm run build` و`npm run cf:dry-run` و`git diff --check`. تحذيرات Vite وحجم chunk غير مانعة.
- **البيئة والنشر:** نُشر إلى `dragon-amf-dev` فقط بتاريخ `2026-12-14T21:28:22Z`. Deployment ID `79283163-2c42-4d11-a7fe-134e1be293d8`؛ Version ID `bbac2cb7-9301-4f26-88c0-c5393ce9e2ed`. يحدد dry-run `DB=dragon-amf-dev` و`APP_ENV=dev`.
- **Health وD1:** GET `/` و`/api/health` أعادا 200؛ أكد health `environment=dev` و`persistence=d1-binding-configured`. `/api/session` و`/api/player/state` و`/api/player/core-state` بلا cookie أعادت 401. قائمة migrations البعيدة read-only أعادت `No migrations to apply`. لم يحدث bootstrap أو seed أو GET مصادق أو PUT أو intent؛ لم تُقرأ صفوف D1 الحية ولم تُكتب بيانات إليها.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت schemas المحلية للأقسام الثمانية واختبارات SQLite ونشر dev وفحوص GET العامة فقط. ما زال `readPlayerCoreState` لا يطبق هذه validators على الأقسام المقروءة. كشف التدقيق أن `feedDragon` يحفظ projection جزئيًا لـ`stats`، ويضع `battlePass.xp` جزئيًا تحت `content` بينما `splitGameState()` يضع battle pass تحت `competition`؛ لذلك لا يمكن اعتبار صفوف feed الحالية snapshots canonical أو التحقق منها بهذه العقود حتى توحيد صيغة التخزين/المهاجرة بأمان. لا adapter ولا ربط React ولا restoration جاهز؛ Telegram WebView والمزيد من intents/round-trip/التزامن والتكرار ما زالت مفتوحة. الخطوة التالية توحيد ownership وصيغة feed projections ثم تحقق read-path، وبعده adapter كامل fail-closed؛ لا انتقال للمرحلة 5.


## سجل 2026-12-16 — عزل feed progress والتحقق من قراءة الأقسام ثم نشر dev

- **الهدف والحالة قبل/بعد:** عالجت الدفعة تعارض intent الإطعام مع مخططات الأقسام canonical، ومنعت قراءة أقسام D1 الجزئية أو المتناقضة. قبلها كانت عدادات feed تُنشئ/تكتب أقسام stats/content جزئية؛ بعدها تُحفظ في `player_feed_progress` مستقل، ولا يُحدّث feed snapshots إلا إذا كانت stats وcompetition موجودتين وصحيحتين بالكامل. تظل المرحلة 4 مفتوحة و`restoration: partial`، وتظل فجوة المخطط `section-schema-versioning`.
- **الفرع وGit:** `feat/rebuild-body-soul`. commit الشفرة `2d7a5075e2802b880f94a2f4f1f70d346d5f8e91` (`fix: isolate feed progress from canonical sections`)؛ دفع ناجح إلى `origin/feat/rebuild-body-soul`، وأكد `git ls-remote` تطابق HEAD البعيد والمحلي. لم يتغير `main`.
- **الملفات والعقود:** `migrations/d1/0004_player_feed_progress.sql`, `workers/api/db/feedDragon.ts`, `workers/api/db/playerCoreState.ts`, `workers/api/db/gameStateReadiness.ts`, `workers/api/index.ts`, `src/services/workerPlayerCoreState.ts`, `tests/workerPlayerState.test.ts`, `tests/d1Schema.test.ts`. أضيف جدول feed progress مستقل بقيود أعداد صحيحة وإصدار CAS؛ يقرأ core-state قيمه ويتحقق من صلاحيتها واتساقها مع snapshots canonical الموجودة. يمرر مسار القراءة الآن validators الأقسام الثمانية ويفشل بـ`state_corrupt` عند قسم جزئي/غير صالح أو قيم feed متعارضة. يحتفظ feed بتحديث totalFeeds/hearts وBattle Pass XP تحت projection المستقل، ويحدّث sections canonical الموجودة فقط. عميل React يتحقق من `feedProgress` اختياريًا؛ لم يُربط بـGameState ولا intents.
- **الفحوص المحلية:** أعيد تشغيل `npm test` فنجح **109/109**، و`npm run test:d1` فنجح **13/13** على SQLite محلي/في الذاكرة، بما في ذلك migration الإضافية وfeed projection وreplay وحد XP والتزامن وrollback ورفض بيانات القراءة الفاسدة. نجح `npm run lint` و`npm run build` و`npm run cf:dry-run` و`git diff --check`. بقي تحذير Vite حول `__dirname` وتحذير chunk أكبر من 500KB (ملف JS نحو 1.04 MB قبل gzip)، دون فشل.
- **D1 migration والكتابة:** قبل التطبيق أظهر `wrangler d1 migrations list dragon-amf-dev --remote --env dev` أن `0004_player_feed_progress.sql` وحدها معلقة. طُبقت بنجاح على قاعدة dev ذات ID `597c6b72-eea6-40d9-9948-a4f7b1dc11c1`؛ هذه كتابة مخطط وسجل migration فقط، وليست كتابة صفوف لاعب. أكد SELECT read-only من `sqlite_master` وجود الجدول وقيوده، وأكد `migrations list` اللاحق عدم وجود migrations معلقة. استعلام D1 read-only بعد النشر أعاد players=1، player_wallets=1، player_sessions=0، player_dragons=1، wallet_ledger=0، operation_receipts=0، player_state_sections=0، player_feed_progress=0؛ metadata: `rows_written=0`, `changed_db=false`. لم يحدث bootstrap أو seed أو طلب مصادق أو intent أو كتابة بيانات لاعب، ولم يحدث اتصال بـSupabase.
- **البيئة والنشر:** نُشر Worker وstatic assets إلى `dragon-amf-dev` باستخدام `npx wrangler deploy --env dev --keep-vars`. Deployment ID `a6511df0-b997-4e12-a3a6-aa890881be63`، Version ID `180533f5-0529-4861-b312-743c8d8075ad`، وقت الإنشاء `2026-12-15T21:15:08Z` (2026-12-16 بالتوقيت المحلي). أظهر dry-run والرفع binding `DB=dragon-amf-dev` و`ASSETS` و`APP_ENV=dev`. لم تتغير الأسرار أو DNS أو Production أو `main` أو بوت/رابط Telegram الإنتاجي.
- **Health والمسارات:** بعد النشر عبر `workers.dev` أعاد GET `/` **200** وGET `/api/health` **200** مع `environment=dev` و`persistence=d1-binding-configured`. أعادت GET `/api/session`, `/api/player/state`, و`/api/player/core-state` بلا cookie **401 unauthorized** كما هو متوقع. هذه فحوص غير مصادقة فقط؛ لم تُختبر جلسة Telegram.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت هذه الدفعة tests محلية، دفع GitHub للفرع المسموح، تطبيق migration additive على D1 dev، نشر dev، health والمسارات العامة، وفحص D1 read-only الذي أثبت عدم وجود صفوف feed أو كتابة بيانات. ما زالت الاستعادة الكاملة من D1، adapter fail-closed إلى GameState، ربط React بالاستعادة/intents، بقية intents، واختبارات round-trip كاملة والتزامن والتكرار عبر المجالات، ومصادقة Telegram WebView مفتوحة. لا توجد ترقية `restoration: ready` ولا جاهزية لعب حقيقي؛ لا تبدأ المرحلة 5. الخطوة التالية استكمال adapter ومخططات/كتابات المجالات المتبقية واختبارها محليًا، ثم إعادة تقييم نسخة dev قبل استعمال التفويض المحدود لاختبار Telegram.

## سجل 2026-12-16 — versioning لأقسام D1 ونشر dev

- **الهدف والحالة قبل/بعد:** أغلقت الدفعة فجوة `section-schema-versioning`. قبلها كانت `state_version` وحدها تمثل تقدم CAS ولا تميز إصدار بنية payload؛ بعدها يحمل كل قسم `schema_version` مستقلًا، والإصدار المدعوم حاليًا هو 1. يرفض read-path وعميل React و`feedDragon` الإصدارات المجهولة fail-closed. تُركت `restoration: partial` كما هي.
- **الفرع وGit:** `feat/rebuild-body-soul`. commit الشفرة المدفوع إلى `origin/feat/rebuild-body-soul`: `549253e` (`feat: version player state section schemas`). سيُحفظ سجل هذه الدفعة في commit توثيق تالٍ على الفرع نفسه. لا تغيير على `main`.
- **الملفات والعقود:** أضيف `migrations/d1/0005_player_state_section_schema_version.sql`. حُدّثت `workers/api/db/playerSections.ts` و`playerCoreState.ts` و`feedDragon.ts` و`gameStateReadiness.ts`، وقارئ الواجهة `src/services/workerPlayerCoreState.ts`. أصبح DTO لكل قسم بالشكل `{stateVersion, schemaVersion, data}`؛ يظل `stateVersion` إصدار CAS للصف، بينما `schemaVersion` إصدار بنية الحمولة. حُدّثت اختبارات `tests/d1Schema.test.ts` و`workerPlayerState.test.ts` و`workerPlayerCoreState.test.ts` و`gameStateReadiness.test.ts`. لا route جديدة ولا ربط React للاستعادة.
- **الاختبارات المحلية:** `npm test` نجح **112/112**، و`npm run test:d1` نجح **14/14**. نجح `npm run lint` و`npm run build` و`npm run cf:dry-run` و`git diff --check`. بقي تحذير Vite عن `__dirname` وتحذير bundle أكبر من 500KB؛ لم يمنعا البناء.
- **D1 والكتابة:** قبل التطبيق أظهرت `npx wrangler d1 migrations list dragon-amf-dev --remote --env dev` أن migration `0005` وحدها معلقة. طُبقت على D1 `dragon-amf-dev` ذات ID `597c6b72-eea6-40d9-9948-a4f7b1dc11c1`. هذه كتابة مخطط وسجل migration فقط، وليست كتابة بيانات لاعب. أثبت فحص D1 read-only اللاحق وجود العمود والقيد، وأعاد `section_rows=0` و`distinct_schema_versions=0`؛ لم تُنشأ أي صفوف أقسام. قائمة migrations اللاحقة أعادت `No migrations to apply`.
- **النشر والبيئة:** دُفع commit الشفرة ثم نُشر Worker والأصول إلى `dragon-amf-dev` فقط باستخدام `wrangler deploy --env dev --keep-vars`. عنوان dev: `https://dragon-amf-dev.aa775891378.workers.dev`. Version ID `46d483f2-1974-4d3b-80e4-ee8bc3fc73d4`، أنشئ في `2026-12-15T21:28:16Z`؛ لم يعرض Wrangler Deployment ID منفصلًا. أظهر dry-run binding `DB=dragon-amf-dev` و`APP_ENV=dev`. لا تغيير على Production أو `main` أو DNS أو أسرار Telegram أو رابط الإنتاج.
- **Health والمسارات:** بعد النشر أعاد GET `/` **200** وGET `/api/health` **200** مع `environment=dev` و`persistence=d1-binding-configured`. أعاد GET `/api/session` و`/api/player/core-state` دون cookie **401 unauthorized** كما هو متوقع. هذه قراءات عامة غير مصادقة. لم يحدث bootstrap أو GET مصادق أو intent أو كتابة بيانات لاعب، ولم يحدث اتصال بـSupabase.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت هذه الدفعة migration الإضافية على dev، ونسخة read-path وfeed ذات مخطط صريح، ورفض الإصدار المجهول، واختبارات build والنشر وhealth وفحص D1 read-only. أزيلت `section-schema-versioning` من قائمة الفجوات. ما زالت الفجوات: تخزين لوحة البيض/التفريخ كاملًا، خزانة تخصيص التنين، الادعاءات والتقدم الخادمي، السوق وescrow، التحالف والمنافسة، adapter الاستعادة وربطه بـReact، واختبارات round-trip والتزامن والتكرار العابرة لكل المجالات، واختبار Telegram WebView المصادق المصرح به. لا `restoration: ready` ولا جاهزية لعب حقيقي؛ المرحلة 4 مفتوحة ولا تبدأ المرحلة 5. الخطوة التالية مواصلة عقد استعادة fail-closed وتحديد ملكية/تحويل الحقول كاملة قبل دمج أي قيم محلية.


## سجل 2026-12-16 — حارس تغطية استعادة core-state في React

- **الهدف والحالة قبل/بعد:** كان قارئ React يقبل DTO معلنًا `ready` حتى لو كانت `supportedDomains` غير مكتملة أو لم توجد أقسام GameState. الآن يطلب تغطية مجالات الاستعادة المعروفة، وجميع الأقسام canonical الثمانية، ومفاتيح الأقسام المطلوبة؛ يحول النقص المعروف إلى `partial` ولا يعيد snapshot على هذا الأساس، ويرفض شكل القسم الفاسد. يظل Worker نفسه معلنًا `restoration: partial`، ولا يوجد adapter يعيد تركيب `GameState`.
- **الفرع وGit:** `feat/rebuild-body-soul`. commit الشفرة `65c8fc7f4f3d3542c5223ed478c4079c9d205bd8` (`fix: require complete core-state restoration coverage`) دُفع إلى `origin/feat/rebuild-body-soul`. لا تغيير على `main`.
- **الملفات والعقد:** تغير `src/services/workerPlayerCoreState.ts` و`tests/workerPlayerCoreState.test.ts` فقط. لا API route أو migration أو تغيير في Worker DTO أو كتابة D1. الحارس يتأكد من أسماء المجالات ومفاتيح الأقسام المطلوبة، لكنه لا يتحقق بعد من كل نوع متداخل أو يعيد تحويل DTO إلى `GameState`؛ لا تستخدمه لإعلان الجاهزية.
- **الفحوص المحلية:** `npm test` ‏113/113، و`npm run test:d1` ‏14/14، و`npm run lint` و`npm run build` و`npm run cf:dry-run` و`git diff --check` نجحت. بقي تحذير Vite عن `__dirname` وتحذير حجم chunk أكبر من 500KB، دون فشل.
- **البيئة والنشر:** نُشرت الواجهة وWorker إلى `dragon-amf-dev` فقط باستخدام `wrangler deploy --env dev --keep-vars`. Version ID `3d2ea5fe-ce4f-419c-b5a5-4cd871b13802`؛ لم يعرض Wrangler Deployment ID منفصلًا. أظهر النشر `DB=dragon-amf-dev` و`ASSETS` و`APP_ENV=dev`. لم يحدث تغيير إعداد/سر/DNS أو نشر Production.
- **Health وD1:** بعد النشر أعاد GET `/` و`/api/health` ‏200، مع `environment=dev` و`persistence=d1-binding-configured`. أعاد GET `/api/session` و`/api/player/core-state` بلا cookie ‏401. قائمة migrations أعادت `No migrations to apply`. استعلام D1 كان SELECT read-only فقط وأعاد players=1، wallets=1، sessions=0، dragons=1، ledger=0، receipts=0، sections=0، distinct schema versions=0، feed progress=0؛ `rows_written=0` و`changed_db=false`. لا bootstrap أو GET مصادق أو intent أو كتابة لاعب.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت الدفعة الاختبارات والدفع إلى الفرع المسموح والنشر إلى dev وhealth وفحوص D1 read-only. لا تزال الاستعادة الكاملة وعمق التحقق من القيم، فصل `customizedVault` عن التنانين العاملة في عقد D1، تحويل وحدات AMF بدقة، ربط React الفعلي، بقية المجالات والـintents واختبارات round-trip والتزامن والتكرار عبر المجالات ومصادقة Telegram WebView مفتوحة. لا `restoration: ready` ولا جاهزية لعب حقيقي؛ المرحلة 4 مفتوحة ولا تبدأ المرحلة 5. الخطوة التالية إكمال عقد القيم الموثوق وفصل التنانين العاملة/الخزانة، ثم بناء adapter بلا base محلي واختباره على round-trip كامل محليًا قبل أي اختبار مصادق حي.


## متابعة 2026-12-16 — مواءمة الحقول الاختيارية في حارس الاستعادة

- **الهدف والحالة قبل/بعد:** أظهر فحص validators أن `weekendEventEndsAt` و`breedingEggs` وبعض حقول `settings` اختيارية في GameState. عُدّل حارس العميل ليطلب المفاتيح الإلزامية فقط، مع بقائه رافضًا للمجالات والأقسام الناقصة والمفاتيح الزائدة. لا يزال الحارس لا يبني `GameState` ولا يتحقق من كل نوع متداخل؛ `restoration` تظل `partial`.
- **Git والملفات:** commit الشفرة `f85c82275a1ceb0045fe3c705ce59aa0f0289af2` (`fix: allow optional core-state section fields`) على `feat/rebuild-body-soul`؛ دفع ناجح وHEAD البعيد مطابق. تغير `src/services/workerPlayerCoreState.ts` و`tests/workerPlayerCoreState.test.ts`. commit التوثيق لهذه المتابعة سيُسجل في commit تالٍ على الفرع نفسه. لا migration ولا تغيير Worker/API.
- **الفحوص المحلية:** `npm test` ‏114/114، `npm run test:d1` ‏14/14، lint/build/`cf:dry-run` و`git diff --check` ناجحة. بقي تحذير Vite عن `__dirname` وتحذير chunk أكبر من 500KB.
- **النشر والتحقق الحي:** أعيد نشر نسخة dev بعد التصحيح؛ Version ID الحالي `9735d369-0662-4214-a560-350c713a6f13`، ولا يعرض Wrangler Deployment ID منفصلًا. أعاد `/` و`/api/health` ‏200، والمساران `/api/session` و`/api/player/core-state` بلا cookie ‏401. لا migrations معلقة. استعلام D1 كان SELECT فقط وأعاد players=1، wallets=1، sessions=0، dragons=1، ledger=0، receipts=0، sections=0، distinct schema versions=0، feed progress=0؛ `rows_written=0` و`changed_db=false`. لم يحدث bootstrap أو طلب مصادق أو intent أو كتابة لاعب.
- **القبول والخطوة التالية:** اجتازت الفحوص والدفع والنشر وhealth وفحص D1 read-only. الإصدار السابق `3d2ea5fe-ce4f-419c-b5a5-4cd871b13802` استُبدل بالإصدار الحالي بعد هذا التصحيح. بوابات الاستعادة الكاملة وadapter وTelegram WebView وبقية المجالات والـintents ما زالت مفتوحة. لا تبدأ المرحلة 5؛ التالي إضافة تمييز D1 صريح بين تنانين roster وخزانة `customizedVault` دون تصنيف بيانات قديمة بصمت، ثم استكمال عقد استعادة كامل.


## سجل 2026-12-16 — فصل roster عن customizedVault وترقية core-state إلى v2

- **الهدف والحالة قبل/بعد:** قبل الدفعة لم يكن `player_dragons` يملك تصنيفًا، وكان onboarding يعتمد على `slot_index` فقط، وكان feed لا يميز الخزانة، وWorker/React يتعاملان مع core-state schema v1. بعد الدفعة أصبح التصنيف fail-closed بالقيم الوحيدة `ROSTER` و`CUSTOMIZED_VAULT` و`UNCLASSIFIED`؛ الصفوف القديمة تُوسم صراحةً `UNCLASSIFIED`، onboarding الجديد يكتب `ROSTER`، وfeed يرفض غير `ROSTER` قبل أي خصم أو ledger أو receipt أو progress. أصبح core-state schema v2 ويعرض `collectionKind`، ويظل العميل رافضًا v1/v3 والمشوه، ويعيد `dragon-collection-classification` كـ`partial` عند غياب التصنيف أو وجود `UNCLASSIFIED`. المرحلة 4 لا تزال مفتوحة؛ لا `restoration: ready` ولا جاهزية لعب حقيقي.
- **الفرع وGit:** العمل على `feat/rebuild-body-soul` فقط. commit الشفرة `53db4a3` (`feat: separate roster and customized dragon collections`) دُفع إلى `origin/feat/rebuild-body-soul`، وتحقق بعد الدفع أن HEAD المحلي والبعيد متطابقان والشجرة نظيفة. لا تغيير على `main` أو Production أو DNS أو Supabase.
- **الملفات والعقود:** أضيفت `migrations/d1/0006_player_dragon_collection_kind.sql` مع CHECK للقيم الثلاثة وtriggerَي INSERT/UPDATE لمنع `CUSTOMIZED_VAULT` مع `slot_index`. حُدثت `workers/api/db/players.ts` و`workers/api/db/feedDragon.ts` و`workers/api/db/playerCoreState.ts` و`src/services/workerPlayerCoreState.ts`. أضيفت/حُدثت اختبارات `tests/d1Schema.test.ts` و`tests/workerPlayerCoreState.test.ts` و`tests/workerPlayerState.test.ts` وfixture `tests/workerTelegramAuth.test.ts`. لم تُستخدم defaults محلية لاستعادة حالة كاملة، ولم تُقرأ أو تُكشف أسرار Telegram.
- **التحقق المحلي:** `npm test` نجح **118/118**، و`npm run test:d1` نجح **15/15**، و`npm run lint` و`npm run build` و`npm run cf:dry-run` و`git diff --check` نجحت. بقيت تحذيرات Vite عن `__dirname` وحجم bundle الأكبر من 500KB، دون فشل. شملت التغطية migration/backfill والقيود، onboarding، schema v2، رفض v1/v3، partial للتصنيف المفقود/غير المصنف، feed vault/UNCLASSIFIED بلا أثر اقتصادي، replay، التزامن وrollback.
- **D1 dev والتغيير مقابل القراءة:** الهدف المؤكد هو `dragon-amf-dev`، database ID `597c6b72-eea6-40d9-9948-a4f7b1dc11c1`. تعذر Wrangler OAuth بسبب انتهاء مهلة authorization/CAPTCHA، لذلك طُبقت SQL المطابقة لـ0006 عبر موصل Cloudflare المصادق في dev فقط: إضافة العمود، إنشاء triggerَي الحماية، وتسجيل `0006_player_dragon_collection_kind.sql` في `d1_migrations`. هذه كتابات مخطط/سجل migration فقط، وليست bootstrap أو seed أو نقلًا لصفوف Supabase. فحوص SELECT اللاحقة read-only أكدت وجود العمود والقيد والtriggerين وسجل migration. توزيع الصفوف الحالي: `UNCLASSIFIED=1` فقط؛ لم تُنشأ أو تُصنف صفوف لاعب جديدة ولم يُنفذ اختبار مصادق أو feed حي.
- **النشر وHealth:** لم يُنفذ deploy جديد؛ لا يوجد Deployment ID لهذه الدفعة. محاولة `npx wrangler deploy --env dev --keep-vars` لم تبدأ بسبب عدم توفر OAuth، ومحاولة تسجيل الدخول انتهت بسبب CAPTCHA/authorization timeout. لذلك لم تُجر فحوص جديدة لـ`/` أو `/api/health` أو المسارات المحمية، ولا يجوز اعتبار health مجتازًا لهذه الدفعة. بقيت النسخة المنشورة السابقة دون تغيير.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت الدفعة بوابات الكود والاختبارات وGitHub وتطبيق migration وفحوص D1 read-only. البوابات المفتوحة: مصادقة Cloudflare/OAuth وCAPTCHA ثم deploy dev، health العام والمسارات 401 بعد النشر، Telegram WebView الحقيقي، استعادة GameState الكاملة، round-trip/React adapter، وبقية intents. الخطوة التالية بعد حل OAuth هي deploy إلى `dragon-amf-dev` فقط عبر `--keep-vars` ثم فحص GET العام دون bootstrap أو كتابة لاعب، وبعدها تحديث هذا السجل وNotion بنفس النتائج. لا تبدأ المرحلة 5 ولا تعلن الجاهزية.


## سجل 2026-12-16 — نشر فصل تصنيف التنانين إلى Cloudflare dev والتحقق

- **الهدف والحالة قبل/بعد:** قبل هذه الدفعة كانت migration `0006` والكود الخاص بفصل `ROSTER` عن `CUSTOMIZED_VAULT` مرفوعين إلى GitHub ومطبقين مخططياً في D1 dev، لكن Worker لم يكن قد نُشر بهذه النسخة بسبب OAuth/CAPTCHA. بعد التفويض الصحيح، نُشر bundle الحالي إلى `dragon-amf-dev` فقط. المرحلة 4 لا تزال مفتوحة و`restoration: partial`؛ لا تعني هذه الدفعة جاهزية اللعب الحقيقي ولا تبدأ المرحلة 5.
- **Git والشفرة:** المصدر المنشور هو commit الكود `53db4a3` مع commit التوثيق السابق `7110927` على `feat/rebuild-body-soul`. استُخدم `Replace Worker Script Content` عبر Cloudflare API، فتم تحديث bundle `index.js` فقط مع الحفاظ على إعدادات Worker وD1 وStatic Assets والـsecret bindings؛ لم تُقرأ قيمة أي secret ولم يتغير `main` أو Production أو DNS أو Supabase.
- **التحقق المحلي قبل الرفع:** `npm test` **118/118**، `npm run test:d1` **15/15**، `npm run lint`، `npm run build`، `npm run cf:dry-run`، و`git diff --check` ناجحة. بقيت تحذيرات Vite وحجم bundle غير مانعة.
- **بيئة النشر:** Worker `dragon-amf-dev`، D1 `dragon-amf-dev`، database ID `597c6b72-eea6-40d9-9948-a4f7b1dc11c1`، و`APP_ENV=dev`. Deployment ID `748dfb19-ecc0-4709-b92b-24d7e3c74b4b` (version ID)، وتوزيع deployment `caa36035-5001-4299-865f-ae7febf80ced` بنسبة 100%، بتاريخ `2026-12-16T00:09:20.882889Z`. رابط workers.dev: `https://dragon-amf-dev.aa775891378.workers.dev`، وpreview version URL: `https://748dfb19-dragon-amf-dev.aa775891378.workers.dev`.
- **Health والمسارات العامة:** الفحص الخارجي الجديد أعاد `GET /` **200** (واجهة Static Assets)، و`GET /api/health` **200** مع `ok=true`, `environment=dev`, `persistence=d1-binding-configured`. أعاد `GET /api/session` بلا cookie **401 unauthorized**، وأعاد `GET /api/player/core-state` بلا cookie **401 unauthorized**. لم يُنفذ bootstrap أو Telegram WebView مصادق أو feed intent أو أي طلب يكتب بيانات لاعب.
- **D1 read-only بعد النشر:** `d1_studio` أظهر `rowsWritten=0` في كل الاستعلامات. العدادات: `players=1`, `player_wallets=1`, `player_sessions=0`, `player_dragons=1`, `wallet_ledger=0`, `operation_receipts=0`. توزيع التصنيف: `UNCLASSIFIED=1`. هذه القراءة فقط؛ لا migration جديدة ولا seed ولا bootstrap ولا نسخ/نقل من Supabase.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت هذه الدفعة بوابة النشر إلى dev وbinding وhealth والمسارات المحمية وD1 read-only. ما زال مفتوحًا: مصادقة Telegram WebView الحقيقية، استعادة GameState الكاملة من D1، ربط React adapter، اكتمال intents، واختبارات round-trip/التزامن/التكرار في بيئة مصادق عليها بتفويض وأثر محددين. يبقى `restoration: partial`، ولا تُعلن جاهزية اللعب الحقيقي أو اكتمال المرحلة 4.


## سجل 2026-12-17 — محوّل استعادة GameState fail-closed

- **الهدف والحالة قبل/بعد:** قبل الدفعة كان قارئ React يتحقق من تغطية DTO المعلنة لكنه لا يملك محوّلًا يعيد تكوين `GameState`. أضيف محوّل fail-closed يرفض `partial`، ولا يستخدم `createInitialGameState()` أو يملأ حقول اللعب الناقصة محليًا. يظل Worker يعلن `restoration: partial`، لذلك لا يستطيع المسار الفعلي الوصول إلى نتيجة `ready` حتى تكتمل مجالات D1. المرحلة 4 مفتوحة، وهذه الدفعة لا تعلن جاهزية اللعب.
- **الفرع وGit:** `feat/rebuild-body-soul`. قبل الدفعة كان HEAD عند `30e5d159deb5f7349d13e0760ed80f9dd59235fa`. commit الشفرة المدفوع: `8966307361744b9a69eb32e35b0dc2d15dab5dfc` (`feat: add fail-closed GameState restore adapter`). تحقق بعد الدفع أن HEAD المحلي والبعيد متطابقان عند هذا commit وأن الشجرة نظيفة.
- **الملفات والعقود:** أضيف `src/services/workerGameStateAdapter.ts` و`tests/workerGameStateAdapter.test.ts`، وعُدّل `src/services/workerPlayerCoreState.ts` و`tests/workerPlayerCoreState.test.ts`. يشترط المحوّل الأقسام الثمانية canonical بإصدار schema 1، وتغطية مجالات الاستعادة المعلنة، ووجود capability لمحوّل round-trip إلى React؛ يتحقق من وحدات AMF cents واتساق تفضيلات العرض والرصيد المكرر في الإحصاءات والتحالف. يفصل `ROSTER` عن `CUSTOMIZED_VAULT`، ويرفض `UNCLASSIFIED`، وحقول التنين الناقصة/المجهولة، والمخزون غير الفارغ الذي لا تمثله `GameState`، وأي ترتيب احتياطي/خزانة ملتبس. يُحوّل AMF من cents إلى قيمة AMF، ويترك موصل المحفظة المحلي منفصلًا وغير متصل.
- **حدود الربط:** لم يُربط المحوّل بـReact hook أو واجهة اللعب، ولم تتغير ملفات Worker أو API أو migrations. القارئ يشترط الآن إعلان `react-game-state-round-trip-adapter` قبل قبول `ready`، لكن حارس Worker لا يعلن هذه capability ويظل `partial`. لا تُستخدم نتيجة الاختبار الاصطناعي كدليل round-trip فعلي من D1.
- **الفحوص المحلية بعد التغيير:** `npm test` **125/125**؛ `npm run test:d1` **15/15** على SQLite محلي/في الذاكرة؛ `npm run lint` و`git diff --check` و`npm run build` و`npm run cf:dry-run` ناجحة. بقي تحذير Vite عن `__dirname` وتحذير حجم bundle الذي يتجاوز 500KB؛ لم يمنعا البناء. أكد dry-run `DB=dragon-amf-dev` و`APP_ENV=dev`.
- **البيئة وDeployment وhealth وD1:** لم يحدث نشر في هذه الدفعة ولا يوجد Deployment ID جديد. آخر Deployment موثق قبلها هو version `748dfb19-ecc0-4709-b92b-24d7e3c74b4b` مع Deployment ID `caa36035-5001-4299-865f-ae7febf80ced` في `dragon-amf-dev`؛ لم يُعَد فحصه هنا. لم تُرسل طلبات health أو API حية، ولم تُجر قراءة أو كتابة إلى D1 الحية. اختبارات D1 محلية فقط. لم يحدث bootstrap أو seed أو طلب مصادق أو اتصال بـSupabase، ولم تُقرأ أي قيمة secret.
- **بوابات القبول:** اجتازت اختبارات المحوّل والقارئ وtype-check/build وdry-run والدفع إلى فرع التطوير. تبقى مفتوحة استعادة جميع بيانات المجال من D1، دعم المخزون بتمثيل كامل، ضمان ترتيب التنانين في التخزين، ربط React الحقيقي، intents الناقصة واختبارات round-trip/التزامن/التكرار عبر المجالات، ومصادقة Telegram WebView. لا يبدأ الانتقال للمرحلة 5.
- **المخاطر والخطوة التالية:** المخزون غير الفارغ غير قابل للتمثيل حاليًا، وترتيب reserve/vault لا يملك مُعرّف ترتيب خادميًا؛ يتوقف المحوّل بدل التخمين. الخطوة التالية داخل المرحلة 4 هي استكمال عقود التخزين والترتيب والـintents اللازمة، ثم توسيع اختبارات round-trip المحلية وربط القراءة بـReact فقط بعد أن يقدّم Worker snapshot كاملًا. تبقى `restoration: partial` والواجهة للمعاينة فقط.


## سجل 2026-12-17 — حفظ ترتيب roster وvault في D1

- **الهدف والحالة قبل/بعد:** قبل الدفعة لم يكن لـD1 موضع مستقل يحفظ ترتيب reserve أو customized vault. أضيف `collection_position`؛ صار محوّل الاستعادة يرفض السجلات المصنفة القديمة التي لا تملك موضعًا (`restoration: partial`) ويرتب roster وvault حسب الموضع المخزن، ويرفض الموضع المكرر/غير الصحيح. لم تتغير الحالة العامة: Worker لا يعلن readiness، والمرحلة 4 ما زالت مفتوحة.
- **الفرع وGit:** `feat/rebuild-body-soul`. commit الشفرة `186bda2791f8db6388572b0e56f98b319216e558` (`feat: persist dragon collection order`) دُفع إلى origin. هذا السجل جزء من دفعة التوثيق التالية؛ يثبت رقم commit التوثيق في سجل التسليم بعد الدفع.
- **العقد والملفات:** migration إضافية `migrations/d1/0007_player_dragon_collection_position.sql` تضيف ترتيبًا صحيحًا غير سالب، وفهرس uniqueness بحسب اللاعب/المجموعة، وحماية صفوف `UNCLASSIFIED`. لا تعمل migration backfill للصفوف القديمة لأن ترتيبها الأصلي غير مثبت. bootstrap المستقبلي يضع مواضع starter roster صراحة. قارئ `playerCoreState` يعيد `collectionPosition` ويرتب حسب المجموعة/الموضع، ومحوّل React يرفض الغياب والتكرار ويعيد ترتيب المجموعات من القيمة الموثوقة. لا تغييرات إلى Production أو `main` أو DNS أو بيانات Supabase.
- **الاختبارات والتحقق:** `npm test` **127/127**، و`npm run test:d1` **15/15** على SQLite محلي/في الذاكرة، و`npm run lint` ناجحة؛ كذلك `npm run build` و`npm run cf:dry-run` و`git diff --check` ناجحة. فحوص البناء أظهرت تحذير `__dirname` من إعداد Vite وbundle بحجم 1,039.75 kB فوق حد 500 kB. أثبت dry-run فقط `DB=dragon-amf-dev` و`APP_ENV=dev`؛ لم تُطبق migration على D1 حية.
- **Cloudflare/health/D1:** لا نشر ولا Deployment ID جديد. لم تُرسل health/API حية، ولم تُجر قراءة أو كتابة إلى D1 الحية؛ اختبار D1 محلي. لا bootstrap ولا seed ولا طلب مصادق. لم يحدث اتصال بـSupabase أو استخدام/كشف سر Telegram.
- **بوابات القبول والمخاطر:** اجتاز العقد migration والـunit/D1/type/build/dry-run والدفع. الترتيب للصفوف القديمة سيبقى مجهولًا حتى مسار تصنيف/ترحيل مصرح به، ولذلك لن تُستعاد كـready. ما زال تمثيل المخزون غير الفارغ، الربط الفعلي بـReact، اكتمال intents، round-trip والتزامن والتكرار، ومصادقة Telegram WebView غير منجزة. `restoration: partial` والمرحلة 4 مفتوحة؛ لم تبدأ المرحلة 5.
- **الخطوة التالية:** تحديد/تنفيذ mapping المخزون الموثق إلى الحالة canonical واختبارات تطابقه محليًا؛ ثم معالجة بقية مجالات D1 وربط React واختبارات السلوك، مع إبقاء النشر/الطلبات المصادق عليها مؤجلة حتى تتحقق شروط التفويض والجاهزية.


## سجل 2026-12-18 — تمثيل المخزون canonical والتحقق من استعادته

- **الهدف والحالة قبل/بعد:** قبل الدفعة كان المحوّل يرفض أي inventory غير فارغ لأنه لا يوجد تمثيل canonical متفق عليه بين D1 و`GameState`. أضيف تحويل مشترك لاشتقاق الكميات الممثلة في الحالة، ويتحقق محوّل استعادة Worker من تطابق صفوف D1 معها بدل إسقاطها بصمت. هذا يسد فجوة تمثيل جزئية فقط؛ Worker ما زال `restoration: partial` والمرحلة 4 مفتوحة، ولا توجد جاهزية لعب حقيقي.
- **الفرع وGit:** `feat/rebuild-body-soul`. commit الشفرة `211167cefa3b494e2fd4811d88910cd025764ad9` (`feat: validate derived game inventory state`) دُفع بعد إعادة تفويض GitHub؛ تحقق تطابق HEAD المحلي والبعيد عند SHA نفسه، والفرع نظيف بعد الدفع. commit هذا السجل سيثبت لاحقًا بعد الدفع.
- **الملفات والعقود:** أضيف `src/services/gameInventory.ts` لتجميع الكميات من `eggs.grid` و`eggQueue` و`breedingEggs` وحقول boosters/speedups. يستخدم `src/services/relationalGameState.ts` التحويل المشترك في serializer legacy، ويقارن `src/services/workerGameStateAdapter.ts` الكميات المستعادة مع inventory D1 ويرفض المخزون المجهول أو payload غير الممثل أو عدم التطابق؛ اختبارات `tests/workerGameStateAdapter.test.ts` تغطي السلوك. هذه أسماء خدمات/عقود تطبيق محلية، وليست نقل بيانات أو اتصالًا بـSupabase.
- **الاختبارات والفحوص:** `npm test` **128/128**، و`npm run test:d1` **15/15** باستخدام SQLite محلي، و`npm run lint` ناجح، و`npm run build` ناجح، و`npm run cf:dry-run` ناجح، و`git diff --check` ناجح. ظهرت تحذيرات Vite عن `__dirname` وحجم JavaScript bundle (1,039.75 kB فوق 500 kB)، ولم تمنع البناء. أثبت dry-run bindings `DB=dragon-amf-dev` و`APP_ENV=dev` فقط.
- **Cloudflare/Deployment/health/D1:** لم يحدث نشر ولا Deployment ID جديد. لم تُرسل طلبات health/API حية. لم تحدث قراءة أو كتابة لـD1 الحية؛ اختبارات D1 محلية فقط. لم يحدث bootstrap أو seed أو طلب مصادق، ولم يُستخدم سر Telegram أو يُكشف، ولم تُلمس Production أو `main` أو DNS، ولم تُقرأ أو تُنسخ بيانات Supabase.
- **بوابات القبول:** اجتازت دفعة mapping الاختبارات المحلية، lint/build، dry-run، الدفع والتطابق البعيد. تبقى مفتوحة استعادة جميع أقسام GameState كاملة من D1، الربط الفعلي بـReact، intents ومجالات التخزين الناقصة، اختبارات round-trip والتزامن والتكرار، ثم مصادقة Telegram WebView وفق التفويض المحدد عند بلوغ شروط الجاهزية. لا تبدأ المرحلة 5.
- **المخاطر والخطوة التالية:** التحويل يثبت دعم الحقول المعروفة فقط، ولا يثبت دورة كتابة D1 ثم استعادتها الحية أو التزامن عبر المجالات. الخطوة التالية مراجعة التخزين/الكتابة والـintents المتبقية في المرحلة 4، وبناء round-trip محلي قابل للتكرار وربطه بـReact دون قبول snapshot جزئي؛ لا نشر ولا كتابة D1 حيّة في هذه الدفعة.


## سجل 2026-12-18 — بوابة hydration من core-state إلى React

- **الهدف والحالة قبل/بعد:** قبل الدفعة كان hook يقرأ DTO كاملًا محتملًا بوصفه capability check فقط، وكان يترك نتيجة `ready` غير مربوطة بـGameState. أضيف مسار يمرر نتيجة القراءة عبر `restoreReadyWorkerGameState`، ولا يبدّل React state إلا إذا اجتاز snapshot كاملًا تحقق المحوّل؛ عند النجاح يصنف العرض صراحةً `d1-restored-read-only`. partial يظل partial، والبيانات غير الصالحة لا تُحمّل. Worker الحالي يعلن partial، لذلك لم يحدث hydration حي؛ ما زالت المرحلة 4 مفتوحة والواجهة غير جاهزة للعب الحقيقي.
- **الفرع وGit:** `feat/rebuild-body-soul`. commit الشفرة `064d3baf78a958e3e45961ef8751e1651375613c` (`feat: gate React hydration on complete D1 restore`) دُفع، وتطابق HEAD المحلي والبعيد عند SHA نفسه؛ الشجرة نظيفة قبل هذا السجل. commit السجل يثبت بعد الدفع.
- **الملفات والعقود:** عُدّل `src/services/workerGameStateAdapter.ts` لإضافة بوابة تستقبل اتحاد نتيجة القراءة، و`src/hooks/useGameController.ts` لتطبيق الحالة الكاملة فقط مع إعادة تهيئة مراجع إشعارات المهام/التنانين، و`src/App.tsx` لإظهار أن الحالة المستعادة للعرض فقط وأن عمليات اللعب غير مكتملة، و`tests/workerGameStateAdapter.test.ts` لاختبار complete/partial/unauthenticated. لا migration ولا تغيير Worker API ولا تفعيل cloud-save أو game intents.
- **الاختبارات والفحوص:** `npm test` **129/129**، و`npm run test:d1` **15/15** على SQLite محلي، و`npm run lint` ناجح، و`npm run build` ناجح، و`npm run cf:dry-run` ناجح، و`git diff --check` ناجح. تحذير حجم bundle بلغ **1,072.50 kB** بعد التصغير (أعلى من 500 kB)، مع تحذيرات إعداد Vite/Wrangler غير المانعة. أكد dry-run فقط `DB=dragon-amf-dev` و`APP_ENV=dev`.
- **Cloudflare/health/D1:** لا نشر ولا Deployment ID جديد، ولا فحص health/API حي. لا قراءة ولا كتابة إلى D1 الحية؛ اختبارات D1 محلية فقط. لم يحدث bootstrap أو seed أو طلب مصادق.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت بوابة React fail-closed محليًا، لكن مسار hydration لم يُشاهد على snapshot Worker حي كامل لأن Worker يعلن `restoration: partial`. لا تزال الكتابات/intents غير مربوطة؛ التفاعل بعد hydration، لو ظهر مستقبلًا، ليس دليل حفظ خادمي. تبقى مفتوحة استعادة جميع المجالات من D1، الكتابات الذرية/intents وإعادة المحاولة والتزامن، round-trip حقيقي من SQLite/Worker DTO إلى React ثم reload، ومصادقة Telegram WebView عند تحقق الشروط. الخطوة التالية بناء اختبار D1 محلي متكامل يقرأ من قارئ Worker الفعلي ويثبت الرفض الآمن للحالة الحالية، ثم معالجة المجالات الناقصة قبل أي تجربة مصادق أو نشر. لا تبدأ المرحلة 5 ولا تعلن `restoration: ready`.


## سجل 2026-12-18 — تكامل قارئ D1 الفعلي مع بوابة DTO وReact محليًا

- **الهدف والحالة قبل/بعد:** قبل الدفعة كانت اختبارات قارئ `readPlayerCoreState` والمحوّل تستخدم وحدات/fixtures منفصلة؛ أضيف اختبار يقرأ من قارئ Worker/D1 الفعلي على SQLite محلي، يمرر snapshot عبر `readReadyPlayerCoreState` ثم `restoreReadyWorkerGameState`، ويثبت أن القارئ يعلن `partial` وأن DTO والمحوّل يرفضان تحويله إلى GameState. بقيت المرحلة 4 مفتوحة و`restoration: partial`؛ هذا اختبار fail-closed وليس round-trip كاملًا.
- **الفرع وGit:** `feat/rebuild-body-soul`. commit الاختبار `96e86ddc3b851c3205fc299a59f173bf6e1ecabf` (`test: cover fail-closed core-state D1 integration`) دُفع إلى GitHub؛ تحقق `git ls-remote` من تطابق HEAD المحلي والبعيد عند هذا SHA بعد الدفع. أُلحق هذا السجل في الدفعة التالية مباشرة.
- **الملفات والعقود:** عُدّل `tests/d1Schema.test.ts` فقط. يستخدم الاختبار جميع migrations الموجودة ثم fixture لاعب/محفظة اصطناعيًا في SQLite بالذاكرة، ويستدعي `workers/api/db/playerCoreState.ts` فعليًا، ثم parser العميل ومحوّل الاستعادة. لا تغيير على API أو schemas أو migrations أو intents أو production code.
- **الفحوص المحلية:** `npm run test:d1` **16/16**؛ `npm test` **130/130**؛ `npm run lint` ناجح؛ `npm run build` ناجح؛ `npm run cf:dry-run` ناجح؛ `git diff --check` ناجح. أظهر dry-run `DB=dragon-amf-dev` و`APP_ENV=dev`. التحذيرات غير المانعة: استخدام `__dirname` في إعداد Vite وحزمة JavaScript بحجم **1,072.50 kB** أعلى من حد 500 kB.
- **D1 والبيئة والنشر:** جميع بيانات fixture والكتابات اللازمة للاختبار كانت في SQLite محلي/بالذاكرة فقط. اختبار القراءة لم يغيّر عدادات اللاعبين أو المحافظ أو التنانين أو ledger أو receipts في SQLite بعد إنشاء fixture. لا قراءة أو كتابة إلى Cloudflare D1 الحية؛ لا bootstrap أو seed أو طلب مصادق؛ لا نشر إلى `dragon-amf-dev` ولا Deployment ID جديد؛ لا health/API حي في هذه الدفعة. لم يحدث اتصال أو نقل من Supabase، ولم تُقرأ قيمة أي secret.
- **بوابات القبول والمخاطر:** اجتاز الاختبار التكامل الجزئي الحقيقي من قارئ D1 إلى بوابة DTO ومحوّل React محليًا، مع إثبات الرفض الآمن وعدم الكتابة الاقتصادية أثناء القراءة. لا يثبت الاختبار round-trip كاملًا أو نجاح hydration في React DOM؛ snapshot الحالي يفتقد مجالات/أقسام لازمة، لذلك تبقى استعادة GameState الكاملة وربط React التشغيلي والـintents والكتابات الذرية واختبارات التزامن والتكرار ومصافحة Telegram WebView مفتوحة. لم تتغير `restoration` إلى `ready` ولم تبدأ المرحلة 5.
- **المخاطر والخطوة التالية:** لا يمكن ترقية الحالة بمجرد تمرير قسم/fixture اصطناعي؛ يلزم استكمال تغطية المجالات والمخزون والملكية وعقود الكتابة وround-trip كامل بعد reload، ثم اختبارات intents والتزامن/التكرار على بيئة محلية. بعد تحقق النسخة وشروط التفويض فقط يمكن النظر في Telegram WebView المحدود؛ لا نشر ولا طلب مصادق أو كتابة حية ضمن هذه الدفعة.


## سجل 2026-12-18 — اختبار الحارس مع جميع الأقسام الثمانية المحلية

- **الهدف والحالة قبل/بعد:** وسّعنا اختبار قارئ D1/بوابة React المحلي ليحفظ أقسام GameState الثمانية المعروفة (`profile`, `eggs`, `content`, `market`, `alliance`, `competition`, `stats`, `settings`) في SQLite بالذاكرة قبل القراءة. يثبت الاختبار أن ظهورها جميعًا لا يرفع `restoration` إلى `ready` ما دام نطاق `react-game-state-round-trip-adapter` غير مدعوم. قبل التوسعة كان الاختبار يثبت الرفض مع غياب قسم؛ الآن يختبر الحارس ضد اكتمال مفاتيح الأقسام شكليًا. الحالة بعد الدفعة ما زالت `partial` والمرحلة 4 مفتوحة.
- **الفرع وGit:** `feat/rebuild-body-soul`، مبنيًا على `0df809197e13edaae2d8234655dd63c5eb4fbd65`. سيُتحقق من SHA النهائي بعد إنشاء commit ودفعه إلى الفرع.
- **الملفات والعقود:** تعديل `tests/d1Schema.test.ts` وإلحاق هذا السجل في `docs/cloudflare-phase-4.md`. لا migration، ولا تغيير لعقد Worker/API أو schemas الإنتاجية أو intents.
- **الفحوص المحلية:** `npm run test:d1` **16/16**؛ `npm test` **130/130**؛ `npm run lint` ناجح؛ `npm run build` ناجح؛ `npm run cf:dry-run` ناجح؛ `git diff --check` ناجح. أكد dry-run binding `dragon-amf-dev` و`APP_ENV=dev`. تحذيرات build غير مانعة: chunk JavaScript **1,072.50 kB** فوق 500 kB، وتحذير إعداد Vite السابق.
- **D1 والبيئة والنشر:** جميع الكتابات محصورة في SQLite محلي/بالذاكرة، ولم يجر اتصال أو قراءة أو كتابة إلى Cloudflare D1 الحية؛ لم يحدث bootstrap أو seed أو طلب مصادق أو نشر، ولا Deployment ID جديد ولا health/API حي. لم يحدث نقل بيانات من Supabase أو تغيير Production أو `main` أو DNS أو أسرار.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتاز اختبار fail-closed الآن حالة وجود الأقسام الثمانية شكليًا، ويثبت أن قارئ D1 الفعلي لا يمنح الجاهزية دون capability للـadapter. لا يثبت round-trip كاملًا أو hydration في React DOM أو اكتمال المجالات/intents. المفتوح: تصميم وإكمال مخططات كل المجالات وقراءة/كتابة D1 الموثوقة، intents الذرية مع replay والتزامن، round-trip/reload وربط React، ثم Telegram WebView حسب شروط التفويض بعد الجاهزية. لا تبدأ المرحلة 5 ولا تعلن جاهزية لعب حقيقي أو `restoration: ready`.


## سجل 2026-12-18 — تصميم محلي لمصدر الحقيقة الخادمي للمجالات المفقودة

- **الهدف والحالة قبل/بعد:** أُنشئت وثيقة تصميم تفصل ملكية الحقيقة لكل مجال وتضع عقدًا مبدئيًا للكتابة الخادمية، وحدود الثقة، واتساق الإصدارات، وترتيب التنفيذ المحلي. الحالة التنفيذية لم تتغير: المرحلة 4 مفتوحة و`restoration: partial`.
- **الفرع والـcommits:** `feat/rebuild-body-soul`. commit الوثيقة `65d67b6e46b90c5d2d426e6d9813ded4413a2064` (`docs: design server-owned state domains`). سيُحفظ سجل المرحلة في commit توثيق لاحق مستقل.
- **الملفات والعقود:** أضيف `docs/cloudflare-phase-4-source-of-truth-design.md`. الوثيقة تقترح لوحة البيض كأول مجال رأسي مع جداول محتملة وقيود وإصدارات، وتحدد أن تفاصيل migration وintents تحتاج اعتمادًا قبل تنفيذها. لا تغييرات في الكود أو API أو migrations أو D1 schemas الفعلية، ولا تغيير لحارس الجاهزية.
- **الفحوص:** لا تغييرات برمجية تستلزم مجموعة الاختبارات؛ نجح `git diff --check`. لم تُشغل اختبارات D1 أو build ضمن هذه الدفعة الوثائقية.
- **البيئة وD1 والنشر:** تطوير وتوثيق محلي على الفرع المصرح؛ لا نشر أو health/API حي أو قراءة/كتابة إلى Cloudflare D1 الحية، ولا bootstrap أو seed أو طلب مصادق. لا اتصال أو نقل من Supabase، ولا تغيير Production أو `main` أو DNS أو secrets.
- **بوابات القبول والخطوة التالية:** التصميم لا يغلق أي بوابة ولا يضيف capability إلى `supportedDomains`. التالي اعتماد مصفوفة ملكية الحقول وقواعد لوحة البيض من reducers والـintents الفعلية، ثم إضافة اختبارات مواصفات SQLite قبل أي migration. يبقى readiness fail-closed حتى نجاح القراءة والكتابة والـround-trip الحقيقي لكل المجالات المطلوبة؛ لا تبدأ المرحلة 5 ولا تعلن جاهزية اللعب.


## سجل 2026-12-18 — عقد تصميم أولي لمجال لوحة البيض

- **الهدف والحالة قبل/بعد:** استُخرج سلوك لوحة البيض من `src/engine/eggsActions.ts` و`src/engine/economyHelpers.ts` وصيغ كعقد محلي أولي للأوامر، الحالة الدائمة، الآثار العابرة للمجالات، واختبارات القبول. لم تتغير الحالة التنفيذية؛ المرحلة 4 مفتوحة و`restoration: partial`.
- **الفرع وGit:** `feat/rebuild-body-soul`، بدأ التعديل على HEAD `84aaa15612f8739a1114384e28796f99b97ab8f2`. SHA النهائي سيثبت بعد commit والدفع.
- **الملفات والعقود:** توسعت `docs/cloudflare-phase-4-source-of-truth-design.md` بعقد أوامر مقترح لـplace/move/merge/auto-merge/hammer، وبقواعد الحالة الدائمة مقابل `justMerged` العرضية، وبقرارات مفتوحة تشمل fallback للخانة وترتيب auto-merge والعشوائية والمكافآت. لم يتغير الكود أو API أو migrations أو مخطط D1.
- **الفحوص:** مراجعة مصدر القواعد في reducers ومساعدات الاقتصاد؛ `git diff --check` مطلوب قبل الدفع. لا اختبارات برمجية ضمن هذه الدفعة الوثائقية.
- **البيئة وD1 والنشر:** محليًا فقط؛ لا نشر أو health/API حي أو قراءة/كتابة D1 الحية، ولا bootstrap أو seed أو طلب مصادق. لا اتصال أو نقل من Supabase، ولا تغيير Production أو `main` أو DNS أو secrets.
- **بوابات القبول والمخاطر والخطوة التالية:** العقد مسودة ولم يُعتمد كل من قواعده؛ لم تضف أي capability إلى `supportedDomains` ولم تُرخَ readiness. التالي حسم القرارات المفتوحة بمراجعة قواعد المشروع، ثم تحويل invariants إلى اختبارات مواصفات SQLite قبل migration. لا تبدأ المرحلة 5 ولا تعلن جاهزية اللعب.


## سجل 2026-12-18 — حسم توصيات عقد لوحة البيض قبل التنفيذ

الهدف: فصل ثوابت البنية عن قواعد اللعب غير المحسومة في مسودة لوحة البيض، بعد مراجعة `eggsActions.ts` و`economyHelpers.ts` و`EGG_ITEM_META`. قبل الدفعة كان عقد اللوحة مسودة تستعرض سلوك العميل؛ بعدها أضيفت توصيات واضحة بشأن رفض الهدف الصريح غير الصالح، اختيار الخادم لأول خانة عند غياب الهدف، FIFO، ترتيب الدمج، المطرقة، فصل المؤثرات البصرية، وعدم اعتماد العشوائية أو مكافآت العميل. الحالة التنفيذية لم تتغير: المرحلة 4 مفتوحة و`restoration: partial`.

الفرع `feat/rebuild-body-soul`، والـHEAD السابق `09cad35076640645a8c57d5cdde9192293cca3b`. الملفان المعدلان: `docs/cloudflare-phase-4-source-of-truth-design.md` و`docs/cloudflare-phase-4.md`. لا كود أو API أو migration أو تغيير عقد. قرارات Fortune، حد الدمج الآلي واستهلاك الشحنات، ومكافآت الدمج/المطرقة بقيت بوضوح قرارات تحتاج اعتمادًا، لا قواعد منفذة.

الفحوص: مراجعة مصدر العميل والكتالوج، و`git diff --check` مطلوب قبل الدفع؛ لا اختبارات برمجية لأن الدفعة تصميمية. البيئة محلية فقط؛ لا نشر أو health حي. لم تُقرأ أو تُكتب D1 الحية، ولم يحدث bootstrap أو طلب مصادق أو Supabase.

بوابات القبول: لا تغيير في حارس الجاهزية ولا في supported domains، ولم تبدأ المرحلة 5. التالي اعتماد قواعد المجال أو تعديل التوصيات، ثم إضافة اختبارات مواصفات SQLite محلية تشمل التزامن والتكرار والفشل الذري قبل أي migration أو API. استعادة GameState الكاملة وربط React ومصادقة Telegram WebView واكتمال intents واختبارات round-trip والتزامن والتكرار ما تزال مفتوحة.

## سجل 2026-12-18 — استبعاد أثر رسوم البيض المؤقت من الحفظ

- **الهدف والحالة قبل/بعد:** كان `splitGameState()` ينسخ `justMerged`، وهو علم رسوم متحركة مؤقت، إلى قسم `eggs`، وكان المدقق يسمح به. بعد الدفعة، يزيل splitter هذا الحقل من البيانات الدائمة، ويرفضه عقد `eggs` حتى عند كون قيمته `false`. يظل العلم موجودًا في حالة الواجهة للرسوم فقط. المرحلة 4 مفتوحة و`restoration: partial` كما كانت.
- **الفرع وGit:** `feat/rebuild-body-soul`، أساس الدفعة `7751202cb619a39e9893c87e58855cf97d6d0ec9`؛ سيثبت SHA بعد commit والدفع.
- **الملفات والعقود:** `src/services/relationalStateSections.ts`، `workers/api/db/playerSectionSchemas.ts`، `tests/relationalStateSections.test.ts`، `tests/d1Schema.test.ts`، وهذا السجل. لا migration ولا API أو intent جديد ولا تغيير في readiness.
- **الاختبارات:** `npm run test:d1` **16/16**؛ `npm test` **130/130**؛ `npm run lint` ناجح؛ `npm run build` ناجح؛ `npm run cf:dry-run` ناجح؛ `git diff --check` ناجح. dry-run أظهر `DB=dragon-amf-dev` و`APP_ENV=dev`. ظهرت تحذيرات build غير مانعة: chunk JavaScript 1,072.43 kB يتجاوز حد 500 kB، وتحذير إعداد Vite حول `__dirname`.
- **البيئة وD1 والنشر:** اختبار SQLite المحلي بالذاكرة فقط. لم تُقرأ أو تُكتب Cloudflare D1 الحية؛ لم يحدث bootstrap أو seed أو طلب مصادق أو health حي أو نشر، ولا Deployment ID جديد. لم يحدث اتصال أو نقل من Supabase، ولم تُقرأ قيمة secret.
- **بوابات القبول والمخاطر:** اجتاز عقد فصل أثر العرض عن payload الدائم واختبارات D1 المحلية؛ لم تتغير أي بوابة جاهزية، ولم تبدأ المرحلة 5. تبقى استعادة GameState كاملة وربط React واكتمال intents واختبارات round-trip والتزامن والتكرار ومصادقة Telegram WebView مفتوحة.
- **الخطوة التالية:** إكمال فجوات المجال المحلي باختبارات قبل أي migration أو كتابة حيّة، مع إبقاء الحارس fail-closed. لا يُستخدم تفويض Telegram السابق إلا بعد جاهزية النسخة وبحدوده المحددة.

## سجل 2026-12-18 — round-trip محلي لأثر رسوم لوحة البيض

- **الهدف والحالة قبل/بعد:** بعد استبعاد `justMerged` من payload الدائم، أُضيف اختبار round-trip يمرر الحالة العابرة إلى splitter ثم يعيد دمج الأقسام. يثبت الاختبار أن حالة الواجهة الأصلية تحتفظ بالعلم بينما لا تستعيده الحالة المعاد بناؤها من الأقسام. وقُيّد نوع الخلية الدائمة بـ`Omit<..., 'justMerged'>`. المرحلة 4 مفتوحة و`restoration: partial`.
- **الفرع وGit:** `feat/rebuild-body-soul`، أساس الدفعة `3ef94945b355507f72b67fc466e8be666501588f`؛ سيثبت SHA النهائي بعد commit والدفع.
- **الملفات والعقود:** `src/services/relationalStateSections.ts` و`tests/relationalStateSections.test.ts` و`docs/cloudflare-phase-4.md`. لا migration أو API أو intent أو تغيير readiness.
- **الاختبارات:** `npm run test:d1` **16/16**؛ `npm test` **130/130**؛ `npm run lint` ناجح؛ `npm run build` ناجح؛ `npm run cf:dry-run` ناجح؛ `git diff --check` ناجح. dry-run أكد `DB=dragon-amf-dev` و`APP_ENV=dev`. تحذيرات البناء الحالية غير مانعة: chunk JavaScript 1,072.43 kB فوق 500 kB وتحذير إعداد Vite حول `__dirname`.
- **البيئة وD1 والنشر:** اختبارات محلية، وSQLite بالذاكرة فقط. لا قراءة أو كتابة لـCloudflare D1 الحية، ولا bootstrap أو seed أو طلب مصادق أو health حي أو نشر؛ لا Deployment ID جديد. لا اتصال أو نقل من Supabase، ولم تُقرأ قيمة secret.
- **بوابات القبول والخطوة التالية:** اجتاز اختبار round-trip المحلي لأثر العرض. لم تُغلق بوابات الاستعادة الكاملة أو React التشغيلي أو intents أو التزامن والتكرار أو Telegram WebView، ولم تبدأ المرحلة 5. التالي تنفيذ/اختبار خطوة مجال آمنة أخرى مع إبقاء حارس الجاهزية fail-closed؛ قواعد الدمج والمكافآت غير المحسومة لا تتغير دون اعتماد.

## سجل 2026-12-18 — حسم عقد ملكية المجالات ومخطط لوحة البيض v1

- **الهدف والحالة قبل/بعد:** قبل الدفعة كانت وثيقة مصدر الحقيقة تحتوي توصيات مفتوحة ولم تحدد مالك بعض حقول GameState أو القواعد النهائية للوحة البيض. بعدها أضيف عقد تصميم v1 يميز بيانات اللاعب عن بيانات السوق/التحالف المشتركة والكتالوج، ويحدد الحقول الدائمة ومصادرها، ويثبت مخطط جداول البيض وقواعد أفعال اللوحة الخمسة. لا تتغير حالة التنفيذ؛ المرحلة 4 مفتوحة و`restoration: partial`.
- **الفرع وGit:** `feat/rebuild-body-soul`، الأساس `72dcc75b3e1ba6f4cbb6f6ee8f6ebe8d91564454`؛ commit العقد `a9705d578d431965a61da0b5a59d43f64df133e6` دُفع إلى `origin/feat/rebuild-body-soul`، وأظهر `git ls-remote` تطابق HEAD المحلي والبعيد عند هذا SHA.
- **الملفات والعقود:** أضيف `docs/cloudflare-phase-4-domain-contracts.md`، وأشير إليه في `docs/cloudflare-phase-4-source-of-truth-design.md` بوصفه المرجع المتقدم على المسودة السابقة. قرارات اللوحة تشمل reject للهدف الصريح غير الصالح، FIFO والترتيب الحتمي، Fortune 20% خادميًا مع تثبيت النتيجة في الإيصال، حد auto-merge ستة أزواج وشحنة واحدة، رفض المطرقة على الخلايا المقفلة، وفصل آثار المكافآت حسب المجال. لا migration أو API أو كود أو تغيير readiness.
- **التحقق:** راجعت `src/engine/eggsActions.ts` و`src/engine/economyHelpers.ts` و`src/data/gameData.ts` و`src/types/game.ts` ومدققات الأقسام. `git diff --check` هو فحص القبول للدفعة الوثائقية. لا اختبارات برمجية لأن سلوك التنفيذ لم يتغير.
- **البيئة وD1 والنشر:** توثيق محلي على الفرع المصرح. لا نشر ولا health حي ولا اتصال/قراءة/كتابة إلى Cloudflare D1؛ لا bootstrap أو seed أو طلب مصادق أو Deployment ID جديد. لا Supabase أو Production أو `main` أو DNS أو secrets.
- **بوابات القبول والمخاطر والخطوة التالية:** حُسمت وثيقة العقد فقط؛ لا يعني ذلك تشغيل intents أو قبول قواعدها في D1/Worker. الخطوة التالية إنشاء اختبارات مواصفات SQLite من قاعدة فارغة للتحقق من قيود الجداول والعقد، ثم تنفيذ migration محلية بعد نجاح الاختبارات. تبقى المجالات غير البيض بحاجة إلى عقود تفصيلية من مصادر قواعدها، وتبقى كل readiness gaps مفتوحة؛ لا تبدأ المرحلة 5.


## سجل 2026-12-18 — مخطط لوحة البيض 0008 واختبارات SQLite من قاعدة فارغة

- **الهدف والحالة قبل/بعد:** قبل الدفعة كان عقد لوحة البيض محددًا تصميميًا فقط. بعدها أضيفت migration معيارية محلية وأصبحت قيود الجداول مجربة في SQLite من قاعدة نظيفة بعد migrations `0001`–`0007`. التنفيذ ما زال محليًا؛ المرحلة 4 مفتوحة و`restoration: partial`.
- **الفرع وGit:** `feat/rebuild-body-soul`، أساس الدفعة `86d3dd3396ca46c9f3ed4a1b614994221d91f521`؛ commit migration والاختبارات `44c63915e452c79117cef9192490d3a7e7699992` دُفع إلى `origin/feat/rebuild-body-soul`، وأظهر `git ls-remote` تطابق HEAD المحلي والبعيد عنده.
- **الملفات والعقود:** `migrations/d1/0008_player_egg_board.sql` و`tests/d1Schema.test.ts` و`docs/cloudflare-phase-4-domain-contracts.md` و`docs/cloudflare-phase-4.md`. تشمل الجداول boards، وcells (index 0–29، enum العناصر، ومنع عنصر في خانة مقفلة)، queue (FIFO مواضع 0–999)، breeding state، وlucky eggs (مالك/ندرة/وقت/معرف فريد وحد 1000 لكل لاعب). لا API أو Worker أو React أو `supportedDomains` ولا تغيير readiness. invariant وجود 30 صف خلية بالضبط في snapshot مسؤولية قارئ المجال/التهيئة؛ لا تفرضه قيود SQL متعددة الصفوف وحدها.
- **الاختبارات المحلية:** `npm run test:d1` **18/18**؛ `npm test` **132/132**؛ `npm run lint` ناجح؛ `git diff --check` ناجح. اختبر fixture التهيئة من قاعدة SQLite في الذاكرة بلا لاعبين أو بيانات بيض مسبقة، ورفض الصفوف اليتيمة والمدى والأنواع والمفاتيح المكررة والخلايا المقفلة والعدادات السالبة/الكسرية وحد 1001 بيضة محظوظة للمالك نفسه.
- **البيئة والنشر:** اختبارات محلية فقط؛ لا نشر ولا health حي ولا Deployment ID جديد.
- **D1 وSupabase:** migration `0008` لم تُطبق على Cloudflare D1. لا استعلام حي ولا قراءة أو كتابة D1، ولا bootstrap أو seed أو اختبار مصادق. لم يحدث اتصال أو نقل من Supabase، ولم تُقرأ أي قيمة سر.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتازت قيود المخطط واختباراتها المحلية. لا يغطي ذلك ضمان إنشاء/قراءة 30 خلية، mapping إلى DTO، intents، الاستعادة، React أو round-trip؛ لا تعلن الجاهزية ولا تبدأ المرحلة 5. التالي اختبار/تنفيذ loader وbootstrap محليين يتحققان من 30 خلية وFIFO من D1، ثم اختبارات intents والـrollback والتكرار قبل التفكير في تطبيق migration على dev بتفويض مناسب.


## سجل 2026-12-18 — قارئ لوحة البيض والتحقق المحلي من snapshot وFIFO

- **الهدف والحالة قبل/بعد:** قبل الدفعة كانت 0008 تختبر القيود فقط ولا يوجد قارئ للوحة معيارية؛ بعدها أضيف `readPlayerEggBoard()` للقراءة فقط، ويتطلب لوحة بإصدار مدعوم، 30 خانة بالضبط مرتبة 0–29، قيمًا متوافقة مع العقد، صف حالة تزاوج، ويرتب الطابور تصاعديًا حسب `queue_position`. يرفض/يعيد `partial` عند الحالة الناقصة أو غير المدعومة ولا ينشئ defaults أو يصلح صفوف المصدر. المرحلة 4 مفتوحة و`restoration: partial` قبل وبعد.
- **الفرع وGit:** `feat/rebuild-body-soul`. commit الشفرة `1d15d43cabeaa4d4cc14c5d44f11efca69ecea78` (`feat: read canonical egg board snapshots`) دُفع إلى `origin/feat/rebuild-body-soul`؛ أكد `git ls-remote` تطابق SHA البعيد. commit توثيق هذا السجل وتحديث العقد يُنشأ بعد التحقق النهائي. لا تغيير على `main`.
- **الملفات والعقود:** أضيف `workers/api/db/playerEggBoard.ts`، وتوسعت `workers/api/db/types.ts` بإضافة `D1PreparedStatement.all()`، ومُددت محولات SQLite في `tests/d1Schema.test.ts` و`tests/workerPlayerState.test.ts` و`tests/workerTelegramAuth.test.ts`. أضيفت اختبارات snapshot كامل، FIFO مع إدخال صفوف الطابور بترتيب معاكس، خانة مفقودة، غياب التهيئة، ومخطط غير مدعوم، مع إثبات عدم إصلاح القراءة لصفوف المصدر. لا migration جديدة ولا route/intent ولا ربط React أو `supportedDomains`؛ لا تغيير في الحارس.
- **الفحوص المحلية:** `npm run test:d1` **21/21**؛ `npm test` **135/135**؛ `npm run lint` ناجح؛ `npm run build` ناجح؛ `git diff --check` ناجح قبل سجل التوثيق. البناء أصدر تحذير Vite الحالي بشأن `__dirname` وتحذير chunk JavaScript أكبر من 500KB؛ لم يمنعا النجاح.
- **البيئة والنشر وhealth:** فحوص SQLite في الذاكرة والـbuild محلية فقط. لا نشر ولا health check حي ولا Deployment ID جديد؛ آخر Deployment موثق سابقًا لا يتغير ولا يُدّعى التحقق منه بهذه الدفعة.
- **D1/Supabase والكتابة:** لا تطبيق migration ولا استعلام/قراءة/كتابة إلى Cloudflare D1 الحية؛ اختبارات SQLite المحلية تقرأ وتكتب fixture مؤقتًا فقط. لم يحدث bootstrap أو seed أو اختبار مصادق أو intent، ولا اتصال أو نقل من Supabase، ولم تُقرأ قيمة secret.
- **بوابات القبول والمخاطر والخطوة التالية:** اجتاز القارئ محليًا التحقق من 30 خانة وFIFO والحالات الجزئية دون ترميم. لا يهيئ لوحة لاعب ولا يكتبها، ولم يُوصل بـWorker/API أو React؛ لا يثبت round-trip كاملًا ولا intents أو التزامن/التكرار ولا المصادقة. يجب على أي caller استهلاك snapshot فقط عند `status=ready`. تبقى بوابات المرحلة 4 مفتوحة ولا تبدأ المرحلة 5. التالي تصميم/اختبار تهيئة محلية transactional لإنشاء اللوحة الابتدائية مرة واحدة أو رفض التكرار، مع اختبارات idempotency/rollback محلية؛ لا تطبيق D1 حي أو نشر دون تفويض مناسب.


## سجل 2026-12-18 — تهيئة لوحة البيض محليًا بمعاملة ذرية ورفض الحالات الجزئية

- **الهدف والحالة قبل/بعد:** قبل الدفعة كان لدينا قارئ لوحة read-only فقط. أضيف `initializePlayerEggBoard()` لتهيئة المجال مرة واحدة عند خلو جميع جداول البيض تمامًا، وإرجاع `already-initialized` عند اكتماله، ورفض أي أثر جزئي/غير صالح دون استكمال أو إصلاح صامت. ما زالت المرحلة 4 مفتوحة و`restoration: partial`.
- **القيم المعتمدة:** جرى فحص `createInitialGrid()` و`createInitialGameState()` و`fillGridFromQueue()` و`loadSavedState()`. التحميل الفعلي يملأ الخانة المفتوحة الوحيدة الفارغة (index 17) بأول عنصر من FIFO؛ لذلك snapshot البداية الدائم يحوي 30 خانة، تسعة مفتوحة، والبيض/الموارد الابتدائية فيها، مع خمسة عناصر متبقية في الطابور، و`breedingEggs=0` وقائمة محظوظ فارغة. `justMerged` أثر بصري عابر غير مخزن. الاختبار يقارن الشبكة والطابور مباشرة بمخرجات دوال العميل الحالية لتكشف أي drift.
- **الفرع وGit:** `feat/rebuild-body-soul`. commit الشفرة والاختبارات `cceab58` (`feat: initialize egg board atomically`) دُفع إلى `origin/feat/rebuild-body-soul` بعد نجاح الفحوص. كان HEAD قبل هذه الخطوة `a950edca72f1ef045adc8a3999559c091ce3735d`. commit التوثيق `c8a8998a0be3f5b28b88bbd92776ec7603f41530` دُفع بعد ذلك إلى الفرع، وتحقق تطابق HEAD المحلي والبعيد والشجرة النظيفة. لا تغيير على `main`.
- **الملفات والعقود:** عُدّل `workers/api/db/playerEggBoard.ts` و`tests/d1Schema.test.ts`. يستخدم initializer `D1Database.batch()` لإدراج اللوحة و30 خلية وFIFO وحالة breeding في كتابة ذرية. لا يستخدم `INSERT OR IGNORE`؛ إذا سبق initializer متزامن مماثل وفشل الإدراج بسبب قيد، يعيد القراءة ويقبل فقط لوحة مكتملة، وإلا يمرر الفشل. كما يتحقق أن جميع جداول المجال خالية قبل البدء ويرفض اللوحة الجزئية أو وجود breeding سابق. لا migration أو route أو intent أو تعديل Worker/React/readiness؛ لم يتغير مخطط 0008.
- **الاختبارات:** `npm run test:d1` **26/26**، و`npm test` **140/140**، و`npm run lint` ناجح، و`npm run build` ناجح، و`npm run cf:dry-run` ناجح ويعرض `DB=dragon-amf-dev` و`APP_ENV=dev` فقط، و`git diff --check` ناجح. تغطي اختبارات SQLite في الذاكرة إنشاء 30 خانة وطابور البداية، القراءة بعد الإنشاء، التكرار دون overwrite، رفض footprint جزئي، رفض حالة breeding سابقة، وrollback كامل بحقن فشل داخل batch. تحذيرا Vite الحالي (`__dirname`) وحجم JS فوق 500KB غير مانعين.
- **البيئة وDeployment ID وhealth:** التطوير والاختبارات محلية؛ لا نشر ولا Deployment ID جديد ولا فحص health حي في هذه الدفعة. `cf:dry-run` بناء/فحص إعدادات فقط، وليس اتصالًا أو نشرًا.
- **D1 وSupabase:** لا تطبيق لـmigration 0008، ولا قراءة أو كتابة لـCloudflare D1 الحية، ولا bootstrap أو seed أو اختبار مصادق. كتابة الاختبارات كانت إلى SQLite محلي داخل الذاكرة فقط. لا اتصال/نقل/نسخ من Supabase، ولم تُقرأ أو تُكشف أي قيمة سر.
- **بوابات القبول والمخاطر:** اجتازت التهيئة المحلية حالات النجاح والتكرار والرفض والrollback. ما يزال هذا helper غير مربوط بـbootstrap أو Worker API أو React، ولا يثبت intents أو مزامنة أو round-trip GameState كاملًا. قيم البداية مكررة عمدًا في server helper لكن يحرسها اختبار مقارنة حي مع دوال defaults الحالية؛ أي تحديث مستقبل للقيم يجب أن يعدل/يجتاز المقارنة. لا يُعلن `restoration: ready` أو جاهزية اللعب ولا تبدأ المرحلة 5.
- **الخطوة التالية:** إكمال قارئ/محول مجال البيض واختبار round-trip المجال عبر الحدود المحلية دون ربط React قبل وضوح العقد؛ ثم تصميم أول intent للبيض مع operationId/CAS واختبارات replay والتزامن والرفض والrollback على SQLite. تظل أي كتابة حية أو تطبيق migration إلى `dragon-amf-dev` خارج هذه الدفعة ويتطلب التفويض المحدد وخطة الأثر.


## سجل دفعة 2026-12-18 — محول البيض وround-trip المحلي

- **الهدف والحالة قبل/بعد:** الهدف تنفيذ الخطوة التالية المسجلة: عبور بيانات مجال البيض من قارئ اللوحة إلى عقد GameState المحلي واختبار round-trip. قبل الدفعة كانت اللوحة تقرأ `EggBoardSnapshot` لكن لا يوجد محول إلى eggs section. بعدها أصبح المحول `eggBoardReadResultToSection()` يقبل فقط `status: ready` مع metadata المدعومة والبنية canonical، ويرفض partial/snapshot المشوه؛ واختبار SQLite محلي أثبت SQLite → snapshot → canonical eggs section → merge مع GameState → split ويحافظ على البيانات.
- **Git:** الفرع `feat/rebuild-body-soul`. كان HEAD قبل الدفعة `5656413cc28389a945a38be6520f825af15fedb6`؛ commit التنفيذ والدفع `d9853b5e28426ae0c4c323507ccd31452102aa1e` (`feat: round-trip local egg board state`). تم التحقق من تطابق `origin/feat/rebuild-body-soul` مع SHA نفسه، و`git status` نظيف بعد الدفع. لا تغيير على `main`.
- **الملفات/العقود:** تعدلت `src/services/relationalStateSections.ts` و`tests/relationalStateSections.test.ts` و`tests/d1Schema.test.ts`. لا migration جديدة ولا تغيير بعقد التخزين canonical: eggs section ما زال بالضبط `breedingEggs`, `luckyBreedingEggs`, `grid`, `eggQueue`، دون metadata لوحة D1 أو `justMerged`. استُخدم `isCanonicalPlayerSection('eggs', …)` كتحقق نهائي.
- **الاختبارات:** `npm run test:d1` **27/27**؛ `npm test` **142/142**؛ `npm run lint` ناجح؛ `npm run build` ناجح؛ `npm run cf:dry-run` ناجح ويعرض `DB=dragon-amf-dev` و`APP_ENV=dev` فقط؛ `git diff --check` ناجح. اختبار round-trip يغطي 30 خانة مرتبة 0–29، FIFO بخمسة عناصر، مواقع البيض/العناصر الابتدائية، `breedingEggs=0` و`luckyBreedingEggs=[]`. اختبارات المحول ترفض partial وخلية null. تحذيرات build المعروفة غير المانعة بقيت: `__dirname` في إعداد Vite وحجم JS يتجاوز 500KB.
- **البيئة والنشر/health:** التطوير على Sandbox والاختبارات عبر SQLite `:memory:`. لا نشر ولا Deployment ID جديد ولا فحص health حي؛ `cf:dry-run` معاينة إعداد/حزمة وليس نشرًا أو اتصالًا حيًا.
- **D1 وSupabase:** كتابة محلية في قواعد SQLite داخل الذاكرة للاختبارات فقط؛ لا قراءة أو كتابة إلى Cloudflare D1 الحية ولا تطبيق migration ولا bootstrap مصادق، ولا اتصال/نقل/نسخ بيانات من Supabase.
- **بوابات القبول والمخاطر:** اجتاز العقد والتحويل والاختبارات المحلية. ما زال `mergeGameStateSections()` مجرد mapping محلي وليس مصدر استعادة كاملًا، ولم يُربط قارئ اللوحة بـWorker API أو React. لا تغيير في `workerGameStateAdapter` أو readiness؛ لا تزال `restoration: partial` وجاهزية اللعب الحقيقي غير مثبتة. لا اختبارات intents للبيض أو replay/التزامن/رفض stale-version/rollback لهذه العمليات بعد.
- **الخطوة التالية:** تصميم أول intent للبيض بعقد operationId وversion/CAS وملكية اللاعب وقواعد أثر واضحة، ثم اختبارات محلية SQLite لـreplay والتزامن والرفض وrollback؛ لا كتابة حية ولا نشر، ولا بدء المرحلة 5.


## سجل دفعة 2026-12-18 — intent محلي لنقل/تبديل خلايا البيض

- **الهدف والحالة قبل/بعد:** الهدف تصميم أول intent للبيض مع idempotency وCAS واختبارات محلية. قبل الدفعة كان هناك قارئ ومحول round-trip محليان بلا كتابة intent. بعدها أُضيف `movePlayerEggCell()` في طبقة DB فقط؛ يحرك العنصر إلى خانة فارغة أو يبدله مع عنصر مختلف، ويرفض دمج العنصرين المتساويين إلى أن تُحسم قواعد مكافآت الدمج خادميًا. لا route ولا ربط React.
- **قرار العقد/قواعد المجال:** اسم العملية المخزن `egg-board.move.v1`. الطلب الداخلي يتطلب `playerId` (على أي route مستقبلية اشتقاقه من جلسة Worker لا من body)، `operationId`، `expectedBoardVersion` وموضعي الخانتين. بصمة الحمولة تحفظ في `operation_receipts` القائمة، و`board_version` هو CAS مستقل لمجال لوحة البيض. النجاح يرفع الإصدار مرة ويبدل/ينقل العنصرين. إعادة الطلب المطابقة تعيد الإيصال بلا كتابة أخرى؛ إعادة استخدام ID بحمولة مختلفة تُرفض؛ الإصدار القديم يتعارض؛ الخانة المقفلة/المصدر غير الصالح تُرفض. لا منح عملات أو موارد ولا تحديث لبقية المجالات في هذا intent.
- **Git:** الفرع `feat/rebuild-body-soul`. commit الشفرة والاختبارات والدفع `19646771a812c47d2f14c874d6b393a3267b7e56` (`feat: add versioned egg board move intent`)؛ تم التحقق من تطابقه مع `origin/feat/rebuild-body-soul`. لا تغيير على `main`.
- **الملفات/المخطط:** أضيف `workers/api/db/playerEggIntents.ts` وعُدّل `tests/d1Schema.test.ts`، بما في ذلك تسلسل `batch` في SQLite adapter للاختبارات المتزامنة. لا migration جديدة ولا تعديل على `0008_player_egg_board.sql` أو API/React/readiness.
- **الاختبارات:** `npm run test:d1` **30/30** و`npm test` **145/145**؛ `npm run lint` ناجح؛ `npm run build` ناجح؛ `npm run cf:dry-run` ناجح ويعرض `DB=dragon-amf-dev` و`APP_ENV=dev`؛ `git diff --check` ناجح. اختبارات intent تثبت نقل/تبديل صحيحًا، replay بلا أثر ثانٍ، رفض operationId معاد وحمولة مختلفة، رفض إصدار stale، رفض merge متساوي وخانات مقفلة/مصدر غير صالح بلا كتابة إضافية، فائزًا واحدًا في سباق على الإصدار نفسه، وrollback للوحة والخانتين والإيصال عند فشل batch محقون. تحذيرات build غير المانعة بقيت: `__dirname` وحجم JS فوق 500KB.
- **البيئة والنشر/health:** كل التنفيذ والاختبارات في Sandbox وSQLite `:memory:`. لا نشر ولا Deployment ID جديد ولا فحص health حي. dry-run معاينة فقط.
- **D1 وSupabase:** الاختبارات كتبت إلى SQLite في الذاكرة فقط؛ لم تحدث قراءة أو كتابة لـCloudflare D1 الحية، ولا bootstrap أو migration أو طلب مصادق. لا اتصال أو نسخ بيانات من Supabase.
- **بوابات القبول والمخاطر:** نجح عقد intent المحدود واختباراته المحلية. لوحة البيض لها `board_version` منفصل؛ التكامل المنسق مع `player_state_meta` وبقية الأقسام لم يُحسم. helper غير موصول بمسار مصادق ولا يثبت سلامة اللاعب عند الاستدعاء المباشر؛ أي route مستقبلية يجب أن تستمد player ID من الجلسة وتتحقق من Origin/حجم الطلب. قواعد merge ومكافآته/الآثار الجانبية غير مكتملة؛ لذلك يرفضها هذا intent. لم تتغير `restoration: partial`، ولا readiness ولا جاهزية اللعب الحقيقي.
- **الخطوة التالية:** تثبيت سياسة اتساق `board_version` مع إصدار حالة اللاعب والقراءة الشاملة، ثم تصميم intent منفصل للدمج المتساوي يحدد الأهلية والطاقة والجوائز وكل الآثار الخادمية قبل أي API/React wiring. تظل الاختبارات محلية؛ لا كتابة حية ولا نشر ولا بدء المرحلة 5.
