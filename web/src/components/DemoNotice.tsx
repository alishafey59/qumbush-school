import { useEffect, useState } from 'react';
import { api } from '../lib/api';

/**
 * النص في مكان واحد بس — أي صفحة بتعرض البانر بتقرأ من هنا.
 * البانر بيظهر أوتوماتيك لما السيرفر يقول إن الاستيراد مقفول (نسخة العرض)،
 * فمفيش نسخة تانية من النص مكتوبة بالإيد في أي صفحة.
 */
export const DEMO_NOTICE = 'بيانات العرض تجريبية. من فضلك ما تبعتش بيانات طلاب حقيقية أو ملفات إكسل.';

let demoMode: boolean | null = null;

/** بتقول للكود التاني (زي شاشة الدخول) إذا إحنا في نسخة العرض ولا لأ. */
export async function isDemoMode(): Promise<boolean> {
  if (demoMode !== null) return demoMode;
  try {
    const d = await api.get<{ importsDisabled?: boolean }>('/health');
    demoMode = !!d?.importsDisabled;
  } catch { demoMode = false; }
  return demoMode;
}

function useDemoMode(): boolean {
  const [demo, setDemo] = useState(demoMode === true);
  useEffect(() => {
    if (demoMode !== null) { setDemo(demoMode); return; }
    let alive = true;
    api.get<{ importsDisabled?: boolean }>('/health')
      .then((d) => { demoMode = !!d?.importsDisabled; if (alive) setDemo(demoMode); })
      .catch(() => { /* الصحة مش متاحة — مفيش بانر */ });
    return () => { alive = false; };
  }, []);
  return demo;
}

export function DemoNotice({ className = '' }: { className?: string }) {
  const demo = useDemoMode();
  if (!demo) return null;
  return (
    <div
      role="note"
      className={`rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-center text-[11.5px] font-bold leading-relaxed text-amber-900 print:hidden ${className}`}
    >
      {DEMO_NOTICE}
    </div>
  );
}
