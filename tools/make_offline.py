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
