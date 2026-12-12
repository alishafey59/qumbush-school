import type { Db } from './db.js';
import { getSettings } from './settings.js';

export interface ComponentResult {
  component_id: string | null;
  name: string;
  weight: number;
  obtained: number;
  possible: number;
  percent: number | null;
  exams: number;
}

export interface SubjectResult {
  subject_id: string;
  subject_name: string;
  subject_total: number;
  obtained_marks: number | null;
  percent: number | null;
  grade: string;
  components: ComponentResult[];
  /** false لو فيه درجات لسه مش منشورة أو أوزان المكوّنات مش ١٠٠٪ */
  final: boolean;
  note: string | null;
}

export interface StudentResult {
  student_id: string;
  full_name: string;
  student_code: string;
  subjects: SubjectResult[];
  total_obtained: number;
  total_possible: number;
  percent: number | null;
  grade: string;
}

/**
 * ترتيب طالب داخل فصله.
 *
 * القاعدة (بعد ملاحظة المدير): الترتيب بيتحسب على **الطلاب المكتملين** بس، والمقام
 * بيقول الحقيقة — «٤ من ٦» يعني ٦ نتايجهم كاملة. استنى كل الفصل يكمّل عشان تطبع
 * أي ورقة كان معناه إن الميزة متعطلة في الوقت اللي المدرسة محتاجاها فيه.
 * الطالب اللي نتيجته هو الناقصة مالهوش ترتيب خالص — مكانه «بيتحسب بعد اكتمال النتائج».
 */
export function rankOf(
  students: { student_id: string; percent: number | null; subjects: { final: boolean }[] }[],
  studentId: string
): { available: boolean; rank: number | null; size: number; incomplete: number } {
  const complete = (st: { subjects: { final: boolean }[] }) =>
    st.subjects.length > 0 && st.subjects.every((x) => x.final);
  const pool = students.filter(complete);
  const incomplete = students.length - pool.length;
  const me = students.find((st) => st.student_id === studentId);
  if (!me || !complete(me) || me.percent == null) {
    return { available: false, rank: null, size: pool.length, incomplete };
  }
  const better = pool.filter((st) => (st.percent ?? -1) > (me.percent ?? -1)).length;
  return { available: true, rank: better + 1, size: pool.length, incomplete };
}

function gradeFor(percent: number | null, s: Record<string, any>): string {
  if (percent == null) return 'غير مكتمل';
  const pass = Number(s.pass_mark ?? 50);
  const excellent = Number(s.grade_excellent ?? 85);
  const veryGood = Number(s.grade_very_good ?? 75);
  const good = Number(s.grade_good ?? 65);
  const secondRoundMin = Number(s.second_round_min ?? 40);
  if (percent >= excellent) return 'امتياز';
  if (percent >= veryGood) return 'جيد جدًا';
  if (percent >= good) return 'جيد';
  if (percent >= pass) return 'مقبول';
  if (percent >= secondRoundMin) return 'دور ثان';
  return 'راسب';
}

/**
 * نتيجة الترم لفصل كامل.
 * المجموع = Σ على مكوّنات المادة (نسبة الطالب داخل المكوّن × وزن المكوّن) × الدرجة العظمى للمادة.
 * المكوّنات تُحدَّد من المدرسة؛ ولو مش محددة، كل الامتحانات المنشورة تبقى مكوّنًا واحدًا بوزن ١٠٠٪.
 * الدرجات غير المنشورة لا تدخل المجموع، والنتيجة تُعلَّم «غير نهائية».
 */
