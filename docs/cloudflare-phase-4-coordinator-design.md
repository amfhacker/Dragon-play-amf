# Coordinator متعدد المجالات — تصميم تنفيذ المرحلة 4

**الحالة:** تنفيذ تدريجي محلي للـCoordinator، وليس target architecture فقط. أضيف primitive داخلي في `workers/api/db/playerMutationCoordinator.ts` مع عقد خرائط `expectedVersions` و`domainVersionsAfter` وإصدارات receipt؛ ثم وُصل محليًا بـ`movePlayerEggCell()` و`feedDragon()` و`savePlayerPreferences()`. تنسق feed CAS للمحفظة والتنين والتقدم والإسقاطات التي يكتبها، مع ledger وreceipt وwatermark ضمن batch ذرية؛ وتنسق التفضيلات إصدار `settings:<player_id>` المحلي وCAS للكتابة وreceipt، مع إبقاء عقد HTTP/React الحالي. أضيفت migration additive `0010_player_settings_version.sql` واختبرت محليًا فقط، كما صُحح upsert العام للـwatermark كي يدعم expected versions الموجبة مع منع الإنشاء عند غياب الصف. `0009` و`0010` غير مطبقتين على D1 الحية. لا نشر أو كتابة D1 حية. `savePlayerSection()` ما زال helper انتقاليًا ولا يعد مصدرًا canonical أو مسار Coordinator. لا يكتمل بهذا استعادة GameState أو Coordinator لكل intents؛ المرحلة 4 مفتوحة و`restoration: partial`.

**النطاق الثابت:** التنفيذ المستقبلي على `feat/rebuild-body-soul` وCloudflare dev `dragon-amf-dev` فقط. هذه الوثيقة لا تمنح إذنًا باتصال حي أو كتابة D1 أو bootstrap أو نشر.

## 1. الغرض والحدود

يوحد Coordinator حدود عملية intent التي تقرأ أو تغيّر أكثر من aggregate دائم. يأخذ هوية اللاعب من طبقة الجلسة، ويستقبل وصفًا داخليًا موثوق الأنواع للموارد المقروءة والكتابات المقترحة، ويتحقق من إصدارات المجالات ذات الصلة، ثم يثبت الأصول وإصداراتها وإيصال العملية ودفتر العملة والإسقاطات التابعة المطلوبة في `D1Database.batch()` واحدة.

ليس Coordinator مخزن حالة عامًا، ولا يقبل `GameState` أو snapshot من React. لا يقرر قواعد المكافأة أو الملكية نيابة عن intent المجال، ولا يجمع كتابات مستقلة لمجرد أنها تخص اللاعب نفسه. كل مجال يظل مسؤولًا عن التحقق من صلاحية payload وقواعد اللعبة قبل تسليم خطة كتابة داخلية إلى المنسق.

## 2. مفردات النسخ

- `schema_version` يصف توافق شكل الصف/DTO. يتغير فقط بتغيير schema أو تحويل توافق، ولا يزيد مع كل فعل لعب.
- `domainVersions` تحتوي إصدار CAS لكل aggregate مقروء أو مكتوب، مثل `eggBoard` أو `wallet` أو `dragon:<id>` أو `mission:<id>`. لا يستخدم `player_state_sections.state_version` كبديل عن إصدار المجال.
- `player_state_meta.state_version` علامة تسلسل عامة لكتابات اللاعب canonical وwatermark لقراءة snapshot. يزيد مرة واحدة لكل عملية ناجحة تغير حالة اللاعب الدائمة؛ لا يزيد في قراءة أو رفض أو replay أو no-op.
- `catalogVersions` تصف نسخة القواعد/المحتوى المشتركة ولا تخلط بإصدارات بيانات اللاعب.

يحمل الطلب الخارجي `expectedVersions` فقط للإصدارات التي قرأها القرار أو سيكتبها. يرفض المنسق إصدارًا مفقودًا عندما يكون مطلوبًا، ولا يطلب إصدار مجال لا صلة له بالعملية.

## 3. ملكية الحقيقة والإسقاطات

تظل جداول المجال canonical. مخطط البيض هو جداول اللوحة والخلايا والطابور والتزاوج والبيض المحظوظ، و`board_version` يغطي aggregate البيض كله. `player_feed_progress` يملك rollup خادميًا لعدادات feed المحددة؛ قيم `stats` و`competition` المقابلة إسقاطات انتقالية وليست كتابة موازية. المحفظة canonical في `player_wallets` مع سجل `wallet_ledger`. التفضيلات canonical في `player_settings`.

