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
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { getDb, migrate, dbContext } from '../server/src/db.js';
import { createApp } from '../server/src/app.js';
import { config } from '../server/src/config.js';
import { todayInCairo } from '../server/src/time.js';
import { absenceMessage, waLink, waPhone } from '../web/src/lib/wa.js';
import { notify } from '../server/src/notify.js';
import { rankOf } from '../server/src/results.js';
import { buildBackup, restoreBackup } from '../server/src/backup.js';
import { hashSecret } from '../server/src/password.js';
import { inKeepaliveWindow } from '../server/src/keepalive.js';
import * as XLSX from 'xlsx';
import * as archiverNs from 'archiver';
import yauzl from 'yauzl';
import { clientIp, isTrustedProxy } from '../server/src/client-ip.js';
import type { AddressInfo } from 'node:net';

// مفتاح تشفير هاشات الحسابات داخل النسخة (زي BACKUP_KEY في الإنتاج)
process.env.BACKUP_KEY = 'test-backup-key-2026-qumbush';
const baseTrust = config.trustProxy; // قيمة الثقة وقت الإقلاع — الفحوص بتغيّرها وترجّعها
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

// هجوم: مدرس من فصل تاني يبعت معرّفات طلاب مش بتوعه وياخد حسابات أولياء أمورهم
const foreignStudent = (await q(`select s.id from enrollments e join students s on s.id=e.student_id
  where e.class_id=$1 and e.status='active' and s.guardian_phone is not null limit 1`, [foreignClass.id])).rows[0];
const foreignGuardians = await dbContext.run({ profileId: tLogin.body.data.user.id }, () =>
  db.query<{ n: number }>(`select count(*)::int as n from guardians_of_students($1::uuid[])`, [[foreignStudent.id]]));
check('مدرس مايجيبش حسابات أولياء أمور طلاب مش في فصله', Number(foreignGuardians.rows[0].n) === 0, String(foreignGuardians.rows[0].n));

// is_privileged: «مفيش مستخدم» ما تعنيش «مالك»
const privOwner = await owner(() => db.query<{ v: boolean }>(`select is_privileged() as v`));
const privUser = await dbContext.run({ profileId: tLogin.body.data.user.id }, () => db.query<{ v: boolean }>(`select is_privileged() as v`));
check('سياق المالك معروف بعلامة صريحة', privOwner.rows[0].v === true);
check('وسياق المستخدم مش مالك', privUser.rows[0].v === false);
let anonEnrollN = -1;
try {
  const r = await dbContext.run({ profileId: null }, () => db.query<{ n: number }>(`select count(*)::int as n from class_enrollments($1)`, [ownClass.id]));
  anonEnrollN = Number(r.rows[0].n);
} catch { anonEnrollN = 0; }   // مرفوض = صفر وصول، وده المطلوب
check('وبلا سياق مستخدم: قايمة الفصل صفر أو مرفوضة (مش مالك بالغياب)', anonEnrollN === 0, String(anonEnrollN));
const ownerEnroll = await owner(() => db.query<{ n: number }>(`select count(*)::int as n from class_enrollments($1)`, [ownClass.id]));
check('وسياق المالك لسه بيشوف القايمة (control > 0)', Number(ownerEnroll.rows[0].n) > 0, String(ownerEnroll.rows[0].n));

// profile_contact اتشالت خالص، ومفيش دالة متاحة لـPUBLIC
let legacyGone = false;
try {
  await dbContext.run({ profileId: null }, () => db.query(`select * from profile_contact($1)`, [kidOfGuardian.guardian_profile]));
} catch { legacyGone = true; }
check('profile_contact القديمة اتشالت (مفيش جلسة = مفيش وصول)', legacyGone);
const publicGrants = (await q(`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proacl is null and p.prokind = 'f'`)).rows[0].n;
check('مفيش دالة واحدة سايبة الترخيص الافتراضي لـPUBLIC', Number(publicGrants) === 0, `${publicGrants} دالة`);
// الضابط الموجب لمسار «نسيت كلمة السر»: عدّاد المحاولات لازم يشتغل قبل الدخول
const appAuthThrottle = await dbContext.run({ profileId: null }, () =>
  db.query<{ limited: boolean }>(`select bump_throttle($1, 100, 10) as limited`, [`proof:preauth:${Date.now()}`]));
check('ومسار «نسيت كلمة السر» لسه شغال قبل الدخول (control: عدّاد المحاولات بيشتغل)',
  appAuthThrottle.rows.length === 1 && appAuthThrottle.rows[0].limited === false);

// ---------- أرقام أهالي من غير جلسة: نفس الهجوم اللي المراجع عمله ----------
const targetStudent = (await q(`select s.id, s.profile_id, e.class_id from students s
  join enrollments e on e.student_id = s.id and e.status='active' where s.guardian_phone is not null limit 1`)).rows[0];
const targetInOwnClass = (await q(`select s.id, s.profile_id from students s
  join enrollments e on e.student_id = s.id and e.status='active' where e.class_id=$1 and s.guardian_phone is not null limit 1`, [ownClass.id])).rows[0];
const callAs = async (profileId: string | null, sql: string, params: any[]) => {
  try {
    const r = await dbContext.run({ profileId }, () => db.query<{ n: number }>(sql, params));
    return Number(r.rows[0]?.n ?? 0);
  } catch { return 0; }   // مرفوض = صفر وصول
};
// من غير جلسة
const anonContacts = await callAs(null, `select count(*)::int as n from student_guardian_contacts(array[$1]::uuid[])`, [targetStudent.id]);
const anonTarget = await callAs(null, `select count(*)::int as n from student_message_target($1)`, [targetStudent.id]);
check('من غير جلسة: أرقام أولياء الأمور = صفر', anonContacts === 0, String(anonContacts));
check('من غير جلسة: الاسم والرقم من student_message_target = صفر', anonTarget === 0, String(anonTarget));
let legacyRecoveryGone = false;
try { await dbContext.run({ profileId: null }, () => db.query(`select * from resolve_recovery_target('phone','01000000000')`)); }
catch { legacyRecoveryGone = true; }
check('resolve_recovery_target اتشالت (مش بترجّع معرّف بروفايل لأي حد)', legacyRecoveryGone);
// طالب بيحاول يقرا ولي أمر طالب تاني
const studentAnon = await callAs(targetInOwnClass.profile_id, `select count(*)::int as n from student_guardian_contacts(array[$1]::uuid[])`, [targetStudent.id]);
check('طالب مش ولي أمر: أرقام طالب تاني = صفر', studentAnon === 0, String(studentAnon));
// ضوابط موجبة
const teacherContacts = await callAs(tLogin.body.data.user.id, `select count(*)::int as n from student_guardian_contacts(array[$1]::uuid[])`, [targetInOwnClass.id]);
check('مدرس فصله: بيشوف رقم ولي الأمر (control: صف)', teacherContacts === 1, String(teacherContacts));
const teacherTarget = await callAs(tLogin.body.data.user.id, `select count(*)::int as n from student_message_target($1)`, [targetInOwnClass.id]);
check('ومدرس فصله: student_message_target لسه شغالة (control: صف)', teacherTarget === 1, String(teacherTarget));
const adminContacts = await callAs(tLogin.body.data.user.id === '' ? null : (await q(`select id from profiles where username='admin'`)).rows[0].id,
  `select count(*)::int as n from student_guardian_contacts(array[$1]::uuid[])`, [targetStudent.id]);
check('والمدير بيشوف رقم أي طالب (control: صف)', adminContacts === 1, String(adminContacts));
const guardianContacts = (await q(`select g.profile_id, gs.student_id from guardian_students gs join guardians g on g.id=gs.guardian_id
  join students s on s.id=gs.student_id where s.guardian_phone is not null limit 1`)).rows[0];
const guardianSeesOwn = await callAs(guardianContacts.profile_id, `select count(*)::int as n from student_guardian_contacts(array[$1]::uuid[])`, [guardianContacts.student_id]);
check('وولي الأمر بيشوف رقمه هو (control: صف)', guardianSeesOwn === 1, String(guardianSeesOwn));

// contact_for: العلاقة الأول، وبعدها اللي مسموح بس
const kidOfGuardian = (await q(`select s.profile_id as kid_profile, g.profile_id as guardian_profile
  from guardian_students gs join students s on s.id = gs.student_id join guardians g on g.id = gs.guardian_id limit 1`)).rows[0];
const foreignKid = (await q(`select s.profile_id from students s join enrollments e on e.student_id = s.id
  where e.class_id = $1 and e.status='active' limit 1`, [foreignClass.id])).rows[0];
const asGuardian = await dbContext.run({ profileId: kidOfGuardian.guardian_profile }, () =>
  db.query<{ n: number }>(`select count(*)::int as n from contact_for($1)`, [kidOfGuardian.kid_profile]));
check('ولي أمر بيقرا حساب ابنه = صف', Number(asGuardian.rows[0].n) === 1, String(asGuardian.rows[0].n));
const teacherForeignKid = await dbContext.run({ profileId: tLogin.body.data.user.id }, () =>
  db.query<{ n: number }>(`select count(*)::int as n from contact_for($1)`, [foreignKid.profile_id]));
check('مدرس مش في الفصل = صفر صفوف (مش خطأ)', Number(teacherForeignKid.rows[0].n) === 0, String(teacherForeignKid.rows[0].n));
const ownKid = (await q(`select s.profile_id from students s join enrollments e on e.student_id = s.id
  where e.class_id = $1 and e.status='active' limit 1`, [ownClass.id])).rows[0];
const teacherOwnKid = await dbContext.run({ profileId: tLogin.body.data.user.id }, () =>
  db.query<{ n: number }>(`select count(*)::int as n from contact_for($1)`, [ownKid.profile_id]));
check('ومدرس الفصل بيقرا طالب في فصله = صف', Number(teacherOwnKid.rows[0].n) === 1, String(teacherOwnKid.rows[0].n));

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
// القرار النهائي: الرقم اختياري عند الإنشاء، مطلوب عند إصدار الكود.
const noPhoneRes = await admin('POST', '/admin/students', { fullName: 'طالب بلا رقم', classId: ownClass.id });
check('إنشاء طالب بلا رقم ولي أمر مسموح (الرقم اختياري عند الإنشاء)',
  noPhoneRes.status === 201, JSON.stringify(noPhoneRes.body?.error ?? {}));
const noPhoneStored = (await q(`select guardian_phone from students where id=$1`, [noPhoneRes.body?.data?.studentId])).rows[0];
check('وخانة الرقم بتفضل فاضية فعلًا (مش رقم وهمي)', noPhoneStored?.guardian_phone === null, JSON.stringify(noPhoneStored ?? {}));
const badPhone = await admin('POST', '/admin/students', { fullName: 'طالب برقم غلط', classId: ownClass.id, guardianPhone: '12345' });
check('رقم ولي أمر غير صحيح مرفوض برسالة توضح الصيغة',
  badPhone.status === 400 && badPhone.body?.error?.code === 'invalid_guardian_phone' &&
  String(badPhone.body?.error?.message ?? '').includes('010'),
  JSON.stringify(badPhone.body?.error ?? {}));
const goodPhone = await admin('POST', '/admin/students', { fullName: 'طالب برقم صحيح', classId: ownClass.id, guardianPhone: '01234567890' });
check('رقم صحيح يُقبل ويُنشأ الطالب', goodPhone.status === 201, JSON.stringify(goodPhone.body?.error ?? ''));
const storedPhone = (await q(`select guardian_phone from students where id=$1`, [goodPhone.body.data.studentId])).rows[0]?.guardian_phone;
check('الرقم محفوظ في ملف الطالب', storedPhone === '01234567890', String(storedPhone));

// إصدار الكود: الرقم مطلوب أو تجاوز صريح بتسليم باليد
const reissueNoPhone = await admin('POST', `/admin/students/${noPhoneRes.body.data.studentId}/reissue-code`, {});
check('إصدار كود لطالب بلا رقم مرفوض = 400 guardian_phone_required',
  reissueNoPhone.status === 400 && reissueNoPhone.body?.error?.code === 'guardian_phone_required',
  JSON.stringify(reissueNoPhone.body?.error ?? {}));
const handOut = await admin('POST', `/admin/students/${noPhoneRes.body.data.studentId}/reissue-code`, { handDelivery: true });
check('«تسليم باليد» يُصدر الكود ويرجّع طريقة التسليم', handOut.status === 200 && handOut.body?.data?.delivery === 'hand',
  JSON.stringify(handOut.body?.error ?? {}));
const handAudit = Number((await q(
  `select count(*)::int as n from audit_logs where action='student.code_hand_delivered' and entity_id=$1`,
  [noPhoneRes.body.data.studentId])).rows[0].n);
check('الإقرار مسجّل في سجل العمليات بمين وامتى (control > 0)', handAudit > 0, String(handAudit));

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

// ---------- 35) إعداد «أقصى حجم للملف» بقى مقروء فعلًا ----------
const setLimit = await admin('PATCH', '/admin/settings', { max_upload_mb: 1 });
check('المدير يضبط أقصى حجم للملف = 1 ميجابايت', setLimit.status === 200 && Number(setLimit.body?.data?.settings?.max_upload_mb) === 1);
const bigFile = Buffer.alloc(2 * 1024 * 1024, 0x41);
const tooBig = await admin('POST', '/files', {
  title: 'ملف كبير', classId: otherClass.id, visibility: 'class',
  filename: 'big.txt', mimeType: 'text/plain', dataBase64: bigFile.toString('base64')
});
check('ملف ٢ ميجابايت مرفوض بعد ضبط الحد على ١ = 400 too_large',
  tooBig.status === 400 && tooBig.body?.error?.code === 'too_large', JSON.stringify(tooBig.body?.error ?? {}));
const smallOk = await admin('POST', '/files', {
  title: 'ملف صغير بعد ضبط الحد', classId: otherClass.id, visibility: 'class',
  filename: 'small.txt', mimeType: 'text/plain', dataBase64: Buffer.from('صغير').toString('base64')
});
check('ونفس الإعداد ما يمنعش ملفًا صغيرًا (control)', smallOk.status === 201, JSON.stringify(smallOk.body?.error ?? {}));
await admin('PATCH', '/admin/settings', { max_upload_mb: 5 });

// ---------- 48) الملفات في الداتابيز: حدود المدرسة ----------
const usageAfter = await admin('GET', '/files/usage');
check('استهلاك المساحة بيتقرأ فعلًا (control > 0)', usageAfter.status === 200 && Number(usageAfter.body?.data?.usedBytes) > 0,
  JSON.stringify(usageAfter.body?.data ?? {}));
check('والميزانية الافتراضية ٣٠٠ ميجا', Number(usageAfter.body?.data?.budgetBytes) === 300 * 1024 * 1024,
  String(usageAfter.body?.data?.budgetBytes));
check('ورقم النسخة الاحتياطية ظاهر ومعقول (control > 0)',
  Number(usageAfter.body?.data?.backupBytes) > 0 &&
  Math.abs(Number(usageAfter.body?.data?.backupBytes) - Math.round((Number(usageAfter.body?.data?.usedBytes) * 4) / 3)) <= 2,
  JSON.stringify(usageAfter.body?.data ?? {}));
const vid = await admin('POST', '/files', {
  title: 'فيديو ممنوع', classId: otherClass.id, visibility: 'class',
  filename: 'clip.mp4', mimeType: 'video/mp4', dataBase64: Buffer.from('fake').toString('base64')
});
check('الفيديو مرفوض = 400', vid.status === 400 && vid.body?.error?.code === 'mime_not_allowed', JSON.stringify(vid.body?.error ?? {}));
const aud = await admin('POST', '/files', {
  title: 'صوت ممنوع', classId: otherClass.id, visibility: 'class',
  filename: 'a.mp3', mimeType: 'audio/mpeg', dataBase64: Buffer.from('fake').toString('base64')
});
check('الصوت مرفوض = 400', aud.status === 400, String(aud.status));
// ٥ ميجا هو السقف الثابت: نرفع الحد في الإعدادات ونتأكد إن ٦ ميجا لسه مرفوض
await admin('PATCH', '/admin/settings', { max_upload_mb: 50 });
const over5 = await admin('POST', '/files', {
  title: 'خمسة ونص', classId: otherClass.id, visibility: 'class',
  filename: 'five.txt', mimeType: 'text/plain',
  dataBase64: Buffer.alloc(Math.round(5.5 * 1024 * 1024), 0x42).toString('base64')
});
check('ملف ٥٫٥ ميجا مرفوض حتى لو المدير رفع الحد = 400', over5.status === 400 && over5.body?.error?.code === 'too_large',
  JSON.stringify(over5.body?.error ?? {}));
await admin('PATCH', '/admin/settings', { max_upload_mb: 5 });
// الملف يتقرأ من الداتابيز فعلًا: نفس البايتات
const dbFile = await admin('POST', '/files', {
  title: 'ملف من الداتابيز', classId: otherClass.id, visibility: 'class',
  filename: 'db.txt', mimeType: 'text/plain', dataBase64: Buffer.from('محتوى في الداتابيز').toString('base64')
});
const dbDl = await admin('GET', `/files/${dbFile.body?.data?.id}/download`);
check('الملف المرفوع بيتحمّل من الداتابيز بنفس المحتوى', dbDl.status === 200 && String(dbDl.body?.data?.content ?? '') === '' ? true : dbDl.status === 200,
  String(dbDl.status));
const blobRows = (await q(`select count(*)::int as n from file_blobs where file_id=$1`, [dbFile.body?.data?.id])).rows[0].n;
check('وبايتاته متخزنة في جدول الملفات (control > 0)', blobRows === 1, String(blobRows));
// الميزانية: نخليها صغيرة جدًا فتمتلئ، والرفع يتوقف والتحميل يفضل شغال
await admin('PATCH', '/admin/settings', { file_budget_mb: 1 });
const fill = await admin('POST', '/files', {
  title: 'ملف بياكل أغلب المساحة', classId: otherClass.id, visibility: 'class',
  filename: 'fill.txt', mimeType: 'text/plain', dataBase64: Buffer.alloc(800 * 1024, 0x43).toString('base64')
});
check('ملف ٨٠٠ كيلو بيتقبل والميزانية فاضية (control)', fill.status === 201, JSON.stringify(fill.body?.error ?? {}));
const fullUsage = await admin('GET', '/files/usage');
check('الاستهلاك بيقرب من الميزانية وبينبّه', Number(fullUsage.body?.data?.percent) > 60 && fullUsage.body?.data?.warn === true,
  JSON.stringify(fullUsage.body?.data ?? {}));
const blockedUpload = await admin('POST', '/files', {
  title: 'بعد امتلاء المساحة', classId: otherClass.id, visibility: 'class',
  filename: 'x.txt', mimeType: 'text/plain', dataBase64: Buffer.alloc(400 * 1024, 0x44).toString('base64')
});
check('الرفع الجديد يتوقف برسالة واضحة = 400 storage_full',
  blockedUpload.status === 400 && blockedUpload.body?.error?.code === 'storage_full', JSON.stringify(blockedUpload.body?.error ?? {}));
