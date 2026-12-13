/**
 * نسخة احتياطية كاملة لبيانات المدرسة، وملف واحد قابل للاسترجاع.
 *
 * الملف فيه **كل** الجداول + ملفات المدرسة المرفوعة (بايتاتها)، ومفيش فيه
 * أي شيء عن الجلسات أو أسرار الدخول.
 *
 * أمان: الملف بيتولّد في الذاكرة ويتسلم للمدير في نفس الطلب — مش بيتكتب على
 * قرص السيرفر ولا في أي مكان عام، وبيتسجل في سجل العمليات إنه اتنزّل (بدون
 * محتواه). الاسترجاع عملية مدمّرة: بتمسح بيانات المدرسة الحالية وتستبدلها،
 * فمحتاجة المدير + كلمة تأكيد، وبتنفّذ في معاملة واحدة (إما كلها أو ولا حاجة).
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { backupKeyConfigured, openSecrets, sealSecrets } from './backup-secrets.js';
import { dbContext, type Db } from './db.js';
import { badRequest } from './http.js';

export const BACKUP_FORMAT = 'qumbush-backup';
export const BACKUP_VERSION = 1;
export const RESTORE_CONFIRM_WORD = 'استرجاع';

/** جداول لا تُنقل: الترحيلات تُدار بالكود، والجلسات رموز مؤقتة لا بيانات مدرسة. */
// نسخ «ما قبل المسح» مش جزء من بيانات المدرسة: لو دخلت النسخة، الاسترجاع
// بيفرّغها ويمسح نسخ الأمان اللي المدير معتمد عليها.
const SKIP_TABLES = new Set(['schema_migrations', 'sessions', 'pre_reset_backups']);

/** أعمدة بيانات دخول: لا تُصدَّر ولا تُسترجَع من الملف. */
const SECRET_COLUMNS: Record<string, string[]> = {
  profiles: ['password_hash'],
  student_codes: ['pin_hash']
};
/** علامة «مفيش بيانات دخول» — هاش غير صالح، فالدخول مستحيل بها. */
const NO_CREDENTIAL = '!';

export interface BackupFileData {
  storagePath: string;
  base64: string;
}

export interface BackupFile {
  format: string;
  formatVersion: number;
  exportedAt: string;
  schoolName: string;
  migrations: string[];
  tables: Record<string, Record<string, unknown>[]>;
  files: BackupFileData[];
  counts: Record<string, number>;
  /** هاشات الحسابات مشفّرة (اختياري: بيظهر لو BACKUP_KEY متظبط وقت التصدير). */
  secretsEnc?: any;
}

async function tableNames(db: Db): Promise<string[]> {
  const r = await db.query<{ name: string }>(
    `select c.relname as name
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
      order by c.relname`
  );
  return r.rows.map((x) => x.name).filter((n) => !SKIP_TABLES.has(n));
}

/** ترتيب الآباء قبل الأبناء حسب المفاتيح الأجنبية (حتى يعمل الإدخال لو ما قدرناش نوقف الفحص). */
async function insertOrder(db: Db, tables: string[]): Promise<string[]> {
  const fk = await db.query<{ child: string; parent: string }>(
    `select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent
       from pg_constraint c
       join pg_class t on t.oid = c.conrelid
       join pg_namespace n on n.oid = t.relnamespace
      where c.contype = 'f' and n.nspname = 'public' and c.conrelid <> c.confrelid`
  );
  const deps = new Map<string, Set<string>>();
  for (const t of tables) deps.set(t, new Set());
  for (const e of fk.rows) {
    if (deps.has(e.child) && deps.has(e.parent)) deps.get(e.child)!.add(e.parent);
  }
  const out: string[] = [];
  const placed = new Set<string>();
  let guard = 0;
  while (out.length < tables.length && guard++ < tables.length + 2) {
    for (const t of tables) {
      if (placed.has(t)) continue;
      const ready = [...(deps.get(t) ?? [])].every((p) => placed.has(p) || p === t);
      if (ready) { out.push(t); placed.add(t); }
    }
  }
  for (const t of tables) if (!placed.has(t)) out.push(t);
  return out;
}

