import { useMemo, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, Badge, EmptyState, Modal, Field, Toast, Select } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';
import { num, statusTone, STATUS_LABELS } from '../../lib/format';
import { IconSearch, IconPlus, IconKey } from '../../components/Icons';

interface Student {
  id: string; full_name: string; student_code: string; status: string; is_active: boolean; guardian_phone: string | null;
  profile_id: string; class_id: string | null; class_name: string | null; grade_level: number | null; absences: number;
}
interface Resp { students: Student[]; classes: { id: string; name: string; grade_level: number }[] }

export default function AdminStudents() {
  const [q, setQ] = useState('');
  const [classId, setClassId] = useState('');
  const [status, setStatus] = useState('');
  const [missingPhone, setMissingPhone] = useState(false);
  const [sort, setSort] = useState('name');
  const [reveal, setReveal] = useState<Record<string, string>>({});
  const [createOpen, setCreateOpen] = useState(false);
  const [creds, setCreds] = useState<{ code: string; pin: string; name: string } | null>(null);
  const [toast, setToast] = useState('');

  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (q.trim()) p.set('q', q.trim());
    if (classId) p.set('classId', classId);
    if (status) p.set('status', status);
    if (missingPhone) p.set('missingPhone', '1');
    p.set('sort', sort);
    return `/admin/students?${p.toString()}`;
  }, [q, classId, status, sort, missingPhone]);

  const { data, loading, error, reload } = useFetch<Resp>(query);
  const [form, setForm] = useState({ fullName: '', classId: '', guardianPhone: '' });
  const [busy, setBusy] = useState(false);
  const [formErr, setFormErr] = useState('');

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setFormErr('');
    try {
      const res = await api.post<{ credentials: { code: string; pin: string } }>('/admin/students', {
        fullName: form.fullName, classId: form.classId, guardianPhone: form.guardianPhone
      });
      setCreds({ ...res.credentials, name: form.fullName });
      setCreateOpen(false);
      setForm({ fullName: '', classId: '', guardianPhone: '' });
      await reload();
    } catch (err: any) {
      setFormErr(err.message ?? 'تعذّر إنشاء الطالب');
    } finally { setBusy(false); }
  };

  const showCode = async (s: Student) => {
    try {
      const res = await api.post<{ code: string }>(`/admin/students/${s.id}/reveal-code`);
      setReveal((r) => ({ ...r, [s.id]: res.code }));
    } catch (e: any) { setToast(e.message ?? 'تعذّر كشف الكود'); }
  };

  const reissue = async (s: Student) => {
    if (!confirm(`إعادة إصدار كود جديد للطالب «${s.full_name}»؟ الكود القديم سيتوقف فورًا.`)) return;
    try {
      const res = await api.post<{ credentials: { code: string; pin: string } }>(`/admin/students/${s.id}/reissue-code`);
      setCreds({ ...res.credentials, name: s.full_name });
      await reload();
    } catch (err: any) { setToast(err.message ?? 'تعذّر إعادة الإصدار'); }
  };

  const toggle = async (s: Student) => {
    try {
      await api.patch(`/admin/users/${s.profile_id}/status`, { isActive: !s.is_active });
      setToast(s.is_active ? 'تم تعطيل الحساب' : 'تم تفعيل الحساب');
      await reload();
    } catch (err: any) { setToast(err.message ?? 'تعذّر تغيير حالة الحساب'); }
  };

  return (
    <Layout title="الطلاب" subtitle="بحث وتصفية وإدارة الأكواد والحسابات"
      actions={<button onClick={() => setCreateOpen(true)} className="btn-primary"><IconPlus size={16} /> طالب جديد</button>}>
      <Card className="card-pad">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="relative">
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink/30"><IconSearch size={16} /></span>
            <input className="input pr-9" placeholder="ابحث باسم الطالب (أو الكود)…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Select value={classId} onChange={setClassId} placeholder="كل الفصول"
            options={(data?.classes ?? []).map((c) => ({ value: c.id, label: `فصل ${c.name}` }))} />
          <Select value={status} onChange={setStatus} placeholder="كل الحالات"
            options={[{ value: 'active', label: 'نشط' }, { value: 'suspended', label: 'موقوف' }, { value: 'graduated', label: 'متخرج' }, { value: 'left', label: 'منقطع' }]} />
          <button type="button" onClick={() => setMissingPhone((v) => !v)}
            className={`rounded-xl border px-3 py-2 text-xs font-bold ${missingPhone ? 'border-red-300 bg-red-50 text-red-700' : 'border-line text-ink/60 hover:bg-paper'}`}>
            بلا رقم ولي أمر
          </button>
          <Select value={sort} onChange={setSort}
            options={[{ value: 'name', label: 'ترتيب: الاسم' }, { value: 'code', label: 'ترتيب: الكود' }, { value: 'class', label: 'ترتيب: الفصل' }, { value: 'absences', label: 'ترتيب: الغياب' }]} />
        </div>
      </Card>

      <Card className="mt-4">
        {loading ? <Spinner /> : error ? <div className="p-4"><ErrorBox message={error} onRetry={reload} /></div> : !data?.students.length ? (
          <EmptyState title="لا يوجد طلاب مطابقون" hint="جرّب تغيير كلمة البحث أو الفلتر." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="table-head text-right">
                  <th className="px-4 py-3 font-bold">الطالب</th>
                  <th className="px-4 py-3 font-bold">كود الدخول</th>
                  <th className="px-4 py-3 font-bold">الفصل</th>
                  <th className="px-4 py-3 font-bold">غياب</th>
                  <th className="px-4 py-3 font-bold">الحالة</th>
                  <th className="px-4 py-3 font-bold">إجراءات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/70">
                {data.students.map((s) => (
                  <tr key={s.id} className="hover:bg-paper/60">
                    <td className="px-4 py-3">
                      <div className="font-bold">{s.full_name}</div>
                      <div className="text-[11px] text-ink/40">{s.is_active ? 'حساب مفعّل' : 'حساب معطّل'}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <code dir="ltr" className="rounded-lg bg-paper px-2 py-1 text-[11px] font-bold">
                          {reveal[s.id] ?? s.student_code}
                        </code>
                        {!reveal[s.id] && (
                          <button onClick={() => showCode(s)} className="text-[11px] font-bold text-brand-600 hover:underline">
                            إظهار (يُسجَّل)
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-ink/60">{s.class_name ?? '—'}</td>
                    <td className="px-4 py-3 tabular-nums">{num(s.absences)}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={statusTone(s.status)}>{STATUS_LABELS[s.status] ?? s.status}</Badge>
                        {!s.guardian_phone && <Badge tone="bg-red-50 text-red-700">لا يوجد رقم ولي أمر</Badge>}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        <button onClick={() => reissue(s)} className="btn-ghost !px-2.5 !py-1.5 text-[11px]"><IconKey size={13} /> كود جديد</button>
                        <button onClick={() => toggle(s)} className={s.is_active ? 'btn-danger !px-2.5 !py-1.5 text-[11px]' : 'btn-ghost !px-2.5 !py-1.5 text-[11px]'}>
                          {s.is_active ? 'تعطيل' : 'تفعيل'}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="إضافة طالب جديد"
        footer={<><button className="btn-ghost" onClick={() => setCreateOpen(false)}>إلغاء</button>
          <button form="create-student" className="btn-primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'إنشاء الطالب والكود'}</button></>}>
        <form id="create-student" onSubmit={create} className="space-y-3">
          <Field label="اسم الطالب"><input className="input" required minLength={3} value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} placeholder="الاسم الثلاثي" /></Field>
          <Field label="الفصل">
            <Select value={form.classId} onChange={(v) => setForm({ ...form, classId: v })} placeholder="اختر الفصل"
              options={(data?.classes ?? []).map((c) => ({ value: c.id, label: `فصل ${c.name} — الصف ${c.grade_level}` }))} />
          </Field>
          <Field label="هاتف ولي الأمر" hint="مطلوب: عليه يوصل إشعار الغياب ورسالة النتيجة. 11 رقمًا يبدأ بـ010/011/012/015.">
            <input
              className="input"
              dir="ltr"
              required
              inputMode="numeric"
              pattern="01[0125][0-9]{8}"
              title="11 رقمًا يبدأ بـ010 أو 011 أو 012 أو 015"
              value={form.guardianPhone}
              onChange={(e) => setForm({ ...form, guardianPhone: e.target.value.replace(/[^\d]/g, '').slice(0, 11) })}
            />
          </Field>
          {formErr && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{formErr}</div>}
          <p className="text-[11px] leading-relaxed text-ink/45">سيُنشأ كود دخول ورقم سري تلقائيًا. الرقم السري يظهر مرة واحدة فقط.</p>
        </form>
      </Modal>

      <Modal open={!!creds} onClose={() => setCreds(null)} title="بيانات الدخول — تظهر مرة واحدة"
        footer={<button className="btn-primary" onClick={() => setCreds(null)}>تم</button>}>
        {creds && (
          <div className="space-y-3">
            <p className="text-xs text-ink/60">سلّم هذه البيانات للطالب أو ولي أمره. لا يمكن استرجاع الرقم السري لاحقًا؛ يمكن فقط إصدار كود جديد.</p>
            <div className="rounded-xl border border-line bg-paper p-4">
              <div className="text-xs font-bold text-ink/50">{creds.name}</div>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <div><div className="text-[11px] text-ink/45">كود الطالب</div><div dir="ltr" className="font-extrabold">{creds.code}</div></div>
                <div><div className="text-[11px] text-ink/45">الرقم السري</div><div dir="ltr" className="font-extrabold tracking-widest">{creds.pin}</div></div>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
