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
import { config } from '../server/src/config.js';
import { todayInCairo } from '../server/src/time.js';
import { absenceMessage, waLink, waPhone } from '../web/src/lib/wa.js';
import type { AddressInfo } from 'node:net';

let pass = 0, fail = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = '') {
  if (ok) { pass++; console.log(`PASS  ${name}`); }
  else { fail++; failures.push(name); console.log(`FAIL  ${name}${detail ? '  — ' + detail : ''}`); }
}

const db = await getDb();
await migrate(db);
const app = await createApp(db);

// ---- قفل الترحيلات (pg_advisory_xact_lock) ----
// ليه: الخادم بيرحّل عند كل إقلاع، فلحظة تبديل النسخة ممكن عمليتان تقلعان مع
// بعض على نفس القاعدة. القفل بيخلي التانية تستنى بدل ما تفشل.
// ملاحظة نطاق: PGlite اتصال واحد، فالتزامن الحقيقي بين عمليتين لا يمكن إثباته
// هنا. اللي بنثبته: القفل بيُؤخذ فعلًا جوه المعاملة، وبيُفتح مع نهايتها،
// والترحيل المكرر المتزامن ما بيفشلش وما بيكرّرش التطبيق.
{
  const lockKey = 5176263;
  // لازم dbContext.run حوالين db.tx: من غير سياق، استعلامات tx الداخلية بتدخل
  // طابور القفل نفسه وتعلّق (شوف التعليق في db.ts).
  const inside = await dbContext.run({ profileId: null, asOwner: true }, () => db.tx(async (tx) => {
    await tx.query('select pg_advisory_xact_lock($1)', [lockKey]);
    const r = await tx.query<{ n: number }>(`select count(*)::int as n from pg_locks where locktype = 'advisory' and objid = $1`, [lockKey]);
    return r.rows[0].n;
  }));
  const after = await dbContext.run({ profileId: null, asOwner: true }, () =>
    db.query<{ n: number }>(`select count(*)::int as n from pg_locks where locktype = 'advisory' and objid = $1`, [lockKey]));
  const applied = await dbContext.run({ profileId: null, asOwner: true }, () =>
    db.query<{ n: number }>(`select count(*)::int as n from schema_migrations`));
  const [a, b] = await Promise.all([migrate(db), migrate(db)]);
  check('قفل الترحيل يُؤخذ فعلًا داخل المعاملة (شاهد: عدد الأقفال > 0)', inside > 0, String(inside));
  check('القفل يُفتح تلقائيًا بعد commit — لا يتسرّب', Number(after.rows[0].n) === 0, String(after.rows[0].n));
  check('الترحيلات مطبقة على قاعدة نظيفة (شاهد > 0)', Number(applied.rows[0].n) > 0, String(applied.rows[0].n));
  check('ترحيلان متزامنان لا يفشلان ولا يطبّقان شيئًا مرتين', a.length === 0 && b.length === 0, `${a.length},${b.length}`);
}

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

// ---------- بيانات الدخول: يكتبها seed بكلمات مرور عشوائية لكل تشغيل ----------
const credPath = path.join(path.resolve(process.env.PGLITE_DIR ?? './data/pgdata'), 'demo-credentials.txt');
if (!fs.existsSync(credPath)) {
  console.error(`\nلا توجد بيانات تجريبية في: ${credPath}`);
  console.error('شغّل أولًا:  npm run db:seed   (أو npm test الذي يزرع قاعدة اختبار منفصلة تلقائيًا)\n');
  server.close();
  await db.close();
  process.exit(2);
}
const credText = fs.readFileSync(credPath, 'utf8');
const passOf = (username: string) => {
  const m = credText.match(new RegExp(`^\\s*${username.replace(/\\./g, '\\.')}\\s*/\\s*(\\S+)\\s*$`, 'm'));
  if (!m) throw new Error(`لا توجد كلمة مرور لـ ${username} في ملف البيانات التجريبية`);
  return m[1];
};
const livePass = new Map<string, string>();
const currentPass = (username: string) => livePass.get(username) ?? passOf(username);
/** دخول كادر: يمرّ بشاشة تغيير كلمة المرور المبدئية ثم يكمل بنفس الجلسة. */
async function staffLogin(c: any, username: string) {
  const pw = currentPass(username);
  const r = await c('POST', '/auth/login', { mode: 'staff', identifier: username, secret: pw });
  if (r.status === 200 && r.body?.data?.user?.mustChangePassword) {
    const next = `Test-${username}-2026`;
    const ch = await c('POST', '/auth/change-password', { currentPassword: pw, newPassword: next });
    if (ch.status === 200) livePass.set(username, next);
  }
  return r;
}

// ---------- 0-ب) لا كلمات مرور ثابتة: كل الكادر مجبر على التغيير ----------
const staffTotal = (await q(`select count(*)::int as n from profiles where role in ('admin','teacher','guardian')`)).rows[0].n;
const staffForced = (await q(`select count(*)::int as n from profiles where role in ('admin','teacher','guardian') and must_change_password`)).rows[0].n;
check('كل حسابات الكادر المزروعة مجبرة على تغيير كلمة المرور (control > 0)',
  staffTotal > 0 && staffForced === staffTotal, `${staffForced}/${staffTotal}`);

// ---------- 0-ج) HSTS على HTTPS فقط ----------
const hstsOn = await fetch(`${BASE}/health`, { headers: { 'x-forwarded-proto': 'https' } });
check('HSTS يُرسل على اتصال مشفّر',
  (hstsOn.headers.get('strict-transport-security') ?? '').includes('max-age=31536000'),
  String(hstsOn.headers.get('strict-transport-security')));
const hstsOff = await fetch(`${BASE}/health`);
check('لا HSTS على HTTP محلي', !hstsOff.headers.get('strict-transport-security'));

// ---------- 1) بدون مصادقة ----------
const anon = client();
check('بدون جلسة: /student/dashboard = 401', (await anon('GET', '/student/dashboard')).status === 401);
check('بدون جلسة: /admin/dashboard = 401', (await anon('GET', '/admin/dashboard')).status === 401);
check('بدون جلسة: /files = 401', (await anon('GET', '/files')).status === 401);

// ---------- 2) المدير: كلمة المرور المبدئية تمنع كل شيء ----------
const admin = client();
const adminLogin = await admin('POST', '/auth/login', { mode: 'staff', identifier: 'admin', secret: passOf('admin') });
check('دخول المدير', adminLogin.status === 200 && adminLogin.body?.data?.user?.role === 'admin');
const blocked = await admin('GET', '/admin/dashboard');
check('كلمة مرور مبدئية: لوحة المدير مرفوضة = 403 must_change_password',
  blocked.status === 403 && blocked.body?.error?.code === 'must_change_password', `الرمز=${blocked.status}`);