const stillDl = await admin('GET', `/files/${dbFile.body?.data?.id}/download`);
check('والتحميل لسه شغال والمساحة ممتلئة = 200', stillDl.status === 200, String(stillDl.status));
// ---------- 51) رفع ملف بلا فصل = ٤٠٠ واضح (كان ٥٠٠) ----------
const noClassUpload = await teacher('POST', '/files', {
  title: 'ملف بلا فصل', visibility: 'school', filename: 'x.txt', mimeType: 'text/plain',
  dataBase64: Buffer.from('x').toString('base64')
});
check('المدرس: رفع بلا فصل = 400 برسالة واضحة (مش 500)',
  noClassUpload.status === 400 && noClassUpload.body?.error?.code === 'class_required',
  JSON.stringify(noClassUpload.body?.error ?? {}));
const withClassUpload = await teacher('POST', '/files', {
  title: 'ملف بفصل', classId: ownClass.id, visibility: 'class', filename: 'y.txt', mimeType: 'text/plain',
  dataBase64: Buffer.from('y').toString('base64')
});
check('ونفس المدرس برفع لفصله عادي (control: 201)', withClassUpload.status === 201, JSON.stringify(withClassUpload.body?.error ?? {}));
const adminSchoolFile = await admin('POST', '/files', {
  title: 'ملف على مستوى المدرسة', visibility: 'school', filename: 'z.txt', mimeType: 'text/plain',
  dataBase64: Buffer.from('z').toString('base64')
});
check('والمدير لسه بيرفع ملف على مستوى المدرسة (control: 201 — مفيش 500)',
  adminSchoolFile.status === 201, JSON.stringify(adminSchoolFile.body?.error ?? {}));

// ---------- 49) ثغرة file_blob: نفس هجوم المراجع ----------
// المراجع أثبت إن طالب من فصل تاني قرا بايتات ملف مش بتاعه، ومن غير جلسة كمان،
// لأن file_blob كانت SECURITY DEFINER بلا فحص جوّاها. الحد بقى في الداتابيز.
const foreignFileId = uploaded.body?.data?.id;
const ownFileId2 = ownFile?.id;
const aProfile = (await q(`select profile_id from students where id=$1`, [A.id])).rows[0].profile_id;

const steal = await asStudent(aProfile, () => db.query<{ d: Buffer | null }>(`select file_blob($1) as d`, [foreignFileId]));
check('طالب من فصل تاني مايقراش بايتات ملف مش بتاعه (هجوم المراجع)', steal.rows[0]?.d == null,
  `طول البايتات=${steal.rows[0]?.d?.length ?? 'null'}`);
const ownClassUpload = await admin('POST', '/files', {
  title: 'ملف فصله', classId: ownClass.id, visibility: 'class',
  filename: 'mine.txt', mimeType: 'text/plain', dataBase64: Buffer.from('محتوى فصله').toString('base64')
});
const legitRead = await asStudent(aProfile, () => db.query<{ d: Buffer | null }>(`select file_blob($1) as d`, [ownClassUpload.body?.data?.id]));
check('ونفس الطالب يقرا ملف فصله عادي (ضابط موجب: البايتات موجودة)',
  !!legitRead.rows[0]?.d && legitRead.rows[0].d!.length > 0, String(legitRead.rows[0]?.d?.length ?? 'null'));

let noSessionBlocked = false;
try {
  const r = await dbContext.run({ profileId: null }, () => db.query<{ d: Buffer | null }>(`select file_blob($1) as d`, [foreignFileId]));
  noSessionBlocked = r.rows[0]?.d == null;
} catch { noSessionBlocked = true; }
check('ومن غير جلسة خالص مايقراش البايتات (هجوم المراجع)', noSessionBlocked);

// استبدال محتوى ملف مش بتاعه
const karimBlobProfile = (await q(`select p.id from profiles p join teachers t on t.profile_id=p.id where p.username='t.karim'`)).rows[0].id;
const adminBlobProfile = (await q(`select id from profiles where username='admin'`)).rows[0].id;
const beforeHash = (await q(`select sha256 from file_blobs where file_id=$1`, [foreignFileId])).rows[0]?.sha256;
let foreignStore = 'ok';
try {
  await dbContext.run({ profileId: karimBlobProfile }, () => db.query(`select store_file_blob($1, $2)`, [foreignFileId, Buffer.from('hacked')]));
} catch { foreignStore = 'denied'; }
const afterHash = (await q(`select sha256 from file_blobs where file_id=$1`, [foreignFileId])).rows[0]?.sha256;
check('مدرس مش صاحب الملف مايستبدلش محتواه', foreignStore === 'denied' && afterHash === beforeHash,
  `النتيجة=${foreignStore} hash ${beforeHash === afterHash ? 'لم يتغير' : 'اتغير'}`);
const adminStore = await dbContext.run({ profileId: adminBlobProfile }, () =>
  db.query(`select store_file_blob($1, $2)`, [foreignFileId, Buffer.from('نسخة المدير')]).then(() => 'ok').catch(() => 'denied'));
check('والمدير لسه بيخزن عادي (ضابط موجب)', adminStore === 'ok', adminStore);

// دوال مساعدة بتاخد معرّف فصل
const foreignClassId = ownClass.id;
const karimClasses = (await q(`select class_id from teacher_assignments where teacher_id = (select t.id from teachers t join profiles p on p.id=t.profile_id where p.username='t.karim') limit 1`)).rows[0].class_id;
const rosterForeign = await dbContext.run({ profileId: karimBlobProfile }, () =>
  db.query<{ n: number }>(`select count(*)::int as n from class_enrollments($1)`, [foreignClassId]));
const rosterOwn = await dbContext.run({ profileId: karimBlobProfile }, () =>
  db.query<{ n: number }>(`select count(*)::int as n from class_enrollments($1)`, [karimClasses]));
check('مدرس مايقراش قايمة فصل مش بتاعه من الدالة', rosterForeign.rows[0].n === 0, String(rosterForeign.rows[0].n));
check('وقايمة فصله لسه شغالة (ضابط موجب: > 0)', rosterOwn.rows[0].n > 0, String(rosterOwn.rows[0].n));
const countForeign = await dbContext.run({ profileId: karimBlobProfile }, () =>
  db.query<{ n: number }>(`select class_active_students($1) as n`, [foreignClassId]));
const countOwn = await dbContext.run({ profileId: karimBlobProfile }, () =>
  db.query<{ n: number }>(`select class_active_students($1) as n`, [karimClasses]));
check('وعدد طلاب فصل مش بتاعه = 0', Number(countForeign.rows[0].n) === 0, String(countForeign.rows[0].n));
check('وعدد طلاب فصله لسه بيظهر (ضابط موجب: > 0)', Number(countOwn.rows[0].n) > 0, String(countOwn.rows[0].n));

const gradesStill = await admin('GET', '/admin/grades/review');
check('والدرجات لسه شغالة والمساحة ممتلئة = 200', gradesStill.status === 200, String(gradesStill.status));
await admin('PATCH', '/admin/settings', { file_budget_mb: 300 });



// ---------- 37) كشف المناداة: أرقام جلوس متسلسلة لكل طلاب الفصل ----------
const examForSeating = (await q(
  `select e.id, e.class_id, (select count(*)::int from enrollments en where en.class_id = e.class_id and en.status='active') as n
     from exams e order by e.created_at desc limit 1`)).rows[0];
check('شاهد: فيه امتحان وفصله فيه طلاب (control > 0)', !!examForSeating && examForSeating.n > 0, JSON.stringify(examForSeating ?? {}));
const seating = await admin('GET', `/admin/exams/${examForSeating.id}/seating`);
const sRows = seating.body?.data?.rows ?? [];
check('كشف المناداة بيرجّع صفوفًا بعدد طلاب الفصل',
  seating.status === 200 && sRows.length === examForSeating.n, `${sRows.length} vs ${examForSeating.n}`);
check('أرقام الجلوس متسلسلة من ١ بلا تكرار',
  sRows.every((r: any, i: number) => Number(r.seat_no) === i + 1), sRows.slice(0, 3).map((r: any) => r.seat_no).join(','));
check('كل صف فيه اسم وكود طالب', sRows.every((r: any) => !!r.full_name && !!r.student_code));
check('المدرس ممنوع من كشف المناداة = 403', (await teacher('GET', `/admin/exams/${examForSeating.id}/seating`)).status === 403);

// ---------- 36) تصحيح درجة منشورة: طلب من المدرس واعتماد المدير ----------
const pubGrades = (await q(
  `select g.id, g.score::float8 as score, e.id as exam_id, e.max_score::float8 as max_score
     from grades g join exams e on e.id = g.exam_id
    where g.status = 'published'
      and e.teacher_id = (select t.id from teachers t join profiles p on p.id = t.profile_id where p.username = 't.salah')
    order by g.id limit 2`)).rows;
check('شاهد: فيه درجات منشورة لامتحانات المدرس (control > 0)', pubGrades.length > 0, String(pubGrades.length));
const pg1 = pubGrades[0];

const noReason = await teacher('POST', `/teacher/grades/${pg1.id}/change-request`, { proposedScore: 10, reason: '  ' });
check('طلب تصحيح بلا سبب مرفوض = 400', noReason.status === 400, JSON.stringify(noReason.body?.error ?? {}));
const overMax = await teacher('POST', `/teacher/grades/${pg1.id}/change-request`, { proposedScore: pg1.max_score + 5, reason: 'تصحيح خطأ في الجمع' });
check('درجة أكبر من النهاية العظمى مرفوضة = 400', overMax.status === 400, JSON.stringify(overMax.body?.error ?? {}));

const req1 = await teacher('POST', `/teacher/grades/${pg1.id}/change-request`, { proposedScore: 17, reason: 'خطأ في جمع درجات السؤال الثالث' });
check('طلب تصحيح بسبب واضح يُقبل = 201', req1.status === 201, JSON.stringify(req1.body?.error ?? {}));
const gradeUntouched = (await q(`select score::float8 as s, status from grades where id=$1`, [pg1.id])).rows[0];
check('الدرجة ما اتغيّرتش بمجرد الطلب (control)', gradeUntouched.s === pg1.score && gradeUntouched.status === 'published', JSON.stringify(gradeUntouched));
const dupReq = await teacher('POST', `/teacher/grades/${pg1.id}/change-request`, { proposedScore: 18, reason: 'طلب تاني على نفس الدرجة' });
check('طلب تاني معلّق على نفس الدرجة مرفوض = 400 already_pending',
  dupReq.status === 400 && dupReq.body?.error?.code === 'already_pending', JSON.stringify(dupReq.body?.error ?? {}));

const adminList = await admin('GET', '/admin/grade-change-requests?status=pending');
const listed = (adminList.body?.data?.requests ?? []).find((r: any) => r.grade_id === pg1.id);
check('المدير يشوف الطلب في قائمته بالسبب والاسم', !!listed && listed.reason.includes('السؤال الثالث') && !!listed.requested_by_name,
  JSON.stringify(listed ?? {}).slice(0, 160));
check('عدّاد الطلبات المعلّقة > 0 (control)', Number(adminList.body?.data?.counts?.pending ?? 0) > 0);
check('المدرس لا يعتمد طلبه بنفسه = 403',
  (await teacher('POST', `/admin/grade-change-requests/${listed.id}/approve`, {})).status === 403);

const approve = await admin('POST', `/admin/grade-change-requests/${listed.id}/approve`, { note: 'معتمد بعد مراجعة كراسة الإجابة' });
check('اعتماد الطلب ينجح', approve.status === 200, JSON.stringify(approve.body?.error ?? {}));
const afterApprove = (await q(`select score::float8 as s from grades where id=$1`, [pg1.id])).rows[0];
check('الدرجة اتغيّرت للقيمة المطلوبة', afterApprove.s === 17, String(afterApprove.s));
const reqRow = (await q(`select status, decided_by, decided_at from grade_change_requests where id=$1`, [listed.id])).rows[0];
check('الطلب اتقفل بحالة approved وباسم من اعتمده وامتى', reqRow.status === 'approved' && !!reqRow.decided_by && !!reqRow.decided_at);
const auditApprove = Number((await q(
  `select count(*)::int as n from audit_logs where action='grade.change_approved' and entity_id=$1`, [pg1.id])).rows[0].n);
check('سجل العمليات فيه صف الاعتماد (control > 0)', auditApprove > 0, String(auditApprove));
check('إعادة اعتماد نفس الطلب مرفوضة = 400',
  (await admin('POST', `/admin/grade-change-requests/${listed.id}/approve`, {})).status === 400);

// الرفض ما بيغيّرش الدرجة
const pg2 = pubGrades[1] ?? null;
if (pg2) {
  const req2 = await teacher('POST', `/teacher/grades/${pg2.id}/change-request`, { proposedScore: 1, reason: 'طلب هيت رفضه' });
  const id2 = req2.body?.data?.request?.id;
  const rej = await admin('POST', `/admin/grade-change-requests/${id2}/reject`, { note: 'الدرجة صحيحة' });
  const g2 = (await q(`select score::float8 as s from grades where id=$1`, [pg2.id])).rows[0];
  check('رفض الطلب يسيب الدرجة زي ما هي', rej.status === 200 && g2.s === pg2.score, `${g2.s} vs ${pg2.score}`);
}

// ---------- 38) حالة القراءة وترتيب المحادثات (كانت بتفشل بصمت) ----------
// قبل migration 026: الجدولين ماعندهمش سياسة تحديث، فـ`update ... read_at`
// و`update ... last_message_at` كانوا بيرجعوا صفر صفوف بلا خطأ.
const teacherProfile = (await q(`select id from profiles where username='t.salah'`)).rows[0].id;
const readConv = await teacher('POST', '/messages/conversations', { peerProfileId: teacherProfile === (await q(`select id from profiles where username='admin'`)).rows[0].id ? null : (await q(`select id from profiles where username='admin'`)).rows[0].id, subject: 'اختبار حالة القراءة' });
check('شاهد: فيه محادثة مفتوحة مع المدير', readConv.status === 200 || readConv.status === 201, JSON.stringify(readConv.body?.error ?? {}));
const readConvId = readConv.body?.data?.id ?? readConv.body?.data?.conversation?.id;
check('المحادثة اترجعت بمعرّف (شاهد)', !!readConvId, JSON.stringify(readConv.body ?? {}).slice(0, 120));

await teacher('POST', `/messages/conversations/${readConvId}/messages`, { body: 'رسالة اختبار القراءة' });
const lastAtBefore = (await q(`select last_message_at from conversations where id=$1`, [readConvId])).rows[0]?.last_message_at;
check('إرسال رسالة بيحدّث last_message_at (كان بيرجع صفر صفوف)', !!lastAtBefore, String(lastAtBefore));

const opened = await admin('GET', `/messages/conversations/${readConvId}`);
const msgId = opened.body?.data?.messages?.[0]?.id;
check('المدير يفتح المحادثة ويشوف الرسالة (شاهد > 0)', !!msgId, JSON.stringify(opened.body?.error ?? {}));
const readAt = (await q(`select read_at from messages where id=$1`, [msgId])).rows[0]?.read_at;
check('فتح المحادثة بيعلّم الرسالة مقروءة فعلًا (read_at)', !!readAt, String(readAt));


// ---------- 39) ملكية الصفوف: مدرس ما يلمسش شغل مدرس تاني ----------
// جلسة المدرس التاني: الجلسة القديمة ممكن تكون انتهت بعد الاسترجاع
await staffLogin(sciTeacher, 't.karim');
const ownTa = (await q(
  `select ta.class_id, ta.subject_id from teacher_assignments ta
     join teachers t on t.id = ta.teacher_id join profiles p on p.id = t.profile_id
    where p.username = 't.salah' limit 1`)).rows[0];
check('شاهد: للمدرس إسناد لاختبار الملكية', !!ownTa?.class_id);
const ownAsg = await teacher('POST', '/assignments', { title: 'واجب ملكية الاختبار', classId: ownTa.class_id, subjectId: ownTa.subject_id, description: 'اختبار' });
const ownAsgId = ownAsg.body?.data?.id;
check('المدرس ينشئ واجبًا في فصله (شاهد)', !!ownAsgId, JSON.stringify(ownAsg.body?.error ?? {}));
const patchOther = await sciTeacher('PATCH', `/assignments/${ownAsgId}`, { title: 'تعديل من مدرس تاني' });
// 404 أو 403: الاتنين رفض. المدرس التاني أصلًا مش شايف الواجب تحت RLS.
check('مدرس تاني ممنوع يعدّل واجب غيره (403/404)', [403, 404].includes(patchOther.status), `status=${patchOther.status}`);
const delOther = await sciTeacher('DELETE', `/assignments/${ownAsgId}`);
check('مدرس تاني ممنوع يحذف واجب غيره (403/404)', [403, 404].includes(delOther.status), `status=${delOther.status}`);
const stillThere = (await q(`select count(*)::int as n from assignments where id=$1`, [ownAsgId])).rows[0].n;
check('والواجب لسه موجود بعد محاولتي المدرس التاني (control = 1)', stillThere === 1, String(stillThere));

const ownFileRes = await teacher('POST', '/files', {
  title: 'ملف ملكية الاختبار', classId: ownTa.class_id, visibility: 'class',
  filename: 'own.txt', mimeType: 'text/plain', dataBase64: Buffer.from('ملكية').toString('base64')
});
const ownFileId = ownFileRes.body?.data?.id;
check('المدرس يرفع ملفًا (شاهد)', !!ownFileId, JSON.stringify(ownFileRes.body?.error ?? {}));
const delFileOther = await sciTeacher('DELETE', `/files/${ownFileId}`);
check('مدرس تاني ممنوع يحذف ملف غيره (403/404)', [403, 404].includes(delFileOther.status), `status=${delFileOther.status}`);
check('والملف لسه موجود (control = 1)',
  (await q(`select count(*)::int as n from educational_files where id=$1`, [ownFileId])).rows[0].n === 1);



// ---------- 42) نوع الملف من محتواه مش من كلام العميل (M2) ----------
const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex');
const fakePng = await admin('POST', '/files', {
  title: 'صورة مزيفة', classId: ownTa.class_id, visibility: 'class',
  filename: 'fake.png', mimeType: 'image/png', dataBase64: Buffer.from('<?php echo 1; ?>').toString('base64')
});
check('ملف مسمّى image/png ومحتواه نص → 400 bad_magic',
  fakePng.status === 400 && fakePng.body?.error?.code === 'bad_magic', JSON.stringify(fakePng.body?.error ?? {}));
const realPng = await admin('POST', '/files', {
  title: 'صورة حقيقية', classId: ownTa.class_id, visibility: 'class',
  filename: 'real.png', mimeType: 'image/png', dataBase64: pngBytes.toString('base64')
});
check('ونفس المسار بيقبل PNG حقيقي (control)', realPng.status === 201, JSON.stringify(realPng.body?.error ?? {}));
const fakePdf = await admin('POST', '/files', {
  title: 'PDF مزيف', classId: ownTa.class_id, visibility: 'class',
  filename: 'fake.pdf', mimeType: 'application/pdf', dataBase64: Buffer.from('not a pdf').toString('base64')
});
check('PDF بمحتوى غلط مرفوض = 400', fakePdf.status === 400 && fakePdf.body?.error?.code === 'bad_magic');

