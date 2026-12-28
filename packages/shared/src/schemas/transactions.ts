import { z } from 'zod';
import type { CurrencyRegistry } from '../money/currency';
import { convertMinor } from '../money/convert';
import { fromMinor, sumMinor } from '../money/minor';
import { currencyCode, isoDate, nonNegativeMinor, note, positiveMinor, rate, uuid } from './common';

// =============================================================================
// Transactions.  Two layers:
//   1. static schemas      - shape rules that need no other data
//   2. makeXxxSchema(ctx)  - the same schemas + rules that need the user's accounts
//                            (currency match, cross-currency transfer, split totals)
// The database enforces every one of these rules again (triggers/RPCs); the
// client-side check only gives an immediate, specific Arabic message.
// =============================================================================

export interface AccountInfo { currencyCode: string }

export interface TransactionContext {
  /** the user's accounts by id (active ones; archived accounts may be included) */
  accounts: ReadonlyMap<string, AccountInfo>;
  baseCurrency: string;
  registry: CurrencyRegistry;
  /**
   * Rate lookup (e.g. from the local rates cache). When provided, a foreign-currency
   * transaction without an explicit fxRateToBase and without a known rate is rejected
   * immediately instead of waiting for the server's `fx_rate_missing`.
   */
  getRate?: (from: string, to: string, date: string | undefined) => string | number | undefined;
}

export const TRANSACTION_KINDS = ['income', 'expense', 'transfer'] as const;

// ------------------------------------------------------------ static shapes ---
const commonFields = {
  clientId: uuid,                                   // idempotency key (offline retries)
  accountId: uuid,
  amountMinor: positiveMinor,
  currencyCode: currencyCode.optional(),            // optional: must equal the account currency
  occurredOn: isoDate.optional(),                   // default: today in the user's time zone
  note: note.nullish(),
  fxRateToBase: rate.optional(),                    // optional manual override
};

const cashFlowShape = z.object({
  ...commonFields,
  kind: z.enum(['income', 'expense'], { errorMap: () => ({ message: 'نوع المعاملة غير صحيح' }) }),
  categoryId: uuid.nullish(),
});

const transferShape = z.object({
  ...commonFields,
  kind: z.literal('transfer'),
  toAccountId: uuid,
  toAmountMinor: positiveMinor.optional(),
  feeMinor: nonNegativeMinor.optional(),
  categoryId: z.null({ invalid_type_error: 'التحويل ملوش فئة' }).optional(),
});

export const createTransactionInputSchema = z
  .discriminatedUnion('kind', [cashFlowShape, transferShape], {
    errorMap: () => ({ message: 'نوع المعاملة لازم يكون دخل أو مصروف أو تحويل' }),
  })
  .superRefine((v, c) => {
    if (v.kind === 'transfer' && v.accountId === v.toAccountId) {
      c.addIssue({ code: 'custom', path: ['toAccountId'], message: 'مينفعش تحوّل لنفس المصدر. اختار مصدر تاني.' });
    }
  });

export type CreateTransactionInput = z.input<typeof createTransactionInputSchema>;
export type CreateTransactionData = z.output<typeof createTransactionInputSchema>;

// ---------------------------------------------------- context-aware version ---
export function makeCreateTransactionSchema(ctx: TransactionContext) {
  return createTransactionInputSchema.superRefine((v, c) => {
    const acc = ctx.accounts.get(v.accountId);
    if (!acc) {
      c.addIssue({ code: 'custom', path: ['accountId'], message: 'المصدر مش موجود' });
      return;
    }
    if (v.currencyCode !== undefined && v.currencyCode !== acc.currencyCode) {
      c.addIssue({
        code: 'custom', path: ['currencyCode'],
        message: `عملة المعاملة (${v.currencyCode}) لازم تكون نفس عملة المصدر (${acc.currencyCode})`,
      });
    }

    // a foreign-currency transaction needs a rate (explicit, or one we already know)
    if (acc.currencyCode !== ctx.baseCurrency && v.fxRateToBase === undefined && ctx.getRate) {
      if (ctx.getRate(acc.currencyCode, ctx.baseCurrency, v.occurredOn) === undefined) {
        c.addIssue({
          code: 'custom', path: ['fxRateToBase'],
          message: `مفيش سعر صرف ${acc.currencyCode} ← ${ctx.baseCurrency}. أدخل السعر يدويًا.`,
        });
      }
    }

    if (v.kind === 'transfer') {
      const to = ctx.accounts.get(v.toAccountId);
      if (!to) {
        c.addIssue({ code: 'custom', path: ['toAccountId'], message: 'مصدر الاستلام مش موجود' });
        return;
      }
      if (to.currencyCode === acc.currencyCode) {
        if (v.toAmountMinor !== undefined && v.toAmountMinor !== v.amountMinor) {
          c.addIssue({
            code: 'custom', path: ['toAmountMinor'],
            message: 'في التحويل بنفس العملة المبلغ الداخل لازم يساوي الخارج. استخدم خانة العمولة للرسوم.',
          });
        }
      } else if (v.toAmountMinor === undefined) {
        c.addIssue({
          code: 'custom', path: ['toAmountMinor'],
          message: `التحويل من ${acc.currencyCode} إلى ${to.currencyCode} لازم تدخل فيه المبلغ اللي وصل فعليًا.`,
        });
      }
    }
  });
}

