import 'dotenv/config';
import path from 'node:path';

const bool = (v: string | undefined, d = false) => (v == null ? d : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()));
const num = (v: string | undefined, d: number) => (v == null || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: num(process.env.PORT, 4000),
  schoolName: process.env.SCHOOL_NAME ?? 'المدرسة النموذجية للغات',
  dbMode: (process.env.DB_MODE ?? 'pglite') as 'pglite' | 'postgres',
  pgliteDir: process.env.PGLITE_DIR ?? './data/pgdata',
  databaseUrl: process.env.DATABASE_URL ?? '',
  databaseSsl: bool(process.env.DATABASE_SSL, false),
  sessionSecret: process.env.SESSION_SECRET ?? 'dev-only-insecure-secret-change-me',
  sessionTtlHours: num(process.env.SESSION_TTL_HOURS, 12),
  loginMaxAttempts: num(process.env.LOGIN_MAX_ATTEMPTS, 5),
  loginLockMinutes: num(process.env.LOGIN_LOCK_MINUTES, 15),
  recoveryIdLimit: num(process.env.RECOVERY_ID_LIMIT, 5),
  recoveryIpLimit: num(process.env.RECOVERY_IP_LIMIT, 15),
  // حد محاولات الدخول من نفس العنوان: القفل بالاسم بيحمي حسابًا واحدًا،
  // ده بيحمي المدرسة من تخمين أسماء مستخدمين متوقعة من جهاز واحد.
  loginIpLimit: num(process.env.LOGIN_IP_LIMIT, 10),
  loginIpWindowMinutes: num(process.env.LOGIN_IP_WINDOW_MINUTES, 10),
  // عدد الوكلاء الموثوقين أمام التطبيق. Express بيحسب req.ip من x-forwarded-for
  // بأمان حسب الرقم ده. Render = 1. لو قدامه Cloudflare كمان = 2.
  trustProxy: num(process.env.TRUST_PROXY, process.env.NODE_ENV === 'production' ? 1 : 0),
  recoveryWindowMinutes: num(process.env.RECOVERY_WINDOW_MINUTES, 15),
  recoveryQueueCap: num(process.env.RECOVERY_QUEUE_CAP, 200),
  cookieSecure: bool(process.env.COOKIE_SECURE, process.env.NODE_ENV === 'production'),
  storageDir: path.resolve(process.env.STORAGE_DIR ?? './data/uploads'),
  maxUploadBytes: num(process.env.MAX_UPLOAD_BYTES, 5 * 1024 * 1024),
  // نسخة العرض التجريبية: استيراد الطلاب مقفول عشان مفيش بيانات مدرسة حقيقية تدخلها.
  importsDisabled: bool(process.env.IMPORTS_DISABLED, false),
  importsDisabledMessage: process.env.IMPORTS_DISABLED_MESSAGE
    ?? 'الاستيراد متوقف في نسخة العرض التجريبية. لو محتاج تجرب على بيانات مدرستك، ابعتلنا وهنعملك نسخة خاصة.',
  migrationsDir: path.resolve('db/migrations'),
  webDist: path.resolve('web/dist')
};

if (config.env === 'production' && config.sessionSecret.includes('change-me')) {
  // eslint-disable-next-line no-console
  console.warn('[تحذير] SESSION_SECRET غير مُعدّل. غيّره قبل التشغيل الفعلي.');
}
