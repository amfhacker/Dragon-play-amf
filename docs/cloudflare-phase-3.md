# Cloudflare — المرحلة 3: Telegram والهوية

## المنفذ في هذا الفرع

- Worker يتحقق من توقيع `Telegram.WebApp.initData` باستخدام Web Crypto HMAC-SHA-256 وفق `WebAppData`، ويرفض الهاش المزور، `auth_date` المستقبلي/المنتهي، الحقول المطلوبة المكررة، وبيانات المستخدم الناقصة.
- يُحفظ Telegram ID كنص عشري دون تحويله إلى `Number`؛ حتى قيم JSON الكبيرة لا تفقد دقتها قبل كتابتها إلى D1.
- Bootstrap يستخدم `initData` الموثق فقط، ولا يثق بمعرف لاعب يرسله العميل. ينشئ player ومحفظة البداية وقيود ledger وإيصال onboarding وثلاثة تنانين بمعرفات D1 خاصة ذريًا للاعب الجديد فقط. يحافظ على `players.id` عند إعادة الدخول، ولا يعيد منح البداية للحساب الموجود. الحساب المغلق لا يُفتح ولا تُحدّث بياناته.
- يصدر جلسة عشوائية قصيرة (24 ساعة)، ويخزن SHA-256 للرمز فقط في `player_sessions`. تُرسل الجلسة في cookie باسم `__Host-dragon_session` مع `Secure; HttpOnly; SameSite=Lax; Path=/` ولا يظهر token في JSON أو URL. تسجيل الدخول الجديد يلغي الجلسات القديمة؛ وlogout يبطل الجلسة.
- `/api/session` يعيد بيانات اللاعب الموثقة للجلسة، و`/api/admin/me` يرفض اللاعب غير الموجود في `admin_roles`. لا يضيف seed حساب مدير.
- bootstrap/logout يتحققان من `Origin` و`Sec-Fetch-Site` لمنع الطلبات عبر المواقع. حجم body محدود، والأخطاء لا تعيد تفاصيل سرية.

## الإعداد المطلوب لكل بيئة

أضف `TELEGRAM_BOT_TOKEN` كـWorker Secret إلى `dragon-amf-dev` فقط من قناة Cloudflare الموثقة؛ لا تضعه في `wrangler.jsonc` أو Git أو متغيرات `VITE_*`. يمكن اختياريًا تعيين `TELEGRAM_INIT_DATA_MAX_AGE_SECONDS` (الافتراضي 86400 ثانية، والنطاق المقبول 60–86400). لا يوجد سر Production ولا ربط DNS أو Telegram في هذا الفرع.

## تحقق المرحلة

```bash
npm test
npm run lint
npm run build
npm run cf:dry-run
```

اختبارات `tests/workerTelegramAuth.test.ts` توقّع initData اختبارية محليًا ولا تستخدم bot token حقيقيًا. تشمل ID أكبر من safe integer، توقيعًا معدلًا/منتهيًا، إنشاء اللاعب والمحفظة مرة واحدة، تدوير الجلسة، cookie، رفض CSRF، logout، وحارس المدير.

## الحدود قبل اعتبار المرحلة مكتملة

1. نُشر Worker `dragon-amf-dev` على `https://dragon-amf-dev.aa775891378.workers.dev` عبر Cloudflare API، وربط D1 التطويرية `597c6b72-eea6-40d9-9948-a4f7b1dc11c1` وStatic Assets و`APP_ENV=dev`. رُفعت 39 asset بإجمالي 31,573,250 بايت. أعادت فحوص النشر السابقة `/api/health` و`/` ومسار SPA المباشر 200، وأعاد `/api/session` بلا cookie ‏401. لم يُفعّل preview URL أو أي نطاق مخصص، ولم يُمسّ Production أو DNS.
2. أُضيف `TELEGRAM_BOT_TOKEN` كـWorker Secret إلى `dragon-amf-dev` فقط؛ القيمة غير موجودة في Git أو الواجهة. اختبار bootstrap ببيانات غير صالحة أعاد `400 missing_user` بدل `503 auth_not_configured`، لكنه لا يثبت صحة الرمز أو توقيع Telegram الحقيقي. محاولة smoke إضافية من Sandbox حُجبت عند Cloudflare edge برمز 1010 قبل وصولها إلى Worker؛ لذلك لم تُنشأ جلسة أو لاعب تجريبي، وأظهرت القراءة اللاحقة في D1 بقاء لاعب واحد ومحفظة واحدة وصفر جلسات.
3. الواجهة لم تُنقل بعد من تكامل Supabase الحالي إلى cookie/session API. لا تفعّل bootstrap الجديد للعبة الفعلية قبل ربط تحميل/حفظ الحالة إلى D1 والتحقق منه، لتجنب تمرير معرف لاعب D1 إلى مستودعات Supabase القديمة أو قبول snapshot اقتصادي من العميل.
4. لا يوجد rate-limit binding بعد، ولا اختبار حقيقي على Telegram Android/iOS/Desktop أو إعدادات cookie في WebView. هذان شرطان قبل فتح البيئة لمستخدمين آخرين.

إذًا هذا تنفيذ backend قابل للاختبار للهوية والجلسة، وليس إعلان اكتمال مرحلة النشر/القبول كلها. تبقى Supabase وProduction دون تغيير، ولا يُستورد أي سجل منهما.


## تحديث 2026-12-14 — إعادة نشر Worker dev

- رُفع bundle حديث لمسار Worker من `workers/api/index.ts` إلى `dragon-amf-dev` بالإصدار `cd5b15159b72460082c8f8426b63ee99` (Cloudflare modified: `2026-12-14T15:01:18Z`). استُخدم `keep_assets` للاحتفاظ بمجموعة Static Assets الحالية، وأعيد التصريح بربط `ASSETS` وD1 التطويرية و`APP_ENV=dev`. حُفظ نوع ربط `secret_text` الحالي بالاسم فقط دون قراءة قيمته أو إعادة إرسالها.
- نجح `GET /api/health` وأعاد `ok: true`, `environment: dev`, و`persistence: d1-binding-configured`. الصفحة `/` تعرض واجهة اللعبة. فتح `/api/session` في متصفح دون cookie أعاد `{"ok":false,"error":"unauthorized"}`؛ لم يُستدعَ bootstrap ولم تُنشأ جلسة أو شخصية اختبارية.
- قراءة D1 بعد النشر فقط أكدت: `players=1`, `player_wallets=1`, `player_sessions=0`, `player_dragons=1`, `wallet_ledger=0`, `operation_receipts=0`. أعادت استعلامات الفحص `rows_written=0` و`changed_db=false`؛ لم تُنقل أو تُنسخ أي بيانات من Supabase.
- طلبات `curl` المباشرة من Sandbox حُجبت عند Cloudflare edge برمز 1010، لذلك أُنجز تحقق HTTP عبر أداة الجلب العامة ومتصفح Sandbox. لم يغيّر هذا الحجب إعدادات Worker.

هذا يؤكد تحديث Worker ووصول واجهة dev وفشل الجلسة غير الموثقة بأمان، لكنه لا يثبت أن React متصل بتحميل GameState أو حفظه في D1. تظل الواجهة غير جاهزة للتجربة الحقيقية حتى اكتمال round-trip خادمي آمن، intents الاقتصاد واختبارات التزامن/replay، ثم اختبار Telegram WebView.
