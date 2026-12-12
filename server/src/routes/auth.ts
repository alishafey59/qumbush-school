import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db.js';
import { config } from '../config.js';
import { verifySecret, hashSecret } from '../password.js';
import { badRequest, forbidden, ok, tooMany, unauthorized, wrap } from '../http.js';
import {
  clearSessionCookie, createSession, loadSessionUser, revokeSession, setSessionCookie, COOKIE_NAME
} from '../auth.js';
import { logAudit } from '../audit.js';
import { getStudentContext, guardianChildren, teacherAssignments } from '../permissions.js';
import { clientIp } from '../client-ip.js';

const loginSchema = z.object({
  mode: z.enum(['staff', 'student']),
  identifier: z.string().trim().min(3).max(80),
  secret: z.string().min(4).max(200)
});

async function registerFailure(db: Db, key: string) {
  await db.query(
    `insert into login_attempts (identifier, attempts, last_attempt_at)
     values ($1, 1, now())
     on conflict (identifier) do update set
       attempts = login_attempts.attempts + 1,
       last_attempt_at = now(),
       locked_until = case when login_attempts.attempts + 1 >= $2
                          then now() + make_interval(mins => $3::int)
                          else login_attempts.locked_until end`,
    [key, config.loginMaxAttempts, config.loginLockMinutes]
  );
}

/** عدّاد فشل لكل عنوان. بيرجّع true لو تجاوز الحد. */
async function registerIpFailure(db: Db, ip: string | null) {
  if (!ip) return false;
  const r = await db.query<{ limited: boolean }>('select bump_throttle($1,$2,$3) as limited',
    [`login:ip:${ip}`, config.loginIpLimit, config.loginIpWindowMinutes]);
  return Boolean(r.rows[0]?.limited);
}

async function clearFailures(db: Db, key: string) {
  await db.query('delete from login_attempts where identifier = $1', [key]);
}

