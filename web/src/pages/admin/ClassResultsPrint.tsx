import { useEffect, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { Layout } from '../../components/Layout';
import { Card, Spinner, ErrorBox, EmptyState } from '../../components/ui';
import { ResultSheet, type StudentResult, type ClassInfo } from '../../components/ResultSheet';
import { api } from '../../lib/api';

interface Resp {
  school?: { name: string; address: string; phone: string };
  term: { id: string; name: string } | null;
  class: ClassInfo | null;
  rankAvailable: boolean;
  incompleteCount?: number;
  classSize: number;
  printedAt: string;
  students: StudentResult[];
}

/** طباعة نتائج الفصل: ورقة لكل طالب، كل واحدة في صفحة لوحدها. */
export default function ClassResultsPrint() {
  const [sp] = useSearchParams();
  const classId = sp.get('classId') ?? '';
  const termId = sp.get('termId');
  const [data, setData] = useState<Resp | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!classId) { setErr('اختر الفصل أولًا من صفحة النتائج.'); return; }
    let alive = true;
    api.get<Resp>(`/admin/results/print?classId=${classId}${termId ? `&termId=${termId}` : ''}`)
      .then((d) => { if (alive) setData(d); })
      .catch((e: any) => { if (alive) setErr(e.message ?? 'تعذّر تحميل النتائج'); });
    return () => { alive = false; };
  }, [classId, termId]);

  if (err) return <Layout title="طباعة نتائج الفصل"><ErrorBox message={err} /></Layout>;
  if (!data) return <Layout title="طباعة نتائج الفصل"><Spinner /></Layout>;

  return (
    <Layout
      title="طباعة نتائج الفصل"
      subtitle={`فصل ${data.class?.name ?? '—'} — ورقة لكل طالب`}
      actions={<button type="button" className="btn-primary !px-3 !py-2 !text-xs print:hidden" onClick={() => window.print()}>طباعة الكل</button>}
    >
      {!data.students.length ? <Card className="card-pad"><EmptyState title="لا توجد نتائج منشورة لهذا الفصل" /></Card> : (
        <div className="space-y-4">
          {data.students.map((st) => (
            <Card key={st.student_id} className="card-pad break-after-page print:break-after-page print:shadow-none">
              <ResultSheet
                student={st}
                term={data.term}
                klass={data.class}
                rank={st.rank ?? null}
                rankAvailable={data.rankAvailable}
                classSize={data.classSize}
                printedAt={data.printedAt}
                school={data.school ?? null}
                incompleteCount={data.incompleteCount ?? 0}
              />
            </Card>
          ))}
        </div>
      )}
      <div className="mt-4 print:hidden">
        <Link to="/results" className="text-xs font-bold text-brand-700">‹ رجوع للنتائج</Link>
      </div>
    </Layout>
  );
}
