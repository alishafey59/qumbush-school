import type { Db } from './db.js';

export interface AuditEntry {
  actorId?: string | null;
  actorRole?: string | null;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  details?: Record<string, unknown>;
  ip?: string | null;
}

/** يسجّل عملية إدارية حساسة. لا يُسجَّل أي كلمة مرور أو رمز سري هنا أبدًا. */
export async function logAudit(db: Db, entry: AuditEntry): Promise<void> {
  await db.query(
    `insert into audit_logs (actor_id, actor_role, action, entity_type, entity_id, details, ip)
     values ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
    [
      entry.actorId ?? null,
      entry.actorRole ?? null,
      entry.action,
      entry.entityType ?? null,
      entry.entityId ?? null,
      JSON.stringify(entry.details ?? {}),
      entry.ip ?? null
    ]
  );
}
