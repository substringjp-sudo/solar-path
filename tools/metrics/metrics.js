/**
 * **이미지 → 지표.** 하네스 PNG · 폰 스크린샷 · 사진에 같은 코드를 씁니다(로드맵 §4-1).
 *
 * 모든 값은 sRGB 표시값(0..1) 공간에서 잽니다 — 사용자가 보는 것이 그것이므로
 * (photo-ref/sky-stats.js 와 같은 선택). 여기에는 **측정 정의만** 있고 합격 문턱은
 * 없습니다. 문턱은 기준 사진에서 재서 따로 동결합니다(렌더를 보고 바꾸지 않음).
 *
 * 지표
 *  - 평균: 휘도 · RGB · 구름 화소 비율
 *  - 음영대비(shade): 구름 화소 휘도 p10/p95(해 위치 없이), 해 위치가 있으면
 *    해 반대편 1/3 구름의 p25 ÷ 해 쪽 1/3 구름의 p90 (낮을수록 대비 큼)
 *  - 점(speckle): 3×3 이웃 중앙값에서 0.12 이상 튀는 고립 극값 화소, 1000 화소당 개수(어둠/밝음 따로)
 *  - 규칙성(fourier): 휘도 2D 스펙트럼에서 같은 반지름 고리 중앙값 대비 가장 튀는 봉우리 비(peakRatio)와
 *    그 주기(화소) · 방향(도). 저해상도 확대 격자 · 줄 맞춘 무늬는 높은 비로 나옵니다.
 */

const lumOf = (r, g, b) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function pct(arr, p) {
  if (!arr.length) return NaN;
  const a = Float64Array.from(arr).sort();
  return a[Math.min(a.length - 1, Math.max(0, Math.round(p * (a.length - 1))))];
}
const r3 = (x) => (Number.isFinite(x) ? +x.toFixed(3) : null);

/** 휘도 배열(0..1). */
function luminance(img) {
  const { data, W, H } = img;
  const L = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) L[i] = lumOf(data[4 * i], data[4 * i + 1], data[4 * i + 2]) / 255;
  return L;
}

/**
 * 구름 마스크. 하네스는 `.alpha.png`(구름 불투명도)를 주므로 그것을 씁니다.
 * 없으면(사진 · 폰) 색 규칙: 파랑이 빨강보다 뚜렷이 크고 채도가 있는 화소 = 하늘.
 * `skyMask` 는 하늘 영역(지면 · 건물 제외) — 인자로 받은 y 범위.
 */
function cloudMask(img, opts = {}) {
  const { data, W, H } = img;
  const m = new Uint8Array(W * H);
  const y1 = Math.round(H * (opts.skyFrac ?? 1));
  for (let y = 0; y < y1; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (opts.alpha) { m[i] = opts.alpha[i] > 0.5 ? 1 : 0; continue; }
    const r = data[4 * i], g = data[4 * i + 1], b = data[4 * i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const sat = mx > 0 ? (mx - mn) / mx : 0;
    const blue = (b - r) / Math.max(1, b);
    m[i] = blue > 0.18 && sat > 0.15 ? 0 : 1;   // 파란 하늘이 아니면 구름(밤 · 노을은 적용 범위 밖)
  }
  for (let i = y1 * W; i < W * H; i++) m[i] = 2;  // 2 = 측정 제외
  return m;
}

/** 시선(az, el, fov 가로) 원근 투영으로 해의 화면 좌표(화소). 화면 밖이어도 좌표는 냅니다. */
function sunScreen(view, sun, W, H) {
  const d2r = Math.PI / 180;
  const dir = (az, el) => [Math.cos(el * d2r) * Math.cos(az * d2r), Math.sin(el * d2r), Math.cos(el * d2r) * Math.sin(az * d2r)]; // 북 · 위 · 동
  const f = dir(view.az, view.el);
  const up0 = [0, 1, 0];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(...a); return a.map((v) => v / l); };
  const right = norm(cross(f, up0));
  const up = cross(right, f);
  const s = dir(sun.az, sun.el);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = dot(s, f);
  const focal = (W / 2) / Math.tan((view.fov / 2) * d2r);
  if (z <= 1e-3) {
    // 뒤쪽: 화면 평면 방향만 쓰고 아주 멀리 둡니다(해 쪽 / 반대편 나누기에는 방향만 필요).
    const k = 1e5;
    return { x: W / 2 + k * dot(s, right), y: H / 2 - k * dot(s, up), behind: true };
  }
  return { x: W / 2 + focal * dot(s, right) / z, y: H / 2 - focal * dot(s, up) / z, behind: false };
}

