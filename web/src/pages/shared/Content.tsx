import { useMemo, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, Spinner, ErrorBox, EmptyState, Modal, Field, Toast, Badge, Select } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { useSchoolOptions } from '../../lib/options';
import { useAuth } from '../../lib/auth';
import { api } from '../../lib/api';
import { dateTime, num } from '../../lib/format';
import { IconPlus } from '../../components/Icons';

interface Assignment { id: string; title: string; description: string | null; due_at: string | null; published_at: string; status: string; class_id: string; class_name: string; subject_id: string; subject_name: string; teacher_name: string | null }
interface Announcement { id: string; title: string; body: string; audience: string; target_role: string | null; class_id: string | null; subject_id: string | null; class_name: string | null; subject_name: string | null; publish_at: string; expires_at: string | null; author: string | null }

export default function ContentPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<'assignments' | 'announcements'>('assignments');
  const opts = useSchoolOptions();
  const a = useFetch<{ assignments: Assignment[] }>('/assignments');
  const n = useFetch<{ announcements: Announcement[] }>('/announcements/manage');
  const [openA, setOpenA] = useState(false);
  const [openN, setOpenN] = useState(false);
  const [toast, setToast] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [fa, setFa] = useState({ title: '', description: '', classId: '', subjectId: '', dueAt: '' });
  const [fn, setFn] = useState({ title: '', body: '', audience: 'class', classId: '', subjectId: '', targetRole: 'student' });
  const subjectsA = useMemo(() => opts.subjectsFor(fa.classId), [opts, fa.classId]);
  const subjectsN = useMemo(() => opts.subjectsFor(fn.classId), [opts, fn.classId]);
  const isAdmin = user?.role === 'admin';

  const createAssignment = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      await api.post('/assignments', {
        title: fa.title, description: fa.description || null, classId: fa.classId, subjectId: fa.subjectId,
        dueAt: fa.dueAt ? new Date(fa.dueAt).toISOString() : null
      });
      setToast('تم نشر الواجب'); setOpenA(false); setFa({ title: '', description: '', classId: '', subjectId: '', dueAt: '' });
      await a.reload();
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر النشر'); } finally { setBusy(false); }
  };

  const createAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      await api.post('/announcements', {
        title: fn.title, body: fn.body, audience: fn.audience,
        classId: fn.audience === 'class' ? fn.classId : null,
        subjectId: fn.audience === 'subject' ? fn.subjectId : null,
        targetRole: fn.audience === 'role' ? fn.targetRole : null
      });
      setToast('تم نشر الإعلان'); setOpenN(false); setFn({ title: '', body: '', audience: 'class', classId: '', subjectId: '', targetRole: 'student' });
      await n.reload();
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر النشر'); } finally { setBusy(false); }
  };

  const del = async (kind: 'assignments' | 'announcements', id: string) => {
    if (!confirm('حذف هذا العنصر؟')) return;
    try {
      await api.delete(`/${kind}/${id}`);
      setToast('تم الحذف');
      await (kind === 'assignments' ? a.reload() : n.reload());
    } catch (e: any) { setToast(e.message ?? 'تعذّر الحذف'); }
  };

  return (
    <Layout title="الواجبات والإعلانات" subtitle="لكل مادة وفصل — والمدرس يرى نطاق إسناده فقط">
      <div className="mb-4 grid grid-cols-2 gap-1 rounded-xl border border-line bg-white p-1">
        {([['assignments', 'الواجبات'], ['announcements', 'الإعلانات']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`rounded-lg py-2 text-sm font-bold ${tab === k ? 'bg-brand-600 text-white' : 'text-ink/55'}`}>{l}</button>
        ))}
      </div>

      {tab === 'assignments' ? (
        <Card>
          <div className="flex items-center justify-between border-b border-line/70 px-4 py-3">
            <span className="text-xs font-bold text-ink/50">{num(a.data?.assignments.length ?? 0)} واجب</span>
            <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => setOpenA(true)}><IconPlus size={14} /> واجب جديد</button>
          </div>
          {a.loading ? <Spinner /> : a.error ? <div className="p-4"><ErrorBox message={a.error} onRetry={a.reload} /></div> : !a.data?.assignments.length ? <EmptyState title="لا توجد واجبات" /> : (
            <ul className="divide-y divide-line/70">
              {a.data.assignments.map((x) => (
                <li key={x.id} className="flex flex-wrap items-start gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold">{x.title}</div>
                    <div className="text-[11px] text-ink/45">{x.subject_name} · {x.class_name} · تسليم {dateTime(x.due_at)}</div>
                    {x.description && <p className="mt-1 text-xs text-ink/55">{x.description}</p>}
                  </div>
                  <Badge tone={x.status === 'published' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}>
                    {x.status === 'published' ? 'منشور' : x.status === 'draft' ? 'مسودة' : 'مغلق'}
                  </Badge>
                  <button onClick={() => del('assignments', x.id)} className="btn-danger !px-3 !py-1.5 text-xs">حذف</button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : (
        <Card>
          <div className="flex items-center justify-between border-b border-line/70 px-4 py-3">
            <span className="text-xs font-bold text-ink/50">{num(n.data?.announcements.length ?? 0)} إعلان</span>
            <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => setOpenN(true)}><IconPlus size={14} /> إعلان جديد</button>
          </div>
          {n.loading ? <Spinner /> : n.error ? <div className="p-4"><ErrorBox message={n.error} onRetry={n.reload} /></div> : !n.data?.announcements.length ? <EmptyState title="لا توجد إعلانات" /> : (
            <ul className="divide-y divide-line/70">
              {n.data.announcements.map((x) => (
                <li key={x.id} className="flex flex-wrap items-start gap-3 p-4">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold">{x.title}</div>
                    <div className="text-[11px] text-ink/45">
                      {x.audience === 'school' ? 'كل المدرسة' : x.audience === 'class' ? `فصل ${x.class_name}` : x.audience === 'subject' ? `مادة ${x.subject_name}` : `دور: ${x.target_role}`}
                      {' · '}{dateTime(x.publish_at)}{x.author ? ` · ${x.author}` : ''}
                    </div>
                    <p className="mt-1 text-xs text-ink/55">{x.body}</p>
                  </div>
                  <button onClick={() => del('announcements', x.id)} className="btn-danger !px-3 !py-1.5 text-xs">حذف</button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      <Modal open={openA} onClose={() => setOpenA(false)} title="واجب جديد"
        footer={<><button className="btn-ghost" onClick={() => setOpenA(false)}>إلغاء</button><button form="fa" className="btn-primary" disabled={busy}>{busy ? 'جارٍ…' : 'نشر'}</button></>}>
        <form id="fa" onSubmit={createAssignment} className="space-y-3">
          <Field label="عنوان الواجب"><input className="input" required minLength={3} value={fa.title} onChange={(e) => setFa({ ...fa, title: e.target.value })} /></Field>
          <Field label="الوصف"><textarea className="input" rows={3} value={fa.description} onChange={(e) => setFa({ ...fa, description: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="الفصل">
              <Select value={fa.classId} onChange={(v) => setFa({ ...fa, classId: v, subjectId: '' })} placeholder="اختر الفصل"
                options={opts.classes.map((c) => ({ value: c.id, label: `فصل ${c.name}` }))} />
            </Field>
            <Field label="المادة">
              <Select value={fa.subjectId} onChange={(v) => setFa({ ...fa, subjectId: v })} placeholder="اختر المادة"
                options={subjectsA.map((x) => ({ value: x.id, label: x.name }))} />
            </Field>
          </div>
          <Field label="الموعد النهائي"><input className="input" type="datetime-local" value={fa.dueAt} onChange={(e) => setFa({ ...fa, dueAt: e.target.value })} /></Field>
          {err && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{err}</div>}
        </form>
      </Modal>

      <Modal open={openN} onClose={() => setOpenN(false)} title="إعلان جديد"
        footer={<><button className="btn-ghost" onClick={() => setOpenN(false)}>إلغاء</button><button form="fn" className="btn-primary" disabled={busy}>{busy ? 'جارٍ…' : 'نشر'}</button></>}>
        <form id="fn" onSubmit={createAnnouncement} className="space-y-3">
          <Field label="العنوان"><input className="input" required minLength={3} value={fn.title} onChange={(e) => setFn({ ...fn, title: e.target.value })} /></Field>
          <Field label="النص"><textarea className="input" rows={4} required minLength={3} value={fn.body} onChange={(e) => setFn({ ...fn, body: e.target.value })} /></Field>
          <Field label="الجمهور">
            <Select value={fn.audience} onChange={(v) => setFn({ ...fn, audience: v })}
              options={[
                ...(isAdmin ? [{ value: 'school', label: 'كل المدرسة' }] : []),
                { value: 'class', label: 'فصل محدد' },
                { value: 'subject', label: 'مادة محددة' },
                ...(isAdmin ? [{ value: 'role', label: 'دور محدد' }] : [])
              ]} />
          </Field>
          {fn.audience === 'class' && (
            <Field label="الفصل">
              <Select value={fn.classId} onChange={(v) => setFn({ ...fn, classId: v })} placeholder="اختر الفصل"
                options={opts.classes.map((c) => ({ value: c.id, label: `فصل ${c.name}` }))} />
            </Field>
          )}
          {fn.audience === 'subject' && (
            <Field label="المادة">
              <Select value={fn.subjectId} onChange={(v) => setFn({ ...fn, subjectId: v })} placeholder="اختر المادة"
                options={subjectsN.map((x) => ({ value: x.id, label: x.name }))} />
            </Field>
          )}
          {fn.audience === 'role' && (
            <Field label="الدور">
              <Select value={fn.targetRole} onChange={(v) => setFn({ ...fn, targetRole: v })}
                options={[{ value: 'teacher', label: 'المدرسون' }, { value: 'student', label: 'الطلاب' }, { value: 'guardian', label: 'أولياء الأمور' }]} />
            </Field>
          )}
          {err && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{err}</div>}
        </form>
      </Modal>
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
