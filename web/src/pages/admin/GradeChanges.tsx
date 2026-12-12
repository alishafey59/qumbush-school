import { useEffect, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Toast, Modal, Field, Badge } from '../../components/ui';
import { api } from '../../lib/api';
import { num, dateTime } from '../../lib/format';

interface Req {
  id: string;
  status: 'pending' | 'approved' | 'rejected';
  reason: string;
  proposed_score: number;
  current_score: number | null;
  max_score: number;
  created_at: string;
  decision_note: string | null;
  decided_at: string | null;
  exam_title: string;
  class_name: string;
  subject_name: string;
  student_name: string;
  student_code: string;
  requested_by_name: string;
}
interface Resp {
  requests: Req[];
  counts: { pending: number; approved: number; rejected: number };
}

const TABS: { key: string; label: string }[] = [
  { key: 'pending', label: 'معلّقة' },
  { key: 'approved', label: 'معتمدة' },
  { key: 'rejected', label: 'مرفوضة' }
];

export default function AdminGradeChanges() {
  const [tab, setTab] = useState('pending');
  const [data, setData] = useState<Resp | null>(null);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'err' } | null>(null);
  const [decide, setDecide] = useState<{ req: Req; kind: 'approve' | 'reject' } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    setErr('');
    try {
      setData(await api.get<Resp>(`/admin/grade-change-requests?status=${tab}`));
    } catch (e: any) { setErr(e.message ?? 'تعذّر التحميل'); }
  };

  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab]);

  const submitDecision = async () => {
    if (!decide) return;
    setBusy(true);
    try {
      await api.post(`/admin/grade-change-requests/${decide.req.id}/${decide.kind}`, { note: note.trim() || undefined });
      setToast({
        message: decide.kind === 'approve'
          ? `تم اعتماد التصحيح: الدرجة بقت ${num(decide.req.proposed_score)}`
          : 'تم رفض الطلب والدرجة زي ما هي',
        tone: 'ok'
      });
      setDecide(null); setNote('');
      await load();
    } catch (e: any) {
      setToast({ message: e.message ?? 'تعذّر تنفيذ القرار', tone: 'err' });
    } finally { setBusy(false); }
  };

  if (err) return <Layout title="طلبات تصحيح الدرجات"><ErrorBox message={err} onRetry={load} /></Layout>;
  if (!data) return <Layout title="طلبات تصحيح الدرجات"><Spinner /></Layout>;

  return (
    <Layout title="طلبات تصحيح الدرجات" subtitle="طلب من المدرس واعتماد منك">
      <Card className="card-pad">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <SectionTitle title={data.counts.pending ? `${data.counts.pending} طلب مستني قرارك` : 'مفيش طلبات معلّقة'} hint="كل قرار بيتسجّل في سجل العمليات باسمك" />
          <div className="flex gap-1 rounded-xl border border-line p-1">
            {TABS.map((t) => (
              <button key={t.key} type="button" onClick={() => setTab(t.key)}
                className={`rounded-lg px-3 py-1.5 text-xs font-bold ${tab === t.key ? 'bg-brand-600 text-white' : 'text-ink/60 hover:bg-paper'}`}>
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {!data.requests.length ? (
          <EmptyState title="مفيش طلبات في القسم ده" />
        ) : (
          <ul className="space-y-2">
            {data.requests.map((r) => (
              <li key={r.id} className="rounded-xl border border-line/70 px-3 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold">{r.student_name} <span className="inline-block whitespace-nowrap text-[11px] font-bold text-ink/40" dir="ltr">{r.student_code}</span></div>
                    <div className="text-[11px] text-ink/50">
                      {r.subject_name} · فصل {r.class_name} · {r.exam_title}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 text-sm">
                    <span className="text-ink/50 line-through">{num(r.current_score)}</span>
                    <span className="text-ink/40">←</span>
                    <span className="font-extrabold text-brand-700">{num(r.proposed_score)}</span>
                    <span className="text-[11px] text-ink/40">/ {num(r.max_score)}</span>
                  </div>
                </div>

                <div className="mt-2 rounded-lg bg-paper/70 px-2.5 py-2 text-xs leading-6">
                  <span className="font-bold text-ink/50">السبب: </span>{r.reason}
                </div>

                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink/45">
                  <span>طلبه {r.requested_by_name} · <span dir="ltr">{dateTime(r.created_at)}</span></span>
                  {r.status === 'pending' ? (
                    <span className="flex gap-2">
                      <button type="button" className="btn-primary !px-3 !py-1.5 !text-xs"
                        onClick={() => { setDecide({ req: r, kind: 'approve' }); setNote(''); }}>اعتماد</button>
                      <button type="button" className="btn-ghost !px-3 !py-1.5 !text-xs"
                        onClick={() => { setDecide({ req: r, kind: 'reject' }); setNote(''); }}>رفض</button>
                    </span>
                  ) : (
                    <Badge tone={r.status === 'approved' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}>
                      {r.status === 'approved' ? 'معتمد' : 'مرفوض'}{r.decision_note ? ` · ${r.decision_note}` : ''}
                    </Badge>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Modal
        open={!!decide}
        onClose={() => setDecide(null)}
        title={decide?.kind === 'approve' ? 'اعتماد تصحيح درجة' : 'رفض طلب تصحيح'}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-ghost !px-3 !py-2 !text-xs" onClick={() => setDecide(null)}>إلغاء</button>
            <button type="button" className="btn-primary !px-3 !py-2 !text-xs" disabled={busy} onClick={submitDecision}>
              {busy ? 'جارٍ التنفيذ…' : decide?.kind === 'approve' ? 'اعتماد وتغيير الدرجة' : 'رفض الطلب'}
            </button>
          </div>
        }
      >
        <div className="space-y-3">
          <p className="rounded-xl bg-paper px-3 py-2 text-xs font-bold leading-6 text-ink/70">
            {decide?.kind === 'approve'
              ? `الدرجة هتتغيّر من ${num(decide?.req.current_score)} إلى ${num(decide?.req.proposed_score)} — كل ده في معاملة واحدة مع إغلاق الطلب وتسجيل اسمك في سجل العمليات.`
              : 'الدرجة مش هتتغيّر. الطلب هيتقفل كمرفوض وبيتسجّل باسمك.'}
          </p>
          <Field label="ملاحظة (اختيارية)">
            <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="مثال: معتمد بعد مراجعة كراسة الإجابة" />
          </Field>
        </div>
      </Modal>

      {toast && <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />}
    </Layout>
  );
}
