// 펭귄 탐험 — 첫 구간 프로토타입
// 그림은 전부 draw* 함수 안의 단색 실루엣. 판정(터치 영역·이동·발판)은 그림과 분리되어 있어
// 나중에 그림을 바꿔도 layout / hit / surface / 물리 로직은 그대로 유지됨.
(() => {
  'use strict';

  // ── 설정 (URL ?water=normal&cfg=a.b=1,c.d=2 덮어쓰기) ─────
  const C = window.CONFIG;
  try {
    const qs = new URLSearchParams(location.search);
    const wp = qs.get('water'); if (wp && C.WATER_PRESETS[wp]) C.water = C.WATER_PRESETS[wp];
    if (qs.get('debug') === 'terrain') C.debugTerrain = true;
    if (qs.get('debug') === 'art') C.debugArt = true;   // ?debug=art : 그림 숲 로딩 상태를 1초마다 로그 + 화면 구석 표시
    const bk = qs.get('bake'); if (bk === 'off' && C.BAKE) C.BAKE.enabled = false; if (bk === 'export') C.bakeExport = true;   // ?bake=off : 굽기 끔 (원래 경로) · ?bake=export : 구운 스프라이트를 PNG 로   // ?debug=terrain : 지형 디버그 오버레이
    const lf = qs.get('lf'); if (lf && C.LAND_FIREFLY && C.LAND_FIREFLY.presets[lf]) C.LAND_FIREFLY.preset = lf;   // ?lf=blue : 땅 반딧불이 색 비교
    const q = qs.get('cfg');
    if (q) q.split(',').forEach((kv) => {
      const [path, val] = kv.split('=');
      const keys = path.split('.');
      let o = C;
      for (let i = 0; i < keys.length - 1; i++) o = o[keys[i]];
      const k = keys[keys.length - 1];
      o[k] = typeof o[k] === 'boolean' ? val === 'true' : parseFloat(val);
    });
  } catch (e) { /* 잘못된 cfg 는 무시 */ }
  const P = C.PHYSICS, IF = C.ICE_FIELD;
  const SIM = C.WATER_SIM;
  let sim = null;                                            // 물 엔진 (water.js)
  const WC = () => C.water;   // 프리셋 교체를 즉시 반영

  // 색은 모두 CONFIG.palette 에서
  const PAL = C.palette, rgbS = (a) => a.join(',');
  const COL = {
    bg: `rgb(${rgbS(PAL.sea)})`,
    mountNear: PAL.mount.near, mountFar: PAL.mount.far,
    black: PAL.penguin.black, white: PAL.penguin.white, beak: PAL.penguin.beak,
    ink: PAL.ui.ink, water: rgbS(PAL.waterLine),
  };
  const WLA = PAL.waterLineAlpha;                            // 물결선 alpha 배율

  const canvas = document.getElementById('game');
  let ctx = canvas.getContext('2d');   // (let: 모래 질감 층을 오프스크린에 그릴 때 잠깐 바꿔 씀)
  const safeProbe = document.getElementById('safe');
  let W = 0, H = 0, DPR = 1;
  const layout = { ring: { x: 0, y: 0 }, action: { x: 0, y: 0 } };

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    W = window.innerWidth; H = window.innerHeight;
    { let st = false; try { st = !!navigator.standalone || matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches; } catch (_) {}   /* 홈 화면 앱(아이패드·아이폰): 창 높이가 실제 화면보다 조금 짧게 잡혀 아래에 검은 띠가 남는 일이 있어, 화면 전체 높이로 채움 (차이가 작을 때만 — 분할 화면은 그대로) */
      if (st && window.screen) { const sw = Math.max(screen.width, screen.height), sh = Math.min(screen.width, screen.height), land = W >= H, fw = land ? sw : sh, fh = land ? sh : sw; if (Math.abs(fw - W) < 2 && fh > H && fh - H <= 64) H = fh; } }
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
    const cs = getComputedStyle(safeProbe);
    const sl = parseFloat(cs.paddingLeft) || 0, sr = parseFloat(cs.paddingRight) || 0, sb = parseFloat(cs.paddingBottom) || 0;
    const r = C.ui.ring, a = C.ui.action;
    layout.ring.x = sl + r.insetX + r.radius; layout.ring.y = H - sb - r.insetY - r.radius;
    layout.action.x = W - sr - a.insetX - a.radius; layout.action.y = H - sb - a.insetY - a.radius;
  }
  window.addEventListener('resize', resize);
  for (const ev of ['orientationchange', 'pageshow']) window.addEventListener(ev, () => { setTimeout(resize, 300); setTimeout(resize, 1200); });   /* 화면을 돌리거나 앱으로 돌아온 직후엔 크기가 늦게 잡힘 */

  // ── 유틸 ────────────────────────────────────────────────
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (rate, dt) => 1 - Math.exp(-rate * dt);
  const deg = (d) => d * Math.PI / 180;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const angDiff = (a, b) => ((b - a + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
  // 빙하 윤곽: 꼭짓점 12~18개, 극좌표 노이즈 r = 1 + Σ a·cos(kθ+φ). 10% 만 직선 변 (부드러운 최소로 모서리를 둥글게)
  function floeOutline(rx, ry, c) {
    const SH = C.floe.shape, r = rng(c.seed + 3);
    const n = c.big ? SH.vertices[1] : Math.round(lerp(SH.vertices[0], SH.vertices[1], r()));
    const hs = [];
    for (let k = SH.harmonics[0]; k <= SH.harmonics[1]; k++) hs.push([k, lerp(SH.amp[0], SH.amp[1], r()) / (k - 1) * (c.start ? 0.6 : 1), r() * 6.283]);
    const straight = !c.start && r() < SH.straightShare;
    const ca = r() * 6.283, cn = [Math.cos(ca), Math.sin(ca)], kr = lerp(SH.round[0], SH.round[1], r());
    const smin = (a, b, k) => { const h = clamp(0.5 + 0.5 * (b - a) / k, 0, 1); return lerp(b, a, h) - k * h * (1 - h); };
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = i / n * Math.PI * 2;
      let rad = 1; for (const [k, am, ph] of hs) rad += am * Math.cos(k * a + ph);
      let x = Math.cos(a) * rad, y = Math.sin(a) * rad;
      if (straight) { const t = x * cn[0] + y * cn[1], t2 = smin(t, SH.straightAt, kr); x += cn[0] * (t2 - t); y += cn[1] * (t2 - t); }
      pts.push([x * rx, y * ry]);
    }
    return pts;
  }
  function blob(rx, ry, n, jitter, seed) {
    const r = rng(seed), pts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2, k = 1 + (r() - 0.5) * 2 * jitter;
      pts.push([Math.cos(a) * rx * k, Math.sin(a) * ry * k]);
    }
    return pts;
  }
  function inPoly(pts, x, y) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const penH = () => C.penguin.height * C.penguin.scale;   // 펭귄 키 (월드)
  const STEP = 1 / P.hz;
  const omegaB = () => Math.sqrt(P.buoyancyStiffness);
  // 스프링-댐퍼 한 단계 (반암시적 오일러). s = {h, v}
  function spring(s, target, dt) {
    const w = omegaB(), z = WC().settle.dampingRatio;
    s.v += (-w * w * (s.h - target) - 2 * z * w * s.v) * dt;
    s.h += s.v * dt;
  }
  // 정지 상태에서 속도 v0 를 주었을 때 최대 변위 ≈ k·v0 → 원하는 px 만큼 가라앉히는 초기 속도
  function impulseFor(px) {
    const w = omegaB(), z = WC().settle.dampingRatio, wd = w * Math.sqrt(1 - z * z);
    const tp = Math.atan2(wd, z * w) / wd;
    return px / (Math.exp(-z * w * tp) * Math.sin(wd * tp) / wd);
  }
  function springW(s, target, dt, w, z) { s.v += (-w * w * (s.h - target) - 2 * z * w * s.v) * dt; s.h += s.v * dt; }
  function impulseW(depth, w, z) {
    const wd = w * Math.sqrt(1 - z * z), tp = Math.atan2(wd, z * w) / wd;
    return depth / (Math.exp(-z * w * tp) * Math.sin(wd * tp) / wd);
  }
  const jumpAir = () => 2 * P.jumpVelocity / P.gravity;
  const jumpMaxDist = () => P.jumpForwardSpeed * jumpAir();

  // ── 부드러운 파문 스프라이트 ─────────────────────────────
  function makeSprite(stops) {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d'), gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    stops.forEach(([o, col]) => gr.addColorStop(o, col));
    g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
    return c;
  }
  let ringSprite = null, ringSoft = -1;
  function getRingSprite() {
    const s = clamp(WC().ripple.softness, 0.1, 0.9);
    if (ringSoft !== s) {
      ringSoft = s;
      ringSprite = makeSprite([
        [0, 'rgba(255,255,255,0)'], [1 - s, 'rgba(255,255,255,0)'],
        [1 - s * 0.62, 'rgba(255,255,255,0.85)'],
        [1 - s * 0.3, `rgba(${COL.water},0.85)`],
        [1, `rgba(${COL.water},0)`],
      ]);
    }
    return ringSprite;
  }

  // 지면(수면) 위에 이미지를 원근에 맞게 눕혀 그림: 중심, 한 축 방향(ax, ay), 두 축 반지름(la, lb)
  // 낮은 각도 보정 배율 (pitch 에서 파생): 바닥 그림이 납작해진 만큼 세로로 키움
  function groundLift() { const V = C.camera.view; return V ? clamp(Math.sin(deg(V.refPitchDeg)) / Math.max(0.02, Math.sin(cam.pitch)), 1, V.groundLiftMax) : 1; }
  function drawGroundImage(img, x, y, ax, ay, la, lb, alpha, z = 0, oy = 0, noLift = false) {
    if (alpha <= 0.003) return false;
    const c = camSpace(x, y, z);
    if (c[1] < rig.near + 0.3) return false;
    const pc = toScreen(c), pa = project(x + ax * la, y + ay * la, z), pb = project(x - ay * lb, y + ax * lb, z);
    const gl = noLift ? 1 : groundLift(), ux = pa[0] - pc[0], uy = (pa[1] - pc[1]) * gl, vx = pb[0] - pc[0], vy = (pb[1] - pc[1]) * gl;   // 낮은 각도: 세로만 키움
    if (Math.abs(ux) + Math.abs(vx) > W * 2) return false;
    const S2 = img.width / 2;
    ctx.save();
    ctx.setTransform(DPR * ux / S2, DPR * uy / S2, DPR * vx / S2, DPR * vy / S2, DPR * (pc[0] - ux - vx), DPR * (pc[1] + oy - uy - vy));
    ctx.globalAlpha = Math.min(1, alpha); ctx.drawImage(img, 0, 0);
    ctx.restore();
    return true;
  }
  const shadeBright = makeSprite([[0, 'rgba(255,255,255,1)'], [0.45, 'rgba(255,255,255,0.55)'], [1, 'rgba(255,255,255,0)']]);
  const shadeDark = makeSprite([[0, 'rgba(0,0,0,1)'], [0.45, 'rgba(0,0,0,0.5)'], [1, 'rgba(0,0,0,0)']]);
  // 명암 고리: 안쪽 밝은 띠 + 바깥 어두운 띠 (선이 아닌 부드러운 면)
  const shadeRing = makeSprite([[0, 'rgba(255,255,255,0)'], [0.5, 'rgba(255,255,255,0)'], [0.68, 'rgba(255,255,255,0.7)'], [0.82, 'rgba(0,0,0,0.55)'], [1, 'rgba(0,0,0,0)']]);
  // 부드러운 그림자 원판: 경계 번짐 폭 = 반지름 × SHADOW_BLUR.ratio
  let softDisc = null, softDiscR = -1;
  function getSoftDisc() {
    const r = C.SHADOW_BLUR.ratio;
    if (r !== softDiscR) { softDiscR = r; softDisc = makeSprite([[0, 'rgba(0,0,0,1)'], [Math.max(0, 1 - r * 2), 'rgba(0,0,0,0.85)'], [1 - r * 0.5, 'rgba(0,0,0,0.3)'], [1, 'rgba(0,0,0,0)']]); }
    return softDisc;
  }
  // 다각형을 크기를 바꿔 여러 겹으로 옅게 쌓아 경계를 번지게 (ctx.filter 없이)
  function softPolys(makePts, baseScale, alpha) {
    const B = C.SHADOW_BLUR, n = Math.max(1, B.layers);
    for (let i = 0; i < n; i++) {
      const s = baseScale * (1 + B.ratio * ((i + 0.5) / n - 0.5));
      ctx.globalAlpha = alpha / n * (n === 1 ? 1 : 1.6);
      fillPoly(makePts(s));
    }
  }

  // ── 상태 ────────────────────────────────────────────────
  const S = {};
  const cam = { x: 0, y: 0, yaw: 0, yawT: 0, pitch: 0, pitchT: 0 };

  function makeIsland(side, seed) {
    const w = C.world, r = rng(seed);
    const shoreX = side * w.islandDistance, cx = side * (w.islandDistance + w.islandHalfWidth);
    // 바다 쪽 해안선: 타원 + 노이즈 두 개(파장 6~12)로 구불구불한 만과 곶
    const DP = C.DEPTH, l1 = DP.shoreWave[1], l2 = DP.shoreWave[0], o1 = r() * 50, o2 = r() * 50;
    const shoreNoise = (y) => DP.shoreAmp * (0.6 * noise1(y / l1 + o1) + 0.4 * noise1(y / l2 + o2));
    const ry = w.islandHalfLength, rx = w.islandHalfWidth;
    const shoreAt = (y) => { const ys = clamp((y) / ry, -1, 1); return cx - side * rx * Math.sqrt(Math.max(0, 1 - ys * ys)) - side * shoreNoise(y) * Math.sqrt(Math.max(0, 1 - ys * ys)); };
    const sea = []; for (let y = -ry * 0.995; y <= ry * 0.995; y += 0.6) sea.push([shoreAt(y), y]);
    const land = blob(rx, ry, 48, 0.04, seed).map(([x, y]) => [x + cx, y]).filter(([x]) => (x - cx) * -side < 0).sort((a, b) => b[1] - a[1]);
    const shape = sea.concat(land);
    const peaks = [];
    const peak = (dist, y, h, rWant) => {
      let rad = Math.min(rWant, dist - 2.5);
      const MS = w.mountainScale; h *= MS.height; rad = Math.min(rad * MS.radius, dist - MS.beach);   // 커져도 해변(물이 올라오는 곳)은 덮지 않게
      if (C.ISLAND_TERRAIN) dist += C.ISLAND_TERRAIN.mountains.offset;   // 산은 원경으로만
      peaks.push({ x: shoreX + side * dist, y, h, r: rad,
        ax: (r() - 0.5) * rad * 0.5, ay: (r() - 0.5) * rad * 0.5, sh: 0.35 + r() * 0.25, so: (r() - 0.5) * 0.5 });
    };
    peak(15, 0, w.summitHeight, 11);
    for (let k = 1; k <= 9; k++) for (const sg of [-1, 1]) {
      const y = sg * k * 4.2 + (r() - 0.5) * 1.5;
      const h = w.summitHeight * (0.8 * Math.exp(-Math.pow(k / 5.5, 2)) + 0.2) * (0.8 + r() * 0.3);
      peak(11 + r() * 4 + k * 0.4, y, h, 4 + h * 0.22);
      peak(21 + r() * 5, y + sg * 2, h * (0.75 + r() * 0.3), 6 + h * 0.2);
    }
    if (!C.ISLAND_TERRAIN || C.ISLAND_TERRAIN.mountains.nearPeaks) for (let y = -w.islandHalfLength + 6; y <= w.islandHalfLength - 6; y += 4 + r() * 2) peak(6 + r() * 1.5, y, 3 + r() * 4, 3);
    return { side, shoreX, cx, cy: 0, rx: w.islandHalfWidth, ry: w.islandHalfLength, shape, peaks, shoreAt };
  }

  // ── 빙하 배치 (시드 고정 후보 목록) ─────────────────────────
  const baseRX = () => C.floe.radiusX * C.floe.scale, baseRY = () => C.floe.radiusY * C.floe.scale;
  function genField() {
    const r = rng(IF.seed), D = C.world.islandDistance;
    const list = IF.fixed.map((f, i) => ({ x: f.x, y: f.y, size: f.size, start: !!f.start, big: !!f.big, fixed: true, seed: 7 + i * 101 }));
    const radOf = (c) => baseRX() * c.size;
    const ip = introPoint(0, 0);
    const clear = (x, y, rr) => !list.some((c) => Math.hypot(c.x - x, c.y - y) < radOf(c) + rr + IF.keepClear)
      && Math.hypot(ip[0] - x, ip[1] - y) > rr + IF.keepClear + 1;
    const offShore = (x, y, rr) => shoreDist(x, y) - rr >= IF.shoreClear;   // 해안선까지 거리 − 반지름
    // 고정 빙하: 해안에 너무 가까우면 바다 쪽(출발 쪽)으로 옮기고, 그러다 다른 고정 빙하와 겹치면 크기를 줄임
    { const is = S.islands[0];
      for (const c of list) {
        if (c.start || !is) continue;
        for (let it = 0; it < 80 && !offShore(c.x, c.y, radOf(c)); it++) {
          const nx = c.x - is.side * 0.25;
          const hit = list.some((o) => o !== c && Math.hypot(o.x - nx, o.y - c.y) < radOf(o) + radOf(c) + 1);
          if (hit) c.size *= 0.95; else c.x = nx;
        }
      } }
    for (const side of [-1, 1]) {
      const dens = side < 0 ? IF.density.left : IF.density.right;
      const end = D - IF.openSea;
      let x = 9 + r() * 3;
      while (x < end) {
        const p = x / D;                                      // 0 = 출발, 1 = 섬
        let n = IF.perColumn * dens * (1 - 0.6 * p);
        n = Math.floor(n) + (r() < n % 1 ? 1 : 0);
        for (let k = 0; k < n; k++) {
          const big = r() < IF.bigShare * (1 - p);
          const size = big ? lerp(IF.sizeStart[0], IF.sizeStart[1], r()) * (1 - 0.4 * p)
            : lerp(IF.sizeEnd[0], IF.sizeEnd[1], r()) * (1.4 - 0.4 * p);
          const rr = baseRX() * size;
          const cx = x + (r() - 0.5) * 4, cy = (r() - 0.5) * 2 * IF.spreadY;
          if (cx + rr > end) continue;
          if (clear(side * cx, cy, rr) && offShore(side * cx, cy, rr)) list.push({ x: side * cx, y: cy, size, seed: (r() * 1e9) | 0 });
        }
        x += lerp(IF.spacing[0], IF.spacing[1], p) * (0.8 + 0.4 * r()) / Math.sqrt(dens);
      }
    }
    list.forEach((c, i) => { c.id = i; c.vx = 0; c.vy = 0; c.floe = null; });
    return list;
  }
  // 시작 연출 자리: 펭귄 왼쪽 앞 수면 (시작 시선 기준)
  function introPoint(px, py) {
    const I = C.intro, [Fx, Fy] = startForward(), Rx = -Fy, Ry = Fx;
    return [px - Rx * I.left + Fx * I.ahead, py - Ry * I.left + Fy * I.ahead];
  }
  // 시작 시선 방향(지면, 단위 벡터)
  function startForward() { const [lx, ly] = C.camera.startLookAt, l = Math.hypot(lx, ly) || 1; return [lx / l, ly / l]; }
  const yawFromForward = (fx, fy) => Math.atan2(-fx, -fy);

  // 빙하 풀 (최대 IF.maxActive 개 재사용)
  function newFloeObj() { return { active: false, heave: { h: 0, v: 0 }, tilt: { x: 0, y: 0, vx: 0, vy: 0 }, hist: new Float32Array(64) }; }
  function activateFloe(c) {
    let f = S.floePool.find((o) => !o.active);
    if (!f) return null;
    const rx = baseRX() * c.size, ry = baseRY() * c.size, r = rng(c.seed);
    Object.assign(f, {
      active: true, cand: c, x: c.x, y: c.y, vx: c.vx, vy: c.vy,
      contour: null, shape: c.shape || (c.shape = floeOutline(rx, ry, c)),
      rx, ry, born: S.time === 0 ? -10 : S.time, grab: null, lastEmit: null, peakSpeed: 0, prevSpeed: 0, aLong: 0, dir: [1, 0],
      ph: [r() * WC().bob.phaseSpread, r() * WC().bob.phaseSpread, r() * 6.28, r() * 6.28],
    });
    const FA = C.FLOE_ART, A = FA && FA.enabled && window.FLOE_ART && FA.assign[c.id];
    f.art = null;
    if (A) {   // 빙하 원화: 옆모습 그림 한 장. 발판·충돌은 그림 폭(화면 가로축) × 깊이 타원, 높이는 그림 윗선
      const sp = window.FLOE_ART.sprites[A.sprite], hw = A.width / 2, k = A.width / sp.w, [Fx, Fy] = startForward(), Rx = -Fy, Ry = Fx, dep = hw * (A.depth ?? FA.depthRatio);
      f.art = { sp, A, hw, dep, k: k * (A.heightMul ?? 1), Rx, Ry };
      f.shape = Array.from({ length: 28 }, (_, i) => { const a = i / 28 * Math.PI * 2, cx = Math.cos(a), u = clamp((cx + 1) / 2 * sp.top.length, 0, sp.top.length - 1) | 0, w = sp.top[u] == null ? 0.85 : 1;
        return [Rx * hw * cx * w + Fx * dep * Math.sin(a), Ry * hw * cx * w + Fy * dep * Math.sin(a)]; });
      f.rx = hw; f.ry = dep;
    }
    f.R = Math.max(...f.shape.map(([x, y]) => Math.hypot(x, y)));
    if (f.art) f.relief = null; else makeRelief(f, c);
    f.cr = (rx + ry) / 2 * 0.92;                              // 충돌 원 반지름
    f.mass = Math.PI * rx * ry * P.floeDensity;
    f.heave.h = 0; f.heave.v = 0; f.tilt.x = f.tilt.y = f.tilt.vx = f.tilt.vy = 0; f.hist.fill(0);
    c.floe = f;
    return f;
  }
  // 윗면 굴곡: 꼭짓점(산마루) 하나 + 가장자리 높이로 삼각형 부채를 만들고, 이웃 삼각형을 묶어 3~6개 면으로
  // 윗면 높이장: 가장자리 판(slab) + 둔덕/쐐기/능선/골/계단형 단차. 메시·명암·그림자는 생성 때 한 번만 계산
  const FIXED_LIGHT = (() => { const [lx, ly] = C.camera.startLookAt, l = Math.hypot(lx, ly) || 1, Fx = lx / l, Fy = ly / l, Rx = -Fy, Ry = Fx; const x = -0.6 * Rx + 0.3 * Fx, y = -0.6 * Ry + 0.3 * Fy, z = 0.75, q = Math.hypot(x, y, z); return [x / q, y / q, z / q]; })();
  function makeRelief(f, c) {
    if (c.relief) { f.relief = c.relief; return; }
    const R = C.floe.relief, r = rng(c.seed + 11), big = !!c.big;
    const H = Math.min(2 * Math.max(f.rx, f.ry), 6) * lerp(R.heightFrac[0], R.heightFrac[1], r()) * (c.start ? R.startScale : 1);
    const pick = (k) => [(r() - 0.5) * 2 * f.rx * k, (r() - 0.5) * 2 * f.ry * k], feats = [];
    const wedge = !big && !c.start && r() < R.wedgeShare;
    if (wedge) { const a = r() * 6.283; feats.push({ t: 'plane', d: [Math.cos(a), Math.sin(a)], amp: H * (1 - R.slab) }); }
    else if (!big) { const a = r() * 6.283; feats.push({ t: 'mound', c: c.start ? [Math.cos(a) * f.rx * 0.35, Math.sin(a) * f.ry * 0.35] : pick(0.4), r: f.R * 0.55, amp: H * (1 - R.slab) }); }
    if (!big && !c.start && c.size >= R.mid.minSize) {      // 중형: 위아래로 완만하게 출렁이는 능선 1~2개 + 골 1개
      const M = R.mid, cnt = (rg) => rg[0] + ((r() * (rg[1] - rg[0] + 1)) | 0);
      for (let i = cnt(M.ridges); i > 0; i--) feats.push({ t: 'ridge', a: pick(0.55), b: pick(0.55), w: f.R * lerp(M.width[0], M.width[1], r()), amp: H * lerp(M.ridgeAmp[0], M.ridgeAmp[1], r()) });
      for (let i = cnt(M.valleys); i > 0; i--) feats.push({ t: 'ridge', a: pick(0.5), b: pick(0.5), w: f.R * lerp(M.width[0], M.width[1], r()) * 0.8, amp: -H * lerp(M.valleyAmp[0], M.valleyAmp[1], r()) });
    }
    else {
      const B = R.big, cnt = (rg) => rg[0] + ((r() * (rg[1] - rg[0] + 1)) | 0);
      for (let i = cnt(B.ridges); i > 0; i--) feats.push({ t: 'ridge', a: pick(0.55), b: pick(0.55), w: f.R * (0.12 + 0.08 * r()), amp: H * (0.45 + 0.4 * r()) });
      for (let i = cnt(B.valleys); i > 0; i--) feats.push({ t: 'ridge', a: pick(0.5), b: pick(0.5), w: f.R * (0.1 + 0.06 * r()), amp: -H * (0.25 + 0.15 * r()) });
      feats.push({ t: 'mound', c: pick(0.3), r: f.R * 0.35, amp: H * 0.5 });
      for (let i = cnt(B.steps); i > 0; i--) { const a = r() * 6.283; feats.push({ t: 'step', d: [Math.cos(a), Math.sin(a)], off: (r() - 0.5) * f.R * 0.6, w: 0.08, amp: lerp(B.stepHeight[0], B.stepHeight[1], r()) }); }
    }
    const base = H * R.slab;
    // 가장자리: 둘레 따라 옆면 높이 ±sideVar, 안쪽으로 불규칙한 폭의 어깨 경사 → 윗면이 뚝 잘리지 않음
    const shp0 = f.shape, nV = shp0.length, angs = [], rads = [];
    for (const [x, y] of shp0) { angs.push(Math.atan2(y / f.ry, x / f.rx)); rads.push(Math.hypot(x / f.rx, y / f.ry)); }
    const contourR = (th) => {                                // 정규화 좌표에서 그 각도의 윤곽 반지름
      for (let i = 0; i < nV; i++) {
        const j = (i + 1) % nV; let a0 = angs[i], a1 = angs[j]; if (a1 < a0) a1 += Math.PI * 2;
        let t = th; while (t < a0) t += Math.PI * 2;
        if (t <= a1) return lerp(rads[i], rads[j], (t - a0) / Math.max(1e-6, a1 - a0));
      }
      return 1;
    };
    const sv = [r() * 6.283, r() * 6.283, r() * 6.283, r() * 6.283];
    const sideK = (th) => 1 + R.sideVar * (0.6 * Math.sin(2 * th + sv[0]) + 0.4 * Math.sin(3 * th + sv[1]));
    const shW = (th) => lerp(R.shoulder[0], R.shoulder[1], 0.5 + 0.3 * Math.sin(2 * th + sv[2]) + 0.2 * Math.sin(5 * th + sv[3]));
    const fnIn = (x, y) => {
      let h = 0;
      for (const q of feats) {
        if (q.t === 'mound') { const dx = x - q.c[0], dy = y - q.c[1]; h += q.amp * Math.exp(-(dx * dx + dy * dy) / (q.r * q.r)); }
        else if (q.t === 'plane') h += q.amp * clamp(0.5 + 0.5 * (x * q.d[0] + y * q.d[1]) / f.R, 0, 1);
        else if (q.t === 'ridge') {
          const ex = q.b[0] - q.a[0], ey = q.b[1] - q.a[1], L2 = ex * ex + ey * ey || 1, u = clamp(((x - q.a[0]) * ex + (y - q.a[1]) * ey) / L2, 0, 1);
          const dx = x - q.a[0] - ex * u, dy = y - q.a[1] - ey * u; h += q.amp * Math.exp(-(dx * dx + dy * dy) / (q.w * q.w));
        } else if (q.t === 'step') h += q.amp * smooth(-q.w, q.w, x * q.d[0] + y * q.d[1] - q.off);
      }
      return base + clamp(h, 0.02 - base, H - base);        // 겹친 지형도 전체 높이 H 를 넘지 않게
    };
    const fn = (x, y) => {
      const nx = x / f.rx, ny = y / f.ry, th = Math.atan2(ny, nx), rho = Math.hypot(nx, ny) / contourR(th);
      const edge = base * sideK(th);
      return edge + (fnIn(x, y) - edge) * smooth(0, shW(th), 1 - rho);
    };
    // 메시: 윤곽을 줄여 가며 만든 고리들 (가장 안쪽은 중심점)
    const K = big ? R.bigRings : R.rings, shp = f.shape, n = shp.length, ex = R.reliefExaggerate;
    const rings = [];
    for (let k = 0; k <= K; k++) { const s = 1 - k / K; rings.push(shp.map(([x, y]) => [x * s, y * s, fn(x * s, y * s) * ex])); }
    // 칸마다 명암: 빛(왼쪽 위 고정)을 향하면 밝게, 반대면 어둡게 + 둔덕 뒤로 길게 드리운 그림자
    const L = FIXED_LIGHT, lh = Math.hypot(L[0], L[1]) || 1, lx = L[0] / lh, ly = L[1] / lh, rise = L[2] / lh / R.shadowLength;
    const cols = [];
    for (let k = 0; k < K; k++) for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, p = [rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i]];
      const cx = (p[0][0] + p[1][0] + p[2][0] + p[3][0]) / 4, cy = (p[0][1] + p[1][1] + p[2][1] + p[3][1]) / 4, e = 0.08;
      const gx = (fn(cx + e, cy) - fn(cx - e, cy)) / (2 * e) * ex, gy = (fn(cx, cy + e) - fn(cx, cy - e)) / (2 * e) * ex;
      const nl = Math.hypot(gx, gy, 1), b0 = (-gx * L[0] - gy * L[1] + L[2]) / nl;
      let b = smooth(0.3, 0.8, b0);                          // 평평한 면은 거의 흰색
      const h0 = fn(cx, cy) * ex;
      for (let st = 1; st <= 10; st++) { const t = st * f.R * 0.09; if (fn(cx + lx * t, cy + ly * t) * ex > h0 + t * rise + 0.02) { b *= 0.5; break; } }
      cols.push(b < 0.5 ? R.shadeDark.map((v, q) => Math.round(v + (R.shadeMid[q] - v) * b * 2)) : R.shadeMid.map((v, q) => Math.round(v + (R.shadeLight[q] - v) * (b - 0.5) * 2)));
    }
    c.relief = f.relief = { H, base, fn, K, rings, cols, wedge, big };
  }
  // 빙하 윗면 높이(표시 배율 포함)와 기울기 (지역 좌표)
  function reliefAt(f, lx, ly) {
    const rf = f.relief, ex = C.floe.relief.reliefExaggerate, e = 0.06;
    return { h: rf.fn(lx, ly) * ex, gx: (rf.fn(lx + e, ly) - rf.fn(lx - e, ly)) / (2 * e) * ex, gy: (rf.fn(lx, ly + e) - rf.fn(lx, ly - e)) / (2 * e) * ex };
  }
  function deactivateFloe(f) {
    const c = f.cand; c.x = f.x; c.y = f.y; c.vx = 0; c.vy = 0; c.floe = null; f.active = false; f.cand = null;
  }
  const activeFloes = () => S.floePool.filter((f) => f.active);
  function manageField() {
    const p = S.p, keep = p.floe;
    const near = S.cands.map((c) => ({ c, d: Math.hypot(c.x - S.p.x, c.y - S.p.y) - baseRX() * c.size }))
      .filter((o) => o.d < IF.activeRange).sort((a, b) => a.d - b.d).slice(0, IF.maxActive).map((o) => o.c);
    if (keep && !near.includes(keep.cand)) { near.pop(); near.unshift(keep.cand); }
    for (const f of activeFloes()) if (!near.includes(f.cand)) deactivateFloe(f);
    for (const c of near) if (!c.floe) activateFloe(c);
  }

  function reset() {
    S.time = 0; S.finished = false; S.stepN = 0; S.wentWater = false;
    if (S.story) { for (const k of Object.keys(stImgs)) storyFree(k); S.story = null; stHint(false); }   // 이야기 장면 정리 (섬 숲 그림은 forestArt 가 다시 불러옴)
    S.nfK = undefined; S.nfStar = 1; S.fdKs = undefined; S.fdT = undefined;   // 밤이 내려앉음·숲 어둠: 다시 시작하면 그 자리 값으로 바로 (서서히 밝아지는 과정 없이)
    sim = SIM.enabled && window.WaterSim ? window.WaterSim.create(SIM) : null;
    S.islands = [makeIsland(-1, 57)];                        // 왼쪽 섬만. 오른쪽은 안개에 녹는 열린 바다 (빙하 배치가 해안 거리를 보므로 먼저)
    S.cands = genField();
    buildTerrainProps();
    S.floePool = Array.from({ length: IF.maxActive }, newFloeObj);
    const [sfx, sfy] = startForward();
    cam.x = 0; cam.y = 0; cam.z = 0; cam.yaw = cam.yawT = yawFromForward(sfx, sfy);
    cam.pitch = cam.pitchT = deg(C.camera.pitchDeg);
    S.lastCamTouch = -99;
    S.p = {
      x: 0, y: C.lane && C.lane.strict ? C.lane.y : 0, z: C.floe.topHeight, vx: 0, vy: 0, vz: 0, cvx: 0, cvy: 0,
      face: C.intro.startSide === 'left' ? Math.atan2(-sfx, sfy) : C.intro.startSide === 'right' ? Math.atan2(sfx, -sfy) : Math.atan2(sfy, sfx), mode: 'floe', floe: null, lx: 0, ly: 0, air: false,   // face: 시작 옆모습 (intro.startSide)
      sliding: false, sit: true, sink: 0, wobble: 0, phase: 0, idleRing: 0, ripple: 0,
      heave: { h: 0, v: 0 }, dive: { h: 0, v: 0 }, driftAng: Math.random() * 6.28, lean: { h: 0, v: 0 }, peakSpeed: 0, prevSpeed: 0, aLong: 0, lastEmit: null,
    };
    manageField();
    S.p.floe = S.cands[0].floe;
    if (S.p.floe && S.p.floe.art && C.FLOE_ART.start != null) { const f = S.p.floe, A = f.art, u = C.FLOE_ART.start * A.hw;   // 원화 빙하: 그림에 표시한 시작 위치
      S.p.lx = A.Rx * u; S.p.ly = A.Ry * u; S.p.x = f.x + S.p.lx; S.p.y = f.y + S.p.ly; S.p.z = floeTopAt(f, S.p.lx, S.p.ly); }
    else { const f = S.p.floe, SP = C.intro.startSpot;   // 시작: 빙하 꼭대기 말고 낮고 평평한 곳에 안정적으로
      if (f && f.relief && SP) { let best = null;
        for (let a = 0; a < 24; a++) for (let r = 0; r <= SP.maxR; r += 0.12) {
          const lx = Math.cos(a / 24 * Math.PI * 2) * r * f.rx, ly = Math.sin(a / 24 * Math.PI * 2) * r * f.ry, gr = reliefAt(f, lx, ly);
          const sc = gr.h + SP.slopeW * Math.hypot(gr.gx, gr.gy) + SP.centerW * r; if (!best || sc < best.sc) best = { sc, lx, ly }; }
        if (best) { S.p.lx = best.lx; S.p.ly = best.ly; S.p.x = f.x + best.lx; S.p.y = f.y + best.ly; S.p.z = floeTopAt(f, best.lx, best.ly); } } }
    S.ripples = []; S.swimShade = []; S.softRipples = []; S.vortex = []; S.prints = []; S.printI = 0; S.icePrints = []; S.icePrintI = 0; S.slideTrail = []; S.grooves = []; S.washRipples = []; S.wash = null; S.camGroundZ = 0;
    S.wake = Array.from({ length: WC().wake.maxParticles }, () => ({ on: false }));
    S.streams = []; S.glints = []; S.swell = null;
    S.lastTapUp = 0; S.tapPulse = 0; S.jumpAt = 0; S.jumpReq = false;
    S.intro = { t: 0, started: false, x: 0, y: 0 };
    const r0 = C.FIREFLY.route[0];
    const FF = C.FIREFLY, fr = rng(4242), G = FF.guide;
    S.ff = { i: 0, x: r0[0], y: r0[1], cx: r0[0], cy: r0[1], s: 0, sTarget: 0, speed: 0, mode: 'mill', path: null, lastDist: 0, vApp: 0,
      hist: new Float32Array(128), histI: 0, trailAcc: 0, px: r0[0], py: r0[1],
      members: Array.from({ length: FF.members }, () => {
        const u = Math.pow(fr(), 1.6), size = lerp(FF.size[0], FF.size[1], u), CL = FF.cloud;
        const nl = CL.lobes[0] + ((fr() * (CL.lobes[1] - CL.lobes[0] + 1)) | 0), np = CL.pins[0] + ((fr() * (CL.pins[1] - CL.pins[0] + 1)) | 0);
        const lobes = Array.from({ length: nl }, (_, k) => ({ ox: k ? (fr() - 0.5) * 0.5 : 0, oy: k ? (fr() - 0.5) * 0.35 : 0, s: k ? 0.55 + fr() * 0.35 : 1, st: lerp(1, CL.stretch, fr()) }));
        const pins = Array.from({ length: np }, () => ({ ox: (fr() - 0.5) * 0.6, oy: (fr() - 0.5) * 0.4, s: 0.6 + fr() * 0.7 }));
        return { x: r0[0], y: r0[1], px: r0[0], py: r0[1], vx: 0, vy: 0, streak: 0, ang: 0, lobes, pins, size, alpha: lerp(FF.alpha[0], FF.alpha[1], u), ph: fr() * 6.283, w: (0.15 + fr() * 0.35) * (fr() < 0.5 ? -1 : 1),
          rad: G.millRadius * Math.sqrt(fr()), delay: lerp(G.memberDelay[0], G.memberDelay[1], fr()), bp: lerp(FF.breath.period[0], FF.breath.period[1], fr()),
          depth: lerp(FF.depth[0], FF.depth[1], fr()), wob: 0.1 + fr() * 0.2 };
      }) };
    S.spark = Array.from({ length: FF.sparkle.max }, () => ({ on: false })); S.sparkI = 0;
    S.events = [];
  }
  const log = (type) => { S.events.push({ type, t: S.time }); if (S.events.length > 60) S.events.shift(); };

  // ── 투영: 펭귄 등 뒤 낮은 원근 카메라 ─────────────────────
  // 화면 기준 방향: R = 화면 오른쪽, F = 화면 위(카메라 앞). yaw 규칙은 이전과 같아 입력 매핑을 재사용
  const rig = { f: 1, cy0: 0, cx: 0, cy: 0, cz: 0, F: [0, -1], R: [1, 0], cp: 1, sp: 0, near: 0.35, horizon: 0 };
  function updateRig() {
    const K = C.camera, c = Math.cos(cam.yaw), s = Math.sin(cam.yaw);
    rig.R = [c, -s]; rig.F = [-s, -c];
    const phi = cam.pitch, cp = Math.cos(phi), sp = Math.sin(phi);
    rig.cp = cp; rig.sp = sp; rig.near = K.near;
    rig.f = K.focal * H;
    rig.cy0 = K.horizonY * H + rig.f * Math.tan(deg(K.pitchDeg));       // 주점은 기본 pitch 기준으로 고정
    // 펭귄 발이 penguinScreenY, 키가 penguinScreenH 가 되도록 카메라 거리·높이 계산
    const sH = Math.max(K.penguinScreenH / (K.viewHeight || 1), K.penguinMinScreenH || 0, Math.min(0.24, (K.penguinMinPx || 0) / Math.max(1, H)));   // 시야를 넓혀도 펭귄은 최소 크기 유지
    const D = rig.f * penH() * cp / (sH * H);
    // 위에서 내려다볼수록 펭귄이 화면 중앙 쪽으로
    const lift = smooth(deg(K.pitchDeg), deg(K.pitchMaxDeg), phi);
    const V = (rig.cy0 - lerp(K.penguinScreenY, K.penguinScreenYTop, lift) * H) * D / rig.f;
    // pitch ≤ 0 이어도 tan·나눗셈은 그대로 성립. 다만 카메라가 수면 아래로 내려가지 않게 최소 높이를 둠
    const back = D * cp + V * sp, up = Math.max(K.minCamHeight || 0, D * sp - V * cp);
    rig.cx = cam.x - rig.F[0] * back; rig.cy = cam.y - rig.F[1] * back; rig.cz = cam.z + up;
    { const B = S.bur, AT = BUR && BUR.autoTrip; if (B && AT && B.phase === 'trip' && B.t < AT.fallTime + 0.15) { const k = 1 - B.t / (AT.fallTime + 0.15), t = S.time; rig.cx += Math.sin(t * 53) * AT.shake * k; rig.cz += Math.sin(t * 41 + 1) * AT.shake * k; } }   // 넘어질 때 아주 약한 흔들림
    rig.horizon = rig.cy0 - rig.f * Math.tan(phi);
  }
  // 카메라 좌표: [오른쪽, 깊이, 위]
  function camSpace(x, y, z) {
    const dx = x - rig.cx, dy = y - rig.cy, h = z - rig.cz;
    const xr = dx * rig.R[0] + dy * rig.R[1], zf = dx * rig.F[0] + dy * rig.F[1];
    return [xr, zf * rig.cp - h * rig.sp, zf * rig.sp + h * rig.cp];
  }
  const toScreen = (c) => { const d = Math.max(c[1], 1e-3); return [W / 2 + rig.f * c[0] / d, rig.cy0 - rig.f * c[2] / d, c[1]]; };
  function project(x, y, z = 0) { return toScreen(camSpace(x, y, z)); }
  const pxPerUnit = (depth) => rig.f / Math.max(depth, rig.near);
  function screenDirToWorld(sx, sy) {
    const c = Math.cos(cam.yaw), s = Math.sin(cam.yaw);
    return [c * sx + s * sy, -s * sx + c * sy];
  }
  // 화면에서 끈 거리 → 그 자리(펭귄 발) 기준 월드 거리
  function screenDeltaToWorld(dsx, dsy, at) {
    const [x, y] = at, p0 = project(x, y), pr = project(x + rig.R[0], y + rig.R[1]), pf = project(x + rig.F[0], y + rig.F[1]);
    const kr = Math.max(1, Math.abs(pr[0] - p0[0])), kf = Math.max(1, Math.abs(pf[1] - p0[1]));
    const a = dsx / kr, b = -dsy / kf;
    return [rig.R[0] * a + rig.F[0] * b, rig.R[1] * a + rig.F[1] * b];
  }
  // 안개: 깊이에 따라 미색으로 섞이는 비율
  const fogAt = (d, fg = C.FOG.dist) => fg.max * smooth(fg.start, fg.end, d);
  const BG = PAL.sea, FOGC = PAL.fog;
  const mixTo = (rgb, t, to) => `rgb(${rgb.map((v, i) => Math.round(v + (to[i] - v) * t)).join(',')})`;
  const mixSea = (rgb, t) => `rgb(${rgb.map((v, i) => Math.round(v + (BG[i] - v) * t)).join(',')})`;
  const mixFog = (rgb, t) => mixTo(rgb, t, FOGC);        // 거리 안개: 청흑색으로 수렴
  // 앞쪽 잘림면(near)으로 다각형 자르기 → 화면 좌표
  function projPoly(pts3) {
    const cs = pts3.map(([x, y, z]) => camSpace(x, y, z)), out = [], n = rig.near;
    for (let i = 0; i < cs.length; i++) {
      const a = cs[i], b = cs[(i + 1) % cs.length], ina = a[1] >= n, inb = b[1] >= n;
      if (ina) out.push(a);
      if (ina !== inb) { const t = (n - a[1]) / (b[1] - a[1]); out.push([a[0] + (b[0] - a[0]) * t, n, a[2] + (b[2] - a[2]) * t]); }
    }
    return out.map(toScreen);
  }
  function fillPoly(pts) {
    if (pts.length < 3) return;
    ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fill();
  }

  // ── 지형 판정 (빙하 = 그림과 같은 다각형, 충돌 = 원·타원) ──────
  // 윗면 높이: 화면에 그린 메시(고리 × 꼭짓점 사각형)를 그대로 보간. 높이 함수(fn)를 직접 쓰면
  // 메시보다 가는 능선·어깨에서 펭귄이 그려진 면보다 최대 0.5 떠 보였음 (공중 부양 버그)
  function meshTopAt(f, lx, ly) {
    const rf = f.relief, shp = f.shape, n = shp.length, K = rf.K, R = rf.rings;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, A = shp[i], B = shp[j];
      const cAB = A[0] * B[1] - A[1] * B[0], cAp = A[0] * ly - A[1] * lx, cpB = lx * B[1] - ly * B[0];
      if (cAB > 0 ? (cAp < -1e-9 || cpB < -1e-9) : (cAp > 1e-9 || cpB > 1e-9)) continue;   // 이 쐐기(중심·A·B) 밖
      const ex = B[0] - A[0], ey = B[1] - A[1], den = ex * ly - ey * lx;
      const t = Math.abs(den) < 1e-9 ? 0 : clamp(-cAp / den, 0, 1);
      const qx = A[0] + ex * t, qy = A[1] + ey * t, s = clamp(Math.hypot(lx, ly) / (Math.hypot(qx, qy) || 1), 0, 1);
      const u = (1 - s) * K, k0 = Math.min(K - 1, Math.floor(u)), fr = u - k0;
      return lerp(lerp(R[k0][i][2], R[k0][j][2], t), lerp(R[k0 + 1][i][2], R[k0 + 1][j][2], t), fr);
    }
    return R[0][0][2];
  }
  function artTopAt(f, lx, ly) {   // 원화 빙하 윗선 높이 (화면 가로 위치 → 그림 열)
    const A = f.art, T = A.sp.top, n = T.length, u = clamp(((lx * A.Rx + ly * A.Ry) / A.hw + 1) / 2 * n - 0.5, 0, n - 1), i = Math.floor(u), t = u - i;
    const a = T[i] ?? 0, b = T[Math.min(n - 1, i + 1)] ?? a;
    return Math.max(0.03, (a + (b - a) * t) * A.k - C.FLOE_ART.standInset);
  }
  const floeTopAt = (f, lx, ly) => (f.art ? artTopAt(f, lx, ly) : C.floe.topHeight + (f.relief ? meshTopAt(f, lx, ly) : 0)) + f.tilt.x * lx + f.tilt.y * ly;
  const onFloe = (f, x, y, scale = 1) => f && f.active && inPoly(f.shape, (x - f.x) / scale, (y - f.y) / scale);
  const floeAt = (x, y, scale = 1) => S.floePool.find((f) => f.active && onFloe(f, x, y, scale)) || null;
  const islandAt = (x, y) => S.islands.find((is) => inPoly(is.shape, x, y));
  // ── 섬 지형 ─────────────────────────────────────────────
  const IT = C.ISLAND_TERRAIN;
  const TSTEP = 0.1, terrainTab = (() => {                   // 단면을 0.1 간격 표로 (캣멀롬 보간)
    if (!IT) return null;
    const P = IT.profile, n = Math.ceil(P[P.length - 1][0] / TSTEP) + 1, T = new Float32Array(n);
    const cr = (p0, p1, p2, p3, t) => 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);
    let k = 0;
    for (let i = 0; i < n; i++) {
      const d = i * TSTEP; while (k < P.length - 2 && P[k + 1][0] < d) k++;
      const a = P[Math.max(0, k - 1)], b = P[k], c2 = P[k + 1], e = P[Math.min(P.length - 1, k + 2)], t = clamp((d - b[0]) / (c2[0] - b[0]), 0, 1);
      T[i] = Math.max(0, cr(a[1], b[1], c2[1], e[1], t));
    }
    return T;
  })();
  function profileAt(d) {                                    // 해안선에서 안쪽 거리 d 의 지형 높이 (해변 기준 0)
    if (!(d > 0)) return 0;
    const u = d / TSTEP, i = Math.floor(u); if (i >= terrainTab.length - 1) return terrainTab[terrainTab.length - 1];
    return lerp(terrainTab[i], terrainTab[i + 1], u - i);
  }
  const inlandDist = (x, y) => { const sd = shoreDist(x, y); return sd === Infinity ? -1 : -sd; };
  // 구역 값을 경계에서 부드럽게 섞어 읽음 (key: speed / color / trees)
  function zoneAt(d) {
    const Z = IT.zones; let i = 0; while (i < Z.length - 1 && d > Z[i].to) i++;
    const z = Z[i], nb = i < Z.length - 1 ? Z[i + 1] : null, k = nb ? smooth(z.to - IT.zoneBlend, z.to + IT.zoneBlend, d) : 0;
    return { z, nb, k };
  }
  const zoneNum = (d, key) => { const { z, nb, k } = zoneAt(d); const v = (q) => (Array.isArray(q[key]) ? lerp(q[key][0], q[key][1], clamp((d - (IT.zones[IT.zones.indexOf(q) - 1] || { to: 0 }).to) / (q.to - (IT.zones[IT.zones.indexOf(q) - 1] || { to: 0 }).to), 0, 1)) : q[key]); return nb ? lerp(v(z), v(nb), k) : v(z); };
  // 지면 색: 경계마다 양쪽으로 zoneColorBlend 만큼 이어지게 섞음 (경계 바로 너머에서 색이 툭 바뀌던 문제 수정)
  const zoneColor = (d) => { const Z = IT.zones, B = IT.zoneColorBlend ?? IT.zoneBlend; let c = Z[0].color;
    for (let j = 0; j < Z.length - 1; j++) { const k = smooth(Z[j].to - B, Z[j].to + B, d); if (k <= 0) break; c = c.map((v, i) => v + (Z[j + 1].color[i] - v) * k); }
    return c; };
  // 모난 바위 메시: 바닥 고리(들쭉날쭉한 꼭짓점) → 중간 고리 → 꼭대기(한쪽으로 치우침). 고리는 꼭대기 쪽으로 줄어든 같은 모양
  function makeRockMesh(cx, cy, R, Ry, H, seed) {
    const SH = IT.rocks.shape, r = rng(seed), n = Math.round(lerp(SH.verts[0], SH.verts[1], r()));
    const ax = cx + (r() - 0.5) * 2 * SH.apexOffset * R, ay = cy + (r() - 0.5) * 2 * SH.apexOffset * Ry;
    const base = [], mid = [];
    for (let i = 0; i < n; i++) {
      const a = (i + (r() - 0.5) * 0.5) / n * Math.PI * 2, k = 1 + (r() - 0.5) * 2 * SH.radiusVar;
      base.push([cx + Math.cos(a) * R * k, cy + Math.sin(a) * Ry * k]);
    }
    const rings = [base.map(([x, y]) => [x, y, 0]), base.map(([x, y]) => [ax + (x - ax) * (1 - SH.midAt), ay + (y - ay) * (1 - SH.midAt), H * lerp(SH.midHeight[0], SH.midHeight[1], r())]), base.map(() => [ax, ay, H])];
    return { ax, ay, rings, n };
  }
  // 메시 위 높이 (그린 면 그대로): 꼭대기를 중심으로 쐐기 찾아 고리 사이를 보간
  function rockMeshHeight(m, x, y) {
    const B = m.rings[0], n = m.n, lx = x - m.ax, ly = y - m.ay;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, A = [B[i][0] - m.ax, B[i][1] - m.ay], Bb = [B[j][0] - m.ax, B[j][1] - m.ay];
      const cAB = A[0] * Bb[1] - A[1] * Bb[0], cAp = A[0] * ly - A[1] * lx, cpB = lx * Bb[1] - ly * Bb[0];
      if (cAB > 0 ? (cAp < -1e-9 || cpB < -1e-9) : (cAp > 1e-9 || cpB > 1e-9)) continue;
      const ex = Bb[0] - A[0], ey = Bb[1] - A[1], den = ex * ly - ey * lx, t = Math.abs(den) < 1e-9 ? 0 : clamp(-cAp / den, 0, 1);
      const qx = A[0] + ex * t, qy = A[1] + ey * t, s = Math.hypot(lx, ly) / (Math.hypot(qx, qy) || 1);
      if (s >= 1) return 0;
      const u = (1 - s) * 2, k0 = Math.min(1, Math.floor(u)), fr = u - k0, R = m.rings;
      return lerp(lerp(R[k0][i][2], R[k0][j][2], t), lerp(R[k0 + 1][i][2], R[k0 + 1][j][2], t), fr);
    }
    return 0;
  }
  function rockHeightAt(x, y) {
    let h = 0;
    for (const r of S.rocks || []) { if (Math.abs(x - r.x) > r.R * 1.4 || Math.abs(y - r.y) > r.Ry * 1.4) continue; h = Math.max(h, rockMeshHeight(r.mesh, x, y)); }
    return h;
  }
  // 지형 높이 (섬 위 어디든): 해변 높이 + 단면 + 바위. 펭귄·발자국·그림자·나무·물막이 모두 이 값을 씀
  function terrainBaseAt(x, y = C.lane ? C.lane.y : 0) {   // 울퉁불퉁한 동선 없이 (그림 판·굴 기준)
    if (!IT) return C.world.shoreHeight;
    const d = inlandDist(x, y);
    return C.world.shoreHeight + profileAt(d) + rockHeightAt(x, y);
  }
  // 숲 동선 울퉁불퉁: 이동 선 둘레에서만 오르내림 (빙하 오르내리듯). 구덩이 앞에선 잦아들어 미끄러져 들어감
  function pathBump(x, y) {
    const PB = IT && IT.pathBumps; if (!PB) return 0;
    const d = inlandDist(x, y), hd = C.BURROW ? C.BURROW.d + ((C.FOREST_ART && C.FOREST_ART.enabled && C.FOREST_ART.shift) || 0) : 999;
    const env = smooth(PB.from, PB.from + 2, d) * (1 - smooth(hd - PB.endBefore - 1.5, hd - PB.endBefore, d)) * (1 - smooth(PB.width * 0.5, PB.width, Math.abs(y - (C.lane ? C.lane.y : 0))));
    if (env <= 0) return 0;
    const w = 0.6 * Math.sin(6.283 * d / PB.wave[0] + 1.3) + 0.4 * Math.sin(6.283 * d / PB.wave[1] + 0.4);
    return PB.amp * (0.5 + 0.5 * w) * env;
  }
  function terrainHeightAt(x, y = C.lane ? C.lane.y : 0) { return terrainBaseAt(x, y) + pathBump(x, y); }
  function terrainGrad(x, y) { const e = 0.15; return { gx: (terrainHeightAt(x + e, y) - terrainHeightAt(x - e, y)) / (2 * e), gy: (terrainHeightAt(x, y + e) - terrainHeightAt(x, y - e)) / (2 * e) }; }
  // 바위·나무 배치 (리셋 때 한 번)
  function buildTerrainProps() {
    S.rocks = []; S.trees = []; S.snow = []; S.drops = []; S.sheets = [];
    const is = S.islands[0]; if (!IT || !is) return;
    const RK = IT.rocks;
    RK.list.forEach((r, ri) => {
      const RA = RK.art && RK.art.enabled && window.ROCK_ART ? RK.art : null, sp = RA ? window.ROCK_ART.sprites[r.art ?? RA.sprites[ri] ?? 0] : null;
      const wm = r.w ?? (RA ? (RA.widthMul[ri] ?? 1) : 1), R = RK.width / 2 * wm, Ry = RK.width / 2 * RK.depthScale * wm;
      const hh = sp ? (sp.h - sp.body[2]) / (sp.body[1] - sp.body[0]) * R * 2 * RA.heightFit : r.h;   // 원화: 그림 몸통 비율로 높이
      const x = is.shoreAt(r.y) + is.side * r.d, rr0 = rng(r.seed || 1);
      const rock = { x, y: r.y, d: r.d, h: hh, R, Ry, sp, seed: r.seed || 1, deco: !!r.deco, mesh: makeRockMesh(x, r.y, R, Ry, hh, r.seed || 1), pebbles: [] };
      const PB = RK.pebbles, np = Math.round(lerp(PB.count[0], PB.count[1], rr0()));
      for (let k = 0; k < np; k++) { const a = rr0() * Math.PI * 2, dd = lerp(PB.spread[0], PB.spread[1], rr0()) * R, s = lerp(PB.size[0], PB.size[1], rr0());
        rock.pebbles.push(makeRockMesh(x + Math.cos(a) * dd, r.y + Math.sin(a) * dd * 0.7, s, s * 0.8, lerp(PB.height[0], PB.height[1], rr0()), (r.seed || 1) * 31 + k)); }
      S.rocks.push(rock);
    });
    // 나무: 해변 바로 뒤 야자수 줄 · 덤불 · 정글. 군락 노이즈로 뭉쳐 자람
    const T = IT.trees, rr = rng(T.seed), laneY = C.lane ? C.lane.y : 0, CL = T.cluster;
    const clump = (x, y) => 1 + CL.gain * smooth(CL.low, CL.high, 0.5 + 0.5 * noise2(x * CL.scale + 5.3, y * CL.scale - 2.1));
    const put = T.enabled === false ? () => {} : (type, d, y, extra) => { const x = is.shoreAt(y) + is.side * d; S.trees.push(Object.assign({ type, x, y, d }, extra)); };   // trees.enabled false: 3D 나무·덤불 안 만듦 (그림 숲만)
    for (let d = T.palm.d[0]; d < IT.ground.maxDist; d += 0.5) {
      for (let y = laneY - T.laneGap; y > laneY - T.back; y -= 0.5) {
        const xx = is.shoreAt(y) + is.side * d, cl = clump(xx, y), jy = y + (rr() - 0.5) * 0.4, jd = d + (rr() - 0.5) * 0.45;
        if (d < T.palm.d[1] && rr() < T.palm.density * 0.25 * cl * Math.exp(-Math.pow((d - T.palm.peak) / 3.5, 2)))
          put('palm', jd, jy, { h: lerp(T.palm.height[0], T.palm.height[1], rr()), lean: (rr() - 0.5) * 2 * T.palm.lean, fl: lerp(T.palm.frondLen[0], T.palm.frondLen[1], rr()), ph: rr() * 6.28 });
        if (d > T.bush.d[0] && d < T.bush.d[1] && rr() < T.bush.density * 0.25 * cl)
          put('bush', jd, jy, { w: lerp(T.bush.size[0], T.bush.size[1], rr()), h: lerp(T.bush.height[0], T.bush.height[1], rr()), ph: rr() * 6.28 });
        if (d > IT.zones[0].to + 2 && rr() < zoneNum(d, 'trees') * 0.25 * cl)
          put('jungle', jd, jy, { h: lerp(T.jungle.height[0], T.jungle.height[1], rr()), w: lerp(T.jungle.width[0], T.jungle.width[1], rr()), lean: (rr() - 0.5) * 0.2, ph: rr() * 6.28 });
      }
      if (d > T.front.d[0] && d < T.front.d[1] && rr() < T.front.density * 2) {          // 이동 선 앞쪽 실루엣 (드물게)
        const y = laneY + lerp(T.front.y[0], T.front.y[1], rr());
        put('jungle', d, y, { h: lerp(T.jungle.height[0], T.jungle.height[1], rr()) * 1.1, w: lerp(T.jungle.width[0], T.jungle.width[1], rr()), lean: (rr() - 0.5) * 0.2, ph: rr() * 6.28, front: true });
      }
    }
    buildLandFireflies();
    setupBurrow();
  }
  function surfaceAt(x, y) {
    if (islandAt(x, y)) return { mode: 'island', z: terrainHeightAt(x, y) };
    const f = floeAt(x, y, 0.95);
    if (f) return { mode: 'floe', floe: f, z: floeTopAt(f, x - f.x, y - f.y) };
    return { mode: 'water', z: 0 };
  }
  // 수심: 해안선에서 바다 쪽 거리로 0 → 1 (smoothstep^power). 섬 위는 0, 섬에서 먼 바다는 1
  function shoreDist(x, y) {
    const is = S.islands[0];
    if (!is || Math.abs(y - is.cy) >= is.ry) return Infinity;
    return (x - is.shoreAt(y)) * -is.side;
  }
  function depthAt(x, y) {
    const d = shoreDist(x, y);
    if (d === Infinity) return 1;
    if (d <= 0) return 0;
    return Math.pow(smooth(0, C.DEPTH.slope, d), C.DEPTH.power);
  }
  // 걷기(0~0.25) · 허우적(0.25~0.55) · 헤엄(0.55~). 히스테리시스로 경계에서 떨리지 않게
  function depthClass(p, dep) {
    const D = C.DEPTH, h = D.hysteresis, cur = p.wclass || 'swim';
    const up1 = D.walkMax + (cur === 'walk' ? h : -h), up2 = D.wadeMax + (cur === 'swim' ? -h : h);
    return dep < up1 ? 'walk' : dep < up2 ? 'wade' : 'swim';
  }
  const surfKey = (m) => (m === 'floe' ? 'ice' : m === 'island' ? 'shore' : 'water');

  // ── 물결 ────────────────────────────────────────────────
  function ripple(x, y, maxR, life, alpha) {
    const R = WC().ripple;
    if (sim) { sim.drop(x, y, Math.max(0.2, maxR * SIM.drop.radius), SIM.drop.amp * (alpha == null ? 1 : alpha / R.alpha)); return; }   // 물 엔진: 충격만 주면 파문은 계산으로
    S.ripples.push({ x, y, t: 0, maxR, life: life || R.life, alpha: alpha == null ? R.alpha : alpha, ph: Math.random() * 6.28, ph2: Math.random() * 6.28 });
  }
  // V자 항적 입자 (풀 재사용, 가득 차면 가장 오래된 것 교체)
  function wakeLimit() { return Math.max(8, Math.round(WC().wake.maxParticles * S.quality)); }
  function emitWake(hull, x, y, ang, speed, maxSp, halfW) {
    const Wk = WC().wake, s = clamp(speed / maxSp, 0, 1);
    const spacing = lerp(Wk.spacing[0], Wk.spacing[1], s);
    if (hull.lastEmit && Math.hypot(x - hull.lastEmit[0], y - hull.lastEmit[1]) < spacing) return;
    if (hull.lastEmit) hull.vtxDist = (hull.vtxDist || 0) + Math.hypot(x - hull.lastEmit[0], y - hull.lastEmit[1]);
    hull.lastEmit = [x, y];
    if (sim) {                                                  // 물 엔진: 항적은 계산으로 생김. 푸른 점만 남김
      for (let k = 0; k < C.FIREFLY.sparkle.wakeCount; k++) { const sd = k % 2 ? 1 : -1, o = halfW * (1 + Math.random() * 0.6); spawnSpark(x - Math.sin(ang) * o * sd, y + Math.cos(ang) * o * sd, 0.05 + Math.random() * 0.1, C.FIREFLY.sparkle.waveLife); }
      return;
    }
    // 지나간 자리 양옆에 작게 말려 도는 와류
    const V = WC().curve.vortex;
    if (hull.vtxDist > V.every && s > 0.25) {
      hull.vtxDist = 0;
      const px = -Math.sin(ang), py = Math.cos(ang), side = (S.vtxFlip = -(S.vtxFlip || 1));
      if (S.vortex.length >= V.max) S.vortex.shift();
      S.vortex.push({ x: x + px * halfW * 1.3 * side, y: y + py * halfW * 1.3 * side, t: 0, dir: side, ph: ang + Math.PI, r: V.radius * (0.7 + 0.6 * s) * (0.6 + halfW), a: V.alpha * (0.5 + 0.5 * s) });
    }
    const lim = wakeLimit();
    let slot = null, oldest = null;
    for (let i = 0; i < lim; i++) {
      const w = S.wake[i] || (S.wake[i] = { on: false });
      if (!w.on) { slot = w; break; }
      if (!oldest || w.t > oldest.t) oldest = w;
    }
    slot = slot || oldest;
    for (let k = 0; k < C.FIREFLY.sparkle.wakeCount; k++) {      // 물결을 일으킨 자리에서 푸른 점이 반짝
      const sd = k % 2 ? 1 : -1, o = halfW * (1 + Math.random() * 0.6);
      spawnSpark(x - Math.sin(ang) * o * sd, y + Math.cos(ang) * o * sd, 0.05 + Math.random() * 0.1, C.FIREFLY.sparkle.waveLife);
    }
    Object.assign(slot, { on: true, x, y, ang, speed, t: 0, r0: halfW, s,
      alpha: Wk.alphaMax * (0.25 + 0.75 * s), span: deg(lerp(Wk.arcDeg[0], Wk.arcDeg[1], s)) });
  }

  // ── 입력 ────────────────────────────────────────────────
  const pointers = new Map();
  const keys = new Set();

  function pickRole(x, y) {
    const rg = layout.ring, a = layout.action;
    if (C.ui.ring.hidden) return Math.hypot(x - a.x, y - a.y) <= C.ui.action.hitRadius ? 'action' : 'ring';   // pengbok: 발바닥 말고는 전부 이동
    if (Math.hypot(x - rg.x, y - rg.y) <= C.ui.ring.hitRadius) return 'ring';
    if (Math.hypot(x - a.x, y - a.y) <= C.ui.action.hitRadius) return 'action';
    const p = S.p;
    if (p.mode === 'floe' && p.floe && !p.air) {
      const [sx, sy, d] = project(p.x, p.y, p.z), u = penH() * pxPerUnit(d) * rig.cp;
      if (Math.hypot(x - sx, y - (sy + penOffset() - u * 0.45)) <= Math.max(C.input.penguinHitPx * C.penguin.scale, u * 0.6)) return 'drag';
    }
    return 'camera';
  }

  let triedFullscreen = false;
  function pointerDown(id, x, y, isTouch) {
    if (C.fullscreenOnFirstTouch && !triedFullscreen && isTouch) {
      triedFullscreen = true;
      const el = document.documentElement;
      if (el.requestFullscreen) el.requestFullscreen().then(() => screen.orientation && screen.orientation.lock && screen.orientation.lock('landscape')).catch(() => {});
    }
    const role = id === 'kb' ? 'action' : pickRole(x, y);
    const ptr = { role, x, y, ox: x, oy: y, t0: performance.now(), long: false };
    if (role === 'ring' && !C.ui.ring.hidden && Math.hypot(x - layout.ring.x, y - layout.ring.y) <= C.ui.ring.radius * 1.15) { ptr.ox = layout.ring.x; ptr.oy = layout.ring.y; }
    if (role === 'drag') { ptr.floe = S.p.floe; const f = ptr.floe; f.grab = f.grab || [f.x, f.y]; f.grabN = (f.grabN || 0) + 1; }
    pointers.set(id, ptr);
    if (role === 'action') { S.tapPulse = 1; actionPress(ptr); if (S.bur) burPress(); }
  }
  function release(id, cancelled) {
    const ptr = pointers.get(id);
    if (!ptr) return;
    pointers.delete(id);
    if (ptr.role === 'camera') S.lastCamTouch = S.time;
    if (ptr.role === 'drag' && ptr.floe) { const f = ptr.floe; f.grabN = Math.max(0, (f.grabN || 1) - 1); if (!f.grabN) f.grab = null; }
    if (ptr.role === 'action' && !ptr.long && !cancelled) shortTap(ptr);
  }
  canvas.addEventListener('pointerdown', (e) => {
    { const T = S.story; if (T && T.scene === 'island' && T.peach && T.peach.st === 'wait') { const r = C.STORY.island.peach.tapR || 80, x = stX(T, T.peach.x), y = stY(T, T.peach.y); if (Math.hypot(e.clientX - x, e.clientY - y) < r) { T.peachTap = true; e.preventDefault(); return; } } }   // 복숭아 터치
    if (SND.state === 'running' || e.pointerType === 'mouse') e.preventDefault();   /* 소리가 켜지기 전엔 막지 않음: 아이패드는 막힌 터치를 '사용자 동작'으로 안 쳐서 소리가 안 열릴 수 있음 */
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    pointerDown(e.pointerId, e.clientX, e.clientY, e.pointerType === 'touch');
  });
  canvas.addEventListener('pointermove', (e) => {
    const ptr = pointers.get(e.pointerId);
    if (!ptr) return;
    const dx = e.clientX - ptr.x, dy = e.clientY - ptr.y;
    ptr.x = e.clientX; ptr.y = e.clientY;
    if (ptr.role === 'ring' && C.ui.ring.hidden) {          // pengbok: 기준점이 손가락을 따라옴 → 아무리 길게 끌어도 계속 이동
      const R = C.ui.ring, ddx = ptr.x - ptr.ox, ddy = ptr.y - ptr.oy, l = Math.hypot(ddx, ddy);
      if (l > R.maxPush) { ptr.ox = ptr.x - ddx / l * R.maxPush; ptr.oy = ptr.y - ddy / l * R.maxPush; }
    } else if (ptr.role === 'camera') {
      S.lastCamTouch = S.time;
      if (C.camera.lockRotation) return;                       // pengbok: 각도 고정
      cam.yawT = clamp(cam.yawT + dx * C.camera.rotateSensX, -deg(C.camera.yawLockDeg), deg(C.camera.yawLockDeg));   // pengbok: 좌우 ±yawLockDeg 안에서만
      cam.pitchT = clamp(cam.pitchT + dy * C.camera.rotateSensY, deg(C.camera.pitchMinDeg), deg(C.camera.pitchMaxDeg));
    } else if (ptr.role === 'drag' && ptr.floe && ptr.floe.grab) {
      const [wx, wy] = screenDeltaToWorld(dx, dy, [S.p.x, S.p.y]);
      ptr.floe.grab[0] += wx; ptr.floe.grab[1] += wy;          // 손가락 목표점만 옮김 → 스프링 힘으로 끌림
    }
  });
  canvas.addEventListener('pointerup', (e) => release(e.pointerId, false));
  ['pointercancel', 'lostpointercapture'].forEach((t) => canvas.addEventListener(t, (e) => release(e.pointerId, true)));
  function releaseAll() { [...pointers.keys()].forEach((id) => release(id, true)); keys.clear(); }
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });
  window.addEventListener('pagehide', releaseAll);
  ['contextmenu', 'gesturestart', 'dblclick'].forEach((t) => document.addEventListener(t, (e) => e.preventDefault()));
  // ── 처음으로 버튼: 리셋은 이 버튼을 직접 눌렀을 때만 (holdToReset 초 > 0 이면 꾹 눌러 링이 다 차야). 검게 페이드아웃 → 리셋 → 페이드인 ──
  (() => {
    const btn = document.getElementById('reset'), fade = document.getElementById('fade'), RB = Object.assign({ holdToReset: 0, fadeOut: 0.4, fadeIn: 0.6, idleAfter: 3 }, C.ui.resetBtn || {});
    const font = C.ui.resetFont || 'Gowun Batang';
    btn.style.fontFamily = `'${font}', 'Nanum Myeongjo', serif`;   // 기존 글꼴 그대로 (고운바탕)
    const ready = () => btn.classList.add('ready');
    try { (document.fonts && document.fonts.load ? document.fonts.load(`13.5px '${font}'`, '처음으로') : Promise.resolve()).then(ready, ready); } catch (_) { ready(); }
    setTimeout(ready, 1500);   // 폰트가 늦거나 못 받아도 보이게
    // 3초 무입력 → 옅게 (값이 바뀔 때만 DOM 갱신)
    let lastIn = performance.now(), idle = false;
    const touch = () => { lastIn = performance.now(); if (idle) { idle = false; btn.classList.remove('idle'); } };
    window.addEventListener('pointerdown', touch, true); window.addEventListener('keydown', touch, true);
    setInterval(() => { const on = performance.now() - lastIn > RB.idleAfter * 1000; if (on !== idle) { idle = on; btn.classList.toggle('idle', on); } }, 250);
    // 꾹 누르기 링 (holdToReset > 0 일 때만)
    let ring = null;
    if (RB.holdToReset > 0) { btn.style.position = 'fixed'; btn.insertAdjacentHTML('beforeend', '<svg><rect x="1" y="1" rx="22" ry="22" width="100%" height="100%" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/></svg>'); ring = btn.querySelector('rect'); }
    let busy = false, holdT = null, holdStart = 0, raf = 0;
    const doReset = () => {
      if (busy) return; busy = true; releaseAll();
      fade.style.transition = `opacity ${RB.fadeOut}s ease`; fade.style.opacity = '1';
      setTimeout(() => {
        reset(); if (C.INTRO_HINT && C.INTRO_HINT.showOnReset) showHint();
        fade.style.transition = `opacity ${RB.fadeIn}s ease`; fade.style.opacity = '0';
        setTimeout(() => { busy = false; }, RB.fadeIn * 1000);
      }, RB.fadeOut * 1000);
    };
    const stopHold = () => { if (holdT) { clearTimeout(holdT); holdT = null; } cancelAnimationFrame(raf); if (ring) { ring.style.transition = 'stroke-dashoffset 0.2s'; ring.setAttribute('stroke-dashoffset', '100'); } btn.classList.remove('press'); };
    btn.addEventListener('pointerdown', (e) => {
      if (SND.state === 'running' || e.pointerType === 'mouse') e.preventDefault(); e.stopPropagation(); btn.classList.add('press');
      try { btn.setPointerCapture(e.pointerId); } catch (_) {}
      if (RB.holdToReset > 0) {
        holdStart = performance.now(); if (ring) ring.style.transition = 'none';
        const tick = () => { const k = Math.min(1, (performance.now() - holdStart) / (RB.holdToReset * 1000)); if (ring) ring.setAttribute('stroke-dashoffset', String(100 - 100 * k)); if (k < 1) raf = requestAnimationFrame(tick); };
        raf = requestAnimationFrame(tick); holdT = setTimeout(() => { holdT = null; stopHold(); doReset(); }, RB.holdToReset * 1000);
      } else doReset();
    });
    ['pointerup', 'pointercancel', 'lostpointercapture', 'pointerleave'].forEach((t) => btn.addEventListener(t, (e) => { e.stopPropagation(); stopHold(); }));
  })();
  // 시작 안내 문구: 페이드인 → 첫 터치(키 입력)까지 유지 → 페이드아웃
  const hintEl = document.getElementById('hint'); let hintTimer = 0, hintShown = false;
  function showHint() {
    const H = C.INTRO_HINT; if (!hintEl || !H || !H.enabled) return;
    hintEl.textContent = H.text; hintEl.style.fontSize = ''; hintEl.style.transition = 'none'; hintEl.classList.remove('on'); void hintEl.offsetWidth;
    hintEl.style.transition = `opacity ${H.fadeIn}s ease`; hintShown = true;
    clearTimeout(hintTimer); hintTimer = setTimeout(() => { if (hintShown) hintEl.classList.add('on'); }, H.delay * 1000);
  }
  function hideHint() {
    if (!hintShown || !hintEl) return; hintShown = false; clearTimeout(hintTimer);
    hintEl.style.transition = `opacity ${C.INTRO_HINT.fadeOut}s ease`; hintEl.classList.remove('on');
  }
  canvas.addEventListener('pointerdown', hideHint);
  window.addEventListener('keydown', hideHint);
  showHint();

  const KEYMAP = { arrowleft: 'l', a: 'l', arrowright: 'r', d: 'r', arrowup: 'u', w: 'u', arrowdown: 'dn', s: 'dn' };
  window.addEventListener('keydown', (e) => {
    if (e.key === ' ') { if (!e.repeat) pointerDown('kb', 0, 0, false); e.preventDefault(); return; }
    const k = KEYMAP[e.key.toLowerCase()];
    if (k) { keys.add(k); e.preventDefault(); }
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === ' ') { release('kb', false); return; }
    const k = KEYMAP[e.key.toLowerCase()]; if (k) keys.delete(k);
  });

  // pengbok: 좌우만 — 위아래 입력은 버림 (화면 기준 → yaw 0 이라 월드 ±x)
  function readMove() { const m = readMove2D(); return C.lane ? [m[0], 0] : m; }
  function readMove2D() {
    const R = C.ui.ring;
    for (const ptr of pointers.values()) {
      if (ptr.role !== 'ring') continue;
      const dx = ptr.x - ptr.ox, dy = ptr.y - ptr.oy, len = Math.hypot(dx, dy);
      if (len > R.releasePush || len < R.deadZone) return [0, 0];
      const m = clamp((len - R.deadZone) / (R.maxPush - R.deadZone), 0, 1);
      return [(dx / len) * m, (dy / len) * m];
    }
    if (keys.size) {
      const kx = (keys.has('r') ? 1 : 0) - (keys.has('l') ? 1 : 0), ky = (keys.has('dn') ? 1 : 0) - (keys.has('u') ? 1 : 0);
      const l = Math.hypot(kx, ky);
      if (l) return [kx / l, ky / l];
    }
    return [0, 0];
  }

  // 발자국: 짧은 탭 = 버튼 반응만 / 짧은 탭 두 번 = 두 번째를 뗄 때 점프 / 길게 = 누르는 동안 슬라이딩
  // 한 번 탭(뗄 때) = 점프. 첫 탭을 뗀 뒤 doubleTapMs 안에 다시 누르면 = 슈퍼점프 (체공 중이면 이어 붙임)
  function shortTap(ptr) {
    log('tap');
    if (ptr.superTap) return;                                // 슈퍼점프로 쓰인 두 번째 탭은 다시 세지 않음
    S.lastTapUp = performance.now();
    if (C.input.jumpDelayMs > 0) S.jumpAt = S.lastTapUp + C.input.jumpDelayMs;   // 옵션: 잠깐 기다렸다 점프
    else S.jumpReq = 'jump';
  }
  function actionPress(ptr) {
    if (S.lastTapUp && ptr.t0 - S.lastTapUp <= C.input.doubleTapMs) {
      S.lastTapUp = 0; S.jumpAt = 0; ptr.superTap = true; S.jumpReq = 'super';
    }
  }
  const slideHeld = () => { for (const p of pointers.values()) if (p.role === 'action' && p.long) return true; return false; };

  // ── 시작 연출: 파문 하나 → 그 자리에서 반딧불이 군집이 서서히 밝아짐 (조작은 바로 가능) ──
  function updateIntro(dt) {
    const I = C.intro, it = S.intro;
    it.t += dt;
    if (it.started || it.t < I.delay) return;
    it.started = true;
    let [x, y] = introPoint(S.p.x, S.p.y);
    const [Fx, Fy] = screenDirToWorld(0, -1);
    for (let i = 0; i < 12 && floeAt(x, y); i++) { x += Fx * 0.6; y += Fy * 0.6; }   // 빙하 위가 아닌 수면에서
    it.x = x; it.y = y;
    ripple(x, y, I.rippleRadius, WC().ripple.life, WC().ripple.alpha * 1.2);
    buildGuidePath(x, y);
    log('intro');
  }
  // 군집 밝기 배율: 연출 전 0, 파문 뒤 fadeIn 동안 서서히 1
  const introVis = () => (S.intro.started ? smooth(0, C.intro.fadeIn, S.intro.t - C.intro.delay) : 0);

  // ── 물리 한 단계 (60Hz 고정) ──────────────────────────────
  function bobTarget(ph, scale) {
    const B = WC().bob, t = S.time;
    const v = Math.sin(t * 2 * Math.PI / B.periods[0] + ph[0]) * B.ampsPx[0] + Math.sin(t * 2 * Math.PI / B.periods[1] + ph[1]) * B.ampsPx[1];
    return clamp(v * scale, -B.maxPx, B.maxPx);
  }
  // 가속·감속을 추적해 관성 기울기 목표와 멈춤 출렁임을 만든다
  function trackInertia(h, speed, maxSp, dt) {
    const a = (speed - h.prevSpeed) / dt;
    h.prevSpeed = speed;
    h.aLong += (a - h.aLong) * ease(10, dt);
    const I = WC().inertiaTilt, k = clamp(Math.abs(h.aLong) / I.accelRef, 0, 1);
    h.inertia = h.aLong > 0 ? -deg(I.accelDeg) * k : deg(I.stopDeg) * k;   // + = 앞으로 숙임
    if (speed > 0.6) h.peakSpeed = Math.max(h.peakSpeed, speed);
    if (speed < 0.2 && h.peakSpeed > 0.6) {                                 // 멈춤: 한 번 눌러 주고 스프링으로 가라앉힘
      const px = Math.min(WC().settle.maxPx, WC().settle.maxPx * clamp(h.peakSpeed / maxSp, 0, 1) * 0.6);
      h.heave.v -= impulseFor(px);
      h.peakSpeed = 0;
    }
  }

  const ellR = (f, nx, ny) => 0.95 * f.rx * f.ry / Math.hypot(f.ry * nx, f.rx * ny);
  function stepFloes(dt) {
    const B = WC().bob, start = S.cands[0], startMass = Math.PI * baseRX() * baseRY() * P.floeDensity;
    const fl = activeFloes();
    for (const f of fl) {
      // 끌기: 손가락 목표점으로 스프링 힘 → 무거울수록 천천히 가속
      if (f.grab) {
        const k = P.dragStiffness, c = 2 * Math.sqrt(k * f.mass);
        f.vx += ((k * (f.grab[0] - f.x) - c * f.vx) / f.mass) * dt;
        f.vy += ((k * (f.grab[1] - f.y) - c * f.vy) / f.mass) * dt;
      } else {
        const drag = P.floeWaterDrag * Math.pow(startMass / f.mass, 0.3);
        const k = Math.exp(-drag * dt); f.vx *= k; f.vy *= k;
      }
      const sp = Math.hypot(f.vx, f.vy);
      if (sp > C.floe.maxSpeed) { f.vx *= C.floe.maxSpeed / sp; f.vy *= C.floe.maxSpeed / sp; }
      f.x += f.vx * dt; f.y += f.vy * dt;
    }
    // 빙하끼리 원 판정으로 살짝 밀어내기
    for (let i = 0; i < fl.length; i++) for (let j = i + 1; j < fl.length; j++) {
      const a = fl[i], b = fl[j], dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1e-3;
      if (d > a.R + b.R) continue;
      const nx = dx / d, ny = dy / d;
      const o = ellR(a, nx, ny) + ellR(b, nx, ny) - d;         // 타원 판정: 마주 보는 방향의 반지름
      if (o <= 0) continue;
      const ma = a.grab ? a.mass * 4 : a.mass, mb = b.grab ? b.mass * 4 : b.mass, tot = ma + mb;
      const push = o * P.collisionPush;
      a.x -= nx * push * mb / tot; a.y -= ny * push * mb / tot; b.x += nx * push * ma / tot; b.y += ny * push * ma / tot;
      const rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
      if (rv < 0) { const j2 = -rv * 0.6; a.vx -= nx * j2 * mb / tot; a.vy -= ny * j2 * mb / tot; b.vx += nx * j2 * ma / tot; b.vy += ny * j2 * ma / tot; }
    }
    const BD = C.bounds;
    for (const f of fl) {
      f.vx += (Math.max(0, BD.x[0] - f.x) - Math.max(0, f.x - BD.x[1])) * BD.push * dt;
      f.vy += (Math.max(0, BD.y[0] - f.y) - Math.max(0, f.y - BD.y[1])) * BD.push * dt;
      // 섬: 타원 판정
      for (const is of S.islands) {
        const a = is.rx + f.R * 0.8, b = is.ry + f.R * 0.8, dx = f.x - is.cx, dy = f.y - is.cy;
        const q = (dx * dx) / (a * a) + (dy * dy) / (b * b);
        if (q < 1) {
          const s = 1 / Math.sqrt(q); f.x = is.cx + dx * s; f.y = is.cy + dy * s;
          let nx = dx / (a * a), ny = dy / (b * b); const nl = Math.hypot(nx, ny); nx /= nl; ny /= nl;
          const vn = f.vx * nx + f.vy * ny; if (vn < 0) { f.vx -= vn * nx; f.vy -= vn * ny; }
        }
      }
      // 부력 출렁임: 수면 높이(사인파 목표)로 돌아가는 스프링. 작을수록 가볍게 더 흔들림
      const light = clamp(Math.pow(startMass / f.mass, 0.25), 1, B.lightBoost);
      spring(f.heave, bobTarget(f.ph, light) + (sim ? SIM.feedback.floePx * sim.around(f.x, f.y, f.rx * 1.12, f.ry * 1.12) : 0), dt);
      f.hist[S.stepN % 64] = f.heave.h;
      // 기울기 = 파도 + 펭귄 무게중심 + 관성
      const sp = Math.hypot(f.vx, f.vy);
      if (sp > 0.05) f.dir = [f.vx / sp, f.vy / sp];
      trackInertia(f, sp, 4, dt);
      const wt = deg(B.tiltDeg) * 0.7;
      let tx = Math.sin(S.time * 2 * Math.PI / B.periods[0] + f.ph[2]) * wt, ty = Math.sin(S.time * 2 * Math.PI / B.periods[1] + f.ph[3]) * wt;
      const p = S.p;
      if (p.floe === f && p.mode === 'floe' && !p.air) {
        let wx = p.lx / f.rx, wy = p.ly / f.ry; const wl = Math.hypot(wx, wy); if (wl > 1) { wx /= wl; wy /= wl; }
        tx -= deg(P.weightTiltDeg) * wx; ty -= deg(P.weightTiltDeg) * wy;   // 펭귄 쪽이 내려감
      }
      tx += f.inertia * f.dir[0]; ty += f.inertia * f.dir[1];
      const tz = { h: f.tilt.x, v: f.tilt.vx }; spring(tz, tx, dt); f.tilt.x = tz.h; f.tilt.vx = tz.v;
      const tw = { h: f.tilt.y, v: f.tilt.vy }; spring(tw, ty, dt); f.tilt.y = tw.h; f.tilt.vy = tw.v;
      // 항적
      if (sp > 0.25) emitWake(f, f.x - f.dir[0] * f.R * 0.6, f.y - f.dir[1] * f.R * 0.6, Math.atan2(f.dir[1], f.dir[0]), sp, 4, f.cr * 0.6);
      else f.lastEmit = null;
    }
  }

  function stepPenguin(dt) {
    const p = S.p, pm = P.penguin;
    const [mx, my] = readMove();
    const [wx, wy] = screenDirToWorld(mx, my);
    const mag = Math.hypot(mx, my);
    const surf = surfKey(p.mode), WP = P.water;
    if (mag > 0.01 || slideHeld()) p.inputAt = S.time;   // 그림용: 마지막 입력 시각 (앉기 판정)
    const DP = C.DEPTH;
    p.waterDepth = p.mode === 'water' ? depthAt(p.x, p.y) : 0;
    p.wclass = p.mode === 'water' ? depthClass(p, p.waterDepth) : null;
    p.depth = p.wclass === 'swim' ? 'deep' : p.wclass ? 'shallow' : null;
    const shallow = p.depth === 'shallow', deep = p.depth === 'deep';
    // 이번 단계의 최고 속도·미는 힘: 걷기 → 허우적(깊어질수록 느려짐) → 헤엄
    const wadeK = p.wclass === 'wade' ? clamp((p.waterDepth - DP.walkMax) / (DP.wadeMax - DP.walkMax), 0, 1) : 0;
    let maxSp = shallow ? lerp(DP.walkSpeed, DP.wadeMinSpeed, wadeK) : deep ? WP.deepMaxSpeed : pm.maxSpeed[surf];
    // 오르막은 최고 속도가 최대 25% 줄어듦
    p.slopeG = null;
    if (IT && p.mode === 'island' && !p.air) {               // 섬: 구역별 속도 배율 + 오르막 감속 (경사에 맞춰 몸도 기욺)
      const d = inlandDist(p.x, p.y), gr = terrainGrad(p.x, p.y), v0 = Math.hypot(p.vx, p.vy);
      const zs = zoneNum(d, 'speed'); maxSp *= zs; p.zoneForce = Math.max(1, zs);   // 구역 속도 (빨라지는 구역은 미는 힘도 같은 배율로)
      p.slopeG = gr;
      if (v0 > 0.05) maxSp *= 1 - IT.slope.uphillSlow * clamp((gr.gx * p.vx + gr.gy * p.vy) / v0 / Math.tan(deg(IT.walkableMaxSlope)), 0, 1);
    }
    if (p.mode === 'floe' && p.floe && p.floe.relief && !p.air) {
      const RL = C.floe.relief, gr = reliefAt(p.floe, p.lx, p.ly), v0 = Math.hypot(p.vx, p.vy);
      p.slopeG = gr;
      if (v0 > 0.05) maxSp *= 1 - RL.uphillSlow * clamp((gr.gx * p.vx + gr.gy * p.vy) / v0 / RL.uphillRef, 0, 1);
    }
    let force = (shallow ? WP.shallowForce : pm.moveForce[surf]) * (p.mode === 'island' && !p.air && IT ? p.zoneForce || 1 : 1);
    // 땅 ↔ 얕은 물 ↔ 헤엄: 최고 속도와 미는 힘을 서서히 이어 붙여 입수·상륙 때 멈칫하지 않게
    if (!p.air && !p.sliding) {
      const kb = ease(DP.speedBlend, dt);
      p.maxSpS = p.maxSpS == null ? maxSp : p.maxSpS + (maxSp - p.maxSpS) * kb;
      p.forceS = p.forceS == null ? force : p.forceS + (force - p.forceS) * kb;
      maxSp = p.maxSpS; force = p.forceS;
    } else { p.maxSpS = maxSp; p.forceS = force; }

    if (S.jumpAt && performance.now() >= S.jumpAt) { S.jumpAt = 0; S.jumpReq = 'jump'; }
    if (S.jumpReq && !p.air) p.slideJump = p.sliding || S.time - (p.slideEndAt ?? -9) < (C.BURROW ? C.BURROW.jumpIn.slideGrace : 0.6);   // 슬라이딩 점프인지 (슬라이딩 중이거나 막 끝낸 뒤 점프)
    if (S.jumpReq) {                                        // 점프: 중력 + 초기 속도의 포물선
      const kind = S.jumpReq; S.jumpReq = false;
      const SJ = P.superJump, h0 = P.jumpVelocity * P.jumpVelocity / (2 * P.gravity);
      // 물에서 점프: 깊은 물은 낮게(25%)·슈퍼점프 불가·쿨다운, 얕은 물은 60%. 안 나가면 작은 허우적 파문만
      const inW = p.mode === 'water' && !p.air;
      let jumpMul = 1, blocked = false;
      if (inW && deep) { jumpMul = WP.deepJumpMul; if (kind === 'super' || S.time < (p.waterJumpCD || 0)) blocked = true; }
      else if (inW && shallow) jumpMul = WP.shallowJumpMul;
      const BL = WP.bellyLaunch, bellyOn = BL && BL.enabled && inW && (WP.waterJump === 'belly' || WP.waterJump === 'auto');
      let bellyT = null;
      if (bellyOn) {   // 배치기 상륙: 앞쪽에 올라설 곳이 있는지 (입력 방향, 없으면 바라보는 방향)
        // 링을 밀고 있으면 그 방향 ±BL.fanDeg 안에서, 아니면 사방에서 가장 가까운 가장자리를 찾음
        const strict = C.lane && C.lane.strict, d0 = strict ? ((mag > 0.1 ? wx : Math.cos(p.face)) < 0 ? Math.PI : 0) : mag > 0.1 ? Math.atan2(wy, wx) : p.face, fan = mag > 0.1 ? (strict ? 0 : deg(BL.fanDeg)) : Math.PI;   /* 좌우로만: 올라설 곳도 왼쪽·오른쪽에서만 찾음 */
        for (let k = 0; k <= 24; k++) { if (strict && k !== 0 && !(k === 23 && mag <= 0.1)) continue;
          const dir = d0 + (k ? (k % 2 ? 1 : -1) * Math.ceil(k / 2) / 12 * fan : 0), dx = Math.cos(dir), dy = Math.sin(dir);
          for (let d = 0.2; d <= BL.reach; d += 0.1) { const su = surfaceAt(p.x + dx * d, p.y + dy * d);
            if (su.mode !== 'water') { if (!bellyT || d < bellyT.edge) { const td = d + BL.inward, s2 = surfaceAt(p.x + dx * td, p.y + dy * td); bellyT = { dir, edge: d, d: s2.mode !== 'water' ? td : d + 0.15, z: s2.mode !== 'water' ? s2.z : su.z }; } break; } }
        }
        if (!bellyT || S.time < (p.waterJumpCD || 0)) blocked = true;
      }
      if (inW && (WP.waterJump === 'flap' || (WP.waterJump === 'auto' && !bellyT))) {   // 올라설 곳이 없으면 날개만 파닥
        blocked = true; bellyT = null; if (S.time > (p.flapAt || -9) + 0.25) { p.flapAt = S.time; SND.flap(); waterMist(p.x, p.y, C.WATER_MIST.flap); log('waterFlap'); }   // 날개 파닥: 물가루가 둘레로 퍼짐 (물기둥 없이)
      }
      if (kind === 'super' && p.air && p.superUsed && P.superJump.oncePerAir) { blocked = true; log('superChainBlocked'); }   // 공중에서 슈퍼점프 연속 금지 (둥둥 뜨는 느낌 방지)
      else if (bellyT && !blocked && !p.air) {
        // 통! 배를 내밀고 튀어올라 빙하·섬 위로 배치기 착지 (포물선을 착지점에 맞춤)
        startAir(p, mag, wx, wy); p.superUsed = true; p.belly = true; p.bellyT = null;
        const g0 = P.gravity, peak = Math.max(0.15, bellyT.z - p.z + BL.clearance), vz = Math.sqrt(2 * g0 * peak);
        const T = vz / g0 + Math.sqrt(2 * Math.max(0.02, peak - (bellyT.z - p.z)) / g0), hs = Math.max(BL.minSpeed, bellyT.d / T);
        p.g = g0; p.vz = vz; p.vx = Math.cos(bellyT.dir) * hs; p.vy = Math.sin(bellyT.dir) * hs; p.face = bellyT.dir;
        p.jumpHS = hs; p.airCap = hs; p.waterJumpCD = S.time + WP.deepJumpCooldown;
        splashDrops(p.x, p.y, BL.splash);
        log('bellyLaunch');
      }
      else if (blocked) { if (!p.air) ripple(p.x, p.y, 0.55, 0.9, WC().ripple.alpha * 0.5); log('jumpBlocked'); }
      else if (kind === 'super') {
        // 슈퍼점프: 높이 ×heightMul, 거리 ×distanceMul, 체공 ≈ airtime. 공중이면 지금 높이에서 이어 붙임
        const Hs = h0 * SJ.heightMul, gS = 8 * Hs / (SJ.airtime * SJ.airtime);
        const base = p.air ? (p.jumpBase || 0) : p.z, dz = Math.max(0, p.z - base);
        if (!p.air) startAir(p, mag, wx, wy);
        p.superUsed = true;
        p.g = gS; p.vz = Math.sqrt(2 * gS * Math.max(0.05, Hs - dz));
        // 거리 ×distanceMul: 일반 점프의 수평 속도 × 배율 × (일반 체공 / 슈퍼 체공)
        if (!p.jumpHS && mag > 0.1) p.jumpHS = Math.max(Math.hypot(p.vx, p.vy), P.jumpForwardSpeed * mag);
        const tEl = p.air ? (p.airT || 0) : 0, tRem = Math.max(0.3, SJ.airtime - tEl);
        const hs = Math.max(0, (p.jumpHS || 0) * (SJ.distanceMul * jumpAir() - tEl) / tRem);
        const dir = mag > 0.1 ? Math.atan2(wy, wx) : Math.atan2(p.vy, p.vx);
        if (hs > 0.05) { p.vx = Math.cos(dir) * hs; p.vy = Math.sin(dir) * hs; }
        p.airCap = hs;
        log('superJump');
      } else if (!p.air) {
        startAir(p, mag, wx, wy); p.superUsed = false;
        const soil = p.mode === 'island', SJm = soil ? P.shoreJump : { velocityMul: 1, forwardMul: 1 };   // 흙: 짧고 무겁게
        p.g = P.gravity; p.vz = P.jumpVelocity * SJm.velocityMul * Math.sqrt(jumpMul);   // 높이 배율 = 속도 배율²
        if (inW && deep) p.waterJumpCD = S.time + WP.deepJumpCooldown;
        if (mag > 0.1) { const s = Math.max(Math.hypot(p.vx, p.vy), P.jumpForwardSpeed * SJm.forwardMul * Math.sqrt(jumpMul) * mag); p.vx = wx / mag * s; p.vy = wy / mag * s; }
        p.jumpHS = Math.hypot(p.vx, p.vy); p.airCap = p.jumpHS;
        log('jump');
      }
    }
    const held = slideHeld();
    if (held && !p.sliding && !p.air) {
      p.sliding = true; p.sit = false;
      const dir = mag > 0.01 ? Math.atan2(wy, wx) : p.face, s = Math.max(Math.hypot(p.vx, p.vy), P.slideInitialSpeed * (p.mode === 'island' ? P.shoreSlideMul : 1));
      p.vx = Math.cos(dir) * s; p.vy = Math.sin(dir) * s;
      log('slideStart'); p.slideStroke = (S.strokeN = (S.strokeN || 0) + 1); p.slideAt = S.time;
    }
    const PP = WP.porpoise;
    if (!held && p.sliding) {
      // 바다 슬라이딩을 꾹 누르다 떼면: 잠깐 쑥 잠겼다가 45° 로 푸슝 (땅·빙하·얕은 물에선 안 됨)
      if (PP && PP.enabled && p.mode === 'water' && deep && S.time - (p.slideAt ?? S.time) >= PP.minHold) {
        p.porpoiseAt = S.time; p.porpoiseDir = Math.hypot(p.vx, p.vy) > 0.05 ? Math.atan2(p.vy, p.vx) : p.face; p.dive.v -= PP.dipKick; log('porpoiseDip');
      }
      p.sliding = false; p.slideEndAt = S.time; log('slideEnd');
    }
    if (p.porpoiseAt != null && !p.air && S.time - p.porpoiseAt >= PP.dip) {
      p.porpoiseAt = null;
      if (p.mode === 'water') {
        startAir(p); p.superUsed = false; p.porpoise = true;
        const a = deg(PP.angleDeg), v = PP.speed, d = p.porpoiseDir;
        p.g = PP.gravity; p.vz = v * Math.sin(a);   // 푸슝: 가벼운 중력으로 길게 날아감 p.vx = Math.cos(d) * v * Math.cos(a); p.vy = Math.sin(d) * v * Math.cos(a);
        p.jumpHS = v * Math.cos(a); p.airCap = p.jumpHS; p.face = d;
        if (C.WATER_MIST) waterMist(p.x, p.y, C.WATER_MIST.flap); log('porpoise');
      }
    }
    if (!p.air) p.porpoise = false;
    if (p.sliding && p.mode === 'island') {} else { p.tobT = 0; }
    p.tobKick = Math.max(0, (p.tobKick || 0) - dt / 0.25);
    if (p.belly && !p.air) {   // 배치기 착지: 잠깐 배로 미끄러진 뒤 일어섬
      const BL = WP.bellyLaunch;
      if (p.bellyT == null) { p.bellyT = BL.landSlide; const s = Math.hypot(p.vx, p.vy), d = s > 0.01 ? Math.atan2(p.vy, p.vx) : p.face, ns = Math.max(s, BL.landSlideSpeed); p.vx = Math.cos(d) * ns; p.vy = Math.sin(d) * ns; log('bellyLand'); }
      p.bellyT -= dt; if (p.bellyT <= 0 || p.mode === 'water') { p.belly = false; p.bellyT = null; }
    }

    const sp0 = Math.hypot(p.vx, p.vy);
    if (p.air) {
      p.vx += wx * pm.airForce / pm.mass * dt; p.vy += wy * pm.airForce / pm.mass * dt;
      // 공중 조작은 방향만 살짝 바꿈: 도약 때의 수평 속도를 넘지 않음
      const sa = Math.hypot(p.vx, p.vy), cap = Math.max(p.airCap || 0, 0.6);
      if (sa > cap) { p.vx *= cap / sa; p.vy *= cap / sa; }
    } else if (p.sliding) {
      // 슬라이딩: 지면 마찰로 감속. 링을 밀면 그 방향으로 힘 + 방향이 부드럽게 따라감
      let dir = sp0 > 0.01 ? Math.atan2(p.vy, p.vx) : p.face, s = sp0;
      if (mag > 0.01) { dir += angDiff(dir, Math.atan2(wy, wx)) * ease(P.slideTurnRate, dt); s += P.slideForce * mag / pm.mass * dt; }
      const TB = P.toboggan && P.toboggan.enabled && (p.mode === 'island' || (p.mode === 'water' && shallow)) ? P.toboggan : null;   // 해안 얕은 물에서도 배로 미끄러지며 발로 참
      if (TB) {   // 육지 터보건: 배로 미끄러지며 주기적으로 발로 차서 밀고 나감
        const inl = IT ? inlandDist(p.x, p.y) : 0, onSand = !IT || inl < IT.zones[0].to;
        p.tobT = (p.tobT || 0) + dt;
        if (p.tobT >= TB.kick.period && (!TB.kick.needInput || mag > 0.1)) { p.tobT = 0; p.tobKick = 1; s += TB.kick.impulse; const kx = p.x - Math.cos(dir) * 0.25, ky = p.y - Math.sin(dir) * 0.25;
          if (p.mode === 'water' || wetAt(p.x, p.y) > 0.15) { tobSplash(kx, ky, dir); if (C.WATER_MIST.belly) waterMist(p.x, p.y, C.WATER_MIST.belly); } else tobPuff(kx, ky, p.z); }   // 물가: 물개처럼 배치기 + 둘레로 물 튐   // 젖은 곳: 발 챱챱 물방울
        s *= Math.exp(-(onSand ? TB.friction.sand : TB.friction.forest) * dt);
        s = Math.min(s, TB.maxSpeed);
        const GR = TB.groove; p.grT = (p.grT || 0) + dt;   // 배가 지나간 홈
        if (GR && p.grT >= GR.every && s > 0.15) { p.grT = 0; S.grooves = S.grooves || []; const g0 = S.grooves[S.grooves.length - 1];
          S.grooves.push({ x: p.x, y: p.y, t: 0, k: Math.min(1, s / 1.5), cont: !!(g0 && g0.t < GR.every * 2.5 && Math.hypot(g0.x - p.x, g0.y - p.y) < 0.6) });
          if (S.grooves.length > GR.max) S.grooves.shift(); }
      } else {
      if (p.mode === 'water' && P.toboggan && P.toboggan.waterSplash) {   // 물속 슬라이딩: 발로 파닥일 때마다 뒤로 물방울
        p.wsT = (p.wsT || 0) + dt; if (p.wsT >= P.toboggan.waterSplash && s > 0.6) { p.wsT = 0; tobSplash(p.x - Math.cos(dir) * 0.45, p.y - Math.sin(dir) * 0.45, dir); }
      }
      s *= Math.exp(-P.slideFriction[surf] * dt);
      s = Math.min(s, deep ? WP.slideMaxSpeed : shallow ? WP.shallowMaxSpeed * 1.6 : P.slideMaxSpeed);   // 깊은 물 슬라이딩 헤엄이 가장 빠름
      }
      p.vx = Math.cos(dir) * s; p.vy = Math.sin(dir) * s;
      p.face = dir;
    } else {
      // 이동: 입력은 힘. 가속도 = 힘/질량, 지면 마찰로 감쇠, 최고 속도 부드럽게 제한
      p.vx += wx * force / pm.mass * dt; p.vy += wy * force / pm.mass * dt;
      const idleFloat = p.mode === 'water' && mag < 0.01 && Math.hypot(p.vx, p.vy) < 0.5;   // 떠다니기는 물 저항에 묻히지 않게
      const k = idleFloat ? 1 : Math.exp(-P.friction[surf] * dt); p.vx *= k; p.vy *= k;
      // 최고 속도: 입력으로는 넘지 않음. 슬라이딩 등으로 이미 빠르면 부드럽게 줄어듦
      const s = Math.hypot(p.vx, p.vy), mxs = maxSp * (p.inWash ? C.SHORE_WASH.slowMul : 1);
      if (s > mxs) { const ns = sp0 > mxs ? Math.max(mxs, Math.min(s, sp0) * Math.exp(-3 * dt)) : mxs; p.vx *= ns / s; p.vy *= ns / s; }
      if (mag > 0.01) { p.sit = false; p.face += angDiff(p.face, Math.atan2(wy, wx)) * ease(P.turnRate, dt); }
      else if (p.sit && C.intro.watchFirefly !== false && S.intro.started && S.intro.t < C.intro.delay + 4) {          // 앉아서 빛을 바라봄
        p.face += angDiff(p.face, Math.atan2(S.ff.y - p.y, S.ff.x - p.x)) * ease(3, dt);
      }
      // 물에서 가만히 있으면 느리게 떠다님 (방향은 천천히 바뀜). 입력을 주면 자연히 사라짐
      if (p.mode === 'water' && mag < 0.01) {
        const DR = P.drift;
        p.driftAng += noise1(S.time * 0.15 + 7.3) * DR.turnRate * dt;
        const k = ease(DR.blend, dt);
        p.vx += (Math.cos(p.driftAng) * DR.speed - p.vx) * k; p.vy += (Math.sin(p.driftAng) * DR.speed - p.vy) * k;
      }
      if (IT && p.mode === 'island' && p.slopeG) {             // 섬 내리막: 살짝 미끄러짐
        const gr = p.slopeG, sl = Math.hypot(gr.gx, gr.gy);
        if (sl > IT.slope.slideSlope) { const a = (sl - IT.slope.slideSlope) * IT.slope.slideAccel * dt; p.vx -= gr.gx / sl * a; p.vy -= gr.gy / sl * a; }
      }
      // 빙하 경사: 내리막은 살짝 미끄러져 내려옴
      if (p.mode === 'floe' && p.floe && p.floe.relief) {
        const RL = C.floe.relief, gr = reliefAt(p.floe, p.lx, p.ly), sl = Math.hypot(gr.gx, gr.gy);
        if (sl > RL.slideSlope) { const a = (sl - RL.slideSlope) * RL.slideAccel * dt; p.vx -= gr.gx / sl * a; p.vy -= gr.gy / sl * a; }
      }
      if (Math.abs(p.vx) + Math.abs(p.vy) < 1e-5) { p.vx = 0; p.vy = 0; }
    }

    const f = p.floe;
    if (p.mode === 'floe' && !p.air && f) {
      p.lx += p.vx * dt; p.ly += p.vy * dt;
      p.x = f.x + p.lx; p.y = f.y + p.ly;
    } else {
      p.x += (p.vx + (p.air ? p.cvx : 0)) * dt; p.y += (p.vy + (p.air ? p.cvy : 0)) * dt;
    }

    // pengbok: 이동 선(lane) 근처로 부드럽게 되밀기 (공중 제외, 빙하 위에서도)
    if (C.lane && C.lane.strict) {   /* 좌우로만: 앞뒤(화면 안쪽·바깥쪽) 속도를 없애고 이동 선으로 곧장 붙임 (공중·물·빙하·땅 모두) */
      const LN = C.lane; p.vy = 0; p.cvy = 0; p.y += (LN.y - p.y) * ease(LN.strict, dt); if (Math.abs(p.y - LN.y) < 1e-4) p.y = LN.y; if (p.mode === 'floe' && p.floe && !p.air) p.ly = p.y - p.floe.y;   /* 빙하 위: 빙하 기준 자리도 함께 */
    } else if (C.lane && !p.air) {
      const LN = C.lane, off = p.y - LN.y, ex = Math.abs(off) - LN.halfWidth;
      if (ex > 0) p.vy -= Math.sign(off) * ex * LN.push * dt;
    }
    // 바다 이동 한계: 밖으로 나가면 부드럽게 되밀기
    const B = C.bounds;
    if (!(p.mode === 'floe' && !p.air)) {
      if (p.x < B.x[0]) p.vx += (B.x[0] - p.x) * B.push * dt; if (p.x > B.x[1]) p.vx -= (p.x - B.x[1]) * B.push * dt;
      if (p.y < B.y[0]) p.vy += (B.y[0] - p.y) * B.push * dt; if (p.y > B.y[1]) p.vy -= (p.y - B.y[1]) * B.push * dt;
    }

    // 발판 전환
    if (p.air) {
      p.vz -= (p.g || P.gravity) * dt; p.z += p.vz * dt; p.airT = (p.airT || 0) + dt;
      const s = surfaceAt(p.x, p.y);
      if (p.vz < 0 && p.z <= s.z) { const vz = p.vz; p.air = false; p.superUsed = false; p.z = s.z; p.vz = 0; setMode(s.mode, s.floe, vz); }
    } else if (p.mode === 'floe') {
      if (!onFloe(f, p.x, p.y)) {
        const other = floeAt(p.x, p.y);
        if (islandAt(p.x, p.y)) setMode('island');
        else if (other) setMode('floe', other, 0);
        else setMode('water', null, -1.5);
      }
    } else if (p.mode === 'water') {
      if (islandAt(p.x, p.y)) setMode('island');
      else {
        // 몸 둘레(wallRadius)로 빙하에 닿는지: 몸이 빙하에 겹쳐 들어가 보이지 않게
        const WR = P.water.wallRadius || 0, hit = (x, y) => floeAt(x, y, P.water.climbAt ?? 0.88);
        // 몸 윤곽 점들: 그림은 화면 가로로 길쭉 (머리·꼬리 = 카메라 오른쪽 축 ±reach, 앞뒤 = 깊이 축 ±WR)
        const RX = (P.water.wallReach || WR) * penH() / 0.975, body = [[0, 0]];
        for (let i = -3; i <= 3; i++) for (let j = -2; j <= 2; j++) body.push([i / 3 * RX, j / 2 * WR]);   // 몸 사각 범위 전체 (앞뒤로 비켜도 겹치지 않게)
        const wp = (q) => [p.x + rig.R[0] * q[0] + rig.F[0] * q[1], p.y + rig.R[1] * q[0] + rig.F[1] * q[1]];
        const touching = () => { for (const q of body) { const [x, y] = wp(q); const h = hit(x, y); if (h) return h; } return null; };
        let o = touching();
        if (o) {
          let nx = p.x - o.x, ny = p.y - o.y; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
          const ex = p.x - nx * Math.min(RX, Math.hypot(p.x - o.x, p.y - o.y) * 0.3), ey = p.y - ny * Math.min(RX, Math.hypot(p.x - o.x, p.y - o.y) * 0.3), top = floeTopAt(o, ex - o.x, ey - o.y);   // 몸이 닿은 쪽 가장자리 높이
          if (P.water.autoClimbMax != null && top > P.water.autoClimbMax) {   // 수면보다 높은 가장자리: 머리가 닿고 막힘 (점프하면 배치기로 올라감)
            for (let i = 0; i < 80 && touching(); i++) { p.x += nx * 0.02; p.y += ny * 0.02; }   // 부리가 가장자리에 딱 닿을 때까지만
            const vn = p.vx * nx + p.vy * ny; if (vn < 0) { p.vx -= vn * nx; p.vy -= vn * ny; }
            if (S.time - (p.bumpAt ?? -9) > 0.6) {   // 콩: 부딪히면 눈을 깜빡이며 살짝 뒤로 밀려남
              const BP = P.water.bump; p.bumpAt = S.time; p.blinkAt = S.time; p.vx += nx * BP.push; p.vy += ny * BP.push; ripple(p.x - nx * 0.4, p.y - ny * 0.4, 0.5, 0.8, WC().ripple.alpha * 0.5); log('floeBump'); }
            p.wallFloe = o; p.wallAt = S.time;
          } else if (hit(p.x, p.y)) setMode('floe', o, 0);   // 수면과 높이가 맞는 가장자리만 그대로 퐁 올라섬
        } }
    } else if (p.mode === 'island') {
      if (!islandAt(p.x, p.y)) { const o = floeAt(p.x, p.y); setMode(o ? 'floe' : 'water', o, -1); }
    }
    if (!p.air && p.mode === 'water') {
      // 부력 스프링: 잠겼다가 동동동 떠오름. 위로 지나갈 때마다 작은 파문
      const WE = P.waterEntry, prevH = p.dive.h;
      springW(p.dive, 0, dt, 2 * Math.PI / WE.period, WE.dampingRatio);
      if (prevH < 0 && p.dive.h >= 0 && p.dive.v > 0.15) { ripple(p.x, p.y, 0.9, 1.1, WC().ripple.alpha * 0.6); log('bob'); }
      p.z = p.dive.h;
      if (sim && deep) p.z += SIM.feedback.penguin * sim.around(p.x, p.y, 0.55, 0.55);   // 주변 물결을 타고 오르내림
    } else if (!p.air) {
      p.dive.h = p.dive.v = 0;
      const tz = p.mode === 'island' ? terrainHeightAt(p.x, p.y) : p.mode === 'floe' && p.floe ? floeTopAt(p.floe, p.lx, p.ly) : 0;
      p.z += (tz - p.z) * ease(14, dt);
    }

    // 펭귄 자체 출렁임: 물에선 수면 사인파, 빙하 위에선 0 으로 돌아가는 스프링 (멈춤·입수 충격만)
    const sp = Math.hypot(p.vx, p.vy);
    const inWater = p.mode === 'water' && !p.air;
    spring(p.heave, inWater ? bobTarget([1.3, 4.2], 0.8) : 0, dt);
    if (!p.air) trackInertia(p, sp, maxSp, dt);
    // 관성 기울기 (화면에서 보이는 진행 방향 기준)
    const c = Math.cos(cam.yaw), s2 = Math.sin(cam.yaw), vxs = c * p.vx - s2 * p.vy;
    const dirSign = Math.abs(vxs) > 0.05 ? Math.sign(vxs) : (p.leanSign || 1); p.leanSign = dirSign;
    let iceLean = p.mode === 'floe' && !p.sliding ? deg(C.penguin.iceLeanDeg) * clamp(vxs / pm.maxSpeed.ice, -1, 1) : 0;   // 빙하: 진행 방향으로 살짝
    if (p.slopeG) iceLean += -Math.atan(p.slopeG.gx * c + p.slopeG.gy * -s2) * deg(C.floe.relief.slopeLeanDeg) / 0.6;      // 경사에 맞춰 몸이 기욺
    spring(p.lean, p.air ? 0 : (p.inertia || 0) * dirSign + iceLean, dt);

    // 그림용 값
    // 헤엄 자세: 깊은 물에서 나아가면 진행 방향으로 약 60° 눕고(슬라이딩 헤엄은 80°), 멈추면 천천히 일어섬
    const layT = inWater && deep ? (p.sliding ? WP.slideLayDeg : sp > 0.3 ? WP.layDeg * clamp((sp - 0.3) / 0.9, 0, 1) : 0) : 0;
    p.lay = (p.lay || 0) + (layT - (p.lay || 0)) * ease(3 / (layT > (p.lay || 0) ? WP.layTime : WP.standTime), dt);
    const sinkT = !inWater ? 0 : shallow ? Math.min(0.5, p.waterDepth * C.DEPTH.sinkPerDepth) : p.sliding ? 0.06 : C.penguin.swimSink + 0.2 * (p.lay / 90);   // 걸을 땐 수심만큼, 누우면 등만 수면 위
    p.sink += (sinkT - p.sink) * ease(8, dt);
    S.tapPulse = Math.max(0, S.tapPulse - dt * 5);
    const WK = shallow ? { ...WP.shallowWalk, wobbleDeg: p.wclass === 'wade' ? C.DEPTH.wadeWobbleDeg : WP.shallowWalk.wobbleDeg, stepSinkPx: 0 } : C.penguin.walk[p.mode === 'island' ? 'shore' : 'ice'];
    if (!p.air && (p.mode !== 'water' || shallow) && !p.sliding && sp > 0.12) {
      p.phase += sp * dt * WK.wobbleFreq;
      const amt = Math.min(1, sp / maxSp);
      p.wobble = Math.sin(p.phase) * deg(WK.wobbleDeg) * amt;
      p.stepSink = WK.stepSinkPx * Math.abs(Math.sin(p.phase)) * amt;       // 한 걸음마다 푹
      const stepN = Math.floor((p.phase + Math.PI / 2) / Math.PI);   // |sin| 최대(몸이 기울어 발이 닿고 푹 꺼지는 순간)마다 바뀜
      if (shallow && stepN !== p.stepN) {                  // 얕은 물: 한 걸음마다 발목 둘레 부드러운 파문 하나
        p.stepN = stepN;
        S.softRipples.push({ x: p.x, y: p.y, t: 0 });
        if (S.softRipples.length > 12) S.softRipples.shift();
      }
      if (stepN !== p.stepN && (p.mode === 'island' || (p.mode === 'floe' && p.floe)) && S.bur && (S.bur.phase === 'trip' || S.bur.phase === 'enter' || S.bur.phase === 'stuck' || S.bur.phase === 'pop')) p.stepN = stepN;   /* 굴에 굴러떨어지는 동안은 발소리·발자국 없음 */
      if (stepN !== p.stepN && (p.mode === 'island' || (p.mode === 'floe' && p.floe))) {   // 발자국: 흙은 눌린 자국, 빙하는 긁힘 자국
        p.stepN = stepN;
        SND.step(p.mode === 'floe' ? 'ice' : (IT && inlandDist(p.x, p.y) < IT.zones[0].to ? 'sand' : 'forest'));   /* 발소리: 빙하 · 모래 · 숲 */
        // 기운 쪽 발 하나: wobble>0 = 화면 오른쪽으로 기움 → 화면 오른쪽에 있는 발
        const FP = C.FOOTPRINTS, fx = Math.cos(p.face), fy = Math.sin(p.face), o = penH() * FP.stride / 2;
        const leftOnRight = -fy * rig.R[0] + fx * rig.R[1] >= 0, side = (Math.sin(p.phase) > 0) === leftOnRight ? 1 : -1;
        const ox = -fy * o * side, oy = fx * o * side;
        if (p.mode === 'island') {
          const slot = S.prints[S.printI++ % FP.max] || (S.prints[(S.printI - 1) % FP.max] = {});
          Object.assign(slot, { on: true, x: p.x + ox, y: p.y + oy, ang: p.face, side, t: 0 });
        } else {                                           // 빙하 좌표계에 저장 → 빙하와 함께 움직임
          const slot = S.icePrints[S.icePrintI++ % FP.ice.max] || (S.icePrints[(S.icePrintI - 1) % FP.ice.max] = {});
          Object.assign(slot, { on: true, cand: p.floe.cand, lx: p.lx + ox, ly: p.ly + oy, ang: p.face, side, t: 0 });
        }
      }
    } else if (inWater && !p.sliding && !(shallow && sp > 0.12)) {   // 물에 떠 있을 때 살짝 기우뚱
      p.wobble += (Math.sin(S.time * 2 * Math.PI / P.drift.rockPeriod) * deg(P.drift.rockDeg) - p.wobble) * ease(3, dt);
      p.stepSink = 0;
    } else { p.wobble *= Math.exp(-10 * dt); p.stepSink = (p.stepSink || 0) * Math.exp(-10 * dt); }
    // 해안 물결: 물이 올라온 곳에 서 있으면 작은 파문 + 느려짐
    p.inWash = p.mode === 'island' && !p.air && washDepthAt(p.x, p.y) > 0;
    if (p.inWash) { p.washRip = (p.washRip || 0) - dt; if (p.washRip <= 0) { p.washRip = C.SHORE_WASH.rippleEvery; S.washRipples.push({ x: p.x, y: p.y, t: 0 }); } }
    if (inWater) {
      if (sp > 0.3) {
        // 헤엄: 선(항적 호) 대신 부드러운 명암 얼룩을 0.12초 간격으로 남김
        const SS = WC().swimShade;
        p.shadeT = (p.shadeT || 0) - dt;
        if (deep && p.shadeT <= 0) {
          p.shadeT = SS.every;
          const hx = Math.cos(Math.atan2(p.vy, p.vx)), hy = Math.sin(Math.atan2(p.vy, p.vx));
          S.swimShade.push({ x: p.x - hx * 0.3, y: p.y - hy * 0.3, hx, hy, t: 0, bright: (S.shadeN = (S.shadeN || 0) + 1) % 3 === 0 });
          if (S.swimShade.length > SS.max) S.swimShade.shift();
        }
        if (!deep) emitWake(p, p.x - Math.cos(p.face) * 0.2, p.y - Math.sin(p.face) * 0.2, Math.atan2(p.vy, p.vx), sp, pm.maxSpeed.water, 0.22 * C.penguin.scale);
        // 헤엄 물보라: 물을 가르는 머리 양옆으로 작은 방울
        const SWS = C.SWIM_SPRAY;
        if (SWS && SWS.enabled && sp > SWS.minSpeed && !p.air) {
          p.sprayAcc = (p.sprayAcc || 0) + SWS.rate * (p.sliding ? SWS.slideMul : 1) * clamp((sp - SWS.minSpeed) / (pm.maxSpeed.water - SWS.minSpeed), 0, 1.5) * dt;
          const SD = C.SPLASH_DROPS, hx = p.vx / sp, hy = p.vy / sp; S.drops = S.drops || [];
          while (p.sprayAcc >= 1) { p.sprayAcc -= 1;
            const side = Math.random() < 0.5 ? 1 : -1, R = Math.random(), o = lerp(SWS.out[0], SWS.out[1], R), fw = (Math.random() - 0.8) * SWS.head, al = SWS.back ? -lerp(SWS.back[0], SWS.back[1], Math.random()) : (Math.random() * 2 - 0.7) * (SWS.along || 0);
            if (S.drops.length >= SD.max) S.drops.shift();
            S.drops.push({ x: p.x + hx * (SWS.head * 0.6 + fw) - hy * SWS.sideOffset * side, y: p.y + hy * (SWS.head * 0.6 + fw) + hx * SWS.sideOffset * side, z: 0.03,
              vx: -hy * side * o + p.vx * SWS.forward + hx * al, vy: hx * side * o + p.vy * SWS.forward + hy * al, vz: lerp(SWS.up[0], SWS.up[1], Math.random()) * (0.6 + 0.4 * R), size: lerp(SWS.size[0], SWS.size[1], Math.random() * Math.random()), t: 0 });
          }
        }
        // 몸 뒤로 촘촘하게 길게 이어지는 푸른 점 꼬리
        const SPK = C.FIREFLY.sparkle, dx = p.vx / sp, dy = p.vy / sp;
        p.swimAcc = (p.swimAcc || 0) + SPK.swimRate * clamp(sp / pm.maxSpeed.water, 0, 1) * dt;
        while (p.swimAcc >= 1) {
          p.swimAcc--;
          const back = 0.15 + Math.random() * 0.35, side = (Math.random() * 2 - 1) * SPK.swimSpread * (0.4 + back);
          spawnSpark(p.x - dx * back - dy * side, p.y - dy * back + dx * side, 0.03 + Math.random() * 0.15, lerp(SPK.swimLife[0], SPK.swimLife[1], Math.random()));
        }
      }
      else {
        p.lastEmit = null;
      }
    } else p.lastEmit = null;

    // 반영 일렁임 세기
    let rip = inWater && sp > 0.3 ? 0.35 : 0.08;
    for (const r of S.ripples) {
      const k = clamp(r.t / r.life, 0, 1), rad = r.maxR * (1 - Math.pow(1 - k, 3));     // 링이 지나갈 때 반영이 잔잔히 흔들림
      rip += (1 - k) * Math.max(0, 1 - Math.abs(Math.hypot(p.x - r.x, p.y - r.y) - rad) / 0.8);
    }
    p.ripple += (clamp(rip, 0, 1) - p.ripple) * ease(6, dt);
  }

  function startAir(p) {
    if (p.mode === 'floe' && !p.air) snowPuff(p.x, p.y, p.z, false);   // 빙하에서 뛰어오름: 눈가루
    if (p.sliding) { p.sliding = false; p.slideEndAt = S.time; log('slideEnd'); }
    p.air = true; p.sit = false; p.jumpBase = p.z; p.jumpHS = 0; p.airT = 0;
    const f = p.mode === 'floe' ? p.floe : null;
    p.cvx = f ? f.vx : 0; p.cvy = f ? f.vy : 0;
    if (p.mode === 'water') ripple(p.x, p.y, 1.4, 1.2);
  }

  function setMode(mode, floe, vz = 0) {
    const p = S.p, prev = p.mode, W2 = WC();
    if (mode === 'water') S.wentWater = true;
    if (mode === 'floe' && (prev !== 'floe' || vz < -1 || p.floe !== floe)) snowPuff(p.x, p.y, p.z, vz < -2.5);   // 빙하에 올라섬·착지: 눈가루
    else if (prev === 'floe' && mode !== 'floe') snowPuff(p.x, p.y, p.z, false);                       // 빙하에서 내려섬
    if (mode === 'floe' && prev === 'water' && !p.air && C.PENGUIN_ART && C.PENGUIN_ART.climb) { p.climbAt = S.time; p.climbFromZ = p.z; }   // 그림: 물에서 빙하로 엉금 기어오름 (순간이동처럼 안 보이게)
    p.mode = mode;
    if (mode === 'floe') {
      const changed = p.floe !== floe;
      p.floe = floe; p.lx = p.x - floe.x; p.ly = p.y - floe.y;
      if (vz < -1 || prev === 'water' || changed) {         // 착지·올라탐: 빙하가 살짝 가라앉았다 복원
        const startMass = Math.PI * baseRX() * baseRY() * P.floeDensity;
        const px = Math.min(W2.settle.maxPx, P.landingSinkPx * (vz < -1 ? 1 : 0.5) * Math.sqrt(startMass / floe.mass));
        floe.heave.v -= impulseFor(px);
        if (sim && vz < -1) sim.drop(floe.x, floe.y, Math.max(floe.rx, floe.ry) * 1.1, -SIM.body.landingImpulse * Math.sqrt(startMass / floe.mass));   // 착지 충격: 빙하 둘레 수면
      }
    } else p.floe = null;
    if (vz < -1 && mode !== 'water') p.heave.v -= impulseFor(P.landingSquashPx);   // 착지: 몸이 2px 눌렸다 돌아옴
    const wadeIn = mode === 'water' && prev === 'island' && vz >= -1 && depthAt(p.x, p.y) < C.DEPTH.wadeMax;   // 걸어 들어감: 가라앉는 입수 없음
    if (!wadeIn && (mode === 'water' && prev !== 'water' || (mode === 'water' && vz < -1))) {
      // 입수: 원형 물결 1회 + 낙하 속도에 비례해 가라앉았다 부력으로 떠오름 (물보라 없음)
      ripple(p.x, p.y, W2.splash.ringRadius, W2.splash.ringLife, W2.ripple.alpha * 1.4);
      const WE = P.waterEntry, depth = Math.min(WE.maxSinkBody * penH(), WE.minSink + WE.sinkPerSpeed * Math.abs(vz));
      p.dive.h = 0; p.dive.v = -impulseW(depth, 2 * Math.PI / WE.period, WE.dampingRatio);
      if (sim) sim.drop(p.x, p.y, SIM.body.penguinRadius * C.penguin.scale * 1.6, -SIM.body.entryImpulse * Math.abs(vz));
      splashDrops(p.x, p.y, Math.abs(vz));               // 둘레로 튀는 작은 물방울
      SND.splash('normal', clamp(0.7 + Math.abs(vz) * 0.08, 0.7, 1));   /* 풍덩: 빙하에서 바다로 들어갈 때마다 */
      log('splash');
    }
    if (mode !== 'water' && prev === 'water') ripple(p.x, p.y, 1.2, 1.2, W2.ripple.alpha * 0.5);
    if (mode === 'island' && !S.finished) { S.finished = true; log('arrive'); }   // 도착 판정만 (화면 표시 없음)
  }

  function stepCamera(dt) {
    const p = S.p, f = p.floe, onF = p.mode === 'floe' && !p.air && f;
    const tvx = p.vx + (onF ? f.vx : 0), tvy = p.vy + (onF ? f.vy : 0);
    const kc = ease(C.camera.followRate, dt);
    cam.x += (p.x + tvx * C.camera.lead - cam.x) * kc;
    cam.y += (p.y + tvy * C.camera.lead - cam.y) * kc;
    if (!p.air) S.camGroundZ = p.mode === 'water' ? 0 : p.z;
    cam.z += ((S.camGroundZ || 0) - cam.z) * ease(3, dt);
    // 손을 뗀 뒤 잠시 지나면 다음 목표 방향으로 천천히 돌아옴
    const K = C.camera;
    let camHeld = false; for (const q of pointers.values()) if (q.role === 'camera') camHeld = true;
    if (K.autoTurn && !camHeld && S.time - S.lastCamTouch > K.autoTurnDelay && !S.finished) {
      const tg = turnTarget(), dx = tg[0] - p.x, dy = tg[1] - p.y, da = angDiff(cam.yawT, yawFromForward(dx, dy));
      // 일부러 크게 돌려 다른 쪽(열린 바다)을 보고 있으면 끌어오지 않음
      if (Math.hypot(dx, dy) > 3 && Math.abs(da) < deg(K.autoTurnMaxDeg)) cam.yawT += da * ease(K.autoTurnRate, dt);
    }
    // 기울기 복귀 (옵션)
    if (K.pitchReturn && !camHeld && S.time - S.lastCamTouch > K.pitchReturnDelay) cam.pitchT += (deg(K.pitchDeg) - cam.pitchT) * ease(K.pitchReturnRate, dt);
    const kr = ease(K.rotateSmooth, dt);
    cam.yaw += (cam.yawT - cam.yaw) * kr;
    cam.pitch += (cam.pitchT - cam.pitch) * kr;
    updateRig();
  }
  // 다음 목표: 반딧불이 웨이포인트
  function turnTarget() { return [S.ff.cx, S.ff.cy]; }
  // ── 반딧불이 길 안내: 경로 진행도 s 로 관리 ──
  function buildGuidePath(x, y) {
    const FF = C.FIREFLY, G = FF.guide, ff = S.ff, is = S.islands[0], route = FF.route;
    const last = route[route.length - 1], ly = last[1];
    const shore = is ? [is.shoreAt(ly) - is.side * G.shoreGap, ly] : last;   // 마지막: 해안선 바로 앞 수면
    const pts = [[x, y]].concat(route.slice(0, -1)).concat([shore]), cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    ff.path = pts; ff.cum = cum; ff.L = cum[cum.length - 1];
    ff.s = ff.sTarget = 0; ff.cx = x; ff.cy = y; ff.x = x; ff.y = y; ff.mode = 'mill'; ff.vis = 1; ff.respawn = 0; ff.swayS = 0;
    ff.lastDist = Math.hypot(S.p.x - x, S.p.y - y); ff.vApp = 0;
    for (let i = 0; i < 64; i++) { ff.hist[i * 2] = x; ff.hist[i * 2 + 1] = y; }
    for (const m of ff.members) { m.x = x; m.y = y; }
  }
  function pathAt(s) {
    const ff = S.ff, P2 = ff.path, cum = ff.cum;
    s = clamp(s, 0, ff.L);
    let i = 1; while (i < cum.length - 1 && cum[i] < s) i++;
    const u = (s - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]), a = P2[i - 1], b = P2[i];
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    return { x: a[0] + dx * u, y: a[1] + dy * u, tx: dx / l, ty: dy / l };
  }
  function projectOnPath(x, y) {
    const ff = S.ff, P2 = ff.path; let best = 0, bd = Infinity;
    for (let i = 1; i < P2.length; i++) {
      const a = P2[i - 1], b = P2[i], ex = b[0] - a[0], ey = b[1] - a[1], L2 = ex * ex + ey * ey || 1;
      const u = clamp(((x - a[0]) * ex + (y - a[1]) * ey) / L2, 0, 1), px = a[0] + ex * u, py = a[1] + ey * u, d = Math.hypot(x - px, y - py);
      if (d < bd) { bd = d; best = ff.cum[i - 1] + Math.sqrt(L2) * u; }
    }
    return best;
  }
  // 땅 위로 절대 올라가지 않게: 수심이 shoreMinDepth 이상인 물 위로 밀어냄
  function keepInWater(q) {
    const is = S.islands[0], md = C.FIREFLY.guide.shoreMinDepth;
    if (!is) return;
    for (let k = 0; k < 40 && depthAt(q.x, q.y) < md; k++) q.x -= is.side * 0.25;
  }
  // 물 엔진 수면 기울기 (없으면 0)
  function simGrad(x, y) {
    if (!sim) return [0, 0];
    const e = 0.15;
    return [(sim.sample(x + e, y) - sim.sample(x - e, y)) / (2 * e), (sim.sample(x, y + e) - sim.sample(x, y - e)) / (2 * e)];
  }
  // 경로 진행도 s 의 군집 중심이 화면에서 펭귄 머리보다 minScreen 이상 위에 보이는 최소 lead
  function screenLead(sPen, lead) {
    const ff = S.ff, p = S.p, LD = C.FIREFLY.guide.lead, [, py, pd] = project(p.x, p.y, p.z), head = py + penOffset() - penScale(pd) - LD.minScreen * H;
    if (!(LD.minScreen > 0)) return lead;                    // 화면 간격 조건 끔 (pengbok: 앞쪽 바다라 늘 머리보다 아래에 보임)
    let l = lead;
    while (l < LD.screenMaxLead && sPen + l < ff.L) {
      const q = pathAt(sPen + l), c = camSpace(q.x, q.y, -0.15);
      if (c[1] > rig.near && toScreen(c)[1] <= head) break;
      l += 0.35;
    }
    return l;
  }
  function stepFirefly(dt) {
    const F = C.FIREFLY, G = F.guide, LD = G.lead, SEP = G.separation, ff = S.ff, p = S.p;
    if (!S.intro.started || !ff.path) return;
    const dist = Math.hypot(p.x - ff.cx, p.y - ff.cy), spd = p.air ? Math.hypot(p.vx + (p.cvx || 0), p.vy + (p.cvy || 0)) : Math.hypot(p.vx, p.vy);
    ff.vApp += ((ff.lastDist - dist) / dt - ff.vApp) * ease(4, dt); ff.lastDist = dist;   // 다가오는 속도 (+)
    const sPen = projectOnPath(p.x, p.y);
    // lead: 속도에 비례, 화면 간격과 월드 간격 중 큰 쪽
    const lead = screenLead(sPen, clamp(LD.rest + LD.gain * spd, LD.min, LD.max));
    // pengbok: 시작 연출 동안은 정면 바다에서 밝아질 때까지 기다림 (펭귄이 lead 안으로 다가오면 평소처럼 물러남)
    const waitWater = C.intro.holdUntilWater && !S.wentWater;   // 펭귄이 물에 들어올 때까지 둥글게 맴돌며 기다림
    ff.hold = waitWater;
    const hold = (C.intro.holdFirefly && introVis() < 0.95 && dist > G.fleeTrigger) || waitWater;
    const sMin = hold ? ff.s : Math.min(ff.L, sPen + lead);
    // 펭귄이 군집을 확 지나침 (슬라이딩 등): 사라졌다가 펭귄 앞 lead 지점에서 다시 나타남. 가로지르는 이동 없음
    if (ff.respawn > 0) {
      ff.respawn -= dt; ff.vis = Math.max(0, ff.respawn / SEP.respawnFade);
      if (ff.respawn <= 0) {
        ff.s = ff.sTarget = Math.max(ff.s, sMin);
        const q = pathAt(ff.s), c0 = { x: q.x, y: q.y }; keepInWater(c0);
        ff.cx = ff.px = c0.x; ff.cy = ff.py = c0.y; ff.lastDist = Math.hypot(p.x - c0.x, p.y - c0.y);
        for (let i = 0; i < 64; i++) { ff.hist[i * 2] = c0.x; ff.hist[i * 2 + 1] = c0.y; }
        for (const m of ff.members) { m.x = m.px = c0.x; m.y = m.py = c0.y; m.vx = m.vy = 0; m.streak = 0; }
        ff.mode = ff.s >= ff.L - 0.05 ? 'shore' : 'mill'; log('fireflyRespawn');
      }
    } else {
      ff.vis = Math.min(1, (ff.vis ?? 1) + dt / SEP.respawnFade);
      if (dist < SEP.minDist && sPen > ff.s && ff.s < ff.L - 0.05) { ff.respawn = SEP.respawnFade; log('fireflyFade'); }
    }
    const atEnd = ff.s >= ff.L - 0.05;
    let snap = false;
    if (!ff.respawn && !atEnd) {
      if (dist < SEP.minDist) {                                // 하드 최소 간격: 완충 없이 즉시 펭귄 속도 × 1.3 으로 앞으로
        ff.s = Math.min(ff.L, ff.s + SEP.retreatMul * Math.max(spd, 0.6) * dt);
        ff.sTarget = Math.max(ff.sTarget, ff.s); ff.mode = 'flee'; ff.speed = Math.max(ff.speed || 0, SEP.retreatMul * spd); snap = true;
      } else if (dist < G.fleeTrigger && ff.mode !== 'flee' && !hold) {   // (물에 들어오기 전엔 물러나지 않고 맴돎) // 다가오면 경로를 따라 물러남 (천천히 오면 살짝, 빠르면 멀리)
        const va = Math.max(0, ff.vApp);
        ff.mode = 'flee'; ff.sTarget = Math.min(ff.L, Math.max(sMin, ff.s + clamp(G.fleeBase + G.fleeGain * va, G.fleeStepMin, G.fleeStepMax)));
        ff.speed = clamp(va * G.speedGain, G.speedMin, G.speedMax); log('fireflyFlee');
      }
      if (ff.sTarget < sMin) { ff.sTarget = sMin; if (ff.mode !== 'flee') { ff.mode = 'flee'; ff.speed = Math.max(G.speedMin, spd * 1.1); } }
      if (ff.mode === 'flee') {
        const rem = ff.sTarget - ff.s;
        let v = Math.min(Math.max(ff.speed, spd), Math.max(0.3, rem * 2.5));
        if (ff.s < sMin) v = Math.max(v, spd * SEP.retreatMul + (sMin - ff.s) * (LD.catchUp ?? 1.5));   // pengbok: 점프로 확 앞질러도 바로 따라잡게   // lead 보다 가까우면 펭귄보다 빠르게 따라잡아 앞섬
        ff.s = Math.min(ff.sTarget, ff.s + v * dt);           // 단조 증가
        if (ff.sTarget - ff.s < 0.02) ff.mode = ff.s >= ff.L - 0.05 ? 'shore' : 'mill';
      }
    }
    if (ff.s >= ff.L - 0.05) ff.mode = 'shore';
    ff.i = Math.min(F.route.length - 1, ff.cum.findIndex((c) => c >= ff.s));
    const pt = pathAt(ff.s), nx = -pt.ty, ny = pt.tx, SH = G.shore, is = S.islands[0];
    let tgt;
    if (ff.mode === 'shore') {
      // 해안: 중심 고정 + 파도 위상 따라 법선 방향 ±swayAmp (올라오면 해안 쪽, 빠지면 바다 쪽)
      const lvl = washLevelAt(pt.x, pt.y);
      ff.swayS = (ff.swayS || 0) + (SH.swayAmp * (2 * lvl - 1) - (ff.swayS || 0)) * ease(1.5, dt);
      tgt = { x: pt.x + (is ? is.side : 0) * ff.swayS, y: pt.y };
    } else tgt = { x: pt.x + nx * G.sway * Math.sin(ff.s * 0.8 + S.time * 0.25), y: pt.y + ny * G.sway * Math.sin(ff.s * 0.8 + S.time * 0.25) };
    keepInWater(tgt);
    const k = snap ? ease(8, dt) : ease((ff.mode === 'shore' ? 1.2 : 2.2) + spd * (LD.followGain || 0), dt);   // 펭귄이 빠를수록 빨리 따라감   // 모드가 바뀌어도 같은 빠르기로 따라가 덜컥거리지 않게
    ff.cx += (tgt.x - ff.cx) * k; ff.cy += (tgt.y - ff.cy) * k;
    const c0 = { x: ff.cx, y: ff.cy }; keepInWater(c0); ff.cx = c0.x; ff.cy = c0.y;
    ff.x = ff.cx; ff.y = ff.cy;
    // 점마다 반응 지연: 중심의 지난 위치를 따라가며 각자 반경 안에서 맴돎 (앞쪽 반원으로 치우침)
    ff.histI = (ff.histI + 1) % 64; ff.hist[ff.histI * 2] = ff.cx; ff.hist[ff.histI * 2 + 1] = ff.cy;
    const penR = penH() * 0.6 + SEP.memberGap;
    // 해안 궤도 축: 해안선 방향(장축) · 법선
    let stx = 0, sty = 1;
    if (is && ff.mode === 'shore') { stx = is.shoreAt(pt.y + 0.5) - is.shoreAt(pt.y - 0.5); const l = Math.hypot(stx, 1); stx /= l; sty = 1 / l; }
    else if (ff.hold) { stx = 1; sty = 0; }                      // 기다리는 동안: 같은 궤도 운동 (화면 가로가 장축)
    for (const m of ff.members) {
      let tx, ty;
      if (ff.mode === 'shore' || ff.hold) {
        if (m.orbR == null) { m.orbR = lerp(SH.orbitR[0], SH.orbitR[1], Math.random()); m.orbW = lerp(SH.orbit[0], SH.orbit[1], Math.random()) * (Math.random() < 0.7 ? 1 : -1); m.orb = Math.random() * 6.283; m.wox = 0; m.woy = 0; }
        m.orb += m.orbW * dt;
        const rr = m.orbR * (1 + 0.35 * noise1(S.time * 0.17 + m.ph * 4.3));   // 반경이 느리게 숨쉬어 똑같은 원이 되지 않게
        const ca = Math.cos(m.orb) * rr * SH.ellipse, sa = Math.sin(m.orb) * rr;
        // 수면 기울기에 실리고 curl 노이즈로 휨 → 제자리로 서서히 돌아옴
        const WF = SH.waveFollow, gr = simGrad(m.x, m.y), fa = flowAng(m.x, m.y, S.time);
        m.wox = (m.wox + (-gr[0] * WF.slope + Math.cos(fa) * WF.curl) * dt) * Math.exp(-WF.decay * dt);
        m.woy = (m.woy + (-gr[1] * WF.slope + Math.sin(fa) * WF.curl) * dt) * Math.exp(-WF.decay * dt);
        tx = ff.cx + stx * ca + sty * sa + m.wox; ty = ff.cy + sty * ca - stx * sa + m.woy;
      } else {
        const back = Math.round(m.delay / (1 + spd * (LD.followGain || 0) * 0.4) * P.hz) % 64, hi = ((ff.histI - back) % 64 + 64) % 64;   // 빠르면 반응 지연도 짧게
        // 원을 그리며 돌지 않고(로딩 표시처럼 보여서) 각자 느리게 떠다님: 축마다 다른 박자의 노이즈
        const wf = 0.1 + Math.abs(m.w) * 0.35, tt = S.time * wf;
        const along = noise1(tt + m.ph * 3.1) * m.rad * 1.5 + m.rad * 0.6 * SEP.frontBias, lat = noise1(tt * 0.83 + m.ph * 5.7 + 31) * m.rad * 1.4;
        tx = ff.hist[hi * 2] + pt.tx * along + nx * lat + Math.sin(S.time * 0.3 + m.ph) * m.wob;
        ty = ff.hist[hi * 2 + 1] + pt.ty * along + ny * lat + Math.cos(S.time * 0.27 + m.ph) * m.wob;
      }
      const km = ease(2.2 + spd * (LD.followGain || 0), dt); m.x += (tx - m.x) * km; m.y += (ty - m.y) * km;   // 펭귄이 빠를수록 점들도 빨리 따라옴
      // 점별 분리: 펭귄 반경 + memberGap 안으로는 못 들어옴
      const ddx = m.x - p.x, ddy = m.y - p.y, dd = Math.hypot(ddx, ddy);
      if (dd < penR) { const ux = dd > 1e-3 ? ddx / dd : pt.tx, uy = dd > 1e-3 ? ddy / dd : pt.ty; m.x = p.x + ux * penR; m.y = p.y + uy * penR; }
      keepInWater(m);
      // 속도와 진행 방향 (빛 구름이 길쭉해지는 방향, 빠를 때 꼬리)
      const mvx = (m.x - m.px) / dt, mvy = (m.y - m.py) / dt; m.px = m.x; m.py = m.y;
      m.vx += (mvx - m.vx) * ease(6, dt); m.vy += (mvy - m.vy) * ease(6, dt);
      const spm = Math.hypot(m.vx, m.vy);
      if (spm > 0.15) m.ang = Math.atan2(m.vy, m.vx);
      const SK = F.streak, want = clamp((spm - 0.8) / SK.speedRef, 0, 1);
      m.streak = want > m.streak ? want : Math.max(want, m.streak - dt / SK.life);
    }
    // 움직이면 지나간 자리에 아주 은은한 빛을 조금 남김
    const v = Math.hypot(ff.cx - ff.px, ff.cy - ff.py) / dt; ff.px = ff.cx; ff.py = ff.cy;
    if (v > 0.4) {
      ff.trailAcc += F.sparkle.trailRate * dt;
      while (ff.trailAcc >= 1) { ff.trailAcc--; const m = ff.members[(Math.random() * ff.members.length) | 0]; spawnSpark(m.x, m.y, m.depth, lerp(F.sparkle.trailLife[0], F.sparkle.trailLife[1], Math.random())); }
    }
    for (const s of S.spark) if (s.on && (s.t += dt) >= s.life) s.on = false;
  }
  // 푸른 점 풀 (최대 150, 가장 오래된 것부터 재사용)
  function spawnSpark(x, y, depth, life, z0 = 0) {
    let on = 0; for (const q of S.spark) if (q.on) on++;
    if (on >= (C.FIREFLY.sparkle.maxActive || 1e9)) return;   // 동시에 12개 이하
    const SP = C.FIREFLY.sparkle, s = S.spark[S.sparkI++ % S.spark.length];
    Object.assign(s, { on: true, x, y, depth, z0, life, t: 0, size: lerp(SP.size[0], SP.size[1], Math.random()), hue: (Math.random() * 3) | 0 });
  }

  // ── 해안 물결 ─────────────────────────────────────────
  // 해안선을 0.5 간격 구간으로 나눠 구간마다 도착 지연·세기를 다르게. 파도는 2~3번 연달아 오는 묶음
  function washShape() {
    if (S.wash) return S.wash;
    const is = S.islands[0], Wsh = C.SHORE_WASH, raw = [];
    is.shape.forEach(([x, y]) => {
      let nx = (x - is.cx) / (is.rx * is.rx), ny = (y - is.cy) / (is.ry * is.ry); const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
      if (nx * -is.side > 0.05) raw.push({ x, y, nx, ny });                // 바다를 향한 쪽만
    });
    raw.sort((a, b) => a.y - b.y);
    const segs = [];
    let acc = 0;
    for (let i = 0; i < raw.length - 1; i++) {
      const a = raw[i], b = raw[i + 1], len = Math.hypot(b.x - a.x, b.y - a.y);
      for (let s = 0; s < len; s += Wsh.segment) {
        const u = s / len, nx = lerp(a.nx, b.nx, u), ny = lerp(a.ny, b.ny, u), nl = Math.hypot(nx, ny) || 1;
        segs.push({ x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u), nx: nx / nl, ny: ny / nl, s: acc + s, reach: 0, wetExt: 0, wetT: 99, peak: 0, mark: 0, markA: 0, falling: false,
          str: 1 + Wsh.strengthVar * noise1((acc + s) * 0.33 + 17.1) });
      }
      acc += len;
    }
    // 파면 도착 시차: 바다 쪽 직선에서 같은 때 출발 → 해안선이 바다 쪽으로 튀어나온(곶) 만큼 일찍 도착
    for (const q of segs) q.prot = (q.x - is.shoreX) * -is.side;
    return (S.wash = { is, segs, waves: [], nextSet: 0.5, rivs: [], level: 0, table: trainTable() });
  }
  // 수심 → 이동 시간 표: T(d) = ∫ dd / (c0 √수심). 해안선에서 d 떨어진 곳의 파면이 해안에 닿기까지 남은 시간
  function trainTable() {
    const TR = C.SHORE_WASH.train, D = C.DEPTH, step = 0.05, n = Math.ceil(TR.startDist / step) + 1, T = new Float32Array(n);
    const dep = (d) => Math.max(TR.minDepth, Math.pow(smooth(0, D.slope, d), D.power));
    const vMin = C.SHORE_WASH.swash ? C.SHORE_WASH.swash.speedShoreMin : 0;   // 해안 근처에서 느려지지 않게 속도 하한
    for (let i = 1; i < n; i++) { const d = (i - 0.5) * step; T[i] = T[i - 1] + step / Math.max(vMin, TR.speedDeep * Math.sqrt(dep(d))); }
    return { T, step, n, dep, Tmax: T[n - 1] };
  }
  // 남은 시간 τ → 해안선에서의 거리 d (표 이분 탐색)
  function trainDist(tb, tau) {
    if (tau <= 0) return 0;
    if (tau >= tb.Tmax) return (tb.n - 1) * tb.step;
    let lo = 0, hi = tb.n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (tb.T[m] < tau) lo = m; else hi = m; }
    return (lo + (tau - tb.T[lo]) / Math.max(1e-6, tb.T[hi] - tb.T[lo])) * tb.step;
  }
  // 파도 w 가 구간 q 의 물가에 닿는 시각
  const waveArrive = (w, q) => w.t0 - q.prot / C.SHORE_WASH.train.speedDeep + 0.15 * noise1(q.s * 0.21 + w.seed);
  // 묶음 예약: t0 = 물가 도착 시각. 바다 쪽 먼 곳에서 미리 보이도록 이동 시간만큼 앞서 만듦
  function scheduleWaves(ws) {
    const TR = C.SHORE_WASH.train, ahead = ws.table.Tmax + 4;
    while (S.time + ahead >= ws.nextSet) {
      const big = Math.random() < TR.bigChance;
      const n = big ? 1 : TR.count[0] + ((Math.random() * (TR.count[1] - TR.count[0] + 1)) | 0);
      for (let i = 0; i < n; i++) {
        const amp = big ? TR.bigAmp : lerp(TR.amp[0], TR.amp[1], Math.random()) * (i === 0 ? 0.9 : 1);
        const SW = C.SHORE_WASH.swash;
        ws.waves.push({ t0: ws.nextSet + i * TR.gap * (0.9 + 0.2 * Math.random()), amp, big, seed: Math.random() * 100, tl: lerp(TR.tongueLength[0], TR.tongueLength[1], Math.random()),
          tu: SW ? lerp(SW.rise[0], SW.rise[1], Math.random()) : 0, td: SW ? lerp(SW.fall[0], SW.fall[1], Math.random()) : 0 });
      }
      const lull = lerp(TR.setInterval[0], TR.setInterval[1], Math.random());
      ws.nextSet += (n - 1) * TR.gap + (C.SHORE_WASH.swash ? Math.min(C.SHORE_WASH.swash.lullMax, lull) : lull);
    }
  }
  // 새 끝선 모델: 올라올 때 1−(1−t/Tu)², 머묾, 빠질 때 1−(t/Td)^fallExp
  function swashEnv(tau, w) {
    const SW = C.SHORE_WASH.swash;
    if (tau <= 0) return 0;
    if (tau < w.tu) { const u = 1 - tau / w.tu; return 1 - u * u; }
    tau -= w.tu;
    if (tau < SW.hold) return 1;
    tau -= SW.hold;
    if (tau < w.td) return 1 - Math.pow(tau / w.td, SW.fallExp);
    return 0;
  }
  function waveEnv(tau) {
    const Wsh = C.SHORE_WASH;
    if (tau <= 0) return 0;
    if (tau < Wsh.rise) return 1 - Math.pow(1 - tau / Wsh.rise, 3);                      // 빠르게 올라옴 (ease-out)
    tau -= Wsh.rise;
    if (tau < Wsh.hold) return 1;                                                          // 정점에서 잠깐 머묾
    tau -= Wsh.hold;
    if (tau < Wsh.fall) { const k = tau / Wsh.fall; return 1 - k * k * (3 - 2 * k); }      // 천천히 빠지며 스밈
    return 0;
  }
  // 물가에 닿을 때의 진폭 배율 (얕아지며 커진 만큼, 상한 shoalMax)
  const shoreShoal = () => { const TR = C.SHORE_WASH.train; return Math.min(TR.shoalMax, Math.pow(TR.minDepth * 2, -TR.shoal)); };
  function stepWash(dt) {
    const ws = washShape(), Wsh = C.SHORE_WASH, TR = Wsh.train, max = Wsh.shoreWidth * Wsh.reach;
    scheduleWaves(ws);
    ws.waves = ws.waves.filter((w) => S.time - w.t0 < 30);
    const bigMax = Wsh.shoreWidth * TR.bigReach;
    let lv = 0;
    const B = Wsh.bins, maxIn = max * Wsh.binReach, SW = Wsh.swash;
    if (SW) {                                                  // 새 끝선 모델 + 임계 감쇠 스프링, 젖음·물막은 연속 경계
      const om = 2 * Math.PI * SW.smoothHz, ex = Math.exp(-om * dt);
      for (const q of ws.segs) {
        let r = 0, tgt = 0;
        for (const w of ws.waves) {
          const e = swashEnv(S.time - waveArrive(w, q), w);
          if (e <= 0) continue;
          r = Math.max(r, e);
          const tg = 1 + TR.tongue * noise1(q.s / w.tl + w.seed);   // 파도마다 고정된 혀 모양 (프레임마다 안 바뀜)
          tgt = Math.max(tgt, Math.min(w.big ? bigMax : Infinity, e * w.amp * q.str * tg * max));
        }
        if (q.sx == null) { q.sx = tgt; q.sv = 0; q.wetR = 0; q.filmR = 0; q.peak = 0; }
        const e0 = q.sx - tgt, tmp = (q.sv + om * e0) * dt;   // 임계 감쇠 스프링 (해석해, dt 와 무관하게 안정)
        q.sx = tgt + (e0 + tmp) * ex; q.sv = (q.sv - om * tmp) * ex;
        const reach = Math.max(0, q.sx);
        if (q.sv > 0.02) q.peak = Math.max(q.peak, reach); else if (reach < 0.02) q.peak = 0;
        q.foam = q.sv > 0.05 ? Math.min(1, (q.foam || 0) + dt * 8) : Math.max(0, (q.foam || 0) - dt / Wsh.foam.life);
        q.thin = q.sv > 0 || q.peak <= 0 ? 1 : Math.pow(clamp(reach / q.peak, 0, 1), SW.thinExp);   // 빠질수록 얇아짐
        q.wetR = Math.max(reach, q.wetR - dt * max / Wsh.dryTime);    // 먼 곳부터 마름
        q.filmR = Math.max(reach, q.filmR - dt * max / Wsh.filmTime);
        q.reach = reach; q.level = r; lv = Math.max(lv, r);
      }
    } else for (const q of ws.segs) {
      // swash: 파면 진폭에 비례해 올라옴. 구간별 ±30% + 파도마다 혀 모양 요철
      let r = 0, reach = 0;
      for (const w of ws.waves) {
        const e = waveEnv(S.time - waveArrive(w, q));
        if (e <= 0) continue;
        r = Math.max(r, e);
        const tg = 1 + TR.tongue * noise1(q.s / w.tl + w.seed);
        reach = Math.max(reach, Math.min(w.big ? bigMax : Infinity, e * w.amp * q.str * tg * max));
      }
      q.foam = reach > (q.reach || 0) + 1e-4 ? 1 : Math.max(0, (q.foam || 0) - dt / Wsh.foam.life);   // 올라오는 동안 거품, 이후 서서히 사라짐
      q.reach = reach; q.level = r;
      lv = Math.max(lv, r);
      // 젖음 맵: 물이 닿은 칸은 1, 이후 dryTime 동안 옅어짐 (가장 최근이 가장 진함). 물막은 filmTime 동안
      if (!q.wet || q.wet.length !== B) { q.wet = new Float32Array(B); q.film = new Float32Array(B); }
      for (let b = 0; b < B; b++) {
        const dep = (b + 0.5) / B * maxIn;
        if (q.reach > dep) { q.wet[b] = 1; q.film[b] = 1; }
        else { q.wet[b] = Math.max(0, q.wet[b] - dt / Wsh.dryTime); q.film[b] = Math.max(0, q.film[b] - dt / Wsh.filmTime); }
      }
    }
    ws.level = lv;
    // 물 끝선을 따라 반짝이는 푸른 점 (펭귄 근처 해안)
    const SPK = C.FIREFLY.sparkle;
    S.shoreAcc = (S.shoreAcc || 0) + SPK.shoreRate * dt;
    while (S.shoreAcc >= 1) {
      S.shoreAcc--;
      const near = ws.segs.filter((q) => q.reach > 0.05 && Math.abs(q.y - S.p.y) < 14);
      if (!near.length) break;
      const q = near[(Math.random() * near.length) | 0], dep = q.reach * (0.6 + 0.45 * Math.random());
      spawnSpark(q.x - q.nx * dep, q.y - q.ny * dep, 0.01, lerp(SPK.shoreLife[0], SPK.shoreLife[1], Math.random()), terrainHeightAt(q.x - q.nx * dep, q.y - q.ny * dep) + 0.01);
    }
  }
  // 물가에서 안쪽으로 몇 만큼 물이 덮였는지 (>0 이면 물 속)
  function washDepthAt(x, y) {
    if (sim && SIM.shore.draw) return sim.filmAt(x, y) > SIM.shore.filmMin ? 1 : -1;
    const ws = washShape(); if (!ws.segs.length) return -1;
    let best = null, bd = Infinity;
    for (const q of ws.segs) { const d = Math.hypot(q.x - x, q.y - y); if (d < bd) { bd = d; best = q; } }
    const inland = (best.x - x) * best.nx + (best.y - y) * best.ny;
    return best.reach - inland;
  }

  // 물 엔진 한 단계: 격자를 펭귄 앞쪽에 맞추고, 빙하·펭귄이 밀어낸 물을 넣은 뒤 파동 계산
  function stepSim(dt) {
    if (!sim) return;
    const p = S.p, B = SIM.body, ld = SIM.size * SIM.lead;
    sim.recenter(p.x - Math.sin(cam.yaw) * ld, p.y - Math.cos(cam.yaw) * ld, simTerrain);
    sim.begin();
    for (const f of S.floePool) {
      if (!f.active) { if (f._w) sim.body(f, null); continue; }
      sim.body(f, { x: f.x, y: f.y, rx: f.rx, ry: f.ry, draft: Math.max(0.02, B.floeDraft - f.heave.h / B.floeHeavePx), solid: true, gain: B.gain * clamp(Math.hypot(f.vx, f.vy) / B.floeSpeedRef, 0, 1) });   // 멈춘 빙하는 고리 없음
    }
    { const r = B.penguinRadius * C.penguin.scale, hh = penH();          // 물 밖에 있어도 계속 추적 (잠긴 부피 0) → 들어가는 순간부터 물을 밀어냄
      sim.body(p, { x: p.x, y: p.y, rx: r, ry: r, zc: p.z + hh * (0.5 - (p.sink || 0)), rz: hh * 0.45, gain: B.gain * clamp(Math.hypot(p.vx, p.vy) / B.speedRef, 0, 1) }); }   // 멈춰 떠 있으면 고리 없음, 입수 충격은 drop 으로
    // 해안으로 밀려오는 파도 묶음 (해안이 격자 안에 있을 때만)
    if (sim.hasShore && SIM.shore.wave.amp > 0) {
      const WV = SIM.shore.wave, sw = S.simWave || (S.simWave = { next: 1.5, left: 0, seed: 0 });
      sw.next -= dt;
      if (sw.next <= 0) {
        if (sw.left <= 0) sw.left = Math.round(lerp(WV.count[0], WV.count[1], Math.random()));
        sw.left--;
        sw.next = sw.left > 0 ? WV.gap * (0.85 + 0.3 * Math.random()) : lerp(WV.setInterval[0], WV.setInterval[1], Math.random());
        const sd0 = (sw.seed += 7.3), k = 1 / WV.varLength, a0 = 0.75 + 0.5 * Math.random();
        sim.shoreWave(WV.offshore, WV.width, WV.amp * a0, (x, y) => Math.max(0, 1 + WV.ampVar * 2 * noise2(y * k + sd0, x * k * 0.3)));
      }
    }
    sim.step(dt);
  }
  // 물 엔진용 지형: [수심 0~1, 해안선까지 거리(+바다, −뭍)]
  function simTerrain(x, y, o) {
    const d = shoreDist(x, y);
    if (d === Infinity) { o[0] = 1; o[1] = 1e9; return; }
    if (d <= 0) { const SHc = SIM.shore, kb = 1 / SHc.bumpLength; o[0] = 0; o[1] = d * (1 + SHc.bumpy * noise2(y * kb + 3.1, x * kb)); return; }   // 모래 높낮이가 고르지 않아 물이 혀 모양으로 올라옴
    o[1] = d; o[0] = Math.pow(smooth(0, C.DEPTH.slope, d), C.DEPTH.power);
  }

  function step(dt) {
    S.time += dt; S.stepN++;
    const now = performance.now();
    for (const ptr of pointers.values()) if (ptr.role === 'action' && !ptr.long && now - ptr.t0 >= C.input.longPressMs) { ptr.long = true; S.lastTapUp = 0; }
    if (S.bur && S.bur.under) { stepUnder(dt); return; }   // 지하: 바깥 세계는 멈춤
    updateIntro(dt);
    stepFloes(dt);
    if (!burLocked()) stepPenguin(dt);
    stepBurrow(dt);
    if (!burCamLocked()) stepCamera(dt);
    stepSim(dt);
    stepFirefly(dt);
    if (IT) { stepLandFireflies(dt); stepSnow(dt); }
    stepDrops(dt);
    if (S.stepN % 12 === 0) manageField();
    { const RP = WC().ripple, SPK = C.FIREFLY.sparkle;
      S.ripples = S.ripples.filter((r) => (r.t += dt) < r.life + (RP.rings - 1) * RP.ringGap);
      for (const r of S.ripples) {                               // 파문 링 위에서도 푸른 점이 반짝
        if (r.t > r.life || Math.random() > SPK.ringRate * dt) continue;
        const k = r.t / r.life, rad = r.maxR * (1 - Math.pow(1 - k, 3)), th = Math.random() * 6.283;
        spawnSpark(r.x + Math.cos(th) * rad, r.y + Math.sin(th) * rad, 0.05, SPK.waveLife);
      } }
    stepStreams(dt);
    const life = WC().wake.life;
    for (const w of S.wake) if (w.on && (w.t += dt) >= life) w.on = false;
    S.vortex = S.vortex.filter((v) => (v.t += dt) < WC().curve.vortex.life);
    if (S.grooves) { for (const q of S.grooves) q.t += dt; while (S.grooves.length && S.grooves[0].t >= C.PHYSICS.toboggan.groove.life) S.grooves.shift(); }
    for (const q of S.prints) if (q.on && (q.t += dt) >= (C.FOOTPRINTS.sand ? Math.max(C.FOOTPRINTS.sand.life, C.FOOTPRINTS.forest.life) : C.FOOTPRINTS.life)) q.on = false;
    S.softRipples = S.softRipples.filter((q) => (q.t += dt) < P.water.stepRipple.life);
    S.swimShade = S.swimShade.filter((q) => (q.t += dt) < WC().swimShade.life);
    for (const q of S.icePrints) if (q.on && (q.t += dt) >= C.FOOTPRINTS.ice.life) q.on = false;
    { // 빙하 위 슬라이딩: 끊기지 않는 가는 활주 자국 (빙하 좌표계)
      const p = S.p, ST = C.FOOTPRINTS.slideTrail;
      for (const q of S.slideTrail) q.t += dt;
      while (S.slideTrail.length && S.slideTrail[0].t >= ST.life) S.slideTrail.shift();
      if (p.sliding && p.mode === 'floe' && p.floe && !p.air) {
        const last = S.slideTrail[S.slideTrail.length - 1];
        if (!last || last.stroke !== p.slideStroke || last.cand !== p.floe.cand || Math.hypot(last.lx - p.lx, last.ly - p.ly) >= ST.spacing) {
          S.slideTrail.push({ cand: p.floe.cand, lx: p.lx, ly: p.ly, t: 0, stroke: p.slideStroke });
          if (S.slideTrail.length > ST.max) S.slideTrail.shift();
        }
      }
    }
    S.washRipples = S.washRipples.filter((q) => (q.t += dt) < 1.2);
    if (!(sim && SIM.shore.draw)) stepWash(dt);
  }

  // ── 그리기 ──────────────────────────────────────────────
  // 출렁임(px)은 화면 세로 오프셋. 위로 뜨면 음수
  function floeOffset(f) { return -f.heave.h; }
  function penOffset() {
    const p = S.p;
    let h = p.heave.h - (p.stepSink || 0);
    if (p.mode === 'floe' && p.floe && !p.air) {
      const lag = Math.round(WC().bob.penguinLag * P.hz), hist = p.floe.hist;
      h += hist[((S.stepN - lag) % 64 + 64) % 64];           // 빙하보다 0.25초 늦게 따라감
    }
    const CL = C.PENGUIN_ART && C.PENGUIN_ART.climb;
    if (CL && p.climbAt != null && p.mode === 'floe' && !p.air) {   // 기어오름: 그림 높이만 물 높이 → 빙하 위로 (작은 들썩)
      const k = (S.time - p.climbAt) / CL.time;
      if (k < 1) { const e = smooth(0, CL.riseIn, k), zv = p.z - (p.z - p.climbFromZ) * (1 - e) + CL.hop * Math.sin(Math.PI * Math.min(1, k / 0.85));   // 퐁: 아주 빨리 윗면 높이로 + 위로 솟았다 배로 착지
        return -h + (project(p.x, p.y, zv)[1] - project(p.x, p.y, p.z)[1]); }
      p.climbAt = null;
    }
    return -h;
  }
  // 지면 위 원 → 화면 타원 (원근 근사)
  function groundEllipse(x, y, r, z = 0) {
    const c = project(x, y, z);
    if (c[2] < rig.near + 0.15) return null;
    const a = project(x + rig.R[0] * r, y + rig.R[1] * r, z);
    const b = project(x + rig.F[0] * r, y + rig.F[1] * r, z), b2 = camSpace(x - rig.F[0] * r, y - rig.F[1] * r, z);
    const ry = b2[1] > rig.near ? Math.abs(toScreen(b2)[1] - b[1]) / 2 : Math.abs(c[1] - b[1]);
    return { x: c[0], y: b2[1] > rig.near ? (b[1] + toScreen(b2)[1]) / 2 : c[1], rx: Math.abs(a[0] - c[0]), ry, d: c[2] };
  }
  function groundSprite(img, x, y, r, alpha) {
    if (alpha <= 0.003) return;
    const e = groundEllipse(x, y, r);
    if (!e || e.x + e.rx < 0 || e.x - e.rx > W || e.y + e.ry < 0 || e.y - e.ry > H) return;
    const a = alpha * (1 - fogAt(e.d));
    if (a <= 0.003) return;
    ctx.globalAlpha = Math.min(1, a);
    const ry = e.ry * groundLift();                          // 낮은 각도: 세로만 키움
    ctx.drawImage(img, e.x - e.rx, e.y - ry, e.rx * 2, ry * 2);
  }
  // 앞으로 나아가는 정도 (카메라에서 멀어지는 방향이면 1)
  const forwardness = (dx, dy) => { const l = Math.hypot(dx, dy) || 1; return clamp((dx * rig.F[0] + dy * rig.F[1]) / l, 0, 1); };

  // 하늘·수평선: 위는 조금 더 밝은 미색, 수평선 근처는 안개 띠
  // ── 밤이 내려앉음 (CONFIG.nightFall): 섬(해안선)에 다가갈수록 하늘·바다·수평선 안개띠·원경 산·거리 안개색이 그림 숲 속 연기색으로 천천히 수렴 ──
  // k = smoothstep(해안선까지 거리 from → to). 시간으로는 최소 time 초에 걸쳐 따라감 (눈치채지 못하게). 그림 숲·반딧불이·빙하·펭귄 색은 그대로
  const NF = C.nightFall, NF0 = { skyTop: PAL.skyTop.slice(), skyHorizon: PAL.skyHorizon.slice(), sea: PAL.sea.slice(), fogBand: PAL.fogBand.slice(), fog: PAL.fog.slice(), mountNear: COL.mountNear.slice(), mountFar: COL.mountFar.slice() };
  let nfTarget = null;
  function nightSample(tiles) {   // 그림 숲 속 연기 = 가장 어두운 번짐 영역의 평균색 (로드 때 한 번). 실패하면 fallback
    try {
      const SM = NF.sample, c = document.createElement('canvas'), g = c.getContext('2d', { willReadFrequently: true }), px = [];
      for (const t of tiles) { const w = Math.max(1, Math.round(t.img.width * SM.scale)), h = Math.max(1, Math.round(t.img.height * SM.scale)); c.width = w; c.height = h; g.clearRect(0, 0, w, h); g.drawImage(t.img, 0, 0, w, h);
        const yMax = Math.round(h * SM.maxY), d = g.getImageData(0, 0, w, yMax).data; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 240) px.push([d[i], d[i + 1], d[i + 2], d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11]); }
      if (px.length < 50) throw new Error('too few pixels'); px.sort((a, b) => a[3] - b[3]);
      const n = Math.max(10, Math.round(px.length * SM.darkest)), m = [0, 0, 0]; for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) m[k] += px[i][k];
      nfTarget = m.map((v) => Math.round(v / n)); c.width = c.height = 1;
    } catch (e) { console.warn('[nightFall] sample failed', e && e.message); nfTarget = NF.fallback.slice(); }
    S.nfTarget = nfTarget;
  }
  function nightFall(dt) {
    if (!NF || !NF.enabled) return; const tgt = nfTarget || NF.fallback, p = S.p, is = S.islands && S.islands[0];
    const dist = is ? Math.max(0, -inlandDist(p.x, p.y)) : NF.from, k = 1 - smooth(NF.to, NF.from, dist);   // 해안선까지 거리 from → to 에서 0 → 1
    const ks = S.nfK ?? k, step = Math.min(0.1, dt) / Math.max(0.1, NF.time); S.nfK = ks + clamp(k - ks, -step, step);   // 한 번에 끝까지 바뀌는 데 최소 time 초
    const a = clamp(S.nfK * NF.ratio, 0, 1), mix = (dst, src) => { for (let i = 0; i < 3; i++) dst[i] = Math.round(src[i] + (tgt[i] - src[i]) * a); };
    mix(PAL.skyTop, NF0.skyTop); mix(PAL.skyHorizon, NF0.skyHorizon); mix(PAL.sea, NF0.sea); mix(PAL.fogBand, NF0.fogBand); mix(PAL.fog, NF0.fog); mix(COL.mountNear, NF0.mountNear); mix(COL.mountFar, NF0.mountFar);
    COL.bg = `rgb(${rgbS(PAL.sea)})`; S.nfStar = 1 + (NF.starBoost - 1) * S.nfK;   // 하늘이 어두워지는 만큼 별을 또렷하게
  }
  function drawSky() {
    const hz = rig.horizon, top = rgbS(PAL.skyTop), hzc = rgbS(PAL.skyHorizon);
    ctx.fillStyle = COL.bg; ctx.fillRect(0, 0, W, H);
    // 하늘: 위 → 수평선으로 밝아짐. 수평선 아래로는 먼 수면이 같은 색으로 이어지다 바다색으로
    const y0 = Math.min(0, hz - H * 0.6), y1 = hz + H * 0.22, g = ctx.createLinearGradient(0, y0, 0, y1), kh = (hz - y0) / (y1 - y0);
    g.addColorStop(0, `rgba(${top},1)`); g.addColorStop(clamp(kh, 0.01, 0.98), `rgba(${hzc},1)`); g.addColorStop(1, `rgba(${hzc},0)`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, Math.max(0, y1));
  }

  // 별: 하늘에 아주 작은 점이 반짝임 (카메라가 좌우로 돌면 같이 흐름, 수평선 위에만)
  const starList = (() => { const ST = C.STARS; if (!ST) return []; const r = rng(ST.seed); return Array.from({ length: ST.count }, () => ({ u: r(), e: Math.pow(r(), 1.6), s: lerp(ST.size[0], ST.size[1], Math.pow(r(), 2)), a: lerp(ST.alpha[0], ST.alpha[1], r()), f: lerp(ST.twinkle[0], ST.twinkle[1], r()), ph: r() * 6.283 })); })();
  function drawStars() {
    const ST = C.STARS; if (!ST) return;
    const hz = rig.horizon, span = W * ST.spread, shift = (cam.yaw / (Math.PI * 2)) * span * 2;
    ctx.fillStyle = `rgb(${ST.color.join(',')})`;
    for (const s of starList) {
      const y = hz - lerp(ST.minElev, ST.maxElev, s.e) * H; if (y < -2 || y > hz - 2) continue;
      const x = ((s.u * span - shift) % span + span) % span - (span - W) / 2; if (x < -2 || x > W + 2) continue;
      const tw = 1 - ST.depth * (0.5 + 0.5 * Math.sin(S.time * s.f * 6.283 + s.ph));
      ctx.globalAlpha = Math.min(1, s.a * tw * smooth(0, 0.08, (hz - y) / H) * (S.nfStar || 1));   // 수평선 근처는 안개에 묻힘
      ctx.beginPath(); ctx.arc(x, y, s.s, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  // 초승달: 별처럼 카메라가 돌면 같이 흐름. 펭귄 명암 방향도 여기서
  function moonScreen() {
    const MO = C.MOON, ST = C.STARS; if (!MO) return null;
    const hz = rig.horizon, span = W * (ST ? ST.spread : 3.2), shift = (cam.yaw / (Math.PI * 2)) * span * 2;
    return [((MO.u * span - shift) % span + span) % span - (span - W) / 2, hz - MO.elev * H];
  }
  let moonSpr = null;
  function drawMoon() {
    const MO = C.MOON, m = moonScreen(); if (!MO || !MO.enabled || !m) return;
    const r = MO.radius, R = Math.ceil(r * (MO.glow.radius + 0.5));
    if (!moonSpr || moonSpr.r !== r) {   // 초승달 스프라이트: 원 − 옆으로 비킨 원
      const cv = document.createElement('canvas'), k = 3; cv.width = cv.height = Math.ceil(r * 2.4 * k); const g = cv.getContext('2d'), c = cv.width / 2;
      g.fillStyle = `rgb(${MO.color.join(',')})`; g.beginPath(); g.arc(c, c, r * k, 0, Math.PI * 2); g.fill();
      g.globalCompositeOperation = 'destination-out'; g.beginPath(); g.arc(c + r * k * (2 * MO.phase - 0.35), c - r * k * 0.12, r * k * 0.98, 0, Math.PI * 2); g.fill();
      moonSpr = { cv, r, k };
    }
    ctx.save();
    const gl = ctx.createRadialGradient(m[0], m[1], 0, m[0], m[1], R);
    gl.addColorStop(0, `rgba(${MO.color.join(',')},${MO.glow.alpha})`); gl.addColorStop(1, `rgba(${MO.color.join(',')},0)`);
    ctx.fillStyle = gl; ctx.fillRect(m[0] - R, m[1] - R, R * 2, R * 2);
    ctx.translate(m[0], m[1]); ctx.rotate(deg(MO.tilt)); ctx.globalAlpha = MO.alpha;
    const sz = moonSpr.cv.width / moonSpr.k; ctx.drawImage(moonSpr.cv, -sz / 2, -sz / 2, sz, sz);
    ctx.restore();
  }

  // 1차원 값 노이즈 (부드럽게 보간)
  const hash1 = (i) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
  const noise1 = (x) => { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return lerp(hash1(i), hash1(i + 1), u) * 2 - 1; };

  // 2차원 값 노이즈와 유동장
  const hash2 = (i, j) => { const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return s - Math.floor(s); };
  function noise2(x, y) {
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j, ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
    return lerp(lerp(hash2(i, j), hash2(i + 1, j), ux), lerp(hash2(i, j + 1), hash2(i + 1, j + 1), ux), uy) * 2 - 1;
  }
  const flowAng = (x, y, t) => { const K = WC().streams; return noise2(x * K.fieldScale + t * K.morph, y * K.fieldScale - t * K.morph * 0.7) * Math.PI * K.curl; };
  // 장애물(빙하·수영하는 펭귄) 주변에서는 윤곽을 따라 감돌도록 접선 성분을 섞은 흐름 방향
  function flowAvoid(x, y, t, off = 0) {
    const K = WC().streams;
    let a = flowAng(x, y, t) + off, bx = Math.cos(a), by = Math.sin(a);
    for (const o of S.obstacles || []) {
      const dx = x - o.x, dy = y - o.y, d = Math.hypot(dx, dy) || 1e-3;
      if (d > o.r * K.avoid) continue;
      const rx = dx / d, ry = dy / d; let tx = -ry, ty = rx;
      if (tx * bx + ty * by < 0) { tx = -tx; ty = -ty; }
      const w = 1 - smooth(o.r, o.r * K.avoid, d), push = d < o.r ? 0.6 : 0;
      bx = bx * (1 - w) + tx * w + rx * push; by = by * (1 - w) + ty * w + ry * push;
    }
    return Math.atan2(by, bx);
  }
  function updateObstacles() {
    const p = S.p, obs = activeFloes().map((f) => ({ x: f.x, y: f.y, r: f.R }));
    if (p.mode === 'water' && !p.air) obs.push({ x: p.x, y: p.y, r: penH() * 0.4 });
    S.obstacles = obs;
  }

  // ② 중간 물결선: 짧은 선 70% + 긴 선 30%, 흐름 방향 ±60° 분산, 수명 2~6초 (풀 재사용)
  function spawnStream(sl) {
    const K = WC().streams;
    for (let tries = 0; tries < 6; tries++) {
      const d = lerp(K.depth[0], K.depth[1], Math.pow(Math.random(), 0.8)), half = d * W / (2 * rig.f) * 1.1, lat = (Math.random() * 2 - 1) * half;
      let x = rig.cx + rig.F[0] * d + rig.R[0] * lat, y = rig.cy + rig.F[1] * d + rig.R[1] * lat;
      if (floeAt(x, y) || islandAt(x, y)) continue;
      // 원근: 먼 곳은 짧게, 가까운 곳은 길게
      const longOne = Math.random() > K.shortShare, LR = longOne ? K.longLen : K.shortLen;
      const len = lerp(LR[0], LR[1], Math.random()) * clamp(1.35 - d / 40, 0.5, 1.3);
      const n = Math.max(3, Math.round(len / K.stepLen)), off = deg((Math.random() * 2 - 1) * K.dirSpread), pts = [[x, y]];
      for (let s = 0; s < n; s++) { const a = flowAvoid(x, y, S.time, off); x += Math.cos(a) * K.stepLen; y += Math.sin(a) * K.stepLen; pts.push([x, y]); }
      Object.assign(sl, { on: true, pts, t: 0, life: lerp(K.life[0], K.life[1], Math.random()), a: lerp(K.alpha[0], K.alpha[1], Math.random()),
        off, spd: lerp(K.speed[0], K.speed[1], Math.random()) });
      return;
    }
    sl.on = false;
  }
  function stepStreams(dt) {
    updateObstacles();
    const K = WC().streams, lim = Math.max(10, Math.round(K.max * S.quality));
    while (S.streams.length < K.max) S.streams.push({ on: false, t: 0, life: 0 });
    for (let i = 0; i < S.streams.length; i++) {
      const sl = S.streams[i];
      if (i >= lim) { sl.on = false; continue; }
      if (!sl.on || (sl.t += dt) >= sl.life) { if (Math.random() < 0.05 || !sl.on && S.time < 0.1) spawnStream(sl); else sl.on = false; continue; }
      const a = flowAvoid(sl.pts[0][0], sl.pts[0][1], S.time, sl.off), mx = Math.cos(a) * sl.spd * dt, my = Math.sin(a) * sl.spd * dt;
      for (const q of sl.pts) { q[0] += mx; q[1] += my; }
    }
    // ③ 미세 반짝
    const G = WC().glints;
    S.glints = S.glints || [];
    S.glintAcc = (S.glintAcc || 0) + G.rate * S.quality * dt;
    while (S.glintAcc >= 1) {
      S.glintAcc--;
      if (S.glints.length >= G.max) S.glints.shift();
      const d = lerp(G.depth[0], G.depth[1], Math.random()), lat = (Math.random() * 2 - 1) * d * W / (2 * rig.f);
      const x = rig.cx + rig.F[0] * d + rig.R[0] * lat, y = rig.cy + rig.F[1] * d + rig.R[1] * lat;
      if (floeAt(x, y) || islandAt(x, y)) continue;
      S.glints.push({ x, y, t: 0, a: lerp(G.alpha[0], G.alpha[1], Math.random()), dash: Math.random() < 0.5, ang: flowAng(x, y, S.time) });
    }
    S.glints = S.glints.filter((q) => (q.t += dt) < G.life);
  }
  function drawStreams() {
    const K = WC().streams;
    ctx.lineCap = 'round';
    for (const sl of S.streams) {
      if (!sl.on) continue;
      const u0 = clamp(sl.t / sl.life, 0, 1), env = smooth(0, 0.3, u0) * (1 - smooth(0.7, 1, u0));   // smoothstep 으로 나타났다 사라짐
      const sp = [];
      let ok = true, dsum = 0;
      for (const [x, y] of sl.pts) { const c = camSpace(x, y, 0); if (c[1] < rig.near + 0.5) { ok = false; break; } sp.push(toScreen(c)); dsum += c[1]; }
      if (!ok || sp.length < 2) continue;
      const d = dsum / sp.length, a = sl.a * env * (1 - fogAt(d));
      if (a < 0.004) continue;
      const w = clamp(K.width * pxPerUnit(d) / 110, 0.3, K.width * 1.6), gap = K.pairGap * clamp(pxPerUnit(d) / 110, 0.4, 1.2);
      // 양 끝이 가늘어지도록 선을 4토막으로 나눠 굵기를 달리함 (토막마다 한 번에 그려 가볍게)
      const n = sp.length - 1, parts = 4;
      ctx.lineJoin = 'round';
      for (let pIdx = 0; pIdx < parts; pIdx++) {
        const k0 = Math.floor(pIdx * n / parts), k1 = Math.floor((pIdx + 1) * n / parts);
        if (k1 <= k0) continue;
        const u = (pIdx + 0.5) / parts, lw = Math.max(0.25, w * Math.sin(Math.PI * u));
        let nx = -(sp[k1][1] - sp[k0][1]), ny = sp[k1][0] - sp[k0][0]; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
        if (nx + ny > 0) { nx = -nx; ny = -ny; }            // 밝은 선은 왼쪽 위(빛) 쪽에 붙임
        ctx.lineWidth = lw; ctx.strokeStyle = `rgba(${COL.water},${(((a * (K.darkMul ?? 1))) * WLA).toFixed(3)})`;
        ctx.beginPath(); ctx.moveTo(sp[k0][0], sp[k0][1]); for (let k = k0 + 1; k <= k1; k++) ctx.lineTo(sp[k][0], sp[k][1]); ctx.stroke();
        ctx.lineWidth = lw * 0.9; ctx.strokeStyle = `rgba(${rgbS(PAL.pairDark)},${Math.min(PAL.pairDarkAlpha, a * K.pairAlpha * 3).toFixed(3)})`;   // 밝은 선 옆 어두운 짝
        ctx.beginPath(); ctx.moveTo(sp[k0][0] + nx * gap, sp[k0][1] + ny * gap); for (let k = k0 + 1; k <= k1; k++) ctx.lineTo(sp[k][0] + nx * gap, sp[k][1] + ny * gap); ctx.stroke();
      }
    }
    // 빙하 하류 쪽 작은 소용돌이 곡선 1~2개
    for (const f of activeFloes()) {
      const fa = flowAng(f.x, f.y, S.time), fx = Math.cos(fa), fy = Math.sin(fa), seed = (f.cand.seed % 997) / 997;
      for (let e = 0; e < 2; e++) {
        const side = e ? 1 : -1, cx = f.x + fx * f.R * 1.25 - fy * f.R * 0.45 * side, cy = f.y + fy * f.R * 1.25 + fx * f.R * 0.45 * side;
        const c0 = camSpace(cx, cy, 0); if (c0[1] < rig.near + 0.5) continue;
        const life = 4, u = ((S.time / life + seed + e * 0.5) % 1), a = K.eddyAlpha * Math.sin(Math.PI * u) * (1 - fogAt(c0[1]));
        if (a < 0.004) continue;
        const pts = [], rr0 = f.R * 0.28;
        for (let i = 0; i <= 12; i++) {
          const v = i / 12, th = seed * 6.28 + side * (v * 4.4 + S.time * 0.5), rr = rr0 * (0.35 + 0.65 * (1 - v)) * (0.7 + 0.3 * u);
          const c = camSpace(cx + Math.cos(th) * rr, cy + Math.sin(th) * rr, 0); if (c[1] > rig.near) pts.push(toScreen(c));
        }
        if (pts.length < 2) continue;
        ctx.lineWidth = clamp(pxPerUnit(c0[1]) / 110, 0.4, 1.4); ctx.strokeStyle = `rgba(${COL.water},${((a) * WLA).toFixed(3)})`;
        ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke();
      }
    }
    // ③ 미세 반짝: 작은 흰 점·짧은 선 조각
    const G = WC().glints;
    for (const q of S.glints || []) {
      const c = camSpace(q.x, q.y, 0); if (c[1] < rig.near + 0.5) continue;
      const [sx, sy] = toScreen(c), a = q.a * Math.sin(Math.PI * q.t / G.life) * (1 - fogAt(c[1])), s = clamp(pxPerUnit(c[1]) / 110, 0.4, 1.4);
      ctx.strokeStyle = ctx.fillStyle = `rgba(255,255,255,${a.toFixed(3)})`;
      if (q.dash) {
        const L = 4 * s, dx = Math.cos(q.ang + cam.yaw) * L, dy = Math.sin(q.ang + cam.yaw) * L * Math.max(0.05, rig.sp);
        ctx.lineWidth = 1 * s; ctx.beginPath(); ctx.moveTo(sx - dx, sy - dy); ctx.lineTo(sx + dx, sy + dy); ctx.stroke();
      } else { ctx.beginPath(); ctx.arc(sx, sy, 1.1 * s, 0, Math.PI * 2); ctx.fill(); }
    }
  }

  // ① 너울: 화면 폭 30~60% 길이의 아주 옅은 명암 띠가 8~14초 주기로 천천히 지나감
  function drawSwell() {
    const SW = WC().swell;
    if (!S.swell) { const r = rng(321); S.swell = Array.from({ length: SW.count }, (_, i) => ({ ph: r(), per: lerp(SW.period[0], SW.period[1], r()), w: lerp(SW.width[0], SW.width[1], r()), a: lerp(SW.alpha[0], SW.alpha[1], r()), d: 4 + i * 7 + r() * 5, lat: (r() - 0.5) * 0.8 })); }
    const dir = flowAng(cam.x, cam.y, S.time * 0.2);
    for (const b of S.swell) {
      const u = ((S.time / b.per + b.ph) % 1 + 1) % 1, env = Math.sin(Math.PI * u);
      const d = b.d + (u - 0.5) * SW.travel * 0.6;
      const cx = rig.cx + rig.F[0] * d + rig.R[0] * b.lat * d, cy = rig.cy + rig.F[1] * d + rig.R[1] * b.lat * d;
      const c = camSpace(cx, cy, 0); if (c[1] < rig.near + 1) continue;
      const halfL = b.w * W / 2, [sx, sy] = toScreen(c), th = clamp(SW.thick * pxPerUnit(c[1]), 2, 40) * Math.max(0.08, rig.sp);
      const a = b.a * env * (1 - fogAt(c[1]));
      if (a < 0.003) continue;
      const tilt = Math.sin(dir) * 0.15;
      for (const [col, off, k] of [[rgbS(PAL.pairDark), 0, 2.2], [COL.water, -th * 0.6, 1.1]]) {   // 어두운 띠 + 그 위 밝은 띠
        const gr = ctx.createLinearGradient(sx - halfL, 0, sx + halfL, 0);
        gr.addColorStop(0, `rgba(${col},0)`); gr.addColorStop(0.5, `rgba(${col},${Math.min(1, a * k).toFixed(3)})`); gr.addColorStop(1, `rgba(${col},0)`);
        ctx.strokeStyle = gr; ctx.lineWidth = th; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(sx - halfL, sy + off + halfL * tilt); ctx.quadraticCurveTo(sx, sy + off - th * 0.4, sx + halfL, sy + off - halfL * tilt); ctx.stroke();
      }
    }
  }

  // 수면 전체 밝기: 아주 느린 노이즈로 ±4% (낮은 해상도 캔버스를 키워 덮음)
  const toneCv = document.createElement('canvas'), toneG = toneCv.getContext('2d');
  const TONE_W = (C.quality && C.quality.toneSize[0]) || 24, TONE_H = (C.quality && C.quality.toneSize[1]) || 12;
  toneCv.width = TONE_W; toneCv.height = TONE_H;
  function drawWaterTone() {
    const T = WC().tone, hz = Math.max(0, rig.horizon);
    if (!S.toneT || S.time - S.toneT > 0.25) {
      S.toneT = S.time;
      const img = toneG.createImageData(TONE_W, TONE_H), ys = cam.yaw * 3, sx = 24 / TONE_W, sy = 12 / TONE_H;
      for (let j = 0; j < TONE_H; j++) for (let i = 0; i < TONE_W; i++) {
        const n = noise2(i * sx * T.scale + ys, j * sy * T.scale * 1.6 + S.time / T.period), v = 1 + n * T.amp, k = (j * TONE_W + i) * 4;
        img.data[k] = Math.min(255, BG[0] * v); img.data[k + 1] = Math.min(255, BG[1] * v); img.data[k + 2] = Math.min(255, BG[2] * v); img.data[k + 3] = 255;
      }
      toneG.putImageData(img, 0, 0);
    }
    ctx.imageSmoothingEnabled = true; ctx.globalAlpha = 0.85;
    ctx.drawImage(toneCv, 0, hz, W, H - hz);   // (예전: hz + 4% 에서 시작 → 그 윗변이 화면을 가로지르는 선으로 보임)
    const gr = ctx.createLinearGradient(0, hz, 0, hz + H * 0.14);            // 수평선 쪽은 자연스럽게 이어지게 (윗변은 완전히 덮고 서서히)
    const hc = rgbS(PAL.skyHorizon);
    gr.addColorStop(0, `rgba(${hc},1)`); gr.addColorStop(0.15, `rgba(${hc},0.92)`); gr.addColorStop(0.5, `rgba(${hc},0.4)`); gr.addColorStop(1, `rgba(${hc},0)`);
    ctx.globalAlpha = 1; ctx.fillStyle = gr; ctx.fillRect(0, hz, W, H * 0.14);
  }

  // 빙하·펭귄 둘레: 윤곽을 따라 번지는 가는 등고선 링 2~3겹 (노이즈로 일렁이고 끊어진 호)
  // 빙하·펭귄 둘레: 선 대신 천천히 바깥으로 번지는 명암 고리 2~3겹 (빙하 모양에 맞춰 타원)
  function drawContours() {
    const K = WC().contours, t = S.time;
    const halo = (x, y, rx, ry, seed) => {
      const cc = camSpace(x, y, 0); if (cc[1] < rig.near + 0.5) return;
      const fog = fogAt(cc[1]);
      for (let k = 0; k < K.rings; k++) {
        const u = ((t / K.life + k / K.rings + seed) % 1 + 1) % 1, off = 1.05 + K.spread * (1 - Math.pow(1 - u, 2)) / Math.max(rx, 0.4);
        const a = K.alpha * 0.8 * (1 - u) * Math.min(1, u * 5) * (1 - fog);
        drawGroundImage(shadeRing, x, y, 1, 0, rx * off, ry * off, a);
      }
    };
    for (const f of activeFloes()) halo(f.x, f.y, f.rx * 1.05, f.ry * 1.05, (f.cand.seed % 1000) / 1000);
    const p = S.p;
    if (p.mode === 'water' && !p.air && Math.hypot(p.vx, p.vy) < 0.4) halo(p.x, p.y, penH() * 0.4, penH() * 0.4, 0.37);
  }


  // 물 엔진 그리기: 화면 아래쪽을 낮은 해상도로 훑어, 각 점의 수면 기울기를 밝은 면/그늘로 칠함
  const simCv = document.createElement('canvas'), simG = simCv.getContext('2d');
  let simImg = null;
  function drawSimWater() {
    const R = SIM.render, L = FIXED_LIGHT, ll = Math.hypot(L[0], L[1]) || 1;
    sim.computeShade(L[0] / ll, L[1] / ll);
    if (sim.maxShade < R.slope[0]) return;
    const lineOn = R.line.alpha > 0;
    const y0 = Math.max(0, Math.floor(rig.horizon) + 2);
    if (y0 >= H) return;
    const rr = offRes(R.resolution), w = Math.max(8, Math.ceil(W * rr)), h = Math.max(4, Math.ceil((H - y0) * rr));
    if (!simImg || simImg.width !== w || simImg.height !== h) { fitCv(simCv, w, h); simImg = simG.createImageData(w, h); }
    const LN = R.line, cr = sim.crest, lc = LN.color;
    const D = simImg.data, N = sim.N, sh = sim.shade, inv = 1 / sim.dx, lo = R.slope[0], span = 1 / R.slope[1];
    const far = SIM.size * 1.5, FGd = C.FOG.dist;
    // 빙하 둘레 (반지름 × floeLightRadius) 안에서는 밝은 면을 줄임: 격자 좌표의 타원 목록
    const fz = [], fr = R.floeLightRadius;
    for (const f of activeFloes()) fz.push([(f.x * inv) - sim.ox - 0.5, (f.y * inv) - sim.oy - 0.5, 1 / (f.rx * fr * inv), 1 / (f.ry * fr * inv)]);
    let any = false, o = 0;
    for (let j = 0; j < h; j++) {
      const sy = y0 + (j + 0.5) * (H - y0) / h, u = (rig.cy0 - sy) / rig.f;
      const hr = -rig.sp + u * rig.cp, t = hr < -1e-4 ? rig.cz / -hr : Infinity;        // 화면 줄 → 수면까지의 깊이
      if (t > far) { for (let i = 0; i < w; i++, o += 4) D[o + 3] = 0; continue; }
      const zf = (rig.cp + u * rig.sp) * t, fogK = 1 - fogAt(t, FGd);
      // 줄 양 끝의 월드 좌표 → 격자 좌표. 줄 안에서는 직선으로 변함
      const xl = -W / 2 / rig.f * t, xs = W / rig.f * t / w;
      let gx = ((rig.cx + rig.F[0] * zf + rig.R[0] * (xl + xs * 0.5)) * inv) - sim.ox - 0.5, gy = ((rig.cy + rig.F[1] * zf + rig.R[1] * (xl + xs * 0.5)) * inv) - sim.oy - 0.5;
      const dgx = rig.R[0] * xs * inv, dgy = rig.R[1] * xs * inv;
      for (let i = 0; i < w; i++, o += 4, gx += dgx, gy += dgy) {
        if (gx < 0 || gy < 0 || gx >= N - 1 || gy >= N - 1) { D[o + 3] = 0; continue; }
        const ci = gx | 0, cj = gy | 0, fx = gx - ci, fy = gy - cj, q = cj * N + ci;
        const s = (sh[q] * (1 - fx) + sh[q + 1] * fx) * (1 - fy) + (sh[q + N] * (1 - fx) + sh[q + N + 1] * fx) * fy;
        let k = (s < 0 ? -s : s) - lo;
        // 물마루 흰 선: 명암 위에 얹음 (더 진한 쪽을 씀)
        const ln = lineOn ? ((cr[q] * (1 - fx) + cr[q + 1] * fx) * (1 - fy) + (cr[q + N] * (1 - fx) + cr[q + N + 1] * fx) * fy) * LN.alpha * fogK : 0;
        if (k <= 0) { if (ln > 0.01) { D[o] = lc[0]; D[o + 1] = lc[1]; D[o + 2] = lc[2]; D[o + 3] = 255 * ln; any = true; } else D[o + 3] = 0; continue; }
        k = (1 - Math.exp(-k * span)) * fogK;                                // 잔물결도 보이고 큰 물결은 과하지 않게
        const c = s > 0 ? R.light : R.dark;
        let la = R.lightAlpha;
        if (s > 0) for (const z of fz) { const ux = (gx - z[0]) * z[2], uy = (gy - z[1]) * z[3], q2 = ux * ux + uy * uy; if (q2 < 1.4) { la *= 1 - (1 - R.floeLightMul) * (1 - smooth(0.8, 1.4, q2)); break; } }
        const ka = k * (s > 0 ? la : R.darkAlpha);
        if (ln > ka) { D[o] = lc[0]; D[o + 1] = lc[1]; D[o + 2] = lc[2]; D[o + 3] = 255 * ln; }
        else { D[o] = c[0]; D[o + 1] = c[1]; D[o + 2] = c[2]; D[o + 3] = 255 * ka; }
        any = true;
      }
    }
    if (!any) return;
    simG.putImageData(simImg, 0, 0);
    ctx.imageSmoothingEnabled = true; ctx.globalAlpha = 1;
    ctx.drawImage(simCv, 0, y0, W, H - y0);
  }

  // 해안 그리기: 젖은 모래 → 모래 위 물막 → 거품을 한 장으로 합쳐 칠함 (섬 바닥 위)
  const shoreCv = document.createElement('canvas'), shoreG = shoreCv.getContext('2d');
  let shoreImg = null;
  function drawSimShore() {
    if (!sim.hasShore) return;
    const R = SIM.shore.render, RS = SIM.render;
    const y0 = Math.max(0, Math.floor(rig.horizon) + 2);
    if (y0 >= H) return;
    const rr = offRes(RS.resolution * 1.4), w = Math.max(8, Math.ceil(W * rr)), h = Math.max(4, Math.ceil((H - y0) * rr));
    if (!shoreImg || shoreImg.width !== w || shoreImg.height !== h) { fitCv(shoreCv, w, h); shoreImg = shoreG.createImageData(w, h); }
    const D = shoreImg.data, N = sim.N, inv = 1 / sim.dx, F = sim.foam, Wt = sim.wet, Fm = sim.film, K = sim.k;
    const far = SIM.size * 1.5, FGd = C.FOG.dist, eC = 1 / SIM.edgeCells, ls = R.laceScale, l0 = R.lace[0], l1 = 1 / (R.lace[1] - R.lace[0]);
    const wc = R.wetColor, fc = R.filmColor, mc = R.foamColor, fref = 1 / R.filmRef;
    let any = false, o = 0;
    for (let j = 0; j < h; j++) {
      const sy = y0 + (j + 0.5) * (H - y0) / h, u = (rig.cy0 - sy) / rig.f;
      const hr = -rig.sp + u * rig.cp, t = hr < -1e-4 ? rig.cz / -hr : Infinity;
      if (t > far) { for (let i = 0; i < w; i++, o += 4) D[o + 3] = 0; continue; }
      const zf = (rig.cp + u * rig.sp) * t, fogK = 1 - fogAt(t, FGd);
      const xl = -W / 2 / rig.f * t, xs = W / rig.f * t / w;
      let gx = ((rig.cx + rig.F[0] * zf + rig.R[0] * (xl + xs * 0.5)) * inv) - sim.ox - 0.5, gy = ((rig.cy + rig.F[1] * zf + rig.R[1] * (xl + xs * 0.5)) * inv) - sim.oy - 0.5;
      const dgx = rig.R[0] * xs * inv, dgy = rig.R[1] * xs * inv;
      for (let i = 0; i < w; i++, o += 4, gx += dgx, gy += dgy) {
        if (gx < 0 || gy < 0 || gx >= N - 1 || gy >= N - 1) { D[o + 3] = 0; continue; }
        const ci = gx | 0, cj = gy | 0, q = cj * N + ci;
        if (K[q] >= 0.999 && K[q + 1] >= 0.999 && K[q + N] >= 0.999) { D[o + 3] = 0; continue; }   // 깊은 바다는 건너뜀
        const fx = gx - ci, fy = gy - cj, w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        const fade = Math.min(1, Math.min(gx, gy, N - 1 - gx, N - 1 - gy) * eC) * fogK;
        const wet = (Wt[q] * w00 + Wt[q + 1] * w10 + Wt[q + N] * w01 + Wt[q + N + 1] * w11);
        const film = (Fm[q] * w00 + Fm[q + 1] * w10 + Fm[q + N] * w01 + Fm[q + N + 1] * w11);
        let foam = (F[q] * w00 + F[q + 1] * w10 + F[q + N] * w01 + F[q + N + 1] * w11);
        // 아래부터: 젖은 모래 → 물막 → 거품 (알파 합성)
        let a = wet * wet * R.wetAlpha, cr = wc[0], cg = wc[1], cb = wc[2];
        if (film > 0) {
          const fa = (1 - Math.exp(-film * fref)) * R.filmAlpha, na = fa + a * (1 - fa);
          if (na > 0) { const kb = a * (1 - fa) / na, kt = fa / na; cr = fc[0] * kt + cr * kb; cg = fc[1] * kt + cg * kb; cb = fc[2] * kt + cb * kb; a = na; }
        }
        if (foam > 0.02) {
          const wxp = (gx + sim.ox) * sim.dx, wyp = (gy + sim.oy) * sim.dx;
          const nz = 0.5 + 0.5 * (0.65 * noise2(wxp * ls, wyp * ls) + 0.35 * noise2(wxp * ls * 2.7 + 9, wyp * ls * 2.7));   // 레이스 무늬
          let fk = (foam * (0.45 + 0.9 * nz) - l0) * l1;
          if (fk > 0) {
            if (fk > 1) fk = 1;
            const fa = fk * fk * (3 - 2 * fk) * R.foamAlpha, na = fa + a * (1 - fa), kb = a * (1 - fa) / na, kt = fa / na;
            cr = mc[0] * kt + cr * kb; cg = mc[1] * kt + cg * kb; cb = mc[2] * kt + cb * kb; a = na;
          }
        }
        a *= fade;
        if (a < 0.004) { D[o + 3] = 0; continue; }
        D[o] = cr; D[o + 1] = cg; D[o + 2] = cb; D[o + 3] = 255 * a;
        any = true;
      }
    }
    if (!any) return;
    shoreG.putImageData(shoreImg, 0, 0);
    ctx.imageSmoothingEnabled = true; ctx.globalAlpha = 1;
    ctx.drawImage(shoreCv, 0, y0, W, H - y0);
  }

  function drawWater() {
    if (sim) drawSimWater();
    const K = WC().curve;
    ctx.lineCap = 'round';
    // 얕은 물 걸음 파문: 선이 아닌 부드러운 명암 고리
    { const SR = P.water.stepRipple, spr = getRingSprite();
      for (const q of S.softRipples) { const k = q.t / SR.life; groundSprite(spr, q.x, q.y, SR.radius * (0.4 + 0.8 * (1 - Math.pow(1 - k, 2))), SR.alpha * (1 - k) * Math.min(1, k * 10)); }
      ctx.globalAlpha = 1; }
    // 원형 파문: 선 링이 아닌 명암 고리가 차례로 퍼짐 (3~6겹, ease-out)
    const RP = WC().ripple;
    for (const r of S.ripples) {
      for (let j = 0; j < RP.rings; j++) {
        const tj = r.t - j * RP.ringGap;
        if (tj <= 0 || tj >= r.life) continue;
        const k = tj / r.life, rad = r.maxR * (1 - Math.pow(1 - k, 3)) * (1 - 0.6 * j / RP.rings);
        const a = r.alpha * Math.min(1, tj / RP.fadeIn) * Math.pow(1 - k, 1.6) * (1 - 0.35 * j / RP.rings) * 0.9;
        const wob = 1 + RP.wobble * noise1(r.ph + j * 3 + tj * 0.5);
        const cc = camSpace(r.x, r.y, 0);
        if (cc[1] < rig.near + 0.3 || rad < 0.03) continue;
        drawGroundImage(shadeRing, r.x, r.y, Math.cos(r.ph), Math.sin(r.ph), rad * wob, rad / wob, a * (1 - fogAt(cc[1])) * (1 - smooth(RP.bigFade ? RP.bigFade[0] : 99, RP.bigFade ? RP.bigFade[1] : 100, rad)));   // 큰 고리는 납작하게 눌려 긴 선으로 보이므로 옅게
      }
    }
    // 헤엄: 앞쪽 밝은 물 덩어리, 양옆·뒤 어두운 골, 뒤로 길쭉한 얼룩 (명암 면, pitch 에 맞게 납작)
    { const SS = WC().swimShade, p = S.p;
      for (const q of S.swimShade) {
        const k = q.t / SS.life, s = lerp(SS.scale[0], SS.scale[1], 1 - Math.pow(1 - k, 2)), cc = camSpace(q.x, q.y, 0);
        if (cc[1] < rig.near + 0.3) continue;
        const fade = Math.pow(1 - k, 1.4) * Math.min(1, q.t * 8) * (1 - fogAt(cc[1]));
        drawGroundImage(q.bright ? shadeBright : shadeDark, q.x, q.y, q.hx, q.hy, s * 0.5 * SS.length * 0.5, s * 0.35, (q.bright ? SS.brightAlpha : SS.darkAlpha) * fade, 0, 0, true);
      }
      if (p.mode === 'water' && !p.air && p.depth === 'deep') {
        const sp = Math.hypot(p.vx, p.vy), m = clamp(sp / P.penguin.maxSpeed.water, 0, 1);
        if (m > 0.05) {
          const hx = p.vx / sp, hy = p.vy / sp, r0 = penH() * 0.42;
          drawGroundImage(shadeBright, p.x + hx * r0, p.y + hy * r0, hx, hy, r0 * 0.9, r0 * 1.1, SS.brightAlpha * 1.4 * m, 0, 0, true);            // 앞쪽 밝은 물 덩어리
          for (const sd of [1, -1]) drawGroundImage(shadeDark, p.x - hy * r0 * sd * 1.1 - hx * r0 * 0.3, p.y + hx * r0 * sd * 1.1 - hy * r0 * 0.3, hx, hy, r0 * 1.2, r0 * 0.45, SS.darkAlpha * 1.3 * m, 0, 0, true);   // 양옆 골
          drawGroundImage(shadeDark, p.x - hx * r0 * 1.6, p.y - hy * r0 * 1.6, hx, hy, r0 * 1.3, r0 * 0.6, SS.darkAlpha * m, 0, 0, true);     // 뒤 골
        }
      }
    }
    // 와류: 둥글게 말려 드는 작은 호
    for (const v of S.vortex) {
      const k = v.t / K.vortex.life, a = v.a * Math.sin(Math.PI * Math.min(1, k * 1.2)) * (1 - k);
      const cc = camSpace(v.x, v.y, 0);
      if (a < 0.004 || cc[1] < rig.near + 0.3) continue;
      const pts = [];
      for (let i = 0; i <= 10; i++) {
        const u = i / 10, th = v.ph + v.dir * (u * 4.2 + v.t * 2.2), rr = v.r * (0.45 + 0.55 * k) * (1 - 0.55 * u);
        const cs = camSpace(v.x + Math.cos(th) * rr, v.y + Math.sin(th) * rr, 0);
        if (cs[1] > rig.near) pts.push(toScreen(cs));
      }
      if (pts.length < 2) continue;
      ctx.lineWidth = clamp(pxPerUnit(cc[1]) * 0.022, 0.6, 2.2);
      ctx.strokeStyle = `rgba(${COL.water},${(((a * (1 - fogAt(cc[1])))) * WLA).toFixed(3)})`;
      ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // V자 항적: 방출점을 중심으로 퍼지는 얇은 호. 반지름 = 진행거리 × tan(반각) → 팔이 반각 19°
    const Wk = WC().wake, tanA = Math.tan(deg(Wk.halfAngleDeg));
    ctx.lineCap = 'round';
    for (const w of S.wake) {
      if (!w.on) continue;
      const k = w.t / Wk.life, a = w.alpha * Math.pow(1 - k, 1.4) * Math.min(1, w.t * 10);
      if (a < 0.004) continue;
      const rad = w.r0 + w.t * w.speed * tanA, fw = forwardness(Math.cos(w.ang), Math.sin(w.ang));
      for (const sd of [1, -1]) {
        const c0 = w.ang + sd * (Math.PI / 2 + 0.18);
        const pts = [];
        let dsum = 0;
        for (let i = 0; i <= 6; i++) {                       // 카메라 바로 앞에서 잘린 부분만 빼고 그림
          // 바깥(뒤)쪽 끝으로 갈수록 뒤로 살짝 휘는 곡선 호
          const u = i / 6, th = c0 - w.span / 2 + w.span * u + sd * K.wakeBend * u * u * (0.5 + k);
          const rr = rad * (1 + 0.08 * Math.sin(u * 3.1 + w.t * 1.5));
          const cs = camSpace(w.x + Math.cos(th) * rr, w.y + Math.sin(th) * rr, 0);
          if (cs[1] < rig.near) continue;
          pts.push(toScreen(cs)); dsum += cs[1];
        }
        if (pts.length < 2) continue;
        const d = dsum / pts.length, aa = a * (1 - fogAt(d));
        if (aa < 0.004) continue;
        // 가까울수록·앞으로 나아갈수록 굵게 (낮은 시점에서 전진이 잘 보이도록)
        ctx.lineWidth = Wk.lineWidth * clamp(pxPerUnit(d) / 45, 0.6, 2.4) * (1 + 0.5 * fw);
        ctx.strokeStyle = `rgba(${COL.water},${((aa) * WLA).toFixed(3)})`;
        ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke();
      }
    }
  }

  // 선체 뒤로 흐르는 가는 흐름선 (2~3줄). 앞으로 나아갈 때 더 길게
  function drawFlowLines(x, y, dir, speed, maxSp, halfW, rear, dy) {
    const F = WC().flowLines, s = clamp(speed / maxSp, 0, 1);
    if (s < 0.08 || F.count < 1) return;
    const fw = forwardness(dir[0], dir[1]);
    const len = speed * F.lengthSec * (1 + 0.8 * fw), px = -dir[1], py = dir[0];
    ctx.lineCap = 'round';
    for (let i = 0; i < F.count; i++) {
      const o = F.count === 1 ? 0 : (i / (F.count - 1) - 0.5) * 2 * halfW * 0.7;
      const shimmer = Math.sin(S.time * 3 + i * 1.7) * 0.08;
      const bx = x - dir[0] * rear + px * o, by = y - dir[1] * rear + py * o;
      const l = len * (0.75 + 0.25 * Math.sin(S.time * 1.3 + i));
      for (let seg = 0; seg < 3; seg++) {
        const t0 = seg / 3, t1 = (seg + 1) / 3;
        const c0 = camSpace(bx - dir[0] * l * t0 + px * shimmer * t0, by - dir[1] * l * t0 + py * shimmer * t0, 0);
        const c1 = camSpace(bx - dir[0] * l * t1 + px * shimmer * t1, by - dir[1] * l * t1 + py * shimmer * t1, 0);
        if (c0[1] < rig.near || c1[1] < rig.near) continue;
        const [x0, y0] = toScreen(c0), [x1, y1] = toScreen(c1);
        ctx.lineWidth = clamp(pxPerUnit(c0[1]) / 60, 0.7, 2) * (1 + 0.4 * fw);
        ctx.strokeStyle = `rgba(${COL.water},${(((F.alpha * (1 + fw) * s * (1 - t0) * (1 - fogAt(c0[1])))) * WLA).toFixed(3)})`;
        ctx.beginPath(); ctx.moveTo(x0, y0 + dy * 0.3); ctx.lineTo(x1, y1 + dy * 0.3); ctx.stroke();
      }
    }
  }

  const FLOE_SIDE_RGB = PAL.floe.side, FLOE_SUNK_RGB = PAL.floe.sunk, FLOE_SHADOW_RGB = PAL.floe.glow;   // '그림자' 자리는 옅은 반사광
  // 빛 방향: 화면 왼쪽 위에서 (월드 기준 단위 벡터)
  function lightDir() { return FIXED_LIGHT; }              // 빛은 월드에 고정 (시작 시선의 왼쪽 위)
  // 고정된 빛(시작 시선의 왼쪽 위)으로 윗면 면 음영을 칠하고, 작게 그렸다 키워 경계를 흐린 텍스처 (빙하마다 한 번)
  const topCv = document.createElement('canvas'), topG = topCv.getContext('2d');
  function floeAlpha(f) { return f === S.p.floe ? 1 : clamp((S.time - f.born) / IF.fadeInTime, 0, 1); }
  // 빙하 윤곽 샘플(cover.samples 개)에서 수면 높이를 읽어 꼭짓점마다 수면선 높이(월드)로. 양수 = 물이 올라와 옆면을 가림
  function floeWaterline(f, topZ) {
    const n = f.shape.length, out = new Float32Array(n);
    if (!sim) return out;
    const CV = SIM.cover, m = CV.samples, hs = new Float32Array(m), capW = coverCapW();
    for (let k = 0; k < m; k++) { const an = k / m * Math.PI * 2; hs[k] = sim.sample(f.x + Math.cos(an) * f.rx * 1.05, f.y + Math.sin(an) * f.ry * 1.05) * CV.gain; }
    for (let i = 0; i < n; i++) {
      const [x, y] = f.shape[i], u = ((Math.atan2(y / f.ry, x / f.rx) / (Math.PI * 2)) % 1 + 1) % 1 * m, k0 = Math.floor(u) % m, k1 = (k0 + 1) % m, t = u - Math.floor(u);
      const cap = Math.min(capW, Math.max(0, topZ(i)) * CV.sideFrac);
      out[i] = clamp(hs[k0] * (1 - t) + hs[k1] * t, -cap, cap);
    }
    return out;
  }
  // 가림 최대 폭(월드): 펭귄 거리에서 maxPx 가 되는 길이 → 멀리 있는 것은 원근만큼 작게 보임
  const coverCapW = () => SIM.cover.maxPx / pxPerUnit(Math.max(rig.near, camSpace(S.p.x, S.p.y, 0)[1]));

  // 빙하: 물에 반쯤 잠긴 덩어리. 접촉 그림자 → 잠긴 몸(아래로 옅어짐) → 수면 위 옆면 → 수면 흰 링 → 윗면(그라데이션·면 분할선)
  const floeHalo = (() => { const FF = C.FOG.floe, col = (FF ? FF.color : [28, 35, 45]).join(','); return makeSprite([[0, `rgba(${col},0.9)`], [0.4, `rgba(${col},0.6)`], [0.7, `rgba(${col},0.22)`], [1, `rgba(${col},0)`]]); })();
  const maskCv = document.createElement('canvas'), maskG = maskCv.getContext('2d');
  const floeCv = document.createElement('canvas'), floeG = floeCv.getContext('2d');
  const penSmall = document.createElement('canvas'), belowCv = document.createElement('canvas'), belowG = belowCv.getContext('2d'), maskCv2 = document.createElement('canvas');
  let floeImg = null, floeSrc = null; const LC = document.createElement('canvas'), reflCv = document.createElement('canvas'), reflG = reflCv.getContext('2d');
  function drawFloeArt(f, d) {   // 원화 빙하: 수면선은 빙하 둘레를 따라 둥글게 (앞쪽 호), 그 아래는 수면에 비친 모습 (옅게 아래로 사라짐). 먼 것은 안개색
    const FA = C.FLOE_ART, D = window.FLOE_ART; if (!floeImg) { floeImg = new Image(); floeImg.src = D.img; }
    if (!floeImg.complete || !floeImg.naturalWidth) return;
    if (!floeSrc || floeSrc.sat !== FA.saturation) {   // 채도 낮춘 원화 (한 번만)
      const cv = document.createElement('canvas'); cv.width = floeImg.naturalWidth; cv.height = floeImg.naturalHeight; const g2 = cv.getContext('2d'); g2.drawImage(floeImg, 0, 0);
      const id = g2.getImageData(0, 0, cv.width, cv.height), dd = id.data, k = FA.saturation;
      for (let i = 0; i < dd.length; i += 4) { const l = dd[i] * 0.3 + dd[i + 1] * 0.59 + dd[i + 2] * 0.11; dd[i] = l + (dd[i] - l) * k; dd[i + 1] = l + (dd[i + 1] - l) * k; dd[i + 2] = l + (dd[i + 2] - l) * k; }
      g2.putImageData(id, 0, 0); floeSrc = cv; floeSrc.sat = k;
      const bf = FA.belowBlur, sw = Math.max(1, Math.round(cv.width * bf)), sh = Math.max(1, Math.round(cv.height * bf)), t1 = document.createElement('canvas'); t1.width = sw; t1.height = sh;   // 흐린 사본 (물속·비침용)
      const tg = t1.getContext('2d'); tg.imageSmoothingEnabled = true; tg.drawImage(cv, 0, 0, sw, sh);
      const t2 = document.createElement('canvas'); t2.width = cv.width; t2.height = cv.height; const g3 = t2.getContext('2d'); g3.imageSmoothingEnabled = true; g3.drawImage(t1, 0, 0, cv.width, cv.height); floeSrc.blur = t2;
    }
    const IMG = floeSrc;
    const A = f.art, sp = A.sp, [rx, ry, rw, rh] = sp.r, a = floeAlpha(f), hm = A.A.heightMul ?? 1;
    const c = camSpace(f.x, f.y, 0); if (c[1] < rig.near) return;
    const [sx, sy0] = toScreen(c), sy = sy0 + floeOffset(f), ppu = pxPerUnit(c[1]);
    const w = A.hw * 2 * ppu, scl = w / sp.w, h = sp.h * scl * hm, wl = sp.wl * scl * hm;
    const bulge = Math.max(A.dep * ppu * Math.max(0.05, rig.sp), w * FA.waterBulge);   // 앞쪽 호가 수면선 아래로 내려오는 정도 (발판 깊이의 원근 + 최소값)
    const refl = wl * FA.reflectLength;                        // 비친 모습 길이
    const FF = C.FOG.floe, fog = FF ? FF.max * smooth(FF.start, FF.end, d) : fogAt(d);
    const ow = w, oh = wl + bulge + refl + 2, pw = Math.ceil(ow * DPR) + 2, ph = Math.ceil(oh * DPR) + 2;
    if (floeCv.width < pw || floeCv.height < ph) { floeCv.width = Math.max(floeCv.width, pw); floeCv.height = Math.max(floeCv.height, ph); }
    const G = floeG; G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'source-over'; G.globalAlpha = 1; G.clearRect(0, 0, pw, ph);
    G.setTransform(DPR, 0, 0, DPR, 0, 0); G.imageSmoothingEnabled = true;
    // 수면선: 가운데가 bulge 만큼 아래로 둥근 호 (빙하 바닥 타원의 앞쪽)
    if (!sp.span) { const T = sp.top, B = sp.bot, n = T.length; let l = 0, r = n - 1; while (l < n && !(T[l] > 0 && B[l] > 0)) l++; while (r > 0 && !(T[r] > 0 && B[r] > 0)) r--; sp.span = [l / n, (r + 1) / n]; }   // 수면선 높이에서 빙하가 차지하는 폭
    const xL = sp.span[0] * ow, xR = sp.span[1] * ow;
    const WW = FA.waterWave, wph = f.ph ? f.ph[0] : 0, tt = S.time;   // 수면선: 둥근 호 + 일렁이는 굴곡 (실제 바다처럼)
    const N = 48, curve = [[0, wl]]; for (let k = 0; k <= N; k++) { const xn = k / N * 2 - 1, env = Math.sqrt(Math.max(0, 1 - xn * xn));
      const wave = Math.sin(xn * WW.freq[0] * Math.PI + tt * WW.speed[0] + wph) * 0.6 + Math.sin(xn * WW.freq[1] * Math.PI - tt * WW.speed[1] + wph * 2.3) * 0.4;
      const lap = Math.sin(tt * WW.lapSpeed + wph + xn * 1.3) * WW.lap * wl;   // 파도가 빙하에 찰랑: 수면선이 위아래로
      curve.push([xL + (xn + 1) / 2 * (xR - xL), wl + bulge * (env + WW.amp * wave * (0.35 + 0.65 * env)) - lap * env]); } curve.push([ow, wl]);
    const NC = curve.length - 1;
    const pathAbove = () => { G.beginPath(); G.moveTo(0, -1); G.lineTo(ow, -1); for (let k = NC; k >= 0; k--) G.lineTo(curve[k][0], curve[k][1]); G.closePath(); };
    const pathBelow = () => { G.beginPath(); G.moveTo(0, oh + 1); G.lineTo(ow, oh + 1); for (let k = NC; k >= 0; k--) G.lineTo(curve[k][0], curve[k][1]); G.closePath(); };
    // ① 물 위 부분
    G.drawImage(IMG, rx, ry, rw, rh, 0, 0, ow, h);   // 자르지 않고 그림 전체 (물속 부분은 아래에서 깊어질수록 사라지게)
    { G.save(); pathBelow(); G.clip(); G.clearRect(0, wl - 2, ow, oh); G.drawImage(IMG.blur, rx, ry, rw, rh, 0, 0, ow, h); G.globalCompositeOperation = 'source-atop';   // 물속: 흐린 그림으로 바꾸고, 바다색으로 물들고
      const gt = G.createLinearGradient(0, wl, 0, wl + bulge + FA.sinkFade * wl); gt.addColorStop(0, `rgba(${FA.sinkColor.join(',')},${FA.sinkTint[0]})`); gt.addColorStop(1, `rgba(${FA.sinkColor.join(',')},${FA.sinkTint[1]})`);
      G.fillStyle = gt; G.fillRect(0, wl - 2, ow, oh); G.globalCompositeOperation = 'destination-out';   // 깊어질수록 안 보이게
      const gd = G.createLinearGradient(0, wl, 0, wl + bulge + FA.sinkFade * wl); gd.addColorStop(0, `rgba(0,0,0,${1 - FA.sinkAlpha})`); gd.addColorStop(1, 'rgba(0,0,0,1)');
      G.fillStyle = gd; G.fillRect(0, wl - 2, ow, oh); G.restore(); }
    if (FA.wet) {   // 물이 찰랑여 젖은 띠: 수면선 바로 위가 살짝 어둡게 (위아래로 움직임)
      G.save(); G.globalCompositeOperation = 'source-atop'; const wh = wl * FA.wet.height * (1 + 0.5 * Math.sin(tt * WW.lapSpeed + wph));
      G.beginPath(); G.moveTo(curve[0][0], curve[0][1] - wh); for (const [x, y] of curve) G.lineTo(x, y - wh); for (let q = curve.length - 1; q >= 0; q--) G.lineTo(curve[q][0], curve[q][1] + 1); G.closePath();
      const gw = G.createLinearGradient(0, wl - wh, 0, wl + bulge); gw.addColorStop(0, 'rgba(8,14,22,0)'); gw.addColorStop(1, `rgba(8,14,22,${FA.wet.alpha})`); G.fillStyle = gw; G.fill(); G.restore();
    }
    // ② 수면에 비친 모습: 물 위 부분을 수면선에서 뒤집어, 아래로 갈수록 옅게
    // ② 수면에 비친 모습: 조각마다 그 자리 수면선에서 뒤집고, 가로 물결 띠로 흔들리며 끊어지게 (참고 영상처럼)
    { const RC = reflCv, RG = reflG; if (RC.width < pw || RC.height < ph) { RC.width = Math.max(RC.width, pw); RC.height = Math.max(RC.height, ph); }
      RG.setTransform(1, 0, 0, 1, 0, 0); RG.clearRect(0, 0, RC.width, RC.height); RG.setTransform(DPR, 0, 0, DPR, 0, 0); RG.imageSmoothingEnabled = true;
      const NS = 32; for (let k = 0; k < NS; k++) {
        const x0 = k / NS * ow, x1 = (k + 1) / NS * ow, xm = (x0 + x1) / 2;
        let cy = wl; for (let q = 1; q < curve.length; q++) if (curve[q][0] >= xm) { const a2 = curve[q - 1], b2 = curve[q], tq = (xm - a2[0]) / Math.max(1e-6, b2[0] - a2[0]); cy = a2[1] + (b2[1] - a2[1]) * tq; break; }
        RG.save(); RG.beginPath(); RG.rect(x0 - 0.5, cy - 1, x1 - x0 + 1, oh); RG.clip(); RG.translate(0, cy * 2); RG.scale(1, -1);
        RG.drawImage(FA.reflectSharp ? IMG : IMG.blur, rx + rw * (x0 / ow), ry, rw * ((x1 - x0) / ow), rh * (sp.wl / sp.h), x0, cy - wl, x1 - x0, wl); RG.restore(); }
      const RF = FA.reflectRipple, rowH = Math.max(1, RF.row * DPR), y0p = Math.floor(wl * DPR), tot = ph - y0p;
      G.save(); pathBelow(); G.clip(); G.setTransform(1, 0, 0, 1, 0, 0);
      for (let y = y0p; y < ph; y += rowH) {   // 가로 띠마다 좌우로 흔들림 (아래로 갈수록 크게) + 띠마다 밝기 다르게
        const fr = (y - y0p) / Math.max(1, tot), yy = (y - y0p) / DPR;
        const dx = (Math.sin(yy * RF.freq + tt * RF.speed + wph) + 0.5 * Math.sin(yy * RF.freq * 2.7 - tt * RF.speed * 1.6)) * RF.amp * (0.25 + fr) * ow;
        const band = 1 - RF.band * (0.5 + 0.5 * Math.sin(yy * RF.freq * 0.45 + tt * RF.speed * 0.7 + wph * 3)) * fr;   // 아래로 갈수록 띠가 살짝 보임
        G.globalAlpha = FA.reflectAlpha * band; G.globalCompositeOperation = 'destination-over'; G.drawImage(RC, 0, y, pw, rowH, dx * DPR, y, pw, rowH);
      }
      G.restore(); }
    if (FA.reflectSide > 0) {   // 비친 모습 양옆 끝을 흐리게 (수면선 바로 아래부터)
      G.save(); pathBelow(); G.clip(); G.globalCompositeOperation = 'destination-out';
      const w2 = xR - xL, sf = FA.reflectSide, gx = G.createLinearGradient(xL, 0, xR, 0);
      gx.addColorStop(0, 'rgba(0,0,0,1)'); gx.addColorStop(sf, 'rgba(0,0,0,0)'); gx.addColorStop(1 - sf, 'rgba(0,0,0,0)'); gx.addColorStop(1, 'rgba(0,0,0,1)');
      G.fillStyle = gx; G.fillRect(0, wl + bulge * 0.5, xL + 1, oh); G.fillRect(xL, wl + bulge * 0.5, w2, oh); G.fillRect(xR - 1, wl + bulge * 0.5, ow - xR + 1, oh);
      G.fillStyle = '#000'; G.fillRect(0, wl + bulge * 0.5, xL, oh); G.fillRect(xR, wl + bulge * 0.5, ow - xR, oh); G.restore(); }
    G.save(); G.globalCompositeOperation = 'destination-out';
    const gf = G.createLinearGradient(0, wl, 0, wl + bulge + refl); gf.addColorStop(0, 'rgba(0,0,0,0)'); gf.addColorStop(0.15, 'rgba(0,0,0,0.25)'); gf.addColorStop(1, 'rgba(0,0,0,1)');
    G.fillStyle = gf; pathBelow(); G.fill(); G.restore();
    // 물속 부분 + 비친 모습: 흐리게 하고 양옆 끝은 옅게 (깔끔한 선이 두 줄로 보이지 않게)
    if (false) {
      const BC = belowCv, BG = belowG; if (BC.width < pw || BC.height < ph) { BC.width = Math.max(BC.width, pw); BC.height = Math.max(BC.height, ph); }
      BG.setTransform(1, 0, 0, 1, 0, 0); BG.clearRect(0, 0, BC.width, BC.height); BG.drawImage(floeCv, 0, 0);
      blurInPlace(BG, BC, pw, ph, FA.belowBlur);
      G.save(); G.setTransform(DPR, 0, 0, DPR, 0, 0); const top0 = wl + bulge * 0.7;   // 수면선 바로 아래부터 부드럽게 섞음 (빙하가 물에 닿는 선은 또렷하게)
      G.beginPath(); G.rect(0, top0, ow, oh); G.clip(); G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'destination-out'; G.fillStyle = '#000';
      G.fillRect(0, (wl + bulge * 1.3) * DPR, pw, ph); G.globalCompositeOperation = 'source-over';
      const MK = maskCv2, MG = MK.getContext('2d'); if (MK.width < pw || MK.height < ph) { MK.width = Math.max(MK.width, pw); MK.height = Math.max(MK.height, ph); }
      MG.setTransform(1, 0, 0, 1, 0, 0); MG.clearRect(0, 0, MK.width, MK.height); MG.drawImage(BC, 0, 0); MG.globalCompositeOperation = 'destination-in';
      const gy = MG.createLinearGradient(0, top0 * DPR, 0, (wl + bulge * 1.3) * DPR); gy.addColorStop(0, 'rgba(0,0,0,0)'); gy.addColorStop(1, 'rgba(0,0,0,1)'); MG.fillStyle = gy; MG.fillRect(0, 0, pw, ph);
      MG.globalCompositeOperation = 'destination-out'; const sf = FA.sideFade * ow * DPR, gx = MG.createLinearGradient(0, 0, pw, 0);
      gx.addColorStop(0, 'rgba(0,0,0,1)'); gx.addColorStop(Math.min(0.49, sf / pw), 'rgba(0,0,0,0)'); gx.addColorStop(Math.max(0.51, 1 - sf / pw), 'rgba(0,0,0,0)'); gx.addColorStop(1, 'rgba(0,0,0,1)');
      MG.fillStyle = gx; MG.fillRect(0, (wl + bulge * 0.3) * DPR, pw, ph); MG.globalCompositeOperation = 'source-over';
      G.drawImage(MK, 0, 0); G.restore();
    }
    // ③ 수면선 둘레 옅은 흰 띠 (원래 빙하의 수면 링처럼)
    G.save(); G.strokeStyle = `rgba(${FA.lineColor.join(',')},${FA.lineAlpha})`; G.lineWidth = Math.max(0.8, FA.lineWidth * ppu); G.lineCap = 'round';
    { const lg = G.createLinearGradient(xL, 0, xR, 0); lg.addColorStop(0, 'rgba(0,0,0,0)'); lg.addColorStop(0.12, 'rgba(0,0,0,1)'); lg.addColorStop(0.88, 'rgba(0,0,0,1)'); lg.addColorStop(1, 'rgba(0,0,0,0)');
      LC.width = Math.max(1, Math.ceil(ow * DPR)); LC.height = Math.max(1, Math.ceil(oh * DPR)); const L2 = LC.getContext('2d'); L2.setTransform(DPR, 0, 0, DPR, 0, 0);
      L2.strokeStyle = G.strokeStyle; L2.lineWidth = G.lineWidth; L2.lineCap = 'round'; L2.beginPath(); for (let k = 1; k < NC; k++) { const [x, y] = curve[k]; if (k === 1) L2.moveTo(x, y); else L2.lineTo(x, y); } L2.stroke();
      L2.globalCompositeOperation = 'destination-in'; L2.fillStyle = lg; L2.fillRect(0, 0, ow, oh); G.setTransform(1, 0, 0, 1, 0, 0); G.drawImage(LC, 0, 0); }   // 양끝은 옅게
    G.restore();
    // ④ 먼 배경 빙하: 흐리게 + 안개색
    if (A.A.far && FA.far) { blurInPlace(G, floeCv, pw, ph, FA.far.blur); G.save(); G.setTransform(DPR, 0, 0, DPR, 0, 0); G.globalCompositeOperation = 'source-atop'; G.fillStyle = `rgba(${rgbS(PAL.fogBand)},${FA.far.haze})`; G.fillRect(0, 0, ow, oh); G.restore(); }
    // ⑤ 안개
    if (fog > 0.01) { G.save(); G.globalCompositeOperation = 'source-atop'; G.fillStyle = mixFog([255, 255, 255], 1).replace('rgb(', 'rgba(').replace(')', `,${fog})`); G.fillRect(0, 0, ow, oh); G.restore(); }
    const tiltA = Math.atan((f.tilt.x * A.Rx + f.tilt.y * A.Ry)) * FA.tiltMul;
    const showK = A.A.far && FA.far && FA.far.showCam ? smooth(FA.far.showCam[0], FA.far.showCam[1], -cam.x) : 1;   // 먼 빙하: 그 구간에 가까워지면 안개 속에서 서서히 드러남 (첫 장면엔 안 보임)
    if (showK < 0.01) return;
    ctx.save(); ctx.globalAlpha = a * (A.A.far && FA.far ? FA.far.alpha * showK : 1); ctx.translate(sx, sy); ctx.rotate(-tiltA); ctx.imageSmoothingEnabled = true;
    ctx.drawImage(floeCv, 0, 0, pw - 2, ph - 2, -ow / 2, -wl, ow, (ph - 2) / DPR);
    ctx.restore();
  }
  function drawFloe(f, d) {
    if (f.art) { drawFloeArt(f, d); return; }
    const a = floeAlpha(f);
    if (a <= 0.01) return;
    const FF = C.FOG.floe, FL = C.floe, dy = floeOffset(f), fog = FF ? FF.max * smooth(FF.start, FF.end, d) : fogAt(d), shp = f.shape;   // pengbok: 빙하 전용 안개
    const tilt = (x, y) => f.tilt.x * x + f.tilt.y * y;
    const poly = (scale, zf, shift = dy) => projPoly(shp.map(([x, y]) => [f.x + x * scale, f.y + y * scale, zf(x * scale, y * scale)])).map(([sx, sy]) => [sx, sy + shift]);
    // 접촉 그림자 (수면, 출렁임에 반만 따라감)
    ctx.fillStyle = `rgb(${FLOE_SHADOW_RGB.join(',')})`;
    softPolys((s) => poly(1.08 * s, () => 0, dy * 0.5), 1, a * FL.contactShadowAlpha * (1 - fog));
    // 잠긴 몸: 깊을수록 옅게, 경계는 번지게
    ctx.fillStyle = `rgb(${FLOE_SUNK_RGB.join(',')})`;
    for (let k = 3; k >= 1; k--) softPolys((s) => poly((1 + 0.035 * k) * s, (x, y) => -FL.sunkDepth * k / 3 + tilt(x, y)), 1, a * FL.sunkAlpha * (1 - (k - 1) / 3) * 0.55 * (1 - fog));
    // 검은 물에 비치는 옆면: 수면선에서 아래로 옅어지는 흰 면 (선 없음)
    if (PAL.floe.reflectAlpha > 0 && f.relief) {
      const rf0 = f.relief, tz = (i) => (C.floe.topHeight + rf0.rings[0][i][2]) * PAL.floe.reflectLength, nn = shp.length;
      for (let i = 0; i < nn; i++) {
        const j = (i + 1) % nn, [x0, y0] = shp[i], [x1, y1] = shp[j];
        const q = projPoly([[f.x + x0, f.y + y0, 0], [f.x + x1, f.y + y1, 0], [f.x + x1, f.y + y1, -tz(j)], [f.x + x0, f.y + y0, -tz(i)]]).map(([sx, sy]) => [sx, sy + dy * 0.5]);
        if (q.length < 3) continue;
        const yT = Math.min(...q.map((v) => v[1])), yB = Math.max(...q.map((v) => v[1]));
        if (yB - yT < 0.5) continue;
        const gr = ctx.createLinearGradient(0, yT, 0, yB);
        gr.addColorStop(0, `rgba(255,255,255,${(PAL.floe.reflectAlpha * 0.5 * (1 - fog)).toFixed(3)})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.globalAlpha = a; ctx.fillStyle = gr; fillPoly(q);
      }
    }
    // 옆면: 가장자리마다 수면 → 윗면 높이까지. 높은 쪽(쐐기)은 깎아지른 절벽 면으로 어둡게
    const RL = FL.relief, rf = f.relief, n = shp.length;
    const L = lightDir(), shadeOf = (nv, lo, hi) => { const b = smooth(-0.1, 0.85, nv[0] * L[0] + nv[1] * L[1] + nv[2] * L[2]); return mixFog(lo.map((v, i) => v + (hi[i] - v) * b), fog); };
    const P3 = (x, y, z) => { const cs = camSpace(f.x + x, f.y + y, z); return cs; };
    const topZ = (i) => C.floe.topHeight + rf.rings[0][i][2] + tilt(shp[i][0], shp[i][1]);
    ctx.globalAlpha = a;
    const wl = floeWaterline(f, topZ);                        // 꼭짓점마다 수면선 높이 (파도에 잠겼다 드러남)
    const covers = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, [x0, y0] = shp[i], [x1, y1] = shp[j];
      const pts = projPoly([[f.x + x0, f.y + y0, topZ(i)], [f.x + x1, f.y + y1, topZ(j)], [f.x + x1, f.y + y1, tilt(x1, y1) - 0.01 + wl[j]], [f.x + x0, f.y + y0, tilt(x0, y0) - 0.01 + wl[i]]]).map(([sx, sy]) => [sx, sy + dy]);
      if (wl[i] > 0.001 || wl[j] > 0.001) covers.push([i, j]);
      let ex = y1 - y0, ey = -(x1 - x0); const el = Math.hypot(ex, ey) || 1; ex /= el; ey /= el;   // 바깥 방향 수평 법선
      const tall = (rf.rings[0][i][2] + rf.rings[0][j][2]) / 2 > rf.H * 0.35 * RL.reliefExaggerate;
      if (pts.length < 3) continue;
      if (((f.x + (x0 + x1) / 2 - rig.cx) * ex + (f.y + (y0 + y1) / 2 - rig.cy) * ey) > 0.02) continue;   // 카메라 반대쪽을 보는 옆면은 그리지 않음 (낮은 앞쪽 윗면 위로 뒤쪽 옆면 아래끝이 가로선처럼 비치지 않게)
      // 절벽면: 위에서 아래(수면)로 번지듯 이어지는 음영
      const topC = shadeOf([ex, ey, 0.15], tall ? RL.cliffDark : FLOE_SIDE_RGB, tall ? FLOE_SIDE_RGB : PAL.floe.sideLight);
      const yTop = Math.min(pts[0][1], pts[1][1]), yBot = Math.max(...pts.map((q) => q[1]));
      const gr = ctx.createLinearGradient(0, yTop, 0, yBot + 1);
      gr.addColorStop(0, topC); gr.addColorStop(1 - C.SHADOW_BLUR.ratio, topC); gr.addColorStop(1, mixFog(FLOE_SUNK_RGB, fog));
      ctx.fillStyle = gr; fillPoly(pts);
    }
    // 잠긴 띠: 선 없이 물색 그라데이션 (수면선 0 → 아래 cover.alpha). 그 아래 잠긴 몸(sunk)은 그대로 비쳐 보임
    for (const [i, j] of covers) {
      const [x0, y0] = shp[i], [x1, y1] = shp[j];
      const band = projPoly([[f.x + x0, f.y + y0, tilt(x0, y0) + wl[i]], [f.x + x1, f.y + y1, tilt(x1, y1) + wl[j]], [f.x + x1, f.y + y1, tilt(x1, y1)], [f.x + x0, f.y + y0, tilt(x0, y0)]]).map(([sx, sy]) => [sx, sy + dy]);
      if (band.length < 3) continue;
      const yT = Math.min(...band.map((q) => q[1])), yB = Math.max(...band.map((q) => q[1]));
      if (yB - yT < 0.3) continue;
      const gr = ctx.createLinearGradient(0, yT, 0, yB);
      gr.addColorStop(0, `rgba(${BG.join(',')},0)`); gr.addColorStop(1, `rgba(${BG.join(',')},${SIM.cover.alpha * (1 - fog)})`);
      ctx.globalAlpha = a; ctx.fillStyle = gr; fillPoly(band);
    }
    // 수면과 만나는 흰 물결 링
    const ring = poly(1.03, (x, y) => tilt(x, y) - 0.005);
    if (ring.length > 2 && FL.waterlineAlpha > 0) {
      ctx.globalAlpha = a * FL.waterlineAlpha * (1 - fog);
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = clamp(pxPerUnit(d) * 0.025, 0.8, 2.6); ctx.lineJoin = 'round';
      ctx.beginPath(); ring.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke();
    }
    // 윗면: 높이장 메시의 칸별 명암을 저해상도 캔버스에 그려 키움 (면 경계가 부드럽게 번짐), 윤곽으로 잘라 얹음
    const outline = projPoly(shp.map(([x, y], i) => [f.x + x, f.y + y, topZ(i)])).map(([sx, sy]) => [sx, sy + dy]);
    // 윗면 실루엣 = 가장자리 윤곽 ∪ 메시 사각형 전부. 가장자리 윤곽으로만 자르면 가운데 둔덕·능선이 잘려
    // 옆에서 볼 때 윗면이 평평해 보이고 펭귄만 떠 보였음 (낮은 각도에서 특히)
    const topPolys = [outline];
    if (rf) for (let k = 0; k < rf.K; k++) for (let i = 0, n2 = shp.length; i < n2; i++) {
      const j = (i + 1) % n2, q = projPoly([rf.rings[k][i], rf.rings[k][j], rf.rings[k + 1][j], rf.rings[k + 1][i]].map(([x, y, z]) => [f.x + x, f.y + y, C.floe.topHeight + z + tilt(x, y)])).map(([sx, sy]) => [sx, sy + dy]);
      if (q.length > 2) topPolys.push(q);
    }
    // 합집합 채우기: 다각형을 하나씩 따로 채움. (한 경로로 묶어 nonzero 로 채우면, 낮은 각도에서 뒤집혀 꼬인
    // 사각형이 다른 면을 상쇄해 검은 구멍이 뚫려 보였음)
    const fillUnion = (g2) => { for (const q of topPolys) { g2.beginPath(); q.forEach(([x, y], m) => (m ? g2.lineTo(x, y) : g2.moveTo(x, y))); g2.closePath(); g2.fill(); } };
    if (outline.length > 2) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const qq of topPolys) for (const q of qq) { minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]); }
      ctx.globalAlpha = a;
      if (maxX - minX < 18) { ctx.fillStyle = mixFog(RL.shadeMid, fog); fillUnion(ctx); }
      else {
        const res = RL.shadeResolution, w = Math.max(8, Math.ceil(W * res)), h = Math.max(8, Math.ceil(H * res));
        if (topCv.width !== w || topCv.height !== h) { topCv.width = w; topCv.height = h; }
        // 화면에 보이는 윤곽 범위만 지우고 그려서 옮김 (전체 화면 복사 대신)
        const bx0 = clamp(Math.floor(minX * res) - 2, 0, w), by0 = clamp(Math.floor(minY * res) - 2, 0, h), bx1 = clamp(Math.ceil(maxX * res) + 2, 0, w), by1 = clamp(Math.ceil(maxY * res) + 2, 0, h);
        topG.setTransform(1, 0, 0, 1, 0, 0); topG.clearRect(bx0, by0, bx1 - bx0, by1 - by0); topG.setTransform(res, 0, 0, res, 0, 0);
        topG.fillStyle = `rgb(${RL.shadeMid.join(',')})`; fillUnion(topG);
        const n2 = shp.length, order = [];
        // 먼 사각형부터 그림 (낮은 각도에서 둔덕 너머 면이 앞면 위에 덮여 검은 조각처럼 보이지 않게)
        for (let k = 0; k < rf.K; k++) for (let i = 0; i < n2; i++) { const j = (i + 1) % n2, c0 = rf.rings[k][i], c1 = rf.rings[k + 1][j]; order.push([camSpace(f.x + (c0[0] + c1[0]) / 2, f.y + (c0[1] + c1[1]) / 2, (c0[2] + c1[2]) / 2)[1], k, i]); }
        order.sort((u, v) => v[0] - u[0]);
        for (const [, k, i] of order) {
          const j = (i + 1) % n2, q = [rf.rings[k][i], rf.rings[k][j], rf.rings[k + 1][j], rf.rings[k + 1][i]];
          const pts = projPoly(q.map(([x, y, z]) => [f.x + x, f.y + y, C.floe.topHeight + z + tilt(x, y)]));
          if (pts.length < 3) continue;
          topG.fillStyle = `rgb(${rf.cols[k * n2 + i].join(',')})`; topG.strokeStyle = topG.fillStyle; topG.lineWidth = 1.5;
          topG.beginPath(); pts.forEach(([x, y], m) => (m ? topG.lineTo(x, y + dy) : topG.moveTo(x, y + dy))); topG.closePath(); topG.fill(); topG.stroke();
        }
        // 또렷한 가장자리: 실해상도 마스크 캔버스에 합집합을 불투명하게 채운 뒤 그 안에만 명암 캔버스를 얹음
        const mx0 = Math.floor(minX) - 1, my0 = Math.floor(minY) - 1, mw = Math.ceil(maxX) + 1 - mx0, mh = Math.ceil(maxY) + 1 - my0;
        if (mw > 0 && mh > 0 && bx1 > bx0 && by1 > by0) {
          const pw = Math.ceil(mw * DPR), ph = Math.ceil(mh * DPR);
          if (maskCv.width < pw || maskCv.height < ph) { maskCv.width = Math.max(maskCv.width, pw); maskCv.height = Math.max(maskCv.height, ph); }
          maskG.setTransform(1, 0, 0, 1, 0, 0); maskG.globalCompositeOperation = 'source-over'; maskG.clearRect(0, 0, pw, ph);
          maskG.setTransform(DPR, 0, 0, DPR, -mx0 * DPR, -my0 * DPR); maskG.fillStyle = '#000'; fillUnion(maskG);
          maskG.globalCompositeOperation = 'source-in'; maskG.imageSmoothingEnabled = true;
          maskG.drawImage(topCv, bx0, by0, bx1 - bx0, by1 - by0, bx0 / res, by0 / res, (bx1 - bx0) / res, (by1 - by0) / res);
          if (fog > 0.01) { maskG.globalCompositeOperation = 'source-atop'; maskG.globalAlpha = fog; maskG.fillStyle = mixFog([255, 255, 255], 1); maskG.fillRect(mx0, my0, mw, mh); maskG.globalAlpha = 1; }
          maskG.globalCompositeOperation = 'source-over';
          ctx.drawImage(maskCv, 0, 0, pw, ph, mx0, my0, mw, mh);
        }
      }
    }
    // pengbok: 먼 빙하는 안개색(수평선 안개)으로 녹아 흐려지고, 둘레를 부드러운 안개가 감쌈
    if (FF && fog > 0.02) {
      const outline2 = projPoly(shp.map(([x, y]) => [f.x + x, f.y + y, 0])).map(([sx, sy]) => [sx, sy + dy]);
      if (outline2.length > 2) {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const q of outline2) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
        const top = outline.length > 2 ? Math.min(...outline.map((q) => q[1])) : y0;
        ctx.save(); ctx.globalAlpha = a * fog; ctx.fillStyle = `rgb(${FF.color.join(',')})`;
        fillPoly(hull(outline2.concat(...topPolys).map((q) => [q[0], q[1]])));   // 옆면·윗면을 안개색으로 덮음 (윤곽의 볼록 껍질)
        const cx = (x0 + x1) / 2, cy = (top + y1) / 2, rx = (x1 - x0) / 2 * FF.haloSize, ry = Math.max(6, (y1 - top) / 2 * FF.haloSize * 1.6);
        ctx.globalAlpha = a * fog * FF.halo; ctx.drawImage(floeHalo, cx - rx, cy - ry, rx * 2, ry * 2);   // 둘레를 감싸는 안개
        ctx.restore();
      }
    }
    // 빙하 위 긁힘 발자국과 활주 자국 (빙하 좌표계)
    const FP = C.FOOTPRINTS;
    ctx.fillStyle = `rgb(${FP.ice.color.join(',')})`;
    const iceSet = pawPrints(FP.ice.color);
    for (const q of S.icePrints) {
      if (!q.on || q.cand !== f.cand) continue;
      const cs = camSpace(f.x + q.lx, f.y + q.ly, floeTopAt(f, q.lx, q.ly) + 0.004);
      if (cs[1] < rig.near) continue;
      drawPawPrint(iceSet, f.x + q.lx, f.y + q.ly, q.ang, q.side, FP.size, q.t, FP.ice.life, a * FP.ice.alpha * (1 - fog), floeTopAt(f, q.lx, q.ly) + 0.004, dy);
    }
    { const ST = FP.slideTrail; let prev = null;
      ctx.strokeStyle = `rgb(${FP.ice.color.join(',')})`; ctx.lineCap = 'butt';   // 이음매가 점선처럼 겹치지 않게
      for (const q of S.slideTrail) {
        if (q.cand !== f.cand) { prev = null; continue; }
        const c2 = camSpace(f.x + q.lx, f.y + q.ly, floeTopAt(f, q.lx, q.ly) + 0.004);
        if (c2[1] < rig.near) { prev = null; continue; }
        const s2 = toScreen(c2);
        if (prev && prev.stroke === q.stroke) {
          ctx.globalAlpha = a * ST.alpha * (1 - q.t / ST.life) * (1 - fog); ctx.lineWidth = Math.max(0.6, ST.width * pxPerUnit(c2[1]));
          ctx.beginPath(); ctx.moveTo(prev.s[0], prev.s[1] + dy); ctx.lineTo(s2[0], s2[1] + dy); ctx.stroke();
        }
        prev = { s: s2, stroke: q.stroke };
      } }
    ctx.globalAlpha = a;
    ctx.globalAlpha = 1;
  }

  // 섬 지면: (안쪽 거리 d, 화면 안쪽 y) 칸을 먼 것부터 단색 면으로 + 가는 균열선. 경사가 빛을 향하면 살짝 밝게
  // ── 해안 모래 질감 (SAND_TEX): 샘플 각도로 눕힌 그림을 모래 구역 안에 화면 그대로 얹음 (가로는 땅과 함께 흐름) ──
  let sandImg = null;
  const sandEdgeCv = document.createElement('canvas'), sandEdgeG = sandEdgeCv.getContext('2d');
  function sandOverlay() {
    const T = C.SAND_TEX; if (!T || !T.enabled || !window.SAND_ART) return;
    if (!sandImg) { sandImg = new Image(); sandImg.src = window.SAND_ART.img; }
    if (!sandImg.complete || !sandImg.naturalWidth) return;
    const is = S.islands[0], segs = visibleShore(); if (!is || segs.length < 3) return;
    const sh = C.world.shoreHeight, zOf = (d) => sh + profileAt(d);
    const band = (d0, d1) => { const a = [], b = []; for (const q of segs) { a.push([q.x - q.nx * d0, q.y - q.ny * d0, zOf(d0)]); b.push([q.x - q.nx * d1, q.y - q.ny * d1, zOf(d1)]); } return projPoly(a.concat(b.reverse())); };   // 안쪽 거리 d0 → d1 띠
    const poly = band(0, T.fadeTo); if (poly.length < 3) return;   // 모래 구역: 물가(0) → 안쪽 fadeTo
    // 안쪽 끝을 부드럽게 하려고, 질감을 얹기 전의 맨땅을 끝자락 띠 크기만큼 떠 둠
    const FW = Math.min(T.fadeWidth || 0, T.fadeTo); let edgePat = null;
    if (FW > 0) { const eb = band(T.fadeTo - FW, T.fadeTo + 1); let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
      for (const [x, y] of eb) { bx0 = Math.min(bx0, x); by0 = Math.min(by0, y); bx1 = Math.max(bx1, x); by1 = Math.max(by1, y); }
      bx0 = Math.max(0, Math.floor(bx0) - 2); by0 = Math.max(0, Math.floor(by0) - 2); bx1 = Math.min(W, Math.ceil(bx1) + 2); by1 = Math.min(H, Math.ceil(by1) + 2);
      if (eb.length >= 3 && bx1 - bx0 > 2 && by1 - by0 > 2) { const rs = (T.edgeRes || 0.5) * DPR, bw = Math.max(2, Math.ceil((bx1 - bx0) * rs)), bh = Math.max(2, Math.ceil((by1 - by0) * rs));
        fitCv(sandEdgeCv, bw, bh); sandEdgeG.imageSmoothingEnabled = true; sandEdgeG.clearRect(0, 0, bw, bh); sandEdgeG.drawImage(canvas, bx0 * DPR, by0 * DPR, (bx1 - bx0) * DPR, (by1 - by0) * DPR, 0, 0, bw, bh);
        edgePat = ctx.createPattern(sandEdgeCv, 'no-repeat'); if (edgePat && edgePat.setTransform) edgePat.setTransform(new DOMMatrix([(bx1 - bx0) / bw, 0, 0, (by1 - by0) / bh, bx0, by0])); else edgePat = null; } }
    const ref = project(cam.x, cam.y + 0, sh), ppu = pxPerUnit(Math.max(1, camSpace(S.p.x, S.p.y, 0)[1]));
    const tw = T.width, th = tw * sandImg.naturalHeight / sandImg.naturalWidth;
    const shift = -((cam.x * rig.R[0] + cam.y * rig.R[1]) * ppu * T.scroll), x0 = ((shift % tw) + tw) % tw - tw, y0 = rig.horizon + T.top;
    ctx.save(); ctx.beginPath(); poly.forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.clip();
    ctx.globalAlpha = T.alpha; ctx.imageSmoothingEnabled = true;
    for (let y = y0; y < H; y += th) for (let x = x0; x < W; x += tw) ctx.drawImage(sandImg, x, y, tw + 0.5, th + 0.5);
    // 안쪽(숲 쪽)으로 갈수록 옅게 · 멀어질수록 어둡게
    const yIn = project(rig.cx + rig.F[0] * T.darkFar, rig.cy + rig.F[1] * T.darkFar, sh)[1], yNear = project(rig.cx + rig.F[0] * T.darkNear, rig.cy + rig.F[1] * T.darkNear, sh)[1];
    const gr = ctx.createLinearGradient(0, yNear, 0, yIn), dc = T.darkColor.join(','); gr.addColorStop(0, `rgba(${dc},0)`); gr.addColorStop(1, `rgba(${dc},${T.dark})`);
    ctx.globalAlpha = 1; ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
    ctx.restore();
    // 끝자락: 떠 둔 맨땅을 바깥(fadeTo 너머)에서 시작하는 겹친 띠로 덮음 → 질감·어둠이 fadeWidth 동안 이음선 없이 사라짐
    if (edgePat) { ctx.fillStyle = edgePat; const N = T.fadeSteps || 12;
      nestedBands(N, (i) => T.fadeTo - FW * (i + 1) / N, (i) => 1 - (i + 0.5) / N, (e) => band(e, T.fadeTo + 1));
      ctx.globalAlpha = 1; }
  }

  function drawTerrain() {
    const is = S.islands[0], G = IT.ground; if (!is) return;
    const L = FIXED_LIGHT, sh = C.world.shoreHeight;
    // 땅 칸 모양·색(빛 포함)은 변하지 않음 → 섬마다 한 번만 만들어 둠 (BAKE.terrain). 매 프레임은 깊이·투영·안개만
    if (!is._cells || !(C.BAKE && C.BAKE.enabled && C.BAKE.terrain !== false)) {
      const list = [], shoreCache = new Map();
      const CB = IT.zoneColorBlend ?? IT.zoneBlend, fineAt = (d) => G.fineStep > 0 && IT.zones.some((z) => d > z.to - CB - 0.5 && d < z.to + CB + 0.5 && z.to < G.maxDist);   // 색이 섞이는 곳은 잘게 (계단 띠 없이)
      const shoreY = (yy) => { let v = shoreCache.get(yy); if (v === undefined) { v = is.shoreAt(clamp(yy, -is.ry + 0.01, is.ry - 0.01)); shoreCache.set(yy, v); } return v; };   // 띠 경계마다 한 번만
      for (let y = G.yRange[0]; y < G.yRange[1]; y += G.yStep) {
        const y1 = y + G.yStep;
        if (Math.abs(y) >= is.ry && Math.abs(y1) >= is.ry) continue;
        for (let d = 0, d1; d < G.maxDist; d = d1) {
          d1 = d + (fineAt(d) ? G.fineStep : G.dStep); const xs = (dd, yy) => shoreY(yy) + is.side * dd;
          const P4 = [[xs(d, y), y, sh + profileAt(d)], [xs(d1, y), y, sh + profileAt(d1)], [xs(d1, y1), y1, sh + profileAt(d1)], [xs(d, y1), y1, sh + profileAt(d)]];
          const slope = (profileAt(d1) - profileAt(d)) / (d1 - d), nx = -is.side * -slope, nl = Math.hypot(nx, 1);   // 빛: 경사(안쪽으로 오르면 바다 쪽을 향함)와 고정 빛 방향
          const lit = clamp(0.5 + (nx * L[0] + L[2]) / nl * 0.5 - 0.5, -1, 1) * IT.ground.light;
          list.push({ P4, cx: (P4[0][0] + P4[2][0]) / 2, cy: (y + y1) / 2, col: zoneColor((d + d1) / 2).map((v) => clamp(v * (1 + lit), 0, 255)), depth: 0 });
        }
      }
      is._cells = list;
    }
    const cells = [], cull = C.BAKE && C.BAKE.enabled && C.BAKE.cull !== false;
    for (const c of is._cells) { const cs = camSpace(c.cx, c.cy, 0); if (cs[1] < -G.dStep * 2 || cs[1] > G.view) continue; c.depth = cs[1]; cells.push(c); }
    cells.sort((a, b) => b.depth - a.depth);
    for (const c of cells) {
      const pts = projPoly(c.P4);
      if (pts.length < 3) continue;
      if (cull) { let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity; for (const q of pts) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
        if (x1 < -2 || x0 > W + 2 || y1 < -2 || y0 > H + 2) { S.cullN = (S.cullN || 0) + 1; continue; } }   // 화면 밖 칸은 칠하지 않음 (테두리 선 0.8 포함 여유 2px → 결과 같음)
      const fog = fogAt(Math.max(c.depth, 0));
      ctx.globalAlpha = 1; ctx.fillStyle = mixFog(c.col, fog); ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 0.8;
      ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    sandOverlay();   // 해안 모래 질감
    // 모래 굴곡: 작은 둔덕마다 빛 쪽은 밝게, 반대쪽은 그늘 (부드러운 번짐)
    const SL = IT.rocks.sandLumps; if (SL) {
      if (!S.sandLumps) { const rr = rng(909); S.sandLumps = Array.from({ length: SL.count }, () => ({ d: lerp(SL.d[0], SL.d[1], rr()), y: lerp(SL.y[0], SL.y[1], rr()), s: lerp(SL.size[0], SL.size[1], Math.pow(rr(), 1.5)), a: rr() * Math.PI })); }
      const Lt = FIXED_LIGHT, sd = getSoftDisc(), lt = sandLightSpr();
      for (const q of S.sandLumps) {
        const x = is.shoreAt(q.y) + is.side * q.d, c2 = camSpace(x, q.y, 0); if (c2[1] < rig.near + 0.4 || c2[1] > 40) continue;
        const z = terrainHeightAt(x, q.y) + 0.003, fg = 1 - fogAt(c2[1]);
        const eD = groundEllipse(x - Lt[0] * q.s * 0.35, q.y - Lt[1] * q.s * 0.35, q.s, z), eL = groundEllipse(x + Lt[0] * q.s * 0.3, q.y + Lt[1] * q.s * 0.3, q.s * 0.8, z);
        if (eD) { ctx.globalAlpha = SL.dark * fg; ctx.drawImage(sd, eD.x - eD.rx, eD.y - eD.ry, eD.rx * 2, eD.ry * 2); }
        if (eL) { ctx.globalAlpha = SL.light * fg; ctx.drawImage(lt, eL.x - eL.rx, eL.y - eL.ry, eL.rx * 2, eL.ry * 2); }
      }
    }
    ctx.globalAlpha = 1;
  }
  // 나무·바위·땅 반딧불이: 깊이 순서로 다른 것들과 함께 그림 (임시 도형)
  function terrainItems(items) {
    if (!IT) return;
    for (const t of S.trees || []) {
      const c = camSpace(t.x, t.y, 0); if (c[1] < rig.near + 0.5 || c[1] > IT.ground.view) continue;
      const sp = project(t.x, t.y, 0), reach = (t.h || 1) * pxPerUnit(c[1]) * 1.2 + 40;
      if (sp[0] < -reach || sp[0] > W + reach) continue;
      items.push({ d: c[1], draw: () => drawTree(t, c[1]) });
    }
    for (const r of S.rocks || []) {
      const c = camSpace(r.x, r.y, 0); if (c[1] < rig.near + 0.3) continue;
      const P0 = S.p, onTop = Math.hypot((P0.x - r.x) / (r.R * 1.1), (P0.y - r.y) / (r.Ry * 1.1)) < 1, pdd = camSpace(P0.x, P0.y, P0.z)[1];   // 펭귄이 바위 위(발판)에 있으면 바위를 먼저 그림
      items.push({ d: onTop ? Math.max(c[1], pdd + 0.02) : c[1] - 0.01, draw: () => drawRock(r, c[1]) });
    }
    landFireflyItems(items);
  }
  function drawTree(t, depth) {
    const T = IT.trees, fog = fogAt(depth), ppu = pxPerUnit(depth), z0 = terrainHeightAt(t.x, t.y), b = project(t.x, t.y, z0);
    ctx.globalAlpha = t.front ? T.front.alpha : 1;
    const sway = Math.sin(S.time * 0.6 + (t.ph || 0)) * 0.04;
    if (t.type === 'palm') {                                   // 야자수: 휘어진 밝은 줄기 + 늘어진 잎 여러 갈래
      const top = project(t.x + t.lean + sway * t.h, t.y, z0 + t.h), mid = project(t.x + t.lean * 0.15, t.y, z0 + t.h * 0.55);
      ctx.strokeStyle = mixFog(T.palmTrunk, fog); ctx.lineCap = 'round';
      ctx.lineWidth = Math.max(1, 0.16 * ppu); ctx.beginPath(); ctx.moveTo(b[0], b[1]); ctx.quadraticCurveTo(mid[0], mid[1], top[0], top[1]); ctx.stroke();
      ctx.strokeStyle = mixFog(T.frond, fog); ctx.lineWidth = Math.max(1, 0.13 * ppu);
      const n = T.palm.fronds;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 + (t.ph || 0), dx = Math.cos(a), dz = Math.sin(a) * 0.35 + 0.2, L = t.fl * (0.8 + 0.3 * Math.sin(k * 2.3 + (t.ph || 0)));
        const e1 = [top[0] + dx * L * 0.55 * ppu, top[1] - dz * L * 0.4 * ppu], e2 = [top[0] + dx * L * ppu, top[1] + L * 0.45 * ppu - dz * L * 0.2 * ppu];   // 위로 솟았다 아래로 늘어짐
        ctx.beginPath(); ctx.moveTo(top[0], top[1]); ctx.quadraticCurveTo(e1[0], e1[1], e2[0], e2[1]); ctx.stroke();
      }
      ctx.fillStyle = mixFog(T.frond, fog); ctx.beginPath(); ctx.arc(top[0], top[1], Math.max(1.5, 0.18 * ppu), 0, Math.PI * 2); ctx.fill();
    } else if (t.type === 'bush') {                            // 덤불: 낮은 둥근 덩어리 2~3개
      ctx.fillStyle = mixFog(T.bushColor, fog);
      for (let k = 0; k < 3; k++) { const o = (k - 1) * t.w * 0.32, q = project(t.x + o, t.y, z0 + t.h * (0.45 + 0.15 * Math.sin(k + (t.ph || 0)))); ctx.beginPath(); ctx.ellipse(q[0], q[1], t.w * 0.38 * ppu, t.h * 0.55 * ppu, 0, 0, Math.PI * 2); ctx.fill(); }
    } else {                                                   // 정글 나무: 줄기 + 둥근 잎 뭉치 3~4개 (빽빽하게 겹침)
      const top = project(t.x + (t.lean || 0) * t.h + sway, t.y, z0 + t.h);
      ctx.strokeStyle = mixFog(T.trunk, fog); ctx.lineWidth = Math.max(1, 0.22 * ppu); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(b[0], b[1]); ctx.lineTo(top[0], top[1] + t.w * 0.3 * ppu); ctx.stroke();
      ctx.fillStyle = mixFog(T.color, fog);
      for (let k = 0; k < 4; k++) {
        const a = (t.ph || 0) + k * 1.7, ox = Math.cos(a) * t.w * 0.28 * ppu, oy = Math.sin(a) * t.w * 0.16 * ppu - (k === 3 ? t.w * 0.18 * ppu : 0);
        ctx.beginPath(); ctx.ellipse(top[0] + ox, top[1] + oy, t.w * (0.36 - k * 0.03) * ppu, t.w * (0.3 - k * 0.02) * ppu, 0, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }
  // 바위: 모난 면(평면 명암) + 둘레 작은 돌. 파도가 닿으면 둘레에 흰 물결, 반딧불이가 앉아 있으면 윗면에 옅은 빛
  function drawMeshFaces(m, depth, col0, col1, zBase) {
    const fog = fogAt(depth), L = FIXED_LIGHT, faces = [], R = m.rings, n = m.n;
    for (let k = 0; k < 2; k++) for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, q = k === 1 ? [R[1][i], R[1][j], R[2][i]] : [R[0][i], R[0][j], R[1][j], R[1][i]];
      const P3 = q.map(([x, y, z]) => [x, y, z + zBase(x, y)]);
      const ux = P3[1][0] - P3[0][0], uy = P3[1][1] - P3[0][1], uz = P3[1][2] - P3[0][2], vx = P3[P3.length - 1][0] - P3[0][0], vy = P3[P3.length - 1][1] - P3[0][1], vz = P3[P3.length - 1][2] - P3[0][2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const nl = Math.hypot(nx, ny, nz) || 1; if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const lit = clamp((nx * L[0] + ny * L[1] + nz * L[2]) / nl, 0, 1);
      const cxm = P3.reduce((s, p) => s + p[0], 0) / P3.length, cym = P3.reduce((s, p) => s + p[1], 0) / P3.length, czm = P3.reduce((s, p) => s + p[2], 0) / P3.length;
      faces.push({ P3, lit, dd: camSpace(cxm, cym, czm)[1] });
    }
    faces.sort((a, b) => b.dd - a.dd);
    for (const f of faces) {
      const pts = projPoly(f.P3); if (pts.length < 3) continue;
      const col = col0.map((v, i) => v + (col1[i] - v) * Math.pow(f.lit, 1.4));
      ctx.globalAlpha = 1; ctx.fillStyle = mixFog(col, fog); ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 0.6;
      ctx.beginPath(); pts.forEach(([x, y], q) => (q ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
  }
  let rockImg = null; const rockCv = document.createElement('canvas'), rockG = rockCv.getContext('2d');
  function rockImgReady() { if (!window.ROCK_ART) return false; if (!rockImg) { rockImg = new Image(); rockImg.src = window.ROCK_ART.img; } return rockImg.complete && rockImg.naturalWidth > 0; }
  let sandLightC = null; const sandLightSpr = () => sandLightC || (sandLightC = makeSprite([[0, 'rgba(255,240,220,1)'], [0.5, 'rgba(255,240,220,0.45)'], [1, 'rgba(255,240,220,0)']]));
  const sandBankCv = document.createElement('canvas'); let sandBankCol = '';
  function sandBankSpr(col) {   // 모래색 타원 번짐 (가운데 진하고 가장자리 투명)
    const key = col.map(Math.round).join(','); if (key === sandBankCol) return; sandBankCol = key;
    sandBankCv.width = 128; sandBankCv.height = 64; const g = sandBankCv.getContext('2d'); g.clearRect(0, 0, 128, 64);
    g.save(); g.scale(1, 0.5); const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64); gr.addColorStop(0, `rgba(${key},1)`); gr.addColorStop(0.55, `rgba(${key},0.8)`); gr.addColorStop(1, `rgba(${key},0)`); g.fillStyle = gr; g.fillRect(0, 0, 128, 128); g.restore();
  }
  // 바위 밑동을 묻는 모래 둔덕: 둥근 혹 여러 개 (바위마다 정해진 모양). 좌표는 바위 그림 안 (px)
  function rockBumps(r, w, h, CV) {
    const rr = rng(1000 + r.seed), rs = rng(2000 + r.seed), n = CV.bumps, out = [], base = h * (1 - CV.base);
    for (let i = 0; i < n; i++) { const t = (i + 0.5) / n, x = w * lerp(-0.08, 1.08, t) + (rr() - 0.5) * w / n * 0.6;
      const edge = 1 - Math.pow(Math.abs(t - 0.5) * 2, 2) * CV.edgeDrop;   // 가장자리 쪽은 낮게
      out.push({ x, y: base, rx: w / n * CV.spread * lerp(0.8, 1.2, rr()), ry: h * CV.height * edge * lerp(1 - (CV.vary ?? 0.25), 1 + (CV.vary ?? 0.25), rr()), sa: lerp(1 - (CV.shadeVary || 0), 1, rs()) }); }   // sa: 둔덕마다 그늘 진하기가 조금씩 다름
    return out;
  }
  const softCoreCache = new Map();
  function softCoreSpr(core) {   // 가운데는 꽉 차고 가장자리만 부드럽게 사라지는 원 (core = 꽉 찬 반지름 비율)
    let c = softCoreCache.get(core); if (c) return c;
    c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'), gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (let i = 0; i <= 8; i++) { const t = i / 8, u = clamp((t - core) / (1 - core), 0, 1); gr.addColorStop(t, `rgba(0,0,0,${(1 - u * u * (3 - 2 * u)).toFixed(3)})`); }
    g.fillStyle = gr; g.fillRect(0, 0, 128, 128); softCoreCache.set(core, c); return c;
  }
  // 바위 그림의 화면 자리 (drawRock 과 같은 계산)
  function rockGeom(r, depth) {
    const sp = r.sp, sh = C.world.shoreHeight, base = sh + profileAt(r.d), ppu = pxPerUnit(depth), b = project(r.x, r.y, base), bodyW = sp.body[1] - sp.body[0];
    const k = r.R * 2 * ppu / bodyW, w = sp.w * k, h = sp.h * k;
    return { ppu, b, base, w, h, ox: b[0] - (sp.body[0] + bodyW / 2) * k, oy: b[1] - h + IT.rocks.art.sink * ppu };
  }
  // 땅(모래·물막·젖은 자국)을 다 그린 뒤, 서 있는 것들을 그리기 전에 바위 밑동 자리의 땅을 떠 둠 → 바위 아래를 이 땅으로 덮어 묻힘
  function snapRockGround() {
    const RK = IT && IT.rocks, CV = RK && RK.art && RK.art.cover; if (!CV || !rockImgReady()) return;
    for (const r of S.rocks || []) {
      r.gSnap = null; if (!r.sp) continue;
      const depth = camSpace(r.x, r.y, 0)[1]; if (depth < rig.near + 0.3) continue;
      const g = rockGeom(r, depth), top = g.oy + g.h * (1 - CV.base - CV.height * 1.3);
      const x0 = Math.max(0, Math.floor(g.ox - 2)), y0 = Math.max(0, Math.floor(top)), x1 = Math.min(W, Math.ceil(g.ox + g.w + 2)), y1 = Math.min(H, Math.ceil(g.oy + g.h + 2));
      if (x1 - x0 < 2 || y1 - y0 < 2) continue;
      const bw = Math.ceil((x1 - x0) * DPR), bh = Math.ceil((y1 - y0) * DPR), cv = r.gCv || (r.gCv = document.createElement('canvas'));
      fitCv(cv, bw, bh); const G = cv.getContext('2d'); G.globalCompositeOperation = 'source-over'; G.clearRect(0, 0, bw, bh);
      G.drawImage(canvas, x0 * DPR, y0 * DPR, bw, bh, 0, 0, bw, bh);
      r.gSnap = { x0, y0, x1, y1, bw, bh };
    }
  }
  const coverCv = document.createElement('canvas'), coverG = coverCv.getContext('2d'), coverMaskCv = document.createElement('canvas'), coverMaskG = coverMaskCv.getContext('2d');
  // 바위 밑동 묻힘: 둔덕 모양(마스크)만큼 바위를 오려내고, 그 자리(바위 그림 안쪽만)에 떠 둔 땅을 깔아 줌 → 경계가 두 번 그려지지 않아 테두리 선이 없음
  function drawRockCover(r, bumps, ox, oy, w, h, CV) {
    const S0 = r.gSnap, cw = Math.ceil(w), ch = Math.ceil(h);
    fitCv(coverMaskCv, rockCv.width, rockCv.height); const M = coverMaskG; M.setTransform(1, 0, 0, 1, 0, 0); M.globalCompositeOperation = 'source-over'; M.clearRect(0, 0, coverMaskCv.width, coverMaskCv.height);
    const sc = softCoreSpr(CV.soft); for (const q of bumps) M.drawImage(sc, q.x - q.rx, q.y - q.ry, q.rx * 2, q.ry * 2);
    M.fillStyle = '#000'; M.fillRect(0, h * (1 - CV.base), cw + 2, ch);   // 둔덕 중심선 아래는 모두 땅 속
    fitCv(coverCv, rockCv.width, rockCv.height); const G = coverG; G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'source-over'; G.clearRect(0, 0, coverCv.width, coverCv.height);
    G.drawImage(rockCv, 0, 0); G.globalCompositeOperation = 'destination-in'; G.drawImage(coverMaskCv, 0, 0);   // 바위 그림 안쪽 ∩ 둔덕
    G.globalCompositeOperation = 'source-in'; G.imageSmoothingEnabled = true; G.drawImage(r.gCv, 0, 0, S0.bw, S0.bh, S0.x0 - ox, S0.y0 - oy, S0.x1 - S0.x0, S0.y1 - S0.y0);   // 그 자리의 땅
    G.globalCompositeOperation = 'source-over';
    rockG.globalCompositeOperation = 'destination-out'; rockG.drawImage(coverMaskCv, 0, 0); rockG.globalCompositeOperation = 'source-over';   // 바위는 둔덕만큼 비움
    ctx.globalAlpha = 1; ctx.drawImage(coverCv, 0, 0, cw, ch, ox, oy, cw, ch);
  }
  function drawRock(r, depth) {
    const RK = IT.rocks, fog = fogAt(depth), sh = C.world.shoreHeight, base = sh + profileAt(r.d);
    const zBase = (x, y) => sh + profileAt(inlandDist(x, y));
    // 둘레 물결: 그 자리 끝선이 바위 앞쪽에 닿은 만큼
    const ws = S.wash; if (ws && RK.washRing > 0) { let q = null, bd = Infinity; for (const s of ws.segs) { const dd = Math.abs(s.y - r.y); if (dd < bd) { bd = dd; q = s; } }
      const k = q ? smooth(r.d - r.R, r.d + r.R * 0.3, q.reach) : 0;
      if (k > 0.02) { const e = groundEllipse(r.x, r.y, r.R * 1.25, base + 0.01); if (e) { ctx.globalAlpha = RK.washRing * k * (1 - fog); ctx.drawImage(shadeRing, e.x - e.rx, e.y - e.ry * 0.8, e.rx * 2, e.ry * 2 * 0.8); } } }
    if (r.sp && rockImgReady()) {   // 원화 바위: 몸통 폭을 바위 지름에 맞추고 바닥에 살짝 묻음, 먼 곳은 안개색
      const sp = r.sp, [rx, ry, rw, rh] = sp.r, ppu = pxPerUnit(depth), b = project(r.x, r.y, base), bodyW = sp.body[1] - sp.body[0];
      { const SH = RK.art.shadow; if (SH) { const L = FIXED_LIGHT, e = groundEllipse(r.x - L[0] * SH.offset, r.y - L[1] * SH.offset, r.R * SH.scale[0], base + 0.005);   // 바위 밑 그림자 (빛 반대쪽으로 살짝)
        if (e) { const ry2 = Math.max(e.ry, e.rx * SH.scale[1] * 0.5); ctx.globalAlpha = SH.alpha * (1 - fog); ctx.drawImage(getSoftDisc(), e.x - e.rx, e.y - ry2, e.rx * 2, ry2 * 2);
          if (SH.patches) { const rp = rng(3000 + r.seed), sd = getSoftDisc();   // 그림자 얼룩: 바닥을 따라 군데군데 진하고 옅게 (한 줄로 같은 검정이 아니게)
            for (let k = 0; k < SH.patches; k++) { const u = lerp(-0.85, 0.85, (k + rp()) / SH.patches), pr = e.rx * lerp(0.25, 0.45, rp()), py = ry2 * lerp(0.6, 1, rp());
              ctx.globalAlpha = SH.patchAlpha * lerp(0.2, 1, rp()) * (1 - fog); ctx.drawImage(sd, e.x + u * e.rx - pr, e.y - py, pr * 2, py * 2); } }
          ctx.globalAlpha = 1; } } }
      const k = r.R * 2 * ppu / bodyW, w = sp.w * k, h = sp.h * k, ox = b[0] - (sp.body[0] + bodyW / 2) * k, oy = b[1] - h + RK.art.sink * ppu;
      if (rockCv.width < Math.ceil(w) + 2 || rockCv.height < Math.ceil(h) + 2) { rockCv.width = Math.max(rockCv.width, Math.ceil(w) + 2); rockCv.height = Math.max(rockCv.height, Math.ceil(h) + 2); }
      const G = rockG; G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'source-over'; G.clearRect(0, 0, rockCv.width, rockCv.height); G.imageSmoothingEnabled = true; G.drawImage(rockImg, rx, ry, rw, rh, 0, 0, w, h);
      G.globalCompositeOperation = 'source-atop'; G.fillStyle = `rgba(${RK.art.night.join(',')},${RK.art.nightAlpha})`; G.fillRect(0, 0, w, h);   // 밤빛: 어둡고 푸르게
      const fg = fog * RK.art.fogMul; if (fg > 0.01) { G.globalCompositeOperation = 'source-atop'; G.fillStyle = mixFog([255, 255, 255], 1).replace('rgb(', 'rgba(').replace(')', `,${fg})`); G.fillRect(0, 0, w, h); }
      const CVR = RK.art.cover, bumps = CVR ? rockBumps(r, w, h, CVR) : null;
      if (bumps) { G.globalCompositeOperation = 'source-atop'; G.globalAlpha = CVR.shade; const ss = softCoreSpr(CVR.shadeSoft);   // 모래와 맞닿는 깊은 곳: 바위 아래쪽에 그늘
        for (const q of bumps) G.globalAlpha = CVR.shade * q.sa, G.drawImage(ss, q.x - q.rx * 1.15, q.y - q.ry * CVR.shadeRise, q.rx * 2.3, q.ry * CVR.shadeRise * 2); G.globalAlpha = 1;
        G.globalCompositeOperation = 'source-over'; }
      if (RK.art.bury) { G.globalCompositeOperation = 'destination-out'; const by0 = h * (1 - RK.art.bury), gb = G.createLinearGradient(0, by0, 0, h); gb.addColorStop(0, 'rgba(0,0,0,0)'); gb.addColorStop(1, 'rgba(0,0,0,1)'); G.fillStyle = gb; G.fillRect(0, by0, w, h - by0); }   // 아래쪽이 모래 속으로 사라짐
      if (bumps && r.gSnap) drawRockCover(r, bumps, ox, oy, w, h, CVR);   // 밑동을 실제 땅(모래 질감·밀려온 물)으로 덮어 모래에 묻힘
      ctx.globalAlpha = 1; ctx.drawImage(rockCv, 0, 0, Math.ceil(w), Math.ceil(h), ox, oy, Math.ceil(w), Math.ceil(h));
      { const SB = RK.art.sandBank; if (SB) {   // 밑동에 모래가 쌓임: 모래색 부드러운 둔덕으로 바위 아래끝을 덮음
        const col = zoneColor(r.d), e = groundEllipse(r.x, r.y + r.Ry * 0.35, r.R * SB.width, base + 0.004);
        if (e) { const hh2 = SB.height * ppu; sandBankSpr(col); ctx.globalAlpha = SB.alpha * (1 - fog * 0.5); ctx.drawImage(sandBankCv, e.x - e.rx, e.y - hh2, e.rx * 2, hh2 * 2.2); ctx.globalAlpha = 1; } } }
    } else {
    const ordered = r.pebbles.concat([r.mesh]).map((m) => ({ m, dd: camSpace(m.ax, m.ay, 0)[1] })).sort((a, b) => b.dd - a.dd);
    for (const { m } of ordered) drawMeshFaces(m, depth, RK.color, RK.light, zBase);
    }
    // 반딧불이가 앉아 있으면 윗면에 아주 옅은 빛
    const LF = C.LAND_FIREFLY;
    if (LF && r.glow > 0.01) {
      const top = project(r.mesh.ax, r.mesh.ay, base + r.h * 0.85), ppu = pxPerUnit(depth), spr = lfSprites().outer;
      ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = LF.rockGlow * r.glow * (1 - fog);
      ctx.drawImage(spr, top[0] - r.R * 1.4 * ppu, top[1] - r.R * 0.7 * ppu, r.R * 2.8 * ppu, r.R * 1.4 * ppu); ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  // ── 땅 반딧불이 ─────────────────────────────────────────
  let lfSpriteCache = null, lfSpriteKey = '';
  function lfSprites() {                                       // 프리셋 색으로 가우시안 번짐 스프라이트 (core · mid · outer)
    const LF = C.LAND_FIREFLY, P = LF.presets[LF.preset] || LF.presets.amber;
    if (lfSpriteCache && lfSpriteKey === LF.preset) return lfSpriteCache;
    const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(',');
    const glow = (col) => { const st = []; for (let i = 0; i <= 8; i++) { const t = i / 8; st.push([t, `rgba(${hex(col)},${((Math.exp(-3.2 * t * t) - Math.exp(-3.2)) / (1 - Math.exp(-3.2))).toFixed(4)})`]); } return makeSprite(st); };
    lfSpriteKey = LF.preset; lfSpriteCache = { core: glow(P.core), mid: glow(P.mid[0]), outer: glow(P.outer[0]), P };
    return lfSpriteCache;
  }
  function buildLandFireflies() {
    const LF = C.LAND_FIREFLY; S.lf = { flies: [], pins: 0 }; if (!LF || !IT) return;
    const r = rng(777), is = S.islands[0], laneY = C.lane ? C.lane.y : 0;
    S.lf.pinMax = Math.round(lerp(LF.forestPins[0], LF.forestPins[1], r()));
    let t = LF.arriveDelay;
    for (const rock of S.rocks) {
      rock.glow = 0; rock.fled = false; if (rock.deco) continue;   // 장식 바위엔 반딧불이 없음
      const n = Math.round(lerp(LF.perRock[0], LF.perRock[1], r()));
      for (let k = 0; k < n && S.lf.flies.length < LF.max; k++) {
        t += lerp(LF.arriveGap[0], LF.arriveGap[1], r());
        // 앉을 자리: 바위 윗면 (꼭대기 근처 무작위)
        const a = r() * Math.PI * 2, u = 0.15 + r() * 0.4, sx = rock.mesh.ax + Math.cos(a) * rock.R * u, sy = rock.mesh.ay + Math.sin(a) * rock.Ry * u;
        const fd = lerp(LF.forest.d[0], LF.forest.d[1], r()), fy = laneY - lerp(LF.forest.yBack[0], LF.forest.yBack[1], r());
        const from = [is.shoreAt(fy) + is.side * fd, fy];   // 숲 가장자리에서 날아옴
        const per = LF.blink.on + lerp(LF.blink.off[0], LF.blink.off[1], r());
        S.lf.flies.push({ rock, state: 'wait', tArrive: t, x: from[0], y: from[1], z: 1.5, sx, sy, from, per, ph: r(), sync: r() < LF.blink.syncShare,
          size: lerp(LF.size[0], LF.size[1], r()), seed: r() * 100, zf: lerp(LF.zigzag.freq[0], LF.zigzag.freq[1], r()), trail: [], vis: 0 });
      }
    }
  }
  function stepLandFireflies(dt) {
    const LF = C.LAND_FIREFLY, lf = S.lf; if (!LF || !lf) return;
    const p = S.p, is = S.islands[0], laneY = C.lane ? C.lane.y : 0;
    for (const rock of S.rocks) {
      // 트리거: 펭귄이 반경 안으로 → 가까운 것부터 0~0.4초 지연 두고 날아오름 (한 번만)
      const toR = Math.atan2(rock.y - p.y, rock.x - p.x), facing = Math.abs(angDiff(p.face, toR)) < deg(LF.facing);   // 바위 쪽을 바라볼 때만
      if (!rock.fled && facing && Math.hypot(p.x - rock.x, p.y - rock.y) < LF.trigger) {
        rock.fled = true;
        const PG = LF.pop ? LF.pop.group : 0;   // 퐁: 근처 바위들도 다 같이
        if (PG) for (const r2 of S.rocks) if (Math.hypot(r2.x - p.x, r2.y - p.y) < PG) r2.fled = true;
        const fl = lf.flies.filter((f) => (f.rock === rock || (PG && f.rock && f.rock.fled && Math.hypot(f.rock.x - p.x, f.rock.y - p.y) < PG)) && (f.state === 'sit' || f.state === 'arrive' || f.state === 'wait'));
        fl.sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y));
        const DL = LF.pop ? LF.pop.stagger : LF.delay;
        fl.forEach((f, i) => { if (f.state === 'wait') { f.x = f.sx; f.y = f.sy; f.z = terrainHeightAt(f.sx, f.sy) + 0.02; f.vis = 0.6; } f.state = 'pre'; f.wait = lerp(DL[0], DL[1], fl.length > 1 ? i / (fl.length - 1) : 0) + Math.random() * 0.04;
          const fd = lerp(LF.forest.d[0], LF.forest.d[1], Math.random()), fy = laneY - lerp(LF.forest.yBack[0], LF.forest.yBack[1], Math.random());
          f.tx = is.shoreAt(fy) + is.side * fd; f.ty = fy; f.tz = terrainHeightAt(f.tx, fy) + 1 + Math.random() * 2; f.ft = 0; f.bend = (Math.random() - 0.5) * 3; });
        log('landFireflyFlee');
      }
      rock.glow = 0;
    }
    const flashed = new Map();
    for (const f of lf.flies) {
      f.trail.push([f.x, f.y, f.z]); if (f.trail.length > Math.max(2, Math.round(LF.tail.time / dt))) f.trail.shift();
      if (f.state === 'wait') { if (S.time >= f.tArrive) f.state = 'arrive'; else continue; }
      if (f.state === 'arrive') {                              // 숲에서 바위로 곡선을 그리며 날아와 앉음
        const tz = terrainHeightAt(f.sx, f.sy) + 0.02, dx = f.sx - f.x, dy = f.sy - f.y, dz = tz - f.z, dd = Math.hypot(dx, dy, dz);
        f.vis = Math.min(1, f.vis + dt * 2);
        if (dd < 0.06) { f.state = 'sit'; f.x = f.sx; f.y = f.sy; f.z = tz; }
        else { const v = Math.min(dd, LF.arriveSpeed * dt * (0.6 + 0.4 * Math.min(1, dd))); f.x += dx / dd * v; f.y += dy / dd * v + Math.sin(S.time * 3 + f.seed) * 0.01; f.z += dz / dd * v; }
      } else if (f.state === 'sit') {                          // 깜빡임: 0.25초 켜짐 → 2~4초 꺼짐. 일부는 이웃이 켜질 때 박자를 당김
        const prev = f.ph; f.ph += dt / f.per;
        if (f.ph >= 1) { f.ph -= 1; flashed.set(f, true); }
        f.rock.glow = Math.max(f.rock.glow, lfBright(f));
      } else if (f.state === 'pre' || f.state === 'pop') {
        if (f.state === 'pre') { f.wait -= dt; if (f.wait > 0) continue;
          if (LF.pop) { const PP = LF.pop, a = Math.random() * Math.PI * 2;   // 퐁: 하늘로 솟으며 살짝 흩어짐
            f.state = 'pop'; f.popT = 0; f.z0 = f.z; f.rise = lerp(PP.rise[0], PP.rise[1], Math.random()); f.svx = Math.cos(a) * PP.scatter; f.svy = Math.sin(a) * PP.scatter * 0.6; continue; } }
        if (f.state === 'pop') { const PP = LF.pop; f.popT += dt; const u = Math.min(1, f.popT / PP.time), e = 1 - (1 - u) * (1 - u) * (1 - u);
          f.z = f.z0 + f.rise * e; const dk = (1 - u) * (1 - u); f.x += f.svx * dk * dt * 2; f.y += f.svy * dk * dt * 2;
          if (u < 1) continue; }
        {
          const DR = LF.drift;                                 // 살짝 떠오른 뒤 펭귄 속도에 맞춰 옆(안쪽)으로 앞서감 → 그대로 숲 안내
          f.state = 'pin'; f.px = f.x; f.py = f.y; f.pz = f.z + DR.lift; f.ft = 0; f.lead = lerp(DR.ahead[0], DR.ahead[1], Math.random()); f.gy = lerp(LF.guide.yBack[0], LF.guide.yBack[1], Math.random()); f.gd = inlandDist(f.x, f.y);
          f.per = LF.pinBlink.on + lerp(LF.pinBlink.off[0], LF.pinBlink.off[1], Math.random()); f.ph = Math.random();
          if (f.popT != null) { f.pz = f.z; f.swarmUntil = S.time + LF.pop.swarmGlow; }   // 퐁 다음엔 솟은 높이에서 그대로 무리 지어 감 (한동안 계속 반짝이며)
          if (lf.pins < lf.pinMax) lf.pins++; else f.fadeAt = S.time + lerp(DR.fadeAfter[0], DR.fadeAfter[1], Math.random());
        } }
      else if (f.state === 'flee') {                           // 퍄다닷: 0.15초 급상승 → 지그재그, 들쭉날쭉한 속도로 숲까지 곡선
        f.ft += dt;
        if (f.ft < LF.burst.time) { f.z += LF.burst.rise / LF.burst.time * dt; continue; }
        const dx = f.tx - f.x, dy = f.ty - f.y, dz = f.tz - f.z, dd = Math.hypot(dx, dy, dz);
        const spd = lerp(LF.speed[0], LF.speed[1], 0.5 + 0.5 * noise1(S.time * 3 + f.seed));
        if (dd < 0.4) {
          if (lf.pins < lf.pinMax) { lf.pins++; f.state = 'pin'; f.px = f.x; f.py = f.y; f.pz = f.z; f.per = LF.pinBlink.on + lerp(LF.pinBlink.off[0], LF.pinBlink.off[1], Math.random()); f.ph = Math.random(); }
          else f.state = 'fade';
        } else {
          const ux = dx / dd, uy = dy / dd, side = Math.sin(f.ft * f.zf * Math.PI * 2) * LF.zigzag.amp;   // 지그재그: 진행 방향 옆으로
          f.x += (ux * spd + -uy * f.bend * 0.3) * dt; f.y += (uy * spd + ux * f.bend * 0.3) * dt + (-ux) * side * dt * 4; f.z += dz / dd * spd * dt;
        }
      } else if (f.state === 'pin') {                          // 숲 안으로 길 안내: 펭귄보다 앞(안쪽)에서 맴돌다 다가오면 더 안쪽으로
        f.ph += dt / f.per; if (f.ph >= 1) f.ph -= 1;
        const GD = LF.guide;
        if (f.lead == null) { f.lead = lerp(GD.lead[0], GD.lead[1], Math.random()); f.gy = lerp(GD.yBack[0], GD.yBack[1], Math.random()); f.gd = inlandDist(f.px, f.py); }
        const pd = Math.max(0, inlandDist(p.x, p.y));
        f.gd = Math.min(GD.endD, Math.max(f.gd, pd + f.lead));   // 뒤로 물러나지 않고 앞으로만
        const tx = is.shoreAt(laneY - f.gy) + is.side * f.gd, ty = laneY - f.gy + Math.sin(S.time * 0.4 + f.seed) * GD.wander;
        const tz = terrainHeightAt(tx, ty) + (GD.height || 0.9) + Math.sin(S.time * 0.7 + f.seed * 2) * GD.wander;
        const DR = LF.drift, ps = Math.hypot(p.vx, p.vy);    // 펭귄 속도에 맞춰 (확 가버리지 않게)
        const dx = tx - f.px, dy = ty - f.py, dz = tz - f.pz, dd = Math.hypot(dx, dy, dz), v = Math.min(dd, clamp(Math.max(ps * DR.speedMul, dd * 0.6), DR.minSpeed, DR.maxSpeed) * dt);
        if (f.fadeAt && S.time > f.fadeAt) { f.state = 'fade'; continue; }
        if (dd > 1e-4) { f.px += dx / dd * v; f.py += dy / dd * v; f.pz += dz / dd * v; }
        f.x = f.px + Math.sin(S.time * 0.5 + f.seed) * LF.pinDrift; f.y = f.py; f.z = f.pz;
      } else if (f.state === 'fade') { f.vis = Math.max(0, f.vis - dt * 2); }
    }
    // 서서히 박자 맞추기: 같은 바위에서 누가 켜지면, sync 인 이웃의 위상을 조금 앞당기고 주기도 평균 쪽으로
    if (flashed.size) for (const f of lf.flies) {
      if (f.state !== 'sit' || !f.sync || flashed.has(f)) continue;
      for (const g2 of flashed.keys()) if (g2.rock === f.rock) { f.ph = Math.min(0.999, f.ph + LF.blink.nudge * f.ph); f.per += (g2.per - f.per) * LF.blink.periodPull; }
    }
  }
  function lfBright(f) {                                       // 깜빡임 밝기 (부드러운 켜짐·꺼짐)
    const LF = C.LAND_FIREFLY, on = (f.state === 'pin' ? LF.pinBlink.on : LF.blink.on) / f.per, x = f.ph;
    if (f.state === 'bur') return f.vis * (0.72 + 0.28 * Math.sin(S.time * 1.7 + f.seed));   // 땅굴 안내 반딧불이: 은은하게 계속
    if (f.state === 'pop') return (C.LAND_FIREFLY.pop.flash || 1) * Math.max(0.6, f.vis);
    if (f.state === 'arrive' || f.state === 'flee' || f.state === 'pre') return 0.75 * f.vis;
    if (f.state === 'fade') return 0.6 * f.vis;
    const bl = x < on ? Math.sin(Math.PI * x / on) : 0.04;        // 꺼진 동안도 아주 희미하게
    if (f.swarmUntil && S.time < f.swarmUntil + 1.5) {          // 우르르르 무리: 한동안 켜진 채 일렁이다 서서히 깜빡임으로
      const k = 1 - smooth(f.swarmUntil - 1.5, f.swarmUntil + 1.5, S.time);
      return Math.max(bl, k * (0.62 + 0.25 * Math.sin(S.time * 7 + f.seed * 5)));
    }
    return bl;
  }
  function landFireflyItems(items) {
    const LF = C.LAND_FIREFLY, lf = S.lf; if (!LF || !lf) return;
    for (const f of lf.flies) {
      if (f.state === 'wait' || f.vis <= 0.01 && f.state !== 'sit' && f.state !== 'pin') continue;
      const c = camSpace(f.x, f.y, f.z); if (c[1] < rig.near + 0.2) continue;
      const pdd = camSpace(S.p.x, S.p.y, S.p.z)[1]; items.push({ d: Math.min(c[1] - 0.02, pdd + 0.015), draw: () => drawLandFirefly(f, c) });   // 숲 어둠보다 위에 (빛이니까 묻히지 않게)
    }
  }
  function drawLandFirefly(f, c) {
    const LF = C.LAND_FIREFLY, sp = lfSprites(), b = lfBright(f) * (1 - fogAt(c[1]) * 0.7);
    if (b < 0.01) return;
    const [sx, sy] = toScreen(c), ppu = pxPerUnit(c[1]), R = Math.max(0.7, f.size * ppu);
    ctx.save(); ctx.globalCompositeOperation = 'lighter';
    // 아주 짧은 꼬리 (움직일 때만)
    const t0 = f.trail[0];
    if (t0 && (f.state === 'flee' || f.state === 'arrive' || f.state === 'pop')) { const q = project(t0[0], t0[1], t0[2]); ctx.globalAlpha = LF.tail.alpha * b; ctx.strokeStyle = sp.P.mid[0]; ctx.lineWidth = Math.max(0.8, R * 0.6); ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(q[0], q[1]); ctx.lineTo(sx, sy); ctx.stroke(); }
    const go = R * LF.glowScale[0] * 2, gm = R * LF.glowScale[1] * 2;
    ctx.globalAlpha = sp.P.outer[1] * b; ctx.drawImage(sp.outer, sx - go, sy - go, go * 2, go * 2);
    ctx.globalAlpha = sp.P.mid[1] * b; ctx.drawImage(sp.mid, sx - gm, sy - gm, gm * 2, gm * 2);
    ctx.globalAlpha = Math.min(1, b); ctx.drawImage(sp.core, sx - R, sy - R, R * 2, R * 2);
    ctx.restore();
  }

  // ── 눈가루: 빙하에 오르내릴 때 발밑에서 흩날림 ───────────
  // 물가루: 둘레로 낮게 퍼지는 아주 작은 방울 여러 개 + 작은 파문 (물기둥·왕관 없음)
  function waterMist(x, y, M) {
    const SD = C.SPLASH_DROPS; if (!SD || !M) return;
    S.drops = S.drops || [];
    const n = Math.round(lerp(M.count[0], M.count[1], Math.random()));
    for (let i = 0; i < n; i++) {
      if (S.drops.length >= SD.max) S.drops.shift();
      const a = Math.random() * Math.PI * 2, r0 = lerp(M.radius[0], M.radius[1], Math.random()), sp = lerp(M.speed[0], M.speed[1], Math.random());
      S.drops.push({ x: x + Math.cos(a) * r0, y: y + Math.sin(a) * r0 * 0.8, z: 0.02, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.8, vz: lerp(M.up[0], M.up[1], Math.random()), size: lerp(M.size[0], M.size[1], Math.pow(Math.random(), 1.5)), t: 0 });
    }
    if (M.ripple) ripple(x, y, M.ripple, 1.0, WC().ripple.alpha * 0.5);
  }
  // 터보건: 젖은 모래·얕은 물에서 발로 찰 때 뒤로 튀는 물방울
  function tobSplash(x, y, dir) {
    const TB = C.PHYSICS.toboggan, SD = C.SPLASH_DROPS, W2 = TB.splash; if (!SD || !W2) return;
    S.drops = S.drops || [];
    const n = Math.round(lerp(W2.count[0], W2.count[1], Math.random()));
    for (let i = 0; i < n; i++) {
      if (S.drops.length >= SD.max) S.drops.shift();
      const a = dir + Math.PI + (Math.random() - 0.5) * W2.spread, sp = lerp(W2.speed[0], W2.speed[1], Math.random());
      S.drops.push({ x: x + (Math.random() - 0.5) * 0.12, y: y + (Math.random() - 0.5) * 0.12, z: 0.03, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, vz: lerp(W2.up[0], W2.up[1], Math.random()), size: lerp(W2.size[0], W2.size[1], Math.random()), t: 0 });
    }
  }
  // 터보건: 발로 찰 때 모래 알갱이 (눈가루 입자 재사용, 색만 다르게)
  function tobPuff(x, y, z) {
    const TB = C.PHYSICS.toboggan, SP = C.SNOW_PUFF; if (!SP || !TB) return;
    S.snow = S.snow || [];
    const n = Math.round(lerp(TB.puff.count[0], TB.puff.count[1], Math.random()));
    for (let i = 0; i < n; i++) {
      if (S.snow.length >= SP.max) S.snow.shift();
      const a = Math.random() * Math.PI * 2, sp = lerp(0.3, 1.0, Math.random());
      S.snow.push({ x, y, z: z + 0.02, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * 0.6, vz: lerp(0.8, 1.6, Math.random()), t: 0, life: lerp(0.35, 0.6, Math.random()), size: lerp(0.012, 0.026, Math.random()), col: TB.puff.color });
    }
  }
  function snowPuff(x, y, z, big) {
    const SP = C.SNOW_PUFF; if (!SP) return;
    S.snow = S.snow || [];
    const n = Math.round(lerp(...(big ? SP.landCount : SP.count), Math.random()));
    for (let i = 0; i < n; i++) {
      if (S.snow.length >= SP.max) S.snow.shift();
      const a = Math.random() * Math.PI * 2, s = lerp(SP.speed[0], SP.speed[1], Math.random());
      S.snow.push({ x: x + Math.cos(a) * 0.15, y: y + Math.sin(a) * 0.12, z: z + 0.03, vx: Math.cos(a) * s, vy: Math.sin(a) * s * 0.6, vz: lerp(SP.up[0], SP.up[1], Math.random()), t: 0, life: lerp(SP.life[0], SP.life[1], Math.random()), size: lerp(SP.size[0], SP.size[1], Math.random()) });
    }
  }
  // 물방울: 빠진 자리 둘레로 튀었다 떨어짐. 수면에 닿으면 아주 작은 파문
  function splashDrops(x, y, vz) {
    const SD = C.SPLASH_DROPS; if (!SD) return;
    S.drops = S.drops || [];
    const k = clamp(vz / 5, 0.3, 1.4), R = Math.random, add = (q) => { if (S.drops.length >= SD.max) S.drops.shift(); S.drops.push(q); };
    const n = Math.round(lerp(SD.count[0], SD.count[1], R()) + vz * SD.perSpeed);
    for (let i = 0; i < n; i++) {
      const a = R() * Math.PI * 2, s = lerp(SD.speed[0], SD.speed[1], R()) * k, r0 = 0.2 + R() * 0.2;
      add({ x: x + Math.cos(a) * r0, y: y + Math.sin(a) * r0 * 0.8, z: 0.05, vx: Math.cos(a) * s, vy: Math.sin(a) * s, vz: lerp(SD.up[0], SD.up[1], R()) * k * (1 - 0.5 * R()), size: lerp(SD.size[0], SD.size[1], Math.pow(R(), 2)), t: 0 });
    }
    if (SD.crown) {                                            // 물 왕관: 둘레 고리에서 위로 솟는 큰 방울들 (고르게 퍼진 각도)
      const CR = SD.crown, nc = Math.round(lerp(CR.count[0], CR.count[1], R()) * Math.min(1.3, 0.6 + k * 0.5));
      for (let i = 0; i < nc; i++) { const a = (i + R() * 0.6) / nc * Math.PI * 2, r0 = lerp(CR.radius[0], CR.radius[1], R()), o = lerp(CR.out[0], CR.out[1], R()) * k;
        add({ x: x + Math.cos(a) * r0, y: y + Math.sin(a) * r0 * 0.8, z: 0.04, vx: Math.cos(a) * o, vy: Math.sin(a) * o * 0.8, vz: lerp(CR.up[0], CR.up[1], R()) * k, size: lerp(CR.size[0], CR.size[1], Math.pow(R(), 1.5)), t: 0, big: true }); }
      const SP2 = SD.spray, ns = Math.round(lerp(SP2.count[0], SP2.count[1], R()) * k);   // 잔 물보라: 빠르고 작게, 사방으로
      for (let i = 0; i < ns; i++) { const a = R() * Math.PI * 2, o = lerp(SP2.out[0], SP2.out[1], R()) * k;
        add({ x: x + Math.cos(a) * 0.15, y: y + Math.sin(a) * 0.12, z: 0.08, vx: Math.cos(a) * o, vy: Math.sin(a) * o * 0.8, vz: lerp(SP2.up[0], SP2.up[1], R()) * k, size: lerp(SP2.size[0], SP2.size[1], R()), t: 0 }); }
      S.sheets = S.sheets || []; S.sheets.push({ x, y, t: 0, k, ph: R() * 6.28 });
    }
  }
  function stepDrops(dt) {
    const SD = C.SPLASH_DROPS; if (!SD || !S.drops || !S.drops.length) return;
    for (const q of S.drops) { q.t += dt; q.vz -= SD.gravity * dt; q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt;
      if (q.z <= 0 && q.vz < 0) { q.dead = true; if (sim && SD.ring > 0 && q.size > 0.012) sim.drop(q.x, q.y, 0.12, -0.004 * SD.ring); } }
    S.drops = S.drops.filter((q) => !q.dead && q.t < 2);
    if (S.sheets) { for (const s of S.sheets) s.t += dt; S.sheets = S.sheets.filter((s) => s.t < SD.sheet.life); }
  }
  function snowTrail(dt) {   // 빙하 위 슬라이딩: 몸 뒤로 낮게 흘러감 (초당 rate, 속도에 비례) · 걷기: 걸음마다 2~3알 (물리는 읽기만)
    const SP = C.SNOW_PUFF, TR = SP && SP.trail, p = S.p; if (!TR || p.mode !== 'floe' || p.air || !p.floe) { S.snowAcc = 0; return; }
    const f = p.floe, sp = Math.hypot(p.vx, p.vy), bx = sp > 0.05 ? -p.vx / sp : -Math.cos(p.face), by = sp > 0.05 ? -p.vy / sp : -Math.sin(p.face);
    const one = (k) => { const R = Math.random, a = (R() - 0.5) * 1.2, s2 = lerp(TR.speed[0], TR.speed[1], R()), c = Math.cos(a), sn = Math.sin(a), dx = bx * c - by * sn, dy = bx * sn + by * c;
      if (S.snow.length >= SP.max) S.snow.shift();
      S.snow.push({ x: p.x + bx * 0.18, y: p.y + by * 0.12, z: p.z + 0.02, vx: dx * s2 + (f.vx || 0), vy: dy * s2 * 0.6 + (f.vy || 0), vz: lerp(TR.up[0], TR.up[1], R()) * k, t: 0, life: lerp(TR.life[0], TR.life[1], R()), size: lerp(SP.size[0], SP.size[1], R()) * TR.sizeMul }); };
    S.snow = S.snow || [];
    if (p.sliding) { S.snowAcc = (S.snowAcc || 0) + TR.rate * (1 + sp * TR.perSpeed) * dt; while (S.snowAcc >= 1) { S.snowAcc -= 1; one(0.5); } }
    else if (p.stepN != null && p.stepN !== S.snowStep) { S.snowStep = p.stepN; if (sp > 0.1) { const n = 2 + (Math.random() < 0.5 ? 1 : 0); for (let i = 0; i < n; i++) one(1); } }
  }
  function stepSnow(dt) {
    snowTrail(dt);
    const SP = C.SNOW_PUFF; if (!SP || !S.snow) return;
    const k = Math.exp(-SP.drag * dt);
    const sw = SP.swirl || 0;
    for (const q of S.snow) { q.t += dt; if (sw && !q.col) { q.vx += (Math.random() - 0.5) * sw * 6 * dt; q.vy += (Math.random() - 0.5) * sw * 6 * dt; q.vz += (Math.random() - 0.5) * sw * 4 * dt; } q.vx *= k; q.vy *= k; q.vz = q.vz * k - (q.col ? 3.5 : SP.gravity) * dt; q.x += q.vx * dt; q.y += q.vy * dt; q.z += q.vz * dt; }
    S.snow = S.snow.filter((q) => q.t < q.life);
  }
  function dropItems(items) {
    const SD = C.SPLASH_DROPS; if (!SD || ((!S.drops || !S.drops.length) && (!S.sheets || !S.sheets.length))) return;
    items.push({ d: camSpace(S.p.x, S.p.y, 0)[1] - 0.06, draw: () => {
      const col = SD.color.join(',');
      // 물 왕관: 둘레 고리에서 들쭉날쭉한 윗선까지 옅은 막 + 윗선은 밝게 (솟았다 무너짐)
      if (SD.sheet && S.sheets) for (const s of S.sheets) {
        const SH = SD.sheet, u = s.t / SH.life, hgt = SH.height * s.k * Math.sin(Math.PI * Math.min(1, u * 1.1)), rad = lerp(SH.radius[0], SH.radius[1], Math.sqrt(u)) * (0.7 + 0.3 * s.k), n = SH.points;
        const base = [], top = [];
        for (let i = 0; i <= n; i++) {
          const a = i / n * Math.PI * 2 + s.ph, j = 0.55 + 0.45 * Math.abs(Math.sin(a * 2.5 + s.ph * 3) * Math.cos(a * 4.1 - s.ph));   // 들쭉날쭉한 높이
          const bx = s.x + Math.cos(a) * rad, by = s.y + Math.sin(a) * rad * 0.8, ro = rad * (1 + SH.lean * u);
          base.push(camSpace(bx, by, 0)); top.push(camSpace(s.x + Math.cos(a) * ro, s.y + Math.sin(a) * ro * 0.8, hgt * j));
        }
        if (base.some((c2) => c2[1] < rig.near) || top.some((c2) => c2[1] < rig.near)) continue;
        const B = base.map(toScreen), T = top.map(toScreen), fade = (1 - u) * (1 - u);   // 빠르게 사라짐
        ctx.fillStyle = `rgb(${col})`; ctx.globalAlpha = SH.alpha * fade;
        for (let i = 0; i < n; i++) { ctx.beginPath(); ctx.moveTo(B[i][0], B[i][1]); ctx.lineTo(B[i + 1][0], B[i + 1][1]); ctx.lineTo(T[i + 1][0], T[i + 1][1]); ctx.lineTo(T[i][0], T[i][1]); ctx.closePath(); ctx.fill(); }
        ctx.strokeStyle = `rgb(${col})`; ctx.globalAlpha = SH.rimAlpha * fade; ctx.lineWidth = Math.max(0.7, SH.width * pxPerUnit(base[0][1])); ctx.lineJoin = 'round';
        ctx.beginPath(); T.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke();
      }
      ctx.fillStyle = `rgb(${col})`;
      for (const q of S.drops || []) { const c = camSpace(q.x, q.y, q.z); if (c[1] < rig.near) continue; const [sx, sy] = toScreen(c), r = Math.max(SD.minPx || 0.6, q.size * pxPerUnit(c[1]));
        ctx.globalAlpha = SD.alpha * Math.min(1, q.t * 20); ctx.beginPath(); ctx.ellipse(sx, sy, r, r * (1 + Math.min(1.2, Math.abs(q.vz) * 0.15)), 0, 0, Math.PI * 2); ctx.fill();   // 빠를수록 세로로 살짝 늘어남
        if (q.big && SD.highlight && r > 1.4) { ctx.fillStyle = '#ffffff'; ctx.globalAlpha = SD.highlight * SD.alpha * Math.min(1, q.t * 20); ctx.beginPath(); ctx.arc(sx - r * 0.3, sy - r * 0.3, r * 0.35, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = `rgb(${col})`; } }
      ctx.globalAlpha = 1;
    } });
  }
  function snowItems(items) {
    const SP = C.SNOW_PUFF; if (!SP || !S.snow || !S.snow.length) return;
    items.push({ d: camSpace(S.p.x, S.p.y, S.p.z)[1] - 0.05, draw: () => {
      ctx.fillStyle = `rgb(${SP.color.join(',')})`;
      const base = `rgb(${SP.color.join(',')})`;
      for (const q of S.snow) { const c = camSpace(q.x, q.y, q.z); if (c[1] < rig.near) continue; const [sx, sy] = toScreen(c), r = Math.max(q.col ? 0.7 : (SP.minPx || 0.7), q.size * pxPerUnit(c[1]) * (q.col ? 1 : 1 + ((SP.grow || 1) - 1) * q.t / q.life));
        ctx.fillStyle = q.col ? `rgb(${q.col.join(',')})` : base;
        ctx.globalAlpha = SP.alpha * (1 - q.t / q.life) * Math.min(1, q.t * 12); ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.fill(); }
      ctx.globalAlpha = 1;
    } });
  }

  // 디버그 오버레이 (?debug=terrain): 지면 선 · 구역 색 · 해안선 · 바위 (반투명)
  function drawTerrainDebug() {
    const is = S.islands[0]; if (!is) return;
    const laneY = C.lane ? C.lane.y : 0, DC = IT.debugColors;
    ctx.save(); ctx.globalAlpha = 0.75; ctx.lineWidth = 2.5;
    let prev = null;
    for (let d = 0; d <= IT.ground.maxDist; d += 0.5) {
      const x = is.shoreAt(laneY) + is.side * d, c = camSpace(x, laneY, terrainHeightAt(x, laneY)); if (c[1] < rig.near) { prev = null; continue; }
      const sp = toScreen(c), zn = zoneAt(d).z.name;
      if (prev) { ctx.strokeStyle = `rgb(${DC[zn].join(',')})`; ctx.beginPath(); ctx.moveTo(prev[0], prev[1]); ctx.lineTo(sp[0], sp[1]); ctx.stroke(); }
      prev = sp;
    }
    for (const z of IT.zones) { if (z.to > IT.ground.maxDist) continue; const x = is.shoreAt(laneY) + is.side * z.to, a = project(x, laneY, terrainHeightAt(x, laneY)); if (a[2] < rig.near) continue; ctx.fillStyle = 'rgba(255,255,255,0.8)'; ctx.font = '11px sans-serif'; ctx.fillText(z.name + ' |', a[0] - 40, a[1] - 8); }
    { const x = is.shoreAt(laneY), a = project(x, laneY, 0), b = project(x, laneY, 3); if (a[2] > rig.near) { ctx.strokeStyle = 'rgba(80,200,255,0.9)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke(); ctx.fillStyle = 'rgba(80,200,255,0.9)'; ctx.fillText('shoreX ' + x.toFixed(1), b[0] + 4, b[1]); } }
    for (const r of S.rocks || []) { const e = groundEllipse(r.x, r.y, r.R, terrainHeightAt(r.x, r.y)); if (!e) continue; ctx.strokeStyle = 'rgba(255,90,90,0.9)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.ellipse(e.x, e.y, e.rx, Math.max(2, e.ry), 0, 0, Math.PI * 2); ctx.stroke(); ctx.fillStyle = 'rgba(255,90,90,0.9)'; ctx.fillText('rock d' + r.d, e.x + e.rx + 3, e.y); }
    ctx.restore();
  }
  function drawIslandGround() {
    if (IT) { drawTerrain(); return; }
    const h = C.world.shoreHeight;
    for (const is of S.islands) {
      const d = camSpace(is.shoreX, clamp(cam.y, -is.ry, is.ry), 0)[1];
      if (d < -is.rx * 2) continue;
      const fog = fogAt(Math.max(d, 0), C.FOG.mountain);
      ctx.fillStyle = mixFog(C.DEPTH.dryColor, fog); fillPoly(projPoly(is.shape.map(([x, y]) => [x, y, h])));   // 마른 모래 (완만해서 옆면 없음)
    }
  }

  // 해안: 젖은 땅(어둡게) → 얇은 물막 → 물 끝선의 옅은 흰 선 → 물막 위 작은 파문 → 발자국
  // 해안 그라데이션: 해안선을 따라 놓인 띠들을 한 장씩 채움 (선 없이 색·투명도만)
  function shoreBand(d0, d1, z, segs) {
    const outer = [], inner = [];
    for (const q of segs) { outer.push([q.x + q.nx * d0, q.y + q.ny * d0, z]); inner.push([q.x + q.nx * d1, q.y + q.ny * d1, z]); }
    return projPoly(outer.concat(inner.reverse()));
  }
  // 띠 사이에 이음선이 생기지 않도록, 모두 물가에서 시작하는 겹친 면을 바깥부터 쌓아 목표 알파를 만듦
  // A_i = 1 - (1 - A_{i+1})(1 - α_i)  →  α_i = 1 - (1 - A_i) / (1 - A_{i+1})
  function nestedBands(n, edgeOf, targetOf, polyOf) {
    let outer = 0;
    for (let i = n - 1; i >= 0; i--) {
      const A = clamp(targetOf(i), 0, 0.99), al = 1 - (1 - A) / (1 - outer);
      if (al > 0.002) { ctx.globalAlpha = al; fillPoly(polyOf(edgeOf(i))); }
      outer = Math.max(outer, A);
    }
  }
  function visibleShore() {
    const ws = washShape(), R = C.DEPTH.viewRange;
    return ws.segs.filter((q) => Math.hypot(q.x - cam.x, q.y - cam.y) < R);
  }
  // 얕은 물: 모래색이 비치다가(alpha 0.65) 깊어질수록 투명 → 깊은 물
  // 해안선 경계: 바다색이 모래 쪽으로 살짝 번져 땅 끝이 칼로 자른 듯 보이지 않게 (땅 위, 물가 → 안쪽으로 옅어짐)
  // 해안선 번짐용: 땅을 그리기 직전의 바다를 번짐 띠 크기만큼 떠 둠 → 그 바다 그림을 땅 끝 위로 서서히 번지게 (색을 따로 맞출 필요 없음)
  const featherCv = document.createElement('canvas'), featherG = featherCv.getContext('2d'); let featherPat = null;
  function snapSeaForFeather() {
    featherPat = null; const F = C.DEPTH.landFeather; if (!F || !F.fromSea) return;
    const segs = visibleShore(); if (segs.length < 2) return;
    const poly = shoreBand(F.outer, -F.width, C.world.shoreHeight + 0.003, segs); if (poly.length < 3) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of poly) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    x0 = Math.max(0, Math.floor(x0) - 2); y0 = Math.max(0, Math.floor(y0) - 2); x1 = Math.min(W, Math.ceil(x1) + 2); y1 = Math.min(H, Math.ceil(y1) + 2);
    if (x1 - x0 < 2 || y1 - y0 < 2) return;
    const s = F.fromSea * DPR, bw = Math.max(2, Math.ceil((x1 - x0) * s)), bh = Math.max(2, Math.ceil((y1 - y0) * s));
    fitCv(featherCv, bw, bh); featherG.imageSmoothingEnabled = true; featherG.clearRect(0, 0, bw, bh);
    featherG.drawImage(canvas, x0 * DPR, y0 * DPR, (x1 - x0) * DPR, (y1 - y0) * DPR, 0, 0, bw, bh);
    featherPat = ctx.createPattern(featherCv, 'no-repeat'); if (!featherPat || !featherPat.setTransform) { featherPat = null; return; }
    featherPat.setTransform(new DOMMatrix([(x1 - x0) / bw, 0, 0, (y1 - y0) / bh, x0, y0]));
  }
  function drawShoreFeather() {
    const F = C.DEPTH.landFeather; if (!F) return;
    const segs = visibleShore(); if (segs.length < 2) return;
    const fog = fogAt(Math.max(0, camSpace(segs[segs.length >> 1].x, segs[segs.length >> 1].y, 0)[1]), C.FOG.mountain); if (fog > 0.97) return;
    const sh = C.world.shoreHeight;
    ctx.fillStyle = featherPat || `rgb(${(F.color || BG).join(',')})`; const N = F.strips;
    nestedBands(N, (i) => -(i + 1) / N * F.width, (i) => F.alpha * Math.pow(1 - (i + 0.5) / N, F.power) * (1 - fog), (d1) => shoreBand(F.outer, d1, sh + 0.003, segs));
    ctx.globalAlpha = 1;
  }
  function drawShallows() {
    const D = C.DEPTH, segs = visibleShore();
    if (segs.length < 2) return;
    const d0c = camSpace(segs[segs.length >> 1].x, segs[segs.length >> 1].y, 0)[1], fog = fogAt(Math.max(d0c, 0), C.FOG.mountain);
    if (fog > 0.97) return;
    ctx.fillStyle = `rgb(${D.sandColor.join(',')})`;
    const n = D.strips, maxD = D.slope, target = (d) => D.sandAlpha * (1 - smooth(0, D.shallowEnd, Math.pow(smooth(0, D.slope, d), D.power))) * (1 - fog);
    nestedBands(n, (i) => (i + 1) / n * maxD, (i) => target((i + 0.5) / n * maxD), (d1) => shoreBand(-0.3, d1, 0, segs));
    const ES = D.edgeSoft; if (ES) {   // 해안선 경계를 부드럽게: 젖은 모래색이 물 쪽으로 번지며 사라짐 (딱딱한 끝선 없이)
      ctx.fillStyle = `rgb(${ES.color.join(',')})`; const NE = ES.strips;
      nestedBands(NE, (i) => -0.05 + (i + 1) / NE * ES.width, (i) => ES.alpha * Math.pow(1 - (i + 0.5) / NE, ES.power) * (1 - fog), (d1) => shoreBand(-0.05, d1, 0.002, segs)); }
    ctx.globalAlpha = 1;
  }
  // 파도 열차 그리기: 파면마다 밝은 띠 + 바로 뒤 어두운 골 (선 없이 명암 면). 저해상도 두 장에 그려 부드럽게 키움
  const crestCv = document.createElement('canvas'), crestG = crestCv.getContext('2d');
  const troughCv = document.createElement('canvas'), troughG = troughCv.getContext('2d');
  // ── 묶어 칠하기 (BAKE.batch): 한 오프스크린 안은 색이 하나라 같은 층·같은 진하기(1/4095)의 사각형은 경로 하나로 한 번에 칠해도 결과가 같음 ──
  const BQ = () => (C.BAKE && C.BAKE.batchLevels) || 4095;   // 묶을 때 진하기 단계 수 (적을수록 묶음이 커져 칠하는 횟수가 줄어듦)
  const SEGM = () => (C.BAKE && C.BAKE.batchMod) || 4;
  const BK = (kind) => !!(C.BAKE && C.BAKE.enabled && C.BAKE.batch && (C.BAKE.batch === true || C.BAKE.batch === kind)), batM = new Map();
  function batQuad(g2, layer, al, sp) {
    const q = Math.round(Math.min(1, al) * BQ()); if (q <= 0) return;
    if (C.BAKE.cull !== false && ((sp[0][0] < -4 && sp[1][0] < -4 && sp[2][0] < -4 && sp[3][0] < -4) || (sp[0][0] > W + 4 && sp[1][0] > W + 4 && sp[2][0] > W + 4 && sp[3][0] > W + 4) || (sp[0][1] < -4 && sp[1][1] < -4 && sp[2][1] < -4 && sp[3][1] < -4) || (sp[0][1] > H + 4 && sp[1][1] > H + 4 && sp[2][1] > H + 4 && sp[3][1] > H + 4))) { S.cullW = (S.cullW || 0) + 1; return; }   // 화면 밖 조각은 건너뜀
    let mm = batM.get(g2); if (!mm) batM.set(g2, (mm = new Map()));
    const key = layer * 4096 + q; let pa = mm.get(key); if (!pa) mm.set(key, (pa = new Path2D()));
    pa.moveTo(sp[0][0], sp[0][1]); pa.lineTo(sp[1][0], sp[1][1]); pa.lineTo(sp[2][0], sp[2][1]); pa.lineTo(sp[3][0], sp[3][1]); pa.closePath();
  }
  // 그린 영역 (화면 좌표) 추적 → 오프스크린을 화면에 얹을 때 그 부분만 (BAKE.clip). 보간 여백만큼 넓혀 결과는 같음
  const bbM = new Map(), BBC = () => !!(C.BAKE && C.BAKE.enabled && C.BAKE.clip);
  function bbAdd(g2, sp) { let b = bbM.get(g2); if (!b) bbM.set(g2, (b = [Infinity, Infinity, -Infinity, -Infinity])); for (const q of sp) { if (q[0] < b[0]) b[0] = q[0]; if (q[1] < b[1]) b[1] = q[1]; if (q[0] > b[2]) b[2] = q[0]; if (q[1] > b[3]) b[3] = q[1]; } }
  function bbReset(g2) { const b = bbM.get(g2); if (b) { b[0] = b[1] = Infinity; b[2] = b[3] = -Infinity; } }
  function upDraw(cv, g2, res) {   // 오프스크린(cv, 해상도 res) 을 화면 전체로 늘려 그리는 것과 같은 결과를, 그린 부분만
    const w = cv.width, h = cv.height, b = bbM.get(g2);
    if (!BBC() || !b || !(b[2] >= b[0])) { ctx.drawImage(cv, 0, 0, W, H); return; }
    const m = (C.BAKE.clipMargin || 4), x0 = Math.max(0, Math.floor(b[0] * res) - m), y0 = Math.max(0, Math.floor(b[1] * res) - m), x1 = Math.min(w, Math.ceil(b[2] * res) + m), y1 = Math.min(h, Math.ceil(b[3] * res) + m);
    if (x1 <= x0 || y1 <= y0) return;
    const kx = W / w, ky = H / h; ctx.drawImage(cv, x0, y0, x1 - x0, y1 - y0, x0 * kx, y0 * ky, (x1 - x0) * kx, (y1 - y0) * ky);
  }
  function batFlush(g2) { const mm = batM.get(g2); if (!mm || !mm.size) return; for (const [key, pa] of mm) { g2.globalAlpha = (key & 4095) / BQ(); g2.fill(pa); } mm.clear(); }
  function drawShoreTrain() {
    const ws = washShape(), TR = C.SHORE_WASH.train, tb = ws.table, segs = visibleShore().filter((_, i) => i % (TR.segEvery || 1) === 0);   // 구간마다 (띠 진하기가 구간 사이에서 계단처럼 바뀌지 않게)
    if (segs.length < 2 || !ws.waves.length) return;
    const res = offRes(TR.resolution), w = Math.max(8, Math.ceil(W * res)), h = Math.max(8, Math.ceil(H * res));
    for (const cv of [crestCv, troughCv]) fitCv(cv, w, h);
    for (const g2 of [crestG, troughG]) { bbReset(g2); g2.setTransform(1, 0, 0, 1, 0, 0); g2.clearRect(0, 0, w, h); g2.setTransform(res, 0, 0, res, 0, 0); g2.fillStyle = '#000'; }
    const a0 = TR.alpha[0], a1 = TR.alpha[1], peak = TR.alpha[1] * TR.steepBoost;
    const bk = BK('train'); let lay = 0, segI = 0;
    const quad = (g2, a, b, d0a, d1a, d0b, d1b, al) => {
      const pts = [[a.x + a.nx * d0a, a.y + a.ny * d0a, 0], [b.x + b.nx * d0b, b.y + b.ny * d0b, 0], [b.x + b.nx * d1b, b.y + b.ny * d1b, 0], [a.x + a.nx * d1a, a.y + a.ny * d1a, 0]].map((q) => camSpace(...q));
      if (pts.some((c) => c[1] < rig.near + 0.2)) return false;
      const sp = pts.map(toScreen); bbAdd(g2, sp);
      if (bk) { batQuad(g2, lay * SEGM() + segI % SEGM(), Math.min(1, al / peak), sp); return true; }
      g2.globalAlpha = Math.min(1, al / peak);
      g2.beginPath(); sp.forEach((s, j) => { j ? g2.lineTo(s[0], s[1]) : g2.moveTo(s[0], s[1]); }); g2.closePath(); g2.fill();
      return true;
    };
    let any = false, wi = 0;
    for (const wv of ws.waves) { wi++;
      // 구간마다 파면 위치 d (해안선에서 바다 쪽 거리), 그 자리 수심·파장·진하기
      const st = segs.map((q) => {
        const tau = waveArrive(wv, q) - S.time;
        if (tau <= 0 || tau >= tb.Tmax) return null;
        const SW = C.SHORE_WASH.swash, acc = SW && tau < SW.accelTime;   // 도달 직전: 가속하며 앞이 가팔라짐
        const d = acc ? trainDist(tb, SW.accelTime) * Math.pow(tau / SW.accelTime, SW.accelPow) : trainDist(tb, tau), dep = tb.dep(d), lam = TR.speedDeep * Math.sqrt(dep) * TR.gap;
        const sh = Math.min(TR.shoalMax, Math.pow(dep, -TR.shoal));
        const steep = Math.exp(-Math.pow((dep - TR.steepDepth) / 0.09, 2));            // 수심 0.2 부근에서 가팔라짐
        const cd = camSpace(q.x + q.nx * d, q.y + q.ny * d, 0)[1], fade = smooth(TR.fadeDepth, TR.fadeDepth * 2.5, dep) * (1 - smooth(TR.startDist * 0.7, TR.startDist, d)) * (1 - fogAt(cd)) * (TR.nearFade ? smooth(TR.nearFade[0], TR.nearFade[1], cd) : 1);
        const al = lerp(a0, a1, clamp((sh - 1) / (TR.shoalMax - 1), 0, 1)) * Math.min(1.2, wv.amp) * (1 + (TR.steepBoost - 1) * steep) * fade;
        const R = C.DEPTH.viewRange, rf = TR.rangeFade ? 1 - smooth(R * TR.rangeFade, R, Math.hypot(q.x - cam.x, q.y - cam.y)) : 1;   // 그리는 해안 범위 끝에서 서서히 사라짐 (띠가 뚝 끊기지 않게)
        return { d, cw: lam * TR.crest * (1 - TR.steepNarrow * steep) * (acc ? 0.5 + 0.5 * tau / SW.accelTime : 1), tw: lam * TR.trough, al: al * rf };
      });
      for (let i = 0; i < segs.length - 1; i++) {
        const A = st[i], B = st[i + 1];
        if (!A || !B || (A.al < 0.004 && B.al < 0.004)) continue;
        // 구간을 잘게 나눠 진하기를 이어지게 보간 (구간마다 한 가지 진하기라 생기던 계단·뚝 끊김 없앰)
        const NS = TR.sub || 1, lp = (u, v, t) => u + (v - u) * t, pt = (t) => ({ x: lp(segs[i].x, segs[i + 1].x, t), y: lp(segs[i].y, segs[i + 1].y, t), nx: lp(segs[i].nx, segs[i + 1].nx, t), ny: lp(segs[i].ny, segs[i + 1].ny, t) });
        const vt = (t) => ({ d: lp(A.d, B.d, t), cw: lp(A.cw, B.cw, t), tw: lp(A.tw, B.tw, t), al: lp(A.al, B.al, t) });
        for (let k2 = 0; k2 < NS; k2++) {
          segI = i * NS + k2; const t0 = k2 / NS, t1 = (k2 + 1) / NS, a = pt(t0), b = pt(t1), P = vt(t0), Q = vt(t1), al = (P.al + Q.al) / 2;
          if (al < 0.002) continue;
          // 밝은 띠: 가운데가 진하고 양끝이 옅은 3겹 (해안 쪽 앞면이 가파름)
          lay = wi * 8; for (const [u0, u1, k] of [[-0.5, 0.5, 0.45], [-0.3, 0.35, 0.35], [-0.12, 0.18, 0.3]]) lay++, any = quad(crestG, a, b, P.d + P.cw * u0, P.d + P.cw * u1, Q.d + Q.cw * u0, Q.d + Q.cw * u1, al * k) || any;
          // 어두운 골: 밝은 띠 바로 뒤 (바다 쪽)
          lay = wi * 8 + 4; for (const [u0, u1, k] of [[-0.1, 1, 0.4], [0.1, 0.8, 0.35], [0.25, 0.6, 0.3]]) lay++, quad(troughG, a, b, P.d + P.cw * 0.5 + P.tw * u0, P.d + P.cw * 0.5 + P.tw * u1, Q.d + Q.cw * 0.5 + Q.tw * u0, Q.d + Q.cw * 0.5 + Q.tw * u1, al * TR.troughAlpha * k);
        }
      }
    }
    if (bk) { batFlush(crestG); batFlush(troughG); }
    if (!any) return;
    // 알파 마스크(검정) → 색 입히기: source-in 으로 색을 채운 뒤 화면에 얹음
    for (const [g2, col] of [[troughG, TR.dark], [crestG, TR.light]]) {
      g2.setTransform(1, 0, 0, 1, 0, 0); g2.globalAlpha = 1; g2.globalCompositeOperation = 'source-in';
      g2.fillStyle = `rgb(${col.join(',')})`; g2.fillRect(0, 0, w, h); g2.globalCompositeOperation = 'source-over';
    }
    ctx.imageSmoothingEnabled = true; ctx.globalAlpha = peak;
    upDraw(troughCv, troughG, res); upDraw(crestCv, crestG, res);
    ctx.globalAlpha = 1;
  }
  // 해안 파도 위상 (반딧불이용): 그 자리 가까운 구간의 swash 진행 0~1 과 올라오는 중인지
  function washLevelAt(x, y) {
    const ws = washShape(); let best = null, bd = Infinity;
    for (const q of ws.segs) { const d = Math.abs(q.y - y); if (d < bd) { bd = d; best = q; } }
    return best ? (best.level || 0) : 0;
  }
  const wetCv = document.createElement('canvas'), wetG = wetCv.getContext('2d');
  const filmCv = document.createElement('canvas'), filmG = filmCv.getContext('2d');
  function drawShoreWash() {
    const ws = washShape(), Wsh = C.SHORE_WASH, z = C.world.shoreHeight + 0.004, zIn = (dep) => (IT ? C.world.shoreHeight + profileAt(dep) : C.world.shoreHeight) + 0.004;   // 지형 높이를 따라
    if (ws.segs.length < 2) return;
    const d0 = camSpace(ws.is.shoreX, clamp(cam.y, -ws.is.ry, ws.is.ry), 0)[1];
    if (d0 < -ws.is.rx) return;
    const fog = fogAt(Math.max(d0, 0), C.FOG.mountain);
    if (fog > 0.97) return;
    const D = C.DEPTH, segsV = visibleShore();
    // 젖은 모래: 물가 쪽이 가장 어둡고 안쪽으로 갈수록 마른 모래로 (띠 그라데이션)
    ctx.fillStyle = `rgb(${D.wetColor.join(',')})`;
    if (segsV.length > 1) { const NW = D.wetStrips || 8; nestedBands(NW, (i) => -(i + 1) / NW * D.wetSandWidth, (i) => Math.pow(1 - (i + 0.5) / NW, 1.6) * 0.85 * (1 - fog), (d1) => shoreBand(0.05, d1, z - 0.002, segsV)); }   // 부드럽게 마른 모래로
    // 파도 젖음 맵 + 물막: 낮은 해상도 오프스크린 두 장에 칸별 면으로 그려 부드럽게 키움 (선 없음)
    const B = Wsh.bins, maxIn = Wsh.shoreWidth * Wsh.reach * Wsh.binReach;
    const SW = Wsh.swash, res = SW ? offRes(Wsh.resolution) : C.SHADOW_BLUR.wetResolution, w = Math.max(8, Math.ceil(W * res)), h = Math.max(8, Math.ceil(H * res));
    const SHT = Wsh.sheet, fres = SHT ? offRes(SHT.resolution) : res, fw2 = Math.max(8, Math.ceil(W * fres)), fh2 = Math.max(8, Math.ceil(H * fres));
    fitCv(wetCv, w, h); fitCv(filmCv, fw2, fh2);
    bbReset(wetG); bbReset(filmG); wetG.setTransform(1, 0, 0, 1, 0, 0); wetG.clearRect(0, 0, w, h); wetG.setTransform(res, 0, 0, res, 0, 0);
    filmG.setTransform(1, 0, 0, 1, 0, 0); filmG.globalAlpha = 1; filmG.clearRect(0, 0, fw2, fh2); filmG.setTransform(fres, 0, 0, fres, 0, 0);
    wetG.fillStyle = `rgb(${rgbS(PAL.wetSand)})`; filmG.fillStyle = `rgb(${rgbS(PAL.film)})`;
    let anyW = false, anyF = false;
    const at = (q, dep) => camSpace(q.x - q.nx * dep, q.y - q.ny * dep, zIn(dep));
    if (!SW) for (let i = 0; i < segsV.length - 1; i++) {
      const a = segsV[i], b = segsV[i + 1];
      if (!a.wet || !b.wet) continue;
      for (let k = 0; k < B; k++) {
        const d0 = k / B * maxIn, d1 = (k + 1) / B * maxIn;
        const wv = (a.wet[k] + b.wet[k]) / 2;
        // 올라오는 물 앞쪽 밝은 막(해안 쪽으로 갈수록 투명) + 빠진 뒤 남는 얇은 막
        const reach = (a.reach + b.reach) / 2, front = SHT ? 0 : reach > d0 ? Wsh.waterAlpha * clamp(d1 / Math.max(reach, 0.01), 0, 1) : 0;
        const fv = Math.max(front, (SHT ? SHT.residue : Wsh.filmAlpha) * smooth(0, 1, (a.film[k] + b.film[k]) / 2) * (SHT && reach > d1 ? 0 : 1));   // pengbok: 칸 단위 막은 빠진 뒤 남는 얇은 막만
        if (wv < 0.01 && fv < 0.01) continue;
        const pts = [at(a, d0), at(b, d0), at(b, d1), at(a, d1)];
        if (pts.some((c) => c[1] < rig.near)) continue;
        const sp = pts.map(toScreen);
        const path = (g2) => { g2.beginPath(); sp.forEach(([x, y], j) => (j ? g2.lineTo(x, y) : g2.moveTo(x, y))); g2.closePath(); g2.fill(); };
        if (wv >= 0.01) { wetG.globalAlpha = wv * (1 - k / B * 0.5); path(wetG); anyW = true; }   // 가장자리로 갈수록 넓게 옅어짐
        if (fv >= 0.01) { filmG.globalAlpha = Math.min(1, fv); path(filmG); anyF = true; }
      }
    }
    // 이웃 구간 사이를 코사인 보간으로 쪼갬 → 끝선·젖음 경계에 계단이 안 생김
    let segsS = segsV, segI = 0; const bkW = BK('wash');   /* segI: 이웃 구간은 다른 묶음 (맞닿은 가장자리·겹침을 원래처럼 따로 칠함) */
    if (SW && segsV.length > 1) {
      segsS = [];
      const ci = (u, v, t) => u + (v - u) * (1 - Math.cos(Math.PI * t)) / 2;
      for (let i = 0; i < segsV.length - 1; i++) {
        const a = segsV[i], b = segsV[i + 1];
        for (let m = 0; m < SW.sub; m++) {
          const t = m / SW.sub, nx = lerp(a.nx, b.nx, t), ny = lerp(a.ny, b.ny, t), nl = Math.hypot(nx, ny) || 1;
          segsS.push({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), nx: nx / nl, ny: ny / nl, s: lerp(a.s, b.s, t), reach: ci(a.reach, b.reach, t),
            wetR: ci(a.wetR || 0, b.wetR || 0, t), filmR: ci(a.filmR || 0, b.filmR || 0, t), thin: ci(a.thin ?? 1, b.thin ?? 1, t), foam: ci(a.foam || 0, b.foam || 0, t) });
        }
      }
      segsS.push(segsV[segsV.length - 1]);
      // 젖은 모래: [0, wetR] 를 채우고 가장자리 wetEdge 만큼 알파 경사 (먼 곳부터 마름)
      const strip = (g2, a, b, da0, da1, db0, db1, layer) => {
        const pts = [at(a, da0), at(b, db0), at(b, db1), at(a, da1)];
        if (pts.some((c) => c[1] < rig.near)) return false;
        const sq = pts.map(toScreen); bbAdd(g2, sq);
        if (bkW) { batQuad(g2, (layer || 0) * SEGM() + segI % SEGM(), g2.globalAlpha, sq); return true; }
        g2.beginPath(); sq.forEach((sp, j) => { j ? g2.lineTo(sp[0], sp[1]) : g2.moveTo(sp[0], sp[1]); }); g2.closePath(); g2.fill(); return true;
      };
      const E = 5;
      for (let i = 0; i < segsS.length - 1; i++) { segI = i;
        const a = segsS[i], b = segsS[i + 1], wa = a.wetR || 0, wb = b.wetR || 0;
        if (wa > 0.02 || wb > 0.02) {
          const ea = Math.min(SW.wetEdge, wa), eb = Math.min(SW.wetEdge, wb);
          wetG.globalAlpha = 1; if (strip(wetG, a, b, 0, wa - ea, 0, wb - eb)) anyW = true;
          for (let k = 0; k < E; k++) { wetG.globalAlpha = 1 - (k + 0.5) / E; strip(wetG, a, b, wa - ea * (1 - k / E), wa - ea * (1 - (k + 1) / E), wb - eb * (1 - k / E), wb - eb * (1 - (k + 1) / E), 1 + k); }
        }
        // 빠진 뒤 남는 얇은 막: [끝선, filmR] 에 옅게, 바깥으로 갈수록 0
        const fa = Math.max(0, (a.filmR || 0) - a.reach), fb = Math.max(0, (b.filmR || 0) - b.reach);
        if (SHT && (fa > 0.02 || fb > 0.02)) for (let k = 0; k < E; k++) {
          filmG.globalAlpha = SHT.residue * (1 - (k + 0.5) / E);
          if (strip(filmG, a, b, a.reach + fa * k / E, a.reach + fa * (k + 1) / E, b.reach + fb * k / E, b.reach + fb * (k + 1) / E, 10 + k)) anyF = true;
        }
      }
    }
    // pengbok: 올라온 물막 — 물가(투명) → 앞선(은은하게)으로 이어지는 얇은 면 + 군데군데 끊기는 가는 앞선 테두리
    if (SHT) {
      let lay = 0; const n = SHT.strips, quad = (a, b, da0, da1, db0, db1) => {
        const pts = [at(a, da0), at(b, db0), at(b, db1), at(a, da1)];
        if (pts.some((c) => c[1] < rig.near)) return false;
        const sq = pts.map(toScreen); bbAdd(filmG, sq);
        if (bkW) { batQuad(filmG, lay * SEGM() + segI % SEGM(), filmG.globalAlpha, sq); return true; }
        filmG.beginPath(); sq.forEach((s, j) => { j ? filmG.lineTo(s[0], s[1]) : filmG.moveTo(s[0], s[1]); }); filmG.closePath(); filmG.fill(); return true;
      };
      for (let i = 0; i < segsS.length - 1; i++) { segI = i;
        const a = segsS[i], b = segsS[i + 1], thin = ((a.thin ?? 1) + (b.thin ?? 1)) / 2;
        if (a.reach < 0.03 && b.reach < 0.03) continue;
        for (let k = 0; k < n; k++) {                          // 물가 → 앞선: 진하기가 서서히 올라감 (겹치지 않는 띠). 빠질수록 얇아짐
          const u0 = k / n, u1 = (k + 1) / n;
          filmG.globalAlpha = lerp(SHT.alpha[0], SHT.alpha[1], Math.pow(u1, 1.5)) * thin; lay = 20 + k;
          if (quad(a, b, a.reach * u0, a.reach * u1, b.reach * u0, b.reach * u1)) anyF = true;
        }
        const brk = smooth(0.25, 0.6, 0.5 + 0.5 * noise1(a.s / 0.6 + S.time * 0.4));   // 앞선 테두리: 군데군데 끊김
        if (brk > 0.02) { filmG.globalAlpha = SHT.lipAlpha * brk * thin; lay = 60; quad(a, b, a.reach, Math.max(0, a.reach - SHT.lip), b.reach, Math.max(0, b.reach - SHT.lip)); }
      }
    }
    if (bkW) { batFlush(wetG); batFlush(filmG); }
    ctx.imageSmoothingEnabled = true;
    if (anyW) { ctx.globalAlpha = Wsh.wetAlpha * (1 - fog); upDraw(wetCv, wetG, res); }
    if (anyF) { ctx.globalAlpha = (SHT ? 1 : Math.max(Wsh.waterAlpha, Wsh.filmAlpha)) * (1 - fog); upDraw(filmCv, filmG, fres); }
    // 거품: 물막 앞선의 흰 띠 + 그 뒤 성긴 띠 (노이즈로 끊김). 올라올 때 진하고 빠지면서 사라짐
    if (SHT) {                                                 // pengbok: 거품 = 앞선을 따라 가늘게 끊기는 레이스 조각 (구간을 쪼개 무늬를 잘게)
      const FO = Wsh.foam, L = SHT.lace, fr = offRes(SHT.resolution), fw = Math.max(8, Math.ceil(W * fr)), fh = Math.max(8, Math.ceil(H * fr));
      fitCv(crestCv, fw, fh); bbReset(crestG); crestG.setTransform(1, 0, 0, 1, 0, 0); crestG.globalCompositeOperation = 'source-over'; crestG.clearRect(0, 0, fw, fh); crestG.setTransform(fr, 0, 0, fr, 0, 0);
      crestG.fillStyle = `rgb(${rgbS(FO.color)})`;
      let anyFo = false;
      for (let i = 0; i < segsS.length - 1; i++) { segI = i;
        const a = segsS[i], b = segsS[i + 1], fo = ((a.foam || 0) + (b.foam || 0)) / 2;
        if (fo < 0.03 || (a.reach < 0.03 && b.reach < 0.03)) continue;
        for (let m = 0, nsub = SW ? 1 : L.sub; m < nsub; m++) {
          const t0 = m / nsub, t1 = (m + 1) / nsub, s = lerp(a.s, b.s, (t0 + t1) / 2);
          const nz = 0.5 + 0.5 * noise1(s / lerp(L.length[0], L.length[1], 0.5) + 13.7), nz2 = 0.5 + 0.5 * noise1(s * 2.3 - S.time * 0.25 + 71);
          if (nz < L.gap) continue;                            // 끊긴 자리
          const wdt = lerp(L.width[0], L.width[1], nz2) * fo, off = (nz2 - 0.5) * 0.08;
          const P = (q0, q1, t) => ({ x: lerp(q0.x, q1.x, t), y: lerp(q0.y, q1.y, t), nx: lerp(q0.nx, q1.nx, t), ny: lerp(q0.ny, q1.ny, t), reach: lerp(q0.reach, q1.reach, t) });
          const A = P(a, b, t0), Bq = P(a, b, t1);
          const pts = [at(A, Math.max(0, A.reach + off)), at(Bq, Math.max(0, Bq.reach + off)), at(Bq, Math.max(0, Bq.reach + off - wdt)), at(A, Math.max(0, A.reach + off - wdt))];
          if (pts.some((c) => c[1] < rig.near)) continue;
          crestG.globalAlpha = Math.min(1, fo * smooth(L.gap, L.gap + 0.2, nz));
          const sq = pts.map(toScreen); bbAdd(crestG, sq);
          if (bkW) batQuad(crestG, segI % SEGM(), crestG.globalAlpha, sq);
          else { crestG.beginPath(); sq.forEach((sp, j) => { j ? crestG.lineTo(sp[0], sp[1]) : crestG.moveTo(sp[0], sp[1]); }); crestG.closePath(); crestG.fill(); }
          anyFo = true;
        }
      }
      if (bkW) batFlush(crestG);
      if (anyFo) { ctx.globalAlpha = L.alpha * (1 - fog); upDraw(crestCv, crestG, fr); }
    } else { const FO = Wsh.foam, fr = Wsh.train.resolution, fw = Math.max(8, Math.ceil(W * fr)), fh = Math.max(8, Math.ceil(H * fr));
      fitCv(crestCv, fw, fh); crestG.setTransform(1, 0, 0, 1, 0, 0); crestG.globalCompositeOperation = 'source-over'; crestG.clearRect(0, 0, fw, fh); crestG.setTransform(fr, 0, 0, fr, 0, 0);
      crestG.fillStyle = `rgb(${rgbS(FO.color)})`;
      let anyFo = false;
      for (let i = 0; i < segsV.length - 1; i++) {
        const a = segsV[i], b = segsV[i + 1], fo = ((a.foam || 0) + (b.foam || 0)) / 2;
        if (fo < 0.02 || (a.reach < 0.03 && b.reach < 0.03)) continue;
        const lace = 0.5 + 0.5 * noise1(a.s / FO.laceLength + S.time * 0.15);
        for (const [u0, u1, al] of [[-0.15, 1, fo * (1 - FO.lace * (1 - lace))], [1, 1 + FO.trail / FO.width, fo * FO.trailAlpha / FO.alpha * smooth(0.45, 0.75, noise1(a.s / FO.laceLength * 1.7 + 40 - S.time * 0.1) * 0.5 + 0.5)]]) {
          if (al < 0.02) continue;
          const pts = [at(a, Math.max(0, a.reach - FO.width * u0)), at(b, Math.max(0, b.reach - FO.width * u0)), at(b, Math.max(0, b.reach - FO.width * u1)), at(a, Math.max(0, a.reach - FO.width * u1))];
          if (pts.some((c) => c[1] < rig.near)) continue;
          crestG.globalAlpha = Math.min(1, al);
          crestG.beginPath(); pts.forEach((c, j) => { const s = toScreen(c); j ? crestG.lineTo(s[0], s[1]) : crestG.moveTo(s[0], s[1]); }); crestG.closePath(); crestG.fill();
          anyFo = true;
        }
      }
      if (anyFo) { ctx.globalAlpha = FO.alpha * (1 - fog); ctx.drawImage(crestCv, 0, 0, W, H); } }
    // 물 끝선을 따라 반짝이는 푸른 점
    for (const s of S.spark) {
      if (!s.on || !s.z0) continue;
      const k = s.t / s.life, env = Math.min(1, s.t / 0.08) * Math.pow(1 - k, 1.3) * (1 - fog);
      drawUnderwaterLight(s.x, s.y, s.depth, s.size, s.size * 3, s.hue, env, 3, s.z0);
    }
    // 물막 위 작은 파문 (펭귄 발밑)
    for (const r of S.washRipples) {
      const k = r.t / 1.2, e = groundEllipse(r.x, r.y, 0.15 + 0.5 * k, terrainHeightAt(r.x, r.y) + 0.004);
      if (!e) continue;
      ctx.globalAlpha = C.SHORE_WASH.rippleAlpha * (1 - k) * Math.min(1, r.t * 6); ctx.drawImage(shadeRing, e.x - e.rx, e.y - e.ry, e.rx * 2, e.ry * 2);   // 아주 옅게 (발밑 둥근 띠로 보이지 않게)
    }
    // 모래 발자국: 버튼과 같은 발바닥 모양, 팔자로 벌어지고 부드럽게 번짐
    if (!IT) { const FP = C.FOOTPRINTS, sand = pawPrints(FP.color);
      for (const q of S.prints) { if (!q.on) continue; drawPawPrint(sand, q.x, q.y, q.ang, q.side, FP.size, q.t, FP.life, FP.alpha * (1 - fog), terrainHeightAt(q.x, q.y) + 0.004); } }
    ctx.globalAlpha = 1;
  }

  // 산 하나: 바닥 원 + 꼭짓점의 볼록 껍질. 멀수록 안개에 녹아 연회색
  function hull(pts) {
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], up = [];
    for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  }
  function mountainItems(items) {
    for (const is of S.islands) for (const pk of is.peaks) {
      const cb = camSpace(pk.x, pk.y, 0);
      if (cb[1] < pk.r + rig.near) continue;
      const ap = camSpace(pk.x + pk.ax, pk.y + pk.ay, pk.h);
      const base = [];
      for (let i = 0; i < 10; i++) { const a = i / 10 * Math.PI * 2; base.push(camSpace(pk.x + Math.cos(a) * pk.r, pk.y + Math.sin(a) * pk.r, 0)); }
      if (base.some((c) => c[1] < rig.near)) continue;
      const sb = base.map(toScreen), sa = toScreen(ap);
      const minX = Math.min(...sb.map((q) => q[0]), sa[0]), maxX = Math.max(...sb.map((q) => q[0]), sa[0]);
      if (maxX < 0 || minX > W) continue;
      items.push({ d: cb[1], draw: () => {
        const fog = fogAt(cb[1], C.FOG.mountain);
        const shape = hull(sb.concat([sa, toScreen(camSpace(pk.x + pk.ax * 0.5 - pk.r * 0.35 * pk.so, pk.y, pk.h * pk.sh))]));
        ctx.fillStyle = mixTo(COL.mountNear, fog, COL.mountFar); fillPoly(shape);   // 멀수록 밝은 능선, 가까울수록 순흑
        // 한쪽 면을 살짝 밝게 (양감)
        const right = sb.reduce((m, q) => (q[0] > m[0] ? q : m)), low = sb.reduce((m, q) => (q[1] > m[1] ? q : m));
        ctx.fillStyle = mixTo(COL.mountNear.map((v) => v + (255 - v) * PAL.mount.faceLift), fog, COL.mountFar.map((v) => v + (255 - v) * PAL.mount.faceLift));
        fillPoly([sa, right, low]);
      } });
    }
  }

  function penguinView() {
    const p = S.p, c = Math.cos(cam.yaw), s = Math.sin(cam.yaw);
    const fx = Math.cos(p.face), fy = Math.sin(p.face);
    const squash = p.sit ? 0.22 : (S.tapPulse * 0.08 + (slideHeld() && !p.sliding ? 0.1 : 0)) - (p.air && p.vz > 0 ? 0.08 : 0);
    return { fvx: c * fx - s * fy, fvy: s * fx + c * fy, squash };
  }
  // part: 'above' = 수면 위만, 'below' = 수면 아래만. cut = 몸을 감싸는 수면 타원 (지역 좌표)
  // 앞쪽 호(아래로 볼록) 위가 물 밖, 그 아래가 물속
  function drawPenguinFigure(g, u, v, part = 'above', cut = null) {
    const p = S.p;
    if (cut && p.mode === 'water' && !p.air) {
      const { cx, cy, rx, ry } = cut, big = u * 6;
      g.beginPath();
      g.moveTo(cx - big, cy); g.lineTo(cx - rx, cy);
      g.ellipse(cx, cy, rx, ry, 0, Math.PI, 0, true);          // 앞쪽(아래) 반원
      g.lineTo(cx + big, cy);
      if (part === 'below') { g.lineTo(cx + big, cy + big); g.lineTo(cx - big, cy + big); } else { g.lineTo(cx + big, cy - big); g.lineTo(cx - big, cy - big); }
      g.closePath(); g.clip();
      g.translate(0, p.sink * u);
    } else if (part === 'below') return;
    const { fvx, fvy } = v;
    const lm = deg(Math.max(WC().inertiaTilt.accelDeg, C.penguin.iceLeanDeg, C.floe.relief.slopeLeanDeg)); g.rotate(clamp(p.lean.h, -lm, lm));
    if (artReady()) { drawPenguinArt(g, u, v, p); return; }
    // (그림 원화가 아직 없으면 그리지 않음: 예전 도형 펭귄은 지움)
  }


  // ── 펭귄 원화 (PENGUIN_ART): 포즈별 몸 + 눈 + 날개 + 발 조각을 아틀라스에서 그림 ──
  let artImg = null;
  function artReady() {
    const PA = C.PENGUIN_ART, D = window.PENGUIN_ART; if (!PA || !PA.enabled || !D) return false;
    if (!artImg) { artImg = new Image(); artImg.src = D.img; }
    return artImg.complete && artImg.naturalWidth > 0;
  }
  function drawPenguinArt(g, u, v, p) {
    const PA = C.PENGUIN_ART, D = window.PENGUIN_ART, PO = PA.pose, t = S.time;
    const sp = Math.hypot(p.vx, p.vy), inW = p.mode === 'water' && !p.air;
    // 포즈 고르기
    const maxSp = P.penguin.maxSpeed[surfKey(p.mode)] || 2;
    const deepW = inW && p.depth === 'deep';                    // 얕은 물은 걷는 자세 (상륙할 때 반으로 잘려 보이지 않게)
    const onGround = !p.air && !deepW;
    // 얕은 물에서도 해안 가까이(proneDepth)까지는 엎드린 채로 (물에서 올라올 때): 엎드렸던 상태에서만 이어감, 수심이 그보다 얕아지면 일어섬
    const proneW = inW && !deepW && !p.air && PA.proneDepth != null && (p.waterDepth || 0) > PA.proneDepth && (p.artPose ?? 0) > 3.5;
    const walking = onGround && !proneW && !p.sliding && !p.belly && sp > 0.12, amt = walking ? clamp(sp / 1.2, 0.3, 1) : 0;
    const running = walking && sp > PA.run.at * maxSp;
    // 그림용 걸음 위상: 발·뒤뚱·들썩·날개가 모두 같은 박자 (달리면 날개 파닥 박자)
    { const dtA = clamp(t - (p.artPhT ?? t), 0, 0.1); p.artPhT = t;
      if (walking) p.artPh = (p.artPh || 0) + dtA * Math.PI * 2 * (running ? PA.run.flapHz : Math.max(PA.walk.minHz, sp * PA.walk.cyclesPerUnit)); }
    const ph = p.artPh || 0;
    { const dtF = clamp(t - (p.footPhT ?? t), 0, 0.1); p.footPhT = t; if (walking) p.footPh = (p.footPh || 0) + dtF * Math.PI * 2 * Math.min(PA.walk.footMaxHz || 99, Math.max(PA.walk.minHz, sp * PA.walk.cyclesPerUnit)); }   // 발 박자: 달려도 걷는 박자 (최대 footMaxHz) → 발걸음이 눈에 보이게
    const JP = PO.jump;
    if (p.air && !p.wasAir) p.jumpV0 = Math.max(0.1, p.vz);
    if (!p.air && p.wasAir) p.landAt = t;
    p.wasAir = p.air;
    let target = PO.stand;
    const idleNow = onGround && !p.sliding && !p.belly && t - (p.inputAt ?? -9) > 0.25 && sp < 0.6 && !(p.landAt != null && t - p.landAt < JP.landTime);
    const climbK = p.climbAt != null && PA.climb ? (t - p.climbAt) / PA.climb.time : 1;
    if (p.belly || (p.sliding && !deepW) || climbK < PA.climb?.bellyUntil) target = PO.belly;   // 얕은 물(해안)에서도 슬라이딩이면 배로   // 기어오르는 동안 배로
    else if (p.air && p.porpoise) target = PO.swimSlide;   // 푸슝: 몸을 쭉 편 슬라이딩 자세로 날아감
    else if (p.air) target = p.vz > JP.topAt * (p.jumpV0 || 1) ? JP.rise : p.vz > -JP.topAt * (p.jumpV0 || 1) ? (p.superUsed || !JP.lowNoTop ? JP.top : JP.rise) : JP.fall;   // 낮은 점프는 날개 펼친 꼭대기 포즈 없이
    else if (deepW) target = p.sliding ? PO.swimSlide : PO.swim;
    else if (proneW) target = PO.belly;   // 얕은 물: 배를 바닥에 대고 엎드린 채 미끄러져 옴
    else if (p.landAt != null && t - p.landAt < JP.landTime) target = JP.crouch;
    else if (idleNow && PO.idle != null) target = PO.idle;
    if (S.bur && S.bur.under && S.bur.pose != null) target = S.bur.pose;   // 지하: 착지 뒤 엎드림 → 고개 듦
    // 큰 변화(서기 ↔ 헤엄·배)는 사이 포즈를 빠르게 지나가게
    if (p.artPose == null || Math.abs(target - p.artPose) <= 1.01 || p.air || target === PO.idle || Math.round(p.artPose) === PO.idle) p.artPose = target;   // 가만히 포즈는 사이 포즈 없이 바로
    else p.artPose += Math.sign(target - p.artPose) * Math.min(Math.abs(target - p.artPose), PO.blendRate * (t - (p.artT || t)));
    p.artT = t;
    let poseI = clamp(Math.round(p.artPose), 0, D.frames.length - 1);
    // 컷 애니메이션 (원화 컷을 차례로 넘김, 참고 GIF): 걷기 = 숙임 → 덜 숙임 → 똑바로 · 헤엄 = 발 위치가 다른 수평 컷 3장. 컷마다 그려진 발을 그대로 씀
    const CY = PO.cycle, cycDt = clamp(t - (p.cycTT ?? t), 0, 0.1); p.cycTT = t; let cycOn = false;
    if (CY) {
      let seq = null, fr = 0;
      if (walking && poseI === PO.stand && CY.walk) { seq = CY.walk; fr = CY.walkFrame * (running ? CY.runMul : 1); }
      else if (deepW && !p.sliding && poseI === PO.swim && CY.swim && sp > CY.swimMinSpeed) { seq = CY.swim; fr = CY.swimFrame; }
      if (seq) { p.cycT = (p.cycT || 0) + cycDt; const k = Math.floor(p.cycT / fr) % seq.length; if (seq[k] < D.frames.length) { poseI = seq[k]; cycOn = true; } }
      else p.cycT = 0;   // 다시 움직이면 첫 컷부터
    }
    const F = D.frames[poseI];
    { const bq = F.parts.find((q) => q.kind === 'body' || q.kind === 'whole'); if (bq) p.artHalfW = bq.w / 2 * PA.scale; }   // 수면 가림 폭
    const swimLift = clamp((p.artPose - 3) / 3, 0, 1) * (deepW ? 1 : 0);   // 헤엄 포즈일수록 물 위로 띄움
    // 앉기: 땅에서 멈춰 있으면 정면으로 앉음, 움직이면 일어섬
    const SIT = PA.sit, still = onGround && !inW && !p.sliding && !p.belly && sp < SIT.maxDrift && t - (p.inputAt ?? -9) > 0.15 && D.front;   // 입력 없음 (빙하 위 미끄러짐은 무시)
    if (still) { if (p.stillSince == null) p.stillSince = t; } else { if (p.stillSince != null && t - p.stillSince > SIT.delay) p.standUpAt = t; p.stillSince = null; }
    let frontPose = null;
    if (SIT && SIT.enabled && D.front) {
      if (still && t - p.stillSince > SIT.delay) frontPose = t - p.stillSince - SIT.delay < SIT.standTime ? 'stand' : 'sit';
      else if (p.standUpAt != null && t - p.standUpAt < SIT.standTime && onGround && !inW) frontPose = 'stand';
    }
    if (frontPose) { drawPenguinFront(g, u, p, frontPose, t); return; }
    // 방향: 원화는 왼쪽을 봄 → 오른쪽을 보면 좌우 뒤집기. 정면·뒷모습 가까우면 마지막 옆 방향 유지
    if (Math.abs(v.fvx) > 0.15) p.artSide = v.fvx > 0 ? 1 : -1;
    const side = p.artSide || -1;
    const flapK = inW && p.flapAt != null && t - p.flapAt < PA.flap.time ? 1 - (t - p.flapAt) / PA.flap.time : 0;
    g.save();
    g.scale(PA.scale, PA.scale);
    if (walking) g.rotate(Math.sin(ph) * deg(p.mode === 'island' ? PA.walk.waddleDegSand : PA.walk.waddleDeg) * amt);
    if (PA.bellyTilt && poseI === PO.belly && onGround) { g.translate(0, PA.bellyTilt.drop * u); g.rotate(-side * deg(PA.bellyTilt.deg)); }   // 엎드림: 엉덩이를 내려 발끝이 바닥에 닿게
    if (p.air && p.porpoise) { const hs = Math.hypot(p.vx, p.vy) || 1; g.translate(0, -0.2 * u); g.rotate(-side * Math.atan2(p.vz, hs) * 0.8); g.translate(0, 0.2 * u); }   // 날아가는 방향으로 기울임 (오를 땐 머리 위, 내릴 땐 머리 아래)   // 뒤뚱: 발 박자와 같이
    if (swimLift > 0) {
      let top = 0, bot = 0; for (const q of F.parts) { top = Math.min(top, q.y); bot = Math.max(bot, q.y + q.h); }
      const fh = bot - top;
      let dive = fh * PA.waterline.swim;
      const eq = F.parts.find((q) => q.kind === 'eye');
      if (p.sliding && eq && PA.waterline.slideEye != null) dive = -(eq.y + eq.h) - PA.waterline.slideEye;   // 바다 슬라이딩: 눈 바로 아래까지 잠김
      p.artDive = (p.artDive ?? dive) + (dive - (p.artDive ?? dive)) * Math.min(1, (t - (p.artDiveT ?? t)) * 6); p.artDiveT = t;   // 잠기는 깊이는 부드럽게
      g.translate(0, ((-(p.sink || 0) + p.artDive) * swimLift + Math.sin(t * 1.8) * 0.01 - flapK * 0.03) * u);
    }
    if (walking) g.translate(0, -Math.abs(Math.sin(ph)) * PA.walk.bob * amt * u);
    if (PA.toboggan.slapHop > 0 && p.sliding && !deepW && !p.air && (p.mode === 'water' || (p.mode === 'island' && wetAt(p.x, p.y) > 0.15))) { const TB = PA.toboggan; g.translate(0, -Math.abs(Math.sin(Math.PI * t * (TB.paddleHz + sp * TB.paddlePerSpeed))) * TB.slapHop * u); }   // 물가 배치기: 발 파닥 박자에 맞춰 통통통
    // 그림을 오프스크린에 그린 뒤 빛(명암·얼굴·반딧불이)을 입혀 한 번에 올림
    const X0 = -0.9 * u, Y0 = -1.35 * u, RW = 1.8 * u, RH = 1.7 * u, kpx = Math.min(3, DPR * PA.scale * 1.05);
    const opw = Math.ceil(RW * kpx), oph = Math.ceil(RH * kpx);
    if (artCv.width < opw || artCv.height < oph) { artCv.width = Math.max(artCv.width, opw); artCv.height = Math.max(artCv.height, oph); }
    const G = artG; G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'source-over'; G.globalAlpha = 1; G.shadowColor = 'rgba(0,0,0,0)'; G.clearRect(0, 0, opw + 2, oph + 2);
    G.setTransform(kpx, 0, 0, kpx, -X0 * kpx, -Y0 * kpx); G.imageSmoothingEnabled = true;
    G.scale(-side, 1);                                          // side = −1(왼쪽) → 그대로
    const ED = PA.edge, edgeOn = ED && (inW ? ED.inWater : ED.onIce);
    // 눈 깜빡임
    if (!p.blinkAt || t > p.blinkAt + PA.blink.time) p.blinkAt = (p.blinkAt ? t : t + 1) + lerp(PA.blink.every[0], PA.blink.every[1], Math.random());   // 다음 깜빡임
    const blink = t >= p.blinkAt && t < p.blinkAt + PA.blink.time;
    let footI = 0; const feetQ = F.parts.filter((q) => q.kind === 'foot');
    for (const q of F.parts) {
      const [rx, ry, rw, rh] = q.r, x = q.x * u, y = q.y * u, w = q.w * u, h = q.h * u;
      let ang = 0, dy = 0, dx = 0;
      if (q.kind === 'foot') {
        const e = footI++ ? Math.PI : 0;
        if (cycOn) { }   // 컷 애니메이션: 컷에 그려진 발 그대로 (따로 움직이지 않음 → 몸에서 떨어지지 않음)
        else if (walking && PA.walk.swap && feetQ.length === 2) {   // 펭귄 걸음 (참고 GIF): 두 발이 서로 엇갈려 앞뒤로 미끄러지듯 자리를 바꿈. 원화에 그려진 두 발 자리 사이만 오가서 몸 밑에 붙어 있음
          const fph = (p.footPh || 0) * (PA.walk.footMul || 1), A = (PA.walk.shuffle || 0.04) * amt;   // 오른발·왼발 똑같은 폭으로 앞뒤 (반 박자 엇갈림) → 저는 걸음 없음
          const o = feetQ[footI - 1 === 0 ? 1 : 0], cq = q.x + q.w / 2, co = o.x + o.w / 2, CR = (PA.walk.cross ?? 1) * amt;
          const fC = Math.min(cq, co), bC = Math.max(cq, co), fB = (cq < co ? q : o), bB = (cq < co ? o : q);   // 그려진 앞발 자리(원화는 왼쪽을 봄: x 작을수록 앞) · 뒷발 자리
          const u = 0.5 - 0.5 * Math.sin(fph + e);   // 0 = 앞발 자리, 1 = 뒷발 자리. 두 발은 반 박자 엇갈려 서로 앞지름
          const tgt = lerp(fC, bC, u), tgtB = lerp(fB.y + fB.h, bB.y + bB.h, u);
          dx = (tgt - cq) * CR - A * Math.sin(fph + e); dy = (tgtB - (q.y + q.h)) * CR;
          if (PA.walk.debugFeet) (S.footDbg || (S.footDbg = []))[footI - 1] = [+(cq + dx).toFixed(3), +u.toFixed(2)];
          const fwd = Math.max(0, Math.cos(fph + e));                    // 앞으로 나가는 중인 발
          dy += -fwd * PA.walk.footLift * amt; ang = fwd * deg(PA.walk.footSwingDeg) * amt;   // 나가는 발만 살짝 들고 발끝 듦
        }
        else if (walking) {   // 한 발씩
          const fph = ph * (PA.walk.footMul || 1), sw = Math.sin(fph + e);   // footMul: 발은 몸 뒤뚱보다 이 배수로 빠르게 (오도도도)
          const st = PA.walk.footStride * (running ? PA.run.strideMul : 1), cx = -Math.cos(fph + e);
          dy = -Math.max(0, sw) * PA.walk.footLift * amt; dx = (cx > 0 ? cx * PA.walk.backMul : cx) * st * amt; ang = -sw * deg(PA.walk.footSwingDeg) * amt * (running ? 0.6 : 1);   // 뒤로는 덜 (뒤꿈치가 몸에서 떨어져 보이지 않게)
        }
        else if (S.story && p.storySwim) ang = Math.sin(t * PA.swim.paddleHz * (p.storySwim > 1 ? 1.6 : 1) * Math.PI * 2 + e) * deg(PA.swim.paddleDeg);   /* 이야기 장면 물 위·물속: 바다 헤엄과 같은 발 파닥임 (잠수해도) */
        else if ((deepW || proneW) && (p.sliding || sp > 0.3)) ang = Math.sin(t * PA.swim.paddleHz * (p.sliding ? 1.6 : 1) * Math.PI * 2 + e) * deg(PA.swim.paddleDeg);   // 물: 발바닥 파닥파닥
        else if ((p.sliding && !deepW) || p.belly) {   // 발끝을 땅에 대고(아래로 내려 바닥에 닿게), 찰 때 뒤로 쭉
          const TB = PA.toboggan, kk = p.tobKick || 0, bot = q.y + q.h;
          dy = Math.max(0, -bot) * TB.footDrop - kk * 0.02; dx = kk * TB.kickBack * (e ? 0.8 : 1); ang = deg(TB.footDownDeg) - kk * deg(TB.kickDeg) * (e ? 0.8 : 1)
            + Math.sin(t * Math.PI * 2 * (TB.paddleHz + sp * TB.paddlePerSpeed) + e) * deg(TB.paddleDeg);   // 차는 사이에도 이동 속도에 맞춰 빠르게 파닥
        }
      } else if (q.kind === 'flipper') {
        if (flapK > 0) ang = -deg(PA.flap.deg) * (0.5 + 0.5 * Math.sin(t * PA.flap.hz * Math.PI * 2)) * Math.min(1, flapK * 2);   // 물에서 점프: 날개 파닥
        else if (p.air) ang = Math.sin(t * 16) * deg(PA.air.flutterDeg);
        else if (p.sliding && !deepW && !p.belly) { const TB = PA.toboggan; ang = -(p.tobKick || 0) * deg(TB.flipperDeg) + Math.sin(t * Math.PI * 2 * (TB.paddleHz + sp * TB.paddlePerSpeed) + 0.6) * deg(TB.flipperDeg) * 0.35; }   // 날개: 발 파닥 박자와 같이
        else if (running) ang = -deg(PA.run.flipperUpDeg) * (0.8 + 0.2 * Math.sin(t * PA.run.flapHz * Math.PI * 2));   // 달리기: 날개 살짝 들고 파닥
        else if (deepW) ang = Math.sin(t * PA.swim.flipperHz * Math.PI * 2) * deg(PA.swim.flipperDeg);
        else if (walking) ang = Math.sin(ph) * deg(PA.walk.flipperSwayDeg) * (1 - 0.5 * amt);   // 느릿 걸을 때 날개 살짝 흔들
        else ang = Math.sin(t * PA.idle.breathHz * Math.PI * 2) * deg(PA.idle.breathDeg);
      } else if (q.kind === 'whole') {
        G.drawImage(artImg, rx, ry, rw, rh, x, y, w, h);
        if (blink && q.eye) { const E = q.eye; G.shadowColor = 'rgba(0,0,0,0)'; G.fillStyle = `rgb(${E.face.join(',')})`; G.beginPath(); G.ellipse(E.x * u, E.y * u, E.rx * 1.8 * u, E.ry * 1.6 * u, 0, 0, Math.PI * 2); G.fill();
          G.strokeStyle = '#151515'; G.lineWidth = Math.max(0.7, E.ry * 0.6 * u); G.lineCap = 'round'; G.beginPath(); G.moveTo((E.x - E.rx * 1.1) * u, E.y * u); G.quadraticCurveTo(E.x * u, (E.y + E.ry * 0.8) * u, (E.x + E.rx * 1.1) * u, E.y * u); G.stroke(); }
        continue;
      } else if (q.kind === 'eye' && blink) {
        G.drawImage(artImg, rx, ry + rh * 0.45, rw, Math.max(1, rh * 0.15), x, y + h * 0.45, w, Math.max(1, h * 0.15)); continue;
      }
      if (ang || dy || dx) {
        const pxp = x + (q.px ?? 0.5) * w, pyp = y + (q.py ?? 0.5) * h;
        G.save(); G.translate(pxp + dx * u, pyp + dy * u); G.rotate(ang); G.drawImage(artImg, rx, ry, rw, rh, x - pxp, y - pyp, w, h); G.restore();
      } else G.drawImage(artImg, rx, ry, rw, rh, x, y, w, h);
    }
    lightPenguin(G, u, p, F, side, inW, X0, Y0, RW, RH, kpx);
    if (edgeOn) { g.shadowColor = ED.color; g.shadowBlur = ED.blur * u * PA.scale; }
    g.drawImage(artCv, 0, 0, opw, oph, X0, Y0, opw / kpx, oph / kpx);
    g.shadowColor = 'rgba(0,0,0,0)';
    g.restore();
  }

  const artCv = document.createElement('canvas'), artG = artCv.getContext('2d');
  // 캐릭터 빛: ① 아래·등 쪽 그늘(명암) ② 위·앞 쪽 은은한 빛 ③ 얼굴 밝게 ④ 가까운 반딧불이 빛이 비침. 모두 그림 위에만(source-atop)
  const tinySil = document.createElement('canvas'), tinySilG = tinySil.getContext('2d'), litCv = document.createElement('canvas'), litG = litCv.getContext('2d'), blurSil = document.createElement('canvas'), blurSilG = blurSil.getContext('2d');
  function lightPenguin(G, u, p, F, side, inW, X0, Y0, RW, RH, kpx) {
    const L = C.PENGUIN_ART.light; if (!L || !L.enabled) return;
    if (S.story && S.story.scene !== 'cave' && S.story.scene !== 'fall') return;   // 얼음 동굴 이후: 몸 명암(검은 그라데이션) 없이
    G.save(); G.setTransform(kpx, 0, 0, kpx, -X0 * kpx, -Y0 * kpx); G.globalCompositeOperation = 'source-atop';
    const fx = -side;                                           // 화면에서 앞쪽(머리) 방향 부호: side −1(왼쪽 봄) → 앞 = −x
    // 빛 방향: 달 쪽 (화면). 없으면 왼쪽 위
    let lx = -0.8, ly = -0.6;
    if (L.source === 'moon') { const m = moonScreen(), pc = project(p.x, p.y, p.z); if (m) { const dx = m[0] - pc[0], dy = m[1] - (pc[1] - 0.5 * u); const l = Math.hypot(dx, dy) || 1; lx = dx / l; ly = dy / l; } }
    else {   // 빙하와 같은 빛 (월드 고정, 시작 시선의 왼쪽 위) → 화면 방향으로
      const Lw = lightDir(), a = project(p.x, p.y, p.z), b = project(p.x + Lw[0], p.y + Lw[1], p.z + Lw[2] * L.upWeight);
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy); if (l > 1e-3) { lx = dx / l; ly = dy / l; } }
    const cx0 = 0, cy0 = -0.5 * u;
    const sh = inW ? L.shade.water : p.mode === 'island' ? L.shade.land : L.shade.ice;
    if (sh > 0) {   // 그늘: 빛 쪽(밝음) → 반대쪽(어둠)
      const gr = G.createLinearGradient(cx0 + lx * 0.55 * u, cy0 + ly * 0.55 * u, cx0 - lx * 0.55 * u, cy0 - ly * 0.55 * u);
      const sc = L.shade.color.join(','), E = L.shade.edge;   // 빙하 면처럼: 밝은 쪽은 거의 그대로, 가운데를 지나며 비교적 또렷하게 어두워짐
      gr.addColorStop(0, `rgba(${sc},0)`); gr.addColorStop(E[0], `rgba(${sc},${(sh * 0.08).toFixed(3)})`); gr.addColorStop(E[1], `rgba(${sc},${(sh * 0.8).toFixed(3)})`); gr.addColorStop(1, `rgba(${sc},${sh.toFixed(3)})`);
      G.fillStyle = gr; G.fillRect(X0, Y0, RW, RH);
    }
    // 시작 장면: 흰 얼굴을 밝게 (그림 자체를 screen → 흰 부분만 밝아지고 검은 머리는 그대로)
    const eq = F.parts.find((q) => q.kind === 'eye'), wq = F.parts.find((q) => q.kind === 'whole' && q.eye);
    const ex = eq ? (eq.x + eq.w / 2) : wq ? wq.eye.x : null, ey = eq ? (eq.y + eq.h / 2) : wq ? wq.eye.y : null;
    const faceK = S.wentWater ? 0 : L.faceStart;
    if (ex != null && faceK > 0) {
      const pw = artCv.width, ph = artCv.height; if (litCv.width !== pw || litCv.height !== ph) { litCv.width = pw; litCv.height = ph; }
      const LG = litG, fxp = (-side * ex * u - X0) * kpx, fyp = (ey * u + 0.03 * u - Y0) * kpx, R = L.faceRadius * u * kpx;
      LG.setTransform(1, 0, 0, 1, 0, 0); LG.globalCompositeOperation = 'source-over'; LG.clearRect(0, 0, pw, ph); LG.drawImage(artCv, 0, 0);
      const r = LG.createRadialGradient(fxp, fyp, 0, fxp, fyp, R); r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.55, 'rgba(255,255,255,0.7)'); r.addColorStop(1, 'rgba(255,255,255,0)');
      LG.globalCompositeOperation = 'destination-in'; LG.fillStyle = r; LG.fillRect(0, 0, pw, ph); LG.globalCompositeOperation = 'source-over';
      G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'screen'; G.globalAlpha = Math.min(1, faceK); G.drawImage(litCv, 0, 0); G.drawImage(litCv, 0, 0); G.globalAlpha = 1;
      G.globalCompositeOperation = 'source-atop'; G.setTransform(kpx, 0, 0, kpx, -X0 * kpx, -Y0 * kpx);
    }
    // 반딧불이 빛: 가까울수록 그쪽 몸에 색이 비침
    const FL = L.firefly; if (FL && FL.alpha > 0 && !(S.bur && S.bur.under)) {
      const pc = project(p.x, p.y, p.z), py0 = pc[1] + penOffset(), sc = C.PENGUIN_ART.scale;
      const glow = (wx, wy, wz, col, b) => {
        const d = Math.hypot(wx - p.x, wy - p.y, (wz - p.z) * 0.6), k = Math.pow(clamp(1 - d / FL.range, 0, 1), 1.6) * b;
        if (k < 0.01) return;
        const q = project(wx, wy, wz); let lx = (q[0] - pc[0]) / sc, ly = (q[1] - py0) / sc;
        const ll = Math.hypot(lx, ly + 0.5 * u) || 1, m = Math.min(1, (0.75 * u) / ll); lx *= m; ly = (ly + 0.5 * u) * m - 0.5 * u;   // 몸 가장자리 근처로 당김
        const r = G.createRadialGradient(lx, ly, 0, lx, ly, FL.radius * u);
        r.addColorStop(0, `rgba(${col},${(FL.alpha * k).toFixed(3)})`); r.addColorStop(1, `rgba(${col},0)`); G.fillStyle = r; G.fillRect(X0, Y0, RW, RH);
      };
      if (S.ff && (S.ff.vis ?? 1) > 0.05) { let mx = 0, my = 0; for (const m of S.ff.members) { mx += m.x; my += m.y; } const n = S.ff.members.length || 1; glow(mx / n, my / n, -0.05, FL.sea, (S.ff.vis ?? 1) * introVis()); }
      if (S.lf) for (const f of S.lf.flies) { if (f.state === 'wait') continue; const b = lfBright(f); if (b > 0.05) glow(f.x, f.y, f.z, FL.land, b * FL.landMul); }
    }
    G.restore();
  }
  // 정면 그림 (앉음 · 서 있음): 통째로 그리고 숨쉬기 + 눈 깜빡임(얼굴색으로 덮고 감은 눈 선)
  function drawPenguinFront(g, u, p, name, t) {
    const PA = C.PENGUIN_ART, SIT = PA.sit, Fr = window.PENGUIN_ART.front[name]; if (!Fr) return;
    const [rx, ry, rw, rh] = Fr.r, br = name === 'sit' ? 1 + Math.sin(t * SIT.breathHz * Math.PI * 2) * SIT.breath : 1;
    g.save(); g.scale(PA.scale * SIT.scale, PA.scale * SIT.scale * br);
    const ED = PA.edge; if (ED && ED.onIce && ED.parts.includes('front')) { g.shadowColor = ED.color; g.shadowBlur = ED.blur * u * PA.scale; }
    g.drawImage(artImg, rx, ry, rw, rh, Fr.x * u, Fr.y * u, Fr.w * u, Fr.h * u);
    g.shadowColor = 'rgba(0,0,0,0)';
    if (!p.blinkAt || t > p.blinkAt + PA.blink.time) p.blinkAt = (p.blinkAt ? t : t + 1) + lerp(PA.blink.every[0], PA.blink.every[1], Math.random());
    if (t >= p.blinkAt && t < p.blinkAt + PA.blink.time) {
      g.fillStyle = `rgb(${Fr.face.join(',')})`;
      for (const e of Fr.eyes) { g.beginPath(); g.ellipse(e.x * u, e.y * u, e.rx * 1.9 * u, e.ry * 1.6 * u, 0, 0, Math.PI * 2); g.fill(); }
      g.strokeStyle = '#111'; g.lineWidth = Math.max(0.8, e0(Fr) * u); g.lineCap = 'round';
      for (const e of Fr.eyes) { g.beginPath(); g.moveTo((e.x - e.rx * 1.2) * u, e.y * u); g.quadraticCurveTo(e.x * u, (e.y + e.ry * 0.9) * u, (e.x + e.rx * 1.2) * u, e.y * u); g.stroke(); }
    }
    g.restore();
  }
  const e0 = (Fr) => (Fr.eyes[0] ? Fr.eyes[0].ry * 0.5 : 0.01);


  // 헤엄 발: (x0, y0)에서 방향 base(라디안, 캔버스 좌표)로 두 발을 뻗고, 번갈아 위아래로 파닥임
  function drawSwimFeet(g, u, p, x0, y0, base, paddle = false) {
    const F = C.SWIM_FEET; if (!F || !F.enabled) return;
    const sp = Math.hypot(p.vx, p.vy), k = clamp(sp / 1.5, F.idleFlutter, 1.3);
    const fd = paddle && F.paddle ? F.paddle.deg : F.flutterDeg, fh = paddle && F.paddle ? F.paddle.hz : F.flutterHz;
    const ph = S.time * fh * Math.PI * 2 * (0.5 + 0.5 * k), L = u * F.length, W = u * F.width;
    g.save(); g.fillStyle = COL.black;
    for (const e of [-1, 1]) {
      const a = base + e * 0.08 + Math.sin(ph + (e > 0 ? Math.PI : 0)) * deg(fd) * k;
      const ox = x0 + Math.cos(base + Math.PI / 2) * e * u * F.spread * 0.5, oy = y0 + Math.sin(base + Math.PI / 2) * e * u * F.spread * 0.5;
      g.save(); g.translate(ox, oy); g.rotate(a);
      g.beginPath(); g.ellipse(L * 0.45, 0, L * 0.5, W * 0.55, 0, 0, Math.PI * 2); g.fill();            // 다리
      g.beginPath(); g.moveTo(L * 0.75, -W * 0.6); g.lineTo(L * 1.15, -W * 1.1); g.lineTo(L * 1.15, W * 1.1); g.lineTo(L * 0.75, W * 0.6); g.closePath(); g.fill();   // 물갈퀴 발 (끝이 넓게)
      g.restore();
    }
    g.restore();
  }

  const rimCv = document.createElement('canvas'), rimG = rimCv.getContext('2d');
  const penScale = (d) => penH() * pxPerUnit(d) * rig.cp;   // 펭귄 키 (px)
  function drawPenguin() {
    const p = S.p, v = penguinView(), dy = penOffset();
    const [sx, sy0, d] = project(p.x, p.y, p.z), sy = sy0 + dy, u = penScale(d);
    if (p.mode !== 'water' || p.air) {
      const e = groundEllipse(p.x, p.y, penH() * 0.32, p.air ? surfaceAt(p.x, p.y).z : p.z);
      if (e) {
        const oy = p.floe && !p.air ? floeOffset(p.floe) : 0, k = 1 + C.SHADOW_BLUR.ratio / 2;   // 번지는 그림자
        const SA = C.SHADOW_BLUR.penAlpha || [0.16, 0.16], inl = p.mode === 'island' && IT && S.islands && S.islands[0] ? inlandDist(p.x, p.y) : 0;   /* 어두운 숲 바닥에서도 보이게 안쪽으로 갈수록 진하게 */
        ctx.globalAlpha = lerp(SA[0], SA[1], smooth(IT ? IT.zones[0].to * 0.6 : 3, IT ? IT.zones[0].to * 1.6 : 8, inl)); ctx.drawImage(getSoftDisc(), e.x - e.rx * k, e.y + oy - e.ry * k, e.rx * 2 * k, e.ry * 2 * k); ctx.globalAlpha = 1;
      }
    }
    const cut = waterCut(sx, sy);
    // 수영: 몸 둘레 물결 고리를 뒤쪽 절반 → 몸 → 앞쪽 절반 순서로 (몸 위로 고리가 비쳐 보이지 않게)
    const e = p.sink > 0.2 && C.penguin.swimRingAlpha > 0 && p.depth === 'deep' ? groundEllipse(p.x, p.y, penH() * 0.45) : null;   // 해안 얕은 물에선 몸 둘레 고리 없음
    const ringHalf = (front) => {
      if (!e) return;
      ctx.save(); ctx.beginPath();
      if (front) ctx.rect(e.x - e.rx, e.y, e.rx * 2, e.ry + 1); else ctx.rect(e.x - e.rx, e.y - e.ry - 1, e.rx * 2, e.ry + 1);
      ctx.clip(); ctx.globalAlpha = C.penguin.swimRingAlpha;
      ctx.drawImage(getRingSprite(), e.x - e.rx, e.y - e.ry, e.rx * 2, e.ry * 2);
      ctx.restore();
    };
    ringHalf(false);
    if (p.sink > 0.01 && cut && !(artReady() && C.PENGUIN_ART.submerged.hideDeep && p.depth === 'deep')) drawSubmerged(sx, sy, u, v, cut);   // 깊은 바다에선 물속 몸 안 보임   // 잠긴 몸: 푸른 회색, 아래로 옅어지고 굴절로 일렁임
    if (cut && p.depth === 'deep') waterlineArc(cut, sx, sy, false);
    // 림 라이트: 물에 있을 때만 몸 윤곽 바깥으로 번지는 얇은 흰 빛 (검은 바다에 묻히지 않게). 빙하·땅 위에선 꺼짐
    { const PP = PAL.penguin, want = p.mode === 'water' ? 1 : 0;
      p.rimK = (p.rimK || 0) + (want - (p.rimK || 0)) * 0.12;
      if (p.rimK > 0.02 && PP.rimAlpha > 0) {
        const rw = Math.ceil(u * 2.6), rh = Math.ceil(u * 1.9), pw = Math.ceil(rw * DPR), ph = Math.ceil(rh * DPR);
        if (rimCv.width < pw || rimCv.height < ph) { rimCv.width = Math.max(rimCv.width, pw); rimCv.height = Math.max(rimCv.height, ph); }
        rimG.setTransform(DPR, 0, 0, DPR, 0, 0); rimG.globalCompositeOperation = 'source-over'; rimG.clearRect(0, 0, rw, rh);
        rimG.save(); rimG.translate(rw / 2, rh - u * 0.45); drawPenguinFigure(rimG, u, v, 'above', cut); rimG.restore();
        rimG.globalCompositeOperation = 'source-in'; rimG.fillStyle = '#fff'; rimG.fillRect(0, 0, rw, rh);
        const bw = Math.max(1, u * PP.rimWidth);
        ctx.save(); ctx.imageSmoothingEnabled = true;
        for (const [rad, al] of [[bw, 0.5], [bw * 2, 0.3], [bw * 3.2, 0.2]]) {
          ctx.globalAlpha = PP.rimAlpha * p.rimK * al / 3 * (artReady() ? C.PENGUIN_ART.rimMul : 1);   // 흰 원화는 림 빛을 약하게
          for (let t = 0; t < 8; t++) { const an = t * 0.7854; ctx.drawImage(rimCv, 0, 0, pw, ph, sx - rw / 2 + Math.cos(an) * rad, sy - (rh - u * 0.45) + Math.sin(an) * rad, rw, rh); }
        }
        ctx.restore();
      } }
    const climbClip = false;   // 기어오르는 동안: 빙하 윗면 선 위로만 그림 (옆면을 뚫고 올라오는 것처럼 보이지 않게)
    ctx.save(); if (climbClip) { const ty = project(p.x, p.y, p.z)[1] + 1; ctx.beginPath(); ctx.rect(-W, -H, W * 3, ty + H); ctx.clip(); }
    ctx.translate(sx, sy); { const bo = burShake(u); if (bo) { ctx.translate(bo[0], bo[1]); ctx.rotate(bo[2]); } const tr = tripTilt(); if (tr) ctx.rotate(tr); } drawPenguinFigure(ctx, u, v, 'above', cut); ctx.restore();
    if (cut && p.depth === 'deep') waterlineArc(cut, sx, sy, true);
    ringHalf(true);
  }
  // 몸을 감싸는 수면 타원: 원근에 맞게 납작하게, 출렁임에 따라 1~2px 흔들림
  function waterCut(sx, sy) {
    const p = S.p;
    if (p.mode !== 'water' || p.air) return null;
    const e = groundEllipse(p.x, p.y, penH() * 0.33);
    if (!e) return null;
    const t = S.time;
    // 주변 수면 높이만큼 수면선이 오르내림 (오르면 아랫몸이 더 잠김). 최대 cover.maxPx. 반사도 같은 선을 씀
    const lift = penLiftPx(e.d);
    const fit = artReady() && p.artHalfW ? Math.max(1, p.artHalfW * C.PENGUIN_ART.waterline.cutFit / 0.33) : 1;   // 원화: 몸 폭에 맞춘 수면 가림
    return { cx: e.x - sx + Math.sin(t * 2.3) * 0.8, cy: e.y - sy - lift + Math.sin(t * 3.1) * 1.2 + Math.sin(t * 5.3) * 0.5, rx: e.rx * fit * (1 + 0.03 * Math.sin(t * 2.7)), ry: Math.max(e.ry * Math.min(fit, C.PENGUIN_ART.waterline.cutFitY ?? fit), e.rx * fit * (C.PENGUIN_ART.waterline.arcMin || 0)) };   /* arcMin: 카메라가 낮아도 몸 둘레 수면선이 일직선이 되지 않게 최소한 둥글게 */   // 세로는 덜 키움 (앞쪽 호가 너무 내려가 몸이 덜 잠겨 보이지 않게)
  }
  // 펭귄 자리 수면선이 수면 높이로 오르내리는 양 (px, 위로 +)
  function penLiftPx(d) {
    const p = S.p;
    return sim ? clamp(sim.around(p.x, p.y, 0.55, 0.55) * SIM.cover.gain, -coverCapW(), coverCapW()) * pxPerUnit(d) * rig.cp : 0;
  }
  // 합성용 오프스크린 (슬라이스를 모으는 곳, 재사용)
  const compCv = document.createElement('canvas'), compG = compCv.getContext('2d');
  function compCanvas(w, h) {
    const pw = Math.ceil(w * DPR), ph = Math.ceil(h * DPR);
    if (compCv.width < pw || compCv.height < ph) { compCv.width = Math.max(compCv.width, pw); compCv.height = Math.max(compCv.height, ph); }
    compG.setTransform(DPR, 0, 0, DPR, 0, 0); compG.globalAlpha = 1; compG.globalCompositeOperation = 'source-over'; compG.clearRect(0, 0, w, h);
    return compG;
  }
  // compCv(css w×h) 를 화면 (x, y) 에 정수 장치 픽셀 줄 묶음 n 개로 나눠, 줄마다 shift(줄 가운데 y) 만큼 가로로 밀어 그림
  function bandBlit(w, h, x, y, alpha, n, shift) {
    const sw = Math.ceil(w * DPR), shd = Math.ceil(h * DPR), X0 = Math.round(x * DPR), Y0 = Math.round(y * DPR);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = alpha; ctx.imageSmoothingEnabled = false;   // 1:1 복사: 보간을 끄면 줄 경계에 이웃 줄이 번져 가로선이 생기지 않음
    for (let i = 0; i < n; i++) {
      const y0 = Math.round(i * shd / n), y1 = Math.round((i + 1) * shd / n);
      if (y1 <= y0) continue;
      const dx = Math.round(shift((y0 + y1) / 2 / DPR) * DPR);
      ctx.drawImage(compCv, 0, y0, sw, y1 - y0, X0 + dx, Y0 + y0, sw, y1 - y0);
    }
    ctx.restore();
  }
  // 잠긴 몸: 'below' 부분을 오프스크린에 그려 푸른 회색으로 물들이고, 수면선 0.5 → 깊이 0 으로 옅게, 세로 압축, 가로 굴절
  const subCv = document.createElement('canvas'), subG = subCv.getContext('2d');
  const blur2Cv = document.createElement('canvas'), blur2G = blur2Cv.getContext('2d');
  function compCanvas2(w, h) { if (blur2Cv.width < w || blur2Cv.height < h) { blur2Cv.width = Math.max(blur2Cv.width, w); blur2Cv.height = Math.max(blur2Cv.height, h); } return blur2G; }
  // 캔버스 한 영역을 줄였다 키워서 흐리게 (두 번 거쳐 더 부드럽게)
  function blurInPlace(G, cv, pw, ph, f) {
    const bw = Math.max(1, Math.round(pw * f)), bh = Math.max(1, Math.round(ph * f)), B = compCanvas2(bw * 3 + 4, bh * 2 + 2);   // (작은 사본을 bw*2+2 오른쪽에 그리므로 폭 3배 필요)
    B.setTransform(1, 0, 0, 1, 0, 0); B.clearRect(0, 0, blur2Cv.width, blur2Cv.height); B.imageSmoothingEnabled = true;
    B.drawImage(cv, 0, 0, pw, ph, 0, 0, bw * 2, bh * 2); B.drawImage(blur2Cv, 0, 0, bw * 2, bh * 2, bw * 2 + 2, 0, bw, bh);
    G.save(); G.setTransform(1, 0, 0, 1, 0, 0); G.clearRect(0, 0, pw, ph); G.imageSmoothingEnabled = true; G.drawImage(blur2Cv, bw * 2 + 2, 0, bw, bh, 0, 0, pw, ph); G.restore();
  }
  function drawSubmerged(sx, sy, u, v, cut) {
    const RS = C.reflect.submerged, RR = C.reflect.refract, p = S.p;
    const w = Math.ceil(u * 2.4), top = Math.ceil(cut.ry + 2), dep = Math.ceil(u * RS.depth), h = top + dep + 2;
    const pw = Math.ceil(w * DPR), ph = Math.ceil(h * DPR);
    if (subCv.width < pw || subCv.height < ph) { subCv.width = Math.max(subCv.width, pw); subCv.height = Math.max(subCv.height, ph); }
    subG.setTransform(DPR, 0, 0, DPR, 0, 0); subG.globalCompositeOperation = 'source-over'; subG.clearRect(0, 0, w, h);
    subG.save(); subG.translate(w / 2, top - cut.cy); drawPenguinFigure(subG, u, v, 'below', cut); subG.restore();
    subG.globalCompositeOperation = 'source-atop'; subG.fillStyle = `rgba(${RS.tint.join(',')},${RS.tintAmount})`; subG.fillRect(0, 0, w, h);
    subG.globalCompositeOperation = 'destination-in';
    const gr = subG.createLinearGradient(0, top, 0, top + dep);
    gr.addColorStop(0, 'rgba(0,0,0,1)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    subG.fillStyle = gr; subG.fillRect(0, 0, w, h);
    subG.globalCompositeOperation = 'source-over';
    const AS = artReady() && C.PENGUIN_ART.submerged;
    if (AS && AS.blur < 1) {   // 원화: 물속 몸을 흐리게 (작게 줄였다 다시 키움)
      const bw2 = Math.max(1, Math.round(pw * AS.blur)), bh2 = Math.max(1, Math.round(ph * AS.blur)), B2 = compCanvas2(bw2, bh2);
      B2.clearRect(0, 0, bw2, bh2); B2.imageSmoothingEnabled = true; B2.drawImage(subCv, 0, 0, pw, ph, 0, 0, bw2, bh2);
      subG.setTransform(1, 0, 0, 1, 0, 0); subG.clearRect(0, 0, pw, ph); subG.imageSmoothingEnabled = true; subG.drawImage(B2.canvas, 0, 0, bw2, bh2, 0, 0, pw, ph); subG.setTransform(DPR, 0, 0, DPR, 0, 0);
    }
    // 슬라이스: 수면선 아래는 세로 squash, 깊을수록 가로 굴절이 커짐
    const N = RS.slices, wy = sy + cut.cy, ppu = Math.max(1, pxPerUnit(camSpace(p.x, p.y, 0)[1]) * Math.max(0.2, rig.sp));
    // 한 장으로 세로 압축 → 정수 픽셀 줄 단위로 가로 굴절만 (줄 경계가 겹치거나 비지 않음)
    const dq = dep * RS.squash, cw = w + 8, chh = top + Math.ceil(dq) + 2, G2 = compCanvas(cw, chh);
    if (top > 0) G2.drawImage(subCv, 0, 0, pw, Math.round(top * DPR), 4, 0, w, top);   // 수면선 위(뒤쪽 반원 안) 부분
    G2.drawImage(subCv, 0, Math.round(top * DPR), pw, Math.round(dep * DPR), 4, top, w, dq);
    bandBlit(cw, chh, sx - w / 2 - 4, wy - top, RS.alpha * (AS ? AS.alphaMul : 1), N + 4, (yc) => {
      const fr = clamp((yc - top) / Math.max(1, dq), 0, 1), dw = (yc - top) / ppu;
      if (fr <= 0) return 0;
      const gg = simGrad(p.x - rig.F[0] * dw, p.y - rig.F[1] * dw), gR = gg[0] * rig.R[0] + gg[1] * rig.R[1];
      return clamp(gR * RR.gain, -RR.maxPx, RR.maxPx) * fr;
    });
  }
  // 젖은 모래·물막 강도 (0~1): 해안 젖음 맵 / 올라온 물
  function wetAt(x, y) {
    const ws = washShape(), Wsh = C.SHORE_WASH; if (!ws.segs.length) return 0;
    let q = null, bd = Infinity;
    for (const s of ws.segs) { const d = Math.abs(s.y - y) + Math.abs(s.x - x) * 0.2; if (d < bd) { bd = d; q = s; } }
    const inland = (q.x - x) * q.nx + (q.y - y) * q.ny;
    if (inland < 0) return 1;
    if (q.reach > inland) return 1;
    if (Wsh.swash && q.wetR != null) return inland < q.wetR ? 0.7 * (1 - smooth(q.wetR - Wsh.swash.wetEdge, q.wetR, inland)) : 0;
    if (!q.wet) return 0;
    const maxIn = Wsh.shoreWidth * Wsh.reach * Wsh.binReach, b = Math.floor(inland / maxIn * q.wet.length);
    return b < q.wet.length ? Math.max(q.wet[b] * 0.7, q.film[b]) : 0;
  }
  // 수면선 가장자리의 얇은 밝은 물결선: 뒤쪽 호는 몸 뒤, 앞쪽 호는 몸 앞
  function waterlineArc(cut, sx, sy, front) {
    // 선 대신 넓고 옅은 띠를 3겹 겹쳐 번지게 (합쳐서 waterlineAlpha 이하)
    const PG = C.penguin, a0 = Math.min(0.15, PG.waterlineAlpha) * (front ? 1 : 0.6), bw = penScale(camSpace(S.p.x, S.p.y, 0)[1]) * PG.waterlineWidth;
    ctx.save(); ctx.translate(sx, sy); ctx.strokeStyle = '#ffffff'; ctx.lineCap = 'round';
    for (const k of [1, 0.6, 0.3]) {
      ctx.globalAlpha = a0 / 3; ctx.lineWidth = Math.max(1, bw * k);
      ctx.beginPath(); ctx.ellipse(cut.cx, cut.cy, cut.rx * 1.04, cut.ry * 1.04, 0, front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
  }

  const off = document.createElement('canvas'), og = off.getContext('2d');
  const blurCv = document.createElement('canvas'), blurG = blurCv.getContext('2d');
  function drawReflection() {
    const RF = C.reflect, p = S.p;
    if (!(RF.alpha > 0)) return;
    const onLand = p.mode === 'island' && !p.air;
    const wetK = onLand ? wetAt(p.x, p.y) : 1;
    if (onLand && wetK < 0.02) return;                         // 마른 땅: 반사 없음
    const v = penguinView(), dy = penOffset(), inWater = p.mode === 'water' && !p.air;
    const [sx, sy0, d] = project(p.x, p.y, p.z), sy = sy0 + dy, u = penScale(d);
    // 반사 기준면: 실제 수면 (물 엔진 높이 = 물 가림과 같은 선). 땅 위는 발밑 지면
    const [, wy0] = project(p.x, p.y, onLand ? p.z : 0); let wy = wy0 + (onLand ? dy : 0) - (inWater ? penLiftPx(d) : 0);
    const cut = inWater ? waterCut(sx, sy) : null;
    if (cut && artReady()) wy += cut.ry * C.PENGUIN_ART.reflectDrop;   // 원화: 보이는 몸 아래끝(수면 앞쪽 호)에서 거울상이 시작 (몸 뒤로 비쳐 올라오지 않게)
    const rise = Math.max(0, wy - sy);                        // 발(빙하 위·공중)이 수면에서 떠 있는 높이 (px)
    const reach = rise + u * RF.fadeLength;                   // 거울상 길이 = 빙하 높이 + 몸 높이 × 0.9
    const w = Math.ceil(u * 2.4), oy = Math.ceil(Math.min(rise + u * 1.1, reach + 2)), ox = w / 2;
    const pw = Math.ceil(w * DPR), ph = Math.ceil(oy * DPR);
    if (off.width < pw || off.height < ph) { off.width = Math.max(off.width, pw); off.height = Math.max(off.height, ph); }
    og.setTransform(DPR, 0, 0, DPR, 0, 0); og.globalCompositeOperation = 'source-over';
    og.clearRect(0, 0, w, oy + 1);
    og.save(); og.translate(ox, oy - (wy - sy)); drawPenguinFigure(og, u, v, 'above', cut); og.restore();
    og.globalCompositeOperation = 'destination-in';
    const gr = og.createLinearGradient(0, oy, 0, oy - reach);
    gr.addColorStop(0, 'rgba(0,0,0,1)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    og.fillStyle = gr; og.fillRect(0, 0, w, oy + 1);
    og.globalCompositeOperation = 'source-over';
    // 거울상 슬라이스: 슬라이스마다 그 자리(카메라 쪽 수면) 기울기 ∇h 로 가로 변위 → 파문이 지나가면 흩어졌다 모임
    // 한 장으로 뒤집은 뒤(수면선이 맨 위), 줄 묶음 N 개마다 그 자리(카메라 쪽 수면) 기울기 ∇h 로 가로 변위
    // → 파문이 지나가면 흩어졌다 모임. 줄 경계는 정수 픽셀이라 겹침 줄무늬 없음
    const N = RF.slices, RR = RF.refract, ppu = Math.max(1, pxPerUnit(camSpace(p.x, p.y, 0)[1]) * Math.max(0.2, rig.sp));
    const cw = w + 8, chh = oy + 2, G2 = compCanvas(cw, chh);
    G2.save(); G2.translate(ox + 4, 0); G2.scale(1, -1); G2.drawImage(off, 0, 0, pw, ph, -ox, -oy, w, oy); G2.restore();
    if (!onLand && artReady() && inWater && p.depth === 'deep' && C.PENGUIN_ART.reflectDeep) {   // 깊은 물: 빙하 비침과 같은 규칙 (흐리게 + 아래·양옆으로 옅게). 얕은 물은 그대로
      const RD = C.PENGUIN_ART.reflectDeep, pw2 = Math.ceil(cw * DPR), ph2 = Math.ceil(chh * DPR), bw = Math.max(2, Math.round(pw2 * RD.blur)), bh = Math.max(2, Math.round(ph2 * RD.blur));
      penSmall.width = bw; penSmall.height = bh; const sg = penSmall.getContext('2d'); sg.imageSmoothingEnabled = true; sg.drawImage(compCv, 0, 0, pw2, ph2, 0, 0, bw, bh);
      G2.save(); G2.setTransform(1, 0, 0, 1, 0, 0); G2.clearRect(0, 0, pw2, ph2); G2.imageSmoothingEnabled = true; G2.drawImage(penSmall, 0, 0, bw, bh, 0, 0, pw2, ph2);
      G2.globalCompositeOperation = 'destination-out';
      const gy = G2.createLinearGradient(0, 0, 0, ph2); gy.addColorStop(0, `rgba(0,0,0,${1 - RD.alpha})`); gy.addColorStop(RD.fadeAt, 'rgba(0,0,0,1)'); gy.addColorStop(1, 'rgba(0,0,0,1)'); G2.fillStyle = gy; G2.fillRect(0, 0, pw2, ph2);
      const gx = G2.createLinearGradient(0, 0, pw2, 0); gx.addColorStop(0, 'rgba(0,0,0,1)'); gx.addColorStop(RD.side, 'rgba(0,0,0,0)'); gx.addColorStop(1 - RD.side, 'rgba(0,0,0,0)'); gx.addColorStop(1, 'rgba(0,0,0,1)'); G2.fillStyle = gx; G2.fillRect(0, 0, pw2, ph2);
      G2.restore();
    }
    if (!onLand) {
      bandBlit(cw, chh, sx - ox - 4, wy, RF.alpha, N, (yc) => {
        const fr = clamp(yc / oy, 0, 1), dw = yc / ppu;
        const gg = simGrad(p.x - rig.F[0] * dw, p.y - rig.F[1] * dw), gR = gg[0] * rig.R[0] + gg[1] * rig.R[1];
        return clamp(gR * RR.gain, -RR.maxPx, RR.maxPx) * (0.4 + 0.6 * fr);
      });
      return;
    }
    // 젖은 모래: 작은 캔버스에 줄여 그렸다 키워서 번지게 (blur 대신), 젖음 강도 비례로 아주 옅게
    const sc = Math.min(1, 1 / Math.max(1, RF.wetBlurPx * 0.5)), bw = Math.ceil((cw + 8) * sc), bh = Math.ceil((chh + 8) * sc);
    if (blurCv.width < bw || blurCv.height < bh) { blurCv.width = Math.max(blurCv.width, bw); blurCv.height = Math.max(blurCv.height, bh); }
    blurG.setTransform(1, 0, 0, 1, 0, 0); blurG.clearRect(0, 0, blurCv.width, blurCv.height); blurG.imageSmoothingEnabled = true;
    blurG.drawImage(compCv, 0, 0, Math.ceil(cw * DPR), Math.ceil(chh * DPR), 4 * sc, 4 * sc, cw * sc, chh * sc);
    ctx.save(); ctx.globalAlpha = RF.wetAlpha * wetK; ctx.imageSmoothingEnabled = true;
    ctx.drawImage(blurCv, 0, 0, bw, bh, sx - ox - 8, wy - 4, bw / sc, bh / sc);
    ctx.restore();
  }

  // 바다반딧불이: 수면 아래의 부드러운 빛 덩이(보케) 몇 개 + 아주 작고 흐린 입자. 일반 합성, 코어·그림자·깜빡임 없음
  const bokehCache = new Map();
  function bokehSprite(h, s, l) {
    const key = `${Math.round(h)}_${Math.round(s)}_${Math.round(l)}`;
    let sp = bokehCache.get(key);
    if (!sp) {                                              // 중심은 흰빛에 가까운 푸른 번짐 → 맑은 청록 → 투명
      sp = makeSprite([[0, `hsla(${h},${s * 0.7}%,84%,1)`], [0.3, `hsla(${h},${s}%,${l}%,0.85)`], [0.65, `hsla(${h},${s}%,${l - 4}%,0.32)`], [1, `hsla(${h},${s}%,${l}%,0)`]]);   // 미색 바탕에서도 보이도록 중심은 아주 옅은 푸른 흰빛
      bokehCache.set(key, sp);
    }
    return sp;
  }
  const farFade = (d) => { const FF = C.FIREFLY.farFade; return 1 - (1 - FF[2]) * smooth(FF[0], FF[1], d); };
  const breath = (q) => 1 + C.FIREFLY.breath.amount * Math.sin(S.time * 6.283 / q.bp + q.ph);   // 숨쉬듯 ±25%
  // 수면 아래 빛 하나 (납작하게 물 위로 번진 모양)
  function drawBokeh(x, y, z, r, alpha, h, s, l) {
    const c = camSpace(x, y, z);
    if (c[1] < rig.near + 0.3 || alpha < 0.004) return;
    const [sx, sy] = toScreen(c), ppu = pxPerUnit(c[1]), flat = clamp(0.35 + rig.sp * 0.9, 0.4, 0.9);
    const g = clamp(r * ppu / 0.6, 3, 90);                 // 스프라이트의 보이는 반지름이 약 60% 라 r 이 실제 번짐 크기가 되게
    ctx.globalAlpha = clamp(alpha * farFade(c[1]), 0, 0.35);
    ctx.drawImage(bokehSprite(h, s, l), sx - g, sy - g * flat, g * 2, g * 2 * flat);
  }
  // 물을 휘저은 자리의 은은한 빛 (꼬리·항적·파문)
  function drawUnderwaterLight(x, y, depth, size, glow, hue, b, parts = 3, z0 = 0) {
    const F = C.FIREFLY, hh = lerp(F.hue[0], F.hue[1], hue / 2);
    drawBokeh(x, y, z0 - depth, size, b * F.sparkle.alpha, hh, (F.sat[0] + F.sat[1]) / 2, (F.light[0] + F.light[1]) / 2);
  }
  // 반딧불이 한 점: 바깥 #9c9cf4 · 중간 #b9b9fb · 중심 #f0f0ff 알파 합성. 숨쉬듯 ±25%, 큰 것일수록 옅게
  // 바다반딧불이 층별 스프라이트: 색마다 크기 단계(32·64·128px)로 미리 만들어 재사용
  const ffLayerSprites = (() => {
    const K = C.FIREFLY.colors, out = {};
    const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    for (const key of Object.keys(K)) {
      const [col, , , ] = K[key], [r, g2, b] = rgb(col);
      out[key] = [32, 64, 128].map((N) => {
        const cv = document.createElement('canvas'); cv.width = cv.height = N;
        const gg = cv.getContext('2d'), gr = gg.createRadialGradient(N / 2, N / 2, 0, N / 2, N / 2, N / 2);
        if (key === 'rim') { gr.addColorStop(0, `rgba(${r},${g2},${b},0)`); gr.addColorStop(0.55, `rgba(${r},${g2},${b},0.15)`); gr.addColorStop(0.78, `rgba(${r},${g2},${b},1)`); gr.addColorStop(1, `rgba(${r},${g2},${b},0)`); }   // 가장자리 테두리
        else {                                                // 가우시안 모양: alpha × exp(−k r²), 끝은 0 (가장자리가 안 보임)
          const kk = C.FIREFLY.gauss, e1 = Math.exp(-kk);
          for (let i = 0; i <= 8; i++) { const t = i / 8; gr.addColorStop(t, `rgba(${r},${g2},${b},${((Math.exp(-kk * t * t) - e1) / (1 - e1)).toFixed(4)})`); }
        }
        gg.fillStyle = gr; gg.fillRect(0, 0, N, N); return cv;
      });
    }
    return out;
  })();
  const ffSprite = (key, px) => { const L = ffLayerSprites[key]; return px < 24 ? L[0] : px < 64 ? L[1] : L[2]; };
  // 화면에 기울어진 타원으로 한 겹 (중심, 반지름 rx·ry, 각도)
  function ffEllipse(key, sx, sy, rx, ry, ang, alpha, blend) {
    if (alpha < 0.004 || rx < 0.4) return;
    const img = ffSprite(key, rx * 2), c = Math.cos(ang), s = Math.sin(ang), k = img.width / 2;
    ctx.save(); ctx.globalCompositeOperation = blend; ctx.globalAlpha = Math.min(1, alpha);
    ctx.setTransform(DPR * c * rx / k, DPR * s * rx / k, DPR * -s * ry / k, DPR * c * ry / k, DPR * sx, DPR * sy);
    ctx.drawImage(img, -k, -k); ctx.restore();
  }
  // 빛 구름 하나: ① 그림자 풀(multiply) ② 바깥 번짐(multiply) ③ 본 번짐 ④ 테두리 ⑤ 핀포인트. 빠를 땐 뒤로 가는 꼬리
  function drawMember(m, k = 1, pinsOnly = false) {
    const c0 = camSpace(m.x, m.y, -m.depth);
    if (c0[1] < rig.near + 0.3) return;
    const F = C.FIREFLY, K = F.colors, [sx, sy] = toScreen(c0);
    // 펭귄 윤곽 × overlapScale 안에서는 옅게 (펭귄 뒤 레이어라도 번짐이 몸에 얹혀 보이지 않게)
    const pb = S.penBox, SEP = F.guide.separation;
    if (pb) { const qx = (sx - pb[0]) / pb[2], qy = (sy - pb[1]) / pb[3]; k *= lerp(SEP.overlapAlpha, 1, smooth(0.8, 1.25, qx * qx + qy * qy)); }
    const a = m.alpha * breath(m) * introVis() * farFade(c0[1]) * k * (S.ff.vis ?? 1);
    if (a < 0.004) return;
    const ppu = pxPerUnit(c0[1]), R = clamp(m.size * ppu, 2, 140), flat = clamp(0.35 + rig.sp * 0.9, 0.4, 0.9), big = m.size >= F.bigSize;
    // 진행 방향의 화면 각도
    const hx = Math.cos(m.ang), hy = Math.sin(m.ang), cv = Math.cos(cam.yaw), sv = Math.sin(cam.yaw);
    const ang = Math.atan2((sv * hx + cv * hy) * flat, cv * hx - sv * hy);
    if (!pinsOnly) {
      if (!big) ffEllipse('outer', sx, sy, R * K.outer[2] * 1.1, R * K.outer[2] * flat, ang, K.outer[1] * a, K.outer[3]);   // 바깥 번짐 (가산)
      // 꼬리: 진행 반대쪽으로 가늘게 늘어남 (길이 ∝ 속도, 최대 크기 × 3)
      if (m.streak > 0.02) {
        const len = R * F.streak.maxLen * m.streak, bx = sx - Math.cos(ang) * len * 0.5, by = sy - Math.sin(ang) * len * 0.5;
        ffEllipse('body', bx, by, len * 0.55 + R * 0.3, R * 0.16, ang, K.body[1] * a * m.streak * 0.8, K.body[3]);
      }
      if (big) ffEllipse('body', sx, sy, R * K.body[2] * 1.4, R * K.body[2] * 1.4 * flat, ang, F.bigBodyAlpha * a, K.body[3]);   // 본 번짐 하나
      else for (const L of m.lobes) {
        const lx = sx + (Math.cos(ang) * L.ox - Math.sin(ang) * L.oy) * R, ly = sy + (Math.sin(ang) * L.ox + Math.cos(ang) * L.oy) * R * flat;
        ffEllipse('body', lx, ly, R * K.body[2] * L.s * L.st, R * K.body[2] * L.s * flat, ang, K.body[1] * a / Math.sqrt(m.lobes.length), K.body[3]);
      }
      if (m.size <= F.rimMaxSize) ffEllipse('rim', sx, sy, R * K.rim[2] * 1.08, R * K.rim[2] * flat, ang, K.rim[1] * a, K.rim[3]);
    }
    for (const q of m.pins) {
      const px = sx + (Math.cos(ang) * q.ox - Math.sin(ang) * q.oy) * R, py = sy + (Math.sin(ang) * q.ox + Math.cos(ang) * q.oy) * R * flat;
      const pr = Math.max(0.8, R * K.core[2] * q.s);
      ffEllipse('core', px, py, pr, pr * Math.max(flat, 0.7), 0, K.core[1] * a, K.core[3]);
    }
  }
  // 수면 아래 층: 은은한 빛 + 군집 (빙하·파문은 이 위에 그려져 일부를 가림)
  function drawPlankton() {
    { const p = S.p, [psx, psy, pd] = project(p.x, p.y, p.z), u = penScale(pd), SEP = C.FIREFLY.guide.separation;   // 펭귄 윤곽 (반딧불이 옅게)
      S.penBox = [psx, psy + penOffset() - u * 0.5, u * 0.32 * SEP.overlapScale, u * 0.55 * SEP.overlapScale]; }
    for (const s of S.spark) {
      if (!s.on || s.z0) continue;
      const k = s.t / s.life, env = smooth(0, 0.25, k) * (1 - smooth(0.4, 1, k));
      drawUnderwaterLight(s.x, s.y, s.depth, s.size, 0, s.hue, env);
    }
    // 군집 근처 물 면에만 옅은 푸른 반사 (빙하는 이 위에 그려져 물들지 않음)
    { const FP = PAL.firefly, ff = S.ff, vis = introVis() * (ff.vis ?? 1);
      if (vis > 0.01 && FP.waterGlowAlpha > 0) {
        const e = groundEllipse(ff.cx, ff.cy, FP.waterGlowRadius);
        if (e) { ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = FP.waterGlowAlpha * vis * (1 - fogAt(e.d)); ctx.drawImage(ffGlow, e.x - e.rx, e.y - e.ry, e.rx * 2, e.ry * 2); ctx.restore(); }
      } }
    for (const m of S.ff.members) drawMember(m);
    ctx.globalAlpha = 1;
  }
  const ffGlow = (() => { const kk = C.FIREFLY.gauss, e1 = Math.exp(-kk), col = rgbS(PAL.firefly.waterGlow), st = []; for (let i = 0; i <= 8; i++) { const t = i / 8; st.push([t, `rgba(${col},${((Math.exp(-kk * t * t) - e1) / (1 - e1)).toFixed(4)})`]); } return makeSprite(st); })();
  // 안개 위로 한 번 더 비치는 큰 빛 (안개에 묻히지 않게). 빙하 밑이거나 펭귄 몸 뒤면 건너뜀
  function drawPlanktonOverFog() {
    const F = C.FIREFLY, p = S.p, [psx, psy, pd] = project(p.x, p.y, p.z), u = penScale(pd);
    for (const m of S.ff.members) {
      if (floeAt(m.x, m.y)) continue;
      const c = camSpace(m.x, m.y, -m.depth); if (c[1] < rig.near + 0.3) continue;
      const [sx, sy] = toScreen(c);
      if (c[1] > pd && Math.abs(sx - psx) < u * 0.35 && sy < psy + 4 && sy > psy - u * 1.05) continue;
      drawMember(m, F.overFogAlpha, true);                   // 안개 위로는 중심 핀포인트만
    }
    ctx.globalAlpha = 1;
  }

  // ── UI ─────────────────────────────────────────────────
  const sampler = document.createElement('canvas'); sampler.width = sampler.height = 6;
  const sg = sampler.getContext('2d', { willReadFrequently: true });
  const lum = { ring: 0.06, action: 0.06, target: { ring: 0.06, action: 0.06 }, lastSample: 0 };
  function sampleLum(cx, cy, r) {
    const x = clamp(cx - r, 0, W - 1), y = clamp(cy - r, 0, H - 1), w = Math.min(r * 2, W - x), h = Math.min(r * 2, H - y);
    if (w < 2 || h < 2) return 0.93;
    sg.drawImage(canvas, x * DPR, y * DPR, w * DPR, h * DPR, 0, 0, 6, 6);
    const d = sg.getImageData(0, 0, 6, 6).data;
    let s = 0;
    for (let i = 0; i < d.length; i += 4) s += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
    return s / 36;
  }
  function uiColor(l, strength = 1) {
    const A = C.ui.adapt, t = 1 - smooth(A.threshold[0], A.threshold[1], l);
    const c = COL.ink.map((v) => Math.round(v + (255 - v) * t));
    const a = (A.lightAlpha + (A.darkAlpha - A.lightAlpha) * t) * strength;
    return `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`;
  }
  function updateUiLum(dt) {
    const now = performance.now();
    if (C.ui.adapt.readback === false && S.story && S.story.art && S.story.cfg) {   // 이야기 장면: 버튼 뒤 그림 밝기 (그림을 한 번 작게 읽어 둔 밝기 지도 → 매 프레임 화면 읽기 없음)
      const T = S.story, a = layout.action, ax = T.cx + (a.x - W * STY.camera.anchor[0]) / T.sc, ay = T.cy + (a.y - H * STY.camera.anchor[1]) / T.sc, Lm = stLumAt(T, ax, ay); lum.target.ring = lum.target.action = Lm == null ? 0.06 : Lm;
    } else if (C.ui.adapt.readback === false) {   // 화면 픽셀 읽기(getImageData)는 기기에서 그리기를 멈추게 함 → 장소로 밝기를 어림
      const p = S.p; lum.target.ring = lum.target.action = p.mode === 'island' ? C.ui.adapt.landLum : p.mode === 'floe' ? C.ui.adapt.iceLum : C.ui.adapt.seaLum;
    } else if (now - lum.lastSample > C.ui.adapt.sampleMs) {
      lum.lastSample = now;
      try {
        lum.target.ring = sampleLum(layout.ring.x, layout.ring.y, C.ui.ring.radius * 1.8);
        lum.target.action = sampleLum(layout.action.x, layout.action.y, C.ui.action.radius * 1.8);
      } catch (_) { /* 읽기 실패 시 이전 값 유지 */ }
    }
    const k = ease(C.ui.adapt.smooth, dt);
    lum.ring += (lum.target.ring - lum.ring) * k;
    lum.action += (lum.target.action - lum.action) * k;
  }
  function drawUI(dt) {
    updateUiLum(dt);
    const R = C.ui.ring, rg = layout.ring;
    let active = null;
    for (const ptr of pointers.values()) if (ptr.role === 'ring') { active = ptr; break; }
    if (R.hidden) active = null;                               // pengbok: 링 그림 없음
    else {
    ctx.lineWidth = R.lineWidth;
    ctx.strokeStyle = uiColor(lum.ring, active ? 1.4 : 1);
    ctx.beginPath(); ctx.arc(rg.x, rg.y, R.radius, 0, Math.PI * 2); ctx.stroke();
    if (active) {
      let dx = active.x - active.ox, dy = active.y - active.oy;
      const l = Math.hypot(dx, dy), lim = R.radius;
      if (l > lim) { dx *= lim / l; dy *= lim / l; }
      ctx.fillStyle = uiColor(lum.ring, 1.2);
      ctx.beginPath(); ctx.arc(rg.x + dx, rg.y + dy, R.radius * 0.32, 0, Math.PI * 2); ctx.fill();
    }
    }
    const A = C.ui.action, a = layout.action;
    let pressed = false;
    for (const ptr of pointers.values()) if (ptr.role === 'action') pressed = true;
    const sc = A.radius * (pressed ? 0.9 : 1) * (1 + S.tapPulse * 0.06);
    // 진하기: 누르면 touch, 뗀 뒤 hold 초까지 유지 → 평소 alphaScale → after 초 동안 안 만지면 idle 로 (fade 초에 걸쳐)
    let want = (pressed ? 1.4 : 1) * A.alphaScale;
    const ID = A.idle;
    if (ID) {
      const now = performance.now() / 1000;
      if (pressed || S.pawLast == null) S.pawLast = now;
      const since = now - S.pawLast;
      want = pressed || since < ID.hold ? ID.touch : since > ID.after ? ID.alpha : A.alphaScale;
      const cur = S.pawK ?? want, rate = want > cur ? 1 / 0.12 : Math.abs(cur - want) / Math.max(0.05, ID.fade - 0) * 1.0;
      S.pawK = want > cur ? Math.min(want, cur + (want - cur) * Math.min(1, dt * 12)) : Math.max(want, cur - Math.max(rate, (A.alphaScale - ID.alpha) / ID.fade) * dt);
      want = S.pawK;
    }
    const bg = burPawGlow();
    if (bg > 0.01) {   // 땅굴: 발바닥 버튼 강조 (따뜻한 빛 번짐 + 진하게)
      const r = sc * 2.1, g = ctx.createRadialGradient(a.x, a.y, sc * 0.3, a.x, a.y, r); g.addColorStop(0, `rgba(235,242,255,${(0.34 * bg).toFixed(3)})`); g.addColorStop(1, 'rgba(235,242,255,0)');   // 화이트빛
      ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = g; ctx.fillRect(a.x - r, a.y - r, r * 2, r * 2); ctx.restore();
      want = Math.min(1.6, want * (1 + bg * 1.2));
    }
    const pul = bg > 0.01 ? 1 + 0.07 * bg * (0.5 + 0.5 * Math.sin(S.time * Math.PI * 2 * 1.6)) : 1;   // 강조될 때 살짝 커졌다 작아졌다
    { const AD = C.ui.adapt, dk = 1 - smooth(AD.threshold[0], AD.threshold[1], lum.action), bw = S.story && C.STORY.paw ? Math.max(want, C.STORY.paw.alpha) : want * (A.seaBoost || 1), dw = (A.darkStrength ?? 1.3) * (1 + bg * 1.2); want = lerp(bw, dw, dk); }   // 어두운 곳: 시작 화면 밝기로 고정 (연해지지 않음, 바다·동굴·깊은 물 같은 색) · 밝은 곳: 투명 블랙   // 바다: 조금 더 밝게   // 이야기 장면: 밝은 배경에서도 보이게 진하게
    if (S.story && S.story.credit > 0) want *= 1 - S.story.credit;   /* 마지막 제목이 뜨면 발바닥 버튼은 서서히 사라짐 */
    drawPaw(a.x, a.y + sc * 0.04, sc * pul, lum.action, want);
  }

  // 발바닥 모양 (버튼·발자국 공용): 베지어 구간, 그리고 다각형으로 샘플링한 것
  const PAW_SEGS = [[-0.35, -0.75], [-0.18, -0.89, -0.05, -1.0, 0.165, -1.0], [0.375, -1.0, 0.475, -0.765, 0.55, -0.615],
    [0.775, -0.565, 0.885, -0.39, 0.885, -0.14], [0.885, 0.36, 0.275, 1.0, -0.15, 1.0], [-0.625, 1.0, -0.885, 0.46, -0.885, -0.14],
    [-0.885, -0.64, -0.675, -0.8, -0.5, -0.8], [-0.43, -0.8, -0.38, -0.76, -0.35, -0.75]];
  const PAW_POLY = (() => {
    const out = []; let [x0, y0] = PAW_SEGS[0];
    for (let s = 1; s < PAW_SEGS.length; s++) {
      const [a, b, c2, d2, e2, f2] = PAW_SEGS[s];
      for (let i = 1; i <= 5; i++) {
        const t = i / 5, m = 1 - t;
        out.push([m * m * m * x0 + 3 * m * m * t * a + 3 * m * t * t * c2 + t * t * t * e2, m * m * m * y0 + 3 * m * m * t * b + 3 * m * t * t * d2 + t * t * t * f2]);
      }
      x0 = e2; y0 = f2;
    }
    return out;
  })();
  // 발자국 스프라이트: 선명·보통·흐림 3단계를 미리 만들어 둠 (중심이 진한 방사형 그라데이션)
  const pawPrintSprites = new Map();
  function pawPrints(rgb) {
    const key = rgb.join(',');
    if (pawPrintSprites.has(key)) return pawPrintSprites.get(key);
    const N = 96, make = (down) => {
      const s = Math.max(8, Math.round(N / down)), sm = document.createElement('canvas'); sm.width = sm.height = s;
      const g2 = sm.getContext('2d'), k = s / 2 * 0.82;
      const gr = g2.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, k * 1.05);
      gr.addColorStop(0, `rgba(${key},1)`); gr.addColorStop(1, `rgba(${key},0.5)`);
      g2.fillStyle = gr; g2.beginPath(); PAW_POLY.forEach(([x, y], i) => (i ? g2.lineTo(s / 2 + x * k, s / 2 + y * k) : g2.moveTo(s / 2 + x * k, s / 2 + y * k))); g2.closePath(); g2.fill();
      const big = document.createElement('canvas'); big.width = big.height = N;
      const bg2 = big.getContext('2d'); bg2.imageSmoothingEnabled = true; bg2.imageSmoothingQuality = 'high'; bg2.drawImage(sm, 0, 0, N, N);
      return big;
    };
    const set = { sharp: make(1), mid: make(3), blur: make(7) };
    pawPrintSprites.set(key, set);
    return set;
  }
  // 발자국 하나: 찍힐 때 흐림 → 선명, 사라질 때 선명 → 흐림으로 교차 페이드
  // pengbok 섬 발자국: 모래는 깊게 (진한 안쪽 + 빛 쪽으로 살짝 밀려난 밝은 테), 숲·언덕은 옅게. 해안 그림과 따로 그려 숲에서도 보임
  function drawIslandPrints() {
    const FP = C.FOOTPRINTS; if (!IT || !FP.sand) return;
    const GR = C.PHYSICS.toboggan && C.PHYSICS.toboggan.groove;
    if (GR && S.grooves && S.grooves.length > 1) {   // 터보건 홈: 끊김 없는 띠 하나로. 배 가까이(최근) 진하고 넓게 → 멀어질수록 연하고 가늘게, 양끝은 뾰족하게 모음
      const runs = []; let run = null;
      for (const q of S.grooves) { if (!q.cont || !run) { run = []; runs.push(run); } run.push(q); }
      const col = GR.color.join(',');
      for (const rn of runs) {
        if (rn.length < 2) continue;
        const P2 = [];
        for (let i = 0; i < rn.length; i++) { const q = rn[i], c = camSpace(q.x, q.y, terrainHeightAt(q.x, q.y) + 0.004); if (c[1] < rig.near + 0.3) { P2.length = 0; break; }
          const sp = toScreen(c), age = q.t, endK = Math.min(1, (i + 0.5) / GR.taper, (rn.length - 1 - i + 0.5) / GR.taper);
          P2.push({ x: sp[0], y: sp[1], w: GR.width * pxPerUnit(c[1]) * 0.5 * Math.sqrt(Math.max(0, endK)) * (0.55 + 0.45 * Math.exp(-age / GR.fadeTime)) * (0.6 + 0.4 * q.k),
            a: GR.alpha * q.k * (0.2 + 0.8 * Math.exp(-age / GR.fadeTime)) * (1 - smooth(0.6, 1, age / GR.life)) * smooth(0, 0.1, age) * (1 - fogAt(c[1])) }); }
        if (P2.length < 2) continue;
        const L2 = [], R2 = [];
        for (let i = 0; i < P2.length; i++) { const a = P2[Math.max(0, i - 1)], b = P2[Math.min(P2.length - 1, i + 1)]; let nx = -(b.y - a.y), ny = b.x - a.x; const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
          L2.push([P2[i].x + nx * P2[i].w, P2[i].y + ny * P2[i].w]); R2.push([P2[i].x - nx * P2[i].w, P2[i].y - ny * P2[i].w]); }
        const h = P2[P2.length - 1], t0 = P2[0], gx = h.x - t0.x, gy = h.y - t0.y, gl2 = gx * gx + gy * gy || 1;
        const grd = ctx.createLinearGradient(t0.x, t0.y, h.x, h.y);   // 오래된 끝(연함) → 배 쪽(진함)
        const step = Math.max(1, Math.floor(P2.length / 12)); let last = -1;
        for (let i = 0; i < P2.length; i += step) { const u = clamp(((P2[i].x - t0.x) * gx + (P2[i].y - t0.y) * gy) / gl2, 0, 1); if (u <= last) continue; last = u; grd.addColorStop(u, `rgba(${col},${P2[i].a.toFixed(3)})`); }
        grd.addColorStop(1, `rgba(${col},${h.a.toFixed(3)})`);
        ctx.fillStyle = grd; ctx.beginPath(); ctx.moveTo(L2[0][0], L2[0][1]);
        for (let i = 1; i < L2.length; i++) ctx.lineTo(L2[i][0], L2[i][1]);
        for (let i = R2.length - 1; i >= 0; i--) ctx.lineTo(R2[i][0], R2[i][1]);
        ctx.closePath(); ctx.fill();
      }
    }
    const SDp = FP.sand, FR = FP.forest, sandSet = pawPrints(SDp.color), forSet = pawPrints(FR.color), rimSet = pawPrints(SDp.rim), L = FIXED_LIGHT;
    for (const q of S.prints) {
      if (!q.on) continue;
      const c = camSpace(q.x, q.y, 0); if (c[1] < rig.near + 0.3) continue;
      const fog = fogAt(c[1]), z = terrainHeightAt(q.x, q.y) + 0.004, onSand = inlandDist(q.x, q.y) < IT.zones[0].to;
      const Z = onSand ? SDp : FR, life = Z.life;
      if (q.t >= life) { q.on = false; continue; }
      if (onSand) drawPawPrint(rimSet, q.x + L[0] * SDp.rimOffset, q.y + L[1] * SDp.rimOffset, q.ang, q.side, FP.size * Z.size * 1.12, q.t, life, SDp.rimAlpha * (1 - fog), z);
      drawPawPrint(onSand ? sandSet : forSet, q.x, q.y, q.ang, q.side, FP.size * Z.size, q.t, life, Z.alpha * (1 - fog), z);
    }
    ctx.globalAlpha = 1;
  }
  function drawPawPrint(set, x, y, ang, side, size, t, life, alpha, z, oy = 0) {
    const FP = C.FOOTPRINTS, a = ang + side * deg(FP.toeOutDeg), rx = Math.sin(a), ry = -Math.cos(a);
    size *= 1 + (FP.pressFrom - 1) * (1 - smooth(0, FP.pressTime, t));   // 찍히는 순간 110% → 100%
    const kin = smooth(0, FP.fadeIn, t), kout = smooth(0.45, 1, t / life), fade = 1 - smooth(0.6, 1, t / life);
    const wSharp = kin * (1 - kout), wMid = Math.min(kin, kout) * 0.8 + (1 - kin) * 0.4, wBlur = Math.max(1 - kin, kout);
    const tot = wSharp + wMid + wBlur || 1;
    for (const [img, wv] of [[set.blur, wBlur], [set.mid, wMid], [set.sharp, wSharp]]) {
      if (wv / tot < 0.02) continue;
      drawGroundImage(img, x, y, rx * side, ry * side, size, -size * side, alpha * fade * wv / tot * 1.3, z, oy);
    }
  }
  // 둥근 물갈퀴 발바닥: 작은 캔버스에 불투명하게 그린 뒤 한 번에 반투명으로 얹음 (겹친 곳도 같은 농도)
  const pawCv = document.createElement('canvas'), pawG = pawCv.getContext('2d');
  function drawPaw(cx, cy, sc, l, strength) {
    const A = C.ui.adapt, t = 1 - smooth(A.threshold[0], A.threshold[1], l);
    const rgb = COL.ink.map((v) => Math.round(v + (255 - v) * t));
    const alpha = clamp((A.lightAlpha + (A.darkAlpha - A.lightAlpha) * t) * strength, 0, 1);
    const size = Math.ceil(sc * 2.2 * DPR);
    if (pawCv.width !== size) { pawCv.width = pawCv.height = size; }
    const g2 = pawG;
    g2.setTransform(1, 0, 0, 1, 0, 0); g2.clearRect(0, 0, size, size);
    g2.setTransform(size / 2.2, 0, 0, size / 2.2, size / 2, size / 2);
    g2.fillStyle = `rgb(${rgb.join(',')})`;
    // 보내 준 그림처럼 하나로 이어진 둥근 물갈퀴 발자국 (위쪽에 둥근 봉우리 세 개, 아래는 둥글게)
    g2.beginPath();
    g2.moveTo(-0.35, -0.75);
    g2.bezierCurveTo(-0.18, -0.89, -0.05, -1.0, 0.165, -1.0);
    g2.bezierCurveTo(0.375, -1.0, 0.475, -0.765, 0.55, -0.615);
    g2.bezierCurveTo(0.775, -0.565, 0.885, -0.39, 0.885, -0.14);
    g2.bezierCurveTo(0.885, 0.36, 0.275, 1.0, -0.15, 1.0);
    g2.bezierCurveTo(-0.625, 1.0, -0.885, 0.46, -0.885, -0.14);
    g2.bezierCurveTo(-0.885, -0.64, -0.675, -0.8, -0.5, -0.8);
    g2.bezierCurveTo(-0.43, -0.8, -0.38, -0.76, -0.35, -0.75);
    g2.closePath();
    const AO = C.ui.action;
    if (AO.outline) {                                          // 가는 외곽선 + 아주 옅은 채움 (임시 도형, 나중에 그림으로 교체)
      const SP = S.story && C.STORY.paw && t < 0.5, fk = SP && SP.face != null ? SP.face : AO.faceK ?? 0.5, lk = SP && SP.lineK != null ? SP.lineK : AO.lineK ?? 0.7;   // 면 = 투명 화이트(어두운 곳)/블랙(밝은 곳), 테두리 선도 반투명
      g2.globalAlpha = fk; g2.fill();
      g2.globalAlpha = lk; g2.lineWidth = AO.outline * (SP && SP.line ? SP.line : 1) * DPR / (size / 2.2); g2.lineJoin = 'round'; g2.strokeStyle = g2.fillStyle; g2.stroke(); g2.globalAlpha = 1;
    } else g2.fill();
    ctx.globalAlpha = alpha;
    ctx.drawImage(pawCv, cx - sc * 1.1, cy - sc * 1.1, sc * 2.2, sc * 2.2);
    ctx.globalAlpha = 1;
  }

  // 안개: 옅은 거리 안개 + 수평선 띠 + fbm 타일을 스크롤하는 안개덩이 (낮은 해상도 오프스크린)
  const fogTile = (() => {
    const FC = C.FOG.clumps, N = FC.tileSize, cv = document.createElement('canvas'); cv.width = cv.height = N;
    const g2 = cv.getContext('2d'), img = g2.createImageData(N, N), r = rng(FC.seed);
    const grids = [];
    for (let o = 0; o < FC.octaves; o++) { const P = 4 << o, gr = new Float32Array(P * P); for (let i = 0; i < gr.length; i++) gr[i] = r(); grids.push({ P, gr }); }
    const sample = ({ P, gr }, x, y) => {                      // 주기적으로 이어지는(타일) 값 노이즈
      const fx = x * P, fy = y * P, i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
      const at = (a, b) => gr[((b % P) + P) % P * P + ((a % P) + P) % P];
      const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
      return lerp(lerp(at(i, j), at(i + 1, j), su), lerp(at(i, j + 1), at(i + 1, j + 1), su), sv);
    };
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      let v = 0, amp = 0.5, tot = 0;
      for (const gdat of grids) { v += sample(gdat, x / N, y / N) * amp; tot += amp; amp *= 0.5; }
      v /= tot;
      const a = smooth(FC.threshold[0], FC.threshold[1], v), k = (y * N + x) * 4;
      img.data[k] = 255; img.data[k + 1] = 255; img.data[k + 2] = 255; img.data[k + 3] = Math.round(a * 255);
    }
    g2.putImageData(img, 0, 0);
    // 2톤: 같은 무늬에 색만 입힌 타일 두 장 (층마다 번갈아)
    return PAL.fogClumps.map((col) => {
      const c2 = document.createElement('canvas'), P2 = 2; c2.width = c2.height = N + P2 * 2; const q = c2.getContext('2d');   // 둘레 2px 를 반대쪽 무늬로 채움 (늘여 그릴 때 이음매에 투명이 섞이지 않게)
      for (const dx of [-N, 0, N]) for (const dy of [-N, 0, N]) q.drawImage(cv, P2 + dx, P2 + dy);
      q.globalCompositeOperation = 'source-in'; q.fillStyle = `rgb(${rgbS(col)})`; q.fillRect(0, 0, N + P2 * 2, N + P2 * 2);
      c2.pad = P2; return c2;
    });
  })();
  const fogCv = document.createElement('canvas'), fogG = fogCv.getContext('2d');
  const layCv = document.createElement('canvas'), layG = layCv.getContext('2d');
  const nearCv = document.createElement('canvas'), nearG = nearCv.getContext('2d');
  const fitCv = (cv, w, h) => { if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; } };
  // 한 겹: 타일을 스크롤해 깔고, 세로 띠 모양으로 잘라 냄
  function drawClumpLayer(dst, L, li, w, h) {
    const hz = rig.horizon / H, tw = Math.max(4, Math.round(L.scale * w)), th = tw;   // 정수 픽셀 타일 (이음매가 가로선으로 보이지 않게)
    layG.setTransform(1, 0, 0, 1, 0, 0); layG.globalCompositeOperation = 'source-over'; layG.clearRect(0, 0, w, h);
    const ox = ((-(S.time * L.speed * w) - cam.yaw / (Math.PI * 2) * w * 2.2 * (1 / L.scale)) % tw + tw) % tw - tw;
    const oy = ((S.time * L.speed * w * 0.15 + li * 37) % th + th) % th - th;
    const ox0 = Math.round(ox), oy0 = Math.round(oy);   layG.imageSmoothingEnabled = true;   // 진하기는 마지막에 한 번만
    for (let x = ox0; x < w; x += tw) for (let y = oy0; y < h; y += th) { const T = fogTile[li % fogTile.length], pd = T.pad || 0, N = T.width - pd * 2; layG.drawImage(T, pd, pd, N, N, x, y, tw, th); }   // 정수 위치·정수 크기로 겹치지도 비지도 않게 (반투명 타일이 겹치면 이음매가 가로선으로 보임)
    layG.globalCompositeOperation = 'destination-in';
    const cy = (hz + L.y) * h, hh = L.height * h / 2, gr = layG.createLinearGradient(0, cy - hh, 0, cy + hh);
    gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.35, 'rgba(0,0,0,1)'); gr.addColorStop(0.65, 'rgba(0,0,0,1)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    layG.fillStyle = gr; layG.fillRect(0, 0, w, h);
    const nfa = C.nightFall && C.nightFall.enabled ? clamp((S.nfK || 0) * C.nightFall.ratio, 0, 1) : 0;   // 밤이 내려앉음: 구워 둔 안개 덩어리 색도 같은 만큼 목표색(섞인 안개색)으로
    if (nfa > 0.003) { layG.globalCompositeOperation = 'source-atop'; layG.globalAlpha = nfa; layG.fillStyle = `rgb(${rgbS(PAL.fog)})`; layG.fillRect(0, 0, w, h); layG.globalAlpha = 1; }
    layG.globalCompositeOperation = 'source-over';
    const ga = dst.globalAlpha; dst.globalAlpha = ga * L.alpha; dst.drawImage(layCv, 0, 0); dst.globalAlpha = ga;
  }
  // 먼 층 (먼 산·섬을 가렸다 드러냄): 펭귄·가까운 빙하보다 먼저
  function drawFogLayers() {
    const FG = C.FOG, w = Math.max(8, Math.ceil(W * FG.resolution)), h = Math.max(8, Math.ceil(H * FG.resolution));
    fitCv(fogCv, w, h); fitCv(layCv, w, h);
    fogG.setTransform(1, 0, 0, 1, 0, 0); fogG.clearRect(0, 0, w, h);
    const hz = rig.horizon / H, bh = FG.horizonBand.height, gb = fogG.createLinearGradient(0, (hz - bh) * h, 0, (hz + bh) * h);
    const fb = rgbS(PAL.fogBand);
    gb.addColorStop(0, `rgba(${fb},0)`); gb.addColorStop(0.5, `rgba(${fb},${FG.horizonBand.alpha})`); gb.addColorStop(1, `rgba(${fb},0)`);
    fogG.fillStyle = gb; fogG.fillRect(0, (hz - bh) * h, w, bh * 2 * h);
    FG.clumps.layers.forEach((L, li) => { if (!L.near) drawClumpLayer(fogG, L, li, w, h); });
    { const p = S.p, [sx, sy, d] = project(p.x, p.y, p.z);   // 펭귄이 먼 안개보다 먼저 그려졌으면(멀리 있을 때, 시작 장면) 펭귄 자리 안개를 걷어 회색으로 덮이지 않게
      if (d >= FG.keepClearDepth && FG.penguinClear.far != null) {
        const u = penScale(d), cx = sx / W * w, cy = (sy - u * 0.5) / H * h, rr = FG.penguinClear.radius * h, k = 1 - FG.penguinClear.far;
        fogG.globalCompositeOperation = 'destination-out'; const gr = fogG.createRadialGradient(cx, cy, 0, cx, cy, rr);
        gr.addColorStop(0, `rgba(0,0,0,${k})`); gr.addColorStop(0.6, `rgba(0,0,0,${k * 0.7})`); gr.addColorStop(1, 'rgba(0,0,0,0)'); fogG.fillStyle = gr; fogG.fillRect(0, 0, w, h); fogG.globalCompositeOperation = 'source-over'; } }
    ctx.imageSmoothingEnabled = true; ctx.globalAlpha = 1; ctx.drawImage(fogCv, 0, 0, W, H);
  }
  // 가까운 층: 빠르고 작게 펭귄 앞을 지나감. 펭귄 둘레는 농도를 줄여 조작이 보이게
  function drawNearFog() {
    const FG = C.FOG, w = Math.max(8, Math.ceil(W * FG.resolution)), h = Math.max(8, Math.ceil(H * FG.resolution));
    fitCv(nearCv, w, h); fitCv(layCv, w, h);
    nearG.setTransform(1, 0, 0, 1, 0, 0); nearG.globalCompositeOperation = 'source-over'; nearG.clearRect(0, 0, w, h);
    let has = false;
    FG.clumps.layers.forEach((L, li) => { if (L.near) { drawClumpLayer(nearG, L, li, w, h); has = true; } });
    if (!has) return;
    const p = S.p, [sx, sy, d] = project(p.x, p.y, p.z), u = penScale(d), cx = sx / W * w, cy = (sy - u * 0.5) / H * h, rr = FG.penguinClear.radius * h;
    nearG.globalCompositeOperation = 'destination-out';
    const gr = nearG.createRadialGradient(cx, cy, 0, cx, cy, rr);
    gr.addColorStop(0, `rgba(0,0,0,${1 - FG.penguinClear.keep})`); gr.addColorStop(0.6, `rgba(0,0,0,${(1 - FG.penguinClear.keep) * 0.7})`); gr.addColorStop(1, 'rgba(0,0,0,0)');
    nearG.fillStyle = gr; nearG.fillRect(0, 0, w, h);
    const FR = S.faRect; if (FR && FR[2] === S.time && C.FOREST_ART) {   // 그림 판 위 가까운 안개는 걷어냄 (양끝은 부드럽게)
      const x0 = FR[0] / W * w, x1 = FR[1] / W * w, sg = Math.max(1, (x1 - x0) * 0.08), g2 = nearG.createLinearGradient(x0, 0, x1, 0), cut = 1 - C.FOREST_ART.nearFogKeep, sp = Math.max(1e-3, x1 - x0);
      g2.addColorStop(0, 'rgba(0,0,0,0)'); g2.addColorStop(Math.min(0.49, sg / sp), `rgba(0,0,0,${cut})`); g2.addColorStop(Math.max(0.51, 1 - sg / sp), `rgba(0,0,0,${cut})`); g2.addColorStop(1, 'rgba(0,0,0,0)');
      nearG.fillStyle = g2; nearG.fillRect(x0, 0, x1 - x0, h);
    }
    nearG.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = true; ctx.globalAlpha = 1; ctx.drawImage(nearCv, 0, 0, W, H);
  }

  // 오프스크린 해상도 배율: 기본값 × 기기 픽셀비(최대 dprMax) × 품질 단계
  const offRes = (base) => { const Q = C.quality; return Q ? base * Math.min(Q.dprMax, DPR) * Q.tiers[S.qTier || 0] : base; };
  // 디더: ±1 레벨 노이즈 타일 (어두운 그라데이션의 띠·계단 숨김)
  const ditherPat = (() => { const N = 128, cv = document.createElement('canvas'); cv.width = cv.height = N; const g2 = cv.getContext('2d'), img = g2.createImageData(N, N), r = rng(91);
    for (let i = 0; i < N * N; i++) { const up = r() < 0.5, k = i * 4; img.data[k] = img.data[k + 1] = img.data[k + 2] = up ? 255 : 0; img.data[k + 3] = 2; }
    g2.putImageData(img, 0, 0); return cv; })();
  let ditherFill = null;
  function drawDither() {
    const Q = C.quality; if (!Q || !Q.dither) return;
    if (!ditherFill) ditherFill = ctx.createPattern(ditherPat, 'repeat');
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = Math.min(1, Q.dither); ctx.fillStyle = ditherFill; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.restore();
  }
  function draw(dt) {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.imageSmoothingQuality = C.quality && C.quality.smoothHigh && !(S.qTier > 0) ? 'high' : 'low';   // 고품질 보간은 최고 단계에서만 (느린 기기에선 비쌈). 캔버스 크기가 바뀌면 초기화되므로 매 프레임
    ctx.globalAlpha = 1;
    if (S.bur && S.bur.under) { drawUnder(); drawUI(dt); return; }
    updateRig();
    nightFall(dt);
    drawSky();
    drawStars();
    drawMoon();
    // 수면에 붙은 것: 잔물결 → 파문·항적 → 흐름선 → 반영
    drawWaterTone();
    drawShallows();
    drawShoreTrain();
    drawSwell();
    drawPlankton();
    drawStreams();
    drawContours();
    drawWater();
    const fl = activeFloes();
    for (const f of fl) drawFlowLines(f.x, f.y, f.dir, Math.hypot(f.vx, f.vy), 4, f.cr, f.R * 0.7, floeOffset(f));
    const p = S.p;
    if (p.mode === 'water' && !p.air) {
      const sp = Math.hypot(p.vx, p.vy);
      if (sp > 0.05 && p.depth !== 'deep') drawFlowLines(p.x, p.y, [p.vx / sp, p.vy / sp], sp, P.penguin.maxSpeed.water, 0.25 * C.penguin.scale, 0.15, 0);   // 헤엄 중엔 선 대신 명암
    }
    drawReflection();
    snapSeaForFeather();
    drawIslandGround();
    if (sim && SIM.shore.draw) drawSimShore(); else drawShoreWash();
    drawShoreFeather();   // 물막·젖은 모래 위에서 해안선 끝을 부드럽게
    drawIslandPrints();
    snapRockGround();     // 바위 밑동을 덮을 땅을 떠 둠 (서 있는 것들을 그리기 전)
    // 서 있는 것: 깊이 순서대로 먼 것부터
    const items = [];
    const pd = camSpace(p.x, p.y, p.z)[1];
    for (const f of fl) {
      const d = camSpace(f.x, f.y, 0)[1];
      // 펭귄이 올라선 빙하는 항상 펭귄보다 먼저 (빙하가 발을 덮지 않게)
      let sd = f === p.floe && !p.air ? Math.max(d, pd + 0.01) : d;
      if (sd === d && !p.air && p.mode !== 'floe') {   // 빙하 바로 옆 물·땅의 펭귄: 펭귄 쪽 빙하 가장자리보다 앞이면 펭귄을 나중에 (빙하가 펭귄을 덮지 않게)
        const dx = p.x - f.x, dy = p.y - f.y, dl = Math.hypot(dx, dy);
        if (dl < f.R * 1.8) sd = Math.max(d, pd + 0.01);   // 빙하 옆 물의 펭귄: 빙하를 먼저(멀리) 그리고 펭귄을 위에 → 얼굴이 빙하에 가려지지 않음 (몸은 닿기 전에 막혀 겹치지 않음)
      }
      if (d > -f.R) items.push({ d: sd, draw: () => drawFloe(f, Math.max(d, 0)) });
    }
    mountainItems(items);
    terrainItems(items);
    snowItems(items);
    dropItems(items);
    burrowItems(items, pd);
    if (S.bur && (S.bur.phase === 'stuck' || S.bur.phase === 'pop') && stuckReady()) items.push({ d: pd, draw: drawStuckSprite });   // 끼인 펭귄 그림
    else if (!(S.bur && S.bur.hidePen)) items.push({ d: pd, draw: S.bur ? drawPenguinRimClip : drawPenguin });
    items.sort((a, b) => b.d - a.d);
    // 먼 것 → 안개 층 → 가까운 것 (펭귄·가까운 빙하는 선명하게)
    let fogged = false;
    for (const it of items) {
      if (!fogged && (it.d < C.FOG.keepClearDepth || it.clearFog)) { drawFogLayers(); fogged = true; }
      it.draw();
    }
    if (!fogged) drawFogLayers();
    drawNearFog();
    drawPlanktonOverFog();
    ctx.globalAlpha = 1;
    drawDither();
    if (IT && C.debugTerrain) drawTerrainDebug();
    burrowZoom();
    drawUI(dt);
  }

  // ── 땅굴 장면 (pengbok): 숲 초입 굴 → 노란 반딧불이 → 엎드려 들어가다 꽉 낌 → 발바닥 탭 → 뽁 → 카메라가 구멍으로 → 지하 ──────
  // a = 굴 입구에서 섬 안쪽으로 거리 (+ = 굴 안), h = 땅 위 높이. 화면은 옆보기라 a 가 커질수록 화면 왼쪽
  const BUR = C.BURROW;
  const buzz = (ms) => { try { if (navigator.vibrate) navigator.vibrate(ms); } catch (_) {} };   // 진동 (지원 기기만)
  const BUR_LOCK = { trip: 1, enter: 1, stuck: 1, pop: 1, zoom: 1, dark: 1 }, BUR_CAM = { stuck: 1, pop: 1, zoom: 1, dark: 1 };
  const burLocked = () => !!(S.bur && (BUR_LOCK[S.bur.phase] || S.bur.under));
  const burCamLocked = () => !!(S.bur && BUR_CAM[S.bur.phase]);
  function setupBurrow() {
    S.bur = null; if (!BUR || !BUR.enabled || !IT) return;
    const is = S.islands[0], laneY = C.lane ? C.lane.y : 0, hy = laneY - BUR.yBack, hx = is.shoreAt(hy) + is.side * BUR.d;
    S.trees = S.trees.filter((t) => !(Math.abs((t.d ?? 0) - BUR.d) < BUR.clearTrees && (t.front || (t.y < hy && hy - t.y < BUR.clearBack))));   // 굴·뿌리를 가리는 나무만 치움
    if (FA && FA.enabled && window.FOREST_ART) { const D = window.FOREST_ART, a0 = (FA.holeX - D.srcW) / FA.ppu - 1, a1 = FA.holeX / FA.ppu + 0.5;   // 그림 판 둘레 3D 나무·덤불 치움 (그림 속 숲이 대신함)
      S.trees = FA.removeAllTrees ? [] : S.trees.filter((t) => { const a = (t.d ?? 0) - BUR.d; return !(a > a0 && a < a1 && Math.abs(t.y - hy) < FA.clearTrees); }); }
    const artOn = FA && FA.enabled && window.FOREST_ART, hx2 = hx + is.side * (artOn ? (FA.shift || 0) : 0);   // 그림을 옮긴 만큼 굴(그림 속 구덩이)도 같이
    S.bur = { phase: 'open', t: 0, hx: hx2, hy, side: is.side, pitZ: artOn ? (FA.pitY != null ? (FA.pathY - FA.pitY) / FA.ppu - (FA.drop || 0) : -(FA.drop || 0)) : 0, /* 그림 속 굴 바닥 높이 (걷는 땅 기준) */ ff: null, rim: 0, pawT: -99, presses: 0, armed: false, push: 0, dirt: [], shake: 0, pressT: -99, under: false, hidePen: false };
  }
  const burX = (a) => S.bur.hx + S.bur.side * a;
  // ── 해안~땅굴 배경 원화: 굴 입구에 맞춰 이동 선 바로 뒤에 세운 그림 판 (밤빛은 처음 한 번 입힘) ──────
  const FA = C.FOREST_ART; let faState = null;
  // 로딩: 배경은 가로 타일(빌드에서 4장, 각 4096px 이하)마다 Image → decode() → ImageBitmap. 한 장짜리 큰 디코딩·큰 캔버스 없음 (아이패드 사파리 메모리)
  // 실패·8초 타임아웃이면 한 번 다시 시도, 그래도 안 되면 콘솔과 화면 구석에 이유. 원본 글자 데이터는 첫 정상 렌더 뒤에만 비움 ('처음으로' 뒤에도 디코딩된 그림 재사용)
  const FA_TIMEOUT = 8000;
  function artNote(msg) {
    try { console.error('[forest art]', msg); let el = document.getElementById('artNote');
      if (!el) { el = document.createElement('div'); el.id = 'artNote'; el.style.cssText = 'position:fixed;left:6px;bottom:6px;max-width:60vw;font:11px/1.35 monospace;color:#fbb;background:rgba(0,0,0,0.55);padding:3px 6px;z-index:21;pointer-events:none;white-space:pre-wrap'; document.body.appendChild(el); }
      el.textContent = (el.textContent ? el.textContent + '\n' : '') + '그림 숲: ' + msg; } catch (_) {}
  }
  function loadArtPart(name, src, tries) {   // → Promise<ImageBitmap | Image>
    return new Promise((res, rej) => {
      const im = new Image(); let done = false; const t0 = performance.now();
      const fail = (why) => { if (done) return; done = true; clearTimeout(to); im.onload = im.onerror = null; rej(new Error(name + ': ' + why + ' (' + Math.round(performance.now() - t0) + 'ms)')); };
      const to = setTimeout(() => fail('timeout ' + FA_TIMEOUT + 'ms'), FA_TIMEOUT);
      im.onerror = () => fail('decode error');
      im.onload = () => {
        if (done) return; const dec = im.decode ? im.decode() : Promise.resolve();
        dec.then(() => (window.createImageBitmap ? createImageBitmap(im).catch(() => im) : im)).then((bm) => {
          if (done) return; if (!bm || !(bm.width || bm.naturalWidth)) { fail('empty image'); return; }
          done = true; clearTimeout(to); im.onload = im.onerror = null; res(bm);
        }, (e) => fail('decode() ' + (e && e.message ? e.message : e)));
      };
      im.src = src;
    }).catch((e) => { if (tries > 0) { console.warn('[forest art] retry', e.message); return loadArtPart(name, src, tries - 1); } throw e; });
  }
  function forestArt() {
    if (faState === false) return null; if (faState && faState.ready) return faState;
    if (!FA || !FA.enabled || !window.FOREST_ART) { faState = false; return null; }
    if (!faState) {
      const D = window.FOREST_ART, st = faState = { err: [], t0: performance.now(), loading: true };
      if (!D.bg || !D.bg.tiles) { st.err.push('no data'); artNote('그림 데이터 없음 (forest_art.js)'); faState = false; return null; }
      const parts = [...D.bg.tiles.map((t, i) => loadArtPart('bg' + i, t.img, 1)), D.front && D.front.img ? loadArtPart('front', D.front.img, 1) : Promise.resolve(null)];   // 굴 앞 레이어(front)는 없어도 됨 (끼인 장면은 stuck 스프라이트)
      Promise.all(parts).then((bms) => {
        st.tiles = D.bg.tiles.map((t, i) => ({ x0: t.x0, x1: t.x1, px: t.px, img: bms[i] })); st.front = bms[bms.length - 1];
        if (C.nightFall && C.nightFall.enabled) nightSample(st.tiles); st.loadMs = Math.round(performance.now() - st.t0); st.readyAt = Math.round(performance.now()); st.loading = false; st.ready = true;
      }, (e) => { st.loading = false; st.err.push(e.message); artNote(e.message); });
      return null;
    }
    return null;
  }
  function artRendered() {   // 첫 정상 렌더 뒤: 원본 글자(base64) 데이터를 놓아줌 (디코딩된 그림은 faState 에 남아 '처음으로' 뒤에도 그대로)
    if (!faState || faState.freed) return; faState.freed = true; faState.firstDrawMs = Math.round(performance.now() - faState.t0); faState.firstDrawAt = Math.round(performance.now());
    if (C.STORY && C.STORY.enabled) return;   // 이야기 장면에서 숲 그림을 놓아준 뒤 '처음으로' 하면 다시 불러오도록 원본 글자 데이터는 남겨 둠
    const D = window.FOREST_ART; if (D) { for (const t of D.bg.tiles) t.img = null; if (D.front) D.front.img = null; }
  }
  function drawArtSrc(A, key, sx, sw, sh, dx, dy, dw, dh) {   // 그림 원본 x 구간 [sx, sx+sw) → 화면 사각형. 배경은 타일 경계에서 나눠 그림
    if (key !== 'bg') { if (A.front) ctx.drawImage(A.front, sx, 0, sw, sh, dx, dy, dw, dh); return; }
    const e = sx + sw;
    for (const t of A.tiles) { const a = Math.max(sx, t.x0), b = Math.min(e, t.x1); if (b <= a) continue;
      ctx.drawImage(t.img, a - t.px, 0, b - a, sh, dx + (a - sx) / sw * dw, dy, (b - a) / sw * dw, dh); }
  }
  function artDiag() {   // ?debug=art 진단 값
    const st = faState, D = window.FOREST_ART, out = { state: st === null ? 'null' : st === false ? 'false' : st.ready ? 'ready' : 'loading' };
    if (st) { out.err = st.err; out.loadMs = st.loadMs; out.readyAt = st.readyAt; out.firstDrawAt = st.firstDrawAt; out.firstDrawMs = st.firstDrawMs; if (st.tiles) out.tiles = st.tiles.map((t) => [t.img.width, t.img.height, t.img.constructor && t.img.constructor.name]); if (st.front) out.front = [st.front.width, st.front.height]; }
    out.dataLeft = D ? { bg: D.bg.tiles.filter((t) => t.img).length, front: !!(D.front && D.front.img) } : null;
    const B = S.bur; if (B && IT) { const c = camSpace(B.hx, B.hy, 0), sp = forestArt() ? forestSpan() : [BUR.mound.len + 2, -2];
      out.bur = { phase: B.phase, under: !!B.under, c1: +c[1].toFixed(2), nearCut: +(rig.near + 0.3).toFixed(2), view: IT.ground.view, e0: Math.round(project(burX(sp[0]), B.hy, 0)[0]), e1: Math.round(project(burX(sp[1]), B.hy, 0)[0]), W: Math.round(W) }; }
    out.d = IT && S.islands[0] ? +inlandDist(S.p.x, S.p.y).toFixed(2) : null; return out;
  }
  // 원본 px → 월드: 굴 입구에서 안쪽 거리 a · 땅선 위 높이 h
  const faA = (X) => (FA.holeX - X) / FA.ppu, faH = (Y, X) => (FA.pathY - Y) / FA.ppu - (X != null && FA.shoreDrop ? lerp(FA.drop || 0, FA.shoreDrop[2], smooth(FA.shoreDrop[0], FA.shoreDrop[1], X)) : (FA.drop || 0));   // 해안 쪽 끝(X 큰 쪽)은 더 내려 바위 뒤에 앉힘   // 그림 판 기준 = 그림 속 굴 입구 (S.bur.hx). drop: 아래로 내림 (월드)   // shift: 해안 쪽(−)으로 옮김 · drop: 아래로 내림 (월드)
  function forestSpan() { const D = window.FOREST_ART; return D ? [faA(0), faA(D.srcW)] : [0, 0]; }   // 안쪽 끝 a · 해안 쪽 끝 a
  // 그림 판 뒤에 이미 그려진 것(먼 숲·산·하늘): 줄였다 키워 흐리게 + 밤 안개 → 멀리 있는 것처럼. 그림 판 땅선 위, 그림이 있는 가로 범위에서만
  const faBl1 = document.createElement('canvas'), faBlG1 = faBl1.getContext('2d'), faBl2 = document.createElement('canvas'), faBlG2 = faBl2.getContext('2d');
  function blurBehindForest(depth) {
    const BH = FA.behind, D = window.FOREST_ART; if (!BH || !D) return;
    const B = S.bur, sx = (X) => project(burX(faA(X)), B.hy, 0)[0], xL0 = sx(0), xL1 = sx(FA.fadeLeft ? FA.fadeLeft[1] : 0), xR0 = sx(FA.fadeRight[0]), xR1 = sx(FA.fadeRight[1]);
    const yb = Math.min(H, project(B.hx, B.hy, terrainBaseAt(B.hx, B.hy))[1] + 0.25 * pxPerUnit(depth)); if (yb < 4 || xR1 < 0 || xL0 > W) return;
    const w1 = Math.max(2, Math.ceil(W * 0.3)), h1 = Math.max(2, Math.ceil(yb * 0.3)), w2 = Math.max(2, Math.ceil(W * BH.blur)), h2 = Math.max(2, Math.ceil(yb * BH.blur));
    fitCv(faBl1, w1, h1); fitCv(faBl2, w2, h2); faBlG1.imageSmoothingEnabled = faBlG2.imageSmoothingEnabled = true;
    faBlG1.globalCompositeOperation = 'source-over'; faBlG1.drawImage(canvas, 0, 0, W * DPR, yb * DPR, 0, 0, w1, h1);   // 두 번에 나눠 줄임 (부드러운 흐림)
    const G = faBlG2; G.globalCompositeOperation = 'source-over'; G.globalAlpha = 1; G.clearRect(0, 0, w2, h2); G.drawImage(faBl1, 0, 0, w2, h2);
    G.fillStyle = `rgba(${BH.hazeColor.join(',')},${BH.haze})`; G.fillRect(0, 0, w2, h2);
    const k = w2 / W, gr = G.createLinearGradient(xL0 * k, 0, xR1 * k, 0), span = Math.max(1, xR1 - xL0), st = (x) => clamp((x - xL0) / span, 0, 1);
    gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(st(xL1), 'rgba(0,0,0,1)'); gr.addColorStop(Math.max(st(xL1), st(xR0)), 'rgba(0,0,0,1)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    G.globalCompositeOperation = 'destination-in'; G.fillStyle = gr; G.fillRect(0, 0, w2, h2); G.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = true; ctx.drawImage(faBl2, 0, 0, w2, h2, 0, 0, W, yb);
  }
  // 그림 위 낮은 안개: 땅 가까이 길쭉한 옅은 안개 띠가 천천히 스으윽 (선명한 곳과 흐린 곳이 같이)
  const mistSpr = (() => { const c = document.createElement('canvas'); c.width = 256; c.height = 64; const g = c.getContext('2d'), gr = g.createRadialGradient(128, 128, 0, 128, 128, 126);
    gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.45, 'rgba(255,255,255,0.45)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.setTransform(1, 0, 0, 0.25, 0, 0); g.fillStyle = gr; g.fillRect(0, 0, 256, 256); return c; })();   // 가장자리까지 0으로 사라지는 납작한 타원
  function drawForestMist(depth) {
    const M = FA.mist, D = window.FOREST_ART; if (!M || !D) return;
    const B = S.bur, a0 = faA(D.srcW), a1 = faA(0), span = a1 - a0, ppu = pxPerUnit(depth), r = rng(515);
    ctx.save(); ctx.globalCompositeOperation = 'screen';
    for (let i = 0; i < M.count; i++) {
      const sp = lerp(M.speed[0], M.speed[1], r()), len = lerp(M.len[0], M.len[1], r()), h = lerp(M.height[0], M.height[1], r()), th = lerp(M.thick[0], M.thick[1], r()), ph = r();
      const u = ((ph + S.time * sp / span) % 1 + 1) % 1, a = a1 - u * (span + len) + len / 2;   // 섬 안쪽 → 해안 쪽으로 천천히 흘러감, 끝에서 다시
      const x = burX(a), q = project(x, B.hy, terrainBaseAt(x, B.hy) + h), al = M.alpha * Math.sin(Math.PI * u) * (0.7 + 0.3 * Math.sin(S.time * 0.3 + i));
      if (al < 0.005) continue;
      ctx.globalAlpha = al; ctx.drawImage(mistSpr, q[0] - len * ppu / 2, q[1] - th * ppu / 2, len * ppu, th * ppu);
    }
    ctx.restore(); ctx.globalAlpha = 1;
  }
  // 숲 어둠: 그림·바닥을 어둡게 덮고, 안내 반딧불이 둘레만 둥글게 밝음 (펭귄은 이 위에 그려져 그대로)
  const fdCv = document.createElement('canvas'), fdG = fdCv.getContext('2d');
  // 구운 빛 스프라이트 (BAKE.glow): 가운데 1 → 0.45 → 0 의 둥근 알파. 진하기는 globalAlpha 로
  let glowCv = null; const glowOn = () => !!(C.BAKE && C.BAKE.enabled && C.BAKE.glow);
  function glowSpr() {
    if (glowCv) return glowCv; const n = Math.round(((C.BAKE.atlasSizes && C.BAKE.atlasSizes.glow) || 256) * (C.BAKE.resScale || 1)), c = document.createElement('canvas'); c.width = c.height = n;
    const g = c.getContext('2d'), gr = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2); gr.addColorStop(0, 'rgba(0,0,0,1)'); gr.addColorStop(0.5, 'rgba(0,0,0,0.45)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(0, 0, n, n); glowCv = c; bakeExport('glow', c); return c;
  }
  function bakeExport(name, c) { if (!C.bakeExport) return; try { const a = document.createElement('a'); a.download = 'bake_' + name + '.png'; a.href = c.toDataURL('image/png'); document.body.appendChild(a); a.click(); a.remove(); } catch (_) {} }   // ?bake=export
  function drawForestDark(depth) {
    const G = BUR.guide, B = S.bur; if (!G.dark) return;
    const kt = G.dark * smooth(G.darkFrom[0], G.darkFrom[1], Math.max(0, inlandDist(S.p.x, S.p.y))), dtD = clamp(S.time - (S.fdT ?? S.time), 0, 0.1); S.fdT = S.time;
    S.fdKs = (S.fdKs ?? 0) + (kt - (S.fdKs ?? 0)) * (1 - Math.exp(-(G.darkRate || 0.5) * dtD));   // 스으윽: 시간에 따라 천천히 따라감 (정전처럼 뚝 아님)
    const k = S.fdKs; S.fdK = k; if (k < 0.01) return;
    const r = 0.5, w = Math.max(8, Math.ceil(W * r)), h = Math.max(8, Math.ceil(H * r)); fitCv(fdCv, w, h);
    const g = fdG; g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.clearRect(0, 0, w, h);
    g.fillStyle = `rgba(0,0,0,${k})`; g.fillRect(0, 0, w, h); g.globalCompositeOperation = 'destination-out';
    const lights = new Set(B.ffs || (B.ff ? [B.ff] : [])); if (S.lf) for (const f of S.lf.flies) if (f.state !== 'wait' && lfBright(f) > 0.05) lights.add(f);
    for (const f of lights) {
      const isG = f.state === 'bur', c = camSpace(f.x, f.y, f.z); if (c[1] < rig.near) continue; const q = toScreen(c), R = (isG ? G.lightR : G.lightR * 0.55) * pxPerUnit(c[1]) * r, b = isG ? (f.vis || 0) * (0.75 + 0.25 * lfBright(f)) : 0.7 * lfBright(f);
      if (glowOn()) { g.globalAlpha = Math.min(1, b); g.drawImage(glowSpr(), q[0] * r - R, q[1] * r - R, R * 2, R * 2); g.globalAlpha = 1; continue; }   // 구워 둔 빛 구멍 (같은 그라데이션 × 진하기)
      const gr = g.createRadialGradient(q[0] * r, q[1] * r, 0, q[0] * r, q[1] * r, R); gr.addColorStop(0, `rgba(0,0,0,${b})`); gr.addColorStop(0.5, `rgba(0,0,0,${b * 0.45})`); gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(q[0] * r - R, q[1] * r - R, R * 2, R * 2);
    }
    g.globalCompositeOperation = 'source-over'; ctx.imageSmoothingEnabled = true; ctx.drawImage(fdCv, 0, 0, w, h, 0, 0, W, H);
  }
  // 굴 앞 레이어도 배경과 같은 어둠으로 (오프스크린에 그려 어둠 마스크를 덮은 뒤 올림)
  const frCv = document.createElement('canvas'), frG = frCv.getContext('2d');
  function drawFrontDark(depth, oy) {
    const A = forestArt(); if (!A || !A.front) return;   // 굴 앞 레이어 없음 → 건너뜀
    fitCv(frCv, canvas.width, canvas.height); frG.setTransform(1, 0, 0, 1, 0, 0); frG.globalCompositeOperation = 'source-over'; frG.globalAlpha = 1; frG.clearRect(0, 0, frCv.width, frCv.height);
    frG.setTransform(DPR, 0, 0, DPR, 0, DPR * oy); const keep = ctx; ctx = frG; try { drawForestLayer('front', depth); } finally { ctx = keep; }
    if ((S.fdK || 0) > 0.01) { frG.setTransform(1, 0, 0, 1, 0, 0); frG.globalCompositeOperation = 'source-atop'; frG.imageSmoothingEnabled = true; frG.drawImage(fdCv, 0, 0, fdCv.width, fdCv.height, 0, 0, frCv.width, frCv.height); frG.globalCompositeOperation = 'source-over'; }
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1; ctx.drawImage(frCv, 0, 0); ctx.restore();
  }
  // 굴에 끼인 펭귄 그림 (사용자 그림): 끼어 있는 동안 펭귄 대신 굴 자리에. 탭마다 바둥 프레임 번갈아 · 뽁 하면 쏙 줄어들며 안으로
  let stuckImgs = null;
  function stuckReady() {
    const D = window.FOREST_ART; if (!FA || !FA.stuck || !D || !D.stuck) return false;
    if (!stuckImgs) stuckImgs = D.stuck.map((L) => { const im = new Image(); im.src = L.img; if (im.decode) im.decode().catch(() => {}); return im; });
    if (!stuckImgs.every((im) => im.complete && im.naturalWidth)) return false;
    const okCv = (c) => { try { if (!c || !c.getContext) return false; const g = c.getContext('2d'); if (!g) return false; const d = g.getImageData(Math.floor(c.width * 0.6), Math.floor(c.height * 0.55), 1, 1).data; return d[3] > 0; } catch (_) { return false; } };   // 보조 캔버스가 실제로 그려졌는지 (아이패드: 메모리가 모자라면 빈 캔버스)
    if (!stuckImgs.clean) { stuckImgs.clean = stuckImgs.map((im) => cleanStuck(im, FA.stuck.cleanPx ?? 3));   // 가장자리 부스러기(날개 밑 뾰족 자국) 정리본
      stuckImgs.shaded = stuckImgs.clean.map((c) => { const d = document.createElement('canvas'); d.width = c.width; d.height = c.height; const g = d.getContext('2d'); if (!g) return null; g.drawImage(c, 0, 0); g.globalCompositeOperation = 'source-atop'; g.fillStyle = `rgba(6,7,14,${FA.stuck.shade})`; g.fillRect(0, 0, d.width, d.height); return d; });
      stuckImgs.clean = stuckImgs.clean.map((c, i) => (okCv(c) ? c : stuckImgs[i])); stuckImgs.shaded = stuckImgs.shaded.map((c, i) => (okCv(c) ? c : null)); }   // 빈 캔버스면 원본 그림으로 (사라지지 않게)   // 밤 명암을 미리 입힌 본 (그림 크기, 작음)
    return true;
  }
  function cleanStuck(im, r) {   // 알파 열림(침식 r → 팽창 r): 몸 윤곽보다 작은 점·가는 가시는 지우고 몸 모양은 그대로
    const w = im.naturalWidth, h = im.naturalHeight, c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0);
    if (!(r > 0)) return c;
    try {
      const id = g.getImageData(0, 0, w, h), d = id.data, n = w * h, m = new Uint8Array(n); for (let i = 0; i < n; i++) m[i] = d[i * 4 + 3] > 96 ? 1 : 0;
      const pass = (src, keep) => { const t = new Uint8Array(n), o = new Uint8Array(n);   // 가로 → 세로 (사각 창)
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = keep; for (let k = -r; k <= r; k++) { const xx = x + k; const q = xx < 0 || xx >= w ? 0 : src[y * w + xx]; if (q !== keep) { v = 1 - keep; break; } } t[y * w + x] = v; }
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let v = keep; for (let k = -r; k <= r; k++) { const yy = y + k; const q = yy < 0 || yy >= h ? 0 : t[yy * w + x]; if (q !== keep) { v = 1 - keep; break; } } o[y * w + x] = v; }
        return o; };
      const op = pass(pass(m, 1), 0);   // 침식(1 이 모두 1 이어야) → 팽창(0 이 하나라도 1 이면)
      for (let i = 0; i < n; i++) if (!op[i]) d[i * 4 + 3] = 0;
      g.putImageData(id, 0, 0);
    } catch (_) {}
    return c;
  }
  // 굴 크기 = 몸 크기인 자리에서 멈춤 (FA.stuck.fit): 몸 앞끝이 굴(사용자가 그린 굴 모양) 왼쪽 끝에. 몸은 밝게, 앞쪽 윤곽을 따라 얇은 테두리 그림자 + 안쪽으로 옅어지는 그늘 (사용자 그림 IMG_6480)
  const enterEase = (k) => { const E = BUR.enter; return E.ease === 'out' ? 1 - Math.pow(1 - k, E.easePow || 2) : k * k * (3 - 2 * k); };
  // 굴 입구(FA.stuck.fit.hole2, 사용자가 그린 비스듬한 타원): 타원 + 그 타원을 들어가는 방향(머리 쪽)으로 길게 민 영역 = 굴 속 (화면 좌표 볼록 다각형)
  function holeHull(plain, angOv) {   // plain: 입구 타원을 들어가는 방향으로만 늘림 (위·아래 덧붙임 없이)
    const F = FA.stuck.fit, H2 = F.hole2, c = faScreen(H2.cx, H2.cy), c2 = faScreen(H2.cx, H2.cy + 100); if (c[2] < rig.near) return null;
    const sc = (c2[1] - c[1]) / 100, a = H2.a * sc / 2, b = H2.b * sc / 2, r = H2.deg * Math.PI / 180, ang = angOv ?? deg(F.tilt || 0), dx = -Math.cos(ang), dy = -Math.sin(ang), Lg = (W + H) * 2, pts = [];
    const ell = []; for (let i = 0; i < 48; i++) { const t = i / 48 * Math.PI * 2, x = c[0] + a * Math.cos(t) * Math.cos(r) - b * Math.sin(t) * Math.sin(r), y = c[1] + a * Math.cos(t) * Math.sin(r) + b * Math.sin(t) * Math.cos(r); ell.push([x, y]); pts.push([x, y], [x + dx * Lg, y + dy * Lg]); if (H2.down && !plain) { const da = (H2.down === true ? 35 : H2.down) * Math.PI / 180; pts.push([x - Math.sin(da) * Lg, y + Math.cos(da) * Lg]); } if (H2.up != null && !plain) { const ua = H2.up * Math.PI / 180; pts.push([x - Math.sin(ua) * Lg, y - Math.cos(ua) * Lg]); } }   // up: 입구 뒤쪽 위(컵 벽 너머)로 삐져나온 머리 끝도 가림   // down: 입구 앞 테두리 아래(컵 벽)로 간 부분도 가림
    pts.sort((p, q) => p[0] - q[0] || p[1] - q[1]); const cr = (o, p, q) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]), lo = [], up = [];
    for (const p of pts) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    lo.pop(); up.pop(); const hull = lo.concat(up); hull.ell = ell; return hull;
  }
  function cupLip(g, hull, pop) {   // 컵 입구 아래 테두리: 몸이 입구 밖(아래)으로 삐져나와 보이지 않게, 입구 맨 아래를 지나는 몸 방향 선 아래는 잘라냄
    const F = FA.stuck.fit; if (!hull || !hull.ell || F.lipCut === false) return; const a = deg(F.artTilt ?? F.tilt ?? 0), ux = Math.cos(a), uy = Math.sin(a), nx = -uy, ny = ux;
    let sMax = -Infinity, px = 0, py = 0; for (const q of hull.ell) { const v = q[0] * nx + q[1] * ny; if (v > sMax) { sMax = v; px = q[0]; py = q[1]; } }
    let e0 = 0, e1 = 0; for (const q of hull.ell) { const v = (q[0] - px) * ux + (q[1] - py) * uy; if (v < e0) e0 = v; if (v > e1) e1 = v; }
    const m = F.lipPad || 0, b0 = -(W + H) * 3, b1 = (e1 - e0) * (F.lipRear ?? 0.04), D = (e1 - e0) * 2, BIG = (W + H) * 3; px -= nx * m; py -= ny * m;   // 입구에서 굴 속 방향 전부 (컵 벽 속) · 몸 뒤쪽 배는 그대로
    g.beginPath(); g.rect(-BIG, -BIG, BIG * 3, BIG * 3); g.moveTo(px + ux * b0, py + uy * b0); g.lineTo(px + ux * b1, py + uy * b1); g.lineTo(px + ux * b1 + nx * D, py + uy * b1 + ny * D); g.lineTo(px + ux * b0 + nx * D, py + uy * b0 + ny * D); g.closePath(); g.clip('evenodd');
    if (!pop) { const t = deg(F.tilt || 0), vx = Math.cos(t), vy = Math.sin(t), wx = -vy, wy = vx; let sM = -Infinity, qx = 0, qy = 0; for (const q of hull.ell) { const v = q[0] * wx + q[1] * wy; if (v > sM) { sM = v; qx = q[0]; qy = q[1]; } }   // 굴 속 방향 쪽: 굴(늘린 영역) 테두리와 같은 선으로 — 두 선 사이 가는 틈에 몸이 비치지 않게
      qx -= wx * 1.5; qy -= wy * 1.5; g.beginPath(); g.rect(-BIG, -BIG, BIG * 3, BIG * 3); g.moveTo(qx - vx * BIG, qy - vy * BIG); g.lineTo(qx, qy); g.lineTo(qx + wx * D, qy + wy * D); g.lineTo(qx - vx * BIG + wx * D, qy - vy * BIG + wy * D); g.closePath(); g.clip('evenodd'); }
  }
  function hullPath(g, hull, ox, oy) {   // 컵처럼: 입구 타원 안은 보이고, 입구 테두리를 넘어 벽 속(들어가는 방향)으로 들어간 부분만 = 늘린 영역 − 입구 타원 (evenodd)
    g.beginPath(); hull.forEach((p, i) => (i ? g.lineTo(p[0] - ox, p[1] - oy) : g.moveTo(p[0] - ox, p[1] - oy))); g.closePath();
    if (hull.ell && !(FA.stuck.fit.hideOpening)) { hull.ell.forEach((p, i) => (i ? g.lineTo(p[0] - ox, p[1] - oy) : g.moveTo(p[0] - ox, p[1] - oy))); g.closePath(); } }
  // 미끄러져 들어오는 동안(enter): 굴 테두리 선을 넘은 머리는 굴 속이라 안 보이게 (끼인 그림과 같은 선)
  function drawPenguinRimClip() {
    const B = S.bur, F = FA && FA.stuck && FA.stuck.fit;
    if (F && F.hole2 && B && (B.phase === 'enter' || B.phase === 'trip' || B.phase === 'stuck' || B.phase === 'pop') && forestArt()) {   // (stuck·pop: 끼인 그림이 아직 준비 안 된 기기에서도 같은 자리·각도·잘라내기)   // 둥근 굴 입구: 펭귄을 오프스크린에 그려 굴 속 영역을 지우고 얹음
      const hull = holeHull(); if (!hull) { drawPenguin(); return; }
      ctx.save(); ctx.beginPath(); ctx.rect(-W, -H, W * 3, H * 3); hull.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath();   // 화면 전체 − (굴 속 − 입구 타원) 만 보이게 (오프스크린 없이 잘라 가볍게)
      if (hull.ell && !F.hideOpening) { hull.ell.forEach((p, k) => (k ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); }
      ctx.clip('evenodd'); if (B.phase === 'stuck' || B.phase === 'pop') cupLip(ctx, hull);
      { const ek = B.phase === 'enter' ? smooth(1 - (F.matchFrom || 0.45), 1, B.t / BUR.enter.time) : B.phase === 'trip' ? 0 : 1, m = lerp(1, F.match || 1, ek);   // 끝으로 갈수록 끼인 그림과 같은 크기로
        if (m !== 1) { const q = project(S.p.x, S.p.y, S.p.z); ctx.translate(q[0], q[1]); ctx.scale(m, m); ctx.translate(-q[0], -q[1]); } }
      try { drawPenguin(); } finally { ctx.restore(); } return;
    }
    if (!F || !F.headK || !B || !(B.phase === 'enter' || B.phase === 'trip') || !forestArt()) { drawPenguin(); return; }
    const c = faScreen(F.fx, F.fy); if (c[2] < rig.near) { drawPenguin(); return; }
    const PA = C.PENGUIN_ART, bq = window.PENGUIN_ART && window.PENGUIN_ART.frames[PA.pose.belly].parts.find((q) => q.kind === 'body'), u = penScale(camSpace(S.p.x, S.p.y, S.p.z)[1]);
    const hp = bq ? bq.h * PA.scale * u * (FA.stuck.bodyK || 1) : 40, xr = F.headK * hp, bl = (F.bulge || 0) * hp, BIG = (W + H) * 2, ang = F.deg * Math.PI / 180, ca = Math.cos(ang), sa = Math.sin(ang);
    const P = (x, y) => [c[0] + x * ca - y * sa, c[1] + x * sa + y * ca];
    ctx.save(); ctx.beginPath(); let q = P(xr, -BIG); ctx.moveTo(q[0], q[1]); q = P(BIG, -BIG); ctx.lineTo(q[0], q[1]); q = P(BIG, BIG); ctx.lineTo(q[0], q[1]); q = P(xr, BIG); ctx.lineTo(q[0], q[1]);
    q = P(xr, hp); ctx.lineTo(q[0], q[1]); const k0 = P(xr - bl, 0), k1 = P(xr, -hp); ctx.quadraticCurveTo(k0[0], k0[1], k1[0], k1[1]); ctx.closePath(); ctx.clip();
    try { drawPenguin(); } finally { ctx.restore(); }
  }
  // ── 끼인 그림 굽기 (BAKE.stuck): 테두리 그림자(n겹)·잘라내기·명암을 매 프레임 다시 그리지 않음 ──
  // 굴 근처를 걷는 동안 여러 프레임에 나눠 미리 구워 둠(끼는 자리 크기 × 여유 배율). 그릴 땐 그 장면 크기에 맞춰 늘이기만. 내용 계산은 이전과 같음 (겹친 띠를 미리 한 장으로 합침 = 차례로 얹은 결과)
  function stuckBanded(fi, g, wp, y0) {   // 명암 본 위에 입구 테두리 그림자를 그림 좌표로 한 번 입힘 (몸 안에서만, 작은 캔버스). 크기가 바뀌면 다시
    const F = FA.stuck.fit; if (!stuckImgs.shaded || !stuckImgs.shaded[fi] || stuckImgs.bandBad || !g.hull || !g.hull.ell || !F.band) return null;
    const bd = stuckImgs.banded || (stuckImgs.banded = []), key = Math.round(g.hp * 10) + '|' + Math.round(g.c[0]) + '|' + Math.round(g.c[1]); if (bd[fi] && bd[fi].key === key) return bd[fi];
    const src = stuckImgs.shaded[fi], L = window.FOREST_ART.stuck[fi], cv = bd[fi] || document.createElement('canvas'); cv.width = src.width; cv.height = src.height; cv.key = key;
    const G = cv.getContext('2d'); G.drawImage(src, 0, 0);
    G.setTransform(L.w / wp * (src.width / L.w), 0, 0, L.h / g.hp * (src.height / L.h), 0, 0); G.translate(0, -y0); G.rotate(-g.ang); G.translate(-g.c[0], -g.c[1]);   // 화면 좌표 → 그림 좌표
    const H2 = F.hole2, ks = H2.shadeClip || 1, n = F.band.steps, ai = 1 - Math.pow(1 - F.band.alpha, 1 / n), ta = deg(F.tilt || 0), ex = -Math.cos(ta), ey = -Math.sin(ta);
    G.beginPath(); g.hull.ell.forEach((p, i) => { const x = g.hc[0] + (p[0] - g.hc[0]) * ks, y = g.hc[1] + (p[1] - g.hc[1]) * ks; i ? G.lineTo(x, y) : G.moveTo(x, y); }); G.closePath(); G.clip();
    G.globalCompositeOperation = 'source-atop'; G.fillStyle = `rgb(${F.color.join(',')})`; G.globalAlpha = ai;
    for (let i = 0; i < n; i++) { const d = F.band.width * g.hp * Math.pow(1 - i / n, F.band.curve || 1); hullPath(G, g.hull, ex * d, ey * d); G.fill('evenodd'); }
    { let ok = false; try { const d = cv.getContext('2d').getImageData(Math.floor(cv.width * 0.6), Math.floor(cv.height * 0.55), 1, 1).data; ok = d[3] > 0; } catch (_) {} if (!ok) { stuckImgs.bandBad = true; return null; } }   // 비면 그림자 띠 없이
    bd[fi] = cv; return cv;
  }
  function drawStuckDirect() {   // 끼인 그림을 화면에 바로 (보조 캔버스 없음 → 아이패드·크롬 모두 같은 모습). 둘레 어둠 → 굴 입구로 잘라 그림 → 명암 본 → 입구 테두리 그림자
    const B = S.bur, SS = FA.stuck, F = SS.fit, g = stuckGeom(); if (!g) return; if (B.phase === 'pop') g.hull = holeHull(true, g.ang);   /* 뽁: 몸이 미는 방향(몸 축) 그대로 입구 속으로 */   // 뽁: 몸이 몸 방향으로 입구 속으로만 사라짐 (컵)
    const fl = SS.flap && (B.flapK || 0) > 0.5 ? Math.floor((B.flapPh || 0) / Math.PI) : 0, fi = (B.presses + fl) % 2, L = window.FOREST_ART.stuck[fi], wp = g.hp * L.w / L.h;
    const imC = (stuckImgs.clean || stuckImgs)[fi] || stuckImgs[fi], y0b = -g.hp / 2 + F.dy * g.hp, imS = stuckBanded(fi, g, wp, y0b) || (stuckImgs.shaded && stuckImgs.shaded[fi]) || imC;
    let push = 0; if (SS.holdPushPx != null && B.phase === 'stuck' && B.pressT != null) { const PT = SS.pressPulse ?? 0.2, kp = (S.time - B.pressT) / PT; if (kp >= 0 && kp < 1) push = SS.holdPushPx * g.sc * Math.sin(Math.PI * kp); }   /* 패드를 누를 때마다 빠르게 살짝 들어갔다 나옴 */ const sh = burShake(g.hp * 1.6), shk = 1;   // 끼는 순간부터 명암 그대로 (밝은 한 프레임 없음)
    const k = 1, al = 1; if (B.phase === 'pop') { const uu = clamp(B.t / BUR.popTime, 0, 1), H2 = F.hole2; push = (uu * uu) * (wp + (H2 ? H2.a * g.sc : 0) + g.hp * 0.3); }   // 뽁: 작아지지 않고 남은 몸이 굴 속으로 쏙
    if (SS.around) { const AR = SS.around, Ho = F.hole2 || SS.hole, ch = faScreen(Ho.cx, Ho.cy), A = Ho.a * g.sc, Bm = Ho.b * g.sc, ka = 1, rx = A / 2 * AR.rx, ry = Bm / 2 * AR.ry;   // 박힌 자리 둘레 어둠
      if (ka > 0.01) { ctx.save(); ctx.translate(ch[0], ch[1]); ctx.rotate(Ho.deg * Math.PI / 180); ctx.scale(1, ry / rx); const rg = ctx.createRadialGradient(0, 0, 0, 0, 0, rx); rg.addColorStop(0, `rgba(2,2,5,${AR.alpha * ka})`); rg.addColorStop(0.55, `rgba(2,2,5,${AR.alpha * 0.6 * ka})`); rg.addColorStop(1, 'rgba(2,2,5,0)'); ctx.fillStyle = rg; ctx.fillRect(-rx, -rx, rx * 2, rx * 2); ctx.restore(); } }
    ctx.save();
    if (g.hull) { ctx.beginPath(); ctx.rect(-W, -H, W * 3, H * 3); g.hull.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); if (g.hull.ell) { g.hull.ell.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); } ctx.clip('evenodd');  cupLip(ctx, g.hull, B.phase === 'pop'); }
    ctx.save(); ctx.translate(g.c[0] + (sh ? sh[0] : 0), g.c[1] + (sh ? sh[1] : 0)); if (sh) ctx.rotate(sh[2] * 0.4); ctx.scale(k, k); ctx.rotate(g.ang); ctx.imageSmoothingEnabled = true;
    const y0 = -g.hp / 2 + F.dy * g.hp;
    let funnel = null;
    if ((B.phase === 'pop' || (B.phase === 'stuck' && F.funnelStuck)) && g.hull && g.hull.ell) {   /* 끼임·뽁 (컵): 굴로 들어가는 앞쪽만 입구 폭으로 좁아지며(깔때기) 들어감 → 배가 입구 아래에서 ㄴ 자로 잘리지 않고, 뒤쪽 몸은 크기 그대로 */
      const ox = g.c[0] + (sh ? sh[0] : 0), oy = g.c[1] + (sh ? sh[1] : 0), ca = Math.cos(g.ang), sa = Math.sin(g.ang); let e0 = Infinity, e1 = -Infinity, hx = 0;
      for (const q of g.hull.ell) { const lx = (q[0] - ox) * ca + (q[1] - oy) * sa, ly = -(q[0] - ox) * sa + (q[1] - oy) * ca; if (ly < e0) e0 = ly; if (ly > e1) e1 = ly; hx += lx; } hx /= g.hull.ell.length;
      const PF = F.popFunnel || { fit: 0.9, taper: 0.55, blend: 0.22 };
      funnel = { hx, Sq: Math.min(1, (e1 - e0) * PF.fit / g.hp), mid: (e0 + e1) / 2, taper: PF.taper * g.hp, ek: B.phase === 'stuck' ? 1 : smooth(0, PF.blend, clamp(B.t / BUR.popTime, 0, 1)) }; }   /* 끼어 있을 땐 원래 몸 그대로 (작아 보이지 않게), 쏙 들어가는 순간부터 앞쪽만 입구 폭으로 */
    if (shk < 0.999) { ctx.globalAlpha = al; ctx.drawImage(imC, -push, y0, wp, g.hp); }
    { const img = stuckLit(imS, g, wp, y0, push, sh, B.phase === 'pop') || imS; ctx.globalAlpha = al * shk;
      if (!funnel || funnel.Sq > 0.995) ctx.drawImage(img, -push, y0, wp, g.hp);
      else { const N = Math.max(28, Math.ceil(wp * DPR / 1.5)), iw = img.width, ih = img.height;   /* 몸 축을 따라 조각으로: 입구 쪽 조각일수록 세로로 좁게, 입구 가운데로 모임 */
        for (let i = 0; i < N; i++) { const xa = -push + wp * i / N, xb = -push + wp * (i + 1) / N, t = smooth(funnel.hx - g.hp * 0.05, funnel.hx + funnel.taper, (xa + xb) / 2), S2 = lerp(1, lerp(funnel.Sq, 1, t), funnel.ek), top = lerp(y0, lerp(funnel.mid - g.hp * funnel.Sq / 2, y0, t), funnel.ek);
          ctx.drawImage(img, iw * i / N, 0, iw / N, ih, xa, top, xb - xa + 0.5 / DPR, g.hp * S2); } } }   /* 조각을 아주 잘게 (가장자리가 톱니처럼 보이지 않게) */
    ctx.restore();
    ctx.restore(); ctx.globalAlpha = 1;
  }
  const stLitCv = document.createElement('canvas'), stLitG = stLitCv.getContext('2d'); let stLitBad = false;
  function stuckLit(im, g, wp, y0, push, sh, pop) {   // 끼인 그림에도 보통 펭귄처럼 가까운 반딧불이 노란빛이 비침 (drawPenguinArt 의 반딧불이 빛과 같은 값)
    const FL = C.PENGUIN_ART.light && C.PENGUIN_ART.light.firefly, p = S.p, B = S.bur; if (stLitBad || !FL || !(FL.alpha > 0) || !im || !im.width) return null;
    const lights = new Set(B.ffs || (B.ff ? [B.ff] : [])); if (S.lf) for (const f of S.lf.flies) if (f.state !== 'wait') lights.add(f);
    const L = []; for (const f of lights) { const b = (f.state === 'bur' ? (f.vis || 0) * (0.75 + 0.25 * lfBright(f)) : lfBright(f)) * FL.landMul, d = Math.hypot(f.x - p.x, f.y - p.y, (f.z - p.z) * 0.6), k = Math.pow(clamp(1 - d / FL.range, 0, 1), 1.6) * b; if (k > 0.01) L.push([f, k]); }
    if (!L.length && !pop) return null;
    const iw = im.width, ih = im.height; if (stLitCv.width !== iw || stLitCv.height !== ih) { stLitCv.width = iw; stLitCv.height = ih; }
    const G = stLitG; G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'source-over'; G.globalAlpha = 1; G.clearRect(0, 0, iw, ih); G.drawImage(im, 0, 0);
    const ca = Math.cos(g.ang), sa = Math.sin(g.ang), ox = g.c[0] + (sh ? sh[0] : 0), oy = g.c[1] + (sh ? sh[1] : 0), kx = iw / wp, ky = ih / g.hp, mx = wp / 2 - push, rad = FL.radius * g.hp * 0.9, lim = g.hp * 0.75;   // 몸 가운데(그림 좌표) · 빛 번짐 반지름 · 몸 가장자리 근처로 당김
    G.globalCompositeOperation = 'source-atop';
    for (const [f, k] of L) { const q = project(f.x, f.y, f.z), dx = q[0] - ox, dy = q[1] - oy; let lx = dx * ca + dy * sa - mx, ly = -dx * sa + dy * ca; const ll = Math.hypot(lx, ly) || 1, m = Math.min(1, lim / ll); lx = lx * m + mx; ly *= m;
      const cx = (lx + push) * kx, cy = (ly - y0) * ky, r = G.createRadialGradient(cx, cy, 0, cx, cy, rad * kx); r.addColorStop(0, `rgba(${FL.land},${(FL.alpha * k).toFixed(3)})`); r.addColorStop(1, `rgba(${FL.land},0)`); G.fillStyle = r; G.fillRect(0, 0, iw, ih); }
    if (pop && g.hull && g.hull.ell) {   // 뽁: 입구 테두리 그늘 (몸이 입구 그늘 속으로 들어가는 것처럼, 잘린 면이 밝게 보이지 않게)
      const F = FA.stuck.fit, PS = F.popShade || { width: 0.12, alpha: 0.8, from: 0.45, to: 0.75 }; let hx = 0, hm = Infinity; for (const q of g.hull.ell) { const v = (q[0] - ox) * ca + (q[1] - oy) * sa; hx += v; hm = Math.min(hm, v); } hx /= g.hull.ell.length;   // 입구 가운데 · 보이는 앞끝(입구 테두리)
      const x0 = (hm + push) * kx, x1 = (hx + push + PS.width * g.hp) * kx,   /* 입구 테두리에서 짙고 몸 쪽으로 부드럽게 옅어짐 (끼었을 때 그늘 길이와 비슷하게) */ gr = G.createLinearGradient(x0, 0, x1, 0); gr.addColorStop(0, `rgba(${F.color.join(',')},${PS.alpha})`); gr.addColorStop(1, `rgba(${F.color.join(',')},0)`);
      G.fillStyle = gr; G.fillRect(0, 0, iw, ih);
      const dk = PS.dark ? smooth(PS.from ?? 0.45, PS.to ?? 0.75, clamp(S.bur.t / BUR.popTime, 0, 1)) * PS.dark : 0; if (dk > 0) { G.fillStyle = `rgba(${F.color.join(',')},${dk})`; G.fillRect(0, 0, iw, ih); } }   // 남은 몸(엉덩이·발)도 굴 그늘 속으로 어두워지며 사라짐
    G.globalCompositeOperation = 'source-over';
    if (!stLitCv.ok) try { stLitCv.ok = true; if (G.getImageData(Math.floor(iw * 0.6), Math.floor(ih * 0.55), 1, 1).data[3] === 0) { stLitBad = true; return null; } } catch (_) { stLitBad = true; return null; }   // 기기에서 빈 캔버스면 빛 없이
    return stLitCv;
  }
  function stuckGeom(uOverride) {
    const B = S.bur, SS = FA.stuck, F = SS.fit, c = faScreen(F.fx, F.fy), c2 = faScreen(F.fx, F.fy + 100); if (c[2] < rig.near) return null;
    const sc = (c2[1] - c[1]) / 100, ang = F.hole2 ? deg(F.artTilt ?? F.tilt ?? 0) : F.deg * Math.PI / 180;
    const PA = C.PENGUIN_ART, bq = window.PENGUIN_ART && window.PENGUIN_ART.frames[PA.pose.belly].parts.find((q) => q.kind === 'body'), u = uOverride || B.u || penScale(camSpace(S.p.x, S.p.y, S.p.z)[1]);
    const hp = bq ? bq.h * PA.scale * u * (F.bodyK || SS.bodyK || 1) : 60 * sc, St = window.FOREST_ART.stuck, wpM = Math.max(St[0].w / St[0].h, St[1].w / St[1].h) * hp, pushM = (SS.holdPushPx || 0) * sc;
    // 캔버스 중심 = 몸 가운데 (앞끝 c 에서 몸 축 방향으로 반 길이). 반지름은 몸(쑥 들어간 모양 포함)을 딱 담을 만큼 → 메모리·굽는 시간 작게
    const half = (wpM + pushM) / 2, ox = Math.cos(ang) * (half - pushM), oy = Math.sin(ang) * (half - pushM), R = Math.ceil(Math.hypot(half, hp * (0.5 + Math.abs(F.dy || 0))) + 6);
    return { c, sc, ang, hp, R, ox, oy, hull: F.hole2 ? holeHull() : null, hc: F.hole2 ? faScreen(F.hole2.cx, F.hole2.cy) : c };
  }
  function drawStuckSprite() {   // 끼인 그림 (굴 입구에 맞춘 방식). 굽기에 실패하면(기기 메모리 등) 사라지지 않게 보통 펭귄으로
    if (!FA.stuck.fit) return;
    drawStuckDirect();
  }
  // 그림 판의 원본 좌표 (X, Y) → 화면: 그 자리 땅을 투영하고 땅에서의 세로 배율로 올림 (그림 판은 평평한 그림이라 위아래로 원근 왜곡 없이. 굴·끼인 그림도 같은 식)
  function faRaw(X) {   // 그림 판 X 의 땅 투영 · 땅에서 1 위 투영
    const B = S.bur, x = burX(faA(X)), SD = FA.shoreDrop, y = SD && FA.shoreY != null ? lerp(B.hy, FA.shoreY, smooth(SD[0], SD[1], X)) : B.hy;   // 해안 쪽 끝은 바위와 같은 깊이 (카메라가 움직여도 바위 뒤에 그대로)
    const z = IT ? C.world.shoreHeight + profileAt(inlandDist(x, y)) : terrainBaseAt(x, y); return [project(x, y, z), project(x, y, z + 1)];   // 바위 높이는 빼고 (바위 위를 지나는 띠가 들쭉날쭉 밀려 풀이 찢겨 보이지 않게)
  }
  // 깊이가 바뀌는 구간: 양 끝 위치는 그대로, 사이 가로 간격은 세로 배율에 비례해 나눔 (원근 때문에 가로로 늘어나 찌그러져 보이지 않게)
  let faXCache = null;
  function faX(X, gx) {
    const SD = FA.shoreDrop; if (!SD || FA.shoreY == null || X <= SD[0] || X >= SD[1]) return gx;
    const key = S.time + ':' + cam.x + ':' + W;
    if (!faXCache || faXCache.key !== key) {
      const N = 32, xs = [], cum = [0]; let tot = 0;
      for (let i = 0; i <= N; i++) { const Xi = lerp(SD[0], SD[1], i / N), r = faRaw(Xi); xs.push(r[0][0]); if (i) { const v = (Math.abs(faXCache_v(r)) + Math.abs(faXCache_v(faRaw(lerp(SD[0], SD[1], (i - 1) / N))))) / 2; tot += v; cum.push(tot); } }
      faXCache = { key, x0: xs[0], x1: xs[N], cum, tot, N };
    }
    const C2 = faXCache, f = (X - SD[0]) / (SD[1] - SD[0]) * C2.N, i = Math.min(C2.N - 1, Math.floor(f)), c = lerp(C2.cum[i], C2.cum[i + 1], f - i) / (C2.tot || 1);
    return lerp(C2.x0, C2.x1, c);
  }
  const faXCache_v = (r) => r[1][1] - r[0][1];
  function faScreen(X, Y) {
    const r = faRaw(X), g = r[0], u = r[1];
    return [faX(X, g[0]), g[1] + (u[1] - g[1]) * faH(Y, X), g[2]];
  }
  function drawForestLayer(key, depth) {   // 세로 띠마다 그 자리 땅 높이에 맞춰 그림
    const A = forestArt(); if (!A) return false;
    const B = S.bur, D = window.FOREST_ART, L = D[key]; if (!L || (key === 'front' && !A.front)) return false; const sc = D.scale, ppu = pxPerUnit(depth), CW = L.w, CH = L.h;
    ctx.imageSmoothingEnabled = true;
    if (key === 'bg') { const e0 = project(burX(faA(0)), B.hy, 0)[0], e1 = project(burX(faA(D.srcW)), B.hy, 0)[0]; S.faRect = [Math.min(e0, e1), Math.max(e0, e1), S.time]; }
    const xs = (X) => Math.round(faScreen(X, FA.pathY)[0] * DPR) / DPR;   // 띠 경계: 이웃 띠와 같은 기기 픽셀 (겹침·틈 없음 → 세로 줄 없음)
    let xa = xs(L.ox / sc);
    for (let tx0 = 0, tw; tx0 < CW; tx0 += tw) {
      const Xs = (L.ox + tx0) / sc, SD = FA.shoreDrop; tw = Math.min(SD && Xs > SD[0] - 60 && Xs < SD[1] + 60 ? 3 : FA.strip, CW - tx0);   // 높이가 바뀌는 구간은 잘게 (계단 없게)
      const X0 = (L.ox + tx0) / sc, X1 = (L.ox + tx0 + tw) / sc, xb = xs(X1);
      const wm = burX(faA((X0 + X1) / 2)), Xm = (X0 + X1) / 2, p0 = faScreen(Xm, L.oy / sc), p1 = faScreen(Xm, (L.oy + CH) / sc);   // 위·아래 끝 모두 실제 투영으로 (세로 배율 어긋남 없음)
      const x0 = Math.min(xa, xb), x1 = Math.max(xa, xb); xa = xb;
      if (x1 < -20 || x0 > W + 20 || p0[2] < rig.near || x1 - x0 < 0.01) continue;
      const sx0 = xb > x0 + 1e-6 ? tx0 : tx0;   // (좌우 뒤집힘 없음: 섬은 화면 왼쪽)
      const yt = Math.round(p0[1] * DPR) / DPR; drawArtSrc(A, key, sx0, tw, CH, x0, yt, x1 - x0, p1[1] - yt);
    }
    if (key === 'bg') artRendered();
    return true;
  }
  const penA = () => S.bur.side * (S.p.x - S.bur.hx);
  function burPt(a, h) { const x = burX(a); return project(x, S.bur.hy, terrainBaseAt(x, S.bur.hy) + S.bur.pitZ + h); }
  function setPenA(a, sink = 1) { const p = S.p; p.x = burX(a); p.z = terrainBaseAt(p.x, p.y) + S.bur.pitZ * sink; }
  function actionHeld() { for (const q of pointers.values()) if (q.role === 'action') return true; return false; }
  function burDirt(n, big) {   // 입구 둘레로 흙 부스러기 (BURROW.dirt 가 false 면 없음)
    const B = S.bur; if (!BUR.dirt) return;
    for (let i = 0; i < n; i++) B.dirt.push({ a: lerp(-0.12, 0.05, Math.random()), h: lerp(0.02, BUR.slotH * 0.9, Math.random()), va: -lerp(0.4, big ? 2.2 : 1.2, Math.random()), vz: lerp(0.3, big ? 2.4 : 1.4, Math.random()), t: 0, life: lerp(0.35, 0.7, Math.random()), s: lerp(0.015, 0.04, Math.random()) });
  }
  // 끼어 있을 때 발바닥 버튼을 새로 누름 → 바둥 (손을 뗐다가 새로 누른 것만 셈)
  function burPress() {
    const B = S.bur; if (!B || B.phase !== 'stuck' || !B.armed) return;
    if (STY && STY.enabled && window.STORY_ART) { storyArt('cave'); if (STY.fall.art) storyArt(STY.fall.art); }   // 다음 장면 그림을 미리 불러 둠 (넘어갈 때 기다리지 않게)
    B.presses++; B.push = 1; B.shake = 1; B.pressT = S.time; S.p.tobKick = 1; SND.rustle(1); buzz(BUR.buzz.tap); burDirt(5); log('burrowTap');
    if (B.presses >= BUR.taps) { B.phase = 'pop'; B.t = 0; B.popA0 = penA(); buzz(BUR.buzz.pop); burDirt(14, true); log('burrowPop'); }
  }
  function stepBurGuide(dt) {
    const B = S.bur, lf = S.lf, p = S.p, G = BUR.guide; if (!lf) return;
    if (!B.ff) {
      if (Math.max(0, inlandDist(p.x, p.y)) < G.from) return;
      let best = null, bd = Infinity;   // 해안에서 만난 노란 반딧불이 (숲으로 안내하던 것) 중 가장 가까운 하나
      for (const f of lf.flies) if (f.state === 'pin' || f.state === 'sit') { const d = Math.hypot(f.x - p.x, f.y - p.y); if (d < bd) { bd = d; best = f; } }
      if (!best) { best = { x: p.x + B.side * 1.5, y: B.hy + 0.3, z: p.z + 1.4, trail: [], vis: 0, size: G.size, seed: 3.7, per: 3, ph: 0 }; lf.flies.push(best); }
      best.state = 'bur'; best.size = G.size; best.fadeAt = null; B.ff = best;
      // 같이 안내하는 반딧불이 여러 마리: 남아 있는 노란 반딧불이(가까운 것부터)를 데려오고, 모자라면 새로
      const rest = lf.flies.filter((f) => f !== best && (f.state === 'pin' || f.state === 'sit' || f.state === 'fade')).sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y));
      B.ffs = [best];
      for (let i = 1; i < (G.count || 1); i++) {
        let f = rest[i - 1]; if (!f) { f = { x: best.x + (Math.random() - 0.5), y: best.y, z: best.z, trail: [], vis: 0, seed: Math.random() * 100, per: 3, ph: Math.random() }; lf.flies.push(f); }
        f.state = 'bur'; f.size = G.size * lerp(0.7, 1.1, Math.random()); f.fadeAt = null; f.vis = f.vis || 0;
        f.off = { a: lerp(-1.4, 0.5, Math.random()), y: lerp(-0.6, 0.15, Math.random()), z: lerp(0.15, 1.4, Math.random()), ph: Math.random() * 6.28, sp: lerp(0.5, 1.1, Math.random()) };
        B.ffs.push(f);
      }
    }
    for (const f of B.ffs || []) {   // 따라오는 반딧불이: 앞장선 하나 둘레를 느슨하게 떠다님
      if (f === B.ff) continue; f.vis = Math.min(1, (f.vis || 0) + dt * 1.2); const o = f.off, L = B.ff, t2 = S.time * o.sp + o.ph;
      const tx = L.x + B.side * (o.a + Math.sin(t2) * 0.35), ty = L.y + o.y + Math.cos(t2 * 0.7) * 0.15, tz = L.z + o.z * 0.6 + Math.sin(t2 * 1.3) * 0.2;
      const dx = tx - f.x, dy = ty - f.y, dz = tz - f.z, dd = Math.hypot(dx, dy, dz), v = Math.min(dd, Math.max(0.3, Math.min(G.speed * 1.2, dd * 1.8)) * dt);
      if (dd > 1e-4) { f.x += dx / dd * v; f.y += dy / dd * v; f.z += dz / dd * v; }
    }
    const f = B.ff; f.vis = Math.min(1, (f.vis || 0) + dt * 1.5);
    const inHole = B.phase !== 'open', stopA = inHole ? -0.55 : -0.35, a = penA(), ta = inHole || a > -(G.waitFrom || 0) ? stopA : Math.min(stopA, a + G.lead),   /* 구덩이 가까워지면 먼저 가서 기다림 */ at = ta >= stopA - 0.01;   // 펭귄이 끼면 입구 위로 비켜 맴돎
    const tx = burX(ta + (at ? Math.sin(S.time * 0.9) * 0.08 : 0)), ty = B.hy + (at ? 0.18 : 0.25 + Math.sin(S.time * 0.5) * 0.2);
    const tz = terrainBaseAt(tx, B.hy) + B.pitZ * 0.6 + (at ? (inHole ? BUR.slotH + 0.45 : 0) + lerp(G.hover[0], G.hover[1], 0.5 + 0.5 * Math.sin(S.time * G.hoverHz * Math.PI * 2)) : G.height + Math.sin(S.time * 0.8) * 0.15);
    const dx = tx - f.x, dy = ty - f.y, dz = tz - f.z, dd = Math.hypot(dx, dy, dz), v = Math.min(dd, Math.max(0.3, Math.min(G.speed, dd * 2.2)) * dt);
    if (dd > 1e-4) { f.x += dx / dd * v; f.y += dy / dd * v; f.z += dz / dd * v; }
    const rimD = Math.hypot(f.x - burX(0.05), (f.z - terrainBaseAt(f.x, B.hy) - B.pitZ) - BUR.slotH * 0.5);   // 구멍 테두리까지 거리
    B.rim = clamp(1 - rimD / BUR.rimGlow.range, 0, 1) * lfBright(f);
  }
  function stepBurrow(dt) {
    const B = S.bur; if (!B || B.under) return; const p = S.p, E = BUR.enter;   // 굴 속에선 구운 끼인 그림 정리 (메모리)
    if (!faState || !faState.ready) forestArt();
    stuckReady();   // 끼인 그림 두 장을 미리 불러 두고, 진입 중에 미리 구워 둠 (끼는 순간 디코딩하느라 머리가 한동안 보이던 지연 없앰)   // 배경 원화 밤빛 입히기: 그림이 불러와지는 대로 한 번 (굴 근처에서 처음 할 때 끊기지 않게)
    B.t += dt; B.shake = Math.max(0, B.shake - dt * 4); B.push = Math.max(0, B.push - dt * 3);
    for (const q of B.dirt) { q.t += dt; q.vz -= 7 * dt; q.a += q.va * dt; q.h = Math.max(0, q.h + q.vz * dt); }
    B.dirt = B.dirt.filter((q) => q.t < q.life);
    if (B.ff || B.phase === 'open') stepBurGuide(dt);
    if (BUR_LOCK[B.phase]) { S.jumpReq = false; S.jumpAt = 0; S.lastTapUp = 0; p.tobKick = Math.max(0, (p.tobKick || 0) - dt / 0.25); S.tapPulse = Math.max(0, S.tapPulse - dt * 5); p.air = false; p.vz = 0; }
    if (B.phase === 'open') {
      if (p.mode !== 'island') return;
      const a = penA(), J = BUR.jumpIn, toward = B.side * p.vx;
      if (a > -BUR.arrive && B.pawT < 0) { B.pawT = S.time; log('burrowArrive'); }   // 입구 도착: 발바닥 버튼 한 번 은은하게
      const AT = BUR.autoTrip;
      if (AT && AT.enabled) {   // 자동 넘어짐: 입구 trigger 안에서 굴 쪽으로 걸어가면 delay 뒤 발이 뿌리에 걸려 엎어짐 (수동 진입보다 먼저)
        if (B.tripPend != null) {
          if (a < -AT.cancelDist) { B.tripPend = null; log('burrowTripCancel'); }
          else if ((B.tripPend -= dt) <= 0) {
            B.tripPend = null; B.phase = AT.mode === 'slide' ? 'enter' : 'trip'; B.t = 0; if (AT.mode === 'slide') p.sliding = true; B.a0 = a; B.y0 = p.y; B.z0 = clamp((p.z - terrainBaseAt(p.x, p.y)) / (B.pitZ || 1), 0, 1);
            B.v0 = Math.max(Math.hypot(p.vx, p.vy) * AT.slideMul, AT.slideMin);
            p.air = false; p.vz = 0; p.vx = 0; p.vy = 0; p.belly = false; p.bellyT = null; p.sliding = false; p.face = Math.atan2(0, B.side); buzz(BUR.buzz.trip || 20); log('burrowTrip');
            return;
          }
        } else if (!p.air && a > -AT.trigger && a < 0.3 && toward >= AT.minApproach) {
          if (AT.mode === 'slide' && !(AT.slideDelay > 0)) { B.phase = 'enter'; B.t = 0; B.a0 = a; B.y0 = p.y; B.z0 = clamp((p.z - terrainBaseAt(p.x, p.y)) / (B.pitZ || 1), 0, 1);   // 슬라이딩 버튼을 누른 것처럼 바로 쓱 (수동 진입과 같은 흐름)
            p.air = false; p.vz = 0; p.vx = 0; p.vy = 0; p.belly = false; p.bellyT = null; p.sliding = true; p.face = Math.atan2(0, B.side); log('burrowAutoSlide'); return; }
          B.tripPend = AT.mode === 'slide' ? AT.slideDelay : AT.delay; log('burrowTripArm'); }
      }
      // 굴은 땅보다 높은 곳: 앞으로 뛰며 점프하거나 슬라이딩으로 날아오면 → 저절로 슬라이딩 자세로 굴에 뽁 박힘
      if (B.tripPend == null && a > -J.reach && a < 0.3 && (p.sliding || (p.air && p.slideJump))) {   // 굴 근처에서 슬라이딩(또는 슬라이딩 점프)하면 저절로 쓱 미끄러져 들어감
        B.phase = 'enter'; B.t = 0; B.a0 = a; B.y0 = p.y; B.z0 = clamp((p.z - terrainBaseAt(p.x, p.y)) / (B.pitZ || 1), 0, 1);
        p.air = false; p.vz = 0; p.vx = 0; p.vy = 0; p.belly = false; p.bellyT = null; p.sliding = true; p.face = Math.atan2(0, B.side); log('burrowEnter');
        return;
      }
      if (p.air) return;
      p.slideJump = false;
      if (a > -J.wall) {   // 걸어서 들이밀면: 굴 밑 흙 비탈을 조금 오르다 미끄러져 내려옴
        const Hl = BUR.hill, pen = Math.min(a + J.wall, Hl.max); p.x = burX(-J.wall + pen);
        p.vx -= B.side * Hl.back * (0.4 + pen) * dt; if (B.side * p.vx > 0 && pen >= Hl.max) p.vx = 0;
        p.z = terrainBaseAt(p.x, p.y) + pen * Hl.rise;
      }
      return;
    }
    if (B.phase === 'trip') {   // 넘어짐(fallTime: 제자리에서 진행 방향으로 기울어 엎어짐) → 배로 미끄러짐(slideTime: 감속하며 stuckA 까지) → 끼임
      const AT = BUR.autoTrip, tf = B.t - AT.fallTime;
      if (tf < 0) { setPenA(B.a0, B.z0 || 0); p.vx = 0; p.vy = 0; p.sliding = false; return; }
      p.sliding = true; const D = Math.max(1e-3, E.stuckA - B.a0), n = clamp(B.v0 * AT.slideTime / D, 1.2, 4), k = clamp(tf / AT.slideTime, 0, 1), e = 1 - Math.pow(1 - k, n);   // 처음 속도 ≈ v0 (닿지 못하면 닿을 만큼), 감속
      setPenA(lerp(B.a0, E.stuckA, e), lerp(B.z0 || 0, 1, Math.min(1, e * 1.6))); p.z -= (E.endDrop || 0) * e * e; p.y = lerp(B.y0, B.hy + 0.04, e); p.vx = B.side * n * D / AT.slideTime * Math.pow(1 - k, n - 1); p.vy = 0;
      if (k >= 1) { B.phase = 'stuck'; B.t = 0; B.armed = false; B.shake = 1.3; B.u = penScale(camSpace(p.x, p.y, p.z)[1]); buzz(BUR.buzz.stuck); burDirt(6); log('burrowStuck'); }
      return;
    }
    if (B.phase === 'enter') {   // 머리 → 날개 → 배 순서로 뿌리 뒤로 들어가다 통통한 배에서 딱
      const k = clamp(B.t / E.time, 0, 1), e = E.ease === 'out' ? 1 - Math.pow(1 - k, E.easePow || 2) : k * k * (3 - 2 * k);   // ease 'out': 슈웅 미끄러져 오다 굴 크기 = 몸 크기인 자리에서 감속해 멈춤
      setPenA(lerp(B.a0, E.stuckA, e), lerp(B.z0 || 0, 1, E.zLinear ? e : Math.min(1, e * 1.6))); p.z -= (E.endDrop || 0) * e * e; if (E.arc) p.z += E.arc * Math.sin(Math.PI * Math.min(1, e / (E.arcEnd || 1)));   // arc: 굴보다 높이 떠올랐다가 위에서 아래로 들어감 p.y = lerp(B.y0, B.hy + 0.04, e); p.vx = B.side * (1 - k) * 1.2; p.vy = 0; p.sliding = true;
      if (k >= 1) { B.phase = 'stuck'; B.t = 0; B.armed = false; B.shake = 1.3; B.u = penScale(camSpace(p.x, p.y, p.z)[1]); buzz(BUR.buzz.stuck); burDirt(6); log('burrowStuck'); }
      return;
    }
    if (B.phase === 'stuck') {
      if (!B.armed && !actionHeld()) B.armed = true;   // 들어올 때 누르고 있던 입력은 안 셈: 손을 뗀 뒤부터
      { const FL = FA && FA.stuck && FA.stuck.flap; if (FL) { const mv = readMove(), on = Math.abs(mv[0]) > 0.2 || Math.abs(mv[1]) > 0.2 ? 1 : 0;   // 끼어 있을 때 앞·뒤(링·방향키) 입력 → 날개 파닥
          if (!on && B.flapOn) B.shake = 0; B.flapOn = !!on; if (!on) { B.flapK = 0; B.flapPh = 0; } else { B.flapK = 1; SND.rustle(0.7); B.flapPh = (B.flapPh || 0) + dt * FL.hz * Math.PI * 2; B.shake = Math.max(B.shake, FL.shake); } } }   // 누르면 바로 퍼덕·쑥, 떼면 그 즉시 원래 그림·자리 (몇 번이든)
      setPenA(E.stuckA + B.presses * BUR.tapPush + B.push * 0.05); p.z -= E.endDrop || 0; p.vx = 0; p.vy = 0; p.sliding = true;
      return;
    }
    if (B.phase === 'pop') {   // 뽁: 남은 엉덩이·발끝까지 쏙
      const k = clamp(B.t / BUR.popTime, 0, 1); setPenA(lerp(B.popA0, BUR.popA, k * k)); p.vx = B.side * 2;
      if (k >= 1) B.hidePen = true;
      if (B.t > BUR.popTime + BUR.zoomDelay && STY && STY.enabled && window.STORY_ART) { startUnder(); return; }   // 검은 확대 없이 바로 이야기로 (화면이 자연스럽게 겹쳐 바뀜)
      if (B.t > BUR.popTime + BUR.zoomDelay) { B.phase = 'zoom'; B.t = 0; const c = burPt(0.25, BUR.slotH * 0.45), c2 = burPt(0.25, 0); B.focus = [c[0], c[1]]; B.slotPx = Math.max(6, (c2[1] - c[1]) * 1.1); }
      return;
    }
    if (B.phase === 'zoom' && B.t > BUR.zoomTime) { B.phase = 'dark'; B.t = 0; return; }
    if (B.phase === 'dark' && B.t > BUR.darkTime) startUnder();
  }
  // 발바닥 버튼 강조 정도 (0~1): 입구 도착 때 한 번 · 끼어 있는 동안 번쩍번쩍 · 누를 때마다 반짝
  function burPawGlow() {
    const B = S.bur; if (!B) return 0;
    let g = 0; const ta = S.time - B.pawT;
    if (ta > 0 && ta < 1.8) g = Math.sin(Math.PI * ta / 1.8) * 0.7;
    if (B.phase === 'stuck') g = Math.max(g, (B.presses ? 0.45 : 0.6) + (B.presses ? 0.3 : 0.4) * Math.sin(S.time * Math.PI * 2 * 2.2));
    const tp = S.time - B.pressT; if (tp >= 0 && tp < 0.5) g = Math.max(g, 1 - tp / 0.5);
    return clamp(g, 0, 1);
  }
  function tripTilt() {   // 자동 넘어짐: 발(그림 기준점)을 축으로 진행 방향(화면)으로 tiltDeg 까지 기울며 엎어짐
    const B = S.bur, AT = BUR.autoTrip, HF = FA && FA.stuck && FA.stuck.fit;
    if (B && (B.phase === 'stuck' || B.phase === 'pop') && HF && HF.hole2 && forestArt()) return deg(HF.tilt || 0);
    if (B && B.phase === 'enter' && HF && HF.hole2 && forestArt()) { const e = enterEase(clamp(B.t / BUR.enter.time, 0, 1)), E = BUR.enter; return deg(HF.tilt || 0) * (E.arc ? smooth(E.tiltFrom ?? 0.35, 1, e) : e); }   // 떠오른 뒤 내려가는 동안 머리를 숙임   // 굴로 들어갈 때: 머리를 굴 쪽으로 숙임
    if (!B || B.phase !== 'trip' || !AT || B.t >= AT.fallTime) return 0;
    const k = clamp(B.t / AT.fallTime, 0, 1), dir = Math.sign(project(burX(1), B.hy, 0)[0] - project(burX(0), B.hy, 0)[0]) || -1;
    return dir * deg(AT.tiltDeg) * k * k;   // 처음엔 천천히, 점점 빨리 (걸려 넘어지듯)
  }
  function burShake(u) {   // 끼어 몸부림: 펭귄 그림 흔들림 (x, y, 각도)
    const B = S.bur; if (!B || B.under || B.shake <= 0) return null;
    const k = Math.min(1, B.shake);
    return [Math.sin(S.time * 57) * k * u * 0.035, -Math.abs(Math.sin(S.time * 31)) * k * u * 0.025, Math.sin(S.time * 43) * k * 0.07];
  }
  // 그림: 뒤(줄기 · 구멍 안 어둠) — 펭귄보다 먼저, 앞(뿌리 둔덕 · 뿌리 · 테두리 빛 · 흙 부스러기) — 끼어 있으면 펭귄 뒤에 그려 몸을 가림
  function burrowItems(items, pd) {
    const B = S.bur; if (!B || B.under) return;   // 그림 숲은 굴 안(지하)으로 들어간 뒤에만 숨김
    const c = camSpace(B.hx, B.hy, 0); if (c[1] < rig.near + 0.3) return;   // 카메라 뒤
    const art = forestArt();
    if (art) {   // 그림 판: 굴 상태(phase)·굴까지 거리와 무관하게 해안 도착부터 항상. 화면 밖일 때만 생략
      const [sa0, sa1] = forestSpan(), e0 = project(burX(sa0), B.hy, 0)[0], e1 = project(burX(sa1), B.hy, 0)[0];
      if (!(Math.max(e0, e1) < -40 || Math.min(e0, e1) > W + 40)) {
        let bd = Math.max(c[1], pd + 0.06); for (const r of S.rocks || []) bd = Math.max(bd, camSpace(r.x, r.y, 0)[1] + 0.05);   // 그림 판은 해안 바위 뒤에
        items.push({ d: bd, clearFog: true, draw: () => drawBurrowBack(c[1]) });   // 그림 판은 먼 안개 층 위에 (흐려지지 않게)
        items.push({ d: pd + 0.02, draw: () => drawForestDark(c[1]) });   // 숲 어둠: 그림·바위·땅까지 덮고 펭귄 바로 앞에서 (펭귄은 밝게)
      }
    }
    if (c[1] > IT.ground.view) return;   // 아래는 굴 자체 (앞 레이어 · 그림이 없을 때의 둔덕)
    const front = !!BUR_LOCK[B.phase];
    if (!art) { const e0 = project(burX(BUR.mound.len + 2), B.hy, 0)[0], e1 = project(burX(-2), B.hy, 0)[0]; if (Math.max(e0, e1) < -40 || Math.min(e0, e1) > W + 40) return;
      items.push({ d: Math.max(c[1], pd + 0.06), draw: () => drawBurrowBack(c[1]) }); }
    items.push({ d: front ? pd - 0.06 : Math.max(c[1], pd + 0.04), draw: () => drawBurrowFront(c[1]) });
  }
  // 그림 안쪽 끝 너머: 빈 땅이 드러나지 않게 숲 어둠 색으로 덮고 끝은 부드럽게 (FOREST_ART.edgeCover)
  function drawArtEdgeCover() {
    const EC = FA.edgeCover; if (!EC) return; const B = S.bur, ex = project(burX(faA(0)), B.hy, 0)[0], fw = EC.fade * W;
    if (ex + fw < 0) return; const col = EC.color.join(','), x1 = Math.min(W, ex + fw);
    ctx.globalAlpha = 1; if (ex > 0) { ctx.fillStyle = `rgb(${col})`; ctx.fillRect(0, 0, Math.min(W, ex) + 0.5, H); }
    const g = ctx.createLinearGradient(ex, 0, ex + fw, 0); g.addColorStop(0, `rgba(${col},1)`); g.addColorStop(1, `rgba(${col},0)`); ctx.fillStyle = g; ctx.fillRect(Math.max(0, ex), 0, x1 - Math.max(0, ex), H);
  }
  function burPoly(pts) { ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); }
  function drawBurrowBack(depth) {
    if (forestArt()) { blurBehindForest(depth); drawForestLayer('bg', depth); drawArtEdgeCover(); drawForestMist(depth); return; }   // 배경 원화가 있으면 그것으로 (언덕·굴 포함), 그 뒤 것은 흐리게
    const B = S.bur, M = BUR.mound, K = BUR.color, fog = fogAt(depth), ppu = pxPerUnit(depth), sh = BUR.slotH;
    // 큰 나무 줄기 (뿌리 둔덕 위로 화면 밖까지)
    const tb = burPt(BUR.trunk.a, M.h * 0.7), tt = burPt(BUR.trunk.a + 0.25, 14), tw = BUR.trunk.w * ppu;
    ctx.fillStyle = mixFog(K.trunk, fog);
    ctx.beginPath(); ctx.moveTo(tb[0] - tw * 0.75, tb[1]); ctx.bezierCurveTo(tb[0] - tw * 0.5, tb[1] - tw * 0.6, tt[0] - tw * 0.45, tb[1] - tw * 1.4, tt[0] - tw * 0.42, tt[1]);
    ctx.lineTo(tt[0] + tw * 0.42, tt[1]); ctx.bezierCurveTo(tt[0] + tw * 0.45, tb[1] - tw * 1.4, tb[0] + tw * 0.5, tb[1] - tw * 0.6, tb[0] + tw * 0.75, tb[1]); ctx.closePath(); ctx.fill();
    // 구멍 안 어둠 (입구 홈)
    const n = BUR.notch, hole = [burPt(-0.04, 0), burPt(-0.04, sh), burPt(n, sh * 0.93), burPt(n + 0.12, 0)];
    ctx.fillStyle = `rgb(${K.hole.join(',')})`; burPoly(hole); ctx.fill();
  }
  function drawBurrowFront(depth) {
    const B = S.bur, M = BUR.mound, K = BUR.color, fog = fogAt(depth), ppu = pxPerUnit(depth), sh = BUR.slotH, n = BUR.notch, L = M.len, mh = M.h, lip = M.lip;
    const jig = B.shake > 0 ? Math.sin(S.time * 60) * B.shake * 0.012 : 0;   // 몸부림에 뿌리도 살짝 흔들림
    if (forestArt()) { if (BUR_LOCK[B.phase] && !stuckReady() && forestArt().front) drawFrontDark(depth, jig * ppu * 0.5); /* 끼인 그림이 있으면 앞 레이어는 안 씀 (진입 순간 검은 덩어리처럼 튀어나와서) */ }   // 굴 앞 레이어: 끼어 있을 때 몸 위로 (홈 안쪽만 보임)
    else {
    // 뿌리 둔덕: 구멍 홈은 비우고 (그 안의 펭귄은 보임), 더 안쪽은 흙이 덮음
    const out = [[-0.05, sh + jig], [n, sh * 0.93], [n + 0.12, 0], [L, 0], [L - 0.7, mh * 0.42], [L - 1.4, mh * 0.82], [BUR.trunk.a, mh], [0.75, mh * 0.92], [0.18, sh + lip + 0.08], [-0.18, sh + lip * 0.7 + jig], [-0.24, sh + 0.08 + jig]];
    const pts = out.map(([a, h]) => burPt(a, h));
    ctx.fillStyle = mixFog(K.soil, fog); burPoly(pts); ctx.fill();
    // 아래쪽 그늘 · 위쪽 옅은 빛 (둔덕 덩어리감)
    const top = burPt(0.8, mh), bot = burPt(0.8, 0), gr = ctx.createLinearGradient(0, top[1], 0, bot[1]);
    gr.addColorStop(0, `rgba(${K.rootLit.join(',')},${(0.16 * (1 - fog)).toFixed(3)})`); gr.addColorStop(0.6, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,0.35)');
    ctx.fillStyle = gr; burPoly(pts); ctx.fill();
    // 뿌리: 줄기 밑동에서 둔덕을 타고 땅으로 (하나는 구멍 위를 아치로 덮음)
    const roots = [[[BUR.trunk.a - 0.3, mh * 0.95], [0.7, sh + lip + 0.35], [0.0, sh + lip * 1.1], [-0.2, sh + 0.12], 0.13],   // 구멍 위를 덮는 아치 (엉덩이·발은 가리지 않게 입구 위에서 끝남)
      [[BUR.trunk.a + 0.1, mh * 0.9], [2.4, mh * 0.75], [2.9, mh * 0.3], [L + 0.35, 0.0], 0.15],
      [[BUR.trunk.a - 0.1, mh], [1.0, mh * 1.05], [0.45, sh + lip + 0.2], [0.02, sh + lip * 0.75], 0.1],
      [[BUR.trunk.a + 0.35, mh * 0.85], [2.0, mh * 0.5], [1.6, 0.25], [1.3, 0.0], 0.09],
      [[BUR.trunk.a - 0.2, mh * 0.6], [0.9, mh * 0.55], [0.4, 0.35], [0.5, 0.0], 0.07]];
    ctx.lineCap = 'round';
    for (const [p0, p1, p2, p3, wdt] of roots) {
      const q = [p0, p1, p2, p3].map(([a, h]) => burPt(a, h + (a < 0.3 ? jig : 0)));
      for (const [col, wm, oy] of [[K.root, 1, 0], [K.rootLit, 0.35, -wdt * ppu * 0.3]]) {
        ctx.strokeStyle = mixFog(col, fog); ctx.lineWidth = Math.max(1, wdt * ppu * wm); ctx.globalAlpha = wm < 1 ? 0.35 * (1 - fog) : 1;
        ctx.beginPath(); ctx.moveTo(q[0][0], q[0][1] + oy); ctx.bezierCurveTo(q[1][0], q[1][1] + oy, q[2][0], q[2][1] + oy, q[3][0], q[3][1] + oy); ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    }
    // 테두리 빛: 노란 반딧불이가 가까이 오르내리면 구멍 위 뿌리 밑면과 바닥 가장자리가 은은하게
    if (B.rim > 0.01 && B.ff) {   // 반딧불이 하나에서 번지는 은은한 빛: 굴 입구 둘레 그림 위에 부드럽게 (점 여러 개 없이)
      const f = B.ff, q = project(f.x, f.y, f.z), r = BUR.rimGlow.range * ppu, R = BUR.rimGlow.alpha * B.rim * (1 - fog), cl = lfSprites().P.mid[0];
      const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(','), gr = ctx.createRadialGradient(q[0], q[1], 0, q[0], q[1], r);
      gr.addColorStop(0, `rgba(${hex(cl)},${(R * 0.5).toFixed(3)})`); gr.addColorStop(0.35, `rgba(${hex(cl)},${(R * 0.18).toFixed(3)})`); gr.addColorStop(1, `rgba(${hex(cl)},0)`);
      ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.fillStyle = gr; ctx.fillRect(q[0] - r, q[1] - r, r * 2, r * 2); ctx.restore();
    }
    // 흙 부스러기
    if (B.dirt.length) { ctx.fillStyle = mixFog(K.rootLit, fog);
      for (const q of B.dirt) { const s = burPt(q.a, q.h); ctx.globalAlpha = 0.85 * (1 - q.t / q.life); ctx.beginPath(); ctx.arc(s[0], s[1], Math.max(0.8, q.s * ppu), 0, Math.PI * 2); ctx.fill(); }
      ctx.globalAlpha = 1; }
  }
  // 카메라가 구멍으로 수욱: 장면을 구멍 쪽으로 키우며, 구멍(어둠)이 둘레 흙·뿌리와 함께 화면 가장자리까지 커짐 → 잠시 어둠
  const zoomCv = document.createElement('canvas'), zoomG = zoomCv.getContext('2d');
  function burrowZoom() {
    const B = S.bur; if (!B || (B.phase !== 'zoom' && B.phase !== 'dark')) return;
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (B.phase === 'dark') { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.restore(); return; }
    const k = clamp(B.t / BUR.zoomTime, 0, 1), e = k * k * (3 - 2 * k), ez = Math.pow(k, 1.6), f = B.focus;
    fitCv(zoomCv, canvas.width, canvas.height); zoomG.setTransform(1, 0, 0, 1, 0, 0); zoomG.clearRect(0, 0, zoomCv.width, zoomCv.height); zoomG.drawImage(canvas, 0, 0);
    const Z = 1 + (BUR.zoomMax - 1) * ez, cx = lerp(f[0], W / 2, e), cy = lerp(f[1], H / 2, e);
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(DPR * Z, 0, 0, DPR * Z, DPR * (cx - f[0] * Z), DPR * (cy - f[1] * Z)); ctx.imageSmoothingEnabled = true; ctx.drawImage(zoomCv, 0, 0, W, H);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    // 커지는 구멍: 납작한 어둠 + 둘레 흙 띠 + 뿌리 가닥
    const grow = Math.exp(k * 4.2) - 1, ry = B.slotPx * 0.5 * Z * (1 + grow * 0.9), rx = ry * lerp(1.7, 1.15, e), K = BUR.color;
    const ring = ctx.createRadialGradient(cx, cy, 0, cx, cy, 1); ring.addColorStop(0, 'rgba(0,0,0,1)'); ring.addColorStop(0.72, 'rgba(0,0,0,1)'); ring.addColorStop(0.86, `rgba(${K.soil.join(',')},0.95)`); ring.addColorStop(1, `rgba(${K.soil.join(',')},0)`);
    ctx.save(); ctx.translate(cx, cy); ctx.scale(rx * 1.35, ry * 1.35); ctx.fillStyle = ring; ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    ctx.strokeStyle = `rgb(${K.root.join(',')})`; ctx.lineCap = 'round';
    for (let i = 0; i < 11; i++) {
      const th = i / 11 * Math.PI * 2 + 0.3, r1 = 0.95 + 0.15 * Math.sin(i * 2.7), x0 = cx + Math.cos(th) * rx * r1, y0 = cy + Math.sin(th) * ry * r1;
      ctx.lineWidth = Math.max(1, ry * 0.09 * (0.6 + 0.4 * Math.sin(i * 1.9))); ctx.globalAlpha = 0.9;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.quadraticCurveTo(x0 - Math.cos(th + 0.6) * ry * 0.3, y0 - Math.sin(th + 0.6) * ry * 0.3, x0 - Math.cos(th) * ry * 0.35, y0 - Math.sin(th) * ry * 0.35); ctx.stroke();
    }
    ctx.globalAlpha = smooth(0.45, 1, k); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
    ctx.restore(); ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }
  // ── 지하: 가파른 흙굴을 배로 주우욱 → 완만하게 휘어 얕은 물에 찰박 → 고요 → 분홍 꽃잎 → 조작 돌려줌 ──────
  // s = 굴 입구에서 안쪽(화면 왼쪽)으로 거리, y = 높이 (위 +). 같은 옆보기 · 같은 캐릭터 크기 (끼었을 때의 화면 크기)
  const STY = C.STORY, stImgs = {};
  function storyArt(key) {   // 배경 타일을 ImageBitmap 으로 (처음 부르면 불러오기 시작, 다 되면 반환)
    const A = window.STORY_ART && window.STORY_ART[key]; if (!A) return null;
    let st = stImgs[key];
    if (!st) { st = stImgs[key] = { ready: false };
      Promise.all(A.tiles.map((t, i) => loadArtPart('story-' + key + i, t.img, 1))).then((bms) => {
        st.tiles = A.tiles.map((t, i) => (t.k != null ? { x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1, ox: t.ox, oy: t.oy, k: t.k, img: bms[i] } : { x0: t.x0 / A.k, y0: t.y0 / A.k, x1: t.x1 / A.k, y1: t.y1 / A.k, ox: t.px / A.k, oy: t.py / A.k, k: A.k, img: bms[i] }));   /* ox, oy = 그 타일 그림의 왼쪽 위 (그림 좌표) · k = 저장 배율 (타일마다 다를 수 있음) */ st.k = A.k; st.w = A.w; st.y0 = A.y0 || 0; st.h = A.h + st.y0; st.fullH = A.h; st.x0 = A.x0 || 0; st.ready = true;   /* h = 그림 아래 끝 좌표 (위로 넓힌 그림은 y0 < 0, 전체 높이는 fullH) */
      }, (e) => { st.err = e.message; artNote(e.message); }); }
    return st.ready ? st : null;
  }
  function storyFree(key) { const st = stImgs[key]; if (st && st.tiles) for (const t of st.tiles) { try { if (t.img && t.img.close) t.img.close(); } catch (_) {} } delete stImgs[key]; }
  const pxw = (T, w) => w * T.cfg.penPx / penH();   // 월드(바다 물리 값) → 그림 px
  const stSnapCv = document.createElement('canvas'), stSnapG = stSnapCv.getContext('2d');
  function stSnap() { fitCv(stSnapCv, canvas.width, canvas.height); stSnapG.setTransform(1, 0, 0, 1, 0, 0); stSnapG.globalAlpha = 1; stSnapG.clearRect(0, 0, stSnapCv.width, stSnapCv.height); stSnapG.drawImage(canvas, 0, 0); }   // 지금 화면을 떠 둠 → 다음 장면 위에서 서서히 사라지며 겹쳐 바뀜
  let peachImg = null; const peachSpr = () => { const A = window.STORY_ART && window.STORY_ART.peach; if (!A) return null; if (!peachImg) { peachImg = new Image(); peachImg.src = A.img; } return peachImg.complete && peachImg.naturalWidth ? peachImg : null; };
  function startStory() {
    stSnap();
    const B = S.bur, p = S.p; B.under = true; B.phase = 'story'; B.t = 0; B.hidePen = false; B.pose = 6; if (!B.u) B.u = penScale(4);
    if (faState && faState.tiles) { for (const t of faState.tiles) { try { if (t.img && t.img.close) t.img.close(); } catch (_) {} } faState = null; }   // 섬 숲 그림은 놓아줌 (메모리). '처음으로' 하면 다시 불러옴
    Object.assign(p, { mode: 'island', air: false, sliding: false, belly: false, depth: null, wclass: null, waterDepth: 0, sink: 0, vx: 0, vy: 0, vz: 0, sit: false, tobKick: 0 });
    try { hideHint(); } catch (_) {}   // 시작 안내 문구는 닫음
    S.story = { scene: 'fall', t: 0, fade: 0, snapA: 1, fadeTo: 0, next: null, u: B.u, sc: 1, cx: 0, cy: 0, x: 0, y: 0, vx: 0, vy: 0, dir: -1, rot: 0, grow: 1, drops: [], rips: [], bubbles: [], sparks: [], phase: 'fall', cfg: null, art: null };
    storyArt('cave'); if (STY.fall.art) storyArt(STY.fall.art); SND.play('pit_fall', C.SOUND ? C.SOUND.vol.pitFall : 0.8); log('storyStart');   /* 땅굴 떨어짐 소리 */
  }
  function storyGo(fn) { const T = S.story; stSnap(); T.snapA = 1; fn(); T.fade = 0; }   // 지금 화면을 떠 두고 다음 장면으로 → 떠 둔 화면이 서서히 사라짐 (검은 화면 없이)
  function storyScene(T, key) { T.scene = key; T.cfg = STY[key]; T.art = storyArt(key); T.t = 0; T.drops.length = 0; T.rips.length = 0; T.sd = []; T.ss = []; T.dv = null; T.bubbles.length = 0; if (STY.penScreen && T.cfg.viewH) T.cfg.penPx = STY.penScreen * T.cfg.viewH;   /* 펭귄 화면 크기는 모든 장면에서 같게 (그림 속 펭귄 키 = 화면 비율 × 보이는 그림 높이) */
    T.sc = T.cfg.viewH ? Math.max(H / T.cfg.viewH, T.cfg.maxViewW ? W / T.cfg.maxViewW : 0, Math.min(0.24 * H, STY.minPenPx || 0) / T.cfg.penPx) : T.u / T.cfg.penPx;   /* 작은·가로로 긴 화면: 펭귄 최소 크기 · 보이는 그림 폭 상한만큼 다가감 */ T.su = T.cfg.penPx * T.sc; }   // viewH: 화면 높이에 보이는 그림 높이(px) → 배경이 넓게, 펭귄은 그림 속 비율 그대로
  function stCam(T, tx, ty, snap, dt) {   // 그림 밖이 보이지 않게 맞춘 카메라 (anchor 위치에 tx,ty)
    const A = T.art, sc = T.sc, ax = W * STY.camera.anchor[0], ay = H * STY.camera.anchor[1], vw = W / sc, vh = H / sc;
    const X0 = A.x0 || 0, X1 = X0 + A.w;   // (넓힌 그림: 왼쪽 끝이 음수)
    const WT0 = T.cfg.white, minTop = T.phase === 'finale' && WT0 && WT0.topX != null && vw <= X1 - WT0.topX + 0.5 ? (A.y0 || 0) : 0;   /* 위로 넓힌 하늘은 마지막 장면에서만 (화면이 그 폭 안에 들어갈 때) */
    let l = tx - ax / sc, tp = ty - ay / sc; l = vw >= A.w ? X0 + (A.w - vw) / 2 : clamp(l, X0, X1 - vw); tp = vh >= A.h - minTop ? minTop + (A.h - minTop - vh) / 2 : clamp(tp, minTop, A.h - vh);
    if (T.cfg.white) l = Math.max(l, Math.min(stWhiteL(T, tp), X1 - vw));   // 왼쪽 화이트(그림 없는 곳)가 화면에 안 들어오게: 이 높이에서 볼 수 있는 가장 왼쪽
    const cx = l + ax / sc, cy = tp + ay / sc; if (snap) { T.cx = cx; T.cy = cy; } else { const k = ease(STY.camera.follow, dt); T.cx += (cx - T.cx) * k; T.cy += (cy - T.cy) * k; }
    if (vw < A.w) T.cx = clamp(T.cx, X0 + ax / sc, X1 - vw + ax / sc); if (vh < A.h - minTop) T.cy = clamp(T.cy, minTop + ay / sc, A.h - vh + ay / sc);
    if (T.cfg.white) T.cx = Math.max(T.cx, Math.min(stWhiteL(T, T.cy - ay / sc), X1 - vw) + ax / sc);   // 확대가 바뀌는 동안에도 그림 밖이 보이지 않게
  }
  function stWhiteL(T, top) {   // 화면 위쪽이 top 일 때 화이트가 안 보이는 가장 왼쪽 x (경계선을 오른쪽부터 누적 최대로 만들어 단조롭게)
    const WT = T.cfg.white; if (!WT.mono) { const P2 = WT.pts, m = []; let mx = -Infinity; for (let i = P2.length - 1; i >= 0; i--) { mx = Math.max(mx, P2[i][1] + (WT.margin || 0)); m[i] = [P2[i][0], mx]; } WT.mono = m; }
    if (top < -1 && WT.topX != null) return WT.topX;   /* 위로 넓힌 하늘: 왼쪽 위는 화이트라 이 x 부터만 */
    const M = WT.mono; if (top >= M[0][1]) return -Infinity; for (let i = 1; i < M.length; i++) if (M[i][1] <= top) { const a = M[i - 1], b = M[i]; return lerp(a[0], b[0], clamp((a[1] - top) / Math.max(1e-6, a[1] - b[1]), 0, 1)); }
    return M[M.length - 1][0] + 1;
  }
  function stLumAt(T, x, y) {   // 그림 판 (x, y) 둘레 밝기 0~1 (그림마다 한 번 64px 폭으로 줄여 읽어 둠)
    const A = T.art; if (!A) return null;
    if (!A.lum) { A.lum = 'x'; try { const FH = A.fullH || A.h, w = 64, h = Math.max(1, Math.round(64 * FH / A.w)), c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); stArtBlit(g, T, A.x0 || 0, A.y0 || 0, (A.x0 || 0) + A.w, A.h, 0, 0, w / A.w);
      const d = g.getImageData(0, 0, w, h).data, L = new Float32Array(w * h); for (let i = 0; i < w * h; i++) L[i] = (0.2126 * d[i * 4] + 0.7152 * d[i * 4 + 1] + 0.0722 * d[i * 4 + 2]) / 255; A.lum = { w, h, L }; } catch (_) { A.lum = null; } }
    const M = A.lum; if (!M || M === 'x') return null; const i = clamp(Math.floor((x - (A.x0 || 0)) / A.w * M.w), 0, M.w - 1), j = clamp(Math.floor((y - (A.y0 || 0)) / (A.fullH || A.h) * M.h), 0, M.h - 1); return M.L[j * M.w + i];
  }
  const stX = (T, x) => W * STY.camera.anchor[0] + (x - T.cx) * T.sc, stY = (T, y) => H * STY.camera.anchor[1] + (y - T.cy) * T.sc;
  // ── 물보라·입수: 바다 코드(splashDrops · setMode 입수 · waterMist)를 그대로 옮김. 바다의 수평면(x, 앞뒤 d)과 높이 z(월드)를 옆모습 그림 위로 (앞뒤는 seaFlat 만큼 납작) ──
  const stK = (T) => T.cfg.penPx / penH();   // 월드 1 = 그림 px
  function stSeaDrops(T, x, vz) {   // = splashDrops
    const SD = C.SPLASH_DROPS; if (!SD) return; T.sd = T.sd || []; T.ss = T.ss || [];
    const K = stK(T), y0 = T.cfg.water, k = clamp(vz / 5, 0.3, 1.4), R = Math.random, add = (q) => { if (T.sd.length >= SD.max) T.sd.shift(); q.y0 = y0; T.sd.push(q); };
    const n = Math.round(lerp(SD.count[0], SD.count[1], R()) + vz * SD.perSpeed);
    for (let i = 0; i < n; i++) { const a = R() * Math.PI * 2, sp = lerp(SD.speed[0], SD.speed[1], R()) * k, r0 = 0.2 + R() * 0.2;
      add({ x: x + Math.cos(a) * r0 * K, d: Math.sin(a) * r0 * 0.8, z: 0.05, vx: Math.cos(a) * sp, vd: Math.sin(a) * sp, vz: lerp(SD.up[0], SD.up[1], R()) * k * (1 - 0.5 * R()), size: lerp(SD.size[0], SD.size[1], Math.pow(R(), 2)), t: 0 }); }
    if (SD.crown) { const CR = SD.crown, nc = Math.round(lerp(CR.count[0], CR.count[1], R()) * Math.min(1.3, 0.6 + k * 0.5));
      for (let i = 0; i < nc; i++) { const a = (i + R() * 0.6) / nc * Math.PI * 2, r0 = lerp(CR.radius[0], CR.radius[1], R()), o = lerp(CR.out[0], CR.out[1], R()) * k;
        add({ x: x + Math.cos(a) * r0 * K, d: Math.sin(a) * r0 * 0.8, z: 0.04, vx: Math.cos(a) * o, vd: Math.sin(a) * o * 0.8, vz: lerp(CR.up[0], CR.up[1], R()) * k, size: lerp(CR.size[0], CR.size[1], Math.pow(R(), 1.5)), t: 0, big: true }); }
      const SP2 = SD.spray, ns = Math.round(lerp(SP2.count[0], SP2.count[1], R()) * k);
      for (let i = 0; i < ns; i++) { const a = R() * Math.PI * 2, o = lerp(SP2.out[0], SP2.out[1], R()) * k;
        add({ x: x + Math.cos(a) * 0.15 * K, d: Math.sin(a) * 0.12, z: 0.08, vx: Math.cos(a) * o, vd: Math.sin(a) * o * 0.8, vz: lerp(SP2.up[0], SP2.up[1], R()) * k, size: lerp(SP2.size[0], SP2.size[1], R()), t: 0 }); }
      T.ss.push({ x, y0, t: 0, k, ph: R() * 6.28 }); }
  }
  function stSeaMist(T, x, M) {   // = waterMist (물에서 점프 못 할 때 날개 파닥)
    const SD = C.SPLASH_DROPS; if (!SD || !M) return; T.sd = T.sd || []; const K = stK(T), n = Math.round(lerp(M.count[0], M.count[1], Math.random()));
    for (let i = 0; i < n; i++) { if (T.sd.length >= SD.max) T.sd.shift(); const a = Math.random() * Math.PI * 2, r0 = lerp(M.radius[0], M.radius[1], Math.random()), sp = lerp(M.speed[0], M.speed[1], Math.random());
      T.sd.push({ x: x + Math.cos(a) * r0 * K, d: Math.sin(a) * r0 * 0.8, z: 0.02, vx: Math.cos(a) * sp, vd: Math.sin(a) * sp * 0.8, vz: lerp(M.up[0], M.up[1], Math.random()), size: lerp(M.size[0], M.size[1], Math.pow(Math.random(), 1.5)), t: 0, y0: T.cfg.water }); }
    if (M.ripple) T.rips.push({ x, t: 0, life: 1.0, r: M.ripple / penH() * 0.5 }); buzz(6);
  }
  function stSeaEntry(T, x, vz, stay, big) {   // = setMode 입수: 원형 물결 + (수면에 남으면) 떨어진 속도만큼 쑥 잠겼다 부력으로 동동 + 물방울
    const W2 = WC(), WE = P.waterEntry; vz = Math.max(0.5, vz || 0);
    T.rips.push({ x, t: 0, life: W2.splash.ringLife, r: Math.min(STY.water.ringMax ?? 3, W2.splash.ringRadius / penH() * 0.5) });
    if (stay) { const depth = Math.min(WE.maxSinkBody * penH(), WE.minSink + WE.sinkPerSpeed * vz); T.dv = { h: 0, v: -impulseW(depth, 2 * Math.PI / WE.period, WE.dampingRatio) }; }
    stSeaDrops(T, x, vz); buzz(12); SND.splash(big ? 'big' : vz > 2.2 ? 'normal' : 'small', clamp(0.55 + vz * 0.1, 0.55, 1));   /* 풍덩 (작은 입수는 작은풍덩) */
  }
  function stWade(T, x) { SND.splash('small', 0.5); T.rips.push({ x, t: 0, life: 1.2, r: 1.2 / penH() * 0.5 }); }   // 걸어 들어감: 물보라 없이 파문만 (바다 wadeIn)
  function stSplash(T, x, y, n, sp) { stSeaEntry(T, x, (sp || 1) * 2.4, true); }
  function stPlunge(T, x, y, sp, big) { stSeaEntry(T, x, 2 + (sp || 1) * 2.2, false, big); }   /* big: 구덩이에서 동굴 물로 떨어질 때 가장 큰 풍덩 */
  function stFace(T, d) { if (Math.abs(d) > 0.05) { T.dir = d < 0 ? -1 : 1; } S.p.face = (T.dir < 0 ? Math.PI : 0) - cam.yaw; }
  function stSwim(T, dt, x0, x1, waterY, dash) {   // 수면 헤엄 (바다와 같은 물 물리: 미는 힘·감쇠·최고 속도). dash: 꾹 누르면 바다처럼 쭉 뻗은 슬라이딩 헤엄
    const P0 = P.penguin, [mx] = readMove2D(), hold = dash && slideHeld(), SW = T.peachForm && STY.peachArt.swim, F = pxw(T, hold ? P.slideForce : P0.moveForce.water) * (SW ? SW.force : 1), MX = pxw(T, hold ? P.slideMaxSpeed * 0.6 : P0.maxSpeed.water) * (SW ? SW.speed : 1);   /* 변신 뒤: 누르면 더 빠르게 */
    if (hold && !T.dashOn) { T.vx += T.dir * pxw(T, P.slideInitialSpeed * 0.45); T.dashOn = true; T.dashAt = S.time; } if (!hold) T.dashOn = false;
    T.vx += mx * F * dt; T.vx *= Math.exp(-(SW && Math.abs(mx) < 0.05 && !hold ? SW.stop : P.friction.water) * dt); T.vx = clamp(T.vx, -MX, MX);   /* 변신 뒤: 안 누르면 물에 가만히 (금방 멈춤) */ T.x = clamp(T.x + T.vx * dt, x0, x1); if (T.x === x0 || T.x === x1) T.vx = 0;
    T.y = waterY + T.cfg.penPx * (T.peachForm && STY.peachArt.swimSink != null ? STY.peachArt.swimSink : STY.water.sink ?? 0.16) + Math.sin(S.time * 2.1) * T.cfg.bob - (T.dv ? T.dv.h * stK(T) : 0); T.rot = Math.sin(S.time * 1.7) * 0.04;   // 바다만큼 잠김 · 입수: 쑥 잠겼다 동동
    if (Math.abs(mx) > 0.05) { S.p.inputAt = S.time; stFace(T, mx); }
    const sp = Math.abs(T.vx) / MX; S.bur.pose = hold ? 7 : 6; S.p.vx = 0; S.p.air = false;   // 슬라이딩 헤엄 자세 (땅 자세로 바뀌지 않게)
    if (STY.water.spray > 0 && sp > 0.15 && Math.random() < dt * STY.water.spray * sp) T.drops.push({ x: T.x - T.dir * T.cfg.penPx * 0.5, y: waterY, vx: -T.dir * lerp(0.2, 1, Math.random()) * T.cfg.penPx, vy: -lerp(0.8, 2.2, Math.random()) * T.cfg.penPx, r: lerp(0.02, 0.045, Math.random()) * T.cfg.penPx, t: 0 });   // 헤엄 물방울
    T.ripT = (T.ripT || 0) + dt * (0.4 + sp); if (T.ripT > STY.water.ripple * 3) { T.ripT = 0; T.rips.push({ x: T.x, t: 0, life: 1.3, r: 0.55 + sp * 0.5 }); }
  }
  function stPeachDrop(T) { const I = T.cfg; if (!T.peachDone && !T.peach) { const K = I.peach, q = stPathAt(I.path, Math.min(I.path.len, I.penPx * K.ahead)); T.peach = { x: K.from[0], y: K.from[1], fx: K.from[0], fy: K.from[1], gx: q.x, gy: q.y - I.penPx * 0.14, s: 1, rot: 0, st: 'fall', t: 0 }; log('peachFall'); } }   // 육지에 오르자마자 복숭아가 똑
  function stLandAhead(T, Cv) {   // 바다 bellyLaunch.reach 안(바라보는 쪽)에 올라설 돌·비탈이 있는지
    const reach = pxw(T, P.water.bellyLaunch.reach) + Cv.penPx * 0.5, a = Math.min(T.x, T.x + T.dir * reach), b = Math.max(T.x, T.x + T.dir * reach);
    if ((Cv.rocks || []).some((r) => r[1] > a && r[0] < b)) return true;
    return Object.values(Cv.ledges || {}).some((L) => !L.noLand && L.pts[L.pts.length - 1][0] > a && L.pts[0][0] < b);
  }
  function stJump(T, mul) { const vj = pxw(T, P.jumpVelocity) * (mul || 1); T.vy = -vj; T.phase = 'air'; S.p.air = true; S.p.jumpV0 = 1; S.bur.pose = null; buzz(8); }
  function stFx(T, dt, waterY) {   // 물방울 · 파문 · 거품
    const g = T.cfg.penPx * 9;
    for (const d of T.drops) { d.t += dt; d.vy += (d.g || g) * dt; d.x += d.vx * dt; d.y += d.vy * dt; }
    T.drops = T.drops.filter((d) => d.t < 2 && (waterY == null || d.y < waterY + 2 || d.vy < 0));
    for (const r of T.rips) r.t += dt; T.rips = T.rips.filter((r) => r.t < r.life);
    for (const b of T.bubbles) { b.t += dt; b.y -= b.v * dt; b.x += Math.sin(b.t * 5 + b.ph) * 8 * dt; }
    T.bubbles = T.bubbles.filter((b) => b.t < b.life && (waterY == null || b.y > waterY));
    if (T.pfx) { for (const q of T.pfx) { q.t += dt; if (q.dot) { const dr = Math.exp(-3.5 * dt); q.vx *= dr; q.vy *= dr; q.x += q.vx * dt; q.y += q.vy * dt; } } T.pfx = T.pfx.filter((q) => q.t < q.life); }   // 물끝에서 튕길 때 물결·물가루
    if (T.burst) { T.burst.t += dt; if (T.burst.t > ((STY.island.peach.burst || {}).life || 1.4)) T.burst = null; }
    if (T.sd) { const SD = C.SPLASH_DROPS, K = stK(T); for (const q of T.sd) { q.t += dt; q.vz -= SD.gravity * dt; q.x += q.vx * dt * K; q.d += q.vd * dt; q.z += q.vz * dt; if (q.z <= 0 && q.vz < 0) q.dead = true; } T.sd = T.sd.filter((q) => !q.dead && q.t < 2); }   // 바다 stepDrops 그대로
    if (T.ss) { for (const q of T.ss) q.t += dt; T.ss = T.ss.filter((q) => q.t < C.SPLASH_DROPS.sheet.life); }
    if (T.dv) { const WE = P.waterEntry, h0 = T.dv.h; springW(T.dv, 0, dt, 2 * Math.PI / WE.period, WE.dampingRatio); if (h0 < 0 && T.dv.h >= 0 && T.dv.v > 0.15) T.rips.push({ x: T.x, t: 0, life: 1.1, r: 0.9 / penH() * 0.5 }); if (Math.abs(T.dv.h) < 1e-4 && Math.abs(T.dv.v) < 1e-3) T.dv = null; }   // 부력 스프링: 잠겼다 동동 (위로 지날 때 작은 파문)
    for (const q of T.sparks) { q.t += dt; q.x += q.vx * dt; q.y += q.vy * dt; q.vy += 20 * dt; } T.sparks = T.sparks.filter((q) => q.t < q.life);
  }
  function stPathLen(path) { if (path.len) return path.len; let L = 0; path.cum = [0]; for (let i = 1; i < path.length; i++) { L += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]); path.cum.push(L); } path.len = L; return L; }
  function stPathSAtX(path, x) {   // 물가 쪽 첫 구간(x 가 줄어드는 동안)에서 x 자리의 길 위 거리 s
    stPathLen(path); for (let i = 1; i < path.length; i++) { const a = path[i - 1], b = path[i]; if (b[0] > a[0] + 1) return path.cum[i - 1]; if (x >= b[0]) return path.cum[i - 1] + (path.cum[i] - path.cum[i - 1]) * clamp((a[0] - x) / Math.max(1e-6, a[0] - b[0]), 0, 1); }
    return path.len;
  }
  function stWalkInput(T, I, mx, my) {   // 길을 따라 미는 양: 계단처럼 꺾인 조각(세로에 가까운 곳)에서도 막히지 않게, 앞뒤로 조금 떨어진 두 점의 방향으로 봄
    const L = I.penPx * (STY.walkLook ?? 1.2), a = stPathAt(I.path, Math.max(0, T.s - L)), b = stPathAt(I.path, Math.min(I.path.len, T.s + L)), dx = b.x - a.x, dy = b.y - a.y, dl = Math.hypot(dx, dy) || 1, mag = Math.hypot(mx, my);
    let m = (mx * dx + my * dy) / dl;
    if (mag < 0.1) { T.walkKey = null; return m; }
    const key = Math.abs(mx) >= Math.abs(my) ? (mx > 0 ? 'R' : 'L') : (my < 0 ? 'U' : 'D');
    if (key === 'U') m = mag; else if (key === 'D') m = -mag;   /* 위 = 길을 따라 앞으로(도착 쪽), 아래 = 뒤로 */
    else if (T.walkKey === key && T.walkSg) m = T.walkSg * Math.max(Math.abs(m), 0.8 * mag);   /* 같은 쪽을 계속 누르면 꺾이는 길(지그재그)에서도 그대로 이어서 감 */
    else if (Math.abs(m) < 0.7 * mag) m = (Math.sign(m) || Math.sign(mx * dx) || 1) * 0.7 * mag;   /* 누르는 쪽으로는 늘 걸어감 (오르막도 점프 없이) */
    T.walkKey = key; T.walkSg = Math.sign(m) || T.walkSg;
    return m;
  }
  function stPathSNear(path, pt) {   // 점 pt 에 가장 가까운 길 위 거리 s
    stPathLen(path); let best = 0, bd = Infinity; for (let i = 1; i < path.length; i++) { const a = path[i - 1], b = path[i], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1, u = clamp(((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / L2, 0, 1), d = Math.hypot(a[0] + dx * u - pt[0], a[1] + dy * u - pt[1]); if (d < bd) { bd = d; best = path.cum[i - 1] + (path.cum[i] - path.cum[i - 1]) * u; } }
    return best;
  }
  function stPathAt(path, s) {   // 길 위 s 의 위치와 진행 방향(단위)
    stPathLen(path); s = clamp(s, 0, path.len); let i = 1; while (i < path.length - 1 && path.cum[i] < s) i++;
    const a = path[i - 1], b = path[i], L = path.cum[i] - path.cum[i - 1] || 1, k = (s - path.cum[i - 1]) / L, tx = (b[0] - a[0]) / L, ty = (b[1] - a[1]) / L;
    return { x: lerp(a[0], b[0], k), y: lerp(a[1], b[1], k), tx, ty };
  }
  function stepStory(dt) {
    if (S.story && S.story.cfg) { stFireflies(S.story, dt); stDrips(S.story, dt); stFalls(S.story, dt);
      { const T1 = S.story, onFoot = (T1.phase === 'walk' && !T1.tob && T1.hopH == null) || T1.phase === 'ledge' || T1.phase === 'rock', v = T1.phase === 'walk' ? Math.abs(T1.v || 0) : Math.abs(T1.vx || 0);   /* 이야기 장면 발소리: 걸은 거리마다 한 걸음 (섬 = 숲 발소리, 동굴 눈 비탈·돌 = 빙하 발소리) */
        if (T1.scene === 'cave' && !T1.wetOnce) { if (T1.phase === 'swim' || T1.phase === 'under') T1.wetOnce = true; T1.stepAcc = 0; }   /* 땅굴에서 동굴로 떨어져 물에 빠지기 전까지는 발소리 없이 첨벙만 */
        else if (onFoot && v > T1.cfg.penPx * 0.3) { T1.stepAcc = (T1.stepAcc || 0) + v * dt; if (T1.stepAcc > T1.cfg.penPx * (STY.stepEvery ?? 0.42)) { T1.stepAcc = 0; SND.step(T1.scene === 'cave' ? 'ice' : 'forest'); } } else T1.stepAcc = (T1.stepAcc || 0) * 0.5; } }
    { const T0 = S.story; stHint(!!(T0 && T0.scene === 'cave' && STY.cave.hint && T0.t > STY.cave.hint.after && !T0.dived && T0.phase !== 'hole')); }
    const T = S.story, B = S.bur, p = S.p; T.t += dt; B.t += dt;
    { const wet = T.cfg && (T.phase === 'swim' || T.phase === 'under' || T.phase === 'rise' || T.phase === 'hole'), spd = Math.hypot(T.vx || 0, T.vy || 0) / Math.max(1e-6, T.cfg ? stK(T) : 1); p.storySwim = wet && (spd > 0.25 || T.phase !== 'swim' || readMove2D().some((v) => Math.abs(v) > 0.1)) ? (T.dashOn ? 2 : 1) : 0; }   /* 물에서 발 파닥임 (물속은 늘, 수면은 움직일 때) */
    const jump = !!S.jumpReq; S.jumpReq = false; S.jumpAt = 0; S.tapPulse = Math.max(0, S.tapPulse - dt * 5); p.tobKick = 0;
    if (T.snapA > 0 && (T.scene === 'fall' || T.art)) { T.snapA = Math.max(0, T.snapA - dt / STY.fade); if (T.snapA === 0) stSnapCv.width = stSnapCv.height = 1; }   // 다음 장면 그림이 준비되면 겹쳐 바뀜
    if (T.scene === 'fall') {   // <1> 임시: 어둠 속으로 떨어짐
      if (T.t > STY.fall.time && storyArt('cave')) storyGo(() => stEnterCave(T));
      return;
    }
    if (T.scene === 'cave') { stepCave(T, dt, jump); return; }
    if (T.scene === 'island') { stepIsland(T, dt, jump); return; }
  }
  function ledgeY(L, x) { const P2 = L.pts; if (x <= P2[0][0]) return P2[0][1]; for (let i = 1; i < P2.length; i++) if (x <= P2[i][0]) { const a = P2[i - 1], b = P2[i]; return lerp(a[1], b[1], (x - a[0]) / (b[0] - a[0])); } return P2[P2.length - 1][1]; }
  function stOnLedge(T, L, x, vx) { T.phase = 'ledge'; T.ledge = L; T.x = clamp(x, L.pts[0][0], L.pts[L.pts.length - 1][0]); T.y = ledgeY(L, T.x); T.vx = vx || 0; T.vy = 0; T.rot = 0; S.p.air = false; S.bur.pose = null; }
  function stEnterCave(T) {
    storyScene(T, 'cave'); if (STY.fall.art) storyFree(STY.fall.art); T.grow = 1; const Cv = T.cfg; T.dir = -1; stFace(T, -1); stOnLedge(T, Cv.ledges.hole, Cv.arrive[0], -pxw(T, Cv.arrive[1])); T.slideIn = true; S.bur.pose = 7;   /* 굴 구멍 바닥에 도착 → 물 쪽으로 미끄러져 나옴 */
    S.bur.pose = 6; T.next = null; T.fadeTo = 0; stCam(T, T.x, T.y, true); storyArt('island');   // 다음 장면 그림 미리 (넘어갈 때 기다리지 않게)
  }
  function stepCave(T, dt, jump) {
    const Cv = T.cfg, p = S.p, wy = Cv.water, g = pxw(T, P.gravity), P0 = P.penguin;
    if (T.phase === 'drop') {   // 굴 입구에서 물로 툭
      T.vy += g * dt; T.x += T.vx * dt; T.y += T.vy * dt; T.rot = Math.min(0.5, T.rot + dt);
      if (T.y >= wy) { T.y = wy; T.phase = 'swim'; T.rot = 0; stSeaEntry(T, T.x, Math.abs(T.vy) / stK(T), true); T.vx *= 0.4; log('caveSplash'); }
    } else if (T.phase === 'swim') {
      stSwim(T, dt, Cv.minX, Cv.maxX, wy);
      { const mxs = readMove2D()[0]; if (T.x <= Cv.minX + 0.5 && mxs < -0.2) stOnLedge(T, Cv.ledges.mound, Cv.minX - 4, T.vx); }   // 물가에 닿으면 올라섬
      if (jump) { if (stLandAhead(T, Cv)) { stJump(T, Cv.waterJump || 1.4); stSeaDrops(T, T.x, P.water.bellyLaunch.splash); } else { stSeaMist(T, T.x, C.WATER_MIST.flap); SND.flap(); } }   // 바다처럼: 앞에 올라설 곳이 있으면 배치기 점프, 없으면 날개 파닥(물가루)
      { const rk = T.phase === 'swim' && Cv.rocks.find((r) => !r[3] && T.x > r[0] + Cv.penPx * 0.15 && T.x < r[1] - Cv.penPx * 0.15); if (rk) { const dy = Math.max(8, T.y - rk[2] + Cv.penPx * 0.2); T.vy = -Math.sqrt(2 * pxw(T, P.gravity) * dy); T.phase = 'air'; S.p.air = true; S.bur.pose = null; T.vx *= 0.5; } }   // 헤엄쳐 바위에 닿으면 기어 올라감
      const my = readMove2D()[1]; if (T.phase === 'swim' && (slideHeld() || my > 0.45)) { /* 발바닥 버튼 꾹(또는 아래로) = 잠수 */ if (!T.dived) T.dived = T.t; T.phase = 'under'; T.vy = pxw(T, 1.4); T.rot = 0; stPlunge(T, T.x, wy, 1.1); log('caveDive'); }   // 아래로 누르면 직접 잠수
    } else if (T.phase === 'air' || T.phase === 'rock') {
      if (T.phase === 'air') {
        const y0 = T.y; T.vy += g * dt; T.y += T.vy * dt; T.x = clamp(T.x + T.vx * dt, Cv.airMin, Cv.airMax); p.vz = -T.vy * penH() / Cv.penPx; p.air = true;
        const [mx] = readMove2D(); T.vx += mx * pxw(T, P0.airForce) * dt; if (Math.abs(mx) > 0.05) stFace(T, mx);
        const rk = Cv.rocks.find((r) => T.x > r[0] && T.x < r[1] && y0 <= r[2] + 1 && T.y >= r[2] && T.vy > 0);
        const lg = !rk && T.vy > 0 && Object.values(Cv.ledges).find((L) => !L.noLand && T.x >= L.pts[0][0] && T.x <= L.pts[L.pts.length - 1][0] && T.y >= ledgeY(L, T.x));
        if (rk) { T.y = rk[2]; T.phase = 'rock'; T.rock = rk; p.air = false; p.landAt = S.time; T.vy = 0; buzz(6); if (T.wetOnce) SND.step('ice', 1.15); }
        else if (lg) { stOnLedge(T, lg, T.x, T.vx * 0.5); p.landAt = S.time; buzz(6); if (T.wetOnce) SND.step('ice', 1.15); }
        else if (T.y >= wy + Cv.penPx * 0.16 && T.vy > 0) { T.phase = 'swim'; p.air = false; stSeaEntry(T, T.x, Math.abs(T.vy) / stK(T), true); }
      } else {   // 돌 위: 해안과 같은 걷기
        const [mx] = readMove2D(), F = pxw(T, P0.moveForce.shore), MX = pxw(T, P0.maxSpeed.shore);
        T.vx += mx * F * dt; T.vx *= Math.exp(-P.friction.shore * dt); T.vx = clamp(T.vx, -MX, MX); T.x += T.vx * dt; T.y = T.rock[2]; T.rot = 0;
        if (Math.abs(mx) > 0.05) { p.inputAt = S.time; stFace(T, mx); }
        S.bur.pose = null; p.vx = T.vx * penH() / Cv.penPx; p.vy = 0;
        if (jump) stJump(T, 1);
        else if (T.x < T.rock[0] - 4 || T.x > T.rock[1] + 4) { T.phase = 'air'; T.vy = 0; }   // 가장자리 넘으면 물로
      }
    } else if (T.phase === 'ledge') {   // 눈 비탈·굴 바닥: 해안처럼 걷기, 미끄러운 곳은 올라가면 주르륵 미끄러져 내려옴
      if (T.slideIn) { T.vx = Math.min(T.vx, -pxw(T, Cv.arrive[1])); S.bur.pose = 7; if (T.x <= T.ledge.pts[0][0] + 1) { T.slideIn = false; T.phase = 'under'; T.x = clamp(T.x, Cv.minX, Cv.maxX); T.y = wy + Cv.penPx * 0.25; T.vy = pxw(T, Cv.arrive[2] || 3); T.vx *= 0.5; stPlunge(T, T.x, wy, Cv.arrive[1], true); log('cavePlunge'); } }   // 빠르게 미끄러져 풍덩   // 도착: 배로 주르륵 미끄러져 물로
      const L = T.ledge, [mx] = readMove2D(), F = pxw(T, P0.moveForce.shore), MX = pxw(T, P0.maxSpeed.shore), h = 2, sl = (ledgeY(L, T.x + h) - ledgeY(L, T.x - h)) / (2 * h), sinT = sl / Math.hypot(1, sl);
      const slip = L.slip && T.x >= L.slip[0] && T.x <= L.slip[1], down = Math.sign(sl) || 0;
      T.vx += mx * F * (slip ? L.grip : 1) * dt; if (slip || (Math.abs(mx) < 0.1 && Math.abs(sinT) > 0.25)) T.vx += down * pxw(T, L.slideAccel) * Math.abs(sinT) * dt;   // 비탈: 아래로 미끄러짐
      T.vx *= Math.exp(-(slip ? L.fric : P.friction.shore) * dt); T.vx = clamp(T.vx, -MX * 1.8, MX * 1.8);
      const x0 = L.pts[0][0], x1 = L.pts[L.pts.length - 1][0]; T.x = clamp(T.x + T.vx * dt, x0, x1); T.y = ledgeY(L, T.x);
      if (Math.abs(mx) > 0.05) { p.inputAt = S.time; stFace(T, mx); } else if (Math.abs(T.vx) > 3) stFace(T, T.vx);
      const sliding = T.slideIn || (Math.abs(T.vx) > MX * 0.7 && (slip || Math.abs(mx) < 0.1)); S.bur.pose = sliding ? 7 : null; T.rot = sliding ? Math.atan(sl) * (T.dir < 0 ? 1 : -1) * 0 : 0; p.vx = Math.abs(T.vx) * penH() / Cv.penPx; p.vy = 0;
      if (slideHeld() && L.water) { if (!T.dived) T.dived = T.t; T.slideIn = false; T.phase = 'under'; T.x = clamp(T.x, Cv.minX, Cv.maxX); T.y = wy + Cv.penPx * 0.2; T.vy = pxw(T, 1.4); stPlunge(T, T.x, wy, 1.1); }   // 꾹 = 바로 잠수
      else if (jump) stJump(T, 1);
      else if ((L.water === 'left' && T.x <= x0 + 0.5 && T.vx <= 0) || (L.water === 'right' && T.x >= x1 - 0.5 && T.vx >= 0)) { if (T.slideIn) { T.slideIn = false; T.phase = 'under'; T.x = clamp(T.x, Cv.minX, Cv.maxX); T.y = wy + Cv.penPx * 0.25; T.vy = pxw(T, Cv.arrive[2] || 3); T.vx *= 0.5; stPlunge(T, T.x, wy, Cv.arrive[1], true); log('cavePlunge'); } else { T.phase = 'swim'; T.x = clamp(T.x, Cv.minX, Cv.maxX); stSplash(T, T.x, wy, 10, 0.7); } }   // 물로 들어감 (도착 미끄럼이면 풍덩)
    } else if (T.phase === 'under') {   // 물속: 좌우·위아래 자유 (떠오르는 힘 + 물 저항). 왼쪽 아래 구멍에 들어가면 <3>
      const down = slideHeld() || readMove2D()[1] > 0.3; if (slideHeld()) T.vy += pxw(T, Cv.holdDive || 4) * dt;   // 꾹 누르고 있으면 점점 깊이
      T.upMul = down ? 1 : (Cv.releaseMax ?? 2.2); if (!down) T.vy -= pxw(T, Cv.releaseUp ?? 7) * dt;   // 손을 떼면 위로 빠르게 붕
      stUnderMove(T, dt, Cv, Cv.uMinX, Cv.uMaxX || Cv.maxX, wy + Cv.penPx * 0.05, Cv.floorY);
      if (T.y <= wy + Cv.penPx * 0.12 && T.vy < 0) { T.phase = 'swim'; T.rot = 0; T.vy = 0; stSplash(T, T.x, wy, 10, 0.6); }   // 수면으로 올라옴
      else if (T.x < Cv.exit[0] && T.y > Cv.exit[1]) { T.phase = 'hole'; T.t = 0; T.h0 = [T.x, T.y, T.sc, T.cx, T.cy]; { const HC = Cv.holeCut, sp = Math.hypot(T.vx, T.vy), mn = pxw(T, HC.minSpeed ?? 1.4); if (sp < mn) { const dx = sp > 1 ? T.vx / sp : (HC.center[0] - T.x), dy = sp > 1 ? T.vy / sp : (HC.center[1] - T.y), d = Math.hypot(dx, dy) || 1; T.vx = dx / d * mn; T.vy = dy / d * mn; } } log('caveHole'); }   /* 가던 방향·속도 그대로 (너무 느리면 최소 속도만) */   // 구멍으로: 가까이 다가가며 어둠 속으로
    } else if (T.phase === 'hole') {
      const HC = Cv.holeCut, k = clamp(T.t / HC.time, 0, 1), e = k * k * (3 - 2 * k), [x0, y0, sc0, cx0, cy0] = T.h0;
      { const dx = HC.center[0] - T.x, dy = HC.center[1] - T.y, d = Math.hypot(dx, dy) || 1, sp = Math.hypot(T.vx, T.vy) || 1, kt = Math.max(ease(HC.turn ?? 3.2, dt), clamp(1 - d / (Cv.penPx * (HC.lock ?? 1.6)), 0, 1)), nx = lerp(T.vx / sp, dx / d, kt), ny = lerp(T.vy / sp, dy / d, kt), nl = Math.hypot(nx, ny) || 1; T.vx = nx / nl * sp; T.vy = ny / nl * sp; T.holeD = d; }   /* 멈추지 않고 가던 속도 그대로, 굴 가운데 쪽으로 부드럽게 휘어 들어감 */
      T.x += T.vx * dt; T.y += T.vy * dt; { const an = clamp(Math.atan2(-T.vy, Math.abs(T.vx) + 1e-3), -0.5, 0.5); if (Math.abs(T.vx) > 2) stFace(T, T.vx); T.rot += ((T.dir < 0 ? an : -an) - T.rot) * ease(6, dt); } S.bur.pose = 6; T.sc = sc0 * lerp(1, HC.zoom, e);   /* 멈추거나 꺾이지 않고 가던 길 그대로 굴 속으로 (뒤집히지 않게 기울기만 살짝) */
      if (HC.zoom > 1) { T.cx = lerp(cx0, HC.center[0], e); T.cy = lerp(cy0, HC.center[1], e); } T.darkA = 1 - smooth(Cv.penPx * (HC.black ? HC.black[0] : 0.2), Cv.penPx * (HC.black ? HC.black[1] : 1.6), T.holeD ?? 999); T.penA = smooth(Cv.penPx * (HC.vanish ? HC.vanish[0] : 0.12), Cv.penPx * (HC.vanish ? HC.vanish[1] : 0.6), T.holeD ?? 999);   /* 굴 속 가장 어두운 곳으로 갈수록 검게 */   /* 물 한가운데서 흐려지지 않고, 굴 속에 다다라서야 사라짐 */   // zoom 1: 카메라·크기 그대로 (클로즈업 없이)
      if (Math.random() < dt * 25) T.bubbles.push({ x: T.x, y: T.y - Cv.penPx * 0.3, v: Cv.penPx * lerp(0.8, 1.6, Math.random()), r: lerp(0.03, 0.08, Math.random()) * Cv.penPx, t: 0, life: 1.5, ph: Math.random() * 6 });
      if (T.holeD < Cv.penPx * 0.22 || T.t > (HC.maxTime ?? 2.5)) T.darkA = 1; stFx(T, dt, wy); if ((T.holeD < Cv.penPx * 0.22 || T.t > (HC.maxTime ?? 2.5)) && storyArt('island')) { T.penA = 1; storyGo(() => stEnterRise(T)); } return;   // 검은 화면 없이 겹쳐 넘어감
    }
    stFx(T, dt, wy); stCam(T, T.x, T.y - Cv.penPx * 0.6, false, dt);
  }
  function stUnderMove(T, dt, D, x0, x1, y0, y1) {   // 물속 헤엄: 링 방향으로 미는 힘 + 떠오르는 힘 + 물 저항 (바다 물 값)
    const P0 = P.penguin, [mx, my] = readMove2D(), F = pxw(T, P0.moveForce.water) * D.force, MX = pxw(T, P0.maxSpeed.water) * D.maxMul * (T.upMul || 1);
    T.vx += mx * F * dt; T.vy += my * F * dt - pxw(T, D.buoy) * dt;
    const dr = Math.exp(-P.friction.water * D.drag * dt); T.vx *= dr; T.vy *= dr; const sp = Math.hypot(T.vx, T.vy); if (sp > MX) { T.vx *= MX / sp; T.vy *= MX / sp; }
    T.x = clamp(T.x + T.vx * dt, x0, x1); T.y = clamp(T.y + T.vy * dt, y0, y1); if (T.y === y1 && T.vy > 0) T.vy = 0;
    if (Math.abs(mx) > 0.05 || Math.abs(my) > 0.05) S.p.inputAt = S.time; if (Math.abs(T.vx) > 2) stFace(T, T.vx);
    const fl = STY.surfFlat ? smooth(STY.surfFlat[0], STY.surfFlat[1], (T.y - y0) / D.penPx) : 1, ang = clamp(Math.atan2(-T.vy, Math.abs(T.vx) + 1e-3), -1.3, 1.3) * fl; T.rot +=   /* 수면 가까이 오면 점점 가로로 눕힘 */ ((T.dir < 0 ? ang : -ang) - T.rot) * ease(6, dt); S.bur.pose = 6;
    if (Math.random() < dt * (D.bubbles || 7) * (0.5 + sp / MX)) T.bubbles.push({ x: T.x - T.dir * D.penPx * 0.3, y: T.y - D.penPx * 0.4, v: D.penPx * lerp(0.9, 2, Math.random()), r: lerp(0.02, 0.07, Math.random()) * D.penPx, t: 0, life: 3, ph: Math.random() * 6 });
  }
  function stEnterRise(T) {   // <3> 물속 → <4> 섬: 섬 그림 아래쪽(깊은 남색)에서 위로만 헤엄쳐 수면으로
    storyFree('cave'); storyScene(T, 'island'); const I = T.cfg, R = I.rise; T.sc0 = T.sc; T.sc = T.sc0 * R.zoom; T.x = R.x; T.y = R.y; T.vx = 0; T.vy = 0; T.phase = 'rise'; T.dir = -1; stFace(T, -1); S.bur.pose = 6; T.rot = 0;
    T.s = 0; T.v = 0; stPathLen(I.path); T.darkA = 1; T.darkIn = true;   /* 검은 데서 서서히 밝아짐 */ if (!T.art) T.waitIsland = true; else stCam(T, T.x, T.y, true);
  }
  function stEnterIsland(T) {
    storyFree('deep'); storyScene(T, 'island'); const I = T.cfg; T.x = I.emerge; T.y = I.water; T.vx = -pxw(T, 0.8); T.phase = 'swim'; stFace(T, -1); S.bur.pose = 6; T.rot = 0;
    T.s = 0; T.v = 0; stPathLen(I.path); if (!T.art) { T.waitIsland = true; } else { stCam(T, T.x, T.y - (I.camLift ? I.camLift[0] : 0), true); stSplash(T, T.x, I.water, 20, 1.2); }
  }
  function stepIsland(T, dt, jump) {
    const I = T.cfg, p = S.p, P0 = P.penguin, wy = I.water;
    if (!T.art) { T.art = storyArt('island'); if (T.art) { T.waitIsland = false; stCam(T, T.x, T.phase === 'rise' ? T.y : T.y - (I.camLift ? I.camLift[0] : 0), true); if (T.phase !== 'rise') stSplash(T, T.x, wy, 20, 1.2); } return; }
    if (T.darkIn) { T.darkA = Math.max(0, (T.darkA || 0) - dt / I.rise.darkIn); if (T.darkA === 0) T.darkIn = false; }   // 어둠에서 서서히 밝아짐
    { const F = STY.float, on = F && T.peachDone && T.phase !== 'swim' && !(T.phase === 'walk' && (T.s || 0) < I.penPx * (F.shore ?? 2)),   /* 물가·물에서는 떠오르지 않음 */ hold = on && actionHeld();   // 복숭아 먹은 뒤: 땅 위에서 둥둥 떠 있음 (잠수 대신 버튼을 누르면 더 떠오름)
      T.fltK = clamp((T.fltK || 0) + (on ? dt * 1.2 : -dt * 3), 0, 1); if (F) T.fltH = (T.fltH || 0) + ((hold ? F.hold : 0) - (T.fltH || 0)) * ease(hold ? F.rise : F.fall, dt);
      T.lift = F ? I.penPx * smooth(0, 1, T.fltK) * (F.hover + T.fltH + F.bob * Math.sin(S.time * 2.2)) : 0; }
    if (T.phase === 'rise') {   // 위아래로만: 떠오르는 힘 + 물 저항 + 위아래 입력
      const R = I.rise, P0 = P.penguin, [mx, my] = readMove2D(), F = pxw(T, P0.moveForce.water) * R.force, MX = pxw(T, P0.maxSpeed.water) * R.maxMul;
      T.vy += (my * F - pxw(T, R.buoy)) * dt; T.vy *= Math.exp(-P.friction.water * R.drag * dt); T.vy = clamp(T.vy, -MX, MX);
      T.vx += mx * F * dt; T.vx *= Math.exp(-P.friction.water * R.drag * dt); T.vx = clamp(T.vx, -MX, MX); T.x = clamp(T.x + T.vx * dt, (T.art.x0 || 0) + I.penPx * 0.8, I.swimMax); if (Math.abs(mx) > 0.05) stFace(T, mx);   // 좌우로도 헤엄 (넓힌 물 왼쪽 끝까지)
      if (I.white) { const ax = W * STY.camera.anchor[0] / T.sc, ay = H * STY.camera.anchor[1] / T.sc, lw = stWhiteL(T, Math.min(T.y - I.penPx * 0.4 - ay, T.art.h - H / T.sc)),   /* 카메라가 더 못 내려가는 바닥 근처도 */ pen = (lw - (T.x - ax)) / (I.penPx * (I.white.soft || 1.5));   // 수압: 화이트가 보일 만큼 위·왼쪽으로 가면 느려지고 뒤(아래·오른쪽)로 밀림
        if (pen > 0) { const k = Math.min(pen, 2), PR = I.white.push || 8; T.vx *= Math.exp(-4 * k * dt); T.vy *= Math.exp(-4 * k * dt); T.vx += pxw(T, PR) * 0.6 * k * dt; T.vy += pxw(T, PR) * k * dt;
          const FXc = I.white.fx; if (FXc && pen > 0.12) { T.pushT = (T.pushT || 0) - dt; T.rot += Math.sin(S.time * 46) * FXc.shiver * Math.min(1, pen) ;   // 부르르
            if (T.pushT <= 0) { T.pushT = FXc.every * (0.7 + 0.6 * Math.random()); const P0 = I.penPx, nx = -0.5, ny = -0.87; T.pfx = T.pfx || [];   // 펭귄 앞(밀리는 쪽 = 왼쪽 위)에 튕기는 하얀 물결 + 물가루
              const hx = T.x + T.dir * P0 * 0.62, hy = T.y - P0 * 0.5; T.pfx.push({ x: hx + nx * P0 * 0.25, y: hy + ny * P0 * 0.2, t: 0, life: FXc.life, k: Math.min(1, 0.5 + pen) });   // 머리 앞(밀리는 쪽)
              for (let i = 0; i < FXc.powder; i++) { const a = Math.random() * Math.PI * 2, sp = P0 * lerp(0.4, 1.6, Math.random()); T.pfx.push({ dot: 1, x: hx + nx * P0 * 0.2 + Math.cos(a) * P0 * 0.3, y: hy + ny * P0 * 0.15 + Math.sin(a) * P0 * 0.25, vx: Math.cos(a) * sp * 0.6 - nx * sp * 0.5, vy: Math.sin(a) * sp * 0.4 - ny * sp * 0.4, r: P0 * lerp(0.015, 0.04, Math.random()), t: 0, life: lerp(0.45, 0.9, Math.random()) }); } } } } }
      if (T.x < I.shore && T.y < wy + I.penPx * 0.9) { T.y = wy + I.penPx * 0.9; if (T.vy < 0) T.vy = 0; }   // 섬·바위 아래는 수면으로 못 나감
      { const yb = T.art.h - I.penPx * (R.floorGap ?? 0.6); T.y += T.vy * dt; if (T.y >= yb) { T.y = yb; if (T.vy > 0) T.vy = 0; T.floorK = Math.min(1, (T.floorK || 0) + dt * 2); } else T.floorK = Math.max(0, (T.floorK || 0) - dt * 3);   /* 아무것도 안 누르면 가라앉고, 그림 아래 끝에선 더 안 내려가고 둥둥 */
        T.bobY = (T.floorK || 0) * Math.sin(S.time * 2) * I.penPx * 0.06; }
      { const k = clamp((R.y - T.y) / (R.y - wy), 0, 1);   // (좌우는 입력대로)
        T.sc = T.sc0 * lerp(R.zoom, 1, smooth(0, 1, k)); }   // 확대에서 점점 멀어짐
      if (Math.abs(my) > 0.05 || Math.abs(mx) > 0.05) S.p.inputAt = S.time; { const fl = STY.surfFlat ? smooth(STY.surfFlat[0], STY.surfFlat[1], (T.y - wy) / I.penPx) : 1; const sp = Math.hypot(T.vx, T.vy), an = sp > 5 ? clamp(Math.atan2(-T.vy, Math.abs(T.vx) + 1e-3), -1.1, 1.1) * fl : 0; T.rot += ((T.dir < 0 ? an : -an) - T.rot) * ease(5, dt); }   /* 헤엄 방향으로 기울임 */   /* 올라갈 땐 머리를 위로, 수면 가까이에선 점점 가로로 누움 */ S.bur.pose = 6;
      if (Math.random() < dt * R.bubbles) T.bubbles.push({ x: T.x + (Math.random() - 0.5) * I.penPx * 0.3, y: T.y - I.penPx * 0.5, v: I.penPx * lerp(0.9, 1.8, Math.random()), r: lerp(0.012, 0.035, Math.random()) * I.penPx, t: 0, life: 2.5, ph: Math.random() * 6 });
      stFx(T, dt, wy); stCam(T, T.x, T.y - I.penPx * 0.4, false, dt);
      if (T.y <= wy + I.penPx * 0.16) { T.sc = T.sc0; T.phase = 'swim'; T.rot = 0; T.vx = -pxw(T, 0.6); stPlunge(T, T.x, wy, 1.2); log('islandSurface'); }   // 수면으로 퐁
      return;
    }
    if (T.phase === 'swim') {
      const wasDash = T.dashOn; stSwim(T, dt, I.shore, I.swimMax, wy, !T.peachDone);   // 복숭아 먹은 뒤엔 꾹 눌러 잠기듯 미끄러지는 헤엄 없음
      const PP = P.water.porpoise, K = stK(T);
      if (wasDash && !T.dashOn && PP && PP.enabled && S.time - (T.dashAt ?? S.time) >= PP.minHold) { T.porpAt = S.time; T.dv = T.dv || { h: 0, v: 0 }; T.dv.v -= PP.dipKick; log('porpoiseDip'); }   // 바다: 슬라이딩을 꾹 누르다 떼면 쑥 잠겼다가
      if (T.porpAt != null && S.time - T.porpAt >= PP.dip) { T.porpAt = null; const a = deg(PP.angleDeg); T.phase = 'iair'; T.g = PP.gravity * K; T.vx = T.dir * PP.speed * Math.cos(a) * K; T.vy = -PP.speed * Math.sin(a) * K; T.dv = null; S.p.air = true; S.bur.pose = 6; stSeaMist(T, T.x, C.WATER_MIST.flap); log('porpoise'); }   // 45° 로 푸슝
      else if (jump) { const reach = pxw(T, P.water.bellyLaunch.reach) + I.penPx * 0.5;   // 탭: 물가가 앞에 있으면 배치기로 뭍에, 아니면 날개 파닥
        if (T.dir < 0 && T.x - I.shore < reach) { const BL = P.water.bellyLaunch, q0 = I.path[0], dyU = Math.max(0, (wy - q0[1]) / K) + BL.clearance, vz = Math.sqrt(2 * P.gravity * dyU), tf = (vz + Math.sqrt(vz * vz + 0)) / P.gravity;
          T.phase = 'iair'; T.g = P.gravity * K; T.vy = -vz * K; T.vx = -Math.max(pxw(T, BL.minSpeed), (T.x - q0[0] + pxw(T, BL.inward)) / Math.max(0.2, tf)); T.belly = true; S.p.air = true; S.bur.pose = null; stSeaDrops(T, T.x, BL.splash); log('bellyLaunch'); }
        else { stSeaMist(T, T.x, C.WATER_MIST.flap); SND.flap(); } }
      if (T.x <= I.shore + 0.5) { T.phase = 'walk'; T.s = 0; T.v = -0; S.bur.pose = null; p.landAt = S.time; log('islandLand');
        stPeachDrop(T); }   // 육지에 오르자마자 복숭아가 똑
    } else if (T.phase === 'iair') {   // 물에서 뛰어오름 (푸슝·배치기): 포물선 → 물이면 바다처럼 입수, 물가 안쪽이면 땅에 착지
      const y0 = T.y; T.vy += T.g * dt; T.x += T.vx * dt; T.y += T.vy * dt; S.p.air = true; S.p.vz = -T.vy / stK(T);
      if (S.bur.pose === 6) T.rot = clamp(Math.atan2(T.vy, Math.abs(T.vx) + 1e-3), -1.2, 1.2) * (T.dir < 0 ? 1 : -1);   // 푸슝: 날아가는 방향으로 기울임
      if (T.vy > 0 && T.x <= I.shore) { const sL = stPathSAtX(I.path, T.x), q0 = stPathAt(I.path, sL); if (T.y >= q0.y) { SND.step('forest', 1.15); T.phase = 'walk'; T.s = sL; T.v = -T.vx * 0.3; T.y = q0.y; T.x = q0.x; T.rot = 0;   /* 떨어진 자리의 땅에 착지 (길 시작점으로 순간이동하지 않게) */ S.p.air = false; S.bur.pose = T.belly ? 7 : null; T.bellyT = T.belly ? P.water.bellyLaunch.landSlide : 0; T.belly = false; p.landAt = S.time; buzz(6); log('islandLand'); stPeachDrop(T); } }
      else if (T.vy > 0 && T.y >= wy + I.penPx * (STY.water.sink ?? 0.16)) { T.phase = 'swim'; T.rot = 0; S.p.air = false; T.belly = false; T.vx *= 0.5; stSeaEntry(T, T.x, Math.abs(T.vy) / stK(T), true); }
      T.x = clamp(T.x, I.shore - I.penPx * 8, I.swimMax);
    } else if (T.phase === 'walk') {
      const [mx, my] = readMove2D(), q = stPathAt(I.path, T.s), auto = !!I.auto && T.s >= (I.autoS ?? (I.autoS = stPathSNear(I.path, I.auto.from))),   /* 표시한 점(아치 앞)부터는 손을 떼도 도착 자리까지 저절로 걸어감 */ m = auto ? (I.auto.speed ?? 1) : stWalkInput(T, I, mx, my), F = pxw(T, P0.moveForce.shore) * (STY.walkMul ?? 1), MX = pxw(T, P0.maxSpeed.shore) * (STY.walkMul ?? 1), TB = P.toboggan, upOk = STY.peachArt.slideUpFrom && T.s > (STY.peachArt.slideUpS ?? (STY.peachArt.slideUpS = stPathSNear(I.path, STY.peachArt.slideUpFrom))), upHill = T.peachForm && !upOk && (Math.abs(m) > 0.1 ? Math.sign(m) : (Math.sign(T.v) || -1)) * q.ty < -(STY.peachArt.noSlideUp ?? 0.18),   /* slideUpFrom 뒤(오른쪽 위 동산)는 오르막에서도 슬라이딩 됨 */ held = !auto && slideHeld() && TB && !upHill;   /* 변신 뒤 오르막에선 슬라이딩 안 됨 */
      if (held) {   // 바다 땅과 같은 배 슬라이딩 (터보건): 시작 속도 → 발로 주기적으로 차며 미끄러짐 · 모래 감쇠 · 최고 속도
        const sg = Math.abs(m) > 0.1 ? Math.sign(m) : (Math.sign(T.v) || Math.sign(q.tx * T.dir) || 1);
        if (!T.tob) { T.tob = true; T.tobT = 0; T.v = sg * Math.max(Math.abs(T.v), pxw(T, P.slideInitialSpeed * P.shoreSlideMul)); log('islandSlide'); }
        T.tobT += dt; if (T.tobT >= TB.kick.period) { T.tobT -= TB.kick.period; T.v += sg * pxw(T, TB.kick.impulse); p.tobKick = 1; }
        T.v *= Math.exp(-TB.friction.sand * dt); T.v = clamp(T.v, -pxw(T, TB.maxSpeed), pxw(T, TB.maxSpeed)); T.sliding = true; p.inputAt = S.time;
      } else if (T.tob) { T.tob = false; T.sliding = false; }
      if (held) {}
      else if (auto || Math.abs(m) > 0.1 || Math.abs(mx) > 0.1 || Math.abs(my) > 0.1) { T.v += m * F * dt; T.v *= Math.exp(-P.friction.shore * dt); p.inputAt = S.time; T.sliding = false; }
      else if (!T.peachForm && q.ty !== 0 && Math.abs(q.ty) > I.slide.minSin) {   /* (변신 뒤엔 비탈에 서 있어도 미끄러지지 않음) */ T.v += pxw(T, I.slide.accel) * q.ty * dt; T.v *= Math.exp(-I.slide.fric * dt); T.sliding = Math.abs(T.v) > MX * 0.25; }   // 입력이 없으면 비탈을 따라 미끄러져 내려감
      else { T.v *= Math.exp(-P.friction.shore * dt); T.sliding = false; }
      if (!T.tob) T.v = clamp(T.v, -MX * 1.6, MX); T.s = clamp(T.s + T.v * dt, 0, I.path.len); if (T.s === 0 && T.v < 0) T.v = 0;
      const q2 = stPathAt(I.path, T.s); T.x = q2.x; T.y = q2.y; { const tr = T.peachForm && T.tob && Math.abs(q2.tx) > 0.05 ? clamp(Math.atan(q2.ty / q2.tx), -0.9, 0.9) * (STY.peachArt.slideTilt ?? 1) : 0; T.rot = (T.rot || 0) + (tr - (T.rot || 0)) * ease(10, dt); if (Math.abs(T.rot) < 1e-3 && !tr) T.rot = 0; }   /* 변신 뒤 슬라이딩: 몸을 비탈 기울기에 맞춰 발·배가 땅에 닿게 */
      if (Math.abs(T.v) > 1) stFace(T, q2.tx * Math.sign(T.v)); else if (Math.abs(mx) > 0.1 && !auto) stFace(T, mx);
      if (T.bellyT > 0) T.bellyT -= dt; S.bur.pose = T.sliding || T.bellyT > 0 ? 7 : null; p.vx = Math.abs(T.v) * penH() / I.penPx; p.vy = 0;
      if (jump && !auto && T.hopH == null && !T.tob) { T.hopH = 0; T.hopV = pxw(T, P.jumpVelocity); p.jumpV0 = 1; buzz(8); log('islandJump'); }   /* 땅에서 점프 (바다 땅과 같은 높이·중력): 길을 따라 걷는 채로 폴짝 */
      if (T.hopH != null) { T.hopV -= pxw(T, P.gravity) * dt; T.hopH += T.hopV * dt; p.air = true; p.vz = T.hopV / stK(T); S.bur.pose = null; T.sliding = false;
        if (T.hopH <= 0 && T.hopV < 0) { T.hopH = null; p.air = false; p.vz = 0; p.landAt = S.time; buzz(6); SND.step('forest', 1.15); }   /* 점프 착지 발소리 */ else T.lift = (T.lift || 0) + T.hopH; }
      if (T.s === 0 && mx > 0.3) { T.phase = 'swim'; T.x = I.shore + 2; T.vx = pxw(T, 0.5); stWade(T, T.x); }   // 물가에서 바다 쪽으로 가면 다시 헤엄
      if (T.s >= (I.arrive ? (I.arriveS ?? (I.arriveS = stPathSNear(I.path, I.arrive))) : I.path.len - 2)) { T.phase = 'finale';   /* 마지막 도착: 표시한 분홍 점 */ T.t = 0; T.finSc = null; T.cam0 = [T.cx, T.cy]; p.vx = 0; S.bur.pose = null; log('storyArrive'); }
    } else if (T.phase === 'peach') {   // (터치한 뒤) 먹음 → 변신(임시: 빛나며 살짝 커짐)
      const K = I.peach, P1 = T.peach, t1 = 0, t2 = t1 + K.eat, t3 = t2 + K.change;
      if (T.t < t1) { const k = T.t / t1; P1.x = lerp(K.from[0], P1.gx, k); P1.y = lerp(K.from[1], P1.gy - I.penPx * 0.08, k * k) - Math.sin(Math.PI * k) * I.penPx * 0.1; P1.rot = k * 2.5; }
      else if (T.t < t2) { if (!T.ate) { T.ate = true; buzz(10); P1.ex = P1.x; P1.ey = P1.y; } const k = (T.t - t1) / K.eat; P1.x = lerp(P1.ex, T.x + T.dir * I.penPx * 0.32, k); P1.y = lerp(P1.ey, T.y - I.penPx * 0.62, k); P1.s = 1 - k; }
      else if (T.t < t3) { P1.s = 0; const k = (T.t - t2) / K.change; T.grow = lerp(1, K.grow, k * k * (3 - 2 * k)); T.glow = Math.sin(Math.PI * k); if (k >= 0.5) T.peachForm = true;   /* 빛이 가장 밝을 때 새 모습으로 */
        if (k >= 0.42 && !T.burst) { T.burst = { t: 0 }; buzz(16); } }   /* 빛이 '팟': 둥근 점 대신 퍼지는 빛살 + 섬광 */
      else { T.peach = null; T.peachDone = true; T.glow = 0; T.phase = 'walk'; log('transform'); }
    } else if (T.phase === 'finale') {   // 도착: 카메라가 천천히 위로 올라가 꼭대기에서 멈춤 → 크레딧
      const F = I.finale, k = clamp(T.t / F.time, 0, 1), e = k * k * (3 - 2 * k); p.vx = 0;
      { const A = T.art, WT = I.white, X1 = (A.x0 || 0) + A.w, up = WT && WT.topX != null, ex = smooth(0, F.xBy ?? 0.42, k); if (T.finSc == null) T.finSc = T.sc;
        const scEnd = up ? Math.max(T.finSc, W / (X1 - WT.topX - 2)) : T.finSc, sc = T.sc = lerp(T.finSc, scEnd, ex), scE = scEnd, ax = W * STY.camera.anchor[0] / scE, ay = H * STY.camera.anchor[1] / scE, vw = W / scE;   /* 위로 넓힌 하늘 끝까지 (화이트가 안 보이는 한 가장 위). 화면이 하늘 폭보다 넓으면 그 폭에 맞게 살짝 다가가며 올라감 */
        const endCy = (up ? (A.y0 || 0) + (F.topPad || 0) : 0) + ay, endCx = clamp(F.lookAt[0], (up ? WT.topX : 0) + ax, X1 - vw + ax), dummy0 = 0;   /* 가로(와 크기)를 먼저 맞추고 위로 (올라가는 중에 왼쪽 화이트가 걸리지 않게) */
        stCam(T, lerp(T.cam0[0], endCx, ex), lerp(T.cam0[1], endCy, e), true); }
      T.credit = F.titleIn ? smooth(F.titleIn[0], F.titleIn[1], k) : clamp((T.t - F.time - F.credits) / 1.5, 0, 1);   /* 카메라가 위로 올라가는 동안 제목이 서서히 나타남 */ stFx(T, dt, wy); return;
    }
    if (T.peach && !T.peachDone && T.phase !== 'peach') { const P1 = T.peach, K = I.peach; P1.t += dt;   // 복숭아: 떨어져 통통 → 반짝이며 기다림 → 터치하면 먹음
      if (P1.st === 'fall') {   // 뚝: 가지에서 바로 아래로 → 땅에서 튕김 → 데굴데굴 굴러 펭귄 앞 → 반짝
        const D = K.drop, R2 = K.roll, tf = K.fall, tb = K.bounceT, tr = K.rollT, t = P1.t; P1.sz = lerp(1, K.scale || 1, clamp(t / tf, 0, 1));
        if (t < tf) { const k = t / tf; P1.x = lerp(K.from[0], D[0], k); P1.y = lerp(K.from[1], D[1], k * k); P1.rot = 0; }
        else if (t < tf + tb) { const k = (t - tf) / tb; P1.x = lerp(D[0], lerp(D[0], R2[0], 0.25), k); P1.y = lerp(D[1], lerp(D[1], R2[1], 0.25), k) - Math.sin(Math.PI * k) * I.penPx * K.bounce; P1.rot = k * 2; if (!P1.hit) { P1.hit = true; buzz(6); } }
        else if (t < tf + tb + tr) { const k = (t - tf - tb) / tr, e = 1 - (1 - k) * (1 - k), x0 = lerp(D[0], R2[0], 0.25), y0 = lerp(D[1], R2[1], 0.25); P1.x = lerp(x0, R2[0], e); P1.y = lerp(y0, R2[1], e) - Math.abs(Math.sin(k * Math.PI * 2)) * I.penPx * K.bounce * 0.25 * (1 - k); P1.rot = 2 + e * K.spin; }
        else { P1.x = R2[0]; P1.y = R2[1]; P1.st = 'wait'; P1.t = 0; P1.gy = R2[1]; buzz(6); } }
      else if (P1.st === 'wait') { P1.y = P1.gy;
        if (T.peachTap) { T.peachTap = false; P1.st = 'eat'; T.phase = 'peach'; T.t = 0; T.v = 0; p.vx = 0; S.bur.pose = null; stFace(T, P1.x - T.x); log('peachEat'); } } }
    T.peachTap = false;
    const lift = I.camLift ? I.camLift[0] * smooth(I.camLift[1], I.camLift[2], T.y) : 0;   // 벚나무 근처: 카메라를 올려 나무 위쪽까지
    stFx(T, dt, wy); stCam(T, T.x, T.y - I.penPx * 0.6 - lift, false, dt);
  }
  // ── 그리기 ──
  function stDrawBg(T) {
    const A = T.art, sc = T.sc, sx0 = T.cx - (W * STY.camera.anchor[0]) / sc, sy0 = T.cy - (H * STY.camera.anchor[1]) / sc, sx1 = sx0 + W / sc, sy1 = sy0 + H / sc;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); ctx.imageSmoothingEnabled = true;
    for (const t of A.tiles) { const a0 = Math.max(sx0, t.x0), a1 = Math.min(sx1, t.x1), b0 = Math.max(sy0, t.y0), b1 = Math.min(sy1, t.y1); if (a1 <= a0 || b1 <= b0) continue;
      ctx.drawImage(t.img, (a0 - t.ox) * t.k, (b0 - t.oy) * t.k, (a1 - a0) * t.k, (b1 - b0) * t.k, (a0 - sx0) * sc, (b0 - sy0) * sc, (a1 - a0) * sc, (b1 - b0) * sc); }
  }
  // ── 물가 파도: 바다 해안과 같은 값(SHORE_WASH.swash 의 올라옴·머묾·빠짐, sheet 의 물막 진하기·앞선 테두리·남는 막, 젖은 땅)으로 그림 판 위에 ──
  // 바다는 3D 땅 위에 그리고, 이야기 장면은 평평한 그림이라 같은 모양을 2D 로 옮겨 그림 (선 없이 투명한 물막 면이 밀려왔다 빠짐)
  function stSwash(t, Tu, hold, Td, ex) { const per = Tu + hold + Td, r = ((t % per) + per) % per; if (r < Tu) { const u = r / Tu; return 1 - (1 - u) * (1 - u); } if (r < Tu + hold) return 1; return 1 - Math.pow((r - Tu - hold) / Td, ex); }
  function stDrawWash(T) {
    const WS = T.cfg.wash; if (!WS) return; const SW = C.SHORE_WASH.swash, SH = C.SHORE_WASH.sheet, wy = T.cfg.water, tt = S.time;
    const Tu = (SW.rise[0] + SW.rise[1]) / 2, Td = (SW.fall[0] + SW.fall[1]) / 2, ex = SW.fallExp || 1.6, wc = (WS.color || [240, 248, 255]).join(','), A = SH.alpha[1] * WS.alpha;
    const gs = ctx.createLinearGradient(0, 0, 0, 1); gs.addColorStop(0, `rgba(${wc},0)`); gs.addColorStop(0.3, `rgba(${wc},${(A * 0.75).toFixed(3)})`); gs.addColorStop(0.6, `rgba(${wc},${A.toFixed(3)})`); gs.addColorStop(0.88, `rgba(${wc},${(A * 0.5).toFixed(3)})`); gs.addColorStop(1, `rgba(${wc},0)`);   // 하얗고 투명한 물막 (끝선 없음)
    const gc = ctx.createLinearGradient(0, 0, 0, 1); gc.addColorStop(0, `rgba(${wc},0)`); gc.addColorStop(0.3, `rgba(${wc},${(A * 0.3).toFixed(3)})`); gc.addColorStop(0.5, `rgba(${wc},${(A * 0.55).toFixed(3)})`); gc.addColorStop(0.72, `rgba(${wc},${(A * 0.3).toFixed(3)})`); gc.addColorStop(1, `rgba(${wc},0)`);   // 잔잔한 물: 경계선 없는 반투명
    const cw = 3, colX = (sx) => T.cx + (sx / DPR - W * STY.camera.anchor[0]) / T.sc;
    const col = (sx, top, bot, fill, al) => { const h = (bot - top) * DPR; if (h <= 0.3 || al <= 0.003) return; ctx.globalAlpha = Math.min(1, al); ctx.setTransform(cw, 0, 0, h, sx, top * DPR); ctx.fillStyle = fill; ctx.fillRect(0, 0, 1, 1); };
    const span = (x0, x1, fn) => { const a = Math.max(0, Math.floor(stX(T, x0) * DPR)), b = Math.min(canvas.width, Math.ceil(stX(T, x1) * DPR)); for (let sx = a; sx < b; sx += cw) fn(sx, colX(sx + cw / 2)); };
    ctx.save();
    // ① 물가로 밀려 올라왔다 빠지는 물막 (바다 해안 swash: 빠르게 올라와 머물고 천천히 빠짐)
    if (WS.edge) { const E = WS.edge, hAt = (x) => { let i = 1; while (i < E.length - 1 && E[i][0] < x) i++; const a = E[i - 1], b = E[i], u = clamp((x - a[0]) / Math.max(1e-6, b[0] - a[0]), 0, 1); return wy - lerp(a[1], b[1], (1 - Math.cos(Math.PI * u)) / 2); };
      span(E[0][0], E[E.length - 1][0], (sx, x) => { const ph = tt + x * 0.0011 + Math.sin(x * 0.004) * 0.6, k = stSwash(ph, Tu, SW.hold, Td, ex), per = Tu + SW.hold + Td, r = hAt(x) * (0.62 + 0.38 * (0.5 + 0.5 * Math.sin(Math.floor(ph / per) * 1.7 + x * 0.01))) * k;
        col(sx, stY(T, wy - r * 1.15), stY(T, wy) + 6 * T.sc, gs, 0.45 + 0.55 * k); }); }
    // ② 잔잔한 물: 은은하게 위아래로 오르내리는 물결 면 [x 시작, 끝, 수면 y, 높이]
    if (T.phase !== 'rise') for (const c of WS.calm || []) span(c[0], c[1], (sx, x) => { const e = smooth(c[0], c[0] + 50, x) * (1 - smooth(c[1] - 50, c[1], x)), k = 0.5 + 0.5 * Math.sin(tt * 0.9 + x * 0.012) * Math.sin(tt * 0.55 + x * 0.004 + 1.3);
      col(sx, stY(T, c[2] - c[3] * (0.5 + 0.7 * k)), stY(T, c[2] + c[3] * 1.2), gc, e * (0.6 + 0.4 * k)); });   // 위아래 끝선 없이 부드러운 종 모양
    ctx.restore(); ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.globalAlpha = 1;
    // ③ 바위 밑 수면 (바다 빙하처럼): 바위 아래로 둥글게 내려온 수면선 아래는 바위가 물에 잠겨 사라짐. 흰 막·선 없이, 둘레 물(그림)을 거울처럼 비춰 덮고 위아래 끝은 그라데이션
    if (WS.rocks) for (const r of WS.rocks) stRockCover(T, r, WS, tt);
  }
  const stRockCv = document.createElement('canvas'), stRockG = stRockCv.getContext('2d');
  function stArtBlit(G, T, ax0, ay0, ax1, ay1, dx, dy, k) {   // 그림 판 [ax0,ax1)×[ay0,ay1) → G 의 (dx,dy) 에 배율 k 로
    const A = T.art; for (const t of A.tiles) { const a0 = Math.max(ax0, t.x0), a1 = Math.min(ax1, t.x1), b0 = Math.max(ay0, t.y0), b1 = Math.min(ay1, t.y1); if (a1 <= a0 || b1 <= b0) continue;
      G.drawImage(t.img, (a0 - t.ox) * t.k, (b0 - t.oy) * t.k, (a1 - a0) * t.k, (b1 - b0) * t.k, dx + (a0 - ax0) * k, dy + (b0 - ay0) * k, (a1 - a0) * k, (b1 - b0) * k); }
  }
  function stRockCover(T, r, WS, tt) {   // [x0, x1, 수면 y, 둥근 깊이]
    const wv = C.FLOE_ART.waterWave, sc = T.sc, D = WS.depth ?? 3.2, top = r[2] - r[3] * 1.2 - (WS.lap ?? 4), bot = r[2] + r[3] * D, X0 = stX(T, r[0]), Y0 = stY(T, top);
    if (X0 > W || stX(T, r[1]) < 0 || Y0 > H || stY(T, bot) < 0) return;
    const k = sc * DPR, pw = Math.ceil((r[1] - r[0]) * k), ph = Math.ceil((bot - top) * k); if (pw < 2 || ph < 2) return;
    if (stRockCv.width < pw || stRockCv.height < ph) { stRockCv.width = Math.max(stRockCv.width, pw); stRockCv.height = Math.max(stRockCv.height, ph); }
    const G = stRockG; G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'source-over'; G.globalAlpha = 1; G.clearRect(0, 0, pw, ph); G.imageSmoothingEnabled = true;
    G.save(); G.translate(0, ph); G.scale(1, -1); stArtBlit(G, T, r[0], bot, r[1], bot + (bot - top), 0, -ph, k); G.restore();   // 바로 아래 물을 아랫선에서 거울처럼 뒤집어 올림 (아랫선에서 이음매 없음)
    const A = WS.cover ?? 0.92, fe = r[3] * (WS.feather ?? 0.7), cw = 3;   // 덮는 진하기 · 수면선 위아래 부드러운 폭
    const g1 = G.createLinearGradient(0, 0, 0, 1); g1.addColorStop(0, 'rgba(0,0,0,1)'); g1.addColorStop(1, `rgba(0,0,0,${1 - A})`);   // 지울 양 (1 = 덮지 않음): 수면선 위 → 바로 아래에서 다 덮음
    const g2 = G.createLinearGradient(0, 0, 0, 1); g2.addColorStop(0, `rgba(0,0,0,${1 - A})`); g2.addColorStop(0.4, `rgba(0,0,0,${1 - A})`); g2.addColorStop(1, 'rgba(0,0,0,1)');   // 아래로 가며 그림의 물로 이어짐
    G.globalCompositeOperation = 'destination-out';
    for (let sx = 0; sx < pw; sx += cw) { const x = r[0] + (sx + cw / 2) / k, xn = (x - r[0]) / (r[1] - r[0]) * 2 - 1, env = Math.sqrt(Math.max(0, 1 - xn * xn)), e = smooth(-1, -0.7, xn) * (1 - smooth(0.7, 1, xn));
      const wave = (Math.sin(xn * wv.freq[0] * Math.PI + tt * wv.speed[0]) * 0.6 + Math.sin(xn * wv.freq[1] * Math.PI - tt * wv.speed[1]) * 0.4) * wv.amp, lap = Math.sin(tt * wv.lapSpeed + r[0] * 0.01 + xn * 1.3) * (WS.lap ?? 4);
      const ya = r[2] + r[3] * (env + wave * (0.35 + 0.65 * env)) - lap * env, y0 = (ya - fe - top) * k, ym = (ya + fe * 0.5 - top) * k, y1 = ph;   // 둥근 수면선 (빙하 앞쪽 호) · 파도가 찰랑이며 오르내림
      G.globalAlpha = 1; G.setTransform(1, 0, 0, 1, 0, 0); G.fillStyle = '#000'; if (y0 > 0) G.fillRect(sx, 0, cw, Math.ceil(y0));
      G.setTransform(cw, 0, 0, ym - y0, sx, y0); G.fillStyle = g1; G.fillRect(0, 0, 1, 1); G.setTransform(cw, 0, 0, y1 - ym, sx, ym); G.fillStyle = g2; G.fillRect(0, 0, 1, 1);
      if (e < 1) { G.setTransform(1, 0, 0, 1, 0, 0); G.globalAlpha = 1 - e; G.fillStyle = '#000'; G.fillRect(sx, Math.max(0, Math.floor(y0)), cw, ph); } }   // 바위 양끝은 덮지 않게
    G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'source-over'; G.globalAlpha = 1;
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(stRockCv, 0, 0, pw, ph, Math.round(X0 * DPR), Math.round(Y0 * DPR), pw, ph); ctx.restore();
  }
  function stDrawGlints(T) {   // 수면 효과 (사용자 표시 선): 선을 따라 은은한 빛이 천천히 흐르며 반짝 (바다 수면처럼)
    const G = T.cfg.surf; if (!G || T.phase === 'rise') return;   /* 물속에서는 수면 반짝 줄 없음 (하얀 선으로 보여서) */ const RK = T.cfg.wash && T.cfg.wash.rocks, col = STY.water.line.join(','), tt = S.time, sc = T.sc;
    ctx.save(); ctx.globalCompositeOperation = 'screen'; ctx.lineCap = 'round';
    for (const L of G.lines) { for (let i = 1; i < L.length; i++) { const a = L[i - 1], b = L[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]), n = Math.max(1, Math.round(len / G.step));
        for (let k = 0; k < n; k++) { const u = (k + 0.5) / n, x = lerp(a[0], b[0], u), y = lerp(a[1], b[1], u), ph = x * 0.031 + y * 0.017, f = 0.5 + 0.5 * Math.sin(tt * G.speed + ph * 6.3), al = G.alpha * Math.pow(f, 3);
          if (al < 0.01 || (RK && RK.some((q) => x > q[0] - 20 && x < q[1] + 20))) continue; const sx = stX(T, x), sy = stY(T, y), hw = G.len * sc * (0.5 + 0.5 * f), dx = (b[0] - a[0]) / len, dy = (b[1] - a[1]) / len;
          const gr = ctx.createLinearGradient(sx - dx * hw, sy - dy * hw, sx + dx * hw, sy + dy * hw); gr.addColorStop(0, `rgba(${col},0)`); gr.addColorStop(0.5, `rgba(${col},${al})`); gr.addColorStop(1, `rgba(${col},0)`);
          ctx.strokeStyle = gr; ctx.lineWidth = Math.max(1, G.width * sc); ctx.beginPath(); ctx.moveTo(sx - dx * hw, sy - dy * hw); ctx.lineTo(sx + dx * hw, sy + dy * hw); ctx.stroke(); } } }
    ctx.restore();
  }
  function stDrawWater(T, wy, under) {   // 수면: 반짝이는 가는 물결 줄 + 파문 (under = 수면 아래 그리기 전)
    const WT = STY.water, sc = T.sc, ys = stY(T, wy), col = WT.line.join(','), tt = S.time;
    if (ys < -20 || ys > H + 20) return;
    ctx.save(); ctx.lineCap = 'round';
    for (let i = 0; i < WT.shimmer; i++) {
      const yy = ys + (i - 1) * 4 * sc * (1 + i * 0.6), a = 0.22 * (1 - i / WT.shimmer), ph = i * 1.7 + tt * (0.6 + i * 0.15);
      ctx.strokeStyle = `rgba(${col},${a})`; ctx.lineWidth = Math.max(0.6, (1.6 - i * 0.2) * sc * 0.5); ctx.beginPath();
      for (let x = -10, j = 0; x <= W + 10; x += 14, j++) { const y = yy + Math.sin(x * 0.02 / Math.max(0.5, sc) + ph) * 1.6 * sc + Math.sin(x * 0.051 - ph * 1.3) * 0.8 * sc;
        if (Math.sin(x * 0.013 + ph * 0.7 + i) < -0.3) { ctx.moveTo(x, y); continue; } j ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
      ctx.stroke(); }
    for (const r of T.rips) { if (r.t < 0) continue; const u2 = r.t / r.life, rr = r.r * T.cfg.penPx * (1 - Math.pow(1 - u2, 2.5)) * sc;
      ctx.globalAlpha = (WT.ripAlpha ?? 0.2) * (1 - u2) * (1 - u2); if (rr > 1) ctx.drawImage(getRingSprite(), stX(T, r.x) - rr, ys - rr * 0.18, rr * 2, rr * 0.36); }   // 바다 물결처럼 번지는 부드러운 고리 (선 없이)
    ctx.restore(); ctx.globalAlpha = 1;
  }
  const penBlurS = document.createElement('canvas'), penBlurB = document.createElement('canvas');
  function stDrawPen(T, waterY, alpha) {   // 펭귄: 한 번 그려 두고 (회전) → 물 위는 그대로, 물속은 옅고 푸르게
    const u = (T.cfg ? T.cfg.penPx * T.sc : T.u) * (T.grow || 1), v = penguinView(), px = stX(T, T.x), py = stY(T, T.y - (waterY == null ? T.lift || 0 : 0) + (T.phase === 'rise' ? T.bobY || 0 : 0)), cw = Math.ceil(u * 3.2), pw = Math.ceil(cw * DPR);
    { const SHc = STY.shadow; if (SHc && waterY == null && T.cfg && (T.phase === 'walk' || T.phase === 'ledge' || T.phase === 'rock' || T.phase === 'finale' || T.phase === 'peach') && (alpha == null || alpha > 0.5)) {   /* 바닥 그림자: 빙하·모래 위와 같은 번지는 원판 (뛰면 작고 옅게) */
        const lift = (T.lift || 0) / T.cfg.penPx, kk = 1 + C.SHADOW_BLUR.ratio / 2, f = clamp(1 - lift * 0.35, 0.55, 1), rx = u * SHc.r * kk * f, ry = rx * SHc.flat, gx = px, gy = stY(T, T.y) + u * (SHc.dy || 0);
        ctx.save(); ctx.translate(gx, gy); if (T.phase === 'walk' && T.scene === 'island' && T.cfg.path) { const q = stPathAt(T.cfg.path, T.s || 0); if (Math.abs(q.tx) > 0.05) ctx.rotate(clamp(Math.atan(q.ty / q.tx), -0.7, 0.7)); }
        ctx.globalAlpha = (T.scene === 'cave' ? SHc.caveAlpha : SHc.alpha) * f; ctx.drawImage(getSoftDisc(), -rx, -ry, rx * 2, ry * 2); ctx.restore(); ctx.globalAlpha = 1; } }
    fitCv(cavePenCv, pw, pw); const G = cavePenG; G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'source-over'; G.globalAlpha = 1; G.clearRect(0, 0, pw, pw);
    G.setTransform(DPR, 0, 0, DPR, cw / 2 * DPR, cw / 2 * DPR); G.rotate(T.rot || 0); G.translate(0, u * 0.45); { const PF = stPeachFrame(T); if (PF) { const U = u * C.PENGUIN_ART.scale * (STY.peachArt.scale || 1); if (!PF.fall && T.dir > 0) G.scale(-1, 1); if (PF.swim) G.rotate(STY.peachArt.swimRot || 0); if (PF.fall) G.translate(0, -u * 0.45); G.imageSmoothingEnabled = true; G.drawImage(PF.img, PF.r[0], PF.r[1], PF.r[2], PF.r[3], -PF.ox * U, -PF.oy * U + (PF.fall ? 0 : (STY.peachArt.foot || 0) * U), PF.w * U, PF.h * U); } else drawPenguinFigure(G, u, v, 'above', null); }   /* 변신 뒤·굴에 떨어질 때는 새 그림 컷 (왼쪽을 보는 그림 → 오른쪽으로 갈 땐 뒤집음) */ G.setTransform(1, 0, 0, 1, 0, 0);
    if (T.glow > 0.01) { G.globalCompositeOperation = 'source-atop'; G.fillStyle = `rgba(${STY.island.peach.glow.join(',')},${0.55 * T.glow})`; G.fillRect(0, 0, pw, pw); G.globalCompositeOperation = 'source-over'; }
    const ox = px - cw / 2, oy = py - u * 0.45 - cw / 2;
    if (waterY == null && T.lift > 0.5 && STY.float) { const gy = stY(T, T.y), k = clamp(1 - T.lift / (T.cfg.penPx * 2), 0.3, 1), rx = u * 0.42 * k, gr = ctx.createRadialGradient(px, gy, 0, px, gy, rx);   // 떠 있을 때 땅에 옅은 그림자
      gr.addColorStop(0, `rgba(40,30,60,${STY.float.shadow * k})`); gr.addColorStop(1, 'rgba(40,30,60,0)'); ctx.save(); ctx.translate(px, gy); ctx.scale(1, 0.28); ctx.translate(-px, -gy); ctx.fillStyle = gr; ctx.fillRect(px - rx, gy - rx, rx * 2, rx * 2); ctx.restore(); }
    if (T.glow > 0.01) { const r = u * (1.1 + 0.4 * T.glow), gr = ctx.createRadialGradient(px, py - u * 0.5, 0, px, py - u * 0.5, r); gr.addColorStop(0, `rgba(255,230,240,${0.5 * T.glow})`); gr.addColorStop(1, 'rgba(255,230,240,0)'); ctx.fillStyle = gr; ctx.fillRect(px - r, py - u * 0.5 - r, r * 2, r * 2); }
    if (waterY == null) { ctx.globalAlpha = alpha ?? 1; ctx.drawImage(cavePenCv, 0, 0, pw, pw, ox, oy, cw, cw); ctx.globalAlpha = 1; return; }
    const WLp = T.peachForm && STY.peachArt.waterline, ys = stY(T, waterY), rw = u * (WLp ? WLp.rw : 0.62), bl = u * (WLp ? WLp.bl : 0.13);   /* 변신 펭귄: 사용자 그림(IMG_6633)처럼 몸 아래쪽을 길게 가로지르는 완만한 수면선 */   // 둥근 수면선: 몸 둘레로 앞쪽이 아래로 둥글게 (바다처럼)
    const arc = (g, below) => { g.beginPath(); g.moveTo(-10, ys); g.lineTo(px - rw, ys); g.ellipse(px, ys, rw, bl, 0, Math.PI, 0, true); g.lineTo(W + 10, ys); if (below) { g.lineTo(W + 10, H + 10); g.lineTo(-10, H + 10); } else { g.lineTo(W + 10, -10); g.lineTo(-10, -10); } g.closePath(); };
    const RB = STY.water.reflectBlur ?? 0.22, rsrc = RB > 0 ? (() => { const bw = Math.max(2, Math.round(pw * RB)); fitCv(penBlurS, bw, bw); const a = penBlurS.getContext('2d'); a.setTransform(1, 0, 0, 1, 0, 0); a.clearRect(0, 0, bw, bw); a.imageSmoothingEnabled = true; a.drawImage(cavePenCv, 0, 0, pw, pw, 0, 0, bw, bw); fitCv(penBlurB, pw, pw); const b2 = penBlurB.getContext('2d'); b2.setTransform(1, 0, 0, 1, 0, 0); b2.clearRect(0, 0, pw, pw); b2.imageSmoothingEnabled = true; b2.drawImage(penBlurS, 0, 0, bw, bw, 0, 0, pw, pw); return penBlurB; })() : cavePenCv;   /* 비친 모습은 흐리게 (줄였다 키움): 수면에 잘린 발 끝이 또렷하게 보이지 않게 */
    { const RA = STY.water.reflect ?? 0.22, rh = u * 0.9, NB = 8;   /* 수면에 비친 모습 (바다처럼): 몸보다 먼저, 둥근 수면선 아래에만 그려서 몸을 뚫고 비치지 않게 · 아래로 갈수록 옅게 */
      for (let i = 0; i < NB; i++) { const y0 = Math.round((ys + rh * i / NB) * DPR) / DPR, y1 = Math.round((ys + rh * (i + 1) / NB) * DPR) / DPR; ctx.save(); arc(ctx, true); ctx.clip(); ctx.beginPath(); ctx.rect(-10, i ? y0 : y0 - u, W + 20, y1 - (i ? y0 : y0 - u)); ctx.clip();   /* 띠 경계를 장치 픽셀에 맞춰 겹치거나 벌어지지 않게 (가로 줄 안 보이게) */ ctx.translate(0, 2 * ys); ctx.scale(1, -1); ctx.globalAlpha = RA * (1 - i / NB); ctx.drawImage(rsrc, 0, 0, pw, pw, ox, oy, cw, cw); ctx.restore(); }
      ctx.globalAlpha = 1; }
    ctx.save(); arc(ctx, false); ctx.clip(); ctx.drawImage(cavePenCv, 0, 0, pw, pw, ox, oy, cw, cw); ctx.restore();
    /* 바다처럼: 물속 몸은 안 보이고(깊은 물), 몸 둘레 물 고리 없음 (swimRingAlpha 0) */
  }
  function stDrawFx(T) {
    const sc = T.sc, col = STY.water.line.join(',');
    if (T.pfx && T.pfx.length) { const spr = puffSpr(), P0 = T.cfg.penPx * T.sc; ctx.save();
      for (const q of T.pfx) { const u = q.t / q.life, x = stX(T, q.x), y = stY(T, q.y);
        if (q.dot) { const r = Math.max(1, q.r * T.sc) * 2.4; ctx.globalAlpha = 0.75 * (1 - u) * Math.min(1, q.t * 14); ctx.drawImage(spr, x - r, y - r, r * 2, r * 2); continue; }
        const rw = P0 * (0.6 + 1.0 * u), rh = P0 * (0.2 + 0.14 * u); ctx.globalAlpha = 0.75 * q.k * (1 - u) * (1 - u) * Math.min(1, q.t * 12);   // 밀리는 쪽에 비스듬히 번지는 하얀 그라데이션 물결 (선 없음)
        ctx.save(); ctx.translate(x - P0 * 0.25 * u, y - P0 * 0.42 * u); ctx.rotate(-0.52); ctx.drawImage(spr, -rw, -rh, rw * 2, rh * 2); ctx.restore(); }
      ctx.restore(); ctx.globalAlpha = 1; }
    if (T.ss || T.sd) { const SD = C.SPLASH_DROPS, K = stK(T), FL = STY.seaFlat ?? 0.3, col = SD.color.join(','), Pp = (x, y0, d, z) => [stX(T, x), stY(T, y0 + (d * FL - z) * K)];   // 바다 dropItems 그대로 (물 왕관 막 + 방울)
      for (const q of T.ss || []) { const SH = SD.sheet, u = q.t / SH.life, hgt = SH.height * q.k * Math.sin(Math.PI * Math.min(1, u * 1.1)), rad = lerp(SH.radius[0], SH.radius[1], Math.sqrt(u)) * (0.7 + 0.3 * q.k), n = SH.points, Bs = [], Ts = [];
        for (let i = 0; i <= n; i++) { const a = i / n * Math.PI * 2 + q.ph, j = 0.55 + 0.45 * Math.abs(Math.sin(a * 2.5 + q.ph * 3) * Math.cos(a * 4.1 - q.ph)), ro = rad * (1 + SH.lean * u);
          Bs.push(Pp(q.x + Math.cos(a) * rad * K, q.y0, Math.sin(a) * rad * 0.8, 0)); Ts.push(Pp(q.x + Math.cos(a) * ro * K, q.y0, Math.sin(a) * ro * 0.8, hgt * j)); }
        const fade = (1 - u) * (1 - u); ctx.fillStyle = `rgb(${col})`; ctx.globalAlpha = SH.alpha * fade;
        for (let i = 0; i < n; i++) { ctx.beginPath(); ctx.moveTo(Bs[i][0], Bs[i][1]); ctx.lineTo(Bs[i + 1][0], Bs[i + 1][1]); ctx.lineTo(Ts[i + 1][0], Ts[i + 1][1]); ctx.lineTo(Ts[i][0], Ts[i][1]); ctx.closePath(); ctx.fill(); }
        ctx.strokeStyle = `rgb(${col})`; ctx.globalAlpha = SH.rimAlpha * fade; ctx.lineWidth = Math.max(0.7, SH.width * K * T.sc); ctx.lineJoin = 'round'; ctx.beginPath(); Ts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.stroke(); }
      ctx.fillStyle = `rgb(${col})`;
      for (const q of T.sd || []) { const [sx, sy] = Pp(q.x, q.y0, q.d, q.z), r = Math.max(SD.minPx || 0.6, q.size * K * T.sc);
        ctx.globalAlpha = SD.alpha * Math.min(1, q.t * 20); ctx.beginPath(); ctx.ellipse(sx, sy, r, r * (1 + Math.min(1.2, Math.abs(q.vz) * 0.15)), 0, 0, Math.PI * 2); ctx.fill();
        if (q.big && SD.highlight && r > 1.4) { ctx.fillStyle = '#ffffff'; ctx.globalAlpha = SD.highlight * SD.alpha * Math.min(1, q.t * 20); ctx.beginPath(); ctx.arc(sx - r * 0.3, sy - r * 0.3, r * 0.35, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = `rgb(${col})`; } }
      ctx.globalAlpha = 1; }
    { const DC = STY.water.drop || { color: C.SPLASH_DROPS.color, alpha: C.SPLASH_DROPS.alpha }; ctx.fillStyle = `rgba(${DC.color.join(',')},${DC.alpha})`; } for (const d of T.drops) { ctx.beginPath(); ctx.arc(stX(T, d.x), stY(T, d.y), Math.max(0.8, d.r * sc), 0, Math.PI * 2); ctx.fill(); }
    ctx.lineWidth = 1; for (const b of T.bubbles) { const a = 0.6 * (1 - b.t / b.life), bx = stX(T, b.x), by = stY(T, b.y), rr = Math.max(1, b.r * sc * 0.6) * 3.2; ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = a * 0.35; ctx.drawImage(bubbleGlow(), bx - rr, by - rr, rr * 2, rr * 2); ctx.restore(); ctx.globalAlpha = 1; /* 살짝 빛남 */ ctx.strokeStyle = `rgba(220,245,255,${a})`; ctx.fillStyle = `rgba(220,245,255,${a * 0.25})`; ctx.beginPath(); ctx.arc(bx, by, Math.max(0.8, b.r * sc * 0.6), 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }   // 거품 작게
    for (const q of T.sparks) { const a = 1 - q.t / q.life; ctx.fillStyle = `rgba(255,235,245,${a})`; ctx.beginPath(); ctx.arc(stX(T, q.x), stY(T, q.y), Math.max(1, 0.035 * T.cfg.penPx * sc), 0, Math.PI * 2); ctx.fill(); }
  }
  function drawStory() {
    const T = S.story;
    if (T.scene !== 'fall' && !T.art) { if (stSnapCv.width > 1) { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(stSnapCv, 0, 0); ctx.restore(); } else { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); } return; }   // 다음 장면 그림이 아직이면 앞 화면 그대로
    if (T.scene === 'fall' && STY.fall.art && storyArt(STY.fall.art)) {   /* <1> 굴 속 그림 (IMG_6543): 아래 푸른 빛(동굴) 쪽으로 빨려 들어가듯 점점 가까워지고, 펭귄은 작아지며 그 빛 속으로 떨어짐 */
      const FL = STY.fall, A = storyArt(FL.art), k = clamp(T.t / FL.time, 0, 1), e = k * k * (3 - 2 * k), z = lerp(FL.zoom[0], FL.zoom[1], k * k), Sc = Math.max(W / A.w, H / A.h) * z, hx = FL.center[0], hy = FL.center[1];
      const nx = W / 2 + (hx - A.w / 2) * Sc / z, ny = H / 2 + (hy - A.h / 2) * Sc / z;   // 처음: 화면을 꽉 채운 그림에서 빛이 있는 자리 → 끝: 화면 가운데
      const px = clamp(lerp(nx, W / 2, e), W - (A.w - hx) * Sc, hx * Sc), py = clamp(lerp(ny, H * 0.5, e), H - (A.h - hy) * Sc, hy * Sc);   // 그림 밖이 보이지 않게
      ctx.fillStyle = '#0a0a1c'; ctx.fillRect(0, 0, W, H); ctx.imageSmoothingEnabled = true;
      { const SH = FL.shake || { amp: 0.006, rot: 0.006, bleed: [1.018, 1.04], bleedA: 0.22 }, Wm = Math.max(W, H), tt = T.t, sx = (Math.sin(tt * 9.1) * 0.6 + Math.sin(tt * 14.3 + 1.3) * 0.4) * SH.amp * Wm, sy = (Math.sin(tt * 10.7 + 0.7) * 0.6 + Math.sin(tt * 16.9) * 0.4) * SH.amp * Wm, rt = Math.sin(tt * 7.3) * SH.rot;   /* 빠질 때 배경이 흔들흔들 + 살짝 번짐 (커진 잔상 겹) */
        const pit = (m, al) => { ctx.globalAlpha = al; for (const t of A.tiles) { const x = (t.ox - hx) * Sc * m, y = (t.oy - hy) * Sc * m; ctx.drawImage(t.img, x, y, t.img.width / t.k * Sc * m, t.img.height / t.k * Sc * m); } };
        ctx.save(); ctx.translate(px + sx, py + sy); ctx.rotate(rt); pit(1, 1); for (const m of SH.bleed) pit(m, SH.bleedA); ctx.restore(); ctx.globalAlpha = 1; }
      { const r = Math.max(W, H) * (0.12 + 0.9 * k * k), gr = ctx.createRadialGradient(px, py, 0, px, py, r), ga = FL.glow * k * k; const gc = FL.glowColor || [[120, 200, 255], [60, 120, 235]]; gr.addColorStop(0, `rgba(${gc[0].join(',')},${ga})`); gr.addColorStop(0.5, `rgba(${gc[1].join(',')},${ga * 0.55})`); gr.addColorStop(1, `rgba(${gc[1].join(',')},0)`); ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H); }   // 가까워질수록 푸른 빛이 번져 동굴로 이어짐
      { const PF = FL.pen, ks = Math.pow(k, PF.ease), ax = W * STY.camera.anchor[0], ay = H * STY.camera.anchor[1], sx = lerp(W * PF.from[0], px, ks), sy = lerp(H * PF.from[1], py, ks);   // 펭귄: 빙글 돌며 작아져 빛 속으로
        T.grow = lerp(PF.size[0], PF.size[1], ks); T.sc = 1; T.cx = 0; T.cy = 0; T.x = sx - ax; T.y = sy - ay + T.u * T.grow * 0.45; T.rot = T.t * PF.spin; S.bur.pose = 6; stDrawPen(T, null, (1 - smooth(0.82, 1, k)) * smooth(0, 0.08, k)); }
      stDrawSnap(T); return;
    }
    if (T.scene === 'fall') {   // <1> (그림이 아직 준비 안 됐을 때) 어둠 속 빛줄기가 위로 스쳐 지나감 + 가운데 분홍 빛
      ctx.fillStyle = '#050309'; ctx.fillRect(0, 0, W, H);
      const tt = S.time, k = T.scene === 'fall' ? clamp(T.t / STY.fall.time, 0, 1) : 1, cx = W / 2, cy = H * 0.55, r0 = Math.max(W, H) * 0.6;
      const gr = ctx.createRadialGradient(cx, cy, 0, cx, cy, r0); gr.addColorStop(0, `rgba(255,170,215,${0.25 + 0.3 * k})`); gr.addColorStop(0.35, 'rgba(120,90,200,0.18)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);
      ctx.lineCap = 'round'; const r = rng(77);
      for (let i = 0; i < STY.fall.streaks; i++) { const a = r() * Math.PI * 2, d0 = r(), sp = lerp(0.6, 1.4, r()), d = ((d0 + tt * sp * 0.9) % 1), rr = Math.pow(d, 2) * r0, len = (0.05 + d * 0.25) * r0;
        ctx.strokeStyle = r() < 0.3 ? `rgba(255,190,225,${0.6 * d})` : `rgba(190,200,255,${0.5 * d})`; ctx.lineWidth = Math.max(0.6, d * 2.4); ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); ctx.lineTo(cx + Math.cos(a) * (rr + len), cy + Math.sin(a) * (rr + len)); ctx.stroke(); }
      stDrawSnap(T); return;
    }
    stDrawBg(T); stDrawFalls(T);
    if (T.scene === 'island' && T.cfg.rise && T.cfg.rise.rays && (T.phase === 'rise' || T.rayK > 0.01)) { const ys = stY(T, T.cfg.water), A = T.cfg.rise.rays, R0 = T.cfg.rise; T.rayK = T.phase === 'rise' ? 1 - smooth(0.2, 1, clamp((R0.y - T.y) / (R0.y - T.cfg.water), 0, 1)) : Math.max(0, (T.rayK || 0) - 0.05); if (ys < H && T.rayK > 0.01) {   /* 올라갈수록 연해지고 물 위에선 안 보임 */ const spr = raySpr(), sx = stX(T, A.sun[0]), sy = stY(T, A.sun[1]), y0 = Math.max(ys, -H), len = Math.hypot(W, H) * 1.3;   // 물속 빛: 수면 위 해 한 점에서 부채꼴로 퍼지는 빛살 (사진처럼)
      ctx.save(); ctx.beginPath(); ctx.rect(0, Math.max(0, ys), W, H); ctx.clip(); ctx.globalCompositeOperation = 'screen';
      const tt = S.time, SW = A.sway ?? 0.05, FK = A.flicker ?? 0.35;   // 일렁임: 빛살이 천천히 흔들리고 · 폭이 숨쉬고 · 밝기가 물결처럼 깜빡
      for (let i = 0; i < A.count; i++) { const ph = i * 2.39, a = Math.PI / 2 + ((i + 0.5) / A.count - 0.5) * A.spread + Math.sin(tt * 0.06 + ph) * 0.03 + Math.sin(tt * 0.55 + ph * 1.3) * SW * (0.6 + 0.4 * Math.sin(tt * 0.23 + ph)), wd = len * A.width * (0.6 + 0.4 * Math.sin(ph * 3.1) ** 2) * (1 + 0.18 * Math.sin(tt * 0.8 + ph * 2.1)), al = A.alpha * (0.45 + 0.55 * (0.5 + 0.5 * Math.sin(tt * 0.4 + ph * 1.7))) * (1 - FK + FK * (0.5 + 0.5 * Math.sin(tt * 1.7 + ph * 2.3) * Math.sin(tt * 0.9 + ph)));
        ctx.globalAlpha = al * T.rayK; ctx.save(); ctx.translate(sx, sy); ctx.rotate(a - Math.PI / 2);
        { const q = RAYP[i % RAYP.length], N = A.slices ?? 12, D = (A.distort ?? 0.6) * wd, rs = 0.25, ow = Math.ceil((wd + D * 2.2) * rs) + 2, oh = Math.ceil(len * rs), ph2 = spr.height / N, sh = oh / N;   // 물결처럼 일그러짐: 빛살을 조각으로 나눠 조각마다 좌우로 다르게 (빛살마다 속도·위상이 달라 불규칙). 작은 보조 캔버스에 이어 붙여 이음매 없이
          if (rayWarpCv.width < ow || rayWarpCv.height < oh) { rayWarpCv.width = Math.max(rayWarpCv.width, ow); rayWarpCv.height = Math.max(rayWarpCv.height, oh); } const G = rayWarpG; G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'source-over'; G.globalAlpha = 1; G.clearRect(0, 0, Math.min(rayWarpCv.width, ow + 4), Math.min(rayWarpCv.height, oh + 4)); G.imageSmoothingEnabled = true;   /* 가장자리 바깥도 지움 (이전 빛살 흔적이 선으로 비치지 않게) */
          for (let k = 0; k < N; k++) { const u = (k + 0.5) / N, dx = D * Math.pow(u, 0.7) * (Math.sin(tt * q[0] + u * q[1] + q[2]) * 0.6 + Math.sin(tt * q[3] - u * q[4] + q[5]) * 0.4);
            const ya = Math.round(k * sh), yb = Math.round((k + 1) * sh); if (yb > ya) G.drawImage(spr, 0, ya / oh * spr.height, spr.width, (yb - ya) / oh * spr.height, (ow - wd * rs) / 2 + dx * rs, ya, wd * rs, yb - ya); }   // 조각이 겹치거나 벌어지지 않게 정수 줄 경계 (가로 줄이 비치지 않게)
          ctx.drawImage(rayWarpCv, 0, 0, ow, oh, -ow / rs / 2, 0, ow / rs, len); }
        ctx.restore(); }
      const gr = ctx.createRadialGradient(sx, Math.max(ys, sy), 0, sx, Math.max(ys, sy), H * A.glow); gr.addColorStop(0, 'rgba(235,250,255,0.55)'); gr.addColorStop(0.35, 'rgba(190,235,255,0.18)'); gr.addColorStop(1, 'rgba(190,235,255,0)');   // 해 아래 수면 쪽 밝은 빛
      ctx.globalAlpha = T.rayK; ctx.fillStyle = gr; ctx.fillRect(0, Math.max(0, ys), W, H);
      if (A.caustic) { const CA = A.caustic, spr = bubbleGlow(), n = CA.count, dep = CA.depth * T.cfg.penPx * T.sc;   // 수면 바로 아래 일렁이는 빛 무늬 (물결에 비친 햇빛)
        for (let i = 0; i < n; i++) { const ph = i * 1.93, u = ((i + 0.5) / n + Math.sin(tt * 0.21 + ph) * 0.04 + tt * 0.004) % 1, x = u * (W + 200) - 100, y = Math.max(ys, 0) + dep * (0.15 + 0.85 * ((i * 0.618) % 1)) + Math.sin(tt * 0.7 + ph) * dep * 0.08;
          const k = 0.5 + 0.5 * Math.sin(tt * 1.3 + ph * 2.7) * Math.sin(tt * 0.83 + ph), rw = CA.size * T.cfg.penPx * T.sc * (0.7 + 0.6 * k), rh = rw * 0.22;
          ctx.globalAlpha = T.rayK * CA.alpha * k * (1 - (y - ys) / (dep * 1.2)); ctx.drawImage(spr, x - rw, y - rh, rw * 2, rh * 2); } }
      ctx.restore(); ctx.globalAlpha = 1; } }
    const wy = T.scene === 'cave' ? T.cfg.water : T.scene === 'island' ? T.cfg.water : null;
    stDrawGlints(T); stDrawWash(T);
    if (wy != null) stDrawWater(T, wy);
    { const ps = T.scene === 'island' ? peachSpr() : null, PA = window.STORY_ART && window.STORY_ART.peach;   // 복숭아 (사용자 그림): 매달린 채 → 떨어짐 → 먹으면 작아짐
      if (ps && !T.peachDone && (!T.peach || T.peach.s > 0.02)) { const P1 = T.peach, cx = P1 ? P1.x : PA.ox + PA.w / 2, cy = P1 ? P1.y : PA.oy + PA.h / 2, s2 = (P1 ? P1.s * (P1.sz || 1) : 1) * T.sc * (T.cfg.peach.size || 1);   // size: 복숭아 크기 (매달림·떨어짐 같게)
        if (P1 && P1.st === 'wait') { const b = 0.5 + 0.5 * Math.sin(S.time * Math.PI * 2 * 1.2), x = stX(T, cx), y = stY(T, cy), r = PA.w * s2 * (1.1 + 0.5 * b);   // 깜빡이는 빛: 터치하라고
          const gr = ctx.createRadialGradient(x, y, 0, x, y, r); const GK = T.cfg.peach.glowK ?? 1.3; gr.addColorStop(0, `rgba(255,236,200,${Math.min(1, (0.55 + 0.35 * b) * GK)})`); gr.addColorStop(0.5, `rgba(255,190,200,${Math.min(1, (0.25 + 0.25 * b) * GK)})`); gr.addColorStop(1, 'rgba(255,190,200,0)'); ctx.fillStyle = gr; ctx.fillRect(x - r, y - r, r * 2, r * 2);
          ctx.strokeStyle = `rgba(255,245,235,${0.6 * (1 - b)})`; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(x, y, PA.w * s2 * (0.7 + 0.9 * b), 0, Math.PI * 2); ctx.stroke(); }
        if (P1 && P1.st === 'fall') { const GK = T.cfg.peach.glowK ?? 1.3, b = 0.5 + 0.5 * Math.sin(S.time * Math.PI * 2 * 1.2), x = stX(T, cx), y = stY(T, cy), r = PA.w * s2 * (1.1 + 0.5 * b);   /* 떨어지는 동안에도 은은한 빛 (기다릴 때와 같은 빛, 조금 더 진하게) */
          const gr = ctx.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, `rgba(255,236,200,${Math.min(1, (0.55 + 0.35 * b) * GK)})`); gr.addColorStop(0.5, `rgba(255,190,200,${Math.min(1, (0.25 + 0.25 * b) * GK)})`); gr.addColorStop(1, 'rgba(255,190,200,0)'); ctx.fillStyle = gr; ctx.fillRect(x - r, y - r, r * 2, r * 2); }
        ctx.save(); ctx.translate(stX(T, cx), stY(T, cy)); ctx.rotate(P1 ? P1.rot || 0 : 0); ctx.drawImage(ps, -PA.w / 2 * s2, -PA.h / 2 * s2, PA.w * s2, PA.h * s2); ctx.restore(); } }
    stDrawTrail(T); stDrawDrips(T); stDrawFireflies(T);   // 종유석 물방울 · 반딧불이: 물속 층 (펭귄 아래)
    const inWater = (T.scene === 'cave' || T.scene === 'island') && (T.phase === 'swim' || T.phase === 'drop');
    stDrawPen(T, inWater ? wy : null, (T.phase === 'under' || T.phase === 'dive' || T.phase === 'hole' || T.phase === 'rise' ? 0.8 : 1) * (T.penA ?? 1));   // 동굴 물속은 살짝 옅게
    stDrawFront(T);
    stDrawFx(T);
    if (T.burst) { const BU = T.cfg.peach.burst || { life: 1.4, rays: 14, len: 3.2, alpha: 0.9 }, u = T.burst.t / BU.life, u0 = Math.min(1, T.burst.t / 0.12), px = stX(T, T.x), py = stY(T, T.y - T.cfg.penPx * 0.5), P0 = T.cfg.penPx * T.sc, fade = 1 - smooth(0.15, 1, u);   /* 변신 빛 '팟': 섬광 → 빛살이 뻗어 나가며 사라짐 */
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      { const r = P0 * (0.6 + 2.6 * Math.pow(u, 0.5)), gr = ctx.createRadialGradient(px, py, 0, px, py, r); gr.addColorStop(0, `rgba(255,250,236,${BU.alpha * u0 * fade})`); gr.addColorStop(0.3, `rgba(255,214,226,${BU.alpha * 0.55 * u0 * fade})`); gr.addColorStop(1, 'rgba(255,200,215,0)'); ctx.fillStyle = gr; ctx.fillRect(px - r, py - r, r * 2, r * 2); }
      { const r2 = P0 * (1.2 + 3.4 * Math.pow(u, 0.6)), g2 = ctx.createRadialGradient(px, py, r2 * 0.25, px, py, r2); g2.addColorStop(0, `rgba(255,228,236,${BU.alpha * 0.35 * u0 * fade})`); g2.addColorStop(0.55, `rgba(255,214,230,${BU.alpha * 0.14 * u0 * fade})`); g2.addColorStop(1, 'rgba(255,210,225,0)'); ctx.fillStyle = g2; ctx.fillRect(px - r2, py - r2, r2 * 2, r2 * 2); }   /* 선 없이 부드러운 빛 번짐 두 겹 (퍼지며 사라짐) */
      ctx.restore(); ctx.globalAlpha = 1; }
    if (T.credit > 0) {   // 마지막 제목: 카메라가 올라가는 동안 서서히 나타남 (한 줄, 화면 폭에 맞춤)
      const L = STY.credits, TS = STY.creditStyle || {}, a = T.credit; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      if (TS.dim) { ctx.fillStyle = `rgba(20,14,30,${TS.dim * a})`; ctx.fillRect(0, 0, W, H); }
      L.forEach((str, i) => { let fs = TS.size || 34; ctx.font = `${fs}px 'Gowun Batang', 'Nanum Myeongjo', serif`; const mw = ctx.measureText(str).width; if (mw > W * 0.86) { fs *= W * 0.86 / mw; ctx.font = `${fs}px 'Gowun Batang', 'Nanum Myeongjo', serif`; }
        ctx.save(); ctx.shadowColor = `rgba(255,255,255,${0.55 * a})`; ctx.shadowBlur = 18; ctx.fillStyle = `rgba(255,255,255,${0.95 * a})`; const ty = H * (TS.y ?? 0.42) + i * fs * 1.5 + (1 - a) * 14; ctx.fillText(str, W / 2, ty); if (TS.bold) { ctx.shadowBlur = 0; ctx.lineJoin = 'round'; ctx.lineWidth = TS.bold * fs / (TS.size || 34); ctx.strokeStyle = ctx.fillStyle; ctx.strokeText(str, W / 2, ty); } ctx.restore(); });   /* bold: 글자 둘레를 같은 색으로 한 번 더 그어 살짝 두껍게 */
    }
    stDrawDark(T); stDrawSnap(T);
  }
  let puffCv = null; const puffSpr = () => { if (puffCv) return puffCv; const n = 64, c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d'), r = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2); r.addColorStop(0, 'rgba(255,255,255,0.9)'); r.addColorStop(0.35, 'rgba(245,252,255,0.45)'); r.addColorStop(0.7, 'rgba(235,248,255,0.12)'); r.addColorStop(1, 'rgba(235,248,255,0)'); g.fillStyle = r; g.fillRect(0, 0, n, n); puffCv = c; return c; };   // 부드러운 흰 번짐 (물결·물가루·물안개 공용)
  let bubbleCv = null; const bubbleGlow = () => { if (bubbleCv) return bubbleCv; const n = 32, c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d'), r = g.createRadialGradient(n / 2, n / 2, 0, n / 2, n / 2, n / 2); r.addColorStop(0, 'rgba(200,240,255,1)'); r.addColorStop(0.4, 'rgba(160,220,255,0.35)'); r.addColorStop(1, 'rgba(160,220,255,0)'); g.fillStyle = r; g.fillRect(0, 0, n, n); bubbleCv = c; return c; };
  // ── 얼음 동굴 종유석 물방울 (실제 모습 참고): 물이 종유석을 타고 쓰윽 내려와 끝에서 부풀다 → 끊어져 똑 떨어짐(중력 가속, 세로로 살짝 늘어남) → 수면에 닿으면 작은 방울이 튀어 오르고 은은한 고리 물결이 퍼지며 사라짐. 자리마다 따로, 불규칙하게 ──
  function stDrips(T, dt) {
    const DC = T.cfg.drips; if (!DC) return; const P0 = T.cfg.penPx, g = pxw(T, P.gravity) * (DC.gravityK ?? 1), R = Math.random;
    if (!T.drips || T.dripScene !== T.scene) { T.dripScene = T.scene; T.drips = DC.list.map((d) => ({ d, st: 'wait', t: 0, wait: lerp(0.3, DC.every[1], R()) })); T.dripFx = []; }
    for (const q of T.drips) { q.t += dt; const pts = q.d.path, tip = pts[pts.length - 1];
      if (q.st === 'wait') { if (q.t >= q.wait) { q.st = 'slide'; q.t = 0; q.dur = lerp(DC.slide[0], DC.slide[1], R()); } }
      else if (q.st === 'slide') { const k = Math.min(1, q.t / q.dur), e = k * k * (3 - 2 * k) * (0.6 + 0.4 * k), n = pts.length - 1, f = Math.min(n - 1e-6, e * n), i = Math.floor(f), a = pts[i], b2 = pts[Math.min(n, i + 1)]; q.x = lerp(a[0], b2[0], f - i); q.y = lerp(a[1], b2[1], f - i); q.r = lerp(0.5, 0.8, k);   // 쓰윽 (느리게 시작해 끝으로)
        if (k >= 1) { q.st = 'swell'; q.t = 0; q.dur = lerp(DC.swell[0], DC.swell[1], R()); } }
      else if (q.st === 'swell') { const k = Math.min(1, q.t / q.dur); q.x = tip[0]; q.r = lerp(0.8, 1.25, k); q.y = tip[1] + DC.size * P0 * q.r * 0.6 * k + Math.sin(q.t * 30) * 0.15 * k;   // 끝에 매달려 부풂 (살짝 처짐)
        if (k >= 1) { q.st = 'fall'; q.t = 0; q.vy = 0; q.r = 1; } }
      else if (q.st === 'fall') { q.vy += g * dt; q.y += q.vy * dt;
        if (q.y >= q.d.land) { const x = q.x, y = q.d.land, n = DC.rings;   // 똑: 고리 물결 여러 겹(조금씩 늦게) + 튀어 오르는 작은 방울 + 잔 방울
          for (let i = 0; i < n; i++) T.dripFx.push({ ring: 1, x, y, t: -i * DC.ringGap, life: DC.ringLife * (1 - i * 0.12), R: DC.ringR * P0 * (1 - i * 0.22), a: 1 - i * 0.25 });
          T.dripFx.push({ x, y, vx: 0, vy: -Math.sqrt(2 * g * P0 * DC.rebound), r: 0.6, t: 0, life: 2, land: y, again: 1 });
          for (let i = 0; i < 3; i++) T.dripFx.push({ x, y, vx: (R() - 0.5) * P0 * 0.9, vy: -Math.sqrt(2 * g * P0 * DC.rebound * lerp(0.2, 0.6, R())), r: 0.35, t: 0, life: 2, land: y });
          T.dripFx.push({ glow: 1, x, y, t: 0, life: 0.35 });
          q.st = 'wait'; q.t = 0; q.wait = R() < DC.doubleChance ? lerp(0.35, 0.8, R()) : lerp(DC.every[0], DC.every[1], R()); q.x = null; } } }
    for (const f of T.dripFx) { f.t += dt; if (f.vy != null && f.t > 0) { f.vy += g * dt; f.x += f.vx * dt; f.y += f.vy * dt; if (f.y >= f.land && f.vy > 0) { f.dead = true; if (f.again) T.dripFx.push({ ring: 1, x: f.x, y: f.land, t: 0, life: DC.ringLife * 0.6, R: DC.ringR * P0 * 0.45, a: 0.6 }); } } }
    T.dripFx = T.dripFx.filter((f) => !f.dead && f.t < f.life);
  }
  function stDrawDrips(T) {
    const DC = T.cfg.drips; if (!DC || !T.drips) return; const P0 = T.cfg.penPx, sc = T.sc, col = DC.color.join(','), spr = puffSpr(), ring = getRingSprite();
    const drop = (x, y, r, stretch, al) => { al *= DC.alpha ?? 1; const sx = stX(T, x), sy = stY(T, y), rr = Math.max(0.9, r * DC.size * P0 * sc); ctx.globalAlpha = al * 0.5; ctx.drawImage(spr, sx - rr * 2.6, sy - rr * 2.6 * stretch, rr * 5.2, rr * 5.2 * stretch);   // 은은한 빛 번짐 + 물방울 몸 + 작은 반짝임
      ctx.globalAlpha = al; ctx.fillStyle = `rgb(${col})`; ctx.beginPath(); ctx.ellipse(sx, sy, rr, rr * stretch, 0, 0, Math.PI * 2); ctx.fill(); ctx.globalAlpha = al * 0.8; ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(sx - rr * 0.28, sy - rr * 0.32 * stretch, Math.max(0.4, rr * 0.3), 0, Math.PI * 2); ctx.fill(); };
    ctx.save();
    for (const f of T.dripFx) { if (f.t < 0) continue; const u = f.t / f.life;
      if (f.ring) { const e = 1 - Math.pow(1 - u, 2.2), rr = f.R * (0.12 + 0.88 * e) * sc; ctx.globalAlpha = DC.ringAlpha * f.a * Math.pow(1 - u, 1.6) * Math.min(1, f.t * 10); ctx.drawImage(ring, stX(T, f.x) - rr, stY(T, f.y) - rr * DC.flat, rr * 2, rr * 2 * DC.flat); }   // 납작한(원근) 부드러운 고리
      else if (f.glow) { const rr = P0 * 0.3 * sc * (0.6 + u); ctx.globalAlpha = 0.5 * (1 - u); ctx.drawImage(spr, stX(T, f.x) - rr, stY(T, f.y) - rr * 0.3, rr * 2, rr * 0.6); }
      else drop(f.x, f.y, f.r, 1 + Math.min(0.8, Math.abs(f.vy) / (P0 * 9)), 0.85); }
    for (const q of T.drips) { if (q.st === 'wait' || q.x == null) continue; drop(q.x, q.y, q.r, q.st === 'fall' ? 1 + Math.min(1.1, q.vy / (P0 * 7)) : q.st === 'swell' ? 1 + 0.35 * Math.min(1, q.t / q.dur) : 1.25, q.st === 'slide' ? 0.7 * Math.min(1, q.t * 3) : 0.9); }
    ctx.restore(); ctx.globalAlpha = 1;
  }
  // ── 폭포 (벚나무 뒤, 실제 모습 참고): 선이 아니라 흰 물막 여러 겹이 아래로 흘러내림 — 가운데가 가장 밝고 가장자리는 안개처럼 사라짐, 아래로 갈수록 퍼지고, 떨어지는 자리엔 물안개가 피어오름 ──
  let fallTile = null; const fallCv = document.createElement('canvas'), fallG = fallCv.getContext('2d');
  function fallTex() {   // 세로로 길쭉한 흰 물줄기 결 (위아래로 이어지는 타일, 한 번만 만듦)
    if (fallTile) return fallTile; const w = 48, h = 256, c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'), id = g.createImageData(w, h), r = rng(4417);
    const NC = 7, ctl = Array.from({ length: NC }, () => [r() * 6.28, r() * 6.28, r() * 6.28, 0.62 + r() * 0.38]);   // 굵은 물줄기 몇 가닥만 두고 그 사이는 부드럽게 이어 줌 (가는 줄무늬가 선처럼 보이지 않게)
    const cols = Array.from({ length: w }, (_, x) => { const f = x / w * NC, i = Math.floor(f), u = f - i, e = (1 - Math.cos(Math.PI * u)) / 2, a = ctl[i % NC], b = ctl[(i + 1) % NC]; return a.map((v, k) => v + (b[k] - v) * e); });
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const q = cols[x], v = y / h * 6.283, n = 0.55 + 0.25 * Math.sin(v + q[0]) + 0.14 * Math.sin(v * 2 + q[1] * 1.7) + 0.07 * Math.sin(v * 4 + q[2] * 2.3), a = Math.pow(clamp(n * (0.55 + 0.6 * q[3]), 0, 1), 1.4), i = (y * w + x) * 4;
      id.data[i] = 248; id.data[i + 1] = 252; id.data[i + 2] = 255; id.data[i + 3] = Math.round(255 * a); }
    g.putImageData(id, 0, 0); fallTile = c; return c;
  }
  function stFalls(T, dt) {}
  let islFrontImg = null;
  function stDrawFront(T) {   /* 벚꽃 섬 다리 구간 앞 그림 (island_front.js: 노란 꽃 · 다리 난간 · 잎): 펭귄 위에 다시 그려 그 뒤로 지나가게 */
    const FR = window.ISLAND_FRONT; if (!FR || T.scene !== 'island' || T.x < FR.x - 200 || T.x > FR.x + FR.w + 200 || T.y < FR.y - 200 || T.y > FR.y + FR.h + 200) return;
    if (!islFrontImg) { islFrontImg = new Image(); islFrontImg.src = FR.imgParts.join(''); } if (!islFrontImg.complete || !islFrontImg.naturalWidth) return;
    ctx.globalAlpha = 1; ctx.drawImage(islFrontImg, stX(T, FR.x), stY(T, FR.y), FR.w * T.sc, FR.h * T.sc);
  }
  function stDrawFalls(T) {
    const FC = T.cfg.falls; if (!FC) return; const sc = T.sc, tt = S.time, tex = fallTex(), spr = puffSpr();
    for (const F of FC.list) { const x0 = stX(T, F.top[0]), y0 = stY(T, F.top[1]), x1 = stX(T, F.bot[0]), y1 = stY(T, F.bot[1]), wMax = Math.max(F.w[0], F.w[1]) * sc, hh = y1 - y0;
      if (y1 < -40 || y0 > H + 40 || Math.max(x0, x1) + wMax < 0 || Math.min(x0, x1) - wMax > W || hh < 8) continue;
      const rs = 0.5 * DPR, ow = Math.max(8, Math.ceil(wMax * rs)), oh = Math.max(8, Math.ceil(hh * rs)); if (fallCv.width < ow || fallCv.height < oh) { fallCv.width = Math.max(fallCv.width, ow); fallCv.height = Math.max(fallCv.height, oh); }
      const G = fallG; G.setTransform(1, 0, 0, 1, 0, 0); G.globalCompositeOperation = 'source-over'; G.globalAlpha = 1; G.clearRect(0, 0, Math.min(fallCv.width, ow + 2), Math.min(fallCv.height, oh + 2)); G.imageSmoothingEnabled = true;
      for (const L of FC.layers) { const th = L.len * T.cfg.penPx * sc * rs, off = ((tt * L.speed * T.cfg.penPx * sc * rs) % th + th) % th, sx = L.shift * ow;   // 겹마다 길이·속도가 달라 물이 겹쳐 흐름 (빠른 겹이 길게 늘어짐)
        G.globalAlpha = L.alpha; for (let y = off - th; y < oh; y += th) { G.drawImage(tex, 0, 0, tex.width, tex.height, sx, y, ow, th + 0.6); G.drawImage(tex, 0, 0, tex.width, tex.height, sx - ow, y, ow, th + 0.6); } }
      G.globalAlpha = 1; G.globalCompositeOperation = 'destination-in';   // 가장자리는 안개처럼 사라지고(가로), 위는 살짝·아래는 길게 옅어짐(세로)
      { const gx = G.createLinearGradient(0, 0, ow, 0); gx.addColorStop(0, 'rgba(0,0,0,0)'); gx.addColorStop(0.3, 'rgba(0,0,0,0.75)'); gx.addColorStop(0.5, 'rgba(0,0,0,1)'); gx.addColorStop(0.7, 'rgba(0,0,0,0.75)'); gx.addColorStop(1, 'rgba(0,0,0,0)'); G.fillStyle = gx; G.fillRect(0, 0, ow, oh);
        const gy = G.createLinearGradient(0, 0, 0, oh); gy.addColorStop(0, 'rgba(0,0,0,0)'); gy.addColorStop(0.05, 'rgba(0,0,0,1)'); gy.addColorStop(0.72, 'rgba(0,0,0,0.9)'); gy.addColorStop(1, 'rgba(0,0,0,0)'); G.fillStyle = gy; G.fillRect(0, 0, ow, oh); }
      G.globalCompositeOperation = 'source-over';
      ctx.save(); ctx.imageSmoothingEnabled = true; ctx.globalAlpha = FC.alpha * (0.92 + 0.08 * Math.sin(tt * 1.3));
      const N = 14, y0d = Math.round(y0 * DPR) / DPR; for (let i = 0; i < N; i++) { const u0 = i / N, u1 = (i + 1) / N, um = (u0 + u1) / 2, w = lerp(F.w[0], F.w[1], um) * sc, cx = lerp(x0, x1, um) + Math.sin(tt * 0.7 + um * 5) * sc * 1.2, sy0 = Math.round(u0 * oh), sy1 = Math.round(u1 * oh);   // 아래로 갈수록 넓어지며 살짝 일렁임
        ctx.drawImage(fallCv, 0, sy0, ow, sy1 - sy0, cx - w / 2, y0d + sy0 / rs, w, (sy1 - sy0) / rs); }   // 조각 경계를 장치 픽셀에 맞춤 (가로 이음선 없음)
      const M = FC.mist; if (M) for (let i = 0; i < M.count; i++) { const ph = i * 2.1, k = (tt * M.speed + i / M.count) % 1, r = lerp(F.w[1] * 0.5, F.w[1] * M.size, k) * sc, x = x1 + Math.sin(ph * 3 + tt * 0.4) * F.w[1] * 0.35 * sc, y = y1 - (0.05 + k * M.rise) * F.w[1] * sc;   // 떨어지는 자리의 물안개: 피어오르며 퍼지고 사라짐
        ctx.globalAlpha = M.alpha * Math.sin(Math.PI * k); ctx.drawImage(spr, x - r, y - r * 0.6, r * 2, r * 1.2); }
      ctx.restore(); ctx.globalAlpha = 1; }
  }
  // ── 복숭아를 먹은 뒤: 가야 할 길을 따라 바닥에 흩뿌려진 작은 노란 반짝이 (지나온 곳은 사라짐) ──
  let glintCv = null; const glintSpr = () => {   // 별가루 한 알: 아주 작은 밝은 점 + 가늘게 뻗는 십자 빛 (번지는 덩어리 없이)
    if (glintCv) return glintCv; const n = 64, c = document.createElement('canvas'); c.width = c.height = n; const g = c.getContext('2d'), id = g.createImageData(n, n), col = (STY.trail && STY.trail.color) || [255, 226, 130], h = n / 2;
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const dx = (x + 0.5 - h) / h, dy = (y + 0.5 - h) / h, d = Math.hypot(dx, dy), core = Math.exp(-d * d * 60), halo = Math.exp(-d * d * 12) * 0.22;
      const RY = (STY.trail && STY.trail.ray) || { len: 0.62, thin: 320, k: 0.6 }, rl = (v) => Math.pow(Math.max(0, 1 - Math.abs(v) / RY.len), 2.4), ray = Math.max(Math.exp(-dy * dy * RY.thin) * rl(dx), Math.exp(-dx * dx * RY.thin) * rl(dy)) * RY.k,   /* 십자 빛: 짧고 덜 뾰족하게 */ a = Math.min(1, core + halo + ray), w = Math.min(1, core * 1.2 + ray * 0.5), k = (y * n + x) * 4;
      id.data[k] = col[0] + (255 - col[0]) * w; id.data[k + 1] = col[1] + (255 - col[1]) * w; id.data[k + 2] = col[2] + (255 - col[2]) * w; id.data[k + 3] = Math.round(255 * a); }
    g.putImageData(id, 0, 0); glintCv = c; return c; };
  function stDrawTrail(T) {
    const TR = STY.trail, I = T.cfg; if (!TR || T.scene !== 'island' || !I.path) return; T.trailK = clamp((T.trailK || 0) + (T.peachDone ? 1 : -1) * (1 / 60) / TR.fadeIn, 0, 1); if (T.trailK <= 0.001) return;
    if (!I.trailPts) { const r = rng(TR.seed || 77), L = stPathLen(I.path), out = []; for (let d = TR.start; d < L - 20; d += lerp(TR.gap[0], TR.gap[1], r())) { const q = stPathAt(I.path, d), n = 1 + (r() < TR.cluster ? 1 + (r() * 2 | 0) : 0);   // 길 위에 불규칙한 간격으로, 가끔 두세 알씩 모여서
        for (let i = 0; i < n; i++) out.push({ s: d, x: q.x + (r() - 0.5) * TR.spread * 2, y: q.y + (r() - 0.35) * TR.spread * 0.7, r: lerp(TR.size[0], TR.size[1], r() * r()), ph: r() * 6.283, sp: lerp(TR.twinkle[0], TR.twinkle[1], r()) }); } I.trailPts = out; }
    const spr = glintSpr(), tt = S.time, sc = T.sc, s0 = T.phase === 'walk' || T.phase === 'finale' ? T.s : 0; ctx.save(); ctx.globalCompositeOperation = 'lighter';
    for (const q of I.trailPts) { const x = stX(T, q.x), y = stY(T, q.y); if (x < -20 || x > W + 20 || y < -20 || y > H + 20) continue;
      const fl = 0.5 + 0.5 * Math.sin(tt * q.sp * 2.7 + q.ph * 3.1), tw = Math.pow(Math.max(0, Math.sin(tt * q.sp + q.ph)), TR.sharp ?? 6) * (0.55 + 0.45 * fl) + (TR.flash || 0) * Math.pow(Math.max(0, Math.sin(tt * q.sp * 0.37 + q.ph * 5.3)), 24), a =   /* 느린 깜빡임 × 빠른 떨림 + 가끔 번쩍 → 알마다 다르게 반짝반짝 */ T.trailK * smooth(-TR.behind, TR.behind * 0.3, q.s - s0) * (TR.base + (1 - TR.base) * tw); if (a < 0.02) continue;   // 깜빡이며 반짝 · 지나온 곳은 사라짐
      const rr = Math.max(2.5, q.r * I.penPx * sc * (0.4 + 1.0 * Math.min(1.4, tw))); const aa = a * TR.alpha; ctx.globalAlpha = Math.min(1, aa); ctx.drawImage(spr, x - rr, y - rr, rr * 2, rr * 2); if (aa > 1) { ctx.globalAlpha = Math.min(1, aa - 1); ctx.drawImage(spr, x - rr, y - rr, rr * 2, rr * 2); } }   // 반짝일 때만 십자 빛이 살짝 커짐
    ctx.restore(); ctx.globalAlpha = 1;
  }
  /* ── 새 그림 컷 (peach_art.js, 사용자 메모 IMG_6590): 굴에 떨어질 때 데굴데굴 3컷 · 변신 뒤 걷기(①⑤→②④⑥→③⑦→②…)·뒤①②·점프 1단계·슬라이딩 ①④ (반측 걷기 컷은 쓰지 않음) ── */
  let peachArtImg = null;
  function stPeachFrame(T) {
    const PA2 = window.PEACH_ART, PC = STY.peachArt; if (!PA2 || !PC) return null;
    if (!peachArtImg) { peachArtImg = new Image(); peachArtImg.src = PA2.img; } if (!peachArtImg.complete || !peachArtImg.naturalWidth) return null;
    const F = (nm, fall) => { const f = PA2.frames[nm]; return { img: peachArtImg, r: f.r, w: f.w, h: f.h, ox: f.ox, oy: f.oy, fall: !!fall }; }, alt = (a, b, hz) => (Math.floor(S.time * hz) % 2 ? b : a);
    if (T.scene === 'fall') return PC.fall ? F('fall' + (Math.floor(T.t * PC.fallFps) % 3), true) : null;   /* 땅굴 떨어짐: 3컷을 돌려 가며 데굴데굴 */
    if (!(T.peachForm || T.peachDone) || T.scene !== 'island') return null; const I0 = T.cfg;
    if (T.hopH != null && T.phase === 'walk' && (T.backUp || (PC.backS || []).some((sb) => Math.abs(T.s - sb) < I0.penPx * (PC.backR ?? 0.7)))) return F('back1');   /* 뒷모습일 때 점프: 뒷모습 그대로 폴짝 */
    if (T.phase === 'iair' || T.hopH != null) return F('jump');
    if (T.phase === 'swim' || T.phase === 'rise') return Object.assign(F(alt('slide1', 'slide4', PC.swimHz)), { swim: T.phase === 'swim' });
    const I = T.cfg, st = Math.floor((T.s || 0) / (I.penPx * PC.stride));
    if (T.phase === 'finale') return F('walkB');   /* 도착: 뒤돌지 않고 옆모습으로 서 있음 */
    if (T.phase === 'walk') {
      if (T.tob) return F(Math.abs(T.v || 0) > I.penPx * 0.12 ? alt('slide1', 'slide4', PC.slideHz) : 'slide1');   /* 엎드림은 슬라이딩 버튼(발바닥 꾹)일 때만 */
      const nb = (PC.backS || (PC.backS = (PC.backAt || []).map((pt) => stPathSNear(I.path, pt)))).some((sb) => Math.abs(T.s - sb) < I.penPx * (PC.backR ?? 0.7));
      { const s0 = PC.backFrom && (PC.backFromS ?? (PC.backFromS = stPathSNear(I.path, PC.backFrom))), s1 = PC.backTo ? (PC.backToS ?? (PC.backToS = stPathSNear(I.path, PC.backTo))) : PC.backS[0];   /* 뒤도는 곳 전까지의 오르막: 올라갈 땐 뒷모습, 내려올 땐 옆모습 (멈추면 마지막 모습 그대로) */
        if (s0 != null && s1 != null && T.s > s0 && T.s < s1) { if (Math.abs(T.v || 0) > I.penPx * 0.12) T.backUp = T.v > 0; if (T.backUp) return F(Math.abs(T.v || 0) > I.penPx * 0.12 ? (st % 2 ? 'back2' : 'back1') : 'back1'); } else if (!nb) T.backUp = false; }
      if (nb) return F(st % 2 ? 'back2' : 'back1');   /* 표시한 점 근처에서만 잠깐 뒤돌기 */
      if (Math.abs(T.v || 0) > I.penPx * 0.12) return F(['walkA', 'walkB', 'walkC', 'walkB'][((st % 4) + 4) % 4]);   /* 걸을 때: 1-2-3-2-1… 순서로 발 움직임 */
    }
    return F('walkB');   /* 서 있을 때: 두 발이 다 닿은 두 번째 컷 */
  }
  function stGuideGoal(T) {   // 파란 반딧불이가 안내하는 곳: 동굴 물 위 → 해저 굴 입구, 물속 → 굴 안, 섬 물속 → 수면
    const C2 = T.cfg; if (T.scene === 'cave' && C2.fireflies) { const HC = C2.holeCut; if (T.phase === 'under') return HC.center; if (T.phase === 'swim' || T.phase === 'ledge' || T.phase === 'rock' || T.phase === 'air') return [HC.center[0] + C2.penPx * 1.2, C2.water + C2.penPx * 0.35]; return null; }
    if (T.scene === 'island' && T.phase === 'rise' && C2.rise) return [C2.rise.toX, C2.water - C2.penPx * 0.2];
    return null;
  }
  function stFireflies(T, dt) {   // 바다 반딧불이와 같은 빛 구름(모양·크기·색·숨쉬기)을 그림 판에: 펭귄 앞에서 맴돌며 목적지 쪽으로 이끎. 물속에만
    const goal = stGuideGoal(T), M = S.ff && S.ff.members, P0 = T.cfg.penPx, u2 = P0 / penH(), wy = T.cfg.water; if (!T.ffs) T.ffs = [];
    if (!goal || !M) { for (const f of T.ffs) f.a = Math.max(0, f.a - dt * 1.5); return; }
    const under = T.phase === 'under' || T.phase === 'rise', top = (m) => wy + (under ? P0 * 0.25 : m.depth * u2 + P0 * 0.04);   // 수면 위로는 절대 안 올라감
    if (T.ffs.length !== M.length || T.ffsScene !== T.scene) { T.ffsScene = T.scene; T.ffs = M.map((m) => ({ m, x: T.x, y: Math.max(T.y, top(m)), vx: 0, vy: 0, a: 0, streak: 0, ang: 0 })); }
    const dx = goal[0] - T.x, dy = goal[1] - T.y, d = Math.hypot(dx, dy) || 1, lead = Math.min(d, P0 * 2.6), cx = T.x + dx / d * lead, cy = under ? T.y + dy / d * lead : wy;
    for (const f of T.ffs) { const m = f.m, an = S.time * m.w + m.ph, tx = cx + Math.cos(an) * m.rad * u2, ty = Math.max(top(m), cy + Math.sin(an) * m.rad * u2 * (under ? 1 : 0.3) + (under ? 0 : m.depth * u2));
      const kk = ease(2.4 - m.delay * 2, dt), ox = f.x, oy = f.y; f.x += (tx - f.x) * kk; f.y = Math.max(top(m), f.y + (ty - f.y) * kk);
      f.vx = (f.x - ox) / Math.max(dt, 1e-3); f.vy = (f.y - oy) / Math.max(dt, 1e-3); const sp = Math.hypot(f.vx, f.vy);
      f.streak = clamp(sp / (C.FIREFLY.streak.speedRef * u2), 0, 1); if (sp > 2) f.ang = Math.atan2(f.vy, f.vx); f.a = Math.min(1, f.a + dt * 0.8); }
  }
  function stDrawFireflies(T) {
    if (!T.ffs || !T.ffs.length) return; const F = C.FIREFLY, K = F.colors, u2 = T.cfg.penPx / penH(), flat = T.phase === 'under' || T.phase === 'rise' ? 0.85 : 0.6;
    for (const f of T.ffs) { const m = f.m, a = m.alpha * breath(m) * f.a; if (a < 0.004) continue;
      const sx = stX(T, f.x), sy = stY(T, f.y), R = clamp(m.size * u2 * T.sc, 2, 140), big = m.size >= F.bigSize, ang = Math.atan2(Math.sin(f.ang) * flat, Math.cos(f.ang));
      if (!big) ffEllipse('outer', sx, sy, R * K.outer[2] * 1.1, R * K.outer[2] * flat, ang, K.outer[1] * a, K.outer[3]);
      if (f.streak > 0.02) { const len = R * F.streak.maxLen * f.streak; ffEllipse('body', sx - Math.cos(ang) * len * 0.5, sy - Math.sin(ang) * len * 0.5, len * 0.55 + R * 0.3, R * 0.16, ang, K.body[1] * a * f.streak * 0.8, K.body[3]); }
      if (big) ffEllipse('body', sx, sy, R * K.body[2] * 1.4, R * K.body[2] * 1.4 * flat, ang, F.bigBodyAlpha * a, K.body[3]);
      else for (const L of m.lobes) ffEllipse('body', sx + (Math.cos(ang) * L.ox - Math.sin(ang) * L.oy) * R, sy + (Math.sin(ang) * L.ox + Math.cos(ang) * L.oy) * R * flat, R * K.body[2] * L.s * L.st, R * K.body[2] * L.s * flat, ang, K.body[1] * a / Math.sqrt(m.lobes.length), K.body[3]);
      if (m.size <= F.rimMaxSize) ffEllipse('rim', sx, sy, R * K.rim[2] * 1.08, R * K.rim[2] * flat, ang, K.rim[1] * a, K.rim[3]);
      for (const q of m.pins) { const pr = Math.max(0.8, R * K.core[2] * q.s); ffEllipse('core', sx + (Math.cos(ang) * q.ox - Math.sin(ang) * q.oy) * R, sy + (Math.sin(ang) * q.ox + Math.cos(ang) * q.oy) * R * flat, pr, pr * Math.max(flat, 0.7), 0, K.core[1] * a, K.core[3]); } }
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
  }
  const rayWarpCv = document.createElement('canvas'), rayWarpG = rayWarpCv.getContext('2d');
  const RAYP = (() => { const r = rng(913); return Array.from({ length: 16 }, () => [lerp(0.35, 1.1, r()), lerp(2, 5, r()), r() * 6.28, lerp(0.6, 1.7, r()), lerp(3, 7, r()), r() * 6.28]); })();   // 빛살마다 다른 일렁임 (속도·굴곡·위상)
  let rayCv = null;
  function raySpr() {   // 빛살 한 줄: 가로는 가운데 밝고 양옆으로 부드럽게, 세로는 수면에서 아래로 옅어짐 (한 번만 그림)
    if (rayCv) return rayCv; const w = 64, h = 256, c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'), id = g.createImageData(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const u = (x + 0.5) / w * 2 - 1, v = y / (h - 1), a = Math.max(0, (Math.exp(-u * u * 4.5) - 0.0111) / 0.9889) * Math.pow(1 - v, 1.6) * smooth(0, 0.06, v), i = (y * w + x) * 4; id.data[i] = 215; id.data[i + 1] = 240; id.data[i + 2] = 255; id.data[i + 3] = Math.round(255 * a); }
    g.putImageData(id, 0, 0); rayCv = c; return c;
  }
  let stHintOn = false;
  function stHint(show) {   // 동굴 자막: 시작 장면 안내 문구와 같은 글씨·자리·페이드 (발바닥 버튼 그림 + 문구)
    if (!hintEl || show === stHintOn) return; stHintOn = show;
    if (show) { let img = ''; try { img = `<img src="${pawCv.toDataURL()}" style="height:1.25em;vertical-align:-0.3em;margin-right:0.35em;filter:brightness(0) invert(1);opacity:.9">`; } catch (_) {}
      hintEl.innerHTML = img + STY.cave.hint.text; hintEl.style.fontSize = (STY.cave.hint.size || 17) + 'px'; hintEl.style.transition = `opacity ${C.INTRO_HINT.fadeIn}s ease`; void hintEl.offsetWidth; hintEl.classList.add('on'); }
    else { hintEl.style.transition = `opacity ${C.INTRO_HINT.fadeOut}s ease`; hintEl.classList.remove('on'); }
  }
  function stDrawDark(T) { if (T.darkA > 0.001) { const c = STY.darkColor || [2, 18, 52]; ctx.fillStyle = `rgba(${c.join(',')},${T.darkA})`; ctx.fillRect(0, 0, W, H); } }   // 구멍 지날 때 어둠
  function stDrawSnap(T) { if (T.snapA > 0.001 && stSnapCv.width > 1) { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = T.snapA * T.snapA * (3 - 2 * T.snapA); ctx.drawImage(stSnapCv, 0, 0); ctx.restore(); ctx.globalAlpha = 1; } }   // 앞 장면이 서서히 사라짐
  function startUnder() { zoomCv.width = zoomCv.height = 1; startStory(); }   // 굴을 빠져나오면 이야기 장면으로
  function stepUnder(dt) { if (S.story) stepStory(dt); }
  const cavePenCv = document.createElement('canvas'), cavePenG = cavePenCv.getContext('2d');
  function drawUnder() { if (S.story) drawStory(); }


  // ── 사운드 (sound_art.js): 첫 터치·키 입력 때 켜고(아이패드는 손대야 소리가 남) 한 번만 풀어 둠. 배경 소리는 끝과 처음을 겹친 반복 버퍼로 끊김 없이,
  //    매 프레임 장소·거리로 정한 크기로 부드럽게 바뀜. 발소리·풍덩은 그때그때 한 번 ──
  const SND = (() => {
    const SC = C.SOUND, A = window.SOUND_ART; let ac = null, master = null, ready = false, starting = false; const buf = {}, loops = {};
    const LOOPS = ['sea', 'coast', 'forest', 'cave', 'dive', 'lake', 'waterfall'], EVENTS = ['forest_night'], ev = {};   /* EVENTS: 반복하지 않고 사이를 두고 한 번씩 (녹음 자체가 부풀었다 사라짐) */
    const b64buf = (parts) => { const b = atob(parts.join('')), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
    const decode = (ab) => new Promise((res, rej) => { try { const pr = ac.decodeAudioData(ab, res, rej); if (pr && pr.then) pr.then(res, rej); } catch (e) { rej(e); } });
    function loopBuf(b) {   // 끝 X 초를 처음 X 초에 겹쳐(같은 힘 곡선) 이음매 없는 반복 버퍼
      const X = Math.min(Math.floor(SC.loopXfade * b.sampleRate), Math.floor(b.length / 3)), L = b.length - X, o = ac.createBuffer(b.numberOfChannels, L, b.sampleRate);
      for (let c = 0; c < b.numberOfChannels; c++) { const src = b.getChannelData(c), dst = o.getChannelData(c); dst.set(src.subarray(0, L));
        for (let i = 0; i < X; i++) { const u = i / X; dst[i] = src[i] * Math.sqrt(u) + src[L + i] * Math.sqrt(1 - u); } }
      return o;
    }
    const ORDER = ['sea', 'ice0', 'ice1', 'splash', 'slide_ice', 'slide_sea', 'flap', 'coast', 'sand0', 'sand1', 'slide_sand', 'forest', 'forest_night', 'forest0', 'slide_forest', 'pit_fall', 'cave', 'dive', 'lake', 'waterfall'];   /* 처음 장면에 필요한 소리부터 풂 */
    function startLoop(k) { if (!ac || loops[k] || !buf[k] || !LOOPS.includes(k)) return; const src = ac.createBufferSource(), g = ac.createGain(); src.buffer = loopBuf(buf[k]); src.loop = true; g.gain.value = 0; src.connect(g); g.connect(master); src.start(ac.currentTime + Math.random() * 0.05); loops[k] = { src, g, v: 0 }; }
    let sl = null; const errs = []; const mbuf = {}; let mu = null;
    function music(k, vol) {   // 배경음악: vol 이 0 보다 커지면 처음부터 한 번 틀고(반복 없음) 크기를 따라감, 0 이 되면 잦아들고 멈춤 → 다음에 다시 처음부터
      if (!ready || !ac) return false; const t = ac.currentTime;
      if (vol <= 0.004) { if (mu) { const m = mu; mu = null; if (!m.done) { m.g.gain.setTargetAtTime(0, t, 0.25); try { m.src.stop(t + 1.2); } catch (_) {} } } return false; }
      if (!mu) { const b = mbuf[k]; if (!b) return false; const src = ac.createBufferSource(), g = ac.createGain(), m = { src, g, done: false }; src.buffer = b; g.gain.value = vol; src.connect(g); g.connect(master); src.onended = () => { m.done = true; }; src.start(); mu = m; }
      else if (!mu.done) mu.g.gain.setTargetAtTime(vol, t, 0.08);
      return !mu.done;
    }
    async function start() {   // 소리가 잘 나던 방식 그대로: 첫 터치·키 입력 순간에 소리 장치를 만들고 그 장치로 파일을 풂. 달라진 점은 순서뿐 — 바다 소리부터 풀고, 풀리는 대로 바로 틂 (시작이 덜 늦음)
      if (starting || !SC || !SC.enabled || !A) return; starting = true;
      try { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; ac = new AC(); master = ac.createGain(); master.gain.value = SC.master; master.connect(ac.destination); if (ac.resume) ac.resume();
        { const o = ac.createBufferSource(); o.buffer = ac.createBuffer(1, 1, 22050); o.connect(master); o.start(0); }   /* 아이패드: 터치 순간 소리 길을 열어 둠 */
        const keys = ORDER.filter((k) => A[k]).concat(Object.keys(A).filter((k) => !ORDER.includes(k)));
        for (const k of keys) { try { buf[k] = await decode(b64buf(A[k])); ready = true; startLoop(k); } catch (e) { console.warn('sound', k, e); errs.push(k + ':' + (e && e.message || e)); } }
        ready = true; { const M = window.MUSIC_ART; if (M) for (const k of Object.keys(M)) { try { mbuf[k] = await decode(b64buf(M[k])); } catch (e) { console.warn('music', k, e); } } }   /* 배경음악 (music_art.js, 없으면 건너뜀): 게임 소리를 다 푼 뒤에 */ } catch (e) { console.warn('sound', e); errs.push('start:' + (e && e.message || e)); }
    }
    let unlocked = false, tag = null;
    const SILENT = (() => { const n = 4000, b = new Uint8Array(44 + n), d = new DataView(b.buffer), w = (o, t) => { for (let i = 0; i < t.length; i++) b[o + i] = t.charCodeAt(i); };   /* 0.5초 무음 wav (8kHz 8bit) */
      w(0, 'RIFF'); d.setUint32(4, 36 + n, true); w(8, 'WAVEfmt '); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, 8000, true); d.setUint32(28, 8000, true); d.setUint16(32, 1, true); d.setUint16(34, 8, true); w(36, 'data'); d.setUint32(40, n, true); b.fill(128, 44);
      let t = ''; for (let i = 0; i < b.length; i++) t += String.fromCharCode(b[i]); return 'data:audio/wav;base64,' + btoa(t); })();
    let mode = 0; try { mode = +(localStorage.getItem('pb_snd_mode') || 0) || 0; } catch (_) {}   /* 소리 켜는 방식 (기기마다 되는 방식이 달라 안 켜지면 다음 방식으로 넘어가고, 켜진 방식을 기억해 둠): 0 기본 · 1 무음 태그 없이 · 2 태그 없이+주변음 모드 · 3 태그 없이+자동 모드 */
    const sessType = () => (mode === 2 ? 'ambient' : mode === 3 ? 'auto' : 'playback'), tagOn = () => mode === 0;
    const session = () => { try { const t = sessType(); if (navigator.audioSession && navigator.audioSession.type !== t) navigator.audioSession.type = t; } catch (_) {} };   /* 아이폰·아이패드: 무음 모드(벨 끔)여도 게임 소리가 나게 */
    session();
    let rebuilds = 0, lastTry = 0, lastEv = '';
    let saved = false;
    function rebuild() {   /* 소리 장치가 끝내 안 켜지면(아이패드 크롬: suspended 에서 안 풀림) 손을 떼는 바로 그 순간에 장치를 새로 만듦 — 풀어 둔 소리는 그대로 다시 씀 */
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; const old = ac;
      if (rebuilds >= 1) { mode = (mode + 1) % 4; if (!tagOn() && tag) { try { tag.pause(); } catch (_) {} } session(); }   /* 새 장치로도 안 켜졌으면 방식을 바꿔 봄 */
      ac = new AC(); master = ac.createGain(); master.gain.value = SC.master; master.connect(ac.destination); if (ac.resume) { const pr = ac.resume(); if (pr && pr.catch) pr.catch(() => {}); }
      { const o = ac.createBufferSource(); o.buffer = ac.createBuffer(1, 1, 22050); o.connect(master); o.start(0); }
      for (const k of Object.keys(loops)) delete loops[k]; for (const k of Object.keys(ev)) delete ev[k]; sl = null; unlocked = false; rebuilds++; saved = false;
      for (const k of Object.keys(buf)) { try { startLoop(k); } catch (e) { errs.push(k + ':loop:' + (e && e.message || e)); } }
      try { if (old && old.close) old.close(); } catch (_) {}
    }
    const kick = (e) => {   /* 아이패드: 손을 뗄 때(touchend·click)마다 소리 길을 다시 열어 봄 — 터치 시작만으로는 안 열림. 무음 <audio> 를 틀어 두면 무음 스위치여도 소리가 남 */
      const type = e && e.type, real = type === 'touchend' || type === 'pointerup' || type === 'click' || type === 'keydown' || type === 'mousedown'; lastEv = type || '';
      session(); if (!starting && real) start();   /* 소리 장치는 '손을 떼는' 순간에 만듦 (누르는 순간에 만든 장치는 아이패드에서 안 켜질 수 있음) */
      if (!tag && tagOn()) { try { tag = new Audio(SILENT); tag.loop = true; tag.preload = 'auto'; tag.setAttribute('playsinline', ''); tag.setAttribute('x-webkit-airplay', 'deny'); } catch (_) {} }
      if (ac) { try {
        const now = performance.now();
        if (real && ac.state !== 'running' && lastTry && now - lastTry > 400 && rebuilds < 9) { lastTry = now; rebuild(); }   /* 앞선 시도 뒤에도 안 켜졌으면 새 장치로 */
        else if (ac.state !== 'running') { if (ac.resume) { const pr = ac.resume(); if (pr && pr.catch) pr.catch(() => {}); } if (real && !lastTry) lastTry = now; }
        if (!unlocked || ac.state !== 'running') { const o = ac.createBufferSource(); o.buffer = ac.createBuffer(1, 1, 22050); o.connect(ac.destination); o.start(0); } if (ac.state === 'running') { unlocked = true; if (!saved) { saved = true; try { localStorage.setItem('pb_snd_mode', String(mode)); } catch (_) {} } } } catch (er) { errs.push('kick:' + (er && er.message || er)); } }
      if (tag && tagOn() && tag.paused && real) { try { const pr = tag.play(); if (pr && pr.catch) pr.catch(() => {}); } catch (_) {} }   /* 무음 태그는 소리 장치를 켠 다음에 */
    };
    for (const ev2 of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'mousedown', 'click', 'keydown']) { window.addEventListener(ev2, kick, true); document.addEventListener(ev2, kick, true); }
    let note = null, taps = 0; const report = () => {   /* 소리 상태를 왼쪽 아래 작은 글씨로 (SOUND.debug: 늘 표시 · 아니면 안 켜졌을 때만) */
      const n = Object.keys(buf).length, tot = Object.keys(A || {}).length, run = ac && ac.state === 'running', bad = !ac ? '소리 장치 없음' : !run ? '소리 대기 중 (' + ac.state + ')' : !n ? '소리 파일 못 읽음' : '';
      const full = '소리 ' + (ac ? ac.state : '없음') + ' · 파일 ' + n + '/' + tot + ' · 터치 ' + taps + ' · 새장치 ' + rebuilds + ' · 방식 ' + mode + ' · ' + lastEv + ' · ' + (navigator.audioSession ? navigator.audioSession.type : 'ns') + (tag ? (tag.paused ? ' · 태그멈춤' : ' · 태그재생') : '') + (errs.length ? ' · 오류 ' + errs.slice(0, 3).join(' | ') : '');
      const txt = SC && SC.debug ? full : bad && taps >= 6 ? full : '';   /* 평소엔 안 보임. 여러 번 눌러도 소리가 안 켜질 때만 원인 확인용으로 표시 */
      if (txt && !note) { note = document.createElement('div'); note.style.cssText = 'position:fixed;left:10px;bottom:8px;right:10px;font:11px sans-serif;color:rgba(255,255,255,0.75);text-shadow:0 0 3px #000;pointer-events:none;z-index:9'; document.body.appendChild(note); }
      if (note) { note.textContent = txt; if (!txt) { note.remove(); note = null; } } };
    setInterval(report, 700); for (const ev of ['pointerup', 'touchend']) window.addEventListener(ev, () => { taps++; }, true);
    document.addEventListener('visibilitychange', () => { if (!ac || document.hidden) return; try { if (ac.state !== 'running' && ac.resume) { const pr = ac.resume(); if (pr && pr.catch) pr.catch(() => {}); } } catch (_) {} });   /* 가려질 때 직접 멈추지 않음 (다시 안 켜지는 기기가 있음) — 돌아오면 다시 켜 보기만 */
    function play(name, vol = 1, rate = 1) {
      if (!ready) return; const keys = Array.isArray(name) ? name : [name], k = keys[Math.floor(Math.random() * keys.length)], b = buf[k]; if (!b || vol <= 0.001) return;
      const src = ac.createBufferSource(), g = ac.createGain(); src.buffer = b; src.playbackRate.value = rate; g.gain.value = vol; src.connect(g); g.connect(master); src.start();
    }
    const stepKeys = (pre) => Object.keys(A || {}).filter((k) => k.startsWith(pre) && /\d$/.test(k));
    let lastStep = 0;
    function step(kind, vol = 1) {   // 한 걸음 = 소리 하나 (같은 순간 겹침 방지)
      const now = performance.now(); if (now - lastStep < 90) return; lastStep = now; const V = SC.vol, R2 = SC.stepRate, r = lerp(R2[0], R2[1], Math.random());
      if (kind === 'ice') play(stepKeys('ice'), V.ice * vol, r); else if (kind === 'sand') play(stepKeys('sand'), V.sand * vol, r); else play(stepKeys('forest'), V.forestStep * vol, r);
    }
    function splash(size, vol = 1) {   // size: 'small' | 'normal' | 'big'
      const V = SC.vol; if (size === 'small') play('splash', V.splashSmall * vol, lerp(1.08, 1.2, Math.random()));   /* 작은풍덩 = 풍덩을 작게 (살짝 높게) */ else play('splash', (size === 'big' ? V.splashBig : V.splash) * vol, size === 'big' ? 0.88 : lerp(0.95, 1.05, Math.random()));
    }
    function update(target) {   // target: { 이름: 0~1 }, 없는 이름은 0
      if (!ready) return; const t = ac.currentTime, V = SC.vol;
      for (const k of LOOPS) { const L = loops[k]; if (!L) continue; const v = clamp((target[k] || 0), 0, 1) * (V[k] ?? 1); if (Math.abs(v - L.v) > 0.002) { L.v = v; L.g.gain.setTargetAtTime(v, t, SC.fade / 3); } }
      for (const k of EVENTS) { const b = buf[k]; if (!b) continue; const E = ev[k] || (ev[k] = { v: 0, next: t + 1.5, g: null }), v = clamp((target[k] || 0), 0, 1) * (V[k] ?? 1), GP = SC.eventGap || [5, 11];
        if (E.g && Math.abs(v - E.v) > 0.002) E.g.gain.setTargetAtTime(v, t, SC.fade / 3); E.v = v;
        if (v > 0.03 && t >= E.next) { const src = ac.createBufferSource(), g = ac.createGain(); src.buffer = b; g.gain.value = v; src.connect(g); g.connect(master); src.start(); E.g = g; E.next = t + b.duration + lerp(GP[0], GP[1], Math.random()); } }
    }
    function slide(kind, vol = 1) {   // 슬라이딩 '쓱': 미끄러지는 동안 이어서(끝나기 전에 다음 쓱), 멈추면 금방 잦아듦. kind: 'ice'|'forest'|'sand'|'sea'|null
      if (!ready) return; const t = ac.currentTime, Q = SC.slide; if (!Q) return;
      if (sl && sl.kind !== kind) { sl.g.gain.setTargetAtTime(0, t, 0.09); try { sl.src.stop(t + 0.6); } catch (_) {} sl = null; }
      if (!kind) return; const b = buf['slide_' + kind]; if (!b) return; const v = clamp(vol, 0, 1) * (Q[kind] ?? 1);
      if (!sl || t >= sl.next) { const src = ac.createBufferSource(), g = ac.createGain(), r = lerp(Q.rate[0], Q.rate[1], Math.random()) * (kind === 'sea' ? (Q.seaRate ?? 1) : 1); src.buffer = b; src.playbackRate.value = r; g.gain.value = v; src.connect(g); g.connect(master); src.start(); sl = { kind, src, g, next: t + b.duration / r * Q.repeat }; plays++; S.sndLast = 'slide_' + kind; }
      else sl.g.gain.setTargetAtTime(v, t, 0.12);
    }
    let rustleAt = 0; function rustle(k = 1) { const now = performance.now(), R = SC.rustle || { vol: 0.2, every: 0.3 }; if (now - rustleAt < R.every * 1000) return; rustleAt = now; play('slide_forest', R.vol * k, lerp(1.05, 1.35, Math.random())); }   /* 굴에 끼어 움직일 때마다 작게 부시럭 (숲 슬라이딩) */
    let plays = 0; const play0 = play; play = (...a) => { plays++; S.sndLast = Array.isArray(a[0]) ? a[0][0] : a[0]; return play0(...a); };
    return { music, get musicOn() { return !!(mu && !mu.done); }, play: (...a) => play(...a), step, splash, update, slide, rustle: (k) => rustle(k), flap: () => play('flap', SC.vol.flap ?? 0.4, lerp(0.96, 1.06, Math.random())), get sliding() { return sl ? sl.kind : null; }, get state() { return ac ? ac.state : 'none'; }, get ready() { return ready; }, get plays() { return plays; }, gain: (k) => (loops[k] ? +loops[k].v.toFixed(2) : ev[k] ? +ev[k].v.toFixed(2) : null), get count() { return Object.keys(buf).length; }, suspendForTest: () => ac && ac.suspend() };
  })();
  function soundMix() {   // 지금 장소에 맞는 배경 소리 크기 (멀어지면 줄고 가까워지면 커짐)
    const SC = C.SOUND, out = {}; if (!SC) return out; const T = S.story, p = S.p;
    if (T) {
      if (T.scene === 'fall') return out;   /* 구덩이 떨어지는 동안은 떨어지는 소리만 */
      { const Q = SC.slide, pp = T.cfg && T.cfg.penPx; if (Q && pp) {   /* 슬라이딩: 땅 = 숲(동굴 얼음 턱 = 빙하), 물 가르기 = 바다 */
          if (T.tob && (T.phase === 'walk' || T.phase === 'ledge' || T.phase === 'rock')) out._slide = [T.scene === 'cave' ? 'ice' : 'forest', smooth(Q.speed[0], Q.speed[1], Math.abs(T.v || 0) / (pp * 2.6))];
          else if (T.dashOn && T.phase === 'swim') out._slide = ['sea', smooth(Q.speed[0], Q.speed[1], Math.abs(T.vx || 0) / (pp * 2.2))]; } }
      const wet = T.phase === 'under' || T.phase === 'rise' || T.phase === 'hole';
      if (T.scene === 'cave') { if (wet) out.dive = 1; else out.cave = 1; }   /* 동굴: 물 위·헤엄 = 동굴 소리, 잠수하면 잠수 소리 */
      if (T.scene === 'island' && T.cfg) { if (wet) { const LU = SC.lakeUnder || [0.05, 0.3, 0.85], dk = clamp((T.y - T.cfg.water) / Math.max(1, T.art.h - T.cfg.water), 0, 1); out.dive = 1; out.lake = LU[1] * (1 - smooth(LU[0], LU[2], dk)); }   /* 잠수 중: 가장 깊은 곳은 새소리 안 들림 → 올라올수록 살짝 → 물 밖은 또렷 */ else out.lake = 1;
        const FC = T.cfg.falls; if (FC && !wet) { let d = Infinity; for (const F of FC.list) { const ax = F.top[0], ay = F.top[1], bx = F.bot[0], by = F.bot[1], dx = bx - ax, dy = by - ay, u = clamp(((T.x - ax) * dx + (T.y - ay) * dy) / (dx * dx + dy * dy || 1), 0, 1); d = Math.min(d, Math.hypot(ax + dx * u - T.x, ay + dy * u - T.y)); }
          const P0 = T.cfg.penPx; out.waterfall = 1 - smooth(SC.waterfall[0] * P0, SC.waterfall[1] * P0, d); }   /* 폭포: 가까우면 크게, 멀어지면 작게·안 들림 */
        if (T.credit > 0) for (const k in out) out[k] *= 1 - 0.5 * T.credit; }
      return out;
    }
    { const air = !!p.air; if (S.sndAir && !air && (p.mode === 'floe' || p.mode === 'island') && !(S.bur && (S.bur.phase === 'trip' || S.bur.phase === 'enter' || S.bur.phase === 'stuck' || S.bur.phase === 'pop'))) SND.step(p.mode === 'floe' ? 'ice' : (IT && inlandDist(p.x, p.y) < IT.zones[0].to ? 'sand' : 'forest'), 1.15); S.sndAir = air; }   /* 점프 착지 발소리 (빙하 · 모래 · 숲) */
    { const Q = SC.slide; if (Q && p.sliding && !p.air) { const sp = Math.hypot(p.vx, p.vy), k = p.mode === 'floe' ? 'ice' : p.mode === 'water' ? 'sea' : (IT && inlandDist(p.x, p.y) < IT.zones[0].to ? 'sand' : 'forest');
        out._slide = [k, smooth(Q.speed[0], Q.speed[1], sp / (p.mode === 'island' ? 2.6 : 3.2))]; } }   /* 슬라이딩: 빙하 위 · 해안 모래 · 숲 · 물 가르기 */
    if (!IT || !S.islands || !S.islands[0]) { out.sea = 1; return out; }
    const inl = inlandDist(p.x, p.y);   /* 해안선에서 안쪽(+)·바다 쪽(−) 거리 */
    out.sea = 1 - smooth(SC.seaInland[0], SC.seaInland[1], inl);   /* 파도(빙하 바다): 바다에 있을 땐 늘, 땅 안쪽으로 들어가면 사라짐 */
    out.coast = 1 - smooth(SC.coast[0], SC.coast[1], Math.abs(inl));   /* 해안: 바닷가 바위·해안선 근처에서 커짐 */
    out.forest = out.forest_night = smooth(SC.forestIn[0], SC.forestIn[1], inl);   /* 숲속: 바다 다음 육지 안쪽(구덩이 전까지) */
    if (S.bur && (S.bur.phase === 'pop' || S.bur.phase === 'story')) { out.forest *= 0.3; out.forest_night *= 0.3; }
    return out;
  }

  // ── 루프: 60Hz 고정 단계 + 프레임 저하 시 입자 수 줄이기 ──────
  let last = performance.now(), acc = 0, frameAvg = 1 / 60, qBad = 0, qGood = 0;
  S.quality = 1;
  function frame(now) {
    const real = Math.max(0, (now - last) / 1000);
    last = now;
    frameAvg += (Math.min(real, 0.1) - frameAvg) * 0.05;
    if (frameAvg > 1 / 45) S.quality = Math.max(0.5, S.quality - 0.01);
    else if (frameAvg < 1 / 56) S.quality = Math.min(1, S.quality + 0.002);
    { const Q = C.quality;                                     // 품질 단계: 느리면 해상도 한 단계 낮춤, 넉넉하면 올림
      if (Q) {
        qBad = frameAvg > 1 / Q.downFps ? qBad + real : 0; qGood = frameAvg < 1 / Q.upFps ? qGood + real : 0;
        if (qBad > Q.downAfter && (S.qTier || 0) < Q.tiers.length - 1) { S.qTier = (S.qTier || 0) + 1; qBad = 0; }
        if (qGood > Q.upAfter && (S.qTier || 0) > 0) { S.qTier--; qGood = 0; }
      } }
    acc += Math.min(real, 0.1);
    requestAnimationFrame(frame);   // 먼저 다음 프레임을 걸어 둠: 이번 프레임에 예외가 나도 게임이 멈추거나 초기화되지 않음
    let n = 0; const pf0 = PF ? performance.now() : 0;
    try { while (acc >= STEP && n < 6) { step(STEP); acc -= STEP; n++; } }
    catch (err) { acc = 0; if (!S.loopErr || S.loopErr !== String(err)) { S.loopErr = String(err); console.error('step', err); } }
    if (n === 6) acc = 0;
    const pf1 = PF ? performance.now() : 0;
    try { const mx = soundMix(), sd = mx._slide; { const T9 = S.story, cr = T9 && T9.phase === 'finale' ? clamp((T9.t || 0) / (C.SOUND.endingIn ?? 1.2), 0, 1) : 0, on = SND.music('ending', cr * (C.SOUND.vol.ending ?? 0.8));   /* 엔딩 음악: 도착해 카메라가 올라가기 시작하면 바로. 음악이 나는 동안 배경 소리는 줄임 */ S.sndDuck = (S.sndDuck || 0) + ((on ? cr : 0) - (S.sndDuck || 0)) * 0.02; const dk = 1 - (C.SOUND.endingDuck ?? 0.6) * S.sndDuck; if (dk < 0.999) for (const k in mx) if (k !== '_slide') mx[k] *= dk; } SND.update(mx); if (sd && sd[1] > 0.02) SND.slide(sd[0], sd[1]); else SND.slide(null); } catch (_) {}
    try { draw(real); }
    catch (err) { try { ctx.restore(); } catch (_) {} ctx.setTransform(DPR, 0, 0, DPR, 0, 0); ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over'; if (!S.drawErr || S.drawErr !== String(err)) { S.drawErr = String(err); console.error('draw', err); } }
    if (PF) { PF.end(performance.now() - pf0, pf1 - pf0); S.qTier = 0; S.quality = 1; }   // 측정 중엔 자동 품질 조정 고정 (같은 조건 비교)
  }

  // ── 프로파일러 (?profile=1): 구간별 시간 · 캔버스 호출 수 · 힙. 꺼져 있으면 아무것도 감싸지 않음 ──────
  const PF = (() => {
    let on = false, sync = false; try { const v = new URLSearchParams(location.search).get('profile'); on = v === '1' || v === 'sync'; sync = v === 'sync'; } catch (_) {}   // sync: 구간 끝마다 1픽셀 읽어 쌓인 그리기를 그 구간에 정확히 매김
    if (!on) return null;
    const N = 3600, sec = {}, fr = new Float32Array(N), st = new Float32Array(N), dc = new Uint32Array(N), hp = new Float64Array(N); let i = 0, n = 0, calls = 0, gc = 0, lastHeap = 0, depth = 0;
    const CP = CanvasRenderingContext2D.prototype;
    ['drawImage', 'fill', 'stroke', 'fillRect', 'strokeRect', 'putImageData', 'fillText', 'clearRect', 'getImageData'].forEach((m) => { const f = CP[m]; CP[m] = function () { calls++; return f.apply(this, arguments); }; });
    const wrap = (name, fn) => { const a = sec[name] = { t: new Float32Array(N), cur: 0, c: 0, cc: 0 }; return function () { if (depth > 0) return fn.apply(this, arguments); depth++; const t0 = performance.now(), c0 = calls; try { return fn.apply(this, arguments); } finally { if (sync) ctx.getImageData(0, 0, 1, 1); a.cur += performance.now() - t0; a.cc += calls - c0; depth--; } }; };
    const pct = (arr, k, q) => { const v = Array.from(arr.subarray(0, k)).sort((x, y) => x - y); return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : 0; };
    const avg = (arr, k) => { let s = 0; for (let j = 0; j < k; j++) s += arr[j]; return k ? s / k : 0; };
    return { wrap,
      end(tf, ts) { fr[i] = tf; st[i] = ts; dc[i] = calls; calls = 0; const m = performance.memory; const h = m ? m.usedJSHeapSize : 0; if (lastHeap && h < lastHeap - 2e5) gc++; lastHeap = h; hp[i] = h;
        for (const k in sec) { sec[k].t[i] = sec[k].cur; sec[k].cur = 0; sec[k].c += sec[k].cc; sec[k].cc = 0; } i = (i + 1) % N; n = Math.min(N, n + 1); },
      reset() { i = 0; n = 0; gc = 0; for (const k in sec) sec[k].c = 0; },
      report() { const k = n, rows = Object.keys(sec).map((name) => ({ name, avg: avg(sec[name].t, k), p95: pct(sec[name].t, k, 0.95), calls: k ? sec[name].c / k : 0 })).filter((r) => r.avg > 0.005).sort((a, b) => b.avg - a.avg);
        return { frames: k, frame: { avg: avg(fr, k), p95: pct(fr, k, 0.95), p99: pct(fr, k, 0.99) }, step: { avg: avg(st, k), p95: pct(st, k, 0.95) }, drawCalls: avg(dc, k), heapMB: (hp[(i + N - 1) % N] || 0) / 1048576, gcEvents: gc, rows }; } };
  })();
  if (PF) { drawSky = PF.wrap('drawSky', drawSky); drawStars = PF.wrap('drawStars', drawStars); drawMoon = PF.wrap('drawMoon', drawMoon); drawWaterTone = PF.wrap('drawWaterTone', drawWaterTone); drawShallows = PF.wrap('drawShallows', drawShallows); drawShoreTrain = PF.wrap('drawShoreTrain', drawShoreTrain); drawSwell = PF.wrap('drawSwell', drawSwell); drawPlankton = PF.wrap('drawPlankton', drawPlankton); drawStreams = PF.wrap('drawStreams', drawStreams); drawContours = PF.wrap('drawContours', drawContours); drawWater = PF.wrap('drawWater', drawWater); drawFlowLines = PF.wrap('drawFlowLines', drawFlowLines); drawReflection = PF.wrap('drawReflection', drawReflection); snapSeaForFeather = PF.wrap('snapSeaForFeather', snapSeaForFeather); drawIslandGround = PF.wrap('drawIslandGround', drawIslandGround); drawSimShore = PF.wrap('drawSimShore', drawSimShore); drawShoreWash = PF.wrap('drawShoreWash', drawShoreWash); drawShoreFeather = PF.wrap('drawShoreFeather', drawShoreFeather); drawIslandPrints = PF.wrap('drawIslandPrints', drawIslandPrints); snapRockGround = PF.wrap('snapRockGround', snapRockGround); drawFloe = PF.wrap('drawFloe', drawFloe); drawTree = PF.wrap('drawTree', drawTree); drawRock = PF.wrap('drawRock', drawRock); drawLandFirefly = PF.wrap('drawLandFirefly', drawLandFirefly); drawPenguin = PF.wrap('drawPenguin', drawPenguin); drawStuckSprite = PF.wrap('drawStuckSprite', drawStuckSprite); drawForestLayer = PF.wrap('drawForestLayer', drawForestLayer); drawForestDark = PF.wrap('drawForestDark', drawForestDark); drawFrontDark = PF.wrap('drawFrontDark', drawFrontDark); drawForestMist = PF.wrap('drawForestMist', drawForestMist); drawBurrowBack = PF.wrap('drawBurrowBack', drawBurrowBack); drawBurrowFront = PF.wrap('drawBurrowFront', drawBurrowFront); drawFogLayers = PF.wrap('drawFogLayers', drawFogLayers); drawNearFog = PF.wrap('drawNearFog', drawNearFog); drawPlanktonOverFog = PF.wrap('drawPlanktonOverFog', drawPlanktonOverFog); drawDither = PF.wrap('drawDither', drawDither); burrowZoom = PF.wrap('burrowZoom', burrowZoom); drawUI = PF.wrap('drawUI', drawUI); drawUnder = PF.wrap('drawUnder', drawUnder); updateRig = PF.wrap('updateRig', updateRig); window.__prof = PF; }

  resize();
  reset();
  requestAnimationFrame(frame);

  if (C.debugArt) { const box = document.createElement('div'); box.style.cssText = 'position:fixed;right:6px;bottom:6px;max-width:46vw;font:10px/1.3 monospace;color:#9fe;background:rgba(0,0,0,0.6);padding:4px 6px;z-index:20;pointer-events:none;white-space:pre-wrap';
    document.body.appendChild(box); setInterval(() => { try { const d = artDiag(); console.log('[art]', JSON.stringify(d)); box.textContent = JSON.stringify(d, null, 0); } catch (e) { box.textContent = 'artDiag error ' + e; } }, 1000); }
  function debugStory(key) {   // 테스트용: 이야기 장면 바로 열기
    S.bur.phase = 'dark'; startStory(); const T = S.story; T.fade = 0;
    if (key === 'cave') { const go = () => { if (storyArt('cave')) stEnterCave(T); else setTimeout(go, 50); }; go(); }
    if (key === 'island') { stEnterIsland(T); }
  }
  window.__game = { artDiag, debugStory, stPathAt, SND, soundMix, peachScreen: () => { const T = S.story; return [stX(T, T.peach.x), stY(T, T.peach.y)]; }, faScreen: (X, Y) => faScreen(X, Y), reliefOff: 1, drawPenguinFigure, penguinView, surfaceAt, get sim() { return sim; }, drawFrame: () => draw(1 / 60), step, keys, STEP, penScale, floeTopAt, terrainHeightAt, depthAt, S, C, cam, layout, pointers, project, reset, screenDirToWorld, lum, activeFloes, jumpMaxDist };
})();
