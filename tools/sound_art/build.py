# 사운드 (assets/sound/src/*.mp3, 사용자 녹음) → 다듬기(앞 무음 자르기·발소리 한 걸음씩 나누기·끝 페이드) → sound_art.js
# 원본 이름(압축 파일로 확인): ice_steps=빙하 발소리 · forest_steps=숲 발소리 · sand_steps=모래발소리 · splash=풍덩 (작은풍덩은 같은 소리를 작게) · pit_fall=땅굴떨어짐 · forest_night=숲속밤
#   slide_ice=빙하슬라이딩 · slide_forest=숲 슬라이딩 · slide_sand=모래슬라이딩 · slide_sea=바다슬라이딩
#   flap=퍼덕(A little penguin pad 3, 앞부분만)
#   forest=숲속 · sea=파도1빙하 · dive=잠수 · waterfall=폭포 · cave=동굴 · coast=해안 · lake=호수
import subprocess, io, base64, json, re, wave, os
import numpy as np
OLD = ''.join(map(chr, [103, 114, 105, 115])); SRC = 'assets/sound/src/'; SR = 44100
def load(name):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', SRC + name + '.mp3', '-f', 's16le', '-ac', '2', '-ar', str(SR), '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.int16).reshape(-1, 2).astype(np.float32) / 32768
def enc(x, mono, kbps):
    if mono: x = x.mean(axis=1, keepdims=True)
    pcm = (np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes()
    return subprocess.run(['ffmpeg', '-v', 'error', '-f', 's16le', '-ac', str(x.shape[1]), '-ar', str(SR), '-i', '-', '-c:a', 'libmp3lame', '-b:a', f'{kbps}k', '-f', 'mp3', '-'], input=pcm, capture_output=True, check=True).stdout
def fade(x, fin=0.0, fout=0.0):
    x = x.copy(); n = len(x)
    if fin: k = min(n, int(fin * SR)); x[:k] *= np.linspace(0, 1, k)[:, None]
    if fout: k = min(n, int(fout * SR)); x[n - k:] *= np.linspace(1, 0, k)[:, None]
    return x
def cut(x, a, b=None): return x[int(a * SR): (int(b * SR) if b else None)]
def env(x, hop=0.01):
    m = np.abs(x).mean(axis=1); h = int(hop * SR); n = len(m) // h
    return np.array([m[i * h:(i + 1) * h].max() for i in range(n)]), hop
def steps(x, minGap=0.16, pre=0.03, maxLen=0.32, thr=0.35):   # 한 걸음씩: 큰 소리 봉우리마다 잘라냄
    e, hop = env(x); e = np.convolve(e, np.ones(3) / 3, 'same'); top = e.max(); peaks = []
    for i in range(1, len(e) - 1):
        if e[i] >= top * thr and e[i] >= e[i - 1] and e[i] >= e[i + 1] and (not peaks or (i - peaks[-1]) * hop >= minGap): peaks.append(i)
        elif peaks and e[i] > e[peaks[-1]] and (i - peaks[-1]) * hop < minGap: peaks[-1] = i
    out = []
    for j, p in enumerate(peaks):
        a = max(0, p * hop - pre); b = min(len(x) / SR, a + maxLen, (peaks[j + 1] * hop - pre) if j + 1 < len(peaks) else 1e9)
        out.append(fade(cut(x, a, b), 0.004, 0.06))
    return out
def lead(x, db=-45):   # 앞쪽 무음 자르기
    e, hop = env(x); i = int(np.argmax(e > 10 ** (db / 20))); return x[max(0, int((i * hop - 0.05) * SR)):]
out = {}
def put(key, x, mono=True, kbps=64): b = base64.b64encode(enc(x, mono, kbps)).decode(); out[key] = b
def peak(x, v): return x * (v / max(1e-6, float(np.abs(x).max())))   # 효과음: 가장 큰 곳을 v 로 (녹음마다 크기가 30dB 가까이 달라 같은 기준으로 맞춤)
def renv(x, win=0.25):
    m = x.mean(axis=1); h = int(win * SR); n = len(m) // h
    return np.array([np.sqrt((m[i * h:(i + 1) * h] ** 2).mean()) for i in range(n)]), win
def trim(x, thr=0.45):   # 배경음: 녹음 앞·뒤의 작아지는 부분(페이드)을 잘라 냄 → 반복 이음매에서 소리가 꺼졌다 켜지지 않게
    e, w = renv(x); ok = np.nonzero(e >= np.median(e) * thr)[0]; return x[int(ok[0] * w * SR): int((ok[-1] + 1) * w * SR)]
def level(x, win=1.0, lim=(0.6, 3.0)):   # 크기 흐름을 평평하게 (잠수: 처음 크고 길게 잦아드는 녹음 → 반복해도 크기가 출렁이지 않게)
    e, w = renv(x, win); m = np.median(e); g = np.clip(m / np.maximum(e, 1e-6), lim[0], lim[1]); t = (np.arange(len(g)) + 0.5) * w * SR
    return x * np.interp(np.arange(len(x)), t, g)[:, None]
def loud(x, db=-26.0, cap=0.95):   # 배경음: 큰 쪽 절반의 평균 크기를 db 로, 최고는 cap 을 넘지 않게
    e, _ = renv(x); n = len(e); r = float(np.sort(e)[n // 2:].mean()); x = x * (10 ** (db / 20) / max(1e-7, r)); pk = float(np.abs(x).max()); return x * min(1, cap / pk)
STEP = 0.7
ice = steps(load('ice_steps')); [put(f'ice{i}', peak(s, STEP)) for i, s in enumerate(ice)]
sand = steps(load('sand_steps')); [put(f'sand{i}', peak(s, STEP)) for i, s in enumerate(sand)]
fst = steps(load('forest_steps'), maxLen=0.22); put('forest0', peak(fst[0], STEP))   # 숲 발소리: 팟팟팟팟 중 한 걸음만
def onset(x, frac=0.2, pre=0.03):   # 가장 큰 소리의 frac 배를 처음 넘는 곳 바로 앞에서 시작 (앞의 조용한 구간 때문에 한 박자 늦게 들리지 않게)
    e, hop = env(x); i = int(np.argmax(e >= e.max() * frac)); return x[max(0, int((i * hop - pre) * SR)):]
put('splash', peak(fade(onset(load('splash')), 0.008, 0.8), 0.9), kbps=80)   # 풍덩: 물에 닿는 순간 바로 '풍'
put('pit_fall', peak(fade(lead(load('pit_fall')), 0.05, 0.8), 0.8), kbps=80)
put('flap', peak(fade(cut(load('flap'), 1.15, 2.8), 0.02, 0.35), 0.6))   # 퍼덕(물에서 점프가 안 될 때): 녹음 앞부분의 첫 퍼덕임만
for k in ['forest', 'sea', 'waterfall', 'coast', 'lake']:   # 배경 소리 (반복): 앞·뒤 페이드를 잘라 내고 같은 크기로. 이음매는 게임에서 끝·처음을 겹쳐 자연스럽게
    put(k, loud(trim(load(k))), mono=False, kbps=80)
def soft(x, db=-26.0, knee=0.5):   # 동굴(물방울이 툭툭 튀는 녹음): 최고치에 막혀 평균이 작아지지 않게, 큰 물방울만 부드럽게 눌러 가며 평균 크기를 맞춤
    for _ in range(6):
        e, _w = renv(x); n = len(e); r = float(np.sort(e)[n // 2:].mean()); x = x * (10 ** (db / 20) / max(1e-7, r)); a = np.abs(x); x = np.sign(x) * np.where(a < knee, a, knee + (0.95 - knee) * np.tanh((a - knee) / (0.95 - knee)))
    return x
put('cave', soft(trim(load('cave'))), mono=False, kbps=80)
put('dive', loud(level(trim(load('dive'), 0.3)), db=-22.0), mono=False, kbps=80)   # 심해·동굴 물속: 다른 배경음보다 4dB 크게
put('forest_night', loud(fade(lead(load('forest_night')), 0.02, 0.3)), mono=False, kbps=80)   # 숲속밤: 한 번 부풀었다 사라지는 녹음 → 반복하지 않고 사이를 두고 한 번씩 (게임에서)
for k in ['ice', 'forest', 'sand', 'sea']:   # 슬라이딩 '쓱' (빙하슬라이딩·숲 슬라이딩·모래슬라이딩·바다슬라이딩)
    x = lead(load('slide_' + k), db=-50)
    if k == 'sea': x = fade(cut(lead(x, db=-27), 0, 1.8), 0, 0.6)   # 바다슬라이딩: 녹음 앞의 긴 조용한 구간을 잘라 누르자마자 '촤' 가 나게
    put('slide_' + k, peak(fade(x, 0.05 if k == 'sea' else 0.03, 0.25), 0.5))
parts = {}
for k, b in out.items():
    cuts = [m.start() + 2 for m in re.finditer(OLD, b, re.I)]; ps = []; p0 = 0
    for c in cuts: ps.append(b[p0:c]); p0 = c
    ps.append(b[p0:]); parts[k] = ps
js = '// 자동 생성: tools/sound_art/build.py (assets/sound/src). 사운드 mp3 를 data URI 조각으로. 조각을 이어 붙이면 base64\nwindow.SOUND_ART = ' + json.dumps(parts) + ';\n'
assert OLD not in js.lower(); open('sound_art.js', 'w').write(js)
print({k: round(len(v) * 3 / 4 / 1024) for k, v in out.items()}, 'total', round(len(js) / 1024), 'KB', 'ice', len(ice), 'sand', len(sand), 'forest', len(fst))
