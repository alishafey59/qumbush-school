import { useEffect, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Field, Spinner, ErrorBox, Toast } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';

export default function AdminSettings() {
  const { data, loading, error, reload } = useFetch<{ settings: Record<string, any> }>('/admin/settings');
  const [form, setForm] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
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
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
