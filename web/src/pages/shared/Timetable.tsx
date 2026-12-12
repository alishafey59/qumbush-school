import { useEffect, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Modal, Field, Toast, Badge, Select } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { useSchoolOptions } from '../../lib/options';
import { useAuth } from '../../lib/auth';
import { api } from '../../lib/api';
import { DAYS, num } from '../../lib/format';
import { IconPlus } from '../../components/Icons';

interface ExamRow { id: string; title: string; exam_date: string; max_score: number; subject_name: string; class_name: string; component_name: string }
interface Slot { id: string; class_id: string; class_name: string; subject_id: string; subject_name: string; teacher_id: string | null; teacher_name: string | null; day_of_week: number; period_no: number; starts_at: string; ends_at: string }

export default function TimetablePage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const opts = useSchoolOptions();
  const [classId, setClassId] = useState('');
  const { data, loading, error, reload } = useFetch<{ slots: Slot[]; classes: { id: string; name: string }[] }>(`/timetable?classId=${classId}`);
  const staff = useFetch<{ teachers: { id: string; full_name: string }[] }>(isAdmin ? '/admin/staff' : null);
  const exams = useFetch<{ exams: ExamRow[]; today: string }>('/exams/schedule');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState('');
  const [form, setForm] = useState({ dayOfWeek: '0', periodNo: '1', subjectId: '', teacherId: '', startsAt: '08:00', endsAt: '08:45' });

  useEffect(() => {
    if (!classId && data?.classes.length) setClassId(data.classes[0].id);
  }, [data, classId]);

  const slots = data?.slots ?? [];
  const days = [...new Set(slots.map((s) => s.day_of_week))].sort((x, y) => x - y);
  const periods = [...new Set(slots.map((s) => s.period_no))].sort((x, y) => x - y);

  const add = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      await api.post('/timetable', {
        classId, subjectId: form.subjectId, teacherId: form.teacherId || null,
        dayOfWeek: Number(form.dayOfWeek), periodNo: Number(form.periodNo),
        startsAt: form.startsAt, endsAt: form.endsAt
      });
      setToast('تمت إضافة الحصة'); setOpen(false); await reload();
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر الحفظ'); } finally { setBusy(false); }
  };

  const del = async (id: string) => {
    if (!confirm('حذف هذه الحصة من الجدول؟')) return;
    try { await api.delete(`/timetable/${id}`); setToast('تم الحذف'); await reload(); }
    catch (e: any) { setToast(e.message ?? 'تعذّر الحذف'); }
  };

  return (
    <Layout title="الجدول الدراسي" subtitle={isAdmin ? 'إدارة الحصص — النظام يرفض تعارض المدرس أو الفصل' : 'جدولك الأسبوعي'}
      actions={isAdmin ? <button className="btn-primary" onClick={() => setOpen(true)}><IconPlus size={16} /> حصة</button> : undefined}>
      <Card className="card-pad mb-4">
        <Select
          className="w-full sm:w-64"
          value={classId}
          onChange={setClassId}
          ariaLabel="اختيار الفصل"
          placeholder="اختر الفصل"
          options={(data?.classes ?? opts.classes).map((c) => ({ value: c.id, label: `فصل ${c.name}` }))}
        />
      </Card>

      <Card>
        {loading ? <Spinner /> : error ? <div className="p-4"><ErrorBox message={error} onRetry={reload} /></div> : !slots.length ? <EmptyState title="لا توجد حصص لهذا الفصل" hint={isAdmin ? 'أضف أول حصة من زر «حصة».' : 'لم يُنشر جدول لهذا الفصل بعد.'} /> : (
          <>
            {/* هاتف: يوم بيوم */}
            <div className="divide-y divide-line/70 lg:hidden">
              {days.map((d) => (
                <div key={d} className="p-4">
                  <div className="mb-2 text-xs font-extrabold text-brand-700">{DAYS[d]}</div>
                  <ul className="space-y-1.5">
                    {slots.filter((s) => s.day_of_week === d).map((s) => (
                      <li key={s.id} className="flex items-center justify-between rounded-lg bg-paper px-3 py-2 text-xs">
                        <span className="font-bold">ح{num(s.period_no)} · {s.subject_name}</span>
                        <span className="text-ink/45">{s.teacher_name ?? '—'} · <span dir="ltr">{s.starts_at}</span></span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>

            {/* كمبيوتر: جدول */}
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-sm">
                <thead><tr className="table-head">
                  <th className="px-3 py-3 text-right">الحصة</th>
                  {days.map((d) => <th key={d} className="px-3 py-3 text-right">{DAYS[d]}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-line/70">
                  {periods.map((p) => (
                    <tr key={p}>
                      <td className="px-3 py-2.5 font-bold">ح{num(p)}</td>
                      {days.map((d) => {
                        const s = slots.find((x) => x.day_of_week === d && x.period_no === p);
                        return (
                          <td key={d} className="px-3 py-2.5">
                            {s ? (
                              <div className="rounded-lg bg-brand-50/60 px-2.5 py-1.5">
                                <div className="text-xs font-bold">{s.subject_name}</div>
                                <div className="text-[10px] text-ink/45">{s.teacher_name ?? '—'} · <span dir="ltr">{s.starts_at}</span></div>
                                {isAdmin && <button onClick={() => del(s.id)} className="mt-1 text-[10px] font-bold text-red-600 hover:underline">حذف</button>}
                              </div>
                            ) : <span className="text-ink/20">—</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>

      <Card className="card-pad">
        <SectionTitle title="جدول الامتحانات" hint="امتحانات فصلك — التاريخ والمادة ونوع التقييم." />
        {exams.loading ? <Spinner /> : exams.error ? <ErrorBox message={exams.error} onRetry={exams.reload} /> : !exams.data?.exams.length ? (
          <EmptyState title="لا توجد امتحانات مجدولة" hint="تظهر هنا بعد أن تحدد الإدارة تاريخ الامتحان." />
        ) : (
          <ul className="divide-y divide-line/60">
            {exams.data.exams.map((e) => {
              const days = Math.round((new Date(e.exam_date).getTime() - new Date(exams.data!.today).getTime()) / 86400000);
              return (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-bold">{e.subject_name} — {e.title}</div>
                    <div className="text-[11px] text-ink/45">فصل {e.class_name} · {e.component_name} · من {num(e.max_score)}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs tabular-nums text-ink/60" dir="ltr">{e.exam_date}</span>
                    <Badge tone={days < 0 ? 'bg-ink/5 text-ink/50' : days === 0 ? 'bg-red-50 text-red-700' : days <= 3 ? 'bg-amber-50 text-amber-800' : 'bg-brand-50 text-brand-700'}>
                      {days < 0 ? 'انتهى' : days === 0 ? 'اليوم' : days === 1 ? 'غدًا' : `بعد ${num(days)} يوم`}
                    </Badge>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Modal open={open} onClose={() => setOpen(false)} title="إضافة حصة"
        footer={<><button className="btn-ghost" onClick={() => setOpen(false)}>إلغاء</button><button form="tf" className="btn-primary" disabled={busy}>{busy ? 'جارٍ…' : 'إضافة'}</button></>}>
        <form id="tf" onSubmit={add} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="اليوم">
              <Select value={form.dayOfWeek} onChange={(v) => setForm({ ...form, dayOfWeek: v })}
                options={[0, 1, 2, 3, 4].map((d) => ({ value: String(d), label: DAYS[d] }))} />
            </Field>
            <Field label="رقم الحصة">
              <input className="input" type="number" min={1} max={12} value={form.periodNo} onChange={(e) => setForm({ ...form, periodNo: e.target.value })} />
            </Field>
          </div>
          <Field label="المادة">
            <Select value={form.subjectId} onChange={(v) => setForm({ ...form, subjectId: v })}
              options={opts.subjects.map((s) => ({ value: s.id, label: s.name }))} />
          </Field>
          <Field label="المدرس">
            <Select value={form.teacherId} onChange={(v) => setForm({ ...form, teacherId: v })} placeholder="بدون إسناد"
              options={(staff.data?.teachers ?? []).map((t) => ({ value: t.id, label: t.full_name }))} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="من"><input className="input" dir="ltr" type="time" value={form.startsAt} onChange={(e) => setForm({ ...form, startsAt: e.target.value })} /></Field>
            <Field label="إلى"><input className="input" dir="ltr" type="time" value={form.endsAt} onChange={(e) => setForm({ ...form, endsAt: e.target.value })} /></Field>
          </div>
          {err && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{err}</div>}
        </form>
      </Modal>
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