export async function buildBackup(db: Db, schoolName: string, opts: { includeFiles?: boolean } = {}): Promise<BackupFile> {
  const includeFiles = opts.includeFiles !== false;
  return dbContext.run({ profileId: null, asOwner: true }, async () => {
    const tables = await tableNames(db);
    const data: Record<string, Record<string, unknown>[]> = {};
    const counts: Record<string, number> = {};
    for (const t of tables) {
      // بايتات الملفات مابتدخلش الجداول: JSON.stringify للـbytea بينفخها ~٤ أضعاف
      // وتخلي النسخة تتعدى حد الطلب. بتتحول base64 في مصفوفة files تحت.
      if (t === 'file_blobs') { data[t] = []; counts[t] = 0; continue; }
      const r = await db.query(`select * from "${t}"`);
      data[t] = r.rows as Record<string, unknown>[];
      // النسخة بيانات مدرسة، مش خزنة مفاتيح: الهاشات مش بتخرج في الملف أبدًا.
      // (الاسترجاع بيسيب بيانات الدخول الحالية زي ما هي — شوف restoreBackup.)
      for (const row of data[t]) {
        for (const col of SECRET_COLUMNS[t] ?? []) {
          if (!(col in row)) continue;
          // قيد profiles_staff_login_ck: حساب الطالب لازم password_hash = null،
          // والكادر لازم قيمة غير فاضية. فبنحط null للطالب و«!» للكادر.
          row[col] = t === 'profiles' && row.role === 'student' ? null : NO_CREDENTIAL;
        }
      }
      counts[t] = r.rows.length;
    }
    const mig = await db.query<{ version: string }>('select version from schema_migrations order by version');

    // بايتات الملفات المرفوعة: بدونها النسخة ناقصة.
    // includeFiles=false بيُستخدم في تنزيل الـzip: البايتات بتتكتب هناك ملف ملف،
    // فمفيش مصفوفة في الرام ولا JSON.stringify لحجم الملفات كله.
    const files: BackupFileData[] = [];
    // هاشات الحسابات: مشفّرة بمفتاح BACKUP_KEY، وبتتحسب **قبل** أي return
    // (المسار اللي بيستخدمه تنزيل النسخة والمسح بيرجع بدري، وكان بينساها).
    let secretsEnc: any;
    if (backupKeyConfigured()) {
      const profs = await db.query<{ id: string; password_hash: string }>(`select id, password_hash from profiles`);
      const codes = await db.query<{ id: string; pin_hash: string }>(`select id, pin_hash from student_codes`);
      secretsEnc = sealSecrets({ profiles: profs.rows, codes: codes.rows });
    }
    if (!includeFiles) {
      return {
        format: BACKUP_FORMAT, formatVersion: BACKUP_VERSION, exportedAt: new Date().toISOString(),
        schoolName, migrations: mig.rows.map((r) => r.version), tables: data, files: [], counts,
        ...(secretsEnc ? { secretsEnc } : {})
      };
    }
    const listed = new Set<string>();
    for (const row of data.educational_files ?? []) {
      const rel = String((row as any).storage_path ?? '');
      if (!rel || listed.has(rel)) continue;
      listed.add(rel);
      const blob = await db.query<{ data: Buffer | null }>(`select file_blob($1) as data`, [(row as any).id]);
      const fromDb = blob.rows[0]?.data;
      if (fromDb && fromDb.length) {
        files.push({ storagePath: rel, base64: Buffer.from(fromDb).toString('base64') });
        continue;
      }
      const abs = path.resolve(config.storageDir, rel);
      if (!abs.startsWith(path.resolve(config.storageDir)) || !fs.existsSync(abs)) continue;
      files.push({ storagePath: rel, base64: fs.readFileSync(abs).toString('base64') });
    }

    return {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      schoolName,
      migrations: mig.rows.map((r) => r.version),
      tables: data,
      files,
      counts,
      ...(secretsEnc ? { secretsEnc } : {})
    };
  });
}

export interface RestoreResult {
  /** 'restored' = الهاشات رجعت من النسخة المشفّرة، 'missing_key' = النسخة فيها هاشات بس المفتاح مش موجود، 'none' = النسخة قديمة/بلا هاشات. */
  credentials?: 'restored' | 'missing_key' | 'none';
  tables: Record<string, number>;
  files: number;
  totalRows: number;
}

