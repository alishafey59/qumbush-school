import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useAuth, roleLabel, homeFor } from '../lib/auth';
import { InstallButton } from './InstallButton';
import { DemoNotice } from './DemoNotice';
import { api } from '../lib/api';
import {
  IconHome, IconUsers, IconTeacher, IconChart, IconShield, IconSettings, IconLogout, IconMenu, IconBell, IconFile, IconCalendar, IconBook, IconKey, IconAlert
} from './Icons';

export interface NavItem { to: string; label: string; icon: ReactNode; end?: boolean }

export const NAV: Record<string, NavItem[]> = {
  admin: [
    { to: '/admin', label: 'لوحة التحكم', icon: <IconHome />, end: true },
    { to: '/admin/students', label: 'الطلاب', icon: <IconUsers /> },
    { to: '/admin/daily', label: 'الدفتر اليومي', icon: <IconCalendar /> },
    { to: '/admin/notifications', label: 'رسائل أولياء الأمور', icon: <IconBell /> },
    { to: '/admin/staff', label: 'المدرسون وأولياء الأمور', icon: <IconTeacher /> },
    { to: '/admin/grades', label: 'مراجعة الدرجات', icon: <IconChart /> },
    { to: '/admin/grade-changes', label: 'طلبات تصحيح الدرجات', icon: <IconAlert /> },
    { to: '/admin/exams', label: 'الامتحانات', icon: <IconBook /> },
    { to: '/admin/components', label: 'مكوّنات التقييم', icon: <IconChart /> },
    { to: '/results', label: 'نتيجة الترم', icon: <IconChart /> },
    { to: '/admin/import', label: 'استيراد الطلاب', icon: <IconUsers /> },
    { to: '/admin/content', label: 'الواجبات والإعلانات', icon: <IconBook /> },
    { to: '/admin/files', label: 'الملفات', icon: <IconFile /> },
    { to: '/admin/timetable', label: 'الجدول الدراسي', icon: <IconCalendar /> },
    { to: '/admin/absences', label: 'غياب المدرس والبديل', icon: <IconAlert /> },
    { to: '/messages', label: 'الرسائل', icon: <IconBell /> },
    { to: '/admin/export', label: 'تصدير التقارير', icon: <IconChart /> },
    { to: '/admin/recovery', label: 'استعادة الدخول', icon: <IconKey /> },
    { to: '/admin/audit', label: 'سجل العمليات', icon: <IconShield /> },
    { to: '/admin/settings', label: 'الإعدادات', icon: <IconSettings /> }
  ],
  teacher: [
    { to: '/teacher', label: 'لوحة المدرس', icon: <IconHome />, end: true },
    { to: '/notifications', label: 'الإشعارات', icon: <IconBell /> },
    { to: '/teacher/attendance', label: 'تسجيل الحضور', icon: <IconUsers /> },
    { to: '/teacher/daily', label: 'الدفتر اليومي', icon: <IconCalendar /> },
    { to: '/teacher/content', label: 'الواجبات والإعلانات', icon: <IconBook /> },
    { to: '/teacher/files', label: 'الملفات', icon: <IconFile /> },
    { to: '/teacher/timetable', label: 'الجدول', icon: <IconCalendar /> },
    { to: '/messages', label: 'الرسائل', icon: <IconBell /> },
    { to: '/teacher/export', label: 'تصدير', icon: <IconChart /> }
  ],
  student: [
    { to: '/student', label: 'صفحتي', icon: <IconHome />, end: true },
    { to: '/notifications', label: 'الإشعارات', icon: <IconBell /> },
    { to: '/student/timetable', label: 'الجدول والامتحانات', icon: <IconCalendar /> },
    { to: '/results', label: 'نتيجتي', icon: <IconChart /> },
    { to: '/messages', label: 'الرسائل', icon: <IconBell /> }
  ],
  guardian: [
    { to: '/guardian', label: 'متابعة الأبناء', icon: <IconHome />, end: true },
    { to: '/notifications', label: 'الإشعارات', icon: <IconBell /> },
    { to: '/guardian/timetable', label: 'الجدول والامتحانات', icon: <IconCalendar /> },
    { to: '/results', label: 'النتيجة', icon: <IconChart /> },
    { to: '/messages', label: 'الرسائل', icon: <IconBell /> }
  ]
};

export function Crest({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden>
      <rect width="512" height="512" rx="96" fill="#0B3B2C" />
      <path d="M256 96l128 56v112c0 78-52 132-128 152-76-20-128-74-128-152V152z" fill="#0E4A38" stroke="#C6A15B" strokeWidth="12" />
      <text x="256" y="316" fontFamily="Tajawal, Tahoma, sans-serif" fontSize="190" fontWeight="700" fill="#F6EEDC" textAnchor="middle">ق</text>
    </svg>
  );
}

