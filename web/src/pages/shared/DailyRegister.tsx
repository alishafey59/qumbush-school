import { useCallback, useEffect, useMemo, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Toast, Select, Badge } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { api, ApiError } from '../../lib/api';
import { num } from '../../lib/format';

interface Row { id: string; full_name: string; student_code: string; status: string | null; note: string | null }
interface SaveResult { saved: number; absent: number; newlyAbsent: number; date: string }

const CYCLE = ['present', 'absent', 'late', 'excused'] as const;
const LABEL: Record<string, string> = { present: 'حاضر', absent: 'غائب', late: 'متأخر', excused: 'بعذر' };
const TONE: Record<string, string> = {
  present: 'bg-emerald-600 text-white border-emerald-600',
  absent: 'bg-red-600 text-white border-red-600',
  late: 'bg-amber-500 text-white border-amber-500',
  excused: 'bg-ink/60 text-white border-ink/60'
};

export default function DailyRegister() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const base = isAdmin ? '/admin' : '/teacher';

  const [classes, setClasses] = useState<{ id: string; name: string }[]>([]);
  const [classId, setClassId] = useState('');
  const [date, setDate] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<SaveResult | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'err' } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        if (isAdmin) {
          const r = await api.get<{ classes: { id: string; name: string }[] }>('/admin/classes');
          if (!cancelled) {
            setClasses(r.classes);
            setClassId((c) => c || r.classes[0]?.id || '');
          }
        } else {
          const r = await api.get<{ classes: { id: string; name: string }[] }>('/teacher/dashboard');
          if (!cancelled) {
            setClasses(r.classes);
            setClassId((c) => c || r.classes[0]?.id || '');
          }
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof ApiError ? e.message : 'تعذّر تحميل الفصول.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [isAdmin]);

  const loadRoster = useCallback(async () => {
    if (!classId || !date) return;
    setLoading(true);
    setError('');
    setResult(null);
    try {
      const r = await api.get<{ students: Row[] }>(`${base}/daily?classId=${classId}&date=${date}`);
      setRows(r.students);
      const next: Record<string, string> = {};
      for (const s of r.students) next[s.id] = s.status ?? 'present';
      setStatus(next);
    } catch (e) {
      setRows([]);
      setError(e instanceof ApiError ? e.message : 'تعذّر تحميل الدفتر.');
    } finally {
      setLoading(false);
    }
  }, [base, classId, date]);

  useEffect(() => { void loadRoster(); }, [loadRoster]);

  useEffect(() => {
    if (!date) setDate(new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }));
  }, [date]);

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

  const save = async () => {
    if (!rows.length) return;
    setSaving(true);
    try {
      const r = await api.post<SaveResult>(`${base}/daily`, {
        classId, date,
        entries: rows.map((x) => ({ studentId: x.id, status: status[x.id] ?? 'present' }))
      });
      setToast({ message: `تم حفظ دفتر ${date} — غياب ${num(r.absent)}`, tone: 'ok' });
      await loadRoster();
      setResult(r);
    } catch (e) {
      setToast({ message: e instanceof ApiError ? e.message : 'تعذّر الحفظ.', tone: 'err' });
    } finally {
      setSaving(false);
    }
  };

  const classOptions = classes.map((c) => ({ value: c.id, label: `فصل ${c.name}` }));

  if (loading && !classes.length) return <Layout title="دفتر الحضور اليومي"><Spinner /></Layout>;
  if (error && !rows.length) return <Layout title="دفتر الحضور اليومي"><ErrorBox message={error} onRetry={loadRoster} /></Layout>;

  return (
    <Layout title="دفتر الحضور اليومي" subtitle="غياب اليوم لكل فصل — منفصل عن حضور الحصة بالمادة">
      {toast && <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />}
      <div className="space-y-4">
        <Card className="card-pad">
          <SectionTitle title="الفصل واليوم" hint="الغياب في مصر بالأيام، والدفتر ده هو اللي بيتسلّم للإدارة." />
          {!classes.length ? <EmptyState title="لا توجد فصول مسندة إليك" /> : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label">الفصل</label>
                <Select value={classId} onChange={setClassId} options={classOptions} ariaLabel="الفصل" />
              </div>
              <div>
                <label className="label">التاريخ</label>
                <input type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
          )}
        </Card>

        {rows.length > 0 && (
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line/70 px-4 py-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone="bg-emerald-50 text-emerald-700">حاضر {num(counts.present)}</Badge>
                <Badge tone="bg-red-50 text-red-700">غائب {num(counts.absent)}</Badge>
                {counts.late > 0 && <Badge tone="bg-amber-50 text-amber-700">متأخر {num(counts.late)}</Badge>}
                {counts.excused > 0 && <Badge tone="bg-ink/5 text-ink/60">بعذر {num(counts.excused)}</Badge>}
              </div>
              <button className="btn-ghost !px-3 !py-1.5 !text-xs" onClick={() => setStatus(Object.fromEntries(rows.map((r) => [r.id, 'present'])))}>
                الكل حاضر
              </button>
            </div>
            <p className="px-4 pt-3 text-[11px] text-ink/45">الكل حاضر افتراضيًا. اضغط على الحالة لتغييرها: حاضر ← غائب ← متأخر ← بعذر.</p>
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
                    {s.status && <span className="shrink-0 rounded-lg bg-paper px-2 py-1 text-[10px] font-bold text-ink/40">محفوظ</span>}
                  </li>
                );
              })}
            </ul>
          </Card>
        )}

        {rows.length > 0 && (
          <div className="sticky bottom-16 z-20 lg:bottom-4">
            <div className="card flex items-center justify-between gap-3 p-3 shadow-pop">
              <span className="text-xs text-ink/50">
                {result ? `آخر حفظ: غياب ${num(result.absent)}` : `${num(rows.length)} طالب · ${num(counts.absent)} غائب`}
              </span>
              <button className="btn-primary" onClick={save} disabled={saving}>{saving ? 'جارٍ الحفظ…' : 'حفظ الدفتر'}</button>
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
}
