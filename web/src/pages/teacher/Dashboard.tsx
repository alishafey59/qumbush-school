import { Link } from 'react-router-dom';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, StatCard, Spinner, ErrorBox, EmptyState, Badge } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { num, date, dateTime, DAYS, STATUS_LABELS, statusTone } from '../../lib/format';
import { IconUsers, IconChart, IconClock, IconAlert } from '../../components/Icons';

interface Resp {
  assignments: { class_id: string; class_name: string; subject_name: string }[];
  classes: { id: string; name: string; grade_level: number; students: number }[];
  counts: { my_students: number; drafts: number; awaiting_review: number; returned: number };
  exams: { id: string; title: string; max_score: number; exam_date: string | null; subject_name: string; class_name: string; graded: number; submitted: number; approved: number; published: number; returned: number }[];
  announcements: { id: string; title: string; body: string; publish_at: string; is_pinned: boolean }[];
  timetable: { day_of_week: number; period_no: number; starts_at: string; ends_at: string; subject_name: string; class_name: string }[];
  today: { period_no: number; starts_at: string; ends_at: string; class_id: string; class_name: string; subject_id: string; subject_name: string; students: number; taken: boolean; is_coverage?: boolean; absent_teacher_name?: string | null; coverage_id?: string | null }[];
  todayDate: string;
  nowCairo: string;
}