function shade(img, L, mask, sunPx) {
  const { W, H } = img;
  const cl = [];
  for (let i = 0; i < W * H; i++) if (mask[i] === 1) cl.push(L[i]);
  const out = { p10: r3(pct(cl, 0.1)), p95: r3(pct(cl, 0.95)) };
  out.ratio = r3(out.p10 / out.p95);
  if (sunPx) {
    // 해에서의 화면 거리로 구름 화소를 셋으로 나눔(가까운 1/3 = 해 쪽, 먼 1/3 = 반대편).
    const ds = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (mask[i] === 1) ds.push([Math.hypot(x - sunPx.x, y - sunPx.y), L[i]]);
    }
    if (ds.length >= 30) {
      ds.sort((a, b) => a[0] - b[0]);
      const n3 = Math.floor(ds.length / 3);
      const near = ds.slice(0, n3).map((d) => d[1]), far = ds.slice(ds.length - n3).map((d) => d[1]);
      out.sunEdgeP90 = r3(pct(near, 0.9));
      out.antiBaseP25 = r3(pct(far, 0.25));
      out.antiOverSun = r3(out.antiBaseP25 / out.sunEdgeP90);
    }
  }
  return out;
}

/** 한 축척에서 고립 점 세기: 극값이고, 이웃 중앙값에서 0.08 이상 · 이웃 사분위 폭의 3배 이상 튐. */
function speckleAt(L, mask, W, H) {
  let dark = 0, bright = 0, n = 0;
  const nb = new Float32Array(8);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (mask[i] === 2) continue;
    n++;
    let k = 0, mn = 1e9, mx = -1e9;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const v = L[i + dy * W + dx]; nb[k++] = v; if (v < mn) mn = v; if (v > mx) mx = v;
    }
    const v = L[i];
    if (v >= mn && v <= mx) continue;            // 극값이 아니면 점 아님
    nb.sort();
    const med = (nb[3] + nb[4]) / 2, spread = nb[6] - nb[1];
    const dev = v - med;
    if (Math.abs(dev) < 0.08 || Math.abs(dev) < 3 * spread) continue;   // 이웃이 고른데 혼자 튐 = 고립 점
    if (dev < 0) dark++; else bright++;
  }
  return { dark: 1000 * dark / Math.max(1, n), bright: 1000 * bright / Math.max(1, n) };
}

/**
 * 점 격자: 저해상도 확대로 점이 2~4 화소 덩어리가 되므로 상자 축소 ×1~4 에서 각각 세고
 * 가장 많이 나온 축척을 냅니다(1000 화소당 — 그 축척의 화소 기준).
 */
function speckle(img, L, mask) {
  const { W, H } = img;
  let best = { dark: 0, bright: 0, scale: 1 };
  for (const k of [1, 2, 3, 4]) {
    const w = Math.floor(W / k), h = Math.floor(H / k);
    const Lk = new Float32Array(w * h), mk = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let s = 0, ex = 0;
      for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) {
        const i = (y * k + dy) * W + x * k + dx; s += L[i]; if (mask[i] === 2) ex = 1;
      }
      Lk[y * w + x] = s / (k * k); mk[y * w + x] = ex ? 2 : 0;
    }
    const r = speckleAt(Lk, mk, w, h);
    if (r.dark + r.bright > best.dark + best.bright) best = { ...r, scale: k };
  }
  return { darkPer1k: r3(best.dark), brightPer1k: r3(best.bright), scale: best.scale };
}