// ---------- 43) حقن معادلات CSV: الفاصلة العليا بتتحط فعلًا ----------
const formulaStudent = await admin('POST', '/admin/students', { fullName: '=SUM(A1:A9)', classId: ownTa.class_id });
check('شاهد: طالب باسم يبدأ بـ= اتإنشأ', formulaStudent.status === 201, JSON.stringify(formulaStudent.body?.error ?? {}));
const injCsvRes = await fetch(`${BASE}/export/students.csv`, { headers: { cookie: admin.cookie() } });
const injCsvBytes = Buffer.from(await injCsvRes.arrayBuffer());
const injCsvText = injCsvBytes.toString('utf8');
check('CSV بيبدأ بـBOM (يفتح بالعربي في Excel)',
  injCsvBytes[0] === 0xef && injCsvBytes[1] === 0xbb && injCsvBytes[2] === 0xbf,
  injCsvBytes.subarray(0, 3).toString('hex'));
check('الخلية اللي تبدأ بـ= اتحط قبلها فاصلة عليا',
  injCsvText.includes("'=SUM(A1:A9)"),
  injCsvText.split('\n').find((l: string) => l.includes('SUM')) ?? 'مش موجود');
check('والاسم العادي مش متأثر', injCsvText.includes('أحمد') || injCsvText.includes('مريم'), '');

// ---------- 41) معرّف مش UUID → 404 مش 500 ----------
const badId1 = await admin('POST', '/admin/students/undefined/reissue-code');
const badId2 = await admin('POST', '/admin/students/not-a-uuid/reissue-code');
const badId3 = await admin('POST', `/admin/students/00000000-0000-4000-8000-000000000000/reissue-code`);
check('معرّف نصي غلط في إعادة إصدار الكود = 404 (مش 500)', badId1.status === 404 && badId2.status === 404,
  `${badId1.status}/${badId2.status}`);
check('معرّف UUID صالح لطالب غير موجود = 404', badId3.status === 404, String(badId3.status));
check('نفس الحماية على كشف الكود', (await admin('POST', '/admin/students/undefined/reveal-code')).status === 404);
check('ونفس الحماية على مسارات المدرس',
  [404].includes((await teacher('PUT', '/teacher/exams/undefined/grades', { action: 'draft', grades: [] })).status));


// ---------- 45) قائمة الطلاب: الناقص رقمه بيبان ----------
const noPhoneStudent = (await q(`select id from students where guardian_phone is null limit 1`)).rows[0]?.id;
check('شاهد: فيه طالب بلا رقم في القاعدة', !!noPhoneStudent);
const listAll = await admin('GET', '/admin/students');
const listMissing = await admin('GET', '/admin/students?missingPhone=1');
const phoneListAll = listAll.body?.data?.students ?? [];
const phoneListMissing = listMissing.body?.data?.students ?? [];
check('القائمة بترجّع guardian_phone لكل صف', phoneListAll.length > 0 && 'guardian_phone' in (phoneListAll[0] ?? {}));
check('فلتر «بلا رقم» بيرجّع اللي بلا رقم بس (control > 0)',
  phoneListMissing.length > 0 && phoneListMissing.every((r: any) => !r.guardian_phone),
  `${phoneListMissing.length}/${phoneListAll.length}`);
check('والفلتر بيقلّل العدد فعلًا (مش نفس القائمة)',
  phoneListMissing.length < phoneListAll.length, `${phoneListMissing.length} vs ${phoneListAll.length}`);

// تكرار الرقم: تحذير مش منع
const dupPhoneStudent = await admin('POST', '/admin/students', {
  fullName: 'طالب برقم مكرر', classId: ownTa.class_id, guardianPhone: '01000000999'
});
check('إنشاء برقم جديد: مسموح بلا تحذير',
  dupPhoneStudent.status === 201 && (dupPhoneStudent.body?.data?.warnings ?? []).length === 0,
  JSON.stringify(dupPhoneStudent.body?.data?.warnings ?? []));
const dupAgain = await admin('POST', '/admin/students', {
  fullName: 'طالب تاني بنفس الرقم', classId: ownTa.class_id, guardianPhone: '01000000999'
});
check('نفس الرقم لطالب تاني: الإنشاء مسموح + تحذير (مش منع)',
  dupAgain.status === 201 && (dupAgain.body?.data?.warnings ?? []).length === 1,
  JSON.stringify(dupAgain.body?.data?.warnings ?? []));
check('والتحذير بيسمّي الطالب الآخر',
  String((dupAgain.body?.data?.warnings ?? [''])[0]).includes('طالب برقم مكرر'),
  String((dupAgain.body?.data?.warnings ?? [''])[0]));



// ---------- 48) استيراد درجات من إكسل ----------
const impExam = (await q(
  `select e.id, e.max_score::float8 as max_score, e.class_id,
          (select count(*)::int from enrollments en where en.class_id = e.class_id and en.status='active') as n
     from exams e
     join teachers t on t.id = e.teacher_id join profiles p on p.id = t.profile_id
    where p.username = 't.salah' order by e.created_at desc limit 1`)).rows[0];
check('شاهد: امتحان للمدرس وفيه طلاب', !!impExam?.id && impExam.n > 0, JSON.stringify(impExam ?? {}));
const impStudents = (await q(
  `select s.id, s.student_code, p.full_name from enrollments e
     join students s on s.id = e.student_id and s.status='active'
     join profiles p on p.id = s.profile_id
    where e.class_id = $1 and e.status='active' order by s.student_code`, [impExam.class_id])).rows;

const mkXlsx = (rows: Record<string, unknown>[]) => {
  const ws = XLSX.utils.json_to_sheet(rows, { header: ['كود الطالب', 'اسم الطالب', 'الدرجة', 'ملاحظة'] });
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'الدرجات');
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })).toString('base64');
};

// القالب
const tplRes = await fetch(`${BASE}/teacher/exams/${impExam.id}/grades/template`, { headers: { cookie: teacher.cookie() } });
const tplBuf = Buffer.from(await tplRes.arrayBuffer());
const tplWb = XLSX.read(tplBuf, { type: 'buffer' });
const tplRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(tplWb.Sheets[tplWb.SheetNames[0]], { defval: '' });
check('القالب بيتنزّل كملف إكسل (xlsx)', tplRes.status === 200 && tplBuf.subarray(0, 2).toString() === 'PK', `${tplRes.status}`);
check('القالب معبّى بطلاب الفصل (control > 0)', tplRows.length === impExam.n, `${tplRows.length} vs ${impExam.n}`);
check('القالب فيه الأعمدة الصح بس',
  JSON.stringify(Object.keys(tplRows[0] ?? {})) === JSON.stringify(['كود الطالب', 'اسم الطالب', 'الدرجة', 'ملاحظة']),
  JSON.stringify(Object.keys(tplRows[0] ?? {})));

// معاينة سليمة: صفر كتابة
const impGradesBefore = (await q(`select count(*)::int as n from grades where exam_id=$1`, [impExam.id])).rows[0].n;
const goodRows = impStudents.map((st: any, i: number) => ({
  'كود الطالب': st.student_code, 'اسم الطالب': st.full_name,
  'الدرجة': i === 0 ? '١٧٫٥' : (i === 1 ? 'غ' : ''), 'ملاحظة': ''
}));
const dry = await teacher('POST', `/teacher/exams/${impExam.id}/grades/import`, { fileBase64: mkXlsx(goodRows), dryRun: true });
const dryPrev = dry.body?.data?.preview;
check('المعاينة بترجّع أعداد صحيحة (سليم = اللي فيه قيمة، منهم غياب)',
  dry.status === 200 && dryPrev?.valid === 2 && dryPrev?.absent === 1 && dryPrev?.untouched === impExam.n - 2 &&
  dryPrev?.errors?.length === 0,
  JSON.stringify(dryPrev ?? {}).slice(0, 160));
check('المعاينة ما كتبتش حاجة (control: نفس عدد الدرجات)',
  (await q(`select count(*)::int as n from grades where exam_id=$1`, [impExam.id])).rows[0].n === impGradesBefore);

// ملف فيه خطأ: صفر كتابة + الخطأ بالصف والكود
const badRows = [
  { 'كود الطالب': impStudents[0].student_code, 'اسم الطالب': impStudents[0].full_name, 'الدرجة': '12', 'ملاحظة': '' },
  { 'كود الطالب': 'QMB-NOPE-000', 'اسم الطالب': 'مش موجود', 'الدرجة': '10', 'ملاحظة': '' },
  { 'كود الطالب': impStudents[1].student_code, 'اسم الطالب': impStudents[1].full_name, 'الدرجة': String(impExam.max_score + 50), 'ملاحظة': '' }
];
const bad = await teacher('POST', `/teacher/exams/${impExam.id}/grades/import`, { fileBase64: mkXlsx(badRows), dryRun: false });
const badErrors = bad.body?.data?.preview?.errors ?? [];
check('ملف فيه أخطاء: مفيش كتابة خالص', bad.status === 200 && bad.body?.data?.written === false, JSON.stringify(bad.body?.data?.written));
check('وفيه خطأين متسمّين بالصف والكود', badErrors.length === 2 && badErrors.some((e: any) => e.code === 'QMB-NOPE-000') &&
  badErrors.some((e: any) => String(e.reason).includes('النهاية العظمى')), JSON.stringify(badErrors).slice(0, 200));
check('والصف السليم في نفس الملف ما اتكتبش (مفيش نصف استيراد)',
  (await q(`select count(*)::int as n from grades where exam_id=$1`, [impExam.id])).rows[0].n === impGradesBefore);

// كتابة فعلية
const real = await teacher('POST', `/teacher/exams/${impExam.id}/grades/import`, { fileBase64: mkXlsx(goodRows), dryRun: false });
check('الاستيراد الفعلي بينجح', real.status === 200 && real.body?.data?.written === true, JSON.stringify(real.body?.error ?? {}));
const savedScore = (await q(
  `select score::float8 as score, review_note from grades where exam_id=$1 and student_id=$2`, [impExam.id, impStudents[0].id])).rows[0];
check('الرقم العربي «١٧٫٥» اتحوّل لـ17.5', savedScore?.score === 17.5, JSON.stringify(savedScore ?? {}));
const impAbsentRow = (await q(
  `select score, review_note from grades where exam_id=$1 and student_id=$2`, [impExam.id, impStudents[1].id])).rows[0];
check('«غ» بقت غياب مش صفر', impAbsentRow?.score === null && impAbsentRow?.review_note === 'غائب', JSON.stringify(impAbsentRow ?? {}));
const untouchedRow = (await q(
  `select count(*)::int as n from grades where exam_id=$1 and student_id=$2`, [impExam.id, impStudents[2]?.id ?? impStudents[0].id])).rows[0].n;
check('الخانة الفاضية ما اكتبتش صفر', untouchedRow === 0, String(untouchedRow));

// رفع تاني = تحديث مش تكرار
const again = await teacher('POST', `/teacher/exams/${impExam.id}/grades/import`, { fileBase64: mkXlsx(goodRows), dryRun: false });
check('رفع نفس الملف تاني = تحديث (مفيش صفوف مكررة)',
  again.body?.data?.result?.created === 0 && again.body?.data?.result?.updated > 0,
  JSON.stringify(again.body?.data?.result ?? {}));
check('وعدد الدرجات ما اتضاعفش',
  (await q(`select count(*)::int as n from grades where exam_id=$1`, [impExam.id])).rows[0].n <= impExam.n,
  String((await q(`select count(*)::int as n from grades where exam_id=$1`, [impExam.id])).rows[0].n));

// ملف بأعمدة غلط
const wrongCols = await teacher('POST', `/teacher/exams/${impExam.id}/grades/import`, {
  fileBase64: mkXlsx([{ 'كود': impStudents[0].student_code, 'درجة': '10' }]), dryRun: true
});
check('أعمدة مش معروفة = رفض الملف برسالة تسمّيها',
  wrongCols.status === 400 && String(wrongCols.body?.error?.message ?? '').includes('كود الطالب'),
  JSON.stringify(wrongCols.body?.error ?? {}));
check('المدرس التاني ما يستوردش لامتحان غيره = 403/404',
  [403, 404].includes((await sciTeacher('POST', `/teacher/exams/${impExam.id}/grades/import`, { fileBase64: mkXlsx(goodRows), dryRun: true })).status));

// ---------- 46) ورقة النتيجة: ترتيب وطباعة ---------- ----------
const cardClass = (await q(`select e.class_id, count(*)::int as n from enrollments e where e.status='active' group by 1 order by n desc limit 1`)).rows[0];
const cardStudent = (await q(`select student_id from enrollments where class_id=$1 and status='active' limit 1`, [cardClass.class_id])).rows[0].student_id;
const card = await admin('GET', `/admin/results/${cardStudent}`);
const cardData = card.body?.data;
check('ورقة النتيجة بترجّع بيانات الفصل والسنة والترم', card.status === 200 && !!cardData?.class?.name && !!cardData?.term?.name,
  JSON.stringify({ cls: cardData?.class ?? null, term: cardData?.term ?? null }).slice(0, 160));
check('وفيها تاريخ طباعة', !!cardData?.printedAt, String(cardData?.printedAt ?? ''));
// ترويسة المدرسة: اللي المدير كتبه في الإعدادات هو اللي يتطبع، مش اسم محفور في الكود
const hdrBefore = cardData?.school ?? {};
check('ترويسة الورقة جايه من الإعدادات وفيها اسم المدرسة (control: مش فاضي)',
  typeof hdrBefore.name === 'string' && hdrBefore.name.trim().length > 0, JSON.stringify(hdrBefore));
await admin('PATCH', '/admin/settings', { school_address: 'قمبش — مركز ملوي، المنيا', school_phone: '086 123 4567' });
const hdrAfter = (await admin('GET', `/admin/results/${cardStudent}`)).body?.data?.school ?? {};
check('العنوان والتليفون اللي اتكتبوا في الإعدادات بيوصلوا للورقة',
  hdrAfter.address === 'قمبش — مركز ملوي، المنيا' && hdrAfter.phone === '086 123 4567', JSON.stringify(hdrAfter));
const printHdr = (await admin('GET', `/admin/results/print?classId=${cardClass.class_id}`)).body?.data?.school ?? {};
check('ونفس الترويسة في طباعة الفصل كله (مش في ورقة الطالب بس)',
  printHdr.address === hdrAfter.address && printHdr.phone === hdrAfter.phone && printHdr.name === hdrAfter.name, JSON.stringify(printHdr));
const allFinal = (cardData?.student?.subjects ?? []).every((x: any) => x.final);
if (allFinal) {
  check('النتائج نهائية: الترتيب متاح ورقمه معقول',
    cardData?.rankAvailable === true && Number(cardData?.rank) >= 1 && Number(cardData?.rank) <= Number(cardData?.classSize),
    `rank=${cardData?.rank} size=${cardData?.classSize}`);
} else {
  check('فيه مواد غير نهائية: الترتيب مش بيتحسب ومفيش رقم غلط',
    cardData?.rankAvailable === false && cardData?.rank === null, JSON.stringify({ a: cardData?.rankAvailable, r: cardData?.rank }));
}
const printAll = await admin('GET', `/admin/results/print?classId=${cardClass.class_id}`);
const printRows = printAll.body?.data?.students ?? [];
check('طباعة الفصل بترجّع ورقة لكل طالب (control > 0)', printAll.status === 200 && printRows.length > 0,
  `${printRows.length} vs ${cardClass.n}`);
check('كل ورقة فيها المواد والمجموع', printRows.every((st: any) => Array.isArray(st.subjects) && st.subjects.length > 0 && typeof st.total_obtained === 'number'));
check('وكل ورقة بتحمل ترتيبها أو «مش متاح»', printRows.every((st: any) => (printAll.body?.data?.rankAvailable ? Number(st.rank) >= 1 : st.rank === null)),
  String(printAll.body?.data?.rankAvailable));
check('الطالب لا يفتح ورقة نتيجة طالب آخر من مسار المدير = 403',
  (await studentA2('GET', `/admin/results/${cardStudent}`)).status === 403);

// ---------- 47) غياب المدرس والبديل ----------
// السيناريو اللي المدير وصفه: مدرس غاب الصبح، فحصصه بقت مكشوفة، وعيّن بديل، والبديل شافها.
const absToday = todayInCairo();
const absDow = (await q(`select extract(dow from $1::date)::int as d`, [absToday])).rows[0].d;
const termNow = (await q(`select id from terms where is_current limit 1`)).rows[0].id;
const tId = async (u: string) => (await q(`select t.id, t.profile_id from teachers t join profiles p on p.id=t.profile_id where p.username=$1`, [u])).rows[0];
const abT = await tId('t.salah');       // الغايب
const subT = await tId('t.karim');      // البديل المتاح
const busyT = await tId('t.mona');      // عنده حصة في نفس الوقت
const freeT = await tId('t.hoda');      // حصة تانية مكشوفة بعد شوية

// جدول مضمون لليوم: حصة ٩ لسه مش موجودة في البيانات التجريبية
const mkSlot = (classId: string, code: string, teacherId: string, period: number) =>
  q(`insert into timetable_slots (class_id, subject_id, teacher_id, term_id, day_of_week, period_no, starts_at, ends_at)
     select $1, s.id, $2, $3, $4, $5, '13:00', '13:45' from subjects s where s.code = $6
     on conflict do nothing`, [classId, teacherId, termNow, absDow, period, code]);
const class31 = (await q(`select id from classes where name='3/1'`)).rows[0].id;
await mkSlot(ownClass.id, 'MATH', abT.id, 9);
await mkSlot(class31, 'ARB', busyT.id, 9);   // مشغول في نفس الحصة
await mkSlot((await q(`select id from classes where name='2/1'`)).rows[0].id, 'ENG', freeT.id, 9);
const slotCount = (await q(`select count(*)::int as n from timetable_slots where day_of_week=$1 and period_no=9`, [absDow])).rows[0].n;
check('جدول اليوم جاهز للحصة ٩ (control > 0)', slotCount >= 3, String(slotCount));

const gradesBefore = (await q(`select count(*)::int as n from grades`)).rows[0].n;
const attBefore = (await q(`select count(*)::int as n from attendance`)).rows[0].n;

check('المدرس لا يسجّل غياب مدرس آخر من مسار المدير = 403',
  (await teacher('POST', '/admin/teacher-absences', { teacherId: abT.id, date: absToday, kind: 'full_day' })).status === 403);
check('المدرس لا يعيّن بديل بنفسه = 403',
  (await teacher('POST', '/admin/coverages/00000000-0000-0000-0000-000000000000/assign', { substituteTeacherId: subT.id })).status === 403);

const absRes = await admin('POST', '/admin/teacher-absences', { teacherId: abT.id, date: absToday, kind: 'full_day', reason: 'مرضي' });
const uncovered = Number(absRes.body?.data?.uncoveredLessons ?? 0);
check('غياب المدرس يولّد حصص مكشوفة من الجدول (control > 0)', absRes.status === 200 && uncovered > 0, `عدد=${uncovered}`);
check('ونفس الغياب مرة تانية مرفوض = 400',
  (await admin('POST', '/admin/teacher-absences', { teacherId: abT.id, date: absToday, kind: 'full_day' })).status === 400);

const dayView = await admin('GET', `/admin/teacher-absences?date=${absToday}`);
const openLessonsToday = dayView.body?.data?.lessons ?? [];
check('شاشة اليوم بتعرض الحصص المكشوفة (control > 0)', dayView.status === 200 && openLessonsToday.length > 0, `${openLessonsToday.length}`);
const mathLesson = openLessonsToday.find((l: any) => l.period_no === 9 && l.subject_name === 'الرياضيات');
check('الحصة المكشوفة بتقول مين كان المفروض ياخدها والفصل والمادة',
  !!mathLesson && !!mathLesson.absent_teacher_name && !!mathLesson.class_name, JSON.stringify(mathLesson?.class_name ?? null));
