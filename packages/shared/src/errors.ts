// =============================================================================
// Unified error handling. Every layer throws AppError; the UI only needs
// `error.messageAr` (user-facing, Arabic) and `error.code` / `error.retryable`.
// Database business-rule errors carry a stable prefix ("currency_mismatch: ...")
// raised by the SQL triggers/RPCs - mapPostgrestError() turns them into codes.
// =============================================================================
import { ZodError } from 'zod';

export const ERROR_CODES = [
  // generic
  'validation', 'network', 'unauthorized', 'forbidden', 'not_found', 'duplicate', 'reference',
  'conflict', 'config', 'unknown',
  // raised by the database (prefix of the message)
  'fx_rate_missing', 'currency_mismatch', 'currency_inactive', 'base_currency_inactive',
  'base_currency_immutable', 'unknown_currency', 'account_currency_locked',
  'account_has_transactions', 'account_not_found', 'to_account_not_found',
  'category_has_transactions', 'category_is_system', 'category_kind_mismatch',
  'category_not_found', 'category_merge_invalid', 'category_missing',
  'transaction_not_found', 'transfer_amount_mismatch', 'to_amount_required',
  'split_total_mismatch', 'split_currency_mixed', 'split_parts_invalid',
  'split_group_inconsistent', 'split_kind_invalid', 'client_id_required',
  'user_id_immutable', 'not_authenticated',
  'invalid_range', 'budget_category_invalid', 'amount_invalid',
  'base_currency_locked', 'account_type_in_use', 'currency_in_use', 'base_currency_cannot_disable',
  // backup / restore
  'stage_not_found', 'stage_not_ready', 'stage_incomplete', 'safety_backup_required', 'restore_conflict',
  // auth
  'invalid_credentials', 'email_not_confirmed', 'otp_expired', 'rate_limited',
  'weak_password', 'user_exists', 'sign_out_blocked',
  // client-side money / rates
  'invalid_amount', 'amount_too_precise', 'amount_too_large', 'rate_provider_failed',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const MESSAGES_AR: Record<ErrorCode, string> = {
  validation: 'في بيانات غير صحيحة، راجعها وحاول مرة تانية.',
  network: 'تعذّر الاتصال بالسيرفر. اتأكد من الإنترنت وحاول مرة تانية.',
  unauthorized: 'انتهت الجلسة. سجّل الدخول من جديد.',
  forbidden: 'مش مسموح لك بتنفيذ العملية دي.',
  not_found: 'العنصر المطلوب مش موجود.',
  duplicate: 'العنصر ده موجود قبل كده (الاسم مكرر).',
  reference: 'العنصر مرتبط ببيانات تانية، فمينفعش يتغيّر أو يتحذف بالشكل ده.',
  conflict: 'البيانات اتغيّرت من جهاز تاني. راجع آخر نسخة وحاول مرة تانية.',
  config: 'إعدادات التطبيق ناقصة أو غير صحيحة.',
  unknown: 'حصلت مشكلة غير متوقعة. حاول مرة تانية.',

  fx_rate_missing: 'مفيش سعر صرف متاح للعملة دي في التاريخ ده. أدخل السعر يدويًا وحاول تاني.',
  currency_mismatch: 'عملة المعاملة لازم تكون نفس عملة المصدر.',
  currency_inactive: 'العملة دي غير مفعّلة.',
  base_currency_inactive: 'عملة الأساس لازم تكون عملة مفعّلة.',
  base_currency_immutable: 'مينفعش تغيّر عملة الأساس لمعاملة اتسجلت.',
  unknown_currency: 'عملة غير معروفة.',
  account_currency_locked: 'مينفعش تغيّر عملة مصدر عليه معاملات.',
  stage_not_found: 'الاسترجاع ده مش موجود أو انتهت صلاحيته. ابدأ من الأول.',
  stage_not_ready: 'الاسترجاع ده مش جاهز أو اتنفّذ قبل كده.',
  stage_incomplete: 'ملف النسخة ناقص أو متقطع. ارفعه تاني.',
  safety_backup_required: 'لازم تاخد نسخة أمان حديثة قبل الاسترجاع (والبيانات ماتتغيّرش بعدها).',
  restore_conflict: 'فيه بيانات حالية بنفس الاسم بتتعارض مع النسخة. استخدم الاسترجاع الكامل أو غيّر الاسم الأول.',
  invalid_range: 'الفترة غير صحيحة: البداية لازم تسبق النهاية، وبحد أقصى 10 سنين.',
  budget_category_invalid: 'الميزانية متاحة لفئات المصروف العادية بس.',
  amount_invalid: 'المبلغ غير صحيح.',
  base_currency_locked: 'مينفعش تغيّر عملة الأساس بعد أول معاملة.',
  account_type_in_use: 'النوع ده مستخدم في مصادر. انقلها لنوع تاني الأول.',
  currency_in_use: 'العملة دي مستخدمة في مصدر. أرشف المصدر أو غيّر عملته الأول.',
  base_currency_cannot_disable: 'مينفعش تعطّل عملة الأساس.',
  account_has_transactions: 'المصدر ده عليه معاملات، فعطّله (أرشفة) بدل ما تحذفه.',
  account_not_found: 'المصدر مش موجود.',
  to_account_not_found: 'مصدر الاستلام مش موجود.',
  category_has_transactions: 'الفئة دي عليها معاملات. عطّلها أو ادمجها مع فئة تانية بدل الحذف.',
  category_is_system: 'دي فئة أساسية في النظام. تقدر تعطّلها لكن مش تحذفها.',
  category_kind_mismatch: 'نوع الفئة (دخل/مصروف) مش مطابق لنوع المعاملة.',
  category_not_found: 'الفئة مش موجودة.',
  category_merge_invalid: 'الدمج لازم يكون بين فئتين مختلفتين من نفس النوع.',
  category_missing: 'فئات النظام الأساسية ناقصة. جرّب تعيد تحميل التطبيق.',
  transaction_not_found: 'المعاملة مش موجودة أو اتحذفت.',
  transfer_amount_mismatch: 'في التحويل بنفس العملة المبلغ الداخل لازم يساوي الخارج. استخدم خانة العمولة للرسوم.',
  to_amount_required: 'التحويل بين عملتين مختلفتين لازم تدخل فيه المبلغ اللي وصل فعليًا.',
  split_total_mismatch: 'مجموع الأجزاء مش بيساوي المبلغ الكلي.',
  split_currency_mixed: 'أجزاء التقسيم بعملات مختلفة. حدّد المبلغ الكلي بعملة الأساس.',
  split_parts_invalid: 'التقسيم لازم يكون على مصدرين على الأقل (وحد أقصى 20).',
  split_group_inconsistent: 'كل أجزاء المعاملة المقسمة لازم تكون بنفس التاريخ والفئة. عدّل المجموعة كلها مرة واحدة.',
  split_kind_invalid: 'التقسيم متاح للدخل والمصروف فقط.',
  client_id_required: 'معرّف العملية مفقود (خطأ داخلي في التطبيق).',
  user_id_immutable: 'مينفعش تغيّر صاحب البيانات.',
  not_authenticated: 'لازم تسجّل الدخول الأول.',

  invalid_credentials: 'الإيميل أو كلمة السر غير صحيحة.',
  email_not_confirmed: 'الإيميل لسه ما اتأكدش. افتح رسالة التأكيد في بريدك.',
  otp_expired: 'الكود غير صحيح أو انتهت صلاحيته. اطلب كود جديد.',
  rate_limited: 'طلبات كتير في وقت قصير. استنى شوية وحاول تاني.',
  weak_password: 'كلمة السر ضعيفة. استخدم 8 حروف على الأقل.',
  user_exists: 'الإيميل ده مسجّل قبل كده. جرّب تسجيل الدخول.',
  sign_out_blocked: 'فيه عمليات لسه ما اتزامنتش. استنى المزامنة، أو أكّد الخروج وهتضيع العمليات دي.',

  invalid_amount: 'المبلغ غير صالح.',
  amount_too_precise: 'المبلغ فيه كسور أكتر من المسموح للعملة دي.',
  amount_too_large: 'المبلغ كبير أكتر من اللازم.',
  rate_provider_failed: 'تعذّر جلب أسعار الصرف تلقائيًا. هنستخدم آخر أسعار محفوظة.',
};

export interface AppErrorInit {
  message?: string;
  messageAr?: string;
  retryable?: boolean;
  details?: unknown;
  cause?: unknown;
}

const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['network', 'rate_limited', 'rate_provider_failed']);

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly messageAr: string;
  readonly retryable: boolean;
  readonly details: unknown;

  constructor(code: ErrorCode, init: AppErrorInit = {}) {
    super(init.message ? `${code}: ${init.message}` : code, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'AppError';
    this.code = code;
    this.messageAr = init.messageAr ?? MESSAGES_AR[code];
    this.retryable = init.retryable ?? RETRYABLE.has(code);
    this.details = init.details;
  }

  static is(e: unknown, code?: ErrorCode): e is AppError {
    return e instanceof AppError && (code === undefined || e.code === code);
  }
}

