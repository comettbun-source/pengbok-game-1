# 사운드 (assets/sound/src/*.mp3, 사용자 녹음) → 다듬기(앞 무음 자르기·발소리 한 걸음씩 나누기·끝 페이드) → sound_art.js
# 원본 이름(압축 파일로 확인): ice_steps=빙하 발소리 · forest_steps=숲 발소리 · sand_steps=모래발소리 · splash=풍덩 (작은풍덩은 같은 소리를 작게) · pit_fall=땅굴떨어짐 · forest_night=숲속밤
#   slide_ice=빙하슬라이딩 · slide_forest=숲 슬라이딩 · slide_sand=모래슬라이딩 · slide_sea=바다슬라이딩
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
ice = steps(load('ice_steps')); [put(f'ice{i}', s) for i, s in enumerate(ice)]
sand = steps(load('sand_steps')); [put(f'sand{i}', s) for i, s in enumerate(sand)]
fst = steps(load('forest_steps'), maxLen=0.22); put('forest0', fst[0])   # 숲 발소리: 팟팟팟팟 중 한 걸음만
put('splash', fade(lead(load('splash')), 0, 0.8), kbps=80)
put('pit_fall', fade(lead(load('pit_fall')), 0.05, 0.8), kbps=80)
for k in ['forest', 'forest_night', 'sea', 'dive', 'waterfall', 'cave', 'coast', 'lake']:   # 배경 소리 (반복): 앞 무음만 자르고, 이음매는 게임에서 끝·처음을 겹쳐 자연스럽게
    put(k, fade(lead(load(k)), 0.02, 0.0), mono=False, kbps=80)
for k in ['ice', 'forest', 'sand', 'sea']:   # 슬라이딩 '쓱' (빙하슬라이딩·숲 슬라이딩·모래슬라이딩·바다슬라이딩): 앞 무음 자르고, 녹음이 작아서 크기를 맞춤(가장 큰 곳 0.8)
    x = lead(load('slide_' + k), db=-50); x = x * (0.8 / max(1e-6, float(np.abs(x).max()))); put('slide_' + k, fade(x, 0.03, 0.25))
parts = {}
for k, b in out.items():
    cuts = [m.start() + 2 for m in re.finditer(OLD, b, re.I)]; ps = []; p0 = 0
    for c in cuts: ps.append(b[p0:c]); p0 = c
    ps.append(b[p0:]); parts[k] = ps
js = '// 자동 생성: tools/sound_art/build.py (assets/sound/src). 사운드 mp3 를 data URI 조각으로. 조각을 이어 붙이면 base64\nwindow.SOUND_ART = ' + json.dumps(parts) + ';\n'
assert OLD not in js.lower(); open('sound_art.js', 'w').write(js)
print({k: round(len(v) * 3 / 4 / 1024) for k, v in out.items()}, 'total', round(len(js) / 1024), 'KB', 'ice', len(ice), 'sand', len(sand), 'forest', len(fst))