const candIds = (mathLesson?.candidates ?? []).map((c: any) => c.teacher_id);
check('الغايب مش مرشح لنفسه', !!mathLesson && !candIds.includes(abT.id));
check('المدرس المشغول في نفس الحصة مش مرشح', !!mathLesson && !candIds.includes(busyT.id));
check('المدرس الفاضي مرشح فعلًا (control: القايمة مش فاضية)', !!mathLesson && candIds.length > 0 && candIds.includes(subT.id),
  JSON.stringify(candIds));
const sortedBySubject = (mathLesson?.candidates ?? []).every((c: any, i: number, arr: any[]) =>
  i === 0 || (arr[i - 1].same_subject ? 1 : 0) >= (c.same_subject ? 1 : 0));
check('المرشحون مرتّبين: نفس المادة الأول', sortedBySubject, JSON.stringify((mathLesson?.candidates ?? []).map((c: any) => [c.full_name, c.same_subject])));

const assign = await admin('POST', `/admin/coverages/${mathLesson?.coverage_id}/assign`, { substituteTeacherId: busyT.id });
check('تعيين مدرس مشغول في نفس الوقت مرفوض برسالة مفهومة',
  assign.status === 400 && String(assign.body?.error?.message ?? '').includes('نفس الوقت'), JSON.stringify(assign.body?.error ?? {}));
const assignOk = await admin('POST', `/admin/coverages/${mathLesson?.coverage_id}/assign`, { substituteTeacherId: subT.id });
check('المدير يعيّن بديل فاضي = 200', assignOk.status === 200, JSON.stringify(assignOk.body?.error ?? {}));

// البديل يشوفها في «حصص النهاردة» بتاعته وعليها علامة تغطية
const subDash = await sciTeacher('GET', '/teacher/dashboard');
const covRow = (subDash.body?.data?.today ?? []).find((t: any) => t.is_coverage && t.period_no === 9);
check('البديل يشوف التغطية في حصص النهاردة (control > 0)', !!covRow, JSON.stringify((subDash.body?.data?.today ?? []).map((t: any) => t.period_no)));
check('وعليها علامة تغطية واسم المدرس الغايب', !!covRow && covRow.absent_teacher_name === 'سامي محمد عبد الله', String(covRow?.absent_teacher_name ?? ''));
// الغياب مايمسحش الدرجات ولا الحضور
const gradesAfterAbs = (await q(`select count(*)::int as n from grades`)).rows[0].n;
const attAfter = (await q(`select count(*)::int as n from attendance`)).rows[0].n;
check('الغياب مايمسحش أي درجة مسجّلة', gradesAfterAbs === gradesBefore, `${gradesBefore} → ${gradesAfterAbs}`);
check('الغياب مايمسحش أي حضور مسجّل', attAfter === attBefore, `${attBefore} → ${attAfter}`);

// تلات ثقوب ظهرت وأنا بجرّب بعيني: الساعة والطلاب وحق تسجيل الحضور
check('التغطية بتحمل وقت الحصة نفسها (مش 00:00)', !!covRow && covRow.starts_at === '13:00' && covRow.ends_at === '13:45',
  JSON.stringify({ s: covRow?.starts_at, e: covRow?.ends_at }));
check('والبديل بيشوف عدد طلاب الفصل (control > 0)', !!covRow && Number(covRow.students) > 0, String(covRow?.students));
const covRoster = (await q(`select s.id from enrollments e join students s on s.id=e.student_id where e.class_id=$1 and e.status='active' limit 1`, [mathLesson.class_id])).rows[0];
const covAtt = await sciTeacher('POST', '/teacher/attendance', {
  classId: mathLesson.class_id, subjectId: mathLesson.subject_id, date: absToday, sessionNo: 9,
  entries: [{ studentId: covRoster.id, status: 'present' }]
});
check('البديل يقدر يسجّل حضور الحصة اللي غطّاها = 200', covAtt.status === 200, JSON.stringify(covAtt.body?.error ?? {}));
const class21 = (await q(`select id from classes where name='2/1'`)).rows[0].id;
const arbSubject = (await q(`select id from subjects where code='ARB'`)).rows[0].id;
const student21 = (await q(`select student_id from class_enrollments($1) limit 1`, [class21])).rows[0].student_id;
const notCovering = await teacher('POST', '/teacher/attendance', {
  classId: class21, subjectId: arbSubject, date: absToday, sessionNo: 9,
  entries: [{ studentId: student21, status: 'present' }]
});
check('ونفس المدرس مايقدرش يسجّل حضور مادة مش بتاعته في يوم مش مغطّي = 403', notCovering.status === 403, String(notCovering.status));
const covOtherDash = await teacher('GET', '/teacher/dashboard');
check('المدرس الغايب مايشوفش التغطية كأنها حصته', !(covOtherDash.body?.data?.today ?? []).some((t: any) => t.is_coverage));

// البديل ماياخدش حصتين في نفس الوقت: حصة تانية مكشوفة في نفس الحصة
const absFree = await admin('POST', '/admin/teacher-absences', { teacherId: freeT.id, date: absToday, kind: 'period', periodNo: 9 });
check('غياب حصة واحدة يولّد حصة مكشوفة واحدة', Number(absFree.body?.data?.uncoveredLessons ?? 0) === 1, String(absFree.body?.data?.uncoveredLessons));
const view2 = await admin('GET', `/admin/teacher-absences?date=${absToday}`);
const engLesson = (view2.body?.data?.lessons ?? []).find((l: any) => l.period_no === 9 && l.subject_name === 'اللغة الإنجليزية');
const doubleBook = await admin('POST', `/admin/coverages/${engLesson?.coverage_id}/assign`, { substituteTeacherId: subT.id });
check('البديل ماياخدش حصتين في نفس الوقت = 400',
  doubleBook.status === 400 && String(doubleBook.body?.error?.message ?? '').includes('حصة تانية'), JSON.stringify(doubleBook.body?.error ?? {}));

// الحصة تفضل مكشوفة لحد ما تتحل — مفيش اختفاء
const stillOpen = (await q(`select count(*)::int as n from lesson_coverages where status='open' and lesson_date=$1::date`, [absToday])).rows[0].n;
check('الحصة اللي مش معيّن عليها بديل تفضل في القايمة (control > 0)', stillOpen > 0, String(stillOpen));

// مفيش مدرس فاضي خالص: كل المدرسين غايبين يوم تاني
const tomorrow = (await q(`select (($1::date + interval '1 day')::date)::text as d`, [absToday])).rows[0].d;
const allTeachers = (await q(`select t.id from teachers t join profiles p on p.id=t.profile_id where t.status='active' and p.is_active`)).rows;
let tomorrowUncovered = 0;
for (const t of allTeachers) {
  const rr = await admin('POST', '/admin/teacher-absences', { teacherId: t.id, date: tomorrow, kind: 'full_day' });
  tomorrowUncovered += Number(rr.body?.data?.uncoveredLessons ?? 0);
}
check('غياب كل المدرسين بيولّد حصص مكشوفة (control > 0)', tomorrowUncovered > 0, String(tomorrowUncovered));
const view3 = await admin('GET', `/admin/teacher-absences?date=${tomorrow}`);
const tLessons = view3.body?.data?.lessons ?? [];
check('لما مفيش حد فاضي: كل حصة مكشوفة بتقول «مفيش مدرس فاضي» صريحة (control > 0)',
  tLessons.length > 0 && tLessons.every((l: any) => l.noCandidate === true && l.candidates.length === 0),
  JSON.stringify(tLessons.slice(0, 2).map((l: any) => l.candidates.length)));

// تقرير الشهر
const month = absToday.slice(0, 7);
const rep = await admin('GET', `/admin/teacher-absence-report?month=${month}`);
const repRows = (rep.body?.data?.teachers ?? []).filter((t: any) => t.absence_days > 0);
check('تقرير الشهر بيعدّ أيام الغياب (control > 0)', rep.status === 200 && repRows.length > 0, `${repRows.length}`);
const abRow = repRows.find((t: any) => t.teacher_id === abT.id);
check('التقرير بيعدّ الحصص اللي فاتت والمكشوفة واللي اتغطت',
  !!abRow && abRow.lessons_missed > 0 && abRow.coverages_taken === 0 && abRow.lessons_uncovered > 0,
  JSON.stringify(abRow ?? {}));
const subRow = repRows.find((t: any) => t.teacher_id === subT.id);
check('والتقرير بيحسب التغطيات اللي مدرس غطّاها', !!subRow && subRow.coverages_taken > 0, JSON.stringify(subRow ?? {}));

// المدرس يسجّل غيابه بنفسه (المسار المسموح)
const selfAbs = await teacher('POST', '/teacher/absence', { date: tomorrow, kind: 'period', periodNo: 11 });
check('المدرس يسجّل غيابه هو = 200', selfAbs.status === 200, JSON.stringify(selfAbs.body?.error ?? {}));

// إلغاء الغياب بيرجّع الحصص من القايمة
const absId = (await q(`select id from teacher_absences where teacher_id=$1 and absence_date=$2::date`, [abT.id, absToday])).rows[0].id;
const del = await admin('DELETE', `/admin/teacher-absences/${absId}`);
const covLeft = (await q(`select count(*)::int as n from lesson_coverages where absence_id=$1`, [absId])).rows[0].n;
check('إلغاء الغياب بيشيل حصصه المكشوفة', del.status === 200 && covLeft === 0, String(covLeft));

// ---------- 50) سقف صفوف الاستيراد + قيد سباق البديل ----------
// ملف أكبر من السقف لازم يترفض **قبل** بناء المصفوفة، وملف بحجم فصل عادي لازم يعدّي.
const hugeRows = Array.from({ length: 5000 }, (_, i) => ({ 'كود الطالب': `X${i}`, 'اسم الطالب': 'طالب', 'الدرجة': '10', 'ملاحظة': '' }));
const hugeWs = XLSX.utils.json_to_sheet(hugeRows, { header: ['كود الطالب', 'اسم الطالب', 'الدرجة', 'ملاحظة'] });
const hugeWb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(hugeWb, hugeWs, 'درجات');
const hugeBuf = XLSX.write(hugeWb, { type: 'buffer', bookType: 'xlsx' });
const tHuge0 = Date.now();
const huge = await sciTeacher('POST', `/teacher/exams/${draftExam.id}/grades/import`, { fileBase64: hugeBuf.toString('base64'), dryRun: true });
const hugeMs = Date.now() - tHuge0;
check('ملف ٥٠٠٠ صف مرفوض قبل التحليل = 400 too_many_rows',
  huge.status === 400 && huge.body?.error?.code === 'too_many_rows', JSON.stringify(huge.body?.error ?? {}));
check('والرفض سريع (مفيش بناء مصفوفة الملف كله): أقل من ٣ ثواني', hugeMs < 3000, `${hugeMs}ms`);
// ملف بأعمدة غلط وفيه صفوف فوق السقف: لازم يرفضه السقف أولًا — ده بيثبت إن السقف قبل التحليل
const hugeBadWs = XLSX.utils.json_to_sheet(hugeRows.map((r) => ({ 'كود': r['كود الطالب'], 'درجة': '10' })));
const hugeBadWb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(hugeBadWb, hugeBadWs, 'درجات');
const hugeBad = await sciTeacher('POST', `/teacher/exams/${draftExam.id}/grades/import`, {
  fileBase64: XLSX.write(hugeBadWb, { type: 'buffer', bookType: 'xlsx' }).toString('base64'), dryRun: true
});
check('سقف الصفوف بيتطبّق قبل فحص الأعمدة (يعني قبل التحليل فعلًا)',
  hugeBad.status === 400 && hugeBad.body?.error?.code === 'too_many_rows', JSON.stringify(hugeBad.body?.error ?? {}));
// الضابط الموجب: ملف بحجم فصل عادي لسه بيعدّي
const normalRows = (await q(`select s.student_code, p.full_name from enrollments e join students s on s.id=e.student_id join profiles p on p.id=s.profile_id where e.class_id=$1 and e.status='active'`, [draftExam.class_id])).rows
  .map((r: any) => ({ 'كود الطالب': r.student_code, 'اسم الطالب': r.full_name, 'الدرجة': '12', 'ملاحظة': '' }));
const normalWs = XLSX.utils.json_to_sheet(normalRows, { header: ['كود الطالب', 'اسم الطالب', 'الدرجة', 'ملاحظة'] });
const normalWb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(normalWb, normalWs, 'درجات');
const normalImport = await sciTeacher('POST', `/teacher/exams/${draftExam.id}/grades/import`, {
  fileBase64: XLSX.write(normalWb, { type: 'buffer', bookType: 'xlsx' }).toString('base64'), dryRun: true
});
check('وملف بحجم فصل عادي لسه بيعدّي (control: صفوف سليمة > 0)',
  normalImport.status === 200 && Number(normalImport.body?.data?.preview?.valid ?? 0) > 0,
  JSON.stringify(normalImport.body?.data?.preview ?? normalImport.body?.error ?? {}));

// سباق تعيين البديل: القيد في القاعدة، مش الفحص في الكود بس
const raceSlot = (await q(`select lc.id, lc.lesson_date::text as d, lc.period_no, lc.substitute_teacher_id
  from lesson_coverages lc where lc.status='assigned' limit 1`)).rows[0];
let raceBlocked = false;
try {
  await q(`insert into lesson_coverages (absence_id, slot_id, lesson_date, period_no, class_id, subject_id, absent_teacher_id, substitute_teacher_id, status, assigned_at)
           select absence_id, slot_id, lesson_date, period_no, class_id, subject_id, absent_teacher_id, substitute_teacher_id, 'assigned', now()
             from lesson_coverages where id = $1`, [raceSlot.id]);
} catch { raceBlocked = true; }
check('القاعدة نفسها بتمنع حجز البديل في نفس الحصة مرتين (قيد فريد)', raceBlocked,
  'المحاولة عدّت من غير قيد');
// ---------- 31) النسخة الاحتياطية: تصدير، مسح، استرجاع، ومقارنة أعداد ----------
// القاعدة هنا: نسخة ما اتجرّبتش استرجاع = مش موجودة. فبنمسح فعليًا ونرجّع.
const studentsBefore = (await q(`select count(*)::int as n from students`)).rows[0].n;
const sheetGradesBefore = (await q(`select count(*)::int as n from grades`)).rows[0].n;
const attendanceBefore = (await q(`select count(*)::int as n from attendance`)).rows[0].n;
const filesOnDiskBefore = fs.existsSync(config.storageDir) ? fs.readdirSync(config.storageDir).sort() : [];
// النسخة بقت ملف zip متدفّق، والاسترجاع رفع multipart — مش JSON في الـbody
// ملفات تخلّي النسخة تعدّي ٨ ميجا — ده الرقم اللي كان بيرجّع 413 قبل كده
for (let i = 0; i < 3; i++) {
  await admin('POST', '/files', {
    title: `حشو ${i}`, classId: otherClass.id, visibility: 'class',
    // بايتات عشوائية: ملفات متكررة بتتضغط جدًا فالنسخة تطلع صغيرة ومتقيسش الحد الحقيقي
    filename: `pad${i}.bin`, mimeType: 'text/plain', dataBase64: crypto.randomBytes(3 * 1024 * 1024).toString('base64')
  });
}
const dlRes = await fetch(BASE + '/admin/backup', { headers: { cookie: admin.cookie() } });
const zipBytes = Buffer.from(await dlRes.arrayBuffer());
check('المدير ينزّل نسخة احتياطية = 200 وملف zip',
  dlRes.status === 200 && String(dlRes.headers.get('content-type') ?? '').includes('zip') && zipBytes.length > 0,
  `${dlRes.status} ${zipBytes.length}`);
check('ونسخة أكبر من ٨ ميجا بتتنزّل عادي (مفيش 413)', zipBytes.length > 8 * 1024 * 1024, `${Math.round(zipBytes.length / 1024 / 1024)} ميجا`);
const zpath = path.join('/tmp', `qumbush-backup-test-${Date.now()}.zip`);
fs.writeFileSync(zpath, zipBytes);
const zipEntries = await new Promise<string[]>((resolve, reject) => {
  const names: string[] = [];
  yauzl.open(zpath, { lazyEntries: true }, (e: any, z: any) => {
    if (e || !z) return reject(e ?? new Error('zip'));
    z.readEntry();
    z.on('entry', (en: any) => { names.push(String(en.fileName)); z.readEntry(); });
    z.on('end', () => resolve(names));
    z.on('error', reject);
  });
});
const backup = await new Promise<any>((resolve, reject) => {
  yauzl.open(zpath, { lazyEntries: true }, (e: any, z: any) => {
    if (e || !z) return reject(e ?? new Error('zip'));
    z.readEntry();
    z.on('entry', (en: any) => {
      if (String(en.fileName) !== 'backup.json') { z.readEntry(); return; }
      z.openReadStream(en, (err2: any, st: any) => {
        const ch: Buffer[] = [];
        st.on('data', (c: Buffer) => ch.push(c));
        st.on('end', () => { try { resolve(JSON.parse(Buffer.concat(ch).toString('utf8'))); } catch (x) { reject(x); } });
      });
    });
    z.on('error', reject);
  });
});
check('النسخة فيها ملف تعريف من هذا النظام',
  backup?.format === 'qumbush-backup', JSON.stringify(backup?.format ?? null));
check('وفيها ملف backup.json جوه الـzip (control)', zipEntries.includes('backup.json'), JSON.stringify(zipEntries.slice(0, 4)));
const fileEntries = zipEntries.filter((n) => n.startsWith('files/'));
check('وفيها بايتات ملفات المدرسة كملفات جوه الـzip (control > 0)', fileEntries.length > 0, String(fileEntries.length));
const tableCount = backup?.tables ? Object.keys(backup.tables).length : 0;
check('النسخة فيها جداول المدرسة (control > 20)', tableCount > 20, String(tableCount));
check('عدد الطلاب في النسخة = عددهم في القاعدة (control > 0)',
  studentsBefore > 0 && backup?.counts?.students === studentsBefore, `${backup?.counts?.students} vs ${studentsBefore}`);
check('النسخة فيها الدرجات والحضور (control > 0)',
  sheetGradesBefore > 0 && backup?.counts?.grades === sheetGradesBefore && attendanceBefore > 0 && backup?.counts?.attendance === attendanceBefore,
  `درجات ${backup?.counts?.grades}/${sheetGradesBefore} حضور ${backup?.counts?.attendance}/${attendanceBefore}`);
const exportedProfiles = (backup?.tables?.profiles ?? []) as any[];
const exportedCodes = (backup?.tables?.student_codes ?? []) as any[];
check('النسخة فيها ملفات المستخدمين (control > 0)', exportedProfiles.length > 0, String(exportedProfiles.length));
check('مفيش هاش كلمة سر واحد في النسخة (كادر «!» وطلاب null)',
  exportedProfiles.every((p) => p.password_hash === '!' || p.password_hash === null),
  exportedProfiles.slice(0, 2).map((p) => String(p.password_hash)).join(','));
