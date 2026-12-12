import { useSearchParams } from 'react-router-dom';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Toast, Select, Badge } from '../../components/ui';
import { api, ApiError } from '../../lib/api';
import { num, DAYS } from '../../lib/format';
import { absenceMessage, waLink } from '../../lib/wa';

interface Assignment { class_id: string; class_name: string; subject_id: string; subject_name: string }
interface Slot {
  id: string; class_id: string; class_name: string; subject_id: string; subject_name: string;
  period_no: number; starts_at: string; ends_at: string;
}
interface Ctx { date: string; time: string; dayOfWeek: number; slots: Slot[]; assignments: Assignment[]; current: Slot | null; next: Slot | null }
interface Row {
  id: string; full_name: string; student_code: string;
  status: string | null; session_no: number | null; phone: string | null; guardian_name: string | null;
}
interface SaveResult {
  saved: number; absent: number; notified: number; date: string; sessionNo: number;
  subject: string; className: string;
  absentStudents: { studentId: string; phone: string | null; guardianName: string | null }[];
}

const CYCLE = ['present', 'absent', 'late', 'excused'] as const;
const LABEL: Record<string, string> = { present: 'حاضر', absent: 'غائب', late: 'متأخر', excused: 'بعذر' };
const TONE: Record<string, string> = {
  present: 'bg-emerald-600 text-white border-emerald-600',
  absent: 'bg-red-600 text-white border-red-600',
  late: 'bg-amber-500 text-white border-amber-500',
  excused: 'bg-ink/60 text-white border-ink/60'
};

