# 인터넷 없이 열리는 한 파일 만들기: 모든 스크립트·그림·소리·글꼴을 index_pengbok.html 에 넣음
# 실행: python3 tools/make_offline.py  → dist/pengbok-offline-music.html (배경음악 넣은 버전) · dist/pengbok-offline-nomusic.html (안 넣은 버전)
# 글꼴: assets/font/gowun_subset.woff2 = 고운바탕에서 게임에 쓰는 글자만
import re, os, base64
h = open('index_pengbok.html').read()
font = base64.b64encode(open('assets/font/gowun_subset.woff2', 'rb').read()).decode()
h = re.sub(r'<link [^>]*>\n?', '', h)
h = h.replace('<style>', "<style>\n  @font-face { font-family: 'Gowun Batang'; font-weight: 400; src: url(data:font/woff2;base64," + font + ") format('woff2'); }", 1)
def inline(t): return re.sub(r'<script src="([^"]+)"></script>', lambda m: '<script>\n' + open(m.group(1)).read() + '\n</script>', t)
os.makedirs('dist', exist_ok=True)
for name, t in [('dist/pengbok-offline-music.html', h), ('dist/pengbok-offline-nomusic.html', h.replace('<script src="music_art.js"></script>\n', ''))]:
    out = inline(t); assert 'https://' not in out.split('<script>')[0]; open(name, 'w').write(out); print(name, len(out))
# ── 아이패드·폰용 (홈 화면에 추가 → 오프라인): app/index.html + app/sw.js. https 주소(GitHub Pages 등)에서 한 번 열면 기기에 저장돼 그 뒤로는 인터넷 없이 열림
import hashlib, json
HEAD = '''<link rel="manifest" href="manifest.webmanifest">
<link rel="apple-touch-icon" href="icon-180.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="pengbok">
<meta name="theme-color" content="#0b0f14">
'''
REG = '''<script>
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () {});
</script>
'''
app = inline(h).replace('</head>', HEAD + '</head>', 1).replace('</body>', REG + '</body>', 1)
open('app/index.html', 'w').write(app); ver = hashlib.sha1(app.encode()).hexdigest()[:10]
open('app/manifest.webmanifest', 'w').write(json.dumps({'name': 'pengbok', 'short_name': 'pengbok', 'start_url': './', 'scope': './', 'display': 'fullscreen', 'orientation': 'landscape', 'background_color': '#0b0f14', 'theme_color': '#0b0f14',
    'icons': [{'src': 'icon-192.png', 'sizes': '192x192', 'type': 'image/png'}, {'src': 'icon-512.png', 'sizes': '512x512', 'type': 'image/png'}]}, indent=1))
open('app/sw.js', 'w').write('''// 자동 생성 (tools/make_offline.py): 게임 파일을 기기에 저장해 두고 인터넷이 없어도 저장본으로 엶. 새 버전이 올라오면 다음에 열 때 바뀜
const CACHE = 'pengbok-%s', FILES = ['./', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => { if (e.request.method !== 'GET') return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((r) => r || fetch(e.request).then((n) => { const cp = n.clone(); if (n.ok) caches.open(CACHE).then((c) => c.put(e.request, cp)); return n; }).catch(() => caches.match('./')))); });
''' % ver)
print('app/index.html', len(app), ver)
