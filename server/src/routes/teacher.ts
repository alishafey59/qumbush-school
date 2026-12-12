import express, { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db.js';
import { badRequest, forbidden, isUuid, notFound, ok, wrap } from '../http.js';
import { requireRole, type SessionUser } from '../auth.js';
import { logAudit } from '../audit.js';
import { teacherAssignments, teacherCanAccessClass, teacherCanAccessClassSubject } from '../permissions.js';
import { notifyGuardiansOf, notifyStudentsOf } from '../notify.js';
import { nowInCairo, todayInCairo } from '../time.js';
import { dailyRoster, saveDaily } from '../daily.js';
import { parseWorkbook, applyImport, buildTemplate, type ImportPreview } from '../grade-import.js';
import { clientIp } from '../client-ip.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function assertExamAccess(db: Db, user: SessionUser, examId: string) {
  const q = await db.query(
    `select e.*, s.name as subject_name, c.name as class_name,
            t.id as term_id, t.academic_year_id
       from exams e
       join subjects s on s.id=e.subject_id
       join classes c on c.id=e.class_id
       join terms t on t.id=e.term_id
      where e.id = $1`,
    [examId]
  );
  const exam = q.rows[0];
  if (!exam) throw notFound('الامتحان غير موجود');
  const allowed =
    exam.teacher_id === user.teacherId ||
    (await teacherCanAccessClassSubject(db, user.teacherId!, exam.class_id, exam.subject_id));
  if (!allowed) throw forbidden('هذا الامتحان ليس ضمن موادك وفصولك');
  return exam;
}

