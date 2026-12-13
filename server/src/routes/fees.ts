/**
 * المصروفات: بنود، دفعات، متأخرات، ملخص، إيصال.
 * المدير بس — الحد في الدوال نفسها في قاعدة البيانات، مش في الراوت.
 * مفيش حذف لدفعة: التصحيح بإلغاء مسجّل (مين وليه وامتى).
 */
import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db.js';
import { badRequest, forbidden, notFound, ok, wrap } from '../http.js';
import { requireRole } from '../auth.js';
import { logAudit } from '../audit.js';
import { clientIp } from '../client-ip.js';

const UUID = z.string().uuid();
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'التاريخ لازم يكون YYYY-MM-DD');
const METHOD = z.enum(['cash', 'vodafone', 'instapay', 'transfer', 'other']);

const mapDbError = (e: any) => {
  const code = String(e?.code ?? '');
  if (code === '42501') return forbidden('القسم ده للمدير بس');
  if (code === '22023') return badRequest(String(e?.message ?? 'بيانات غير صحيحة'));
  return e;
};

export function feeRoutes(db: Db) {
  const r = Router();

  // ---------- البنود ----------
  r.get('/fees/items', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const rows = await db.query(
      `select fi.id, fi.name, fi.amount, fi.scope, fi.class_id, c.name as class_name, fi.due_date::text as due_date, fi.is_active
         from fee_items fi left join classes c on c.id = fi.class_id
        order by fi.due_date desc, fi.name`);
    res.json({ ok: true, data: { items: rows.rows } });
  }));

  r.post('/fees/items', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      name: z.string().trim().min(3).max(120),
      amount: z.coerce.number().positive().max(10_000_000),
      scope: z.enum(['school', 'class']),
      classId: UUID.optional().nullable(),
      dueDate: DATE
    }).safeParse(req.body);
    if (!body.success) throw badRequest(body.error.issues[0]?.message ?? 'بيانات البند غير مكتملة');
    const d = body.data;
    if (d.scope === 'class' && !d.classId) throw badRequest('اختار الفصل');
    const ins = await db.query(
      `insert into fee_items (name, amount, scope, class_id, due_date, created_by)
       values ($1, $2, $3, $4, $5::date, $6) returning id`,
      [d.name, d.amount, d.scope, d.scope === 'class' ? d.classId : null, d.dueDate, user.id]);
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'fee.item_created', entityType: 'fee_item',
      entityId: ins.rows[0].id, details: { name: d.name, amount: d.amount, scope: d.scope }, ip: clientIp(req)
    });
    res.status(201).json({ ok: true, data: { id: ins.rows[0].id } });
  }));

  // ---------- الدفعات ----------
  r.get('/fees/payments', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const studentId = req.query.studentId ? String(req.query.studentId) : null;
    if (studentId && !UUID.safeParse(studentId).success) throw badRequest('الطالب غير صالح');
    const rows = await db.query(
      `select fp.id, fp.receipt_no, fp.student_id, pr.full_name as student_name,
              fp.fee_item_id, fi.name as item_name, fp.amount, fp.paid_at::text as paid_at, fp.method, fp.note,
              fp.recorded_by_name, fp.created_at, fp.voided_at, fp.voided_by_name, fp.void_reason
         from fee_payments fp
         join students s on s.id = fp.student_id
         join profiles pr on pr.id = s.profile_id
         left join fee_items fi on fi.id = fp.fee_item_id
        where ($1::uuid is null or fp.student_id = $1::uuid)
        order by fp.paid_at desc, fp.created_at desc
        limit 300`, [studentId]);
    res.json({ ok: true, data: { payments: rows.rows } });
  }));

  r.post('/fees/payments', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      studentId: UUID,
      itemId: UUID.optional().nullable(),
      amount: z.coerce.number().positive().max(10_000_000),
      paidAt: DATE,
      method: METHOD,
      note: z.string().trim().max(300).optional()
    }).safeParse(req.body);
    if (!body.success) throw badRequest(body.error.issues[0]?.message ?? 'بيانات الدفعة غير مكتملة');
    const d = body.data;
    let id = '';
    try {
      const ins = await db.query(`select record_fee_payment($1::uuid,$2::uuid,$3,$4::date,$5,$6) as id`,
        [d.studentId, d.itemId ?? null, d.amount, d.paidAt, d.method, d.note ?? null]);
      id = String(ins.rows[0].id);
    } catch (e: any) { throw mapDbError(e); }
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'fee.payment_recorded', entityType: 'fee_payment',
      entityId: id, details: { studentId: d.studentId, amount: d.amount, method: d.method }, ip: clientIp(req)
    });
    const receipt = (await db.query(`select receipt_no from fee_payments where id = $1`, [id])).rows[0]?.receipt_no;
    res.status(201).json({ ok: true, data: { id, receiptNo: receipt } });
  }));

  r.post('/fees/payments/:id/void', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const id = String(req.params.id);
    if (!UUID.safeParse(id).success) throw badRequest('الدفعة غير صالحة');
    const reason = String(req.body?.reason ?? '').trim();
    if (reason.length < 3) throw badRequest('اكتب سبب الإلغاء');
    try { await db.query(`select void_fee_payment($1::uuid, $2)`, [id, reason]); }
    catch (e: any) { throw mapDbError(e); }
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'fee.payment_voided', entityType: 'fee_payment',
      entityId: id, details: { reason }, ip: clientIp(req)
    });
    res.json({ ok: true, data: { id } });
  }));

  // مفيش حذف: أي محاولة حذف بتترفض صراحة
  r.delete('/fees/payments/:id', wrap(async (req, res) => {
    requireRole(req, 'admin');
    throw badRequest('الدفعات ما بتتمسحش. استخدم الإلغاء مع تسجيل السبب.');
  }));

  // ---------- المتأخرات والملخص ----------
  r.get('/fees/outstanding', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const cls = req.query.classId ? String(req.query.classId) : null;
    if (cls && !UUID.safeParse(cls).success) throw badRequest('الفصل غير صالح');
    const rows = await db.query(
      `select student_id, student_name, class_id, class_name, due, paid, remaining, oldest_due::text as oldest_due
         from fee_outstanding($1::uuid)`, [cls]);
    const total = rows.rows.reduce((a: number, x: any) => a + Number(x.remaining), 0);
    res.json({ ok: true, data: { students: rows.rows, count: rows.rows.length, totalRemaining: total } });
  }));

  r.get('/fees/summary', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const month = req.query.month ? String(req.query.month) : null;
    if (month && !DATE.safeParse(month).success) throw badRequest('الشهر غير صالح');
    const row = await db.query(`select fee_summary($1::date) as s`, [month]);
    res.json({ ok: true, data: row.rows[0].s });
  }));

  r.get('/fees/classes', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const rows = await db.query(`select id, name from classes order by name`);
    res.json({ ok: true, data: { classes: rows.rows } });
  }));

  // قايمة مختصرة للاختيار في شاشة الدفع
  r.get('/fees/students', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const rows = await db.query(
      `select s.id, pr.full_name as student_name, c.id as class_id, c.name as class_name
         from students s join profiles pr on pr.id = s.profile_id
         join enrollments e on e.student_id = s.id and e.status = 'active'
         join classes c on c.id = e.class_id
        where s.status = 'active'
        order by c.name, pr.full_name`);
    res.json({ ok: true, data: { students: rows.rows } });
  }));

  // ---------- كارت الطالب ----------
  r.get('/fees/students/:id', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const id = String(req.params.id);
    if (!UUID.safeParse(id).success) throw badRequest('الطالب غير صالح');
    const bal = (await db.query(`select * from fee_balance($1::uuid)`, [id])).rows[0];
    const info = (await db.query(
      `select s.id, pr.full_name as student_name, c.name as class_name
         from students s join profiles pr on pr.id = s.profile_id
         left join enrollments e on e.student_id = s.id and e.status = 'active'
         left join classes c on c.id = e.class_id where s.id = $1 limit 1`, [id])).rows[0];
    if (!info) throw notFound('الطالب غير موجود');
    res.json({ ok: true, data: { ...info, ...bal } });
  }));

  // ---------- ولي الأمر: متبقي أبنائه بس ----------
  r.get('/guardian/fees', wrap(async (req, res) => {
    requireRole(req, 'guardian');
    const rows = await db.query(`select student_id, student_name, due, paid, remaining from guardian_balance(null)`);
    res.json({ ok: true, data: { children: rows.rows } });
  }));

  return r;
}
