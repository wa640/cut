/* 動画の間カット iPad版 Service Worker
   方針: ネット優先（新しい版がすぐ届く）。オフライン時だけ保存済みの物を使う。
   選んだ動画・音声・文字はネットに送らない（このファイルは同じサイトの部品だけを扱う）。 */
const VERSION = 'silencecut-ipad-netfirst-12';
const root = new URL('./', self.location).href;

self.addEventListener('install', () => { self.skipWaiting(); });

self.addEventListener('activate', e => e.waitUntil((async () => {
  await self.clients.claim();
  // 開いている画面を新しい版で開き直す
  const list = await self.clients.matchAll({ type: 'window' });
  for (const c of list) { try { await c.navigate(c.url); } catch (_) {} }
})()));

self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== new URL(root).origin || !u.href.startsWith(root)) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const isNav = e.request.mode === 'navigate';
    const key = isNav ? new Request(root + 'index.html') : e.request;
    try {
      const res = await fetch(isNav ? root + 'index.html' : e.request, { cache: 'no-cache' });
      if (res && res.ok) { try { await cache.put(key, res.clone()); } catch (_) {} }
      return res;
    } catch (err) {
      const hit = (await cache.match(key)) || (await caches.match(key));
      if (hit) return hit;
      if (isNav) { const any = await caches.match(root + 'index.html'); if (any) return any; }
      throw err;
    }
  })());
});
