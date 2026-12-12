import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '../db.js';
import { badRequest, forbidden, isUuid, notFound, ok, wrap } from '../http.js';
import { requireAuth } from '../auth.js';
import { isGuardianOf, teacherCanAccessClassSubject, teacherCanAccessClass } from '../permissions.js';
import { logAudit } from '../audit.js';
import { notify } from '../notify.js';
import { clientIp } from '../client-ip.js';

/** هل يحق لهذين الطرفين التحادث أصلًا؟ (قسم ١٢ من المواصفة) */
async function canMessage(db: Db, a: any, bProfileId: string): Promise<boolean> {
  // العلاقة الأول: contact_for بترجّع صفًا لو فيه علاقة مشروعة بس.
  // الترتيب ده هو المهم — اللي بيقرا الأول ويسأل بعدين، دايمًا بيسرّب.
  const b = (await db.query(`select role, teacher_id, student_id, guardian_id, is_active from contact_for($1)`, [bProfileId])).rows[0];
  if (!b || !b.is_active) return false;
  if (a.role === 'admin') return true;               // الإدارة تراسل أي حساب
  if (b.role === 'admin') return true;
  if (a.role === 'teacher' && b.role === 'student') {
    const r = await db.query(`select 1 from enrollments e join teacher_assignments ta on ta.class_id = e.class_id
      where e.student_id = $1 and e.status = 'active' and ta.teacher_id = $2 limit 1`, [b.student_id, a.teacherId]);
    return r.rows.length > 0;
  }
  if (a.role === 'student' && b.role === 'teacher') {
    const r = await db.query(`select 1 from enrollments e join teacher_assignments ta on ta.class_id = e.class_id
      where e.student_id = $1 and e.status = 'active' and ta.teacher_id = $2 limit 1`, [a.studentId, b.teacher_id]);
    return r.rows.length > 0;
  }
  if (a.role === 'teacher' && b.role === 'guardian') {
    const r = await db.query(`select 1 from guardian_students gs
      join enrollments e on e.student_id = gs.student_id and e.status = 'active'
      join teacher_assignments ta on ta.class_id = e.class_id
      where gs.guardian_id = $1 and ta.teacher_id = $2 limit 1`, [b.guardian_id, a.teacherId]);
    return r.rows.length > 0;
  }
  if (a.role === 'guardian' && b.role === 'teacher') {
    const r = await db.query(`select 1 from guardian_students gs
      join enrollments e on e.student_id = gs.student_id and e.status = 'active'
      join teacher_assignments ta on ta.class_id = e.class_id
      where gs.guardian_id = $1 and ta.teacher_id = $2 limit 1`, [a.guardianId, b.teacher_id]);
    return r.rows.length > 0;
  }
  if (a.role === 'guardian' && b.role === 'student') return isGuardianOf(db, a.guardianId, b.student_id);
  return false;
}

