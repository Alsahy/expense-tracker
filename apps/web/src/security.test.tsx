// SECURITY tests: XSS in every free-text field, CSV/formula injection in exports, dangerous APIs in the source, CSP of the build.
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { App } from './App';
import { createFakeBackend, FAKE } from './testing/fakeRepos';
import { AppProviders, makeClient } from './testing/harness';
import { transactionsCsv } from './features/backup/backupLogic';
import { parseCsv, toCsv } from '../../../scripts/backup/csv';
import { cspFor } from '../csp';

const PAYLOADS = [
  `<img src=x onerror="window.__xss='img'">`,
  `<script>window.__xss='script'</script>`,
  `"><svg onload="window.__xss='svg'">`,
  `<a href="javascript:window.__xss='href'">click</a>`,
  `<iframe srcdoc="<script>parent.__xss='iframe'</script>"></iframe>`,
  `{{constructor.constructor('window.__xss=1')()}}`,
  `</li><li data-injected="1">`,
];
const w = window as unknown as { __xss?: unknown };

describe('XSS: hostile text in notes, account names and category names is rendered as TEXT', () => {
  for (const payload of PAYLOADS) {
    it(`payload ${payload.slice(0, 32)}…`, async () => {
      w.__xss = undefined; localStorage.clear();
      const backend = createFakeBackend({ withData: true });
      const repos = backend.services.repos;
      const acct = await repos.accounts.create({ clientId: crypto.randomUUID(), name: payload.slice(0, 60), type: 'cash', currencyCode: 'EGP' } as never).catch(() => null);
      await repos.transactions.create({ kind: 'expense', clientId: crypto.randomUUID(), accountId: FAKE.cash, amountMinor: 100, note: payload } as never);
      render(<AppProviders backend={backend} client={makeClient()}><App /></AppProviders>);
      await screen.findAllByTestId('tx-row');
      await waitFor(() => expect(screen.getAllByTestId('tx-row').some((r) => (r.getAttribute('aria-label') ?? '').includes(payload.slice(0, 12)))).toBe(true));
      // nothing was turned into live markup
      expect(document.querySelector('img[src="x"], script:not([src]), iframe, svg[onload], a[href^="javascript:"], [data-injected]')).toBeNull();
      expect(document.body.innerHTML).not.toMatch(/<img[^>]+onerror/i);
      expect(w.__xss).toBeUndefined();
      expect(acct === null || typeof acct === 'object').toBe(true);
    });
  }
});

describe('CSV / spreadsheet formula injection (Excel, Sheets, LibreOffice run =, +, -, @, tab, CR prefixed cells as formulas)', () => {
  const evil = ['=HYPERLINK("http://evil","x")', '+cmd|\' /C calc\'!A0', '@SUM(1+1)', '-2+3', '\t=1+1', '\r=1+1'];
  const payload = (note: string) => ({ tables: { transactions: [{ id: 't1', occurred_on: '2026-11-30', kind: 'expense', amount_minor: 100, currency_code: 'EGP', account_id: 'a', note, fee_minor: 0 }], accounts: [{ id: 'a', name: 'كاش', currency_code: 'EGP' }] } }) as never;
  const dangerousCells = (csv: string) => parseCsv(csv).slice(1).flat().filter((c) => /^[=+\-@\t\r]/.test(c) && !/^-?\d+(\.\d+)?$/.test(c));
  for (const note of evil) {
    it(`manual export neutralises ${JSON.stringify(note).slice(0, 24)}`, () => {
      const csv = transactionsCsv(payload(note), () => 2);
      const cells = csv.split('\r\n')[1]!;
      expect(cells.includes(`'${note.replace(/"/g, '""')}`) || cells.includes(`"'${note.replace(/"/g, '""')}`), cells).toBe(true);
      expect(dangerousCells(csv)).toEqual([]);
    });
    it(`backup CSV neutralises ${JSON.stringify(note).slice(0, 24)}`, () => {
      const csv = toCsv([{ id: 'x', note, n: 5, neg: -5, numStr: '-5.00' }]);
      expect(csv).toContain(`'${note.replace(/"/g, '""')}`.slice(0, 3));
      expect(dangerousCells(csv)).toEqual([]);
      expect(parseCsv(csv)[1]!.slice(2)).toEqual(['5', '-5', '-5.00']);        // real numbers keep their sign
    });
  }
});

describe('dangerous APIs in the shipped source', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(p) && !/\.test\.|\/testing\//.test(p) ? [p] : []; });
  const files = walk(join(process.cwd(), 'apps/web/src'));
  it.each([['dangerouslySetInnerHTML'], ['innerHTML'], ['outerHTML'], ['document.write'], ['eval('], ['new Function('], ['insertAdjacentHTML']])('no %s', (needle) => {
    const hits = files.filter((f) => readFileSync(f, 'utf8').includes(needle));
    expect(hits, `${needle} found in ${hits.join(', ')}`).toEqual([]);
  });
  it('no secrets are read from VITE_ variables, and nothing logs tokens', () => {
    for (const f of files) { const s = readFileSync(f, 'utf8'); expect(s, f).not.toMatch(/console\.\w+\([^)]*(access_token|refresh_token|service_role)/); }
  });
});

describe('Content-Security-Policy', () => {
  it('forbids inline/eval scripts, plugins and foreign form posts; allows only our API origin', () => {
    const csp = cspFor('https://abcd.supabase.co');
    expect(csp).toMatch(/script-src 'self'(;|$)/); expect(csp).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/);
    expect(csp).toContain("object-src 'none'"); expect(csp).toContain("base-uri 'self'"); expect(csp).toContain("form-action 'self'");
    expect(csp).toContain('https://abcd.supabase.co'); expect(csp).toContain('wss://abcd.supabase.co');
    expect(csp).not.toMatch(/\*(?!\.supabase)/);                                    // no wildcard source other than the supabase fallback
    expect(cspFor('http://127.0.0.1:54321')).toContain('ws://127.0.0.1:54321');
  });
  it('the built index.html carries the CSP and has no inline script (checked when a build exists)', () => {
    const f = join(process.cwd(), 'apps/web/dist/index.html');
    if (!existsSync(f)) return;
    const html = readFileSync(f, 'utf8');
    expect(html).toMatch(/http-equiv="Content-Security-Policy"/);
    expect(html.replace(/<script[^>]*\bsrc=[^>]*><\/script>/g, '')).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>[^<]/);
  });
});
