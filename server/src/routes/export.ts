import { Router } from 'express';
import type { Db } from '../db.js';
import { forbidden, ok, wrap } from '../http.js';
import { requireRole } from '../auth.js';
import { teacherCanAccessClass } from '../permissions.js';
import { logAudit } from '../audit.js';
import { clientIp } from '../client-ip.js';

/** CSV يفتح في Excel بالعربي: BOM + تهريب صحيح للحقول. */
function toCsv(rows: Record<string, any>[], headers: [string, string][]): string {
  const esc = (v: any) => {
    let s = v == null ? '' : String(v);
    // حقن معادلات: Excel بينفّذ الخلية لو بدأت بـ= + - @ (أو tab/CR). التنصيص
    // لوحده مش بيمنع ده. بنحط فاصلة عليا قبلها فتتحول لنص عادي.
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = headers.map(([, label]) => esc(label)).join(',');
  const body = rows.map((r) => headers.map(([key]) => esc(r[key])).join(',')).join('\r\n');
  return `\ufeff${head}\r\n${body}\r\n`;
}

function sendCsv(res: any, filename: string, csv: string) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(csv);
}

export function exportRoutes(db: Db): Router {
  const r = Router();
  r.use((req, _res, next) => { requireRole(req, 'admin', 'teacher'); next(); });

  // درجات
  r.get('/grades.csv', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const classId = String(req.query.classId ?? '');
    if (classId && user.role === 'teacher' && !(await teacherCanAccessClass(db, user.teacherId!, classId))) {
      throw forbidden('هذا الفصل ليس من فصولك');
    }
    const rows = await db.query(
      `select p.full_name as student, s.student_code as code, c.name as class, sub.name as subject,
              e.title as exam, e.max_score::float8 as max_score, g.score::float8 as score,
              case g.status when 'published' then 'منشورة' when 'approved' then 'معتمدة' when 'submitted' then 'بانتظار المراجعة'
                             when 'returned' then 'معادة' else 'مسودة' end as status,
              to_char(g.published_at, 'YYYY-MM-DD') as published_at
         from grades g
         join exams e on e.id = g.exam_id
         join subjects sub on sub.id = e.subject_id
         join classes c on c.id = e.class_id
         join students s on s.id = g.student_id
         join profiles p on p.id = s.profile_id
        where ($1 = '' or c.id = $1::uuid)
          and ($2::uuid is null or e.teacher_id = $2::uuid)
        order by c.name, p.full_name, e.title`,
      [classId, user.role === 'teacher' ? user.teacherId : null]
    );
    await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'export.grades', entityType: 'class', entityId: classId || null, ip: clientIp(req), details: { rows: rows.rows.length } });
    sendCsv(res, 'grades.csv', toCsv(rows.rows, [
      ['student', 'الطالب'], ['code', 'الكود'], ['class', 'الفصل'], ['subject', 'المادة'],
      ['exam', 'الامتحان'], ['max_score', 'الدرجة النهائية'], ['score', 'الدرجة'], ['status', 'الحالة'], ['published_at', 'تاريخ النشر']
    ]));
  }));

  // حضور
  r.get('/attendance.csv', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const classId = String(req.query.classId ?? '');
    const from = String(req.query.from ?? '');
    const to = String(req.query.to ?? '');
    if (classId && user.role === 'teacher' && !(await teacherCanAccessClass(db, user.teacherId!, classId))) {
      throw forbidden('هذا الفصل ليس من فصولك');
    }
    const rows = await db.query(
      `select a.attendance_date::text as date, a.session_no as session, c.name as class, sub.name as subject,
              p.full_name as student, s.student_code as code,
              case a.status when 'present' then 'حاضر' when 'absent' then 'غائب' when 'late' then 'متأخر' else 'بعذر' end as status
         from attendance a
         join classes c on c.id = a.class_id
         join subjects sub on sub.id = a.subject_id
         join students s on s.id = a.student_id
         join profiles p on p.id = s.profile_id
        where ($1 = '' or c.id = $1::uuid)
          and ($2 = '' or a.attendance_date >= $2::date)
          and ($3 = '' or a.attendance_date <= $3::date)
          and ($4::uuid is null or exists (select 1 from teacher_assignments ta where ta.teacher_id = $4::uuid and ta.class_id = a.class_id))
        order by a.attendance_date desc, c.name, p.full_name`,
      [classId, from, to, user.role === 'teacher' ? user.teacherId : null]
    );
    await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'export.attendance', entityType: 'class', entityId: classId || null, ip: clientIp(req), details: { rows: rows.rows.length } });
    sendCsv(res, 'attendance.csv', toCsv(rows.rows, [
      ['date', 'التاريخ'], ['session', 'الحصة'], ['class', 'الفصل'], ['subject', 'المادة'],
      ['student', 'الطالب'], ['code', 'الكود'], ['status', 'الحالة']
    ]));
  }));

  // الطلاب (المدير فقط)
  r.get('/students.csv', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const rows = await db.query(
      `select p.full_name as name, s.student_code as code, c.name as class, c.grade_level as grade,
              case s.status when 'active' then 'نشط' when 'suspended' then 'موقوف' when 'graduated' then 'متخرج' else 'منقطع' end as status,
              (select count(*)::int from attendance a where a.student_id = s.id and a.status = 'absent') as absences
         from students s
         join profiles p on p.id = s.profile_id
         left join enrollments e on e.student_id = s.id and e.status = 'active'
         left join classes c on c.id = e.class_id
        order by c.name, p.full_name`
    );
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'export.students', entityType: 'students', ip: clientIp(req), details: { rows: rows.rows.length } });
    sendCsv(res, 'students.csv', toCsv(rows.rows, [
      ['name', 'الاسم'], ['code', 'الكود'], ['class', 'الفصل'], ['grade', 'الصف'], ['status', 'الحالة'], ['absences', 'أيام الغياب']
    ]));
  }));

  return r;
}
