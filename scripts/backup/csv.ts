import type { Row } from './format';

/** Spreadsheet apps run a cell that starts with = + - @ (or a tab / CR) as a FORMULA. A note like `=HYPERLINK(...)` in an exported CSV
 *  would execute when the file is opened, so such TEXT gets a leading apostrophe. Real numbers (and numeric strings such as "-5.00") are left alone. */
export const neutralizeFormula = (s: string): string => (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s);

const cell = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : typeof v === 'string' ? neutralizeFormula(v) : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** RFC 4180 CSV. Starts with a UTF-8 BOM so Excel shows Arabic correctly. JSON columns are written as JSON text. */
export function toCsv(rows: Row[]): string {
  if (!rows.length) return '﻿';
  const cols: string[] = [];
  for (const r of rows) for (const k of Object.keys(r)) if (!cols.includes(k)) cols.push(k);
  return '﻿' + [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n';
}
export const csvFiles = (tables: Record<string, Row[]>): Record<string, string> =>
  Object.fromEntries(Object.entries(tables).map(([t, rows]) => [`${t}.csv`, toCsv(rows)]));

/** minimal parser used by tests (and the restore-from-CSV sanity check) */
export function parseCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cur); out.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur); out.push(row); }
  return out;
}
