import { Link } from 'react-router-dom';
import { useMemo, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Toast, Select, Field, Badge } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api, ApiError } from '../../lib/api';
import { num, date } from '../../lib/format';

interface Exam {
  id: string; title: string; max_score: number; weight: number; exam_date: string | null; status: string;
  subject_name: string; class_name: string; teacher_name: string | null; graded: number;
}
interface ClassesResp { classes: { id: string; name: string }[]; subjects: { id: string; name: string; code: string }[] }
interface StaffResp { teachers: { id: string; full_name: string }[] }

export default function AdminExams() {
  const exams = useFetch<{ exams: Exam[] }>('/admin/exams');
  const lists = useFetch<ClassesResp>('/admin/classes');
  const staff = useFetch<StaffResp>('/admin/staff');

  const [title, setTitle] = useState('');
  const [classId, setClassId] = useState('');
  const [subjectId, setSubjectId] = useState('');
  const [teacherId, setTeacherId] = useState('');
  const [maxScore, setMaxScore] = useState('20');
  const [weight, setWeight] = useState('1');
  const [examDate, setExamDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'err' } | null>(null);

  const classOptions = useMemo(
    () => (lists.data?.classes ?? []).map((c) => ({ value: c.id, label: `فصل ${c.name}` })), [lists.data]);
  const subjectOptions = useMemo(
    () => (lists.data?.subjects ?? []).map((s) => ({ value: s.id, label: s.name })), [lists.data]);
  const teacherOptions = useMemo(
    () => (staff.data?.teachers ?? []).map((t) => ({ value: t.id, label: t.full_name })), [staff.data]);

  const create = async () => {
    if (title.trim().length < 2) { setToast({ message: 'اكتب اسم الامتحان', tone: 'err' }); return; }
    if (!classId || !subjectId) { setToast({ message: 'اختر الفصل والمادة', tone: 'err' }); return; }
    setBusy(true);
    try {
      const res = await api.post<{ examId: string; assignmentCreated: boolean }>('/admin/exams', {
        title: title.trim(), classId, subjectId, teacherId: teacherId || null,
        maxScore: Number(maxScore), weight: Number(weight) || 1,
        examDate: examDate || null
      });
      setToast({
        message: res.assignmentCreated
          ? 'تم إنشاء الامتحان، وأُسند المدرس للفصل والمادة تلقائيًا'
          : 'تم إنشاء الامتحان',
        tone: 'ok'
      });
      setTitle('');
      await exams.reload();
    } catch (e) {
      setToast({ message: e instanceof ApiError ? e.message : 'تعذّر إنشاء الامتحان.', tone: 'err' });
    } finally {
      setBusy(false);
    }
  };

  if (exams.loading || lists.loading) return <Layout title="الامتحانات"><Spinner /></Layout>;
  if (exams.error) return <Layout title="الامتحانات"><ErrorBox message={exams.error} onRetry={exams.reload} /></Layout>;

  return (
    <Layout title="الامتحانات" subtitle="إنشاء امتحان وإسناده لمدرس ليبدأ إدخال الدرجات">
      {toast && <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />}
      <div className="space-y-4">
        <Card className="card-pad">
          <SectionTitle title="امتحان جديد" hint="بعد الإنشاء يظهر للمدرس في «امتحاناتي» ويستطيع إدخال الدرجات." />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="sm:col-span-2 lg:col-span-1">
              <Field label="اسم الامتحان">
                <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="امتحان الشهر الأول" />
              </Field>
            </div>
            <Field label="الفصل">
              <Select value={classId} onChange={setClassId} options={classOptions} ariaLabel="الفصل" />
            </Field>
            <Field label="المادة">
              <Select value={subjectId} onChange={setSubjectId} options={subjectOptions} ariaLabel="المادة" />
            </Field>
            <Field label="المدرس (اختياري)">
              <Select value={teacherId} onChange={setTeacherId} options={teacherOptions} placeholder="بدون مدرس" ariaLabel="المدرس" />
            </Field>
            <Field label="الدرجة العظمى">
              <input className="input text-center tabular-nums" dir="ltr" inputMode="decimal" value={maxScore} onChange={(e) => setMaxScore(e.target.value.replace(/[^\d.]/g, ''))} />
            </Field>
            <Field label="الوزن في المجموع">
              <input className="input text-center tabular-nums" dir="ltr" inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value.replace(/[^\d.]/g, ''))} />
            </Field>
            <Field label="تاريخ الامتحان (اختياري)">
              <input type="date" className="input" value={examDate} onChange={(e) => setExamDate(e.target.value)} />
            </Field>
          </div>
          <div className="mt-4 flex justify-end">
            <button className="btn-primary" onClick={create} disabled={busy}>{busy ? 'جارٍ الإنشاء…' : 'إنشاء الامتحان'}</button>
          </div>
        </Card>

        <Card className="card-pad">
          <SectionTitle title="الامتحانات" hint="آخر ١٠٠ امتحان" />
          {!exams.data?.exams.length ? <EmptyState title="لا توجد امتحانات بعد" hint="أنشئ أول امتحان من الأعلى." /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead><tr className="table-head text-right">
                  <th className="px-3 py-2">الامتحان</th><th className="px-3 py-2">الفصل</th>
                  <th className="px-3 py-2">المدرس</th><th className="px-3 py-2">التاريخ</th>
                  <th className="px-3 py-2">مُدخلة</th><th className="px-3 py-2">الدرجة</th>
                </tr></thead>
                <tbody className="divide-y divide-line/70">
                  {exams.data.exams.map((e) => (
                    <tr key={e.id}>
                      <td className="px-3 py-2.5">
                        <div className="font-bold">{e.title}</div>
                        <div className="text-[11px] text-ink/45">{e.subject_name}</div>
                      </td>
                      <td className="px-3 py-2.5 text-ink/60">{e.class_name}</td>
                      <td className="px-3 py-2.5 text-ink/60">{e.teacher_name ?? <Badge tone="bg-red-50 text-red-700">بدون مدرس</Badge>}</td>
                      <td className="px-3 py-2.5 text-[11px] text-ink/45">{e.exam_date ? date(e.exam_date) : '—'}</td>
                      <td className="px-3 py-2.5 tabular-nums">{num(e.graded)}</td>
                      <td className="px-3 py-2.5 tabular-nums text-ink/60">{num(e.max_score)}</td>
                      <td className="px-3 py-2.5">
                        <Link to={`/admin/exams/${e.id}/seating`} className="whitespace-nowrap text-[11px] font-bold text-brand-700 hover:underline">
                          كشف المناداة
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
    </Layout>
  );
}
