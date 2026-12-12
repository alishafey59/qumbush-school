import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Layout } from '../../components/Layout';
import { Card, StatCard, SectionTitle, Spinner, ErrorBox, Badge, EmptyState } from '../../components/ui';
import { Donut, Bars } from '../../components/Charts';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';
import { num, pct, dateTime, STATUS_LABELS } from '../../lib/format';
import { IconUsers, IconTeacher, IconChart, IconAlert, IconCheck, IconBook } from '../../components/Icons';

interface Dashboard {
  schoolName: string;
  counts: { students: number; teachers: number; classes: number; subjects: number; guardians: number; active_accounts: number; students_without_guardian_phone: number };
  attendance: { present: number; absent: number; late: number; excused: number; total: number; rate: number; byClass: { class_name: string; total: number; attended: number; rate: number }[] };
  grades: Record<string, number>;
  pendingReviews: { exam_id: string; title: string; subject_name: string; class_name: string; teacher_name: string | null; graded: number; submitted_at: string; max_score: number; avg_score: number | null }[];
  performance: { class_name: string; avg_pct: number; graded: number }[];
  latestAssignments: { id: string; title: string; due_at: string | null; class_name: string; subject_name: string }[];
  latestAnnouncements: { id: string; title: string; publish_at: string; audience: string }[];
  absenceAlerts: { full_name: string; student_code: string; class_name: string | null; absences: number }[];
  recentAudit: { id: number; action: string; entity_type: string; created_at: string; actor_name: string | null }[];
  settings: { absence_threshold: number; pass_mark: number };
}

