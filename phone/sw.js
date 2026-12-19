// A very small service worker. Its only job is to receive the sync file when you use Share → Adim Starting Point on Android,
// keep it for a moment, and hand it to the page. It does not cache the site, does not run in the background and sends nothing anywhere.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'POST' || u.pathname !== '/phone/share-target') return;   // everything else goes to the network as usual
  e.respondWith((async () => {
    try {
      const f = (await e.request.formData()).get('file');
      if (f && typeof f.text === 'function' && f.size < 60 * 1024 * 1024) {
        const c = await caches.open('asp-share');
        await c.put('/phone/shared-file', new Response(await f.text(), { headers: { 'content-type': 'application/json' } }));
      }
    } catch { /* the page will say the file did not arrive */ }
    return Response.redirect('/phone/?shared=1', 303);
  })());
});
