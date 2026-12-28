import { test, expect, signUp, signIn, sql } from './fixtures';

test.describe('تسجيل الدخول والجلسة', () => {
  test('شاشة الدخول: بيانات غلط = رسالة عربي واضحة، ومفيش دخول', async ({ page, creds }) => {
    await signUp(page, creds);
    await page.getByRole('button', { name: 'القائمة' }).click();
    await page.getByRole('menuitem', { name: /خروج|تسجيل الخروج/ }).click();
    await page.getByRole('tab', { name: 'كلمة سر' }).click();
    await page.getByLabel('الإيميل').fill(creds.email);
    await page.getByLabel('كلمة السر').fill('wrong-password');
    await page.getByRole('button', { name: 'دخول' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('alert')).toContainText(/غلط|غير صحيح|الإيميل أو كلمة السر/);
    await expect(page.getByRole('navigation', { name: 'التنقل' })).toHaveCount(0);
  });

  test('حساب جديد -> حسابات وفئات افتراضية، خروج، دخول بنفس البيانات، والجلسة تفضل بعد reload', async ({ page, creds, consoleErrors }) => {
    await signUp(page, creds);
    await expect(page.getByText('كاش').first()).toBeVisible();
    const [{ n }] = await sql<{ n: string }>(`select count(*) n from accounts a join auth.users u on u.id=a.user_id where u.email=$1`, [creds.email]);
    expect(Number(n)).toBe(3);                                         // seeded once, not duplicated
    await page.reload();
    await expect(page.getByRole('navigation', { name: 'التنقل' })).toBeVisible();           // session survives a reload
    await page.getByRole('button', { name: 'القائمة' }).click();
    await page.getByRole('menuitem', { name: /خروج|تسجيل الخروج/ }).click();
    await expect(page.getByRole('tab', { name: 'كلمة سر' })).toBeVisible();
    await signIn(page, creds);
    await expect(page.getByRole('navigation', { name: 'التنقل' })).toBeVisible();
    const [{ n2 }] = await sql<{ n2: string }>(`select count(*) n2 from accounts a join auth.users u on u.id=a.user_id where u.email=$1`, [creds.email]);
    expect(Number(n2)).toBe(3);                                        // signing in again does not re-seed
    expect(consoleErrors, consoleErrors.join('\n')).toEqual([]);       // (CSP violations would show up here too)
  });

  test('كلمة سر ضعيفة / إيميل غلط: بتتمنع قبل ما توصل للسيرفر', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('tab', { name: 'حساب جديد' }).click();
    await page.getByLabel('الإيميل').fill('not-an-email');
    await page.getByLabel('كلمة السر').fill('123');
    await page.getByRole('button', { name: 'إنشاء الحساب' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
  });
});
