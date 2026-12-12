import { useEffect, useState } from 'react';

/**
 * زر «ثبّت التطبيق»: يظهر فقط عندما يعرض المتصفح إمكانية التثبيت
 * (beforeinstallprompt)، ولا يظهر على iOS لأن سفاري لا يدعم التثبيت البرمجي.
 */
export function InstallButton() {
  const [evt, setEvt] = useState<any>(null);
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    const ua = navigator.userAgent;
    setIsIOS(/iPad|iPhone|iPod/.test(ua) || (ua.includes('Macintosh') && 'ontouchend' in document));
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setEvt(e);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    const onInstalled = () => setEvt(null);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (!evt || isIOS) return null;

  return (
    <button
      className="btn-ghost !px-3 !py-1.5 !text-xs"
      onClick={async () => {
        try {
          await evt.prompt();
        } finally {
          setEvt(null);
        }
      }}
    >
      ثبّت التطبيق
    </button>
  );
}
