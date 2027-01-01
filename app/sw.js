// Network first, so updates arrive; the saved copy covers being offline.
const CACHE = 'energy-planner-6';
// Only these are ever saved. The plan itself and sign-in pages are never cached here.
const FILES = ['./', 'style.css', 'app.js', 'logic.js', 'sync.js', 'manifest.webmanifest', 'icon.svg', 'icon-180.png', 'icon-512.png'];
const KNOWN = new Set(FILES.map((f) => new URL(f, location.href).href));
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('energy-planner-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || !KNOWN.has(url.origin + url.pathname)) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy))); }
    return r;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || (e.request.mode === 'navigate' ? caches.match('./') : Response.error())));
});

// Reminders and prompts from the server. They arrive even when the app is closed.
self.addEventListener('push', (e) => {
  let d = {}; try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.title || 'Time to rest', { body: d.body || '', tag: d.tag || 'rest', data: d.open, renotify: true, icon: 'icon-180.png' }));
});
self.addEventListener('notificationclick', (e) => {
  const to = ['morning', 'evening'].includes(e.notification.data) ? e.notification.data : 'today';
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((all) => {
    if (!all.length) return self.clients.openWindow('./#' + to);
    all[0].postMessage(to); return all[0].focus();
  }));
});
