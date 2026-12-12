import { Router } from 'express';
import { todayInCairo } from '../time.js';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Db } from '../db.js';
import { config } from '../config.js';
import { badRequest, forbidden, isUuid, notFound, ok, wrap } from '../http.js';
import { requireAuth, requireRole } from '../auth.js';
import { teacherCanAccessClass, teacherCanAccessClassSubject } from '../permissions.js';
import { logAudit } from '../audit.js';
import { clientIp } from '../client-ip.js';

/** يحوّل خطأ قيد فريد إلى رسالة عربية مفهومة بدل 500. */
function conflictMessage(e: any): string | null {
  const code = e?.code;
  if (code === '23505') {
    const c = String(e?.constraint ?? e?.message ?? '');
    if (c.includes('timetable_slots_teacher_id')) return 'هذا المدرس مسند إلى حصة أخرى في نفس اليوم والحصة.';
    if (c.includes('timetable_slots_class_id')) return 'هذا الفصل لديه حصة أخرى في نفس اليوم والحصة.';
    return 'هذا السجل موجود بالفعل.';
  }
  if (code === '23503') return 'العنصر المرتبط غير موجود.';
  if (code === '23514') return 'البيانات لا تحقق شروط القاعدة.';
  return null;
}

const asConflict = (e: any) => {
  const msg = conflictMessage(e);
  if (msg) throw badRequest(msg, 'conflict');
  throw e;
};

