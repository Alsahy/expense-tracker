import { z } from 'zod';
import { normalizeAmountInput } from '../money/minor';

export const email = z
  .string({ required_error: 'الإيميل مطلوب' })
  .transform((s) => s.trim().toLowerCase())
  .pipe(z.string().email('الإيميل غير صحيح').max(254, 'الإيميل طويل'));

// bcrypt (used by Supabase) only looks at the first 72 bytes
export const password = z
  .string({ required_error: 'كلمة السر مطلوبة' })
  .min(8, 'كلمة السر لازم تكون 8 حروف على الأقل')
  .max(72, 'كلمة السر طويلة (الحد الأقصى 72 حرف)');

/** the 6-digit code from the e-mail; Arabic-Indic digits and spaces are accepted */
export const otpCode = z
  .string({ required_error: 'الكود مطلوب' })
  .transform((s) => normalizeAmountInput(s))
  .pipe(z.string().regex(/^\d{6}$/, 'الكود لازم يكون 6 أرقام'));

export const signInPasswordSchema = z.object({ email, password: z.string().min(1, 'كلمة السر مطلوبة') });
export const signUpSchema = z.object({ email, password });
export const requestCodeSchema = z.object({ email });
export const verifyCodeSchema = z.object({ email, token: otpCode });
export const updatePasswordSchema = z.object({ password });
