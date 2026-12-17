import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from './db.js';
import { config } from './config.js';
import { attachUser } from './auth.js';
import { dbContext } from './db.js';
import { errorHandler, forbidden, ok } from './http.js';
import { authRoutes } from './routes/auth.js';
import { adminRoutes } from './routes/admin.js';
import { teacherRoutes } from './routes/teacher.js';
import { studentRoutes } from './routes/student.js';
import { guardianRoutes } from './routes/guardian.js';
import { fileRoutes } from './routes/files.js';
import { commonRoutes } from './routes/common.js';
import { contentRoutes } from './routes/content.js';
import { exportRoutes } from './routes/export.js';
import { messageRoutes } from './routes/messages.js';
import { recoveryRoutes } from './routes/recovery.js';
import { absenceRoutes } from './routes/absence.js';
import { followupRoutes } from './routes/followups.js';
import { feeRoutes } from './routes/fees.js';

export async function createApp(db: Db) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
    // HSTS فقط على اتصال مشفّر — على HTTP محلي لا معنى له
    if (_req.secure || _req.headers['x-forwarded-proto'] === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
    next();
  });

  // لازم قبل أي قراءة لـreq.ip: من غيره كل الطلبات جاية من IP الـproxy،
  // فحدّ المحاولات يبقى عدّادًا واحدًا للمدرسة كلها (يقفل الجميع) أو بلا معنى.
  if (config.trustProxy > 0) app.set('trust proxy', config.trustProxy);
  // استيراد درجات إكسل بيشيل ملف أكبر من ٨ ميجا، فلازم محلّل أوسع **قبل** العام
  // (الحد اللي كان متحط في المسار نفسه كان كود ميت لأن العام بيرفض الأول).
  app.use('/api/teacher/exams/:examId/grades/import', express.json({ limit: '16mb' }));
  app.use(express.json({ limit: '8mb' }));
  app.use(cookieParser());

  // كل طلب API يمرّ هنا: يحمّل المستخدم من الجلسة ثم يضع سياق قاعدة البيانات (RLS)
  const attachMw: any = attachUser(db);
  attachMw.__tag = 'attachUser';
  app.use('/api', attachMw);
  // بعد معرفة المستخدم: نضع سياق قاعدة البيانات لكل طلب، فتُطبَّق سياسات RLS بدور app_user
  const ctxMw: any = (req: any, _res: any, next: any) => {
    dbContext.run({ profileId: (req.user?.id as string | undefined) ?? null }, () => next());
  };
  ctxMw.__tag = 'dbContext';
  app.use('/api', ctxMw);
  // حساب بكلمة مرور مبدئية لا يصل إلى أي شيء قبل تغييرها
  const ALLOWED_BEFORE_CHANGE = new Set(['/auth/me', '/auth/change-password', '/auth/logout', '/health']);
  app.use('/api', (req, res, next) => {
    const user = (req as any).user;
    if (user?.mustChangePassword && !ALLOWED_BEFORE_CHANGE.has(req.path)) {
      res.status(403).json({
        ok: false,
        error: { code: 'must_change_password', message: 'يجب تغيير كلمة المرور المبدئية قبل استخدام النظام.' }
      });
      return;
    }
    next();
  });

  // نسخة العرض التجريبية: أي حاجة بتقبل ملف أو بيانات من برّه مقفولة.
  // القفل هنا في مكان واحد، فبيغطي الـAPI كله حتى لو حد نادى المسار على طول.
  const DEMO_BLOCKED_PATHS = new Set(['/admin/students/import', '/files', '/admin/backup/inspect', '/admin/backup/restore']);
  app.use('/api', (req, res, next) => {
    if (!config.importsDisabled || req.method !== 'POST') return next();
    const p = req.path;
    if (DEMO_BLOCKED_PATHS.has(p) || /^\/teacher\/exams\/[^/]+\/grades\/import$/.test(p)) {
      return next(forbidden(config.importsDisabledMessage, 'imports_disabled'));
    }
    next();
  });

  app.use('/api/auth', authRoutes(db));
  app.use('/api/admin', adminRoutes(db));
  app.use('/api/teacher', teacherRoutes(db));
  app.use('/api/student', studentRoutes(db));
  app.use('/api/guardian', guardianRoutes(db));
  app.use('/api/files', fileRoutes(db));
  app.use('/api', contentRoutes(db));
  app.use('/api/export', exportRoutes(db));
  app.use('/api/messages', messageRoutes(db));
  app.use('/api/recovery', recoveryRoutes(db));
  app.use('/api', absenceRoutes(db));
  app.use('/api', followupRoutes(db));
  app.use('/api', feeRoutes(db));
  app.use('/api', commonRoutes(db));
  app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, error: { code: 'not_found', message: `المسار غير موجود: ${req.method} ${req.path}` } });
  });

  if (fs.existsSync(config.webDist)) {
    app.use(express.static(config.webDist, { index: false, maxAge: '1h' }));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(config.webDist, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