const KNOWN = new Set<string>(ERROR_CODES);

const NETWORK_RE = /(failed to fetch|fetch failed|networkerror|network request failed|load failed|econnrefused|econnreset|enotfound|etimedout|timeout|timed out|aborterror|offline)/i;

export function looksLikeNetworkError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const o = e as { message?: unknown; name?: unknown; status?: unknown };
  const msg = `${typeof o.name === 'string' ? o.name : ''} ${typeof o.message === 'string' ? o.message : ''}`;
  return NETWORK_RE.test(msg) || o.status === 0 || /AuthRetryableFetchError/.test(String(o.name ?? ''));
}

export interface PostgrestLikeError {
  code?: string | null;
  message?: string | null;
  details?: string | null;
  hint?: string | null;
}

/** Map a PostgREST / database error to an AppError. */
export function mapPostgrestError(err: PostgrestLikeError | null | undefined): AppError {
  const message = err?.message ?? '';
  const sqlstate = err?.code ?? '';

  // 1) our own machine-readable prefix:  "currency_mismatch: ..."
  const prefix = /^([a-z][a-z0-9_]*):/.exec(message)?.[1];
  if (prefix && KNOWN.has(prefix)) {
    return new AppError(prefix as ErrorCode, { message, details: err, cause: err });
  }

  // 2) connectivity
  if (looksLikeNetworkError(err)) return new AppError('network', { message, details: err, cause: err });

  // 3) SQLSTATE / PostgREST codes
  switch (sqlstate) {
    case '23505': return new AppError('duplicate', { message, details: err, cause: err });
    case '23503': return new AppError('reference', { message, details: err, cause: err });
    case '23514':
    case '23502':
    case '22P02':
    case '22007':
    case '22023': return new AppError('validation', { message, details: err, cause: err });
    case '42501': return new AppError('forbidden', { message, details: err, cause: err });
    case '28000': return new AppError('not_authenticated', { message, details: err, cause: err });
    case 'P0002':
    case 'PGRST116': return new AppError('not_found', { message, details: err, cause: err });
    case 'PGRST301':
    case 'PGRST302': return new AppError('unauthorized', { message, details: err, cause: err });
    default: break;
  }
  if (/jwt (expired|invalid)|invalid jwt/i.test(message)) {
    return new AppError('unauthorized', { message, details: err, cause: err });
  }
  return new AppError('unknown', { message: message || 'unknown database error', details: err, cause: err });
}

