/**
 * غياب المدرس والبديل.
 *
 * القاعدة اللي بتحكم الملف ده: الغياب مش مشكلة إدارية، مشكلة **حصص**.
 * فالتسجيل بيولّد الحصص المكشوفة من الجدول نفسه، والقايمة بتفضل موجودة
 * لحد ما حد يغطيها — مش بتختفي لما المدير يمشي.
 */
import type { Db } from './db.js';

export interface CoverageContext {
  coverage_id: string;
  lesson_date: string;
  period_no: number;
  class_id: string;
  subject_id: string;
  absent_teacher_id: string;
}

export interface Candidate {
  teacher_id: string;
  full_name: string;
  employee_no: string | null;
  same_subject: boolean;
  coverages_today: number;
}

/**
 * مين فاضي في نفس الحصة.
 * «فاضي» = مش عنده حصة في الجدول في نفس اليوم والحصة، ومش غايب، ومش مغطّي حصة تانية.
 * الترتيب: مدرس نفس المادة الأول، وبعده أي مدرس فاضي.
 */
export async function coverageCandidates(db: Db, c: CoverageContext): Promise<Candidate[]> {
  const rows = await db.query(
    `select t.id as teacher_id, p.full_name, t.employee_no,
            exists(select 1 from teacher_assignments ta
                    where ta.teacher_id = t.id and ta.class_id = $3 and ta.subject_id = $4) as same_subject,
            (select count(*)::int from lesson_coverages lc
              where lc.substitute_teacher_id = t.id and lc.lesson_date = $1::date and lc.status = 'assigned') as coverages_today
       from teachers t
       join profiles p on p.id = t.profile_id
      where t.status = 'active' and p.is_active
        and t.id <> $5
        and not exists (select 1 from timetable_slots ts
                         where ts.teacher_id = t.id
                           and ts.day_of_week = extract(dow from $1::date)::int
                           and ts.period_no = $2)
        and not exists (select 1 from teacher_absences ab
                         where ab.teacher_id = t.id and ab.absence_date = $1::date
                           and (ab.kind = 'full_day' or ab.period_no = $2))
        and not exists (select 1 from lesson_coverages lc2
                         where lc2.substitute_teacher_id = t.id and lc2.lesson_date = $1::date
                           and lc2.period_no = $2 and lc2.status = 'assigned')
      order by same_subject desc, p.full_name`,
    [c.lesson_date, c.period_no, c.class_id, c.subject_id, c.absent_teacher_id]
  );
  return rows.rows as Candidate[];
}

/** سبب رفض مدرس معيّن كبديل — رسالة تقول السبب مش «غير متاح». */
export async function whyNotSubstitute(db: Db, teacherId: string, c: CoverageContext): Promise<string | null> {
  if (teacherId === c.absent_teacher_id) return 'المدرس الغايب مايقدرش يغطي حصته';
  const t = await db.query(`select id, status from teachers where id = $1`, [teacherId]);
  if (!t.rows[0] || t.rows[0].status !== 'active') return 'المدرس غير نشط';
  const absent = await db.query(
    `select 1 from teacher_absences where teacher_id = $1 and absence_date = $2::date
        and (kind = 'full_day' or period_no = $3) limit 1`,
    [teacherId, c.lesson_date, c.period_no]
  );
  if (absent.rows.length) return 'المدرس نفسه غايب في الحصة دي';
  const own = await db.query(
    `select 1 from timetable_slots where teacher_id = $1
        and day_of_week = extract(dow from $2::date)::int and period_no = $3 limit 1`,
    [teacherId, c.lesson_date, c.period_no]
  );
  if (own.rows.length) return 'عنده حصة في نفس الوقت';
  const busy = await db.query(
    `select 1 from lesson_coverages where substitute_teacher_id = $1
        and lesson_date = $2::date and period_no = $3 and status = 'assigned' limit 1`,
    [teacherId, c.lesson_date, c.period_no]
  );
  if (busy.rows.length) return 'بيغطي حصة تانية في نفس الوقت';
  return null;
}

/** الحصص المكشوفة في يوم: كل تغطية لسه مفتوحة + المرشحين بتوعها. */
export async function openLessons(db: Db, date: string) {
  const rows = await db.query(
    `select lc.id as coverage_id, lc.lesson_date::text as lesson_date, lc.period_no,
            lc.class_id, lc.subject_id, lc.absent_teacher_id,
            c.name as class_name, s.name as subject_name,
            tp.full_name as absent_teacher_name,
            coalesce(to_char(lc.starts_at,'HH24:MI'), '') as starts_at, coalesce(to_char(lc.ends_at,'HH24:MI'), '') as ends_at
       from lesson_coverages lc
       join classes c on c.id = lc.class_id
       join subjects s on s.id = lc.subject_id
       join teachers t on t.id = lc.absent_teacher_id
       join profiles tp on tp.id = t.profile_id
      where lc.lesson_date = $1::date and lc.status = 'open'
      order by lc.period_no, c.name`,
    [date]
  );
  const lessons = [];
  for (const r of rows.rows as any[]) {
    const candidates = await coverageCandidates(db, r as CoverageContext);
    lessons.push({ ...r, candidates, noCandidate: candidates.length === 0 });
  }
  return lessons;
}

/** تغطيات اليوم لمدرس (اللي هو بديل فيها) — للحصص اللي بتظهر في لوحته. */
export async function myCoverages(db: Db, teacherId: string, date: string) {
  const rows = await db.query(
    `select lc.id, lc.period_no, lc.class_id, lc.subject_id, lc.lesson_date::text as lesson_date,
            c.name as class_name, s.name as subject_name,
            tp.full_name as absent_teacher_name,
            coalesce(to_char(lc.starts_at,'HH24:MI'), '') as starts_at, coalesce(to_char(lc.ends_at,'HH24:MI'), '') as ends_at
       from lesson_coverages lc
       join classes c on c.id = lc.class_id
       join subjects s on s.id = lc.subject_id
       join teachers t on t.id = lc.absent_teacher_id
       join profiles tp on tp.id = t.profile_id
      where lc.substitute_teacher_id = $1 and lc.lesson_date = $2::date and lc.status = 'assigned'
      order by lc.period_no`,
    [teacherId, date]
  );
  return rows.rows;
}

/** تقرير غياب المدرسين بالشهر: أيام الغياب، الحصص اللي فاتت، اللي اتغطت، واللي لسه مكشوفة. */
export async function monthlyAbsenceReport(db: Db, from: string, to: string) {
  const rows = await db.query(
    `select t.id as teacher_id, p.full_name, t.employee_no,
            (select count(distinct ta.absence_date)::int from teacher_absences ta
              where ta.teacher_id = t.id and ta.absence_date >= $1::date and ta.absence_date < $2::date) as absence_days,
            (select count(*)::int from lesson_coverages lc
              where lc.absent_teacher_id = t.id and lc.lesson_date >= $1::date and lc.lesson_date < $2::date) as lessons_missed,
            (select count(*)::int from lesson_coverages lc
              where lc.absent_teacher_id = t.id and lc.lesson_date >= $1::date and lc.lesson_date < $2::date
                and lc.status = 'open') as lessons_uncovered,
            (select count(*)::int from lesson_coverages lc
              where lc.substitute_teacher_id = t.id and lc.lesson_date >= $1::date and lc.lesson_date < $2::date
                and lc.status = 'assigned') as coverages_taken
       from teachers t join profiles p on p.id = t.profile_id
      where t.status = 'active'
      order by lessons_missed desc, coverages_taken desc, p.full_name`,
    [from, to]
  );
  return rows.rows;
}
