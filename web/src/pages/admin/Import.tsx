import { useMemo, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Toast, Select, Field, Badge } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api, ApiError } from '../../lib/api';
import { num } from '../../lib/format';

interface ClassesResp { classes: { id: string; name: string }[] }
interface Result {
  className: string;
  created: { fullName: string; code: string; pin: string }[];
  skipped: { line: string; reason: string }[];
  note: string;
}

export default function AdminImport() {
  const lists = useFetch<ClassesResp>('/admin/classes');
  const appInfo = useFetch<{ importsDisabled?: boolean }>('/health');
  const [classId, setClassId] = useState('');
  const [csv, setCsv] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'err' } | null>(null);

  const classOptions = useMemo(
    () => (lists.data?.classes ?? []).map((c) => ({ value: c.id, label: `فصل ${c.name}` })), [lists.data]);
  const lineCount = useMemo(() => csv.split('\n').map((l) => l.trim()).filter(Boolean).length, [csv]);

  const submit = async () => {
    if (!classId) { setToast({ message: 'اختر الفصل أولًا', tone: 'err' }); return; }
    if (!csv.trim()) { setToast({ message: 'الصق أسماء الطلاب', tone: 'err' }); return; }
    if (appInfo.data?.importsDisabled) {
      setToast({ message: 'الاستيراد متوقف في نسخة العرض التجريبية. لو محتاج تجرب على بيانات مدرستك، ابعتلنا وهنعملك نسخة خاصة.', tone: 'err' });
      return;
    }
    setBusy(true);
    try {
      const res = await api.post<Result>('/admin/students/import', { classId, csv });
      setResult(res);
      setToast({ message: `تم إضافة ${num(res.created.length)} طالب`, tone: 'ok' });
      // القائمة تفضل ظاهرة: المدير يشوف اللي اتحفظ فعلًا، والعدّاد يفضل مطابق للي لصقه
    } catch (e) {
      setToast({ message: e instanceof ApiError ? e.message : 'تعذّر الاستيراد.', tone: 'err' });
    } finally {
      setBusy(false);
    }
  };

  if (lists.loading) return <Layout title="استيراد الطلاب"><Spinner /></Layout>;
  if (lists.error) return <Layout title="استيراد الطلاب"><ErrorBox message={lists.error} onRetry={lists.reload} /></Layout>;

  return (
    <Layout title="استيراد الطلاب" subtitle="الصق الأسماء من إكسل، والنظام يولّد كودًا ورقمًا سريًا لكل طالب">
      {toast && <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />}
      <div className="space-y-4 print:hidden">
        {appInfo.data?.importsDisabled && (
          <Card className="card-pad border-amber-300 bg-amber-50">
            <div className="text-sm font-extrabold text-amber-900">الاستيراد متوقف في نسخة العرض التجريبية</div>
            <p className="mt-1 text-[12.5px] font-bold leading-relaxed text-amber-900">
              لو محتاج تجرب على بيانات مدرستك، ابعتلنا وهنعملك نسخة خاصة.
            </p>
          </Card>
        )}
        <Card className="card-pad">
          <SectionTitle title="قائمة الطلاب" hint="سطر لكل طالب: الاسم، وبعده فاصلة ورقم ولي الأمر (اختياري)." />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="الفصل">
              <Select value={classId} onChange={setClassId} options={classOptions} ariaLabel="الفصل" />
            </Field>
            <Field label="عدد الأسطر">
              <div className="input flex items-center justify-between">
                <span className="tabular-nums">{num(lineCount)}</span>
                <span className="text-[11px] text-ink/40">الحد ٢٠٠ طالب</span>
              </div>
            </Field>
          </div>
          <div className="mt-3">
            <Field label="الأسماء" hint="مثال: أحمد محمود عبد الرحمن، 01000001111">
              <textarea
                className="input min-h-[160px] font-mono text-xs leading-6"
                placeholder={'أحمد محمود عبد الرحمن, 01000001111\nمريم سيد إبراهيم\nيوسف علي حسن, 01100000002'}
                value={csv}
                onChange={(e) => setCsv(e.target.value)}
              />
            </Field>
          </div>
          <div className="mt-4 flex items-center justify-between gap-2">
            <p className="text-[11px] text-ink/45">
              {!classId ? <span className="font-bold text-amber-700">اختار الفصل الأول.</span> : 'الأسماء المكررة في نفس الفصل تُتخطّى وتظهر في التقرير.'}
            </p>
            <button className="btn-primary" onClick={submit} disabled={busy || !classId || !!appInfo.data?.importsDisabled}>
              {busy ? 'جارٍ الاستيراد…' : 'استيراد'}
            </button>
          </div>
        </Card>
      </div>

      {result && (
        <div className="space-y-4">
          <Card className="card-pad">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-extrabold">كشف بيانات الدخول — فصل {result.className}</div>
                <div className="text-[11px] text-ink/45">{result.note}</div>
              </div>
              <button className="btn-ghost !px-3 !py-1.5 !text-xs print:hidden" onClick={() => window.print()}>
                طباعة الكشف
              </button>
            </div>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[420px] text-sm">
                <thead><tr className="table-head text-right">
                  <th className="px-3 py-2">#</th><th className="px-3 py-2">الطالب</th>
                  <th className="px-3 py-2">الكود</th><th className="px-3 py-2">الرقم السري</th>
                </tr></thead>
                <tbody className="divide-y divide-line/70">
                  {result.created.map((c, i) => (
                    <tr key={c.code}>
                      <td className="px-3 py-2 tabular-nums text-ink/40">{num(i + 1)}</td>
                      <td className="px-3 py-2 font-bold">{c.fullName}</td>
                      <td className="px-3 py-2" dir="ltr"><span className="rounded bg-paper px-2 py-0.5 font-mono text-xs">{c.code}</span></td>
                      <td className="px-3 py-2" dir="ltr"><span className="rounded bg-paper px-2 py-0.5 font-mono text-xs">{c.pin}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!result.created.length && <EmptyState title="لم يُضف أي طالب" />}
          </Card>

          {result.skipped.length > 0 && (
            <Card className="card-pad print:hidden">
              <SectionTitle title="أسطر لم تُضف" hint="راجعها وأضفها يدويًا." />
              <ul className="space-y-1.5">
                {result.skipped.map((s, i) => (
                  <li key={i} className="flex items-center justify-between gap-2 rounded-lg bg-paper px-3 py-2 text-xs">
                    <span className="truncate font-bold">{s.line}</span>
                    <Badge tone="bg-red-50 text-red-700">{s.reason}</Badge>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
    </Layout>
  );
}
