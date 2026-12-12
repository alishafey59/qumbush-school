import type { Db } from './db.js';
import { getSettings } from './settings.js';
import { queueAbsenceNotice } from './pending.js';

export interface DailyRow {
  id: string;
  full_name: string;
  student_code: string;
  status: string | null;
  note: string | null;
  recorded_at: string | null;
}

/** دفتر الحضور اليومي لفصل في يوم واحد. الكل حاضر افتراضيًا لو مفيش تسجيل. */
export async function dailyRoster(db: Db, classId: string, date: string): Promise<DailyRow[]> {
  const r = await db.query(
    `select s.id, p.full_name, s.student_code,
            d.status, d.note, d.recorded_at
       from enrollments e
       join students s on s.id = e.student_id
       join profiles p on p.id = s.profile_id
       left join daily_attendance d on d.student_id = s.id and d.attendance_date = $2
      where e.class_id = $1 and e.status = 'active' and s.status = 'active'
      order by p.full_name`,
    [classId, date]
  );
  return r.rows as DailyRow[];
}

/** يحفظ الدفتر اليومي، ويرجّع الغائبين الجدد (اللي اتغيروا لغياب في الحفظ ده). */
export async function saveDaily(
  db: Db,
  classId: string,
  date: string,
  entries: { studentId: string; status: string; note?: string | null }[],
  actorId: string
): Promise<{ saved: number; absent: number; newlyAbsent: string[]; queued: string[] }> {
  const newlyAbsent: string[] = [];
  await db.tx(async (tx) => {
    const before = await tx.query(
      `select student_id, status from daily_attendance
        where attendance_date = $1 and student_id = any($2::uuid[])`,
      [date, entries.map((e) => e.studentId)]
    );
    const prev = new Map(before.rows.map((x: any) => [x.student_id, x.status]));
    for (const e of entries) {
      if (e.status === 'absent' && prev.get(e.studentId) !== 'absent') newlyAbsent.push(e.studentId);
      await tx.query(
        `insert into daily_attendance (class_id, student_id, attendance_date, status, note, recorded_by)
         values ($1,$2,$3,$4,$5,$6)
         on conflict (student_id, attendance_date)
         do update set status = excluded.status, note = excluded.note,
                       updated_by = excluded.recorded_by, updated_at = now()`,
        [classId, e.studentId, date, e.status, e.note ?? null, actorId]
      );
    }
  });
  // بعد نجاح الحفظ فقط: تجهيز رسالة الغياب لو الطالب وصل حد الأيام
  const settings = await getSettings(db);
  const threshold = Number(settings.absence_threshold ?? 3);
  const queued: string[] = [];
  for (const id of newlyAbsent) {
    const created = await queueAbsenceNotice(db, id, threshold);
    if (created) queued.push(created);
  }
  return {
    saved: entries.length,
    absent: entries.filter((e) => e.status === 'absent').length,
    newlyAbsent,
    queued
  };
}
