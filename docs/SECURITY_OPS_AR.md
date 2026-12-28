# الأمان التشغيلي: 2FA وتدوير المفاتيح

> الخطوات دي **يدوية** (لازم تتعمل منك في إعدادات الحسابات) — الكود مايقدرش يفعّلها.

## 1) تفعيل 2FA (مرة واحدة، النهارده)
استخدم تطبيق مصادقة (Aegis / Authy / Google Authenticator) أو مفتاح أمان، **مش SMS**. احفظ الـ recovery codes في مكان آمن خارج الفون.

- **GitHub:** Settings → Password and authentication → Two-factor authentication. وفّر passkey لو أمكن.
- **Supabase:** Account → Security → Enable MFA (TOTP).
- **Cloudflare:** My Profile → Authentication → Two-Factor.
- **Sentry:** User settings → Security → 2FA.
- **الإيميل المرتبط بكل ده:** فعّل 2FA عليه كمان — هو مفتاح استرجاع كل الحسابات.
- في GitHub: فعّل **Secret scanning + Push protection** على الـ repo.

## 2) جدول التدوير

| السر | أين | كل كام | بعد التدوير حدّث |
|---|---|---|---|
| Publishable/anon key | Supabase → API Keys | سنويًا أو عند الشك | Variable `VITE_SUPABASE_ANON_KEY` ثم أعد النشر |
| Service/secret key | Supabase → API Keys | كل 6 شهور | Secret `SUPABASE_SERVICE_ROLE_KEY` (dev وprod) + أسرار الـ backup |
| DB password | Supabase → Database | كل 6 شهور | Secret `SUPABASE_DB_PASSWORD` |
| `SUPABASE_ACCESS_TOKEN` | Supabase → Access Tokens | كل 6 شهور | Secret في الـ Environments |
| `BACKUP_REPO_TOKEN` | GitHub → Fine-grained PAT | قبل تاريخ انتهائه (حط له انتهاء ≤ 90 يوم) | Secret الـ backup |
| Google refresh token | Google | عند الشك | Secret الـ backup |
| Cloudflare API token | Cloudflare | كل 6 شهور | Secret `CLOUDFLARE_API_TOKEN` |
| Sentry auth token | Sentry | كل 6 شهور | Secret `SENTRY_AUTH_TOKEN` |

حط تذكير في تقويمك لكل صف. أي token تعمله: **أقل صلاحيات ممكنة + تاريخ انتهاء**.

## 3) خطوات تدوير مفتاح (الترتيب مهم)
1. أنشئ المفتاح الجديد (لا تحذف القديم).
2. حدّث المكان الجديد (Secret/Variable) في GitHub.
3. شغّل workflow مناسب (Deploy أو Backup يدويًا) وتأكد إنه نجح.
4. ألغِ/احذف المفتاح القديم.
5. لو الحدث "تسريب" وليس تدوير روتيني: اعكس الترتيب — **ألغِ القديم فورًا**، ثم أنشئ الجديد، ثم راجع Supabase Logs و Audit بحثًا عن نشاط غريب.

## 4) لو حصل تسريب
ألغِ المفتاح فورًا ← دوّر باقي الأسرار في نفس البيئة ← راجع الـ logs ← لو كان service key فغيّر باسورد الـ DB واعتبر البيانات مكشوفة وراجعها. الـ anon key عام بطبيعته وأمانه من RLS، لكن دوّره برضه لو اتسرّب مع شك في إعدادات RLS.
