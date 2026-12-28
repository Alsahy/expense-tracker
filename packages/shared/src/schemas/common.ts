import { z } from 'zod';
import { isRealIsoDate } from '../dates';
import { normalizeAmountInput, normalizeRate } from '../money';

// Arabic messages live next to the rules, so zodToAppError() can show the first one as-is.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const uuid = z
  .string({ required_error: 'المعرّف مطلوب', invalid_type_error: 'المعرّف غير صالح' })
  .regex(UUID_RE, 'المعرّف غير صالح');

export const isoDate = z
  .string({ required_error: 'التاريخ مطلوب', invalid_type_error: 'التاريخ غير صالح' })
  .refine(isRealIsoDate, 'التاريخ غير صالح (الصيغة المطلوبة YYYY-MM-DD)')
  .refine((s) => s >= '1990-01-01' && s <= '2100-12-31', 'التاريخ بعيد جدًا');

export const currencyCode = z
  .string({ required_error: 'العملة مطلوبة', invalid_type_error: 'العملة غير صالحة' })
  .regex(/^[A-Z]{3}$/, 'كود العملة لازم يكون 3 حروف كبيرة مثل EGP');

const minorBase = z.number({ required_error: 'المبلغ مطلوب', invalid_type_error: 'المبلغ لازم يكون رقم' })
  .int('المبلغ لازم يكون عدد صحيح بأصغر وحدة للعملة (مثلًا قروش)')
  .safe('المبلغ كبير أكتر من اللازم');

/** amount > 0 in minor units */
export const positiveMinor = minorBase.positive('المبلغ لازم يكون أكبر من صفر');
/** amount >= 0 (fees) */
export const nonNegativeMinor = minorBase.nonnegative('المبلغ مينفعش يكون سالب');
/** any integer (opening balances can be negative) */
export const signedMinor = minorBase;

/** exchange rate: number or numeric string, must be > 0; output is the normalised 10-decimals string */
export const rate = z
  .union([z.number({ invalid_type_error: 'سعر الصرف لازم يكون رقم' }), z.string({ invalid_type_error: 'سعر الصرف لازم يكون رقم' })])
  .superRefine((v, ctx) => {
    try {
      normalizeRate(typeof v === 'string' ? normalizeAmountInput(v) : v);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'سعر الصرف لازم يكون رقم أكبر من صفر' });
    }
  })
  .transform((v) => normalizeRate(typeof v === 'string' ? normalizeAmountInput(v) : v));

export const note = z
  .string({ invalid_type_error: 'الملاحظة لازم تكون نص' })
  .max(2000, 'الملاحظة طويلة (الحد الأقصى 2000 حرف)')
  .transform((s) => s.trim());

export const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'اللون لازم يكون بصيغة #RRGGBB');

export const name = z
  .string({ required_error: 'الاسم مطلوب', invalid_type_error: 'الاسم غير صالح' })
  .transform((s) => s.trim())
  .pipe(z.string().min(1, 'الاسم مطلوب').max(100, 'الاسم طويل (الحد الأقصى 100 حرف)'));