أقسام `player_state_sections` ذات JSON وإصداراتها الحالية مرحلية. يحظر إدخالها في Coordinator كأنها مصادر أصلية. عند تحديث إسقاط انتقالي، يجب أن يكون مشتقًا من المصدر أو جزءًا معلنًا من العملية الذرية، مع اختبار يكشف عدم التطابق؛ لا تكون قيمة JSON وحدها كافية لإثبات اكتمال مجال.

## 4. وصف عملية الكتابة

يمثل intent بعد تحقق قواعده خطة داخلية ثابتة تتضمن:

- `playerId` المستخرج من جلسة Worker، و`operationId`، ونوع العملية وإصدار عقدها.
- بصمة canonical لمدخلات الطلب؛ يُرفض استخدام `operationId` نفسه بحمولة مختلفة.
- `expectedVersions` للمجالات/aggregates التي قُرئت أو ستُكتب، وإصداراتها الحالية التي قرأها Worker.
- mutations محدودة صريحة، ومخرجات receipt محسوبة خادميًا، وأي قيود ledger أو إسقاطات تتبعها.
- domains المتغيرة فعلًا، كي لا تزداد إصدارات مجالات قرئت فقط أو لم يتغير محتواها.

لا يسمح للوحدات ببناء SQL حر من بيانات العميل. يربط repository/intent أسماء المجالات والكتابات المسموح بها بعبارات SQL ثابتة ذات bindings.

## 5. بروتوكول التنفيذ الذري المقترح

1. اقرأ receipt أولًا: replay مطابق يعيد النتيجة المحفوظة بلا كتابة؛ معرف موجود وبصمة مختلفة يعيد `operation_id_reused`.
2. اقرأ الأصول ونسخ المجالات اللازمة عبر استعلامات محددة. احسب القواعد والنتائج قبل batch، مع فصل آثار العرض المؤقتة.
3. ابنِ batch مرتبة: تهيئة آمنة لا تغيّر الحالة إن لزم، CAS للمجالات، تحديثات الأصول والـledger والإسقاطات التابعة، تحديث watermark اللاعب مرة واحدة، ثم receipt يحوي البصمة والنسخ قبل/بعد والنتيجة.
4. كل mutation مشروطة بالمالك والإصدار المتوقع وغياب receipt السابق/علامة العملية نفسها. أي replay متزامن يجب أن يصطدم بالقيد الفريد للـreceipt أو يعيد receipt السابقة بعد الفشل الآمن.
5. لا يُعد التحقق اللاحق من `meta.changes` وحده حماية ذرية: إذا عادت `batch()` بنجاح ثم رمى التطبيق بعد فحص النتائج، تكون المعاملة قد انتهت بالفعل. لذلك يجب قبل التنفيذ إثبات أن كل فقد CAS أو mutation متوقعة غير مكتملة يؤدي إلى فشل SQL داخل batch نفسها (قيد/عبارة guard مضمونة الفشل)، فتتراجع كل البيانات والإصدارات والإيصالات. لا يعتمد التصميم على رمي استثناء بعد اكتمال batch لعمل rollback.
6. بعد نجاح batch فقط، أعد النتيجة receipt. عند CAS متعارض أعد conflict بالنسخ الحالية المقروءة؛ لا تسجل receipt فشلًا كأنها كتابة ناجحة. عند replay سباقي اقرأ receipt مرة ثانية وتحقق من البصمة قبل إرجاعها.

هذا البروتوكول تصميم مطلوب للاختبار، وليس وصفًا بأن التنفيذ الحالي يضمن كل هذه الشروط. كل عبارة guard وطريقة إجبار فشل SQL يجب أن تُختبر على SQLite المحلية وبمحاكاة خطأ/صفر تغييرات، ثم توائم مع D1 دون أي كتابة حية.

## 6. ضوابط الإصدارات

- العملية الناجحة أحادية المجال تزيد إصدار ذلك المجال مرة واحدة، و`player_state_meta.state_version` مرة واحدة.
- العملية متعددة المجالات تقارن كل `expectedVersions` المطلوبة وتزيد فقط إصدارات aggregates التي تغيرت فعلًا، مع زيادة watermark اللاعب مرة واحدة.
- قراءة فقط، رفض تحقق/أهلية، conflict، no-op، replay مطابق، وإعادة استخدام ID بمحتوى مختلف لا تزيد أي إصدار ولا تضيف ledger أو receipt نجاح.
- إذا كان للـno-op قيمة نتيجة لازمة للعميل، يعرّف intent receipt غير مؤثر أو استجابة عدم تغيير صريحة؛ لا يعاد استخدام نتيجة نجاح كتابة أو إصدار جديد.
- الإصدارات ذات نطاق مختلف لا تستبدل بعضها: `schema_version` لا يساوي CAS، و`board_version` لا يساوي `player_state_meta.state_version`، وعداد JSON الانتقالي لا يساوي إصدار مجال.

