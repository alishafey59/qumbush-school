import { useEffect, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Field, Spinner, ErrorBox, Toast } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';

export default function AdminSettings() {
  const { data, loading, error, reload } = useFetch<{ settings: Record<string, any> }>('/admin/settings');
  const [form, setForm] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [dlBusy, setDlBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState('');
  const [confirmWord, setConfirmWord] = useState('');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [toast, setToast] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => { if (data) setForm(data.settings); }, [data]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      await api.patch('/admin/settings', {
        school_name: form.school_name,
        absence_threshold: Number(form.absence_threshold),
        pass_mark: Number(form.pass_mark),
        max_upload_mb: Number(form.max_upload_mb),
        retention_days: Number(form.retention_days),
        message_policy: form.message_policy
      });
      setToast('تم حفظ الإعدادات');
      await reload();
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر الحفظ'); } finally { setBusy(false); }
  };

  const downloadBackup = async () => {
    setDlBusy(true); setErr('');
    try {
      const res = await fetch('/api/admin/backup', { credentials: 'same-origin' });
      if (!res.ok) {
        const j: any = await res.json().catch(() => null);
        throw new Error(j?.error?.message ?? 'تعذّر تنزيل النسخة');
      }
      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') ?? '';
      const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? 'qumbush-backup.json';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name; a.click();
      URL.revokeObjectURL(url);
      setToast('تم تنزيل النسخة الاحتياطية على جهازك');
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر التنزيل'); } finally { setDlBusy(false); }
  };

  const doRestore = async () => {
    if (!restoreFile) { setErr('اختر ملف النسخة أولًا'); return; }
    if (confirmWord.trim() !== 'استرجاع') { setErr('اكتب كلمة «استرجاع» في خانة التأكيد'); return; }
    if (!window.confirm('هيتم مسح بيانات المدرسة الحالية كلها واستبدالها ببيانات الملف. متأكد؟')) return;
    setRestoreBusy(true); setErr(''); setRestoreMsg('');
    try {
      const parsed = JSON.parse(await restoreFile.text());
      const r = await api.post<{ totalRows: number; files: number }>('/admin/backup/restore', { confirm: 'استرجاع', backup: parsed });
      setRestoreMsg(`تم الاسترجاع: ${r.totalRows} صف و${r.files} ملف`);
      setConfirmWord(''); setRestoreFile(null);
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر الاسترجاع'); } finally { setRestoreBusy(false); }
  };

  if (loading) return <Layout title="الإعدادات"><Spinner /></Layout>;
  if (error) return <Layout title="الإعدادات"><ErrorBox message={error} onRetry={reload} /></Layout>;

  return (
    <Layout title="الإعدادات" subtitle="قواعد المدرسة التي تحكم الغياب والدرجات والملفات">
      <form onSubmit={save} className="space-y-4">
        <Card className="card-pad">
          <SectionTitle title="بيانات المدرسة" />
          <Field label="اسم المدرسة"><input className="input" value={form.school_name ?? ''} onChange={(e) => setForm({ ...form, school_name: e.target.value })} /></Field>
        </Card>

        <Card className="card-pad">
          <SectionTitle title="قواعد الحضور والدرجات" hint="هذه القيم يضبطها المدير ولا يفترضها النظام." />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="حد الغياب للتنبيه (أيام)" hint="عند تجاوزه يظهر تنبيه إداري في لوحة التحكم">
              <input className="input" type="number" min={1} max={60} value={form.absence_threshold ?? 5} onChange={(e) => setForm({ ...form, absence_threshold: e.target.value })} />
            </Field>
            <Field label="درجة النجاح (%)" hint="تُستخدم في تقارير الأداء">
              <input className="input" type="number" min={0} max={100} value={form.pass_mark ?? 50} onChange={(e) => setForm({ ...form, pass_mark: e.target.value })} />
            </Field>
            <Field label="أقصى حجم للملف (ميجابايت)">
              <input className="input" type="number" min={1} max={50} value={form.max_upload_mb ?? 5} onChange={(e) => setForm({ ...form, max_upload_mb: e.target.value })} />
            </Field>
            <Field label="مدة الاحتفاظ بالبيانات (أيام)">
              <input className="input" type="number" min={30} max={3650} value={form.retention_days ?? 365} onChange={(e) => setForm({ ...form, retention_days: e.target.value })} />
            </Field>
          </div>
          <div className="mt-4">
            <Field label="سياسة المراسلة"><textarea className="input" rows={3} value={form.message_policy ?? ''} onChange={(e) => setForm({ ...form, message_policy: e.target.value })} /></Field>
          </div>
        </Card>

        {err && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{err}</div>}
        <div className="flex justify-end"><button className="btn-primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ الإعدادات'}</button></div>
      </form>

      <div className="mt-6 space-y-4">
        <Card className="card-pad">
          <SectionTitle title="نسخة احتياطية كاملة" hint="ملف واحد فيه كل بيانات المدرسة، تقدر ترجّع منه النظام" />
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold leading-6 text-amber-900">
            الملف ده فيه بيانات المدرسة كلها: أسماء الطلاب والدرجات والحضور وأرقام أولياء الأمور والملفات المرفوعة.
            نزّله على جهازك واحفظه في مكان آمن، <span className="underline">وما تبعتهوش لأي حد</span>.
            الملف بيتولّد ويتسلّم لك في نفس اللحظة، ومش بيتخزّن على السيرفر.
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary" onClick={downloadBackup} disabled={dlBusy}>
              {dlBusy ? 'جارٍ التحضير…' : 'تنزيل نسخة احتياطية'}
            </button>
            <span className="text-xs text-slate-500">حجم الملف يكبر مع عدد الملفات المرفوعة.</span>
          </div>
        </Card>

        <Card className="card-pad">
          <SectionTitle title="استرجاع من نسخة" hint="يمسح بيانات المدرسة الحالية ويستبدلها ببيانات الملف" />
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold leading-6 text-red-800">
            الاسترجاع عملية مدمّرة: كل بيانات المدرسة الحالية تُمسح وتُستبدل ببيانات الملف. اعمل نسخة من الوضع الحالي الأول.
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="ملف النسخة الاحتياطية (.json)">
              <input className="input" type="file" accept="application/json,.json" onChange={(e) => setRestoreFile(e.target.files?.[0] ?? null)} />
            </Field>
            <Field label="للتأكيد اكتب كلمة: استرجاع">
              <input className="input" value={confirmWord} onChange={(e) => setConfirmWord(e.target.value)} placeholder="استرجاع" />
            </Field>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary bg-red-700 hover:bg-red-800" onClick={doRestore} disabled={restoreBusy}>
              {restoreBusy ? 'جارٍ الاسترجاع…' : 'استرجاع البيانات'}
            </button>
            {restoreMsg && <span className="text-xs font-bold text-emerald-700">{restoreMsg}</span>}
          </div>
        </Card>
      </div>

      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
