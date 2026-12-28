import { createContext, useContext, type ReactNode } from 'react';
import type { Repositories } from '@/api/repositories';

export interface AppServices {
  repos: Pick<Repositories, 'accounts' | 'accountTypes' | 'analytics' | 'backups' | 'categories' | 'transactions' | 'reports' | 'exchangeRates' | 'settings'>;
  newId: () => string;
  now: () => Date;
}
const Ctx = createContext<AppServices | null>(null);
export const ServicesProvider = ({ value, children }: { value: AppServices; children: ReactNode }) => <Ctx.Provider value={value}>{children}</Ctx.Provider>;
export function useServices(): AppServices {
  const v = useContext(Ctx);
  if (!v) throw new Error('ServicesProvider missing');
  return v;
}
export const defaultIds = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : '00000000-0000-4000-8000-' + Math.random().toString(16).slice(2).padEnd(12, '0').slice(0, 12));
