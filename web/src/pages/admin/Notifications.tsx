import { useCallback, useEffect, useMemo, useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Toast, Badge, Select } from '../../components/ui';
import { api, ApiError } from '../../lib/api';
import { useFetch } from '../../lib/useFetch';
import { num, dateTime } from '../../lib/format';

interface Row {
  id: string; student_id: string; full_name: string; student_code: string; class_name: string | null;
  phone: string; kind: 'absence' | 'term_result'; body: string; dedupe_key: string;
  created_at: string; sent_at: string | null; sent_by_name: string | null;
}

const waPhone = (phone: string) => {
  let d = phone.replace(/[^\d]/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  if (!d.startsWith('20')) d = d.startsWith('0') ? '20' + d.slice(1) : '20' + d;
  return d;
};

export default function AdminNotifications() {
  const [onlyOpen, setOnlyOpen] = useState('1');
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'ok' | 'err' } | null>(null);
  const classes = useFetch<{ classes: { id: string; name: string }[] }>('/admin/classes');
  const [classId, setClassId] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const r = await api.get<{ rows: Row[] }>(`/admin/notifications?open=${onlyOpen}`);
      setRows(r.rows);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'تعذّر تحميل الرسائل.');
    } finally { setLoading(false); }
  }, [onlyOpen]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!classId && classes.data?.classes.length) setClassId(classes.data.classes[0].id); }, [classId, classes.data]);

  const markSent = async (id: string) => {
    try {
      await api.post(`/admin/notifications/${id}/sent`);
      setToast({ message: 'تم تعليم الرسالة كمُرسلة', tone: 'ok' });
      await load();
    } catch (e) {
      setToast({ message: e instanceof ApiError ? e.message : 'تعذّر التحديث.', tone: 'err' });
    }
  };

  const scan = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ created: number; threshold: number }>('/admin/notifications/scan');
      setToast({ message: r.created ? `تم تجهيز ${num(r.created)} رسالة غياب (الحد ${num(r.threshold)} أيام)` : 'مفيش رسائل غياب جديدة', tone: 'ok' });
      await load();
    } catch (e) { setToast({ message: e instanceof ApiError ? e.message : 'تعذّر الفحص.', tone: 'err' }); }
    finally { setBusy(false); }
  };

  const prepareResults = async () => {
    if (!classId) { setToast({ message: 'اختر الفصل', tone: 'err' }); return; }
    setBusy(true);
    try {
      const r = await api.post<{ created: number }>('/admin/notifications/results', { classId });
      setToast({ message: r.created ? `تم تجهيز ${num(r.created)} رسالة نتيجة` : 'مفيش نتائج منشورة جديدة', tone: 'ok' });
      await load();
    } catch (e) { setToast({ message: e instanceof ApiError ? e.message : 'تعذّر التجهيز.', tone: 'err' }); }
    finally { setBusy(false); }
  };

  const open = useMemo(() => rows.filter((r) => !r.sent_at).length, [rows]);

  return (
    <Layout title="رسائل أولياء الأمور" subtitle="النظام يجهّز النص، وأنت تبعته من واتسابك بضغطة">
      {toast && <Toast message={toast.message} tone={toast.tone} onDone={() => setToast(null)} />}
      <div className="space-y-4">
        <Card className="card-pad">
          <SectionTitle
            title="الرسائل المستحقة"
            hint="لا يوجد إرسال تلقائي. زر واتساب يفتح المحادثة من رقمك أنت."
            action={
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-36">
                  <Select value={onlyOpen} onChange={setOnlyOpen}
                    options={[{ value: '1', label: 'غير مرسلة' }, { value: '0', label: 'الكل' }]} ariaLabel="تصفية" />
                </div>
                <button className="btn-ghost !px-3 !py-1.5 !text-xs" onClick={scan} disabled={busy}>فحص الغياب</button>
              </div>
            }
          />
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <div className="w-44">
              <Select value={classId} onChange={setClassId}
                options={(classes.data?.classes ?? []).map((c) => ({ value: c.id, label: `فصل ${c.name}` }))} ariaLabel="الفصل" />
            </div>
            <button className="btn-ghost !px-3 !py-2 !text-xs" onClick={prepareResults} disabled={busy}>تجهيز رسائل النتيجة</button>
            <span className="text-[11px] text-ink/45">مستحقة: {num(open)}</span>
          </div>
        </Card>

        {loading ? <Card className="card-pad"><Spinner /></Card>
          : error ? <Card className="card-pad"><ErrorBox message={error} onRetry={load} /></Card>
          : !rows.length ? <Card className="card-pad"><EmptyState title="لا توجد رسائل" hint="الرسائل تظهر لما طالب يتجاوز حد الغياب أو تُجهّز رسائل النتيجة." /></Card>
          : (
            <div className="space-y-3">
              {rows.map((r) => (
                <Card key={r.id} className="card-pad">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold">{r.full_name}</div>
                      <div className="text-[11px] text-ink/45">
                        {r.class_name ? `فصل ${r.class_name} · ` : ''}<span dir="ltr">{r.phone}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={r.kind === 'absence' ? 'bg-amber-50 text-amber-800' : 'bg-brand-50 text-brand-700'}>
                        {r.kind === 'absence' ? 'غياب' : 'نتيجة'}
                      </Badge>
                      {r.sent_at
                        ? <Badge tone="bg-emerald-50 text-emerald-700">أُرسلت</Badge>
                        : <Badge tone="bg-red-50 text-red-700">غير مرسلة</Badge>}
                    </div>
                  </div>
                  <pre className="mt-2 whitespace-pre-wrap rounded-xl bg-paper px-3 py-2 text-[11px] leading-relaxed text-ink/70">{r.body}</pre>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[10px] text-ink/35">
                      {r.sent_at ? `أرسلها ${r.sent_by_name ?? '—'} · ${dateTime(r.sent_at)}` : `جُهّزت ${dateTime(r.created_at)}`}
                    </span>
                    <div className="flex gap-2">
                      <a
                        className="btn-ghost !px-3 !py-1.5 !text-xs"
                        href={`https://wa.me/${waPhone(r.phone)}?text=${encodeURIComponent(r.body)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        إرسال واتساب
                      </a>
                      {!r.sent_at && (
                        <button className="btn-primary !px-3 !py-1.5 !text-xs" onClick={() => markSent(r.id)}>تم</button>
                      )}
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          )}
      </div>
    </Layout>
  );
}
