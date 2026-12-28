import type { Slice } from '@/features/accounts/accountsLogic';

/** Donut chart in plain SVG (no chart library). The legend next to it carries the same numbers, so colour is never the only signal. */
export function Donut({ slices, centerLabel, centerValue, ariaLabel }: { slices: readonly Slice[]; centerLabel: string; centerValue: string; ariaLabel: string }) {
  const R = 52, C = 2 * Math.PI * R, GAP = slices.length > 1 ? 1.5 : 0;
  let acc = 0;
  return (
    <svg viewBox="0 0 140 140" role="img" aria-label={ariaLabel} className="mx-auto h-44 w-44 shrink-0" data-testid="donut">
      <circle cx="70" cy="70" r={R} fill="none" stroke="currentColor" strokeWidth="18" className="text-raised" />
      {slices.map((s) => {
        const len = Math.max((s.pct / 100) * C - GAP, 0.5);
        const el = <circle key={s.id} cx="70" cy="70" r={R} fill="none" stroke={s.color} strokeWidth="18" strokeDasharray={`${len} ${C - len}`} strokeDashoffset={-acc} transform="rotate(-90 70 70)" data-testid="donut-slice" />;
        acc += (s.pct / 100) * C;
        return el;
      })}
      <text x="70" y="64" textAnchor="middle" className="fill-current text-[9px] opacity-70">{centerLabel}</text>
      <text x="70" y="80" textAnchor="middle" className="num fill-current text-[10px] font-bold">{centerValue}</text>
    </svg>
  );
}
