import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ZipArchive } from 'archiver';
import multer from 'multer';
import yauzl from 'yauzl';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '../db.js';
import { badRequest, forbidden, isUuid, notFound, ok, wrap } from '../http.js';
import { requireRole, type SessionUser } from '../auth.js';
import { hashSecret, randomCode, randomPin } from '../password.js';
import { logAudit } from '../audit.js';
import { termResults, rankOf } from '../results.js';
import { dailyRoster, saveDaily } from '../daily.js';
import { EGYPT_MOBILE, listPending, normalizePhone, queueAbsenceNotice, queueTermResults } from '../pending.js';
import { todayInCairo } from '../time.js';
import { buildBackup, restoreBackup, RESTORE_CONFIRM_WORD } from '../backup.js';
import { getSettings, setSetting, DEFAULT_SETTINGS } from '../settings.js';
import { notify, notifyGuardiansOf, notifyStudentsOf } from '../notify.js';
import { clientIp } from '../client-ip.js';
import { config } from '../config.js';

const num = (v: any) => (v == null ? 0 : Number(v));

// النسخة الاحتياطية بتتحمل كملف، فبتتكتب مؤقتًا على القرص — مش في الرام.
const uploadZip = multer({ dest: os.tmpdir(), limits: { fileSize: 512 * 1024 * 1024, files: 1 } });

/** سقف أي مدخل بعد الفك: ٦٤ ميجا. أكبر ملف مسموح في المدرسة ٥ ميجا. */
const ENTRY_MAX_BYTES = 64 * 1024 * 1024;
/** سقف backup.json نفسه. */
const META_MAX_BYTES = 32 * 1024 * 1024;

/**
 * يقرا النسخة من الـzip: backup.json في الذاكرة (صغير)، وبايتات الملفات
 * **بتتدفّق على القرص** ملف ملف — مفيش concat ولا مصفوفة بايتات.
 * وكل مدخل بيتفحص قبل فكّه: zip bomb بيسقط هنا مش في الرام.
 */
function readBackupZip(zipPath: string, budgetBytes: number): Promise<{ meta: any; files: { storagePath: string; path: string }[]; dir: string }> {
  return new Promise((resolve, reject) => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qumbush-restore-'));
    const files: { storagePath: string; path: string }[] = [];
    let meta: any = null;
    let total = 0;
    let settled = false;
    const fail = (err: any) => {
      if (settled) return;
      settled = true;
      try { fs.rmSync(outDir, { recursive: true, force: true }); } catch { /* اتمسح */ }
      reject(err);
    };
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return fail(badRequest('الملف ليس أرشيف zip صالحًا'));
      zip.readEntry();
      zip.on('entry', (entry: any) => {
        const name = String(entry.fileName);
        if (/\/$/.test(name)) { zip.readEntry(); return; }
        const size = Number(entry.uncompressedSize ?? 0);
        if (size > ENTRY_MAX_BYTES) return fail(badRequest('أحد ملفات الأرشيف أكبر من ٦٤ ميجا — الملف مرفوض'));
        total += size;
        if (total > budgetBytes) return fail(badRequest('حجم الأرشيف بعد الفك أكبر من مساحة المدرسة المسموحة — الملف مرفوض'));
        zip.openReadStream(entry, (e: any, stream: any) => {
          if (e || !stream) return fail(badRequest('تعذّر قراءة محتوى الأرشيف'));
          if (name === 'backup.json') {
            const chunks: Buffer[] = [];
            let got = 0;
            stream.on('data', (c: Buffer) => {
              got += c.length;
              if (got > META_MAX_BYTES) { stream.destroy(); fail(badRequest('ملف النسخة الاحتياطية كبير جدًا')); return; }
              chunks.push(c);
            });
            stream.on('end', () => {
              if (settled) return;
              try { meta = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return fail(badRequest('ملف النسخة الاحتياطية غير صالح')); }
              zip.readEntry();
            });
            stream.on('error', () => fail(badRequest('تعذّر قراءة محتوى الأرشيف')));
            return;
          }
          if (!name.startsWith('files/')) { stream.resume(); stream.on('end', () => zip.readEntry()); return; }
          const rel = name.slice('files/'.length);
          if (!rel || rel.includes('/') || rel.includes('..')) { stream.resume(); stream.on('end', () => zip.readEntry()); return; }
          const fp = path.join(outDir, String(files.length));
          const out = fs.createWriteStream(fp);
          stream.pipe(out);
          out.on('finish', () => {
            if (settled) return;
            files.push({ storagePath: rel, path: fp });
            zip.readEntry();
          });
          out.on('error', () => fail(badRequest('تعذّر كتابة الملف المؤقت')));
          stream.on('error', () => fail(badRequest('تعذّر قراءة محتوى الأرشيف')));
        });
      });
      zip.on('end', () => {
        if (settled) return;
        if (!meta) return fail(badRequest('الأرشيف مفيهوش backup.json'));
        settled = true;
        resolve({ meta, files, dir: outDir });
      });
      zip.on('error', () => fail(badRequest('الملف ليس أرشيف zip صالحًا')));
    });
  });
}

/**
 * فحص محتوى النسخة **قبل** أي مسح. النسخة الفاضية كانت بتتمسح المدرسة كلها
 * وترجّع ٢٠٠، والمدير يقفل بره النظام من غير رسالة.
 */
export function validateBackupPayload(meta: any): { totalRows: number; admins: number; students: number; classes: number; schoolName: string; exportedAt: string } {
  if (!meta || typeof meta !== 'object') throw badRequest('ملف النسخة الاحتياطية غير صالح');
  if (meta.format !== 'qumbush-backup') throw badRequest('الملف ليس نسخة احتياطية من هذا النظام');
  const tables = meta.tables;
  if (!tables || typeof tables !== 'object' || !Object.keys(tables).length) {
    throw badRequest('النسخة مفيهاش بيانات جداول — الملف تالف أو فاضي، ومحصلش أي تغيير');
  }
  const rows = (t: string) => Array.isArray(tables[t]) ? tables[t] as any[] : [];
  const admins = rows('profiles').filter((p) => p?.role === 'admin').length;
  if (admins < 1) throw badRequest('النسخة مفيهاش حساب مدير — الاسترجاع كان هيقفل المدرسة كلها. اترفض، ومحصلش أي تغيير');
  if (rows('classes').length < 1) throw badRequest('النسخة مفيهاش فصول — اترفض، ومحصلش أي تغيير');
  if (rows('academic_years').length < 1) throw badRequest('النسخة مفيهاش سنة دراسية — اترفض، ومحصلش أي تغيير');
  const totalRows = Object.values(tables).reduce((a: number, v: any) => a + (Array.isArray(v) ? v.length : 0), 0);
  if (totalRows < 50) throw badRequest(`النسخة فيها ${totalRows} صف بس — قليلة جدًا على مدرسة. اترفض، ومحصلش أي تغيير`);
  return {
    totalRows, admins,
    students: rows('students').length,
    classes: rows('classes').length,
    schoolName: String(meta.schoolName ?? ''),
    exportedAt: String(meta.exportedAt ?? '')
  };
}

async function uniqueStudentCode(db: Db): Promise<string> {
  for (let i = 0; i < 8; i++) {
    const code = randomCode('QMB');
    const exists = await db.query('select 1 from student_codes where code = $1 union all select 1 from students where student_code = $1', [code]);
    if (!exists.rows.length) return code;
  }
  throw new Error('تعذّر توليد كود فريد');
}

async function createStudentRecord(
  db: Db,
  actorId: string,
  input: { fullName: string; classId: string; birthDate?: string | null; guardianPhone?: string | null; phone?: string | null }
) {
  const cls = await db.query('select id, academic_year_id from classes where id = $1', [input.classId]);
  if (!cls.rows[0]) throw badRequest('الفصل غير موجود');
  const code = await uniqueStudentCode(db);
  const pin = randomPin();
  const created = await db.tx(async (tx) => {
    const p = await tx.query(
      `insert into profiles (role, full_name, must_change_password, phone) values ('student', $1, false, $2) returning id`,
      [input.fullName, input.phone ? input.phone.replace(/[^\d+]/g, '') : null]
    );
    const profileId = p.rows[0].id;
    const s = await tx.query(
      `insert into students (profile_id, student_code, birth_date, guardian_phone) values ($1,$2,$3,$4) returning id`,
      [profileId, code, input.birthDate || null, input.guardianPhone || null]
    );
    const studentId = s.rows[0].id;
    await tx.query(`insert into student_codes (student_id, code, pin_hash, issued_by) values ($1,$2,$3,$4)`, [
      studentId, code, hashSecret(pin), actorId
    ]);
    await tx.query(`insert into enrollments (student_id, class_id, academic_year_id) values ($1,$2,$3)`, [
      studentId, input.classId, cls.rows[0].academic_year_id
    ]);
    return { studentId, profileId };
  });
  return { studentId: created.studentId, code, pin };
}

