import { AppError } from '../errors';

export interface CurrencyMeta {
  code: string;
  nameAr: string;
  symbol: string;
  /** number of decimals of the minor unit: EGP/USD = 2, KWD = 3, JPY = 0 */
  minorUnitDigits: number;
  isActive: boolean;
}

/** Same seed as supabase/migrations/…100100_reference_currencies.sql (offline fallback + tests). */
export const SEED_CURRENCIES: readonly CurrencyMeta[] = [
  { code: 'EGP', nameAr: 'جنيه مصري',     symbol: 'ج.م', minorUnitDigits: 2, isActive: true },
  { code: 'USD', nameAr: 'دولار أمريكي',   symbol: '$',    minorUnitDigits: 2, isActive: true },
  { code: 'SAR', nameAr: 'ريال سعودي',    symbol: 'ر.س', minorUnitDigits: 2, isActive: true },
  { code: 'EUR', nameAr: 'يورو',          symbol: '€',    minorUnitDigits: 2, isActive: true },
  { code: 'AED', nameAr: 'درهم إماراتي',  symbol: 'د.إ', minorUnitDigits: 2, isActive: true },
  { code: 'KWD', nameAr: 'دينار كويتي',   symbol: 'د.ك', minorUnitDigits: 3, isActive: true },
  { code: 'GBP', nameAr: 'جنيه إسترليني', symbol: '£',    minorUnitDigits: 2, isActive: true },
  { code: 'JPY', nameAr: 'ين ياباني',     symbol: '¥',    minorUnitDigits: 0, isActive: false },
  { code: 'TRY', nameAr: 'ليرة تركية',    symbol: 'ل.ت',  minorUnitDigits: 2, isActive: true },
  { code: 'JOD', nameAr: 'دينار أردني',   symbol: 'د.أ',  minorUnitDigits: 3, isActive: true },
  { code: 'QAR', nameAr: 'ريال قطري',     symbol: 'ر.ق',  minorUnitDigits: 2, isActive: true },
  { code: 'BHD', nameAr: 'دينار بحريني',  symbol: 'د.ب',  minorUnitDigits: 3, isActive: true },
  { code: 'OMR', nameAr: 'ريال عماني',    symbol: 'ر.ع',  minorUnitDigits: 3, isActive: true },
  { code: 'MAD', nameAr: 'درهم مغربي',    symbol: 'د.م',  minorUnitDigits: 2, isActive: true },
  { code: 'TND', nameAr: 'دينار تونسي',   symbol: 'د.ت',  minorUnitDigits: 3, isActive: true },
  { code: 'LYD', nameAr: 'دينار ليبي',    symbol: 'د.ل',  minorUnitDigits: 3, isActive: true },
  { code: 'CNY', nameAr: 'يوان صيني',     symbol: 'CN¥',  minorUnitDigits: 2, isActive: true },
  { code: 'CHF', nameAr: 'فرنك سويسري',   symbol: 'CHF',  minorUnitDigits: 2, isActive: true },
  { code: 'CAD', nameAr: 'دولار كندي',    symbol: 'CA$',  minorUnitDigits: 2, isActive: true },
  { code: 'AUD', nameAr: 'دولار أسترالي', symbol: 'A$',   minorUnitDigits: 2, isActive: true },
  { code: 'INR', nameAr: 'روبية هندية',   symbol: '₹',    minorUnitDigits: 2, isActive: true },
];

export class CurrencyRegistry {
  private readonly byCode = new Map<string, CurrencyMeta>();

  constructor(list: readonly CurrencyMeta[] = SEED_CURRENCIES) {
    for (const c of list) this.byCode.set(c.code, c);
  }

  has(code: string): boolean { return this.byCode.has(code); }

  get(code: string): CurrencyMeta {
    const c = this.byCode.get(code);
    if (!c) throw new AppError('unknown_currency', { message: code });
    return c;
  }

  digits(code: string): number { return this.get(code).minorUnitDigits; }

  active(): CurrencyMeta[] { return [...this.byCode.values()].filter((c) => c.isActive); }

  all(): CurrencyMeta[] { return [...this.byCode.values()]; }
}
