const CACHE_NAME = 'diccionario-pwa-v2';
const CORE_ASSETS = [
  './',
  './index.html',
  './prontuario_jur_dico.html',
  './styles.css',
  './manifest.webmanifest',
  './assets/icon.svg',
  './assets/icon-180.png',
  './assets/icon-192.png',
  './assets/icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      // Cachear cada recurso de forma tolerante (en servidor local existe / y /prontuario_jur_dico.html; en dist existe / e /index.html)
      await Promise.allSettled(
        CORE_ASSETS.map(async asset => {
          try {
            const resp = await fetch(new Request(asset, { cache: 'reload' }));
            if (resp && resp.ok) {
              await cache.put(asset, resp);
            }
          } catch (_) {
            // ignorar recursos opcionales ausentes
          }
        })
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Nunca cachear endpoints dinámicos de la API
  if (url.pathname.startsWith('/api/')) return;

  // Para navegación HTML: network-first con respaldo instantáneo en caché offline
  if (req.mode === 'navigate' || url.pathname.endsWith('.html') || url.pathname.endsWith('/')) {
    event.respondWith(
      fetch(req)
        .then(resp => {
          if (resp && resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then(cache => {
              cache.put(req, clone).catch(() => {});
              cache.put('./', resp.clone()).catch(() => {});
            });
          }
          return resp;
        })
        .catch(async () => {
          const cached =
            (await caches.match(req)) ||
            (await caches.match('./')) ||
            (await caches.match('./index.html')) ||
            (await caches.match('./prontuario_jur_dico.html'));
          return cached || new Response('Sin conexión', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        })
    );
    return;
  }

  // Para CSS, íconos y manifiesto: stale-while-revalidate (instantáneo offline y se actualiza solo)
  event.respondWith(
    caches.match(req).then(cached => {
      const networkFetch = fetch(req)
        .then(resp => {
          if (resp && resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then(cache => cache.put(req, clone).catch(() => {}));
          }
          return resp;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
