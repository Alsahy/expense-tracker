import { Component, type ErrorInfo, type ReactNode } from 'react';
import { reportError } from '@/monitoring';

/** A render crash must never leave a blank white screen on a phone: say what happened in Arabic, keep the data safe, offer a reload. */
export class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch(error: unknown, _info: ErrorInfo) { reportError(error, 'render'); }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main role="alert" className="mx-auto flex min-h-dvh max-w-sm flex-col items-center justify-center gap-4 p-6 text-center">
        <h1 className="text-xl font-bold">حصلت مشكلة غير متوقعة</h1>
        <p className="text-mute">بياناتك في أمان، ومفيش حاجة اتمسحت. جرّب تعمل تحديث للصفحة.</p>
        <button type="button" onClick={() => location.reload()} className="min-h-[48px] rounded-2xl bg-brand px-6 font-bold text-on-brand">تحديث الصفحة</button>
      </main>
    );
  }
}
