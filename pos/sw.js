// El Timonel · Caja — trabajador de la versión web (PC / programa de Windows).
// Sirve para abrir la Caja sin internet: primero pide a la red (siempre lo más nuevo) y, si no
// hay red, entrega la última copia guardada. Solo guarda archivos de esta misma carpeta;
// nunca toca Supabase ni otros sitios (las ventas sin internet ya van a la cola de la Caja).
const CACHE = 'caja-web-v1';

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', './zxing.min.js', './manifest.webmanifest', './icono.svg', './icono-180.png', './capi/avatar.webp', './capi/hola.webp', './capi/ayuda.webp', './capi/resuelto.webp']).catch(() => {})));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k.startsWith('caja-web-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const url = new URL(r.url);
  if (url.origin !== location.origin || !url.pathname.startsWith(new URL('./', location.href).pathname)) return;
  const nav = r.mode === 'navigate';
  e.respondWith((async () => {
    try {
      const resp = await fetch(r, { cache: 'no-store' });
      if (resp.ok) {
        const copia = resp.clone();
        caches.open(CACHE).then(c => c.put(nav ? './' : r, copia)).catch(() => {});
      }
      return resp;
    } catch (err) {
      const c = await caches.open(CACHE);
      const guardada = (nav ? await c.match('./') : null) || await c.match(r, { ignoreSearch: true });
      if (guardada) return guardada;
      throw err;
    }
  })());
});