export default function TeacherAttendance() {
  const [ctx, setCtx] = useState<Ctx | null>(null);
  const [ctxError, setCtxError] = useState('');
  const [sp] = useSearchParams();
  const [classId, setClassId] = useState(sp.get('classId') ?? '');
  const [subjectId, setSubjectId] = useState(sp.get('subjectId') ?? '');
  const [sessionNo, setSessionNo] = useState(1);
  const [date, setDate] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<SaveResult | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'err' } | null>(null);

  const loadCtx = useCallback(async () => {
    setCtxError('');
    try {
      const data = await api.get<Ctx>('/teacher/attendance/context');
      setCtx(data);
      setDate((d) => d || data.date);
      if (data.current) {
        setClassId(data.current.class_id);
        setSubjectId(data.current.subject_id);
        setSessionNo(data.current.period_no);
      } else if (data.slots.length) {
        const s = data.slots[0];
        setClassId(s.class_id);
        setSubjectId(s.subject_id);
        setSessionNo(s.period_no);
      } else if (data.assignments.length) {
        // لا حصة اليوم في الجدول: ابدأ من أول إسناد بدل شاشة فاضية
        setClassId(data.assignments[0].class_id);
        setSubjectId(data.assignments[0].subject_id);
        setSessionNo(1);
      }
    } catch (e) {
      setCtxError(e instanceof ApiError ? e.message : 'تعذّر تحميل بيانات الحضور.');
    }
  }, []);

  useEffect(() => { void loadCtx(); }, [loadCtx]);

  const loadRoster = useCallback(async () => {
    if (!classId || !subjectId || !date) return;
    setLoading(true);
    setListError('');
    setResult(null);
    try {
      const data = await api.get<{ students: Row[] }>(
        `/teacher/attendance?classId=${classId}&subjectId=${subjectId}&date=${date}&sessionNo=${sessionNo}`
      );
      setRows(data.students);
      const next: Record<string, string> = {};
      for (const s of data.students) next[s.id] = s.status ?? 'present';
      setStatus(next);
    } catch (e) {
      setRows([]);
      setListError(e instanceof ApiError ? e.message : 'تعذّر تحميل قائمة الطلاب.');
    } finally {
      setLoading(false);
    }
  }, [classId, subjectId, date, sessionNo]);

  useEffect(() => { void loadRoster(); }, [loadRoster]);

  const assignmentOptions = useMemo(() => {
    if (!ctx) return [];
    const seen = new Set<string>();
    return ctx.assignments
      .filter((a) => {
        const k = `${a.class_id}|${a.subject_id}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .map((a) => ({ value: `${a.class_id}|${a.subject_id}`, label: `${a.subject_name} — فصل ${a.class_name}` }));
  }, [ctx]);

  const counts = useMemo(() => {
    const c = { present: 0, absent: 0, late: 0, excused: 0 } as Record<string, number>;
    for (const r of rows) c[status[r.id] ?? 'present'] = (c[status[r.id] ?? 'present'] ?? 0) + 1;
    return c;
  }, [rows, status]);

  const cycle = (id: string) => {
    setStatus((prev) => {
      const cur = prev[id] ?? 'present';
      const i = CYCLE.indexOf(cur as any);
      return { ...prev, [id]: CYCLE[(i + 1) % CYCLE.length] };
    });
    setResult(null);
  };

  const setAll = (v: string) => {
    setStatus(Object.fromEntries(rows.map((r) => [r.id, v])));
    setResult(null);
  };

  const save = async () => {
    if (!rows.length) return;
    setSaving(true);
    try {
      const data = await api.post<SaveResult>('/teacher/attendance', {
        classId, subjectId, date, sessionNo,
        entries: rows.map((r) => ({ studentId: r.id, status: status[r.id] ?? 'present' }))
      });
      setToast({ message: `تم حفظ حضور ${num(data.saved)} طالب — غياب ${num(data.absent)}`, tone: 'ok' });
      await loadRoster();
      // بعد إعادة تحميل القائمة (التي تُصفّر النتيجة) نعرض نتيجة الحفظ
      setResult(data);
    } catch (e) {
      setToast({ message: e instanceof ApiError ? e.message : 'تعذّر حفظ الحضور.', tone: 'err' });
    } finally {
      setSaving(false);
    }
  };

  if (ctxError) return <Layout title="تسجيل الحضور"><ErrorBox message={ctxError} onRetry={loadCtx} /></Layout>;
  if (!ctx) return <Layout title="تسجيل الحضور"><Spinner /></Layout>;

  const selectedSlot = ctx.slots.find((s) => s.class_id === classId && s.subject_id === subjectId);
  const absentNames = result
    ? result.absentStudents.map((a) => ({
        ...a,
        name: rows.find((r) => r.id === a.studentId)?.full_name ?? ''
      }))
    : [];

  return (
    <Layout title="تسجيل الحضور" subtitle={`${DAYS[ctx.dayOfWeek]} · ${ctx.time}`}>
      {toast && <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />}
      <div className="space-y-4">
        <Card className="card-pad">
          <SectionTitle
            title="الحصة"
            hint={ctx.current
              ? `الحصة الحالية: ${ctx.current.subject_name} — فصل ${ctx.current.class_name} (الحصة ${num(ctx.current.period_no)})`
              : ctx.next
                ? `الحصة القادمة: ${ctx.next.subject_name} — فصل ${ctx.next.class_name} الساعة ${ctx.next.starts_at.slice(0, 5)}`
                : 'لا توجد حصص لك في جدول اليوم'}
          />
          {!ctx.assignments.length ? (
            <EmptyState title="لا يوجد إسناد بعد" hint="تواصل مع إدارة المدرسة لإسناد المواد والفصول." />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="label">الفصل والمادة</label>
                <Select
                  value={classId && subjectId ? `${classId}|${subjectId}` : ''}
                  onChange={(v) => {
                    const [c, s] = v.split('|');
                    setClassId(c); setSubjectId(s);
                    const slot = ctx.slots.find((x) => x.class_id === c && x.subject_id === s);
                    if (slot) setSessionNo(slot.period_no);
                  }}
                  options={assignmentOptions}
                  placeholder="اختر"
                  ariaLabel="الفصل والمادة"
                />
              </div>
              <div>
                <label className="label">التاريخ</label>
                <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
              <div>
                <label className="label">الحصة</label>
                <Select
                  value={String(sessionNo)}
                  onChange={(v) => setSessionNo(Number(v))}
                  options={Array.from({ length: 8 }, (_, i) => ({ value: String(i + 1), label: `الحصة ${num(i + 1)}` }))}
                  ariaLabel="رقم الحصة"
                />
              </div>
              <div className="flex items-end">
                {selectedSlot && (
                  <div className="w-full rounded-xl bg-brand-50 px-3 py-2.5 text-[11px] font-bold text-brand-700">
                    {selectedSlot.subject_name} · {selectedSlot.starts_at.slice(0, 5)}–{selectedSlot.ends_at.slice(0, 5)}
                  </div>
                )}
              </div>
            </div>
          )}
        </Card>

        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-4 py-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge tone="bg-emerald-50 text-emerald-700">حاضر {num(counts.present)}</Badge>
              <Badge tone="bg-red-50 text-red-700">غائب {num(counts.absent)}</Badge>
              {counts.late > 0 && <Badge tone="bg-amber-50 text-amber-700">متأخر {num(counts.late)}</Badge>}
              {counts.excused > 0 && <Badge tone="bg-ink/5 text-ink/60">بعذر {num(counts.excused)}</Badge>}
            </div>
            <div className="flex items-center gap-2">
              <button className="btn-ghost !px-3 !py-1.5 !text-xs" onClick={() => setAll('present')}>الكل حاضر</button>
              <button className="btn-ghost !px-3 !py-1.5 !text-xs" onClick={() => setAll('absent')}>الكل غائب</button>
            </div>
          </div>

          {loading ? <div className="p-6"><Spinner /></div>
            : listError ? <div className="p-4"><ErrorBox message={listError} onRetry={loadRoster} /></div>
            : !rows.length ? <div className="p-6"><EmptyState title="لا يوجد طلاب في هذا الفصل" /></div>
            : (
              <>
                <p className="px-4 pt-3 text-[11px] text-ink/45">
                  الكل حاضر افتراضيًا. اضغط على حالة الطالب لتغييرها: حاضر ← غائب ← متأخر ← بعذر.
                </p>
                <ul className="divide-y divide-line/60">
                  {rows.map((s) => {
                    const st = status[s.id] ?? 'present';
                    return (
                      <li key={s.id} className="flex items-center gap-3 px-4 py-2.5">
                        <button
                          onClick={() => cycle(s.id)}
                          aria-label={`حالة ${s.full_name}: ${LABEL[st]}`}
                          className={`min-w-[74px] shrink-0 rounded-xl border px-3 py-2 text-xs font-extrabold transition active:scale-95 ${TONE[st]}`}
                        >
                          {LABEL[st]}
                        </button>
                        <div className="min-w-0 flex-1 text-right">
                          <div className="truncate text-sm font-bold">{s.full_name}</div>
                          <div className="text-[11px] text-ink/40" dir="ltr">{s.student_code}</div>
                        </div>
                        {s.status && (
                          <span className="shrink-0 rounded-lg bg-paper px-2 py-1 text-[10px] font-bold text-ink/40">محفوظ</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
        </Card>

        {rows.length > 0 && (
          <div className="sticky bottom-16 z-20 lg:bottom-4">
            <div className="card flex items-center justify-between gap-3 p-3 shadow-pop">
              <div className="text-xs text-ink/50">
                {num(rows.length)} طالب · {num(counts.absent)} غائب
              </div>
              <button className="btn-primary" onClick={save} disabled={saving}>
                {saving ? 'جارٍ الحفظ…' : 'حفظ الحضور'}
              </button>
            </div>
          </div>
        )}

        {result && result.absent > 0 && (
          <Card className="card-pad">
            <SectionTitle
              title="إبلاغ أولياء الأمور"
              hint={result.notified > 0
                ? `تم إرسال ${num(result.notified)} إشعار داخل التطبيق. الواتساب يفتح برسالة جاهزة.`
                : 'الحضور محفوظ مسبقًا، فلا إشعارات جديدة. الواتساب يفتح برسالة جاهزة.'}
            />
            <ul className="space-y-2">
              {absentNames.map((a) => {
                const msg = absenceMessage(a.name, result.subject, result.date);
                const link = waLink(a.phone, msg);
                return (
                  <li key={a.studentId} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line/70 px-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-bold">{a.name}</div>
                      <div className="text-[11px] text-ink/45">
                        {a.guardianName ? `${a.guardianName} · ` : ''}
                        <span dir="ltr">{a.phone ?? 'لا يوجد رقم مسجّل'}</span>
                      </div>
                    </div>
                    {link ? (
                      <a href={link} target="_blank" rel="noreferrer" className="btn-ghost !px-3 !py-1.5 !text-xs">
                        إرسال واتساب
                      </a>
                    ) : (
                      <span className="text-[11px] font-bold text-red-600">لا يوجد رقم — أضِفه من ملف الطالب</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </div>
    </Layout>
  );
}