export function authRoutes(db: Db): Router {
  const r = Router();

  r.post(
    '/login',
    wrap(async (req, res) => {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) throw badRequest('أدخل بيانات الدخول كاملة');
      const { mode, identifier, secret } = parsed.data;
      const ip = clientIp(req) ?? null;
      const key = `${mode}:${identifier.toLowerCase()}`;

      // حد المحاولات من نفس العنوان — قبل أي تحقق، فالتخمين ما بيوصلش للقاعدة أصلًا.
      if (ip) {
        const ipState = await db.query(
          `select count, window_start from throttle_counters where key = $1`, [`login:ip:${ip}`]);
        const st = ipState.rows[0];
        const fresh = st && new Date(st.window_start) > new Date(Date.now() - config.loginIpWindowMinutes * 60_000);
        if (fresh && Number(st.count) >= config.loginIpLimit) {
          const retryAfter = Math.max(1, Math.ceil((new Date(st.window_start).getTime() + config.loginIpWindowMinutes * 60_000 - Date.now()) / 1000));
          res.setHeader('Retry-After', String(retryAfter));
          throw tooMany('محاولات دخول كثيرة من نفس الجهاز. حاول بعد قليل.', 'ip_throttled');
        }
      }

      const lock = await db.query('select attempts, locked_until from login_attempts where identifier = $1', [key]);
      if (lock.rows[0]?.locked_until && new Date(lock.rows[0].locked_until) > new Date()) {
        throw tooMany('تم إيقاف المحاولات مؤقتًا بعد عدة أخطاء. حاول بعد قليل.');
      }

      let profileId: string | null = null;

      if (mode === 'staff') {
        const q = await db.query(
          `select id, password_hash, is_active, role from profiles where lower(username) = lower($1) limit 1`,
          [identifier]
        );
        const row = q.rows[0];
        const good = row && verifySecret(secret, row.password_hash);
        if (!good) {
          await registerFailure(db, key);
          if (await registerIpFailure(db, ip)) {
            res.setHeader('Retry-After', String(config.loginIpWindowMinutes * 60));
            throw tooMany('محاولات دخول كثيرة من نفس الجهاز. حاول بعد قليل.', 'ip_throttled');
          }
          await logAudit(db, { action: 'auth.login_failed', entityType: 'staff', entityId: identifier, ip, details: { mode } });
          throw unauthorized('اسم المستخدم أو كلمة المرور غير صحيحة', 'invalid_credentials');
        }
        if (!row.is_active) throw forbidden('هذا الحساب معطّل. راجع إدارة المدرسة.', 'account_disabled');
        profileId = row.id;
      } else {
        const q = await db.query(
          `select sc.id as code_id, sc.pin_hash, sc.failed_attempts, sc.locked_until,
                  s.id as student_id, s.status as student_status, s.profile_id, p.is_active
             from student_codes sc
             join students s on s.id = sc.student_id
             join profiles p on p.id = s.profile_id
            where upper(sc.code) = upper($1) and sc.is_active
            limit 1`,
          [identifier]
        );
        const row = q.rows[0];
        if (!row) {
          await registerFailure(db, key);
          const ipHitStudent = await registerIpFailure(db, ip);
          if (ipHitStudent) {
            res.setHeader('Retry-After', String(config.loginIpWindowMinutes * 60));
            throw tooMany('محاولات دخول كثيرة من نفس الجهاز. حاول بعد قليل.', 'ip_throttled');
          }
          await logAudit(db, { action: 'auth.login_failed', entityType: 'student', entityId: identifier, ip, details: { mode } });
          throw unauthorized('كود الطالب أو الرقم السري غير صحيح', 'invalid_credentials');
        }
        if (row.locked_until && new Date(row.locked_until) > new Date()) {
          throw tooMany('تم إيقاف هذا الكود مؤقتًا بعد عدة محاولات خاطئة. راجع إدارة المدرسة.');
        }
        if (!verifySecret(secret, row.pin_hash)) {
          await db.query(
            `update student_codes set failed_attempts = failed_attempts + 1,
               locked_until = case when failed_attempts + 1 >= $2 then now() + make_interval(mins => $3::int) else locked_until end
             where id = $1`,
            [row.code_id, config.loginMaxAttempts, config.loginLockMinutes]
          );
          await registerFailure(db, key);
          if (await registerIpFailure(db, ip)) {
            res.setHeader('Retry-After', String(config.loginIpWindowMinutes * 60));
            throw tooMany('محاولات دخول كثيرة من نفس الجهاز. حاول بعد قليل.', 'ip_throttled');
          }
          await logAudit(db, { action: 'auth.login_failed', entityType: 'student', entityId: identifier, ip, details: { mode } });
          throw unauthorized('كود الطالب أو الرقم السري غير صحيح', 'invalid_credentials');
        }
        if (!row.is_active) throw forbidden('هذا الحساب معطّل. راجع إدارة المدرسة.', 'account_disabled');
        if (row.student_status !== 'active') throw forbidden('حالة الطالب لا تسمح بالدخول. راجع إدارة المدرسة.', 'student_inactive');
        await db.query('update student_codes set failed_attempts = 0, locked_until = null, last_used_at = now() where id = $1', [row.code_id]);
        profileId = row.profile_id;
      }

      if (!profileId) throw unauthorized();
      await clearFailures(db, key);

      const session = await createSession(db, profileId, ip, req.headers['user-agent'] ?? null);
      setSessionCookie(res, session.token, session.expiresAt);
      const user = await loadSessionUser(db, profileId);
      await logAudit(db, { actorId: profileId, actorRole: user?.role, action: 'auth.login', entityType: 'profile', entityId: profileId, ip });

      // سياق الدور يُجلب من /api/auth/me بعد إنشاء الجلسة، حتى يعمل داخل سياق RLS الخاص بالمستخدم
      ok(res, { user });
    })
  );

  r.post(
    '/logout',
    wrap(async (req, res) => {
      const token = (req as any).cookies?.[COOKIE_NAME];
      if (token) await revokeSession(db, token);
      const user = (req as any).user;
      if (user) await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'auth.logout', ip: clientIp(req) });
      clearSessionCookie(res);
      ok(res, { loggedOut: true });
    })
  );

  r.get(
    '/me',
    wrap(async (req, res) => {
      const user = (req as any).user;
      if (!user) throw unauthorized();
      const context =
        user.role === 'student'
          ? await getStudentContext(db, user.id)
          : user.role === 'teacher'
            ? await teacherAssignments(db, user.teacherId)
            : user.role === 'guardian'
              ? await guardianChildren(db, user.guardianId)
              : null;
      ok(res, { user, context });
    })
  );

  r.post(
    '/change-password',
    wrap(async (req, res) => {
      const user = (req as any).user;
      if (!user) throw unauthorized();
      if (user.role === 'student') throw forbidden('حساب الطالب لا يستخدم كلمة مرور');
      const body = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(8).max(200) }).safeParse(req.body);
      if (!body.success) throw badRequest('كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل');
      const q = await db.query('select password_hash from profiles where id = $1', [user.id]);
      if (!verifySecret(body.data.currentPassword, q.rows[0]?.password_hash)) {
        throw badRequest('كلمة المرور الحالية غير صحيحة', 'invalid_password');
      }
      await db.query('update profiles set password_hash = $2, must_change_password = false where id = $1', [
        user.id,
        hashSecret(body.data.newPassword)
      ]);
      await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'auth.password_changed', entityType: 'profile', entityId: user.id });
      ok(res, { changed: true });
    })
  );

  return r;
}
