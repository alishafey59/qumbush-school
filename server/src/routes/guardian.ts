import { Router } from 'express';
import type { Db } from '../db.js';
import { forbidden, notFound, ok, wrap } from '../http.js';
import { requireRole } from '../auth.js';
import { guardianChildren, isGuardianOf } from '../permissions.js';
import { termResults } from '../results.js';

export function guardianRoutes(db: Db): Router {
  const r = Router();
  r.use((req, _res, next) => { requireRole(req, 'guardian'); next(); });

  r.get('/children', wrap(async (req, res) => {
    const user = requireRole(req, 'guardian');
    const children = await guardianChildren(db, user.guardianId!);
    const out = [];
    for (const ch of children) {
      const [grades, att, absences, homework] = await Promise.all([
        db.query(
          `select e.title, s.name as subject_name, e.max_score::float8 as max_score, g.score::float8 as score,
                  round((100.0*g.score/e.max_score)::numeric,1)::float8 as pct, g.published_at
             from grades g join exams e on e.id=g.exam_id join subjects s on s.id=e.subject_id
            where g.student_id=$1 and g.status='published' order by g.published_at desc nulls last limit 20`,
          [ch.student_id]),
        db.query(`select status, count(*)::int as n from attendance where student_id=$1 group by status`, [ch.student_id]),
        // أيام الغياب نفسها: أي يوم وأي مادة. ولي الأمر مش محتاج رقمًا مجرّدًا.
        db.query(
          `select a.attendance_date::text as date, s.name as subject_name, a.session_no, 'session' as source
             from attendance a join subjects s on s.id = a.subject_id
            where a.student_id = $1 and a.status = 'absent'
            union all
           select d.attendance_date::text as date, null::text as subject_name, null::smallint as session_no, 'daily' as source
             from daily_attendance d
            where d.student_id = $1 and d.status = 'absent'
            order by date desc limit 8`,
          [ch.student_id]),
        // الواجبات المستحقة على فصل الطالب
        db.query(
          `select a.id, a.title, a.due_at, s.name as subject_name
             from assignments a
             join subjects s on s.id = a.subject_id
             join enrollments e on e.class_id = a.class_id and e.student_id = $1 and e.status = 'active'
            where a.status = 'published' and (a.due_at is null or a.due_at > now())
            order by a.due_at nulls last limit 8`,
          [ch.student_id])
      ]);
      const counts: Record<string, number> = { present: 0, absent: 0, late: 0, excused: 0 };
      for (const row of att.rows) counts[row.status] = row.n;
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      out.push({
        ...ch,
        grades: grades.rows,
        attendance: { ...counts, total, rate: total ? Math.round((1000 * (counts.present + counts.late)) / total) / 10 : 0 },
        absences: absences.rows,
        homework: homework.rows
      });
    }
    const notifications = await db.query(
      `select id, type, title, body, link, is_read, created_at from notifications where profile_id=$1 order by created_at desc limit 15`,
      [user.id]
    );
    ok(res, { children: out, notifications: notifications.rows });
  }));

  r.get('/children/:studentId/result', wrap(async (req, res) => {
    const user = requireRole(req, 'guardian');
    if (!(await isGuardianOf(db, user.guardianId!, req.params.studentId))) {
      throw forbidden('هذا الطالب ليس من أبنائك');
    }
    const row = await db.query(
      `select e.class_id from enrollments e where e.student_id = $1 and e.status='active' limit 1`,
      [req.params.studentId]
    );
    if (!row.rows[0]) throw notFound('لا يوجد صف دراسي لهذا الطالب');
    const data = await termResults(db, row.rows[0].class_id, null);
    const student = data.students.find((x) => x.student_id === req.params.studentId) ?? null;
    ok(res, { term: data.term, student });
  }));

  r.get('/children/:studentId/summary', wrap(async (req, res) => {
    const user = requireRole(req, 'guardian');
    if (!(await isGuardianOf(db, user.guardianId!, req.params.studentId))) {
      throw forbidden('هذا الطالب غير مرتبط بحسابك');
    }
    const student = await db.query(
      `select s.id, p.full_name, s.student_code, c.name as class_name from students s
         join profiles p on p.id=s.profile_id
         left join enrollments e on e.student_id=s.id and e.status='active'
         left join classes c on c.id=e.class_id where s.id=$1`, [req.params.studentId]);
    if (!student.rows[0]) throw notFound('الطالب غير موجود');
    const grades = await db.query(
      `select e.title, s.name as subject_name, e.max_score::float8 as max_score, g.score::float8 as score, g.published_at
         from grades g join exams e on e.id=g.exam_id join subjects s on s.id=e.subject_id
        where g.student_id=$1 and g.status='published'`, [req.params.studentId]);
    const attendance = await db.query(
      `select attendance_date, status, session_no from attendance where student_id=$1 order by attendance_date desc limit 30`,
      [req.params.studentId]);
    ok(res, { student: student.rows[0], grades: grades.rows, attendance: attendance.rows });
  }));

  return r;
}
