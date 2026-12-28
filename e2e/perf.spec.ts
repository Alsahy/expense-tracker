import { test, expect, signUp, refreshSession, sql } from './fixtures';

// 10,000 transactions for the signed-in user (spread over ~2 years, 3 accounts, all categories). Budget: every screen content < 1000 ms.
const N = 10_000, BUDGET = 1000;

test.describe(`الأداء مع ${N.toLocaleString('en')} معاملة`, () => {
  test('كل شاشة بتفتح وتعرض محتواها في أقل من ثانية', async ({ page, creds }, info) => {
    test.setTimeout(180_000);
    await signUp(page, creds);
    // a mid-range phone is ~4x slower than this machine: throttle the CPU on the phone project so the budget means something
    if (info.project.name === 'phone') await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await sql(`
      with u as (select id from auth.users where email=$1),
           a as (select array_agg(id order by created_at) ids from accounts where user_id=(select id from u)),
           c as (select array_agg(id) ids from categories where user_id=(select id from u) and kind='expense' and deleted_at is null)
      insert into transactions (user_id,kind,account_id,amount_minor,category_id,occurred_on,client_id,note)
      select (select id from u), case when g % 10 = 0 then 'income' else 'expense' end, (a.ids)[1 + g % 3], 100 + (g * 37) % 90000,
             case when g % 10 = 0 then null else (c.ids)[1 + g % cardinality(c.ids)] end, current_date - (g % 730), gen_random_uuid(), 'عملية ' || g
      from generate_series(1, ${N}) g, a, c`, [creds.email]);
    await refreshSession(page, creds);

    const t: Record<string, number> = {};
    // best of 2 (a CPU-throttled browser has GC / JIT hiccups; a screen that is *consistently* slow still fails). The second round is a warm one.
    const measure = async (name: string, action: () => Promise<void>, ready: () => Promise<unknown>, reset?: () => Promise<void>) => {
      const runs: number[] = [];
      for (let i = 0; i < (reset ? 2 : 1); i++) {
        if (i > 0) await reset!();
        const t0 = Date.now(); await action(); await ready(); runs.push(Date.now() - t0);
      }
      t[name] = Math.min(...runs);
    };
    const home = async () => { await page.getByRole('button', { name: 'اليوم' }).click(); await expect(page.getByTestId('total-base')).toBeVisible(); };
    await measure('الرئيسية (بعد reload)', () => page.reload(), () => expect(page.getByTestId('total-base')).toBeVisible());
    await measure('السجل (شهر كامل)', () => page.getByRole('button', { name: 'السجل' }).click(), () => expect(page.getByRole('region', { name: 'نتائج' })).toBeVisible().then(() => expect(page.getByText('جاري تحميل السجل')).toHaveCount(0)), home);
    await measure('السجل: عرض الشهر كله', async () => { const b = page.getByRole('button', { name: 'عرض الشهر كله' }); if (await b.count()) await b.click(); }, () => expect(page.getByTestId('tx-row').first()).toBeVisible());
    await measure('السجل: بحث في كل التاريخ', () => page.getByRole('searchbox', { name: 'بحث في الملاحظات' }).fill('عملية 99'), () => expect(page.getByTestId('tx-row').first()).toBeVisible());
    await measure('المصادر', () => page.getByRole('button', { name: 'المصادر' }).click(), () => expect(page.getByText('كاش').first()).toBeVisible(), home);
    await measure('التحليلات (الشهر)', () => page.getByRole('button', { name: 'التحليلات' }).click(), () => expect(page.getByRole('region', { name: 'ملخص الفترة' })).toBeVisible().then(() => expect(page.getByText(/جاري/)).toHaveCount(0)), home);
    await measure('التحليلات (آخر 3 شهور)', () => page.getByRole('radio', { name: 'آخر 3 شهور' }).click(), () => expect(page.getByRole('region', { name: 'ملخص الفترة' })).toContainText('ج.م'));
    await measure('فتح شاشة الإضافة', () => page.getByTitle(/^إضافة معاملة/).click(), () => expect(page.getByRole('dialog')).toBeVisible());
    console.table(t);
    await info.attach('screen-timings.json', { body: JSON.stringify(t, null, 2), contentType: 'application/json' });
    for (const [name, ms] of Object.entries(t)) expect(ms, `${name} took ${ms}ms`).toBeLessThan(BUDGET);
  });
});