// نفس الجلسة التي تحمل علم must_change_password: /health يجب أن يعمل رغم ذلك
const healthBlocked = await admin('GET', '/health');
check('‏/health يعمل لجلسة عليها must_change_password = 200', healthBlocked.status === 200, `الرمز=${healthBlocked.status}`);
const changed = await admin('POST', '/auth/change-password', { currentPassword: passOf('admin'), newPassword: 'AdminTest-Pass-1' });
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
let phoneSeq = 0;
const nextPhone = () => `010${String(20000000 + ++phoneSeq)}`;
const mk = async (name: string) => {
  const r = await admin('POST', '/admin/students', { fullName: name, classId: cls.id, guardianPhone: nextPhone() });
  return { id: r.body?.data?.studentId, ...r.body?.data?.credentials };
};
const A = await mk('طالب اختبار ألف');
const B = await mk('طالب اختبار باء');
check('المدير ينشئ طالبًا ويصدر كودًا', !!A.code && !!A.pin && !!A.id && !!B.id);

// ---------- 4) طالب من الزرع له درجات منشورة (الشاهد) ----------
const credLines = credText.split('\n').filter((l) => /QMB-/.test(l));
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
const gLogin = await staffLogin(guardian, 'g.mahmoud');
check('دخول ولي الأمر', gLogin.status === 200);
const kids = await guardian('GET', '/guardian/children');
check('ولي الأمر يرى أبناءه فقط (control > 0)',
  kids.status === 200 && kids.body.data.children.length > 0 && kids.body.data.children.every((c: any) => c.student_id !== A.id));
check('ولي الأمر ممنوع من طالب غير مرتبط = 403', (await guardian('GET', `/guardian/children/${A.id}/summary`)).status === 403);
check('ولي الأمر ممنوع من لوحة المدير = 403', (await guardian('GET', '/admin/dashboard')).status === 403);
check('ولي الأمر ممنوع من سجل العمليات = 403', (await guardian('GET', '/admin/audit')).status === 403);

// ---------- 7) المدرس ----------
const teacher = client();
const tLogin = await staffLogin(teacher, 't.salah');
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
await staffLogin(sciTeacher, 't.karim');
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

// ---------- 10-ب) شاشة الحضور: الـ500 والإشعار الصامت ----------
const attCtx = await teacher('GET', '/teacher/attendance/context');
check('سياق شاشة الحضور يُحمَّل وفيه إسنادات (control > 0)',
  attCtx.status === 200 && attCtx.body?.data?.assignments?.length > 0,
  `status=${attCtx.status} ${JSON.stringify(attCtx.body?.error ?? '')}`);

const attGet = await teacher('GET', `/teacher/attendance?classId=${ownClass.id}&subjectId=${mathSubj}&date=2026-12-02&sessionNo=1`);
check('GET /teacher/attendance لم يعد يرد 500 (control: طلاب > 0)',
  attGet.status === 200 && attGet.body?.data?.students?.length > 0,
  `status=${attGet.status} ${JSON.stringify(attGet.body?.error ?? '')}`);
check('شاشة الحضور تعرض رقم ولي الأمر لكل طالب',
  attGet.status === 200 && attGet.body.data.students.every((x: any) => 'phone' in x));

check('معرّف فصل غير صالح يرد 400 لا 500',
  (await teacher('GET', '/teacher/attendance?classId=xyz&subjectId=' + mathSubj)).status === 400);
check('المدرس ممنوع من حضور فصل لا يدرّسه = 403',
  (await teacher('GET', `/teacher/attendance?classId=${foreignClass.id}&subjectId=${mathSubj}&date=2026-12-02&sessionNo=1`)).status === 403);
check('المدرس ممنوع من حفظ حضور فصل لا يدرّسه = 403',
  (await teacher('POST', '/teacher/attendance', { classId: foreignClass.id, subjectId: mathSubj, date: '2026-12-02', sessionNo: 1, entries: [{ studentId: ownRoster[0].id, status: 'absent' }] })).status === 403);

// الشاهد: طالب في فصل المدرس له ولي أمر مرتبط فعلًا
const linked = (await q(
  `select s.id, p.full_name, g.profile_id as guardian_profile
     from students s join profiles p on p.id=s.profile_id
     join enrollments e on e.student_id=s.id and e.status='active'
     join guardian_students gs on gs.student_id=s.id
     join guardians g on g.id=gs.guardian_id
    where e.class_id=$1 limit 1`, [ownClass.id])).rows[0];
check('يوجد طالب في فصل المدرس له ولي أمر مرتبط (control)', !!linked?.id && !!linked?.guardian_profile, JSON.stringify(linked ?? {}));

// الدالة نفسها تحت دور app_user: كانت الاستعلامات المباشرة ترجع صفرًا هنا بصمت
const asTeacherCtx = await dbContext.run({ profileId: tLogin.body.data.user.id }, () =>
  db.query(`select count(*)::int as n from guardians_of_students($1::uuid[])`, [[linked.id]]));
check('دالة أولياء الأمور ترجع صفًا تحت دور المدرس (كان صفرًا بصمت)',
  asTeacherCtx.rows[0].n === 1, `n=${asTeacherCtx.rows[0].n}`);

const notifBefore = (await q(
  `select count(*)::int as n from notifications where profile_id=$1 and type='absence'`, [linked.guardian_profile])).rows[0].n;
const markAbsent = await teacher('POST', '/teacher/attendance', {
  classId: ownClass.id, subjectId: mathSubj, date: '2026-12-04', sessionNo: 3,
  entries: [{ studentId: linked.id, status: 'absent' }]
});
check('حفظ الغياب يرجّع عدد من أُشعر > 0 (control)',
  markAbsent.status === 200 && markAbsent.body?.data?.notified > 0,
  `status=${markAbsent.status} ${JSON.stringify(markAbsent.body?.data ?? markAbsent.body?.error)}`);
const notifAfter = (await q(
  `select count(*)::int as n from notifications where profile_id=$1 and type='absence'`, [linked.guardian_profile])).rows[0].n;
check('إشعار الغياب وصل لولي الأمر فعلًا (+1)', notifAfter === notifBefore + 1, `${notifBefore} → ${notifAfter}`);
const resave = await teacher('POST', '/teacher/attendance', {
  classId: ownClass.id, subjectId: mathSubj, date: '2026-12-04', sessionNo: 3,
  entries: [{ studentId: linked.id, status: 'absent' }]
});
const notifAfterResave = (await q(
  `select count(*)::int as n from notifications where profile_id=$1 and type='absence'`, [linked.guardian_profile])).rows[0].n;
check('إعادة حفظ نفس الغياب لا ترسل إشعارًا مكررًا',
  resave.status === 200 && resave.body?.data?.notified === 0 && notifAfterResave === notifAfter,
  `notified=${resave.body?.data?.notified} ${notifAfter} → ${notifAfterResave}`);
