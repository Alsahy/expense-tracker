import { test, expect, signUp, addTx, dbBalance, card, addUsdAccount, refreshSession, sql } from './fixtures';

test.describe('إضافة وتعديل وحذف المعاملات (كل شاشة قدّام قاعدة بيانات حقيقية)', () => {
  test.beforeEach(async ({ page, creds }) => { await signUp(page, creds); });

  test('مصروف + دخل: القائمة والرصيد والإجمالي والـ DB متطابقين، وبيفضلوا بعد reload', async ({ page, creds }) => {
    await addTx(page, { kind: 'دخل', amount: '5000', from: 'محفظة', note: 'مرتب' });
    await addTx(page, { amount: '125.5', from: 'كاش', category: /أكل/, note: 'غدا' });
    await expect(page.getByTestId('tx-row')).toHaveCount(2);
    await expect(card(page, 'كاش')).toContainText('-125.50');
    await expect(card(page, 'محفظة')).toContainText('5,000.00');
    await expect(page.getByTestId('total-base')).toContainText('4,874.50');
    expect(await dbBalance(creds.email, 'كاش')).toBe(-12550);
    expect(await dbBalance(creds.email, 'محفظة موبايل')).toBe(500000);
    await page.reload();
    await expect(page.getByTestId('tx-row')).toHaveCount(2);
    await expect(page.getByTestId('total-base')).toContainText('4,874.50');
  });

  test('تحويل بين مصدرين بعمولة: المبلغ يخرج + العمولة، ويدخل كامل، والعمولة مصروف في التحليلات', async ({ page, creds }) => {
    await addTx(page, { kind: 'دخل', amount: '1000', from: 'كاش' });
    await addTx(page, { kind: 'تحويل', amount: '400', from: 'كاش', to: 'محفظة', fee: '5' });
    await expect(card(page, 'كاش')).toContainText('595.00');
    await expect(card(page, 'محفظة')).toContainText('400.00');
    await expect(page.getByTestId('total-base')).toContainText('995.00');          // total only loses the fee
    expect(await dbBalance(creds.email, 'كاش')).toBe(59500);
    await page.getByRole('button', { name: 'التحليلات' }).click();
    await expect(page.getByText('ملخص الفترة').locator('..')).toContainText('5.00');     // the fee shows as an expense
  });

  test('تحويل بين عملتين (دولار -> جنيه): الرصيدين بيتحركوا بالمبلغين المكتوبين', async ({ page, creds }) => {
    await addUsdAccount(creds.email, 'دولار', 100_00, '50');
    await refreshSession(page, creds);
    await expect(card(page, 'دولار')).toContainText('100.00');
    await page.getByTitle(/^إضافة معاملة/).click();
    const d = page.getByRole('dialog');
    await d.getByRole('radio', { name: 'تحويل' }).click();
    for (const ch of '20') await d.getByRole('button', { name: ch, exact: true }).click();
    await d.getByRole('radiogroup', { name: 'المصدر', exact: true }).getByRole('radio', { name: /دولار/ }).click();
    await d.getByRole('radiogroup', { name: 'المصدر المستلم' }).getByRole('radio', { name: /كاش/ }).click();
    await d.getByRole('button', { name: 'المبلغ الداخل' }).click();
    for (const ch of '1000') await d.getByRole('button', { name: ch, exact: true }).click();
    await d.getByRole('button', { name: 'حفظ التحويل' }).click();
    await expect(d).toBeHidden();
    await expect(card(page, 'دولار')).toContainText('80.00');
    await expect(card(page, 'كاش')).toContainText('1,000.00');
    expect(await dbBalance(creds.email, 'دولار')).toBe(8000);
    expect(await dbBalance(creds.email, 'كاش')).toBe(100000);
  });

  test('مصروف بعملة أجنبية بيتحوّل لعملة الأساس بسعر الصرف، وتغيير السعر بعدها ما بيغيّرش القديم', async ({ page, creds }) => {
    await addUsdAccount(creds.email, 'دولار', 0, '50');
    await refreshSession(page, creds);
    await addTx(page, { amount: '10', from: 'دولار', note: 'اشتراك' });
    const q = `select amount_base_minor::int v from transactions t join auth.users u on u.id=t.user_id where u.email=$1 and t.note='اشتراك'`;
    await expect.poll(async () => (await sql<{ v: number }>(q, [creds.email]))[0]?.v).toBe(50000);   // $10 x 50 (the write may still be in flight)
    await sql(`delete from exchange_rates where from_currency='USD' and effective_date=current_date and user_id=(select id from auth.users where email=$1)`, [creds.email]);   // the app may already have fetched today's rate
    await sql(`insert into exchange_rates (user_id,from_currency,to_currency,rate,effective_date) select id,'USD','EGP',99,current_date from auth.users where email=$1`, [creds.email]);
    expect((await sql<{ v: number }>(q, [creds.email]))[0]!.v).toBe(50000);                     // history untouched
    await addTx(page, { amount: '10', from: 'دولار', note: 'اشتراك جديد' });
    await expect.poll(async () => (await sql<{ v: number }>(q.replace("'اشتراك'", "'اشتراك جديد'"), [creds.email]))[0]?.v).toBe(99000);                                                                   // new entry uses the new rate
  });

  test('تقسيم مصروف على مصدرين: صف واحد في القائمة والرصيدين اتخصموا', async ({ page, creds }) => {
    await addTx(page, { kind: 'دخل', amount: '1000', from: 'كاش' });
    await addTx(page, { kind: 'دخل', amount: '1000', from: 'محفظة' });
    await page.getByTitle(/^إضافة معاملة/).click();
    const d = page.getByRole('dialog');
    for (const ch of '500') await d.getByRole('button', { name: ch, exact: true }).click();
    await d.getByRole('button', { name: 'تقسيم على أكتر من مصدر' }).click();
    const sel = d.getByRole('combobox', { name: 'مصدر الجزء 2' });
    await sel.selectOption(await sel.locator('option', { hasText: 'محفظة' }).first().getAttribute('value') as string);
    await d.getByRole('textbox', { name: 'مبلغ الجزء 2' }).fill('200');
    await d.getByRole('button', { name: 'حفظ المصروف' }).click();
    await expect(d).toBeHidden();
    await expect(page.getByText('جاري الحفظ…')).toHaveCount(0);
    await expect(card(page, 'كاش')).toContainText('700.00');
    await expect(card(page, 'محفظة')).toContainText('800.00');
    await expect(page.getByText('مقسّمة على 2')).toBeVisible();
    expect(await dbBalance(creds.email, 'كاش')).toBe(70000);
  });

  test('تعديل مبلغ معاملة بيحدّث الرصيد في الشاشة والـ DB', async ({ page, creds }) => {
    await addTx(page, { amount: '100', from: 'كاش', note: 'أصلي' });
    await page.getByTestId('tx-row').first().click();
    const d = page.getByRole('dialog');
    await d.getByRole('button', { name: 'مسح رقم' }).click(); await d.getByRole('button', { name: 'مسح رقم' }).click(); await d.getByRole('button', { name: 'مسح رقم' }).click();
    for (const ch of '260') await d.getByRole('button', { name: ch, exact: true }).click();
    await d.getByRole('button', { name: 'حفظ التعديل' }).click();
    await expect(d).toBeHidden();
    await expect(card(page, 'كاش')).toContainText('-260.00');
    expect(await dbBalance(creds.email, 'كاش')).toBe(-26000);
  });

  test('حذف بتأكيد، والتراجع بيرجّع المعاملة والرصيد', async ({ page, creds }) => {
    await addTx(page, { amount: '75', from: 'كاش' });
    await page.getByTestId('tx-row').first().click();
    const d = page.getByRole('dialog');
    await d.getByRole('button', { name: 'حذف المعاملة' }).click();
    await expect(d.getByRole('alertdialog', { name: 'تأكيد الحذف' })).toBeVisible();
    await d.getByRole('button', { name: 'تأكيد الحذف' }).click();
    await expect(page.getByTestId('tx-row')).toHaveCount(0);
    await expect(card(page, 'كاش')).toContainText('0.00');
    expect(await dbBalance(creds.email, 'كاش')).toBe(0);
    await page.getByRole('button', { name: 'تراجع' }).click();
    await expect(page.getByTestId('tx-row')).toHaveCount(1);
    expect(await dbBalance(creds.email, 'كاش')).toBe(-7500);
  });

  test('مبلغ صفر أو بدون مبلغ: الحفظ بيتمنع ومفيش حاجة بتتسجل', async ({ page, creds }) => {
    await page.getByTitle(/^إضافة معاملة/).click();
    const d = page.getByRole('dialog');
    const save = d.getByRole('button', { name: 'حفظ المصروف' });
    if (await save.isEnabled()) await save.click();
    await expect(d).toBeVisible();
    const [{ n }] = await sql<{ n: string }>(`select count(*) n from transactions t join auth.users u on u.id=t.user_id where u.email=$1`, [creds.email]);
    expect(Number(n)).toBe(0);
  });

  test('السجل: بحث بالملاحظة وفلتر بالمصدر', async ({ page }) => {
    await addTx(page, { amount: '10', from: 'كاش', note: 'قهوة الصبح' });
    await addTx(page, { amount: '20', from: 'محفظة', note: 'مترو' });
    await page.getByRole('button', { name: 'السجل' }).click();
    await page.getByRole('searchbox', { name: 'بحث في الملاحظات' }).fill('قهوة');
    await expect(page.getByTestId('tx-row')).toHaveCount(1);
    await expect(page.getByTestId('tx-row').first()).toContainText('قهوة');
    await page.getByRole('searchbox', { name: 'بحث في الملاحظات' }).fill('');
    await page.getByLabel('فلترة بالمصدر').selectOption({ label: 'محفظة موبايل' });
    await expect(page.getByTestId('tx-row')).toHaveCount(1);
    await expect(page.getByTestId('tx-row').first()).toContainText('مترو');
  });

  test('التحليلات: الدخل والمصروف والصافي والفئات من نفس البيانات', async ({ page }) => {
    await addTx(page, { kind: 'دخل', amount: '3000', from: 'كاش' });
    await addTx(page, { amount: '400', from: 'كاش', category: /أكل/ });
    await addTx(page, { amount: '100', from: 'كاش', category: /مواصلات/ });
    await page.getByRole('button', { name: 'التحليلات' }).click();
    await page.getByRole('radio', { name: 'الشهر' }).click();
    const summary = page.getByRole('region', { name: 'ملخص الفترة' });
    await expect(summary).toContainText('3,000.00');
    await expect(summary).toContainText('500.00');
    await expect(summary).toContainText('+2,500.00');
    await expect(page.getByRole('button', { name: /أكل وشرب/ }).first()).toContainText('80');            // 400 of 500 = 80%
  });
});
