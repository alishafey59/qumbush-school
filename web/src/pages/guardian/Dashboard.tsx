import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Badge } from '../../components/ui';
import { Donut } from '../../components/Charts';
import { useFetch } from '../../lib/useFetch';
import { num, pct, date, dateTime } from '../../lib/format';

interface Child {
  student_id: string; full_name: string; student_code: string; class_name: string | null;
  grades: { title: string; subject_name: string; max_score: number; score: number | null; pct: number | null; published_at: string }[];
  attendance: { present: number; absent: number; late: number; excused: number; total: number; rate: number };
  absences: { date: string; subject_name: string | null; session_no: number | null; source: 'session' | 'daily' }[];
  homework: { id: string; title: string; due_at: string | null; subject_name: string }[];
}
interface Resp { children: Child[]; notifications: { id: string; title: string; body: string | null; created_at: string }[] }

export default function GuardianDashboard() {
  const { data, loading, error, reload } = useFetch<Resp>('/guardian/children');
  if (loading) return <Layout title="متابعة الأبناء"><Spinner /></Layout>;
  if (error) return <Layout title="متابعة الأبناء"><ErrorBox message={error} onRetry={reload} /></Layout>;
  if (!data) return null;

  return (
    <Layout title="متابعة الأبناء" subtitle="الدرجات المنشورة والحضور فقط — دون أي إمكانية تعديل">
      {!data.children.length ? (
        <Card><EmptyState title="لا يوجد أبناء مرتبطون بحسابك" hint="تواصل مع إدارة المدرسة للتحقق من الربط." /></Card>
      ) : (
        <div className="space-y-5">
          {data.children.map((c) => (
            <Card key={c.student_id} className="card-pad">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line/70 pb-3">
                <div>
                  <div className="text-base font-extrabold">{c.full_name}</div>
                  <div className="text-[11px] text-ink/45">فصل {c.class_name ?? '—'} · <span dir="ltr">{c.student_code}</span></div>
                </div>
                <Badge tone={c.attendance.rate >= 85 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}>
                  حضور {pct(c.attendance.rate)}
                </Badge>
              </div>

              <div className="mt-4 grid gap-5 lg:grid-cols-3">
                <div className="lg:col-span-2">
                  <h3 className="mb-2 text-xs font-bold text-ink/50">الدرجات المنشورة</h3>
                  {!c.grades.length ? <EmptyState title="لا توجد نتائج منشورة" /> : (
                    <table className="w-full text-sm">
                      <thead><tr className="table-head text-right"><th className="px-2 py-1.5">الامتحان</th><th className="px-2 py-1.5">المادة</th><th className="px-2 py-1.5">الدرجة</th><th className="px-2 py-1.5">النشر</th></tr></thead>
                      <tbody className="divide-y divide-line/70">
                        {c.grades.map((g, i) => (
                          <tr key={i}>
                            <td className="px-2 py-2 font-bold">{g.title}</td>
                            <td className="px-2 py-2 text-ink/60">{g.subject_name}</td>
                            <td className="px-2 py-2 tabular-nums">{num(g.score)} / {num(g.max_score)}</td>
                            <td className="px-2 py-2 text-[11px] text-ink/45">{date(g.published_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
                <div>
                  <h3 className="mb-2 text-xs font-bold text-ink/50">الحضور</h3>
                  <Donut size={120} centerValue={pct(c.attendance.rate)} centerLabel="الحضور"
                    segments={[
                      { label: 'حاضر', value: c.attendance.present, color: '#0E4A38' },
                      { label: 'متأخر', value: c.attendance.late, color: '#C6A15B' },
                      { label: 'غائب', value: c.attendance.absent, color: '#DC2626' }
                    ]} />
                </div>
              </div>

              <div className="mt-5 grid gap-5 border-t border-line/70 pt-4 lg:grid-cols-2">
                <div>
                  <h3 className="mb-2 text-xs font-bold text-ink/50">أيام الغياب</h3>
                  {!c.absences.length ? <EmptyState title="مفيش غياب مسجّل" /> : (
                    <ul className="space-y-1.5">
                      {c.absences.map((a, i) => (
                        <li key={i} className="flex items-center justify-between rounded-lg bg-red-50/60 px-2.5 py-1.5 text-xs">
                          <span className="font-bold">{date(a.date)}</span>
                          <span className="text-ink/60">
                            {a.source === 'daily' ? 'الدفتر اليومي' : (a.subject_name ?? '—')}
                            {a.source === 'session' && a.session_no ? ` · الحصة ${a.session_no}` : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <div>
                  <h3 className="mb-2 text-xs font-bold text-ink/50">واجبات مستحقة</h3>
                  {!c.homework.length ? <EmptyState title="مفيش واجبات مستحقة" /> : (
                    <ul className="space-y-1.5">
                      {c.homework.map((h) => (
                        <li key={h.id} className="rounded-lg bg-amber-50/60 px-2.5 py-1.5 text-xs">
                          <div className="font-bold">{h.title}</div>
                          <div className="text-ink/60">
                            {h.subject_name}
                            {h.due_at ? ` · التسليم ${date(h.due_at)}` : ' · بدون موعد محدد'}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </Card>
          ))}

          <Card className="card-pad">
            <SectionTitle title="إشعارات المدرسة" />
            {!data.notifications.length ? <EmptyState title="لا توجد إشعارات" /> : (
              <ul className="space-y-2">
                {data.notifications.map((n) => (
                  <li key={n.id} className="rounded-xl border border-line/70 p-3">
                    <div className="text-xs font-bold">{n.title}</div>
                    {n.body && <div className="text-[11px] text-ink/50">{n.body}</div>}
                    <div className="text-[10px] text-ink/35">{dateTime(n.created_at)}</div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}
    </Layout>
  );
}
