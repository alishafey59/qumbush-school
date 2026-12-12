import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, Toast } from '../../components/ui';
import { api } from '../../lib/api';
import { date, num } from '../../lib/format';

interface Row {
  seat_no: number;
  full_name: string;
  student_code: string;
  student_id: string;
  score: number | null;
  status: string | null;
}
interface Resp {
  exam: {
    id: string; title: string; exam_date: string | null; starts_at: string | null;
    duration_minutes: number | null; max_score: number; subject_name: string;
    class_id: string; class_name: string; grade_level: number;
  };
  schoolName: string;
  rows: Row[];
}

export default function ExamSeating() {
  const { examId } = useParams();
  const [data, setData] = useState<Resp | null>(null);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState('');

  useEffect(() => {
    let alive = true;
    api.get<Resp>(`/admin/exams/${examId}/seating`)
      .then((d) => { if (alive) setData(d); })
      .catch((e: any) => { if (alive) setErr(e.message ?? 'تعذّر تحميل الكشف'); });
    return () => { alive = false; };
  }, [examId]);

  const exportCsv = () => {
    if (!data) return;
    const head = ['رقم الجلوس', 'اسم الطالب', 'كود الطالب'];
    const body = data.rows.map((r) => [String(r.seat_no), r.full_name, r.student_code]);
    const cell = (v: string) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;   // منع تنفيذ المعادلات في Excel
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = '\ufeff' + [head, ...body].map((l) => l.map(cell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `كشف-مناداة-${data.exam.title}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setToast('تم تنزيل الكشف كملف CSV');
  };

  if (err) return <Layout title="كشف المناداة"><ErrorBox message={err} /></Layout>;
  if (!data) return <Layout title="كشف المناداة"><Spinner /></Layout>;

  const { exam, rows } = data;

  return (
    <Layout
      title="كشف المناداة"
      subtitle="أرقام الجلوس بترتيب الاسم — يُطبع ويُعلّق على باب اللجنة"
      actions={
        <div className="flex gap-2 print:hidden">
          <button type="button" className="btn-ghost !px-3 !py-2 !text-xs" onClick={exportCsv}>تنزيل CSV</button>
          <button type="button" className="btn-primary !px-3 !py-2 !text-xs" onClick={() => window.print()}>طباعة</button>
        </div>
      }
    >
      <Card className="card-pad print:shadow-none">
        <div className="mb-4 border-b border-line pb-3 text-center">
          <div className="text-base font-extrabold">{data.schoolName}</div>
          <div className="mt-1 text-sm font-bold">{exam.title} — {exam.subject_name}</div>
          <div className="mt-1 text-xs text-ink/60">
            فصل {exam.class_name} · {exam.exam_date ? date(exam.exam_date) : 'بدون تاريخ'}
            {exam.starts_at ? <> · <span dir="ltr" className="whitespace-nowrap">{exam.starts_at}</span></> : null}
            {exam.duration_minutes ? ` · ${num(exam.duration_minutes)} دقيقة` : ''}
            {` · الدرجة من ${num(exam.max_score)}`}
          </div>
          <div className="mt-1 text-xs font-bold text-ink/70">عدد الطلاب: {num(rows.length)}</div>
        </div>

        {!rows.length ? (
          <p className="py-8 text-center text-sm text-ink/50">مفيش طلاب مسجّلين في الفصل ده.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="table-head text-right">
                <th className="w-16 px-2 py-2">رقم الجلوس</th>
                <th className="px-2 py-2">اسم الطالب</th>
                <th className="w-40 px-2 py-2">كود الطالب</th>
                <th className="w-24 px-2 py-2 print:hidden">الدرجة</th>
                <th className="w-24 px-2 py-2 print:hidden">توقيع</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line/70">
              {rows.map((r) => (
                <tr key={r.student_id}>
                  <td className="px-2 py-2 font-extrabold tabular-nums">{num(r.seat_no)}</td>
                  <td className="px-2 py-2 font-bold">{r.full_name}</td>
                  <td className="px-2 py-2 text-[11px] text-ink/50" dir="ltr">{r.student_code}</td>
                  <td className="px-2 py-2 text-[11px] text-ink/60 print:hidden">
                    {r.score == null ? '—' : `${num(r.score)} / ${num(exam.max_score)}`}
                  </td>
                  <td className="px-2 py-2 print:hidden">
                    <span className="block h-5 border-b border-dotted border-line" />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="mt-6 flex items-center justify-between text-[11px] text-ink/50">
          <span>مدرسة: {data.schoolName}</span>
          <span>عدد الطلاب {num(rows.length)} · توقيع الملاحظ ______________</span>
        </div>
      </Card>

      <div className="mt-4 print:hidden">
        <Link to="/admin/exams" className="text-xs font-bold text-brand-700">‹ رجوع للامتحانات</Link>
      </div>

      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
