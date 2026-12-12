/**
 * بيانات تجريبية وهمية بالكامل (أسماء وأرقام مُختلقة) — لا تُستخدم بيانات طلاب حقيقية.
 * التشغيل: npm run db:seed        (مرة واحدة)
 *          npm run db:seed -- --reset   (يمسح البيانات التجريبية ويعيد إنشاءها)
 */
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { getDb, migrate, dbContext } from '../server/src/db.js';
import { hashSecret, randomCode, randomPin } from '../server/src/password.js';

const genPassword = () => randomBytes(12).toString('base64url');

const reset = process.argv.includes('--reset');
const force = process.argv.includes('--force');
if (process.env.DB_MODE === 'postgres' && !force) {
  console.error('رفض: هذا السكربت يزرع بيانات تجريبية. لا يُشغَّل على قاعدة بيانات حقيقية.');
  console.error('لو أنت متأكد أنها قاعدة تجريبية، أضف --force');
  process.exit(1);
}
const db = await getDb();
await migrate(db);

await dbContext.run({ profileId: null, asOwner: true }, async () => {
  const existing = await db.query(`select count(*)::int as n from profiles`);
  if (existing.rows[0].n > 0 && !reset) {
    console.log('توجد بيانات بالفعل. استخدم --reset لإعادة إنشاء البيانات التجريبية من جديد.');
    await db.close();
    process.exit(0);
  }
  if (reset) {
    await db.exec(`truncate table messages, conversation_participants, conversations, notifications, audit_logs,
      grade_change_requests, grades, exams, attendance, assignments, educational_files, announcements,
      timetable_slots, guardian_students, guardians, enrollments, student_codes, students, teachers,
      teacher_assignments, classes, subjects, terms, academic_years, sessions, login_attempts, settings, profiles,
      recovery_requests, throttle_counters
      restart identity cascade`);
    console.log('تم مسح البيانات القديمة.');
  }

  const q = async (sql: string, params: any[] = []) => (await db.query(sql, params)).rows[0];
  const qa = async (sql: string, params: any[] = []) => (await db.query(sql, params)).rows;

  // ---------- العام الدراسي والترم ----------
  const year = await q(`insert into academic_years (name, starts_on, ends_on, is_current) values ('2026/2027','2026-09-01','2027-06-30',true) returning id`);
  const term1 = await q(`insert into terms (academic_year_id, name, starts_on, ends_on, is_current) values ($1,'الفصل الدراسي الأول','2026-09-01','2027-01-15',true) returning id`, [year.id]);
  await q(`insert into terms (academic_year_id, name, starts_on, ends_on, is_current) values ($1,'الفصل الدراسي الثاني','2027-02-01','2027-06-30',false) returning id`, [year.id]);

  // ---------- المواد ----------
  const subjectDefs = [
    ['اللغة العربية', 'ARB'], ['الرياضيات', 'MATH'], ['اللغة الإنجليزية', 'ENG'], ['العلوم', 'SCI'],
    ['الدراسات الاجتماعية', 'SOC'], ['الأحياء', 'BIO'], ['الكيمياء', 'CHEM'], ['الفيزياء', 'PHY']
  ];
  const subjects: Record<string, any> = {};
  for (const [name, code] of subjectDefs) {
    subjects[code] = await q(`insert into subjects (name, code, max_score_default) values ($1,$2,100) returning id`, [name, code]);
  }

  // ---------- الفصول ----------
  const classes: Record<string, any> = {};
  for (const [name, level] of [['1/1', 1], ['2/1', 2], ['3/1', 3]] as [string, number][]) {
    classes[name] = await q(`insert into classes (name, grade_level, academic_year_id) values ($1,$2,$3) returning id`, [name, level, year.id]);
  }

  // ---------- المدرسون ----------
  const teacherDefs = [
    ['سامي محمد عبد الله', 't.salah', 'MATH', ['1/1', '2/1']],
    ['منى إبراهيم حسن', 't.mona', 'ARB', ['1/1', '3/1']],
    ['هدى فتحي السيد', 't.hoda', 'ENG', ['1/1', '2/1', '3/1']],
    ['كريم أحمد محمود', 't.karim', 'SCI', ['2/1', '3/1']]
  ] as [string, string, string, string[]][];
  const teachers: Record<string, any> = {};
  const staffPasswords: Record<string, string> = {};
  let tn = 0;
  for (const [fullName, username, subj, classNames] of teacherDefs) {
    tn++;
    const pw = genPassword();
    staffPasswords[username] = pw;
    const p = await q(`insert into profiles (role, full_name, username, password_hash, phone, must_change_password) values ('teacher',$1,$2,$3,$4,true) returning id`,
      [fullName, username, hashSecret(pw), `0100000${String(tn).padStart(4, '0')}`]);
    const t = await q(`insert into teachers (profile_id, employee_no, phone) values ($1,$2,$3) returning id`,
      [p.id, `T-${String(tn).padStart(3, '0')}`, `0100000${String(tn).padStart(4, '0')}`]);
    teachers[username] = { id: t.id, profileId: p.id, subject: subjects[subj], fullName };
    for (const cn of classNames) {
      await q(`insert into teacher_assignments (teacher_id, subject_id, class_id, academic_year_id) values ($1,$2,$3,$4)`,
        [t.id, subjects[subj].id, classes[cn].id, year.id]);
    }
  }
  await db.query(`update classes set homeroom_teacher_id = $1 where id = $2`, [teachers['t.salah'].id, classes['1/1'].id]);
  await db.query(`update classes set homeroom_teacher_id = $1 where id = $2`, [teachers['t.karim'].id, classes['2/1'].id]);
  await db.query(`update classes set homeroom_teacher_id = $1 where id = $2`, [teachers['t.mona'].id, classes['3/1'].id]);

  // ---------- الطلاب ----------
  const studentDefs: [string, string, string?][] = [
    ['أحمد محمود عبد الرحمن', '1/1'], ['مريم سيد إبراهيم', '1/1'], ['يوسف علي حسن', '1/1'], ['سلمى خالد فؤاد', '1/1'],
    ['محمد إبراهيم عطية', '2/1'], ['نورهان أشرف سليم', '2/1'], ['عمر طارق زكي', '2/1'], ['حبيبة ماهر رشاد', '2/1'],
    ['زياد صابر عبد الحميد', '3/1'], ['جنى وليد مختار', '3/1'], ['عبد الله هاني رفعت', '3/1'], ['رقية سامح عادل', '3/1']
  ];
  const students: any[] = [];
  const credentials: { name: string; code: string; pin: string; className: string }[] = [];
  for (const [fullName, className] of studentDefs) {
    // رقم ولي الأمر بيان في ملف الطالب (ليس وسيلة دخول): نصف الطلاب فقط لهم رقم مسجل
    const guardianPhone = credentials.length % 2 === 0 ? `0110000${String(credentials.length).padStart(4, '0')}` : null;
    const p = await q(`insert into profiles (role, full_name) values ('student',$1) returning id`, [fullName]);
    const code = randomCode('QMB');
    const pin = randomPin();
    const s = await q(`insert into students (profile_id, student_code, guardian_phone) values ($1,$2,$3) returning id`,
      [p.id, code, guardianPhone]);
    await q(`insert into student_codes (student_id, code, pin_hash) values ($1,$2,$3)`, [s.id, code, hashSecret(pin)]);
    await q(`insert into enrollments (student_id, class_id, academic_year_id) values ($1,$2,$3)`, [s.id, classes[className].id, year.id]);
    students.push({ id: s.id, profileId: p.id, name: fullName, className });
    credentials.push({ name: fullName, code, pin, className });
  }

  // ---------- أولياء الأمور ----------
  const g1pw = genPassword(); staffPasswords['g.mahmoud'] = g1pw;
  const g1p = await q(`insert into profiles (role, full_name, username, password_hash, phone, must_change_password) values ('guardian','محمود عبد الرحمن السيد','g.mahmoud',$1,'01000001111',true) returning id`, [hashSecret(g1pw)]);
  const g1 = await q(`insert into guardians (profile_id, phone, relation) values ($1,'01000001111','father') returning id`, [g1p.id]);
  const g2pw = genPassword(); staffPasswords['g.samia'] = g2pw;
  const g2p = await q(`insert into profiles (role, full_name, username, password_hash, phone, must_change_password) values ('guardian','سامية عبد الله محمد','g.samia',$1,'01000002222',true) returning id`, [hashSecret(g2pw)]);
  const g2 = await q(`insert into guardians (profile_id, phone, relation) values ($1,'01000002222','mother') returning id`, [g2p.id]);
  await q(`insert into guardian_students (guardian_id, student_id, relation) values ($1,$2,'father')`, [g1.id, students[0].id]);
  await q(`insert into guardian_students (guardian_id, student_id, relation) values ($1,$2,'father')`, [g1.id, students[4].id]);
  await q(`insert into guardian_students (guardian_id, student_id, relation) values ($1,$2,'mother')`, [g2.id, students[1].id]);

  // ---------- المدير ----------
  // كلمة المرور هنا تجريبية فقط، والحساب مجبر على تغييرها عند أول دخول فعلي.
  const adminPw = genPassword();
  staffPasswords['admin'] = adminPw;
  const admin = await q(`insert into profiles (role, full_name, username, password_hash, must_change_password) values ('admin','أ. عبد الرحيم قمبش','admin',$1,true) returning id`, [hashSecret(adminPw)]);

  // ---------- امتحانات ودرجات ----------
  const examDefs = [
    { title: 'امتحان الشهر الأول - رياضيات', subject: 'MATH', className: '1/1', teacher: 't.salah', max: 20, mode: 'published' },
    { title: 'امتحان النحو - لغة عربية', subject: 'ARB', className: '1/1', teacher: 't.mona', max: 20, mode: 'submitted' },
    { title: 'اختبار الوحدة الأولى - علوم', subject: 'SCI', className: '2/1', teacher: 't.karim', max: 30, mode: 'draft' },
    { title: 'امتحان القصة - إنجليزي', subject: 'ENG', className: '3/1', teacher: 't.hoda', max: 20, mode: 'published' }
  ];
  for (const def of examDefs) {
    const exam = await q(
      `insert into exams (title, subject_id, class_id, term_id, teacher_id, max_score, exam_date, created_by)
       values ($1,$2,$3,$4,$5,$6,current_date - 7,$7) returning id`,
      [def.title, subjects[def.subject].id, classes[def.className].id, term1.id, teachers[def.teacher].id, def.max, admin.id]
    );
    const roster = students.filter((s) => s.className === def.className);
    let i = 0;
    for (const st of roster) {
      i++;
      const score = Math.round((def.max * (0.55 + 0.4 * ((i * 7) % 10) / 10)) * 10) / 10;
      const status = def.mode === 'published' ? 'published' : def.mode;
      const submittedAt = def.mode === 'draft' ? null : new Date(Date.now() - 2 * 86400000).toISOString();
      const reviewedAt = ['approved', 'published'].includes(def.mode) ? new Date(Date.now() - 86400000).toISOString() : null;
      const publishedAt = def.mode === 'published' ? new Date(Date.now() - 43200000).toISOString() : null;
      await q(
        `insert into grades (exam_id, student_id, score, status, entered_by, submitted_at, reviewed_by, reviewed_at, published_at, term_id, academic_year_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [exam.id, st.id, score, status, teachers[def.teacher].profileId, submittedAt, reviewedAt ? admin.id : null, reviewedAt, publishedAt, term1.id, year.id]
      );
    }
  }

  // ---------- الحضور ----------
  const class11 = students.filter((s) => s.className === '1/1');
  const mathSubj = subjects['MATH'].id;
  for (let d = 1; d <= 6; d++) {
    const date = new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);
    for (let i = 0; i < class11.length; i++) {
      const status = (d + i) % 7 === 0 ? 'absent' : (d + i) % 5 === 0 ? 'late' : 'present';
      await q(
        `insert into attendance (class_id, subject_id, student_id, attendance_date, session_no, status, recorded_by, term_id, academic_year_id)
         values ($1,$2,$3,$4,1,$5,$6,$7,$8) on conflict do nothing`,
        [classes['1/1'].id, mathSubj, class11[i].id, date, status, teachers['t.salah'].profileId, term1.id, year.id]
      );
    }
  }

  // ---------- الواجبات ----------
  await q(`insert into assignments (title, description, subject_id, class_id, teacher_id, due_at, created_by)
           values ('واجب المعادلات - صفحة ٤٢','حل تمارين ١ إلى ١٠ من كتاب الرياضيات.',$1,$2,$3, now() + interval '3 days',$4)`,
    [mathSubj, classes['1/1'].id, teachers['t.salah'].id, teachers['t.salah'].profileId]);
  await q(`insert into assignments (title, description, subject_id, class_id, teacher_id, due_at, created_by)
           values ('تعبير: يوم في حياتي','اكتب موضوعًا من ٢٠٠ كلمة.',$1,$2,$3, now() + interval '5 days',$4)`,
    [subjects['ARB'].id, classes['1/1'].id, teachers['t.mona'].id, teachers['t.mona'].profileId]);
  await q(`insert into assignments (title, description, subject_id, class_id, teacher_id, due_at, created_by)
           values ('تقرير تجربة عملية','تقرير عن تجربة قياس الكثافة.',$1,$2,$3, now() + interval '2 days',$4)`,
    [subjects['SCI'].id, classes['2/1'].id, teachers['t.karim'].id, teachers['t.karim'].profileId]);

  // ---------- الإعلانات ----------
  await q(`insert into announcements (title, body, audience, is_pinned, created_by)
           values ('بدء الدراسة للفصل الدراسي الأول','نرحب بطلابنا في العام الدراسي الجديد. الحضور من الساعة ٧:٣٠ صباحًا.','school',true,$1)`, [admin.id]);
  await q(`insert into announcements (title, body, audience, class_id, created_by)
           values ('اجتماع أولياء أمور الصف الأول','موعد الاجتماع يوم الخميس القادم في قاعة المدرسة.','class',$1,$2)`, [classes['1/1'].id, admin.id]);
  await q(`insert into announcements (title, body, audience, target_role, created_by)
           values ('تسليم درجات الشهر الأول','يُرجى من السادة المدرسين تسليم درجات الشهر الأول قبل نهاية الأسبوع.','role','teacher',$1)`, [admin.id]);

  // ---------- الجدول ----------
  const periods = [
    [1, '08:00', '08:45'], [2, '08:50', '09:35'], [3, '09:50', '10:35'], [4, '10:40', '11:25']
  ] as [number, string, string][];
  const grid = [
    ['1/1', 'MATH', 't.salah'], ['1/1', 'ARB', 't.mona'], ['1/1', 'ENG', 't.hoda'], ['1/1', 'SCI', 't.karim'],
    ['2/1', 'MATH', 't.salah'], ['2/1', 'SCI', 't.karim'], ['3/1', 'ENG', 't.hoda'], ['3/1', 'ARB', 't.mona']
  ] as [string, string, string][];
  let gi = 0;
  for (const day of [0, 1, 2]) {
    for (const [pno, start, end] of periods) {
      const [cn, subj, tname] = grid[gi % grid.length];
      gi++;
      await q(`insert into timetable_slots (class_id, subject_id, teacher_id, term_id, day_of_week, period_no, starts_at, ends_at)
               values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`,
        [classes[cn].id, subjects[subj].id, teachers[tname].id, term1.id, day, pno, start, end]);
    }
  }

  // ---------- ملفات ----------
  const storageDir = process.env.STORAGE_DIR ?? './data/uploads';
  fs.mkdirSync(storageDir, { recursive: true });
  const filesToCreate = [
    ['ملخص قوانين الرياضيات', 'ملخص مختصر لأهم القوانين في منهج الصف الأول.', 'MATH', '1/1', 't.salah'],
    ['مذكرة النحو', 'مذكرة شاملة لدروس النحو.', 'ARB', '1/1', 't.mona']
  ] as [string, string, string, string, string][];
  for (const [title, desc, subj, cn, tname] of filesToCreate) {
    const fname = `${Date.now()}-${title.replace(/\s+/g, '_')}.txt`;
    const body = `مدرسة قمبش الثانوية المشتركة\n${title}\n\n${desc}\n\n(ملف تجريبي - محتوى وهمي)`;
    fs.writeFileSync(`${storageDir}/${fname}`, body, 'utf8');
    await q(`insert into educational_files (title, description, subject_id, class_id, uploaded_by, storage_path, original_name, mime_type, byte_size, visibility)
             values ($1,$2,$3,$4,$5,$6,$7,'text/plain',$8,'class')`,
      [title, desc, subjects[subj].id, classes[cn].id, teachers[tname].profileId, fname, `${title}.txt`, Buffer.byteLength(body)]);
  }

  // ---------- رسالة تجريبية ----------
  const conv = await q(`insert into conversations (kind, subject, created_by, last_message_at) values ('teacher_student','استفسار عن الواجب',$1, now()) returning id`, [students[0].profileId]);
  await q(`insert into conversation_participants (conversation_id, profile_id) values ($1,$2)`, [conv.id, students[0].profileId]);
  await q(`insert into conversation_participants (conversation_id, profile_id) values ($1,$2)`, [conv.id, teachers['t.salah'].profileId]);
  await q(`insert into messages (conversation_id, sender_id, body) values ($1,$2,'لو سمحت يا أستاذ، السؤال رقم ٥ مش واضح.')`, [conv.id, students[0].profileId]);
  await q(`insert into messages (conversation_id, sender_id, body, sent_at) values ($1,$2,'تمام، هشرحه تاني في الحصة.', now())`, [conv.id, teachers['t.salah'].profileId]);

  // ---------- إشعارات ----------
  await q(`insert into notifications (profile_id, type, title, body, link) values ($1,'grade_review','درجات بانتظار المراجعة','امتحان النحو - لغة عربية','/admin/grades')`, [admin.id]);
  await q(`insert into notifications (profile_id, type, title, body, link) values ($1,'grades_published','نُشرت نتيجة امتحان رياضيات','يمكنك الاطلاع على درجتك الآن.','/student')`, [students[0].profileId]);

  // ---------- الإعدادات ----------
  for (const [k, v] of Object.entries({
    school_name: 'مدرسة قمبش الثانوية المشتركة',
    absence_threshold: 3,
    pass_mark: 50,
    max_upload_mb: 5,
    retention_days: 365,
    message_policy: 'يُسمح للطالب بمراسلة مدرسيه المسندين له فقط، ولولي الأمر مراسلة إدارة المدرسة.'
  })) {
    await q(`insert into settings (key, value) values ($1,$2::jsonb) on conflict (key) do update set value=excluded.value`, [k, JSON.stringify(v)]);
  }

  const lines = [
    'بيانات الدخول التجريبية — مدرسة قمبش الثانوية المشتركة',
    '⚠️  بيانات وهمية للتجربة فقط. كلمات المرور مولّدة عشوائيًا، وكل حساب مجبر على تغييرها عند أول دخول.',
    '',
    `المدير:      admin / ${staffPasswords['admin']}`,
    `مدرس:        t.salah / ${staffPasswords['t.salah']}   (رياضيات)`,
    `مدرس:        t.mona / ${staffPasswords['t.mona']}    (لغة عربية)`,
    `مدرس:        t.hoda / ${staffPasswords['t.hoda']}    (إنجليزي)`,
    `مدرس:        t.karim / ${staffPasswords['t.karim']}   (علوم)`,
    `ولي أمر:     g.mahmoud / ${staffPasswords['g.mahmoud']} (وليان)`,
    `ولي أمر:     g.samia / ${staffPasswords['g.samia']}   (بنت واحدة)`,
    '',
    'أكواد الطلاب:',
    ...credentials.map((c) => `  ${c.className}  ${c.code}  PIN ${c.pin}  ${c.name}`)
  ];
  // تُكتب بجوار مجلد قاعدة البيانات المستخدمة، حتى لا تختلط بيانات قاعدة الاختبار بقاعدة التطوير
  // داخل مجلد قاعدة البيانات نفسها، حتى لا تتشارك قاعدتان نفس ملف البيانات
  const credDir = path.resolve(process.env.PGLITE_DIR ?? './data/pgdata');
  fs.mkdirSync(credDir, { recursive: true });
  fs.writeFileSync(path.join(credDir, 'demo-credentials.txt'), lines.join('\n'), 'utf8');
  console.log('\n' + lines.join('\n'));
  console.log(`\nتم حفظ نفس البيانات في: ${path.join(credDir, 'demo-credentials.txt')}`);
});

await db.close();