export function messageRoutes(db: Db): Router {
  const r = Router();

  // أي معرّف في المسار لازم يكون UUID صالح، وإلا 404 بدل 500 من قاعدة البيانات
  for (const p of ['id', 'gradeId', 'examId', 'studentId', 'conversationId']) {
    r.param(p, (req, _res, next, val) => {
      if (!isUuid(val)) return next(notFound('العنصر غير موجود'));
      next();
    });
  }

  r.get('/conversations', wrap(async (req, res) => {
    const user = requireAuth(req);
    const rows = await db.query(
      `select c.id, c.kind, c.subject, c.last_message_at,
              (select p.full_name from conversation_participants cp join profiles p on p.id = cp.profile_id
                where cp.conversation_id = c.id and cp.profile_id <> $1 limit 1) as peer_name,
              (select count(*)::int from messages m where m.conversation_id = c.id and m.sender_id <> $1 and m.read_at is null) as unread,
              (select m.body from messages m where m.conversation_id = c.id order by m.sent_at desc limit 1) as last_message
         from conversations c
         join conversation_participants me on me.conversation_id = c.id and me.profile_id = $1
        order by coalesce(c.last_message_at, c.created_at) desc`,
      [user.id]
    );
    ok(res, { conversations: rows.rows });
  }));

  /** من يمكنني مراسلته؟ */
  r.get('/contacts', wrap(async (req, res) => {
    const user = requireAuth(req);
    let rows: any[] = [];
    if (user.role === 'student') {
      rows = (await db.query(
        `select distinct p.id, p.full_name, 'teacher' as role
           from enrollments e join teacher_assignments ta on ta.class_id = e.class_id
           join teachers t on t.id = ta.teacher_id join profiles p on p.id = t.profile_id
          where e.student_id = $1 and e.status = 'active' and p.is_active
          order by p.full_name`, [user.studentId])).rows;
    } else if (user.role === 'teacher') {
      rows = (await db.query(
        `select distinct p.id, p.full_name, 'student' as role
           from enrollments e join teacher_assignments ta on ta.class_id = e.class_id
           join students s on s.id = e.student_id join profiles p on p.id = s.profile_id
          where ta.teacher_id = $1 and e.status = 'active' and p.is_active
          union
         select distinct p.id, p.full_name, 'guardian' as role
           from guardian_students gs join guardians g on g.id = gs.guardian_id
           join profiles p on p.id = g.profile_id
           join enrollments e on e.student_id = gs.student_id and e.status = 'active'
           join teacher_assignments ta on ta.class_id = e.class_id
          where ta.teacher_id = $1 and p.is_active
          order by full_name`, [user.teacherId])).rows;
    } else if (user.role === 'guardian') {
      rows = (await db.query(
        `select id, full_name, 'admin' as role from profiles where role = 'admin' and is_active
          union
         select distinct p.id, p.full_name, 'teacher' as role
           from guardian_students gs join enrollments e on e.student_id = gs.student_id and e.status = 'active'
           join teacher_assignments ta on ta.class_id = e.class_id
           join teachers t on t.id = ta.teacher_id join profiles p on p.id = t.profile_id
          where gs.guardian_id = $1 and p.is_active
          order by full_name`, [user.guardianId])).rows;
    } else {
      rows = (await db.query(`select id, full_name, role from profiles where role <> 'admin' and is_active order by full_name limit 500`)).rows;
    }
    ok(res, { contacts: rows });
  }));

  r.post('/conversations', wrap(async (req, res) => {
    const user = requireAuth(req);
    const body = z.object({ peerProfileId: z.string().uuid(), subject: z.string().trim().max(160).optional().nullable() }).safeParse(req.body);
    if (!body.success) throw badRequest('اختر المستخدم أولًا');
    if (body.data.peerProfileId === user.id) throw badRequest('لا يمكن بدء محادثة مع نفسك');
    if (!(await canMessage(db, user, body.data.peerProfileId))) throw forbidden('لا يُسمح بالتواصل مع هذا الحساب');

    const existing = await db.query(
      `select c.id from conversations c
         join conversation_participants a on a.conversation_id = c.id and a.profile_id = $1
         join conversation_participants b on b.conversation_id = c.id and b.profile_id = $2
        limit 1`,
      [user.id, body.data.peerProfileId]
    );
    if (existing.rows[0]) return ok(res, { id: existing.rows[0].id, existing: true });

    const convId = randomUUID();
    await db.tx(async (tx) => {
      await tx.query(
        `insert into conversations (id, kind, subject, created_by) values ($1,$2,$3,$4)`,
        [convId, user.role === 'teacher' || user.role === 'student' ? 'teacher_student' : user.role === 'guardian' ? 'teacher_guardian' : 'admin_teacher', body.data.subject ?? null, user.id]
      );
      await tx.query(`insert into conversation_participants (conversation_id, profile_id) values ($1,$2)`, [convId, user.id]);
      await tx.query(`insert into conversation_participants (conversation_id, profile_id) values ($1,$2)`, [convId, body.data.peerProfileId]);
    });
    const created = convId;
    await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'conversation.created', entityType: 'conversation', entityId: created, ip: clientIp(req) });
    ok(res, { id: created }, 201);
  }));

  r.get('/conversations/:id', wrap(async (req, res) => {
    const user = requireAuth(req);
    const member = await db.query(`select 1 from conversation_participants where conversation_id = $1 and profile_id = $2`, [req.params.id, user.id]);
    if (!member.rows[0]) throw notFound('المحادثة غير موجودة');   // لا نكشف وجودها أصلًا
    const conv = await db.query(`select id, kind, subject, created_at from conversations where id = $1`, [req.params.id]);
    const msgs = await db.query(
      `select m.id, m.body, m.sent_at, m.read_at, m.sender_id, p.full_name as sender_name
         from messages m join profiles p on p.id = m.sender_id
        where m.conversation_id = $1 order by m.sent_at asc limit 200`,
      [req.params.id]
    );
    await db.query(`update messages set read_at = now() where conversation_id = $1 and sender_id <> $2 and read_at is null`, [req.params.id, user.id]);
    ok(res, { conversation: conv.rows[0], messages: msgs.rows, me: user.id });
  }));

  r.post('/conversations/:id/messages', wrap(async (req, res) => {
    const user = requireAuth(req);
    const body = z.object({ body: z.string().trim().min(1).max(4000) }).safeParse(req.body);
    if (!body.success) throw badRequest('اكتب رسالة أولًا');
    const member = await db.query(`select 1 from conversation_participants where conversation_id = $1 and profile_id = $2`, [req.params.id, user.id]);
    if (!member.rows[0]) throw notFound('المحادثة غير موجودة');
    const ins = await db.query(
      `insert into messages (conversation_id, sender_id, body) values ($1,$2,$3) returning id, sent_at`,
      [req.params.id, user.id, body.data.body]
    );
    await db.query(`update conversations set last_message_at = now() where id = $1`, [req.params.id]);
    const peers = await db.query(`select profile_id from conversation_participants where conversation_id = $1 and profile_id <> $2`, [req.params.id, user.id]);
    await notify(db, peers.rows.map((x: any) => x.profile_id), {
      type: 'message', title: `رسالة من ${user.fullName}`, body: body.data.body.slice(0, 120), link: '/messages'
    });
    await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'message.sent', entityType: 'conversation', entityId: req.params.id, ip: clientIp(req) });
    ok(res, ins.rows[0], 201);
  }));

  return r;
}
