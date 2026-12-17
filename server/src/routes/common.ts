import { Router } from 'express';
import type { Db } from '../db.js';
import { ok, unauthorized, wrap } from '../http.js';
import { requireAuth } from '../auth.js';
import { getSettings } from '../settings.js';
import { config } from '../config.js';

export function commonRoutes(db: Db): Router {
  const r = Router();

  r.get('/health', wrap(async (_req, res) => {
    const v = await db.query('select version() as v');
    ok(res, { status: 'ok', db: String(v.rows[0].v).split(' ').slice(0, 2).join(' '), time: new Date().toISOString(), importsDisabled: config.importsDisabled });
  }));

  r.get('/announcements', wrap(async (req, res) => {
    const user = requireAuth(req);
    const settings = await getSettings(db);
    const rows = await db.query(
      `select a.id, a.title, a.body, a.audience, a.publish_at, a.expires_at, a.is_pinned,
              c.name as class_name, s.name as subject_name, p.full_name as author
         from announcements a
         left join classes c on c.id=a.class_id
         left join subjects s on s.id=a.subject_id
         left join profiles p on p.id=a.created_by
        where a.publish_at <= now() and (a.expires_at is null or a.expires_at > now())
        order by a.is_pinned desc, a.publish_at desc limit 50`
    );
    ok(res, { announcements: rows.rows, schoolName: settings.school_name });
  }));

  r.get('/notifications', wrap(async (req, res) => {
    const user = requireAuth(req);
    const rows = await db.query(
      `select id, type, title, body, link, is_read, created_at from notifications where profile_id=$1 order by created_at desc limit 50`,
      [user.id]
    );
    ok(res, { notifications: rows.rows, unread: rows.rows.filter((n: any) => !n.is_read).length });
  }));

  // تعليم كل الإشعارات كمقروءة لصاحب الجلسة وحده (RLS تحدّد الصفوف أصلًا)
  r.post('/notifications/read-all', wrap(async (req, res) => {
    const user = requireAuth(req);
    const r2 = await db.query(
      `update notifications set is_read = true where profile_id = $1 and is_read = false`, [user.id]
    );
    ok(res, { marked: r2.rowCount });
  }));

  r.post('/notifications/:id/read', wrap(async (req, res) => {
    const user = requireAuth(req);
    await db.query(`update notifications set is_read = true where id=$1 and profile_id=$2`, [req.params.id, user.id]);
    ok(res, { read: true });
  }));

  return r;
}
