# 인터넷 없이 열리는 한 파일 만들기: 모든 스크립트·그림·소리·글꼴을 index_pengbok.html 에 넣어 dist/pengbok-offline.html 로
# 실행: python3 tools/make_offline.py [출력 파일]   (글꼴: assets/font/gowun_subset.woff2 = 고운바탕에서 게임에 쓰는 글자만)
import re, sys, base64
h = open('index_pengbok.html').read()
font = base64.b64encode(open('assets/font/gowun_subset.woff2', 'rb').read()).decode()
h = re.sub(r'<link [^>]*>\n?', '', h)
h = h.replace('<style>', "<style>\n  @font-face { font-family: 'Gowun Batang'; font-weight: 400; src: url(data:font/woff2;base64," + font + ") format('woff2'); }", 1)
h = re.sub(r'<script src="([^"]+)"></script>', lambda m: '<script>\n' + open(m.group(1)).read() + '\n</script>', h)
assert 'http://' not in h.split('<script>')[0] and 'https://' not in h.split('<script>')[0]
out = sys.argv[1] if len(sys.argv) > 1 else 'dist/pengbok-offline.html'
open(out, 'w').write(h); print(out, len(h))
