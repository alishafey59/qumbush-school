import { useState } from 'react';
import { Layout } from '../../components/Layout';
import { Card, SectionTitle, Field, Select } from '../../components/ui';
import { useSchoolOptions } from '../../lib/options';
import { useAuth } from '../../lib/auth';
import { IconFile } from '../../components/Icons';

export default function ExportPage() {
  const { user } = useAuth();
  const opts = useSchoolOptions();
  const [classId, setClassId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const isAdmin = user?.role === 'admin';

  const qs = (extra: Record<string, string> = {}) => {
    const p = new URLSearchParams();
    if (classId) p.set('classId', classId);
    for (const [k, v] of Object.entries(extra)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `?${s}` : '';
  };

  return (
    <Layout title="تصدير التقارير" subtitle="ملفات CSV تُفتح في Excel بالعربي — تُسجَّل في سجل العمليات">
      <div className="space-y-4">
        <Card className="card-pad">
          <SectionTitle title="نطاق التصدير" hint="اختر الفصل (اختياري) والفترة الزمنية للحضور." />
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="الفصل">
              <Select value={classId} onChange={setClassId} placeholder="كل الفصول (حسب صلاحيتك)"
                options={opts.classes.map((c) => ({ value: c.id, label: `فصل ${c.name}` }))} />
            </Field>
            <Field label="من تاريخ"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="إلى تاريخ"><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          </div>
        </Card>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Card className="card-pad">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand-50 text-brand-600"><IconFile size={18} /></span>
            <h3 className="mt-3 text-sm font-extrabold">الدرجات</h3>
            <p className="mt-1 text-xs text-ink/55">كل الدرجات مع حالتها وتاريخ النشر، داخل نطاقك فقط.</p>
            <a className="btn-primary mt-4 w-full" href={`/api/export/grades.csv${qs()}`}>تنزيل CSV</a>
          </Card>

          <Card className="card-pad">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-gold-100 text-gold-500"><IconFile size={18} /></span>
            <h3 className="mt-3 text-sm font-extrabold">الحضور والغياب</h3>
            <p className="mt-1 text-xs text-ink/55">سجل الحضور لكل حصة، مع فلترة بالفترة الزمنية.</p>
            <a className="btn-primary mt-4 w-full" href={`/api/export/attendance.csv${qs({ from, to })}`}>تنزيل CSV</a>
          </Card>

          {isAdmin && (
            <Card className="card-pad">
              <span className="grid h-10 w-10 place-items-center rounded-xl bg-emerald-50 text-emerald-700"><IconFile size={18} /></span>
              <h3 className="mt-3 text-sm font-extrabold">بيانات الطلاب</h3>
              <p className="mt-1 text-xs text-ink/55">الاسم، الكود، الفصل، الحالة، وأيام الغياب. (المدير فقط)</p>
              <a className="btn-primary mt-4 w-full" href="/api/export/students.csv">تنزيل CSV</a>
            </Card>
          )}
        </div>

        <Card className="card-pad">
          <p className="text-[11px] leading-relaxed text-ink/45">
            الملفات تُنشأ عند الطلب من قاعدة البيانات، وتُفتح في Excel بترميز UTF-8 مع BOM حتى تظهر الحروف العربية صحيحة.
            كل عملية تصدير تُسجَّل في سجل العمليات باسم من قام بها.
          </p>
        </Card>
      </div>
    </Layout>
  );
}
