import { updateSettingsSchema, type UpdateSettingsInput } from '@expense/shared';
import { Db, callRpc, guard, num, unwrap, unwrapOrNull } from './base';

export interface Settings { baseCurrency: string; timezone: string; displayPrefs: Record<string, unknown>; version: number }
export interface CurrencyRow { code: string; nameAr: string; symbol: string; minorUnitDigits: number; isActive: boolean }
type Row = Record<string, unknown>;
const mapSettings = (r: Row): Settings => ({
  baseCurrency: String(r.base_currency), timezone: String(r.timezone),
  displayPrefs: (r.display_prefs as Record<string, unknown>) ?? {}, version: num(r.version),
});

export function createSettingsRepo(db: Db) {
  return {
    get: (): Promise<Settings | null> => guard(async () => {
      const r = unwrapOrNull(await db.from('user_settings').select('base_currency,timezone,display_prefs,version').maybeSingle()) as Row | null;
      return r ? mapSettings(r) : null;
    }),
    update: (patch: UpdateSettingsInput): Promise<Settings> => guard(async () => {
      const v = updateSettingsSchema.parse(patch);
      const row: Record<string, unknown> = {};
      if (v.baseCurrency !== undefined) row.base_currency = v.baseCurrency;
      if (v.timezone !== undefined) row.timezone = v.timezone;
      if (v.displayPrefs !== undefined) row.display_prefs = v.displayPrefs;
      return mapSettings(unwrap(await db.from('user_settings').update(row).not('user_id', 'is', null).select('base_currency,timezone,display_prefs,version').single()) as Row);
    }),
    /** currency codes the user turned on (a UI preference: which currencies appear in pickers) */
    enabledCurrencies: (): Promise<string[]> => guard(async () =>
      (unwrap(await db.from('user_currencies').select('currency_code').eq('enabled', true).order('currency_code')) as Row[]).map((r) => String(r.currency_code))),
    setCurrencyEnabled: (code: string, enabled: boolean): Promise<void> => guard(async () => {
      await callRpc<null>(db, 'set_currency_enabled', { p_code: code, p_enabled: enabled });
    }),
    currencies: (): Promise<CurrencyRow[]> => guard(async () =>
      (unwrap(await db.from('currencies').select('code,name_ar,symbol,minor_unit_digits,is_active').order('code')) as Row[]).map((r) => ({
        code: String(r.code), nameAr: String(r.name_ar), symbol: String(r.symbol),
        minorUnitDigits: num(r.minor_unit_digits), isActive: Boolean(r.is_active),
      }))),
  };
}
export type SettingsRepo = ReturnType<typeof createSettingsRepo>;
