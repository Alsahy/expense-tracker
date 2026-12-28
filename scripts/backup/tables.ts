/** Tables that are DUMPED (everything) vs RESTORED (user-owned data only; same order as app_private.bk_tables() in SQL). */
export const RESTORE_TABLES = ['user_settings', 'account_types', 'user_currencies', 'accounts', 'categories', 'exchange_rates', 'category_budgets', 'transactions'] as const;
/** dumped for completeness / forensics, never restored */
export const REFERENCE_TABLES = ['currencies', 'audit_log', 'backups_meta'] as const;
export const DUMP_TABLES: readonly string[] = [...RESTORE_TABLES, ...REFERENCE_TABLES];

/** stable row order (so two dumps of the same data are byte-identical) */
export const ORDER_BY: Record<string, string[]> = {
  user_settings: ['user_id'], user_currencies: ['user_id', 'currency_code'], currencies: ['code'], audit_log: ['id'],
};
export const orderFor = (t: string): string[] => ORDER_BY[t] ?? ['id'];
