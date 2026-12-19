// BudgetFlow offline support.
// - Pages: network first, falling back to the cached copy when offline, so a
//   new release is picked up on the next online visit.
// - Hashed build assets (JS, CSS, fonts, WASM): cache first (their names change every release).
// Requests to other origins (Firebase, Gemini) are never touched.

const CACHE = 'budgetflow-v5';
const SHELL = ['./', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png'];
const HTML_ASSET_RE = /assets\/[\w.-]+/g;
const REL_ASSET_RE = /[\w.-]+\.(?:js|css|wasm|woff2)/g;
const REL_WASM_RE = /[\w.-]+\.wasm/g;

const extractHtmlAssets = (html) => [...new Set([...String(html).matchAll(HTML_ASSET_RE)].map((m) => m[0]))];
const extractRelAssets = (text) => [...new Set([...String(text).matchAll(REL_ASSET_RE)].map((m) => `assets/${m[0]}`))];
const extractRelWasm = (text) => [...new Set([...String(text).matchAll(REL_WASM_RE)].map((m) => `assets/${m[0]}`))];

// Warm the cache with entry JS/CSS and any referenced .wasm binary so offline
// boot works immediately after the first visit with zero cold-fetch stall.
const precacheAppAssets = async (cache, html) => {
  const entryAssets = extractHtmlAssets(html);
  const wasmAssets = new Set();
  await Promise.all(entryAssets.map(async (asset) => {
    const url = `./${asset}`;
    try {
      let res = await cache.match(url);
      if (!res) {
        res = await fetch(url);
        if (res.ok) await cache.put(url, res.clone());
      }
      if (res && res.ok && asset.endsWith('.js')) {
        const js = await res.clone().text();
        for (const w of extractRelWasm(js)) wasmAssets.add(w);
      }
    } catch { /* best-effort precache */ }
  }));
  await Promise.all([...wasmAssets].map(async (asset) => {
    const url = `./${asset}`;
    try {
      if (await cache.match(url)) return;
      const res = await fetch(url);
      if (res.ok) await cache.put(url, res.clone());
    } catch { /* best-effort precache */ }
  }));
};

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL);
    const shellRes = await cache.match('./');
    if (shellRes) {
      const html = await shellRes.text();
      await precacheAppAssets(cache, html);
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('budgetflow-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Drop cached assets that a NEW release no longer references (preserving .wasm,
// lazy route chunks, and fonts referenced by the active entry JS/CSS).
const pruneAssets = async (html, prevHtml) => {
  const cache = await caches.open(CACHE);
  const entryAssets = extractHtmlAssets(html);
  if (prevHtml && extractHtmlAssets(prevHtml).join('|') === entryAssets.join('|')) {
    // Same release: keep all cached lazy chunks, fonts, and WASM intact.
    await precacheAppAssets(cache, html);
    return;
  }
  const wanted = new Set(entryAssets);
  await Promise.all(entryAssets.map(async (asset) => {
    if (!asset.endsWith('.js') && !asset.endsWith('.css')) return;
    try {
      let res = await cache.match(`./${asset}`);
      if (!res) {
        res = await fetch(`./${asset}`);
        if (res.ok) await cache.put(`./${asset}`, res.clone());
      }
      if (res && res.ok) {
        const text = await res.clone().text();
        for (const ref of extractRelAssets(text)) wanted.add(ref);
      }
    } catch { /* ignore */ }
  }));
  // Ensure any new .wasm binary is warmed right away.
  await Promise.all([...wanted].filter((a) => a.endsWith('.wasm')).map(async (asset) => {
    try {
      if (await cache.match(`./${asset}`)) return;
      const res = await fetch(`./${asset}`);
      if (res.ok) await cache.put(`./${asset}`, res.clone());
    } catch { /* ignore */ }
  }));
  const keys = await cache.keys();
  await Promise.all(keys.map((req) => {
    const m = new URL(req.url).pathname.match(/assets\/[\w.-]+$/);
    return m && !wanted.has(m[0]) ? cache.delete(req) : null;
  }));
};

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) {
          const copy = res.clone();
          const cache = await caches.open(CACHE);
          const prevHtml = await cache.match('./').then((r) => (r ? r.text() : null)).catch(() => null);
          await cache.put('./', copy.clone());
          copy.text().then((html) => pruneAssets(html, prevHtml)).catch(() => {});
        }
        return res;
      } catch {
        return (await caches.match('./')) || Response.error();
      }
    })());
    return;
  }

  if (
    url.pathname.includes('/assets/')
    || url.pathname.endsWith('.wasm')
    || SHELL.some((p) => url.pathname.endsWith(p.replace('./', '/')))
  ) {
    event.respondWith((async () => {
      const cached = await caches.match(req);
      if (cached) return cached;
      const res = await fetch(req);
      if (res.ok) (await caches.open(CACHE)).put(req, res.clone());
      return res;
    })());
  }
});
