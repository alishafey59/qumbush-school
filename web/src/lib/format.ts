const nf = new Intl.NumberFormat('ar-EG-u-nu-latn');
const df = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { dateStyle: 'medium', timeZone: 'Africa/Cairo' });
const dtf = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo' });

export const num = (v: unknown) => (v == null || v === '' ? '—' : nf.format(Number(v)));
export const date = (v: unknown) => (v ? df.format(new Date(v as string)) : '—');
export const dateTime = (v: unknown) => (v ? dtf.format(new Date(v as string)) : '—');
export const pct = (v: unknown) => (v == null ? '—' : `${nf.format(Number(v))}%`);

export const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

export const STATUS_LABELS: Record<string, string> = {
  draft: 'مسودة',
  submitted: 'بانتظار المراجعة',
  approved: 'معتمدة',
  returned: 'معادة للتعديل',
  published: 'منشورة',
  present: 'حاضر',
  absent: 'غائب',
  late: 'متأخر',
  excused: 'بعذر',
  active: 'نشط',
  suspended: 'موقوف',
  graduated: 'متخرج',
  left: 'منقطع'
};

export const statusTone = (s: string): string => {
  switch (s) {
    case 'published': case 'approved': case 'present': case 'active': return 'bg-emerald-50 text-emerald-700';
    case 'submitted': case 'late': return 'bg-amber-50 text-amber-700';
    case 'returned': case 'absent': case 'suspended': return 'bg-red-50 text-red-700';
    case 'draft': case 'excused': return 'bg-slate-100 text-slate-600';
    default: return 'bg-brand-50 text-brand-700';
  }
};
