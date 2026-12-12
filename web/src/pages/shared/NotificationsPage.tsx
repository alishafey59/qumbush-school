import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, Toast } from '../../components/ui';
import { api } from '../../lib/api';

type Notif = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  is_read: boolean;
  created_at: string;
};

const TYPE_LABEL: Record<string, string> = {
  absence: 'غياب',
  grade: 'درجة',
  result: 'نتيجة',
  message: 'رسالة',
  announcement: 'إعلان',
  homework: 'واجب',
  account: 'حساب'
};

/** يلفّ أي أرقام/تواريخ في مقطع LTR بلا كسر سطر: التاريخ داخل نص عربي بيتقطّع عند الشرطة. */
function renderBody(text: string) {
  return text.split(/(\d[\d\-/:.]*\d)/g).map((part, i) =>
    /^\d/.test(part)
      ? <span key={i} dir="ltr" className="inline-block whitespace-nowrap">{part}</span>
      : <span key={i}>{part}</span>
  );
}

function when(iso: string): string {
  const d = new Date(iso);
  const diff = Date.now() - d.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'الآن';
  if (mins < 60) return `قبل ${mins} دقيقة`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `قبل ${hours} ساعة`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `قبل ${days} يوم`;
  return d.toLocaleDateString('ar-EG');
}

export default function NotificationsPage() {
  const [rows, setRows] = useState<Notif[] | null>(null);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState('');
  const navigate = useNavigate();

  const load = async () => {
    try {
      const d = await api.get<{ notifications: Notif[] }>('/notifications');
      setRows(d.notifications);
    } catch (e: any) {
      setErr(e.message ?? 'تعذّر تحميل الإشعارات');
    }
  };

  useEffect(() => { load(); }, []);

  const openOne = async (n: Notif) => {
    if (!n.is_read) await api.post(`/notifications/${n.id}/read`).catch(() => {});
    if (n.link) navigate(n.link);
    else await load();
  };

  const readAll = async () => {
    try {
      const r = await api.post<{ marked: number }>('/notifications/read-all');
      setToast(r.marked ? `تم تعليم ${r.marked} إشعار كمقروء` : 'كل الإشعارات مقروءة بالفعل');
      await load();
    } catch (e: any) {
      setErr(e.message ?? 'تعذّر التنفيذ');
    }
  };

  if (err) return <Layout title="الإشعارات"><ErrorBox message={err} onRetry={load} /></Layout>;
  if (!rows) return <Layout title="الإشعارات"><Spinner /></Layout>;

  const unread = rows.filter((n) => !n.is_read).length;

  return (
    <Layout title="الإشعارات" subtitle="الغياب والدرجات والنتائج والرسائل">
      <Card className="card-pad">
        <SectionTitle
          title={unread ? `عندك ${unread} إشعار غير مقروء` : 'كل الإشعارات مقروءة'}
          hint="اضغط على أي إشعار للانتقال إلى صفحته"
        />
        {unread > 0 && (
          <div className="mb-3 flex justify-end">
            <button type="button" className="btn-ghost text-xs" onClick={readAll}>تعليم الكل كمقروء</button>
          </div>
        )}
        {rows.length === 0 ? (
          <p className="py-8 text-center text-sm text-ink/50">مفيش إشعارات لحد الآن.</p>
        ) : (
          <ul className="divide-y divide-line/70">
            {rows.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => openOne(n)}
                  className={`flex w-full items-start gap-3 px-1 py-3 text-right hover:bg-paper/70 ${n.is_read ? '' : 'bg-brand-50/40'}`}
                >
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.is_read ? 'bg-line' : 'bg-red-600'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-extrabold">{n.title}</span>
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600">
                        {TYPE_LABEL[n.type] ?? n.type}
                      </span>
                    </span>
                    {n.body && <span className="mt-1 block text-xs leading-6 text-ink/70">{renderBody(n.body)}</span>}
                    <span className="mt-1 block text-[11px] text-ink/40">{when(n.created_at)}</span>
                  </span>
                  {n.link && <span className="mt-1 text-xs font-bold text-brand-700">فتح ›</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
