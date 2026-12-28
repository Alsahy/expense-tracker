import { formatMoney, type CurrencyRegistry } from '@expense/shared';

export function fmt(minor: number, code: string, registry: CurrencyRegistry, o: { signed?: boolean; trimZeros?: boolean } = {}): string {
  if (!registry.has(code)) return `${minor} ${code}`;
  return formatMoney(minor, registry.get(code), { digits: 'latn', ...o });
}
/** a money amount: always rendered left-to-right so "−1,250.00 ج.م" never gets scrambled inside RTL text */
export function Money({ minor, code, registry, signed, className = '' }: { minor: number; code: string; registry: CurrencyRegistry; signed?: boolean; className?: string }) {
  return <span className={`num ${className}`}>{fmt(minor, code, registry, { signed })}</span>;
}
