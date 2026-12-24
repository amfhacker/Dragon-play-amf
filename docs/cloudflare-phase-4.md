

## تحديث 2026-12-22 — تحديد حد الملكية الفردية والنقل

استجابة لتوضيح المستخدم، عُدّل عقد الحالة ليعامل التنانين ككيانات فردية ذات مالك محدد لأنها قابلة للنقل بين اللاعبين؛ أما العملات والموارد والعناصر غير القابلة للنقل فتحفظ ككميات مرتبطة باللاعب المستخرج من الجلسة، دون سجل ملكية لكل وحدة. أي نقل مستقبلي للتنين يجب أن يكون intent خادميًا ذريًا يتحقق من المالك الحالي والمستلم؛ وذكر ذلك لا يعني أن التداول/النقل منفذ. التغيير توثيقي فقط في `docs/cloudflare-phase-4-domain-contracts.md`، بلا تعديل كود أو migration أو API. اجتاز `git diff --check`؛ لا اختبارات تطبيق أُعيد تشغيلها، ولا نشر أو health أو اتصال/قراءة/كتابة D1 حية أو bootstrap أو Telegram مصادق. تظل المرحلة 4 مفتوحة و`restoration: partial`. الفرع `feat/rebuild-body-soul`؛ يجري تثبيت هذا السجل والعقد ثم مزامنتهما مع الصفحة المرجعية نفسها في Notion. الخطوة التنفيذية التالية تبقى توصيل قراءة المجالات canonical محليًا، لا تغيير قاعدة حية.


## سجل 2026-12-22 — ربط قراءة لوحة البيض بـcore-state واختبارها محليًا

**الهدف والحالة قبل/بعد:** قبل الدفعة كان قارئ `readPlayerEggBoard()` منفصلًا عن DTO الخاص بـ`GET /api/player/core-state`. بعد الدفعة يستدعي `readPlayerCoreState()` القارئ ويضم `eggBoard` إلى DTO، ويعلن readiness قدرة محدودة `player-egg-board-canonical-read`. قراءة اللوحة فقط؛ لا تهيئة ولا إصلاح. يظل `complete-egg-board-and-breeding-storage` ضمن فجوات الاستعادة، و`restoration: partial` كما كان، لأن ربط React/round-trip واكتمال intents غير منجزين.

**Git والملفات والعقود:** الفرع `feat/rebuild-body-soul`، commit الشفرة المدفوع `cd9d164244ccbcc95decd6b07c1299f1aaba8374` (`feat: include canonical egg board in core state`). شملت الدفعة `workers/api/db/playerCoreState.ts` و`workers/api/db/gameStateReadiness.ts` و`tests/d1Schema.test.ts`. لا migration ولا تغيير في schema SQL أو شكل كتابة API؛ المسار المحمي يعيد الحقل الجديد ضمن DTO بعد مصادقة الجلسة القائمة. مصدر اللوحة canonical هو جداولها، والـDTO إسقاط قراءة فقط.

**الاختبارات المحلية:** `npm run test:d1` نجح 64/64، و`npm test` نجح 186/186، و`npm run lint` و`git diff --check` نجحا. اختبار التكامل يهيئ بيانات fixture محلية داخل SQLite بالذاكرة، ثم يثبت وصول لوحة من 30 خانة مرتبة وطابور FIFO عبر DTO، بقاء capability قراءة البيض، بقاء فجوة الاستعادة والحالة الجزئية، وعدم تغير أعداد صفوف اللاعب/المحفظة/التنانين/الدفتر/الإيصالات وجداول البيض أثناء القراءة. هذه كتابة تهيئة fixture محلية ضمن SQLite فقط، وليست كتابة إلى D1 Cloudflare.

**البيئة والنشر وD1:** لا نشر ولا Deployment ID جديد ولا فحص health حي. لا اتصال أو قراءة أو كتابة إلى D1 الحية، ولا bootstrap أو طلب Telegram مصادق. لا تغيير في Production أو `main` أو DNS أو إعدادات بوت Telegram، ولا اتصال أو نقل بيانات من Supabase.

**بوابات القبول والمخاطر:** اجتاز نطاق القراءة المحلية/DTO فقط. ما زال React client يعيد نتيجة `partial` ولا يدمج لوحة البيض في GameState؛ لا intent round-trip للواجهة أو استعادة كاملة. يجب التأكد قبل أي نشر لاحق من وجود migration `0008` على بيئة dev المخولة؛ لم يُفحص ذلك هنا ولم تُطبق migration. لا تُرفع الجاهزية إلى ready ولا تُعلن جاهزية اللعب.