function fft1(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/** 위쪽 가운데 정사각(원본 화소 그대로, 축소 없음 — 점 격자 주기를 지키려고)의 2D 스펙트럼 봉우리. */
function fourier(img, L, opts = {}) {
  const { W, H } = img;
  const yMax = Math.round(H * (opts.skyFrac ?? 1));
  let N = 1;
  while (N * 2 <= Math.min(W, yMax, 512)) N *= 2;
  if (N < 64) return null;
  const x0 = Math.floor((W - N) / 2), y0 = 0;
  const re = [], im = [];
  let mean = 0;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) mean += L[(y0 + y) * W + x0 + x];
  mean /= N * N;
  const win = (i) => 0.5 * (1 - Math.cos(2 * Math.PI * i / (N - 1)));
  for (let y = 0; y < N; y++) {
    const r = new Float64Array(N);
    for (let x = 0; x < N; x++) r[x] = (L[(y0 + y) * W + x0 + x] - mean) * win(x) * win(y);
    re.push(r); im.push(new Float64Array(N));
    fft1(re[y], im[y]);
  }
  const cr = new Float64Array(N), ci = new Float64Array(N);
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) { cr[y] = re[y][x]; ci[y] = im[y][x]; }
    fft1(cr, ci);
    for (let y = 0; y < N; y++) { re[y][x] = cr[y]; im[y][x] = ci[y]; }
  }
  const half = N / 2;
  const rings = Array.from({ length: half + 1 }, () => []);
  const P = (x, y) => re[y][x] ** 2 + im[y][x] ** 2;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const fx = x < half ? x : x - N, fy = y < half ? y : y - N;
    const r = Math.round(Math.hypot(fx, fy));
    if (r >= 4 && r <= half) rings[r].push(P(x, y));
  }
  const med = rings.map((a) => (a.length ? pct(a, 0.5) : 0));
  let best = { ratio: 0 };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const fx = x < half ? x : x - N, fy = y < half ? y : y - N;
    const r = Math.round(Math.hypot(fx, fy));
    if (r < 4 || r > half || !med[r]) continue;
    const ratio = P(x, y) / med[r];
    if (ratio > best.ratio) best = { ratio, fx, fy, r };
  }
  return {
    size: N,
    peakRatio: r3(Math.log10(best.ratio || 1)),           // log10(봉우리 / 고리 중앙값)
    periodPx: r3(N / Math.hypot(best.fx || 0, best.fy || 1)),
    angleDeg: r3((Math.atan2(best.fy || 0, best.fx || 0) * 180 / Math.PI + 180) % 180),
  };
}

function measure(img, opts = {}) {
  const L = luminance(img);
  const mask = cloudMask(img, opts);
  const { data, W, H } = img;
  let sr = 0, sg = 0, sb = 0, sl = 0, n = 0, nc = 0;
  for (let i = 0; i < W * H; i++) {
    if (mask[i] === 2) continue;
    sr += data[4 * i]; sg += data[4 * i + 1]; sb += data[4 * i + 2]; sl += L[i]; n++;
    if (mask[i] === 1) nc++;
  }
  let sunPx = opts.sunPx || null;
  if (!sunPx && opts.view && opts.sun) sunPx = sunScreen(opts.view, opts.sun, W, H);
  return {
    size: [W, H],
    mean: { lum: r3(sl / n), rgb: [sr, sg, sb].map((v) => r3(v / n / 255)) },
    cloudFrac: r3(nc / n),
    sunPx: sunPx ? { x: Math.round(sunPx.x), y: Math.round(sunPx.y), behind: !!sunPx.behind } : null,
    shade: shade(img, L, mask, sunPx),
    speckle: speckle(img, L, mask),
    fourier: fourier(img, L, opts),
  };
}

module.exports = { measure, luminance, cloudMask, sunScreen, shade, speckle, fourier };
