# منظومة المصاريف — Expense Tracker (Arabic, RTL, offline-first PWA)

A free, open-source personal expense tracker: record every income and expense (even the small ones), multiple accounts and currencies,
analytics, offline use with sync, daily automatic backups. Arabic UI (Egyptian dialect), installable on phone and desktop.
Stack: React + Vite PWA · Supabase (Postgres + Auth + RLS) · Cloudflare Pages · GitHub Actions. Runs entirely on free tiers.

- **Self-host it:** `docs/DEPLOY_AR.md` (step by step, Arabic) · **User guide:** `docs/USER_GUIDE_AR.md` · **Security:** `SECURITY.md`
- Each user only ever sees their own data (Row Level Security, tested with a catalog-wide attack matrix).
- License: MIT. Issues and pull requests are welcome.

> The sections below are the build log, phase by phase.

---

# منظومة المصاريف — Phase 4: Auth + Data Access Layer

```
packages/shared   money (decimal.js), Zod schemas, unified Arabic errors  (no I/O, no UI)
apps/web/src/api  env guard, Supabase client, auth service, repositories   (no UI logic)
supabase/         migrations + 263 SQL checks (Phase 3)
scripts/          secret scanner
```

## Commands
`npm test` · `npm run test:db` · `npm run typecheck` · `npm run check:secrets` · `npm run check` (all)

## Config
Copy `.env.example` to `.env.local`. Only the project URL and the **anon/publishable** key go to the browser.
The service-role key lives ONLY in GitHub Actions secrets. `readEnv()` and the client factory refuse a service key,
and `npm run check:secrets` scans `src` + `dist` (run it after every build, and in CI).

## Auth
Password, or an e-mail 6-digit code (preferred on a phone: no link-opens-in-another-browser problem).
PKCE flow, `persistSession` + `autoRefreshToken`. How long the phone stays signed in is set in the Supabase dashboard
(Auth → Sessions: time-box / inactivity timeout / refresh-token reuse interval) - not in code.
The session is kept in `localStorage`: any XSS could read it, so ship a strict Content-Security-Policy.
Sign-out is refused while unsynced changes exist (`sign_out_blocked`).

## Money rules (mirrors the SQL)
Amounts are integer minor units; `minor_unit_digits` per currency; rates are strings (numeric(20,10)); one half-up rounding.
Split totals: same currency = exact; mixed currencies = compared in base currency, tolerance = 1 minor unit per part.
`createSplit` is ONE RPC call = one DB transaction: all parts or none.

## Exchange rates from the web
`open.er-api.com` (free). **Attribution is required** by the provider ("Rates By Exchange Rate API").
Cache 12h, 20-min cool-down after HTTP 429, fallback: cache -> last stored rates. A manual rate of the same day is never overwritten.
Currencies the API does not return are reported as `missing`, never guessed.

## Known limits
- Integration tests run on PGlite (real migrations), not on a real Supabase project.
- The provider's CORS support and EGP/SAR/KWD coverage are not verified from a browser yet.
- zod is v3 (advisory GHSA-mrhx-c7xc-m3w5 on huge arrays): guarded in `createSplit`; migrate to v4 before exposing any public endpoint.
- Debts / savings-circle tables are not built yet.

---
# Phase 5 — الواجهة (React)

```
npm run dev            # then open http://localhost:5173  (needs .env.local)
npm run dev            # + http://localhost:5173/?demo=1  => demo mode with in-memory data (dev only)
npm run build          # dist/ ; then npm run check:secrets
```
- Screens: اليوم (Home) · إضافة (bottom sheet) · تعديل/حذف مع تراجع · السجل (تقويم + فلاتر + بحث).
- Optimistic UI: TanStack Query `onMutate` updates the lists + balances at once, rolls back on error, retries with the SAME client id (idempotent).
- Keyboard (laptop): `N` new transaction · digits/`.`/Backspace type the amount · Enter saves · Esc closes.
- Last source and category per kind are remembered in localStorage (`last-used.v1`).
- Not built yet (next phases): offline outbox / sync, screen to manage accounts/categories/exchange rates, reports/charts, PWA manifest + service worker.

## Phase 6 — Accounts management (إدارة المصادر)

New tab **المصادر**: all active sources with their own-currency balances, grand total in the base currency, per-currency breakdown
(e.g. `9,640.50 ج.م + 200.00 ر.س + 113.00 $`), donut of the total, drag & drop reorder (`@dnd-kit`, touch + keyboard, plus up/down buttons),
add/edit source, custom source types, archive vs permanent delete, reconcile ("تسوية رصيد") and transfer shortcuts, and the
**العملات والأسعار** sheet (base currency, enabled currencies, manual rates with last-update date, automatic update).

Database (`supabase/migrations/20261128100000_accounts_management.sql`):
- `account_types` + `accounts.type_id` (a custom type is stored as `type = 'other'` + `type_id`)
- `user_currencies` + `set_currency_enabled()`; 13 more currencies in the catalogue
- `reorder_accounts(uuid[])` — one atomic call
- **behaviour change:** the base currency is now locked after the user's first transaction (`base_currency_locked`);
  the old test that switched base after transactions was replaced by one asserting the lock.

