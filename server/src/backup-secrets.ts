/**
 * هاشات الحسابات داخل النسخة الاحتياطية: مشفّرة بمفتاح `BACKUP_KEY`، ومش نص صريح.
 *
 * ليه: النسخة لازم ترجّع المدرسة لحالتها بالكامل — بما فيها إن المدرسين
 * والطلاب يقدروا يدخلوا بعد الاسترجاع. لكن الهاشات مايصحّش تتصدّر نص صريح.
 * الحل: AES-256-GCM بمفتاح مشتق من `BACKUP_KEY` (scrypt + ملح عشوائي لكل نسخة).
 */
import crypto from 'node:crypto';

export interface SealedSecrets {
  v: number;
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

const VERSION = 1;

export const backupKeyConfigured = (): boolean => Boolean(String(process.env.BACKUP_KEY ?? '').trim());

const derive = (salt: Buffer): Buffer =>
  crypto.scryptSync(String(process.env.BACKUP_KEY), salt, 32);

export function sealSecrets(payload: unknown): SealedSecrets | null {
  if (!backupKeyConfigured()) return null;
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derive(salt), iv);
  const enc = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(payload), 'utf8')), cipher.final()]);
  return {
    v: VERSION,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: enc.toString('base64')
  };
}

/** بيرجّع null لو المفتاح مش موجود أو غلط أو المحتوى متلاعب فيه. */
export function openSecrets(blob: any): any | null {
  if (!blob || !backupKeyConfigured()) return null;
  try {
    const salt = Buffer.from(String(blob.salt ?? ''), 'base64');
    const iv = Buffer.from(String(blob.iv ?? ''), 'base64');
    const tag = Buffer.from(String(blob.tag ?? ''), 'base64');
    if (!salt.length || !iv.length || !tag.length) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', derive(salt), iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(Buffer.from(String(blob.data ?? ''), 'base64')), decipher.final()]);
    return JSON.parse(dec.toString('utf8'));
  } catch {
    return null;
  }
}