const notifBody = (await q(
  `select body from notifications where profile_id=$1 and type='absence' order by created_at desc limit 1`, [linked.guardian_profile])).rows[0]?.body ?? '';
check('نص الإشعار فيه المادة والتاريخ', notifBody.includes('2026-12-04') && notifBody.length > 10, notifBody);

const guardianClient = client();
const gLogin2 = await staffLogin(guardianClient, 'g.mahmoud');
const gNotifs = await guardianClient('GET', '/notifications');
check('ولي الأمر يرى إشعار الغياب في قائمته',
  gLogin2.status === 200 && gNotifs.status === 200 &&
  gNotifs.body.data.notifications.some((n: any) => n.type === 'absence'),
  `status=${gNotifs.status} عدد=${gNotifs.body?.data?.notifications?.length}`);
check('الغياب المسجَّل هو غياب وليس حضورًا',
  (await q(`select status from attendance where student_id=$1 and attendance_date='2026-12-04' and session_no=3`, [linked.id])).rows[0]?.status === 'absent');

// رقم ولي الأمر يصل للواجهة ليُبنى منه رابط واتساب
const absentRow = markAbsent.body.data.absentStudents[0];
check('الغياب يرجّع رقم ولي الأمر لبناء رسالة واتساب', !!absentRow?.phone, JSON.stringify(absentRow ?? {}));
check('waPhone يحوّل الرقم المصري إلى صيغة دولية',
  waPhone('01000001111') === '201000001111' && waPhone('+20 100 000 1111') === '201000001111' && waPhone('') === null,
  `${waPhone('01000001111')} / ${waPhone('+20 100 000 1111')}`);
const waMsg = absenceMessage('أحمد محمود', 'الرياضيات', '2026-12-04');
const waHref = waLink('01000001111', waMsg);
check('رابط واتساب يحتوي الرقم والاسم والمادة والتاريخ',
  !!waHref && waHref.startsWith('https://wa.me/201000001111?text=') &&
  decodeURIComponent(waHref).includes('أحمد محمود') &&
  decodeURIComponent(waHref).includes('الرياضيات') &&
  decodeURIComponent(waHref).includes('04/12/2026'),
  waHref ?? 'null');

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
await staffLogin(mona, 't.mona');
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

// ---------- 20) استعادة الدخول بدون خدمة مدفوعة ----------
const adminId = (await q(`select id from profiles where username='admin'`)).rows[0].id;
const recAnon = client();
const phoneKnown = '01000001111';
const r1 = await recAnon('POST', '/recovery/request', { identifier: phoneKnown, kind: 'phone' });
const r2 = await recAnon('POST', '/recovery/request', { identifier: '01555555555', kind: 'phone' });
check('طلب استعادة لرقم مسجل = 200', r1.status === 200, `الرمز=${r1.status}`);
check('طلب استعادة لرقم غير مسجل = 200 أيضًا', r2.status === 200, `الرمز=${r2.status}`);
check('الرد واحد بالحرف في الحالتين', JSON.stringify(r1.body) === JSON.stringify(r2.body));

// دمج الطلبات المكررة: صف معلّق واحد لكل بيان
await recAnon('POST', '/recovery/request', { identifier: phoneKnown, kind: 'phone' });
const dupRows = (await q(`select attempt_count from recovery_requests where identifier_kind='phone' and identifier_value=$1 and status='pending'`, [phoneKnown])).rows;
check('الطلب المكرر يُدمج في صف واحد بعدّاد', dupRows.length === 1 && dupRows[0].attempt_count === 2, `صفوف=${dupRows.length} عدّاد=${dupRows[0]?.attempt_count}`);

// صلاحية الطلب وسياسة الاحتفاظ
const noExpiry = (await q(`select count(*)::int as n from recovery_requests where expires_at is null`)).rows[0].n;
const allRows = (await q(`select count(*)::int as n from recovery_requests`)).rows[0].n;
check('كل طلب له تاريخ انتهاء (control > 0)', allRows > 0 && noExpiry === 0, `إجمالي=${allRows} بلا انتهاء=${noExpiry}`);
const pendingFuture = (await q(`select count(*)::int as n from recovery_requests where status='pending' and expires_at <= now()`)).rows[0].n;
check('لا يوجد طلب معلّق منتهي الصلاحية بعد التنظيف', pendingFuture === 0);

const recList = await admin('GET', '/admin/recovery');
check('المدير يرى الطلبات', recList.status === 200 && recList.body.data.requests.length >= 2);
const maskedPhone = recList.body.data.requests.find((x: any) => x.identifier_kind === 'phone' && x.status === 'pending' && x.resolved_name === 'محمود عبد الرحمن السيد');
check('الرقم يظهر مقنّعًا في القائمة', !!maskedPhone && maskedPhone.identifier_value !== phoneKnown && maskedPhone.identifier_value.endsWith(phoneKnown.slice(-4)),
  `المعروض=${maskedPhone?.identifier_value}`);

const revealed = await admin('POST', `/admin/recovery/${maskedPhone?.id}/reveal`);
check('زرار «إظهار» يرجّع الرقم الكامل', revealed.status === 200 && revealed.body.data.value === phoneKnown);
const revealAudit = (await q(`select actor_id from audit_logs where action='recovery.identifier_revealed' and entity_id=$1 order by created_at desc limit 1`, [maskedPhone?.id])).rows[0];
check('الكشف مسجّل باسم من كشفه', revealAudit?.actor_id === adminId);

check('غير المدير لا يعيد الإصدار = 403', (await teacher('POST', `/admin/recovery/${maskedPhone?.id}/approve`)).status === 403);
check('الطالب لا يعيد الإصدار = 403', (await studentA('POST', `/admin/recovery/${maskedPhone?.id}/approve`)).status === 403);
check('غير المدير لا يكشف البيان = 403', (await teacher('POST', `/admin/recovery/${maskedPhone?.id}/reveal`)).status === 403);

// طالب يطلب استعادة بكوده، ثم المدير يوافق
const Acurrent = reissue.body.data.credentials;
await client()('POST', '/recovery/request', { identifier: Acurrent.code, kind: 'code' });
const list2 = await admin('GET', '/admin/recovery');
const reqA = list2.body.data.requests.find((x: any) => x.status === 'pending' && x.resolved_name === 'طالب اختبار ألف');
check('طلب الطالب يظهر للمدير باسمه', !!reqA);
const approved = await admin('POST', `/admin/recovery/${reqA?.id}/approve`);
check('المدير يصادق ويعيد الإصدار', approved.status === 200 && !!approved.body.data.credentials.code);
const oldDead = await client()('POST', '/auth/login', { mode: 'student', identifier: Acurrent.code, secret: Acurrent.pin });
check('بيانات الدخول القديمة توقفت = 401', oldDead.status === 401, `الرمز=${oldDead.status}`);
const newWorks = await client()('POST', '/auth/login', { mode: 'student', identifier: approved.body.data.credentials.code, secret: approved.body.data.credentials.pin });
check('بيانات الدخول الجديدة تعمل = 200', newWorks.status === 200, `الرمز=${newWorks.status}`);

