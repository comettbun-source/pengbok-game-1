# 아트북용 이미지 만들기: artbook/raw (게임 화면 캡처) + assets → artbook/01_scenes … 06_code
# 실행: python3 tools/make_artbook.py   (장면 캡처는 따로: 게임을 띄워 버튼 없이 찍은 것을 artbook/raw 에 둠)
import os, re, json, base64, subprocess, shutil
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter
Image.MAX_IMAGE_PIXELS = None
PRINT = os.environ.get('PRINT') == '1'; K = 2 if PRINT else 1   # PRINT=1: 인쇄용 (장면 5120×2880 캡처 artbook/raw4 사용, 원화는 원본 크기, 자료 이미지는 2배) → artbook_print/
A = 'artbook_print/' if PRINT else 'artbook/'; R = 'artbook/raw4/' if PRINT else 'artbook/raw/'; EXT = '.jpg' if PRINT else '.png'
def save(im, path): im.save(path, quality=96, subsampling=0) if path.endswith('.jpg') else im.save(path)
def F(sz, bold=False):
    sz = sz * K
    try: return ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans%s.ttf' % ('-Bold' if bold else ''), sz)
    except Exception: return ImageFont.load_default()
for d in ['01_scenes', '02_backgrounds', '03_characters', '04_design', '05_sound', '06_code']: os.makedirs(A + d, exist_ok=True)

# ── 1. 장면 (순서대로) ──
SCENES = [('opening', R + 'opening.png' if PRINT else 'dist/pengbok-thumbnail-opening.png'), ('sea_dive', R + 'sea_0.png'), ('sea_swim', R + 'sea_2.png'), ('coast', R + 'land_1.png'), ('forest_edge', R + 'land_2.png'), ('forest_deep', R + 'land_4.png'),
          ('pit_fall', R + 'fall_0.png'), ('cave_ledge', R + 'cave_ledge.png'), ('cave_swim', R + 'cave_swim.png'), ('cave_dive', R + 'cave_under_1.png'), ('cave_deep', R + 'cave_under_5.png'),
          ('island_rise_deep', R + 'isl_rise_0.png'), ('island_rise_surface', R + 'isl_rise_1.png'), ('island_swim', R + 'isl_swim.png'), ('peach_waiting', R + 'isl_peach_wait.png'), ('peach_transform', R + 'isl_change_2.png'),
          ('cherry_tree', R + 'isl_tree.png'), ('climb_back_view', R + 'isl_back.png'), ('arch_and_falls', R + 'isl_falls.png'), ('bridge', R + 'bridge.png' if PRINT else 'dist/pengbok-thumbnail.png'), ('last_hill', R + 'isl_hill.png'), ('ending_rise', R + 'fin_mid.png'), ('ending_title', R + 'fin_title.png')]
scene_files = []
for i, (nm, src) in enumerate(SCENES):
    out = A + '01_scenes/%02d_%s%s' % (i + 1, nm, EXT); save(Image.open(src).convert('RGB'), out); scene_files.append(out)

# ── 2. 배경 원화 ──
def fit(im, w):
    if PRINT: return im   # 인쇄용: 줄이지 않음
    return im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
