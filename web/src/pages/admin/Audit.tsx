import { useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, Spinner, ErrorBox, EmptyState } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { dateTime, num } from '../../lib/format';

interface Log { id: number; action: string; entity_type: string | null; entity_id: string | null; details: any; created_at: string; actor_role: string | null; actor_name: string | null; ip: string | null }

const ACTION_LABELS: Record<string, string> = {
  'auth.login': 'تسجيل دخول', 'auth.login_failed': 'محاولة دخول فاشلة', 'auth.logout': 'تسجيل خروج',
  'student.created': 'إنشاء طالب', 'student.code_reissued': 'إعادة إصدار كود', 'user.disabled': 'تعطيل حساب', 'user.enabled': 'تفعيل حساب',
  'grade.submitted': 'إرسال درجات للمراجعة', 'grade.draft_saved': 'حفظ مسودة درجات', 'grade.approved': 'اعتماد درجة',
  'grade.returned': 'إعادة درجة للتعديل', 'grade.published': 'نشر نتائج', 'attendance.saved': 'تسجيل حضور',
  'settings.updated': 'تعديل إعدادات', 'teacher.created': 'إضافة مدرس', 'guardian.created': 'إضافة ولي أمر',
  'file.downloaded': 'تحميل ملف', 'file.uploaded': 'رفع ملف', 'class.created': 'إضافة فصل', 'subject.created': 'إضافة مادة',
  'auth.password_changed': 'تغيير كلمة مرور', 'admin.bootstrapped': 'إنشاء أول حساب مدير'
};

export default function AdminAudit() {
  const [action, setAction] = useState('');
  const { data, loading, error, reload } = useFetch<{ logs: Log[]; actions: { action: string; n: number }[] }>(`/admin/audit?action=${encodeURIComponent(action)}`);

  return (
    <Layout title="سجل العمليات" subtitle="كل عملية إدارية حساسة تُسجَّل — بدون كلمات مرور أو رموز سرية">
      <Card className="card-pad mb-4">
        <div className="flex flex-wrap items-center gap-3">
          <select className="input sm:max-w-xs" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">كل العمليات</option>
            {data?.actions.map((a) => <option key={a.action} value={a.action}>{ACTION_LABELS[a.action] ?? a.action} ({num(a.n)})</option>)}
          </select>
          <span className="text-[11px] text-ink/45">آخر {num(data?.logs.length ?? 0)} عملية</span>
        </div>
      </Card>
      <Card>
        {loading ? <Spinner /> : error ? <div className="p-4"><ErrorBox message={error} onRetry={reload} /></div> : !data?.logs.length ? <EmptyState title="لا توجد عمليات مسجلة" /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead><tr className="table-head text-right">
                <th className="px-4 py-3">العملية</th><th className="px-4 py-3">المنفّذ</th><th className="px-4 py-3">النوع</th><th className="px-4 py-3">التفاصيل</th><th className="px-4 py-3">الوقت</th>
              </tr></thead>
              <tbody className="divide-y divide-line/70">
                {data.logs.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-3 font-bold">{ACTION_LABELS[l.action] ?? l.action}</td>
                    <td className="px-4 py-3 text-ink/60">{l.actor_name ?? 'النظام'}</td>
                    <td className="px-4 py-3 text-[11px] text-ink/40" dir="ltr">{l.entity_type ?? '—'}</td>
                    <td className="px-4 py-3 text-[11px] text-ink/45" dir="ltr">{l.details && Object.keys(l.details).length ? JSON.stringify(l.details).slice(0, 70) : '—'}</td>
                    <td className="px-4 py-3 text-[11px] text-ink/45">{dateTime(l.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </Layout>
  );
}
