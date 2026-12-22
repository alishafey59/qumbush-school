/**
 * إبقاء قاعدة الديمو صاحية.
 *
 * الخطة المجانية في Neon بتنيّم الكومبيوت بعد دقيقتين سكون تقريبًا، وصحيانها
 * بياخد لحد ٤٠ ثانية — يعني أول واحد يفتح الديمو بعد سكون بيستنى ٤٠ ثانية.
 * الحل: استعلام خفيف جدًا (`select 1`) كل ٩٠ ثانية في ساعات القراءة، فالكومبيوت
 * ما بتوصلش لحالة السكون أصلًا.
 *
 * بيشتغل في نسخة العرض بس (IMPORTS_DISABLED=true) — المدرسة الحقيقية ما بتضربش
 * استعلامات زيادة، وحصتها في Neon تفضل للاستخدام الفعلي.
 */
import type { Db } from './db.js';

const CAIRO = 'Africa/Cairo';
export const KEEPALIVE_FROM_MINUTES = 8 * 60 + 30; // ٨:٣٠ص
export const KEEPALIVE_TO_MINUTES = 22 * 60;       // ١٠:٠٠م

/** دقيقة اليوم في توقيت القاهرة — مستقل عن توقيت السيرفر. */
export function cairoMinutes(now: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: CAIRO, hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return (hour % 24) * 60 + minute;
}

/** هل إحنا جوّه نافذة القراءة (٨:٣٠ص – ١٠:٠٠م بتوقيت القاهرة)؟ */
export function inKeepaliveWindow(now: Date): boolean {
  const m = cairoMinutes(now);
  return m >= KEEPALIVE_FROM_MINUTES && m < KEEPALIVE_TO_MINUTES;
}

/**
 * بيبدأ المؤقّت ويرجّع دالة توقّفه. الأخطاء بتتسجّل وبتتجاهل — إبقاء القاعدة
 * صاحية رفاهية، ما يصحّش إنه يوقّع الخدمة لو الاستعلام فشل.
 */
export function startDbKeepalive(
  db: Db,
  opts: { everyMs?: number; now?: () => Date; quiet?: boolean } = {}
): () => void {
  const everyMs = Math.max(30_000, opts.everyMs ?? 90_000);
  const now = opts.now ?? (() => new Date());
  let failures = 0;

  const tick = async () => {
    if (!inKeepaliveWindow(now())) return;
    try {
      await db.query('select 1');
      if (failures) {
        failures = 0;
        if (!opts.quiet) console.log('[keepalive] القاعدة رجعت ترد تاني');
      }
    } catch (e) {
      failures++;
      // أول فشل بس في اللوج، عشان ما نغرقش اللوج كل ٩٠ ثانية
      if (failures === 1 && !opts.quiet) console.log('[keepalive] الاستعلام فشل:', (e as Error)?.message ?? e);
    }
  };

  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
