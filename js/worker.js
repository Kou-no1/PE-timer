// sw.js supplies this release's exact file names and SHA-256 digests.
const scope = self.registration.scope;
const prefix = 'pe-timer:' + scope + ':';
const cacheName = prefix + self.PE_RELEASE;
const files = Object.entries(self.PE_FILES);
const paths = new Map(files.map(([path]) => [new URL(path, scope).href, path]));

async function notify(message) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' });
  for (const client of clients) {
    if (client.url.startsWith(scope)) client.postMessage(message);
  }
}

async function verify(response, path, expected) {
  if (!response.ok || response.redirected) throw new Error(path);
  const copy = response.clone();
  // Git on Windows can check out text with CRLF. Binary audio and icons are exact bytes.
  const bytes = /\.(?:html|css|js|json|webmanifest|svg)$/.test(path)
    ? new TextEncoder().encode((await copy.text()).replace(/\r\n/g, '\n'))
    : await copy.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  if (actual !== expected) throw new Error(path);
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    try {
      let completed = 0;
      for (const [path, hash] of files) {
        const url = new URL(path, scope);
        const response = await fetch(new Request(url, {cache: 'reload'}));
        await verify(response, path, hash);
        await cache.put(url, response);
        await notify({type: 'pe-install', completed: ++completed, total: files.length});
      }
    } catch (error) {
      await caches.delete(cacheName);
      await notify({type: 'pe-install-failed', file: String(error.message || '')});
      throw error;
    }
    // Keep the current release alive until every tab using it has closed.
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type !== 'pe-check' || !event.ports[0]) return;
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const stored = new Set((await cache.keys()).map(request => request.url));
    const ready = [...paths.keys()].every(url => stored.has(url));
    event.ports[0].postMessage({ready, version: self.PE_RELEASE});
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = '';
  if (request.mode === 'navigate' && url.href === scope) url.pathname += 'index.html';
  const path = paths.get(url.href);
  if (!path) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(url);
    if (cached) return cached;
    // A partially evicted cache must never substitute a different release's file.
    try {
      const response = await fetch(url, {cache: 'no-store'});
      await verify(response, path, self.PE_FILES[path]);
      await cache.put(url, response.clone());
      return response;
    } catch {
      return new Response('保存したファイルを取得できません', {status: 503});
    }
  })());
});
