# 이야기 장면 배경 (assets/story/*.png) → story_art.js
# <2> 얼음 동굴 cave · <3>+<4> 벚꽃 섬 island (아래쪽 물속 남색까지 이어진 한 장). 큰 그림은 타일(각 2048px 이하)로 나눠 아이패드에서 한 장짜리 큰 디코딩을 피함
import io, base64, json, re
from PIL import Image
OLD = ''.join(map(chr, [103, 114, 105, 115]))
SRC = {
    'cave':   dict(path='assets/story/cave.png',   scale=1.0,  q=88),
    'pit':    dict(path='assets/story/pit.png',    scale=0.5,  q=84),   # 굴 속 (낀 뒤 동굴로 떨어지는 구덩이, IMG_6543). 부드러운 그림이라 절반 해상도 한 장
    'island': dict(path='assets/story/island_wide.png', scale=1.0,  q=86, x0=-1712, y0=-893, ext=dict(y0=3400, scale=0.5, q=80)),   # y0: 위로 넓힌 하늘(IMG_6557)은 y < 0 (기존 좌표 그대로)   # 왼쪽으로 넓힌 물 (IMG_6540): 원래 그림 좌표는 그대로, 넓힌 부분은 x < 0. ext: 넓힌 부분은 화이트 경계 아래(y0 부터)만, 부드러운 물이라 절반 해상도 한 장 (화이트는 싣지 않음 → 디코딩 메모리 절약)
}
TILE = 2048
def chunks(b64):
    cuts = [m.start() + 2 for m in re.finditer(OLD, b64, re.I)]; parts = []; p0 = 0
    for c in cuts: parts.append(b64[p0:c]); p0 = c
    parts.append(b64[p0:]); return parts
out = {}
for key, S in SRC.items():
    im = Image.open(S['path']).convert('RGB'); W0, H0 = im.size; full = im; EX = S.get('ext'); X0 = S.get('x0', 0); Y0 = S.get('y0', 0)
    if EX: im = im.crop((-X0, 0, W0, H0))   # 타일은 원래 그림 부분만
    Wm = im.size[0]
    if S['scale'] != 1: im = im.resize((round(W0 * S['scale']), round(H0 * S['scale'])), Image.LANCZOS)
    w, h = im.size; nx, ny = -(-w // TILE), -(-h // TILE); tw, th = -(-w // nx), -(-h // ny); tiles = []
    for j in range(ny):
        for i in range(nx):
            x0, y0, x1, y1 = i * tw, j * th, min(w, (i + 1) * tw), min(h, (j + 1) * th)
            px0, py0, px1, py1 = max(0, x0 - 2), max(0, y0 - 2), min(w, x1 + 2), min(h, y1 + 2)   # 이웃과 2px 겹침 (경계 틈 없음)
            buf = io.BytesIO(); im.crop((px0, py0, px1, py1)).save(buf, 'WEBP', quality=S['q'], method=6)
            b = base64.b64encode(buf.getvalue()).decode()
            ox = 0 if EX else X0   # 그림 좌표 시작
            tiles.append(dict(x0=x0 + ox, y0=y0 + Y0, x1=x1 + ox, y1=y1 + Y0, px=px0 + ox, py=py0 + Y0, imgParts=['data:image/webp;base64,'] + chunks(b)))
    if EX:   # 넓힌 부분 한 장: 그림 좌표 [X0, 4) × [y0, H0), 저장 배율 ext.scale (ox, oy = 이 그림의 왼쪽 위 그림 좌표, k = 배율)
        ex = full.crop((0, EX['y0'] - Y0, -X0 + 4, H0)); ex = ex.resize((round(ex.width * EX['scale']), round(ex.height * EX['scale'])), Image.LANCZOS)
        buf = io.BytesIO(); ex.save(buf, 'WEBP', quality=EX['q'], method=6); b = base64.b64encode(buf.getvalue()).decode()
        tiles.append(dict(x0=X0, y0=EX['y0'], x1=1, y1=H0 + Y0, ox=X0, oy=EX['y0'], k=EX['scale'], imgParts=['data:image/webp;base64,'] + chunks(b)))
    out[key] = dict(w=W0, h=H0, x0=X0, y0=Y0, k=w / Wm, tiles=tiles)   # x0: 그림 왼쪽 끝 좌표   # w,h = 원본 좌표 (설정의 좌표는 원본 px) · k = 저장 배율
    print(key, (W0, H0), '->', (w, h), len(tiles), 'tiles', round(sum(len(''.join(t['imgParts'])) for t in tiles) / 1024), 'KB')
pim = Image.open('assets/story/peach.png'); buf = io.BytesIO(); pim.save(buf, 'WEBP', quality=92, method=6, lossless=False)
out['peach'] = dict(w=pim.width, h=pim.height, ox=1754, oy=3070, imgParts=['data:image/webp;base64,'] + chunks(base64.b64encode(buf.getvalue()).decode()))   # 복숭아 (섬 그림 원본 px 위치 ox,oy 에 매달림)
js = '// 자동 생성: tools/story_art/build.py (assets/story). 이야기 장면 배경 타일. imgParts 를 이어 붙이면 그림 data URI\nwindow.STORY_ART = ' + json.dumps(out) + ';\n{ const A = window.STORY_ART; for (const k in A) { if (A[k].tiles) for (const t of A[k].tiles) { t.img = t.imgParts.join(""); delete t.imgParts; } } A.peach.img = A.peach.imgParts.join(""); delete A.peach.imgParts; }\n'
assert OLD not in js.lower()
open('story_art.js', 'w').write(js)
