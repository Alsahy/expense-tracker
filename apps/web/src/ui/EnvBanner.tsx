/** Shown on every non-production build so test data is never mistaken for real data (and the other way round). */
export function EnvBanner({ env }: { env: string }) {
  return (
    <div role="note" aria-label="بيئة غير حقيقية" className="pointer-events-none fixed inset-x-0 top-0 z-[60] bg-amber-400 py-0.5 text-center text-[11px] font-bold text-black">
      بيئة تجريبية ({env}) — البيانات هنا مش حقيقية
    </div>
  );
}
