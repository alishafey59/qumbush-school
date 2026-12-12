import { num } from '../lib/format';

export interface ComponentResult { component_id: string | null; name: string; weight: number; obtained: number; possible: number; percent: number | null; exams: number }
export interface SubjectResult {
  subject_id: string; subject_name: string; subject_total: number;
  obtained_marks: number | null; percent: number | null; grade: string;
  components: ComponentResult[]; final: boolean; note: string | null;
}
export interface StudentResult {
  student_id: string; full_name: string; student_code: string;
  subjects: SubjectResult[]; total_obtained: number; total_possible: number;
  percent: number | null; grade: string; rank?: number | null;
}
export interface ClassInfo { id: string; name: string; grade_level: number; academic_year: string | null }

/**
 * ورقة نتيجة الطالب — تُطبع وتُسلّم لولي الأمر، فكل رقم فيها لازم يكون مفهومًا
 * وحده: المادة ناقصة بتظهر «غير مكتملة» مش صفر، والترتيب ما يظهرش لو مش متاح.
 */
export interface SchoolHeader { name: string; address: string; phone: string }

export function ResultSheet({ student, term, klass, rank, rankAvailable, classSize, incompleteCount = 0, printedAt, school }: {
  student: StudentResult;
  term: { id: string; name: string } | null;
  klass: ClassInfo | null;
  rank: number | null;
  rankAvailable: boolean;
  classSize: number;
  incompleteCount?: number;
  printedAt: string;
  school?: SchoolHeader | null;
}) {
  const compNames: string[] = [];
  for (const sub of student.subjects) {
    for (const c of sub.components) if (!compNames.includes(c.name)) compNames.push(c.name);
  }
  const hasComps = student.subjects.some((sub) => sub.components.some((c) => c.component_id));
  // لو مادة واحدة ناقصة، المجموع الكلي كمان ناقص: ورقة بتقول «غير مكتملة» فوق
  // ومجموع برقم وتحته تقدير تحتها = ورقة بتتناقض مع نفسها.
  const allFinal = student.subjects.length > 0 && student.subjects.every((sub) => sub.final);
  const printed = new Date(printedAt).toLocaleDateString('ar-EG', { year: 'numeric', month: '2-digit', day: '2-digit' });

  return (
    <div className="result-sheet">
      <div className="border-b border-line pb-3 text-center">
        <div className="text-lg font-extrabold">{school?.name || 'مدرسة قمبش الثانوية المشتركة'}</div>
        {(school?.address || school?.phone) && (
          <div className="mt-1 text-[11px] text-ink/60">
            {school?.address}
            {school?.address && school?.phone ? ' · ' : ''}
            {school?.phone && <span dir="ltr">{school.phone}</span>}
          </div>
        )}
        <div className="mt-1 text-sm font-bold">بيان درجات الطالب — {term?.name ?? 'الترم الحالي'}</div>
      </div>

      <div className="mt-4 grid gap-2 text-sm sm:grid-cols-3">
        <div><span className="text-ink/50">الطالب: </span><span className="font-extrabold">{student.full_name}</span></div>
        <div className="print:hidden"><span className="text-ink/50">الكود: </span><span dir="ltr" className="whitespace-nowrap font-bold">{student.student_code}</span></div>
        <div><span className="text-ink/50">الفصل: </span><span className="font-bold">{klass?.name ?? '—'}</span></div>
        <div><span className="text-ink/50">العام الدراسي: </span><span className="font-bold">{klass?.academic_year ?? '—'}</span></div>
        <div><span className="text-ink/50">الترم: </span><span className="font-bold">{term?.name ?? '—'}</span></div>
        <div>
          <span className="text-ink/50">الترتيب: </span>
          {rankAvailable && rank
            ? <span className="font-extrabold">{num(rank)} من {num(classSize)}</span>
            : <span className="font-bold text-amber-800">بيتحسب بعد اكتمال النتائج</span>}
        </div>
      </div>

      {rankAvailable && incompleteCount > 0 && (
        <div className="mt-2 text-[11px] text-ink/55">
          {incompleteCount === 1
            ? 'طالب واحد لسه نتيجته ما اكتملتش، فالترتيب محسوب على المكتملين.'
            : `${num(incompleteCount)} طلاب لسه نتايجهم ما اكتملتش، فالترتيب محسوب على المكتملين.`}
        </div>
      )}

      <table className="mt-4 w-full text-sm">
        <thead>
          <tr className="table-head text-right">
            <th className="px-2 py-2">المادة</th>
            {hasComps
              ? compNames.map((n) => <th key={n} className="w-28 px-2 py-2">{n}</th>)
              : <th className="w-32 px-2 py-2">الدرجة</th>}
            {hasComps && <th className="w-32 px-2 py-2">المجموع</th>}
            <th className="w-24 px-2 py-2">التقدير</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line/70">
          {student.subjects.map((s) => (
            <tr key={s.subject_id}>
              <td className="px-2 py-2 font-bold">
                {s.subject_name}
                <span className="ms-1 text-[10px] font-bold text-ink/40">/ {num(s.subject_total)}</span>
                {!s.final && <span className="ms-1 text-[10px] font-bold text-amber-700">(غير مكتملة)</span>}
              </td>
              {hasComps
                ? compNames.map((n) => {
                    const c = s.components.find((x) => x.name === n);
                    return (
                      <td key={n} className={`px-2 py-2 tabular-nums ${s.final ? '' : 'text-amber-700'}`}>
                        {!c || c.possible === 0 ? <span className="text-ink/35">—</span> : num(c.obtained)}
                        {c && c.possible > 0 && <span className="text-[10px] text-ink/40"> / {num(c.possible)}</span>}
                      </td>
                    );
                  })
                : (
                  <td className={`px-2 py-2 tabular-nums ${s.final ? '' : 'text-amber-700'}`}>
                    {s.obtained_marks == null ? <span className="text-ink/35">—</span> : num(s.obtained_marks)}
                    <span className="text-[10px] text-ink/40"> / {num(s.subject_total)}</span>
                    {!s.final && <span className="ms-1 text-[10px] font-bold">(جزئي)</span>}
                  </td>
                )}
              {hasComps && (
                <td className="px-2 py-2 font-extrabold tabular-nums">
                  {s.final ? (s.obtained_marks == null ? '—' : num(s.obtained_marks)) : 'غير مكتملة'}
                </td>
              )}
              <td className="px-2 py-2">{s.final ? s.grade : '—'}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-line font-extrabold">
            <td className="px-2 py-2">المجموع الكلي</td>
            <td className="px-2 py-2" colSpan={hasComps ? Math.max(1, compNames.length) : 1} />
            {hasComps && <td className="px-2 py-2" />}
            <td className="px-2 py-2 tabular-nums">
              {allFinal
                ? `${num(student.total_obtained)} / ${num(student.total_possible)}`
                : 'غير مكتمل'}
            </td>
            <td className="px-2 py-2">{allFinal ? student.grade : '—'}</td>
          </tr>
        </tfoot>
      </table>

      <div className="mt-3 text-[11px] text-ink/50">طُبعت في <span dir="ltr" className="whitespace-nowrap">{printed}</span></div>

      <div className="mt-8 flex items-end justify-between gap-4 text-[11px] text-ink/60">
        <span>مدرس الفصل: ______________</span>
        <span>مدير المدرسة: ______________</span>
      </div>

      <div className="mt-6 rounded-xl border border-dashed border-line px-3 py-2 text-[11px] text-ink/60">
        <div className="font-bold">إقرار الاستلام</div>
        <div className="mt-3 flex flex-wrap items-end justify-between gap-4">
          <span>اسم المستلم: ______________________________</span>
          <span>التوقيع: ________________</span>
          <span>التاريخ: ____ / ____ / ________</span>
        </div>
      </div>
    </div>
  );
}
