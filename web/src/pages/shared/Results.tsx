import { Link } from 'react-router-dom';
import { useEffect, useMemo, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Badge, Select } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { api, ApiError } from '../../lib/api';
import { useFetch } from '../../lib/useFetch';
import { num } from '../../lib/format';

interface Component { component_id: string | null; name: string; weight: number; obtained: number; possible: number; percent: number | null; exams: number }
interface SubjectResult {
  subject_id: string; subject_name: string; subject_total: number;
  obtained_marks: number | null; percent: number | null; grade: string;
  components: Component[]; final: boolean; note: string | null;
}
interface StudentResult {
  student_id: string; full_name: string; student_code: string;
  subjects: SubjectResult[]; total_obtained: number; total_possible: number;
  percent: number | null; grade: string;
}
interface TermResp { term: { id: string; name: string } | null; students?: StudentResult[]; student?: StudentResult | null; className?: string }

const gradeTone = (g: string) => {
  if (g === 'امتياز' || g === 'جيد جدًا') return 'bg-emerald-50 text-emerald-700';
  if (g === 'جيد' || g === 'مقبول') return 'bg-brand-50 text-brand-700';
  if (g === 'دور ثان') return 'bg-amber-50 text-amber-800';
  if (g === 'راسب') return 'bg-red-50 text-red-700';
  return 'bg-ink/5 text-ink/60';
};

function ResultTable({ student }: { student: StudentResult }) {
  return (
    <ul className="divide-y divide-line/60">
      {student.subjects.map((s) => {
        const defined = s.components.some((c) => c.component_id);
        return (
          <li key={s.subject_id} className="py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-bold">{s.subject_name}</span>
              <div className="flex items-center gap-2">
                <span className="text-xs tabular-nums text-ink/60">
                  {s.obtained_marks == null ? '—' : num(s.obtained_marks)} من {num(s.subject_total)}
                </span>
                <Badge tone={gradeTone(s.grade)}>{s.grade}</Badge>
              </div>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink/45">
              <span className="tabular-nums">{s.percent == null ? 'لا توجد درجات منشورة' : <span dir="ltr">{num(s.percent)}%</span>}</span>
              {defined && <span>{s.components.map((c) => `${c.name} ${num(c.weight)}٪`).join(' · ')}</span>}
              {!s.final && <span className="font-bold text-amber-700">غير نهائية</span>}
            </div>
          </li>
        );
      })}
      <li className="flex flex-wrap items-center justify-between gap-2 bg-paper -mx-4 px-4 py-3">
        <span className="text-sm font-extrabold">المجموع</span>
        <div className="flex items-center gap-2">
          <span className="text-xs tabular-nums font-bold">
            {num(student.total_obtained)} من {num(student.total_possible)}
            {student.percent != null && (
              <span className="text-ink/50"> · <span dir="ltr">{num(student.percent)}%</span></span>
            )}
          </span>
          <Badge tone={gradeTone(student.grade)}>{student.grade}</Badge>
        </div>
      </li>
    </ul>
  );
}

export default function ResultsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const classes = useFetch<{ classes: { id: string; name: string }[] }>(isAdmin ? '/admin/classes' : null);
  const [classId, setClassId] = useState('');
  const [data, setData] = useState<TermResp | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [kid, setKid] = useState('');

  useEffect(() => {
    if (isAdmin && !classId && classes.data?.classes.length) setClassId(classes.data.classes[0].id);
  }, [isAdmin, classId, classes.data]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      setLoading(true); setError('');
      try {
        if (isAdmin) {
          if (!classId) { setLoading(false); return; }
          const r = await api.get<TermResp>(`/admin/results?classId=${classId}`);
          if (!cancelled) setData(r);
        } else if (user?.role === 'student') {
          const r = await api.get<TermResp>('/student/term-result');
          if (!cancelled) setData(r);
        } else if (user?.role === 'guardian') {
          const kids = await api.get<{ children: { student_id: string; full_name: string }[] }>('/guardian/children');
          const first = kid || kids.children[0]?.student_id || '';
          if (!first) { if (!cancelled) { setData({ term: null, student: null }); setLoading(false); } return; }
          if (!kid && !cancelled) setKid(first);
          const r = await api.get<TermResp>(`/guardian/children/${first}/result`);
          if (!cancelled) setData(r);
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof ApiError ? e.message : 'تعذّر تحميل النتيجة.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void run();
    return () => { cancelled = true; };
  }, [isAdmin, classId, user?.role, kid]);

  const title = isAdmin ? 'نتيجة الترم' : 'النتيجة';
  const classOptions = useMemo(
    () => (classes.data?.classes ?? []).map((c) => ({ value: c.id, label: `فصل ${c.name}` })), [classes.data]);

  if (loading) return <Layout title={title}><Spinner /></Layout>;
  if (error) return <Layout title={title}><ErrorBox message={error} /></Layout>;

  return (
    <Layout title={title} subtitle={data?.term?.name ?? 'لا يوجد ترم حالي'}>
      <div className="space-y-4">
        {isAdmin && (
          <Card className="card-pad print:hidden">
            <SectionTitle
              title="الفصل"
              hint="المجموع = أعمال السنة + امتحان الترم حسب أوزان كل مادة. الدرجات غير المنشورة تجعل النتيجة غير نهائية."
              action={
                <div className="w-48">
                  <Select value={classId} onChange={setClassId} options={classOptions} ariaLabel="الفصل" />
              <Link to={`/admin/results/print?classId=${classId}`} className="btn-ghost !px-3 !py-2 !text-xs whitespace-nowrap">
                طباعة نتائج الفصل
              </Link>
                </div>
              }
            />
          </Card>
        )}

        {!data?.term ? <EmptyState title="لا توجد نتيجة بعد" hint="النتيجة تظهر بعد نشر درجات الترم." />
          : isAdmin ? (
            !data.students?.length ? <EmptyState title="لا توجد درجات منشورة لهذا الفصل" /> : (
              <div className="space-y-4">
                {data.students.map((s) => (
                  <Card key={s.student_id} className="card-pad">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-extrabold">{s.full_name}</div>
                        <div className="text-[11px] text-ink/40" dir="ltr">{s.student_code}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge tone={gradeTone(s.grade)}>{s.grade}</Badge>
                        <Link to={`/admin/results/${s.student_id}/print`} className="btn-ghost !px-2.5 !py-1.5 text-[11px]">ورقة النتيجة</Link>
                      </div>
                    </div>
                    <ResultTable student={s} />
                  </Card>
                ))}
              </div>
            )
          ) : !data.student ? <EmptyState title="لا توجد نتيجة بعد" hint="تظهر النتيجة بعد نشر درجات الترم." />
            : (
              <Card className="card-pad">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-extrabold">{data.student.full_name}</div>
                    <div className="text-[11px] text-ink/40" dir="ltr">{data.student.student_code}</div>
                  </div>
                  <Badge tone={gradeTone(data.student.grade)}>{data.student.grade}</Badge>
                </div>
                <ResultTable student={data.student} />
              </Card>
            )}
      </div>
    </Layout>
  );
}
