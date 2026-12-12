import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Badge } from '../../components/ui';
import { Donut } from '../../components/Charts';
import { useState } from 'react';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';
import { Field, Toast } from '../../components/ui';
import { num, pct, date, dateTime, DAYS, statusTone } from '../../lib/format';
import { IconBell } from '../../components/Icons';

interface Resp {
  student: { full_name?: string; student_code: string; guardian_phone: string | null; class_name: string | null; grade_level: number | null; academic_year: string | null; term_name: string | null };
  grades: { id: string; title: string; subject_name: string; max_score: number; score: number | null; pct: number | null; published_at: string }[];
  attendance: { present: number; absent: number; late: number; excused: number; total: number; rate: number };
  assignments: { id: string; title: string; description: string | null; due_at: string | null; subject_name: string }[];
  timetable: { day_of_week: number; period_no: number; starts_at: string; subject_name: string; teacher_name: string | null }[];
  announcements: { id: string; title: string; body: string; publish_at: string; is_pinned: boolean }[];
  notifications: { id: string; title: string; body: string | null; is_read: boolean; created_at: string }[];
}

export default function StudentDashboard() {
  const { data, loading, error, reload } = useFetch<Resp>('/student/dashboard');
  const [phone, setPhone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');

  const savePhone = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.patch('/student/guardian-phone', { phone: phone?.trim() || null });
      setToast('تم حفظ رقم ولي الأمر');
      await reload();
    } catch (e2: any) { setToast(e2.message ?? 'تعذّر الحفظ'); }
    finally { setBusy(false); }
  };
  if (loading) return <Layout title="صفحتي"><Spinner /></Layout>;
  if (error) return <Layout title="صفحتي"><ErrorBox message={error} onRetry={reload} /></Layout>;
  if (!data) return null;
  const s = data.student;

  return (
    <Layout title="صفحتي" subtitle={`${s.class_name ? `فصل ${s.class_name}` : ''} · ${s.academic_year ?? ''}`}>
      <div className="space-y-5">
        <Card className="card-pad bg-gradient-to-l from-brand-700 to-brand-600 text-white">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="text-[11px] text-brand-100/70">كود الطالب</div>
              <div className="font-extrabold tracking-wide" dir="ltr">{s.student_code}</div>
              <div className="mt-2 text-lg font-extrabold">{s.term_name ?? 'الفصل الدراسي الحالي'}</div>
            </div>
            <div className="rounded-2xl bg-white/10 px-4 py-3 text-center">
              <div className="text-2xl font-extrabold tabular-nums">{pct(data.attendance.rate)}</div>
              <div className="text-[10px] text-brand-100/70">نسبة حضوري</div>
            </div>
          </div>
        </Card>

        <div className="grid gap-4 lg:grid-cols-3">
          <Card className="card-pad lg:col-span-2">
            <SectionTitle title="درجاتي المنشورة" hint="تظهر الدرجات بعد اعتماد الإدارة ونشرها فقط." />
            {!data.grades.length ? <EmptyState title="لا توجد درجات منشورة بعد" hint="ستظهر هنا فور نشر النتائج." /> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[480px] text-sm">
                  <thead><tr className="table-head text-right">
                    <th className="px-3 py-2">الامتحان</th><th className="px-3 py-2">المادة</th><th className="px-3 py-2">الدرجة</th><th className="px-3 py-2">النسبة</th><th className="px-3 py-2">النشر</th>
                  </tr></thead>
                  <tbody className="divide-y divide-line/70">
                    {data.grades.map((g) => (
                      <tr key={g.id}>
                        <td className="px-3 py-2.5 font-bold">{g.title}</td>
                        <td className="px-3 py-2.5 text-ink/60">{g.subject_name}</td>
                        <td className="px-3 py-2.5 tabular-nums"><b>{num(g.score)}</b> <span className="text-ink/40">/ {num(g.max_score)}</span></td>
                        <td className="px-3 py-2.5"><Badge tone={(g.pct ?? 0) >= 50 ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}>{pct(g.pct)}</Badge></td>
                        <td className="px-3 py-2.5 text-[11px] text-ink/45">{date(g.published_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card className="card-pad">
            <SectionTitle title="حضوري" hint={`${num(data.attendance.total)} تسجيل`} />
            <Donut centerValue={pct(data.attendance.rate)} centerLabel="الحضور" size={132}
              segments={[
                { label: 'حاضر', value: data.attendance.present, color: '#0E4A38' },
                { label: 'متأخر', value: data.attendance.late, color: '#C6A15B' },
                { label: 'غائب', value: data.attendance.absent, color: '#DC2626' },
                { label: 'بعذر', value: data.attendance.excused, color: '#94A3B8' }
              ]} />
          </Card>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="card-pad">
            <SectionTitle title="واجباتي" />
            {!data.assignments.length ? <EmptyState title="لا توجد واجبات" /> : (
              <ul className="space-y-2">
                {data.assignments.map((a) => (
                  <li key={a.id} className="rounded-xl border border-line/70 p-3">
                    <div className="text-sm font-bold">{a.title}</div>
                    <div className="text-[11px] text-ink/45">{a.subject_name} · تسليم {dateTime(a.due_at)}</div>
                    {a.description && <p className="mt-1 text-xs text-ink/55">{a.description}</p>}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="card-pad">
            <SectionTitle title="جدولي" />
            {!data.timetable.length ? <EmptyState title="لا يوجد جدول" /> : (
              <ul className="space-y-1.5">
                {data.timetable.map((t, i) => (
                  <li key={i} className="flex items-center justify-between rounded-lg px-2 py-1.5 text-xs odd:bg-paper">
                    <span className="font-bold">{DAYS[t.day_of_week]} · ح{num(t.period_no)}</span>
                    <span className="text-ink/55">{t.subject_name}</span>
                    <span className="tabular-nums text-ink/40" dir="ltr">{t.starts_at.slice(0, 5)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <Card className="card-pad">
          <SectionTitle title="رقم ولي الأمر" hint="يبقى في ملفك ليتواصل المدرس مع أسرتك عند الحاجة. ليس وسيلة دخول، ولا يظهر لطلاب آخرين." />
          <form onSubmit={savePhone} className="flex flex-wrap items-end gap-3">
            <div className="min-w-[220px] flex-1">
              <Field label="رقم التليفون">
                <input className="input" dir="ltr" inputMode="tel" placeholder="01xxxxxxxxx"
                  defaultValue={s.guardian_phone ?? ''} onChange={(e) => setPhone(e.target.value)} />
              </Field>
            </div>
            <button className="btn-primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ'}</button>
          </form>
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="card-pad">
            <SectionTitle title="إعلانات المدرسة" />
            {!data.announcements.length ? <EmptyState title="لا توجد إعلانات" /> : (
              <ul className="space-y-2">
                {data.announcements.map((a) => (
                  <li key={a.id} className="rounded-xl border border-line/70 p-3">
                    <div className="text-sm font-bold">{a.title}</div>
                    <p className="mt-1 text-xs text-ink/55">{a.body}</p>
                    <div className="mt-1 text-[10px] text-ink/35">{dateTime(a.publish_at)}</div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="card-pad">
            <SectionTitle title="إشعاراتي" />
            {!data.notifications.length ? <EmptyState title="لا توجد إشعارات" /> : (
              <ul className="space-y-2">
                {data.notifications.map((n) => (
                  <li key={n.id} className="flex gap-2 rounded-xl border border-line/70 p-3">
                    <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-brand-50 text-brand-600"><IconBell size={14} /></span>
                    <div>
                      <div className="text-xs font-bold">{n.title}</div>
                      {n.body && <div className="text-[11px] text-ink/50">{n.body}</div>}
                      <div className="text-[10px] text-ink/35">{dateTime(n.created_at)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
