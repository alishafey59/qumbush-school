import type { NextFunction, Request, Response } from 'express';

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (msg: string, code = 'bad_request') => new ApiError(400, code, msg);
export const unauthorized = (msg = 'يجب تسجيل الدخول للمتابعة', code = 'unauthorized') => new ApiError(401, code, msg);
export const forbidden = (msg = 'ليس لديك صلاحية للوصول إلى هذه البيانات', code = 'forbidden') => new ApiError(403, code, msg);
export const notFound = (msg = 'العنصر غير موجود', code = 'not_found') => new ApiError(404, code, msg);
export const tooMany = (msg = 'محاولات كثيرة. حاول لاحقًا.', code = 'too_many_attempts') => new ApiError(429, code, msg);

/** معرّف UUID صالح؟ أي معرّف مش UUID بيروح لقاعدة البيانات بيرمي 500 — المفروض 404. */
export const isUuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export const wrap =
  (fn: (req: any, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    fn(req as any, res, next).catch(next);
  };

export function ok(res: Response, data: unknown, status = 200) {
  res.status(status).json({ ok: true, data });
}

export function errorHandler(err: any, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ApiError) {
    res.status(err.status).json({ ok: false, error: { code: err.code, message: err.message } });
    return;
  }
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ ok: false, error: { code: 'too_large', message: 'حجم البيانات المرسلة أكبر من المسموح' } });
    return;
  }
  // eslint-disable-next-line no-console
  console.error('[خطأ غير متوقع]', err);
  res.status(500).json({ ok: false, error: { code: 'internal_error', message: 'حدث خطأ غير متوقع. حاول مرة أخرى.' } });
}