export async function restoreBackup(db: Db, payload: any): Promise<RestoreResult> {
  if (!payload || typeof payload !== 'object') throw badRequest('ملف النسخة الاحتياطية غير صالح');
  if (payload.format !== BACKUP_FORMAT) throw badRequest('الملف ليس نسخة احتياطية من هذا النظام');
  if (Number(payload.formatVersion) !== BACKUP_VERSION) throw badRequest('إصدار النسخة الاحتياطية غير مدعوم');
  if (!payload.tables || typeof payload.tables !== 'object') throw badRequest('الملف لا يحتوي بيانات جداول');

  return dbContext.run({ profileId: null, asOwner: true }, () =>
    db.tx(async (tx) => {
      const target = await tableNames(tx);
      const targetSet = new Set(target);

      const unknown = Object.keys(payload.tables).filter((t) => !targetSet.has(t));
      if (unknown.length) {
        throw badRequest(`النسخة فيها جداول غير موجودة في هذا الإصدار: ${unknown.join(', ')}`);
      }

      const applied = new Set((await tx.query<{ version: string }>('select version from schema_migrations')).rows.map((r) => r.version));
      const missingMigrations = (payload.migrations ?? []).filter((v: string) => !applied.has(v));
      if (missingMigrations.length) {
        throw badRequest(`النسخة من إصدار أحدث من هذا الخادم (ترحيلات ناقصة: ${missingMigrations.join(', ')})`);
      }

      // إيقاف فحص المفاتيح الأجنبية داخل المعاملة لو الدور يسمح (مالك القاعدة).
      // لو ما سمحش، الإدخال بيمشي بترتيب الآباء قبل الأبناء وهو كافي.
      // `set local session_replication_role = replica` محتاج superuser. على Neon
      // (neondb_owner) مش superuser، والجملة كانت بتفشل **وتجهّض المعاملة كلها**
      // (25P02)، فالاسترجاع كله كان بيرجّع ٥٠٠. فبنسأل الأول، ولو مسموح بنستخدم
      // savepoint عشان أي فشل مايقتلش المعاملة.
      let replica = false;
      const forceNoReplica = process.env.RESTORE_FORCE_NO_REPLICA === '1';
      if (!forceNoReplica) {
        const su = await tx.query<{ rolsuper: boolean }>(`select rolsuper from pg_roles where rolname = current_user`);
        if (su.rows[0]?.rolsuper) {
          await tx.exec('savepoint sp_replica');
          try {
            await tx.exec(`set local session_replication_role = replica`);
            await tx.exec('release savepoint sp_replica');
            replica = true;
          } catch {
            await tx.exec('rollback to savepoint sp_replica');
            replica = false;
          }
        }
      }

      // بيانات الدخول الحالية: تُقرأ قبل المسح وتُعاد بعد الإدخال.
      // الملف ما فيهوش هاشات، فبدون كده الاسترجاع كان هيقفل كل حسابات المدرسة
      // (والمدير نفسه) بره النظام.
      const keepProfiles = new Map(
        (await tx.query<{ id: string; password_hash: string }>('select id, password_hash from profiles')).rows
          .map((r) => [r.id, r.password_hash])
      );
      const keepCodes = new Map(
        (await tx.query<{ id: string; pin_hash: string }>('select id, pin_hash from student_codes')).rows
          .map((r) => [r.id, r.pin_hash])
      );

      const order = replica ? target : await insertOrder(tx, target);
      await tx.exec(`truncate table ${target.map((t) => `"${t}"`).join(', ')} restart identity cascade`);

      const result: Record<string, number> = {};
      let totalRows = 0;
      for (const t of order) {
        const rows = (payload.tables[t] ?? []) as Record<string, unknown>[];
        result[t] = rows.length;
        totalRows += rows.length;
        if (!rows.length) continue;
        // jsonb_populate_recordset بيحوّل كل صف لأنواع الأعمدة الحقيقية (jsonb،
        // مصفوفات، تواريخ) بدل ما نبني VALUES بأيدينا ونغلط في نوع عمود.
        const chunk = 200;
        for (let i = 0; i < rows.length; i += chunk) {
          const slice = rows.slice(i, i + chunk);
          await tx.query(
            `insert into "${t}" select * from jsonb_populate_recordset(null::"${t}", $1::jsonb)`,
            [JSON.stringify(slice)]
          );
        }
      }

      // إعادة بيانات الدخول: الأول من الهاشات المشفّرة في الملف (الحالة الكاملة)،
      // وبعدها للي كان موجود قبل الاسترجاع. أي حساب لسه من غير هاش بياخد '!'
      // ولازم إعادة إصدار — والرد بيقول للمدير كده بالنص.
      let credentials: 'restored' | 'missing_key' | 'none' = 'none';
      for (const [id, hash] of keepProfiles) {
        await tx.query(`update profiles set password_hash = $2 where id = $1`, [id, hash]);
      }
      for (const [id, hash] of keepCodes) {
        await tx.query(`update student_codes set pin_hash = $2 where id = $1`, [id, hash]);
      }

      const sealed = payload?.secretsEnc ? openSecrets(payload.secretsEnc) : null;
      if (sealed) {
        for (const p of sealed.profiles ?? []) {
          if (!p?.id || !p?.password_hash) continue;
          await tx.query(`update profiles set password_hash = $2, must_change_password = false where id = $1`, [p.id, p.password_hash]);
        }
        for (const c of sealed.codes ?? []) {
          if (!c?.id || !c?.pin_hash) continue;
          await tx.query(`update student_codes set pin_hash = $2 where id = $1`, [c.id, c.pin_hash]);
        }
        credentials = 'restored';
      } else if (payload?.secretsEnc) {
        credentials = 'missing_key';
      }
      if (credentials !== 'restored') {
        // من غير هاش: الحساب يبقى «لازم يغيّر كلمة السر» بدل ما يقفل بسكات
        await tx.query(`update profiles set must_change_password = true
                         where password_hash = '${NO_CREDENTIAL}' or password_hash is null`);
      }

      // تسلسلات المعرفات: الصفوف دخلت بمعرّفاتها الأصلية، فالتسلسل لازم يتقدّم
      // لآخر قيمة وإلا أول إدخال جديد يصطدم بمعرّف موجود (duplicate key).
      const seqs = await tx.query<{ seq: string; tbl: string; col: string }>(
        `select s.relname as seq, t.relname as tbl, a.attname as col
           from pg_depend d
           join pg_class s on s.oid = d.objid and s.relkind = 'S'
           join pg_class t on t.oid = d.refobjid
           join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
           join pg_namespace n on n.oid = t.relnamespace
          where n.nspname = 'public' and d.deptype in ('a','i')`
      );
      for (const sq of seqs.rows) {
        if (!targetSet.has(sq.tbl)) continue;
        const m = Number((await tx.query(`select coalesce(max("${sq.col}"), 0)::bigint as m from "${sq.tbl}"`)).rows[0].m);
        await tx.query(`select setval($1::regclass, $2::bigint, $3::boolean)`, [sq.seq, m > 0 ? m : 1, m > 0]);
      }

      // الملفات: تُكتب بعد نجاح الإدخال، داخل نفس المعاملة (لو فشل أي شيء ترجع القاعدة كما كانت)
      let files = 0;
      const root = path.resolve(config.storageDir);
      for (const f of (payload.files ?? []) as (BackupFileData & { path?: string })[]) {
        const rel = String(f?.storagePath ?? '');
        if (!rel || rel.includes('/') || rel.includes('\\') || rel.includes('..')) continue;
        const abs = path.resolve(root, rel);
        if (!abs.startsWith(root)) continue;
        fs.mkdirSync(root, { recursive: true });
        // إما base64 في الـJSON (نسخة قديمة) أو ملف مؤقت اتكتب من الـzip.
        // الملف المؤقت بيقرأ هنا لوحده، فمفيش أكثر من ملف واحد في الرام.
        const bytes = f.path ? fs.readFileSync(f.path) : Buffer.from(String(f.base64 ?? ''), 'base64');
        fs.writeFileSync(abs, bytes);
        // والمكان الحقيقي بقى الداتابيز: نرجّعها للجدول كمان.
        // **لازم `tx` مش `db`**: `db.query` بياخد اتصال تاني من الـpool، والاتصال
        // ده يستنى أقفال الجداول اللي المعاملة نفسها ماسكاها (بعد الـtruncate)
        // = جمود أبدي. أي استعلام جوه الدالة دي يبقى على `tx`، من غير استثناء.
        const fid = await tx.query(`select id from educational_files where storage_path = $1 limit 1`, [rel]);
        if (fid.rows[0] && bytes.length) {
          await tx.query(`select store_file_blob($1, $2)`, [fid.rows[0].id, bytes]);
        }
        files++;
      }

      return { tables: result, files, totalRows, credentials };
    })
  );
}