export function Layout({ title, subtitle, children, actions }: { title: string; subtitle?: string; children: ReactNode; actions?: ReactNode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const location = useLocation();
  if (!user) return null;
  const items = NAV[user.role] ?? [];

  // عدّاد غير المقروء: يُحدَّث عند كل انتقال بين الصفحات (بلا استعلام متكرر)
  useEffect(() => {
    let alive = true;
    api.get<{ unread: number }>('/notifications')
      .then((d) => { if (alive) setUnread(d.unread); })
      .catch(() => { /* الشبكة مقطوعة: منعرضش عدّاد غلط */ });
    return () => { alive = false; };
  }, [location.pathname]);

  const doLogout = async () => { await logout(); navigate('/login', { replace: true }); };

  const sidebar = (
    <div className="flex h-full flex-col bg-brand-800 text-white">
      <div className="flex items-center gap-3 px-5 py-5 border-b border-white/10">
        <Crest size={40} />
        <div className="leading-tight">
          <div className="text-sm font-extrabold">المدرسة النموذجية</div>
          <div className="text-[11px] text-brand-100/60">الثانوية المشتركة</div>
        </div>
      </div>
      <nav className="flex-1 space-y-1 p-3 overflow-y-auto">
        {items.map((it) => (
          <NavLink
            key={it.to}
            to={it.to}
            end={it.end}
            onClick={() => setOpen(false)}
            className={({ isActive }) => `nav-item ${isActive ? 'nav-item-active' : ''}`}
          >
            <span className="text-brand-200">{it.icon}</span>
            <span>{it.label}</span>
          </NavLink>
        ))}
      </nav>
      <div className="border-t border-white/10 p-3">
        <div className="mb-2 rounded-xl bg-white/5 px-3 py-2.5">
          <div className="text-xs font-bold truncate">{user.fullName}</div>
          <div className="text-[11px] text-brand-100/60">{roleLabel[user.role]}</div>
        </div>
        <button onClick={doLogout} className="nav-item w-full !text-brand-100/70">
          <IconLogout size={18} />
          <span>تسجيل الخروج</span>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex">
      <aside className="hidden lg:block w-64 shrink-0 sticky top-0 h-screen print:hidden">{sidebar}</aside>

      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-ink/50" onClick={() => setOpen(false)} />
          <div className="absolute inset-y-0 right-0 w-72 shadow-pop">{sidebar}</div>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 border-b border-line/70 bg-paper/90 backdrop-blur print:hidden">
          <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3 sm:px-6">
            <button className="lg:hidden rounded-lg p-2 text-ink/60 hover:bg-white" onClick={() => setOpen(true)} aria-label="القائمة">
              <IconMenu size={20} />
            </button>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-base font-extrabold sm:text-lg">{title}</h1>
              {subtitle && <p className="truncate text-[11px] text-ink/50">{subtitle}</p>}
            </div>
            {actions}
            <button
              type="button"
              onClick={() => navigate('/notifications')}
              className="relative rounded-lg p-2 text-ink/60 hover:bg-white"
              aria-label={unread ? `الإشعارات: ${unread} غير مقروء` : 'الإشعارات'}
            >
              <IconBell size={20} />
              {unread > 0 && (
                <span className="absolute -top-0.5 left-0 grid h-4 min-w-4 place-items-center rounded-full bg-red-600 px-1 text-[10px] font-extrabold text-white">
                  {unread > 99 ? '99+' : unread}
                </span>
              )}
            </button>
            <InstallButton />
            <div className="hidden sm:flex items-center gap-2 rounded-xl border border-line bg-white px-3 py-1.5">
              <span className="grid h-7 w-7 place-items-center rounded-lg bg-brand-50 text-[11px] font-extrabold text-brand-700">
                {user.fullName.slice(0, 1)}
              </span>
              <span className="text-xs font-bold">{user.fullName}</span>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl min-w-0 flex-1 overflow-x-hidden px-4 py-5 sm:px-6 sm:py-7 pb-24 lg:pb-10">
          <DemoNotice className="mb-4" />
          {children}
        </main>

        <nav className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-line bg-white/95 backdrop-blur pb-[env(safe-area-inset-bottom)] print:hidden">
          <div className="flex">
            {items.slice(0, 4).map((it) => (
              <NavLink key={it.to} to={it.to} end={it.end}
                className={({ isActive }) => `flex flex-1 flex-col items-center gap-1 py-2.5 text-[10px] font-bold ${isActive ? 'text-brand-700' : 'text-ink/40'}`}>
                {it.icon}
                <span>{it.label.split(' ')[0]}</span>
              </NavLink>
            ))}
            <button onClick={doLogout} className="flex flex-1 flex-col items-center gap-1 py-2.5 text-[10px] font-bold text-ink/40">
              <IconLogout size={20} />
              <span>خروج</span>
            </button>
          </div>
        </nav>
      </div>
    </div>
  );
}

export function SchoolFooter() {
  return (
    <footer className="border-t border-line/70 py-6 text-center text-[11px] text-ink/40">
      المدرسة النموذجية للغات — نظام إدارة المدرسة
    </footer>
  );
}

export { IconBell, IconFile, IconCalendar, homeFor };
