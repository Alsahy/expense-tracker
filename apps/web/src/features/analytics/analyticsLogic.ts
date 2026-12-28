// Pure helpers of the Analytics screen (no React, no I/O). All numbers themselves come from the database.
import { fromMinor } from '@expense/shared';
import type {
  AccountRow, BudgetRow, CategoryRow, EntryRow, MonthRow, ReportFilter, ReportSummary, TrendPoint,
} from '@/api/repositories';

export type Preset = 'today' | 'week' | 'month' | 'last3m' | 'custom';
export const PRESET_LABEL: Record<Preset, string> = { today: 'اليوم', week: 'الأسبوع', month: 'الشهر', last3m: 'آخر 3 شهور', custom: 'مخصص' };

// ----------------------------------------------------------------- dates ---
const ms = (iso: string) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const isIso = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && iso(ms(s)) === s;
export const addDays = (d: string, n: number) => iso(ms(d) + n * 86_400_000);
export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / 86_400_000);
export function addMonths(d: string, n: number): string {
  const y = +d.slice(0, 4), m = +d.slice(5, 7) - 1, day = +d.slice(8, 10);
  const t = Date.UTC(y, m + n, 1);
  const last = new Date(Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth() + 1, 0)).getUTCDate();
  return iso(Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), Math.min(day, last)));
}
export const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
/** Saturday-based week (Egypt) - the same week the SQL `report_trend(..., 'week')` buckets use */
export const weekStart = (d: string) => addDays(d, -((new Date(ms(d)).getUTCDay() + 1) % 7));

export interface Period { from: string; to: string }
export function resolvePeriod(preset: Preset, today: string, custom?: Partial<Period>): Period | { error: string } {
  switch (preset) {
    case 'today': return { from: today, to: today };
    case 'week': return { from: weekStart(today), to: today };
    case 'month': return { from: monthStart(today), to: today };
    case 'last3m': return { from: addDays(addMonths(today, -3), 1), to: today };
    case 'custom': {
      const { from, to } = custom ?? {};
      if (!from || !to || !isIso(from) || !isIso(to)) return { error: 'اختار تاريخ البداية والنهاية' };
      if (from > to) return { error: 'تاريخ البداية لازم يسبق النهاية' };
      if (daysBetween(from, to) > 3660) return { error: 'الفترة أطول من 10 سنين' };
      return { from, to };
    }
  }
}
export const isPeriod = (p: Period | { error: string }): p is Period => !('error' in p);

/** day buckets for up to ~2 months, Saturday-weeks beyond */
export const trendBucket = (p: Period): 'day' | 'week' => (daysBetween(p.from, p.to) + 1 <= 62 ? 'day' : 'week');
/** the month-by-month comparison always shows at least the last 6 months ending at the period's end */
export const monthlyPeriod = (p: Period): Period => ({ from: [p.from, monthStart(addMonths(p.to, -5))].sort()[0]!, to: p.to });

export interface Filters { period: Period; accountIds: string[]; currency: string | null }
export const toReportFilter = (f: Filters): ReportFilter => ({ from: f.period.from, to: f.period.to, accountIds: f.accountIds, currency: f.currency });

/** toggle one source in a multi-select; [] means "all sources" */
export function toggleAccount(selected: readonly string[], id: string): string[] {
  return selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
}

// ----------------------------------------------------------------- budgets ---
export const budgetAlerts = (rows: readonly BudgetRow[]) => ({ over: rows.filter((r) => r.status === 'over'), near: rows.filter((r) => r.status === 'near') });

// --------------------------------------------------------------------- CSV ---
export interface CsvInput {
  period: Period; currencyLabel: string; digits: number; sourcesLabel: string;
  summary: ReportSummary | undefined; categories: CategoryRow[]; trend: TrendPoint[]; monthly: MonthRow[];
  accounts: AccountRow[]; topEntries: EntryRow[]; trendBucket: 'day' | 'week';
}
type Cell = string | number | { n: string };
const num = (minor: number, digits: number): Cell => ({ n: fromMinor(minor, digits) });

/** CSV-injection guard: a text cell that a spreadsheet could read as a formula gets a leading apostrophe */
const text = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const cell = (c: Cell): string => {
  const s = typeof c === 'number' ? String(c) : typeof c === 'string' ? text(c) : c.n;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const line = (cells: Cell[]) => cells.map(cell).join(',');

/** UTF-8 with BOM (so Excel shows Arabic correctly), CRLF lines, amounts as plain decimals (no thousands separators) */
export function buildReportCsv(d: CsvInput): string {
  const g = d.digits;
  const out: string[] = [];
  const section = (title: string, header: string[], rows: Cell[][]) => { out.push('', line([title]), line(header), ...rows.map(line)); };
  out.push(line(['تقرير المصاريف']), line(['من', d.period.from, 'إلى', d.period.to]), line(['العملة', d.currencyLabel]), line(['المصادر', d.sourcesLabel]));
  if (d.summary) {
    const s = d.summary;
    section('الملخص', ['البند', 'القيمة'], [
      ['الدخل', num(s.incomeMinor, g)], ['المصروف', num(s.expenseMinor, g)], ['الصافي', num(s.netMinor, g)],
      ['متوسط الصرف اليومي', num(s.avgDailyExpenseMinor, g)], ['عدد المعاملات', s.entries], ['عدد الأيام', s.days],
    ]);
  }
  section('المصروف حسب الفئة', ['الفئة', 'المبلغ', 'النسبة %', 'عدد المعاملات'], d.categories.map((c) => [c.name, num(c.totalMinor, g), { n: c.percent.toFixed(1) }, c.entries]));
  section(d.trendBucket === 'day' ? 'الاتجاه اليومي' : 'الاتجاه الأسبوعي', [d.trendBucket === 'day' ? 'اليوم' : 'بداية الأسبوع', 'الدخل', 'المصروف'], d.trend.map((t) => [t.bucket, num(t.incomeMinor, g), num(t.expenseMinor, g)]));
  section('الدخل مقابل المصروف شهريًا', ['الشهر', 'الدخل', 'المصروف', 'الصافي'], d.monthly.map((m) => [m.month.slice(0, 7), num(m.incomeMinor, g), num(m.expenseMinor, g), num(m.netMinor, g)]));
  section('حسب المصدر', ['المصدر', 'عملة المصدر', 'الدخل', 'المصروف', 'الصافي'], d.accounts.map((a) => [a.name, a.accountCurrency, num(a.incomeMinor, g), num(a.expenseMinor, g), num(a.netMinor, g)]));
  section('أعلى المعاملات', ['التاريخ', 'الفئة', 'الملاحظة', 'المبلغ', 'عدد الأجزاء'], d.topEntries.map((e) => [e.day, e.categoryName, e.note ?? '', num(e.amountMinor, g), e.parts]));
  return `﻿${out.join('\r\n')}\r\n`;
}
