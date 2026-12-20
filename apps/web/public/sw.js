/* ZGrant Guard minimal offline app-shell Service Worker.
 * - Versioned cache for built static app shell only.
 * - Network-first for index.html / navigation requests.
 * - Cache-first for static same-origin assets (hashed JS/CSS/icons/manifest).
 * - Never reads or caches user journal state or browser storage.
 */

const CACHE_PREFIX = 'zgg-shell-';
const CACHE_NAME = 'zgg-shell-v2';

const APP_SHELL_URLS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-192-maskable.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png',
];

function extractBuiltAssetUrls(htmlText, baseUrl) {
  const urls = new Set();
  const attrPattern = /(?:src|href)=["']([^"']+)["']/gi;
  let match;
  while ((match = attrPattern.exec(htmlText)) !== null) {
    const raw = match[1];
    if (!raw || raw.startsWith('#') || raw.startsWith('data:')) continue;
    try {
      const resolved = new URL(raw, baseUrl);
      if (resolved.origin === self.location.origin && resolved.pathname.includes('/assets/')) {
        urls.add(resolved.href);
      }
    } catch {
      // ignore malformed URLs
    }
  }
  return [...urls];
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await cache.addAll(APP_SHELL_URLS);
      try {
        const indexRes = await cache.match('./index.html');
        if (indexRes) {
          const html = await indexRes.clone().text();
          const assetUrls = extractBuiltAssetUrls(html, self.location.href);
          if (assetUrls.length > 0) {
            await cache.addAll(assetUrls);
          }
        }
      } catch {
        // runtime fetch handler will still cache assets as they load
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

function isNavigationOrIndex(request, url) {
  if (request.mode === 'navigate') return true;
  return url.pathname === '/' || url.pathname.endsWith('/index.html');
}

function isCacheableStaticAsset(url) {
  if (url.pathname.endsWith('/sw.js')) return false;
  return (
    url.pathname.includes('/assets/') ||
    url.pathname.includes('/icons/') ||
    url.pathname.endsWith('/manifest.webmanifest')
  );
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  if (isNavigationOrIndex(request, url)) {
    // Network-first for index.html so updates take effect when online, with offline fallback.
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const response = await fetch(request);
          if (response && response.ok && response.type === 'basic') {
            cache.put('./index.html', response.clone());
          }
          return response;
        } catch {
          return (
            (await cache.match(request, { ignoreVary: true, ignoreSearch: true })) ||
            (await cache.match('./index.html', { ignoreVary: true })) ||
            (await cache.match('./')) ||
            new Response('Offline', { status: 503, statusText: 'Offline' })
          );
        }
      })()
    );
    return;
  }

  if (isCacheableStaticAsset(url)) {
    // Cache-first for versioned/static app shell assets.
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        // Module scripts carry an Origin header; dev/preview servers answer with `Vary: Origin`,
        // so a plain match misses the precached copy offline.
        const cached = await cache.match(request, { ignoreVary: true, ignoreSearch: true });
        if (cached) return cached;
        const response = await fetch(request);
        if (response && response.ok && response.type === 'basic') {
          cache.put(request, response.clone());
        }
        return response;
      })()
    );
  }
});