**الخطوة التالية:** توصيل/اختبار إسقاط React بأمان فقط ضمن آلية تمنع دمج snapshot جزئي، أو متابعة مصدر canonical آخر محليًا؛ قبل اعتماد أي خطوة ترفع restoration يلزم إكمال intents وround-trip والتزامن/التكرار. تحديث Notion يتم على الصفحة المرجعية نفسها.


## سجل 2026-12-22 — تحقق عميل React من لوحة البيض ضمن DTO الجزئي

**الهدف والحالة قبل/بعد:** بعد توصيل القارئ بـDTO كان عميل React يختصر الاستجابة إلى أسماء الفجوات ويتجاهل `eggBoard`. بعد هذه الدفعة صار العميل يتحقق من شكل لوحة جاهزة ويعيدها كحقل مستقل داخل نتيجة `partial`؛ اللوحة الجزئية تُطبّع إلى `snapshot: null` ولا تُكشف بياناتها، واللوحة الجاهزة المشوهة ترفض كاستجابة غير صالحة. لم تُدمج اللوحة في `GameState` ولم تُضف واجهة تعرضها. تبقى `restoration: partial` وفجوات React round-trip/intents كما هي.

**Git والملفات:** الفرع `feat/rebuild-body-soul`، commit الشفرة المدفوع `4c69a17c63ad0ffbbe5a6a85b8a78791e201d4dd` (`feat: validate egg board in partial core state`). الملفان: `src/services/workerPlayerCoreState.ts` و`tests/workerPlayerCoreState.test.ts`. لا migrations أو تغيير Worker/API أو تغيير إلى قواعد بيانات.

**الفحوص:** مجموعة `npm test` نجحت 188/188؛ اختبار عميل اللوحة المخصص نجح؛ `npm run lint` و`git diff --check` ناجحان. الاختبارات تثبت قراءة 30 خانة مرتبة، وطابور FIFO، وإخفاء snapshot غير المكتملة، ورفض شبكة مشوهة؛ لا تثبت ربطًا مرئيًا في الواجهة أو round-trip للعبة.

**النشر والصحة وD1:** لم يحدث نشر أو Deployment ID جديد أو فحص health حي. لم تُقرأ أو تُكتب Cloudflare D1، ولم ينفذ bootstrap أو Telegram مصادق؛ الاختبارات استعملت بيانات fixture فقط. لا تغيير في Production أو `main` أو DNS أو Telegram production ولا نقل بيانات Supabase.

**بوابات القبول والمخاطر والخطوة التالية:** اجتاز التحقق/التمرير المنفصل للبيانات فقط. التطبيق لا يعرض هذا snapshot ولا يستخدمه للأفعال؛ حالة اللعبة تظل معاينة محلية. لا `restoration: ready`. الخطوة التالية الممكنة هي إضافة عرض تشخيصي صريح ومحدود للوحة D1 منفصلًا بصريًا عن لوحة اللعب المحلية، بعد حسم مكانه في الواجهة، أو مواصلة مصدر canonical آخر؛ لا تفعيل لعب أو كتابة D1 ضمن ذلك.


## سجل 2026-12-22 — حفظ واستعادة GameState كاملة كـsnapshot تجريبي غير موثوق على dev

**الهدف والحالة قبل/بعد:** قبل الدفعة كانت `loadSavedState()` تبدأ من حفظ محلي/افتراضي، والربط السحابي لا يستعيد GameState كاملة؛ بعد الدفعة أضيف مسار Worker تجريبي يقرأ/يكتب snapshot كاملًا مصدره العميل في D1، ويستعيده React عند إعادة فتح اللعبة بعد جلسة Worker. هذه آلية استمرارية تقنية لتجربة dev فقط: محتوى snapshot غير موثوق، ولا يثبت ملكية أو أرصدة أو مكافآت، ولا يغير `restoration: partial` ولا يعني جاهزية لعب حقيقي.

**Git والملفات والعقود:** الفرع `feat/rebuild-body-soul`، commit `84028fb66df712b34acdbb62ab9eaccd14768283` (`feat: persist dev-only untrusted game snapshots`)، ودُفع إلى `origin/feat/rebuild-body-soul`؛ تحقق `git ls-remote` من تطابق SHA المحلي والبعيد، وكانت الشجرة نظيفة مباشرة بعد الدفع. أضيفت migration `0015_dev_player_game_snapshots.sql` وجدول صريح لـsnapshot غير الموثوق بإصدار CAS و`operationId` وبصمة حمولة. أضيف `workers/api/db/playerGameSnapshot.ts` وendpoint `GET/PUT /api/player/dev-game-snapshot` في `workers/api/index.ts`، يرفض أي بيئة سوى `APP_ENV=dev` ويستخرج اللاعب من الجلسة ويتحقق من Origin للكتابة وحد body 512 KiB. أضيف `src/services/workerGameSnapshot.ts` وربط القراءة والحفظ المؤجل في `src/hooks/useGameController.ts` وتحذير واجهة في `src/App.tsx`. اختبارات/عقد التغيير في `tests/d1Schema.test.ts`, `tests/cloudflareWorker.test.ts`, `tests/workerGameSnapshot.test.ts`, و`tests/relationalArchitecture.test.ts`. لا ترحيل أو نسخ لبيانات Supabase.

