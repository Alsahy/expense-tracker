import {
  createAccountTypeSchema, updateAccountTypeSchema, AppError,
  type CreateAccountTypeInput, type UpdateAccountTypeInput,
} from '@expense/shared';
import { Db, guard, str, unwrap } from './base';

export interface AccountTypeRow { id: string; name: string; icon: string | null }
type Row = Record<string, unknown>;
const COLUMNS = 'id,name,icon';
const map = (r: Row): AccountTypeRow => ({ id: String(r.id), name: String(r.name), icon: str(r.icon) });

/** user-defined account types (the 8 built-in ones live in ACCOUNT_TYPES) */
export function createAccountTypesRepo(db: Db) {
  return {
    list: (): Promise<AccountTypeRow[]> => guard(async () =>
      (unwrap(await db.from('account_types').select(COLUMNS).is('deleted_at', null).order('name')) as Row[]).map(map)),

    create: (input: CreateAccountTypeInput): Promise<AccountTypeRow> => guard(async () => {
      const { clientId, ...rest } = createAccountTypeSchema.parse(input);
      const row = { name: rest.name, icon: rest.icon ?? null, ...(clientId ? { client_id: clientId } : {}) };
      return map(unwrap(await db.from('account_types').insert(row).select(COLUMNS).single()) as Row);
    }),

    update: (id: string, patch: UpdateAccountTypeInput): Promise<AccountTypeRow> => guard(async () => {
      const v = updateAccountTypeSchema.parse(patch);
      const row: Record<string, unknown> = {};
      if (v.name !== undefined) row.name = v.name;
      if (v.icon !== undefined) row.icon = v.icon;
      return map(unwrap(await db.from('account_types').update(row).eq('id', id).is('deleted_at', null).select(COLUMNS).single()) as Row);
    }),

    /** soft delete; the database refuses it while an account uses the type (account_type_in_use) */
    remove: (id: string): Promise<void> => guard(async () => {
      const rows = unwrap(await db.from('account_types').update({ deleted_at: new Date().toISOString() }).eq('id', id).is('deleted_at', null).select('id')) as Row[];
      if (rows.length === 0) throw new AppError('not_found');
    }),
  };
}
export type AccountTypesRepo = ReturnType<typeof createAccountTypesRepo>;
