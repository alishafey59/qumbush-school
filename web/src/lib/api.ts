export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
    ...init
  });
  let body: any = null;
  try { body = await res.json(); } catch { /* empty body */ }
  if (!res.ok || !body?.ok) {
    const err = body?.error ?? {};
    throw new ApiError(res.status, err.code ?? 'error', err.message ?? 'تعذّر تنفيذ الطلب. تحقق من الاتصال وحاول مرة أخرى.');
  }
  return body.data as T;
}

export const api = {
  get: <T>(path: string) => request<T>(path),
  post: <T>(path: string, json?: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(json ?? {}) }),
  put: <T>(path: string, json?: unknown) => request<T>(path, { method: 'PUT', body: JSON.stringify(json ?? {}) }),
  patch: <T>(path: string, json?: unknown) => request<T>(path, { method: 'PATCH', body: JSON.stringify(json ?? {}) }),
  delete: <T>(path: string) => request<T>(path, { method: 'DELETE' })
};