Image.open('assets/story/cave.png').convert('RGB').save(A + '02_backgrounds/cave_full.png')
fit(Image.open('assets/story/island.png').convert('RGB'), 2000).save(A + '02_backgrounds/island_full.jpg', quality=96 if PRINT else 92)
fit(Image.open('assets/story/island_wide.png').convert('RGB'), 2600).save(A + '02_backgrounds/island_wide_full.jpg', quality=96 if PRINT else 92)
fit(Image.open('assets/story/pit.png').convert('RGB'), 2600).save(A + '02_backgrounds/pit_full.jpg', quality=96 if PRINT else 92)
fb = Image.open('assets/forest_bg.png').convert('RGBA'); ff = Image.open('assets/forest_front.png').convert('RGBA')
night = Image.new('RGBA', fb.size, (8, 12, 22, 255)); night.alpha_composite(fb); fit(night.convert('RGB'), 4000).save(A + '02_backgrounds/forest_back_layer.jpg', quality=96 if PRINT else 92)
n2 = Image.new('RGBA', ff.size, (8, 12, 22, 255)); n2.alpha_composite(ff); fit(n2.convert('RGB'), 4000).save(A + '02_backgrounds/forest_front_layer.jpg', quality=96 if PRINT else 92)
night.alpha_composite(ff); fit(night.convert('RGB'), 4000).save(A + '02_backgrounds/forest_combined.jpg', quality=96 if PRINT else 92)
mats = [('assets/floe_atlas.png', (14, 20, 32)), ('assets/rock_sheet.png', (14, 20, 32)), ('assets/sand_texture.png', (14, 20, 32))]
for f, bg in mats:
    im = Image.open(f).convert('RGBA'); c = Image.new('RGBA', (im.width + 80, im.height + 80), bg + (255,)); c.alpha_composite(im, (40, 40)); c.convert('RGB').save(A + '02_backgrounds/material_' + os.path.basename(f))

# ── 3. 캐릭터 ──
def on(im, bg, pad=60): c = Image.new('RGBA', (im.width + pad * 2, im.height + pad * 2), bg + (255,)); c.alpha_composite(im, (pad, pad)); return c.convert('RGB')
on(Image.open('assets/penguin/penguin_atlas.png').convert('RGBA'), (70, 82, 104)).save(A + '03_characters/penguin_rig_parts.png')
on(Image.open('assets/penguin/peach_atlas.png').convert('RGBA'), (236, 226, 240)).save(A + '03_characters/peach_penguin_frames.png')
for f, nm, bg in [('assets/penguin/source_sheet.png', 'penguin_original_sheet', (240, 240, 244)), ('assets/penguin/source_peach.png', 'peach_original_sheet', (240, 240, 244)), ('assets/penguin/stuck_a.png', 'burrow_stuck_original', (240, 240, 244))]:
    on(fit(Image.open(f).convert('RGBA'), 3000), bg).save(A + '03_characters/' + nm + '.png')
POSE = [('01_scenes/01_opening', 1254, 794, 'stand'), ('01_scenes/03_sea_swim', 1323, 864, 'swim'), ('01_scenes/04_coast', 1269, 789, 'walk'), ('01_scenes/07_pit_fall', 1280, 608, 'tumble'), ('01_scenes/08_cave_ledge', 1664, 819, 'ledge'),
        ('01_scenes/10_cave_dive', 1280, 1171, 'dive'), ('01_scenes/13_island_rise_surface', 2080, 685, 'rise'), ('01_scenes/14_island_swim', 2035, 960, 'float'), ('01_scenes/17_cherry_tree', 1267, 1024, 'peach form'), ('01_scenes/18_climb_back_view', 973, 736, 'back view')]
