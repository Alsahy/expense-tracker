import { createCategorySchema, updateCategorySchema, type CreateCategoryInput, type UpdateCategoryInput } from '@expense/shared';
import { callRpc, Db, guard, num, str, unwrap } from './base';

export interface Category {
  id: string; name: string; kind: 'expense' | 'income'; icon: string | null; color: string | null;
  parentId: string | null; isActive: boolean; sortOrder: number; excludeFromTotals: boolean;
  isSystem: boolean; systemKey: string | null; version: number;
}
const COLUMNS = 'id,name,kind,icon,color,parent_id,is_active,sort_order,exclude_from_totals,is_system,system_key,version';
type Row = Record<string, unknown>;

export const mapCategory = (r: Row): Category => ({
  id: String(r.id), name: String(r.name), kind: r.kind as Category['kind'], icon: str(r.icon), color: str(r.color),
  parentId: str(r.parent_id), isActive: Boolean(r.is_active), sortOrder: num(r.sort_order),
  excludeFromTotals: Boolean(r.exclude_from_totals), isSystem: Boolean(r.is_system), systemKey: str(r.system_key),
  version: num(r.version),
});

export function createCategoriesRepo(db: Db) {
  return {
    list: (o: { kind?: 'expense' | 'income'; includeInactive?: boolean } = {}): Promise<Category[]> => guard(async () => {
      let q = db.from('categories').select(COLUMNS).is('deleted_at', null);
      if (o.kind) q = q.eq('kind', o.kind);
      if (!o.includeInactive) q = q.eq('is_active', true);
      const rows = unwrap(await q.order('sort_order', { ascending: true }).order('name', { ascending: true })) as Row[];
      return rows.map(mapCategory);
    }),

    create: (input: CreateCategoryInput): Promise<Category> => guard(async () => {
      const v = createCategorySchema.parse(input);
      const row = {
        name: v.name, kind: v.kind, icon: v.icon ?? null, color: v.color ?? null, parent_id: v.parentId ?? null,
        ...(v.excludeFromTotals !== undefined ? { exclude_from_totals: v.excludeFromTotals } : {}),
        ...(v.sortOrder !== undefined ? { sort_order: v.sortOrder } : {}),
        ...(v.clientId ? { client_id: v.clientId } : {}),
      };
      return mapCategory(unwrap(await db.from('categories').insert(row).select(COLUMNS).single()) as Row);
    }),

    update: (id: string, patch: UpdateCategoryInput): Promise<Category> => guard(async () => {
      const v = updateCategorySchema.parse(patch);
      const map: Record<string, string> = { name: 'name', icon: 'icon', color: 'color', parentId: 'parent_id', excludeFromTotals: 'exclude_from_totals', isActive: 'is_active', sortOrder: 'sort_order' };
      const row: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) if (val !== undefined && map[k]) row[map[k]] = val;
      return mapCategory(unwrap(await db.from('categories').update(row).eq('id', id).is('deleted_at', null).select(COLUMNS).single()) as Row);
    }),

    /** hide from pickers; history is untouched */
    deactivate: (id: string): Promise<Category> => guard(async () =>
      mapCategory(unwrap(await db.from('categories').update({ is_active: false }).eq('id', id).select(COLUMNS).single()) as Row)),

    /** moves every transaction of `from` into `into`, then removes `from` (server-side, atomic) */
    merge: (from: string, into: string): Promise<void> => guard(async () => { await callRpc(db, 'merge_categories', { p_from: from, p_into: into }); }),
  };
}
export type CategoriesRepo = ReturnType<typeof createCategoriesRepo>;