**الاختبارات المحلية:** `npm run lint` ناجح؛ `npm test` ناجح **194/194**؛ `npm run test:d1` ناجح **66/66**؛ `git diff --check` ناجح؛ `npm run build` ناجح. البناء أظهر تحذيري إعداد Vite `configLoader` وحجم bundle أكبر من 500KB، وكلاهما غير مانع. اختبار Worker route محليًا أنشأ جلسة SQLite بالذاكرة، أثبت 401 بلا مصادقة، حفظ GameState كاملة عبر PUT، قرأها عبر GET مع وسم `untrusted-client-snapshot`، ورفض Origin غير مطابق دون تغيير النسخة. اختبارات CAS/replay/conflict على SQLite محلية فقط. المحاولة الأولية لتشغيل Node strip-types مباشرة لم تعمل بسبب صيغة TypeScript والامتدادات؛ استُخدم بدلها runner المشروع `tsx` ونجحت المجموعة.

**البيئة وDeployment وD1:** لا نشر، ولا Deployment ID جديد، ولا فحص health حي في هذه الدفعة. لم تُطبق migration على D1 Cloudflare الحية ولم تُقرأ أو تُكتب؛ كل SQLite اختبارات محلية/في الذاكرة. لا bootstrap أو Telegram WebView مصادق. لا تغيير إلى Production أو `main` أو DNS أو بوت/رابط Telegram الإنتاجي، ولا استخدام لسر الإنتاج في dev.

**بوابات القبول والمخاطر:** اجتاز التطبيق المحلي حفظ/قراءة round-trip عبر Worker بمصادقة جلسة محلية، CAS/replay، حارس dev-only وحدود Origin/الحجم، والتحقق البنيوي الأساسي للـGameState. بقيت بوابات المرحلة 4 مفتوحة: نشر migration/الكود إلى `dragon-amf-dev` لم يُنفذ، ولا توجد تجربة WebView مصادق عليها حيًا، ولا استعادة canonical موثوقة من مجالات D1 أو intents مكتملة؛ لذلك لا تصلح snapshot العميل كمصدر حقيقة، وقد تحتوي بيانات مزيفة/ناقصة، كما لا تُعامل واجهة الاتصال الحالية كتوثيق أمني للعب. لا تُعلن `restoration: ready` أو جاهزية اللعب الحقيقي.

**الخطوة التالية:** تحديث الصفحة المرجعية نفسها في Notion برقم commit المثبت، ثم — فقط بعد تفويض محدد وخطة أثر — تحديد نشر migration إلى `dragon-amf-dev` وتجربة مصادقة/كتابة D1 الحية. لا نشر إلى Production ولا تغيير DNS. يجب أن تبقى snapshot ميزة تجريبية معروضة بتحذير ثقة واضح إلى أن تُستكمل مصادقة Telegram WebView والاستعادة canonical من D1 وربط React والـintents واختبارات round-trip والتزامن والتكرار.


## سجل 2026-12-22 — ربط React باستعادة D1 canonical ومنع fallback إلى snapshot العميل

**الهدف والحالة قبل/بعد:** قبل الدفعة كان تسلسل إقلاع React يقرأ snapshot كاملًا مؤلفًا من العميل من endpoint تجريبي، ويهيدره مع وسم غير موثوق؛ ولم يستدعِ `GET /api/player/core-state` لاستعادة الحالة canonical. بعد الدفعة يقرأ React `core-state` بعد التحقق من جلسة Worker، ويمرر النتيجة إلى `restoreReadyWorkerGameState()`. لا تُستعاد GameState إلا عندما يعلن الخادم التغطية المطلوبة كاملة ويقبلها adapter؛ حينئذ تُعرض للقراءة فقط (`d1-restored-read-only`). الحالات الجزئية/غير القابلة للتحويل/الفاشلة تبقى معلنة، ولا يجري fallback إلى snapshot العميل. ما زالت الحالة الفعلية المثبتة للاعبين على dev غير متحققة عبر D1 حية؛ لم تُرفع `restoration` إلى `ready` ولم تُعلن جاهزية اللعب.

