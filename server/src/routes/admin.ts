import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db.js';
import { badRequest, notFound, ok, wrap } from '../http.js';
import { requireRole, type SessionUser } from '../auth.js';
import { hashSecret, randomCode, randomPin } from '../password.js';
import { logAudit } from '../audit.js';
import { getSettings, setSetting, DEFAULT_SETTINGS } from '../settings.js';
import { notify, notifyGuardiansOf, notifyStudentsOf } from '../notify.js';

const num = (v: any) => (v == null ? 0 : Number(v));

async function uniqueStudentCode(db: Db): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const code = randomCode('QMB');
    const exists = await db.query('select 1 from student_codes where code = $1 union all select 1 from students where student_code = $1', [code]);
    if (!exists.rows.length) return code;
  }
  throw new Error('تعذّر توليد كود فريد');
}

export function adminRoutes(db: Db): Router {
  const r = Router();
  r.use((req, _res, next) => { requireRole(req, 'admin'); next(); });

  // ---------------- لوحة التحكم ----------------
  r.get('/dashboard', wrap(async (_req, res) => {
    const settings = await getSettings(db);
    const [counts, attendanceSummary, attendanceByClass, gradeStatus, pendingReviews, performance, latestAssignments, latestAnnouncements, absenceAlerts, recentAudit] =
      await Promise.all([
        db.query(`select
            (select count(*)::int from students where status='active') as students,
            (select count(*)::int from teachers where status='active') as teachers,
            (select count(*)::int from classes where is_active) as classes,
            (select count(*)::int from subjects where is_active) as subjects,
            (select count(*)::int from guardians) as guardians,
            (select count(*)::int from profiles where is_active) as active_accounts`),
        db.query(`select status, count(*)::int as n from attendance where attendance_date >= current_date - interval '30 days' group by status`),
        db.query(`select c.name as class_name, count(*)::int as total,
                         sum(case when a.status in ('present','late') then 1 else 0 end)::int as attended,
                         round((100.0 * sum(case when a.status in ('present','late') then 1 else 0 end) / greatest(count(*),1))::numeric, 1)::float8 as rate
                    from attendance a join classes c on c.id = a.class_id
                   where a.attendance_date >= current_date - interval '30 days'
                   group by c.name order by c.name`),
        db.query(`select status, count(*)::int as n from grades group by status`),
        db.query(`select e.id as exam_id, e.title, s.name as subject_name, c.name as class_name,
                         tp.full_name as teacher_name, count(g.id)::int as graded,
                         max(g.submitted_at) as submitted_at, e.max_score::float8 as max_score,
                         round(avg(g.score)::numeric,1)::float8 as avg_score
                    from grades g
                    join exams e on e.id = g.exam_id
                    join subjects s on s.id = e.subject_id
                    join classes c on c.id = e.class_id
                    left join teachers t on t.id = e.teacher_id
                    left join profiles tp on tp.id = t.profile_id
                   where g.status = 'submitted'
                   group by e.id, e.title, s.name, c.name, tp.full_name, e.max_score
                   order by max(g.submitted_at) desc nulls last`),
        db.query(`select c.name as class_name,
                         round(avg(100.0 * g.score / e.max_score)::numeric, 1)::float8 as avg_pct,
                         count(*)::int as graded
                    from grades g join exams e on e.id = g.exam_id join classes c on c.id = e.class_id
                   where g.status in ('approved','published')
                   group by c.name order by c.name`),
        db.query(`select a.id, a.title, a.due_at, c.name as class_name, s.name as subject_name
                    from assignments a join classes c on c.id = a.class_id join subjects s on s.id = a.subject_id
                   where a.status = 'published' order by a.published_at desc limit 5`),
        db.query(`select id, title, publish_at, audience from announcements order by publish_at desc limit 5`),
        db.query(`select p.full_name, s.student_code, c.name as class_name, count(*)::int as absences
                    from attendance a
                    join students s on s.id = a.student_id
                    join profiles p on p.id = s.profile_id
                    left join enrollments e on e.student_id = s.id and e.status='active'
                    left join classes c on c.id = e.class_id
                   where a.status = 'absent'
                   group by p.full_name, s.student_code, c.name
                  having count(*) >= $1
                   order by absences desc limit 10`, [settings.absence_threshold]),
        db.query(`select al.id, al.action, al.entity_type, al.entity_id, al.created_at, al.actor_role, p.full_name as actor_name
                    from audit_logs al left join profiles p on p.id = al.actor_id
                   order by al.created_at desc limit 8`)
      ]);

    const att: Record<string, number> = { present: 0, absent: 0, late: 0, excused: 0 };
    for (const row of attendanceSummary.rows) att[row.status] = row.n;
    const totalAtt = Object.values(att).reduce((a, b) => a + b, 0);
    const gs: Record<string, number> = { draft: 0, submitted: 0, approved: 0, returned: 0, published: 0 };
    for (const row of gradeStatus.rows) gs[row.status] = row.n;

    ok(res, {
      schoolName: settings.school_name,
      counts: counts.rows[0],
      attendance: {
        ...att,
        total: totalAtt,
        rate: totalAtt ? Math.round((1000 * (att.present + att.late)) / totalAtt) / 10 : 0,
        byClass: attendanceByClass.rows
      },
      grades: gs,
      pendingReviews: pendingReviews.rows,
      performance: performance.rows,
      latestAssignments: latestAssignments.rows,
      latestAnnouncements: latestAnnouncements.rows,
      absenceAlerts: absenceAlerts.rows,
      recentAudit: recentAudit.rows,
      settings: { absence_threshold: settings.absence_threshold, pass_mark: settings.pass_mark }
    });
  }));

  // ---------------- الطلاب ----------------
  r.get('/students', wrap(async (req, res) => {
    const q = String((req.query.q as string) ?? '').trim();
    const classId = (req.query.classId as string) || null;
    const status = (req.query.status as string) || '';
    const sortKey = String((req.query.sort as string) ?? 'name');
    const sortCol: Record<string, string> = {
      name: 'p.full_name asc', code: 's.student_code asc', class: 'c.name asc', absences: 'absences desc', status: 's.status asc'
    };
    const order = sortCol[sortKey] ?? sortCol.name;
    const rows = await db.query(
      `select s.id, p.full_name, s.student_code, s.status, p.is_active, p.id as profile_id,
              c.id as class_id, c.name as class_name, c.grade_level,
              sc.last_used_at,
              (select count(*)::int from attendance a where a.student_id = s.id and a.status = 'absent') as absences
         from students s
         join profiles p on p.id = s.profile_id
         left join enrollments e on e.student_id = s.id and e.status = 'active'
         left join classes c on c.id = e.class_id
         left join student_codes sc on sc.student_id = s.id and sc.is_active
        where ($1 = '' or p.full_name ilike '%' || $1 || '%' or s.student_code ilike '%' || $1 || '%')
          and ($2::uuid is null or c.id = $2::uuid)
          and ($3 = '' or s.status = $3)
        order by ${order}
        limit 300`,
      [q, classId, status]
    );
    const classes = await db.query(`select id, name, grade_level from classes where is_active order by name`);
    ok(res, { students: rows.rows, classes: classes.rows });
  }));

  r.post('/students', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      fullName: z.string().trim().min(3).max(120),
      classId: z.string().uuid(),
      birthDate: z.string().optional().nullable(),
      guardianPhone: z.string().trim().max(30).optional().nullable()
    }).safeParse(req.body);
    if (!body.success) throw badRequest('بيانات الطالب غير مكتملة: الاسم (3 أحرف على الأقل) والفصل مطلوبان');
    const { fullName, classId, birthDate, guardianPhone } = body.data;

    const cls = await db.query('select id, academic_year_id from classes where id = $1', [classId]);
    if (!cls.rows[0]) throw badRequest('الفصل غير موجود');
    const code = await uniqueStudentCode(db);
    const pin = randomPin();

    const created = await db.tx(async (tx) => {
      const p = await tx.query(
        `insert into profiles (role, full_name, must_change_password) values ('student', $1, false) returning id`,
        [fullName]
      );
      const profileId = p.rows[0].id;
      const s = await tx.query(
        `insert into students (profile_id, student_code, birth_date, guardian_phone) values ($1,$2,$3,$4) returning id`,
        [profileId, code, birthDate || null, guardianPhone || null]
      );
      const studentId = s.rows[0].id;
      await tx.query(`insert into student_codes (student_id, code, pin_hash, issued_by) values ($1,$2,$3,$4)`, [
        studentId, code, hashSecret(pin), user.id
      ]);
      await tx.query(
        `insert into enrollments (student_id, class_id, academic_year_id) values ($1,$2,$3)`,
        [studentId, classId, cls.rows[0].academic_year_id]
      );
      return { studentId, profileId };
    });

    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'student.created', entityType: 'student',
      entityId: created.studentId, ip: (req as any).ip, details: { fullName, classId }
    });
    ok(res, { studentId: created.studentId, credentials: { code, pin }, note: 'الرقم السري يظهر مرة واحدة فقط. سلّمه للطالب أو ولي أمره.' }, 201);
  }));

  r.post('/students/:id/reissue-code', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const studentId = req.params.id;
    const s = await db.query('select id from students where id = $1', [studentId]);
    if (!s.rows[0]) throw notFound('الطالب غير موجود');
    const code = await uniqueStudentCode(db);
    const pin = randomPin();
    await db.tx(async (tx) => {
      await tx.query(`update student_codes set is_active = false, revoked_at = now() where student_id = $1 and is_active`, [studentId]);
      await tx.query(`insert into student_codes (student_id, code, pin_hash, issued_by) values ($1,$2,$3,$4)`, [
        studentId, code, hashSecret(pin), user.id
      ]);
      await tx.query(`update students set student_code = $2 where id = $1`, [studentId, code]);
    });
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'student.code_reissued', entityType: 'student',
      entityId: studentId, ip: (req as any).ip
    });
    ok(res, { credentials: { code, pin }, note: 'الكود القديم أُلغي ولا يعمل بعد الآن.' });
  }));

  r.patch('/users/:id/status', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({ isActive: z.boolean() }).safeParse(req.body);
    if (!body.success) throw badRequest('قيمة الحالة غير صحيحة');
    if (req.params.id === user.id) throw badRequest('لا يمكنك تعطيل حسابك أنت');
    const target = await db.query('select id, role, full_name from profiles where id = $1', [req.params.id]);
    if (!target.rows[0]) throw notFound('المستخدم غير موجود');
    await db.query(
      `update profiles set is_active = $2, disabled_at = case when $2 then null else now() end where id = $1`,
      [req.params.id, body.data.isActive]
    );
    if (!body.data.isActive) {
      await db.query('update sessions set revoked_at = now() where profile_id = $1 and revoked_at is null', [req.params.id]);
    }
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin',
      action: body.data.isActive ? 'user.enabled' : 'user.disabled',
      entityType: 'profile', entityId: req.params.id, ip: (req as any).ip,
      details: { fullName: target.rows[0].full_name, role: target.rows[0].role }
    });
    ok(res, { isActive: body.data.isActive });
  }));

  // ---------------- الكادر ----------------
  r.get('/staff', wrap(async (_req, res) => {
    const rows = await db.query(
      `select t.id, t.employee_no, t.phone, t.status, p.id as profile_id, p.full_name, p.username, p.is_active,
              (select max(s.created_at) from sessions s where s.profile_id = p.id) as last_login_at
         from teachers t join profiles p on p.id = t.profile_id
        order by p.full_name`
    );
    const assignments = await db.query(
      `select ta.teacher_id, c.name as class_name, s.name as subject_name
         from teacher_assignments ta join classes c on c.id = ta.class_id join subjects s on s.id = ta.subject_id
        order by c.name`
    );
    const guardians = await db.query(
      `select g.id, g.phone, g.relation, g.status, p.full_name, p.username, p.is_active,
              (select count(*)::int from guardian_students gs where gs.guardian_id = g.id) as children
         from guardians g join profiles p on p.id = g.profile_id order by p.full_name`
    );
    ok(res, { teachers: rows.rows, assignments: assignments.rows, guardians: guardians.rows });
  }));

  r.post('/teachers', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      fullName: z.string().trim().min(3).max(120),
      username: z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9._-]+$/, 'اسم المستخدم بحروف إنجليزية وأرقام فقط'),
      password: z.string().min(8).max(200),
      phone: z.string().trim().max(30).optional().nullable()
    }).safeParse(req.body);
    if (!body.success) throw badRequest(body.error.issues[0]?.message ?? 'بيانات المدرس غير مكتملة');
    const dup = await db.query('select 1 from profiles where lower(username) = lower($1)', [body.data.username]);
    if (dup.rows.length) throw badRequest('اسم المستخدم مستخدم بالفعل', 'duplicate_username');
    const count = await db.query('select count(*)::int as n from teachers');
    const employeeNo = `T-${String(num(count.rows[0].n) + 1).padStart(3, '0')}`;
    const created = await db.tx(async (tx) => {
      const p = await tx.query(
        `insert into profiles (role, full_name, username, password_hash, must_change_password) values ('teacher',$1,$2,$3,true) returning id`,
        [body.data.fullName, body.data.username, hashSecret(body.data.password)]
      );
      const t = await tx.query(`insert into teachers (profile_id, employee_no, phone) values ($1,$2,$3) returning id`, [
        p.rows[0].id, employeeNo, body.data.phone || null
      ]);
      return { profileId: p.rows[0].id, teacherId: t.rows[0].id };
    });
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'teacher.created', entityType: 'teacher',
      entityId: created.teacherId, ip: (req as any).ip, details: { fullName: body.data.fullName }
    });
    ok(res, created, 201);
  }));

  r.post('/guardians', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      fullName: z.string().trim().min(3).max(120),
      username: z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9._-]+$/),
      password: z.string().min(8).max(200),
      phone: z.string().trim().min(6).max(30),
      relation: z.enum(['father', 'mother', 'guardian', 'other']).default('guardian'),
      studentIds: z.array(z.string().uuid()).min(1)
    }).safeParse(req.body);
    if (!body.success) throw badRequest(body.error.issues[0]?.message ?? 'بيانات ولي الأمر غير مكتملة');
    const dup = await db.query('select 1 from profiles where lower(username) = lower($1)', [body.data.username]);
    if (dup.rows.length) throw badRequest('اسم المستخدم مستخدم بالفعل', 'duplicate_username');
    const created = await db.tx(async (tx) => {
      const p = await tx.query(
        `insert into profiles (role, full_name, username, password_hash, must_change_password) values ('guardian',$1,$2,$3,true) returning id`,
        [body.data.fullName, body.data.username, hashSecret(body.data.password)]
      );
      const g = await tx.query(`insert into guardians (profile_id, phone, relation) values ($1,$2,$3) returning id`, [
        p.rows[0].id, body.data.phone, body.data.relation
      ]);
      for (const sid of body.data.studentIds) {
        await tx.query(
          `insert into guardian_students (guardian_id, student_id, relation, verified_by) values ($1,$2,$3,$4)
           on conflict (guardian_id, student_id) do nothing`,
          [g.rows[0].id, sid, body.data.relation, user.id]
        );
      }
      return { profileId: p.rows[0].id, guardianId: g.rows[0].id };
    });
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'guardian.created', entityType: 'guardian',
      entityId: created.guardianId, ip: (req as any).ip, details: { fullName: body.data.fullName, children: body.data.studentIds.length }
    });
    ok(res, created, 201);
  }));

  // ---------------- الفصول والمواد ----------------
  r.get('/classes', wrap(async (_req, res) => {
    const rows = await db.query(
      `select c.id, c.name, c.grade_level, c.is_active, ay.name as academic_year,
              p.full_name as homeroom_teacher,
              (select count(*)::int from enrollments e where e.class_id = c.id and e.status='active') as students,
              (select count(*)::int from teacher_assignments ta where ta.class_id = c.id) as assignments
         from classes c
         join academic_years ay on ay.id = c.academic_year_id
         left join teachers t on t.id = c.homeroom_teacher_id
         left join profiles p on p.id = t.profile_id
        order by c.name`
    );
    const subjects = await db.query(
      `select s.id, s.name, s.code, s.grade_level, s.max_score_default::float8 as max_score_default, s.is_active,
              (select count(*)::int from teacher_assignments ta where ta.subject_id = s.id) as teachers
         from subjects s order by s.grade_level nulls last, s.name`
    );
    ok(res, { classes: rows.rows, subjects: subjects.rows });
  }));

  r.post('/classes', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      name: z.string().trim().min(1).max(40),
      gradeLevel: z.coerce.number().int().min(1).max(3),
      homeroomTeacherId: z.string().uuid().optional().nullable()
    }).safeParse(req.body);
    if (!body.success) throw badRequest('اسم الفصل والصف مطلوبان');
    const year = await db.query('select id from academic_years where is_current limit 1');
    if (!year.rows[0]) throw badRequest('لا يوجد عام دراسي حالي. أضف عامًا دراسيًا أولًا.');
    const created = await db.query(
      `insert into classes (name, grade_level, academic_year_id, homeroom_teacher_id) values ($1,$2,$3,$4) returning id`,
      [body.data.name, body.data.gradeLevel, year.rows[0].id, body.data.homeroomTeacherId || null]
    );
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'class.created', entityType: 'class', entityId: created.rows[0].id, details: body.data });
    ok(res, created.rows[0], 201);
  }));

  r.post('/subjects', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      name: z.string().trim().min(2).max(80),
      code: z.string().trim().min(2).max(20).regex(/^[A-Z0-9-]+$/i),
      gradeLevel: z.coerce.number().int().min(1).max(3).optional().nullable(),
      maxScoreDefault: z.coerce.number().positive().max(1000).optional()
    }).safeParse(req.body);
    if (!body.success) throw badRequest('اسم المادة والرمز مطلوبان');
    const created = await db.query(
      `insert into subjects (name, code, grade_level, max_score_default) values ($1,$2,$3,$4) returning id`,
      [body.data.name, body.data.code.toUpperCase(), body.data.gradeLevel ?? null, body.data.maxScoreDefault ?? 100]
    );
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'subject.created', entityType: 'subject', entityId: created.rows[0].id, details: body.data });
    ok(res, created.rows[0], 201);
  }));

  // ---------------- مراجعة الدرجات ----------------
  r.get('/grades/review', wrap(async (_req, res) => {
    const rows = await db.query(
      `select e.id as exam_id, e.title, e.max_score::float8 as max_score, e.exam_date,
              s.name as subject_name, c.name as class_name, tp.full_name as teacher_name,
              count(g.id)::int as graded,
              count(*) filter (where g.score is null)::int as missing,
              round(avg(g.score)::numeric,1)::float8 as avg_score,
              max(g.submitted_at) as submitted_at
         from grades g
         join exams e on e.id = g.exam_id
         join subjects s on s.id = e.subject_id
         join classes c on c.id = e.class_id
         left join teachers t on t.id = e.teacher_id
         left join profiles tp on tp.id = t.profile_id
        where g.status = 'submitted'
        group by e.id, e.title, e.max_score, e.exam_date, s.name, c.name, tp.full_name
        order by max(g.submitted_at) desc nulls last`
    );
    const approved = await db.query(
      `select e.id as exam_id, e.title, c.name as class_name, s.name as subject_name, count(g.id)::int as approved
         from grades g join exams e on e.id=g.exam_id join classes c on c.id=e.class_id join subjects s on s.id=e.subject_id
        where g.status = 'approved' group by e.id, e.title, c.name, s.name order by e.title`
    );
    ok(res, { pending: rows.rows, readyToPublish: approved.rows });
  }));

  r.get('/exams/:examId/grades', wrap(async (req, res) => {
    const exam = await db.query(
      `select e.id, e.title, e.max_score::float8 as max_score, s.name as subject_name, c.name as class_name
         from exams e join subjects s on s.id=e.subject_id join classes c on c.id=e.class_id where e.id = $1`,
      [req.params.examId]
    );
    if (!exam.rows[0]) throw notFound('الامتحان غير موجود');
    const rows = await db.query(
      `select g.id, g.score::float8 as score, g.status, g.review_note, g.submitted_at,
              p.full_name, s.student_code
         from grades g join students s on s.id = g.student_id join profiles p on p.id = s.profile_id
        where g.exam_id = $1 order by p.full_name`,
      [req.params.examId]
    );
    ok(res, { exam: exam.rows[0], grades: rows.rows });
  }));

  r.post('/grades/:gradeId/approve', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const upd = await db.query(
      `update grades set status = 'approved', reviewed_by = $2, reviewed_at = now(), review_note = null
        where id = $1 and status = 'submitted' returning id, student_id, exam_id`,
      [req.params.gradeId, user.id]
    );
    if (!upd.rows[0]) throw badRequest('لا يمكن اعتماد هذه الدرجة في حالتها الحالية');
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'grade.approved', entityType: 'grade', entityId: req.params.gradeId, ip: (req as any).ip });
    ok(res, { approved: true });
  }));

  r.post('/grades/:gradeId/return', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({ note: z.string().trim().min(3).max(500) }).safeParse(req.body);
    if (!body.success) throw badRequest('سبب الإعادة مطلوب (3 أحرف على الأقل)');
    const upd = await db.query(
      `update grades set status = 'returned', reviewed_by = $2, reviewed_at = now(), review_note = $3
        where id = $1 and status = 'submitted' returning id, student_id, exam_id`,
      [req.params.gradeId, user.id, body.data.note]
    );
    if (!upd.rows[0]) throw badRequest('لا يمكن إعادة هذه الدرجة في حالتها الحالية');
    const exam = await db.query(
      `select e.title, t.profile_id as teacher_profile from exams e left join teachers t on t.id = e.teacher_id where e.id = $1`,
      [upd.rows[0].exam_id]
    );
    if (exam.rows[0]?.teacher_profile) {
      await notify(db, [exam.rows[0].teacher_profile], {
        type: 'grade_returned', title: `أُعيدت درجات ${exam.rows[0].title} للتعديل`, body: body.data.note, link: '/teacher'
      });
    }
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'grade.returned', entityType: 'grade', entityId: req.params.gradeId, details: { note: body.data.note }, ip: (req as any).ip });
    ok(res, { returned: true });
  }));

  r.post('/exams/:examId/publish', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const exam = await db.query(`select id, title, class_id from exams where id = $1`, [req.params.examId]);
    if (!exam.rows[0]) throw notFound('الامتحان غير موجود');
    const upd = await db.query(
      `update grades set status = 'published', published_at = now()
        where exam_id = $1 and status = 'approved' returning student_id`,
      [req.params.examId]
    );
    if (!upd.rows.length) throw badRequest('لا توجد درجات معتمدة قابلة للنشر لهذا الامتحان');
    const studentIds = upd.rows.map((x: any) => x.student_id);
    await notifyStudentsOf(db, studentIds, {
      type: 'grades_published', title: `نُشرت نتيجة ${exam.rows[0].title}`, body: 'يمكنك الآن الاطلاع على درجتك في صفحة الدرجات.', link: '/student'
    });
    await notifyGuardiansOf(db, studentIds, {
      type: 'grades_published', title: `نُشرت نتيجة ${exam.rows[0].title}`, body: 'يمكنك الاطلاع على نتيجة ابنك من صفحة الأبناء.', link: '/guardian'
    });
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'grade.published', entityType: 'exam',
      entityId: req.params.examId, ip: (req as any).ip, details: { count: upd.rows.length, title: exam.rows[0].title }
    });
    ok(res, { published: upd.rows.length });
  }));

  // ---------------- سجل العمليات ----------------
  r.get('/audit', wrap(async (req, res) => {
    const action = String((req.query.action as string) ?? '').trim();
    const limit = Math.min(Number(req.query.limit ?? 100) || 100, 200);
    const rows = await db.query(
      `select al.id, al.action, al.entity_type, al.entity_id, al.details, al.created_at, al.actor_role, al.ip,
              p.full_name as actor_name
         from audit_logs al left join profiles p on p.id = al.actor_id
        where ($1 = '' or al.action ilike $1 || '%')
        order by al.created_at desc limit $2`,
      [action, limit]
    );
    const actions = await db.query(`select action, count(*)::int as n from audit_logs group by action order by n desc`);
    ok(res, { logs: rows.rows, actions: actions.rows });
  }));

  // ---------------- الإعدادات ----------------
  r.get('/settings', wrap(async (_req, res) => {
    const settings = await getSettings(db);
    ok(res, { settings, defaults: DEFAULT_SETTINGS });
  }));

  r.patch('/settings', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const schema = z.object({
      school_name: z.string().trim().min(3).max(120).optional(),
      absence_threshold: z.coerce.number().int().min(1).max(60).optional(),
      pass_mark: z.coerce.number().min(0).max(100).optional(),
      max_upload_mb: z.coerce.number().min(1).max(50).optional(),
      message_policy: z.string().trim().max(500).optional(),
      retention_days: z.coerce.number().int().min(30).max(3650).optional()
    }).safeParse(req.body);
    if (!schema.success) throw badRequest('قيمة إعداد غير صحيحة');
    const entries = Object.entries(schema.data).filter(([, v]) => v !== undefined);
    if (!entries.length) throw badRequest('لا يوجد تغيير');
    for (const [key, value] of entries) await setSetting(db, key, value, user.id);
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'settings.updated', entityType: 'settings', details: Object.fromEntries(entries), ip: (req as any).ip });
    ok(res, { settings: await getSettings(db) });
  }));

  r.get('/absence-alerts', wrap(async (_req, res) => {
    const settings = await getSettings(db);
    const rows = await db.query(
      `select p.full_name, s.student_code, c.name as class_name, count(*)::int as absences,
              (select count(*)::int from attendance a2 where a2.student_id = s.id and a2.status='absent') as total_absences
         from attendance a
         join students s on s.id = a.student_id
         join profiles p on p.id = s.profile_id
         left join enrollments e on e.student_id = s.id and e.status='active'
         left join classes c on c.id = e.class_id
        where a.status = 'absent'
        group by p.full_name, s.student_code, c.name, s.id
       having count(*) >= $1
        order by absences desc`,
      [settings.absence_threshold]
    );
    ok(res, { threshold: settings.absence_threshold, alerts: rows.rows });
  }));

  return r;
}
