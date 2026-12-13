/** المصروفات: بنود، دفعات، متأخرات، ملخص. المدير بس — والحد في الداتابيز. */
import { useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Spinner, ErrorBox, EmptyState, Select, Field, Toast, Badge, StatCard } from '../../components/ui';
import { useFetch } from '../../lib/useFetch';
import { api } from '../../lib/api';
import { num } from '../../lib/format';

interface Item { id: string; name: string; amount: string; scope: string; class_id: string | null; class_name: string | null; due_date: string; is_active: boolean }
interface Pay { id: string; receipt_no: string; student_name: string; item_name: string | null; amount: string; paid_at: string; method: string; recorded_by_name: string; voided_at: string | null; void_reason: string | null }
interface Out { student_id: string; student_name: string; class_name: string; due: string; paid: string; remaining: string; oldest_due: string | null }
interface Sum { collected: string; outstanding: string; paymentsCount: number; monthStart: string }
interface Stud { id: string; student_name: string; class_id: string; class_name: string }

const METHODS: Record<string, string> = { cash: 'كاش', vodafone: 'فودافون كاش', instapay: 'إنستاباي', transfer: 'تحويل بنكي', other: 'أخرى' };
const money = (v: any) => `${num(Number(v ?? 0))} ج`;

export default function AdminFees() {
  const items = useFetch<{ items: Item[] }>('/fees/items');
  const pays = useFetch<{ payments: Pay[] }>('/fees/payments');
  const outs = useFetch<{ students: Out[]; count: number; totalRemaining: number }>('/fees/outstanding');
  const sum = useFetch<Sum>('/fees/summary');
  const studs = useFetch<{ students: Stud[] }>('/fees/students');
  const classes = useFetch<{ classes: { id: string; name: string }[] }>('/fees/classes');

  const [toast, setToast] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const [itemName, setItemName] = useState('');
  const [itemAmount, setItemAmount] = useState('');
  const [itemScope, setItemScope] = useState('class');
  const [itemClass, setItemClass] = useState('');
  const [itemDue, setItemDue] = useState('');

  const [payStudent, setPayStudent] = useState('');
  const [payItem, setPayItem] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(new Date().toLocaleDateString('en-CA'));
  const [payMethod, setPayMethod] = useState('cash');
  const [payNote, setPayNote] = useState('');
  const [lastReceipt, setLastReceipt] = useState<{ id: string; receiptNo: string } | null>(null);

  const reloadAll = () => { items.reload(); pays.reload(); outs.reload(); sum.reload(); };

  const addItem = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      await api.post('/fees/items', {
        name: itemName, amount: Number(itemAmount), scope: itemScope,
        classId: itemScope === 'class' ? itemClass : null, dueDate: itemDue
      });
      setItemName(''); setItemAmount(''); setItemDue(''); setToast('تم إضافة البند');
      reloadAll();
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر إضافة البند'); } finally { setBusy(false); }
  };

  const addPayment = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      const r: any = await api.post('/fees/payments', {
        studentId: payStudent, itemId: payItem || null, amount: Number(payAmount),
        paidAt: payDate, method: payMethod, note: payNote || undefined
      });
      setLastReceipt(r); setPayAmount(''); setPayNote(''); setToast('تم تسجيل الدفعة');
      reloadAll();
    } catch (e2: any) { setErr(e2.message ?? 'تعذّر تسجيل الدفعة'); } finally { setBusy(false); }
  };

  const voidPay = async (p: Pay) => {
    const reason = window.prompt(`سبب إلغاء الإيصال ${p.receipt_no}؟ (بيتسجل باسمك)`);
    if (!reason || reason.trim().length < 3) return;
    setErr('');
    try { await api.post(`/fees/payments/${p.id}/void`, { reason }); setToast('اتلغت الدفعة'); reloadAll(); }
    catch (e2: any) { setErr(e2.message ?? 'تعذّر الإلغاء'); }
  };

  return (
    <Layout title="المصروفات" subtitle="بنود، دفعات، متأخرات — دفعات بسيطة والمتبقي بيتحسب">
      <div className="space-y-4">
        {err && <ErrorBox message={err} />}
        {sum.data && (
          <div className="grid gap-3 sm:grid-cols-3">
            <StatCard label="محصّل هذا الشهر" value={money(sum.data.collected)} hint={`${sum.data.paymentsCount} دفعة`} tone="emerald" />
            <StatCard label="إجمالي المتأخرات" value={money(sum.data.outstanding)} tone="red" />
            <StatCard label="طلاب عليهم متأخرات" value={num(outs.data?.count ?? 0)} tone="gold" />
          </div>
        )}

        <Card className="card-pad">
          <SectionTitle title="بنود المصروفات" hint="بند للمدرسة كلها أو لفصل معيّن" />
          <form onSubmit={addItem} className="grid gap-3 sm:grid-cols-5">
            <Field label="اسم البند"><input className="input" value={itemName} onChange={(e) => setItemName(e.target.value)} placeholder="مصروفات الترم الأول" /></Field>
            <Field label="المبلغ (ج)"><input className="input" inputMode="decimal" value={itemAmount} onChange={(e) => setItemAmount(e.target.value)} placeholder="1500" /></Field>
            <Field label="النطاق">
              <Select value={itemScope} onChange={setItemScope} options={[{ value: 'class', label: 'فصل' }, { value: 'school', label: 'المدرسة كلها' }]} />
            </Field>
            {itemScope === 'class' && (
              <Field label="الفصل">
                <Select value={itemClass} onChange={setItemClass} options={(classes.data?.classes ?? []).map((c) => ({ value: c.id, label: c.name }))} />
              </Field>
            )}
            <Field label="تاريخ الاستحقاق"><input className="input" type="date" value={itemDue} onChange={(e) => setItemDue(e.target.value)} /></Field>
            <div className="sm:col-span-5"><button className="btn-primary" disabled={busy}>إضافة البند</button></div>
          </form>
          {items.loading && <Spinner />}
          {items.error && <ErrorBox message={items.error} />}
          {items.data && (
            <div className="mt-3 divide-y divide-slate-100">
              {items.data.items.map((it) => (
                <div key={it.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span className="font-bold">{it.name}</span>
                  <span className="text-ink/60">{it.scope === 'school' ? 'المدرسة كلها' : it.class_name}</span>
                  <span className="font-extrabold">{money(it.amount)}</span>
                  <span className="text-xs text-ink/50" dir="ltr">{String(it.due_date).slice(0, 10)}</span>
                </div>
              ))}
              {items.data.items.length === 0 && <EmptyState title="مفيش بنود لسه" hint="ابدأ ببند واحد." />}
            </div>
          )}
        </Card>

        <Card className="card-pad">
          <SectionTitle title="تسجيل دفعة" hint="بيطلع إيصال برقم تلقائي" />
          <form onSubmit={addPayment} className="grid gap-3 sm:grid-cols-6">
            <Field label="الطالب">
              <Select value={payStudent} onChange={setPayStudent} options={(studs.data?.students ?? []).map((s) => ({ value: s.id, label: `${s.student_name} — ${s.class_name}` }))} />
            </Field>
            <Field label="البند (اختياري)">
              <Select value={payItem} onChange={setPayItem} options={[{ value: '', label: 'بلا بند' }, ...(items.data?.items ?? []).map((i) => ({ value: i.id, label: i.name }))]} />
            </Field>
            <Field label="المبلغ (ج)"><input className="input" inputMode="decimal" value={payAmount} onChange={(e) => setPayAmount(e.target.value)} /></Field>
            <Field label="التاريخ"><input className="input" type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} /></Field>
            <Field label="الطريقة">
              <Select value={payMethod} onChange={setPayMethod} options={Object.entries(METHODS).map(([v, l]) => ({ value: v, label: l }))} />
            </Field>
            <Field label="ملاحظة"><input className="input" value={payNote} onChange={(e) => setPayNote(e.target.value)} /></Field>
            <div className="sm:col-span-6 flex flex-wrap items-center gap-3">
              <button className="btn-primary" disabled={busy}>تسجيل الدفعة</button>
              {lastReceipt && (
                <a className="btn-ghost" href={`/admin/fees/receipt/${lastReceipt.id}`} target="_blank" rel="noreferrer">
                  إيصال {lastReceipt.receiptNo}
                </a>
              )}
            </div>
          </form>
        </Card>

        <Card className="card-pad">
          <SectionTitle title="المتأخرات" hint="كل طالب عليه فلوس، وكام، ومن إمتى" />
          {outs.loading && <Spinner />}
          {outs.error && <ErrorBox message={outs.error} />}
          {outs.data && outs.data.students.length === 0 && <EmptyState title="مفيش متأخرات" hint="كل الطلاب سددوا." />}
          {outs.data && outs.data.students.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="text-ink/60">
                  <tr><th className="py-1">الطالب</th><th>الفصل</th><th>المستحق</th><th>المدفوع</th><th>المتبقي</th><th>أقدم استحقاق</th></tr>
                </thead>
                <tbody>
                  {outs.data.students.map((s) => (
                    <tr key={s.student_id} className="border-t border-slate-100">
                      <td className="py-1 font-bold">{s.student_name}</td>
                      <td>{s.class_name}</td>
                      <td>{money(s.due)}</td>
                      <td>{money(s.paid)}</td>
                      <td className="font-extrabold text-red-700">{money(s.remaining)}</td>
                      <td className="text-ink/50" dir="ltr">{s.oldest_due ? String(s.oldest_due).slice(0, 10) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card className="card-pad">
          <SectionTitle title="آخر الدفعات" hint="مافيش حذف: التصحيح بإلغاء مسجّل" />
          {pays.loading && <Spinner />}
          {pays.data && (
            <div className="divide-y divide-slate-100">
              {pays.data.payments.slice(0, 30).map((p) => (
                <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span className="font-bold">{p.student_name}</span>
                  <span className="font-extrabold">{money(p.amount)}</span>
                  <span className="text-xs text-ink/60">{METHODS[p.method] ?? p.method} · <span dir="ltr">{String(p.paid_at).slice(0, 10)}</span> · {p.recorded_by_name}</span>
                  <span className="text-xs text-ink/50" dir="ltr">{p.receipt_no}</span>
                  {p.voided_at ? <Badge tone="bg-red-50 text-red-700">ملغاة: {p.void_reason}</Badge> : (
                    <span className="flex gap-2">
                      <a className="text-xs font-bold text-brand-700 underline" href={`/admin/fees/receipt/${p.id}`} target="_blank" rel="noreferrer">إيصال</a>
                      <button type="button" className="text-xs font-bold text-red-700 underline" onClick={() => voidPay(p)}>إلغاء</button>
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
      {toast && <Toast message={toast} onDone={() => setToast('')} />}
    </Layout>
  );
}
