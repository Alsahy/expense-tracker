import { addDays } from '@expense/shared';

export const pad2 = (n: number) => String(n).padStart(2, '0');
export const monthStart = (ym: string) => `${ym}-01`;
export function monthEnd(ym: string): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return `${ym}-${pad2(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
}
export const shiftMonth = (ym: string, d: number): string => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = new Date(Date.UTC(y, m - 1 + d, 1));
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}`;
};
/** weeks starting Saturday (Egypt); cells outside the month are null */
export function monthGrid(ym: string): (string | null)[][] {
  const first = monthStart(ym), last = monthEnd(ym);
  const lead = (new Date(first + 'T00:00:00Z').getUTCDay() + 1) % 7;   // Sat=0 … Fri=6
  const cells: (string | null)[] = Array(lead).fill(null);
  for (let d = first; d <= last; d = addDays(d, 1)) cells.push(d);
  while (cells.length % 7) cells.push(null);
  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}
export const WEEKDAYS_AR = ['س', 'ح', 'ن', 'ث', 'ر', 'خ', 'ج'];   // Sat … Fri
const f = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'UTC', ...o }).format(new Date(d + 'T00:00:00Z'));
export const longDate = (d: string) => f(d, { weekday: 'long', day: 'numeric', month: 'long' });
export const monthLabel = (ym: string) => f(monthStart(ym), { month: 'long', year: 'numeric' });
export const dayLabel = (d: string, today: string) => d === today ? 'النهارده' : d === addDays(today, -1) ? 'امبارح' : longDate(d);
