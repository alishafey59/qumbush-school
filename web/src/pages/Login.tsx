import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth, homeFor } from '../lib/auth';
import { Crest } from '../components/Layout';
import { DemoNotice, isDemoMode } from '../components/DemoNotice';
import { ApiError } from '../lib/api';

export default function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'staff' | 'student'>('staff');
  const [identifier, setIdentifier] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const user = await login(mode, identifier.trim(), secret);
      // في نسخة العرض المدير بيدخل على قايمة المتابعة اليومية على طول —
      // الزائر يشوف الوعد اللي على الصفحة قبل أي نقرة زيادة.
      const demoAdmin = user.role === 'admin' && (await isDemoMode());
      navigate(demoAdmin ? '/admin/followups' : homeFor(user.role), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'تعذّر تسجيل الدخول. تحقق من الاتصال.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-2">
      <div className="hidden lg:flex flex-col justify-between bg-brand-800 p-10 text-white">
        <div className="flex items-center gap-3">
          <Crest size={44} />
          <div className="leading-tight">
            <div className="text-sm font-extrabold">المدرسة النموذجية للغات</div>
            <div className="text-[11px] text-brand-100/60">نظام إدارة المدرسة</div>
          </div>
        </div>
        <div>
          <h2 className="text-3xl font-extrabold leading-snug">أهلًا بك.<br />سجّل دخولك للمتابعة.</h2>
          <p className="mt-3 max-w-sm text-sm leading-relaxed text-brand-100/70">
            حسابك يحدد ما تراه: الإدارة تدير، المدرس يُدخل، الطالب يتابع درجاته، وولي الأمر يطمئن على أبنائه.
          </p>
        </div>
        <p className="text-[11px] text-brand-100/40">الدخول محمي، وكل محاولة فاشلة تُسجَّل.</p>
      </div>

      <div className="flex items-center justify-center p-5 sm:p-10">
        <div className="w-full max-w-md">
          <div className="mb-6 flex items-center gap-3 lg:hidden">
            <Crest size={40} />
            <div className="leading-tight">
              <div className="text-sm font-extrabold">المدرسة النموذجية للغات</div>
              <div className="text-[11px] text-ink/45">نظام إدارة المدرسة</div>
            </div>
          </div>

          <DemoNotice className="mb-4" />

          <h1 className="text-2xl font-extrabold">تسجيل الدخول</h1>
          <p className="mt-1 text-xs text-ink/50">اختر نوع الحساب ثم أدخل بياناتك.</p>

          <div className="mt-5 grid grid-cols-2 gap-1 rounded-xl bg-white p-1 border border-line">
            {([['staff', 'كادر المدرسة'], ['student', 'طالب']] as const).map(([key, label]) => (
              <button key={key} type="button" onClick={() => { setMode(key); setError(''); setIdentifier(''); setSecret(''); }}
                className={`rounded-lg py-2 text-sm font-bold transition ${mode === key ? 'bg-brand-600 text-white' : 'text-ink/55 hover:bg-paper'}`}>
                {label}
              </button>
            ))}
          </div>

          <form onSubmit={submit} className="mt-5 space-y-4">
            <label className="block">
              <span className="label">{mode === 'staff' ? 'اسم المستخدم' : 'كود الطالب'}</span>
              <input
                className="input" autoComplete="username" dir={mode === 'student' ? 'ltr' : 'rtl'}
                placeholder={mode === 'staff' ? 'مثال: admin' : 'مثال: QMB-ABCD-123'}
                value={identifier} onChange={(e) => setIdentifier(e.target.value)} required
              />
            </label>
            <label className="block">
              <span className="label">{mode === 'staff' ? 'كلمة المرور' : 'الرقم السري (6 أرقام)'}</span>
              <input
                className="input" type="password" dir="ltr"
                inputMode={mode === 'student' ? 'numeric' : 'text'}
                autoComplete={mode === 'staff' ? 'current-password' : 'off'}
                placeholder={mode === 'staff' ? '••••••••' : '••••••'}
                value={secret} onChange={(e) => setSecret(e.target.value)} required
              />
            </label>

            {error && <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-semibold text-red-700">{error}</div>}

            <button type="submit" className="btn-primary w-full py-3" disabled={busy}>
              {busy ? 'جارٍ التحقق…' : 'دخول'}
            </button>
          </form>

          

          <p className="mt-6 text-center text-xs">
            <Link to="/forgot" className="font-bold text-brand-600 hover:underline">نسيت بيانات الدخول؟</Link>
          </p>
          <p className="mt-3 text-center text-xs text-ink/40">
            <Link to="/" className="hover:text-brand-600">العودة للصفحة الرئيسية</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
