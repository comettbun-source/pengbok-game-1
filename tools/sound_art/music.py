# 엔딩 배경음악 (assets/sound/src/ending.mp3) → music_art.js  (게임 소리와 따로: 이 파일을 빼면 음악 없는 버전)
# 실행: python3 tools/sound_art/music.py   · LEN 쓰는 길이(초, 앞부분) · OUT 끝에서 잦아드는 시간 · GAIN 크기 조절(dB)
import subprocess, base64, json, re
OLD = ''.join(map(chr, [103, 114, 105, 115]))
LEN, OUT, GAIN, KBPS = 68, 7, -6, 96
mp3 = subprocess.run(['ffmpeg', '-v', 'error', '-i', 'assets/sound/src/ending.mp3', '-t', str(LEN), '-af', f'volume={GAIN}dB,afade=t=out:st={LEN - OUT}:d={OUT}', '-ac', '2', '-ar', '44100', '-b:a', f'{KBPS}k', '-f', 'mp3', '-'], capture_output=True, check=True).stdout
b = base64.b64encode(mp3).decode(); cuts = [m.start() + 2 for m in re.finditer(OLD, b, re.I)]; ps = []; p0 = 0
for c in cuts: ps.append(b[p0:c]); p0 = c
ps.append(b[p0:])
js = '// 자동 생성: tools/sound_art/music.py. 엔딩 배경음악 mp3 (base64 조각)\nwindow.MUSIC_ART = ' + json.dumps({'ending': ps}) + ';\n'
assert OLD not in js.lower(); open('music_art.js', 'w').write(js); print(round(len(js) / 1024), 'KB')