## 7. اختبارات القبول المحلية للمنسق

قبل ربط أي intent بالمنسق، يجب بناء اختبارات SQLite محلية من قاعدة فارغة تغطي:

1. قبول كل expected version حالي ورفض كل قيمة قديمة/مفقودة لازمة.
2. كاتبان متزامنان لنفس aggregate: فائز واحد فقط، بلا كتابة/ledger/receipt جزئي للخاسر.
3. عمليتان متزامنتان في مجالات مستقلة: لا conflict غير لازم إذا لم تقرأ إحداهما إصدار الأخرى، مع تعريف سلوك watermark والقراءة المتسقة.
4. replay مطابق يعيد receipt نفسها من دون تغيير أي أصل أو إصدار أو ledger؛ ID نفسه بحمولة مختلفة يُرفض.
5. no-op والرفض والتعارض لا تزيد `domainVersions` ولا watermark ولا الإيصالات الناجحة.
6. فشل مصطنع عند كل موضع من batch يثبت rollback لكل الأصول والنسخ والإيصال والـledger والإسقاطات.
7. كتابة متعددة المجالات واحدة تراجع صفوفها وإصداراتها مجتمعة؛ لا تقبل حالة نصف مكتملة.
8. read-after-write ونسخ snapshot متسقة: لا يدمج DTO إصدارات من قراءات متباينة ولا يعلن `ready`.

## 8. ترتيب الدمج والتنفيذ

