import { useEffect, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Field, Spinner, ErrorBox, Toast } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';

export default function AdminSettings() {
  const { data, loading, error, reload } = useFetch<{ settings: Record<string, any> }>('/admin/settings');
  const [form, setForm] = useState<Record<string, any>>({});
  const [busy, setBusy] = useState(false);
  const [dlBusy, setDlBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreMsg, setRestoreMsg] = useState('');
  const [confirmWord, setConfirmWord] = useState('');
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  // نسخة الأمان: الرد مابقاش بيرجّع الملفات (كان بيرجّعها كلها للرام)، فالضمانة
  // إن المدير ينزّل نسخة قبل الاسترجاع. الزرار مايفتحش غير بعد التنزيل.
  const [downloadedBackup, setDownloadedBackup] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  const [safetyNote, setSafetyNote] = useState('');
  const [resetPreview, setResetPreview] = useState<any>(null);
  const [resetWord, setResetWord] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetResult, setResetResult] = useState<any>(null);
  const [toast, setToast] = useState('');
  const [err, setErr] = useState('');
  const usage = useFetch<{ usedBytes: number; budgetBytes: number; percent: number; warn: boolean; full: boolean; remainingBytes: number; backupMb: number }>('/files/usage');
  const mb = (b: number) => `${Math.round((b / 1024 / 1024) * 10) / 10} ميجا`;

  useEffect(() => { if (data) setForm(data.settings); }, [data]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      await api.patch('/admin/settings', {
        school_name: form.school_name,
        school_address: form.school_address ?? '',
        school_phone: form.school_phone ?? '',
        absence_threshold: Number(form.absence_threshold),
        pass_mark: Number(form.pass_mark),
        max_upload_mb: Number(form.max_upload_mb)
      });
      setToast('تم حفظ الإعدادات');
      await reload();
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر الحفظ'); } finally { setBusy(false); }
  };

  const downloadBackup = async () => {
    setDlBusy(true); setErr('');
    try {
      const res = await fetch('/api/admin/backup', { credentials: 'same-origin' });
      if (!res.ok) {
        const j: any = await res.json().catch(() => null);
        throw new Error(j?.error?.message ?? 'تعذّر تنزيل النسخة');
      }
      const blob = await res.blob();
      const cd = res.headers.get('Content-Disposition') ?? '';
      const name = /filename="([^"]+)"/.exec(cd)?.[1] ?? 'qumbush-backup.zip';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name; a.click();
      URL.revokeObjectURL(url);
      setDownloadedBackup(true);
      setToast('تم تنزيل النسخة الاحتياطية على جهازك');
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر التنزيل'); } finally { setDlBusy(false); }
  };

  const pickRestoreFile = async (f: File | null) => {
    setRestoreFile(f); setPreview(null); setRestoreMsg(''); setSafetyNote(''); setErr('');
    if (!f) return;
    // المعاينة من غير ما نفك الـzip: بنقرا أول بايتات نتأكد إنه zip،
    // والسيرفر هو اللي بيتحقق من المحتوى وقت الاسترجاع.
    const head = new Uint8Array(await f.slice(0, 4).arrayBuffer());
    const isZip = head[0] === 0x50 && head[1] === 0x4b;
    if (!isZip) { setErr('الملف ده مش نسخة احتياطية (.zip) من هذا النظام'); setRestoreFile(null); return; }
    // معاينة حقيقية: السيرفر بيفك الملف ويرجّع اللي جوّاه قبل أي مسح
    try {
      const fd = new FormData();
      fd.append('backup', f, f.name);
      const res = await fetch('/api/admin/backup/inspect', { method: 'POST', credentials: 'same-origin', body: fd });
      const body: any = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) throw new Error(body?.error?.message ?? 'الملف مرفوض');
      setPreview({ ...body.data, size: f.size });
    } catch (e2: any) {
      setErr(e2.message ?? 'الملف مرفوض');
      setRestoreFile(null);
    }
  };

  const loadResetPreview = async () => {
    setErr('');
    try { setResetPreview(await api.get<any>('/admin/reset/preview')); }
    catch (e: any) { setErr(e.message ?? 'تعذّر حساب اللي هيتمسح'); }
  };
  const doReset = async () => {
    setErr('');
    if (resetWord.trim() !== 'من الصفر') { setErr('اكتب كلمة «من الصفر» في خانة التأكيد'); return; }
    if (!window.confirm('هيتم مسح كل البيانات التجريبية: الطلاب والمدرسين وأولياء الأمور والفصول والدرجات والحضور والملفات والإعلانات.\n\nحسابك كمدير وإعدادات المدرسة وسجل العمليات مش هيتمسحوا.\n\nهتاخد نسخة احتياطية كاملة الأول. متأكد؟')) return;
    setResetBusy(true);
    try {
      const r = await api.post<any>('/admin/reset', { confirm: 'من الصفر' });
      setResetResult(r);
      if (r.wiped) { setResetPreview(null); setResetWord(''); setToast('تم البدء من الصفر'); }
      else setErr(r.message ?? 'ما اتمسحش حاجة');
    } catch (e: any) { setErr(e.message ?? 'تعذّر المسح'); }
    finally { setResetBusy(false); }
  };

  const doRestore = async () => {
    if (!restoreFile) { setErr('اختر ملف النسخة أولًا'); return; }
    if (confirmWord.trim() !== 'استرجاع') { setErr('اكتب كلمة «استرجاع» في خانة التأكيد'); return; }
    if (!downloadedBackup) { setErr('نزّل نسخة احتياطية من الوضع الحالي الأول — دي شبكة الأمان لو الملف غلط'); return; }
    if (!window.confirm('هيتم مسح بيانات المدرسة الحالية كلها واستبدالها ببيانات الملف.\n\nوهتخرج من النظام بعد الاسترجاع، وهتحتاج تسجّل دخول تاني. متأكد؟')) return;
    setRestoreBusy(true); setErr(''); setRestoreMsg('');
    try {
      const fd = new FormData();
      fd.append('confirm', 'استرجاع');
      fd.append('backup', restoreFile, restoreFile.name);
      const res = await fetch('/api/admin/backup/restore', { method: 'POST', credentials: 'same-origin', body: fd });
      const body: any = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) throw new Error(body?.error?.message ?? 'تعذّر الاسترجاع');
      const r = body.data as { totalRows: number; files: number };
      const from = (body.data as any)?.restoredFrom;
      setRestoreMsg(`تم الاسترجاع: ${r.totalRows} صف و${r.files} ملف${from?.schoolName ? ` من نسخة «${from.schoolName}»` : ''}.`);
      setConfirmWord(''); setRestoreFile(null); setPreview(null);
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر الاسترجاع'); } finally { setRestoreBusy(false); }
  };

  if (loading) return <Layout title="الإعدادات"><Spinner /></Layout>;
  if (error) return <Layout title="الإعدادات"><ErrorBox message={error} onRetry={reload} /></Layout>;

  return (
    <Layout title="الإعدادات" subtitle="قواعد المدرسة التي تحكم الغياب والدرجات والملفات">
      <form onSubmit={save} className="space-y-4">
        <Card className="card-pad">
          <SectionTitle title="بيانات المدرسة" />
          <Field label="اسم المدرسة"><input className="input" value={form.school_name ?? ''} onChange={(e) => setForm({ ...form, school_name: e.target.value })} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="عنوان المدرسة" hint="يُطبع في ترويسة بيان الدرجات — اختياري">
              <input className="input" value={form.school_address ?? ''} onChange={(e) => setForm({ ...form, school_address: e.target.value })} placeholder="مثال: قمبش — مركز ملوي، المنيا" />
            </Field>
            <Field label="تليفون المدرسة" hint="يُطبع في الترويسة — اختياري">
              <input className="input" dir="ltr" value={form.school_phone ?? ''} onChange={(e) => setForm({ ...form, school_phone: e.target.value })} placeholder="086 000 0000" />
            </Field>
          </div>
        </Card>

        <Card className="card-pad">
          <SectionTitle title="مساحة الملفات" hint="المذكرات والملازم بتتخزن في قاعدة البيانات، والحد الأقصى ٥ ميجا للملف" />
          {usage.loading ? <Spinner /> : usage.error ? <ErrorBox message={usage.error} onRetry={usage.reload} /> : usage.data && (
            <div className="space-y-2">
              <div className="h-2 w-full overflow-hidden rounded-full bg-line/50">
                <div className={`h-full rounded-full ${usage.data.full ? 'bg-red-600' : usage.data.warn ? 'bg-amber-500' : 'bg-brand-600'}`}
                     style={{ width: `${Math.min(100, usage.data.percent)}%` }} />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>المستخدم: <b>{mb(usage.data.usedBytes)}</b> من {mb(usage.data.budgetBytes)}</span>
                <span className={usage.data.full ? 'font-bold text-red-700' : 'text-ink/60'}>
                  {usage.data.full ? 'المساحة خلصت — الرفع متوقف والتحميل شغال' : `المساحة المتبقية: ${mb(usage.data.remainingBytes)}`}
                </span>
              </div>
              <div className="text-[11px] text-ink/50">
                الملفات بتتحمل جوّه النسخة الاحتياطية، فهي بتزيد بحوالي <b>{usage.data.backupMb} ميجا</b>.
              </div>
              {usage.data.warn && !usage.data.full && (
                <div className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800">
                  المساحة المتبقية {mb(usage.data.remainingBytes)} — قربت تخلص. النسخة الاحتياطية هتزيد بحوالي {usage.data.backupMb} ميجا.
                </div>
              )}
            </div>
          )}
        </Card>

        <Card className="card-pad">
          <SectionTitle title="قواعد الحضور والدرجات" hint="هذه القيم يضبطها المدير ولا يفترضها النظام." />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="حد الغياب للتنبيه (أيام)" hint="عند تجاوزه يظهر تنبيه إداري في لوحة التحكم">
              <input className="input" type="number" min={1} max={60} value={form.absence_threshold ?? 5} onChange={(e) => setForm({ ...form, absence_threshold: e.target.value })} />
            </Field>
            <Field label="درجة النجاح (%)" hint="تُستخدم في تقارير الأداء">
              <input className="input" type="number" min={0} max={100} value={form.pass_mark ?? 50} onChange={(e) => setForm({ ...form, pass_mark: e.target.value })} />
            </Field>
            <Field label="أقصى حجم للملف (ميجابايت)" hint="الحد الفعلي هو الأصغر بين الرقم ده وحدّ الخادم">
              <input className="input" type="number" min={1} max={50} value={form.max_upload_mb ?? 5} onChange={(e) => setForm({ ...form, max_upload_mb: e.target.value })} />
            </Field>
          </div>

        </Card>

        {err && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{err}</div>}
        <div className="flex justify-end"><button className="btn-primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ الإعدادات'}</button></div>
      </form>

      <div className="mt-6 space-y-4">
        <Card className="card-pad">
          <SectionTitle title="نسخة احتياطية كاملة" hint="ملف واحد فيه كل بيانات المدرسة، تقدر ترجّع منه النظام" />
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold leading-6 text-amber-900">
            الملف ده فيه بيانات المدرسة كلها: أسماء الطلاب والدرجات والحضور وأرقام أولياء الأمور والملفات المرفوعة.
            نزّله على جهازك واحفظه في مكان آمن، <span className="underline">وما تبعتهوش لأي حد</span>.
            الملف بيتولّد ويتسلّم لك في نفس اللحظة، ومش بيتخزّن على السيرفر.
            <br />
            <span className="underline">النسخة مش فيها كلمات سر ولا أرقام سرية.</span> لو استرجعت، الطلاب والكادر هيحتاجوا كود/كلمة جديدة — بيانات الدخول الحالية بتفضل زي ما هي.
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary" onClick={downloadBackup} disabled={dlBusy}>
              {dlBusy ? 'جارٍ التحضير…' : 'تنزيل نسخة احتياطية'}
            </button>
            <span className="text-xs text-slate-500">حجم الملف يكبر مع عدد الملفات المرفوعة.</span>
          </div>
          <div className="mt-3 rounded-xl bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700">
            اعمل نسخة <span className="underline">مرة كل أسبوع على الأقل</span>، واحفظها على جهازك أو على Google Drive.
          </div>
        </Card>

        <Card className="card-pad">
          <SectionTitle title="استرجاع من نسخة" hint="يمسح بيانات المدرسة الحالية ويستبدلها ببيانات الملف" />
          <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold leading-6 text-red-800">
            الاسترجاع عملية مدمّرة: كل بيانات المدرسة الحالية تُمسح وتُستبدل ببيانات الملف. اعمل نسخة من الوضع الحالي الأول.
            <br />
            وبعد الاسترجاع <span className="underline">هيتسجّل خروج الجميع</span> (بما فيهم إنت)، فسجّل دخول تاني واطمّن على البيانات.
            <br />
            <span className="underline">والاسترجاع بيرجّع كلمة سر المدير لحالتها وقت النسخة.</span> لو غيّرتها بعد آخر نسخة، هتحتاج الكلمة القديمة أو «استعادة الدخول».
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="ملف النسخة الاحتياطية (.json)">
              <div className="flex items-center gap-2">
                <input id="restore-file" type="file" accept=".zip,application/zip" className="sr-only"
                  onChange={(e) => pickRestoreFile(e.target.files?.[0] ?? null)} />
                <label htmlFor="restore-file" className="btn-ghost cursor-pointer whitespace-nowrap">اختار ملف النسخة</label>
                <span className="truncate text-xs font-bold text-slate-600">
                  {restoreFile ? restoreFile.name : 'ما فيش ملف مختار'}
                </span>
              </div>
            </Field>
            <Field label="للتأكيد اكتب كلمة: استرجاع" hint="اكتب الكلمة بنفسك، الزرار مايشتغلش من غيرها">
              <input className="input" value={confirmWord} onChange={(e) => setConfirmWord(e.target.value)} placeholder="استرجاع" />
            </Field>
          </div>
          {preview && (
            <div className="mt-4 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold leading-6 text-slate-800">
              النسخة اللي هتترجع: <span className="text-brand-800">{preview.schoolName || 'بدون اسم'}</span>
              {' — '}تاريخ النسخة: <span dir="ltr">{preview.exportedAt ? new Date(preview.exportedAt).toLocaleString('ar-EG') : 'غير معروف'}</span>
              <br />
              فيها {preview.students} طالب و{preview.classes} فصل و{preview.admins} حساب مدير و{preview.files} ملف — إجمالي {preview.totalRows} صف.
              <span className="text-red-700"> راجع التاريخ قبل ما تأكّد: استرجاع نسخة قديمة بيرجّع المدرسة لحالتها وقتها.</span>
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary bg-red-700 hover:bg-red-800" onClick={doRestore} disabled={restoreBusy}>
              {restoreBusy ? 'جارٍ الاسترجاع…' : 'استرجاع البيانات'}
            </button>
            {restoreMsg && <span className="text-xs font-bold text-emerald-700">{restoreMsg} {safetyNote}</span>}
          </div>
        </Card>
        <Card className="card-pad">
          <SectionTitle title="ابدأ من الصفر" hint="يمسح البيانات التجريبية ويسيب حساب المدير بس" />
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-bold leading-6 text-amber-900">
            دي الحاجة اللي بتتعمل <span className="underline">مرة واحدة</span> قبل ما المدرسة تبدأ تدخل بياناتها الحقيقية.
            النظام هياخد نسخة احتياطية كاملة <span className="underline">قبل</span> المسح ويسجّلها، وبعدين يمسح:
            الطلاب، المدرسين، أولياء الأمور، الفصول والمواد، الدرجات، الحضور، الواجبات، الإعلانات، الجدول، الملفات، والرسائل.
            <br />
            <span className="underline">اللي بيفضل:</span> حسابك كمدير، إعدادات المدرسة، سجل العمليات، والعام الدراسي/الترم.
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" className="btn-ghost" onClick={loadResetPreview} disabled={resetBusy}>اعرف إيه اللي هيتمسح</button>
            {resetPreview && (
              <span className="text-xs font-bold text-slate-700">
                إجمالي {resetPreview.total} صف في {Object.keys(resetPreview.counts).length} جدول
              </span>
            )}
          </div>
          {resetPreview && (
            <div className="mt-3 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold leading-6 text-slate-800">
              {resetPreview.demoDataDetected ? (
                <span className="text-amber-800">
                  البيانات اللي في النظام دلوقتي تجريبية — فيها {resetPreview.counts.students ?? 0} طالب بأسماء وهمية و{resetPreview.counts.profiles ?? 0} حساب غير المدير.
                  {' '}(الدليل: {resetPreview.demoEvidence?.marker ? 'علامة الـseed' : resetPreview.demoEvidence?.forcedPasswordChange > 0 ? `${resetPreview.demoEvidence.forcedPasswordChange} حساب بكلمة سر مبدئية` : `${resetPreview.demoEvidence?.demoNames ?? 0} اسم فيه «تجربة»`})
                </span>
              ) : (
                <span className="text-red-700">مفيش علامة إن البيانات تجريبية. راجع الأرقام دي كويس قبل ما تمسح: فيها {resetPreview.counts.students ?? 0} طالب و{resetPreview.counts.profiles ?? 0} حساب.</span>
              )}
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600">
                {Object.entries(resetPreview.counts).filter(([, n]) => Number(n) > 0).map(([k, n]) => (
                  <span key={k} dir="ltr">{k}: {String(n)}</span>
                ))}
              </div>
            </div>
          )}
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="للتأكيد اكتب كلمة: من الصفر" hint="اكتب الكلمة بنفسك، الزرار مايشتغلش من غيرها">
              <input className="input" value={resetWord} onChange={(e) => setResetWord(e.target.value)} placeholder="من الصفر" />
            </Field>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary bg-red-700 hover:bg-red-800" onClick={doReset} disabled={resetBusy}>
              {resetBusy ? 'جارٍ المسح…' : 'امسح كل البيانات'}
            </button>
            {resetResult?.wiped && (
              <span className="text-xs font-bold text-emerald-700">
                تم. النسخة اللي اتاخدت قبل المسح محفوظة في النظام ({Math.round((resetResult.backup.bytes / 1024) * 10) / 10} كيلوبايت) —
                <a className="underline" href={resetResult.backup.downloadUrl}>نزّلها هنا</a> واحفظها برّه السيرفر كمان.
              </span>
            )}
            {resetResult && resetResult.wiped === false && (
              <span className="text-xs font-bold text-red-700">{resetResult.message}</span>
            )}
          </div>
        </Card>
      </div>

      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