export function contentRoutes(db: Db): Router {
  const r = Router();

  // أي معرّف في المسار لازم يكون UUID صالح، وإلا 404 بدل 500 من قاعدة البيانات
  for (const p of ['id', 'gradeId', 'examId', 'studentId', 'conversationId']) {
    r.param(p, (req, _res, next, val) => {
      if (!isUuid(val)) return next(notFound('العنصر غير موجود'));
      next();
    });
  }

  // ---------------- الواجبات ----------------
  r.get('/assignments', wrap(async (req, res) => {
    const user = requireAuth(req);
    const classId = String(req.query.classId ?? '');
    const rows = await db.query(
      `select a.id, a.title, a.description, a.due_at, a.published_at, a.status,
              a.class_id, c.name as class_name, a.subject_id, s.name as subject_name,
              a.teacher_id, tp.full_name as teacher_name
         from assignments a
         join classes c on c.id = a.class_id
         join subjects s on s.id = a.subject_id
         left join teachers t on t.id = a.teacher_id
         left join profiles tp on tp.id = t.profile_id
        where ($1 = '' or a.class_id = $1::uuid)
        order by a.published_at desc limit 100`,
      [classId]
    );
    ok(res, { assignments: rows.rows, role: user.role });
  }));

  r.post('/assignments', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const body = z.object({
      title: z.string().trim().min(3).max(160),
      description: z.string().trim().max(2000).optional().nullable(),
      classId: z.string().uuid(),
      subjectId: z.string().uuid(),
      dueAt: z.string().datetime().optional().nullable(),
      status: z.enum(['draft', 'published', 'closed']).default('published')
    }).safeParse(req.body);
    if (!body.success) throw badRequest('بيانات الواجب غير مكتملة');
    const d = body.data;
    if (user.role === 'teacher' && !(await teacherCanAccessClassSubject(db, user.teacherId!, d.classId, d.subjectId))) {
      throw forbidden('هذا الفصل أو المادة ليس من إسنادك');
    }
    const ins = await db.query(
      `insert into assignments (title, description, subject_id, class_id, teacher_id, due_at, status, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [d.title, d.description ?? null, d.subjectId, d.classId, user.teacherId ?? null, d.dueAt ?? null, d.status, user.id]
    ).catch(asConflict);
    await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'assignment.created', entityType: 'assignment', entityId: ins.rows[0].id, ip: clientIp(req), details: { title: d.title } });
    ok(res, { id: ins.rows[0].id }, 201);
  }));

  r.patch('/assignments/:id', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const cur = await db.query(`select id, class_id, subject_id from assignments where id = $1`, [req.params.id]);
    if (!cur.rows[0]) throw notFound('الواجب غير موجود');
    if (user.role === 'teacher' && !(await teacherCanAccessClassSubject(db, user.teacherId!, cur.rows[0].class_id, cur.rows[0].subject_id))) {
      throw forbidden('هذا الواجب ليس ضمن إسنادك');
    }
    const body = z.object({
      title: z.string().trim().min(3).max(160).optional(),
      description: z.string().trim().max(2000).optional().nullable(),
      dueAt: z.string().datetime().optional().nullable(),
      status: z.enum(['draft', 'published', 'closed']).optional()
    }).safeParse(req.body);
    if (!body.success) throw badRequest('بيانات غير صحيحة');
    const sets: string[] = [];
    const params: any[] = [req.params.id];
    const map: Record<string, any> = { title: body.data.title, description: body.data.description, due_at: body.data.dueAt, status: body.data.status };
    for (const [col, val] of Object.entries(map)) {
      if (val !== undefined) { params.push(val); sets.push(`${col} = $${params.length}`); }
    }
    if (!sets.length) throw badRequest('لا يوجد تغيير');
    await db.query(`update assignments set ${sets.join(', ')} where id = $1`, params);
    await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'assignment.updated', entityType: 'assignment', entityId: req.params.id, ip: clientIp(req) });
    ok(res, { updated: true });
  }));

  r.delete('/assignments/:id', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const cur = await db.query(`select id, class_id, subject_id from assignments where id = $1`, [req.params.id]);
    if (!cur.rows[0]) throw notFound('الواجب غير موجود');
    if (user.role === 'teacher' && !(await teacherCanAccessClassSubject(db, user.teacherId!, cur.rows[0].class_id, cur.rows[0].subject_id))) {
      throw forbidden('هذا الواجب ليس ضمن إسنادك');
    }
    await db.query(`delete from assignments where id = $1`, [req.params.id]);
    await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'assignment.deleted', entityType: 'assignment', entityId: req.params.id, ip: clientIp(req) });
    ok(res, { deleted: true });
  }));

  // ---------------- الإعلانات ----------------
  r.get('/announcements/manage', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const rows = await db.query(
      `select a.id, a.title, a.body, a.audience, a.target_role, a.class_id, a.subject_id,
              c.name as class_name, s.name as subject_name, a.publish_at, a.expires_at, a.is_pinned,
              p.full_name as author
         from announcements a
         left join classes c on c.id = a.class_id
         left join subjects s on s.id = a.subject_id
         left join profiles p on p.id = a.created_by
        order by a.publish_at desc limit 100`
    );
    ok(res, { announcements: rows.rows, role: user.role });
  }));

  r.post('/announcements', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const body = z.object({
      title: z.string().trim().min(3).max(160),
      body: z.string().trim().min(3).max(4000),
      audience: z.enum(['school', 'class', 'subject', 'role']),
      classId: z.string().uuid().optional().nullable(),
      subjectId: z.string().uuid().optional().nullable(),
      targetRole: z.enum(['admin', 'teacher', 'student', 'guardian']).optional().nullable(),
      publishAt: z.string().datetime().optional().nullable(),
      expiresAt: z.string().datetime().optional().nullable(),
      isPinned: z.boolean().optional()
    }).safeParse(req.body);
    if (!body.success) throw badRequest('بيانات الإعلان غير مكتملة');
    const d = body.data;
    if (d.audience === 'class' && !d.classId) throw badRequest('اختر الفصل المستهدف');
    if (d.audience === 'subject' && !d.subjectId) throw badRequest('اختر المادة المستهدفة');
    if (d.audience === 'role' && !d.targetRole) throw badRequest('اختر الدور المستهدف');
    if (user.role === 'teacher') {
      if (d.audience === 'school' || d.audience === 'role') throw forbidden('المدرس ينشر إعلانات لفصوله ومواده فقط');
      if (d.audience === 'class' && !(await teacherCanAccessClass(db, user.teacherId!, d.classId!))) throw forbidden('هذا الفصل ليس من فصولك');
      if (d.audience === 'subject') {
        const a = await db.query(`select 1 from teacher_assignments where teacher_id=$1 and subject_id=$2 limit 1`, [user.teacherId, d.subjectId]);
        if (!a.rows.length) throw forbidden('هذه المادة ليست من موادك');
      }
    }
    const ins = await db.query(
      `insert into announcements (title, body, audience, class_id, subject_id, target_role, publish_at, expires_at, is_pinned, created_by)
       values ($1,$2,$3,$4,$5,$6, coalesce($7::timestamptz, now()), $8, $9, $10) returning id`,
      [d.title, d.body, d.audience, d.classId ?? null, d.subjectId ?? null, d.targetRole ?? null, d.publishAt ?? null, d.expiresAt ?? null, d.isPinned ?? false, user.id]
    ).catch(asConflict);
    await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'announcement.created', entityType: 'announcement', entityId: ins.rows[0].id, ip: clientIp(req), details: { title: d.title, audience: d.audience } });
    ok(res, { id: ins.rows[0].id }, 201);
  }));

  r.delete('/announcements/:id', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const cur = await db.query(`select id, created_by, class_id, subject_id from announcements where id = $1`, [req.params.id]);
    if (!cur.rows[0]) throw notFound('الإعلان غير موجود');
    if (user.role === 'teacher') {
      if (cur.rows[0].created_by !== user.id) throw forbidden('هذا الإعلان ليس من نشرك');
    }
    await db.query(`delete from announcements where id = $1`, [req.params.id]);
    await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'announcement.deleted', entityType: 'announcement', entityId: req.params.id, ip: clientIp(req) });
    ok(res, { deleted: true });
  }));

  // ---------------- الملفات ----------------
  r.delete('/files/:id', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const cur = await db.query(`select id, uploaded_by, storage_path from educational_files where id = $1`, [req.params.id]);
    const file = cur.rows[0];
    if (!file) throw notFound('الملف غير موجود');
    if (user.role === 'teacher' && file.uploaded_by !== user.id) throw forbidden('هذا الملف ليس من رفعك');
    await db.query(`delete from educational_files where id = $1`, [req.params.id]);
    const abs = path.resolve(config.storageDir, file.storage_path);
    if (abs.startsWith(path.resolve(config.storageDir)) && fs.existsSync(abs)) {
      try { fs.unlinkSync(abs); } catch { /* الصف محذوف على أي حال */ }
    }
    await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'file.deleted', entityType: 'file', entityId: req.params.id, ip: clientIp(req) });
    ok(res, { deleted: true });
  }));

  // ---------------- الجدول الدراسي ----------------
  r.get('/timetable', wrap(async (req, res) => {
    requireAuth(req);
    const classId = String(req.query.classId ?? '');
    const rows = await db.query(
      `select ts.id, ts.class_id, c.name as class_name, ts.subject_id, s.name as subject_name,
              ts.teacher_id, tp.full_name as teacher_name, ts.day_of_week, ts.period_no,
              to_char(ts.starts_at, 'HH24:MI') as starts_at, to_char(ts.ends_at, 'HH24:MI') as ends_at, ts.term_id
         from timetable_slots ts
         join classes c on c.id = ts.class_id
         join subjects s on s.id = ts.subject_id
         left join teachers t on t.id = ts.teacher_id
         left join profiles tp on tp.id = t.profile_id
        where ($1 = '' or ts.class_id = $1::uuid)
        order by ts.day_of_week, ts.period_no`,
      [classId]
    );
    const classes = await db.query(`select id, name from classes where is_active order by name`);
    ok(res, { slots: rows.rows, classes: classes.rows });
  }));

  /** جدول الامتحانات: RLS تحدّده — الطالب فصلُه، ولي الأمر فصول أبنائه، المدرس امتحاناته. */
  r.get('/exams/schedule', wrap(async (req, res) => {
    requireAuth(req);
    const rows = await db.query(
      `select e.id, e.title, to_char(e.exam_date, 'YYYY-MM-DD') as exam_date,
              e.max_score::float8 as max_score, e.weight::float8 as weight,
              s.name as subject_name, c.name as class_name,
              coalesce(sc.name, 'غير محدد') as component_name
         from exams e
         join subjects s on s.id = e.subject_id
         join classes c on c.id = e.class_id
         left join subject_components sc on sc.id = e.component_id
        where e.exam_date is not null
          and e.exam_date >= (now() at time zone 'Africa/Cairo')::date - 7
        order by e.exam_date, s.name
        limit 100`
    );
    ok(res, { exams: rows.rows, today: todayInCairo() });
  }));

  r.post('/timetable', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      classId: z.string().uuid(),
      subjectId: z.string().uuid(),
      teacherId: z.string().uuid().optional().nullable(),
      termId: z.string().uuid().optional().nullable(),
      dayOfWeek: z.coerce.number().int().min(0).max(6),
      periodNo: z.coerce.number().int().min(1).max(12),
      startsAt: z.string().regex(/^\d{2}:\d{2}$/),
      endsAt: z.string().regex(/^\d{2}:\d{2}$/)
    }).safeParse(req.body);
    if (!body.success) throw badRequest('بيانات الحصة غير مكتملة');
    const d = body.data;
    if (d.endsAt <= d.startsAt) throw badRequest('وقت النهاية يجب أن يكون بعد البداية');
    const term = d.termId
      ? { id: d.termId }
      : (await db.query(`select id from terms where is_current limit 1`)).rows[0];
    if (!term) throw badRequest('لا يوجد ترم دراسي حالي');
    const ins = await db.query(
      `insert into timetable_slots (class_id, subject_id, teacher_id, term_id, day_of_week, period_no, starts_at, ends_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [d.classId, d.subjectId, d.teacherId ?? null, term.id, d.dayOfWeek, d.periodNo, d.startsAt, d.endsAt]
    ).catch(asConflict);
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'timetable.created', entityType: 'timetable', entityId: ins.rows[0].id, ip: clientIp(req), details: { day: d.dayOfWeek, period: d.periodNo } });
    ok(res, { id: ins.rows[0].id }, 201);
  }));

  r.delete('/timetable/:id', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const del = await db.query(`delete from timetable_slots where id = $1 returning id`, [req.params.id]);
    if (!del.rows[0]) throw notFound('الحصة غير موجودة');
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'timetable.deleted', entityType: 'timetable', entityId: req.params.id, ip: clientIp(req) });
    ok(res, { deleted: true });
  }));

  return r;
}
