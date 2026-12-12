import { useMemo, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, Spinner, ErrorBox, EmptyState, Modal, Field, Toast, Badge, Select } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { useSchoolOptions } from '../../lib/options';
import { useAuth } from '../../lib/auth';
import { api } from '../../lib/api';
import { date, num } from '../../lib/format';
import { IconPlus, IconFile } from '../../components/Icons';

interface FileRow {
  id: string; title: string; description: string | null; original_name: string; mime_type: string;
  byte_size: number; visibility: string; created_at: string; class_id: string | null; subject_id: string | null;
  subject_name: string | null; class_name: string | null; uploaded_by_name: string | null;
}
const MAX_MB = 5;

export default function FilesPage() {
  const { user } = useAuth();
  const { data, loading, error, reload } = useFetch<{ files: FileRow[] }>('/files');
  const opts = useSchoolOptions();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState('');
  const [form, setForm] = useState({ title: '', description: '', classId: '', subjectId: '', visibility: 'class' });
  const [file, setFile] = useState<File | null>(null);
  const canManage = user?.role === 'admin' || user?.role === 'teacher';
  const subjects = useMemo(() => opts.subjectsFor(form.classId), [opts, form.classId]);

  const upload = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('');
    if (!file) return setErr('اختر ملفًا أولًا.');
    if (file.size > MAX_MB * 1024 * 1024) return setErr(`الحد الأقصى ${MAX_MB} ميجابايت.`);
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      await api.post('/files', {
        title: form.title, description: form.description || null,
        classId: form.classId || null, subjectId: form.subjectId || null, visibility: form.visibility,
        filename: file.name, mimeType: file.type || 'application/octet-stream', dataBase64: btoa(binary)
      });
      setToast('تم رفع الملف'); setOpen(false);
      setForm({ title: '', description: '', classId: '', subjectId: '', visibility: 'class' }); setFile(null);
      await reload();
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر رفع الملف'); } finally { setBusy(false); }
  };

  const remove = async (f: FileRow) => {
    if (!confirm(`حذف الملف «${f.title}»؟`)) return;
    try { await api.delete(`/files/${f.id}`); setToast('تم حذف الملف'); await reload(); }
    catch (e: any) { setToast(e.message ?? 'تعذّر الحذف'); }
  };

  return (
    <Layout title="الملفات والملخصات" subtitle="مساحة محمية، وكل تحميل يتحقق من الصلاحية"
      actions={canManage ? <button className="btn-primary" onClick={() => setOpen(true)}><IconPlus size={16} /> رفع ملف</button> : undefined}>
      <Card>
        {loading ? <Spinner /> : error ? <div className="p-4"><ErrorBox message={error} onRetry={reload} /></div> : !data?.files.length ? (
          <EmptyState title="لا توجد ملفات" hint="ارفع ملخصًا أو مذكرة ليظهر لطلاب الفصل المختار." />
        ) : (
          <ul className="divide-y divide-line/70">
            {data.files.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-3 p-4">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600"><IconFile size={18} /></span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold">{f.title}</div>
                  <div className="text-[11px] text-ink/45">
                    {f.subject_name ?? 'بدون مادة'} · {f.class_name ?? 'بدون فصل'} · {num(Math.round(f.byte_size / 1024))} ك.ب · {date(f.created_at)}
                  </div>
                </div>
                <Badge tone={f.visibility === 'school' ? 'bg-gold-100 text-gold-500' : f.visibility === 'staff' ? 'bg-slate-100 text-slate-600' : 'bg-brand-50 text-brand-700'}>
                  {f.visibility === 'school' ? 'المدرسة' : f.visibility === 'staff' ? 'الكادر' : 'الفصل'}
                </Badge>
                <a className="btn-ghost !px-3 !py-1.5 text-xs" href={`/api/files/${f.id}/download`}>تحميل</a>
                {canManage && <button onClick={() => remove(f)} className="btn-danger !px-3 !py-1.5 text-xs">حذف</button>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Modal open={open} onClose={() => setOpen(false)} title="رفع ملف"
        footer={<><button className="btn-ghost" onClick={() => setOpen(false)}>إلغاء</button>
          <button form="uf" className="btn-primary" disabled={busy}>{busy ? 'جارٍ الرفع…' : 'رفع'}</button></>}>
        <form id="uf" onSubmit={upload} className="space-y-3">
          <Field label="العنوان"><input className="input" required minLength={3} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
          <Field label="وصف مختصر (اختياري)"><input className="input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="الفصل">
              <Select value={form.classId} onChange={(v) => setForm({ ...form, classId: v, subjectId: '' })} placeholder="بدون فصل"
                options={opts.classes.map((c) => ({ value: c.id, label: `فصل ${c.name}` }))} />
            </Field>
            <Field label="المادة">
              <Select value={form.subjectId} onChange={(v) => setForm({ ...form, subjectId: v })} placeholder="بدون مادة"
                options={subjects.map((x) => ({ value: x.id, label: x.name }))} />
            </Field>
          </div>
          <Field label="من يرى الملف؟">
            <Select value={form.visibility} onChange={(v) => setForm({ ...form, visibility: v })}
              options={[{ value: 'class', label: 'طلاب الفصل والمدرسون' }, { value: 'school', label: 'كل المدرسة' }, { value: 'staff', label: 'الكادر فقط' }]} />
          </Field>
          <Field label={`الملف (PDF أو صورة أو مستند — حتى ${MAX_MB} ميجابايت)`}>
            <input className="input" type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} accept=".pdf,.png,.jpg,.jpeg,.txt,.doc,.docx,.ppt,.pptx" />
          </Field>
          {err && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{err}</div>}
        </form>
      </Modal>
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
