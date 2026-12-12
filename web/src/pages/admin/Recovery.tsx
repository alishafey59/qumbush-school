import { useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, Spinner, ErrorBox, EmptyState, Modal, Field, Toast, Badge } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';
import { dateTime, num } from '../../lib/format';
import { IconKey } from '../../components/Icons';

interface Req {
  id: string; identifier_kind: string; identifier_value: string; status: string;
  requested_at: string; handled_at: string | null; note: string | null; user_agent: string | null;
  resolved_name: string | null; resolved_role: string | null; handled_by_name: string | null;
  attempt_count: number; last_attempt_at: string; expires_at: string;
}
const ROLE: Record<string, string> = { student: 'طالب', teacher: 'مدرس', guardian: 'ولي أمر', admin: 'إدارة' };

export default function AdminRecovery() {
  const { data, loading, error, reload } = useFetch<{ requests: Req[]; pending: number }>('/admin/recovery');
  const [creds, setCreds] = useState<{ kind: string; code?: string; pin?: string; password?: string; name: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [toast, setToast] = useState('');

  const approve = async (r: Req) => {
    if (!confirm(`إعادة إصدار بيانات دخول لـ«${r.resolved_name ?? 'حساب غير معروف'}»؟ كل جلساته الحالية ستُلغى.`)) return;
    setBusy(r.id);
    try {
      const res = await api.post<{ credentials: any }>(`/admin/recovery/${r.id}/approve`);
      setCreds({ ...res.credentials, name: r.resolved_name ?? '' });
      await reload();
    } catch (e: any) { setToast(e.message ?? 'تعذّرت إعادة الإصدار'); }
    finally { setBusy(null); }
  };

  const reveal = async (r: Req) => {
    try {
      const res = await api.post<{ value: string }>(`/admin/recovery/${r.id}/reveal`);
      setRevealed((prev) => ({ ...prev, [r.id]: res.value }));
    } catch (e: any) { setToast(e.message ?? 'تعذّر الكشف'); }
  };

  const reject = async (r: Req) => {
    const note = prompt('سبب الرفض (اختياري):') ?? '';
    setBusy(r.id);
    try {
      await api.post(`/admin/recovery/${r.id}/reject`, { note: note || null });
      setToast('تم رفض الطلب');
      await reload();
    } catch (e: any) { setToast(e.message ?? 'تعذّر الرفض'); }
    finally { setBusy(null); }
  };

  return (
    <Layout title="استعادة الدخول" subtitle="طلبات من صفحة «نسيت بيانات الدخول» — التحقق من الشخص يتم في المدرسة">
      {loading ? <Spinner /> : error ? <ErrorBox message={error} onRetry={reload} /> : !data?.requests.length ? (
        <Card><EmptyState title="لا توجد طلبات" hint="تظهر هنا طلبات استعادة الدخول من صفحة «نسيت»." /></Card>
      ) : (
        <Card>
          <div className="border-b border-line/70 px-4 py-3 text-xs font-bold text-ink/50">
            {num(data.pending)} طلب بانتظار المعالجة · {num(data.requests.length)} إجمالًا
          </div>
          <ul className="divide-y divide-line/70">
            {data.requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 p-4">
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-600"><IconKey size={16} /></span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold">
                    {r.resolved_name ?? 'لا يوجد حساب مطابق'}
                    {r.resolved_role && <span className="mr-2 text-[11px] font-normal text-ink/45">({ROLE[r.resolved_role] ?? r.resolved_role})</span>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink/45">
                    <span>{r.identifier_kind === 'phone' ? 'رقم: ' : 'كود: '}<span dir="ltr">{revealed[r.id] ?? r.identifier_value}</span></span>
                    {!revealed[r.id] && (
                      <button onClick={() => reveal(r)} className="rounded-md bg-paper px-1.5 py-0.5 text-[10px] font-bold text-brand-600 hover:underline">
                        إظهار (يُسجَّل)
                      </button>
                    )}
                    <span>· {dateTime(r.requested_at)}</span>
                    {r.attempt_count > 1 && <span className="rounded bg-amber-50 px-1.5 text-[10px] font-bold text-amber-700">{num(r.attempt_count)} محاولة</span>}
                  </div>
                  <div className="truncate text-[10px] text-ink/35" dir="ltr">{(r.user_agent ?? '').slice(0, 70)}</div>
                </div>
                <Badge tone={r.status === 'pending' ? 'bg-amber-50 text-amber-700' : r.status === 'completed' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}>
                  {r.status === 'pending' ? 'بانتظار' : r.status === 'completed' ? 'تم' : 'مرفوض'}
                </Badge>
                {r.status === 'pending' && (
                  <div className="flex gap-1.5">
                    <button onClick={() => approve(r)} disabled={busy === r.id || !r.resolved_name} className="btn-primary !px-3 !py-1.5 text-xs">
                      إعادة إصدار
                    </button>
                    <button onClick={() => reject(r)} disabled={busy === r.id} className="btn-ghost !px-3 !py-1.5 text-xs">رفض</button>
                  </div>
                )}
                {r.status !== 'pending' && (
                  <span className="text-[10px] text-ink/35">{r.handled_by_name ? `بواسطة ${r.handled_by_name}` : ''} {r.handled_at ? dateTime(r.handled_at) : ''}</span>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Modal open={!!creds} onClose={() => setCreds(null)} title="بيانات الدخول الجديدة — تظهر مرة واحدة"
        footer={<button className="btn-primary" onClick={() => setCreds(null)}>تم</button>}>
        {creds && (
          <div className="space-y-3">
            <p className="text-xs text-ink/60">سلّمها لـ«{creds.name}» بعد التحقق من شخصه. الجلسات القديمة أُلغيت والبيانات القديمة لم تعد تعمل.</p>
            <div className="rounded-xl border border-line bg-paper p-4">
              {creds.kind === 'student' ? (
                <div className="grid gap-2 sm:grid-cols-2">
                  <div><div className="text-[11px] text-ink/45">كود الطالب</div><div dir="ltr" className="font-extrabold">{creds.code}</div></div>
                  <div><div className="text-[11px] text-ink/45">الرقم السري</div><div dir="ltr" className="font-extrabold tracking-widest">{creds.pin}</div></div>
                </div>
              ) : (
                <div><div className="text-[11px] text-ink/45">كلمة مرور مؤقتة</div><div dir="ltr" className="font-extrabold">{creds.password}</div>
                  <div className="mt-1 text-[10px] text-ink/40">سيُطلب تغييرها عند أول دخول.</div></div>
              )}
            </div>
          </div>
        )}
      </Modal>
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
