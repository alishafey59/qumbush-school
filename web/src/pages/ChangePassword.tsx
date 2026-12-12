import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth, homeFor } from '../lib/auth';
import { Crest } from '../components/Layout';
import { api, ApiError } from '../lib/api';

export default function ChangePassword() {
  const { user, refresh } = useAuth();
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (next.length < 8) return setErr('كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل.');
    if (next !== confirm) return setErr('الكلمتان غير متطابقتين.');
    setBusy(true);
    try {
      await api.post('/auth/change-password', { currentPassword: current, newPassword: next });
      await refresh();
      navigate(user ? homeFor(user.role) : '/', { replace: true });
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : 'تعذّر تغيير كلمة المرور.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen grid place-items-center p-5">
      <div className="w-full max-w-md">
        <div className="mb-6 flex items-center gap-3">
          <Crest size={44} />
          <div className="leading-tight">
            <div className="text-sm font-extrabold">مدرسة قمبش الثانوية المشتركة</div>
            <div className="text-[11px] text-ink/45">تغيير كلمة المرور المبدئية</div>
          </div>
        </div>
        <div className="card card-pad">
          <h1 className="text-lg font-extrabold">اختر كلمة مرور خاصة بك</h1>
          <p className="mt-1 text-xs leading-relaxed text-ink/55">
            حسابك ما زال على كلمة مرور مبدئية يعرفها من سلّمها لك. لن تستطيع استخدام النظام قبل تغييرها.
          </p>
          <form onSubmit={submit} className="mt-5 space-y-3">
            <label className="block">
              <span className="label">كلمة المرور الحالية</span>
              <input className="input" dir="ltr" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
            </label>
            <label className="block">
              <span className="label">كلمة المرور الجديدة</span>
              <input className="input" dir="ltr" type="password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} required />
            </label>
            <label className="block">
              <span className="label">تأكيد كلمة المرور</span>
              <input className="input" dir="ltr" type="password" minLength={8} value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
            </label>
            {err && <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{err}</div>}
            <button className="btn-primary w-full py-3" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ ومتابعة'}</button>
          </form>
        </div>
      </div>
    </div>
  );
}