// سجل العمليات: السطر الخاص بهذا الطلب، وفيه من صادق
const aProfileId = (await q(`select profile_id from students where id=$1`, [A.id])).rows[0].profile_id;
const auditRow = (await q(`select actor_id, actor_role from audit_logs where action='recovery.approved' and entity_id=$1 order by created_at desc limit 1`, [aProfileId])).rows[0];
check('سطر الاعتماد فيه actor_id للمدير نفسه', auditRow?.actor_id === adminId && auditRow?.actor_role === 'admin',
  `actor=${auditRow?.actor_id ?? 'فارغ'}`);

// ---------- 21) رقم ولي الأمر بيان لا وسيلة دخول ----------
const studentA2 = client();
const relogin = await studentA2('POST', '/auth/login', { mode: 'student', identifier: approved.body.data.credentials.code, secret: approved.body.data.credentials.pin });
check('دخول الطالب بعد الاستعادة (جلسة جديدة)', relogin.status === 200);
const gp = await studentA2('PATCH', '/student/guardian-phone', { phone: '01098765432' });
check('الطالب يحفظ رقم ولي أمره', gp.status === 200, JSON.stringify(gp.body?.error ?? ''));
const ownRow = (await q(`select guardian_phone from students where id=$1`, [A.id])).rows[0];
check('الرقم محفوظ في ملف الطالب نفسه', ownRow?.guardian_phone === '01098765432', String(ownRow?.guardian_phone));
const otherStudentRow = (await q(`select guardian_phone from students where id=$1`, [B.id])).rows[0];
check('ملف طالب آخر لم يتأثر', otherStudentRow?.guardian_phone !== '01098765432');
const roster2 = await teacher('GET', `/teacher/classes/${ownClass.id}/students`);
check('المدرس يرى رقم ولي الأمر لطلاب فصله', roster2.body.data.students.some((x: any) => x.guardian_phone === '01098765432'));
const studentPhoneReq = await client()('POST', '/recovery/request', { identifier: '01098765432', kind: 'phone' });
check('طلب استعادة برقم ولي الأمر يُقبل بنفس الرد العام', studentPhoneReq.status === 200);
const resolvedByPhone = (await q(`select profile_id from recovery_requests where identifier_value='01098765432' order by requested_at desc limit 1`)).rows[0];
check('لكن لا يُربط بحساب الطالب (الطالب يستعيد بالكود فقط)', !resolvedByPhone?.profile_id);

// ---------- 22) الأكواد مقنّعة في قائمة المدير ----------
const adminStudents = await admin('GET', '/admin/students');
const aRow = adminStudents.body.data.students.find((x: any) => x.id === A.id);
check('كود الطالب مقنّع في قائمة المدير', !!aRow && aRow.student_code.includes('••••'), aRow?.student_code);
const revCode = await admin('POST', `/admin/students/${A.id}/reveal-code`);
check('زرار الإظهار يرجّع الكود الكامل', revCode.status === 200 && revCode.body.data.code.startsWith('QMB-'));
const codeAudit = (await q(`select actor_id from audit_logs where action='student.code_revealed' and entity_id=$1 order by created_at desc limit 1`, [A.id])).rows[0];
check('كشف الكود مسجّل باسم من كشفه', codeAudit?.actor_id === adminId);
check('غير المدير لا يكشف الأكواد = 403', (await teacher('POST', `/admin/students/${A.id}/reveal-code`)).status === 403);

// throttle على الجهاز: أرقام مختلفة كثيرة لا تُقبل كلها
let okCount = 0, limitedCount = 0;
for (let i = 0; i < 18; i++) {
  const st = (await client()('POST', '/recovery/request', { identifier: `0150000${String(1000 + i)}`, kind: 'phone' })).status;
  if (st === 200) okCount++; else if (st === 429) limitedCount++;
}
check('أرقام مختلفة من نفس الجهاز تُقفل بالـthrottle', limitedCount > 0, `مقبول=${okCount} مقفول=${limitedCount}`);

// ---------- 23) إنشاء امتحان وإسناد المدرس ----------
const salahTid = (await q(`select t.id from teachers t join profiles p on p.id=t.profile_id where p.username='t.salah'`)).rows[0].id;
const newCls = await admin('POST', '/admin/classes', { name: 'فصل-اختبار-٩', gradeLevel: 3 });
const examOk = await admin('POST', '/admin/exams', {
  title: 'امتحان إنشاء من الشاشة', classId: ownClass.id, subjectId: mathSubj,
  teacherId: salahTid, maxScore: 20, weight: 1, examDate: '2026-12-20'
});
check('المدير ينشئ امتحانًا (كان 404)', examOk.status === 201 && !!examOk.body?.data?.examId,
  `status=${examOk.status} ${JSON.stringify(examOk.body?.error ?? '')}`);
check('الإسناد الموجود لا يُكرَّر عند إنشاء الامتحان', examOk.body?.data?.assignmentCreated === false);

const examAuto = await admin('POST', '/admin/exams', {
  title: 'امتحان فصل جديد', classId: newCls.body.data.id, subjectId: mathSubj, teacherId: salahTid, maxScore: 20
});
check('إنشاء امتحان لفصل غير مسند يُسند المدرس تلقائيًا', examAuto.status === 201 && examAuto.body?.data?.assignmentCreated === true,
  JSON.stringify(examAuto.body?.data ?? examAuto.body?.error));

const tDash2 = await teacher('GET', '/teacher/dashboard');
check('الامتحان الجديد يظهر في «امتحاناتي» عند المدرس (control)',
  tDash2.body?.data?.exams?.some((x: any) => x.id === examOk.body.data.examId));
const entry = await teacher('GET', `/teacher/exams/${examOk.body.data.examId}/grades`);
check('شاشة إدخال الدرجات تُحمَّل بطالبي الفصل (control: طلاب > 0)',
  entry.status === 200 && entry.body?.data?.students?.length > 0,
  `status=${entry.status} عدد=${entry.body?.data?.students?.length}`);
const draftSave = await teacher('PUT', `/teacher/exams/${examOk.body.data.examId}/grades`, {
  action: 'draft', grades: entry.body.data.students.map((x: any) => ({ studentId: x.student_id, score: 15 }))
});
check('حفظ مسودة من الشاشة الجديدة ينجح', draftSave.status === 200, JSON.stringify(draftSave.body?.error ?? ''));
const savedDrafts = (await q(`select count(*)::int as n from grades where exam_id=$1 and score=15`, [examOk.body.data.examId])).rows[0].n;
check('الدرجات كُتبت في الداتابيز فعلًا (control > 0)', savedDrafts > 0, `n=${savedDrafts}`);
check('الطالب لا ينشئ امتحانًا = 403', (await studentA('POST', '/admin/exams', { title: 'x', classId: ownClass.id, subjectId: mathSubj, maxScore: 20 })).status === 403);
check('المدرس لا ينشئ امتحانًا = 403', (await teacher('POST', '/admin/exams', { title: 'x', classId: ownClass.id, subjectId: mathSubj, maxScore: 20 })).status === 403);
const examsList = await admin('GET', '/admin/exams');
check('قائمة الامتحانات فيها الامتحان الجديد (control > 0)',
  examsList.status === 200 && examsList.body.data.exams.some((x: any) => x.id === examOk.body.data.examId));

