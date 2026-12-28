// Property / randomized tests for the money code. A seeded PRNG keeps every run reproducible:
// if a property fails, the printed seed + case reproduces it exactly.
// The oracle for conversion is an INDEPENDENT BigInt implementation (no decimal.js), so the
// test can really disagree with the production code.
import { describe, expect, it } from 'vitest';
import {
  AppError, convertMinor, formatAmountPlain, fromMinor, invertRate, normalizeRate, parseAmountInput, parseMinor,
  remainderFor, splitEvenly, sumMinor, toMinor,
} from '../index';

function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const SEED = 20261130;
const DIGITS = [0, 2, 3] as const;
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));

/** exact round-half-up of num/den (both bigint, den > 0, num >= 0) */
const divRound = (num: bigint, den: bigint) => (num * 2n + den) / (den * 2n);
const SCALE = 10n ** 10n;
/** rate string (<= 10 decimals) -> integer scaled by 1e10 */
function rateScaled(rate: string): bigint {
  const [i, f = ''] = rate.split('.');
  return BigInt(i! + f.padEnd(10, '0').slice(0, 10));
}
const oracleConvert = (amount: number, rate: string, from: number, to: number) =>
  Number(divRound(BigInt(amount) * rateScaled(rate) * 10n ** BigInt(to), SCALE * 10n ** BigInt(from)));

function randomRate(r: () => number): string {
  const intPart = pick(r, [0, 0, 1, 1, 5, 48, 55, 160, 3200]);
  const decs = int(r, 0, 10);
  let f = ''; for (let i = 0; i < decs; i++) f += int(r, 0, 9);
  const s = f ? `${intPart}.${f}` : String(intPart);
  return Number(s) === 0 ? '0.0000000001' : s;
}

describe(`money properties (seed ${SEED})`, () => {
  it('toMinor(fromMinor(n)) === n for 0 / 2 / 3 digit currencies', () => {
    const r = rng(SEED);
    for (let i = 0; i < 3000; i++) {
      const d = pick(r, DIGITS), n = int(r, 0, 9_000_000_000_000);
      expect(toMinor(fromMinor(n, d), d), `n=${n} d=${d}`).toBe(n);
      expect(parseAmountInput(formatAmountPlain(n, d), d)).toBe(n);
    }
  });

  it('typed Arabic-Indic digits parse to the same value as the Latin ones', () => {
    const r = rng(SEED + 1);
    const arab = (s: string) => s.replace(/\d/g, (c) => '٠١٢٣٤٥٦٧٨٩'[Number(c)]!).replace('.', '٫');
    for (let i = 0; i < 1000; i++) {
      const d = pick(r, DIGITS), n = int(r, 1, 99_999_999);
      expect(parseAmountInput(arab(fromMinor(n, d)), d)).toBe(n);
    }
  });

  it('convertMinor equals an independent exact BigInt oracle for every digit combination', () => {
    const r = rng(SEED + 2);
    for (let i = 0; i < 5000; i++) {
      const from = pick(r, DIGITS), to = pick(r, DIGITS), amount = int(r, 1, 2_000_000_000), rate = randomRate(r);
      expect(convertMinor(amount, rate, from, to), `amount=${amount} rate=${rate} ${from}->${to}`).toBe(oracleConvert(amount, normalizeRate(rate), from, to));
    }
  });

  it('half-way cases always round UP (0.5 -> 1), never to even', () => {
    // 1 minor unit at rate 0.5 into the same digits is exactly 0.5
    expect(convertMinor(1, '0.5', 2, 2)).toBe(1);
    expect(convertMinor(3, '0.5', 2, 2)).toBe(2);     // 1.5 -> 2
    expect(convertMinor(5, '0.1', 2, 2)).toBe(1);     // 0.5 -> 1
    expect(convertMinor(1, '0.4999999999', 2, 2)).toBe(0);
  });

  it('conversion is monotonic in the amount and in the rate', () => {
    const r = rng(SEED + 3);
    for (let i = 0; i < 2000; i++) {
      const from = pick(r, DIGITS), to = pick(r, DIGITS), a = int(r, 1, 1_000_000), b = a + int(r, 0, 1000);
      const rate = randomRate(r);
      expect(convertMinor(a, rate, from, to)).toBeLessThanOrEqual(convertMinor(b, rate, from, to));
      const rate2 = String(Number(rate) + 1);
      expect(convertMinor(a, rate, from, to)).toBeLessThanOrEqual(convertMinor(a, rate2, from, to));
    }
  });

  it('a round trip A -> B -> A loses at most one unit of the SMALLER currency step (no drift)', () => {
    const r = rng(SEED + 4);
    for (let i = 0; i < 2000; i++) {
      const from = pick(r, DIGITS), to = pick(r, DIGITS), amount = int(r, 100, 1_000_000), rate = pick(r, ['48.5', '55', '0.0182', '3.2', '160', '0.3333333333']);
      const there = convertMinor(amount, rate, from, to);
      const back = convertMinor(there, invertRate(rate), to, from);
      // error of one rounding step on the way there, scaled back, plus one on the way back
      const tolerance = Math.ceil(0.5 / Number(rate) * 10 ** (from - to)) + 1;
      expect(Math.abs(back - amount), `amount=${amount} rate=${rate} ${from}->${to}`).toBeLessThanOrEqual(Math.max(tolerance, 1));
    }
  });

  it('splitEvenly always adds up exactly and parts differ by at most 1 minor unit', () => {
    const r = rng(SEED + 5);
    for (let i = 0; i < 3000; i++) {
      const n = int(r, 2, 20), total = int(r, n, 5_000_000);
      const parts = splitEvenly(total, n);
      expect(parts).toHaveLength(n);
      expect(sumMinor(parts)).toBe(total);
      expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
      expect(Math.min(...parts)).toBeGreaterThan(0);
    }
  });

  it('remainderFor completes any partial split to the exact total', () => {
    const r = rng(SEED + 6);
    for (let i = 0; i < 1000; i++) {
      const total = int(r, 10, 1_000_000), k = int(r, 1, 5);
      const parts: number[] = []; let left = total;
      for (let j = 0; j < k && left > 1; j++) { const p = int(r, 1, left - 1); parts.push(p); left -= p; }
      expect(sumMinor([...parts, remainderFor(total, parts)])).toBe(total);
    }
  });

  it('sumMinor is order independent and exact beyond float precision', () => {
    const r = rng(SEED + 7);
    for (let i = 0; i < 300; i++) {
      const xs = Array.from({ length: int(r, 2, 200) }, () => int(r, 0, 90_000_000_000));
      const shuffled = [...xs].sort(() => r() - 0.5);
      const exact = xs.reduce((s, x) => s + BigInt(x), 0n);
      expect(sumMinor(xs)).toBe(Number(exact));
      expect(sumMinor(shuffled)).toBe(Number(exact));
    }
    // the classic float trap, in minor units: 10 x 0.10 EGP = 1.00 EGP
    expect(sumMinor(Array.from({ length: 10 }, () => toMinor('0.10', 2)))).toBe(100);
  });

  it('unsafe or fractional minor values are refused, never rounded silently', () => {
    for (const bad of [Number.MAX_SAFE_INTEGER + 1, 1.5, NaN, Infinity, '1.5', 'abc', null, undefined]) {
      expect(() => parseMinor(bad as never)).toThrow(AppError);
    }
    expect(() => toMinor('1.005', 2)).toThrow(/decimals|precise/i);   // strict mode: no silent loss
    expect(toMinor('1.005', 2, { mode: 'round' })).toBe(101);          // explicit rounding is half-up and exact (not 1.00 as floats give)
  });
});
