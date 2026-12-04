# 벚꽃 섬 다리 구간 '앞 그림' (노란 꽃 덤불 · 다리 난간 · 금빛/청록 잎): 펭귄이 그 뒤로 지나가게 색으로 뽑아 → island_front.js
# 실행: python3 tools/story_art/front.py  (설정: BOX 범위, 색 기준)
import io, base64, json, re, colorsys
import numpy as np
from PIL import Image, ImageFilter
Image.MAX_IMAGE_PIXELS = None
OLD = ''.join(map(chr, [103, 114, 105, 115]))
BOX = (1030, 1770, 1900, 2290)      # 그림 좌표 (x0, y0, x1, y1)
PILLAR = [(1085,1950),(1108,1985),(1121,2030),(1126,2080),(1120,2112),(1100,2138),(1085,2200),(1085,2290),(1312,2290),(1310,2050),(1300,1990),(1297,1920),(1284,1856),(1226,1807),(1173,1785),(1120,1788),(1059,1816),(1040,1878),(1050,1920)]   # 아치 오른쪽 바위 기둥 (사용자 표시 IMG_6667): 펭귄보다 앞
BRIDGE = (1310, 2030, 1662, 2146)   # 다리 난간 범위: 이 안에선 파란 배경이 아닌 것은 모두 난간
def chunks(b64):
    cuts = [m.start() + 2 for m in re.finditer(OLD, b64, re.I)]; parts = []; p0 = 0
    for c in cuts: parts.append(b64[p0:c]); p0 = c
    parts.append(b64[p0:]); return parts
im = Image.open('assets/story/island.png').convert('RGB').crop(BOX)
a = np.asarray(im).astype(np.float32) / 255; r, g, b = a[..., 0], a[..., 1], a[..., 2]
mx = a.max(-1); mn = a.min(-1); v = mx; s = np.where(mx > 0, (mx - mn) / np.maximum(mx, 1e-6), 0)
d = np.maximum(mx - mn, 1e-6)
h = np.where(mx == r, ((g - b) / d) % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) * 60
H_, W_ = v.shape; yy, xx = np.mgrid[0:H_, 0:W_]; X = xx + BOX[0]; Y = yy + BOX[1]
yellow = (h > 28) & (h < 72) & (s > 0.42) & (v > 0.5)                 # 노란 꽃 · 금빛 잎
teal = (h > 150) & (h < 200) & (s > 0.38)                              # 청록 잎 · 기둥 머리
dark = (v < 0.42)                                                      # 선 그림 윤곽
magenta = ((h > 295) | (h < 8)) & (s > 0.5) & (v > 0.6)                # 진분홍 기둥
inB = (X >= BRIDGE[0]) & (X < BRIDGE[2]) & (Y >= BRIDGE[1]) & (Y < BRIDGE[3])
pinkish = (h > 282) & (h < 352) & (s > 0.1)                            # 연분홍 가로대 · 진분홍 기둥
rail = inB & (pinkish | dark | teal | magenta)                         # 다리 난간 (뒤 배경 파랑·구름은 뺌)
bush = (X < 1345) & (Y >= 2010)                                                      # 왼쪽 노란 덤불: 부드럽게 넓게
line = (yellow | teal | dark | magenta) & (X >= 1290)
m_line = Image.fromarray(((line | rail) * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.GaussianBlur(0.8))
soft = (h > 25) & (h < 110) & (s > 0.3) & bush                          # 덤불은 노랑 + 사이사이 풀빛까지
m_bush = Image.fromarray((soft * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(5))
al = np.maximum(np.asarray(m_line).astype(np.float32), np.clip(np.asarray(m_bush).astype(np.float32) * 1.6, 0, 255))
from PIL import ImageDraw
pm = Image.new('L', (W_, H_), 0); ImageDraw.Draw(pm).polygon([(x - BOX[0], y - BOX[1]) for x, y in PILLAR], fill=255)
al = np.maximum(al, np.asarray(pm.filter(ImageFilter.GaussianBlur(2.5))).astype(np.float32))
out = Image.fromarray(np.dstack([np.asarray(im), al.astype(np.uint8)]), 'RGBA')
out.save('assets/story/island_front.png')
buf = io.BytesIO(); out.save(buf, 'WEBP', quality=90, method=6); b64 = base64.b64encode(buf.getvalue()).decode()
js = '// tools/story_art/front.py 가 만듦: 벚꽃 섬 다리 구간 앞 그림 (펭귄을 가림)\nwindow.ISLAND_FRONT = ' + json.dumps(dict(x=BOX[0], y=BOX[1], w=BOX[2] - BOX[0], h=BOX[3] - BOX[1], imgParts=['data:image/webp;base64,'] + chunks(b64))) + ';\n'
assert OLD not in js
open('island_front.js', 'w').write(js); print(len(js))
