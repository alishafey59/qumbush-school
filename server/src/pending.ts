import type { Db } from './db.js';

/**
 * طابور رسائل أولياء الأمور.
 *
 * لا يُرسل أي شيء من السيرفر. النظام يجهّز النص العربي كاملًا ويحفظه،
 * والمدير يفتحه ويضغط «إرسال واتساب» فيفتح wa.me من رقمه هو.
 *
 * السبب: WhatsApp Business API محتاج حساب Meta وكارت دفع، ومفيش أي طريقة
 * ملتوية (scraping أو مكتبات غير رسمية) هتتعمل هنا.
 *
 * لو جالنا تمويل: تُستبدل واجهة الإرسال بـWhatsApp Cloud API، وتُقرأ نفس الصفوف
 * من (phone, body, kind, dedupe_key) — الجدول جاهز لكده من غير إعادة كتابة.
 */

export interface PendingRow {
  id: string;
  student_id: string;
  full_name: string;
  student_code: string;
  class_name: string | null;
  phone: string;
  kind: 'absence' | 'term_result';
  body: string;
  dedupe_key: string;
  created_at: string;
  sent_at: string | null;
  sent_by_name: string | null;
}

/** يحوّل رقمًا مصريًا إلى صيغة دولية يقبلها wa.me (نفس قاعدة الواجهة). */
export function toWaPhone(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let d = String(phone).replace(/[^\d]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (!d.startsWith('20')) {
    if (d.startsWith('0')) d = '20' + d.slice(1);
    else if (d.length === 10 && d.startsWith('1')) d = '20' + d;
  }
  return d.length >= 11 && d.length <= 15 ? d : null;
}

/** صيغة الموبايل المصري: 01[0125] + ٨ أرقام. */
export const EGYPT_MOBILE = /^01[0125]\d{8}$/;

export function normalizePhone(raw: string): string {
  return String(raw).replace(/[\s\-()]/g, '').replace(/^\+?20/, '0');
}

function prettyDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** يجهّز رسالة الغياب لو الطالب وصل حد الأيام، ويرجّع الصف الجديد أو null. */
export async function queueAbsenceNotice(db: Db, studentId: string, threshold: number): Promise<string | null> {
  const dates = await db.query<{ d: string }>(
    `select distinct d::text as d from (
        select attendance_date as d from daily_attendance where student_id = $1 and status = 'absent'
        union
        select attendance_date as d from attendance where student_id = $1 and status = 'absent'
     ) x order by d`,
    [studentId]
  );
  const absentDates = dates.rows.map((r) => r.d);
  if (absentDates.length < threshold) return null;

  const info = await db.query(
    `select full_name, class_name, phone, guardian_profile_id from student_message_target($1)`,
    [studentId]
  );
  const row = info.rows[0];
  if (!row) return null;
  const local = normalizePhone(row.phone ?? '');
  if (!EGYPT_MOBILE.test(local)) return null;
  const phone = toWaPhone(local)!;   // يُحفظ بصيغة دولية: جاهز لـwa.me ولـCloud API لاحقًا

  const key = `absence:${studentId}:${threshold}`;
  const body =
    `السلام عليكم،\nنحيط سيادتكم بأن الطالب/ـة ${row.full_name}` +
    `${row.class_name ? ` (فصل ${row.class_name})` : ''} تجاوز حد الغياب: ` +
    `${absentDates.length} أيام.\nتواريخ الغياب: ${absentDates.map(prettyDate).join('، ')}.\n` +
    'نرجو التواصل مع إدارة المدرسة.\nمدرسة قمبش الثانوية المشتركة';

  const ins = await db.query(
    `select enqueue_guardian_message($1,$2,$3,'absence',$4,$5,null) as id`,
    [studentId, row.guardian_profile_id ?? null, phone, body, key]
  );
  return ins.rows[0]?.id ?? null;
}

/** يجهّز رسائل نتيجة الترم لكل طالب عنده نتيجة منشورة. يرجّع عدد الصفوف الجديدة. */
export async function queueTermResults(db: Db, classId: string, termId?: string | null): Promise<number> {
  const { termResults } = await import('./results.js');
  const data = await termResults(db, classId, termId);
  if (!data.term) return 0;
  let created = 0;
  for (const st of data.students) {
    const graded = st.subjects.filter((s) => s.percent != null);
    if (!graded.length) continue;
    const info = await db.query(
      `select full_name, class_name, phone, guardian_profile_id from student_message_target($1)`,
      [st.student_id]
    );
    const row = info.rows[0];
    const local = normalizePhone(row?.phone ?? '');
    if (!EGYPT_MOBILE.test(local)) continue;
    const phone = toWaPhone(local)!;
    const lines = graded.map((s) => `• ${s.subject_name}: ${s.obtained_marks ?? '—'} من ${s.subject_total} (${s.grade})`);
    const body =
      `السلام عليكم،\nنتيجة ${row.full_name} — ${data.term.name}:\n${lines.join('\n')}\n` +
      `المجموع: ${st.total_obtained} من ${st.total_possible} — التقدير: ${st.grade}\n` +
      'مدرسة قمبش الثانوية المشتركة';
    const ins = await db.query(
      `select enqueue_guardian_message($1,$2,$3,'term_result',$4,$5,$6) as id`,
      [st.student_id, row?.guardian_profile_id ?? null, phone, body, `result:${st.student_id}:${data.term.id}`, data.term.id]
    );
    if (ins.rows[0]) created++;
  }
  return created;
}

export async function listPending(db: Db, onlyOpen: boolean): Promise<PendingRow[]> {
  const r = await db.query(
    `select pn.id, pn.student_id, p.full_name, s.student_code, c.name as class_name,
            pn.phone, pn.kind, pn.body, pn.dedupe_key, pn.created_at, pn.sent_at,
            sp.full_name as sent_by_name
       from pending_notifications pn
       join students s on s.id = pn.student_id
       join profiles p on p.id = s.profile_id
       left join enrollments e on e.student_id = s.id and e.status='active'
       left join classes c on c.id = e.class_id
       left join profiles sp on sp.id = pn.sent_by
      where ($1 = false or pn.sent_at is null)
      order by pn.sent_at nulls first, pn.created_at desc
      limit 300`,
    [onlyOpen]
  );
  return r.rows as PendingRow[];
}