**Git والملفات والعقود:** الفرع `feat/rebuild-body-soul`، commit الشفرة `7b8c8c652f7311e689d5217d8df2b22a2dda6105` (`feat: restore React state from canonical D1 reads`)، مدفوع إلى `origin/feat/rebuild-body-soul` مع تطابق SHA وحالة شجرة نظيفة بعد الدفع. الملفات: `src/hooks/useGameController.ts` و`tests/relationalArchitecture.test.ts`. لا migration أو تغيير في Worker/API/DTO/SQL أو عقود الكتابة. قراءة `core-state` عبر `readReadyPlayerCoreState()` هي GET من نفس الأصل؛ لا يتغير مصدر الهوية ولا يقبل العميل اختيار player ID. لم يُفعّل حفظ snapshot ولا كتابة حالة اللعب من React في هذه الدفعة.

**الاختبارات المحلية:** `npm test` نجح **196/196**، و`npm run test:d1` نجح **66/66**، و`npm run lint` نجح، و`npm run build` نجح، و`git diff --check` نجح. تغطي الاختبارات adapter والـDTO وSQLite محلية/بالذاكرة؛ عدّل اختبار المعمارية ليشترط قراءة canonical ويمنع استخدام snapshot كـhydration fallback. البناء ما زال يصدر تحذير Vite حول `__dirname` وتحذير chunk JavaScript فوق 500KB؛ لا يمنعان البناء.

**البيئة والنشر وD1:** لم يحدث نشر أو Deployment ID جديد أو health check حي. لم تُقرأ أو تُكتب D1 Cloudflare الحية، ولم تُطبق migrations؛ لا bootstrap أو Telegram WebView/طلب مصادق حي. فحوص `test:d1` تستخدم SQLite محلية/بالذاكرة، ولا تمثل كتابة على `dragon-amf-dev`. لا تغيير إلى Production أو `main` أو DNS أو بوت الإنتاج، ولا نقل بيانات Supabase.

**بوابات القبول والمخاطر:** اجتاز ربط مسار React بحد الاستعادة canonical fail-closed محليًا، مع الامتناع عن hydration من snapshot عميل عند النقص. لم يثبت بعد وجود بيانات canonical كاملة على D1 dev، ولا round-trip حي بعد reload، ولا WebView مصادق، ولا ربط intents أو اختبار التزامن/التكرار؛ لذلك تبقى المرحلة 4 مفتوحة و`restoration: partial`. fixture المحول الاصطناعي لا يثبت اكتمال استعادة حساب فعلي.

**أين توقفنا والخطوة التالية:** الدفعة مدموجة على فرع التطوير فقط، وتوقف العمل بعد ربط مسار القراءة واختباره محليًا. الخطوة التالية استكمال فجوات D1 canonical المحلية مجالًا مجالًا (بما يشمل استكمال mapping للوحة البيض والتنانين/المخزون)، ثم round-trip محلي عبر DTO وReact adapter. أي migration أو bootstrap أو طلب مصادق يكتب إلى D1 الحية يتطلب تفويض اختبار محددًا وخطة أثر؛ لا نشر ضمن هذه الدفعة.


## سجل 2026-12-22 — ربط لوحة البيض canonical بواجهة React واختبار الاستعادة المحلية

**الهدف والحالة قبل/بعد:** قبل الدفعة كان DTO العميل يتحقق من وجود لوحة البيض لكنه لا يضيق أنواع عناصر الشبكة إلى عقد D1، وكان adapter يعتمد على إسقاط قسم `eggs` ضمن الأقسام JSON. بعد الدفعة صار عقد `EggBoardReadSnapshot` يستخدم أنواع عناصر البيض والندرة المسموح بها، مع استمرار فحوص runtime للقيم؛ ويستبدل adapter إسقاط eggs بلوحة `eggBoard` canonical، ويرفض اعتبار الحالة كاملة عند غياب اللوحة أو عدم صلاحيتها. أُضيف اختبار يثبت أن اللوحة canonical تتغلب على إسقاط JSON متعارض، واختبار غيابها يبقي الاستعادة جزئية. `restoration` ما زالت `partial`.

**Git والملفات والعقود:** الفرع `feat/rebuild-body-soul`، أساس الدفعة `dd3f18ce24cfb895e9736e38562a97a95b3e462b`؛ يجري دفع هذا السجل والكود في commit جديد. الملفات المتأثرة: `src/services/workerPlayerCoreState.ts`, `src/services/workerGameStateAdapter.ts`, `tests/workerPlayerCoreState.test.ts`, `tests/workerGameStateAdapter.test.ts`, وهذا السجل. لا migrations، ولا تغيير في مخطط SQL أو عقد الكتابة/Worker. عقد القراءة يتطلب لوحة `eggBoard` جاهزة ذات 30 خانة صالحة؛ العناصر والندرات محددة بقوائم مسموحة ويجري رفض القيم غير المعروفة في parser.

