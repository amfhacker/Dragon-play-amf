# Cloudflare — المرحلة 1: الهيكل التجريبي

هذه المرحلة تضيف مدخل Cloudflare Workers مع Workers Static Assets، وتبقي تشغيل Vercel/Supabase الحالي دون تغيير. لا تحتوي المرحلة على API للعبة أو اتصال بقاعدة بيانات أو أسرار.

## تشغيل محلي

```bash
npm ci
npm run cf:dev
```

يبني الأمر واجهة Vite ثم يشغّل Wrangler محليًا على بيئة `dev` (عادةً `http://localhost:8787`). افحص:

```bash
curl -i http://localhost:8787/api/health
curl -i http://localhost:8787/admin/players
```

يعيد `/api/health` حالة `stage: skeleton` و`persistence: not-configured`. يعيد المسار غير المبني تحت `/api/*` JSON 404، أما مسارات الواجهة المباشرة فتُخدم من أصول Vite مع fallback للـSPA.

## الفحوصات

```bash
npm run test:cloudflare
npm test
npm run build
npm run cf:dry-run
```

`cf:dry-run` يفحص حزمة Worker وإعداد الأصول دون نشرها. أضيف Workflow CI لاختبارات وبناء وفحص dry-run فقط؛ لا يملك خطوة نشر أو أسرار Cloudflare.

## حدود العزل

- `dragon-amf-local` هو الإعداد الافتراضي المحلي. `dragon-amf-dev` هو اسم البيئة التجريبية في Wrangler.
- شُغّل Wrangler محليًا وأُجري dry-run فقط؛ لم يُنشأ Worker بعيد ولم يحدث أي نشر إلى Cloudflare.
- لم تُضف بيئات staging أو production أو أي bindings لقواعد بيانات أو أسرار.
- لا تُستخدم نسخة Supabase الحالية ولا تُقرأ منها بيانات عبر Worker.
- لا تُعدّل إعدادات Vercel أو Telegram أو DNS.
- هذا الهيكل ليس إصدارًا صالحًا للعب؛ لا تزال عمليات اللعبة تُخدم من المسار الحالي ولا ينبغي تحويل مستخدمين إليه.

تتبع المرحلة الثانية بوابة الموافقة المحددة في خطة النقل النهائية المحفوظة ضمن ملفات المشروع.
