/**
 * قايمة متابعة أولياء الأمور اليومية.
 * المدير يشوف المدرسة كلها، والمدرس فصله — والفلترة الحقيقية في قاعدة البيانات.
 * الزرار بيفتح واتساب برسالة جاهزة؛ مفيش أي إرسال تلقائي.
 */
import { useMemo, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Select, Toast, Badge, Field } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';
import { waLink } from '../../lib/wa';
import { num } from '../../lib/format';

interface Item {
  studentId: string; studentName: string; classId: string; className: string;
  guardianPhone: string | null; reasons: string[]; contactedAt: string | null; contactedBy: string | null;
}
interface Resp {
  pending: Item[]; contacted: Item[]; pendingCount: number; contactedCount: number;
  classes: { id: string; name: string }[]; date: string | null; days?: number;
}

const followupMessage = (name: string, reasons: string[]) =>
  `السلام عليكم،\nبخصوص الطالب/ـة ${name}: ${reasons.join(' و')}.\nنرجو التواصل مع المدرسة لمتابعة الحالة.\nالمدرسة النموذجية للغات`;

export default function Followups({ role }: { role: 'admin' | 'teacher' }) {
  const [classId, setClassId] = useState('');
  const [busy, setBusy] = useState<string>('');
  const [toast, setToast] = useState('');
  const [err, setErr] = useState('');
  const qs = classId ? `?classId=${classId}` : '';
  const { data, loading, error, reload } = useFetch<Resp>(`/followups${qs}`);

  const classes = data?.classes ?? [];
  const pending = data?.pending ?? [];
  const contacted = data?.contacted ?? [];
  const count = data?.pendingCount ?? 0;
  const printHref = useMemo(() => {
    const base = role === 'admin' ? '/admin/followups/print' : '/teacher/followups/print';
    return classId ? `${base}?classId=${classId}` : base;
  }, [classId, role]);

  const mark = async (it: Item) => {
    setBusy(it.studentId); setErr('');
    try {
      await api.post('/followups', { studentId: it.studentId, reason: it.reasons.join(' و') });
      setToast(`اتسجلت المتابعة: ${it.studentName}`);
      reload();
    } catch (e: any) { setErr(e.message ?? 'تعذّر تسجيل المتابعة'); }
    finally { setBusy(''); }
  };
  const undo = async (it: Item) => {
    setBusy(it.studentId); setErr('');
    try { await api.delete(`/followups/${it.studentId}`); reload(); }
    catch (e: any) { setErr(e.message ?? 'تعذّر التراجع'); }
    finally { setBusy(''); }
  };

  return (
    <Layout title="متابعة أولياء الأمور" subtitle="مين محتاج مكالمة النهاردة، وليه — والزرار بيفتح واتساب برسالة جاهزة">
      <div className="space-y-4">
        <Card className="card-pad">
          <SectionTitle title="متابعة أولياء الأمور" hint="كل يوم: مين محتاج مكالمة، وليه" />
          {loading && <Spinner />}
          {error && <ErrorBox message={error} />}
          {err && <ErrorBox message={err} />}
          {data && (
            <>
              <div className="mb-3 rounded-xl bg-brand-50 px-3 py-2 text-sm font-extrabold text-brand-900">
                {count > 0
                  ? `${num(count)} طالب محتاجين متابعة ${(data?.days ?? 1) > 1 ? `في آخر ${num(data?.days ?? 1)} أيام` : 'النهاردة'}`
                  : `مفيش حد محتاج متابعة ${(data?.days ?? 1) > 1 ? `في آخر ${num(data?.days ?? 1)} أيام` : 'النهاردة'}`}
                {data.contactedCount > 0 && <span className="mr-2 text-xs font-bold text-emerald-700">(اتكلمت مع {data.contactedCount})</span>}
              </div>
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[200px]">
                  <Field label="الفصل">
                    <Select value={classId} onChange={setClassId}
                      options={[{ value: '', label: role === 'admin' ? 'كل الفصول' : 'كل فصولي' }, ...classes.map((c) => ({ value: c.id, label: c.name }))]} />
                  </Field>
                </div>
                <a className="btn-ghost" href={printHref} target="_blank" rel="noreferrer">طباعة / PDF</a>
              </div>
            </>
          )}
        </Card>

        {data && pending.length === 0 && <EmptyState title="مفيش طلاب محتاجين متابعة" hint="أي غياب أو درجة جديدة هتظهر هنا أول ما تتسجل." />}

        {pending.map((it) => {
          const link = waLink(it.guardianPhone, followupMessage(it.studentName, it.reasons));
          return (
            <Card key={it.studentId} className="card-pad">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-extrabold text-ink">{it.studentName}</div>
                  <div className="text-xs font-bold text-ink/60">فصل {it.className}</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {it.reasons.map((rs) => <Badge key={rs} tone="bg-amber-50 text-amber-800">{rs}</Badge>)}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {link
                    ? <a className="btn-primary" href={link} target="_blank" rel="noreferrer">واتساب ولي الأمر</a>
                    : <span className="text-xs font-bold text-red-700">مفيش رقم لولي الأمر</span>}
                  <button type="button" className="btn-ghost" disabled={busy === it.studentId} onClick={() => mark(it)}>
                    {busy === it.studentId ? '…' : 'اتكلمت مع ولي الأمر'}
                  </button>
                </div>
              </div>
            </Card>
          );
        })}

        {contacted.length > 0 && (
          <Card className="card-pad">
            <SectionTitle title="اتكلمت معاهم النهاردة" hint="مسجّل مين وامتى" />
            <div className="divide-y divide-slate-100">
              {contacted.map((it) => (
                <div key={it.studentId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <div>
                    <div className="text-sm font-bold text-ink">{it.studentName}</div>
                    <div className="text-[11px] font-bold text-ink/50">
                      فصل {it.className} · {it.reasons.join(' و')} · سجّلها {it.contactedBy}
                      {it.contactedAt && <span dir="ltr"> · {new Date(it.contactedAt).toLocaleTimeString('ar-EG')}</span>}
                    </div>
                  </div>
                  <button type="button" className="text-xs font-bold text-red-700 underline" disabled={busy === it.studentId} onClick={() => undo(it)}>تراجع</button>
                </div>
              ))}
            </div>
          </Card>
        )}
      </div>
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
