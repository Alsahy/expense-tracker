import { z } from 'zod';
import { isValidTimeZone } from '../dates';
import { color, currencyCode, isoDate, name, rate, signedMinor, uuid } from './common';

// ---------------------------------------------------------------- accounts ---
export const ACCOUNT_TYPES = ['cash', 'wallet', 'card', 'bank', 'prepaid', 'savings_circle', 'custody', 'other'] as const;
export const accountType = z.enum(ACCOUNT_TYPES, { errorMap: () => ({ message: 'نوع المصدر غير معروف' }) });

export const createAccountSchema = z.object({
  clientId: uuid.optional(),
  name,
  type: accountType,
  /** id of a user-defined type; the account is then stored with type = 'other' */
  typeId: uuid.nullish(),
  currencyCode,
  openingBalanceMinor: signedMinor.default(0),
  icon: z.string().max(50).optional(),
  color: color.optional(),
  sortOrder: z.number().int().optional(),
});
export type CreateAccountInput = z.input<typeof createAccountSchema>;
export type CreateAccountData = z.output<typeof createAccountSchema>;

/**
 * The currency may be sent, but the database refuses it with `account_currency_locked`
 * as soon as the account has any transaction (the UI also disables the field).
 */
export const updateAccountSchema = z.object({
  name: name.optional(),
  type: accountType.optional(),
  typeId: uuid.nullable().optional(),
  currencyCode: currencyCode.optional(),
  openingBalanceMinor: signedMinor.optional(),
  icon: z.string().max(50).nullable().optional(),
  color: color.nullable().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
}).strict({ message: 'فيه حقل مش مسموح بتعديله' })
  .refine((v) => Object.keys(v).length > 0, 'مفيش أي تعديل');
export type UpdateAccountInput = z.input<typeof updateAccountSchema>;

// ------------------------------------------------------ custom account types ---
export const createAccountTypeSchema = z.object({
  clientId: uuid.optional(),
  name,
  icon: z.string().max(50).optional(),
});
export type CreateAccountTypeInput = z.input<typeof createAccountTypeSchema>;
export const updateAccountTypeSchema = z.object({
  name: name.optional(),
  icon: z.string().max(50).nullable().optional(),
}).strict().refine((v) => Object.keys(v).length > 0, 'مفيش أي تعديل');
export type UpdateAccountTypeInput = z.input<typeof updateAccountTypeSchema>;

// -------------------------------------------------------------- categories ---
export const CATEGORY_KINDS = ['expense', 'income'] as const;
export const categoryKind = z.enum(CATEGORY_KINDS, { errorMap: () => ({ message: 'نوع الفئة لازم يكون دخل أو مصروف' }) });

export const createCategorySchema = z.object({
  clientId: uuid.optional(),
  name,
  kind: categoryKind,
  icon: z.string().max(50).optional(),
  color: color.optional(),
  parentId: uuid.nullable().optional(),
  excludeFromTotals: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
});
export type CreateCategoryInput = z.input<typeof createCategorySchema>;

export const updateCategorySchema = z.object({
  name: name.optional(),
  icon: z.string().max(50).nullable().optional(),
  color: color.nullable().optional(),
  parentId: uuid.nullable().optional(),
  excludeFromTotals: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
}).strict({ message: 'مينفعش تعدّل نوع الفئة أو أي حقل غير مسموح' })
  .refine((v) => Object.keys(v).length > 0, 'مفيش أي تعديل');
export type UpdateCategoryInput = z.input<typeof updateCategorySchema>;

// ---------------------------------------------------------- exchange rates ---
export const exchangeRateInputSchema = z.object({
  from: currencyCode,
  to: currencyCode,
  rate,
  effectiveDate: isoDate.optional(),
  source: z.enum(['manual', 'api']).default('manual'),
}).refine((v) => v.from !== v.to, { path: ['to'], message: 'العملتين لازم يكونوا مختلفين' });
export type ExchangeRateInput = z.input<typeof exchangeRateInputSchema>;

// ---------------------------------------------------------------- settings ---
export const updateSettingsSchema = z.object({
  baseCurrency: currencyCode.optional(),
  timezone: z.string().refine(isValidTimeZone, 'المنطقة الزمنية غير صحيحة').optional(),
  displayPrefs: z.record(z.unknown()).optional(),
}).strict().refine((v) => Object.keys(v).length > 0, 'مفيش أي تعديل');
export type UpdateSettingsInput = z.input<typeof updateSettingsSchema>;
