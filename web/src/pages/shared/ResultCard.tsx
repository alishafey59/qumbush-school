import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Layout } from '../../components/Layout';
import { Card, Spinner, ErrorBox } from '../../components/ui';
import { ResultSheet, type StudentResult, type ClassInfo } from '../../components/ResultSheet';
import { api } from '../../lib/api';

interface Resp {
  school?: { name: string; address: string; phone: string };
  term: { id: string; name: string } | null;
  student: StudentResult;
  class: ClassInfo | null;
  rank: number | null;
  rankAvailable: boolean;
  incompleteCount?: number;
  classSize: number;
  printedAt: string;
}

/** ورقة نتيجة طالب واحد — للطباعة والتسليم لولي الأمر. */
export default function ResultCard() {
  const { studentId } = useParams();
  const [data, setData] = useState<Resp | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    api.get<Resp>(`/admin/results/${studentId}`)
      .then((d) => { if (alive) setData(d); })
      .catch((e: any) => { if (alive) setErr(e.message ?? 'تعذّر تحميل النتيجة'); });
    return () => { alive = false; };
  }, [studentId]);

  if (err) return <Layout title="ورقة النتيجة"><ErrorBox message={err} /></Layout>;
  if (!data) return <Layout title="ورقة النتيجة"><Spinner /></Layout>;

  return (
    <Layout
      title="ورقة النتيجة"
      subtitle="جاهزة للطباعة والتسليم لولي الأمر"
      actions={<button type="button" className="btn-primary !px-3 !py-2 !text-xs print:hidden" onClick={() => window.print()}>طباعة</button>}
    >
      <Card className="card-pad print:shadow-none">
        <ResultSheet
          student={data.student}
          term={data.term}
          klass={data.class}
          rank={data.rank}
          rankAvailable={data.rankAvailable}
          classSize={data.classSize}
          printedAt={data.printedAt}
          school={data.school ?? null}
          incompleteCount={data.incompleteCount ?? 0}
        />
      </Card>
      <div className="mt-4 print:hidden">
        <Link to="/results" className="text-xs font-bold text-brand-700">‹ رجوع للنتائج</Link>
      </div>
    </Layout>
  );
}
