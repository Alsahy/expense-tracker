import { test, expect, signUp, addTx, card, dbBalance, sql } from './fixtures';

test.describe('بدون إنترنت', () => {
  test('معاملة بتتسجّل أوفلاين وبتظهر في الرصيد، وبتتبعت لوحدها لما النت يرجع (مرة واحدة بس)', async ({ page, context, creds }) => {
    await signUp(page, creds);
    await addTx(page, { kind: 'دخل', amount: '1000', from: 'كاش' });
    await context.setOffline(true);
    await addTx(page, { amount: '120', from: 'كاش', note: 'أوفلاين' }).catch(() => undefined);    // (addTx's "saved" wait is skipped offline: the row stays "saving")
    await expect(page.getByTestId('tx-row').filter({ hasText: 'جاري الحفظ' })).toHaveCount(1);
    await expect(card(page, 'كاش')).toContainText('880.00');                                        // the balance already reflects it
    const q = `select count(*)::int n from transactions t join auth.users u on u.id=t.user_id where u.email=$1 and t.note='أوفلاين'`;
    expect((await sql<{ n: number }>(q, [creds.email]))[0]!.n).toBe(0);                             // the server has not seen it
    await context.setOffline(false);
    await expect(page.getByText('جاري الحفظ…')).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(async () => (await sql<{ n: number }>(q, [creds.email]))[0]!.n, { timeout: 15_000 }).toBe(1);
    expect(await dbBalance(creds.email, 'كاش')).toBe(88000);
    await page.waitForTimeout(1500);
    expect((await sql<{ n: number }>(q, [creds.email]))[0]!.n).toBe(1);                              // never duplicated
  });

  test('تعديل أو حذف أوفلاين: رسالة واضحة بدل فقدان بيانات', async ({ page, context, creds }) => {
    await signUp(page, creds);
    await addTx(page, { amount: '50', from: 'كاش' });
    await context.setOffline(true);
    await page.getByTestId('tx-row').first().click();
    const d = page.getByRole('dialog');
    await d.getByRole('button', { name: 'حذف المعاملة' }).click();
    await d.getByRole('button', { name: 'تأكيد الحذف' }).click();
    await expect(page.getByText(/محتاجين نت|ماتحذفتش/)).toBeVisible();
    await context.setOffline(false);
    expect(await dbBalance(creds.email, 'كاش')).toBe(-5000);
  });
});
