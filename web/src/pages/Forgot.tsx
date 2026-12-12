import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Crest } from '../components/Layout';
import { api, ApiError } from '../lib/api';

export default function Forgot() {
  const [kind, setKind] = useState<'code' | 'phone'>('phone');
  const [identifier, setIdentifier] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setMessage(''); setBusy(true);
    try {
      const res = await api.post<{ message: string }>('/recovery/request', { identifier: identifier.trim(), kind });
      setMessage(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذّر إرسال الطلب. حاول مرة أخرى.');
    } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen grid place-items-center p-5">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center gap-3">
          <Crest size={44} />
          <div className="leading-tight">
            <div className="text-sm font-extrabold">مدرسة قمبش الثانوية المشتركة</div>
            <div className="text-[11px] text-ink/45">استعادة الدخول</div>
          </div>
        </div>

        <div className="card card-pad">
          <h1 className="text-lg font-extrabold">نسيت بيانات الدخول؟</h1>
          <p className="mt-1 text-xs leading-relaxed text-ink/55">
            اكتب كود الطالب أو رقم التليفون المسجل في المدرسة. الطلب يوصل لإدارة المدرسة، وهي اللي بتتحقق من شخصك
            وتسلمك بيانات دخول جديدة.
          </p>

          <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl border border-line bg-white p-1">
            {([['phone', 'رقم التليفون'], ['code', 'كود الطالب']] as const).map(([k, l]) => (
              <button key={k} type="button" onClick={() => { setKind(k); setIdentifier(''); setMessage(''); setError(''); }}
                className={`rounded-lg py-2 text-sm font-bold ${kind === k ? 'bg-brand-600 text-white' : 'text-ink/55 hover:bg-paper'}`}>{l}</button>
            ))}
          </div>

          <form onSubmit={submit} className="mt-4 space-y-3">
            <input className="input" dir="ltr" required
              placeholder={kind === 'phone' ? '01xxxxxxxxx' : 'QMB-XXXX-XXX'}
              inputMode={kind === 'phone' ? 'tel' : 'text'}
              value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
            {message && <div className="rounded-xl border border-brand-200 bg-brand-50 px-3.5 py-3 text-xs font-bold leading-relaxed text-brand-700">{message}</div>}
            {error && <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-bold text-red-700">{error}</div>}
            <button className="btn-primary w-full py-3" disabled={busy}>{busy ? 'جارٍ الإرسال…' : 'إرسال الطلب'}</button>
          </form>

          <p className="mt-4 text-[11px] leading-relaxed text-ink/40">
            لا تُرسل المدرسة أي رسالة نصية أو بريد. الاستلام يدوي بعد التحقق من الهوية، حتى لا يعتمد النظام على خدمة مدفوعة.
          </p>
          <p className="mt-4 text-center text-xs"><Link to="/login" className="text-brand-600 hover:underline">العودة لتسجيل الدخول</Link></p>
        </div>
      </div>
    </div>
  );
}
