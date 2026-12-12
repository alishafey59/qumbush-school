import type { Db } from './db.js';

export const DEFAULT_SETTINGS = {
  school_name: 'مدرسة قمبش الثانوية المشتركة',
  school_address: '',
  school_phone: '',
  absence_threshold: 5,
  pass_mark: 50,
  max_upload_mb: 5,
  file_budget_mb: 600,
  message_policy: 'يُسمح للطالب بمراسلة مدرسيه المسندين له فقط، ولولي الأمر مراسلة إدارة المدرسة.',
  retention_days: 365
} as const;

export type Settings = Record<string, any>;

export async function getSettings(db: Db): Promise<Settings> {
  const r = await db.query('select key, value from settings');
  const out: Settings = { ...DEFAULT_SETTINGS };
  for (const row of r.rows) out[row.key] = row.value;
  return out;
}

export async function setSetting(db: Db, key: string, value: unknown, by: string) {
  await db.query(
    `insert into settings (key, value, updated_by, updated_at) values ($1, $2::jsonb, $3, now())
     on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`,
    [key, JSON.stringify(value), by]
  );
}
