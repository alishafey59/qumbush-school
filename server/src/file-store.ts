/**
 * تخزين ملفات المدرسة في الداتابيز بدل القرص.
 *
 * حدود المدرسة (من طلب المدير): ٥ ميجا للملف، ممنوع فيديو وصوت،
 * وميزانية كلية ٦٠٠ ميجا — عند ٧٠٪ تحذير، وعند ١٠٠٪ الرفع يتوقف
 * **والقراءة والتحميل والدرجات والحضور يفضلوا شغالين**.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { Db } from './db.js';
import { config } from './config.js';

export const FILE_MAX_BYTES = 5 * 1024 * 1024;
// ٣٠٠ ميجا مش ٦٠٠: الملفات بتتحمل جوّه النسخة الاحتياطية، و١٤ نسخة يومية + ١٢ شهرية
// عند ٦٠٠ ميجا بتعدّي ١١ جيجا — أكتر من مساحة الـDrive المتاحة.
export const DEFAULT_BUDGET_MB = 300;

/** أنواع ممنوعة صريحة: الفيديو والصوت بياكلوا المساحة كلها. */
export const BLOCKED_PREFIXES = ['video/', 'audio/'];

export function isBlockedMime(mime: string): boolean {
  const m = (mime || '').toLowerCase();
  return BLOCKED_PREFIXES.some((p) => m.startsWith(p));
}

export async function storageUsage(db: Db, budgetMb: number) {
  const r = await db.query<{ used: string }>(`select files_storage_used()::bigint as used`);
  const used = Number(r.rows[0]?.used ?? 0);
  const budget = Math.max(1, Number(budgetMb || DEFAULT_BUDGET_MB)) * 1024 * 1024;
  const percent = budget > 0 ? Math.round((used / budget) * 1000) / 10 : 0;
  // الملفات بتتحمل جوّه النسخة الاحتياطية base64 — يعني حوالي ٤/٣ حجمها.
  // المدير لازم يشوف الرقم ده، مش بس «المساحة المتبقية».
  const backupBytes = Math.round((used * 4) / 3);
  return {
    usedBytes: used,
    budgetBytes: budget,
    percent,
    full: used >= budget,
    warn: percent >= 70,
    remainingBytes: Math.max(0, budget - used),
    backupBytes,
    backupMb: Math.round((backupBytes / 1024 / 1024) * 10) / 10
  };
}

export async function putBlob(db: Db, fileId: string, buf: Buffer) {
  const sha = createHash('sha256').update(buf).digest('hex');
  await db.query(`select store_file_blob($1, $2, $3)`, [fileId, buf, sha]);
  return sha;
}

export async function getBlob(db: Db, fileId: string): Promise<Buffer | null> {
  const r = await db.query<{ data: Buffer | Uint8Array | null }>(`select file_blob($1) as data`, [fileId]);
  const d = r.rows[0]?.data;
  if (!d) return null;
  return Buffer.isBuffer(d) ? d : Buffer.from(d);
}

/**
 * ملفات مسجّلة من غير بايتات (انقطاع نص الرفع، أو ملف قديم ضاع من القرص).
 * الصمت هنا أسوأ من الرسالة: المدير يشوف الملف في القايمة والتحميل 404.
 */
export async function brokenFiles(db: Db): Promise<{ file_id: string; storage_path: string }[]> {
  const r = await db.query<{ file_id: string; storage_path: string }>(`select * from files_missing_blob()`);
  return r.rows;
}

/** الملفات المكسورة اللي لسه ما اتبلّغش عنها (مرة واحدة لكل ملف). */
export async function alertableFiles(db: Db): Promise<{ file_id: string; storage_path: string }[]> {
  const r = await db.query<{ file_id: string; storage_path: string }>(`select * from files_to_alert()`);
  return r.rows;
}

export async function markFileAlerted(db: Db, fileId: string): Promise<void> {
  await db.query(`insert into file_alerts (file_id) values ($1) on conflict (file_id) do nothing`, [fileId]);
}

/**
 * نقل ملفات القرص القديمة للداتابيز — مرة واحدة، وبلا أثر لو مفيش ملفات.
 * الترحيل نفسه مابيقراش القرص، فالنقل بيحصل عند الإقلاع.
 */
export async function importLegacyFiles(db: Db): Promise<{ imported: number; missing: number }> {
  const rows = await db.query<{ file_id: string; storage_path: string }>(`select * from files_missing_blob()`);
  let imported = 0, missing = 0;
  const root = path.resolve(config.storageDir);
  for (const row of rows.rows) {
    const abs = path.resolve(root, row.storage_path ?? '');
    if (!abs.startsWith(root) || !fs.existsSync(abs)) { missing++; continue; }
    const buf = fs.readFileSync(abs);
    if (!buf.length) { missing++; continue; }
    await putBlob(db, row.file_id, buf);
    imported++;
  }
  return { imported, missing };
}
