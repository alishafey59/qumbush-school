import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '../db.js';
import { config } from '../config.js';
import { getSettings } from '../settings.js';
import { badRequest, forbidden, notFound, ok, wrap } from '../http.js';
import { requireAuth, requireRole } from '../auth.js';
import { canViewFile, getStudentContext, guardianChildren } from '../permissions.js';
import { logAudit } from '../audit.js';
import { clientIp } from '../client-ip.js';
import { FILE_MAX_BYTES, isBlockedMime, getBlob, putBlob, storageUsage } from '../file-store.js';

const ALLOWED_MIME = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'text/plain',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
];

/** بصمات الصور: أول بايتات الملف الحقيقية (magic bytes). */
function looksLike(mime: string, buf: Buffer): boolean {
  const starts = (bytes: number[]) => bytes.every((b, i) => buf[i] === b);
  switch (mime) {
    case 'image/png': return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg': return starts([0xff, 0xd8, 0xff]);
    case 'image/gif': return buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a';
    case 'image/webp': return buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
    default: return true;   // بقية الأنواع المسموحة (نصوص/CSV/Office) مالهاش بصمة ثابتة
  }
}

export function fileRoutes(db: Db): Router {
  const r = Router();

  r.get('/', wrap(async (req, res) => {
    const user = requireAuth(req);
    const all = await db.query(
      `select f.id, f.title, f.description, f.original_name, f.mime_type, f.byte_size, f.visibility, f.created_at,
              f.class_id, f.subject_id, s.name as subject_name, c.name as class_name, p.full_name as uploaded_by_name
         from educational_files f
         left join subjects s on s.id=f.subject_id
         left join classes c on c.id=f.class_id
         left join profiles p on p.id=f.uploaded_by
        order by f.created_at desc`
    );
    const visible = [];
    for (const f of all.rows) {
      const scope = {
        class_id: (f.class_id as string | null) ?? null,
        subject_id: (f.subject_id as string | null) ?? null,
        visibility: f.visibility as 'class' | 'school' | 'staff'
      };
      if (await canViewFile(db, user, scope)) visible.push(f);
    }
    ok(res, { files: visible });
  }));

  r.get('/:id/download', wrap(async (req, res) => {
    const user = requireAuth(req);
    const q = await db.query(`select * from educational_files where id=$1`, [req.params.id]);
    const file = q.rows[0];
    if (!file) throw notFound('الملف غير موجود');
    if (!(await canViewFile(db, user, {
      class_id: (file.class_id as string | null) ?? null,
      subject_id: (file.subject_id as string | null) ?? null,
      visibility: file.visibility as 'class' | 'school' | 'staff'
    }))) throw forbidden('لا تملك صلاحية تحميل هذا الملف');
    // البايتات من الداتابيز، مش من القرص: القرص على الاستضافة مؤقت.
    // الاستثناء: ملف قديم اتخزن قبل النقل ومكانش على القرص وقت الاستيراد.
    let buf = await getBlob(db, file.id);
    if (!buf) {
      const root = path.resolve(config.storageDir);
      const abs = path.resolve(root, String(file.storage_path ?? ''));
      if (abs.startsWith(root) && fs.existsSync(abs)) buf = fs.readFileSync(abs);
    }
    if (!buf) throw notFound('الملف غير متاح على الخادم');
    await logAudit(db, { actorId: user.id, actorRole: user.role, action: 'file.downloaded', entityType: 'file', entityId: file.id, ip: clientIp(req) });
    res.setHeader('Content-Type', file.mime_type);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(file.original_name)}`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Length', String(buf.length));
    res.end(buf);
  }));

  r.post('/', wrap(async (req, res) => {
    const user = requireRole(req, 'admin', 'teacher');
    const body = z.object({
      title: z.string().trim().min(3).max(160),
      description: z.string().trim().max(1000).optional().nullable(),
      subjectId: z.string().uuid().optional().nullable(),
      classId: z.string().uuid().optional().nullable(),
      visibility: z.enum(['class', 'school', 'staff']).default('class'),
      filename: z.string().trim().min(1).max(200),
      mimeType: z.string().trim().max(120),
      dataBase64: z.string().min(1)
    }).safeParse(req.body);
    if (!body.success) throw badRequest(body.error.issues[0]?.message ?? 'بيانات الملف غير مكتملة');
    const d = body.data;
    // ملف بلا فصل مالوش معنى لمدرس: كان بيرجّع ٥٠٠ (INSERT..RETURNING بيطبّق سياسة
    // القراءة، وقراءة المدرس بتشترط فصلاً). القرار: رفض واضح مش رفع صامت.
    if (!d.classId && user.role === 'teacher') {
      throw badRequest('اختر الفصل اللي الملف بتاعه. المدرس مايرفعش ملف على مستوى المدرسة.', 'class_required');
    }
    if (isBlockedMime(d.mimeType)) throw badRequest('الفيديو والصوت غير مسموحين في ملفات المدرسة', 'mime_not_allowed');
    if (!ALLOWED_MIME.includes(d.mimeType)) throw badRequest('نوع الملف غير مسموح', 'mime_not_allowed');
    const buf = Buffer.from(d.dataBase64, 'base64');
    if (!buf.length) throw badRequest('الملف فارغ');
    // الحد الفعلي = الأصغر بين حدّ الخادم (MAX_UPLOAD_BYTES) وحدّ المدير في الإعدادات.
    // قبل كده الإعداد ده كان معروضًا في الشاشة ومش مقروء من أي كود.
    const st = await getSettings(db);
    const settingLimit = Math.round(Number(st.max_upload_mb ?? 5) * 1024 * 1024);
    // سقف المدرسة ٥ ميجا، وأقل لو المدير قلّل الحد في الإعدادات
    const limit = Math.min(config.maxUploadBytes, settingLimit, FILE_MAX_BYTES);
    if (buf.length > limit) {
      throw badRequest(`الملف أكبر من ${Math.round(limit / 1024 / 1024)} ميجا`, 'too_large');
    }
    // الميزانية الكلية: الرفع بيتوقف، لكن القراءة والدرجات والحضور شغالين
    const usage = await storageUsage(db, Number(st.file_budget_mb ?? 600));
    if (usage.full) {
      throw badRequest('مساحة ملفات المدرسة خلصت. التحميل شغال، بس الرفع الجديد متوقف لحد ما مساحة تتفضى.', 'storage_full');
    }
    if (usage.usedBytes + buf.length > usage.budgetBytes) {
      throw badRequest('الملف ده أكبر من المساحة المتبقية للمدرسة.', 'storage_full');
    }
    // نوع الملف من محتواه، مش من كلام العميل: كل صيغة مسموحة ليها بصمة معروفة.
    if (d.mimeType === 'application/pdf' && buf.subarray(0, 4).toString() !== '%PDF') {
      throw badRequest('الملف لا يبدو ملف PDF صالحًا', 'bad_magic');
    }
    if (!looksLike(d.mimeType, buf)) {
      throw badRequest('محتوى الملف لا يطابق نوعه', 'bad_magic');
    }
    const safeName = d.filename.replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 120);
    // storage_path بقى مرجع تاريخي بس (للاستيراد القديم)؛ البايتات في file_blobs
    const rel = `${randomUUID()}-${safeName}`;
    // الصف والبايتات في معاملة واحدة: لو الخادم وقع بينهم، الملف مايتسجلش
    // كأنه موجود وهو مش موجود. يا الاتنين يا ولا حاجة.
    const fileId = await db.tx(async (tx) => {
      const ins = await tx.query(
        `insert into educational_files (title, description, subject_id, class_id, uploaded_by, storage_path, original_name, mime_type, byte_size, visibility)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
        [d.title, d.description ?? null, d.subjectId ?? null, d.classId ?? null, user.id, rel, safeName, d.mimeType, buf.length, d.visibility]
      );
      await putBlob(tx, ins.rows[0].id, buf);
      return ins.rows[0].id as string;
    });
    await logAudit(db, {
      actorId: user.id, actorRole: user.role, action: 'file.uploaded', entityType: 'file',
      entityId: fileId, ip: clientIp(req), details: { title: d.title, bytes: buf.length, mime: d.mimeType }
    });
    ok(res, { id: fileId }, 201);
  }));

  // استهلاك المساحة: المدير يشوفه، وعنده تحذير عند ٧٠٪
  r.get('/usage', wrap(async (req, res) => {
    requireRole(req, 'admin');
    const st = await getSettings(db);
    ok(res, await storageUsage(db, Number(st.file_budget_mb ?? 600)));
  }));

  return r;
}