Rules worth knowing:
- An account's currency can change only while it has **no** transaction (even a deleted one counts) — enforced by the DB.
- Permanent delete only when there are no transactions; otherwise archive (history kept).
- Expense/transfer larger than the balance = warning in the form, never a block (balance may go negative).
- "Enabled currencies" is a UI preference (what the pickers offer), not a database constraint.
- Automatic rates: `open.er-api.com` (attribution "Rates By Exchange Rate API" is shown); the button forces a refresh,
  still honouring the cooldown after HTTP 429 and falling back to stored rates.

Tests added: `accountsLogic.test.ts`, `AccountsScreen.test.tsx` (42 UI cases incl. the edge cases above),
`accountsManagement.integration.test.ts` (repositories against the real SQL; the PGlite adapter now supports the
table calls the repositories use), `supabase/tests/06_accounts_management.sql`.

## Phase 7 — Analytics (التحليلات)

- **Tab "التحليلات"**: period filter (today / week (Saturday-based) / month / last 3 months / custom), source filter (all / one / several), report currency (base, or one currency in its own units).
- **Everything is computed in the database** (migration `20261129100000_analytics.sql`): `report_summary`, `report_by_category`, `report_trend`, `report_monthly`, `report_by_account`, `report_top_entries`, `report_runway`, `report_fx_effect`, `budget_status`, `set_category_budget`. The browser only formats and draws (Recharts).
- Aggregates use the stored `amount_base_minor` (rate of the entry's day). A split payment counts **once** in categories and per-part on its own source in the sources table. Future-dated, deleted and `exclude_from_totals` rows are left out.
- Runway = total balance of all currencies at the latest rates ÷ average daily expense over the chosen window (7/30/90 days); shows the rates date. FX gain/loss compares current value with the entry-day base value (opening balances excluded).
- Monthly budgets per expense category (base currency, all sources) with progress bar + text status + alert banner (default alert at 80%).
- CSV export (UTF-8 with BOM) of exactly what is on screen.
- Tests: `supabase/tests/07_analytics.sql` (96 checks on hand-computed data), `analytics.integration.test.ts` (repo on real SQL), `AnalyticsScreen.test.tsx` (24 UI tests), `analyticsLogic.test.ts`.

## Phase 8 — Realtime sync, offline queue, PWA

### What it does
- **Realtime** (`src/sync/realtime.ts`, `SyncProvider.tsx`): Supabase Realtime streams changes of `transactions / accounts / categories / category_budgets / exchange_rates / user_settings` (RLS-filtered, per user). Any event re-fetches the matching queries (debounced 250 ms, so a split = one refresh): lists, balances and analytics update with no refresh. When the socket reconnects everything is re-fetched (events in between were missed).
- **Offline queue** (`queueStore.ts`, `engine.ts`): a new transaction (income / expense / transfer / split) is written to **IndexedDB first** (write-ahead), with its unique `client_id`, then sent. No connection → it stays queued, shows at once in the list / today total / balances (overlay), and is sent automatically when the connection returns (browser `online` event, realtime reconnect, backoff 2 s → 60 s, or the "ابعت دلوقتي" button). **No duplicates**: the server has a unique `(user_id, client_id)` and returns the existing row on replay, so even "sent, but the app died before removing it locally" is harmless.
- **Failures**: a network / expired-login error keeps the op waiting. A real refusal (e.g. the account was archived meanwhile) marks only that op `failed` with the Arabic reason; the rest continue. You can retry or discard it from the status sheet.
- **Status badge** (header): `متصل` / `غير متصل · N معلّقة` / `جاري المزامنة (N)` / `N معلّقة` / `N فشلت`. Tap it for details (queue list, realtime state, last sync).
- **PWA** (`vite.config.ts`, Workbox via vite-plugin-pwa): app shell precached (opens with no network), manifest (RTL, standalone, icons any + maskable), Android splash from manifest colour + icon, iOS splash images, update prompt ("فيه نسخة أحدث → تحديث"). The service worker deliberately does **not** cache the Supabase API (authenticated, per-user). "Last data" is the query cache saved per user in IndexedDB (7 days, wiped on sign-out, dropped on a new build).
- **Conflicts**: the server stamps `updated_at` and bumps `version` on every write; an edit carries the version it was based on. If it is stale the write is still applied (**last write wins**) and the user gets a warning toast. While an edit form is open, if the other device changes the same row a banner says so.
- Signing out is refused while operations are waiting.

### Known limits (by design, for now)
- **Edit / delete need a connection** (they are conflict-checked on the server). A row that is still waiting to sync can't be edited until it is saved.
- Reports (analytics) are computed on the server, so offline they show the **last cached** numbers; a note says how many operations are waiting. Lists and balances do include the waiting operations.
- LWW is by server `updated_at` / `version` (not the phone's clock, which can be wrong).
- iOS: web push / background sync are not available; the queue is sent when the app is open (and online).
- Installing on a phone needs **HTTPS** (or localhost).

### Manual test (phone + laptop)
See `docs/MANUAL_TEST_SYNC.md`.


## Phase 9 — Backup / Restore

**ملخّص:** نسخة يومية (GitHub Actions) → مستودع GitHub خاص (آخر 30 يومية + شهرية دائمة) + Google Drive (ملف JSON + Google Sheet: Tab لكل جدول). كل نسخة لها checksum وتتسجّل في `backups_meta`. الاسترجاع بيعدّي على: staging ← Dry-run ← نسخة أمان تلقائية ← تنفيذ، وفي Undo.

| الجزء | المكان |
|---|---|
| محرك الاسترجاع (SQL: `bk_export / bk_stage_* / bk_preview / bk_take_safety / bk_apply`) | `supabase/migrations/20261201100000_backup_restore.sql` (+ اختبار `supabase/tests/09_backup_restore.sql`) |
| الـ job (dump → verify → repo → Google → backups_meta) | `scripts/backup/run.ts` ، `.github/workflows/backup.yml` |
| أداة الاسترجاع (CLI) | `npm run backup:cli -- list \| restore \| undo \| export` |
| اختبارات Node (صيغة/checksum/retention/Google mock/سيناريو كامل) | `scripts/backup/*.test.ts` |
| **Runbook الاسترجاع بالعربي** | `docs/RUNBOOK_RESTORE_AR.md` |

### إعداد الـ Secrets (GitHub → Settings → Secrets and variables → Actions)
| Secret | الاستخدام |
|---|---|
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | قراءة كل الجداول (الـ service key **ماينفعش** يبقى في الـ repo ولا الـ frontend؛ `npm run check:secrets` بيفحص) |
| `BACKUP_REPO` (`user/expense-backups`) / `BACKUP_REPO_TOKEN` | مستودع **خاص** + fine-grained token بصلاحية Contents: read/write على المستودع ده بس |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REFRESH_TOKEN` / `GOOGLE_DRIVE_FOLDER_ID` | رفع لـ Drive (اختياري: لو كلهم فاضيين بيتخطّى). لازم OAuth لحسابك الشخصي (Service account مالوش مساحة تخزين Drive) بنطاق `drive.file` |
| `SMTP_SERVER` / `SMTP_PORT` / `SMTP_USERNAME` / `SMTP_PASSWORD` / `ALERT_EMAIL` | إيميل التنبيه عند الفشل (اختياري؛ GitHub بيبعت إيميل فشل الـ workflows تلقائيًا برضه) |

### "Backup الآن"
الزر في التطبيق بينزّل نسخة فورية على جهازك **ويسجّل طلب** (`backups_meta.status='requested'`)؛ الـ workflow بيفحص الطلبات كل ساعة وبيرفع نسخة للمستودع وGoogle.


## Phase 10 — Testing
Full plan: [`docs/TEST_PLAN_AR.md`](docs/TEST_PLAN_AR.md) · findings & fixes: [`docs/TEST_REPORT_AR.md`](docs/TEST_REPORT_AR.md) · real-phone checklist: [`docs/MANUAL_TEST_PHONE_AR.md`](docs/MANUAL_TEST_PHONE_AR.md).

```bash
npm run check      # typecheck + Vitest (money, ledger model, RLS matrix, 10k perf, security) + SQL suites + secret scan
npm run e2e        # builds the app for e2e, starts the Supabase-compatible test server, runs Playwright (phone + laptop)
npm run test:live  # repositories against a real local Supabase (CI job `supabase-live`; needs SUPABASE_LOCAL_URL / _ANON_KEY)
```
CI (`.github/workflows/ci.yml`) runs four parallel jobs on every push and pull request.

## Phase 11 — النشر والصيانة

- **النشر:** `deploy.yml` — الدفع على `main` ينشر تلقائيًا (بيئة واحدة). التفاصيل: `docs/DEPLOY_AR.md`.
- **الصيانة:** `maintenance.yml` (فحص صحة أسبوعي + Issue شهري)، `dependabot.yml`، `docs/MAINTENANCE_AR.md`.
- **الأمان:** `docs/SECURITY_OPS_AR.md` (2FA وجدول تدوير المفاتيح). CSP وheaders حقيقية عبر `_headers`.
- **المراقبة:** Sentry اختياري (مقفول بدون `VITE_SENTRY_DSN`)، بدون بيانات مستخدم أو مبالغ. `ErrorBoundary` بدل الشاشة البيضاء.
- **المستخدم/المستقبل:** `docs/USER_GUIDE_AR.md`، `docs/ROADMAP_AR.md`.
- **غير مجرَّب حيًا:** الـ workflows ما اتشغلتش على حسابات حقيقية؛ ابدأ بـ dev.
