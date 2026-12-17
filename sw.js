/* Punzón — Service Worker optimizado para GitHub Pages */
const CACHE_NAME = 'punzon-v1.2.0';

// Lista de archivos críticos que DEBEN estar disponibles offline
const SHELL = [
  './',
  './index.html',
  './trazo.html',
  './biblioteca.html',
  './muestra.html',
  './guia.html',
  './manifest.json',
  './icon.svg',
  './icon.png',
  './data/config.json',
  './css/base.css',
  './css/app.css',
  './js/ui.js',
  './js/core/path.js',
  './js/core/font.js',
  './js/core/vector.js',
  './js/core/project.js',
  './js/pages/editor.js',
  './js/pages/trazo.js',
  './js/pages/biblioteca.js',
  './js/pages/muestra.js'
];

// Instalación: Cachear todos los archivos del shell
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(SHELL);
    }).then(() => self.skipWaiting())
  );
});

// Activación: Borrar cachés viejas de Punzón
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.filter((key) => key.startsWith('punzon-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
      );
    }).then(() => self.clients.claim())
  );
});

// Interceptación de peticiones: Estrategia Cache-First con fallback a red
self.addEventListener('fetch', (e) => {
  // Ignorar peticiones que no sean GET o que sean de otros dominios
  if (e.request.method !== 'GET' || !e.request.url.startsWith(self.location.origin)) return;

  e.respondWith(
    caches.match(e.request).then((cachedResponse) => {
      if (cachedResponse) return cachedResponse; // Si está en caché, úsalo

      // Si no está, búscalo en la red y guárdalo en caché para la próxima
      return fetch(e.request).then((networkResponse) => {
        if (!networkResponse || networkResponse.status !== 200) return networkResponse;
        
        const responseToCache = networkResponse.clone();
        caches.open(CACHE_NAME).then((cache) => {
          cache.put(e.request, responseToCache);
        });
        return networkResponse;
      }).catch(() => {
        // Fallback: si no hay internet y no está en caché, devolver index.html para rutas de navegación
        if (e.request.mode === 'navigate') {
          return caches.match('./index.html');
        }
      });
    })
  );
});