**الاختبارات المحلية:** `npm run lint` نجح بعد حل عدم توافق TypeScript باستخدام أنواع مقيدة مشتقة فقط بعد تحقق runtime. `npm test` نجح **198/198**، و`npm run test:d1` نجح **66/66**، و`npm run build` نجح، و`git diff --check` نجح. اختبارات D1/round-trip تستخدم SQLite محلية أو بالذاكرة؛ اختبار adapter يغطي أولوية لوحة D1 على إسقاط JSON المتعارض وبقاء الاستعادة جزئية عند غياب اللوحة. يظهر البناء تحذير Vite عن `__dirname` وتحذير حجم bundle فوق 500KB؛ لم يمنعا نجاح البناء.

**البيئة والنشر وD1:** لا نشر ولا Deployment ID ولا فحص health حي. لا اتصال أو قراءة أو كتابة إلى D1 Cloudflare الحية ولا bootstrap ولا Telegram WebView مصادق؛ جميع قراءات/كتابات الاختبارات على SQLite محلية فقط. لا تطبيق migration أو تغيير إلى Production أو `main` أو DNS أو بوت/رابط Telegram الإنتاجي، ولا نقل بيانات Supabase.

**بوابات القبول والمخاطر:** اجتاز نطاق العقد والـadapter واختباراته محليًا. هذه النتائج لا تثبت استعادة حساب حقيقي أو round-trip حي على `dragon-amf-dev`، ولا اكتمال بقية مجالات D1 أو intents أو التزامن/التكرار عبر React؛ تظل جاهزية اللعب غير مثبتة و`restoration: partial`.

**أين توقفنا والخطوة التالية:** الدفعة تختبر mapping لوحة البيض canonical إلى React adapter دون تمكين كتابة اللعب من الواجهة. بعد الدفع، الخطوة التالية استكمال المجالات canonical المتبقية واختبارات round-trip React على SQLite محلية، ثم مراجعة ما يلزم لنشر dev منفصلًا بعد التصريح المحدد اللازم لأي كتابة حية. لا نشر أو كتابة D1 حية في هذه الدفعة.


## سجل 2026-12-24 — فحص ما قبل اختبار حفظ لاعب على D1 dev الحية (لم تُجرَ كتابة)

**الهدف والحالة قبل/بعد:** بناءً على موافقة المستخدم لاختبار محدود بحساب اختبار جديد على `dragon-amf-dev`، تحققنا من الوصول والقاعدة قبل أي حفظ. لم يُنشأ حساب جديد ولم تُجرَ كتابة؛ بقيت الحالة كما هي و`restoration: partial`.

**Git والعقود:** الفرع `feat/rebuild-body-soul`، HEAD `87fbee26cd102c2616cd0799611bfdf274c33522` (`feat: restore canonical egg board into game state`)، الشجرة نظيفة. لا ملفات أو migrations أو API عُدلت في هذه المحاولة، ولا يوجد Deployment ID جديد.

**فحوص D1 الحية — قراءة فقط:** قاعدة `dragon-amf-dev`، database ID `597c6b72-eea6-40d9-9948-a4f7b1dc11c1`. استعلام أسماء الجداول أعاد الجداول المتوقعة؛ استعلام `d1_migrations` أظهر `0001`–`0006` و`0015` فقط، ولم تظهر `0007`–`0014`. عدادات D1: لاعب 1، محفظة 1، جلسات 0، تنين 1، ledger 0، إيصالات 0. بيانات اللاعب لم تُقرأ. الاستعلامان أعادا `rows_written=0` و`changed_db=false`؛ لم تنفذ كتابة أو migration أو bootstrap أو intent.

**Health والوصول:** فحوص GET إلى `/api/health` و`/api/session` و`/api/player/core-state` عبر رابط Worker dev الموثق أعادت Cloudflare edge 403 / error 1010 (`browser_signature_banned`). هذا ليس health ناجحًا ولا استجابة من Worker نفسه. رسالة edge تطلب عدم إعادة المحاولة من عميل التنفيذ المحظور؛ لم نكررها ولم نتجاوزها عبر SQL مباشر أو تغيير إعدادات الحماية.

