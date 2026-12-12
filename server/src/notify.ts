import type { Db } from './db.js';

export async function notify(
  db: Db,
  profileIds: (string | null | undefined)[],
  n: { type: string; title: string; body?: string; link?: string }
) {
  const ids = [...new Set(profileIds.filter(Boolean) as string[])];
  if (!ids.length) return;
  const rows: string[] = [];
  const params: any[] = [];
  ids.forEach((id, i) => {
    const b = i * 5;
    rows.push(`($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5})`);
    params.push(id, n.type, n.title, n.body ?? null, n.link ?? null);
  });
  await db.query(
    `insert into notifications (profile_id, type, title, body, link) values ${rows.join(',')}`,
    params
  );
}

/** يرسل إشعارًا لأولياء أمور مجموعة طلاب. */
export async function notifyGuardiansOf(db: Db, studentIds: string[], n: { type: string; title: string; body?: string; link?: string }) {
  if (!studentIds.length) return;
  const r = await db.query(
    `select distinct g.profile_id from guardian_students gs join guardians g on g.id = gs.guardian_id
      where gs.student_id = any($1::uuid[])`,
    [studentIds]
  );
  await notify(db, r.rows.map((x: any) => x.profile_id), n);
}

export async function notifyStudentsOf(db: Db, studentIds: string[], n: { type: string; title: string; body?: string; link?: string }) {
  if (!studentIds.length) return;
  const r = await db.query(`select profile_id from students where id = any($1::uuid[])`, [studentIds]);
  await notify(db, r.rows.map((x: any) => x.profile_id), n);
}
