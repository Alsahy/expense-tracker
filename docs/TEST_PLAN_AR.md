# خطة الاختبار الشاملة — منظومة المصاريف

## الفلسفة
- **الفلوس أخطر حاجة**: أي رقم بيتحسب لازم يتقارن بحاسبة تانية مستقلة (مش بنفس الكود).
- **الـ SQL هو المصدر الوحيد للحقيقة** (الأرصدة، التحويل، RLS)، فكل اختبار بيشتغل على **الـ migrations الحقيقية** مش على نسخة مقلّدة.
- **اختبار بيفشل لما نكسر الحاجة**: مصفوفة الـ RLS اتجرّبت بكسر سياسة عمدًا وتأكدنا إنها بتفشل.
- كل bug بيتلاقى بيتحوّل لاختبار regression.

## الخريطة: المطلوب ← الاختبار ← التشغيل

| المطلوب | الملفات | بيشتغل فين |
|---|---|---|
| منطق الأموال (تقريب، تقسيم، جمع) | `packages/shared/src/money/*.test.ts`, `money.property.test.ts` (عشوائي بـ seed ثابت + مقارنة بحاسبة BigInt مستقلة) | `npm test` |
| عملات 0/2/3 خانات، تحويل بين عملتين، تقريب بدون فقد دقة | `money.property.test.ts`, `ledger.model.integration.test.ts`, `supabase/tests/02_*` | `npm test`, `npm run test:db` |
| حساب الأرصدة، التحويلات (بعمولة وبين عملتين)، التقسيم | `ledger.model.integration.test.ts`: **300 عملية عشوائية** (دخل/مصروف/تحويل/تقسيم/تعديل/حذف/استرجاع) والأرصدة بتتقارن بنموذج مستقل بعد كل خطوة | `npm test` |
| تغيير سعر الصرف لا يغيّر التقارير القديمة / غياب سعر / تغيير عملة الأساس | نفس الملف + `supabase/tests/02_*` | `npm test` |
| SQL `convert_minor` = TypeScript `convertMinor` | نفس الملف (3000 مدخل عشوائي) | `npm test` |
| الـ validation | `packages/shared/src/schemas/*.test.ts`, `e2e/transactions.spec.ts` (مبلغ صفر) | `npm test`, E2E |
| Integration للـ repositories | `integration.test.ts` + `ledger.model...` (PGlite = Postgres حقيقي بالـ migrations) و`live.integration.test.ts` (**Supabase محلي حقيقي**) | `npm test` / `npm run test:live` في CI |
| E2E فون + لاب | `e2e/*.spec.ts` (40 اختبار = 20 سيناريو × viewport) على نسخة الـ production + سيرفر متوافق مع Supabase فوق الـ migrations | `npm run e2e` |
| RLS | `rls.matrix.integration.test.ts` (مصفوفة بتتولّد من الـ catalog: كل جدول وكل دالة)، `supabase/tests/05_*`, `e2e/security.spec.ts` (من المتصفح عبر HTTP) | `npm test`, E2E |
| الأداء 10,000 معاملة | `perf.integration.test.ts` (كل query < 1s) و`e2e/perf.spec.ts` (كل شاشة < 1s، والفون بـ CPU أبطأ 4×) | `npm test`, E2E |
| الأمان | `security.test.tsx` (XSS، CSV injection، APIs خطرة، CSP)، `scripts/bundle.test.ts` (الـ bundle)، `e2e/security.spec.ts` (XSS وCSP في متصفح حقيقي) | `npm test` + بعد الـ build |
| فون حقيقي (تثبيت PWA، Offline، إشعارات) | `docs/MANUAL_TEST_PHONE_AR.md` | يدوي |
| CI على كل Push | `.github/workflows/ci.yml` (4 jobs متوازية) | GitHub Actions |

## أوامر
```bash
npm run check          # typecheck + Vitest + SQL + secrets
npm run e2e            # build للـ e2e + Playwright (فون + لاب)
npm run check:all      # الاتنين
SUPABASE_LOCAL_URL=... SUPABASE_LOCAL_ANON_KEY=... npm run test:live   # بعد supabase start
```

## حدود الاختبارات (بصراحة)
- مفيش Docker daemon في بيئة التطوير اللي اتكتبت فيها، فـ `supabase start` **ماتشغّلش هنا**. اختبار `live.integration.test.ts` اتجرّب على سيرفر E2E المتوافق (نفس الـ API) عشان نتأكد إن منطقه سليم، لكنه هيشتغل على Supabase الحقيقي أول مرة في الـ CI (job `supabase-live`).
- الـ E2E بيشتغل على Postgres حقيقي (PGlite) لكن بسيرفر HTTP بسيط مكتوب عندنا بدل GoTrue/PostgREST الأصليين: بيغطي الاستخدام الفعلي للتطبيق فقط. الـ Realtime (WebSocket) مش مغطى في E2E.
- أرقام الأداء على جهاز التطوير وقاعدة بيانات محلية (من غير latency شبكة). الفون بيتحاكى بـ CPU أبطأ 4×، مش جهاز حقيقي.
- Chromium بس. مفيش Safari/iOS و Firefox.
- الإشعارات وتثبيت PWA والـ Service Worker الحقيقي (الـ E2E بيحجب الـ SW) = يدوي.
