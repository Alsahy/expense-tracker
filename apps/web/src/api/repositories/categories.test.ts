import { describe, expect, it } from 'vitest';
import { AppError } from '@expense/shared';
import { createMockDb, fail, ok } from '../testing/mockSupabase';
import { createCategoriesRepo } from './categories';

const row = (o: Record<string, unknown> = {}) => ({
  id: 'c1', name: 'مواصلات', kind: 'expense', icon: null, color: null, parent_id: null, is_active: true, sort_order: 1,
  exclude_from_totals: false, is_system: false, system_key: null, version: 2, ...o,
});

describe('categories repository', () => {
  it('list filters by kind and activity', async () => {
    const m = createMockDb(); m.queue('categories', ok([row()]));
    const [c] = await createCategoriesRepo(m.db).list({ kind: 'expense' });
    expect(c).toMatchObject({ id: 'c1', parentId: null, excludeFromTotals: false, isSystem: false });
    const ch = m.chains[0]!;
    expect(ch.has('eq', ['kind', 'expense'])).toBe(true);
    expect(ch.has('eq', ['is_active', true])).toBe(true);
    expect(ch.has('is', ['deleted_at', null])).toBe(true);
  });

  it('create validates kind (a category is income or expense, never transfer)', async () => {
    const m = createMockDb();
    const err = await createCategoriesRepo(m.db).create({ name: 'x', kind: 'transfer' as never }).catch((e) => e);
    expect(AppError.is(err, 'validation')).toBe(true);
    expect(m.chains).toHaveLength(0);
  });

  it('create maps columns', async () => {
    const m = createMockDb(); m.queue('categories', ok(row({ name: 'قهوة' })));
    await createCategoriesRepo(m.db).create({ name: 'قهوة', kind: 'expense', parentId: '00000000-0000-4000-8000-000000000005', excludeFromTotals: true });
    expect(m.chains[0]!.args('insert')![0]).toEqual({
      name: 'قهوة', kind: 'expense', icon: null, color: null, parent_id: '00000000-0000-4000-8000-000000000005', exclude_from_totals: true,
    });
  });

  it('update refuses to change the kind', async () => {
    const m = createMockDb();
    const err = await createCategoriesRepo(m.db).update('c1', { kind: 'income' } as never).catch((e) => e);
    expect(AppError.is(err, 'validation')).toBe(true);
  });

  it('update maps fields', async () => {
    const m = createMockDb(); m.queue('categories', ok(row()));
    await createCategoriesRepo(m.db).update('c1', { name: 'مواصلات 2', excludeFromTotals: true });
    expect(m.chains[0]!.args('update')![0]).toEqual({ name: 'مواصلات 2', exclude_from_totals: true });
  });

  it('system category protection comes from the DB', async () => {
    const m = createMockDb(); m.queue('categories', fail('category_is_system: fees'));
    const err = await createCategoriesRepo(m.db).update('c1', { name: 'x' }).catch((e) => e);
    expect(AppError.is(err, 'category_is_system')).toBe(true);
  });

  it('deactivate hides without deleting', async () => {
    const m = createMockDb(); m.queue('categories', ok(row({ is_active: false })));
    expect((await createCategoriesRepo(m.db).deactivate('c1')).isActive).toBe(false);
    expect(m.chains[0]!.args('update')![0]).toEqual({ is_active: false });
  });

  it('merge calls the atomic RPC; invalid merge error is mapped', async () => {
    const m = createMockDb(); m.onRpc('merge_categories', ok(3));
    await createCategoriesRepo(m.db).merge('a', 'b');
    expect(m.lastRpc('merge_categories')!.args).toEqual({ p_from: 'a', p_into: 'b' });

    const m2 = createMockDb(); m2.onRpc('merge_categories', fail('category_merge_invalid: kinds differ'));
    expect(AppError.is(await createCategoriesRepo(m2.db).merge('a', 'b').catch((e) => e), 'category_merge_invalid')).toBe(true);
  });
});
