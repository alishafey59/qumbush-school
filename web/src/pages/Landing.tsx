import { Link } from 'react-router-dom';
import { Crest, SchoolFooter } from '../components/Layout';
import { DemoNotice } from '../components/DemoNotice';
import { IconShield, IconBook, IconChart, IconUsers } from '../components/Icons';

export default function Landing() {
  return (
    <div className="min-h-screen flex flex-col">
      <header className="mx-auto flex w-full max-w-6xl items-center justify-between px-4 py-5 sm:px-6">
        <div className="flex items-center gap-3">
          <Crest size={44} />
          <div className="leading-tight">
            <div className="text-sm font-extrabold sm:text-base">المدرسة النموذجية للغات</div>
            <div className="text-[11px] text-ink/45">نظام إدارة المدرسة</div>
          </div>
        </div>
        <Link to="/login" className="btn-primary">تسجيل الدخول</Link>
      </header>

      <main className="flex-1">
        <div className="mx-auto w-full max-w-6xl px-4 pt-2 sm:px-6"><DemoNotice /></div>
        <section className="mx-auto max-w-6xl px-4 pt-6 sm:px-6 sm:pt-14">
          <div className="grid items-center gap-10 lg:grid-cols-2">
            <div>
              <span className="badge bg-gold-100 text-gold-500">العام الدراسي 2026/2027</span>
              <h1 className="mt-4 text-3xl font-extrabold leading-tight sm:text-5xl">
                إدارة المدرسة، <span className="text-brand-600">في مكان واحد.</span>
              </h1>
              <p className="mt-4 max-w-xl text-sm leading-relaxed text-ink/60 sm:text-base">
                الدرجات والحضور والواجبات والإعلانات والجدول الدراسي — لكل حساب صلاحياته، ولكل طالب بياناته وحدها.
                صُمم ليعمل من الهاتف أولًا.
              </p>
              <div className="mt-7 flex flex-wrap gap-3">
                <Link to="/login" className="btn-primary px-6 py-3">ابدأ الآن</Link>
                <a href="#features" className="btn-ghost px-6 py-3">اعرف المزيد</a>
              </div>
              <p className="mt-4 text-[11px] text-ink/40">
                الدخول للطلاب بكود المدرسة + الرقم السري الذي تصدره الإدارة. لا يوجد تسجيل ذاتي.
              </p>
            </div>

            <div className="card card-pad relative overflow-hidden">
              <div className="absolute -left-10 -top-10 h-40 w-40 rounded-full bg-brand-50" />
              <div className="relative">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-bold text-ink/45">ملخص اليوم</div>
                    <div className="text-lg font-extrabold">لوحة إدارة المدرسة</div>
                  </div>
                  <Crest size={36} />
                </div>
                <div className="mt-5 grid grid-cols-2 gap-3">
                  {[
                    ['الطلاب', '١٢', 'bg-brand-50 text-brand-700'],
                    ['المدرسون', '٤', 'bg-gold-100 text-gold-500'],
                    ['الفصول', '٣', 'bg-emerald-50 text-emerald-700'],
                    ['بانتظار المراجعة', '١', 'bg-amber-50 text-amber-700']
                  ].map(([label, value, tone]) => (
                    <div key={label} className="rounded-xl border border-line/70 p-3">
                      <div className="text-[11px] font-bold text-ink/45">{label}</div>
                      <div className={`mt-1 inline-flex rounded-lg px-2 py-0.5 text-xl font-extrabold tabular-nums ${tone}`}>{value}</div>
                    </div>
                  ))}
                </div>
                <div className="mt-4 rounded-xl bg-paper p-3 text-[11px] text-ink/50">
                  هذه أرقام توضيحية للعرض فقط. بعد تسجيل الدخول تظهر البيانات الحقيقية من قاعدة البيانات.
                </div>
              </div>
            </div>
          </div>
        </section>

        <section id="features" className="mx-auto max-w-6xl px-4 py-14 sm:px-6">
          <h2 className="text-lg font-extrabold">ما يقدمه النظام</h2>
          <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { icon: <IconChart />, title: 'درجات بدورة اعتماد', text: 'المدرس يُدخل ويرسل، والمدير يعتمد أو يعيد بسبب، ثم تُنشر للطالب وولي الأمر.' },
              { icon: <IconUsers />, title: 'حضور وغياب دقيق', text: 'سجل لكل حصة، بلا تكرار، مع تنبيه إداري عند تجاوز حد الغياب.' },
              { icon: <IconBook />, title: 'واجبات وإعلانات وملفات', text: 'لكل مادة وفصل، بصلاحيات واضحة ومنع الوصول لغير المصرح لهم.' },
              { icon: <IconShield />, title: 'صلاحيات على مستوى قاعدة البيانات', text: 'كل استعلام يمر بسياسات RLS، فلا يرى الطالب بيانات طالب آخر حتى لو غيّر الرابط.' }
            ].map((f) => (
              <div key={f.title} className="card card-pad">
                <span className="grid h-10 w-10 place-items-center rounded-xl bg-brand-50 text-brand-600">{f.icon}</span>
                <h3 className="mt-3 text-sm font-extrabold">{f.title}</h3>
                <p className="mt-1.5 text-xs leading-relaxed text-ink/55">{f.text}</p>
              </div>
            ))}
          </div>
        </section>
      </main>
      <SchoolFooter />
    </div>
  );
}
