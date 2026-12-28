import { describe, expect, it } from 'vitest';
import { addDays, addMonths, budgetAlerts, buildReportCsv, isPeriod, monthlyPeriod, resolvePeriod, toggleAccount, trendBucket, weekStart, type CsvInput } from './analyticsLogic';

describe('periods (today = Sun 2026-11-29)', () => {
  const T = '2026-11-29';
  it('presets', () => {
    expect(resolvePeriod('today', T)).toEqual({ from: T, to: T });
    expect(resolvePeriod('month', T)).toEqual({ from: '2026-11-01', to: T });
    expect(resolvePeriod('week', T)).toEqual({ from: '2026-11-28', to: T });                   // the week starts on Saturday
    expect(resolvePeriod('last3m', T)).toEqual({ from: '2026-08-30', to: T });
  });
  it('week start is a Saturday for every weekday', () => {
    for (let i = 0; i < 14; i++) expect(new Date(`${weekStart(addDays('2026-11-23', i))}T00:00:00Z`).getUTCDay()).toBe(6);
    expect(weekStart('2026-11-28')).toBe('2026-11-28');       // Saturday itself
    expect(weekStart('2026-11-27')).toBe('2026-11-21');       // Friday belongs to the previous week
  });
  it('month arithmetic clamps the day (31 Mar - 1 month = 28 Feb)', () => {
    expect(addMonths('2027-03-31', -1)).toBe('2027-02-28');
    expect(addMonths('2028-03-31', -1)).toBe('2028-02-29');
    expect(addMonths('2026-01-15', -2)).toBe('2025-11-15');
  });
  it('custom: valid, reversed, missing, impossible date, too long', () => {
    expect(resolvePeriod('custom', T, { from: '2026-01-01', to: '2026-02-01' })).toEqual({ from: '2026-01-01', to: '2026-02-01' });
    expect(resolvePeriod('custom', T, { from: '2026-02-01', to: '2026-01-01' })).toHaveProperty('error');
    expect(resolvePeriod('custom', T, { from: '2026-02-01' })).toHaveProperty('error');
    expect(resolvePeriod('custom', T, { from: '2026-02-30', to: '2026-03-01' })).toHaveProperty('error');
    expect(resolvePeriod('custom', T, { from: '2010-01-01', to: '2026-01-01' })).toHaveProperty('error');
    expect(isPeriod(resolvePeriod('today', T))).toBe(true);
  });
  it('bucket and monthly window', () => {
    expect(trendBucket({ from: '2026-11-01', to: '2026-11-29' })).toBe('day');
    expect(trendBucket({ from: '2026-08-30', to: '2026-11-29' })).toBe('week');
    expect(monthlyPeriod({ from: '2026-11-29', to: '2026-11-29' })).toEqual({ from: '2026-06-01', to: '2026-11-29' });
    expect(monthlyPeriod({ from: '2025-01-01', to: '2026-11-29' }).from).toBe('2025-01-01');
  });
});

describe('source filter', () => {
  it('toggle adds/removes; empty means all', () => {
    expect(toggleAccount([], 'a')).toEqual(['a']);
    expect(toggleAccount(['a', 'b'], 'a')).toEqual(['b']);
    expect(toggleAccount(['a'], 'a')).toEqual([]);
  });
});

describe('budget alerts', () => {
  it('splits over and near', () => {
    const r = (status: 'ok' | 'near' | 'over') => ({ categoryId: status, name: status, icon: null, color: null, budgetMinor: 1, spentMinor: 1, percent: 1, alertPct: 80, status });
    const a = budgetAlerts([r('ok'), r('near'), r('over')]);
    expect(a.over.map((x) => x.status)).toEqual(['over']); expect(a.near.map((x) => x.status)).toEqual(['near']);
  });
});

describe('CSV export', () => {
  const base: CsvInput = {
    period: { from: '2026-10-01', to: '2026-11-29' }, currencyLabel: 'EGP (عملة الأساس)', digits: 2, sourcesLabel: 'كل المصادر', trendBucket: 'day',
    summary: { incomeMinor: 1950000, expenseMinor: 250500, netMinor: 1699500, otherInMinor: 0, otherOutMinor: 0, entries: 9, days: 60, avgDailyExpenseMinor: 4175, currencyCode: 'EGP' },
    categories: [{ categoryId: 'c', name: 'أكل, "وشرب"', icon: null, color: null, totalMinor: 95000, entries: 3, percent: 37.9 }],
    trend: [{ bucket: '2026-10-01', incomeMinor: 0, expenseMinor: 5 }], monthly: [{ month: '2026-10-01', incomeMinor: 100, expenseMinor: 250, netMinor: -150 }],
    accounts: [{ accountId: 'a', name: '=HYPERLINK("x")', type: 'cash', accountCurrency: 'EGP', incomeMinor: 0, expenseMinor: 0, netMinor: 0, entries: 0 }],
    topEntries: [{ entryId: 'e', txId: 't', day: '2026-10-03', categoryId: null, categoryName: 'بدون فئة', note: '+cmd|calc\nline2', amountMinor: 100000, parts: 1, currencyCode: 'EGP' }],
  };
  const csv = buildReportCsv(base);
  it('starts with a BOM, uses CRLF, ends with a newline', () => {
    expect(csv.charCodeAt(0)).toBe(0xfeff); expect(csv.endsWith('\r\n')).toBe(true);
  });
  it('amounts are plain decimals with the right digits; negatives keep their sign', () => {
    expect(csv).toContain('الدخل,19500.00'); expect(csv).toContain('الصافي,16995.00'); expect(csv).toContain('2026-10,1.00,2.50,-1.50');
  });
  it('quotes commas/quotes/newlines and doubles inner quotes', () => {
    expect(csv).toContain('"أكل, ""وشرب""",950.00,37.9,3');
    expect(csv).toContain('"\'+cmd|calc\nline2"');
  });
  it('EDGE: formula injection is neutralised in text cells but not in numbers', () => {
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).not.toMatch(/(^|,)=HYPERLINK/m);
  });
  it('a zero-digit currency (JPY) has no decimals; 3-digit (KWD) has three', () => {
    expect(buildReportCsv({ ...base, digits: 0 })).toContain('الدخل,1950000');
    expect(buildReportCsv({ ...base, digits: 3 })).toContain('الدخل,1950.000');
  });
  it('an empty report still has every section header', () => {
    const e = buildReportCsv({ ...base, summary: undefined, categories: [], trend: [], monthly: [], accounts: [], topEntries: [] });
    for (const h of ['المصروف حسب الفئة', 'الاتجاه اليومي', 'الدخل مقابل المصروف شهريًا', 'حسب المصدر', 'أعلى المعاملات']) expect(e).toContain(h);
  });
});
