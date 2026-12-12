/**
 * إثبات الصلاحيات — طلبات HTTP حقيقية + استعلامات مباشرة على قاعدة البيانات.
 * التشغيل: npm test
 *
 * قاعدة صارمة: كل فحص له «شاهد» (control) يثبت أن البيانات موجودة أصلًا.
 * فحص يعدّي على مجموعة فاضية = فحص كاذب، ولذلك كل عدّ هنا يطلب > 0.
 *
 * ملاحظة عن نطاق الإثبات: PGlite اتصال واحد، فتسريب الهوية بين اتصالات pool
 * لا يمكن أن يظهر فيه أصلًا. هذا الفحص يحتاج PostgreSQL حقيقي (DB_MODE=postgres).
 */
import fs from 'node:fs';
import path from 'node:path';
import { getDb, migrate, dbContext } from '../server/src/db.js';
import { createApp } from '../server/src/app.js';
import { todayInCairo } from '../server/src/time.js';
import type { AddressInfo } from 'node:net';

// كلمات المرور مولّدة عشوائيًا عند الزرع: تُقرأ من ملف البيانات التجريبية بدل تثبيتها في الكود
function seedPassword(username: string): string {
  const f = path.resolve(process.env.PGLITE_DIR ?? './data/pgdata', 'demo-credentials.txt');
  const txt = fs.readFileSync(f, 'utf8');
  for (const line of txt.split('\n')) {
    const m = line.match(new RegExp(`\\b${username.replace(/\./g, '\\.')} \\/ (\\S+)`));
    if (m) return m[1];
  }
  throw new Error(`لم أجد كلمة مرور ${username} في ${f}`);
}
const ADMIN_PW = seedPassword('admin');
const TEACHER_PW = seedPassword('t.salah');
const GUARDIAN_PW = seedPassword('g.mahmoud');

// الحسابات المزروعة عليها إجبار تغيير كلمة المرور: نغيّرها قبل استخدام الحساب في الفحوص
async function unblockStaff(client: any, username: string) {
  const r = await client('POST', '/auth/change-password', { currentPassword: seedPassword(username), newPassword: 'TestPass@2026!' });
  if (r.status !== 200) throw new Error(`تعذّر تغيير كلمة المرور المبدئية لـ${username}: ${r.status} ${JSON.stringify(r.body)}`);
}

let pass = 0, fail = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; failures.push(name); console.log(`FAIL  ${name}${detail ? '  — ' + detail : ''}`); }
}

const db = await getDb();
await migrate(db);
const app = await createApp(db);
const server = app.listen(0);
await new Promise((r) => server.once('listening', r));
const port = (server.address() as AddressInfo).port;
const BASE = `http://127.0.0.1:${port}/api`;

const owner = <T>(fn: () => Promise<T>) => dbContext.run({ profileId: null, asOwner: true }, fn);
const q = async (sql: string, params: any[] = []) => owner(() => db.query(sql, params));

