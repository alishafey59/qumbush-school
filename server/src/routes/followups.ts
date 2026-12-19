/**
 * قايمة متابعة أولياء الأمور اليومية.
 *
 * الصلاحيات: المدير يشوف كل المدرسة، والمدرس فصوله بس — والحد في الدالة
 * نفسها في قاعدة البيانات (`can_follow_student`)، مش في الراوت.
 * ولي الأمر والطالب: مفيش قايمة أصلًا (الدالة بترجع صفر صفوف).
 *
 * مفيش أي إرسال رسائل من هنا: الشاشة بتفتح واتساب برسالة جاهزة، والإرسال
 * بإيد المستخدم.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db.js';
import { badRequest, forbidden, ok, wrap } from '../http.js';
import { requireRole } from '../auth.js';
import { config } from '../config.js';
import { logAudit } from '../audit.js';
import { clientIp } from '../client-ip.js';

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'التاريخ لازم يكون YYYY-MM-DD');
const UUID = z.string().uuid();

export function followupRoutes(db: Db) {
  const r = Router();

  r.get('/followups', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const cls = req.query.classId ? String(req.query.classId) : null;
    const day = req.query.date ? String(req.query.date) : null;
    if (cls && !UUID.safeParse(cls).success) throw badRequest('الفصل غير صالح');
    if (day && !DATE.safeParse(day).success) throw badRequest('التاريخ غير صالح');

    // نسخة العرض بتعرض آخر ٧ أيام عشان القايمة تفضل مليانة بالبيانات التجريبية،
    // والمدرسة الحقيقية بتفضل على «النهاردة» بالظبط.
    const daysRaw = req.query.days ? Number(req.query.days) : (config.importsDisabled ? 7 : 1);
    const days = Number.isFinite(daysRaw) ? Math.min(Math.max(Math.trunc(daysRaw), 1), 31) : 1;

    const rows = days > 1
      ? await db.query(
          `select student_id, student_name, class_id, class_name, guardian_phone, reasons, contacted_at, contacted_by
             from followup_candidates_range($1::uuid, $2::int)`,
          [cls, days]
        )
      : await db.query(
          `select student_id, student_name, class_id, class_name, guardian_phone, reasons, contacted_at, contacted_by
             from followup_candidates($1::uuid, $2::date)`,
          [cls, day]
        );
    const items = rows.rows.map((x: any) => ({
      studentId: x.student_id, studentName: x.student_name, classId: x.class_id, className: x.class_name,
      guardianPhone: x.guardian_phone ?? null, reasons: x.reasons ?? [],
      contactedAt: x.contacted_at ?? null, contactedBy: x.contacted_by ?? null
    }));
    const pending = items.filter((x: any) => !x.contactedAt);
    const contacted = items.filter((x: any) => x.contactedAt);

    const classes = await db.query(
      `select distinct c.id, c.name from classes c
         join enrollments e on e.class_id = c.id and e.status = 'active'
        where $1::text = 'admin' or teaches_class(c.id)
        order by c.name`,
      [user.role]
    );

    res.json({
      ok: true,
      data: {
        date: day ?? null,
      days,
        pending, contacted,
        pendingCount: pending.length,
        contactedCount: contacted.length,
        classes: classes.rows
      }
    });
  }));

  r.post('/followups', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const body = z.object({
      studentId: UUID,
      reason: z.string().trim().max(120).optional(),
      note: z.string().trim().max(500).optional(),
      date: DATE.optional()
    }).safeParse(req.body);
    if (!body.success) throw badRequest(body.error.issues[0]?.message ?? 'بيانات غير مكتملة');

    try {
      await db.query(`select mark_guardian_contact($1::uuid, $2, $3, $4::date)`,
        [body.data.studentId, body.data.reason ?? 'متابعة', body.data.note ?? null, body.data.date ?? null]);
    } catch (e: any) {
      // الحد في الداتابيز بيرمي 42501 — بنترجمه لـ403 مفهوم بدل 500
      if (String(e?.code) === '42501') throw forbidden('الطالب ده مش في فصولك');
      throw e;
    }
    await logAudit(db, {
      actorId: user.id, actorRole: user.role, action: 'followup.contacted', entityType: 'student',
      entityId: body.data.studentId, details: { reason: body.data.reason ?? 'متابعة' }, ip: clientIp(req)
    });
    res.json({ ok: true, data: { studentId: body.data.studentId } });
  }));

  r.delete('/followups/:studentId', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const sid = String(req.params.studentId);
    if (!UUID.safeParse(sid).success) throw badRequest('الطالب غير صالح');
    try {
      await db.query(`select unmark_guardian_contact($1::uuid, $2::date)`, [sid, req.query.date ? String(req.query.date) : null]);
    } catch (e: any) {
      if (String(e?.code) === '42501') throw forbidden('الطالب ده مش في فصولك');
      throw e;
    }
    await logAudit(db, {
      actorId: user.id, actorRole: user.role, action: 'followup.undo', entityType: 'student',
      entityId: sid, details: {}, ip: clientIp(req)
    });
    res.json({ ok: true, data: { studentId: sid } });
  }));

  return r;
}