**نتيجة القبول والمخاطر والخطوة التالية:** لم يثبت حفظ اللاعب على Worker الحي؛ لا توجد جلسة Telegram مصادق عليها من بيئة الاختبار، كما أن migration set الحي لا يطابق كامل السجل التطويري، وقد تتطلب مجالات البيض canonical migrations غير الموجودة. لا يجوز تطبيق migrations ضمن التفويض الحالي دون موافقة منفصلة. يلزم أن يفتح المستخدم Mini App الخاص بـdev من Telegram WebView الفعلي على حساب اختبار مخصص، ويُكمل مسار الهوية الموثق عبر الواجهة ليُنشأ الحساب هناك؛ لا يرسل `initData` أو cookie أو أي سر في المحادثة. بعد ذلك يمكن تنفيذ تحقق GET فقط وقراءة D1 غير الشخصية. قبل اختبار حفظ canonical إضافي، نحدد الحقول المدعومة والـmigration المطلوبة وأثرها ثم نطلب موافقة منفصلة إذا تطلب الأمر كتابة/DDL إضافيًا. لا نعلن جاهزية اللعب ولا نغير production.


## سجل 2026-12-24 — تشخيص أولي للشاشة البيضاء في Telegram Mini App

**الهدف والحالة قبل/بعد:** أفاد المستخدم أن اللعبة تظهر شاشة بيضاء عند فتحها من Telegram. لا يزال السبب النهائي غير مثبت؛ لم يحدث تغيير في الكود أو إعدادات Telegram/Cloudflare، ولم تحدث كتابة D1. الحالة تظل `restoration: partial`.

**Git والملفات والفحوص المحلية:** الفرع `feat/rebuild-body-soul`، HEAD `f29e87a53047265ba8a3a69df5aa29fc0dab7fa1`، والشجرة نظيفة قبل هذا السجل. فحصنا `index.html` و`src/main.tsx` و`src/components/ErrorBoundary.tsx` وموضع bootstrap في `src/hooks/useGameController.ts`؛ نقطة mount موجودة وErrorBoundary يعرض fallback عند أخطاء React، ولم يظهر من القراءة وحدها سبب قاطع للشاشة البيضاء. `npm run build` نجح محليًا؛ تحذيرا Vite عن `__dirname` وحجم bundle فوق 500KB غير مانعين. لم تُعد الاختبارات الأخرى.

**Cloudflare dev والنشر:** عبر Cloudflare API قراءة فقط، ظهر `workers.dev enabled=true` و`previews_enabled=true`. آخر deployment ظاهر `d2a5ef56-8954-4b7c-9461-cf1b465de818` بتاريخ 2026-12-24T13:58:20Z، والنسخة `f133a747-15bb-43b6-b4da-83a29134b318` عليها 100% من التوزيع. إعدادات binding تُظهر أسماء/أنواع `APP_ENV` و`ASSETS` (assets) و`DB` (D1) و`TELEGRAM_BOT_TOKEN` (secret_text) فقط؛ لم تُقرأ قيمة سر. وجود binding والنشر لا يثبت أن كل ملفات static assets تُحمّل في Telegram أو أن Health يعمل.

**Health وD1:** لم نعد طلب HTTP إلى الرابط بعد استجابة edge السابقة 1010 التي طلبت عدم إعادة المحاولة من العميل المحظور. لم يُجر فحص health ناجح من Telegram، ولم تُقرأ/تُكتب D1 في هذه الدفعة؛ لا bootstrap أو migration أو تعديل firewall أو deployment جديد.

**الفرضيات والخطوة التالية:** الاحتمالات غير المحسومة: عدم ضبط Main Mini App/Menu Button على رابط Worker الصحيح أو استخدام رابط bot عادي بلا Main Mini App؛ منع/فشل تحميل HTML أو ملفات JS/CSS؛ أو خطأ runtime داخل WebView. توثيق Telegram الرسمي يذكر إعداد Menu Button عبر BotFather `/setmenubutton`، وإعداد Main Mini App، وأن رابط الإطلاق المباشر `https://t.me/<botusername>?startapp` يعمل بعد إعداد Main Mini App: https://core.telegram.org/bots/webapps. يلزم من المستخدم تأكيد الرابط المسجل في إعداد البوت، وتجربة فتح `https://dragon-amf-dev.aa775891378.workers.dev` في متصفح Android خارج Telegram، أو إرسال لقطة للشاشة/رسالة الخطأ. لا يُعدّل بوت production أو DNS أو Cloudflare security؛ أي إصلاح أمني يحتاج تشخيصًا وموافقة منفصلين. لا نعلن جاهزية اللعب ولا ندعي نجاح حفظ Telegram في D1.

### متابعة التشخيص — `net::ERR_NAME_NOT_RESOLVED`

