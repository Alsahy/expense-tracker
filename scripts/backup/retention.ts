import { parseStamp } from './format';

export interface RetentionPlan { keep: string[]; remove: string[] }

/** keep the newest `keepDaily` files, remove the rest. Names that are not daily backups are never touched. */
export function planDailyRetention(names: string[], keepDaily = 30): RetentionPlan {
  const daily = names.filter((n) => parseStamp(n)).sort().reverse();
  return { keep: daily.slice(0, keepDaily), remove: daily.slice(keepDaily) };
}

/** a permanent monthly copy exists for this month? (names like backup-2026-11.json) */
export const monthlyExists = (monthlyNames: string[], d: Date): boolean => {
  const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  return monthlyNames.includes(`backup-${key}.json`);
};