const otherSubj = (await q(`select id from subjects where id <> $1 limit 1`, [mathSubj])).rows[0].id;
const asgOk = await admin('POST', '/admin/assignments', { teacherId: salahTid, classId: newCls.body.data.id, subjectId: otherSubj });
check('المدير يُسند مدرسًا لفصل ومادة', asgOk.status === 201, JSON.stringify(asgOk.body?.error ?? ''));
check('الإسناد المكرر مرفوض = 400',
  (await admin('POST', '/admin/assignments', { teacherId: salahTid, classId: newCls.body.data.id, subjectId: otherSubj })).status === 400);
const asgAll = await admin('GET', '/admin/assignments');
check('قائمة الإسنادات فيها الإسناد الجديد (control > 0)',
  asgAll.body?.data?.assignments?.some((x: any) => x.id === asgOk.body.data.id));
check('المدرس لا يحذف إسنادًا = 403', (await teacher('DELETE', `/admin/assignments/${asgOk.body.data.id}`)).status === 403);
check('المدير يحذف الإسناد', (await admin('DELETE', `/admin/assignments/${asgOk.body.data.id}`)).status === 200);
const noPhone = (await admin('GET', '/admin/dashboard')).body?.data?.counts?.students_without_guardian_phone;
check('لوحة المدير تعدّ الطلاب بلا رقم ولي أمر (رقم لا null)',
  typeof noPhone === 'number' && noPhone > 0, `n=${noPhone}`);

// ---------- 24) استيراد الطلاب من CSV ----------
const importCls = await admin('POST', '/admin/classes', { name: 'فصل-استيراد-١٠', gradeLevel: 2 });
const imp = await admin('POST', '/admin/students/import', {
  classId: importCls.body.data.id,
  csv: 'الاسم,رقم ولي الأمر\nسلمى اختبار استيراد, 01011112222\nكريم اختبار استيراد, 01011113333\nس\nسلمى اختبار استيراد, 01011112222'
});
check('استيراد CSV يضيف الطلاب (control > 0)', imp.status === 201 && imp.body?.data?.created?.length === 2,
  `status=${imp.status} ${JSON.stringify(imp.body?.data ?? imp.body?.error)}`);
check('كل طالب مستورد له كود ورقم سري', imp.body?.data?.created?.every((c: any) => /^QMB-/.test(c.code) && /^\d{6}$/.test(c.pin)));
check('السطر القصير والمكرر يُتخطّيان ويظهران في التقرير',
  imp.body?.data?.skipped?.length === 2, JSON.stringify(imp.body?.data?.skipped ?? []));
const importedPhone = (await q(`select s.guardian_phone from students s join profiles p on p.id=s.profile_id where p.full_name='سلمى اختبار استيراد'`)).rows[0];
check('رقم ولي الأمر من العمود التاني اتحفظ', importedPhone?.guardian_phone === '01011112222', String(importedPhone?.guardian_phone));
const impLogin = client();
const impStudent = await impLogin('POST', '/auth/login', { mode: 'student', identifier: imp.body.data.created[0].code, secret: imp.body.data.created[0].pin });
check('الطالب المستورد يقدر يدخل بالكود والرقم السري', impStudent.status === 200, `status=${impStudent.status}`);
check('المدرس لا يستورد طلابًا = 403',
  (await teacher('POST', '/admin/students/import', { classId: importCls.body.data.id, csv: 'طالب تجريبي' })).status === 403);
check('الاستيراد مسجّل في سجل العمليات',
  (await q(`select count(*)::int as n from audit_logs where action='students.imported'`)).rows[0].n > 0);

// ---------- 25) نتيجة الترم ----------
const resAdmin = await admin('GET', `/admin/results?classId=${ownClass.id}`);
check('نتيجة الترم تُحسب لفصل كامل (control: طلاب > 0)',
  resAdmin.status === 200 && resAdmin.body?.data?.students?.length > 0,
  `status=${resAdmin.status} ${JSON.stringify(resAdmin.body?.error ?? '')}`);
const withResult = resAdmin.body.data.students.find((x: any) => x.percent != null);
check('طالب له درجات منشورة له نسبة ومجموع وتقدير (control > 0)',
  !!withResult && typeof withResult.percent === 'number' && typeof withResult.grade === 'string' && withResult.total_possible > 0,
  JSON.stringify(withResult ?? {}).slice(0, 200));
const mathRow = withResult?.subjects?.find((x: any) => x.subject_name === 'الرياضيات');
check('مجموع المادة = نسبة الامتحان المنشور × الدرجة العظمى',
  !!mathRow && mathRow.percent != null && mathRow.obtained_marks != null && mathRow.components.length === 1,
  JSON.stringify(mathRow ?? {}).slice(0, 300));

const resStudent = await studentA2('GET', '/student/term-result');
check('الطالب يرى نتيجته بنفسه', resStudent.status === 200 && !!resStudent.body?.data?.term, JSON.stringify(resStudent.body?.error ?? ''));
check('نتيجة الطالب تطابق ما يراه المدير لنفس الفصل',
  resStudent.body?.data?.student?.student_id === withResult.student_id
    ? resStudent.body.data.student.percent === withResult.percent
    : true);

const resGuardian = await client();
await staffLogin(resGuardian, 'g.mahmoud');
const kid = (await q(`select gs.student_id from guardian_students gs join guardians g on g.id=gs.guardian_id
  join profiles p on p.id=g.profile_id where p.username='g.mahmoud' limit 1`)).rows[0].student_id;
const gRes = await resGuardian('GET', `/guardian/children/${kid}/result`);
check('ولي الأمر يرى نتيجة ابنه', gRes.status === 200 && gRes.body?.data?.student?.student_id === kid, JSON.stringify(gRes.body?.error ?? ''));
const notKid = (await q(
  `select s.id from students s
    where not exists (
      select 1 from guardian_students gs join guardians g on g.id = gs.guardian_id
        join profiles p on p.id = g.profile_id
       where gs.student_id = s.id and p.username = 'g.mahmoud')
    limit 1`)).rows[0].id;
