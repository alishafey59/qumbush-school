type P = { size?: number; className?: string };
const base = (size = 20, className = '') => ({
  width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, className
});

export const IconHome = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M9.5 21v-6h5v6" /></svg>);
export const IconUsers = ({ size, className }: P) => (<svg {...base(size, className)}><circle cx="9" cy="8" r="3.2" /><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6" /><path d="M17 5.5a3 3 0 0 1 0 5.8" /><path d="M18.5 14.2c2 .7 3.2 2.3 3.2 4.3" /></svg>);
export const IconTeacher = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M3 7.5 12 3l9 4.5-9 4.5z" /><path d="M7 10v4.5c0 1.7 2.2 3 5 3s5-1.3 5-3V10" /><path d="M21 7.5V14" /></svg>);
export const IconChart = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M4 20V9" /><path d="M10 20V4" /><path d="M16 20v-7" /><path d="M22 20H2" /></svg>);
export const IconCheck = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M20 6 9 17l-5-5" /></svg>);
export const IconShield = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6z" /><path d="m9 12 2 2 4-4" /></svg>);
export const IconSettings = ({ size, className }: P) => (<svg {...base(size, className)}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 9 19.4a1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 4.6 9a1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1z" /></svg>);
export const IconCalendar = ({ size, className }: P) => (<svg {...base(size, className)}><rect x="3" y="5" width="18" height="16" rx="2.5" /><path d="M8 3v4M16 3v4M3 10h18" /></svg>);
export const IconBook = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z" /><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5" /></svg>);
export const IconLogout = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M15 17l5-5-5-5" /><path d="M20 12H9" /><path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6" /></svg>);
export const IconMenu = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M4 7h16M4 12h16M4 17h16" /></svg>);
export const IconSearch = ({ size, className }: P) => (<svg {...base(size, className)}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>);
export const IconPlus = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M12 5v14M5 12h14" /></svg>);
export const IconBell = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M18 9a6 6 0 1 0-12 0c0 5-2 6-2 6h16s-2-1-2-6" /><path d="M10.5 20a2 2 0 0 0 3 0" /></svg>);
export const IconFile = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></svg>);
export const IconClock = ({ size, className }: P) => (<svg {...base(size, className)}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>);
export const IconAlert = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M12 3 2 20h20z" /><path d="M12 9v5M12 17h.01" /></svg>);
export const IconKey = ({ size, className }: P) => (<svg {...base(size, className)}><circle cx="8" cy="15" r="4" /><path d="m11 12 8-8 3 3-2 2-2-2-3 3" /></svg>);
export const IconRefresh = ({ size, className }: P) => (<svg {...base(size, className)}><path d="M21 12a9 9 0 1 1-3-6.7" /><path d="M21 3v6h-6" /></svg>);