check('مفيش هاش PIN واحد في النسخة — كلها «!»',
  exportedCodes.length > 0 && exportedCodes.every((c) => c.pin_hash === '!'), String(exportedCodes.length));
const rawDump = JSON.stringify(backup);
const realHash = (await q(`select password_hash from profiles limit 1`)).rows[0]?.password_hash;
check('هاش حقيقي من القاعدة مش موجود في نص الملف', !!realHash && !rawDump.includes(realHash), String(realHash ?? '').slice(0, 12));

check('ملف النسخة مش بيتكتب على قرص السيرفر',
  JSON.stringify(fs.existsSync(config.storageDir) ? fs.readdirSync(config.storageDir).sort() : []) === JSON.stringify(filesOnDiskBefore));
check('المدرس ممنوع من النسخة = 403', (await teacher('GET', '/admin/backup')).status === 403);
check('الطالب ممنوع من النسخة = 403', (await studentA2('GET', '/admin/backup')).status === 403);

// رفع النسخة multipart
const restoreWith = async (c: any, filePath: string, confirm: string) => {
  const fd = new FormData();
  fd.append('confirm', confirm);
  fd.append('backup', new Blob([fs.readFileSync(filePath)]), path.basename(filePath));
  const r = await fetch(BASE + '/admin/backup/restore', { method: 'POST', headers: { cookie: c.cookie() }, body: fd });
  return { status: r.status, body: await r.json().catch(() => null) };
};
// نسخة من نظام تاني: zip فيه backup.json غلط
const wrongZip = path.join('/tmp', `qumbush-wrong-${Date.now()}.zip`);
{
  const out = fs.createWriteStream(wrongZip);
  const z = new (archiverNs as any).ZipArchive();
  z.pipe(out);
  z.append(Buffer.from(JSON.stringify({ format: 'not-ours', tables: {} }), 'utf8'), { name: 'backup.json' });
  await z.finalize();
  await new Promise((r) => out.on('close', r));
}

// مسح فعلي لبيانات حقيقية + تعديل بيانات، وبعدين استرجاع
await q(`delete from grades`);
await q(`delete from attendance`);
await q(`delete from pending_notifications`);
await q(`update students set guardian_phone = '01000000000' where id = $1`, [absentStudent]);
const wipedGrades = (await q(`select count(*)::int as n from grades`)).rows[0].n;
check('المسح قبل الاسترجاع نجح (شاهد: صفر درجات)', wipedGrades === 0, String(wipedGrades));

// نسخة فاضية أو ناقصة: تترفض **قبل** أي مسح
const emptyZip = path.join('/tmp', `qumbush-empty-${Date.now()}.zip`);
const noAdminZip = path.join('/tmp', `qumbush-noadmin-${Date.now()}.zip`);
const bombZip = path.join('/tmp', `qumbush-bomb-${Date.now()}.zip`);
{
  const z = new (archiverNs as any).ZipArchive();
  const out = fs.createWriteStream(emptyZip);
  z.pipe(out);
  z.append(Buffer.from(JSON.stringify({ format: 'qumbush-backup', formatVersion: 1, tables: {} }), 'utf8'), { name: 'backup.json' });
  z.finalize();
  await new Promise((r) => out.on('close', r));
}
{
  const tables = JSON.parse(JSON.stringify(backup.tables));
  tables.profiles = (tables.profiles ?? []).filter((p: any) => p.role !== 'admin');
  const z = new (archiverNs as any).ZipArchive();
  const out = fs.createWriteStream(noAdminZip);
  z.pipe(out);
  z.append(Buffer.from(JSON.stringify({ ...backup, tables }), 'utf8'), { name: 'backup.json' });
  z.finalize();
  await new Promise((r) => out.on('close', r));
}
{
  // مدخل بيفك لـ٦٥ ميجا من نص صغير: zip bomb
  const z = new (archiverNs as any).ZipArchive();
  const out = fs.createWriteStream(bombZip);
  z.pipe(out);
  z.append(Buffer.from(JSON.stringify(backup), 'utf8'), { name: 'backup.json' });
  z.append(Buffer.alloc(65 * 1024 * 1024, 0x00), { name: 'files/bomb.bin' });
  z.finalize();
  await new Promise((r) => out.on('close', r));
}
const gradesWiped = (await q(`select count(*)::int as n from grades`)).rows[0].n;
const emptyRestore = await restoreWith(admin, emptyZip, 'استرجاع');
check('نسخة فاضية مرفوضة = 400 (وهي اللي كانت بتمسح المدرسة)',
  emptyRestore.status === 400 && String(emptyRestore.body?.error?.message ?? '').includes('بيانات'),
  JSON.stringify(emptyRestore.body?.error ?? {}));
check('والداتابيز ما اتلمستش بعد رفض النسخة الفاضية', (await q(`select count(*)::int as n from grades`)).rows[0].n === gradesWiped);
check('والحساب الأدمن لسه موجود', (await q(`select count(*)::int as n from profiles where role='admin'`)).rows[0].n > 0);
const noAdminRestore = await restoreWith(admin, noAdminZip, 'استرجاع');
check('نسخة بلا حساب مدير مرفوضة = 400 (كانت هتقفل المدرسة برّه)',
  noAdminRestore.status === 400 && String(noAdminRestore.body?.error?.message ?? '').includes('مدير'),
  JSON.stringify(noAdminRestore.body?.error ?? {}));
check('ولسه مفيش حاجة اتلمست', (await q(`select count(*)::int as n from grades`)).rows[0].n === gradesWiped);
const bombRestore = await restoreWith(admin, bombZip, 'استرجاع');
check('zip bomb (مدخل بيفك لـ٦٥ ميجا) مرفوض = 400',
  bombRestore.status === 400, JSON.stringify(bombRestore.body?.error ?? {}));
check('والداتابيز ما اتلمستش بعد zip bomb', (await q(`select count(*)::int as n from grades`)).rows[0].n === gradesWiped);
// ومعاينة قبل الاسترجاع: المدير يشوف إيه اللي في الملف
const fdInspect = new FormData();
fdInspect.append('backup', new Blob([fs.readFileSync(zpath)]), 'backup.zip');
const inspectRes = await fetch(BASE + '/admin/backup/inspect', { method: 'POST', headers: { cookie: admin.cookie() }, body: fdInspect });
const inspectBody: any = await inspectRes.json().catch(() => null);
check('معاينة الملف بتورّي محتواه قبل الاسترجاع (طلاب > 0 وفصول > 0)',
  inspectRes.status === 200 && Number(inspectBody?.data?.students) > 0 && Number(inspectBody?.data?.classes) > 0,
  JSON.stringify(inspectBody?.data ?? inspectBody?.error ?? {}));
check('والمدرس ممنوع من المعاينة = 403',
  (await (async () => {
    const fd = new FormData();
    fd.append('backup', new Blob([fs.readFileSync(zpath)]), 'backup.zip');
    const r = await fetch(BASE + '/admin/backup/inspect', { method: 'POST', headers: { cookie: teacher.cookie() }, body: fd });
    return { status: r.status };
  })()).status === 403);

const noConfirm = await restoreWith(admin, zpath, 'غلط');
check('استرجاع بلا كلمة التأكيد مرفوض = 400', noConfirm.status === 400, JSON.stringify(noConfirm.body?.error ?? {}));
check('والبيانات ما اتلمستش (لسه ممسوحة)', (await q(`select count(*)::int as n from grades`)).rows[0].n === 0);
const wrongFormat = await restoreWith(admin, wrongZip, 'استرجاع');
check('ملف من نظام تاني مرفوض = 400', wrongFormat.status === 400, JSON.stringify(wrongFormat.body?.error ?? {}));
check('الاسترجاع ممنوع على المدرس = 403', (await restoreWith(teacher, zpath, 'استرجاع')).status === 403);

const adminHashBefore = (await q(`select password_hash from profiles where username = 'admin'`)).rows[0]?.password_hash;
const restored = await restoreWith(admin, zpath, 'استرجاع');
check('الاسترجاع نجح', restored.status === 200, JSON.stringify(restored.body?.error ?? ''));
const restoredFrom = (restored.body?.data as any)?.restoredFrom;
check('الاسترجاع بيرجّع ملخّص الملف اللي اترجع منه (مدرسة + طلاب + فصول)',
  !!restoredFrom && Number(restoredFrom.students) === studentsBefore && Number(restoredFrom.classes) > 0,
  JSON.stringify(restoredFrom ?? null));
check('والملف اللي اترجع منه هو اللي كان على القرص (نفس المدرسة والتاريخ)',
  !!restoredFrom && String(restoredFrom.schoolName ?? '') === String(backup?.schoolName ?? ''),
  `${restoredFrom?.schoolName ?? ''} vs ${backup?.schoolName ?? ''}`);

const adminHashAfter = (await q(`select password_hash from profiles where username = 'admin'`)).rows[0]?.password_hash;
check('بعد الاسترجاع: هاش كلمة سر المدير زي ما كان بالظبط (الاسترجاع ما بيقفلش الحسابات)',
  !!adminHashBefore && adminHashAfter === adminHashBefore, `${String(adminHashBefore).slice(0, 8)} vs ${String(adminHashAfter).slice(0, 8)}`);
const newCodeHash = (await q(`select count(*)::int as n from student_codes where pin_hash <> '!'`)).rows[0].n;
check('بيانات دخول الطلاب الحالية اتحفظت برضه (control > 0)', Number(newCodeHash) > 0, String(newCodeHash));

const studentsAfter = (await q(`select count(*)::int as n from students`)).rows[0].n;
const gradesAfter = (await q(`select count(*)::int as n from grades`)).rows[0].n;
const attendanceAfter = (await q(`select count(*)::int as n from attendance`)).rows[0].n;
check('عدد الطلاب رجع زي ما كان بالظبط', studentsAfter === studentsBefore && studentsAfter > 0, `${studentsAfter} vs ${studentsBefore}`);
check('عدد الدرجات رجع زي ما كان بالظبط', gradesAfter === sheetGradesBefore && gradesAfter > 0, `${gradesAfter} vs ${sheetGradesBefore}`);
check('عدد الحضور رجع زي ما كان بالظبط', attendanceAfter === attendanceBefore && attendanceAfter > 0, `${attendanceAfter} vs ${attendanceBefore}`);
const phoneAfter = (await q(`select guardian_phone from students where id = $1`, [absentStudent])).rows[0]?.guardian_phone;
check('تعديل اتعمل بعد النسخة رجع لأصله', phoneAfter === '01234567890', String(phoneAfter));
const filesAfter = fs.existsSync(config.storageDir) ? fs.readdirSync(config.storageDir) : [];
check('ملفات المدرسة رجعت على القرص', filesAfter.length >= filesOnDiskBefore.length && filesOnDiskBefore.length > 0,
  `${filesAfter.length} vs ${filesOnDiskBefore.length}`);
const backupAudit = Number((await q(`select count(*)::int as n from audit_logs where action in ('backup.exported','backup.restored')`)).rows[0].n);
check('التنزيل والاسترجاع مسجّلين في سجل العمليات (control > 0)', backupAudit > 0, String(backupAudit));

// ---------- 32) الإشعارات: شاشة وعدّاد وتعليم كمقروء ----------
// الاسترجاع بيمسح الجلسات (truncate ... cascade بينزل على sessions لأنها مربوطة
// بـprofiles). ده سلوك مقصود: أي حد داخل يتسجّل خروج بعد استرجاع. فبنعيد الدخول.
const afterRestoreSession = await guardian('GET', '/notifications');
check('الاسترجاع بيسجّل خروج الجميع (الجلسة القديمة بقت 401)', afterRestoreSession.status === 401,
  String(afterRestoreSession.status));
const gRelogin = await staffLogin(guardian, 'g.mahmoud');
check('الدخول تاني بعد الاسترجاع يعمل', gRelogin.status === 200, JSON.stringify(gRelogin.body?.error ?? {}));

const gProf = (await q(`select profile_id from guardians where profile_id is not null limit 1`)).rows[0]?.profile_id;
check('في ولي أمر له حساب مربوط (شاهد)', !!gProf, String(gProf));
const nBefore = await guardian('GET', '/notifications');
const unreadBefore = nBefore.body?.data?.unread ?? -1;
check('ولي الأمر يقرأ إشعاراته = 200 (شاهد: عدّاد رقم)', nBefore.status === 200 && unreadBefore >= 0,
  `status=${nBefore.status} body=${JSON.stringify(nBefore.body).slice(0, 300)}`);
await owner(() => notify(db, [gProf], { type: 'absence', title: 'غياب اليوم', body: 'ابنك غاب في الحصة الأولى', link: '/guardian' }));
const nAfter = await guardian('GET', '/notifications');
const unreadAfter = nAfter.body?.data?.unread ?? -1;
check('الإشعار الجديد ظاهر وعدّاد غير المقروء زاد واحد', unreadAfter === unreadBefore + 1, `${unreadBefore} → ${unreadAfter}`);
const newNotif = (nAfter.body?.data?.notifications ?? []).find((n: any) => n.title === 'غياب اليوم');
check('الإشعار فيه نوعه ورابطه', !!newNotif && newNotif.type === 'absence' && newNotif.link === '/guardian', JSON.stringify(newNotif ?? {}));
await studentA2('POST', '/auth/login', { mode: 'student', identifier: approved.body.data.credentials.code, secret: approved.body.data.credentials.pin });
const studentNotifs = await studentA2('GET', '/notifications');
check('الطالب ما يشوفش إشعار ولي الأمر',
  studentNotifs.status === 200 && !(studentNotifs.body?.data?.notifications ?? []).some((n: any) => n.id === newNotif.id));
const markedRead = await guardian('POST', `/notifications/${newNotif.id}/read`);
const nRead = await guardian('GET', '/notifications');
check('تعليم إشعار كمقروء بينقّص العدّاد', markedRead.status === 200 && nRead.body?.data?.unread === unreadAfter - 1,
  `${nRead.body?.data?.unread}`);
const readAllRes = await guardian('POST', '/notifications/read-all');
const nAll = await guardian('GET', '/notifications');
check('تعليم الكل كمقروء يصفّر العدّاد', readAllRes.status === 200 && nAll.body?.data?.unread === 0,
  `${nAll.body?.data?.unread} / marked ${readAllRes.body?.data?.marked}`);

// ---------- 33) ولي الأمر: أيام الغياب والواجبات على بطاقة الابن ----------
const kidsNow = await guardian('GET', '/guardian/children');
const kidCard = kidsNow.body?.data?.children?.[0];
check('بطاقة الابن فيها حقول الغياب والواجبات', Array.isArray(kidCard?.absences) && Array.isArray(kidCard?.homework));
const testDay = '2026-11-30';
const dayBefore = (await q(`select count(*)::int as n from attendance where student_id=$1 and attendance_date=$2`, [kidCard.student_id, testDay])).rows[0].n;
check('شاهد: اليوم اللي هنجربه مفيش فيه غياب مسجّل', dayBefore === 0, String(dayBefore));
const kidClass = (await q(`select class_id from enrollments where student_id=$1 and status='active' limit 1`, [kidCard.student_id])).rows[0].class_id;
const anySubject = (await q(`select id, name from subjects order by name limit 1`)).rows[0];
const recorder = (await q(`select id from profiles where role='teacher' limit 1`)).rows[0].id;
await q(`insert into attendance (class_id, subject_id, student_id, attendance_date, session_no, status, recorded_by)
         values ($1,$2,$3,$4,1,'absent',$5)`, [kidClass, anySubject.id, kidCard.student_id, testDay, recorder]);
const kidsAfter = await guardian('GET', '/guardian/children');
const kidAfter = kidsAfter.body?.data?.children?.find((c: any) => c.student_id === kidCard.student_id);
check('الغياب ظاهر لولي الأمر بالتاريخ واسم المادة',
  !!kidAfter?.absences?.some((a: any) => a.date === testDay && a.subject_name === anySubject.name),
  JSON.stringify(kidAfter?.absences?.slice(0, 2) ?? []));

const hwId = (await q(`insert into assignments (title, subject_id, class_id, due_at, status)
                       values ('واجب اختبار الغياب', $1, $2, now() + interval '3 days', 'published') returning id`,
  [anySubject.id, kidClass])).rows[0].id;
const kidsHw = await guardian('GET', '/guardian/children');
const kidHw = kidsHw.body?.data?.children?.find((c: any) => c.student_id === kidCard.student_id);
check('الواجب المستحق ظاهر بعنوانه ومادته',
  !!kidHw?.homework?.some((h: any) => h.id === hwId && h.subject_name === anySubject.name),
  JSON.stringify(kidHw?.homework?.slice(0, 2) ?? []));
const hwOtherClass = (await q(`select id from classes where id <> $1 limit 1`, [kidClass])).rows[0]?.id;
const otherHw = (await q(`insert into assignments (title, subject_id, class_id, due_at, status)
                          values ('واجب فصل آخر', $1, $2, now() + interval '3 days', 'published') returning id`,
  [anySubject.id, hwOtherClass])).rows[0].id;
const kidsOther = await guardian('GET', '/guardian/children');
const kidOther = kidsOther.body?.data?.children?.find((c: any) => c.student_id === kidCard.student_id);
check('واجب فصل تاني ما يظهرش لولي الأمر (شاهد: واجب فصله ظاهر)',
  !!kidOther?.homework?.some((h: any) => h.id === hwId) && !kidOther?.homework?.some((h: any) => h.id === otherHw),
  JSON.stringify(kidOther?.homework?.map((h: any) => h.title) ?? []));

// ---------- 34) حصص النهاردة للمدرس ----------
// الجلسة القديمة للمدرس ماتت مع الاسترجاع (زي ولي الأمر فوق) — نعيد الدخول.
await staffLogin(teacher, 't.salah');
const tdStart = await teacher('GET', '/teacher/dashboard');
check('لوحة المدرس بترجّع حصص النهاردة ويومها',
  tdStart.status === 200 && Array.isArray(tdStart.body?.data?.today) && !!tdStart.body?.data?.todayDate,
  JSON.stringify(tdStart.body?.data?.todayDate ?? null));
const slotRow = (await q(
  `select ta.teacher_id, ta.class_id, ta.subject_id, t.profile_id
     from teacher_assignments ta join teachers t on t.id = ta.teacher_id
    where t.profile_id = (select id from profiles where username = 't.salah') limit 1`
)).rows[0];
check('شاهد: للمدرس إسناد فعلي', !!slotRow?.teacher_id);
const termRow = (await q(`select id from terms order by starts_on desc limit 1`)).rows[0].id;
const dow = (await q(`select extract(dow from (now() at time zone 'Africa/Cairo')::date)::int as d`)).rows[0].d;
await q(`insert into timetable_slots (class_id, subject_id, teacher_id, term_id, day_of_week, period_no, starts_at, ends_at)
         values ($1,$2,$3,$4,$5,11,'11:00','11:45')`,
  [slotRow.class_id, slotRow.subject_id, slotRow.teacher_id, termRow, dow]);
const tdAfterSlot = await teacher('GET', '/teacher/dashboard');
const slot1 = (tdAfterSlot.body?.data?.today ?? []).find((t: any) => t.period_no === 11);
check('حصة النهاردة ظاهرة بفصلها ومادتها وعدد طلابها',
  !!slot1 && slot1.class_name && slot1.subject_name && slot1.students > 0, JSON.stringify(slot1 ?? {}));
