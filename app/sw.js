// 자동 생성 (tools/make_offline.py): 게임 파일을 기기에 저장해 두고 인터넷이 없어도 저장본으로 엶. 새 버전이 올라오면 다음에 열 때 바뀜
const CACHE = 'pengbok-9a3bf94fc9', FILES = ['./', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => { if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request).then((n) => { const cp = n.clone(); if (n.ok) caches.open(CACHE).then((c) => c.put(e.request, cp)); return n; }).catch(() => caches.match('./')))); });
