import { useState, type FormEvent } from 'react';
import { toAppError } from '@expense/shared';
import type { AuthService } from '@/api/auth';

type Mode = 'code' | 'password' | 'signup';

export function AuthScreen({ auth }: { auth: AuthService }) {
  const [mode, setMode] = useState<Mode>('code');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null); setInfo(null);
    try { await fn(); } catch (e) { setError(toAppError(e).messageAr); } finally { setBusy(false); }
  };
  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    void run(async () => {
      if (mode === 'code') {
        if (!sent) { await auth.requestEmailCode({ email }); setSent(true); setInfo('بعتنالك كود من 6 أرقام على الإيميل.'); }
        else await auth.verifyEmailCode({ email, token: code });
      } else if (mode === 'password') await auth.signInWithPassword({ email, password });
      else { const r = await auth.signUp({ email, password }); if (!r.session) setInfo('اتبعتلك رسالة تأكيد على الإيميل. أكّد الحساب وبعدين سجّل دخول.'); }
    });
  };
  const field = 'h-14 w-full rounded-2xl border border-line bg-surface px-4 text-lg';
  const tab = (m: Mode, label: string) => (
    <button type="button" role="tab" aria-selected={mode === m} onClick={() => { setMode(m); setSent(false); setError(null); setInfo(null); }}
      className={`min-h-[48px] flex-1 rounded-xl text-sm font-bold ${mode === m ? 'bg-brand text-on-brand' : 'bg-raised'}`}>{label}</button>
  );
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-6 px-6 py-10">
      <header className="text-center"><h1 className="text-4xl font-bold text-brand">مصاريفي</h1><p className="mt-2 text-mute">سجّل فلوسك في أقل من 10 ثواني</p></header>
      <div role="tablist" aria-label="طريقة الدخول" className="flex gap-2">{tab('code', 'كود على الإيميل')}{tab('password', 'كلمة سر')}{tab('signup', 'حساب جديد')}</div>
      <form onSubmit={submit} className="space-y-3" noValidate>
        <label className="block"><span className="mb-1 block text-sm font-semibold">الإيميل</span>
          <input type="email" inputMode="email" autoComplete="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} className={field} disabled={busy || (mode === 'code' && sent)} required /></label>
        {mode === 'code' && sent && <label className="block"><span className="mb-1 block text-sm font-semibold">الكود (6 أرقام)</span>
          <input inputMode="numeric" autoComplete="one-time-code" dir="ltr" value={code} onChange={(e) => setCode(e.target.value)} className={`${field} text-center tracking-[0.4em]`} autoFocus /></label>}
        {mode !== 'code' && <label className="block"><span className="mb-1 block text-sm font-semibold">كلمة السر</span>
          <input type="password" autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} dir="ltr" value={password} onChange={(e) => setPassword(e.target.value)} className={field} /></label>}
        {error && <p role="alert" className="rounded-xl bg-expense/10 p-3 font-medium text-expense">{error}</p>}
        {info && <p role="status" className="rounded-xl bg-brand/10 p-3 font-medium">{info}</p>}
        <button type="submit" disabled={busy} className="min-h-[56px] w-full rounded-2xl bg-brand text-lg font-bold text-on-brand disabled:opacity-60">
          {busy ? 'استنى…' : mode === 'code' ? (sent ? 'تأكيد الكود' : 'ابعتلي الكود') : mode === 'password' ? 'دخول' : 'إنشاء الحساب'}
        </button>
        {mode === 'code' && sent && <button type="button" onClick={() => { setSent(false); setCode(''); setInfo(null); }} className="min-h-[44px] w-full text-sm font-semibold text-brand">غيّر الإيميل / ابعت كود جديد</button>}
      </form>
    </main>
  );
}
