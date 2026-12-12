import { useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Modal, Field, Toast, Badge } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';
import { num, dateTime } from '../../lib/format';
import { IconPlus } from '../../components/Icons';

interface Resp {
  teachers: { id: string; employee_no: string; phone: string | null; status: string; profile_id: string; full_name: string; username: string; is_active: boolean; last_login_at: string | null }[];
  assignments: { teacher_id: string; class_name: string; subject_name: string }[];
  guardians: { id: string; phone: string; relation: string; status: string; full_name: string; username: string; is_active: boolean; children: number }[];
}

export default function AdminStaff() {
  const { data, loading, error, reload } = useFetch<Resp>('/admin/staff');
  const [tab, setTab] = useState<'teachers' | 'guardians'>('teachers');
  const [openT, setOpenT] = useState(false);
  const [openG, setOpenG] = useState(false);
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [tForm, setTForm] = useState({ fullName: '', username: '', password: '', phone: '' });
  const [gForm, setGForm] = useState({ fullName: '', username: '', password: '', phone: '', relation: 'father', studentIds: [] as string[] });
  const students = useFetch<{ students: { id: string; full_name: string; class_name: string | null }[] }>(openG ? '/admin/students' : null);

  const createTeacher = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      await api.post('/admin/teachers', { ...tForm, phone: tForm.phone || null });
      setToast('تم إنشاء حساب المدرس'); setOpenT(false);
      setTForm({ fullName: '', username: '', password: '', phone: '' });
      await reload();
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر الإنشاء'); } finally { setBusy(false); }
  };

  const createGuardian = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      await api.post('/admin/guardians', gForm);
      setToast('تم إنشاء حساب ولي الأمر وربطه بالأبناء'); setOpenG(false);
      setGForm({ fullName: '', username: '', password: '', phone: '', relation: 'father', studentIds: [] });
      await reload();
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر الإنشاء'); } finally { setBusy(false); }
  };

  const toggle = async (profileId: string, active: boolean) => {
    try {
      await api.patch(`/admin/users/${profileId}/status`, { isActive: !active });
      setToast(active ? 'تم تعطيل الحساب' : 'تم تفعيل الحساب');
      await reload();
    } catch (e: any) { setToast(e.message ?? 'تعذّر التغيير'); }
  };

  return (
    <Layout title="المدرسون وأولياء الأمور" subtitle="إدارة الكادر وحسابات المتابعة"
      actions={<button className="btn-primary" onClick={() => (tab === 'teachers' ? setOpenT(true) : setOpenG(true))}><IconPlus size={16} /> {tab === 'teachers' ? 'مدرس جديد' : 'ولي أمر جديد'}</button>}>
      <div className="mb-4 grid grid-cols-2 gap-1 rounded-xl border border-line bg-white p-1">
        {([['teachers', 'المدرسون'], ['guardians', 'أولياء الأمور']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`rounded-lg py-2 text-sm font-bold ${tab === k ? 'bg-brand-600 text-white' : 'text-ink/55'}`}>{l}</button>
        ))}
      </div>

      {loading ? <Spinner /> : error ? <ErrorBox message={error} onRetry={reload} /> : !data ? null : tab === 'teachers' ? (
        <Card>
          {!data.teachers.length ? <EmptyState title="لا يوجد مدرسون" /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-sm">
                <thead><tr className="table-head text-right">
                  <th className="px-4 py-3">المدرس</th><th className="px-4 py-3">الرقم الوظيفي</th><th className="px-4 py-3">المواد والفصول</th>
                  <th className="px-4 py-3">آخر دخول</th><th className="px-4 py-3">الحالة</th><th className="px-4 py-3"></th>
                </tr></thead>
                <tbody className="divide-y divide-line/70">
                  {data.teachers.map((t) => {
                    const asg = data.assignments.filter((a) => a.teacher_id === t.id);
                    return (
                      <tr key={t.id}>
                        <td className="px-4 py-3"><div className="font-bold">{t.full_name}</div><div className="text-[11px] text-ink/40" dir="ltr">{t.username}</div></td>
                        <td className="px-4 py-3 text-ink/60" dir="ltr">{t.employee_no}</td>
                        <td className="px-4 py-3 text-[11px] text-ink/55">{asg.length ? asg.map((a) => `${a.subject_name} (${a.class_name})`).join(' · ') : 'لا يوجد إسناد'}</td>
                        <td className="px-4 py-3 text-[11px] text-ink/45">{t.last_login_at ? dateTime(t.last_login_at) : 'لم يدخل بعد'}</td>
                        <td className="px-4 py-3"><Badge tone={t.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}>{t.is_active ? 'نشط' : 'معطّل'}</Badge></td>
                        <td className="px-4 py-3"><button onClick={() => toggle(t.profile_id, t.is_active)} className="btn-ghost !px-2.5 !py-1.5 text-[11px]">{t.is_active ? 'تعطيل' : 'تفعيل'}</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : (
        <Card>
          {!data.guardians.length ? <EmptyState title="لا يوجد أولياء أمور" /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] text-sm">
                <thead><tr className="table-head text-right">
                  <th className="px-4 py-3">ولي الأمر</th><th className="px-4 py-3">الهاتف</th><th className="px-4 py-3">الأبناء</th><th className="px-4 py-3">الحالة</th><th className="px-4 py-3"></th>
                </tr></thead>
                <tbody className="divide-y divide-line/70">
                  {data.guardians.map((g) => (
                    <tr key={g.id}>
                      <td className="px-4 py-3"><div className="font-bold">{g.full_name}</div><div className="text-[11px] text-ink/40" dir="ltr">{g.username}</div></td>
                      <td className="px-4 py-3 text-ink/60" dir="ltr">{g.phone}</td>
                      <td className="px-4 py-3 tabular-nums">{num(g.children)}</td>
                      <td className="px-4 py-3"><Badge tone={g.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}>{g.is_active ? 'نشط' : 'معطّل'}</Badge></td>
                      <td className="px-4 py-3"><button onClick={() => toggle(g.id, g.is_active)} className="btn-ghost !px-2.5 !py-1.5 text-[11px]">{g.is_active ? 'تعطيل' : 'تفعيل'}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      <Modal open={openT} onClose={() => setOpenT(false)} title="إضافة مدرس"
        footer={<><button className="btn-ghost" onClick={() => setOpenT(false)}>إلغاء</button><button form="tf" className="btn-primary" disabled={busy}>{busy ? 'جارٍ…' : 'إنشاء'}</button></>}>
        <form id="tf" onSubmit={createTeacher} className="space-y-3">
          <Field label="الاسم الكامل"><input className="input" required value={tForm.fullName} onChange={(e) => setTForm({ ...tForm, fullName: e.target.value })} /></Field>
          <Field label="اسم المستخدم" hint="حروف إنجليزية وأرقام فقط"><input className="input" dir="ltr" required value={tForm.username} onChange={(e) => setTForm({ ...tForm, username: e.target.value })} /></Field>
          <Field label="كلمة مرور مبدئية" hint="8 أحرف على الأقل — سيُطلب تغييرها عند أول دخول"><input className="input" dir="ltr" type="text" required minLength={8} value={tForm.password} onChange={(e) => setTForm({ ...tForm, password: e.target.value })} /></Field>
          <Field label="الهاتف (اختياري)"><input className="input" dir="ltr" value={tForm.phone} onChange={(e) => setTForm({ ...tForm, phone: e.target.value })} /></Field>
          {err && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{err}</div>}
        </form>
      </Modal>

      <Modal open={openG} onClose={() => setOpenG(false)} title="إضافة ولي أمر"
        footer={<><button className="btn-ghost" onClick={() => setOpenG(false)}>إلغاء</button><button form="gf" className="btn-primary" disabled={busy}>{busy ? 'جارٍ…' : 'إنشاء وربط'}</button></>}>
        <form id="gf" onSubmit={createGuardian} className="space-y-3">
          <Field label="الاسم الكامل"><input className="input" required value={gForm.fullName} onChange={(e) => setGForm({ ...gForm, fullName: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="اسم المستخدم"><input className="input" dir="ltr" required value={gForm.username} onChange={(e) => setGForm({ ...gForm, username: e.target.value })} /></Field>
            <Field label="كلمة مرور مبدئية"><input className="input" dir="ltr" required minLength={8} value={gForm.password} onChange={(e) => setGForm({ ...gForm, password: e.target.value })} /></Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="الهاتف"><input className="input" dir="ltr" required value={gForm.phone} onChange={(e) => setGForm({ ...gForm, phone: e.target.value })} /></Field>
            <Field label="صلة القرابة">
              <select className="input" value={gForm.relation} onChange={(e) => setGForm({ ...gForm, relation: e.target.value })}>
                <option value="father">الأب</option><option value="mother">الأم</option><option value="guardian">ولي أمر</option><option value="other">أخرى</option>
              </select>
            </Field>
          </div>
          <Field label="الأبناء" hint="اختر طالبًا واحدًا على الأقل — الربط يحتاج تحقق الإدارة.">
            <div className="max-h-40 overflow-auto rounded-xl border border-line p-2">
              {students.data?.students.map((s) => (
                <label key={s.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs hover:bg-paper">
                  <input type="checkbox" checked={gForm.studentIds.includes(s.id)}
                    onChange={(e) => setGForm({ ...gForm, studentIds: e.target.checked ? [...gForm.studentIds, s.id] : gForm.studentIds.filter((x) => x !== s.id) })} />
                  <span className="font-bold">{s.full_name}</span>
                  <span className="text-ink/40">{s.class_name ?? ''}</span>
                </label>
              ))}
            </div>
          </Field>
          {err && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{err}</div>}
        </form>
      </Modal>

      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