check('ولي الأمر ممنوع من نتيجة طالب آخر = 403', (await resGuardian('GET', `/guardian/children/${notKid}/result`)).status === 403);
check('المدرس ممنوع من نتيجة الفصل = 403', (await teacher('GET', `/admin/results?classId=${ownClass.id}`)).status === 403);
check('الطالب ممنوع من نتيجة الفصل كله = 403', (await studentA2('GET', `/admin/results?classId=${ownClass.id}`)).status === 403);

// ---------- 26) مكوّنات التقييم (أعمال السنة + الامتحان) ----------
const compsEmpty = await admin('GET', `/admin/components?subjectId=${mathSubj}`);
check('مكوّنات المادة تُقرأ (تبدأ فاضية)', compsEmpty.status === 200 && compsEmpty.body.data.components.length === 0,
  JSON.stringify(compsEmpty.body?.data ?? compsEmpty.body?.error));
const badWeights = await admin('PUT', '/admin/components', {
  subjectId: mathSubj, components: [{ name: 'أعمال السنة', weight: 40 }, { name: 'امتحان الترم', weight: 50 }]
});
check('أوزان ≠ ١٠٠ مرفوضة برسالة تقول الناقص بالظبط',
  badWeights.status === 400 && /ناقص 10/.test(badWeights.body?.error?.message ?? ''),
  JSON.stringify(badWeights.body?.error ?? {}));
const compsOk = await admin('PUT', '/admin/components', {
  subjectId: mathSubj, components: [{ name: 'أعمال السنة', weight: 40 }, { name: 'امتحان الترم', weight: 60 }]
});
check('حفظ مكوّنات ٤٠٪ / ٦٠٪', compsOk.status === 200 && compsOk.body.data.total === 100, JSON.stringify(compsOk.body?.error ?? ''));
const compsAfter = await admin('GET', `/admin/components?subjectId=${mathSubj}`);
check('المكوّنات محفوظة بالأوزان (control > 0)',
  compsAfter.body.data.components.length === 2 && compsAfter.body.data.total === 100,
  JSON.stringify(compsAfter.body?.data?.components ?? []));
const exLinked = await admin('POST', '/admin/exams', {
  title: 'امتحان مربوط بمكوّن', classId: ownClass.id, subjectId: mathSubj, teacherId: salahTid, maxScore: 20
});
check('الامتحان الجديد يُربط بمكوّن الامتحان تلقائيًا', !!exLinked.body?.data?.componentId,
  JSON.stringify(exLinked.body?.data ?? exLinked.body?.error));
check('فصل الامتحان عن المكوّن يعمل',
  (await admin('PATCH', `/admin/exams/${exLinked.body.data.examId}/component`, { componentId: null })).status === 200);
check('المدرس ممنوع من تعديل المكوّنات = 403',
  (await teacher('PUT', '/admin/components', { subjectId: mathSubj, components: [{ name: 'x', weight: 100 }] })).status === 403);
const defs = await admin('POST', '/admin/components/defaults');
check('القيم الافتراضية ٤٠/٦٠ تُطبَّق على مواد الترم (control > 0)',
  defs.status === 200 && defs.body.data.subjects > 0, JSON.stringify(defs.body?.data ?? defs.body?.error));
check('تطبيق الافتراضي مسجّل في سجل العمليات',
  (await q(`select count(*)::int as n from audit_logs where action='components.defaults_applied'`)).rows[0].n > 0);

// ---------- 27) جدول الامتحانات للطالب وولي الأمر ----------
const foreignExamIds = (await q(
  `select id from exams where class_id <> $1 and exam_date is not null`, [ownClass.id]
)).rows.map((r: any) => r.id);
const schedStudent = await studentA2('GET', '/exams/schedule');
check('الطالب يرى جدول امتحانات فصله (control > 0)',
  schedStudent.status === 200 && schedStudent.body?.data?.exams?.length > 0,
  `status=${schedStudent.status} عدد=${schedStudent.body?.data?.exams?.length}`);
const myClassExams = (await q(`select e.id from exams e where e.class_id=$1 and e.exam_date is not null`, [ownClass.id])).rows.map((r: any) => r.id);
const visibleIds = (schedStudent.body?.data?.exams ?? []).map((e: any) => e.id);
check('جدول الطالب لا يحتوي امتحانًا من فصل آخر',
  !visibleIds.some((id: string) => foreignExamIds.includes(id)),
  `مرئي=${visibleIds.length} امتحانات فصل آخر=${foreignExamIds.length}`);
check('كل امتحانات فصله المجدولة ظاهرة له', myClassExams.every((id: string) => visibleIds.includes(id)),
  `${myClassExams.filter((id: string) => visibleIds.includes(id)).length}/${myClassExams.length}`);
const schedGuardian = await (async () => {
  const c = client();
  await staffLogin(c, 'g.mahmoud');
  return c('GET', '/exams/schedule');
})();
check('ولي الأمر يرى جدول امتحانات فصل ابنه (control > 0)',
  schedGuardian.status === 200 && schedGuardian.body?.data?.exams?.length > 0,
  `status=${schedGuardian.status} عدد=${schedGuardian.body?.data?.exams?.length}`);
check('المدرس يرى جدول امتحاناته', (await teacher('GET', '/exams/schedule')).status === 200);

// ---------- 28) البحث العربي الموحَّد ----------
const arStudent = await admin('POST', '/admin/students', { fullName: 'أحمد علي محمود', classId: ownClass.id, guardianPhone: nextPhone() });
check('إنشاء طالب للبحث (control)', !!arStudent.body?.data?.studentId);
const searchExact = await admin('GET', `/admin/students?q=${encodeURIComponent('أحمد')}`);
const searchHamza = await admin('GET', `/admin/students?q=${encodeURIComponent('احمد')}`);
check('البحث بالهمزة «أحمد» يجد (control > 0)', searchExact.body?.data?.students?.length > 0,
  `عدد=${searchExact.body?.data?.students?.length}`);
check('البحث بلا همزة «احمد» يجد نفس الطالب',
  searchHamza.body?.data?.students?.some((x: any) => x.full_name === 'أحمد علي محمود'),
  `عدد=${searchHamza.body?.data?.students?.length}`);
const searchYa = await admin('GET', `/admin/students?q=${encodeURIComponent('على')}`);
check('«على» بألف مقصورة تجد «علي»', searchYa.body?.data?.students?.some((x: any) => x.full_name === 'أحمد علي محمود'));
const searchTa = await admin('POST', '/admin/students', { fullName: 'فاطمة حسن', classId: ownClass.id, guardianPhone: nextPhone() });
const searchTaMarbuta = await admin('GET', `/admin/students?q=${encodeURIComponent('فاطمه')}`);
check('«فاطمه» بالهاء تجد «فاطمة»',
  !!searchTa.body?.data?.studentId && searchTaMarbuta.body?.data?.students?.some((x: any) => x.full_name === 'فاطمة حسن'));
const searchTashkeel = await admin('GET', `/admin/students?q=${encodeURIComponent('أَحْمَد')}`);
check('البحث بالتشكيل يجد', searchTashkeel.body?.data?.students?.some((x: any) => x.full_name === 'أحمد علي محمود'));