- الدفعة الحالية أضافت اختبار تمييز النسخ، وأثبتت فجوة أن حفظ JSON الانتقالي وحركة لوحة البيض لا يحدثان حاليًا `player_state_meta`.
- أضيفت اختبارات مواصفة محلية للـprimitive تغطي كتابة بيض + feed progress مع watermark واحدة، الكتابة ذات عدة صفوف داخل aggregate، rollback كامل عند CAS قديم في خطوة لاحقة، كاتبين مستقلين متزامنين، كاتبين على aggregate واحد وفائز واحد، replay، وإعادة استخدام operation ID بحمولة مختلفة.
- أضيف `runPlayerMutationCoordinator()` كمنسق منخفض المستوى لخطط داخلية من statements مثبتة/مربوطة: يكتب watermark مرة، يحرس marker والـreceipt، ويستخدم SQL guard داخل batch لإجبار rollback إذا لم يطابق أي statement عدد الصفوف المتوقع. اجتاز الاختبارات المحلية دون تعديل endpoints أو migrations أو D1 الحية.
- اكتمل الآن عقد الأنواع المحلي: `expectedVersions` و`domainVersionsAfter` خرائط domain بإصدارات صحيحة غير سالبة؛ يجب أن تتطابق مفاتيح before/after، وكل مجال مكتوب يزيد مرة واحدة بالضبط، والمجال المقروء فقط يبقى ثابتًا. تخزن receipt `domainVersionsBefore` و`domainVersionsAfter`، ويُرفض plan الذي ينقصه إصدار مجال مكتوب أو انتقاله غير صحيح قبل batch. اختبارات SQLite الجديدة تثبت حفظ النسخ والرفض دون كتابة.
- جرى دمج primitive محليًا في `movePlayerEggCell()` وحده. intent يرسل `expectedVersions.eggBoard` ونسخته التالية، ويحوّل نتيجة المنسق إلى عقد النتيجة القائم؛ تحفظ receipt enveloped مع نسخ المجال قبل/بعد، ويظل القارئ متوافقًا مع شكل الإيصال الداخلي السابق. أزيل اعتماد تحديث الخلايا على `changes()` لأن guards الوسيطة تغيّر نتيجة SQL السابقة؛ أصبح guard عدد الصفوف ونسخة اللوحة يثبتان الترتيب والذرية داخل batch. لا route/API أو React wiring أو migration، ولم تُختبر مطابقة D1 الحية.
- اختبارات SQLite للintent تغطي receipt النسخي، replay مطابقًا متسلسلًا ومتزامنًا، إعادة استخدام ID، CAS/conflict، كاتبًا واحدًا عند التنافس، وrollback بعد CAS اللوحة وعند تجاهل تحديث خلية. اجتاز `npm run test:d1` و`npm test` و`lint` و`build` و`cf:dry-run` و`git diff --check` محليًا.
- **نتيجة feed/progress بعد التنفيذ:** أضيفت migration additive `0009_player_aggregate_versions.sql` واختُبرت محليًا فقط؛ `wallet_version` و`dragon_version` يبدأان عند 1. ثم دُمج `feedDragon()` في `runPlayerMutationCoordinator()`، مع expected local versions للمحفظة والتنين وfeed progress، وCAS لصفوف إسقاطي stats/competition عند وجودهما. التحديثات والـledger والـreceipt والـwatermark ذرية داخل batch؛ receipt تحفظ نسخ domains قبل/بعد، والقارئ يدعم الشكل القديم للـreceipt. بقي HTTP request كما هو (`operationId`, `expectedStateVersion`, `dragonId`)، ويستخدم feed خيار `expectedPlayerStateVersion` الاختياري للحفاظ على CAS العام الموجود دون فرضه على بقية intents. لا تغيير route/API أو React، ولا تطبيق migration أو كتابة D1 حية.
- **الاختبارات والحدود:** اختبارات feed وCoordinator المستهدفة 11/11 و9/9؛ المجموعة `npm run test:d1` 43/43 و`npm test` 161/161، مع نجاح lint/build/cf:dry-run/diff-check على SQLite محلية وbindings dev في dry-run. تغطي الاختبارات stale CAS للمحفظة/التنين/progress/projections، rollback، replay للـreceipt الجديدة والقديمة، والتزامن الذي اختُبر. لا تثبت تشغيل D1 الحية أو route/React round-trip؛ health الحي لم يُفحص.
- **نتيجة settings بعد TDD:** بدأت الدفعة باختبارات لنسخة `player_settings.settings_version` وذرية رفض الكتابة؛ بعد ظهور إخفاقات الاختبار أضيفت migration additive `0010` مع `DEFAULT 1` وقيد integer موجب، ثم دُمج `savePlayerPreferences()` في Coordinator تحت domain `settings:<player_id>`. CAS SQL يحمي insert لأول صف (نسخة 0) وupsert لاحقًا، وreceipt envelope تحفظ نسخ ما قبل/بعد ونتيجة settings؛ يدعم parser replay للإيصالات القديمة ذات JSON المباشر وللإيصال المغلف. لا تغيير في HTTP (`operationId`, `expectedStateVersion`, `preferences`) أو React. معالجة الاختبار كشفت أن upsert في Coordinator كان لا يحاول التحديث عند expected player version موجب؛ أضيف شرط يسمح بالتحديث فقط إذا كان صف watermark موجودًا، وتثبت الاختبارات استمرار CAS.
- **الاختبارات والحدود بعد settings:** `npm test` **165/165** و`npm run test:d1` **45/45** على SQLite محلي/في الذاكرة؛ نجح `npm run lint`, `npm run build`, `npm run cf:dry-run`, و`git diff --check`. شملت التغطية migration/backfill، settings version يزيد مرة واحدة، replay لا يزيده، replay legacy، والتراجع عن watermark/receipt عند تجاهل كتابة settings. تحذيرات build غير مانعة: `__dirname` في Vite وchunk `1,072.43 kB`؛ dry-run يثبت bindings `DB=dragon-amf-dev`, `ASSETS`, `APP_ENV=dev` فقط ولا يثبت اتصالًا حيًا.
- **الخطوة التالية:** يبقى `savePlayerSection()` helper انتقاليا؛ اختبار CAS الموجود يثبت كاتبًا متزامنًا واحدًا وعدم تغيير watermark/receipt لكنه لا يجعله مصدرًا canonical. الدفعة التالية لا توسع هذا helper إلى كتابة API: حدد أولًا مجال GameState التالي ومصدره canonical وإصداره وعقد intent؛ ابدأ باختبارات SQLite للقراءة بعد الكتابة/replay/التزامن والذرية قبل أي تنفيذ. لا تطبيق migrations أو نشر أو كتابة D1 حية ضمن التفويض الحالي.
- لا تبدأ domains جديدة أو migrations قبل اعتماد مصدر الحقيقة ونسخ CAS لكل aggregate وعقد الـintent وآثار الاقتصاد. لا يُحذف أي readiness gap حتى ينجح اختبار D1→DTO→React round-trip للمجال.
- لا ينتقل المشروع إلى المرحلة 5، ولا تصبح الواجهة جاهزة للعب الحقيقي، حتى إغلاق بوابات المرحلة 4 واختبار Telegram WebView المصرح به لاحقًا.
