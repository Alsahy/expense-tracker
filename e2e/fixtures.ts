import { test as base, expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

export const API = 'http://127.0.0.1:54399';
export interface Creds { email: string; password: string }

/** superuser SQL against the e2e database (assertions + data setup that the UI has no screen for) */
export async function sql<T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> {
  const r = await fetch(`${API}/__e2e/sql`, { method: 'POST', body: JSON.stringify({ sql: query, params }) });
  const j = await r.json() as { rows?: T[]; error?: string };
  if (j.error) throw new Error(j.error);
  return j.rows ?? [];
}

export const test = base.extend<{ creds: Creds; consoleErrors: string[] }>({
  // a user nobody else shares: tests never depend on each other's data
  creds: async ({}, use) => { await use({ email: `u${randomUUID().slice(0, 8)}@e2e.test`, password: 'Passw0rd!x' }); },
  consoleErrors: async ({ page }, use) => {
    const errs: string[] = [];
    page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/WebSocket|ERR_FAILED|ERR_CONNECTION|Failed to load resource|realtime/i.test(m.text())) errs.push(`console: ${m.text()}`); });
    await use(errs);
  },
  page: async ({ page }, use) => {
    // the only third parties: FX provider (mocked: deterministic) and Google Fonts (aborted: the sandbox is offline and fonts are cosmetic)
    await page.route('https://open.er-api.com/**', (r) => r.fulfill({ json: { result: 'success', base_code: 'EGP', time_last_update_utc: 'Mon, 30 Nov 2026 00:00:01 +0000', rates: { EGP: 1, USD: 0.02, SAR: 0.075 } } }));
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
    await use(page);
  },
});
export { expect };

export async function signUp(page: Page, c: Creds) {
  await page.goto('/');
  await page.getByRole('tab', { name: 'حساب جديد' }).click();
  await page.getByLabel('الإيميل').fill(c.email);
  await page.getByLabel('كلمة السر').fill(c.password);
  await page.getByRole('button', { name: 'إنشاء الحساب' }).click();
  await expect(page.getByRole('navigation', { name: 'التنقل' })).toBeVisible({ timeout: 30_000 });
}
export async function signIn(page: Page, c: Creds) {
  await page.goto('/');
  await page.getByRole('tab', { name: 'كلمة سر' }).click();
  await page.getByLabel('الإيميل').fill(c.email);
  await page.getByLabel('كلمة السر').fill(c.password);
  await page.getByRole('button', { name: 'دخول' }).click();
}

export type Kind = 'مصروف' | 'دخل' | 'تحويل';
/** adds a transaction through the real add sheet (keypad, kind switch, source picker) */
export async function addTx(page: Page, o: { kind?: Kind; amount: string; from?: string; to?: string; category?: RegExp | string; note?: string; fee?: string; day?: 'النهارده' | 'امبارح' | 'أول امبارح' }) {
  await page.getByTitle(/^إضافة معاملة/).click();
  const d = page.getByRole('dialog');
  const kind = o.kind ?? 'مصروف';
  if (kind !== 'مصروف') await d.getByRole('radio', { name: kind }).click();
  for (const ch of o.amount) await d.getByRole('button', { name: ch === '.' ? 'فاصلة عشرية' : ch, exact: true }).click();
  if (o.category) await d.getByRole('radiogroup', { name: 'الفئة' }).getByRole('radio', { name: o.category }).click();
  if (o.from) await d.getByRole('radiogroup', { name: 'المصدر', exact: true }).getByRole('radio', { name: new RegExp(o.from) }).click();
  if (o.to) await d.getByRole('radiogroup', { name: 'المصدر المستلم' }).getByRole('radio', { name: new RegExp(o.to) }).click();
  if (o.fee) await d.getByRole('textbox', { name: 'عمولة التحويل' }).fill(o.fee);
  if (o.day && o.day !== 'النهارده') await d.getByRole('button', { name: o.day }).click();
  if (o.note) await d.getByRole('textbox', { name: /ملاحظة/ }).fill(o.note);
  await d.getByRole('button', { name: kind === 'تحويل' ? 'حفظ التحويل' : kind === 'دخل' ? 'حفظ الدخل' : 'حفظ المصروف' }).click();
  await expect(d).toBeHidden();
  // the write is optimistic: wait until the server confirmed it (a row still saving cannot be edited or deleted, by design)
  await expect(page.getByText('جاري الحفظ…')).toHaveCount(0);
}
/** balance of an account straight from the database (what the UI must agree with) */
export async function dbBalance(email: string, account: string): Promise<number> {
  const rows = await sql<{ v: string }>(
    `select (select balance_minor from (select set_config('request.jwt.claim.sub', u.id::text, false)) s, public.account_balances(null, true) b where b.name=$2)::text v from auth.users u where u.email=$1`, [email, account]);
  return Number(rows[0]?.v);
}

export const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** text of the balance card of one account ("كاش -125.00 ج.م") */
export const card = (page: Page, name: string) => page.getByTestId('balance-card').filter({ hasText: name });
/** adds a USD account + a rate through SQL (there is no screen for a user-chosen opening setup in these tests) */
export async function addUsdAccount(email: string, name = 'دولار', opening = 0, rate = '50') {
  await sql(`insert into accounts (user_id,name,type,currency_code,opening_balance_minor) select id,$2,'cash','USD',$3 from auth.users where email=$1`, [email, name, opening]);
  await sql(`insert into exchange_rates (user_id,from_currency,to_currency,rate,effective_date) select id,'USD','EGP',$2,'2026-01-01' from auth.users where email=$1`, [email, rate]);
}

export async function signOut(page: Page) {
  await page.getByRole('button', { name: 'القائمة' }).click();
  await page.getByRole('menuitem', { name: /خروج|تسجيل الخروج/ }).click();
  await expect(page.getByRole('tab', { name: 'كلمة سر' })).toBeVisible();
}
/** data created behind the app's back (SQL) is only seen after a fresh sign-in: the app keeps a persisted cache, like it does for offline use */
export async function refreshSession(page: Page, c: Creds) { await signOut(page); await signIn(page, c); await expect(page.getByRole('navigation', { name: 'التنقل' })).toBeVisible(); }
