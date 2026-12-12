/**
 * مسارات غياب المدرس والبديل.
 *
 * الصلاحيات (من طلب المدير):
 *  - المدرس يسجّل غيابه هو بس؛ غياب مدرس تاني وتعديله للمدير.
 *  - التعيين للمدير بس — المدرس مايعيّنش نفسه بديل.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db.js';
import { badRequest, forbidden, notFound, ok, wrap } from '../http.js';
import { requireRole } from '../auth.js';
import { logAudit } from '../audit.js';
import { clientIp } from '../client-ip.js';
import { todayInCairo } from '../time.js';
import { notify } from '../notify.js';
import { coverageCandidates, monthlyAbsenceReport, openLessons, whyNotSubstitute, type CoverageContext } from '../absence.js';

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'التاريخ لازم يكون YYYY-MM-DD');

export function absenceRoutes(db: Db) {
  const r = Router();

  /** تسجيل غياب (مدير لأي مدرس، أو المدرس لنفسه) + توليد الحصص المكشوفة. */
  const record = async (req: any, res: any, teacherId: string, role: 'admin' | 'teacher') => {
    const body = z.object({
      date: DATE,
      kind: z.enum(['full_day', 'period']),
      periodNo: z.coerce.number().int().min(1).max(12).optional().nullable(),
      reason: z.string().trim().max(200).optional()
    }).safeParse(req.body);
    if (!body.success) throw badRequest(body.error.issues[0]?.message ?? 'بيانات الغياب غير مكتملة');
    const d = body.data;
    if (d.kind === 'period' && !d.periodNo) throw badRequest('حدد رقم الحصة');

    const t = await db.query(`select id, profile_id from teachers where id = $1 and status = 'active'`, [teacherId]);
    if (!t.rows[0]) throw notFound('المدرس غير موجود');

    const ins = await db.query(
      `insert into teacher_absences (teacher_id, absence_date, kind, period_no, reason, recorded_by, recorded_by_role)
       values ($1, $2::date, $3, $4, $5, $6, $7)
       on conflict do nothing
       returning id`,
      [teacherId, d.date, d.kind, d.kind === 'period' ? d.periodNo : null, d.reason ?? null, req.user.id, role]
    );
    if (!ins.rows[0]) throw badRequest('الغياب مسجّل بالفعل لنفس اليوم أو الحصة');

    const gen = await db.query(`select generate_absence_coverages($1)::int as created`, [ins.rows[0].id]);
    await logAudit(db, {
      actorId: req.user.id, actorRole: role, action: 'teacher_absence.recorded', entityType: 'teacher',
      entityId: teacherId, ip: clientIp(req),
      details: { date: d.date, kind: d.kind, period: d.periodNo ?? null, uncoveredLessons: gen.rows[0]?.created ?? 0 }
    });
    ok(res, { absenceId: ins.rows[0].id, uncoveredLessons: gen.rows[0]?.created ?? 0 });
  };

  // ---------- المدير ----------
  r.get('/admin/teacher-absences', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const date = String(req.query.date ?? '') || todayInCairo();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('تاريخ غير صحيح');
    const absences = await db.query(
      `select ta.id, ta.teacher_id, tp.full_name as teacher_name, ta.absence_date::text as absence_date,
              ta.kind, ta.period_no, ta.reason, ta.recorded_by_role, ta.created_at,
              (select count(*)::int from lesson_coverages lc where lc.absence_id = ta.id) as lessons,
              (select count(*)::int from lesson_coverages lc where lc.absence_id = ta.id and lc.status = 'open') as open_lessons
         from teacher_absences ta
         join teachers t on t.id = ta.teacher_id
         join profiles tp on tp.id = t.profile_id
        where ta.absence_date = $1::date
        order by tp.full_name`,
      [date]
    );
    const lessons = await openLessons(db, date);
    const teachers = await db.query(
      `select t.id, tp.full_name, t.employee_no from teachers t join profiles tp on tp.id = t.profile_id
        where t.status = 'active' order by tp.full_name`
    );
    ok(res, {
      date,
      dayOfWeek: (await db.query(`select extract(dow from $1::date)::int as d`, [date])).rows[0].d,
      absences: absences.rows,
      lessons,
      teachers: teachers.rows,
      openCount: lessons.length
    });
  }));

  r.post('/admin/teacher-absences', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({ teacherId: z.string().uuid() }).safeParse(req.body);
    if (!body.success) throw badRequest('اختر المدرس');
    await record({ ...req, user }, res, body.data.teacherId, 'admin');
  }));

  r.delete('/admin/teacher-absences/:id', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const del = await db.query(`delete from teacher_absences where id = $1 returning teacher_id, absence_date::text as d`, [req.params.id]);
    if (!del.rows[0]) throw notFound('الغياب غير موجود');
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'teacher_absence.removed', entityType: 'teacher',
      entityId: del.rows[0].teacher_id, ip: clientIp(req), details: { date: del.rows[0].d }
    });
    ok(res, { deleted: true });
  }));

  r.post('/admin/coverages/:id/assign', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({ substituteTeacherId: z.string().uuid() }).safeParse(req.body);
    if (!body.success) throw badRequest('اختر البديل');
    const sub = body.data.substituteTeacherId;

    const c = await db.query(
      `select id as coverage_id, lesson_date::text as lesson_date, period_no, class_id, subject_id, absent_teacher_id, status
         from lesson_coverages where id = $1`,
      [req.params.id]
    );
    const cov = c.rows[0];
    if (!cov) throw notFound('الحصة غير موجودة');

    const why = await whyNotSubstitute(db, sub, cov as CoverageContext);
    if (why) throw badRequest(why, 'substitute_busy');

    const upd = await db.query(
      `update lesson_coverages
          set substitute_teacher_id = $2, status = 'assigned', assigned_by = $3, assigned_at = now()
        where id = $1 returning id`,
      [cov.coverage_id, sub, user.id]
    );
    if (!upd.rows[0]) throw notFound('الحصة غير موجودة');

    const info = await db.query(
      `select tp.full_name as teacher_name, c.name as class_name, s.name as subject_name,
              ap.full_name as absent_name, lc.period_no
         from lesson_coverages lc
         join teachers t on t.id = lc.substitute_teacher_id
         join profiles tp on tp.id = t.profile_id
         join teachers at on at.id = lc.absent_teacher_id
         join profiles ap on ap.id = at.profile_id
         join classes c on c.id = lc.class_id
         join subjects s on s.id = lc.subject_id
        where lc.id = $1`,
      [cov.coverage_id]
    );
    const row = info.rows[0];
    await notify(db, [(await db.query(`select profile_id from teachers where id = $1`, [sub])).rows[0].profile_id], {
      type: 'coverage_assigned',
      title: `تغطية حصة: ${row.subject_name} — ${row.class_name}`,
      body: `الحصة ${row.period_no} بدل ${row.absent_name}.`,
      link: '/teacher'
    });
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'coverage.assigned', entityType: 'lesson_coverage',
      entityId: cov.coverage_id, ip: clientIp(req),
      details: { substitute: sub, date: cov.lesson_date, period: cov.period_no, absent: cov.absent_teacher_id }
    });
    ok(res, { assigned: true, substitute: row.teacher_name });
  }));

  r.post('/admin/coverages/:id/unassign', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const upd = await db.query(
      `update lesson_coverages set substitute_teacher_id = null, status = 'open', assigned_by = null, assigned_at = null
        where id = $1 and status = 'assigned' returning id`,
      [req.params.id]
    );
    if (!upd.rows[0]) throw badRequest('الحصة مش معيّن عليها بديل');
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'coverage.unassigned', entityType: 'lesson_coverage',
      entityId: req.params.id, ip: clientIp(req), details: {}
    });
    ok(res, { unassigned: true });
  }));

  r.get('/admin/teacher-absence-report', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const month = String(req.query.month ?? '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) throw badRequest('الشهر لازم يكون YYYY-MM');
    const from = `${month}-01`;
    const to = (await db.query(`select (($1::date + interval '1 month')::date)::text as d`, [from])).rows[0].d;
    const rows = await monthlyAbsenceReport(db, from, to);
    ok(res, { month, from, to, teachers: rows });
  }));

  // ---------- المدرس ----------
  r.post('/teacher/absence', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    if (!user.teacherId) throw forbidden('الحساب غير مرتبط بمدرس');
    await record({ ...req, user }, res, user.teacherId, 'teacher');
  }));

  return r;
}