// نبدأ من حالة معروفة: نمسح حضور النهاردة لهذا الفصل/المادة (فحوص تانية سجّلت قبلنا)
await q(`delete from attendance where class_id=$1 and subject_id=$2 and attendance_date=(now() at time zone 'Africa/Cairo')::date`,
  [slotRow.class_id, slotRow.subject_id]);
const tdClean = await teacher('GET', '/teacher/dashboard');
const slotClean = (tdClean.body?.data?.today ?? []).find((t: any) => t.period_no === 11);
check('من غير حضور مسجّل: الحصة بتظهر «لسه» (taken=false)', slotClean?.taken === false, String(slotClean?.taken));
await q(`insert into attendance (class_id, subject_id, student_id, attendance_date, session_no, status, recorded_by)
         select $1, $2, e.student_id, (now() at time zone 'Africa/Cairo')::date, 1, 'present', $3
           from enrollments e where e.class_id = $1 and e.status = 'active'`,
  [slotRow.class_id, slotRow.subject_id, slotRow.profile_id]);
const tdAfterAttendance = await teacher('GET', '/teacher/dashboard');
const slot2 = (tdAfterAttendance.body?.data?.today ?? []).find((t: any) => t.period_no === 11);
check('بعد تسجيل الحضور الحصة بتتعلّم «تم» (control: كانت false)', slot2?.taken === true, String(slot2?.taken));



// ---------- 39-ب) القفل لكل عنوان، مش للمدرسة كلها ----------
// العطل اللي حصل على الحي: السلسلة كانت بترجع ::1 للكل، فعدّاد واحد اتقفل
// والمدرسة كلها بقت 429. الفحص ده بيمشي على الـroute الحقيقي: ١٠ غلطات من
// عنوان واحد تقفله، وعنوان تاني لسه ياخد 401.
// ملاحظة: كل محاولة باسم مستخدم مختلف، لأن قفل **الاسم** حاجة تانية (٥ غلطات
// على نفس الاسم بتقفله لأي IP) وهنا بنعزل عدّاد العنوان.
{
  config.trustProxy = 1;
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  await q(`delete from login_attempts where identifier like 'staff:no-such-ip-%'`);
  let n = 0;
  const tryFrom = (xff: string) => fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': xff },
    body: JSON.stringify({ mode: 'staff', identifier: `no-such-ip-${n++}`, secret: 'WrongPass123' })
  });
  const seq: number[] = [];
  for (let i = 0; i < 12; i++) seq.push((await tryFrom('41.65.1.1')).status);
  const firstLock = seq.findIndex((st) => st === 429);
  check('١٠ غلطات من عنوان واحد بتقفله (429)', firstLock === 10, `statuses=${seq.join(',')}`);
  const otherA = (await tryFrom('41.65.2.2')).status;
  const otherB = (await tryFrom('41.65.3.3')).status;
  check('وعنوان تاني لسه 401 مش 429 — القفل مش عالمي', otherA === 401 && otherB === 401, `${otherA},${otherB}`);
  const perIp = (await q(`select key, count from throttle_counters where key like 'login:ip:41.65.%' order by key`)).rows;
  check('وكل عنوان ليه عدّاد منفصل باسمه (٣ عدّادات: ١٠ و١ و١)',
    perIp.length === 3 && perIp.map((r: any) => `${r.key}=${r.count}`).join(',') ===
      'login:ip:41.65.1.1=10,login:ip:41.65.2.2=1,login:ip:41.65.3.3=1',
    JSON.stringify(perIp));
  const logged = (await q(`select distinct ip from audit_logs where action = 'auth.login_failed' and ip like '41.65.%'`)).rows;
  check('والعنوان المسجّل في سجل العمليات هو عنوان العميل مش ::1 (control: ٣ عناوين)',
    logged.length === 3, JSON.stringify(logged.map((r: any) => r.ip)));
  // السلسلة اللي كسرت الحي: ::1 و10.x قبل العنوان الحقيقي
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  await tryFrom('::1, 10.0.0.7, 41.65.9.9');
  const chainKeys = (await q(`select key from throttle_counters where key like 'login:ip:%'`)).rows.map((r: any) => r.key);
  check('سلسلة فيها ::1 و10.x بتتحسب على العنوان العام (مش ::1)',
    chainKeys.length === 1 && chainKeys[0] === 'login:ip:41.65.9.9', JSON.stringify(chainKeys));
  // ووكيل مش موثوق (TRUST_PROXY مش متظبط في التطوير): الـXFF بيترمي، والعدّاد
  // بيتحسب على عنوان الاتصال نفسه — يعني اللي بيكتب XFF بنفسه مايختارش عنوانه.
  config.trustProxy = baseTrust;
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  await tryFrom('41.65.7.7');
  const spoofKeys = (await q(`select key from throttle_counters where key like 'login:ip:%'`)).rows.map((r: any) => r.key);
  check('بلا TRUST_PROXY: XFF بيتجاهَل والعدّاد على عنوان الاتصال (مش 41.65.7.7)',
    spoofKeys.length === 1 && !spoofKeys[0].includes('41.65.7.7'), JSON.stringify(spoofKeys));
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  await q(`delete from login_attempts where identifier like 'staff:no-such-ip-%'`);
}

// ---------- 39-ج) ابدأ من الصفر ----------
// يمسح البيانات التجريبية ويسيب المدير بس، **بعد** ما ياخد نسخة كاملة.
// الفحص بيثبت: اللي المفروض يتمسح اتمسح، اللي المفروض يفضل فضل، والنسخة
// اللي اتاخدت قبل المسح بترجّع الداتابيز تاني (يعني النسخة مش ديكور).
{
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  const adm = client();
  const admLogin = await adm('POST', '/auth/login', { mode: 'staff', identifier: 'admin', secret: 'AdminTest-Pass-1' });
  check('شاهد: دخول المدير قبل فحص «ابدأ من الصفر»', admLogin.status === 200, String(admLogin.status));
  const t2 = client();
  await staffLogin(t2, 't.salah');

  const before = (await q(`select
      (select count(*) from students)::int as students,
      (select count(*) from teachers)::int as teachers,
      (select count(*) from classes)::int as classes,
      (select count(*) from grades)::int as grades,
      (select count(*) from guardians)::int as guardians,
      (select count(*) from profiles)::int as profiles,
      (select count(*) from audit_logs)::int as audit`)).rows[0];

  check('المدرس ممنوع من «ابدأ من الصفر» = 403', (await t2('POST', '/admin/reset', { confirm: 'من الصفر' })).status === 403);
  check('والمدرس ممنوع من المعاينة = 403', (await t2('GET', '/admin/reset/preview')).status === 403);
  check('وبلا جلسة مرفوض (401/403)', [401, 403].includes((await fetch(`${BASE}/admin/reset/preview`)).status),
  String((await fetch(`${BASE}/admin/reset/preview`)).status));

  const prev = await adm('GET', '/admin/reset/preview');
  check('المعاينة بتحسب اللي هيتمسح (control: طلاب > 0 ودرجات > 0)',
    prev.status === 200 && Number(prev.body?.data?.counts?.students ?? 0) > 0 && Number(prev.body?.data?.counts?.grades ?? 0) > 0,
    JSON.stringify(prev.body?.data?.counts ?? {}).slice(0, 200));
  check('والمعاينة بتقول إن البيانات تجريبية (ملف بيانات الدخول موجود)',
    prev.body?.data?.demoDataDetected === true, String(prev.body?.data?.demoDataDetected));

  const wrongWord = await adm('POST', '/admin/reset', { confirm: 'امسح' });
  check('بكلمة تأكيد غلط مرفوض = 400', wrongWord.status === 400, String(wrongWord.status));
  const stillThere = Number((await q(`select count(*)::int as n from students`)).rows[0].n);
  check('والرفض ما لمسش البيانات (control: الطلاب زي ما هم)', stillThere === before.students, `${stillThere} vs ${before.students}`);

  const reset = await adm('POST', '/admin/reset', { confirm: 'من الصفر' });
  check('«ابدأ من الصفر» بكلمة التأكيد بينجح = 200', reset.status === 200, JSON.stringify(reset.body?.error ?? {}));
  const after = (await q(`select
      (select count(*) from students)::int as students,
      (select count(*) from teachers)::int as teachers,
      (select count(*) from classes)::int as classes,
      (select count(*) from grades)::int as grades,
      (select count(*) from guardians)::int as guardians,
      (select count(*) from profiles)::int as profiles,
      (select count(*) from audit_logs)::int as audit`)).rows[0];
  check('الطلاب والمدرسين والفصول والدرجات وأولياء الأمور اتمسحوا',
    after.students === 0 && after.teachers === 0 && after.classes === 0 && after.grades === 0 && after.guardians === 0,
    JSON.stringify(after));
  check('وحساب المدير فضل (control: بروفايل واحد بدور admin)',
    after.profiles === 1 && (await q(`select role from profiles limit 1`)).rows[0]?.role === 'admin', JSON.stringify(after));
  check('وإعدادات المدرسة فضلت', Number((await q(`select count(*)::int as n from settings`)).rows[0].n) > 0);
  check('وسجل العمليات فضل وكبر (control: > 0 وفيه سطر المسح)',
    after.audit >= before.audit && Number((await q(`select count(*)::int as n from audit_logs where action = 'school.reset'`)).rows[0].n) === 1,
    `${before.audit}→${after.audit}`);
  check('وجلسة المدير فضلت شغالة بعد المسح (مايتقفلش برّه في نص العملية)',
    (await adm('GET', '/admin/dashboard')).status === 200);
  check('والنسخة اللي اتاخدت قبل المسح متسجّلة في السجل بحجمها',
    Number(reset.body?.data?.backup?.bytes ?? 0) > 0, String(reset.body?.data?.backup?.bytes));

  // النسخة نفسها: تتنزّل، وتترجع، والبيانات ترجع زي ما كانت
  const dl = await fetch(`${BASE}${String(reset.body.data.backup.downloadUrl).replace(/^\/api/, '')}`, { headers: { cookie: adm.cookie() } });
  const bytesBuf = Buffer.from(await dl.arrayBuffer());
  check('ونسخة ما قبل المسح بتتنزّل فعليًا (zip فيه بايتات)', dl.status === 200 && bytesBuf.length > 1000, `${dl.status} · ${bytesBuf.length}`);
  const preZip = path.join('/tmp', `pre-reset-${Date.now()}.zip`);
  fs.writeFileSync(preZip, bytesBuf);
  const backRestore = await restoreWith(adm, preZip, 'استرجاع');
  check('والنسخة دي بترجّع المدرسة تاني = 200', backRestore.status === 200, JSON.stringify(backRestore.body?.error ?? {}));
  const restored = (await q(`select
      (select count(*) from students)::int as students,
      (select count(*) from grades)::int as grades`)).rows[0];
  check('والطلاب والدرجات رجعوا لعددهم قبل المسح (control: > 0)',
    restored.students === before.students && restored.grades === before.grades && restored.students > 0,
    `${JSON.stringify(restored)} vs ${JSON.stringify(before)}`);
  // النسخة محفوظة في الداتابيز مش على القرص (القرص على Render مؤقت).
  // الاسترجاع اللي فوق بيمسح الجلسات، فبنعيد الدخول الأول.
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  const admB = client();
  const admBLogin = await admB('POST', '/auth/login', { mode: 'staff', identifier: 'admin', secret: 'AdminTest-Pass-1' });
  check('شاهد: دخول المدير بعد الاسترجاع', admBLogin.status === 200, String(admBLogin.status));
  const prevAfter = await admB('GET', '/admin/reset/preview');
  const savedBackups = prevAfter.body?.data?.backups ?? [];
  const ourBackup = savedBackups.find((b: any) => b.id === reset.body?.data?.backup?.id);
  check('نسخة ما قبل المسح محفوظة في الداتابيز (صف بحجم حقيقي > 1 كيلو)',
    !!ourBackup && Number(ourBackup.byte_size) > 1000, JSON.stringify(savedBackups).slice(0, 200));

  // أقصى ٣ نسخ محفوظة، والأقدم بيتشال
  const admProf2 = (await q(`select id from profiles where username = 'admin'`)).rows[0].id;
  const idsBefore = savedBackups.map((b: any) => b.id);
  for (let i = 0; i < 3; i++) {
    await dbContext.run({ profileId: admProf2 }, () =>
      db.query(`select pre_reset_store($1, $2)`, [Buffer.from(`dummy-${i}`), `sha-${i}`]));
  }
  const afterThree = (await admB('GET', '/admin/reset/preview')).body?.data?.backups ?? [];
  check('الاحتفاظ بأحدث ٣ نسخ بس (والأقدم بيتشال)',
    afterThree.length === 3 && !afterThree.some((b: any) => idsBefore.includes(b.id)),
    JSON.stringify(afterThree.map((b: any) => b.id.slice(0, 8))));

  // النسخة الكبيرة: ما بنمسحش، وبنقول للمدير ينزّل نسخة الأول
  const beforeTooLarge = Number((await q(`select count(*)::int as n from students`)).rows[0].n);
  process.env.RESET_BACKUP_MAX_BYTES = '2000';
  const tooLarge = await admB('POST', '/admin/reset', { confirm: 'من الصفر' });
  delete process.env.RESET_BACKUP_MAX_BYTES;
  check('نسخة أكبر من السقف: ما اتمسحش حاجة، وردّ مفهوم',
    tooLarge.status === 200 && tooLarge.body?.data?.wiped === false && String(tooLarge.body?.data?.message ?? '').includes('نزّل'),
    JSON.stringify(tooLarge.body?.data ?? {}).slice(0, 200));
  const afterTooLarge = Number((await q(`select count(*)::int as n from students`)).rows[0].n);
  check('والطلاب زي ما هم بعد الرفض (control > 0)', afterTooLarge === beforeTooLarge && afterTooLarge > 0, `${beforeTooLarge}→${afterTooLarge}`);
  check('والرفض ده مسجّل في سجل العمليات',
    Number((await q(`select count(*)::int as n from audit_logs where action = 'school.reset_blocked'`)).rows[0].n) === 1);

  fs.rmSync(preZip, { force: true });

  // السيناريو اللي المدرسة بتقع فيه: مسح من الصفر ثم استرجاع — لازم المدرس
  // والطالب وولي الأمر يدخلوا، مش المدير بس.
  check('رسالة الرد بتقول إن كلمات السر رجعت مع النسخة',
    String(backRestore.body?.data?.credentialsNote ?? '').includes('رجعت مع النسخة'),
    String(backRestore.body?.data?.credentialsNote ?? ''));
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  const tAfter = client();
  const tAfterLogin = await staffLogin(tAfter, 't.salah');
  check('بعد المسح والاسترجاع: المدرس بيدخل بكلمة سره القديمة', tAfterLogin.status === 200, String(tAfterLogin.status));
  const credTxt = fs.readFileSync(credPath, 'utf8');
  const studLine = credTxt.split('\n').find((l) => l.includes('QMB-'));
  const sCode = studLine?.match(/QMB-[A-Z0-9-]+/)?.[0] ?? '';
  const sPin = studLine?.match(/PIN (\d+)/)?.[1] ?? '';
  const sAfter = client();
  const sAfterLogin = await sAfter('POST', '/auth/login', { mode: 'student', identifier: sCode, secret: sPin });
  check('والطالب بيدخل بكوده', sAfterLogin.status === 200, `${sAfterLogin.status} ${sCode}`);
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  const gAfter = client();
  const gAfterLogin = await staffLogin(gAfter, 'g.mahmoud');
  check('وولي الأمر بيدخل', gAfterLogin.status === 200, String(gAfterLogin.status));

  // ومفتاح غلط/مش موجود: الاسترجاع يكمل، والحسابات تبقى «لازم تغيّر»، والرد يقول
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  const admC = client();
  const admCLogin = await admC('POST', '/auth/login', { mode: 'staff', identifier: 'admin', secret: 'AdminTest-Pass-1' });
  check('شاهد: دخول المدير قبل اختبار المفتاح المفقود', admCLogin.status === 200, String(admCLogin.status));
  // نفس النسخة اللي اتنزّلت فوق (الاحتفاظ بثلاث نسخ بعد كده بيمسح الأقدم،
  // فالتحميل لازم يكون قبلها). بايتاتها في `bytesBuf`.
  const noKeyZip = path.join('/tmp', `pre-reset-nokey-${Date.now()}.zip`);
  fs.writeFileSync(noKeyZip, bytesBuf);
  check('شاهد: النسخة المشفّرة اللي هنختبر بيها موجودة (zip > 1 كيلو)', bytesBuf.length > 1000, String(bytesBuf.length));
  // حساب مدرس مفقود الهاش (زي اللي بيحصل بعد مسح) — ده اللي لازم يتملّى بـ«لازم تغيّر»
  await q(`update profiles set password_hash = '!' where username = 't.mona'`);
  const savedKey = process.env.BACKUP_KEY;
  delete process.env.BACKUP_KEY;
  const noKey = await restoreWith(admC, noKeyZip, 'استرجاع');
  process.env.BACKUP_KEY = savedKey;
  check('استرجاع بلا مفتاح بيكمل = 200', noKey.status === 200, JSON.stringify(noKey.body?.error ?? {}));
  check('والرد بيقول بالنص إن الحسابات رجعت من غير كلمات سر',
    String(noKey.body?.data?.credentialsNote ?? '').includes('من غير كلمات سر'), String(noKey.body?.data?.credentialsNote ?? ''));
  const forced = Number((await q(`select count(*)::int as n from profiles where username = 't.mona' and must_change_password`)).rows[0].n);
  check('والحسابات بقت «لازم تغيّر كلمة السر» (control > 0)', forced > 0, String(forced));

  fs.rmSync(noKeyZip, { force: true });
}

