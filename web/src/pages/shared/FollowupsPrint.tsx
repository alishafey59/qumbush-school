/** نسخة الطباعة/الـPDF من قايمة المتابعة — نفس بيانات الشاشة، بلا أزرار. */
import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useFetch } from '../../lib/useFetch';
import { Spinner, ErrorBox } from '../../components/ui';

interface Item { studentId: string; studentName: string; className: string; reasons: string[]; contactedBy: string | null }

export default function FollowupsPrint() {
  const [sp] = useSearchParams();
  const classId = sp.get('classId') ?? '';
  const { data, loading, error } = useFetch<{ pending: Item[]; contacted: Item[]; pendingCount: number; date: string | null }>(
    `/followups${classId ? `?classId=${classId}` : ''}`);
  useEffect(() => { if (data) setTimeout(() => window.print(), 600); }, [data]);
  if (loading) return <Spinner />;
  if (error) return <ErrorBox message={error} />;
  const pending = data?.pending ?? [];
  return (
    <div className="mx-auto max-w-3xl bg-white p-6 text-ink print:p-0">
      <div className="mb-4 border-b border-slate-300 pb-2">
        <div className="text-lg font-extrabold">قايمة متابعة أولياء الأمور</div>
        <div className="text-xs font-bold text-ink/60">مدرسة قمبش الثانوية المشتركة · {data?.pendingCount ?? 0} طالب محتاج متابعة</div>
      </div>
      {pending.length === 0 ? <div className="text-sm font-bold">مفيش طلاب محتاجين متابعة.</div> : (
        <table className="w-full text-right text-xs">
          <thead>
            <tr className="border-b border-slate-300">
              <th className="py-1">#</th><th className="py-1">الطالب</th><th className="py-1">الفصل</th>
              <th className="py-1">السبب</th><th className="py-1">تم التواصل</th>
            </tr>
          </thead>
          <tbody>
            {pending.map((it, i) => (
              <tr key={it.studentId} className="border-b border-slate-100">
                <td className="py-1">{i + 1}</td>
                <td className="py-1 font-bold">{it.studentName}</td>
                <td className="py-1">{it.className}</td>
                <td className="py-1">{it.reasons.join(' و')}</td>
                <td className="py-1 text-ink/40">☐</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