function client() {
  let cookie = '';
  const fn: any = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(BASE + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const set = res.headers.getSetCookie?.() ?? [];
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const json: any = await res.json().catch(() => null);
    return { status: res.status, body: json };
  };
  fn.cookie = () => cookie;
  return fn as ((method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>) & { cookie: () => string };
}

// ---------- 0) كل مسارات API خلف سياق المستخدم ----------
const stack: any[] = (app as any)._router.stack ?? [];
const tagIndex = (tag: string) => stack.findIndex((l) => l.handle?.__tag === tag);
const attachIdx = tagIndex('attachUser');
const ctxIdx = tagIndex('dbContext');
const layerFor = (url: string) => stack.findIndex((l) => l.handle?.stack && l.regexp?.test(url));
const surfaces = ['/api/auth/me', '/api/admin/dashboard', '/api/teacher/dashboard', '/api/student/dashboard',
  '/api/guardian/children', '/api/files', '/api/notifications', '/api/announcements'];
check('[بنيوي لا سلوكي] كل حزم المسارات مركّبة بعد attachUser وبعد dbContext',
  attachIdx >= 0 && ctxIdx > attachIdx && surfaces.every((u) => { const i = layerFor(u); return i > ctxIdx; }),
  `attach=${attachIdx} ctx=${ctxIdx} ` + surfaces.map((u) => `${u}:${layerFor(u)}`).join(' '));
const anonProbe = client();
const probeResults = [];
for (const u of surfaces) probeResults.push([u, (await anonProbe('GET', u.replace('/api', ''))).status]);
check('لا مسار API يرد 200 بدون جلسة', probeResults.every(([, st]) => st !== 200), JSON.stringify(probeResults));

// ---------- 1) بدون مصادقة ----------
const anon = client();
check('بدون جلسة: /student/dashboard = 401', (await anon('GET', '/student/dashboard')).status === 401);
check('بدون جلسة: /admin/dashboard = 401', (await anon('GET', '/admin/dashboard')).status === 401);
check('بدون جلسة: /files = 401', (await anon('GET', '/files')).status === 401);

// ---------- 2) المدير: كلمة المرور المبدئية تمنع كل شيء ----------
const admin = client();
const adminLogin = await admin('POST', '/auth/login', { mode: 'staff', identifier: 'admin', secret: ADMIN_PW });
check('دخول المدير', adminLogin.status === 200 && adminLogin.body?.data?.user?.role === 'admin');
const blocked = await admin('GET', '/admin/dashboard');
check('كلمة مرور مبدئية: لوحة المدير مرفوضة = 403 must_change_password',
  blocked.status === 403 && blocked.body?.error?.code === 'must_change_password', `الرمز=${blocked.status}`);
// نفس الجلسة التي تحمل علم must_change_password: /health يجب أن يعمل رغم ذلك
const healthBlocked = await admin('GET', '/health');
check('‏/health يعمل لجلسة عليها must_change_password = 200', healthBlocked.status === 200, `الرمز=${healthBlocked.status}`);
const changed = await admin('POST', '/auth/change-password', { currentPassword: ADMIN_PW, newPassword: 'AdminTest@2026' });
check('تغيير كلمة المرور المبدئية', changed.status === 200);
const dash = await admin('GET', '/admin/dashboard');
check('بعد التغيير: لوحة المدير تعمل', dash.status === 200 && dash.body.data.counts.students > 0, JSON.stringify(dash.body?.data?.counts));
check('سجل العمليات متاح للمدير', (await admin('GET', '/admin/audit')).status === 200);
check('/health يعمل بلا جلسة = 200', (await client()('GET', '/health')).status === 200);

// ---------- 3) إنشاء طالبين ----------
const cls = (await q(`select c.id from classes c order by c.name limit 1`)).rows[0];
if (!cls) {
  console.error('\nقاعدة البيانات مهيّأة لكنها بلا فصول. شغّل: npm run db:seed\n');
  server.close();
  await db.close();
  process.exit(2);
}
const mk = async (name: string) => {
  const r = await admin('POST', '/admin/students', { fullName: name, classId: cls.id });
  return { id: r.body?.data?.studentId, ...r.body?.data?.credentials };
};
const A = await mk('طالب اختبار ألف');
const B = await mk('طالب اختبار باء');
check('المدير ينشئ طالبًا ويصدر كودًا', !!A.code && !!A.pin && !!A.id && !!B.id);

// ---------- 4) طالب من الزرع له درجات منشورة (الشاهد) ----------
const credPath = path.join(path.resolve(process.env.PGLITE_DIR ?? './data/pgdata'), 'demo-credentials.txt');
if (!fs.existsSync(credPath)) {
  console.error(`\nلا توجد بيانات تجريبية في: ${credPath}`);
  console.error('شغّل أولًا:  npm run db:seed   (أو npm test الذي يزرع قاعدة اختبار منفصلة تلقائيًا)\n');
  server.close();
  await db.close();
  process.exit(2);
}
const credLines = fs.readFileSync(credPath, 'utf8').split('\n').filter((l) => /QMB-/.test(l));
const credLine = credLines[0];
const seeded = { code: credLine.match(/QMB-[A-Z0-9-]+/)![0], pin: credLine.match(/PIN (\d+)/)![1] };
const S1 = client();
const s1Login = await S1('POST', '/auth/login', { mode: 'student', identifier: seeded.code, secret: seeded.pin });
check('دخول طالب من الزرع بالكود والرقم السري', s1Login.status === 200);
const s1Id = s1Login.body?.data?.user?.id;
const s1Dash = await S1('GET', '/student/dashboard');
const s1StudentId = s1Dash.body?.data?.student?.student_id;
check('الطالب يرى ملفه (control)', s1Dash.status === 200 && s1Dash.body.data.grades.length > 0,
  `درجات منشورة=${s1Dash.body?.data?.grades?.length}`);

const studentA = client();
const loginA = await studentA('POST', '/auth/login', { mode: 'student', identifier: A.code, secret: A.pin });
check('دخول الطالب المنشأ حديثًا', loginA.status === 200);

check('الطالب ممنوع من لوحة المدير = 403', (await studentA('GET', '/admin/dashboard')).status === 403);
check('الطالب ممنوع من لوحة المدرس = 403', (await studentA('GET', '/teacher/dashboard')).status === 403);
check('الطالب ممنوع من بوابة ولي الأمر = 403', (await studentA('GET', '/guardian/children')).status === 403);
check('الطالب ممنوع من سجل العمليات = 403', (await studentA('GET', '/admin/audit')).status === 403);

// ---------- 5) الحد الأمني في قاعدة البيانات ----------
const asStudent = <T>(profileId: string, fn: () => Promise<T>) => dbContext.run({ profileId }, fn);
const ownRows = await asStudent(s1Id, () => db.query<{ student_id: string }>(`select student_id from grades`));
check('RLS: استعلام الدرجات بدون شرط لا يُرجع إلا درجاته (control > 0)',
  ownRows.rows.length > 0 && ownRows.rows.every((r) => r.student_id === s1StudentId), `صفوف=${ownRows.rows.length}`);
const otherRow = await asStudent(s1Id, () => db.query<{ n: number }>(`select count(*)::int as n from students where id = $1`, [A.id]));
check('RLS: صفر صفوف لطالب آخر حتى مع تمرير معرّفه', otherRow.rows[0].n === 0);
const otherGrades = await asStudent(s1Id, () => db.query<{ n: number }>(`select count(*)::int as n from grades where student_id = $1`, [A.id]));
check('RLS: صفر درجات لطالب آخر', otherGrades.rows[0].n === 0);
const selfRow = await asStudent(s1Id, () => db.query<{ n: number }>(`select count(*)::int as n from students`));
check('RLS: الطالب يرى صفّه وحده في students', selfRow.rows[0].n === 1, `صفوف=${selfRow.rows[0].n}`);

const leak = await owner(() => db.query<{ v: string | null }>(`select nullif(current_setting('app.profile_id', true), '') as v`));
check('لا تسريب: app.profile_id فارغ خارج معاملة المستخدم', !leak.rows[0].v, String(leak.rows[0].v));
let deniedOrEmpty = false;
try {
  const r = await db.query<{ n: number }>(`select count(*)::int as n from grades`);
  deniedOrEmpty = Number(r.rows[0].n) === 0;
} catch { deniedOrEmpty = true; }
check('لا تسريب: استعلام بلا سياق لا يرى درجات أحد', deniedOrEmpty);

// ---------- 6) ولي الأمر ----------
const guardian = client();
const gLogin = await guardian('POST', '/auth/login', { mode: 'staff', identifier: 'g.mahmoud', secret: GUARDIAN_PW });
await unblockStaff(guardian, 'g.mahmoud');
check('دخول ولي الأمر', gLogin.status === 200);
const kids = await guardian('GET', '/guardian/children');
check('ولي الأمر يرى أبناءه فقط (control > 0)',
  kids.status === 200 && kids.body.data.children.length > 0 && kids.body.data.children.every((c: any) => c.student_id !== A.id));
check('ولي الأمر ممنوع من طالب غير مرتبط = 403', (await guardian('GET', `/guardian/children/${A.id}/summary`)).status === 403);
check('ولي الأمر ممنوع من لوحة المدير = 403', (await guardian('GET', '/admin/dashboard')).status === 403);
check('ولي الأمر ممنوع من سجل العمليات = 403', (await guardian('GET', '/admin/audit')).status === 403);

// ---------- 7) المدرس ----------
const teacher = client();
const tLogin = await teacher('POST', '/auth/login', { mode: 'staff', identifier: 't.salah', secret: TEACHER_PW });
await unblockStaff(teacher, 't.salah');
check('دخول المدرس', tLogin.status === 200);
const tDash = await teacher('GET', '/teacher/dashboard');
check('لوحة المدرس تعرض إسناده (control > 0)', tDash.status === 200 && tDash.body.data.assignments.length > 0);
const foreignClass = (await q(`select c.id from classes c where c.name = '3/1'`)).rows[0];
check('المدرس ممنوع من فصل لا يدرّسه = 403', (await teacher('GET', `/teacher/classes/${foreignClass.id}/students`)).status === 403);
const ownClass = (await q(`select c.id from classes c where c.name = '1/1'`)).rows[0];
const ownClassStudents = await teacher('GET', `/teacher/classes/${ownClass.id}/students`);
check('المدرس يصل إلى فصله (control > 0)', ownClassStudents.status === 200 && ownClassStudents.body.data.students.length > 0);
check('المدرس ممنوع من لوحة المدير = 403', (await teacher('GET', '/admin/dashboard')).status === 403);
check('المدرس ممنوع من سجل العمليات = 403', (await teacher('GET', '/admin/audit')).status === 403);

// ---------- 8) دورة اعتماد الدرجات ----------
const draftExam = (await q(`select e.id, e.max_score::float8 as max_score, e.class_id, t.academic_year_id
  from exams e join teachers t2 on t2.id=e.teacher_id join profiles p on p.id=t2.profile_id join terms t on t.id=e.term_id
  where p.username='t.karim' limit 1`)).rows[0];
const sciTeacher = client();
await sciTeacher('POST', '/auth/login', { mode: 'staff', identifier: 't.karim', secret: seedPassword('t.karim') });
await unblockStaff(sciTeacher, 't.karim');
const roster = (await q(`select s.id from enrollments e join students s on s.id=e.student_id where e.class_id=$1 and e.status='active'`, [draftExam.class_id])).rows;
const entries = roster.map((r: any, i: number) => ({ studentId: r.id, score: 10 + i }));
check('حفظ مسودة الدرجات', (await sciTeacher('PUT', `/teacher/exams/${draftExam.id}/grades`, { action: 'draft', grades: entries })).status === 200);
check('إرسال الدرجات للمراجعة', (await sciTeacher('PUT', `/teacher/exams/${draftExam.id}/grades`, { action: 'submit', grades: entries })).status === 200);
const submittedRows = (await q(`select id from grades where exam_id=$1 and status='submitted'`, [draftExam.id])).rows;
check('الدرجات وصلت لحالة «بانتظار المراجعة» (control > 0)', submittedRows.length > 0, `عدد=${submittedRows.length}`);
check('المدرس لا يعتمد درجاته بنفسه = 403', (await sciTeacher('POST', `/admin/grades/${submittedRows[0]?.id}/approve`)).status === 403);
check('الطالب لا يعتمد درجة = 403', (await studentA('POST', `/admin/grades/${submittedRows[0]?.id}/approve`)).status === 403);
check('الطالب لا ينشر نتائج = 403', (await studentA('POST', `/admin/exams/${draftExam.id}/publish`)).status === 403);
check('درجة تتجاوز الحد النهائي مرفوضة = 400',
  (await sciTeacher('PUT', `/teacher/exams/${draftExam.id}/grades`, { action: 'draft', grades: [{ studentId: roster[0].id, score: 9999 }] })).status === 400);

const publishedBefore = (await q(`select count(*)::int as n from grades where exam_id=$1 and status='published'`, [draftExam.id])).rows[0].n;
for (const g of submittedRows) await admin('POST', `/admin/grades/${g.id}/approve`);
const approvedRows = (await q(`select count(*)::int as n from grades where exam_id=$1 and status='approved'`, [draftExam.id])).rows[0].n;
check('المدير يعتمد الدرجات (control > 0 ومطابقة العدد)',
  submittedRows.length > 0 && approvedRows === submittedRows.length, `معتمدة=${approvedRows}/${submittedRows.length}`);
const publish = await admin('POST', `/admin/exams/${draftExam.id}/publish`);
check('المدير ينشر النتائج', publish.status === 200 && publish.body.data.published === submittedRows.length,
  `نُشر=${publish.body?.data?.published} من ${submittedRows.length}`);
const publishedAfter = (await q(`select count(*)::int as n from grades where exam_id=$1 and status='published'`, [draftExam.id])).rows[0].n;
check('الفرق في عدد المنشور = عدد المعتمد في هذه التشغيلة',
  publishedAfter - publishedBefore === submittedRows.length, `${publishedBefore} → ${publishedAfter}`);
// طالب حقيقي من فصل الامتحان (2/1): دخول متحقَّق منه، ثم control أنه يرى الدرجة
const lineOther = credLines.find((l) => l.trim().startsWith('2/1'));
const otherCred = lineOther
  ? { code: lineOther.match(/QMB-[A-Z0-9-]+/)![0], pin: lineOther.match(/PIN (\d+)/)![1] }
  : null;
const otherStudent = client();
const otherLogin = otherCred
  ? await otherStudent('POST', '/auth/login', { mode: 'student', identifier: otherCred.code, secret: otherCred.pin })
  : { status: 0 };
check('دخول طالب من فصل الامتحان (control)', otherLogin.status === 200, `الرمز=${otherLogin.status}`);
const otherDash = otherLogin.status === 200 ? await otherStudent('GET', '/student/dashboard') : { body: { data: { grades: [] } } } as any;
const otherSees = otherDash.body.data.grades.some((g: any) => g.exam_id === draftExam.id);
check('شاهد: طالب الفصل نفسه يرى درجات هذا الامتحان', otherSees, `درجاته=${otherDash.body.data.grades.length}`);
const aDash = await studentA('GET', '/student/dashboard');
check('طالب فصل آخر لا يرى أي درجة من هذا الامتحان',
  otherSees && !aDash.body.data.grades.some((g: any) => g.exam_id === draftExam.id),
  `درجات الطالب الآخر=${aDash.body.data.grades.length}`);

// ---------- 9) العام الدراسي على الدرجات والحضور ----------
const gradeYears = (await q(`select count(*)::int as n from grades where academic_year_id is null`)).rows[0].n;
const gradeTotal = (await q(`select count(*)::int as n from grades`)).rows[0].n;
check('كل الدرجات مرتبطة بعام دراسي (control > 0)', gradeTotal > 0 && gradeYears === 0, `إجمالي=${gradeTotal} بدون عام=${gradeYears}`);
const examYearOk = (await q(`select count(*)::int as n from grades g join exams e on e.id=g.exam_id join terms t on t.id=e.term_id
  where g.academic_year_id = t.academic_year_id`)).rows[0].n;
const totalGrades = (await q(`select count(*)::int as n from grades`)).rows[0].n;
check('عام الدرجة يطابق عام الترم (control > 0)', totalGrades > 0 && examYearOk === totalGrades, `${examYearOk}/${totalGrades}`);

// ---------- 10) الحضور ----------
const mathSubj = (await q(`select subject_id from teacher_assignments ta join teachers t on t.id=ta.teacher_id join profiles p on p.id=t.profile_id where p.username='t.salah' and ta.class_id=$1 limit 1`, [ownClass.id])).rows[0].subject_id;
const ownRoster = (await q(`select s.id from enrollments e join students s on s.id=e.student_id where e.class_id=$1 and e.status='active'`, [ownClass.id])).rows;
const att = { classId: ownClass.id, subjectId: mathSubj, date: '2026-12-01', sessionNo: 1, entries: ownRoster.map((r: any) => ({ studentId: r.id, status: 'present' })) };
await teacher('POST', '/teacher/attendance', att);
const firstCount = (await q(`select count(*)::int as n from attendance where attendance_date='2026-12-01' and session_no=1`)).rows[0].n;
await teacher('POST', '/teacher/attendance', att);
const secondCount = (await q(`select count(*)::int as n from attendance where attendance_date='2026-12-01' and session_no=1`)).rows[0].n;
check('تسجيل الحضور مرتين لا يُنشئ تكرارًا (control > 0)', firstCount > 0 && firstCount === secondCount, `${firstCount} → ${secondCount}`);
check('الطالب لا يسجّل حضورًا = 403', (await studentA('POST', '/teacher/attendance', att)).status === 403);
check('الطالب لا يعدّل درجات عبر مسار المدرس = 403',
  (await studentA('PUT', `/teacher/exams/${draftExam.id}/grades`, { action: 'draft', grades: entries })).status === 403);

// التاريخ الافتراضي بتوقيت القاهرة لا UTC
const today = todayInCairo();
const defaultDate = await teacher('POST', '/teacher/attendance', {
  classId: ownClass.id, subjectId: mathSubj, sessionNo: 9,
  entries: ownRoster.map((r: any) => ({ studentId: r.id, status: 'late' }))
});
const storedDate = (await q(`select distinct attendance_date::text as d from attendance where session_no=9`)).rows.map((r: any) => r.d);
check('الحضور بلا تاريخ يُسجَّل بتاريخ القاهرة اليوم',
  defaultDate.status === 200 && storedDate.length === 1 && storedDate[0] === today, `مخزّن=${storedDate.join(',')} متوقع=${today}`);
const attYears = (await q(`select count(*)::int as n from attendance where academic_year_id is null`)).rows[0].n;
const attTotal = (await q(`select count(*)::int as n from attendance`)).rows[0].n;
check('كل سجلات الحضور مرتبطة بعام دراسي (control > 0)', attTotal > 0 && attYears === 0, `إجمالي=${attTotal} بدون عام=${attYears}`);

// ---------- 11) قفل المحاولات ----------
const attacker = client();
let lastStatus = 0;
for (let i = 0; i < 6; i++) lastStatus = (await attacker('POST', '/auth/login', { mode: 'student', identifier: A.code, secret: '000000' })).status;
check('قفل بعد 5 محاولات خاطئة (429)', lastStatus === 429, `آخر رمز=${lastStatus}`);

// ---------- 12) إعادة إصدار الكود ----------
const reissue = await admin('POST', `/admin/students/${A.id}/reissue-code`);
check('المدير يعيد إصدار الكود', reissue.status === 200 && !!reissue.body.data.credentials.code);
const oldLogin = await client()('POST', '/auth/login', { mode: 'student', identifier: A.code, secret: A.pin });
check('الكود القديم توقف', oldLogin.status === 401 || oldLogin.status === 429);
const newLogin = await client()('POST', '/auth/login', { mode: 'student', identifier: reissue.body.data.credentials.code, secret: reissue.body.data.credentials.pin });
check('الكود الجديد يعمل', newLogin.status === 200);

// ---------- 13) الملفات ----------
const otherClass = (await q(`select c.id from classes c where c.name = '2/1'`)).rows[0];
const uploaded = await admin('POST', '/files', {
  title: 'ملف اختبار فصل آخر', classId: otherClass.id, visibility: 'class',
  filename: 'test.txt', mimeType: 'text/plain', dataBase64: Buffer.from('محتوى اختبار').toString('base64')
});
check('المدير يرفع ملفًا لفصل آخر', uploaded.status === 201, JSON.stringify(uploaded.body?.error ?? ''));
const adminDl = await admin('GET', `/files/${uploaded.body?.data?.id}/download`);
check('شاهد: المدير يفتح نفس الملف = 200', adminDl.status === 200, `الرمز=${adminDl.status}`);
const foreignDl = await studentA('GET', `/files/${uploaded.body?.data?.id}/download`);
check('الطالب ممنوع من ملف فصل آخر (403/404)', [403, 404].includes(foreignDl.status), `الرمز=${foreignDl.status}`);
const ownFile = (await q(`select f.id from educational_files f where f.class_id=$1 limit 1`, [ownClass.id])).rows[0];
check('الطالب يحمّل ملف فصله = 200', (await studentA('GET', `/files/${ownFile?.id}/download`)).status === 200);

// ---------- 14) رابط الملف بدون جلسة ----------
const anyFile = (await q(`select f.id from educational_files f limit 1`)).rows[0];
const bare = await fetch(`${BASE}/files/${anyFile.id}/download`);
check('رابط تحميل الملف بلا كوكيز مرفوض = 401', bare.status === 401, `الرمز=${bare.status}`);
const withSession = await studentA('GET', `/files/${ownFile?.id}/download`);
check('شاهد: نفس الرابط مع جلسة صحيحة يعمل = 200', withSession.status === 200, `الرمز=${withSession.status}`);

// ---------- 15) الواجبات: المدرس داخل إسناده فقط ----------
const mathSubject = mathSubj;
const asgOwn = await teacher('POST', '/assignments', { title: 'واجب اختبار داخل الإسناد', classId: ownClass.id, subjectId: mathSubject });
check('المدرس ينشئ واجبًا لفصله ومادته', asgOwn.status === 201, JSON.stringify(asgOwn.body?.error ?? ''));
const asgForeign = await teacher('POST', '/assignments', { title: 'واجب خارج الإسناد', classId: foreignClass.id, subjectId: mathSubject });
check('المدرس ممنوع من إنشاء واجب لفصل آخر = 403', asgForeign.status === 403, `الرمز=${asgForeign.status}`);
check('الطالب ممنوع من إنشاء واجب = 403', (await studentA('POST', '/assignments', { title: 'واجب من طالب', classId: ownClass.id, subjectId: mathSubject })).status === 403);
const asgList = await teacher('GET', '/assignments');
check('الواجب المنشأ يظهر في القائمة', asgList.body.data.assignments.some((x: any) => x.id === asgOwn.body.data.id));

// ---------- 16) الإعلانات: المدرس لا ينشر للمدرسة كلها ----------
const annOwn = await teacher('POST', '/announcements', { title: 'إعلان اختبار للفصل', body: 'نص الإعلان', audience: 'class', classId: ownClass.id });
check('المدرس ينشر إعلانًا لفصله', annOwn.status === 201, JSON.stringify(annOwn.body?.error ?? ''));
const annSchool = await teacher('POST', '/announcements', { title: 'إعلان للمدرسة', body: 'نص إعلان عام للمدرسة', audience: 'school' });
check('المدرس ممنوع من إعلان لكل المدرسة = 403', annSchool.status === 403, `الرمز=${annSchool.status}`);
check('الطالب ممنوع من نشر إعلان = 403', (await studentA('POST', '/announcements', { title: 'إعلان طالب', body: 'نص إعلان من حساب طالب', audience: 'school' })).status === 403);
const annAdmin = await admin('POST', '/announcements', { title: 'إعلان إدارة', body: 'نص إعلان من الإدارة', audience: 'school' });
check('المدير ينشر إعلانًا لكل المدرسة', annAdmin.status === 201);
const mona = client();
await mona('POST', '/auth/login', { mode: 'staff', identifier: 't.mona', secret: seedPassword('t.mona') });
await unblockStaff(mona, 't.mona');
const annForeignDel = await mona('DELETE', `/announcements/${annOwn.body?.data?.id}`);
check('مدرس آخر لا يحذف إعلان غيره = 403', annForeignDel.status === 403, `الرمز=${annForeignDel.status}`);

// ---------- 17) الجدول: منع التعارض ----------
const slot = await admin('POST', '/timetable', { classId: ownClass.id, subjectId: mathSubject, teacherId: (await q(`select t.id from teachers t join profiles p on p.id=t.profile_id where p.username='t.salah'`)).rows[0].id, dayOfWeek: 5, periodNo: 6, startsAt: '11:30', endsAt: '12:15' });
check('المدير يضيف حصة للجدول', slot.status === 201, JSON.stringify(slot.body?.error ?? ''));
const clash = await admin('POST', '/timetable', { classId: otherClass.id, subjectId: mathSubject, teacherId: (await q(`select t.id from teachers t join profiles p on p.id=t.profile_id where p.username='t.salah'`)).rows[0].id, dayOfWeek: 5, periodNo: 6, startsAt: '11:30', endsAt: '12:15' });
check('تعارض المدرس في نفس اليوم والحصة مرفوض = 400', clash.status === 400, `الرمز=${clash.status} ${JSON.stringify(clash.body?.error ?? {})}`);
check('المدرس لا يضيف حصصًا للجدول = 403', (await teacher('POST', '/timetable', { classId: ownClass.id, subjectId: mathSubject, dayOfWeek: 5, periodNo: 7, startsAt: '12:20', endsAt: '13:00' })).status === 403);
const tt = await teacher('GET', `/timetable?classId=${ownClass.id}`);
check('الجدول يُقرأ للمدرس (control > 0)', tt.status === 200 && tt.body.data.slots.length > 0);

// ---------- 18) تصدير التقارير ----------
const csvAdmin = await fetch(`${BASE}/export/grades.csv`, { headers: { cookie: admin.cookie() } });
check('تصدير الدرجات للمدير يعمل', csvAdmin.status === 200, `الرمز=${csvAdmin.status}`);
const csvBytes = new Uint8Array(await csvAdmin.arrayBuffer());
const hasBom = csvBytes[0] === 0xef && csvBytes[1] === 0xbb && csvBytes[2] === 0xbf;
const csvText = new TextDecoder('utf-8').decode(csvBytes);
check('CSV بترميز UTF-8 مع BOM وترويسة عربية', hasBom && csvText.includes('الطالب') && csvText.includes('الدرجة'),
  `BOM=${hasBom} طول=${csvText.length}`);
const csvForeign = await teacher('GET', `/export/grades.csv?classId=${foreignClass.id}`);
check('المدرس ممنوع من تصدير فصل آخر = 403', csvForeign.status === 403, `الرمز=${csvForeign.status}`);
const csvOwn = await fetch(`${BASE}/export/grades.csv?classId=${ownClass.id}`, { headers: { cookie: teacher.cookie() } });
check('المدرس يصدّر فصله', csvOwn.status === 200);
check('المدرس ممنوع من تصدير بيانات الطلاب = 403', (await teacher('GET', '/export/students.csv')).status === 403);

// ---------- 19) المراسلة ----------
const salProfile = (await q(`select p.id from profiles p join teachers t on t.profile_id=p.id where p.username='t.salah'`)).rows[0].id;
const karimProfile = (await q(`select p.id from profiles p join teachers t on t.profile_id=p.id where p.username='t.karim'`)).rows[0].id;
const convOwn = await studentA('POST', '/messages/conversations', { peerProfileId: salProfile, subject: 'استفسار' });
check('الطالب يبدأ محادثة مع مدرس فصله', convOwn.status === 201 || convOwn.status === 200, JSON.stringify(convOwn.body?.error ?? ''));
const convForeign = await studentA('POST', '/messages/conversations', { peerProfileId: karimProfile });
check('الطالب ممنوع من مراسلة مدرس لا يدرّسه = 403', convForeign.status === 403, `الرمز=${convForeign.status}`);
const convId = convOwn.body?.data?.id;
const send = await studentA('POST', `/messages/conversations/${convId}/messages`, { body: 'لو سمحت يا أستاذ، سؤال في الواجب.' });
check('الطالب يرسل رسالة', send.status === 201);
const tThread = await teacher('GET', `/messages/conversations/${convId}`);
check('المدرس يرى المحادثة والرسالة (control > 0)', tThread.status === 200 && tThread.body.data.messages.length > 0);
const tReply = await teacher('POST', `/messages/conversations/${convId}/messages`, { body: 'تمام، هشرحها في الحصة.' });
check('المدرس يرد', tReply.status === 201);
const aThread = await studentA('GET', `/messages/conversations/${convId}`);
check('الطالب يرى رد المدرس', aThread.body.data.messages.some((m: any) => m.body.includes('هشرحها')));

const studentB = client();
await studentB('POST', '/auth/login', { mode: 'student', identifier: B.code, secret: B.pin });
const bPeek = await studentB('GET', `/messages/conversations/${convId}`);
check('طالب آخر لا يقرأ محادثة غيره = 404', bPeek.status === 404, `الرمز=${bPeek.status}`);
check('طالب آخر لا يرسل في محادثة غيره = 404', (await studentB('POST', `/messages/conversations/${convId}/messages`, { body: 'اختراق' })).status === 404);

const gConv = await guardian('POST', '/messages/conversations', { peerProfileId: salProfile, subject: 'متابعة' });
check('ولي الأمر يراسل مدرس ابنه', gConv.status === 201 || gConv.status === 200, JSON.stringify(gConv.body?.error ?? ''));
const adminProfile = (await q(`select id from profiles where username='admin'`)).rows[0].id;
const gAdmin = await guardian('POST', '/messages/conversations', { peerProfileId: adminProfile });
check('ولي الأمر يراسل الإدارة', gAdmin.status === 201 || gAdmin.status === 200);
check('بدون جلسة: /messages/conversations = 401', (await client()('GET', '/messages/conversations')).status === 401);

server.close();
await db.close();
console.log(`\n${pass} PASS · ${fail} FAIL`);
if (fail) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1); }
console.log('ملاحظة: فحص تسريب الهوية بين اتصالات pool يحتاج PostgreSQL حقيقي (DB_MODE=postgres).');
process.exit(0);
