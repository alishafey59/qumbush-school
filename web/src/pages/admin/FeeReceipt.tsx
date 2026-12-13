/** إيصال دفع للطباعة/PDF. */
import { useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { useFetch } from '../../lib/useFetch';
import { Spinner, ErrorBox } from '../../components/ui';
import { num } from '../../lib/format';

const METHODS: Record<string, string> = { cash: 'كاش', vodafone: 'فودافون كاش', instapay: 'إنستاباي', transfer: 'تحويل بنكي', other: 'أخرى' };

export default function FeeReceipt() {
  const { id } = useParams();
  const { data, loading, error } = useFetch<{ payments: any[] }>('/fees/payments');
  const pay = (data?.payments ?? []).find((p: any) => p.id === id);
  useEffect(() => { if (pay) setTimeout(() => window.print(), 500); }, [pay]);
  if (loading) return <Spinner />;
  if (error) return <ErrorBox message={error} />;
  if (!pay) return <ErrorBox message="الإيصال غير موجود" />;
  return (
    <div className="mx-auto max-w-md bg-white p-8 text-ink print:p-0">
      <div className="border-b border-slate-300 pb-2 text-center">
        <div className="text-lg font-extrabold">مدرسة قمبش الثانوية المشتركة</div>
        <div className="text-xs font-bold text-ink/60">إيصال استلام نقدية</div>
      </div>
      <table className="mt-4 w-full text-sm">
        <tbody>
          <tr><td className="py-1 text-ink/60">رقم الإيصال</td><td className="py-1 font-bold" dir="ltr">{pay.receipt_no}</td></tr>
          <tr><td className="py-1 text-ink/60">الطالب</td><td className="py-1 font-bold">{pay.student_name}</td></tr>
          <tr><td className="py-1 text-ink/60">البند</td><td className="py-1 font-bold">{pay.item_name ?? 'دفعة عامة'}</td></tr>
          <tr><td className="py-1 text-ink/60">المبلغ</td><td className="py-1 text-base font-extrabold">{num(Number(pay.amount))} جنيه</td></tr>
          <tr><td className="py-1 text-ink/60">التاريخ</td><td className="py-1 font-bold" dir="ltr">{String(pay.paid_at).slice(0, 10)}</td></tr>
          <tr><td className="py-1 text-ink/60">طريقة الدفع</td><td className="py-1 font-bold">{METHODS[pay.method] ?? pay.method}</td></tr>
          {pay.note && <tr><td className="py-1 text-ink/60">ملاحظة</td><td className="py-1">{pay.note}</td></tr>}
          <tr><td className="py-1 text-ink/60">المستلم</td><td className="py-1 font-bold">{pay.recorded_by_name}</td></tr>
        </tbody>
      </table>
      {pay.voided_at && <div className="mt-3 rounded border border-red-300 bg-red-50 p-2 text-xs font-bold text-red-800">إيصال ملغى — {pay.void_reason}</div>}
      <div className="mt-10 border-t border-dashed border-slate-400 pt-2 text-center text-xs text-ink/50">توقيع المستلم</div>
    </div>
  );
}
