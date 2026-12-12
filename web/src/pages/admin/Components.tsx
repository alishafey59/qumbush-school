import { useCallback, useEffect, useMemo, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, Toast, Select, Field, Badge } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api, ApiError } from '../../lib/api';
import { num } from '../../lib/format';

interface Row { name: string; weight: string }
interface Resp { term: { id: string; name: string }; components: { id: string; name: string; weight: number }[]; total: number }

const DEFAULT_ROWS: Row[] = [{ name: 'أعمال السنة', weight: '40' }, { name: 'امتحان الترم', weight: '60' }];

export default function AdminComponents() {
  const lists = useFetch<{ subjects: { id: string; name: string; code: string }[] }>('/admin/classes');
  const [subjectId, setSubjectId] = useState('');
  const [rows, setRows] = useState<Row[]>(DEFAULT_ROWS);
  const [saved, setSaved] = useState<Resp | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'err' } | null>(null);

  const subjectOptions = useMemo(
    () => (lists.data?.subjects ?? []).map((s) => ({ value: s.id, label: s.name })), [lists.data]);

  useEffect(() => {
    if (!subjectId && lists.data?.subjects.length) setSubjectId(lists.data.subjects[0].id);
  }, [subjectId, lists.data]);

  const load = useCallback(async () => {
    if (!subjectId) return;
    setLoading(true);
    try {
      const r = await api.get<Resp>(`/admin/components?subjectId=${subjectId}`);
      setSaved(r);
      setRows(r.components.length
        ? r.components.map((c) => ({ name: c.name, weight: String(c.weight) }))
        : DEFAULT_ROWS);
    } catch (e) {
      setToast({ message: e instanceof ApiError ? e.message : 'تعذّر تحميل المكوّنات.', tone: 'err' });
    } finally {
      setLoading(false);
    }
  }, [subjectId]);

  useEffect(() => { void load(); }, [load]);

  const total = rows.reduce((a, r) => a + (Number(r.weight) || 0), 0);
  const diff = Math.round((100 - total) * 100) / 100;
  const ok = Math.abs(total - 100) < 0.01 && rows.every((r) => r.name.trim().length >= 2 && Number(r.weight) > 0);

  const save = async () => {
    if (!ok) {
      setToast({
        message: diff > 0 ? `ناقص ${num(diff)}٪ للوصول إلى ١٠٠٪` : `زايد ${num(Math.abs(diff))}٪ عن ١٠٠٪`,
        tone: 'err'
      });
      return;
    }
    setBusy(true);
    try {
      await api.put('/admin/components', {
        subjectId,
        components: rows.map((r) => ({ name: r.name.trim(), weight: Number(r.weight) }))
      });
      setToast({ message: 'تم حفظ المكوّنات', tone: 'ok' });
      await load();
    } catch (e) {
      setToast({ message: e instanceof ApiError ? e.message : 'تعذّر الحفظ.', tone: 'err' });
    } finally {
      setBusy(false);
    }
  };

  const applyDefaults = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ subjects: number }>('/admin/components/defaults');
      setToast({
        message: r.subjects > 0
          ? `تم تطبيق ٤٠٪ أعمال سنة + ٦٠٪ امتحان على ${num(r.subjects)} مادة`
          : 'كل المواد عندها مكوّنات بالفعل',
        tone: 'ok'
      });
      await load();
    } catch (e) {
      setToast({ message: e instanceof ApiError ? e.message : 'تعذّر التطبيق.', tone: 'err' });
    } finally {
      setBusy(false);
    }
  };

  if (lists.loading) return <Layout title="مكوّنات التقييم"><Spinner /></Layout>;
  if (lists.error) return <Layout title="مكوّنات التقييم"><ErrorBox message={lists.error} onRetry={lists.reload} /></Layout>;

  return (
    <Layout title="مكوّنات التقييم" subtitle="أعمال السنة والامتحان — أوزان كل مادة في الترم">
      {toast && <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />}
      <div className="space-y-4">
        <Card className="card-pad">
          <SectionTitle
            title="المادة"
            hint="الافتراضي ٤٠٪ أعمال سنة + ٦٠٪ امتحان الترم. عدّل الأوزان لو المدرسة بتحسب غير كده."
            action={<div className="w-48"><Select value={subjectId} onChange={setSubjectId} options={subjectOptions} ariaLabel="المادة" /></div>}
          />

          {loading ? <Spinner /> : (
            <>
              <ul className="mt-3 space-y-2">
                {rows.map((r, i) => (
                  <li key={i} className="flex items-end gap-2">
                    <div className="flex-1">
                      <Field label="اسم المكوّن">
                        <input
                          className="input"
                          value={r.name}
                          onChange={(e) => setRows((prev) => prev.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                        />
                      </Field>
                    </div>
                    <div className="w-24">
                      <Field label="الوزن ٪">
                        <input
                          className="input text-center tabular-nums"
                          dir="ltr"
                          inputMode="decimal"
                          value={r.weight}
                          onChange={(e) => setRows((prev) => prev.map((x, j) => (j === i ? { ...x, weight: e.target.value.replace(/[^\d.]/g, '') } : x)))}
                        />
                      </Field>
                    </div>
                    <button
                      className="btn-ghost !px-3 !py-2.5 !text-xs"
                      onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
                      aria-label={`حذف ${r.name}`}
                    >
                      حذف
                    </button>
                  </li>
                ))}
              </ul>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button className="btn-ghost !px-3 !py-1.5 !text-xs" onClick={() => setRows((prev) => [...prev, { name: '', weight: '' }])}>
                    + مكوّن
                  </button>
                  <Badge tone={ok ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}>
                    المجموع {num(Math.round(total * 100) / 100)}٪
                  </Badge>
                  {!ok && diff !== 0 && (
                    <span className="text-[11px] font-bold text-red-600">
                      {diff > 0 ? `ناقص ${num(diff)}٪` : `زايد ${num(Math.abs(diff))}٪`}
                    </span>
                  )}
                </div>
                <button className="btn-primary" onClick={save} disabled={busy || !ok}>
                  {busy ? 'جارٍ الحفظ…' : 'حفظ المكوّنات'}
                </button>
              </div>
            </>
          )}
        </Card>

        <Card className="card-pad">
          <SectionTitle
            title="تطبيق الافتراضي على كل المواد"
            hint="٤٠٪ أعمال سنة + ٦٠٪ امتحان الترم لكل مادة لسه من غير مكوّنات."
            action={<button className="btn-ghost !px-3 !py-1.5 !text-xs" onClick={applyDefaults} disabled={busy}>تطبيق</button>}
          />
          <p className="text-[11px] text-ink/45">
            {saved?.components.length
              ? `هذه المادة عندها ${num(saved.components.length)} مكوّن محفوظ (${num(saved.total)}٪).`
              : 'هذه المادة ليس لها مكوّنات محفوظة، فالمجموع بيتحسب حاليًا من كل الامتحانات المنشورة.'}
          </p>
        </Card>
      </div>
    </Layout>
  );
}
