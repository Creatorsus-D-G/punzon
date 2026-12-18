const VERSION = 'punzon-v1.3.0';
const BASE = self.registration.scope;
const abs = (p) => new URL(p, BASE).href;

const CORE = [
  'index.html', 'trazo.html', 'biblioteca.html', 'muestra.html', 'guia.html',
  'manifest.json', 'icon.svg', 'data/config.json',
  'css/base.css', 'css/app.css',
  'js/ui.js',
  'js/core/path.js', 'js/core/font.js', 'js/core/vector.js', 'js/core/project.js',
  'js/pages/editor.js', 'js/pages/trazo.js', 'js/pages/biblioteca.js', 'js/pages/muestra.js'
];
const OPTIONAL = ['icon.png'];

let missing = [];

async function putOne(cache, path) {
  const target = abs(path);
  const res = await fetch(new Request(target, { cache: 'reload' }));
  if (!res || !res.ok) throw new Error(`${path} → ${res ? res.status : 'sin respuesta'}`);
  await cache.put(target, res.clone());
  return res;
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    missing = [];

    const core = await Promise.allSettled(CORE.map(async (p) => {
      try { return await putOne(cache, p); }
      catch (err) { missing.push(String(err.message || err)); throw err; }
    }));

    // El directorio raíz se sirve con el mismo index.html ya descargado.
    const idx = core[0].status === 'fulfilled' ? core[0].value : null;
    if (idx) { try { await cache.put(BASE, idx.clone()); } catch {} }

    await Promise.allSettled(OPTIONAL.map((p) => putOne(cache, p).catch(() => {})));

    if (missing.length) console.warn('[Punzón SW] faltan en caché:', missing);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('punzon-') && k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
    const clients = await self.clients.matchAll({ type: 'window' });
    clients.forEach((c) => c.postMessage({ type: 'SW_READY', version: VERSION, missing }));
  })());
});

self.addEventListener('message', (e) => {
  const data = e.data;
  const reply = (msg) => {
    if (e.ports && e.ports[0]) e.ports[0].postMessage(msg);
    else if (e.source) e.source.postMessage(msg);
  };
  if (data === 'SKIP_WAITING') return self.skipWaiting();
  if (data && data.type === 'CACHE_STATUS') {
    e.waitUntil((async () => {
      const cache = await caches.open(VERSION);
      const keys = await cache.keys();
      reply({ type: 'CACHE_STATUS', version: VERSION, cached: keys.length, missing });
    })());
  }
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const target = new URL(req.url);
  if (target.origin !== location.origin) return;

  // Navegaciones: red primero, caché después, index como último recurso.
  // ignoreSearch permite que trazo.html?project=… caiga en el trazo.html cacheado.
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res && res.ok) {
          const cache = await caches.open(VERSION);
          cache.put(req, res.clone());
        }
        return res;
      } catch {
        const cache = await caches.open(VERSION);
        const hit = await cache.match(req, { ignoreSearch: true });
        return hit
          || await cache.match(abs('index.html'))
          || await cache.match(BASE)
          || new Response('Sin conexión y sin caché local.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
    })());
    return;
  }

  // Estáticos: caché primero, y se refresca en segundo plano.
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req);
    const refresh = fetch(req).then((res) => {
      if (res && res.ok && res.type !== 'opaque') cache.put(req, res.clone());
      return res;
    }).catch(() => null);
    if (hit) return hit;
    const res = await refresh;
    return res || new Response('Recurso no disponible sin conexión.', { status: 504, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  })());
});