export function adminRoutes(db: Db): Router {
  const r = Router();

  // أي معرّف في المسار لازم يكون UUID صالح، وإلا 404 بدل 500 من قاعدة البيانات
  for (const p of ['id', 'gradeId', 'examId', 'studentId', 'conversationId']) {
    r.param(p, (req, _res, next, val) => {
      if (!isUuid(val)) return next(notFound('العنصر غير موجود'));
      next();
    });
  }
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
            (select count(*)::int from profiles where is_active) as active_accounts,
            (select count(*)::int from students s
              where s.status='active'
                and coalesce(btrim(s.guardian_phone),'') = ''
                and not exists (select 1 from guardian_students gs where gs.student_id = s.id)) as students_without_guardian_phone`),
        db.query(`select status, count(*)::int as n from attendance where attendance_date >= (now() at time zone 'Africa/Cairo')::date - interval '30 days' group by status`),
        db.query(`select c.name as class_name, count(*)::int as total,
                         sum(case when a.status in ('present','late') then 1 else 0 end)::int as attended,
                         round((100.0 * sum(case when a.status in ('present','late') then 1 else 0 end) / greatest(count(*),1))::numeric, 1)::float8 as rate
                    from attendance a join classes c on c.id = a.class_id
                   where a.attendance_date >= (now() at time zone 'Africa/Cairo')::date - interval '30 days'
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
  const maskCode = (code: string) => {
    const parts = String(code ?? '').split('-');
    return parts.length >= 2 ? `${parts[0]}-••••-${parts[parts.length - 1].slice(-2)}` : '••••';
  };

  /** كشف كود طالب — يُسجَّل في سجل العمليات باسم من كشفه */
  r.post('/students/:id/reveal-code', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const row = (await db.query(`select id, student_code from students where id = $1`, [req.params.id])).rows[0];
    if (!row) throw notFound('الطالب غير موجود');
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'student.code_revealed',
      entityType: 'student', entityId: row.id, ip: clientIp(req)
    });
    ok(res, { code: row.student_code });
  }));

  r.get('/students', wrap(async (req, res) => {
    const q = String((req.query.q as string) ?? '').trim();
    const classId = (req.query.classId as string) || null;
    const status = (req.query.status as string) || '';
    const missingPhone = String(req.query.missingPhone ?? '') === '1';
    const sortKey = String((req.query.sort as string) ?? 'name');
    const sortCol: Record<string, string> = {
      name: 'p.full_name asc', code: 's.student_code asc', class: 'c.name asc', absences: 'absences desc', status: 's.status asc'
    };
    const order = sortCol[sortKey] ?? sortCol.name;
    const rows = await db.query(
      `select s.id, p.full_name, s.student_code, s.status, p.is_active, p.id as profile_id,
              s.guardian_phone,
              c.id as class_id, c.name as class_name, c.grade_level,
              sc.last_used_at,
              (select count(*)::int from attendance a where a.student_id = s.id and a.status = 'absent') as absences
         from students s
         join profiles p on p.id = s.profile_id
         left join enrollments e on e.student_id = s.id and e.status = 'active'
         left join classes c on c.id = e.class_id
         left join student_codes sc on sc.student_id = s.id and sc.is_active
        where ($1 = '' or ar_normalize(p.full_name) like '%' || ar_normalize($1) || '%'
                          or s.student_code ilike '%' || $1 || '%')
          and ($2::uuid is null or c.id = $2::uuid)
          and ($3 = '' or s.status = $3)
          and ($4 = false or s.guardian_phone is null or s.guardian_phone = '')
        order by ${order}
        limit 300`,
      [q, classId, status, missingPhone]
    );
    const classes = await db.query(`select id, name, grade_level from classes where is_active order by name`);
    ok(res, {
      students: rows.rows.map((x: any) => ({ ...x, student_code: maskCode(x.student_code) })),
      classes: classes.rows
    });
  }));

  r.post('/students', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      fullName: z.string().trim().min(3).max(120),
      classId: z.string().uuid(),
      birthDate: z.string().optional().nullable(),
      guardianPhone: z.string().trim().max(30).optional().nullable(),
      phone: z.string().trim().max(30).optional().nullable()
    }).safeParse(req.body);
    if (!body.success) throw badRequest('بيانات الطالب غير مكتملة: الاسم (3 أحرف على الأقل) والفصل مطلوبان');
    const { fullName, classId, birthDate, phone } = body.data;
    // رقم ولي الأمر اختياري عند الإنشاء (قرار المستخدم): الفورم اللي بيفرضه
    // بيخلي الأمين يكتب رقمًا غلط عشان يعدّي، والغلط أسوأ من الفاضي.
    // الرقم مطلوب عند **إصدار الكود** — أو تجاوز صريح بتسليم باليد.
    const guardianPhone = normalizePhone(body.data.guardianPhone ?? '');
    if (guardianPhone && !EGYPT_MOBILE.test(guardianPhone)) {
      throw badRequest(`رقم ولي الأمر غير صحيح: «${body.data.guardianPhone}». المطلوب 11 رقمًا يبدأ بـ010 أو 011 أو 012 أو 015`, 'invalid_guardian_phone');
    }

    const cls = await db.query('select id, academic_year_id from classes where id = $1', [classId]);
    if (!cls.rows[0]) throw badRequest('الفصل غير موجود');
    const code = await uniqueStudentCode(db);
    const pin = randomPin();

    const created = await db.tx(async (tx) => {
      const p = await tx.query(
        `insert into profiles (role, full_name, must_change_password, phone) values ('student', $1, false, $2) returning id`,
        [fullName, phone ? phone.replace(/[^\d+]/g, '') : null]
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
      entityId: created.studentId, ip: clientIp(req), details: { fullName, classId }
    });
    // تكرار الرقم: تحذير مش منع — أخوات بنفس رقم ولي الأمر طبيعي،
    // ونفس الرقم لأسرتين مختلفتين غالبًا غلطة تستاهل تنبيه.
    const warnings: string[] = [];
    if (guardianPhone) {
      const same = await db.query(
        `select p.full_name, c.name as class_name from students s
           join profiles p on p.id = s.profile_id
           left join enrollments e on e.student_id = s.id and e.status = 'active'
           left join classes c on c.id = e.class_id
          where s.guardian_phone = $1 and s.id <> $2 limit 5`,
        [guardianPhone, created.studentId]
      );
      if (same.rows.length) {
        warnings.push(`الرقم ده مستخدم لطالب تاني: ${same.rows.map((r: any) => `${r.full_name} (فصل ${r.class_name ?? '—'})`).join('، ')}. لو مش أسرة واحدة، راجع الرقم.`);
      }
    }
    ok(res, {
      studentId: created.studentId,
      credentials: { code, pin },
      warnings,
      note: 'الرقم السري يظهر مرة واحدة فقط. سلّمه للطالب أو ولي أمره.'
    }, 201);
  }));

  r.post('/students/import', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    if (config.importsDisabled) throw forbidden(config.importsDisabledMessage, 'imports_disabled');
    const body = z.object({
      classId: z.string().uuid(),
      csv: z.string().min(1).max(20000)
    }).safeParse(req.body);
    if (!body.success) throw badRequest('الفصل وقائمة الطلاب مطلوبان');
    const cls = await db.query('select id, name from classes where id = $1', [body.data.classId]);
    if (!cls.rows[0]) throw badRequest('الفصل غير موجود');

    const lines = body.data.csv.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const created: { fullName: string; code: string; pin: string }[] = [];
    const skipped: { line: string; reason: string }[] = [];
    for (const [i, line] of lines.entries()) {
      const parts = line.split(/[,\t;]/).map((x) => x.trim());
      const name = parts[0] ?? '';
      const guardianPhone = normalizePhone(parts[1] ?? '');
      if (i === 0 && /^(الاسم|اسم|name)/i.test(name)) continue; // رأس أعمدة من إكسل
      if (name.length < 3) { skipped.push({ line, reason: 'اسم أقل من ٣ أحرف' }); continue; }
      // الرقم اختياري في الاستيراد كمان؛ الغلط بس هو اللي بيوقف السطر
      if (guardianPhone && !EGYPT_MOBILE.test(guardianPhone)) { skipped.push({ line, reason: 'رقم ولي الأمر غير صحيح (11 رقمًا يبدأ بـ01)' }); continue; }
      if (created.length >= 200) { skipped.push({ line, reason: 'الحد ٢٠٠ طالب في المرة' }); continue; }
      const dup = await db.query(
        `select 1 from students s join profiles p on p.id = s.profile_id
           join enrollments e on e.student_id = s.id and e.status='active'
          where e.class_id = $1 and p.full_name = $2`,
        [body.data.classId, name]
      );
      if (dup.rows.length) { skipped.push({ line, reason: 'الطالب موجود بالفعل في هذا الفصل' }); continue; }
      const r = await createStudentRecord(db, user.id, { fullName: name, classId: body.data.classId, guardianPhone: guardianPhone || null });
      created.push({ fullName: name, code: r.code, pin: r.pin });
    }
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'students.imported', entityType: 'class',
      entityId: body.data.classId, ip: clientIp(req),
      details: { created: created.length, skipped: skipped.length }
    });
    ok(res, {
      className: cls.rows[0].name, created, skipped,
      note: 'الأرقام السرية تظهر مرة واحدة فقط. اطبع الكشف وسلّمه للطلاب.'
    }, 201);
  }));

  r.post('/students/:id/reissue-code', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const studentId = req.params.id;
    const handDelivery = Boolean((req.body ?? {}).handDelivery);
    const s = await db.query('select id, guardian_phone from students where id = $1', [studentId]);
    if (!s.rows[0]) throw notFound('الطالب غير موجود');
    // الرقم شرط لإصدار الكود لأنه اللي بيفتح مسار الاستعادة،
    // إلا لو المدير أقرّ صريحًا إنه هيسلّم الكود باليد — والإقرار بيتسجّل.
    if (!s.rows[0].guardian_phone && !handDelivery) {
      throw badRequest('أضف رقم ولي الأمر أولًا، أو اختر «تسليم الكود باليد»', 'guardian_phone_required');
    }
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
      entityId: studentId, ip: clientIp(req),
      // إقرار التسليم: مين، وامتى (وقت السجل)، وبأي طريقة — بتحمي المدرسة في الخلاف
      details: { delivery: handDelivery ? 'hand' : 'guardian_phone', guardianPhone: s.rows[0].guardian_phone ?? null }
    });
    if (handDelivery) {
      await logAudit(db, {
        actorId: user.id, actorRole: 'admin', action: 'student.code_hand_delivered', entityType: 'student',
        entityId: studentId, ip: clientIp(req), details: { method: 'hand', at: new Date().toISOString() }
      });
    }
    ok(res, {
      credentials: { code, pin },
      delivery: handDelivery ? 'hand' : 'guardian_phone',
      note: handDelivery
        ? 'الكود القديم أُلغي. سلّم الكود الجديد باليد — الإقرار مسجّل باسمك.'
        : 'الكود القديم أُلغي ولا يعمل بعد الآن.'
    });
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
      entityType: 'profile', entityId: req.params.id, ip: clientIp(req),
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
      if (body.data.phone) {
        await tx.query(`update profiles set phone = $2 where id = $1`, [p.rows[0].id, body.data.phone.replace(/[^\d+]/g, '')]);
      }
      return { profileId: p.rows[0].id, teacherId: t.rows[0].id };
    });
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'teacher.created', entityType: 'teacher',
      entityId: created.teacherId, ip: clientIp(req), details: { fullName: body.data.fullName }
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
      await tx.query(`update profiles set phone = $2 where id = $1`, [p.rows[0].id, body.data.phone.replace(/[^\d+]/g, '')]);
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
      entityId: created.guardianId, ip: clientIp(req), details: { fullName: body.data.fullName, children: body.data.studentIds.length }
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

  // ---------------- مكوّنات التقييم (أعمال السنة / الامتحان) ----------------
  r.get('/components', wrap(async (req, res) => {
    const subjectId = String(req.query.subjectId ?? '');
    if (!subjectId) throw badRequest('المادة مطلوبة');
    const termId = req.query.termId ? String(req.query.termId) : null;
    const term = termId
      ? await db.query(`select id, name from terms where id=$1`, [termId])
      : await db.query(`select id, name from terms where is_current limit 1`);
    if (!term.rows[0]) throw badRequest('لا يوجد ترم حالي');
    const rows = await db.query(
      `select id, name, weight::float8 as weight, sort_order from subject_components
        where subject_id=$1 and term_id=$2 order by sort_order, name`,
      [subjectId, term.rows[0].id]
    );
    const total = rows.rows.reduce((a: number, r: any) => a + r.weight, 0);
    ok(res, { term: term.rows[0], components: rows.rows, total: Math.round(total * 100) / 100 });
  }));

  r.put('/components', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      subjectId: z.string().uuid(),
      termId: z.string().uuid().optional().nullable(),
      components: z.array(z.object({
        name: z.string().trim().min(2).max(60),
        weight: z.coerce.number().positive().max(100)
      })).max(10)
    }).safeParse(req.body);
    if (!body.success) throw badRequest(body.error.issues[0]?.message ?? 'بيانات المكوّنات غير صحيحة');
    const term = body.data.termId
      ? await db.query(`select id, academic_year_id from terms where id=$1`, [body.data.termId])
      : await db.query(`select id, academic_year_id from terms where is_current limit 1`);
    if (!term.rows[0]) throw badRequest('لا يوجد ترم حالي');
    const sum = body.data.components.reduce((a, c) => a + c.weight, 0);
    if (body.data.components.length && Math.abs(sum - 100) > 0.01) {
      const diff = Math.round((100 - sum) * 100) / 100;
      const msg = diff > 0
        ? `مجموع الأوزان ${Math.round(sum * 100) / 100}٪ — ناقص ${diff}٪ للوصول إلى ١٠٠٪`
        : `مجموع الأوزان ${Math.round(sum * 100) / 100}٪ — زايد ${Math.abs(diff)}٪ عن ١٠٠٪`;
      throw badRequest(msg, 'weights_not_100');
    }
    await db.tx(async (tx) => {
      // الامتحانات المرتبطة بمكوّنات المادة تُفصل قبل الحذف حتى لا تضيع
      await tx.query(
        `update exams set component_id = null where component_id in
           (select id from subject_components where subject_id=$1 and term_id=$2)`,
        [body.data.subjectId, term.rows[0].id]
      );
      await tx.query(`delete from subject_components where subject_id=$1 and term_id=$2`, [body.data.subjectId, term.rows[0].id]);
      let i = 0;
      for (const c of body.data.components) {
        i++;
        await tx.query(
          `insert into subject_components (subject_id, academic_year_id, term_id, name, weight, sort_order)
           values ($1,$2,$3,$4,$5,$6)`,
          [body.data.subjectId, term.rows[0].academic_year_id, term.rows[0].id, c.name, c.weight, i]
        );
      }
    });
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'components.saved', entityType: 'subject',
      entityId: body.data.subjectId, ip: clientIp(req), details: { count: body.data.components.length, sum }
    });
    ok(res, { saved: body.data.components.length, total: Math.round(sum * 100) / 100 });
  }));

  /** القيم الافتراضية: أعمال سنة ٤٠٪ + امتحان الترم ٦٠٪ لكل مواد الترم اللي لسه من غير مكوّنات. */
  r.post('/components/defaults', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const term = await db.query(`select id, academic_year_id from terms where is_current limit 1`);
    if (!term.rows[0]) throw badRequest('لا يوجد ترم حالي');
    const subjects = await db.query(
      `select s.id from subjects s where s.is_active
         and not exists (select 1 from subject_components c where c.subject_id = s.id and c.term_id = $1)`,
      [term.rows[0].id]
    );
    await db.tx(async (tx) => {
      for (const sub of subjects.rows as any[]) {
        await tx.query(
          `insert into subject_components (subject_id, academic_year_id, term_id, name, weight, sort_order)
           values ($1,$2,$3,'أعمال السنة',40,1), ($1,$2,$3,'امتحان الترم',60,2)`,
          [sub.id, term.rows[0].academic_year_id, term.rows[0].id]
        );
      }
    });
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'components.defaults_applied', entityType: 'term',
      entityId: term.rows[0].id, ip: clientIp(req), details: { subjects: subjects.rows.length }
    });
    ok(res, { subjects: subjects.rows.length });
  }));

  r.patch('/exams/:id/component', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({ componentId: z.string().uuid().nullable() }).safeParse(req.body);
    if (!body.success) throw badRequest('المكوّن غير صحيح');
    const exam = await db.query(`select id, subject_id, term_id from exams where id=$1`, [req.params.id]);
    if (!exam.rows[0]) throw notFound('الامتحان غير موجود');
    if (body.data.componentId) {
      const c = await db.query(`select 1 from subject_components where id=$1 and subject_id=$2 and term_id=$3`,
        [body.data.componentId, exam.rows[0].subject_id, exam.rows[0].term_id]);
      if (!c.rows.length) throw badRequest('هذا المكوّن ليس لمادة الامتحان أو لترمه');
    }
    await db.query(`update exams set component_id=$2 where id=$1`, [req.params.id, body.data.componentId]);
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'exam.component_set', entityType: 'exam',
      entityId: req.params.id, ip: clientIp(req), details: { componentId: body.data.componentId }
    });
    ok(res, { updated: true });
  }));

  // ---------------- رسائل أولياء الأمور (طابور المدير) ----------------
  r.get('/notifications', wrap(async (req, res) => {
    const onlyOpen = String(req.query.open ?? '1') !== '0';
    ok(res, { rows: await listPending(db, onlyOpen) });
  }));

  r.post('/notifications/:id/sent', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const upd = await db.query(
      `update pending_notifications set sent_at = now(), sent_by = $2
        where id = $1 and sent_at is null returning id, kind, student_id`,
      [req.params.id, user.id]
    );
    if (!upd.rows[0]) throw notFound('الرسالة غير موجودة أو أُرسلت بالفعل');
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'guardian_message.sent', entityType: 'student',
      entityId: upd.rows[0].student_id, ip: clientIp(req), details: { kind: upd.rows[0].kind }
    });
    ok(res, { sent: true });
  }));

  /** يفحص كل الطلاب النشطين ويجهّز رسائل الغياب اللي وصلت الحد. */
  r.post('/notifications/scan', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const settings = await getSettings(db);
    const threshold = Number(settings.absence_threshold ?? 3);
    const students = await db.query(`select id from students where status='active'`);
    let created = 0;
    for (const st of students.rows as any[]) {
      if (await queueAbsenceNotice(db, st.id, threshold)) created++;
    }
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'guardian_messages.scanned', entityType: 'school',
      ip: clientIp(req), details: { created, threshold }
    });
    ok(res, { created, threshold });
  }));

  /** يجهّز رسائل نتيجة الترم لكل طالب عنده نتيجة منشورة في الفصل. */
  r.post('/notifications/results', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({ classId: z.string().uuid(), termId: z.string().uuid().optional().nullable() }).safeParse(req.body);
    if (!body.success) throw badRequest('الفصل مطلوب');
    const created = await queueTermResults(db, body.data.classId, body.data.termId ?? null);
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'guardian_messages.results_prepared', entityType: 'class',
      entityId: body.data.classId, ip: clientIp(req), details: { created }
    });
    ok(res, { created });
  }));

  // ---------------- دفتر الحضور اليومي ----------------
  r.get('/daily', wrap(async (req, res) => {
    const classId = String(req.query.classId ?? '');
    const date = String(req.query.date ?? todayInCairo());
    if (!/^[0-9a-f-]{36}$/i.test(classId)) throw badRequest('الفصل مطلوب');
    ok(res, { date, students: await dailyRoster(db, classId, date) });
  }));

  r.post('/daily', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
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
    const result = await saveDaily(db, body.data.classId, date, body.data.entries, user.id);
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'daily_attendance.saved', entityType: 'class',
      entityId: body.data.classId, ip: clientIp(req),
      details: { date, count: result.saved, absent: result.absent }
    });
    ok(res, { saved: result.saved, absent: result.absent, newlyAbsent: result.newlyAbsent.length, date });
  }));

  // ---------------- نتيجة الترم ----------------
  r.get('/results', wrap(async (req, res) => {
    const classId = String(req.query.classId ?? '');
    if (!classId) throw badRequest('الفصل مطلوب');
    const termId = req.query.termId ? String(req.query.termId) : null;
    const data = await termResults(db, classId, termId);
    const cls = await db.query(`select id, name from classes where id=$1`, [classId]);
    if (!cls.rows[0]) throw badRequest('الفصل غير موجود');
    ok(res, { className: cls.rows[0].name, ...data });
  }));

  // بيانات ورقة النتيجة لكل الفصل: صفحة لكل طالب عند الطباعة
  r.get('/results/print', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const classId = String(req.query.classId ?? '');
    if (!classId) throw badRequest('الفصل مطلوب');
    const termId = req.query.termId ? String(req.query.termId) : null;
    const data = await termResults(db, classId, termId);
    const info = await classInfo(db, classId);
    // الترتيب على المكتملين بس؛ المقام هو عددهم، والباقي بيتقال صريح
    const ranks = new Map<string, { rank: number | null; available: boolean }>();
    for (const st of data.students) {
      const r = rankOf(data.students, st.student_id);
      ranks.set(st.student_id, { rank: r.rank, available: r.available });
    }
    const probe = rankOf(data.students, data.students[0]?.student_id ?? '');
    const st1 = await getSettings(db);
    ok(res, {
      school: { name: st1.school_name ?? '', address: st1.school_address ?? '', phone: st1.school_phone ?? '' },
      term: data.term,
      class: info,
      rankAvailable: probe.size > 0,
      classSize: probe.size,
      incompleteCount: probe.incomplete,
      printedAt: new Date().toISOString(),
      students: data.students.map((st) => {
        const r = ranks.get(st.student_id);
        return { ...st, rank: r?.available ? r.rank : null, rankAvailable: !!r?.available };
      })
    });
  }));

  r.get('/results/:studentId', wrap(async (req, res) => {
    const s = await db.query(
      `select s.id, e.class_id from students s
         join enrollments e on e.student_id = s.id and e.status='active'
        where s.id = $1 limit 1`, [req.params.studentId]);
    if (!s.rows[0]) throw notFound('الطالب غير موجود');
    const termId = req.query.termId ? String(req.query.termId) : null;
    const data = await termResults(db, s.rows[0].class_id, termId);
    const row = data.students.find((x) => x.student_id === req.params.studentId);
    if (!row) throw notFound('لا توجد نتيجة لهذا الطالب في الترم الحالي');
    const info = await classInfo(db, s.rows[0].class_id);
    const rank = rankOf(data.students, row.student_id);
    const st0 = await getSettings(db);
    ok(res, {
      school: { name: st0.school_name ?? '', address: st0.school_address ?? '', phone: st0.school_phone ?? '' },
      term: data.term,
      student: row,
      class: info,
      rank: rank.rank,
      rankAvailable: rank.available,
      classSize: rank.size,
      incompleteCount: rank.incomplete,
      printedAt: new Date().toISOString()
    });
  }));

  // ---------------- الامتحانات وإسناد المدرس ----------------
  // كشف مناداة الامتحان: أرقام جلوس متسلسلة بالاسم (ترتيب عربي متطبع) + كود الطالب.
  // بيُطبع ويُعلّق على باب اللجنة، فمفيش أرقام مخزّنة — تتولد من قايمة الفصل الحالية.
  r.get('/exams/:examId/seating', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const ex = await db.query(
      `select e.id, e.title, e.exam_date, null::text as starts_at, null::int as duration_minutes,
              e.max_score::float8 as max_score,
              s.name as subject_name, c.id as class_id, c.name as class_name, c.grade_level
         from exams e join subjects s on s.id = e.subject_id join classes c on c.id = e.class_id
        where e.id = $1`, [req.params.examId]);
    const exam = ex.rows[0];
    if (!exam) throw notFound('الامتحان غير موجود');
    const rows = await db.query(
      `select row_number() over (order by ar_normalize(p.full_name), s.student_code) as seat_no,
              p.full_name, s.student_code, s.id as student_id,
              g.score::float8 as score, g.status
         from enrollments e
         join students s on s.id = e.student_id
         join profiles p on p.id = s.profile_id
         left join grades g on g.exam_id = $2 and g.student_id = s.id
        where e.class_id = $1 and e.status = 'active'
        order by seat_no`, [exam.class_id, exam.id]);
    const settings = await getSettings(db);
    ok(res, { exam, schoolName: settings.school_name, rows: rows.rows });
  }));

  r.get('/exams', wrap(async (_req, res) => {
    const rows = await db.query(
      `select e.id, e.title, e.max_score::float8 as max_score, e.weight::float8 as weight, e.exam_date, e.status,
              e.created_at, s.name as subject_name, c.name as class_name,
              tp.full_name as teacher_name, t.id as teacher_id,
              count(g.id)::int as graded
         from exams e
         join subjects s on s.id = e.subject_id
         join classes c on c.id = e.class_id
         left join teachers t on t.id = e.teacher_id
         left join profiles tp on tp.id = t.profile_id
         left join grades g on g.exam_id = e.id
        group by e.id, s.name, c.name, tp.full_name, t.id
        order by e.created_at desc limit 100`
    );
    ok(res, { exams: rows.rows });
  }));

  r.post('/exams', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      title: z.string().trim().min(2).max(120),
      classId: z.string().uuid(),
      subjectId: z.string().uuid(),
      teacherId: z.string().uuid().optional().nullable(),
      maxScore: z.coerce.number().positive().max(1000),
      weight: z.coerce.number().positive().max(100).optional(),
      examDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      termId: z.string().uuid().optional().nullable(),
      componentId: z.string().uuid().optional().nullable()
    }).safeParse(req.body);
    if (!body.success) throw badRequest(body.error.issues[0]?.message ?? 'بيانات الامتحان غير مكتملة');
    const d = body.data;
    const term = d.termId
      ? await db.query(`select id from terms where id=$1`, [d.termId])
      : await db.query(`select id from terms where is_current limit 1`);
    if (!term.rows[0]) throw badRequest('لا يوجد ترم دراسي حالي. أضف ترمًا أولًا.');
    const exists = await db.query(`select 1 from classes c, subjects s where c.id=$1 and s.id=$2`, [d.classId, d.subjectId]);
    if (!exists.rows.length) throw badRequest('الفصل أو المادة غير موجودة');

    const created = await db.tx(async (tx) => {
      let assignmentCreated = false;
      if (d.teacherId) {
        const ta = await tx.query(
          `select 1 from teacher_assignments where teacher_id=$1 and class_id=$2 and subject_id=$3`,
          [d.teacherId, d.classId, d.subjectId]
        );
        if (!ta.rows.length) {
          // الإسناد شرط لظهور الامتحان للمدرس وإدخال درجاته
          const year = await tx.query(`select academic_year_id from classes where id=$1`, [d.classId]);
          await tx.query(
            `insert into teacher_assignments (teacher_id, subject_id, class_id, academic_year_id) values ($1,$2,$3,$4)
             on conflict do nothing`,
            [d.teacherId, d.subjectId, d.classId, year.rows[0]?.academic_year_id ?? null]
          );
          assignmentCreated = true;
        }
      }
      // بلا اختيار: الامتحان ينتمي لمكوّن «امتحان الترم» لو المادة لها مكوّنات
      let componentId = d.componentId ?? null;
      if (!componentId) {
        const def = await tx.query(
          `select id from subject_components
            where subject_id=$1 and term_id=$2 and name ilike '%امتحان%'
            order by sort_order limit 1`,
          [d.subjectId, term.rows[0].id]
        );
        componentId = def.rows[0]?.id ?? null;
      }
      const exam = await tx.query(
        `insert into exams (title, subject_id, class_id, term_id, teacher_id, max_score, weight, exam_date, created_by, component_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
        [d.title, d.subjectId, d.classId, term.rows[0].id, d.teacherId || null, d.maxScore, d.weight ?? 1, d.examDate || null, user.id, componentId]
      );
      return { examId: exam.rows[0].id, assignmentCreated, componentId };
    });
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'exam.created', entityType: 'exam',
      entityId: created.examId, ip: clientIp(req), details: { title: d.title, classId: d.classId, subjectId: d.subjectId }
    });
    ok(res, created, 201);
  }));

  r.get('/assignments', wrap(async (_req, res) => {
    const rows = await db.query(
      `select ta.id, ta.teacher_id, ta.class_id, ta.subject_id,
              p.full_name as teacher_name, c.name as class_name, s.name as subject_name
         from teacher_assignments ta
         join teachers t on t.id = ta.teacher_id
         join profiles p on p.id = t.profile_id
         join classes c on c.id = ta.class_id
         join subjects s on s.id = ta.subject_id
        order by p.full_name, c.name, s.name`
    );
    ok(res, { assignments: rows.rows });
  }));

  r.post('/assignments', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({
      teacherId: z.string().uuid(),
      classId: z.string().uuid(),
      subjectId: z.string().uuid()
    }).safeParse(req.body);
    if (!body.success) throw badRequest('المدرس والفصل والمادة مطلوبون');
    const year = await db.query(`select academic_year_id from classes where id=$1`, [body.data.classId]);
    if (!year.rows[0]) throw badRequest('الفصل غير موجود');
    const dup = await db.query(
      `select 1 from teacher_assignments where teacher_id=$1 and class_id=$2 and subject_id=$3`,
      [body.data.teacherId, body.data.classId, body.data.subjectId]
    );
    if (dup.rows.length) throw badRequest('هذا الإسناد موجود بالفعل', 'duplicate_assignment');
    const created = await db.query(
      `insert into teacher_assignments (teacher_id, subject_id, class_id, academic_year_id) values ($1,$2,$3,$4) returning id`,
      [body.data.teacherId, body.data.subjectId, body.data.classId, year.rows[0].academic_year_id]
    );
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'assignment.created', entityType: 'teacher',
      entityId: body.data.teacherId, ip: clientIp(req), details: body.data
    });
    ok(res, created.rows[0], 201);
  }));

  r.delete('/assignments/:id', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const del = await db.query(`delete from teacher_assignments where id=$1 returning teacher_id, class_id, subject_id`, [req.params.id]);
    if (!del.rows[0]) throw notFound('الإسناد غير موجود');
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'assignment.deleted', entityType: 'teacher',
      entityId: del.rows[0].teacher_id, ip: clientIp(req), details: del.rows[0]
    });
    ok(res, { deleted: true });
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

  // ---------- طلبات تصحيح الدرجات المنشورة ----------
  r.get('/grade-change-requests', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const status = String(req.query.status ?? 'pending');
    const rows = await db.query(
      `select r.id, r.status, r.reason, r.proposed_score::float8 as proposed_score, r.created_at,
              r.decision_note, r.decided_at,
              g.id as grade_id, g.score::float8 as current_score,
              e.title as exam_title, e.max_score::float8 as max_score,
              c.name as class_name, s.name as subject_name,
              p.full_name as student_name, st.student_code,
              rp.full_name as requested_by_name
         from grade_change_requests r
         join grades g on g.id = r.grade_id
         join exams e on e.id = g.exam_id
         join subjects s on s.id = e.subject_id
         join classes c on c.id = e.class_id
         join students st on st.id = g.student_id
         join profiles p on p.id = st.profile_id
         join profiles rp on rp.id = r.requested_by
        where ($1 = 'all' or r.status = $1)
        order by r.created_at desc limit 100`, [status]);
    const counts = await db.query(
      `select count(*) filter (where status='pending')::int as pending,
              count(*) filter (where status='approved')::int as approved,
              count(*) filter (where status='rejected')::int as rejected
         from grade_change_requests`);
    ok(res, { requests: rows.rows, counts: counts.rows[0] });
  }));

  // الاعتماد بيعمل التلاتة في معاملة واحدة: الدرجة تتغير + الطلب يتقفل + السجل يتكتب.
  r.post('/grade-change-requests/:id/approve', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({ note: z.string().trim().max(500).optional() }).safeParse(req.body ?? {});
    if (!body.success) throw badRequest('ملاحظة غير صالحة');
    const out = await db.tx(async (tx) => {
      // قفل صف الطلب لوحده (FOR UPDATE على join بيفشل/بيرجع فاضي مع RLS)
      const q1 = await tx.query(
        `select id, grade_id, proposed_score::float8 as proposed_score, status
           from grade_change_requests where id = $1 for update`, [req.params.id]);
      const reqRow0 = q1.rows[0];
      if (!reqRow0) throw notFound('الطلب غير موجود');
      const q2 = await tx.query(
        `select g.score::float8 as current_score, e.max_score::float8 as max_score
           from grades g join exams e on e.id = g.exam_id where g.id = $1`, [reqRow0.grade_id]);
      const row = { ...reqRow0, ...q2.rows[0] };
      if (!row.current_score && row.current_score !== 0) throw notFound('الدرجة غير موجودة');
      if (row.status !== 'pending') throw badRequest('الطلب تمت معالجته بالفعل', 'already_decided');
      if (row.proposed_score > row.max_score) throw badRequest('الدرجة المطلوبة أكبر من النهاية العظمى');
      // نسجّل كذلك مين لمس الدرجة وامتى (grades مافيهاش updated_at، فيها reviewed_by/reviewed_at)
      await tx.query(`update grades set score = $2, reviewed_by = $3, reviewed_at = now() where id = $1`,
        [row.grade_id, row.proposed_score, user.id]);
      await tx.query(
        `update grade_change_requests set status = 'approved', decided_by = $2, decided_at = now(), decision_note = $3
          where id = $1`, [row.id, user.id, body.data.note ?? null]);
      await logAudit(tx, {
        actorId: user.id, actorRole: 'admin', action: 'grade.change_approved', entityType: 'grade', entityId: row.grade_id,
        details: { requestId: row.id, from: row.current_score, to: row.proposed_score }, ip: clientIp(req)
      });
      return { from: row.current_score, to: row.proposed_score };
    });
    ok(res, out);
  }));

  r.post('/grade-change-requests/:id/reject', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({ note: z.string().trim().max(500).optional() }).safeParse(req.body ?? {});
    if (!body.success) throw badRequest('ملاحظة غير صالحة');
    const r2 = await db.query(
      `update grade_change_requests set status = 'rejected', decided_by = $2, decided_at = now(), decision_note = $3
        where id = $1 and status = 'pending' returning id`, [req.params.id, user.id, body.data.note ?? null]);
    if (!r2.rows[0]) throw badRequest('الطلب غير موجود أو تمت معالجته بالفعل', 'already_decided');
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'grade.change_rejected', entityType: 'grade_change_request',
      entityId: req.params.id, details: { note: body.data.note ?? null }, ip: clientIp(req)
    });
    ok(res, { status: 'rejected' });
  }));

  r.post('/grades/:gradeId/approve', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const upd = await db.query(
      `update grades set status = 'approved', reviewed_by = $2, reviewed_at = now(), review_note = null
        where id = $1 and status = 'submitted' returning id, student_id, exam_id`,
      [req.params.gradeId, user.id]
    );
    if (!upd.rows[0]) throw badRequest('لا يمكن اعتماد هذه الدرجة في حالتها الحالية');
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'grade.approved', entityType: 'grade', entityId: req.params.gradeId, ip: clientIp(req) });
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
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'grade.returned', entityType: 'grade', entityId: req.params.gradeId, details: { note: body.data.note }, ip: clientIp(req) });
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
      entityId: req.params.examId, ip: clientIp(req), details: { count: upd.rows.length, title: exam.rows[0].title }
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

  // ---------------- استعادة الدخول ----------------
  const maskIdentifier = (kind: string, value: string) => {
    if (kind === 'phone') return value.length <= 4 ? '••••' : '•'.repeat(value.length - 4) + value.slice(-4);
    const parts = value.split('-');
    return parts.length >= 2 ? `${parts[0]}-••••-${parts[parts.length - 1].slice(-2)}` : `••••${value.slice(-2)}`;
  };

  r.get('/recovery', wrap(async (_req, res) => {
    // سياسة الاحتفاظ: تُغلق الطلبات المنتهية وتُحذف القديمة مع الـIP وuser-agent
    await db.query('select purge_recovery()');
    const rows = await db.query(
      `select rr.id, rr.identifier_kind, rr.identifier_value, rr.status, rr.requested_at,
              rr.handled_at, rr.note, rr.user_agent, rr.ip, rr.attempt_count, rr.last_attempt_at, rr.expires_at,
              p.full_name as resolved_name, p.role as resolved_role, p.phone as resolved_phone,
              h.full_name as handled_by_name
         from recovery_requests rr
         left join profiles p on p.id = rr.profile_id
         left join profiles h on h.id = rr.handled_by
        where rr.requested_at >= now() - interval '30 days'
        order by case when rr.status = 'pending' then 0 else 1 end, rr.requested_at desc
        limit 100`
    );
    const requests = rows.rows.map((x: any) => ({
      ...x,
      identifier_full: undefined,
      identifier_value: maskIdentifier(x.identifier_kind, x.identifier_value)
    }));
    ok(res, { requests, pending: requests.filter((x: any) => x.status === 'pending').length });
  }));

  /** كشف الكود/الرقم الكامل — يُسجَّل في سجل العمليات باسم من كشفه */
  r.post('/recovery/:id/reveal', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const row = (await db.query(`select id, identifier_kind, identifier_value, profile_id from recovery_requests where id = $1`, [req.params.id])).rows[0];
    if (!row) throw notFound('الطلب غير موجود');
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'recovery.identifier_revealed',
      entityType: 'recovery', entityId: row.id, ip: clientIp(req),
      details: { kind: row.identifier_kind }
    });
    ok(res, { value: row.identifier_value, kind: row.identifier_kind });
  }));

  r.post('/recovery/:id/approve', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const row = (await db.query(`select * from recovery_requests where id = $1`, [req.params.id])).rows[0];
    if (!row) throw notFound('الطلب غير موجود');
    if (row.status !== 'pending') throw badRequest('تمت معالجة هذا الطلب بالفعل');
    if (!row.profile_id) throw badRequest('لا يوجد حساب مطابق لهذه البيانات. ابحث عن الطالب أو المستخدم وأعد الإصدار يدويًا.');

    const target = (await db.query(`select role, teacher_id, student_id, guardian_id, is_active from contact_for($1)`, [row.profile_id])).rows[0];
    if (!target || !target.is_active) throw badRequest('الحساب غير نشط. فعّله أولًا.');

    let credentials: any;
    if (target.role === 'student') {
      const code = await uniqueStudentCode(db);
      const pin = randomPin();
      await db.tx(async (tx) => {
        await tx.query(`update student_codes set is_active = false, revoked_at = now() where student_id = $1 and is_active`, [target.student_id]);
        await tx.query(`insert into student_codes (student_id, code, pin_hash, issued_by) values ($1,$2,$3,$4)`, [
          target.student_id, code, hashSecret(pin), user.id
        ]);
        await tx.query(`update students set student_code = $2 where id = $1`, [target.student_id, code]);
      });
      credentials = { kind: 'student', code, pin };
    } else {
      const password = randomBytes(9).toString('base64url');
      await db.query(`update profiles set password_hash = $2, must_change_password = true where id = $1`, [row.profile_id, hashSecret(password)]);
      credentials = { kind: 'staff', password };
    }

    // كل الجلسات القديمة تُلغى فورًا
    await db.query(`update sessions set revoked_at = now() where profile_id = $1 and revoked_at is null`, [row.profile_id]);
    await db.query(
      `update recovery_requests set status = 'completed', handled_by = $2, handled_at = now() where id = $1`,
      [row.id, user.id]
    );
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'recovery.approved', entityType: 'profile',
      entityId: row.profile_id, ip: clientIp(req),
      details: { requestId: row.id, kind: row.identifier_kind, role: target.role }
    });
    ok(res, { credentials, note: 'تظهر مرة واحدة فقط. سلّمها للمستخدم بعد التحقق من شخصه.' });
  }));

  r.post('/recovery/:id/reject', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({ note: z.string().trim().max(300).optional() }).safeParse(req.body);
    const upd = await db.query(
      `update recovery_requests set status = 'rejected', handled_by = $2, handled_at = now(), note = $3
        where id = $1 and status = 'pending' returning id`,
      [req.params.id, user.id, body.success ? (body.data.note ?? null) : null]
    );
    if (!upd.rows[0]) throw badRequest('لا يمكن رفض هذا الطلب في حالته الحالية');
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'recovery.rejected', entityType: 'recovery', entityId: req.params.id, ip: clientIp(req) });
    ok(res, { rejected: true });
  }));

  r.patch('/users/:id/phone', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const body = z.object({ phone: z.string().trim().max(30).nullable() }).safeParse(req.body);
    if (!body.success) throw badRequest('رقم غير صالح');
    const phone = body.data.phone ? body.data.phone.replace(/[^\d+]/g, '') : null;
    if (phone && phone.replace(/\D/g, '').length < 8) throw badRequest('رقم التليفون غير مكتمل');
    const upd = await db.query(`update profiles set phone = $2 where id = $1 returning id`, [req.params.id, phone]);
    if (!upd.rows[0]) throw notFound('المستخدم غير موجود');
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'user.phone_updated', entityType: 'profile', entityId: req.params.id, ip: clientIp(req) });
    ok(res, { phone });
  }));

  // ---------------- الإعدادات ----------------
  // اسم الفصل والعام الدراسي لورقة النتيجة
  async function classInfo(dbc: Db, classId: string) {
    const r = await dbc.query(
      `select c.id, c.name, c.grade_level, ay.name as academic_year
         from classes c left join academic_years ay on ay.id = c.academic_year_id
        where c.id = $1`, [classId]);
    return r.rows[0] ?? null;
  }

  // ---------------- النسخة الاحتياطية ----------------
  // الملف بيتولّد في الذاكرة وبيتسلّم للمدير في نفس الطلب: مش بيتخزن على
  // السيرفر ولا في أي مكان عام. فيه بيانات الطلاب كلها، والشاشة بتقول كده.
  r.get('/backup', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const settings = await getSettings(db);
    // ميتاداتا + جداول بس في الذاكرة؛ بايتات الملفات بتتكتب في الـzip ملف ملف.
    const file = await buildBackup(db, settings.school_name, { includeFiles: false });
    const rows = Object.values(file.counts).reduce((a, b) => a + b, 0);
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'backup.exported', entityType: 'backup',
      details: { tables: Object.keys(file.tables).length, rows, files: file.counts.educational_files ?? 0 },
      ip: clientIp(req)
    });
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="qumbush-backup-${stamp}.zip"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    // zip متدفّق: مفيش مصفوفة ملفات ولا JSON.stringify للبايتات
    const zip = new ZipArchive();
    zip.on('error', () => { try { res.destroy(); } catch { /* الاتصال اتقفل */ } });
    zip.pipe(res);
    zip.append(Buffer.from(JSON.stringify(file), 'utf8'), { name: 'backup.json' });
    const listed = new Set<string>();
    for (const row of file.tables.educational_files ?? []) {
      const rel = String((row as any).storage_path ?? '');
      const id = String((row as any).id ?? '');
      if (!rel || !id || listed.has(rel)) continue;
      listed.add(rel);
      const blob = await db.query<{ data: Buffer | null }>(`select file_blob($1) as data`, [id]);
      const bytes = blob.rows[0]?.data;
      let buf: Buffer | null = bytes ? Buffer.from(bytes) : null;
      if (!buf) {
        const root = path.resolve(config.storageDir);
        const abs = path.resolve(root, rel);
        if (abs.startsWith(root) && fs.existsSync(abs)) buf = fs.readFileSync(abs);
      }
      if (buf) zip.append(buf, { name: `files/${rel}` });
    }
    await zip.finalize();
  }));

  // ---------------- ابدأ من الصفر ----------------
  // يمسح البيانات التجريبية ويسيب حساب المدير بس. قبل المسح بياخد نسخة كاملة
  // **في الداتابيز** (مش على القرص: على Render القرص مؤقت، فأول نشر بيمسحها
  // والمدير يكون ضيّع بياناته وماسك لينك ميّت).
  const RESET_CONFIRM_WORD = 'من الصفر';
  const resetBackupMaxBytes = () => Number(process.env.RESET_BACKUP_MAX_BYTES ?? 64 * 1024 * 1024);

  /**
   * ذروة الذاكرة الحقيقية (VmHWM) — الرقم اللي بيهم: أعلى استهلاك وصل له
   * العملية، مش اللحظة الحالية. `setInterval` ما بينفّذش طول الشغل المتزامن.
   */
  const peakRssMb = (): number | null => {
    try {
      const m = /VmHWM:\s+(\d+) kB/.exec(fs.readFileSync('/proc/self/status', 'utf8'));
      return m ? Math.round(Number(m[1]) / 1024) : null;
    } catch { return null; }
  };

  /**
   * يبني نسخة كاملة في الرام. السقف بيتحسب **قبل** أي بناء (حجم JSON + مجموع
   * أحجام الملفات من الميتاداتا)، فمسار «كبيرة أوي» بيرجع فورًا من غير ما
   * يبني zip ولا يلمس القرص. الأول كان بيعدّ الـzip وهو بيتولّد، و`abort()`
   * كان بيعلّق الطلب لأن `finalize()` ما بيخلصش بعد الإلغاء.
   */
  const buildResetBackup = async (): Promise<{ buf: Buffer | null; bytes: number; tooLarge: boolean }> => {
    const cap = resetBackupMaxBytes();
    const settings = await getSettings(db);
    const file = await buildBackup(db, settings.school_name, { includeFiles: false });
    const json = Buffer.from(JSON.stringify(file), 'utf8');
    const ids = (file.tables.educational_files ?? []).map((r: any) => String(r.id)).filter(Boolean);
    const blobTotal = ids.length
      ? Number((await db.query<{ n: string }>(
          `select coalesce(sum(byte_size), 0)::bigint as n from file_blobs where file_id = any($1::uuid[])`, [ids])).rows[0].n)
      : 0;
    const estimated = json.length + blobTotal;
    if (estimated > cap) return { buf: null, bytes: estimated, tooLarge: true };

    const chunks: Buffer[] = [];
    const zip = new ZipArchive();
    const finished = new Promise<void>((resolve, reject) => {
      zip.on('end', () => resolve());
      zip.on('error', reject);
    });
    zip.on('data', (c: Buffer) => chunks.push(c));
    zip.append(json, { name: 'backup.json' });
    const listed = new Set<string>();
    for (const row of file.tables.educational_files ?? []) {
      const rel = String((row as any).storage_path ?? '');
      const id = String((row as any).id ?? '');
      if (!rel || !id || listed.has(rel)) continue;
      listed.add(rel);
      const blob = await db.query<{ data: Buffer | null }>(`select file_blob($1) as data`, [id]);
      const bytes = blob.rows[0]?.data;
      if (bytes) zip.append(Buffer.from(bytes), { name: `files/${rel}` });
    }
    await zip.finalize();
    await finished;
    const buf = Buffer.concat(chunks);
    return { buf, bytes: buf.length, tooLarge: false };
  };

  r.get('/reset/preview', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const rows = await db.query<{ tbl: string; n: string }>(`select tbl, n from reset_preview()`);
    const counts: Record<string, number> = {};
    for (const row of rows.rows) counts[row.tbl] = Number(row.n);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    // دليل «تجريبي» من الداتابيز نفسها (شغال على Postgres كمان، مش ملف على القرص)
    const evidence = (await db.query<{ e: any }>(`select demo_data_evidence() as e`)).rows[0].e;
    const backups = (await db.query(`select id, created_at, byte_size from pre_reset_list()`)).rows;
    res.json({
      ok: true,
      data: {
        counts, total, confirmWord: RESET_CONFIRM_WORD,
        demoDataDetected: Boolean(evidence?.detected), demoEvidence: evidence,
        backupMaxBytes: resetBackupMaxBytes(),
        backups
      }
    });
  }));

  r.post('/reset', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const confirm = String(req.body?.confirm ?? '').trim();
    if (confirm !== RESET_CONFIRM_WORD) throw badRequest(`اكتب كلمة «${RESET_CONFIRM_WORD}» للتأكيد`);

    // ١) النسخة. لو عدّت السقف: **ما بنمسحش**، وبنقول للمدير ينزّل نسخة الأول.
    const rssBefore = peakRssMb();
    const built = await buildResetBackup();
    if (built.tooLarge || !built.buf) {
      await logAudit(db, {
        actorId: user.id, actorRole: 'admin', action: 'school.reset_blocked', entityType: 'school',
        details: { reason: 'backup_too_large', bytes: built.bytes, cap: resetBackupMaxBytes() }, ip: clientIp(req)
      });
      return res.json({
        ok: true,
        data: {
          wiped: false, reason: 'backup_too_large', bytes: built.bytes, maxBytes: resetBackupMaxBytes(),
          message: 'النسخة الاحتياطية أكبر من الحد، فما اتمسحش حاجة. نزّل نسخة كاملة من «تنزيل نسخة احتياطية» الأول، وبعدين ارجع امسح.'
        }
      });
    }
    const sha = createHash('sha256').update(built.buf).digest('hex');
    const backupId = String((await db.query<{ id: string }>(`select pre_reset_store($1, $2) as id`, [built.buf, sha])).rows[0].id);

    // ٢) المسح
    const counts = (await db.query<{ c: Record<string, number> }>(`select reset_school_data() as c`)).rows[0].c;
    const rssAfter = peakRssMb();
    console.log(`[reset] النسخة ${Math.round(built.buf.length / 1024)} كيلوبايت · ذروة الرام ${rssBefore}→${rssAfter} ميجا (+${(rssAfter ?? 0) - (rssBefore ?? 0)})`);
    await logAudit(db, {
      actorId: user.id, actorRole: 'admin', action: 'school.reset', entityType: 'school',
      details: { backupId, backupBytes: built.buf.length, backupSha256: sha, deleted: counts }, ip: clientIp(req)
    });
    res.json({
      ok: true,
      data: {
        wiped: true,
        deleted: counts,
        backup: {
          id: backupId, bytes: built.buf.length, sha256: sha,
          downloadUrl: `/api/admin/reset/backups/${backupId}`
        },
        peakRssMb: { before: rssBefore, after: rssAfter }
      }
    });
  }));

  // تنزيل نسخة ما قبل المسح من الداتابيز (المدير بس)
  r.get('/reset/backups/:id', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const id = String(req.params.id ?? '');
    if (!isUuid(id)) throw badRequest('معرّف غير صالح');
    const row = await db.query<{ data: Buffer | null }>(`select pre_reset_fetch($1) as data`, [id]);
    const bytes = row.rows[0]?.data;
    if (!bytes) throw notFound('النسخة دي مش موجودة');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="pre-reset-${id.slice(0, 8)}.zip"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(Buffer.from(bytes));
  }));

  // فحص الملف قبل الاسترجاع: المدير يشوف إيه اللي جوّاه ويأكد، والداتابيز ما اتلمستش
  r.post('/backup/inspect', (req, res, next) => {
    uploadZip.single('backup')(req, res, (err: any) => next(err ? badRequest('تعذّر قراءة الملف المرفوع') : undefined));
  }, wrap(async (req, res) => {
    requireRole(req, 'admin');
    const tmp = (req as any).file?.path as string | undefined;
    const settings = await getSettings(db);
    const budget = Math.max(1, Number(settings.file_budget_mb ?? 300)) * 1024 * 1024;
    let dir: string | null = null;
    try {
      if (!tmp) throw badRequest('ارفع ملف النسخة الاحتياطية (.zip)');
      const parsed = await readBackupZip(tmp, budget);
      dir = parsed.dir;
      const summary = validateBackupPayload(parsed.meta);
      ok(res, { ...summary, files: parsed.files.length });
    } finally {
      if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* اتنضف */ } }
      if (tmp) { try { fs.unlinkSync(tmp); } catch { /* اتمسح */ } }
    }
  }));

  // الاسترجاع مدمّر: بيمسح بيانات المدرسة الحالية ويستبدلها ببيانات الملف.
  // رفع zip (multipart) + فحص محتوى قبل أي مسح + تنظيف المؤقتات في كل الحالات.
  r.post('/backup/restore', (req, res, next) => {
    uploadZip.single('backup')(req, res, (err: any) => {
      if (err) {
        const tooBig = err?.code === 'LIMIT_FILE_SIZE';
        return next(badRequest(tooBig ? 'ملف النسخة أكبر من الحد المسموح' : 'تعذّر قراءة الملف المرفوع'));
      }
      next();
    });
  }, wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const tmp = (req as any).file?.path as string | undefined;
    const settings = await getSettings(db);
    const budget = Math.max(1, Number(settings.file_budget_mb ?? 300)) * 1024 * 1024;
    // ذروة الرام: من الكيرنل مش من setInterval. المؤقّتات مش بتتنفّذ أثناء الشغل
    // المتزامن (قراءة/كتابة PGlite بتوقف الـevent loop)، فأول عيّنة بتيجي بعد ما
    // الشغل خلص. VmHWM في /proc/self/status هي أعلى RSS وصلت له العملية —
    // وبنصفّرها بـclear_refs قبل العملية عشان الرقم يخص الاسترجاع ده لوحده.
    const readMem = (key: 'VmHWM' | 'VmRSS'): number => {
      try {
        const m = new RegExp(`${key}:\\s+(\\d+)`).exec(fs.readFileSync('/proc/self/status', 'utf8'));
        return m ? Math.round(Number(m[1]) / 1024) : 0;
      } catch { return 0; }
    };
    const resetPeak = () => { try { fs.writeFileSync('/proc/self/clear_refs', '5'); } catch { /* مش مسموح */ } };
    const rssBase = readMem('VmRSS');
    resetPeak();
    let dir: string | null = null;
    try {
      if (String(req.body?.confirm ?? '') !== RESTORE_CONFIRM_WORD) {
        throw badRequest(`للاسترجاع اكتب كلمة «${RESTORE_CONFIRM_WORD}» في خانة التأكيد`);
      }
      if (!tmp) throw badRequest('ارفع ملف النسخة الاحتياطية (.zip)');

      const parsed = await readBackupZip(tmp, budget);
      dir = parsed.dir;
      // الفحص قبل أي لمس للداتابيز: نسخة فاضية أو ناقصة = رفض، مش مسح
      const summary = validateBackupPayload(parsed.meta);
      const result = await restoreBackup(db, { ...parsed.meta, files: parsed.files });
      await logAudit(db, {
        actorId: user.id, actorRole: 'admin', action: 'backup.restored', entityType: 'backup',
        details: {
          rows: result.totalRows, files: result.files,
          from: summary.exportedAt, fromSchool: summary.schoolName
        },
        ip: clientIp(req)
      });
      const peak = readMem('VmHWM') || readMem('VmRSS');
      const memPeakMb = Math.max(0, peak - rssBase);
      console.log(`  استرجاع: ${result.files} ملف · ذروة الرام +${memPeakMb} ميجا (أساس ${rssBase} ميجا، قمة ${peak})`);
      // رسالة صريحة للمدير عن حالة بيانات الدخول — الحسابات اللي رجعت من غير
      // كلمة سر مش هيدخلوا، ولازم يتقال ده في نفس الرد.
      const credentialsNote = result.credentials === 'restored'
        ? 'كلمات سر المدرسين والطلاب وأولياء الأمور رجعت مع النسخة، والدخول شغال عادي.'
        : 'الحسابات رجعت من غير كلمات سر، لأن مفتاح النسخة مش موجود. وزّع أكواد جديدة للمدرسين والطلاب.';
      ok(res, {
        ...result,
        memory: { baseMb: rssBase, peakMb: peak, deltaMb: memPeakMb },
        credentialsNote,
        restoredFrom: { schoolName: summary.schoolName, exportedAt: summary.exportedAt, students: summary.students, classes: summary.classes }
      });
    } finally {
      if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* اتنضف */ } }
      if (tmp) { try { fs.unlinkSync(tmp); } catch { /* اتمسح */ } }
    }
  }));

  r.get('/settings', wrap(async (_req, res) => {
    const settings = await getSettings(db);
    ok(res, { settings, defaults: DEFAULT_SETTINGS });
  }));

  r.patch('/settings', wrap(async (req, res) => {
    const user = requireRole(req, 'admin');
    const schema = z.object({
      school_name: z.string().trim().min(3).max(120).optional(),
      school_address: z.string().trim().max(200).optional(),
      school_phone: z.string().trim().max(40).optional(),
      absence_threshold: z.coerce.number().int().min(1).max(60).optional(),
      pass_mark: z.coerce.number().min(0).max(100).optional(),
      max_upload_mb: z.coerce.number().min(1).max(50).optional(),
      file_budget_mb: z.coerce.number().int().min(1).max(100000).optional(),
      // ملاحظة: message_policy وretention_days كانوا معروضين في الشاشة ومش مقروءين
      // من أي كود، فاتشالوا بدل ما يوعدوا المدير بحاجة مش موجودة.
    }).safeParse(req.body);
    if (!schema.success) throw badRequest('قيمة إعداد غير صحيحة');
    const entries = Object.entries(schema.data).filter(([, v]) => v !== undefined);
    if (!entries.length) throw badRequest('لا يوجد تغيير');
    for (const [key, value] of entries) await setSetting(db, key, value, user.id);
    await logAudit(db, { actorId: user.id, actorRole: 'admin', action: 'settings.updated', entityType: 'settings', details: Object.fromEntries(entries), ip: clientIp(req) });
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
