import type { NextFunction, Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { config } from './config.js';
import type { Db } from './db.js';
import { randomToken } from './password.js';
import { forbidden, unauthorized } from './http.js';

export const COOKIE_NAME = 'qmb_session';

export type Role = 'admin' | 'teacher' | 'student' | 'guardian';

export interface SessionUser {
  id: string;
  role: Role;
  fullName: string;
  username: string | null;
  mustChangePassword: boolean;
  teacherId: string | null;
  studentId: string | null;
  guardianId: string | null;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export async function loadSessionUser(db: Db, profileId: string): Promise<SessionUser | null> {
  const r = await db.query(
    `select p.id, p.role, p.full_name, p.username, p.must_change_password, p.is_active,
            t.id as teacher_id, s.id as student_id, g.id as guardian_id
       from profiles p
       left join teachers t on t.profile_id = p.id
       left join students s on s.profile_id = p.id
       left join guardians g on g.profile_id = p.id
      where p.id = $1`,
    [profileId]
  );
  const row = r.rows[0];
  if (!row || !row.is_active) return null;
  return {
    id: row.id,
    role: row.role,
    fullName: row.full_name,
    username: row.username,
    mustChangePassword: !!row.must_change_password,
    teacherId: row.teacher_id ?? null,
    studentId: row.student_id ?? null,
    guardianId: row.guardian_id ?? null
  };
}

export async function createSession(db: Db, profileId: string, ip: string | null, userAgent: string | null) {
  const token = randomToken();
  const expires = new Date(Date.now() + config.sessionTtlHours * 3600 * 1000);
  await db.query(
    `insert into sessions (token_hash, profile_id, expires_at, ip, user_agent) values ($1,$2,$3,$4,$5)`,
    [sha256(token), profileId, expires.toISOString(), ip, userAgent?.slice(0, 400) ?? null]
  );
  return { token, expiresAt: expires };
}

export function setSessionCookie(res: Response, token: string, expiresAt: Date) {
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.cookieSecure,
    expires: expiresAt,
    path: '/'
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(COOKIE_NAME, { path: '/' });
}

export async function revokeSession(db: Db, token: string) {
  await db.query(`update sessions set revoked_at = now() where token_hash = $1 and revoked_at is null`, [sha256(token)]);
}

/** يحمّل المستخدم من كوكي الجلسة إن وُجد. */
export function attachUser(db: Db) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const token = (req as any).cookies?.[COOKIE_NAME];
      (req as any).user = null;
      (req as any).sessionToken = null;
      if (token) {
        const r = await db.query(
          `select profile_id from sessions
            where token_hash = $1 and revoked_at is null and expires_at > now()`,
          [sha256(token)]
        );
        if (r.rows[0]) {
          const user = await loadSessionUser(db, r.rows[0].profile_id);
          if (user) {
            (req as any).user = user;
            (req as any).sessionToken = token;
          }
        }
      }
      next();
    } catch (e) {
      next(e);
    }
  };
}

export function requireAuth(req: Request): SessionUser {
  const user = (req as any).user as SessionUser | null;
  if (!user) throw unauthorized();
  return user;
}

export function requireRole(req: Request, ...roles: Role[]): SessionUser {
  const user = requireAuth(req);
  if (!roles.includes(user.role)) throw forbidden('هذا القسم غير متاح لنوع حسابك');
  return user;
}
