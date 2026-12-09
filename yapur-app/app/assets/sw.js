/* Hace que la app abra aunque no haya señal: guarda la pantalla principal en el equipo.
   Con señal siempre se baja la versión nueva (si la red tarda más de 3,5 segundos, se usa la guardada).
   Los datos (/api/*) nunca pasan por acá: los maneja la propia app. */
const V = 'yapur-__VERSION__';
const SHELL = ['./', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
async function netFirst(r) {
  const cache = await caches.open(V);
  const net = fetch(r).then(res => { if (res.ok) cache.put('./', res.clone()); return res; });
  net.catch(() => {});
  const wait = new Promise(res => setTimeout(() => res(null), 3500));
  try {
    const first = await Promise.race([net, wait]);
    if (first) return first;
    return (await cache.match('./')) || await net;
  } catch (e) {
    const hit = await cache.match('./');
    if (hit) return hit;
    throw e;
  }
}
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== self.location.origin || u.pathname.startsWith('/api/') || u.pathname === '/healthz') return;
  if (r.mode === 'navigate') { e.respondWith(netFirst(r)); return; }
  e.respondWith(caches.match(r).then(hit => hit || fetch(r).then(res => {
    if (res.ok) { const cp = res.clone(); caches.open(V).then(c => c.put(r, cp)); }
    return res;
  })));
});

/* Avisos push: el servidor manda {t: título, b: texto, u: pantalla a abrir, g: etiqueta}. Si la app está abierta y a la vista, el aviso ya le llegó por la conexión en vivo y no se repite acá. */
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { t: 'YAPUR.NET', b: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    if (cs.some(c => c.visibilityState === 'visible')) return;
    return self.registration.showNotification(d.t || 'YAPUR.NET', { body: d.b || '', icon: 'icon-192.png', badge: 'icon-192.png', tag: d.g || undefined, renotify: !!d.g, data: { u: d.u || './' } });
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.u) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    for (const c of cs) if (c.url.startsWith(self.registration.scope) && 'focus' in c) return c.focus();
    return self.clients.openWindow(url);
  }));
});
