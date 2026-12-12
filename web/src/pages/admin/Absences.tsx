import { useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Field, Select, Spinner, ErrorBox, Toast, EmptyState, Badge } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';

const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const num = (v: any) => (v == null ? 0 : Number(v));
const date = (s: string) => new Date(`${s}T00:00:00`).toLocaleDateString('ar-EG', { day: 'numeric', month: 'long', year: 'numeric' });

interface Candidate { teacher_id: string; full_name: string; employee_no: string | null; same_subject: boolean; coverages_today: number }
interface Lesson {
  coverage_id: string; lesson_date: string; period_no: number; class_name: string; subject_name: string;
  absent_teacher_name: string; starts_at: string | null; ends_at: string | null;
  candidates: Candidate[]; noCandidate: boolean;
}
interface Resp {
  date: string; dayOfWeek: number;
  absences: { id: string; teacher_id: string; teacher_name: string; kind: string; period_no: number | null; reason: string | null; lessons: number; open_lessons: number }[];
  lessons: Lesson[];
  teachers: { id: string; full_name: string; employee_no: string | null }[];
  openCount: number;
}
interface ReportRow { teacher_id: string; full_name: string; absence_days: number; lessons_missed: number; lessons_uncovered: number; coverages_taken: number }

export default function AdminAbsences() {
  const [day, setDay] = useState(() => new Date().toLocaleDateString('en-CA'));
  const { data, loading, error, reload } = useFetch<Resp>(`/admin/teacher-absences?date=${day}`);
  const [teacher, setTeacher] = useState('');
  const [kind, setKind] = useState<'full_day' | 'period'>('full_day');
  const [period, setPeriod] = useState('1');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'err' } | null>(null);
  const [err, setErr] = useState('');
  const [month, setMonth] = useState(() => new Date().toLocaleDateString('en-CA').slice(0, 7));
  const report = useFetch<{ month: string; teachers: ReportRow[] }>(`/admin/teacher-absence-report?month=${month}`);

  const fail = (e: any) => setToast({ message: e?.message ?? 'تعذّر تنفيذ الطلب', tone: 'err' });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!teacher) { setErr('اختر المدرس الغايب'); return; }
    setBusy(true); setErr('');
    try {
      const r = await api.post<{ uncoveredLessons: number }>('/admin/teacher-absences', {
        teacherId: teacher, date: day, kind, periodNo: kind === 'period' ? Number(period) : null, reason
      });
      setToast({ message: r.uncoveredLessons > 0
        ? `تم تسجيل الغياب — ${num(r.uncoveredLessons)} حصة بقت مكشوفة`
        : 'تم تسجيل الغياب — مفيش حصص ليه في اليوم ده', tone: 'ok' });
      setReason(''); await reload();
    } catch (e2) { fail(e2); } finally { setBusy(false); }
  };

  const assign = async (lesson: Lesson, sub: Candidate) => {
    setBusy(true);
    try {
      await api.post(`/admin/coverages/${lesson.coverage_id}/assign`, { substituteTeacherId: sub.teacher_id });
      setToast({ message: `اتعيّن ${sub.full_name} على الحصة ${num(lesson.period_no)}`, tone: 'ok' });
      await reload();
    } catch (e2) { fail(e2); } finally { setBusy(false); }
  };

  const unassign = async (lesson: Lesson) => {
    setBusy(true);
    try {
      await api.post(`/admin/coverages/${lesson.coverage_id}/unassign`);
      setToast({ message: 'الحصة رجعت مكشوفة', tone: 'ok' });
      await reload();
    } catch (e2) { fail(e2); } finally { setBusy(false); }
  };

  const removeAbsence = async (id: string) => {
    setBusy(true);
    try {
      await api.delete(`/admin/teacher-absences/${id}`);
      setToast({ message: 'اتلغى الغياب', tone: 'ok' });
      await reload();
    } catch (e2) { fail(e2); } finally { setBusy(false); }
  };

  const teacherOpts = (data?.teachers ?? []).map((t) => ({ value: t.id, label: t.full_name }));

  return (
    <Layout title="غياب المدرس والبديل" subtitle="سجّل الغياب، والنظام يقولك الحصص اللي بقت من غير مدرس ومين فاضي ياخدها">
      <div className="space-y-5">
        <Card className="card-pad">
          <SectionTitle title="اليوم" hint="كل الشاشة بتتحرك على اليوم المختار" />
          <div className="flex flex-wrap items-end gap-3">
            <Field label="التاريخ">
              <input type="date" className="input" dir="ltr" value={day} onChange={(e) => setDay(e.target.value)} />
            </Field>
            {data && <div className="pb-2 text-xs text-ink/50">{DAYS[data.dayOfWeek]} — {date(data.date)}</div>}
          </div>
        </Card>

        <Card className="card-pad">
          <SectionTitle title="تسجيل غياب" hint="يوم كامل أو حصة معينة — الحصص المكشوفة بتتولّد من الجدول تلقائيًا" />
          <form onSubmit={save} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="المدرس الغايب"><Select value={teacher} onChange={setTeacher} options={teacherOpts} placeholder="اختر المدرس" /></Field>
            <Field label="نوع الغياب">
              <Select value={kind} onChange={(v) => setKind(v as any)} options={[
                { value: 'full_day', label: 'يوم كامل' }, { value: 'period', label: 'حصة معينة' }
              ]} />
            </Field>
            {kind === 'period' && (
              <Field label="رقم الحصة">
                <Select value={period} onChange={setPeriod} options={[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ value: String(n), label: `الحصة ${n}` }))} />
              </Field>
            )}
            <Field label="السبب (اختياري)"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مرضي، ظرف طارئ…" /></Field>
            <div className="flex items-end">
              <button className="btn-primary w-full" disabled={busy}>{busy ? 'جارٍ…' : 'سجّل الغياب'}</button>
            </div>
          </form>
          {err && <div className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{err}</div>}
        </Card>

        <Card className="card-pad">
          <SectionTitle title="غياب اليوم" hint="الغياب المسجّل على اليوم المختار" />
          {loading ? <Spinner /> : error ? <ErrorBox message={error} onRetry={reload} /> : !data?.absences.length ? (
            <EmptyState title="مفيش غياب مسجّل في اليوم ده" hint="سجّل غياب من الكارت اللي فوق، وهتلاقي الحصص المكشوفة تحت." />
          ) : (
            <ul className="space-y-2">
              {data.absences.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line/70 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-extrabold">{a.teacher_name}</span>
                    <Badge>{a.kind === 'full_day' ? 'يوم كامل' : `الحصة ${num(a.period_no)}`}</Badge>
                    <Badge tone={a.open_lessons > 0 ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-700'}>
                      {a.open_lessons > 0 ? `${num(a.open_lessons)} حصة لسه مكشوفة` : 'كل الحصص اتغطت'}
                    </Badge>
                    {a.reason && <span className="text-[11px] text-ink/50">{a.reason}</span>}
                  </div>
                  <button className="btn-ghost !px-3 !py-1.5 !text-xs" disabled={busy} onClick={() => removeAbsence(a.id)}>إلغاء الغياب</button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="card-pad">
          <SectionTitle title="الحصص المكشوفة" hint="مفيش حصة بتختفي لحد ما حد يغطيها — والمرشحين مرتّبين: نفس المادة الأول" />
          {!data?.lessons.length ? (
            <EmptyState title="مفيش حصص مكشوفة" hint="كل حصة ليها مدرس." />
          ) : (
            <ul className="space-y-3">
              {data.lessons.map((l) => (
                <li key={l.coverage_id} className="rounded-xl border border-amber-200 bg-amber-50/40 px-3 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="bg-amber-100 text-amber-900">الحصة {num(l.period_no)}</Badge>
                      {l.starts_at && <span className="text-[11px] tabular-nums text-ink/50" dir="ltr">{l.starts_at}–{l.ends_at}</span>}
                      <span className="text-sm font-extrabold">{l.subject_name}</span>
                      <Badge>فصل {l.class_name}</Badge>
                      <span className="text-[11px] text-ink/60">كان المفروض: {l.absent_teacher_name}</span>
                    </div>
                  </div>
                  {l.noCandidate ? (
                    <div className="mt-2 rounded-lg bg-red-50 px-2.5 py-2 text-xs font-bold text-red-700">
                      مفيش مدرس فاضي في الحصة دي
                    </div>
                  ) : (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {l.candidates.slice(0, 6).map((c) => (
                        <button key={c.teacher_id} className="btn-ghost !px-3 !py-1.5 !text-xs" disabled={busy}
                                onClick={() => assign(l, c)}>
                          {c.full_name}
                          {c.same_subject && <span className="ms-1 text-[10px] font-bold text-emerald-700">نفس المادة</span>}
                          {c.coverages_today > 0 && <span className="ms-1 text-[10px] text-ink/40">(غطّى {num(c.coverages_today)})</span>}
                        </button>
                      ))}
                      {l.candidates.length > 6 && <span className="self-center text-[11px] text-ink/40">+{num(l.candidates.length - 6)} كمان</span>}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="card-pad">
          <SectionTitle title="تقرير غياب المدرسين بالشهر" hint="ده اللي بيتحاسب عليه في الآخر" />
          <div className="mb-3 w-44">
            <Field label="الشهر"><input type="month" className="input" dir="ltr" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
          </div>
          {report.loading ? <Spinner /> : report.error ? <ErrorBox message={report.error} onRetry={report.reload} /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead><tr className="table-head text-right">
                  <th className="px-3 py-2">المدرس</th><th className="px-3 py-2">أيام الغياب</th>
                  <th className="px-3 py-2">حصص فاتت</th><th className="px-3 py-2">حصص لسه مكشوفة</th>
                  <th className="px-3 py-2">حصص غطّاها</th>
                </tr></thead>
                <tbody>
                  {(report.data?.teachers ?? []).filter((t) => t.absence_days > 0 || t.coverages_taken > 0).map((t) => (
                    <tr key={t.teacher_id} className="border-t border-line/60">
                      <td className="px-3 py-2 font-bold">{t.full_name}</td>
                      <td className="px-3 py-2 tabular-nums">{num(t.absence_days)}</td>
                      <td className="px-3 py-2 tabular-nums">{num(t.lessons_missed)}</td>
                      <td className={`px-3 py-2 tabular-nums ${t.lessons_uncovered > 0 ? 'font-bold text-red-700' : ''}`}>{num(t.lessons_uncovered)}</td>
                      <td className="px-3 py-2 tabular-nums text-emerald-700">{num(t.coverages_taken)}</td>
                    </tr>
                  ))}
                  {!(report.data?.teachers ?? []).some((t) => t.absence_days > 0 || t.coverages_taken > 0) && (
                    <tr><td colSpan={5} className="px-3 py-6 text-center text-xs text-ink/50">مفيش غياب ولا تغطيات في الشهر ده</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
      {toast && <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />}
    </Layout>
  );
}
