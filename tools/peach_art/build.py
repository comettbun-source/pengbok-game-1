# 변신 뒤(복숭아 펭귄) · 땅굴에 떨어지는 펭귄 그림 (assets/penguin/source_peach.png, 사용자 원화 IMG_6591 · 메모 IMG_6590) → peach_art.js
# 컷마다 통짜 그림. 좌표 단위 = 서 있는 키 1 (걷기 ② 컷 높이), 원점 = 발바닥 가운데(몸 무게중심 x, 그림 아래 끝), 그림은 왼쪽을 봄. fall 컷은 가운데가 원점
import io, base64, json, re
import numpy as np
from PIL import Image
from scipy import ndimage as ndi
Image.MAX_IMAGE_PIXELS = None
OLD = ''.join(map(chr, [103, 114, 105, 115]))
NAMES = ['fall0', 'fall1', 'fall2', 'back2', 'back1', 'walkA', 'walkB', 'walkC', 'jump', 'half1', 'half4', 'slide1', 'slide4']   # 메모 순서: 떨어짐 3컷 · 뒤②① · 걷기 ①⑤/②④⑥/③⑦ · 점프 1단계 · 반측 걷기 ①④ · 슬라이딩 ①④
SCALE, PAD = 0.6, 6
SKIP = {'half1', 'half4'}   # 반측 걷기 컷은 쓰지 않음 (그림에 싣지 않음)
im = Image.open('assets/penguin/source_peach.png').convert('RGBA'); A = np.array(im); m = A[..., 3] > 24
lab, n = ndi.label(ndi.binary_dilation(m, iterations=18)); boxes = []
for i, sl in enumerate(ndi.find_objects(lab)):
    sub = (lab[sl] == i + 1) & m[sl]
    if sub.sum() < 4000: continue
    ys, xs = np.nonzero(sub); boxes.append((sl[1].start + xs.min(), sl[0].start + ys.min(), sl[1].start + xs.max() + 1, sl[0].start + ys.max() + 1, sl[1].start + xs.mean()))
boxes.sort(key=lambda b: (b[1] > 1900, b[0])); assert len(boxes) == len(NAMES), len(boxes)
unit = boxes[NAMES.index('walkB')][3] - boxes[NAMES.index('walkB')][1]
keep = [i for i, nm in enumerate(NAMES) if nm not in SKIP]; NAMES = [NAMES[i] for i in keep]; boxes = [boxes[i] for i in keep]
crops = [im.crop((b[0] - PAD, b[1] - PAD, b[2] + PAD, b[3] + PAD)) for b in boxes]
crops = [c.resize((round(c.width * SCALE), round(c.height * SCALE)), Image.LANCZOS) for c in crops]
W = 2040; x = y = rowh = 0; pos = []
for c in crops:
    if x + c.width > W: x = 0; y += rowh + 2; rowh = 0
    pos.append((x, y)); x += c.width + 2; rowh = max(rowh, c.height)
atlas = Image.new('RGBA', (W, y + rowh), (0, 0, 0, 0)); frames = {}
for nm, b, c, (px, py) in zip(NAMES, boxes, crops, pos):
    atlas.paste(c, (px, py)); w, h = (b[2] - b[0] + 2 * PAD) / unit, (b[3] - b[1] + 2 * PAD) / unit
    fall = nm.startswith('fall')
    ox = ((b[0] + b[2]) / 2 if fall else b[4]) - (b[0] - PAD); oy = ((b[3] - b[1]) / 2 + PAD) if fall else (b[3] - b[1] + PAD)   # 원점 (잘라 낸 그림 안, 원본 px)
    frames[nm] = dict(r=[px, py, c.width, c.height], w=round(w, 4), h=round(h, 4), ox=round(ox / unit, 4), oy=round(oy / unit, 4))
buf = io.BytesIO(); atlas.save(buf, 'WEBP', quality=92, method=6); b64 = base64.b64encode(buf.getvalue()).decode()
cuts = [mm.start() + 2 for mm in re.finditer(OLD, b64, re.I)]; parts = []; p0 = 0
for c in cuts: parts.append(b64[p0:c]); p0 = c
parts.append(b64[p0:])
js = '// 자동 생성: tools/peach_art/build.py (assets/penguin/source_peach.png). 변신 뒤 펭귄 · 땅굴에 떨어지는 펭귄 컷. imgParts 를 이어 붙이면 그림 data URI\nwindow.PEACH_ART = ' + json.dumps(dict(note='단위 = 서 있는 키 1, 원점 = 발바닥(ox, oy), 그림은 왼쪽을 봄', frames=frames, imgParts=['data:image/webp;base64,'] + parts)) + ';\n{ const A = window.PEACH_ART; A.img = A.imgParts.join(""); delete A.imgParts; }\n'
assert OLD not in js.lower(); open('peach_art.js', 'w').write(js)
atlas.save('assets/penguin/peach_atlas.png'); print(atlas.size, round(len(js) / 1024), 'KB', {k: (v['w'], v['h']) for k, v in frames.items()})