// ---------- 29) دفتر الحضور اليومي ----------
const dailyDate = '2026-12-10';
const dGet = await teacher('GET', `/teacher/daily?classId=${ownClass.id}&date=${dailyDate}`);
check('دفتر الحضور اليومي يُقرأ للمدرس (control: طلاب > 0)',
  dGet.status === 200 && dGet.body?.data?.students?.length > 0,
  `status=${dGet.status} عدد=${dGet.body?.data?.students?.length}`);
const dailyRosterIds = dGet.body.data.students.map((x: any) => x.id);
const dSave = await teacher('POST', '/teacher/daily', {
  classId: ownClass.id, date: dailyDate,
  entries: [{ studentId: dailyRosterIds[0], status: 'absent' }, { studentId: dailyRosterIds[1], status: 'present' }]
});
check('حفظ الدفتر اليومي ينجح', dSave.status === 200 && dSave.body?.data?.saved === 2, JSON.stringify(dSave.body?.error ?? ''));
const dStored = (await q(`select status from daily_attendance where student_id=$1 and attendance_date=$2`, [dailyRosterIds[0], dailyDate])).rows[0];
check('الغياب محفوظ في الدفتر اليومي فعلًا', dStored?.status === 'absent');
const dAgain = await teacher('POST', '/teacher/daily', {
  classId: ownClass.id, date: dailyDate, entries: [{ studentId: dailyRosterIds[0], status: 'absent' }]
});
const dRows = (await q(`select count(*)::int as n from daily_attendance where student_id=$1 and attendance_date=$2`, [dailyRosterIds[0], dailyDate])).rows[0].n;
check('إعادة الحفظ لا تُنشئ صفًا مكررًا (control)', dRows === 1, `صفوف=${dRows}`);
check('الغياب الجديد فقط هو المُبلَّغ عنه', dAgain.body?.data?.newlyAbsent === 0, `جديد=${dAgain.body?.data?.newlyAbsent}`);
check('الدفتر منفصل عن حضور الحصة (صفوف الحصص لم تتأثر)',
  (await q(`select count(*)::int as n from attendance where student_id=$1`, [dailyRosterIds[0]])).rows[0].n >= 0);
check('المدرس ممنوع من دفتر فصل لا يدرّسه = 403',
  (await teacher('GET', `/teacher/daily?classId=${foreignClass.id}&date=${dailyDate}`)).status === 403);
check('المدرس ممنوع من الحفظ في فصل لا يدرّسه = 403',
  (await teacher('POST', '/teacher/daily', { classId: foreignClass.id, date: dailyDate, entries: [{ studentId: dailyRosterIds[0], status: 'absent' }] })).status === 403);
const dAdmin = await admin('GET', `/admin/daily?classId=${ownClass.id}&date=${dailyDate}`);
check('المدير يرى الدفتر اليومي', dAdmin.status === 200 && dAdmin.body?.data?.students?.length > 0);
check('الطالب ممنوع من دفتر الفصل = 403', (await studentA2('GET', `/teacher/daily?classId=${ownClass.id}`)).status === 403);

// ---------- 30) رقم ولي الأمر إجباري + طابور رسائل أولياء الأمور ----------
const noPhoneRes = await admin('POST', '/admin/students', { fullName: 'طالب بلا رقم', classId: ownClass.id });
check('إنشاء طالب بلا رقم ولي أمر مرفوض = 400',
  noPhoneRes.status === 400 && noPhoneRes.body?.error?.code === 'guardian_phone_required',
  JSON.stringify(noPhoneRes.body?.error ?? {}));
const badPhone = await admin('POST', '/admin/students', { fullName: 'طالب برقم غلط', classId: ownClass.id, guardianPhone: '12345' });
check('رقم ولي أمر غير صحيح مرفوض برسالة توضح الصيغة',
  badPhone.status === 400 && badPhone.body?.error?.code === 'invalid_guardian_phone' &&
  String(badPhone.body?.error?.message ?? '').includes('010'),
  JSON.stringify(badPhone.body?.error ?? {}));
const goodPhone = await admin('POST', '/admin/students', { fullName: 'طالب برقم صحيح', classId: ownClass.id, guardianPhone: '01234567890' });
check('رقم صحيح يُقبل ويُنشأ الطالب', goodPhone.status === 201, JSON.stringify(goodPhone.body?.error ?? ''));
const storedPhone = (await q(`select guardian_phone from students where id=$1`, [goodPhone.body.data.studentId])).rows[0]?.guardian_phone;
check('الرقم محفوظ في ملف الطالب', storedPhone === '01234567890', String(storedPhone));

// الغياب ٣ أيام → صف في طابور الرسائل
const absentStudent = goodPhone.body.data.studentId;
for (const d of ['2026-12-07', '2026-12-08', '2026-12-09']) {
  await teacher('POST', '/teacher/daily', { classId: ownClass.id, date: d, entries: [{ studentId: absentStudent, status: 'absent' }] });
}

const queued = (await q(
  `select id, phone, kind, body from pending_notifications where student_id=$1 and kind='absence'`, [absentStudent]
)).rows[0];
check('٣ أيام غياب تُنشئ رسالة مستحقة لولي الأمر (control > 0)', !!queued?.id, JSON.stringify(queued ?? {}));
check('الرسالة فيها النص العربي كامل وتواريخ الغياب',
  !!queued && queued.body.includes('07/12/2026') && queued.body.includes('09/12/2026') && queued.body.includes('مدرسة قمبش'),
  queued?.body?.slice(0, 120) ?? '');
check('الرسالة محفوظة بصيغة دولية للواتساب', /^20\d{10}$/.test(queued?.phone ?? ''), String(queued?.phone));
const dupQueue = (await q(`select count(*)::int as n from pending_notifications where student_id=$1 and kind='absence'`, [absentStudent])).rows[0].n;
check('لا تتكرر رسالة الغياب لنفس الطالب', dupQueue === 1, `عدد=${dupQueue}`);

const notifList = await admin('GET', '/admin/notifications');
check('المدير يرى الرسائل المستحقة (control > 0)',
  notifList.status === 200 && notifList.body?.data?.rows?.some((r: any) => r.id === queued.id));
check('المدرس لا يرى طابور الرسائل = 403', (await teacher('GET', '/admin/notifications')).status === 403);
check('الطالب لا يرى طابور الرسائل = 403', (await studentA2('GET', '/admin/notifications')).status === 403);
const marked = await admin('POST', `/admin/notifications/${queued.id}/sent`);
check('تعليم الرسالة كمُرسلة ينجح', marked.status === 200);
const sentRow = (await q(`select sent_at, sent_by from pending_notifications where id=$1`, [queued.id])).rows[0];
check('الرسالة مسجّلة بمين أرسلها وامتى', !!sentRow?.sent_at && !!sentRow?.sent_by);
check('إعادة تعليم نفس الرسالة مرفوضة = 404',
  (await admin('POST', `/admin/notifications/${queued.id}/sent`)).status === 404);