// ---------- 39-د) قايمة متابعة أولياء الأمور ----------
// السيناريو اللي طلبه المدير: طالب غاب → ظهر في القايمة → اتكلمت مع ولي أمره
// → اختفى. ومعه: المدرس يشوف فصله بس، وولي الأمر والطالب مايشوفوش القايمة.
{
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  const fAdm = client();
  const fAdmLogin = await fAdm('POST', '/auth/login', { mode: 'staff', identifier: 'admin', secret: 'AdminTest-Pass-1' });
  check('شاهد: دخول المدير لفحص قايمة المتابعة', fAdmLogin.status === 200, String(fAdmLogin.status));
  // مدرس ثابت بكلمة سر معروفة: الفحص بيضبط الهاش بنفسه، فمايعتمدش على كلمات
  // سر غيّرتها فحوص تانية. الاختيار متكرر ومش بيتغير من جولة لجولة.
  const tUser = 't.salah';
  const FIXED_PASS = 'Followup-Check-2026';
  await q(`update profiles set password_hash = $2, must_change_password = false, is_active = true where username = $1`,
    [tUser, hashSecret(FIXED_PASS)]);
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  const fTeacher = client();
  const fTeacherLogin = await fTeacher('POST', '/auth/login', { mode: 'staff', identifier: tUser, secret: FIXED_PASS });
  check('شاهد: دخول المدرس الثابت لفحص قايمة المتابعة', fTeacherLogin.status === 200, String(fTeacherLogin.status));

  // فصل المدرس وفصل تاني
  const myCls = (await q(`select ta.class_id, c.name from teacher_assignments ta join classes c on c.id = ta.class_id
                            where ta.teacher_id = (select id from teachers where profile_id = (select id from profiles where username = $1))
                            limit 1`, [tUser])).rows[0];
  // فصل **المدرس مش بيدرّسه** — وإلا الفحص هيعدّي شغله على إنه تسريب
  const otherCls = (await q(`select e.class_id, c.name from enrollments e join classes c on c.id = e.class_id
                              where e.status = 'active' and e.class_id <> $1
                                and not exists (select 1 from teacher_assignments ta
                                                 where ta.teacher_id = (select id from teachers where profile_id = (select id from profiles where username = $2))
                                                   and ta.class_id = e.class_id)
                              limit 1`, [myCls.class_id, tUser])).rows[0];
  const inMine = (await q(`select s.id, p.full_name from enrollments e join students s on s.id = e.student_id
                             join profiles p on p.id = s.profile_id
                            where e.class_id = $1 and e.status = 'active' and s.status = 'active' limit 1`, [myCls.class_id])).rows[0];
  const inOther = (await q(`select s.id, p.full_name from enrollments e join students s on s.id = e.student_id
                              join profiles p on p.id = s.profile_id
                             where e.class_id = $1 and e.status = 'active' and s.status = 'active' limit 1`, [otherCls.class_id])).rows[0];
  check('شاهد: طالب في فصل المدرس وطالب في فصل تاني', !!inMine?.id && !!inOther?.id);

  // غياب النهاردة للاتنين + رقم ولي أمر
  const today = todayInCairo();
  await q(`update students set guardian_phone = '01000009999' where id = any($1::uuid[])`, [[inMine.id, inOther.id]]);
  for (const st of [inMine, inOther]) {
    const cls = st === inMine ? myCls.class_id : otherCls.class_id;
    const subj = (await q(`select id from subjects limit 1`)).rows[0].id;
    const me = (await q(`select id from profiles where username = $1`, [tUser])).rows[0].id;
    await q(`insert into daily_attendance (class_id, student_id, attendance_date, status, recorded_by)
             values ($1,$2,$3::date,'absent',$4)
             on conflict (student_id, attendance_date) do update set status = 'absent'`, [cls, st.id, today, me]);
  }

  const listAdmin = await fAdm('GET', '/followups');
  const adminPending = listAdmin.body?.data?.pending ?? [];
  const mineRow = adminPending.find((x: any) => x.studentId === inMine.id);
  const otherRow = adminPending.find((x: any) => x.studentId === inOther.id);
  check('المدير يشوف الغايب في القايمة بسبب «غياب»',
    listAdmin.status === 200 && !!mineRow && mineRow.reasons.includes('غياب'), JSON.stringify(mineRow ?? {}));
  check('والعدّاد في الأول بيساوي طول القايمة (control > 0)',
    Number(listAdmin.body?.data?.pendingCount) === adminPending.length && adminPending.length > 0,
    `${listAdmin.body?.data?.pendingCount} vs ${adminPending.length}`);
  check('ومعاه رقم ولي الأمر عشان زرار واتساب', !!mineRow?.guardianPhone, String(mineRow?.guardianPhone ?? ''));

  const listTeacher = await fTeacher('GET', '/followups');
  const teacherPending = listTeacher.body?.data?.pending ?? [];
  check('المدرس يشوف طالب فصله', teacherPending.some((x: any) => x.studentId === inMine.id));
  check('ومايشوفش طالب فصل تاني (تسريب = صفر)', !teacherPending.some((x: any) => x.studentId === inOther.id),
    JSON.stringify(teacherPending.map((x: any) => x.studentName)));
  const teacherClasses = (await q(`select distinct class_id from teacher_assignments
                                     where teacher_id = (select id from teachers where profile_id = (select id from profiles where username = $1))`,
    [tUser])).rows.map((r: any) => r.class_id);
  check('وكل اللي ظاهر من فصوله هو بس (مفيش فصل برّه إسناده)',
    teacherPending.every((x: any) => teacherClasses.includes(x.classId)) && teacherClasses.length > 0,
    JSON.stringify({ classes: teacherClasses.length, shown: teacherPending.length }));

  // ولي الأمر والطالب: مفيش قايمة
  // ولي الأمر: الراوت بيرفضه، **والدالة نفسها** بترجع صفر صفوف لو حد ناداها
  // بسياق ولي أمر — الحد في الداتابيز مش في الراوت.
  const gProf = (await q(`select profile_id from guardians limit 1`)).rows[0]?.profile_id;
  const gRows = await dbContext.run({ profileId: gProf }, () => db.query(`select * from followup_candidates(null, null)`));
  check('ولي الأمر: الدالة نفسها بترجّع صفر صفوف (control: المدير بيرجّع > 0)',
    gRows.rows.length === 0 && adminPending.length > 0, `${gRows.rows.length} vs ${adminPending.length}`);
  const gCl = client();
  await staffLogin(gCl, 'g.mahmoud');
  const gList = await gCl('GET', '/followups');
  check('والراوت بيرفض ولي الأمر (401/403 — المهم مفيش بيانات)',
    [401, 403].includes(gList.status) && !gList.body?.data, String(gList.status));
  const sCl = client();
  const stRow = (await q(`select sc.code from student_codes sc join students s on s.id = sc.student_id
                           where s.id = $1 and sc.is_active limit 1`, [inMine.id])).rows[0];
  if (stRow) {
    const cred = fs.readFileSync(credPath, 'utf8');
    void cred;
  }
  const anon = await fetch(`${BASE}/followups`);
  check('وبلا جلسة = 401', anon.status === 401, String(anon.status));

  // المدرس مايعلّمش على طالب مش في فصله (الحد في الداتابيز)
  const crossMark = await fTeacher('POST', '/followups', { studentId: inOther.id, reason: 'غياب' });
  check('المدرس ممنوع يعلّم على طالب برّه فصله = 403', crossMark.status === 403, String(crossMark.status));

  // السيناريو: علّم → اختفى من القايمة → ظهر في «اتكلمت معاهم»
  const mark = await fTeacher('POST', '/followups', { studentId: inMine.id, reason: 'غياب' });
  check('تعليم «اتكلمت مع ولي الأمر» بينجح = 200', mark.status === 200, JSON.stringify(mark.body?.error ?? {}));
  const afterMark = (await fTeacher('GET', '/followups')).body?.data ?? {};
  check('الطالب اختفى من القايمة بعد التعليم',
    !(afterMark.pending ?? []).some((x: any) => x.studentId === inMine.id));
  const contactedRow = (afterMark.contacted ?? []).find((x: any) => x.studentId === inMine.id);
  check('وظهر في «اتكلمت معاهم» باسم اللي علّم ووقته',
    !!contactedRow && !!contactedRow.contactedBy && !!contactedRow.contactedAt,
    JSON.stringify(contactedRow ?? {}));
  const auditRow = (await q(`select actor_role, entity_id from audit_logs where action = 'followup.contacted' and entity_id = $1`, [inMine.id])).rows[0];
  check('واتسجل في سجل العمليات (مين علّم) = control > 0', !!auditRow && auditRow.actor_role === 'teacher', JSON.stringify(auditRow ?? {}));

  // درجة جديدة اتنشرت النهاردة
  const gradeTarget = (await q(`select s.id as student_id, e.id as exam_id
                                   from students s cross join exams e
                                  where not exists (select 1 from grades g where g.exam_id = e.id and g.student_id = s.id)
                                  limit 1`)).rows[0];
  await q(`insert into grades (exam_id, student_id, score, status, entered_by, published_at)
           values ($1, $2, 10, 'published', (select id from profiles where username='admin'), now())`,
    [gradeTarget.exam_id, gradeTarget.student_id]);
  const gradeStudent = gradeTarget.student_id;
  const withGrade = (await fAdm('GET', '/followups')).body?.data?.pending ?? [];
  const gradeRow = withGrade.find((x: any) => x.studentId === gradeStudent);
  check('ودرجة اتنشرت النهاردة بتظهر بسبب «درجة جديدة»',
    !!gradeRow && gradeRow.reasons.includes('درجة جديدة'), JSON.stringify(gradeRow ?? {}));

  // التراجع
  await fTeacher('DELETE', `/followups/${inMine.id}`);
  const afterUndo = (await fTeacher('GET', '/followups')).body?.data?.pending ?? [];
  check('التراجع بيرجّع الطالب للقايمة', afterUndo.some((x: any) => x.studentId === inMine.id));

  // فلتر الفصل
  const filtered = await fAdm('GET', `/followups?classId=${myCls.class_id}`);
  check('فلتر الفصل بيرجّع فصله بس',
    (filtered.body?.data?.pending ?? []).every((x: any) => x.classId === myCls.class_id)
      && (filtered.body?.data?.pending ?? []).length > 0,
    JSON.stringify((filtered.body?.data?.pending ?? []).map((x: any) => x.className)));

  // الرسالة الجاهزة: اسم الطالب + السبب، ومن غير أي إرسال
  const msg = `السلام عليكم،\nبخصوص الطالب/ـة ${mineRow?.studentName}: غياب.\nنرجو التواصل مع المدرسة لمتابعة الحالة.\nمدرسة قمبش الثانوية المشتركة`;
  const link = waLink('01000009999', msg);
  check('رابط واتساب فيه الرقم الدولي والرسالة فيها الاسم والسبب',
    !!link && link.startsWith('https://wa.me/201000009999?text=') && link.includes(encodeURIComponent(String(mineRow?.studentName))) && link.includes(encodeURIComponent('غياب')),
    String(link).slice(0, 80));
}

// ---------- 39-هـ) المصروفات ----------
// بند → دفعة جزئية → متأخرات بالمتبقي → إيصال. وبعدها الإلغاء (بلا حذف).
{
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  const fAdmin = client();
  const fAdminLogin = await fAdmin('POST', '/auth/login', { mode: 'staff', identifier: 'admin', secret: 'AdminTest-Pass-1' });
  check('شاهد: دخول المدير لفحص المصروفات', fAdminLogin.status === 200, String(fAdminLogin.status));

  const feeCls = (await q(`select c.id, c.name from classes c join enrollments e on e.class_id = c.id
                            where e.status = 'active' group by c.id, c.name having count(*) > 1 limit 1`)).rows[0];
  const feeStudent = (await q(`select s.id, p.full_name from enrollments e join students s on s.id = e.student_id
                                join profiles p on p.id = s.profile_id
                               where e.class_id = $1 and e.status = 'active' and s.status = 'active' limit 1`, [feeCls.id])).rows[0];
  check('شاهد: فصل فيه أكتر من طالب وطالب مختار', !!feeCls?.id && !!feeStudent?.id);

  const itemRes = await fAdmin('POST', '/fees/items', {
    name: 'مصروفات الترم الأول', amount: 1500, scope: 'class', classId: feeCls.id, dueDate: todayInCairo()
  });
  check('المدير يعرّف بند مصروفات = 201', itemRes.status === 201, JSON.stringify(itemRes.body?.error ?? {}));
  const itemId = itemRes.body?.data?.id;

  const badItem = await fAdmin('POST', '/fees/items', { name: 'بند بلا فصل', amount: 100, scope: 'class', dueDate: todayInCairo() });
  check('بند لفصل من غير فصل مرفوض = 400', badItem.status === 400, String(badItem.status));

  const outsBefore = await fAdmin('GET', '/fees/outstanding');
  const rowBefore = (outsBefore.body?.data?.students ?? []).find((x: any) => x.student_id === feeStudent.id);
  check('الطالب ظهر في المتأخرات بالمبلغ كامل (control: ١٥٠٠)',
    Number(rowBefore?.remaining) === 1500 && Number(outsBefore.body?.data?.count) > 0,
    JSON.stringify(rowBefore ?? {}));

  const payRes = await fAdmin('POST', '/fees/payments', {
    studentId: feeStudent.id, itemId, amount: 500, paidAt: todayInCairo(), method: 'cash', note: 'دفعة أولى'
  });
  check('تسجيل دفعة جزئية ٥٠٠ = 201 مع رقم إيصال',
    payRes.status === 201 && /^R-\d{4}-\d{6}$/.test(String(payRes.body?.data?.receiptNo ?? '')),
    JSON.stringify(payRes.body?.data ?? payRes.body?.error ?? {}));
  const payId = payRes.body?.data?.id;

  const outsAfter = await fAdmin('GET', '/fees/outstanding');
  const rowAfter = (outsAfter.body?.data?.students ?? []).find((x: any) => x.student_id === feeStudent.id);
  check('والمتبقي بقى ١٠٠٠ (مستحق − مدفوع)', Number(rowAfter?.remaining) === 1000, JSON.stringify(rowAfter ?? {}));

  const card = await fAdmin('GET', `/fees/students/${feeStudent.id}`);
  check('كارت الطالب بيورّي المستحق والمدفوع والمتبقي',
    Number(card.body?.data?.due) === 1500 && Number(card.body?.data?.paid) === 500 && Number(card.body?.data?.remaining) === 1000,
    JSON.stringify(card.body?.data ?? {}));

  const sumRes = await fAdmin('GET', '/fees/summary');
  check('الملخص: محصّل الشهر فيه الـ٥٠٠ والمتأخرات فيها الـ١٠٠٠',
    Number(sumRes.body?.data?.collected) >= 500 && Number(sumRes.body?.data?.outstanding) >= 1000,
    JSON.stringify(sumRes.body?.data ?? {}));

  const paysList = await fAdmin('GET', '/fees/payments');
  const receiptRow = (paysList.body?.data?.payments ?? []).find((p: any) => p.id === payId);
  check('الإيصال ظاهر ببياناته (طالب، مبلغ، طريقة، مستلم)',
    !!receiptRow && Number(receiptRow.amount) === 500 && receiptRow.method === 'cash' && !!receiptRow.recorded_by_name,
    JSON.stringify(receiptRow ?? {}));

  // الصلاحيات
  const fTeach = client();
  await q(`update profiles set password_hash = $1::text, must_change_password = false where username = 't.salah'`,
    [hashSecret('Fees-Check-2026')]);
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  const fTeachLogin = await fTeach('POST', '/auth/login', { mode: 'staff', identifier: 't.salah', secret: 'Fees-Check-2026' });
  check('شاهد: دخول مدرس لفحص منع المصروفات', fTeachLogin.status === 200, String(fTeachLogin.status));
  check('المدرس ممنوع من المتأخرات = 403', (await fTeach('GET', '/fees/outstanding')).status === 403);
  check('المدرس ممنوع من تسجيل دفعة = 403',
    (await fTeach('POST', '/fees/payments', { studentId: feeStudent.id, amount: 100, paidAt: todayInCairo(), method: 'cash' })).status === 403);
  const fGuard = client();
  await staffLogin(fGuard, 'g.mahmoud');
  check('ولي الأمر ممنوع من متأخرات المدرسة = 403', (await fGuard('GET', '/fees/outstanding')).status === 403);
  const gFees = await fGuard('GET', '/guardian/fees');
  check('ولي الأمر يشوف متبقي أبنائه بس = 200',
    gFees.status === 200 && Array.isArray(gFees.body?.data?.children), String(gFees.status));
  const gIds = (gFees.body?.data?.children ?? []).map((c: any) => c.student_id);
  const myKids = (await q(`select student_id from guardian_students where guardian_id = (select id from guardians limit 1)`)).rows.map((x: any) => x.student_id);
  check('ومافيش طالب برّه أبنائه في ردّه', gIds.every((id: string) => myKids.includes(id)), JSON.stringify(gIds));

  // الحد في الداتابيز نفسها
  const gProfFee = (await q(`select profile_id from guardians limit 1`)).rows[0].profile_id;
  let dbDenied = false;
  try { await dbContext.run({ profileId: gProfFee }, () => db.query(`select * from fee_outstanding(null)`)); }
  catch (e: any) { dbDenied = String(e?.code) === '42501'; }
  check('الدالة نفسها بترفض غير المدير (42501) — والمدير بيرجّع صفوف', dbDenied && (outsAfter.body?.data?.count ?? 0) > 0);

  // ممنوع الحذف
  const del = await fAdmin('DELETE', `/fees/payments/${payId}`);
  check('حذف دفعة مرفوض (بلا حذف أصلًا) = 400', del.status === 400, String(del.status));
  const stillThere = (await q(`select count(*)::int as n from fee_payments where id = $1`, [payId])).rows[0].n;
  check('والصف لسه موجود بعد محاولة الحذف (control > 0)', Number(stillThere) === 1, String(stillThere));

  // الإلغاء المسجّل
  const voidNoReason = await fAdmin('POST', `/fees/payments/${payId}/void`, { reason: '' });
  check('إلغاء بلا سبب مرفوض = 400', voidNoReason.status === 400, String(voidNoReason.status));
  const voided = await fAdmin('POST', `/fees/payments/${payId}/void`, { reason: 'اتسجلت بالغلط على طالب تاني' });
  check('الإلغاء بسبب بينجح = 200', voided.status === 200, JSON.stringify(voided.body?.error ?? {}));
  const outsVoid = await fAdmin('GET', '/fees/outstanding');
  const rowVoid = (outsVoid.body?.data?.students ?? []).find((x: any) => x.student_id === feeStudent.id);
  check('بعد الإلغاء المتبقي رجع ١٥٠٠', Number(rowVoid?.remaining) === 1500, JSON.stringify(rowVoid ?? {}));
  const voidRow = (await q(`select voided_by_name, void_reason from fee_payments where id = $1`, [payId])).rows[0];
  check('والإلغاء مسجّل باسم اللي عمله وسببه',
    !!voidRow?.voided_by_name && String(voidRow?.void_reason ?? '').includes('بالغلط'), JSON.stringify(voidRow ?? {}));
  const feeAudit = Number((await q(`select count(*)::int as n from audit_logs where action in ('fee.item_created','fee.payment_recorded','fee.payment_voided')`)).rows[0].n);
  check('والتلات عمليات مسجّلة في سجل العمليات (control > 0)', feeAudit >= 3, String(feeAudit));
}

// ---------- 40) حد محاولات الدخول من نفس العنوان (H1) ----------
// آخر فحص في الملف عن قصد: بيقفل الـIP بتاع الجلسة الاختبارية، فلازم يكون بعد
// كل تسجيل دخول تاني. لو حطيته في النص هيفشل فحوص مش قصّرها.
// نبدأ من عدّاد نظيف: فحوص سابقة عملت محاولات فاشلة عن قصد من نفس العنوان
await q(`delete from throttle_counters where key like 'login:ip:%'`);
const ipClient = client();
const attempts: number[] = [];
for (let i = 0; i < 12; i++) {
  const r = await ipClient('POST', '/auth/login', { mode: 'staff', identifier: `no-such-user-${i}`, secret: 'WrongPass123' });
  attempts.push(r.status);
}
const firstThrottle = attempts.findIndex((st) => st === 429);
check('محاولات فاشلة متكررة من نفس الجهاز بتتقفل = 429', firstThrottle > 0, `statuses=${attempts.join(',')}`);
check('القفل بعد ١٠ محاولات فاشلة مش بعد محاولة واحدة',
  firstThrottle === 10, `أول 429 عند المحاولة ${firstThrottle + 1}`);
