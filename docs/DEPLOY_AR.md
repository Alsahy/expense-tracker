# دليل النشر خطوة بخطوة (Linux Mint) — بيئة واحدة، كله مجاني

> الـ workflows ما اتجرّبتش على حسابات حقيقية قبل كده. أول نشر هو الاختبار الفعلي؛ لو حاجة فشلت، انسخ رسالة الخطأ من تبويب Actions وابعتها.

**الفكرة:** مشروع Supabase واحد (قاعدة البيانات والدخول) + مشروع Cloudflare Pages واحد (الموقع) + repo على GitHub. أي دفعة (push) على `main` بتشغّل الاختبارات وتطبّق التعديلات على القاعدة وتنشر الموقع تلقائيًا.

## المرحلة 1 — الأدوات على الجهاز
```bash
sudo apt update && sudo apt install -y git curl
# Node 22 عن طريق nvm (من غير sudo)
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
# اقفل التيرمنال وافتحه تاني، وبعدين:
nvm install 22 && node -v      # لازم يطلع v22.x
git config --global user.name "اسمك"
git config --global user.email "ايميلك-على-github"
git config --global init.defaultBranch main
```

## المرحلة 2 — GitHub
1. اعمل حساب على github.com وفعّل 2FA (Settings → Password and authentication).
2. اعمل **repo عام** باسم `expense-tracker` (من غير README). عام = أي حد يقدر يشوف الكود. ده آمن لأن الكود مفيهوش أسرار.
3. اعمل **repo تاني خاص (Private)** باسم `expense-backups` — ده اللي هتتحط فيه النسخ الاحتياطية لبياناتك. **لازم يفضل Private.**
4. من مجلد المشروع:
```bash
cd ~/expense-tracker
npm ci && npm run check          # كله لازم يطلع أخضر
git init && git add -A && git commit -m "first commit"
git remote add origin https://github.com/<اسمك>/expense-tracker.git
git push -u origin main
```
(هيطلب منك تسجيل دخول: استخدم **Personal Access Token** كباسورد، من Settings → Developer settings → Fine-grained tokens، صلاحية Contents: read/write على repo التطبيق.) ملحوظة: أول push هيشغّل Deploy وهيفشل لأن الأسرار لسه ماتحطتش — عادي.

## المرحلة 3 — Supabase
1. حساب على supabase.com + فعّل 2FA.
2. New project → اسم `expense` → اختار أقرب منطقة → اكتب **Database Password** قوي واحفظه.
3. من **Project Settings**: سجّل **Project ref** (الجزء قبل `.supabase.co`)، و**Project URL**، و**Publishable key** (`sb_publishable_…`) من API Keys. وسجّل **Secret key** (`sb_secret_…`) — ده سري جدًا.
4. **Authentication → Providers → Email:** خلّي Confirm email شغّال. **Authentication → URL Configuration:** هتحط Site URL بعد المرحلة 4.
5. **Account → Access Tokens → Generate** (سجّله).

## المرحلة 4 — Cloudflare Pages
1. حساب على cloudflare.com + فعّل 2FA.
2. Workers & Pages → Create → Pages → **Upload assets** → اسم المشروع `expense-app` (أو أي اسم) → ارفع أي ملف مؤقت → Deploy. هتاخد عنوان `https://expense-app.pages.dev` (مجاني ومعاه HTTPS).
3. My Profile → API Tokens → Create Token → قالب **Edit Cloudflare Workers** أو صلاحية Account → Cloudflare Pages → Edit. وسجّل **Account ID** (من صفحة Workers & Pages).
4. ارجع Supabase → URL Configuration: Site URL = `https://expense-app.pages.dev` وأضفه في Redirect URLs.

## المرحلة 5 — أسرار GitHub
في repo التطبيق: Settings → Secrets and variables → Actions.

**Secrets:** `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_SERVICE_ROLE_KEY` (الـ secret key), `SUPABASE_URL` (للـ backup), `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`، وأسرار الـ backup: `BACKUP_REPO` (`<اسمك>/expense-backups`) و`BACKUP_REPO_TOKEN` (Fine-grained token على repo النسخ فقط: Contents read/write، بتاريخ انتهاء).

**Variables:** `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (الـ publishable فقط), `SUPABASE_PROJECT_REF`, `CF_PAGES_PROJECT`, `APP_URL`.

الـ secret key **ما يتحطش أبدًا** في Variables ولا بـ `VITE_`؛ النشر بيرفض لو حصل.

## المرحلة 6 — النشر والتجربة
1. Actions → Deploy → **Run workflow** (أو ادفع أي تعديل على main).
2. بعد النجاح افتح `APP_URL` وسجّل حساب وسجّل معاملة.
3. جرّب: Actions → backup → Run workflow، وتأكد إن ملف ظهر في repo النسخ.
4. ثبّت التطبيق على الفون (`docs/USER_GUIDE_AR.md`).

## بعد كده (تشغيل يومي)
- التعديل: غيّر الكود ← `npm run check` ← `git push`، والنشر تلقائي.
- الصيانة والأسرار: `MAINTENANCE_AR.md` و`SECURITY_OPS_AR.md`.
- Sentry اختياري: اضبط `VITE_SENTRY_DSN` متغير، وبدونه المراقبة مقفولة.

## لو حد تاني هيستخدم التطبيق
- التسجيل مفتوح لأي حد معاه الرابط. عزل البيانات بين المستخدمين بيتم بـ RLS ومختبر. لو عايزه لك وحدك: بعد ما تسجّل حسابك، Supabase → Authentication → Sign In / Providers → **عطّل "Allow new users to sign up"**.
- النسخ الاحتياطية لكل المستخدمين بتروح لـ repo الخاص بتاعك: يعني **إنت** أمين على بياناتهم. اللي هيستخدمه حد غيرك لازم يعرف ده، أو يعمل نسخته الخاصة (self-host).
- حدود الخطة المجانية (500MB، إيقاف المشروع بعد 7 أيام من غير نشاط) بتتقسم على كل المستخدمين.

## سياسة الـ migrations
تتطبق قبل النشر، ولازم تكون متوافقة مع النسخة القديمة (أضف أولًا، احذف بعد النشر). لا تعدّل migration اتطبقت؛ اكتب جديدة.