// ------------------------------------------------------------------- update ---
export const updateTransactionPatchSchema = z.object({
  accountId: uuid.optional(),
  toAccountId: uuid.nullable().optional(),
  amountMinor: positiveMinor.optional(),
  toAmountMinor: positiveMinor.nullable().optional(),
  feeMinor: nonNegativeMinor.optional(),
  categoryId: uuid.nullable().optional(),
  occurredOn: isoDate.optional(),
  note: note.nullable().optional(),
  fxRateToBase: rate.optional(),
  needsReview: z.boolean().optional(),
}).strict({ message: 'فيه حقل مش مسموح بتعديله' })
  .refine((v) => Object.keys(v).length > 0, 'مفيش أي تعديل');
export type UpdateTransactionPatch = z.input<typeof updateTransactionPatchSchema>;

// -------------------------------------------------------------------- split ---
const splitPart = z.object({
  accountId: uuid,
  amountMinor: positiveMinor,
  fxRateToBase: rate.optional(),
});

export const createSplitInputSchema = z.object({
  clientId: uuid,                                   // becomes the group_id
  kind: z.enum(['income', 'expense'], { errorMap: () => ({ message: 'التقسيم متاح للدخل والمصروف فقط' }) }),
  categoryId: uuid.nullish(),
  occurredOn: isoDate.optional(),
  note: note.nullish(),
  parts: z.array(splitPart, { required_error: 'أجزاء التقسيم مطلوبة' })
    .min(2, 'التقسيم لازم يكون على مصدرين على الأقل')
    .max(20, 'الحد الأقصى 20 جزء'),
  /** total in the SINGLE currency of all parts (exact match) */
  totalMinor: positiveMinor.optional(),
  /** total in the base currency (needed when parts have different currencies; tolerance = 1 minor unit per part) */
  totalBaseMinor: positiveMinor.optional(),
}).refine((v) => v.totalMinor !== undefined || v.totalBaseMinor !== undefined, {
  path: ['totalMinor'], message: 'لازم تحدد المبلغ الكلي عشان نتأكد إن مجموع الأجزاء مظبوط',
});

export type CreateSplitInput = z.input<typeof createSplitInputSchema>;
export type CreateSplitData = z.output<typeof createSplitInputSchema>;

export function makeCreateSplitSchema(ctx: TransactionContext) {
  return createSplitInputSchema.superRefine((v, c) => {
    const currencies = new Set<string>();
    const seen = new Set<string>();
    let allKnown = true;

    v.parts.forEach((p, i) => {
      const acc = ctx.accounts.get(p.accountId);
      if (!acc) {
        allKnown = false;
        c.addIssue({ code: 'custom', path: ['parts', i, 'accountId'], message: 'المصدر مش موجود' });
        return;
      }
      currencies.add(acc.currencyCode);
      if (seen.has(p.accountId)) {
        c.addIssue({ code: 'custom', path: ['parts', i, 'accountId'], message: 'نفس المصدر متكرر في التقسيم. ادمج الجزأين في جزء واحد.' });
      }
      seen.add(p.accountId);
    });
    if (!allKnown) return;

    // ---- total in the parts' own currency -----------------------------------
    if (v.totalMinor !== undefined) {
      if (currencies.size > 1) {
        c.addIssue({
          code: 'custom', path: ['totalMinor'],
          message: 'أجزاء التقسيم بعملات مختلفة. حدّد المبلغ الكلي بعملة الأساس (totalBaseMinor).',
        });
      } else {
        const [ccy] = [...currencies] as [string];
        const sum = sumMinor(v.parts.map((p) => p.amountMinor));
        if (sum !== v.totalMinor) {
          const d = ctx.registry.has(ccy) ? ctx.registry.digits(ccy) : 2;
          c.addIssue({
            code: 'custom', path: ['parts'],
            message: `مجموع الأجزاء (${fromMinor(sum, d)}) مش بيساوي المبلغ الكلي (${fromMinor(v.totalMinor, d)}).`,
          });
        }
      }
    }

    // ---- total in the base currency -----------------------------------------
    if (v.totalBaseMinor !== undefined) {
      const base = ctx.baseCurrency;
      const baseDigits = ctx.registry.digits(base);
      let sumBase = 0;
      let complete = true;
      v.parts.forEach((p, i) => {
        const ccy = ctx.accounts.get(p.accountId)!.currencyCode;
        const r = ccy === base ? 1 : (p.fxRateToBase ?? ctx.getRate?.(ccy, base, v.occurredOn));
        if (r === undefined) {
          complete = false;
          c.addIssue({
            code: 'custom', path: ['parts', i, 'fxRateToBase'],
            message: `سعر صرف ${ccy} ← ${base} مطلوب لمقارنة المجموع بعملة الأساس.`,
          });
          return;
        }
        sumBase += convertMinor(p.amountMinor, r, ctx.registry.digits(ccy), baseDigits);
      });
      if (complete && Math.abs(sumBase - v.totalBaseMinor) > v.parts.length) {
        c.addIssue({
          code: 'custom', path: ['parts'],
          message: `مجموع الأجزاء بعملة الأساس (${fromMinor(sumBase, baseDigits)} ${base}) مش بيساوي المبلغ الكلي (${fromMinor(v.totalBaseMinor, baseDigits)} ${base}).`,
        });
      }
    }
  });
}

// --------------------------------------------------------------- reconcile ---
export const reconcileSchema = z.object({
  accountId: uuid,
  actualMinor: z.number({ required_error: 'الرصيد الفعلي مطلوب' }).int().safe('المبلغ كبير أكتر من اللازم'),
  clientId: uuid.optional(),
  note: note.optional(),
  date: isoDate.optional(),
});
export type ReconcileInput = z.input<typeof reconcileSchema>;