export async function termResults(db: Db, classId: string, termId?: string | null): Promise<{
  term: { id: string; name: string } | null;
  students: StudentResult[];
  hasComponents: boolean;
}> {
  const term = termId
    ? await db.query(`select id, name from terms where id=$1`, [termId])
    : await db.query(`select id, name from terms where is_current limit 1`);
  const termRow = term.rows[0] ?? null;
  if (!termRow) return { term: null, students: [], hasComponents: false };

  const settings = await getSettings(db);

  const subjects = await db.query(
    `select distinct s.id, s.name, coalesce(s.max_score_default,100)::float8 as subject_total
       from exams e join subjects s on s.id = e.subject_id
      where e.class_id = $1 and e.term_id = $2
      order by s.name`,
    [classId, termRow.id]
  );
  const comps = await db.query(
    `select id, subject_id, name, weight::float8 as weight
       from subject_components where term_id = $1 order by sort_order, name`,
    [termRow.id]
  );
  const students = await db.query(
    `select s.id as student_id, p.full_name, s.student_code
       from enrollments e join students s on s.id = e.student_id and s.status='active'
       join profiles p on p.id = s.profile_id
      where e.class_id = $1 and e.status='active'
      order by p.full_name`,
    [classId]
  );
  const sums = await db.query(
    `select g.student_id, e.subject_id, e.component_id,
            sum(g.score)::float8 as obtained,
            sum(e.max_score)::float8 as possible,
            count(*)::int as exams
       from grades g join exams e on e.id = g.exam_id
      where e.class_id = $1 and e.term_id = $2 and g.status = 'published' and g.score is not null
      group by g.student_id, e.subject_id, e.component_id`,
    [classId, termRow.id]
  );
  const pending = await db.query(
    `select g.student_id, e.subject_id, count(*)::int as n
       from grades g join exams e on e.id = g.exam_id
      where e.class_id = $1 and e.term_id = $2 and g.status <> 'published'
      group by g.student_id, e.subject_id`,
    [classId, termRow.id]
  );
  const pendingMap = new Map(pending.rows.map((r: any) => [`${r.student_id}|${r.subject_id}`, r.n]));

  const out: StudentResult[] = [];
  for (const st of students.rows as any[]) {
    const subjectResults: SubjectResult[] = [];
    for (const sub of subjects.rows as any[]) {
      const subjectComps = (comps.rows as any[]).filter((c) => c.subject_id === sub.id);
      const defined = subjectComps.length > 0;
      const buckets: ComponentResult[] = defined
        ? subjectComps.map((c) => {
            const hit = (sums.rows as any[]).find((r) => r.student_id === st.student_id && r.subject_id === sub.id && r.component_id === c.id);
            return {
              component_id: c.id, name: c.name, weight: c.weight,
              obtained: hit?.obtained ?? 0, possible: hit?.possible ?? 0,
              percent: hit?.possible ? (hit.obtained / hit.possible) * 100 : null,
              exams: hit?.exams ?? 0
            };
          })
        : [{
            component_id: null, name: 'كل الامتحانات المنشورة', weight: 100,
            obtained: (sums.rows as any[]).filter((r) => r.student_id === st.student_id && r.subject_id === sub.id).reduce((a, r) => a + r.obtained, 0),
            possible: (sums.rows as any[]).filter((r) => r.student_id === st.student_id && r.subject_id === sub.id).reduce((a, r) => a + r.possible, 0),
            percent: null, exams: (sums.rows as any[]).filter((r) => r.student_id === st.student_id && r.subject_id === sub.id).reduce((a, r) => a + r.exams, 0)
          }];
      for (const b of buckets) if (b.percent == null && b.possible > 0) b.percent = (b.obtained / b.possible) * 100;

      const weightSum = buckets.reduce((a, b) => a + b.weight, 0);
      const graded = buckets.filter((b) => b.exams > 0);
      const pendingCount = pendingMap.get(`${st.student_id}|${sub.id}`) ?? 0;
      const weightsOk = Math.abs(weightSum - 100) < 0.01;
      const allGraded = graded.length === buckets.length && graded.length > 0;
      const percent = allGraded && weightsOk
        ? graded.reduce((a, b) => a + ((b.percent ?? 0) * b.weight) / 100, 0)
        : null;
      const missing = buckets.filter((b) => b.exams === 0).map((b) => b.name);
      const note = !defined
        ? 'لا توجد مكوّنات معرّفة لهذه المادة، فالمجموع من كل الامتحانات المنشورة.'
        : !weightsOk
          ? `مجموع أوزان المكوّنات ${weightSum}٪ وليس ١٠٠٪.`
          : !allGraded
            ? `لم تُدخل درجات: ${missing.join('، ')}.`
            : pendingCount > 0
              ? 'فيه درجات لم تُنشر بعد، فالنتيجة غير نهائية.'
              : null;
      subjectResults.push({
        subject_id: sub.id, subject_name: sub.name, subject_total: sub.subject_total,
        obtained_marks: percent == null ? null : Math.round(((percent / 100) * sub.subject_total) * 100) / 100,
        percent: percent == null ? null : Math.round(percent * 10) / 10,
        grade: gradeFor(percent, settings),
        components: buckets, final: percent != null && pendingCount === 0, note
      });
    }
    const withPercent = subjectResults.filter((r) => r.percent != null);
    const totalObtained = withPercent.reduce((a, r) => a + (r.obtained_marks ?? 0), 0);
    const totalPossible = withPercent.reduce((a, r) => a + r.subject_total, 0);
    const percent = totalPossible > 0 ? Math.round((totalObtained / totalPossible) * 1000) / 10 : null;
    out.push({
      student_id: st.student_id, full_name: st.full_name, student_code: st.student_code,
      subjects: subjectResults,
      total_obtained: Math.round(totalObtained * 100) / 100,
      total_possible: totalPossible,
      percent,
      grade: gradeFor(percent, settings)
    });
  }
  return { term: { id: termRow.id, name: termRow.name }, students: out, hasComponents: comps.rows.length > 0 };
}
