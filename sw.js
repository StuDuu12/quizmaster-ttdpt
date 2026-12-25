/* QuizMaster Service Worker - Network-First core shell + offline fallback */
'use strict';

const CACHE_VERSION = 'v3.4.68';
const CACHE_NAME = `quizmaster-${CACHE_VERSION}`;

const APP_SHELL_URLS = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './quiz-core.js',
  './verifier.js',
  './ai.js',
  './template.js',
  './xlsx.js',
  './docx.js',
  './sync.js',
  './db.js',
  './qr-svg.js',
  './lab-visuals.js',
  './ui-pro.js',
  './ui-study.js',
  './compute-worker.js',
  './runner-core.js',
  './syllabus_data.js',
  './config.js',
  './pwa-manifest.json'
];

const BYPASS_HOSTS = [
  'supabase.co',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'learning2ne1.com'
];

function shouldBypass(url) {
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return true;
  if (url.origin !== self.location.origin) return true;
  const host = url.hostname.toLowerCase();
  return BYPASS_HOSTS.some(h => host === h || host.endsWith('.' + h));
}

function isDynamicDataRequest(url) {
  return /\/(?:question_bank|raw_question_bank)\.json$/i.test(url.pathname);
}

function isNetworkFirstCore(url, req) {
  if (req.mode === 'navigate') return true;
  // Mọi file .js của app phải cùng một phiên bản: sót file nào là app.js mới chạy với file đó bản cũ. Chỉ giáo trình (nặng) được dùng bản đệm.
  return /\/(?:index\.html|style\.css|pwa-manifest\.json|(?!syllabus_data\.js$)[\w-]+\.js)$/i.test(url.pathname);
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async cache => {
      await Promise.allSettled(
        APP_SHELL_URLS.map(asset =>
          fetch(new Request(asset, { cache: 'reload' }))
            .then(res => (res && res.ok ? cache.put(asset, res.clone()) : null))
            .catch(() => null)
        )
      );
    }).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(async keys => {
        const stale = keys.filter(key => (key.startsWith('quizmaster-shell-') || key.startsWith('quizmaster-v')) && key !== CACHE_NAME);
        await Promise.all(stale.map(key => caches.delete(key)));
        await self.clients.claim();
        if (stale.length > 0) {
          const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: false });
          await Promise.allSettled(wins.map(w => {
            try { w.postMessage({ type: 'QUIZMASTER_SW_UPDATED', version: CACHE_VERSION }); } catch {}
            return typeof w.navigate === 'function' ? w.navigate(w.url).catch(() => null) : null;
          }));
        }
      })
  );
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Bypass cross-origin calls (Supabase REST/Realtime, Claude, Gemini, LMS)
  if (shouldBypass(url)) return;

  // Dynamic JSON banks: network-first with cached fallback
  if (isDynamicDataRequest(url)) {
    const cleanKey = new Request(url.origin + url.pathname);
    event.respondWith(
      fetch(req)
        .then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then(c => c.put(cleanKey, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(cleanKey).then(hit => hit || new Response('[]', { headers: { 'Content-Type': 'application/json' } })))
    );
    return;
  }

  // Core HTML/JS/CSS/config: Network-First so new Vercel deploys take effect immediately on normal tabs
  if (isNetworkFirstCore(url, req)) {
    const cleanKey = req.mode === 'navigate' ? './index.html' : new Request(url.origin + url.pathname);
    event.respondWith(
      fetch(new Request(req, { cache: 'no-cache' }))
        .then(res => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then(c => c.put(cleanKey, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.open(CACHE_NAME).then(async cache => {
          const hit = await cache.match(cleanKey, { ignoreSearch: true });
          return hit || new Response('Offline', { status: 503, statusText: 'Offline' });
        }))
    );
    return;
  }

  // Heavy static assets (syllabus_data.js, PDFs, icons): Stale-While-Revalidate
  const cacheKey = req;
  event.respondWith(
    caches.open(CACHE_NAME).then(async cache => {
      const cached = await cache.match(cacheKey);
      const networkPromise = fetch(req)
        .then(res => {
          if (res && res.ok && res.type === 'basic') {
            cache.put(cacheKey, res.clone()).catch(() => {});
          }
          return res;
        })
        .catch(() => null);

      if (cached) {
        event.waitUntil(networkPromise);
        return cached;
      }
      const fresh = await networkPromise;
      return fresh || new Response('Offline', { status: 503, statusText: 'Offline' });
    })
  );
});
