/**
 * استيراد درجات امتحان من ملف إكسل.
 *
 * القواعد (كلها من طلب المدرسة):
 *  - الأعمدة تتطابق بالاسم مش بالترتيب، وأي عمود زيادة أو ناقص = رفض الملف.
 *  - أرقام عربية (٠١٢٣٤٥٦٧٨٩) وتفريق عشري عربي (٫) بيتحوّلوا.
 *  - «غ» أو «غائب» = غياب، مش صفر.
 *  - خانة فاضية = **متلمسهاش** (مش صفر). الفرق بين «لسه ما صححتش» و«صفر» فرق ورقة ظلم.
 *  - صفر كتابة لو فيه أي خطأ: المعاينة الأول، وبعدها الكتابة كلها في معاملة واحدة.
 *  - رفع تاني لنفس الملف = تحديث لنفس الصفوف، مش تكرار.
 */
import * as XLSX from 'xlsx';
import type { Db } from './db.js';
import { badRequest } from './http.js';

export const TEMPLATE_HEADERS = ['كود الطالب', 'اسم الطالب', 'الدرجة', 'ملاحظة'] as const;

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
/** يوحّد الأرقام والفواصل العربية، ويقصّ المسافات. */
export function normalizeCell(raw: unknown): string {
  if (raw == null) return '';
  let s = String(raw).trim();
  s = s.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
  s = s.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  s = s.replace(/٫/g, '.').replace(/[،,]/g, '.');
  return s.trim();
}

const ABSENT = /^(غ|غائب|غائبة|غياب|absent)$/i;

export interface ImportRowError { row: number; code: string; name: string; reason: string }
export interface ImportPreview {
  totalRows: number;
  valid: number;
  errors: ImportRowError[];
  create: number;
  update: number;
  absent: number;
  untouched: number;
}

export interface ParsedGrade { studentId: string; code: string; name: string; score: number | null; absent: boolean; note: string | null; empty: boolean }

export function parseWorkbook(buf: Buffer, students: { student_id: string; student_code: string; full_name: string }[], maxScore: number) {
  const wb = XLSX.read(buf, { type: 'buffer' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) throw badRequest('الملف مفيهوش أي ورقة', 'empty_file');
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sheetName], { defval: '' });
  if (!rows.length) throw badRequest('الملف مفيهوش صفوف بيانات', 'empty_file');

  const headers = Object.keys(rows[0]).map((h) => normalizeCell(h));
  const required = ['كود الطالب', 'الدرجة'];
  const missing = required.filter((h) => !headers.includes(h));
  if (missing.length) {
    throw badRequest(`الملف ناقص أعمدة: ${missing.join('، ')}. نزّل القالب من نفس الصفحة واستخدمه.`, 'missing_columns');
  }
  const extra = headers.filter((h) => !TEMPLATE_HEADERS.includes(h as any));
  if (extra.length) {
    throw badRequest(`فيه أعمدة مش معروفة: ${extra.join('، ')}. الأعمدة المسموحة: ${TEMPLATE_HEADERS.join('، ')}.`, 'unknown_columns');
  }

  const byCode = new Map(students.map((s) => [s.student_code.toUpperCase(), s]));
  const errors: ImportRowError[] = [];
  const parsed: ParsedGrade[] = [];

  rows.forEach((raw, i) => {
    const rowNo = i + 2; // +1 لرأس الأعمدة، +1 لأن الإكسل يبدأ من 1
    const code = normalizeCell(raw['كود الطالب']).toUpperCase();
    const name = normalizeCell(raw['اسم الطالب']);
    const scoreRaw = normalizeCell(raw['الدرجة']);
    const note = normalizeCell(raw['ملاحظة']) || null;
    if (!code && !scoreRaw) return; // صف فاضي تمامًا: يتجاهل

    const st = byCode.get(code);
    if (!code) { errors.push({ row: rowNo, code: '', name, reason: 'كود الطالب فاضي' }); return; }
    if (!st) { errors.push({ row: rowNo, code, name, reason: 'الكود مش موجود في فصل هذا الامتحان' }); return; }

    const empty = scoreRaw === '';
    const absent = !empty && ABSENT.test(scoreRaw);
    let score: number | null = null;
    if (!empty && !absent) {
      const num = Number(scoreRaw);
      if (!Number.isFinite(num)) { errors.push({ row: rowNo, code, name: st.full_name, reason: `الدرجة «${scoreRaw}» مش رقم` }); return; }
      if (num < 0) { errors.push({ row: rowNo, code, name: st.full_name, reason: 'الدرجة سالبة' }); return; }
      if (num > maxScore) { errors.push({ row: rowNo, code, name: st.full_name, reason: `الدرجة ${num} أكبر من النهاية العظمى ${maxScore}` }); return; }
      score = num;
    }
    parsed.push({ studentId: st.student_id, code, name: st.full_name, score, absent, note, empty });
  });

  return { parsed, errors };
}

/** يكتب الدرجات في معاملة واحدة. بيرجّع عدد المُنشأ والمُحدَّث. */
export async function applyImport(
  db: Db,
  examId: string,
  rows: ParsedGrade[],
  actorId: string
): Promise<{ created: number; updated: number; absent: number; untouched: number }> {
  return db.tx(async (tx) => {
    let created = 0, updated = 0, absent = 0, untouched = 0;
    for (const r of rows) {
      if (r.empty) { untouched++; continue; }
      const existing = await tx.query(`select id from grades where exam_id = $1 and student_id = $2`, [examId, r.studentId]);
      if (r.absent) absent++;
      if (existing.rows[0]) {
        await tx.query(
          `update grades set score = $2, review_note = $3 where id = $1`,
          [existing.rows[0].id, r.absent ? null : r.score, r.absent ? 'غائب' : r.note]
        );
        updated++;
      } else {
        await tx.query(
          `insert into grades (exam_id, student_id, score, status, entered_by, review_note)
           values ($1,$2,$3,'draft',$4,$5)`,
          [examId, r.studentId, r.absent ? null : r.score, actorId, r.absent ? 'غائب' : r.note]
        );
        created++;
      }
    }
    return { created, updated, absent, untouched };
  });
}

export function buildTemplate(students: { student_code: string; full_name: string }[]): Buffer {
  const data = students.map((s) => ({ 'كود الطالب': s.student_code, 'اسم الطالب': s.full_name, 'الدرجة': '', 'ملاحظة': '' }));
  const ws = XLSX.utils.json_to_sheet(data, { header: [...TEMPLATE_HEADERS] });
  ws['!cols'] = [{ wch: 18 }, { wch: 32 }, { wch: 10 }, { wch: 24 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'الدرجات');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
