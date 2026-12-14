

### نشر حارس الاستعادة إلى Cloudflare dev

نُشر Worker content-only بتاريخ `2026-12-14T16:17:36Z`، Deployment ID `c04ba84a3f7e4093bfe9c0e78e34d9eb`. استُخدم endpoint `Replace Worker Script Content` دون إرسال metadata إعدادات أو assets. قبل النشر وبعده، أظهرت قراءة إعدادات Worker بقاء bindings `APP_ENV`, `ASSETS`, `DB` إلى `dragon-amf-dev` واسم secret binding كما هي؛ لم تُقرأ قيمة السر.

بعد النشر أعاد `/api/health` و`/` الحالة 200، وأعاد `/api/session` و`/api/player/core-state` بلا cookie الحالة 401. قراءة D1 كانت read-only وأعادت: لاعب 1، محفظة 1، جلسات 0، تنانين 1، ledger 0، إيصالات 0، أقسام 0؛ كل الاستعلامات أظهرت `rows_written=0` و`changed_db=false`. لم يحدث bootstrap أو طلب authenticated أو أي تغيير بيانات.