export function teacherRoutes(db: Db): Router {
  const r = Router();

  // أي معرّف في المسار لازم يكون UUID صالح، وإلا 404 بدل 500 من قاعدة البيانات
  for (const p of ['id', 'gradeId', 'examId', 'studentId', 'conversationId']) {
    r.param(p, (req, _res, next, val) => {
      if (!isUuid(val)) return next(notFound('العنصر غير موجود'));
      next();
    });
  }
  r.use((req, _res, next) => { requireRole(req, 'teacher'); next(); });

  r.get('/dashboard', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const assignments = await teacherAssignments(db, user.teacherId!);
    const [classes, counts, exams, announcements, timetable] = await Promise.all([
      db.query(
        `select distinct c.id, c.name, c.grade_level,
                (select count(*)::int from enrollments e where e.class_id=c.id and e.status='active') as students
           from teacher_assignments ta join classes c on c.id=ta.class_id
          where ta.teacher_id=$1 order by c.name`,
        [user.teacherId]
      ),
      db.query(
        `select
           (select count(distinct e.student_id)::int from enrollments e join teacher_assignments ta on ta.class_id=e.class_id
             where ta.teacher_id=$1 and e.status='active') as my_students,
           (select count(*)::int from grades g join exams ex on ex.id=g.exam_id
             where ex.teacher_id=$1 and g.status='draft') as drafts,
           (select count(*)::int from grades g join exams ex on ex.id=g.exam_id
             where ex.teacher_id=$1 and g.status='submitted') as awaiting_review,
           (select count(*)::int from grades g join exams ex on ex.id=g.exam_id
             where ex.teacher_id=$1 and g.status='returned') as returned`,
        [user.teacherId]
      ),
      db.query(
        `select e.id, e.title, e.max_score::float8 as max_score, e.exam_date, e.status,
                s.name as subject_name, c.name as class_name,
                count(g.id)::int as graded,
                count(g.id) filter (where g.status='submitted')::int as submitted,
                count(g.id) filter (where g.status='approved')::int as approved,
                count(g.id) filter (where g.status='published')::int as published,
                count(g.id) filter (where g.status='returned')::int as returned
           from exams e join subjects s on s.id=e.subject_id join classes c on c.id=e.class_id
           left join grades g on g.exam_id=e.id
          where e.teacher_id=$1 group by e.id, e.title, e.max_score, e.exam_date, e.status, s.name, c.name
          order by e.created_at desc`,
        [user.teacherId]
      ),
      db.query(
        `select a.id, a.title, a.body, a.publish_at, a.is_pinned
           from announcements a
          where a.publish_at <= now() and (a.expires_at is null or a.expires_at > now())
            and (a.audience='school' or a.target_role='teacher'
                 or (a.audience='class' and a.class_id in (select class_id from teacher_assignments where teacher_id=$1))
                 or (a.audience='subject' and a.subject_id in (select subject_id from teacher_assignments where teacher_id=$1)))
          order by a.is_pinned desc, a.publish_at desc limit 10`,
        [user.teacherId]
      ),
      db.query(
        `select ts.day_of_week, ts.period_no, ts.starts_at, ts.ends_at, s.name as subject_name, c.name as class_name
           from timetable_slots ts join subjects s on s.id=ts.subject_id join classes c on c.id=ts.class_id
          where ts.teacher_id=$1 order by ts.day_of_week, ts.period_no`,
        [user.teacherId]
      )
    ]);
    // حصص النهاردة: أهم حاجة في يوم المدرس — بضغطة واحدة على الحضور
    // حصص النهاردة = حصصه من الجدول + التغطيات اللي اتعيّن عليها النهاردة (وعليها علامة)
    const today = await db.query(
      `select ts.period_no, to_char(ts.starts_at,'HH24:MI') as starts_at, to_char(ts.ends_at,'HH24:MI') as ends_at,
              c.id as class_id, c.name as class_name, s.id as subject_id, s.name as subject_name,
              class_active_students(c.id) as students,
              exists(select 1 from attendance a
                      where a.class_id = c.id and a.subject_id = s.id
                        and a.attendance_date = (now() at time zone 'Africa/Cairo')::date) as taken,
              false as is_coverage, null::text as absent_teacher_name, null::uuid as coverage_id
         from timetable_slots ts
         join classes c on c.id = ts.class_id
         join subjects s on s.id = ts.subject_id
        where ts.teacher_id = $1
          and ts.day_of_week = extract(dow from (now() at time zone 'Africa/Cairo')::date)
        union all
       select lc.period_no,
              coalesce(to_char(lc.starts_at,'HH24:MI'), ''), coalesce(to_char(lc.ends_at,'HH24:MI'), ''),
              c.id, c.name, s.id, s.name,
              class_active_students(c.id),
              exists(select 1 from attendance a
                      where a.class_id = c.id and a.subject_id = s.id
                        and a.attendance_date = (now() at time zone 'Africa/Cairo')::date),
              true, ap.full_name, lc.id
         from lesson_coverages lc
         join classes c on c.id = lc.class_id
         join subjects s on s.id = lc.subject_id
         join teachers at on at.id = lc.absent_teacher_id
         join profiles ap on ap.id = at.profile_id
        where lc.substitute_teacher_id = $1 and lc.status = 'assigned'
          and lc.lesson_date = (now() at time zone 'Africa/Cairo')::date
        order by 1`,
      [user.teacherId]
    );
    ok(res, {
      assignments,
      classes: classes.rows,
      counts: counts.rows[0],
      exams: exams.rows,
      announcements: announcements.rows,
      timetable: timetable.rows,
      today: today.rows,
      todayDate: todayInCairo(),
      nowCairo: new Date().toLocaleTimeString('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit' })
    });
  }));

  r.get('/classes/:classId/students', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    if (!(await teacherCanAccessClass(db, user.teacherId!, req.params.classId))) {
      throw forbidden('هذا الفصل ليس من فصولك');
    }
    const rows = await db.query(
      `select s.id, p.full_name, s.student_code, s.guardian_phone,
              (select count(*)::int from attendance a where a.student_id=s.id and a.status='absent') as absences
         from enrollments e join students s on s.id=e.student_id join profiles p on p.id=s.profile_id
        where e.class_id=$1 and e.status='active' and s.status='active'
        order by p.full_name`,
      [req.params.classId]
    );
    ok(res, { students: rows.rows });
  }));

  r.get('/exams/:examId/grades', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const exam = await assertExamAccess(db, user, req.params.examId);
    const rows = await db.query(
      `select s.id as student_id, p.full_name, s.student_code,
              g.id as grade_id, g.score::float8 as score, g.status, g.review_note
         from enrollments e
         join students s on s.id=e.student_id
         join profiles p on p.id=s.profile_id
         left join grades g on g.student_id=s.id and g.exam_id=$2
        where e.class_id=$1 and e.status='active' and s.status='active'
        order by p.full_name`,
      [exam.class_id, exam.id]
    );
    ok(res, { exam: { ...exam, max_score: Number(exam.max_score) }, students: rows.rows });
  }));

  r.put('/exams/:examId/grades', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const exam = await assertExamAccess(db, user, req.params.examId);
    const body = z.object({
      action: z.enum(['draft', 'submit']),
      grades: z.array(z.object({ studentId: z.string().uuid(), score: z.number().nullable() })).min(1)
    }).safeParse(req.body);
    if (!body.success) throw badRequest('بيانات الدرجات غير صحيحة');
    const max = Number(exam.max_score);
    for (const g of body.data.grades) {
      if (g.score != null && (g.score < 0 || g.score > max)) {
        throw badRequest(`الدرجة يجب أن تكون بين 0 و ${max}`);
      }
    }
    const enrolled = await db.query(
      `select student_id from enrollments where class_id=$1 and status='active'`,
      [exam.class_id]
    );
    const allowed = new Set(enrolled.rows.map((x: any) => x.student_id));
    for (const g of body.data.grades) {
      if (!allowed.has(g.studentId)) throw forbidden('أحد الطلاب ليس ضمن فصل هذا الامتحان');
    }
    await db.tx(async (tx) => {
      for (const g of body.data.grades) {
        const existing = await tx.query(`select id, status from grades where exam_id=$1 and student_id=$2`, [exam.id, g.studentId]);
        const row = existing.rows[0];
        if (row && (row.status === 'approved' || row.status === 'published')) {
          throw badRequest('لا يمكن تعديل درجة معتمدة أو منشورة. استخدم طلب تعديل رسمي.', 'grade_locked');
        }
        if (row) {
          await tx.query(
            `update grades set score=$2, status='draft', entered_by=$3, entered_at=now(), review_note=null where id=$1`,
            [row.id, g.score, user.id]
          );
        } else {
          await tx.query(
            `insert into grades (exam_id, student_id, score, status, entered_by, term_id, academic_year_id)
             values ($1,$2,$3,'draft',$4,$5,$6)`,
            [exam.id, g.studentId, g.score, user.id, exam.term_id, exam.academic_year_id]
          );
        }
      }
      if (body.data.action === 'submit') {
        await tx.query(
          `update grades set status='submitted', submitted_at=now()
            where exam_id=$1 and status in ('draft','returned') and score is not null`,
          [exam.id]
        );
      }
    });
    await logAudit(db, {
      actorId: user.id, actorRole: 'teacher',
      action: body.data.action === 'submit' ? 'grade.submitted' : 'grade.draft_saved',
      entityType: 'exam', entityId: exam.id, ip: clientIp(req),
      details: { count: body.data.grades.length }
    });
    if (body.data.action === 'submit') {
      const admins = await db.query(`select id from profiles where role='admin' and is_active`);
      for (const a of admins.rows) {
        await db.query(
          `insert into notifications (profile_id, type, title, body, link) values ($1,'grade_review',$2,$3,'/admin/grades')`,
          [a.id, `درجات بانتظار المراجعة: ${exam.title}`, `${exam.subject_name} - ${exam.class_name}`]
        );
      }
    }
    ok(res, { saved: body.data.grades.length, submitted: body.data.action === 'submit' });
  }));

  /** حصص اليوم من جدول المدرس + إسناداته، لتعبئة شاشة الحضور تلقائيًا. */
  r.get('/attendance/context', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const now = nowInCairo();
    const [slots, assignments] = await Promise.all([
      db.query(
        `select ts.id, ts.class_id, c.name as class_name, ts.subject_id, s.name as subject_name,
                ts.period_no, ts.starts_at::text as starts_at, ts.ends_at::text as ends_at
           from timetable_slots ts
           join classes c on c.id = ts.class_id
           join subjects s on s.id = ts.subject_id
          where ts.teacher_id = $1 and ts.day_of_week = $2
          order by ts.period_no`,
        [user.teacherId, now.dayOfWeek]
      ),
      teacherAssignments(db, user.teacherId!)
    ]);
    const current = slots.rows.find(
      (s: any) => now.time >= s.starts_at.slice(0, 5) && now.time < s.ends_at.slice(0, 5)
    ) ?? null;
    const next = slots.rows.find((s: any) => now.time < s.starts_at.slice(0, 5)) ?? null;
    ok(res, {
      date: now.date, time: now.time, dayOfWeek: now.dayOfWeek,
      slots: slots.rows, assignments,
      current: current, next: next
    });
  }));

  r.get('/attendance', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const classId = String(req.query.classId ?? '');
    const subjectId = String(req.query.subjectId ?? '');
    const date = String(req.query.date ?? todayInCairo());
    const sessionNo = Number(req.query.sessionNo ?? 1);
    if (!UUID.test(classId) || !UUID.test(subjectId)) throw badRequest('الفصل والمادة مطلوبان');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('التاريخ غير صحيح');
    if (!(await teacherCanAccessClassSubject(db, user.teacherId!, classId, subjectId))) throw forbidden('هذه المادة ليست من موادك في هذا الفصل');
    // أرقام المعاملات كانت مخطئة ($3/$4/$5 مع أربعة معاملات فقط) فكان الاستعلام يرد 500.
    const students = await db.query(
      `select s.id, p.full_name, s.student_code,
              a.status, a.session_no, a.recorded_at
         from enrollments e
         join students s on s.id = e.student_id
         join profiles p on p.id = s.profile_id
         left join attendance a on a.student_id = s.id and a.subject_id = $2
                               and a.attendance_date = $3 and a.session_no = $4
        where e.class_id = $1 and e.status = 'active' and s.status = 'active'
        order by p.full_name`,
      [classId, subjectId, date, sessionNo]
    );
    const contacts = await db.query(
      `select student_id, phone, guardian_name from student_guardian_contacts($1::uuid[])`,
      [students.rows.map((r: any) => r.id)]
    );
    const byStudent = new Map(contacts.rows.map((c: any) => [c.student_id, c]));
    ok(res, {
      date, sessionNo,
      students: students.rows.map((r: any) => ({
        ...r,
        phone: (byStudent.get(r.id) as any)?.phone ?? null,
        guardian_name: (byStudent.get(r.id) as any)?.guardian_name ?? null
      }))
    });
  }));

  // ---------- استيراد درجات الامتحان من إكسل ----------
  // قالب جاهز: الأعمدة الصح والطلاب معبّين، فالمدرس بيكمّل أرقام بس.
  r.get('/exams/:examId/grades/template', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const exam = await assertExamAccess(db, user, req.params.examId);
    const students = await db.query(
      `select s.student_code, p.full_name
         from enrollments e join students s on s.id = e.student_id and s.status = 'active'
         join profiles p on p.id = s.profile_id
        where e.class_id = $1 and e.status = 'active'
        order by ar_normalize(p.full_name), s.student_code`,
      [exam.class_id]
    );
    const buf = buildTemplate(students.rows as any);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="grades-${exam.id}.xlsx"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(buf);
  }));

  // المعاينة أولًا (dryRun)، وبعدها الكتابة كلها في معاملة واحدة.
  r.post('/exams/:examId/grades/import', express.json({ limit: '12mb' }), wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const exam = await assertExamAccess(db, user, req.params.examId);
    const body = z.object({
      fileBase64: z.string().min(1),
      dryRun: z.boolean().optional().default(true)
    }).safeParse(req.body ?? {});
    if (!body.success) throw badRequest('الملف مطلوب');

    const buf = Buffer.from(body.data.fileBase64, 'base64');
    if (!buf.length) throw badRequest('الملف فارغ');
    if (buf.length > 8 * 1024 * 1024) throw badRequest('حجم الملف أكبر من ٨ ميجابايت');

    const students = await db.query(
      `select s.id as student_id, s.student_code, p.full_name
         from enrollments e join students s on s.id = e.student_id and s.status = 'active'
         join profiles p on p.id = s.profile_id
        where e.class_id = $1 and e.status = 'active'`,
      [exam.class_id]
    );
    const { parsed, errors } = parseWorkbook(buf, students.rows as any, Number(exam.max_score));

    const existing = await db.query(`select student_id from grades where exam_id = $1`, [exam.id]);
    const have = new Set(existing.rows.map((r: any) => r.student_id));
    const willUpdate = parsed.filter((r) => !r.empty && have.has(r.studentId)).length;
    const willCreate = parsed.filter((r) => !r.empty && !have.has(r.studentId)).length;
    const preview: ImportPreview = {
      totalRows: parsed.length + errors.length,
      valid: parsed.length - parsed.filter((r) => r.empty).length,
      errors,
      create: willCreate,
      update: willUpdate,
      absent: parsed.filter((r) => r.absent).length,
      untouched: parsed.filter((r) => r.empty).length
    };

    if (errors.length) {
      // صفر كتابة لو فيه أي خطأ — والخطأ بالاسم ورقم الصف
      ok(res, { preview, written: false });
      return;
    }
    if (body.data.dryRun) {
      ok(res, { preview, written: false });
      return;
    }
    const result = await applyImport(db, exam.id, parsed, user.id);
    await logAudit(db, {
      actorId: user.id, actorRole: 'teacher', action: 'grades.imported', entityType: 'exam', entityId: exam.id,
      ip: clientIp(req), details: { ...result, rows: preview.totalRows }
    });
    ok(res, { preview, written: true, result });
  }));

  // طلب تصحيح درجة **منشورة**: المدرس ما بيعدّلهاش مباشرة، بيطلب والمدير يعتمد.
  // السبب إجباري (>= 5 أحرف) لأن ده اللي بيمنع «تصحيح» من غير ورق.
  r.post('/grades/:gradeId/change-request', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const body = z.object({
      proposedScore: z.coerce.number().min(0),
      reason: z.string().trim().min(5, 'اكتب سبب التصحيح (٥ أحرف على الأقل)').max(500)
    }).safeParse(req.body);
    if (!body.success) throw badRequest(body.error.issues[0]?.message ?? 'بيانات الطلب غير مكتملة');

    const g = await db.query(
      `select g.id, g.score::float8 as score, g.status, e.id as exam_id, e.max_score::float8 as max_score, e.teacher_id
         from grades g join exams e on e.id = g.exam_id where g.id = $1`, [req.params.gradeId]);
    const grade = g.rows[0];
    if (!grade) throw notFound('الدرجة غير موجودة');
    if (grade.teacher_id !== user.teacherId) throw forbidden('هذه الدرجة ليست لامتحان من امتحاناتك');
    if (grade.status !== 'published') throw badRequest('التصحيح بالطلب للدرجات المنشورة فقط؛ الدرجة غير المنشورة تعدّلها مباشرة', 'not_published');
    if (body.data.proposedScore > grade.max_score) throw badRequest(`الدرجة أكبر من النهاية العظمى (${grade.max_score})`);

    const pending = await db.query(
      `select id from grade_change_requests where grade_id = $1 and status = 'pending'`, [grade.id]);
    if (pending.rows[0]) throw badRequest('فيه طلب تصحيح معلّق لنفس الدرجة بالفعل', 'already_pending');

    const ins = await db.query(
      `insert into grade_change_requests (grade_id, requested_by, reason, proposed_score)
       values ($1,$2,$3,$4) returning id, status, created_at`,
      [grade.id, user.id, body.data.reason, body.data.proposedScore]);
    await logAudit(db, {
      actorId: user.id, actorRole: 'teacher', action: 'grade.change_requested', entityType: 'grade', entityId: grade.id,
      details: { from: grade.score, to: body.data.proposedScore }, ip: clientIp(req)
    });
    ok(res, { request: ins.rows[0] }, 201);
  }));

  r.get('/grade-change-requests', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const rows = await db.query(
      `select r.id, r.status, r.reason, r.proposed_score::float8 as proposed_score, r.created_at,
              r.decision_note, r.decided_at,
              g.id as grade_id, g.score::float8 as current_score, e.title as exam_title, e.max_score::float8 as max_score,
              p.full_name as student_name, s.name as subject_name
         from grade_change_requests r
         join grades g on g.id = r.grade_id
         join exams e on e.id = g.exam_id
         join students st on st.id = g.student_id
         join profiles p on p.id = st.profile_id
         join subjects s on s.id = e.subject_id
        where e.teacher_id = $1
        order by r.created_at desc limit 50`, [user.teacherId]);
    ok(res, { requests: rows.rows });
  }));

  r.post('/attendance', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const body = z.object({
      classId: z.string().uuid(),
      subjectId: z.string().uuid(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      sessionNo: z.coerce.number().int().min(1).max(12).default(1),
      entries: z.array(z.object({ studentId: z.string().uuid(), status: z.enum(['present', 'absent', 'late', 'excused']) })).min(1)
    }).safeParse(req.body);
    if (!body.success) throw badRequest('بيانات الحضور غير صحيحة');
    const { classId, subjectId, sessionNo, entries } = body.data;
    const date = body.data.date ?? todayInCairo();
    // التغطية المعتمدة بتسمح بتسجيل حضور الحصة نفسها (يومها بس)
    if (!(await teacherCanAccessClassSubject(db, user.teacherId!, classId, subjectId, date))) {
      throw forbidden('هذه المادة ليست من موادك في هذا الفصل');
    }
    // قايمة الفصل من دالة المالك: البديل مش مدرس الفصل، فقراءة enrollments تحت RLS
    // كانت بترجع صفر صفوف وترفض حضور طالب موجود فعلًا.
    const enrolled = await db.query(`select student_id from class_enrollments($1)`, [classId]);
    const allowed = new Set(enrolled.rows.map((x: any) => x.student_id));
    for (const e of entries) if (!allowed.has(e.studentId)) throw forbidden('أحد الطلاب ليس ضمن هذا الفصل');

    const currentTerm = await db.query<{ id: string; academic_year_id: string }>(
      `select id, academic_year_id from terms where is_current limit 1`
    );
    const termId = currentTerm.rows[0]?.id ?? null;
    const yearId = currentTerm.rows[0]?.academic_year_id ?? null;

    // الغياب المُبلَّغ عنه فقط هو الجديد: إعادة حفظ نفس الحصة لا ترسل إشعارًا مكررًا
    const newlyAbsent: string[] = [];
    await db.tx(async (tx) => {
      const before = await tx.query(
        `select student_id, status from attendance
          where subject_id=$1 and attendance_date=$2 and session_no=$3 and student_id = any($4::uuid[])`,
        [subjectId, date, sessionNo, entries.map((e) => e.studentId)]
      );
      const prev = new Map(before.rows.map((r: any) => [r.student_id, r.status]));
      for (const e of entries) {
        if (e.status === 'absent' && prev.get(e.studentId) !== 'absent') newlyAbsent.push(e.studentId);
      }
      for (const e of entries) {
        await tx.query(
          `insert into attendance (class_id, subject_id, student_id, attendance_date, session_no, status, recorded_by, term_id, academic_year_id)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
           on conflict (student_id, subject_id, attendance_date, session_no)
           do update set status = excluded.status, updated_by = excluded.recorded_by, updated_at = now()`,
          [classId, subjectId, e.studentId, date, sessionNo, e.status, user.id, termId, yearId]
        );
      }
    });

    const absent = entries.filter((e) => e.status === 'absent').map((e) => e.studentId);
    await logAudit(db, {
      actorId: user.id, actorRole: 'teacher', action: 'attendance.saved', entityType: 'class', entityId: classId,
      ip: clientIp(req), details: { date, sessionNo, count: entries.length, absent: absent.length, newlyAbsent: newlyAbsent.length }
    });
    const subject = await db.query(`select s.name, c.name as class_name from subjects s, classes c where s.id=$1 and c.id=$2`, [subjectId, classId]);
    const subjectName = subject.rows[0]?.name ?? '';
    // الإشعار يُرسل فقط بعد نجاح الحفظ، وللغائب الجديد فقط
    let notified = 0;
    if (newlyAbsent.length) {
      notified = await notifyGuardiansOf(db, newlyAbsent, {
        type: 'absence', title: 'تسجيل غياب',
        body: `تم تسجيل غياب ابنكم في حصة ${subjectName} بتاريخ ${date}.`, link: '/guardian'
      });
    }
    const contacts = absent.length
      ? await db.query(`select student_id, phone, guardian_name from student_guardian_contacts($1::uuid[])`, [absent])
      : { rows: [] as any[] };
    const byStudent = new Map(contacts.rows.map((c: any) => [c.student_id, c]));
    ok(res, {
      saved: entries.length, absent: absent.length, notified, newlyAbsent: newlyAbsent.length, date, sessionNo,
      subject: subjectName, className: subject.rows[0]?.class_name ?? '',
      absentStudents: absent.map((id) => {
        const c: any = byStudent.get(id);
        return { studentId: id, phone: c?.phone ?? null, guardianName: c?.guardian_name ?? null };
      })
    });
  }));

  // ---------- دفتر الحضور اليومي ----------
  r.get('/daily', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const classId = String(req.query.classId ?? '');
    const date = String(req.query.date ?? todayInCairo());
    if (!UUID.test(classId)) throw badRequest('الفصل مطلوب');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('التاريخ غير صحيح');
    if (!(await teacherCanAccessClass(db, user.teacherId!, classId))) throw forbidden('هذا الفصل ليس من فصولك');
    ok(res, { date, students: await dailyRoster(db, classId, date) });
  }));

  r.post('/daily', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const body = z.object({
      classId: z.string().uuid(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      entries: z.array(z.object({
        studentId: z.string().uuid(),
        status: z.enum(['present', 'absent', 'late', 'excused']),
        note: z.string().max(200).optional().nullable()
      })).min(1)
    }).safeParse(req.body);
    if (!body.success) throw badRequest('بيانات الدفتر غير صحيحة');
    const date = body.data.date ?? todayInCairo();
    if (!(await teacherCanAccessClass(db, user.teacherId!, body.data.classId))) {
      throw forbidden('هذا الفصل ليس من فصولك');
    }
    const enrolled = await db.query(`select student_id from enrollments where class_id=$1 and status='active'`, [body.data.classId]);
    const allowed = new Set(enrolled.rows.map((x: any) => x.student_id));
    for (const e of body.data.entries) if (!allowed.has(e.studentId)) throw forbidden('أحد الطلاب ليس ضمن هذا الفصل');
    const result = await saveDaily(db, body.data.classId, date, body.data.entries, user.id);
    await logAudit(db, {
      actorId: user.id, actorRole: 'teacher', action: 'daily_attendance.saved', entityType: 'class',
      entityId: body.data.classId, ip: clientIp(req),
      details: { date, count: result.saved, absent: result.absent }
    });
    ok(res, { saved: result.saved, absent: result.absent, newlyAbsent: result.newlyAbsent.length, date });
  }));

  r.get('/subjects', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    ok(res, { assignments: await teacherAssignments(db, user.teacherId!) });
  }));

  return r;
}