S0 = 520 * K; G = 30 * K; sheet = Image.new('RGB', (5 * S0 + 6 * G, 2 * (S0 + 2 * G) + 3 * G), (20, 22, 30)); d = ImageDraw.Draw(sheet)
for i, (f, x, y, lb) in enumerate(POSE):
    im = Image.open(A + f + EXT); x, y = x * K, y * K; x0 = min(max(0, x - S0 // 2), im.width - S0); y0 = min(max(0, y - S0 // 2), im.height - S0); c = im.crop((x0, y0, x0 + S0, y0 + S0))
    px = G + (i % 5) * (S0 + G); py = G + (i // 5) * (S0 + 3 * G); sheet.paste(c, (px, py)); d.text((px, py + S0 + 12 * K), '%02d  %s' % (i + 1, lb), fill=(220, 224, 235), font=F(30))
sheet.save(A + '03_characters/poses_in_scenes.png')

# ── 4. 설계 자료 ──
src = open('config_pengbok.js').read(); pts = eval(re.search(r'path: (\[\[1972.*?\]\]),', src).group(1))
isl = Image.open('assets/story/island.png').convert('RGB'); box = (0, 1450, 3177, 4746); m = isl.crop(box); d = ImageDraw.Draw(m, 'RGBA')
rise = [(2800, 4520), (2760, 4200), (2700, 3800), (2680, 3487)]; swim = [(2680, 3487), (1975, 3480)]
def L(p, col, w): d.line([(x - box[0], y - box[1]) for x, y in p], fill=col, width=w, joint='curve')
L(rise, (255, 255, 255, 230), 9); L(swim, (120, 220, 255, 240), 9); L(pts, (255, 60, 120, 240), 9)
KEY = [(2800, 4520, 1), (2680, 3487, 2), (1975, 3473, 3), (1872, 3392, 4), (925, 3050, 5), (665, 2460, 6), (1057, 2100, 7), (1480, 2116, 8), (2327, 1811, 9)]
for x, y, n in KEY:
    cx, cy = x - box[0], y - box[1]; d.ellipse((cx - 44, cy - 44, cx + 44, cy + 44), fill=(255, 255, 255, 245), outline=(255, 60, 120, 255), width=7); t = str(n); f = F(54 // K, True); w = d.textlength(t, font=f); d.text((cx - w / 2, cy - 33), t, fill=(40, 30, 60), font=f)
fit(m, 2400).save(A + '04_design/island_route_map.jpg', quality=96 if PRINT else 92)
fr = Image.open('assets/story/island_front.png').convert('RGBA'); BX = (1030, 1770, 1900, 2290); bgc = isl.crop(BX).convert('RGBA'); W_, H_ = bgc.size
chk = Image.new('RGBA', (W_, H_), (235, 235, 240, 255)); dc = ImageDraw.Draw(chk)
for yy in range(0, H_, 20):
    for xx in range(0, W_, 20):
        if (xx // 20 + yy // 20) % 2: dc.rectangle((xx, yy, xx + 19, yy + 19), fill=(214, 214, 222, 255))
l2 = chk.copy(); l2.alpha_composite(fr)
pa = Image.open('assets/penguin/peach_atlas.png').convert('RGBA'); pen = pa.crop((350, 385, 705, 745)); pen = pen.transpose(Image.FLIP_LEFT_RIGHT); pen = pen.resize((round(pen.width * 185 / pen.height), 185), Image.LANCZOS)
def withpen(base):
    c = base.copy()
    for fx, fy in [(1205, 2128), (1500, 2118)]: c.alpha_composite(pen, (fx - BX[0] - pen.width // 2, fy - BX[1] - pen.height + 6))
    return c
l1 = withpen(chk); mid = withpen(bgc); fin = mid.copy(); fin.alpha_composite(fr)
W2, H2 = W_ * K, H_ * K; panel = Image.new('RGB', (W2 * 2 + 90 * K, H2 * 2 + 190 * K), (250, 250, 252)); d = ImageDraw.Draw(panel)
for i, (im, lb) in enumerate([(bgc, '1  background painting'), (l1, '2  penguin'), (l2, '3  front layer (cut out by colour + pillar outline)'), (fin, '4  result: 1 + 2 + 3')]):
    px = 30 * K + (i % 2) * (W2 + 30 * K); py = 30 * K + (i // 2) * (H2 + 80 * K); panel.paste(im.convert('RGB').resize((W2, H2), Image.LANCZOS), (px, py)); d.text((px + 4, py + H2 + 10 * K), lb, fill=(50, 50, 70), font=F(30))
panel.save(A + '04_design/bridge_layer_breakdown.png')
cols = 4; tw, th = 640 * K, 360 * K; g = 24 * K; rows = (len(scene_files) + cols - 1) // cols; sb = Image.new('RGB', (cols * tw + (cols + 1) * g, rows * (th + 56 * K) + g), (18, 20, 28)); d = ImageDraw.Draw(sb)
for i, f in enumerate(scene_files):
    px = g + (i % cols) * (tw + g); py = g + (i // cols) * (th + 56 * K); sb.paste(Image.open(f).resize((tw, th), Image.LANCZOS), (px, py)); d.text((px + 2, py + th + 8 * K), '%02d  %s' % (i + 1, SCENES[i][0].replace('_', ' ')), fill=(215, 220, 232), font=F(26))
sb.save(A + '04_design/journey_storyboard.jpg', quality=96 if PRINT else 92)
PAL = [0, 3, 5, 7, 10, 16, 19, 22]; pw = 900 * K; ph = round(pw * 9 / 16); g = 40 * K; pal = Image.new('RGB', (2 * (pw + g) + g, 4 * (ph + 150 * K) + g), (248, 248, 250)); d = ImageDraw.Draw(pal)
for k, i in enumerate(PAL):
    im = Image.open(scene_files[i]).resize((pw, ph), Image.LANCZOS); px = g + (k % 2) * (pw + g); py = g + (k // 2) * (ph + 150 * K); pal.paste(im, (px, py))
    q = im.resize((160, 90)).quantize(6, method=Image.MEDIANCUT, kmeans=3); cnt = sorted(q.getcolors(), reverse=True); P = q.getpalette(); sw = pw // 6
    cs = sorted([tuple(P[c * 3:c * 3 + 3]) for _, c in cnt], key=lambda c: 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2])
    for j, c in enumerate(cs): d.rectangle((px + j * sw, py + ph + 8 * K, px + (j + 1) * sw - 6 * K, py + ph + 78 * K), fill=c); d.text((px + j * sw + 4, py + ph + 84 * K), '#%02X%02X%02X' % c, fill=(60, 60, 80), font=F(22))
pal.save(A + '04_design/colour_palettes.png')

# ── 5. 소리 ──
def wav(b): raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', '-', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], input=b, capture_output=True).stdout; return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768
def js(f): s = open(f).read(); return json.loads(s[s.index('{'):s.rindex('}') + 1])
SA = js('sound_art.js'); MA = js('music_art.js')
GROUPS = [('AMBIENCE  (loops, cross-faded)', ['sea', 'coast', 'forest', 'forest_night', 'cave', 'dive', 'lake', 'waterfall'], (90, 190, 235)), ('FOOTSTEPS', ['ice0', 'ice1', 'sand0', 'sand1', 'forest0'], (240, 200, 120)),
          ('ACTIONS', ['splash', 'flap', 'pit_fall', 'slide_ice', 'slide_sand', 'slide_forest', 'slide_sea'], (250, 130, 160)), ('ENDING MUSIC', ['ending'], (190, 150, 250))]
RW, RH = 2200 * K, 120 * K; rowsN = sum(len(g[1]) for g in GROUPS); im = Image.new('RGB', (RW + 420 * K, rowsN * RH + len(GROUPS) * 70 * K + 40 * K), (16, 18, 26)); d = ImageDraw.Draw(im); y = 20 * K
for title, keys, col in GROUPS:
    d.text((30 * K, y + 14 * K), title, fill=col, font=F(30, True)); y += 70 * K
    for k in keys:
        a = wav(base64.b64decode(''.join((MA if k == 'ending' else SA)[k]))); n = len(a); dur = n / 8000; d.text((30 * K, y + 30 * K), k, fill=(225, 228, 238), font=F(28)); d.text((250 * K, y + 34 * K), '%.1f s' % dur, fill=(140, 146, 165), font=F(22))
        wpx = RW if dur > 6 else max(140 * K, int(RW * dur / 6)); e = np.abs(a[:n - n % wpx].reshape(wpx, -1)).max(axis=1) if n >= wpx else np.abs(a); pk = max(0.05, float(e.max())); cy = y + RH // 2
        for x, v in enumerate(e): h = int(v / pk * (RH / 2 - 10 * K)); d.line((390 * K + x, cy - h, 390 * K + x, cy + h), fill=col)
        y += RH
im.save(A + '05_sound/sound_waveforms.png')
print('done', sum(len(os.listdir(A + d)) for d in os.listdir(A) if d != 'raw' and os.path.isdir(A + d)))
