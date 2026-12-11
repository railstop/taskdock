// TaskDock service worker — version __VERSION__ (build __BUILD__)
const CACHE = 'taskdock-__VERSION__-__BUILD__';
const SHELL = [
  '/', '/styles.css?v=__VERSION__', '/js/app.js?v=__VERSION__', '/js/store.js', '/js/ui.js', '/js/detail.js', '/js/settings.js', '/js/util.js',
  '/vendor/preact-htm.js', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/badge-96.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)));
  // First install activates right away; updates wait for the user to tap "Reload".
});
self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match('/')));
    return;
  }
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  })));
});

// ---------- push notifications ----------
self.addEventListener('push', (e) => {
  let p = {};
  try { p = e.data ? e.data.json() : {}; } catch { p = { title: 'TaskDock', body: e.data && e.data.text() }; }
  const opts = {
    body: p.body || '',
    tag: p.tag,
    renotify: !!p.tag,
    requireInteraction: !!(p.data && p.data.taskId),
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    data: p.data || {},
    actions: p.actions || [],
    timestamp: Date.now(),
  };
  e.waitUntil((async () => {
    await self.registration.showNotification(p.title || 'Reminder', opts);
    if (navigator.setAppBadge) navigator.setAppBadge().catch(() => {});
    for (const c of await self.clients.matchAll({ type: 'window' })) c.postMessage({ type: 'sync' });
  })());
});

self.addEventListener('notificationclick', (e) => {
  const n = e.notification;
  const d = n.data || {};
  n.close();
  if (navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
  const today = (() => { const x = new Date(); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; })();
  const call = (method, path, body) => fetch(path, {
    method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Local-Date': today }, body: JSON.stringify(body || {}),
  });
  if (e.action === 'complete' && d.taskId) { e.waitUntil(call('PATCH', `/api/tasks/${d.taskId}`, { completed: true })); return; }
  if (e.action === 'snooze' && d.taskId) { e.waitUntil(call('POST', `/api/tasks/${d.taskId}/snooze`, { minutes: 10 })); return; }
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if ('focus' in c) {
        await c.focus();
        if (d.taskId) c.postMessage({ type: 'open-task', taskId: d.taskId });
        return;
      }
    }
    await self.clients.openWindow(d.url || '/');
  })());
});

self.addEventListener('pushsubscriptionchange', (e) => {
  e.waitUntil((async () => {
    const key = await fetch('/api/push/key', { credentials: 'same-origin' }).then((r) => r.json());
    const pad = '='.repeat((4 - (key.publicKey.length % 4)) % 4);
    const raw = atob((key.publicKey + pad).replace(/-/g, '+').replace(/_/g, '/'));
    const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from([...raw].map((c) => c.charCodeAt(0))) });
    await fetch('/api/push/subscribe', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sub.toJSON()) });
  })());
});
