import { useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Modal, Field, Toast, Badge } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';
import { num, dateTime, statusTone, STATUS_LABELS } from '../../lib/format';

interface Pending { exam_id: string; title: string; max_score: number; subject_name: string; class_name: string; teacher_name: string | null; graded: number; submitted_at: string; avg_score: number | null }
interface Ready { exam_id: string; title: string; class_name: string; subject_name: string; approved: number }
interface Grade { id: string; score: number | null; status: string; full_name: string; student_code: string }

export default function AdminGrades() {
  const { data, loading, error, reload } = useFetch<{ pending: Pending[]; readyToPublish: Ready[] }>('/admin/grades/review');
  const [open, setOpen] = useState<Pending | null>(null);
  const [grades, setGrades] = useState<Grade[]>([]);
  const [loadingGrades, setLoadingGrades] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');

  const openExam = async (p: Pending) => {
    setOpen(p); setGrades([]); setNote(''); setLoadingGrades(true);
    try {
      const res = await api.get<{ grades: Grade[] }>(`/admin/exams/${p.exam_id}/grades`);
      setGrades(res.grades);
    } catch (e: any) { setToast(e.message ?? 'تعذّر تحميل الدرجات'); }
    finally { setLoadingGrades(false); }
  };

  const approveAll = async () => {
    if (!open) return;
    setBusy(true);
    try {
      const submitted = grades.filter((g) => g.status === 'submitted');
      for (const g of submitted) await api.post(`/admin/grades/${g.id}/approve`);
      setToast(`تم اعتماد ${num(submitted.length)} درجة.`);
      setOpen(null);
      await reload();
    } catch (e: any) { setToast(e.message ?? 'تعذّر الاعتماد'); }
    finally { setBusy(false); }
  };

  const returnAll = async () => {
    if (!open) return;
    if (note.trim().length < 3) { setToast('اكتب سبب الإعادة أولًا'); return; }
    setBusy(true);
    try {
      const submitted = grades.filter((g) => g.status === 'submitted');
      for (const g of submitted) await api.post(`/admin/grades/${g.id}/return`, { note: note.trim() });
      setToast(`تم إعادة ${num(submitted.length)} درجة للمدرس.`);
      setOpen(null);
      await reload();
    } catch (e: any) { setToast(e.message ?? 'تعذّر الإعادة'); }
    finally { setBusy(false); }
  };

  const publish = async (r: Ready) => {
    try {
      const res = await api.post<{ published: number }>(`/admin/exams/${r.exam_id}/publish`);
      setToast(`تم نشر ${num(res.published)} درجة للطلاب وأولياء الأمور.`);
      await reload();
    } catch (e: any) { setToast(e.message ?? 'تعذّر النشر'); }
  };

  return (
    <Layout title="مراجعة الدرجات" subtitle="اعتمد أو أعد للمدرس بسبب، ثم انشر النتائج المعتمدة">
      {loading ? <Spinner /> : error ? <ErrorBox message={error} onRetry={reload} /> : (
        <div className="space-y-4">
          <Card className="card-pad">
            <SectionTitle title="بانتظار المراجعة" hint="المدرس أرسل هذه المجموعات ولم تُعتمد بعد." />
            {!data?.pending.length ? <EmptyState title="لا توجد مجموعات بانتظار المراجعة" /> : (
              <ul className="space-y-2">
                {data.pending.map((p) => (
                  <li key={p.exam_id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line/70 p-3">
                    <div>
                      <div className="text-sm font-bold">{p.title}</div>
                      <div className="text-[11px] text-ink/45">
                        {p.subject_name} · {p.class_name} · {p.teacher_name ?? '—'} · {num(p.graded)} طالب · أُرسلت {dateTime(p.submitted_at)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone="bg-amber-50 text-amber-700">متوسط {num(p.avg_score)} / {num(p.max_score)}</Badge>
                      <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => openExam(p)}>مراجعة واعتماد</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="card-pad">
            <SectionTitle title="معتمدة وجاهزة للنشر" hint="النشر يُظهر النتائج للطالب وولي الأمر ويُرسل إشعارًا." />
            {!data?.readyToPublish.length ? <EmptyState title="لا توجد نتائج جاهزة للنشر" /> : (
              <ul className="space-y-2">
                {data.readyToPublish.map((r) => (
                  <li key={r.exam_id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line/70 p-3">
                    <div>
                      <div className="text-sm font-bold">{r.title}</div>
                      <div className="text-[11px] text-ink/45">{r.subject_name} · {r.class_name} · {num(r.approved)} درجة معتمدة</div>
                    </div>
                    <button className="btn-gold !px-3 !py-1.5 text-xs" onClick={() => publish(r)}>نشر النتائج</button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}

      <Modal open={!!open} onClose={() => setOpen(null)} title={open ? `مراجعة: ${open.title}` : ''}
        footer={<>
          <button className="btn-danger" onClick={returnAll} disabled={busy}>إعادة للمدرس</button>
          <button className="btn-primary" onClick={approveAll} disabled={busy}>{busy ? 'جارٍ…' : 'اعتماد الكل'}</button>
        </>}>
        {loadingGrades ? <Spinner label="جارٍ تحميل الدرجات…" /> : (
          <div className="space-y-3">
            <div className="max-h-72 overflow-auto rounded-xl border border-line">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-paper"><tr className="table-head text-right"><th className="px-3 py-2">الطالب</th><th className="px-3 py-2">الدرجة</th><th className="px-3 py-2">الحالة</th></tr></thead>
                <tbody className="divide-y divide-line/70">
                  {grades.map((g) => (
                    <tr key={g.id}>
                      <td className="px-3 py-2">{g.full_name}</td>
                      <td className="px-3 py-2 tabular-nums font-bold">{g.score == null ? '—' : num(g.score)}</td>
                      <td className="px-3 py-2"><Badge tone={statusTone(g.status)}>{STATUS_LABELS[g.status]}</Badge></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Field label="سبب الإعادة (مطلوب عند الإعادة فقط)">
              <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="مثال: درجة الطالب الثالث غير مطابقة لكشف الإجابات." />
            </Field>
          </div>
        )}
      </Modal>

      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
