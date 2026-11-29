/* A9代驾小助手 · Service Worker
   目的：装到主屏幕后完全离线可用，顺带绕开托管平台的「访问提示中间页」。
   发版时只需改 VERSION，旧缓存会在 activate 时清掉。 */
const VERSION = '1.6.2';
const CACHE = 'a9-v' + VERSION;

const ASSETS = [
  './',
  './index.html',
  './site.webmanifest',
  './assets/css/style.css',
  './assets/js/store.js',
  './assets/js/charts.js',
  './assets/js/app.js',
  './assets/fonts/jetbrains-mono-400.woff2',
  './assets/fonts/jetbrains-mono-500.woff2',
  './assets/fonts/jetbrains-mono-600.woff2',
  './assets/fonts/jetbrains-mono-700.woff2',
  './assets/icon.png',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/apple-touch-icon.png',
  './assets/author.png'
];

/** 预缓存。HTML 要做内容校验：某些托管平台会返回一个提示中间页，
 *  那种内容一旦进缓存，PWA 打开就是提示页，必须挡掉。 */
async function precache() {
  const cache = await caches.open(CACHE);
  await Promise.all(
    ASSETS.map(async (url) => {
      try {
        const res = await fetch(url, { cache: 'reload' });
        if (!res || !res.ok) return;
        const isDoc = /\.html$/.test(url) || url === './' || url.endsWith('/');
        if (isDoc) {
          const text = await res.clone().text();
          if (text.indexOf('A9代驾小助手') < 0) return; // 拿到的是中间页/错误页，丢弃
        }
        await cache.put(url, res);
      } catch (e) {
        /* 单个资源失败不影响整体 */
      }
    })
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    precache().then(() => self.skipWaiting()).catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 跨域（局域网同步）不拦

  // 页面导航：缓存优先，没命中再走网络并补缓存
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then((hit) => {
        return (
          hit ||
          fetch(req)
            .then((res) => {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put('./index.html', copy));
              return res;
            })
            .catch(() => caches.match('./index.html'))
        );
      })
    );
    return;
  }

  // 静态资源：缓存优先
  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req)
        .then((res) => {
          if (res && res.ok && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
        .catch(() => hit);
    })
  );
});