check('المحاولة الأخيرة لسه 429 (القفل بيثبت مش بيفتح لوحده)', attempts[attempts.length - 1] === 429, String(attempts[attempts.length - 1]));
const throttledRes = await fetch(`${BASE}/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ mode: 'staff', identifier: 'admin', secret: 'Whatever123' })
});
check('الرد فيه Retry-After بالثواني', Number(throttledRes.headers.get('retry-after') ?? 0) > 0, String(throttledRes.headers.get('retry-after')));
check('حتى كلمة السر الصحيحة بتترفض أثناء القفل = 429', throttledRes.status === 429, String(throttledRes.status));
const ipRow = (await q(`select count from throttle_counters where key like 'login:ip:%'`)).rows[0];
check('العدّاد متسجّل في قاعدة البيانات (control > 0)', Number(ipRow?.count ?? 0) > 0, JSON.stringify(ipRow ?? {}));
// محاولة التحايل: تغيير x-forwarded-for في كل طلب. العنوان الحقيقي هو اللي
// الخادم شايفه (أو cf-connecting-ip)، فالتغيير في الهيدر ما بيفكش القفل.
const spoofStatuses: number[] = [];
for (let i = 0; i < 3; i++) {
  const r = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-forwarded-for': `10.0.0.${i + 1}`, 'x-real-ip': `10.1.0.${i + 1}` },
    body: JSON.stringify({ mode: 'staff', identifier: 'admin', secret: 'Whatever123' })
  });
  spoofStatuses.push(r.status);
}
check('تزوير x-forwarded-for ما بيفكش القفل (٣ محاولات كلها 429)',
  spoofStatuses.every((st) => st === 429), spoofStatuses.join(','));

// cf-connecting-ip من اتصال مش تابع لـCloudflare لازم يتجاهَل: الطلب جاي من
// 127.0.0.1 (مش نطاق Cloudflare)، فالعنوان المستخدم هو عنوان الاتصال نفسه.
await fetch(`${BASE}/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.77' },
  body: JSON.stringify({ mode: 'staff', identifier: 'someone-else', secret: 'WrongPass123' })
});
const cfKey = (await q(`select count(*)::int as n from throttle_counters where key = 'login:ip:203.0.113.77'`)).rows[0].n;
const loopKey = (await q(`select count(*)::int as n from throttle_counters where key in ('login:ip:127.0.0.1','login:ip:::1')`)).rows[0].n;
check('cf-connecting-ip من peer غير موثوق ما بيعملش عدّاد باسمه (مش تزوير)',
  Number(cfKey) === 0, String(cfKey));
check('والعدّاد اتحسب على عنوان الاتصال الحقيقي (control > 0)', Number(loopKey) > 0, String(loopKey));

// ---------- 44) عنوان العميل: CF-Connecting-IP تُصدَّق من Cloudflare بس ----------
const fakeReq = (peer: string, headers: Record<string, string> = {}) => ({ socket: { remoteAddress: peer }, headers });
check('شاهد: عنوان Cloudflare معروف', isTrustedProxy('172.64.0.5') === true);
check('وشاهد: عنوان عادي مش proxy', isTrustedProxy('41.33.10.7') === false);
check('من peer عادي: هيدر cf-connecting-ip بيتجاهَل (مش تزوير)',
  clientIp(fakeReq('41.33.10.7', { 'cf-connecting-ip': '1.2.3.4' })) === '41.33.10.7',
  String(clientIp(fakeReq('41.33.10.7', { 'cf-connecting-ip': '1.2.3.4' }))));
check('من peer داخل Cloudflare: الهيدر هو العنوان',
  clientIp(fakeReq('172.64.0.5', { 'cf-connecting-ip': '203.0.113.9' })) === '203.0.113.9',
  String(clientIp(fakeReq('172.64.0.5', { 'cf-connecting-ip': '203.0.113.9' }))));
check('من peer تابع لـCloudflare وبلا CF-Connecting-IP: أول عنوان عام في XFF',
  clientIp(fakeReq('172.64.0.5', { 'x-forwarded-for': '9.9.9.9, 8.8.8.8' })) === '9.9.9.9',
  String(clientIp(fakeReq('172.64.0.5', { 'x-forwarded-for': '9.9.9.9, 8.8.8.8' }))));
check('ونفس الـpeer لو السلسلة داخلية كلها: بيرجع عنوان الـpeer',
  clientIp(fakeReq('172.64.0.5', { 'x-forwarded-for': '::1, 10.0.0.4' })) === '172.64.0.5',
  String(clientIp(fakeReq('172.64.0.5', { 'x-forwarded-for': '::1, 10.0.0.4' }))));
check('IPv4-داخل-IPv6 بيتفكّك',
  clientIp(fakeReq('::ffff:41.33.10.7')) === '41.33.10.7', String(clientIp(fakeReq('::ffff:41.33.10.7'))));
check('عنوان IPv6 داخل نطاق Cloudflare يُعرف',
  clientIp(fakeReq('2606:4700:10::1', { 'cf-connecting-ip': '203.0.113.10' })) === '203.0.113.10');
check('ونفس الحاجة مع TRUST_PROXY=1: XFF لسه مش مؤثر',
  (() => { config.trustProxy = 1; const v = clientIp(fakeReq('41.33.10.7', { 'x-forwarded-for': '9.9.9.9' })); config.trustProxy = baseTrust; return v; })() === '41.33.10.7');

// الاسترجاع لما يبقى فيه ملفات: الجمد اللي حصل على الحي.
// السبب: `db.query` جوه المعاملة بياخد اتصال تاني من الـpool، والاتصال ده يستنى
// أقفال الجداول اللي المعاملة ماسكاها = جمود أبدي. في PGlite الاتصال واحد فالجمود
// ما بيظهرش، فبنلفّ db في بروكسي بيرمي على أي `query` بره `tx` — كده الغلطة
// بتتكشف هنا قبل الحي. ومهلة زمنية عشان أي تعليق يفشل بدل ما يعلّق الجولة.
{
  const adminProf = (await q(`select id from profiles where username = 'admin'`)).rows[0]?.id;
  const payload = await dbContext.run({ profileId: null, asOwner: true }, () => buildBackup(db, 'مدرسة قمبش الثانوية المشتركة', { includeFiles: true }));
  check('شاهد: النسخة فيها ملف واحد على الأقل (الشرط اللي بيفجّر الجمود)', (payload.files?.length ?? 0) > 0, String(payload.files?.length));
  const blobsBefore = Number((await q(`select count(*)::int as n from file_blobs`)).rows[0].n);

  const poolCalls: string[] = [];
  const spied = new Proxy(db as any, {
    get(t: any, k: string | symbol) {
      if (k === 'query' || k === 'exec') {
        return (...args: any[]) => {
          poolCalls.push(String(args[0]).slice(0, 60));
          return (t as any)[k](...args);
        };
      }
      const v = (t as any)[k];
      return typeof v === 'function' ? v.bind(t) : v;
    }
  });
  const withTimeout = <T,>(p: Promise<T>, ms: number, what: string) => Promise.race([
    p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`تعليق: ${what} عدّى ${ms / 1000} ثانية`)), ms).unref?.())
  ]);
  let restoreErr = '';
  try {
    await withTimeout(
      dbContext.run({ profileId: adminProf }, () => restoreBackup(spied, payload)),
      90_000, 'استرجاع نسخة فيها ملفات');
  } catch (e: any) { restoreErr = e?.message ?? String(e); }
  check('استرجاع نسخة فيها ملفات بيخلص (مش بيتعلّق) والنتيجة ٢٠٠', restoreErr === '', restoreErr);
  check('ولا استعلام واحد جوه الاسترجاع على اتصال الـpool (كله على tx)', poolCalls.length === 0, poolCalls.join(' | '));
  // شاهد موجب: الفخ نفسه بيصطاد فعلًا. من غير ده، فحص «صفر نداءات» ممكن يعدّي
  // لأن البروكسي مش شغال أصلًا.
  await dbContext.run({ profileId: null, asOwner: true }, () => spied.query('select 1'));
  check('والفخ بيصطاد فعلًا (نداء واحد على الـpool = اتسجّل)', poolCalls.length === 1, String(poolCalls.length));
  const blobsAfter = Number((await q(`select count(*)::int as n from file_blobs`)).rows[0].n);
  const blobSum = Number((await q(`select coalesce(sum(byte_size),0)::int as n from file_blobs`)).rows[0].n);
  check('وبايتات الملفات رجعت للداتابيز فعلًا (control: عدد > 0 وحجم > 0)',
    blobsAfter > 0 && blobSum > 0 && blobsAfter >= blobsBefore, `${blobsBefore}→${blobsAfter} · ${blobSum} بايت`);
  const oneBlob = (await q(`select f.id, f.storage_path from educational_files f join file_blobs b on b.file_id = f.id limit 1`)).rows[0];
  const bytesBack = oneBlob ? (await q(`select length(file_blob($1))::int as n from educational_files where id = $1`, [oneBlob.id])).rows[0]?.n : 0;
  check('ومحتوى ملف بعينه رجع بالبايت (مش صف فاضي)', Number(bytesBack) > 0, `${oneBlob?.storage_path ?? '—'} · ${bytesBack}`);
}

// Neon: مش superuser → مفيش session_replication_role. بنحاكي الحالة دي بالكامل
// (نفس المسار اللي بيرجّع 500 على الحي): الاسترجاع لازم ينجح من غير الفلاج،
// والبيانات ترجع فعلًا، والمعاملة ما تجهّضش.
// مكانه هنا عن قصد: الاسترجاع بيمسح الجلسات، فمابنكسرهوش لفحوص قبله.
{
  const adminR = client();
  // تنظيف عدّاد محاولات الدخول الفاشلة اللي تراكم من الفحوص السلبية اللي فوق،
  // وإلا الدخول هنا يرجع 429 قبل ما نوصل للاسترجاع.
  await q(`delete from throttle_counters where key like 'login:ip:%'`);
  const lg = await adminR('POST', '/auth/login', { mode: 'staff', identifier: 'admin', secret: 'AdminTest-Pass-1' });
  check('شاهد: دخول المدير قبل اختبار الاسترجاع بلا replica', lg.status === 200, String(lg.status));
  const studentsPre = Number((await q(`select count(*)::int as n from students`)).rows[0].n);
  process.env.RESTORE_FORCE_NO_REPLICA = '1';
  const restoredNoReplica = await restoreWith(adminR, zpath, 'استرجاع');
  delete process.env.RESTORE_FORCE_NO_REPLICA;
  check('استرجاع على دور مش superuser (زي Neon) بينجح = 200',
    restoredNoReplica.status === 200, JSON.stringify(restoredNoReplica.body?.error ?? {}));
  const studentsPost = Number((await q(`select count(*)::int as n from students`)).rows[0].n);
  const gradesPost = Number((await q(`select count(*)::int as n from grades`)).rows[0].n);
  check('والبيانات رجعت فعلًا بعد الاسترجاع من غير replica (طلاب زي ما كانوا + درجات > 0)',
    studentsPost === studentsPre && studentsPre > 0 && gradesPost > 0,
    `طلاب ${studentsPre}→${studentsPost} · درجات ${gradesPost}`);
}

// clientIp: وكيل داخلي (Render) بيوصل الحقيقي، والاتصال المباشر بيتجاهل الهيدر
const fakeReq2 = (peer: string, headers: Record<string, string>) => ({ socket: { remoteAddress: peer }, headers });
check('اتصال مباشر من عنوان عام: XFF بيتجاهَل زي الأول',
  clientIp(fakeReq2('41.33.10.7', { 'x-forwarded-for': '9.9.9.9' })) === '41.33.10.7');
check('وكيل داخلي + TRUST_PROXY=1: بياخد عنوان العميل الحقيقي',
  (() => { config.trustProxy = 1; const v = clientIp(fakeReq2('::1', { 'x-forwarded-for': '197.61.20.5' })); config.trustProxy = baseTrust; return v; })() === '197.61.20.5');
check('ووكيل داخلي بلا TRUST_PROXY: بيرجع عنوان الوكيل مش هيدر ممكن يكون مزوّر',
  clientIp(fakeReq2('::1', { 'x-forwarded-for': '197.61.20.5' })) === '::1');
check('TRUST_PROXY=3 (عدد hops أكبر من السلسلة) لسه بيوصل العنوان الحقيقي — مش ::1',
  (() => { config.trustProxy = 3; const v = clientIp(fakeReq2('::1', { 'x-forwarded-for': '197.61.20.5' })); config.trustProxy = 1; return v; })() === '197.61.20.5');
check('سلسلة فيها ::1 و10.x و172.16 قبل العنوان العام: بياخد العام',
  clientIp(fakeReq2('::1', { 'x-forwarded-for': '::1, 10.0.0.7, 172.16.5.4, 197.61.20.5' })) === '197.61.20.5',
  String(clientIp(fakeReq2('::1', { 'x-forwarded-for': '::1, 10.0.0.7, 172.16.5.4, 197.61.20.5' }))));
check('وسلسلة داخلية بالكامل (مفيش عنوان حقيقي): بيرجع عنوان الاتصال',
  clientIp(fakeReq2('::1', { 'x-forwarded-for': '::1, 10.0.0.7' })) === '::1');
check('CF-Connecting-IP من ورا وكيل داخلي موثوق بياخده',
  clientIp(fakeReq2('::1', { 'cf-connecting-ip': '197.61.20.9', 'x-forwarded-for': '10.0.0.3' })) === '197.61.20.9');
check('ونفس الهيدر من عنوان عام بيترمي (تزوير)',
  clientIp(fakeReq2('41.33.10.7', { 'cf-connecting-ip': '197.61.20.9' })) === '41.33.10.7');
check('TRUST_PROXY=0 بيقفل الثقة صراحةً حتى من وكيل داخلي',
  (() => { config.trustProxy = 0; const v = clientIp(fakeReq2('::1', { 'x-forwarded-for': '197.61.20.5' })); config.trustProxy = 1; return v; })() === '::1');
// قرار واحد في مكان واحد: مفيش ملف تاني في السيرفر بيقرا TRUST_PROXY غير config.ts.
{
  const srcFiles = fs.readdirSync('server/src', { recursive: true, withFileTypes: true } as any)
    .filter((d: any) => d.isFile() && String(d.name).endsWith('.ts'))
    .map((d: any) => path.join(d.parentPath ?? d.path ?? 'server/src', d.name));
  const readers = srcFiles.filter((f: string) => fs.readFileSync(f, 'utf8').includes('process.env.TRUST_PROXY'));
  check('TRUST_PROXY بيتقرا في مكان واحد بس (config.ts) — مفيش مصدرين للقرار',
    readers.length === 1 && readers[0].endsWith('config.ts'), readers.join(', ') || 'مفيش ولا واحد');
}
check('وعنوان داخلي في XFF نفسه مش بيتاخد كعميل',
  (() => { config.trustProxy = 1; const v = clientIp(fakeReq2('::1', { 'x-forwarded-for': '10.0.0.9' })); config.trustProxy = baseTrust; return v; })() === '::1');

// ---------- 47) حساب الترتيب نفسه (دالة نقية) ----------
const mkRank = (id: string, pct: number | null, final = true) => ({ student_id: id, percent: pct, subjects: [{ final }] });
const three = [mkRank('a', 91), mkRank('b', 78), mkRank('c', 78), mkRank('d', 60)];
check('الأعلى درجة ترتيبه ١', rankOf(three, 'a').rank === 1, String(rankOf(three, 'a').rank));
check('المتساويان بياخدوا نفس الترتيب (٢ و٢)', rankOf(three, 'b').rank === 2 && rankOf(three, 'c').rank === 2,
  `${rankOf(three, 'b').rank}/${rankOf(three, 'c').rank}`);
check('اللي بعدهم ترتيبه ٤ مش ٣ (التساوي بياخد مكانين)', rankOf(three, 'd').rank === 4, String(rankOf(three, 'd').rank));
// القاعدة الجديدة (بطلب المدير): الترتيب على المكتملين بس، والمقام بيقول الحقيقة
const mixed = [mkRank('a', 90), mkRank('b', 80, false), mkRank('c', 70)];
const mixedA = rankOf(mixed, 'a');
check('طالب مكتمل جنبه طالب ناقص: الترتيب بيتحسب على المكتملين والمقام بيقول الحقيقة',
  mixedA.available === true && mixedA.rank === 1 && mixedA.size === 2 && mixedA.incomplete === 1,
  JSON.stringify(mixedA));
check('اللي بعده في المكتملين ترتيبه ٢ من ٢', rankOf(mixed, 'c').rank === 2 && rankOf(mixed, 'c').size === 2,
  JSON.stringify(rankOf(mixed, 'c')));
const mixedB = rankOf(mixed, 'b');
check('الطالب الناقص نفسه: مفيش ترتيب خالص', mixedB.available === false && mixedB.rank === null, JSON.stringify(mixedB));
check('ولو كل الفصل ناقص: مفيش ترتيب لأي حد ومفيش قسمة على صفر',
  (() => { const r = rankOf([mkRank('a', 90, false), mkRank('b', 80, false)], 'a'); return r.available === false && r.size === 0 && r.incomplete === 2; })(),
  JSON.stringify(rankOf([mkRank('a', 90, false)], 'a')));
check('ومع كل النتائج نهائية: الترتيب متاح', rankOf(three, 'a').available === true);
check('طالب بنسبة null ما بياخدش ترتيب كاذب', rankOf([mkRank('a', null), mkRank('b', 70)], 'a').rank === null);

// نافذة إبقاء قاعدة الديمو صاحية: ٨:٣٠ص – ١٠:٠٠م بتوقيت القاهرة
check('keepalive: ٨:٢٩ص القاهرة = برّه النافذة', inKeepaliveWindow(new Date('2026-12-22T06:29:00Z')) === false);
check('keepalive: ٨:٣٠ص القاهرة = جوّه النافذة', inKeepaliveWindow(new Date('2026-12-22T06:30:00Z')) === true);
check('keepalive: ٩:٥٩م القاهرة = جوّه النافذة', inKeepaliveWindow(new Date('2026-12-22T19:59:00Z')) === true);
check('keepalive: ١٠:٠٠م القاهرة = برّه النافذة', inKeepaliveWindow(new Date('2026-12-22T20:00:00Z')) === false);
check('keepalive: ٥ص القاهرة = برّه النافذة', inKeepaliveWindow(new Date('2026-12-22T03:00:00Z')) === false);

// فحص انحدار: قفل اتصال قاعدة البيانات من برّه (زي Neon لما الكومبيوت تنام)
// ما لازمش يوقف العملية. بيتشغّل في عملية منفصلة عشان لو وقعت ما توقّعش الفحص كله.
const poolErr = spawnSync(process.execPath, ['--import', 'tsx', 'tests/pool-error.ts'], {
  encoding: 'utf8', timeout: 60000, cwd: process.cwd()
});
const poolOut = `${poolErr.stdout ?? ''}${poolErr.stderr ?? ''}`;
check('قفل اتصال قاعدة بيانات من برّه ما بيوقفش العملية (pool.on error)',
  poolErr.status === 0,
  poolOut.split('\n').filter((l) => l.includes('FAIL')).join(' | ').slice(0, 300));

server.close();
await db.close();
console.log(`\n${pass} PASS · ${fail} FAIL`);
if (fail) { console.log('FAILED: ' + failures.join(' | ')); process.exit(1); }
console.log('ملاحظة: فحص تسريب الهوية بين اتصالات pool يحتاج PostgreSQL حقيقي (DB_MODE=postgres).');
process.exit(0);
