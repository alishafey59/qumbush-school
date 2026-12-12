import type { Db } from './db.js';
import type { SessionUser } from './auth.js';

export interface StudentContext {
  student_id: string;
  profile_id: string;
  student_code: string;
  guardian_phone: string | null;
  status: string;
  class_id: string | null;
  class_name: string | null;
  grade_level: number | null;
  academic_year_id: string | null;
  academic_year: string | null;
  term_id: string | null;
  term_name: string | null;
}

export async function getStudentContext(db: Db, profileId: string): Promise<StudentContext | null> {
  const r = await db.query(
    `select s.id as student_id, s.profile_id, s.student_code, s.guardian_phone, s.status,
            c.id as class_id, c.name as class_name, c.grade_level,
            ay.id as academic_year_id, ay.name as academic_year,
            tm.id as term_id, tm.name as term_name
       from students s
       left join enrollments e on e.student_id = s.id and e.status = 'active'
       left join classes c on c.id = e.class_id
       left join academic_years ay on ay.id = coalesce(e.academic_year_id, (select id from academic_years where is_current limit 1))
       left join terms tm on tm.is_current and tm.academic_year_id = ay.id
      where s.profile_id = $1`,
    [profileId]
  );
  return (r.rows[0] as StudentContext) ?? null;
}

export async function teacherClasses(db: Db, teacherId: string) {
  const r = await db.query(
    `select distinct ta.class_id, c.name as class_name, c.grade_level
       from teacher_assignments ta join classes c on c.id = ta.class_id
      where ta.teacher_id = $1 order by c.name`,
    [teacherId]
  );
  return r.rows;
}

export async function teacherAssignments(db: Db, teacherId: string) {
  const r = await db.query(
    `select ta.id, ta.class_id, c.name as class_name, ta.subject_id, s.name as subject_name, ta.academic_year_id
       from teacher_assignments ta
       join classes c on c.id = ta.class_id
       join subjects s on s.id = ta.subject_id
      where ta.teacher_id = $1
      order by c.name, s.name`,
    [teacherId]
  );
  return r.rows;
}

/**
 * هل له حق العمل على هذه المادة في هذا الفصل؟
 * الإسناد الأصلي، **أو** تغطية معتمدة من المدير في يوم معيّن.
 * التغطية بتدي حق الحصة نفسها بس — مش بتفتح المادة طول الترم.
 */
export async function teacherCanAccessClassSubject(
  db: Db, teacherId: string, classId: string, subjectId: string, onDate?: string
): Promise<boolean> {
  const r = await db.query(
    `select 1 from teacher_assignments where teacher_id = $1 and class_id = $2 and subject_id = $3 limit 1`,
    [teacherId, classId, subjectId]
  );
  if (r.rows.length > 0) return true;
  const cov = await db.query(
    `select 1 from lesson_coverages
      where substitute_teacher_id = $1 and class_id = $2 and subject_id = $3
        and status = 'assigned' and lesson_date = coalesce($4::date, (now() at time zone 'Africa/Cairo')::date)
      limit 1`,
    [teacherId, classId, subjectId, onDate ?? null]
  );
  return cov.rows.length > 0;
}

export async function teacherCanAccessClass(db: Db, teacherId: string, classId: string): Promise<boolean> {
  const r = await db.query(`select 1 from teacher_assignments where teacher_id = $1 and class_id = $2 limit 1`, [teacherId, classId]);
  return r.rows.length > 0;
}

export async function guardianChildren(db: Db, guardianId: string) {
  const r = await db.query(
    `select s.id as student_id, p.full_name, s.student_code, s.status,
            c.id as class_id, c.name as class_name, c.grade_level
       from guardian_students gs
       join students s on s.id = gs.student_id
       join profiles p on p.id = s.profile_id
       left join enrollments e on e.student_id = s.id and e.status = 'active'
       left join classes c on c.id = e.class_id
      where gs.guardian_id = $1
      order by p.full_name`,
    [guardianId]
  );
  return r.rows;
}

export async function isGuardianOf(db: Db, guardianId: string, studentId: string): Promise<boolean> {
  const r = await db.query(`select 1 from guardian_students where guardian_id = $1 and student_id = $2`, [guardianId, studentId]);
  return r.rows.length > 0;
}

/** القاعدة المركزية: هل يحق لهذا المستخدم رؤية بيانات هذا الطالب؟ */
export async function canViewStudent(db: Db, user: SessionUser, studentId: string): Promise<boolean> {
  if (user.role === 'admin') return true;
  if (user.role === 'student') return user.studentId === studentId;
  if (user.role === 'guardian') return user.guardianId ? isGuardianOf(db, user.guardianId, studentId) : false;
  if (user.role === 'teacher' && user.teacherId) {
    const r = await db.query(
      `select 1 from enrollments e
         join teacher_assignments ta on ta.class_id = e.class_id
        where e.student_id = $1 and e.status = 'active' and ta.teacher_id = $2 limit 1`,
      [studentId, user.teacherId]
    );
    return r.rows.length > 0;
  }
  return false;
}

/** هل يحق للمستخدم رؤية ملف تعليمي؟ */
export interface FileScope {
  class_id: string | null;
  subject_id: string | null;
  visibility: 'class' | 'school' | 'staff';
}

export async function canViewFile(db: Db, user: SessionUser, file: FileScope): Promise<boolean> {
  if (user.role === 'admin') return true;
  if (file.visibility === 'staff') return user.role === 'teacher';
  if (user.role === 'teacher') {
    if (file.class_id && file.subject_id) return teacherCanAccessClassSubject(db, user.teacherId!, file.class_id, file.subject_id);
    if (file.class_id) return teacherCanAccessClass(db, user.teacherId!, file.class_id);
    return true;
  }
  let classId = file.class_id;
  if (!classId && user.role === 'student' && user.studentId) {
    const ctx = await getStudentContext(db, user.id);
    classId = ctx?.class_id ?? null;
  }
  if (user.role === 'student') {
    const ctx = await getStudentContext(db, user.id);
    if (!ctx?.class_id) return false;
    return file.class_id === ctx.class_id || file.visibility === 'school';
  }
  if (user.role === 'guardian' && user.guardianId) {
    const kids = await guardianChildren(db, user.guardianId);
    return kids.some((k: any) => k.class_id === file.class_id) || file.visibility === 'school';
  }
  return false;
}
