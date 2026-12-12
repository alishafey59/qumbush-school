import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Toast, Badge, Modal, Field } from '../../components/ui';
import { api, ApiError } from '../../lib/api';
import { num, date, STATUS_LABELS, statusTone } from '../../lib/format';

interface Student {
  student_id: string; full_name: string; student_code: string;
  grade_id: string | null; score: number | null; status: string | null; review_note: string | null;
}
interface Resp {
  exam: { id: string; title: string; max_score: number; subject_name: string; class_name: string };
  students: Student[];
}

export default function GradeEntry() {
  const { examId = '' } = useParams();
  const [data, setData] = useState<Resp | null>(null);
  const [error, setError] = useState('');
  const [scores, setScores] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [reqFor, setReqFor] = useState<{ gradeId: string; name: string; current: number } | null>(null);
  const [reqScore, setReqScore] = useState('');
  const [reqReason, setReqReason] = useState('');
  const [reqErr, setReqErr] = useState('');
  const [reqBusy, setReqBusy] = useState(false);
  const [impBusy, setImpBusy] = useState(false);
  const [impPreview, setImpPreview] = useState<any>(null);
  const [impFile, setImpFile] = useState<File | null>(null);
  const [impErr, setImpErr] = useState('');
  const [impDone, setImpDone] = useState('');
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'err' } | null>(null);
  const firstInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const d = await api.get<Resp>(`/teacher/exams/${examId}/grades`);
      setData(d);
      const next: Record<string, string> = {};
      for (const s of d.students) next[s.student_id] = s.score == null ? '' : String(s.score);
      setScores(next);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'تعذّر تحميل الامتحان.');
    }
  }, [examId]);

  useEffect(() => { void load(); }, [load]);

  const locked = useMemo(() => {
    if (!data) return false;
    return data.students.some((s) => s.status === 'approved' || s.status === 'published');
  }, [data]);

  const filled = useMemo(
    () => Object.values(scores).filter((v) => v !== '' && !Number.isNaN(Number(v))).length,
    [scores]
  );

  const save = async (action: 'draft' | 'submit') => {
    if (!data) return;
    const max = data.exam.max_score;
    const entries: { studentId: string; score: number | null }[] = [];
    for (const s of data.students) {
      const raw = scores[s.student_id] ?? '';
      if (raw === '') { entries.push({ studentId: s.student_id, score: null }); continue; }
      const n = Number(raw);
      if (Number.isNaN(n) || n < 0 || n > max) {
        setToast({ message: `درجة ${s.full_name} يجب أن تكون بين 0 و ${num(max)}`, tone: 'err' });
        return;
      }
      entries.push({ studentId: s.student_id, score: n });
    }
    if (action === 'submit' && entries.some((e) => e.score == null)) {
      setToast({ message: 'أكمل كل الدرجات قبل الإرسال، أو احفظها كمسودة.', tone: 'err' });
      return;
    }
    setSaving(true);
    try {
      await api.put(`/teacher/exams/${examId}/grades`, { action, grades: entries });
      setToast({
        message: action === 'submit' ? 'تم إرسال الدرجات للمراجعة' : `تم حفظ المسودة (${num(entries.length)} طالب)`,
        tone: 'ok'
      });
      await load();
    } catch (e) {
      setToast({ message: e instanceof ApiError ? e.message : 'تعذّر حفظ الدرجات.', tone: 'err' });
    } finally {
      setSaving(false);
    }
  };

  if (error) return <Layout title="إدخال الدرجات"><ErrorBox message={error} onRetry={load} /></Layout>;
  if (!data) return <Layout title="إدخال الدرجات"><Spinner /></Layout>;

  const status = data.students.find((s) => s.status)?.status ?? 'draft';

  const downloadTemplate = async () => {
    setImpErr('');
    try {
      const res = await fetch(`/api/teacher/exams/${examId}/grades/template`, { credentials: 'same-origin' });
      if (!res.ok) { const j: any = await res.json().catch(() => null); throw new Error(j?.error?.message ?? 'تعذّر تنزيل القالب'); }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `قالب-درجات-${examId.slice(0, 8)}.xlsx`; a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) { setImpErr(e.message ?? 'تعذّر التنزيل'); }
  };

  const readBase64 = (f: File) => new Promise<string>((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] ?? '');
    fr.onerror = () => reject(new Error('تعذّر قراءة الملف'));
    fr.readAsDataURL(f);
  });

  const previewImport = async (f: File | null) => {
    setImpFile(f); setImpPreview(null); setImpErr(''); setImpDone('');
    if (!f) return;
    setImpBusy(true);
    try {
      const fileBase64 = await readBase64(f);
      const d = await api.post<any>(`/teacher/exams/${examId}/grades/import`, { fileBase64, dryRun: true });
      setImpPreview(d.preview);
    } catch (e: any) { setImpErr(e.message ?? 'تعذّر قراءة الملف'); } finally { setImpBusy(false); }
  };

  const applyImportNow = async () => {
    if (!impFile) return;
    setImpBusy(true); setImpErr('');
    try {
      const fileBase64 = await readBase64(impFile);
      const d = await api.post<any>(`/teacher/exams/${examId}/grades/import`, { fileBase64, dryRun: false });
      if (d.written) {
        setImpDone(`تم: ${d.result.created} جديد و${d.result.updated} تحديث${d.result.absent ? ` و${d.result.absent} غياب` : ''}.`);
        setImpPreview(null); setImpFile(null);
        setToast({ message: 'تم استيراد الدرجات', tone: 'ok' });
        window.location.reload();
      } else {
        setImpPreview(d.preview);
        setImpErr('فيه أخطاء في الملف — مفيش حاجة اتكتبت.');
      }
    } catch (e: any) { setImpErr(e.message ?? 'تعذّر الاستيراد'); } finally { setImpBusy(false); }
  };

  const sendRequest = async () => {
    if (!reqFor) return;
    setReqErr('');
    if (reqReason.trim().length < 5) { setReqErr('اكتب سبب التصحيح (٥ أحرف على الأقل)'); return; }
    setReqBusy(true);
    try {
      await api.post(`/teacher/grades/${reqFor.gradeId}/change-request`, {
        proposedScore: Number(reqScore), reason: reqReason.trim()
      });
      setToast({ message: 'تم إرسال طلب التصحيح للمدير', tone: 'ok' });
      setReqFor(null); setReqScore(''); setReqReason('');
    } catch (e: any) { setReqErr(e.message ?? 'تعذّر إرسال الطلب'); } finally { setReqBusy(false); }
  };

  return (
    <Layout title="إدخال الدرجات" subtitle={`${data.exam.subject_name} · فصل ${data.exam.class_name}`}>
      {toast && <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />}
      <div className="space-y-4">
        <Card className="card-pad">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-base font-extrabold">{data.exam.title}</div>
              <div className="mt-0.5 text-[11px] text-ink/45">
                الدرجة من {num(data.exam.max_score)} · {num(filled)} من {num(data.students.length)} مُدخلة
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Badge tone={statusTone(status)}>{STATUS_LABELS[status] ?? status}</Badge>
              <Link to="/teacher" className="btn-ghost !px-3 !py-1.5 !text-xs">رجوع</Link>
            </div>
          </div>
          {locked && (
            <p className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-800">
              درجة واحدة على الأقل معتمدة أو منشورة، فلا يمكن التعديل من هنا. استخدم طلب تعديل رسمي.
            </p>
          )}
        </Card>

        <Card className="overflow-hidden">
          {!data.students.length ? <div className="p-6"><EmptyState title="لا يوجد طلاب في هذا الفصل" /></div> : (
            <ul className="divide-y divide-line/60">
              {data.students.map((s, i) => {
                const v = scores[s.student_id] ?? '';
                const bad = v !== '' && (Number.isNaN(Number(v)) || Number(v) < 0 || Number(v) > data.exam.max_score);
                return (
                  <li key={s.student_id} className="flex items-center gap-3 px-4 py-2">
                    <span className="w-6 shrink-0 text-center text-[11px] tabular-nums text-ink/30">{num(i + 1)}</span>
                    <input
                      ref={i === 0 ? firstInput : undefined}
                      type="text"
                      inputMode="decimal"
                      dir="ltr"
                      aria-label={`درجة ${s.full_name}`}
                      className={`input w-20 shrink-0 text-center tabular-nums ${bad ? '!border-red-400 !bg-red-50' : ''}`}
                      value={v}
                      disabled={locked}
                      onChange={(e) => {
                        const raw = e.target.value.replace(/[^\d.]/g, '');
                        setScores((prev) => ({ ...prev, [s.student_id]: raw }));
                      }}
                    />
                    <span className="shrink-0 text-[11px] text-ink/35">/ {num(data.exam.max_score)}</span>
                    <div className="min-w-0 flex-1 text-right">
                      <div className="truncate text-sm font-bold">{s.full_name}</div>
                      <div className="text-[11px] text-ink/40" dir="ltr">{s.student_code}</div>
                    </div>
                    {s.status && (
                      <span className="hidden sm:inline-flex">
                        <Badge tone={statusTone(s.status)}>{STATUS_LABELS[s.status] ?? s.status}</Badge>
                      </span>
                    )}
                    {s.status === 'published' && s.grade_id && (
                      <button
                        type="button"
                        className="shrink-0 rounded-lg border border-line px-2 py-1 text-[11px] font-bold text-brand-700 hover:bg-brand-50"
                        onClick={() => { setReqFor({ gradeId: s.grade_id!, name: s.full_name, current: s.score ?? 0 }); setReqScore(String(s.score ?? '')); setReqReason(''); setReqErr(''); }}
                      >
                        طلب تصحيح
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <Modal open={!!reqFor} onClose={() => setReqFor(null)} title={`طلب تصحيح درجة — ${reqFor?.name ?? ''}`}
          footer={
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost !px-3 !py-2 !text-xs" onClick={() => setReqFor(null)}>إلغاء</button>
              <button type="button" className="btn-primary !px-3 !py-2 !text-xs" disabled={reqBusy} onClick={sendRequest}>
                {reqBusy ? 'جارٍ الإرسال…' : 'إرسال الطلب للمدير'}
              </button>
            </div>
          }>
          <div className="space-y-3">
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-bold leading-6 text-amber-900">
              الدرجة منشورة وولي الأمر شافها. مش هتتغيّر غير لما المدير يعتمد الطلب، والسبب بيتسجّل في سجل العمليات.
            </p>
            <Field label="الدرجة الحالية"><div className="input bg-slate-50">{num(reqFor?.current ?? 0)} / {num(data.exam.max_score)}</div></Field>
            <Field label="الدرجة المطلوبة">
              <input className="input" inputMode="decimal" value={reqScore} onChange={(e) => setReqScore(e.target.value.replace(/[^\d.]/g, ''))} />
            </Field>
            <Field label="سبب التصحيح (إجباري)" hint="اكتب سببًا واضحًا — ده اللي بيتحفظ في سجل العمليات">
              <textarea className="input" rows={3} value={reqReason} onChange={(e) => setReqReason(e.target.value)} />
            </Field>
            {reqErr && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{reqErr}</div>}
          </div>
        </Modal>

        <Card className="card-pad">
          <SectionTitle title="إدخال من إكسل" hint="نزّل القالب، اكتب الدرجات، ارفعه — والمعاينة قبل أي كتابة" />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn-ghost !px-3 !py-2 !text-xs" onClick={downloadTemplate}>تحميل قالب إكسل</button>
            <input id="grade-import" type="file" accept=".xlsx,.xls" className="sr-only"
              onChange={(e) => previewImport(e.target.files?.[0] ?? null)} />
            <label htmlFor="grade-import" className="btn-primary !px-3 !py-2 !text-xs cursor-pointer">
              {impBusy ? 'جارٍ القراءة…' : 'رفع ملف الدرجات'}
            </label>
            <span className="text-[11px] text-ink/50">{impFile ? impFile.name : 'ما فيش ملف مختار'}</span>
          </div>

          {impErr && <div className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-xs font-bold text-red-700">{impErr}</div>}
          {impDone && <div className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">{impDone}</div>}

          {impPreview && (
            <div className="mt-4 rounded-xl border border-line px-3 py-3">
              <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                <div>صفوف: <span className="font-extrabold">{num(impPreview.totalRows)}</span></div>
                <div>سليم: <span className="font-extrabold text-emerald-700">{num(impPreview.valid)}</span></div>
                <div>جديد: <span className="font-extrabold">{num(impPreview.create)}</span></div>
                <div>تحديث: <span className="font-extrabold">{num(impPreview.update)}</span></div>
                <div>غياب: <span className="font-extrabold">{num(impPreview.absent)}</span></div>
                <div>فاضي (مش هيتلمس): <span className="font-extrabold">{num(impPreview.untouched)}</span></div>
                <div>أخطاء: <span className="font-extrabold text-red-700">{num(impPreview.errors.length)}</span></div>
              </div>
              {impPreview.errors.length > 0 && (
                <ul className="mt-3 max-h-52 space-y-1 overflow-auto">
                  {impPreview.errors.map((e: any, i: number) => (
                    <li key={i} className="rounded-lg bg-red-50 px-2.5 py-1.5 text-[11px] text-red-800">
                      صف {num(e.row)} · {e.code || 'بدون كود'} · {e.name || '—'} — {e.reason}
                    </li>
                  ))}
                </ul>
              )}
              {impPreview.errors.length === 0 && (
                <div className="mt-3 flex justify-end">
                  <button type="button" className="btn-primary !px-3 !py-2 !text-xs" disabled={impBusy} onClick={applyImportNow}>
                    {impBusy ? 'جارٍ الكتابة…' : `تأكيد واستيراد ${num(impPreview.valid)} درجة`}
                  </button>
                </div>
              )}
            </div>
          )}
        </Card>

        {data.students.length > 0 && !locked && (
          <div className="sticky bottom-16 z-20 lg:bottom-4">
            <div className="card flex items-center justify-between gap-2 p-3 shadow-pop">
              <span className="text-xs text-ink/50">مُدخلة {num(filled)} من {num(data.students.length)}</span>
              <div className="flex gap-2">
                <button className="btn-ghost !px-3 !py-2 !text-xs" onClick={() => save('draft')} disabled={saving}>
                  حفظ مسودة
                </button>
                <button className="btn-primary !px-3 !py-2 !text-xs" onClick={() => save('submit')} disabled={saving}>
                  {saving ? 'جارٍ…' : 'إرسال للمراجعة'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Layout>
  );
}
