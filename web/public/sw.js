/* خدمة العمل: تخزّن أيقونة التطبيق والمانيفست فقط.
   لا تُخزَّن أي استجابة من /api ولا أي صفحة تحتوي بيانات طالب. */
const CACHE = 'qumbush-shell-v1';
const SHELL = ['/icon.svg', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api')) return;      // بيانات المستخدم لا تُخزَّن أبدًا
  if (!SHELL.includes(url.pathname)) return;         // بقية الملفات من الشبكة مباشرة
  event.respondWith(caches.match(event.request).then((hit) => hit || fetch(event.request)));
});