export default function AdminDashboard() {
  const { data, loading, error, reload } = useFetch<Dashboard>('/admin/dashboard');
  const [msg, setMsg] = useState('');

  if (loading) return <Layout title="لوحة التحكم"><Spinner /></Layout>;
  if (error) return <Layout title="لوحة التحكم"><ErrorBox message={error} onRetry={reload} /></Layout>;
  if (!data) return null;

  const att = data.attendance;
  return (
    <Layout title="لوحة التحكم" subtitle={`${data.schoolName} — العام الدراسي الحالي`}
      actions={<Link to="/admin/students" className="btn-ghost hidden sm:inline-flex">إدارة الطلاب</Link>}>
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <StatCard label="الطلاب النشطون" value={num(data.counts.students)} icon={<IconUsers />} hint={`${num(data.counts.guardians)} ولي أمر مرتبط`} />
          <StatCard label="المدرسون" value={num(data.counts.teachers)} tone="gold" icon={<IconTeacher />} hint={`${num(data.counts.classes)} فصل · ${num(data.counts.subjects)} مادة`} />
          <StatCard label="بانتظار اعتمادك" value={num(data.pendingReviews.length)} tone="red" icon={<IconAlert />} hint="مجموعات درجات مرسلة للمراجعة" />
          <StatCard label="نسبة الحضور (٣٠ يومًا)" value={pct(att.rate)} tone="emerald" icon={<IconChart />} hint={`${num(att.total)} تسجيل حضور`} />
          <StatCard
            label="طلاب بلا رقم ولي أمر"
            value={num(data.counts.students_without_guardian_phone)}
            tone={data.counts.students_without_guardian_phone > 0 ? 'red' : 'emerald'}
            icon={<IconAlert />}
            hint="إشعار الغياب داخل التطبيق لن يصل لهم"
          />
        </div>

        {msg && <div className="rounded-xl border border-brand-200 bg-brand-50 px-4 py-2.5 text-xs font-bold text-brand-700">{msg}</div>}

        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="card-pad lg:col-span-2">
            <SectionTitle title="درجات بانتظار المراجعة" hint="راجع المجموعة ثم اعتمدها أو أعدها للمدرس بسبب واضح."
              action={<Link to="/admin/grades" className="text-xs font-bold text-brand-600 hover:underline">فتح المراجعة</Link>} />
            {data.pendingReviews.length === 0 ? (
              <EmptyState title="لا توجد درجات بانتظار المراجعة" hint="عندما يرسل مدرس درجاته ستظهر هنا فورًا." />
            ) : (
              <div className="-mx-2 overflow-x-auto">
                <table className="w-full min-w-[560px] text-sm">
                  <thead>
                    <tr className="table-head text-right">
                      <th className="px-2 py-2 font-bold">الامتحان</th>
                      <th className="px-2 py-2 font-bold">الفصل</th>
                      <th className="px-2 py-2 font-bold">المدرس</th>
                      <th className="px-2 py-2 font-bold">العدد</th>
                      <th className="px-2 py-2 font-bold">أُرسلت</th>
                      <th className="px-2 py-2"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line/70">
                    {data.pendingReviews.map((r) => (
                      <tr key={r.exam_id}>
                        <td className="px-2 py-2.5">
                          <div className="font-bold">{r.title}</div>
                          <div className="text-[11px] text-ink/45">{r.subject_name} · من {num(r.max_score)}</div>
                        </td>
                        <td className="px-2 py-2.5 text-ink/60">{r.class_name}</td>
                        <td className="px-2 py-2.5 text-ink/60">{r.teacher_name ?? '—'}</td>
                        <td className="px-2 py-2.5 tabular-nums">{num(r.graded)}</td>
                        <td className="px-2 py-2.5 text-[11px] text-ink/45">{dateTime(r.submitted_at)}</td>
                        <td className="px-2 py-2.5"><Link to="/admin/grades" className="btn-ghost !px-3 !py-1.5 text-xs">مراجعة</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card className="card-pad">
            <SectionTitle title="الحضور والغياب" hint="آخر ٣٠ يومًا" />
            <Donut
              centerValue={pct(att.rate)} centerLabel="نسبة الحضور"
              segments={[
                { label: 'حاضر', value: att.present, color: '#0E4A38' },
                { label: 'متأخر', value: att.late, color: '#C6A15B' },
                { label: 'غائب', value: att.absent, color: '#DC2626' },
                { label: 'بعذر', value: att.excused, color: '#94A3B8' }
              ]}
            />
          </Card>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="card-pad">
            <SectionTitle title="متوسط الأداء حسب الفصل" hint="من الدرجات المعتمدة والمنشورة" />
            <Bars data={data.performance.map((p) => ({ label: p.class_name, value: p.avg_pct }))} />
          </Card>

          <Card className="card-pad">
            <SectionTitle title="حضور الفصول" hint="نسبة الحضور لكل فصل" />
            <Bars data={att.byClass.map((c) => ({ label: c.class_name, value: c.rate }))} />
          </Card>

          <Card className="card-pad">
            <SectionTitle title="تنبيهات الغياب" hint={`الحد المسموح: ${num(data.settings.absence_threshold)} أيام`} />
            {data.absenceAlerts.length === 0 ? (
              <EmptyState title="لا توجد تنبيهات" hint="لا يوجد طالب تجاوز حد الغياب المحدد." />
            ) : (
              <ul className="space-y-2">
                {data.absenceAlerts.map((a) => (
                  <li key={a.student_code} className="flex items-center justify-between rounded-xl border border-line/70 px-3 py-2">
                    <div>
                      <div className="text-xs font-bold">{a.full_name}</div>
                      <div className="text-[11px] text-ink/45">{a.class_name ?? '—'} · <span dir="ltr">{a.student_code}</span></div>
                    </div>
                    <Badge tone="bg-red-50 text-red-700">{num(a.absences)} غياب</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="card-pad">
            <SectionTitle title="أحدث الواجبات" />
            {data.latestAssignments.length === 0 ? <EmptyState title="لا توجد واجبات" /> : (
              <ul className="space-y-2.5">
                {data.latestAssignments.map((a) => (
                  <li key={a.id} className="flex gap-2.5">
                    <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-600"><IconBook size={16} /></span>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-bold">{a.title}</div>
                      <div className="text-[11px] text-ink/45">{a.subject_name} · {a.class_name} · تسليم {dateTime(a.due_at)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="card-pad">
            <SectionTitle title="أحدث الإعلانات" />
            <ul className="space-y-2.5">
              {data.latestAnnouncements.map((a) => (
                <li key={a.id} className="rounded-xl border border-line/70 px-3 py-2">
                  <div className="text-xs font-bold">{a.title}</div>
                  <div className="text-[11px] text-ink/45">{dateTime(a.publish_at)}</div>
                </li>
              ))}
            </ul>
          </Card>

          <Card className="card-pad">
            <SectionTitle title="آخر العمليات" action={<Link to="/admin/audit" className="text-xs font-bold text-brand-600 hover:underline">الكل</Link>} />
            <ul className="space-y-2">
              {data.recentAudit.map((l) => (
                <li key={l.id} className="flex items-start gap-2 text-[11px]">
                  <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md bg-brand-50 text-brand-600"><IconCheck size={13} /></span>
                  <div className="min-w-0">
                    <div className="truncate font-bold text-ink/70" dir="ltr">{l.action}</div>
                    <div className="text-ink/40">{l.actor_name ?? 'النظام'} · {dateTime(l.created_at)}</div>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        </div>

        <Card className="card-pad">
          <SectionTitle title="حالة الدرجات في النظام" hint="دورة العمل: مسودة ← مراجعة ← اعتماد ← نشر" />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {(['draft', 'submitted', 'approved', 'returned', 'published'] as const).map((k) => (
              <div key={k} className="rounded-xl border border-line/70 p-3">
                <div className="text-[11px] font-bold text-ink/45">{STATUS_LABELS[k]}</div>
                <div className="mt-1 text-xl font-extrabold tabular-nums">{num(data.grades[k] ?? 0)}</div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </Layout>
  );
}