أرسل المستخدم رسالة Telegram Android «صفحة الويب غير متاحة» مع `net::ERR_NAME_NOT_RESOLVED` عند فتح hostname الخاص بـWorker؛ هذا يثبت أن WebView لم يتمكن من حل اسم النطاق في تلك المحاولة، وأن فشلها حدث قبل تحميل HTML أو JavaScript، لكنه لا يحدد وحده هل السبب DNS الجهاز/الشبكة أم متغيرًا مؤقتًا. فحص DNS فقط من بيئة الفحص نجح وأعاد `104.21.27.246` و`172.67.143.175` وعناوين IPv6؛ لم يُرسل أي طلب HTTP إلى Worker، امتثالًا لعدم إعادة المحاولة بعد استجابة edge 1010. لم يحدث تغيير DNS أو Cloudflare أو Worker أو Telegram، ولا أي قراءة/كتابة D1 أو bootstrap.

الخطوة التشخيصية للمستخدم: جرّب فتح hostname نفسه في Chrome خارج Telegram، وجرّب شبكة أخرى (بيانات الهاتف بدل Wi‑Fi أو العكس). إن فشل على شبكة واحدة فقط، افحص DNS الخاص/مانع الإعلانات أو VPN لتلك الشبكة؛ لا تغيّر إعدادات اللعبة أو Cloudflare الآن. إذا نجح Chrome وفشل Telegram، أرسل إصدار Telegram/Android ولقطة رسالة الخطأ بعد حجب بيانات URL. الرابط الذي أُرسل يتضمن بيانات تعريف/مصادقة Telegram ضمن fragment؛ لا تُعد إرساله ولا تنشره علنًا. لم تُعرض القيم أو تُسجل في هذا الملف. ما زال السبب النهائي غير محسوم، و`restoration: partial` كما هو.


## سجل 2026-12-24 — تحقق read-only من حفظ تقدم Telegram في D1 dev

**الهدف والحالة قبل/بعد:** بعد أن أفاد المستخدم بفتح Mini App وتطوير التنين وبدء التزاوج، فُحصت D1 لمعرفة هل وصل التقدم إلى الخادم. النتيجة: لا يوجد دليل على حفظ هذه الإجراءات في D1، ولم تُنفذ أي كتابة أثناء الفحص. لا يمكن استنتاج الحفظ المحلي في المتصفح من هذا الفحص.

**الفرع والملفات والعقود:** بدأ الفحص على `feat/rebuild-body-soul` عند HEAD `01783b6a07de64989488c0575ad6230f45c50b46`. هذه دفعة تشخيصية؛ لا تغيير كود أو migration أو عقد API. أُضيف هذا السجل إلى `docs/cloudflare-phase-4.md` فقط، ولا تُحفظ هوية Telegram أو قيمة بيانات المصادقة في التوثيق.

**نتائج D1 — قراءات فقط:** استُخدمت `SELECT` على قاعدة `dragon-amf-dev` لفحص الجداول ومخططها ثم مطابقة هوية Telegram المعنية من جهة الخادم دون إعادة عرضها. لم يوجد صف لاعب مطابق. الإجماليات المرصودة: لاعب واحد، تنين واحد وآخر تحديث له `2026-12-13T23:11:19.084Z`، وصف `player_state_meta` واحد وآخر تحديث `2026-12-14T14:28:36.050Z`، صفر `dev_player_game_snapshots`، صفر أقسام `eggs`، صفر `operation_receipts`، وصفر جلسات. metadata لكل الاستعلامات: `rows_written=0` و`changed_db=false`. لا POST/PUT ولا bootstrap أو intent أو migration.

**النشر والاختبارات:** لا نشر أو فحص Health جديد. تحقق Git بعد التوثيق أكد push إلى الفرع المسموح وتطابق HEAD المحلي والبعيد؛ لا اختبار تطبيق شُغّل في هذه الدفعة. نتيجة D1 تعني أن تطوير التنين والتزاوج لا يظهر في التخزين الحي الحالي؛ لا تثبت إن كان المتصفح يحتفظ بنسخة محلية مؤقتة.

**بوابات القبول والمخاطر والخطوة التالية:** حفظ GameState الكامل غير متحقق و`restoration: partial` باقية. الجداول الحالية لا تُظهر سجلًا فعليًا للتزاوج أو snapshot للاعب. لا يُعد هذا إذنًا بكتابة D1 أو تشغيل bootstrap جديد؛ يلزم أولًا إكمال تدفق مصادق من Telegram إلى Worker وربط أفعال React بـintents/عقود موثقة، والتحقق من دعم التزاوج، ثم خطة أثر وموافقة صريحة قبل أي اختبار حي يكتب. ينبغي عدم افتراض أن التقدم الحالي محفوظ في D1.


## سجل 2026-12-24 — intents محلية لترقية التنين وبوابة التزاوج

