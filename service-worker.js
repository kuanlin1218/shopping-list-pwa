const SCOPE = self.registration.scope;
const CACHE_PREFIX = `categorized-shopping-list:${SCOPE}:`;
const CACHE_NAME = `${CACHE_PREFIX}v5`;
const HOME = new URL('./', SCOPE).href;
const INDEX = new URL('./index.html', SCOPE).href;
const ASSETS = [
  './index.html', './styles.css', './app.js', './store.js', './sortable.js',
  './manifest.json', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png',
].map(path => new URL(path, SCOPE).href);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(ASSETS.map(url => new Request(url, { cache: 'reload' })));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const outdated = keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME);
    await Promise.all(outdated.map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = '';
  const asset = request.mode === 'navigate' && (url.href === HOME || url.href === INDEX)
    ? INDEX
    : request.url;
  if (!ASSETS.includes(asset)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    return (await cache.match(asset)) ?? fetch(request);
  })());
});
