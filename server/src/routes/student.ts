import { Router } from 'express';
import { z } from 'zod';
import { badRequest } from '../http.js';
import { logAudit } from '../audit.js';
import type { Db } from '../db.js';
import { forbidden, ok, wrap } from '../http.js';
import { requireRole } from '../auth.js';
import { getStudentContext } from '../permissions.js';
import { termResults } from '../results.js';
import { clientIp } from '../client-ip.js';

export function studentRoutes(db: Db): Router {
  const r = Router();
  r.use((req, _res, next) => { requireRole(req, 'student'); next(); });

  async function ctx(req: any) {
    const user = requireRole(req, 'student');
    const c = await getStudentContext(db, user.id);
    if (!c) throw forbidden('لا يوجد ملف طالب مرتبط بهذا الحساب');
    return c;
  }

  r.get('/dashboard', wrap(async (req, res) => {
    const c = await ctx(req);
    const [grades, attendance, assignments, timetable, announcements, notifications] = await Promise.all([
      db.query(
        `select g.id, e.id as exam_id, e.title, s.name as subject_name, e.max_score::float8 as max_score, g.score::float8 as score,
                round((100.0*g.score/e.max_score)::numeric,1)::float8 as pct, g.published_at, t.name as term_name
           from grades g join exams e on e.id=g.exam_id join subjects s on s.id=e.subject_id join terms t on t.id=e.term_id
          where g.student_id=$1 and g.status='published'
          order by g.published_at desc nulls last`, [c.student_id]),
      db.query(
        `select status, count(*)::int as n from attendance where student_id=$1 group by status`, [c.student_id]),
      db.query(
        `select a.id, a.title, a.description, a.due_at, a.published_at, s.name as subject_name
           from assignments a join subjects s on s.id=a.subject_id
          where a.class_id=$1 and a.status='published' order by a.published_at desc limit 10`,
        [c.class_id]),
      db.query(
        `select ts.day_of_week, ts.period_no, ts.starts_at, ts.ends_at, s.name as subject_name, p.full_name as teacher_name
           from timetable_slots ts join subjects s on s.id=ts.subject_id
           left join teachers t on t.id=ts.teacher_id left join profiles p on p.id=t.profile_id
          where ts.class_id=$1 order by ts.day_of_week, ts.period_no`, [c.class_id]),
      db.query(
        `select a.id, a.title, a.body, a.publish_at, a.is_pinned from announcements a
          where a.publish_at <= now() and (a.expires_at is null or a.expires_at > now())
            and (a.audience='school' or a.target_role='student'
                 or (a.audience='class' and a.class_id=$1)
                 or (a.audience='subject' and a.subject_id in (select subject_id from exams where class_id=$1)))
          order by a.is_pinned desc, a.publish_at desc limit 10`, [c.class_id]),
      db.query(`select id, type, title, body, link, is_read, created_at from notifications where profile_id=$1 order by created_at desc limit 15`, [requireRole(req,'student').id])
    ]);
    const att: Record<string, number> = { present: 0, absent: 0, late: 0, excused: 0 };
    for (const row of attendance.rows) att[row.status] = row.n;
    const total = Object.values(att).reduce((a, b) => a + b, 0);
    ok(res, {
      student: c,
      grades: grades.rows,
      attendance: { ...att, total, rate: total ? Math.round((1000 * (att.present + att.late)) / total) / 10 : 0 },
      assignments: assignments.rows,
      timetable: timetable.rows,
      announcements: announcements.rows,
      notifications: notifications.rows
    });
  }));

  /** رقم ولي الأمر: بيان في ملف الطالب، يعدّله الطالب نفسه فقط */
  r.patch('/guardian-phone', wrap(async (req, res) => {
    const user = requireRole(req, 'student');
    const body = z.object({ phone: z.string().trim().max(30).nullable() }).safeParse(req.body);
    if (!body.success) throw badRequest('رقم غير صالح');
    const phone = body.data.phone ? body.data.phone.replace(/[^\d+]/g, '') : null;
    if (phone && phone.replace(/\D/g, '').length < 8) throw badRequest('رقم التليفون غير مكتمل');
    const c = await ctx(req);
    await db.query('select set_my_guardian_phone($1)', [phone]);
    await logAudit(db, { actorId: user.id, actorRole: 'student', action: 'student.guardian_phone_updated', entityType: 'student', entityId: c.student_id, ip: clientIp(req) });
    ok(res, { phone });
  }));

  r.get('/term-result', wrap(async (req, res) => {
    const c = await ctx(req);
    if (!c.class_id) return ok(res, { term: null, student: null });
    const data = await termResults(db, c.class_id, null);
    const row = data.students.find((x) => x.student_id === c.student_id) ?? null;
    ok(res, { term: data.term, student: row });
  }));

  r.get('/grades', wrap(async (req, res) => {
    const c = await ctx(req);
    const rows = await db.query(
      `select g.id, e.id as exam_id, e.title, s.name as subject_name, e.max_score::float8 as max_score, g.score::float8 as score,
              round((100.0*g.score/e.max_score)::numeric,1)::float8 as pct, g.published_at, t.name as term_name
         from grades g join exams e on e.id=g.exam_id join subjects s on s.id=e.subject_id join terms t on t.id=e.term_id
        where g.student_id=$1 and g.status='published' order by g.published_at desc nulls last`, [c.student_id]);
    ok(res, { grades: rows.rows });
  }));

  r.get('/attendance', wrap(async (req, res) => {
    const c = await ctx(req);
    const rows = await db.query(
      `select a.attendance_date, a.session_no, a.status, s.name as subject_name
         from attendance a join subjects s on s.id=a.subject_id
        where a.student_id=$1 order by a.attendance_date desc limit 60`, [c.student_id]);
    ok(res, { records: rows.rows });
  }));

  return r;
}
