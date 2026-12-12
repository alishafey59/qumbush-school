import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db.js';
import { badRequest, forbidden, notFound, ok, wrap } from '../http.js';
import { requireRole, type SessionUser } from '../auth.js';
import { logAudit } from '../audit.js';
import { teacherAssignments, teacherCanAccessClass, teacherCanAccessClassSubject } from '../permissions.js';
import { notifyGuardiansOf, notifyStudentsOf } from '../notify.js';
import { todayInCairo } from '../time.js';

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
    ok(res, {
      assignments,
      classes: classes.rows,
      counts: counts.rows[0],
      exams: exams.rows,
      announcements: announcements.rows,
      timetable: timetable.rows
    });
  }));

  r.get('/classes/:classId/students', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    if (!(await teacherCanAccessClass(db, user.teacherId!, req.params.classId))) {
      throw forbidden('هذا الفصل ليس من فصولك');
    }
    const rows = await db.query(
      `select s.id, p.full_name, s.student_code,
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
      entityType: 'exam', entityId: exam.id, ip: (req as any).ip,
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

  r.get('/attendance', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    const classId = String(req.query.classId ?? '');
    const subjectId = String(req.query.subjectId ?? '');
    const date = String(req.query.date ?? todayInCairo());
    if (!classId || !subjectId) throw badRequest('الفصل والمادة مطلوبان');
    if (!(await teacherCanAccessClassSubject(db, user.teacherId!, classId, subjectId))) throw forbidden('هذه المادة ليست من موادك في هذا الفصل');
    const students = await db.query(
      `select s.id, p.full_name, s.student_code,
              a.status, a.session_no, a.recorded_at
         from enrollments e join students s on s.id=e.student_id join profiles p on p.id=s.profile_id
         left join attendance a on a.student_id=s.id and a.subject_id=$3 and a.attendance_date=$4 and a.session_no=$5
        where e.class_id=$1 and e.status='active' and s.status='active'
        order by p.full_name`,
      [classId, subjectId, date, Number(req.query.sessionNo ?? 1)]
    );
    ok(res, { date, sessionNo: Number(req.query.sessionNo ?? 1), students: students.rows });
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
    if (!(await teacherCanAccessClassSubject(db, user.teacherId!, classId, subjectId))) {
      throw forbidden('هذه المادة ليست من موادك في هذا الفصل');
    }
    const enrolled = await db.query(`select student_id from enrollments where class_id=$1 and status='active'`, [classId]);
    const allowed = new Set(enrolled.rows.map((x: any) => x.student_id));
    for (const e of entries) if (!allowed.has(e.studentId)) throw forbidden('أحد الطلاب ليس ضمن هذا الفصل');

    const currentTerm = await db.query<{ id: string; academic_year_id: string }>(
      `select id, academic_year_id from terms where is_current limit 1`
    );
    const termId = currentTerm.rows[0]?.id ?? null;
    const yearId = currentTerm.rows[0]?.academic_year_id ?? null;

    await db.tx(async (tx) => {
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
      ip: (req as any).ip, details: { date, sessionNo, count: entries.length, absent: absent.length }
    });
    // الإشعار يُرسل فقط بعد نجاح الحفظ
    if (absent.length) {
      await notifyGuardiansOf(db, absent, {
        type: 'absence', title: 'تسجيل غياب', body: `تم تسجيل غياب ابنكم في حصة بتاريخ ${date}.`, link: '/guardian'
      });
    }
    ok(res, { saved: entries.length, absent: absent.length, date, sessionNo });
  }));

  r.get('/subjects', wrap(async (req, res) => {
    const user = requireRole(req, 'teacher');
    ok(res, { assignments: await teacherAssignments(db, user.teacherId!) });
  }));

  return r;
}