**الهدف والحالة قبل/بعد:** قبل هذه الدفعة لم تكن قواعد بدء بوابة التزاوج والترقية ببيض التزاوج وإكمال المؤقت ممثلة بخدمات D1 intents. بعد الدفعة أضيفت خدمات محلية تستعمل `runPlayerMutationCoordinator`، receipts وCAS لمنع إعادة تطبيق العملية أو تعارض تحديث مخزون البيض. النطاق أساس محلي فقط: لم تُنشأ Queue أو consumer أو routes أو cron أو ربط React؛ لذلك لم يُنفذ النظام المركزي/التجميع المطلوب بعد، وتبقى المرحلة مفتوحة و`restoration: partial`.

**الفرع والـcommit والملفات:** `feat/rebuild-body-soul`، commit `13950550ea16ce9d091a224244b5ef57f99ba24c` (`feat: add local dragon progression intents`)، مدفوع إلى `origin/feat/rebuild-body-soul` وتطابق SHA البعيد والمحلي، والشجرة نظيفة قبل هذا التوثيق. الملفات الثلاثة: `workers/api/db/playerProgressionIntents.ts`، `migrations/d1/0016_player_breeding_versions.sql`، `tests/playerProgressionIntents.test.ts`. أضافت migration حقلي `breeding_eggs_version` و`lucky_eggs_version` بإصدارات CAS وقيود أعداد صحيحة موجبة. لا routes أو عقود HTTP جديدة في هذه الدفعة.

**قواعد المجال المحققة محليًا:** `START_BREEDING` يخص تنينًا واحدًا ويبدأ بوابة 24 ساعة برسوم محسوبة وفق القواعد المستخرجة من اللعبة؛ إكمال البوابة يرفع المستوى ويمنح Lucky egg واحدة. ترقية XL/XXL تستهلك بيض التزاوج وفق `level × 4` و`level × 8` على الترتيب، وتعيد ضبط حقول التقدم. كلفة الإطعام بعد reset حسب دالة اللعبة (المستوى/النقرات/الندرة/الحجم) منفصلة عن رسوم بدء التزاوج. لم يُثبت من المصدر الحالي أن هناك إنتاجًا دوريًا كل 15 دقيقة. لا تشمل هذه الدفعة مجالات ترقيات أخرى خارج هذه القواعد.

**الاختبارات المحلية:** `npm run lint` ناجح؛ `npm test` ناجح **201/201**؛ `npm run test:d1` ناجح **66/66**؛ مجموعة progression المخصصة ناجحة **3/3**؛ و`git diff --check` ناجح. اختبارات progression وD1 تستخدم SQLite محلية/في الذاكرة وتغطي بدء البوابة وreplay بلا خصم إضافي، منح Lucky egg مرة واحدة عند الإكمال، ترقية XL وإعادة ضبطها، وسباق CAS لترقية XXL بحيث تنجح عملية واحدة فقط. فشل اختبار محلي أولي بسبب نوع قيمة `updated_at` ثم صُحح وأعيدت الاختبارات بنجاح.

**البيئة والنشر وفحوص D1:** لا Worker deployment جديد ولا Deployment ID ولا فحص health حي. لم تُقرأ أو تُكتب D1 Cloudflare الحية؛ migration `0016` غير مطبقة، ولم يُنفذ bootstrap أو intent مصادق. نتائج SQLite ليست إثباتًا لنجاح D1 dev. لم يتغير Production أو `main` أو DNS أو إعداد Telegram؛ لم تُنقل بيانات من Supabase ولم تُستخدم أسرار بوت الإنتاج.

**بوابات القبول والمخاطر والخطوة التالية:** اجتاز الكود اختبارات محلية فقط. لا توجد حتى الآن Queue durable، حدود حجم/زمن batching، تحقق من الجلسة وOrigin عند intake، operation IDs عبر route، ترتيب per-player، consumer آمن مع retries/DLQ وack بعد commit، أو توصيل React. كما لم تُختبر round-trip أو سباقات completion مقابل الترقية على Worker route. الخطوة التالية تصميم وتنفيذ Queue dev-only وmessage contract bounded واختبارات محلية، ثم routes وconsumer والجدولة/الإكمال الموثوق للبوابة. تطبيق migration على D1 حية أو نشر أو اختبار كتابة مصادق يتطلب موافقة منفصلة وخطة أثر. لا تُعلن جاهزية اللعب أو `restoration: ready`.

**موضع التوقف:** هذه خطوة intents محلية مثبتة ومرفوعة؛ التالي هو بناء intake/Queue والـconsumer محليًا، دون نشر أو كتابة D1 حية ضمن التفويض الحالي.