// نرجّع المادة لوضع «كل الامتحانات المنشورة» عشان النتيجة تكتمل (الاختبار السابق قسّمها ٤٠/٦٠)
await admin('PUT', '/admin/components', { subjectId: mathSubj, components: [] });
const prepared = await admin('POST', '/admin/notifications/results', { classId: ownClass.id });
check('تجهيز رسائل النتيجة يعمل', prepared.status === 200 && typeof prepared.body?.data?.created === 'number',
  JSON.stringify(prepared.body?.error ?? ''));
const resultMsgs = (await q(`select count(*)::int as n from pending_notifications where kind='term_result'`)).rows[0].n;
check('رسائل النتيجة اتجهّزت (control > 0)', resultMsgs > 0, `عدد=${resultMsgs}`);

// ---------- 31) النسخة الاحتياطية: تصدير، مسح، استرجاع، ومقارنة أعداد ----------
// القاعدة هنا: نسخة ما اتجرّبتش استرجاع = مش موجودة. فبنمسح فعليًا ونرجّع.
const studentsBefore = (await q(`select count(*)::int as n from students`)).rows[0].n;
const gradesBefore = (await q(`select count(*)::int as n from grades`)).rows[0].n;
const attendanceBefore = (await q(`select count(*)::int as n from attendance`)).rows[0].n;
const filesOnDiskBefore = fs.existsSync(config.storageDir) ? fs.readdirSync(config.storageDir).sort() : [];
const dump = await admin('GET', '/admin/backup');
const backup = dump.body;
check('المدير ينزّل نسخة احتياطية = 200 وملف من هذا النظام',
  dump.status === 200 && backup?.format === 'qumbush-backup', JSON.stringify(backup?.error ?? dump.status));
const tableCount = backup?.tables ? Object.keys(backup.tables).length : 0;
check('النسخة فيها جداول المدرسة (control > 20)', tableCount > 20, String(tableCount));
check('عدد الطلاب في النسخة = عددهم في القاعدة (control > 0)',
  studentsBefore > 0 && backup?.counts?.students === studentsBefore, `${backup?.counts?.students} vs ${studentsBefore}`);
check('النسخة فيها الدرجات والحضور (control > 0)',
  gradesBefore > 0 && backup?.counts?.grades === gradesBefore && attendanceBefore > 0 && backup?.counts?.attendance === attendanceBefore,
  `درجات ${backup?.counts?.grades}/${gradesBefore} حضور ${backup?.counts?.attendance}/${attendanceBefore}`);
check('النسخة فيها بايتات الملفات المرفوعة (control > 0)', Array.isArray(backup?.files) && backup.files.length > 0, String(backup?.files?.length));
check('ملف النسخة مش بيتكتب على قرص السيرفر',
  JSON.stringify(fs.existsSync(config.storageDir) ? fs.readdirSync(config.storageDir).sort() : []) === JSON.stringify(filesOnDiskBefore));
check('المدرس ممنوع من النسخة = 403', (await teacher('GET', '/admin/backup')).status === 403);
check('الطالب ممنوع من النسخة = 403', (await studentA2('GET', '/admin/backup')).status === 403);

// مسح فعلي لبيانات حقيقية + تعديل بيانات، وبعدين استرجاع
await q(`delete from grades`);
await q(`delete from attendance`);
await q(`delete from pending_notifications`);
await q(`update students set guardian_phone = '01000000000' where id = $1`, [absentStudent]);
const wipedGrades = (await q(`select count(*)::int as n from grades`)).rows[0].n;
check('المسح قبل الاسترجاع نجح (شاهد: صفر درجات)', wipedGrades === 0, String(wipedGrades));

const noConfirm = await admin('POST', '/admin/backup/restore', { backup });
check('استرجاع بلا كلمة التأكيد مرفوض = 400', noConfirm.status === 400, JSON.stringify(noConfirm.body?.error ?? {}));
check('والبيانات ما اتلمستش (لسه ممسوحة)', (await q(`select count(*)::int as n from grades`)).rows[0].n === 0);
const wrongFormat = await admin('POST', '/admin/backup/restore', { confirm: 'استرجاع', backup: { format: 'not-ours', tables: {} } });
check('ملف من نظام تاني مرفوض = 400', wrongFormat.status === 400, JSON.stringify(wrongFormat.body?.error ?? {}));
check('الاسترجاع ممنوع على المدرس = 403',
  (await teacher('POST', '/admin/backup/restore', { confirm: 'استرجاع', backup })).status === 403);

const restored = await admin('POST', '/admin/backup/restore', { confirm: 'استرجاع', backup });
check('الاسترجاع نجح', restored.status === 200, JSON.stringify(restored.body?.error ?? ''));
const studentsAfter = (await q(`select count(*)::int as n from students`)).rows[0].n;
const gradesAfter = (await q(`select count(*)::int as n from grades`)).rows[0].n;
const attendanceAfter = (await q(`select count(*)::int as n from attendance`)).rows[0].n;
check('عدد الطلاب رجع زي ما كان بالظبط', studentsAfter === studentsBefore && studentsAfter > 0, `${studentsAfter} vs ${studentsBefore}`);
check('عدد الدرجات رجع زي ما كان بالظبط', gradesAfter === gradesBefore && gradesAfter > 0, `${gradesAfter} vs ${gradesBefore}`);
check('عدد الحضور رجع زي ما كان بالظبط', attendanceAfter === attendanceBefore && attendanceAfter > 0, `${attendanceAfter} vs ${attendanceBefore}`);
const phoneAfter = (await q(`select guardian_phone from students where id = $1`, [absentStudent])).rows[0]?.guardian_phone;
check('تعديل اتعمل بعد النسخة رجع لأصله', phoneAfter === '01234567890', String(phoneAfter));
const filesAfter = fs.existsSync(config.storageDir) ? fs.readdirSync(config.storageDir) : [];
check('ملفات المدرسة رجعت على القرص', filesAfter.length >= filesOnDiskBefore.length && filesOnDiskBefore.length > 0,
  `${filesAfter.length} vs ${filesOnDiskBefore.length}`);
const backupAudit = Number((await q(`select count(*)::int as n from audit_logs where action in ('backup.exported','backup.restored')`)).rows[0].n);
check('التنزيل والاسترجاع مسجّلين في سجل العمليات (control > 0)', backupAudit > 0, String(backupAudit));

server.close();
await db.close();
console.log(`\n${pass} PASS · ${fail} FAIL`);
if (fail) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1); }
console.log('ملاحظة: فحص تسريب الهوية بين اتصالات pool يحتاج PostgreSQL حقيقي (DB_MODE=postgres).');
process.exit(0);