export interface AuthLikeError {
  code?: string | null;
  status?: number | null;
  message?: string | null;
  name?: string | null;
}

/** Map a supabase-js Auth error to an AppError. */
export function mapAuthError(err: AuthLikeError | null | undefined): AppError {
  const code = err?.code ?? '';
  const message = err?.message ?? '';
  const wrap = (c: ErrorCode) => new AppError(c, { message, details: err, cause: err });

  if (looksLikeNetworkError(err)) return wrap('network');
  switch (code) {
    case 'invalid_credentials': return wrap('invalid_credentials');
    case 'email_not_confirmed': return wrap('email_not_confirmed');
    case 'otp_expired': return wrap('otp_expired');
    case 'weak_password': return wrap('weak_password');
    case 'user_already_exists':
    case 'email_exists': return wrap('user_exists');
    case 'over_request_rate_limit':
    case 'over_email_send_rate_limit':
    case 'over_sms_send_rate_limit': return wrap('rate_limited');
    case 'signup_disabled':
    case 'email_provider_disabled': return wrap('forbidden');
    case 'session_not_found':
    case 'refresh_token_not_found':
    case 'refresh_token_already_used':
    case 'bad_jwt': return wrap('unauthorized');
    case 'validation_failed': return wrap('validation');
    default: break;
  }
  if (err?.status === 429) return wrap('rate_limited');
  if (err?.status === 401) return wrap('unauthorized');
  if (/invalid login credentials/i.test(message)) return wrap('invalid_credentials');
  if (/token has expired|otp.*expired|invalid.*token/i.test(message)) return wrap('otp_expired');
  return wrap('unknown');
}

export interface ValidationIssue { path: string; message: string }

export function zodToAppError(e: ZodError): AppError {
  const issues: ValidationIssue[] = e.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  const first = issues[0];
  return new AppError('validation', {
    message: issues.map((i) => `${i.path || '(root)'}: ${i.message}`).join('; '),
    messageAr: first ? first.message : MESSAGES_AR.validation,
    details: { issues },
    cause: e,
  });
}

/** Normalise anything that was thrown into an AppError. */
export function toAppError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  if (e instanceof ZodError) return zodToAppError(e);
  if (e && typeof e === 'object') {
    const o = e as PostgrestLikeError & AuthLikeError;
    if (looksLikeNetworkError(o)) return new AppError('network', { message: o.message ?? undefined, cause: e });
    if (typeof o.message === 'string' || typeof o.code === 'string') return mapPostgrestError(o);
  }
  return new AppError('unknown', { message: e instanceof Error ? e.message : String(e), cause: e });
}

export const validationIssues = (e: unknown): ValidationIssue[] =>
  AppError.is(e, 'validation') && e.details && typeof e.details === 'object' && 'issues' in e.details
    ? ((e.details as { issues: ValidationIssue[] }).issues)
    : [];
