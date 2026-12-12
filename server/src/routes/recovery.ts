import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../db.js';
import { config } from '../config.js';
import { badRequest, ok, tooMany, wrap } from '../http.js';
import { logAudit } from '../audit.js';
import { clientIp } from '../client-ip.js';

/** الرسالة نفسها في كل الحالات: لا نكشف إن كان الكود أو الرقم مسجلًا عندنا. */
const GENERIC_MESSAGE = 'لو البيانات دي مسجلة عندنا، الطلب وصل لإدارة المدرسة. تابع مع الإدارة لاستلام بيانات الدخول الجديدة.';

const normalise = (v: string) => v.replace(/[^\d+]/g, '');

export function recoveryRoutes(db: Db): Router {
  const r = Router();

  r.post('/request', wrap(async (req, res) => {
    const body = z.object({
      identifier: z.string().trim().min(3).max(80),
      kind: z.enum(['code', 'phone']).default('code')
    }).safeParse(req.body);
    if (!body.success) throw badRequest('أدخل كود الطالب أو رقم التليفون');
    const raw = body.data.kind === 'phone' ? normalise(body.data.identifier) : body.data.identifier.trim();
    if (body.data.kind === 'phone' && raw.replace(/\D/g, '').length < 8) throw badRequest('رقم التليفون غير مكتمل');

    const ip = String(clientIp(req) ?? 'unknown');
    // حدّان: على البيان نفسه، وعلى الجهاز — وإلا صار السكربت يجرب أرقامًا بلا حد
    const idKey = `recovery:id:${body.data.kind}:${raw.toLowerCase()}`;
    const ipKey = `recovery:ip:${ip}`;
    const idLimited = await db.query<{ limited: boolean }>('select bump_throttle($1,$2,$3) as limited', [
      idKey, config.recoveryIdLimit, config.recoveryWindowMinutes
    ]);
    const ipLimited = await db.query<{ limited: boolean }>('select bump_throttle($1,$2,$3) as limited', [
      ipKey, config.recoveryIpLimit, config.recoveryWindowMinutes
    ]);
    if (idLimited.rows[0]?.limited || ipLimited.rows[0]?.limited) {
      throw tooMany('طلبات كثيرة. حاول بعد قليل أو راجع إدارة المدرسة مباشرة.');
    }

    // طلب معلّق واحد لكل بيان، مع سقف عام للطابور — داخل دالة واحدة على مستوى قاعدة البيانات
    try {
      await db.query('select submit_recovery_request($1,$2,$3,$4,$5)', [
        body.data.kind, raw, ip, String(req.headers['user-agent'] ?? '').slice(0, 300), config.recoveryQueueCap
      ]);
    } catch (e: any) {
      if (String(e?.message ?? '').includes('queue_full')) {
        throw tooMany('طلبات كثيرة في انتظار المعالجة الآن. حاول لاحقًا أو راجع إدارة المدرسة مباشرة.');
      }
      throw e;
    }
    await logAudit(db, { action: 'recovery.requested', entityType: 'recovery', ip: clientIp(req) });
    ok(res, { message: GENERIC_MESSAGE });
  }));

  return r;
}
