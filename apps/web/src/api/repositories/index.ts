import type { Db } from './base';
import { createAccountsRepo } from './accounts';
import { createAccountTypesRepo } from './accountTypes';
import { createAnalyticsRepo } from './analytics';
import { createBackupsRepo } from './backups';
import { createCategoriesRepo } from './categories';
import { createExchangeRatesRepo } from './exchangeRates';
import { createReportsRepo } from './reports';
import { createSettingsRepo } from './settings';
import { createTransactionsRepo } from './transactions';

export * from './base';
export * from './accounts';
export * from './accountTypes';
export * from './analytics';
export * from './backups';
export * from './categories';
export * from './transactions';
export * from './reports';
export * from './exchangeRates';
export * from './settings';

/** all repositories on one client (the client is injected: easy to mock in tests) */
export const createRepositories = (db: Db) => ({
  accounts: createAccountsRepo(db), accountTypes: createAccountTypesRepo(db), analytics: createAnalyticsRepo(db), backups: createBackupsRepo(db), categories: createCategoriesRepo(db), transactions: createTransactionsRepo(db),
  reports: createReportsRepo(db), exchangeRates: createExchangeRatesRepo(db), settings: createSettingsRepo(db),
});
export type Repositories = ReturnType<typeof createRepositories>;
