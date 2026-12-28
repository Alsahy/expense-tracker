import { parseStamp, type Row } from './format';
import { planDailyRetention } from './retention';

export interface GoogleConfig {
  clientId: string; clientSecret: string; refreshToken: string;
  /** a Drive folder id (from its URL). Backups go there as a .json file + a Google Sheet (one tab per table). */
  folderId: string;
  fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>;
}
const MAX_CELL = 45_000;                 // Sheets limit is 50,000 characters per cell
const CHUNK_ROWS = 2_000;

export function createGoogle(cfg: GoogleConfig) {
  const f = cfg.fetchImpl ?? fetch; const sleep = cfg.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let token: { v: string; exp: number } | null = null;

  async function accessToken(): Promise<string> {
    if (token && token.exp > Date.now() + 30_000) return token.v;
    const r = await f('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: cfg.refreshToken, grant_type: 'refresh_token' }) });
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
    if (!r.ok || !j.access_token) throw new Error(`Google auth failed: ${j.error ?? r.status} ${j.error_description ?? ''}`.trim());
    token = { v: j.access_token, exp: Date.now() + (j.expires_in ?? 3000) * 1000 };
    return token.v;
  }

  /** authorised request with retry on 429 / 5xx (Sheets allows ~60 writes per minute) */
  async function call(url: string, init: RequestInit = {}, what = 'request'): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const r = await f(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${await accessToken()}` } });
      if (r.ok) return r;
      if ((r.status === 429 || r.status >= 500) && attempt < 4) { await sleep(1000 * 2 ** attempt); continue; }
      throw new Error(`Google ${what} failed: ${r.status} ${(await r.text().catch(() => '')).slice(0, 300)}`);
    }
  }

  async function uploadFile(name: string, content: string, mime = 'application/json'): Promise<{ id: string }> {
    const boundary = `bk${Date.now().toString(36)}`;
    const body = `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [cfg.folderId] })}\r\n` +
      `--${boundary}\r\ncontent-type: ${mime}; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`;
    const r = await call('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id',
      { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body }, `upload ${name}`);
    return (await r.json()) as { id: string };
  }

  const cellText = (v: unknown): string => { const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); return s.length > MAX_CELL ? s.slice(0, MAX_CELL) + '…[مقصوص]' : s; };

  /** a Google Sheet for this backup: one tab per table, header row + data */
  async function createSheet(title: string, tables: Record<string, Row[]>): Promise<{ id: string; url: string }> {
    const names = Object.keys(tables);
    const cols = (rows: Row[]) => { const c: string[] = []; for (const r of rows) for (const k of Object.keys(r)) if (!c.includes(k)) c.push(k); return c; };
    const created = await call('https://sheets.googleapis.com/v4/spreadsheets', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ properties: { title }, sheets: names.map((n) => ({ properties: { title: n, gridProperties: { rowCount: Math.max(2, (tables[n]?.length ?? 0) + 1), columnCount: Math.max(1, cols(tables[n] ?? []).length) } } })) }) }, 'create sheet');
    const sheet = (await created.json()) as { spreadsheetId: string; spreadsheetUrl: string };
    for (const n of names) {
      const rows = tables[n] ?? []; if (!rows.length) continue;
      const c = cols(rows); const values = [c, ...rows.map((r) => c.map((k) => cellText(r[k])))];
      for (let i = 0; i < values.length; i += CHUNK_ROWS) {
        await call(`https://sheets.googleapis.com/v4/spreadsheets/${sheet.spreadsheetId}/values/${encodeURIComponent(`'${n}'!A${i + 1}`)}?valueInputOption=RAW`,
          { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: values.slice(i, i + CHUNK_ROWS) }) }, `fill ${n}`);
      }
    }
    // move it from "My Drive" root into the backups folder
    const meta = (await (await call(`https://www.googleapis.com/drive/v3/files/${sheet.spreadsheetId}?fields=parents&supportsAllDrives=true`, {}, 'read parents')).json()) as { parents?: string[] };
    const remove = (meta.parents ?? []).filter((p) => p !== cfg.folderId).join(',');
    await call(`https://www.googleapis.com/drive/v3/files/${sheet.spreadsheetId}?addParents=${cfg.folderId}${remove ? `&removeParents=${remove}` : ''}&supportsAllDrives=true`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' }, 'move sheet');
    return { id: sheet.spreadsheetId, url: sheet.spreadsheetUrl };
  }

  /** newest `keepDaily` daily backups (files and sheets) stay; monthly copies (backup-YYYY-MM.json) are never touched */
  async function prune(keepDaily = 30): Promise<string[]> {
    const files: { id: string; name: string }[] = []; let pageToken = '';
    do {
      const q = encodeURIComponent(`'${cfg.folderId}' in parents and trashed = false and name contains 'backup-'`);
      const r = await call(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id,name)&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true${pageToken ? `&pageToken=${pageToken}` : ''}`, {}, 'list');
      const j = (await r.json()) as { files: { id: string; name: string }[]; nextPageToken?: string };
      files.push(...j.files); pageToken = j.nextPageToken ?? '';
    } while (pageToken);
    const asJson = (n: string) => (n.endsWith('.json') ? n : `${n}.json`);          // a sheet is named like the file without .json
    const plan = planDailyRetention(files.map((x) => asJson(x.name)).filter((n) => parseStamp(n)), keepDaily);
    const doomed = new Set(plan.remove); const removed: string[] = [];
    for (const x of files) if (doomed.has(asJson(x.name))) { await call(`https://www.googleapis.com/drive/v3/files/${x.id}?supportsAllDrives=true`, { method: 'DELETE' }, 'delete old'); removed.push(x.name); }
    return removed;
  }

  return { uploadFile, createSheet, prune };
}
export type Google = ReturnType<typeof createGoogle>;

export function googleFromEnv(env: NodeJS.ProcessEnv): Google | null {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, GOOGLE_REFRESH_TOKEN: refreshToken, GOOGLE_DRIVE_FOLDER_ID: folderId } = env;
  const set = [clientId, clientSecret, refreshToken, folderId].filter(Boolean).length;
  if (set === 0) return null;
  if (set < 4) throw new Error('إعدادات Google ناقصة: لازم GOOGLE_CLIENT_ID و GOOGLE_CLIENT_SECRET و GOOGLE_REFRESH_TOKEN و GOOGLE_DRIVE_FOLDER_ID كلهم.');
  return createGoogle({ clientId: clientId!, clientSecret: clientSecret!, refreshToken: refreshToken!, folderId: folderId! });
}
