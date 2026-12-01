const CACHE = 'ota-v5';

// Self-hosted fonts (see fonts.css) precached for true offline use.
const FONTS = [
  'assistant-hebrew', 'assistant-latin',
  'suez-one-400-hebrew', 'suez-one-400-latin',
  'gveret-levin-400-hebrew', 'gveret-levin-400-latin',
].map(n => `/fonts/${n}.woff2`);

const PRECACHE = [
  '/',
  '/app.js',
  '/dompurify.min.js',
  '/favicon.svg',
  '/og-image.webp',
  '/fonts.css',
  ...FONTS,
];

// Install: precache core assets (allSettled so one failure won't abort install)
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => Promise.allSettled(PRECACHE.map(url => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

// Activate: delete old caches, claim clients immediately
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key !== CACHE).map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

// Fetch, same-origin GET only. Cross-origin requests (e.g. the analytics
// beacon's host, any CDN) are left to the browser — intercepting them risks
// turning a transient network blip into a hard ERR_FAILED with no fallback.
//
// Code (HTML, JS, CSS) is network-first with a cache fallback: stale-while-
// revalidate let the cached HTML and app.js fall out of step after a deploy
// (new markup + old script, or the reverse), which rendered a broken page for
// returning visitors. Offline still works from the cache. Fonts and images
// don't change in lockstep with the code, so they stay stale-while-revalidate.
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (new URL(req.url).origin !== location.origin) return;

  if (req.mode === 'navigate' || ['document', 'script', 'style'].includes(req.destination)) {
    event.respondWith(
      fetch(req).then(response => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then(cache => cache.put(req, copy));
        }
        return response;
      }).catch(async () => {
        const cache = await caches.open(CACHE);
        return (await cache.match(req)) || (req.mode === 'navigate' ? await cache.match('/') : undefined) || Response.error();
      })
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE).then(async cache => {
      const cached = await cache.match(event.request);

      const networkFetch = fetch(event.request).then(response => {
        if (response && response.ok) cache.put(event.request, response.clone());
        return response;
      }).catch(() => null);

      return cached ?? await networkFetch;
    })
  );
});
