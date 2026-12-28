import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { clearPersisted, shouldPersist, startPersistence } from './persist';

const client = () => new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
const settle = () => new Promise((r) => setTimeout(r, 1200));   // the persister throttles its writes

describe('offline "last data" cache', () => {
  it('saves successful list data, restores it for the SAME user in a new session, never for another user, and is wiped on sign-out', async () => {
    const f = new IDBFactory();
    const a = client(); const stop = await startPersistence(a, 'userA', 'v1', f);
    a.setQueryData(['balances'], [{ accountId: 'x', balanceMinor: 123 }]); a.setQueryData(['tx', { from: 'd' }], [{ id: 't1' }]);
    a.setQueryData(['somethingElse'], 'not persisted');
    await settle(); stop();

    const b = client(); await startPersistence(b, 'userA', 'v1', f);
    expect(b.getQueryData(['balances'])).toEqual([{ accountId: 'x', balanceMinor: 123 }]);
    expect(b.getQueryData(['tx', { from: 'd' }])).toEqual([{ id: 't1' }]);
    expect(b.getQueryData(['somethingElse'])).toBeUndefined();

    const other = client(); await startPersistence(other, 'userB', 'v1', f);
    expect(other.getQueryData(['balances'])).toBeUndefined();                     // another account on the same phone sees nothing

    const newBuild = client(); await startPersistence(newBuild, 'userA', 'v2', f);  // app update with a different data shape: cache dropped
    expect(newBuild.getQueryData(['balances'])).toBeUndefined();

    await clearPersisted('userA', f);
    const c = client(); await startPersistence(c, 'userA', 'v1', f);
    expect(c.getQueryData(['balances'])).toBeUndefined();
  });

  it('only successful, whitelisted queries are kept', () => {
    expect(shouldPersist({ queryKey: ['tx', {}], state: { status: 'success' } } as never)).toBe(true);
    expect(shouldPersist({ queryKey: ['tx', {}], state: { status: 'error' } } as never)).toBe(false);
    expect(shouldPersist({ queryKey: ['auth'], state: { status: 'success' } } as never)).toBe(false);
  });

  it('REGRESSION (found by the e2e suite): sign-out while a throttled save is still pending must not resurrect the previous user\'s data', async () => {
    const f = new IDBFactory();
    const a = client(); const stop = await startPersistence(a, 'userA', 'v1', f);
    a.setQueryData(['tx', { from: 'd' }], [{ id: 'secret-note' }]);              // a save is now scheduled (throttled)
    stop(); await clearPersisted('userA', f); a.clear();                           // exactly what the sign-out button does
    await settle();                                                                // the scheduled save fires here
    const again = client(); await startPersistence(again, 'userA', 'v1', f);
    expect(again.getQueryData(['tx', { from: 'd' }])).toBeUndefined();
  });
});