export default function TeacherDashboard() {
  const { data, loading, error, reload } = useFetch<Resp>('/teacher/dashboard');
  if (loading) return <Layout title="لوحة المدرس"><Spinner /></Layout>;
  if (error) return <Layout title="لوحة المدرس"><ErrorBox message={error} onRetry={reload} /></Layout>;
  if (!data) return null;

  return (
    <Layout
      title="لوحة المدرس"
      subtitle="موادك وفصولك المسندة فقط"
      actions={<Link to="/teacher/attendance" className="btn-primary !px-3 !py-2 !text-xs">تسجيل الحضور</Link>}
    >
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard label="طلابي" value={num(data.counts.my_students)} icon={<IconUsers />} />
          <StatCard label="مسودات درجات" value={num(data.counts.drafts)} tone="gold" icon={<IconClock />} />
          <StatCard label="بانتظار الاعتماد" value={num(data.counts.awaiting_review)} icon={<IconChart />} />
          <StatCard label="معادة للتعديل" value={num(data.counts.returned)} tone="red" icon={<IconAlert />} />
        </div>

        <Card className="card-pad">
          <SectionTitle
            title="حصص النهاردة"
            hint={`${date(data.todayDate)} — اضغط «سجّل الحضور» والحصة بتتفتح جاهزة`}
          />
          {!data.today.length ? (
            <EmptyState title="مفيش حصص ليك النهاردة" hint="لو ده مش متوقّع، راجع الجدول الدراسي أو تواصل مع الإدارة." />
          ) : (
            <ul className="space-y-2">
              {data.today.map((t) => {
                const current = t.starts_at <= data.nowCairo && data.nowCairo < t.ends_at;
                const passed = data.nowCairo >= t.ends_at;
                return (
                  <li key={`${t.period_no}-${t.class_id}-${t.subject_id}`}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 ${current ? 'border-brand-600 bg-brand-50/60' : 'border-line/70'}`}>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-extrabold">{t.subject_name}</span>
                        <Badge>فصل {t.class_name}</Badge>
                        {t.is_coverage && <Badge tone="bg-amber-100 text-amber-900">تغطية</Badge>}
                        {current && <Badge tone="bg-brand-600 text-white">دلوقتي</Badge>}
                        {t.taken && <Badge tone="bg-emerald-50 text-emerald-700">تم تسجيل الحضور</Badge>}
                      </div>
                      <div className="mt-1 text-[11px] text-ink/50">
                        الحصة {t.period_no} · <span dir="ltr" className="whitespace-nowrap">{t.starts_at}–{t.ends_at}</span> · الطلاب {num(t.students)}
                        {t.is_coverage && t.absent_teacher_name && <> · بدل {t.absent_teacher_name}</>}
                      </div>
                    </div>
                    <Link
                      to={`/teacher/attendance?classId=${t.class_id}&subjectId=${t.subject_id}`}
                      className={`${t.taken ? 'btn-ghost' : 'btn-primary'} !px-3 !py-1.5 !text-xs`}
                    >
                      {t.taken ? 'تعديل الحضور' : passed ? 'سجّل الحضور (فاتت)' : 'سجّل الحضور'}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="card-pad">
            <SectionTitle title="فصولي وموادي" />
            {!data.assignments.length ? <EmptyState title="لا يوجد إسناد بعد" hint="تواصل مع إدارة المدرسة لإسناد المواد والفصول." /> : (
              <ul className="space-y-2">
                {data.assignments.map((a, i) => (
                  <li key={i} className="flex items-center justify-between rounded-xl border border-line/70 px-3 py-2">
                    <span className="text-sm font-bold">{a.subject_name}</span>
                    <Badge>فصل {a.class_name}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="card-pad">
            <SectionTitle title="جدولي الأسبوعي" />
            {!data.timetable.length ? <EmptyState title="لا توجد حصص في الجدول" /> : (
              <ul className="space-y-1.5">
                {data.timetable.map((s, i) => (
                  <li key={i} className="flex items-center justify-between rounded-lg px-2 py-1.5 text-xs odd:bg-paper">
                    <span className="font-bold">{DAYS[s.day_of_week]} · الحصة {num(s.period_no)}</span>
                    <span className="text-ink/50">{s.subject_name} — {s.class_name}</span>
                    <span className="tabular-nums text-ink/40" dir="ltr">{s.starts_at.slice(0, 5)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        <Card className="card-pad">
          <SectionTitle title="امتحاناتي" hint="حالة كل مجموعة درجات" />
          {!data.exams.length ? <EmptyState title="لا توجد امتحانات" /> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] text-sm">
                <thead><tr className="table-head text-right">
                  <th className="px-3 py-2">الامتحان</th><th className="px-3 py-2">الفصل</th><th className="px-3 py-2">التاريخ</th>
                  <th className="px-3 py-2">مُدخلة</th><th className="px-3 py-2">الحالة</th><th className="px-3 py-2"></th>
                </tr></thead>
                <tbody className="divide-y divide-line/70">
                  {data.exams.map((e) => {
                    const st = e.published ? 'published' : e.approved ? 'approved' : e.submitted ? 'submitted' : e.returned ? 'returned' : 'draft';
                    return (
                      <tr key={e.id}>
                        <td className="px-3 py-2.5"><div className="font-bold">{e.title}</div><div className="text-[11px] text-ink/45">{e.subject_name} · من {num(e.max_score)}</div></td>
                        <td className="px-3 py-2.5 text-ink/60">{e.class_name}</td>
                        <td className="px-3 py-2.5 text-[11px] text-ink/45">{date(e.exam_date)}</td>
                        <td className="px-3 py-2.5 tabular-nums">{num(e.graded)}</td>
                        <td className="px-3 py-2.5"><Badge tone={statusTone(st)}>{STATUS_LABELS[st]}</Badge></td>
                        <td className="px-3 py-2.5">
                          <Link to={`/teacher/exams/${e.id}/grades`} className="btn-ghost !px-2.5 !py-1 !text-[11px]">
                            إدخال الدرجات
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card className="card-pad">
          <SectionTitle title="إعلانات تخصك" />
          {!data.announcements.length ? <EmptyState title="لا توجد إعلانات" /> : (
            <ul className="space-y-2">
              {data.announcements.map((a) => (
                <li key={a.id} className="rounded-xl border border-line/70 p-3">
                  <div className="flex items-center gap-2">
                    {a.is_pinned && <Badge tone="bg-gold-100 text-gold-500">مثبّت</Badge>}
                    <span className="text-sm font-bold">{a.title}</span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-ink/55">{a.body}</p>
                  <div className="mt-1 text-[10px] text-ink/35">{dateTime(a.publish_at)}</div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </Layout>
  );
}
