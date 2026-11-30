#!/usr/bin/env node
/** 지표 정의 자체 점검(합성 이미지). 사용: node tools/metrics/selftest.js */
const { measure, sunScreen } = require('./metrics');

function make(W, H, fn) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [r, g, b] = fn(x, y); const i = 4 * (y * W + x);
    data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
  }
  return { data, W, H };
}
let fail = 0;
const ok = (name, cond, v) => { console.log(`${cond ? '✓' : '✗'} ${name}`, v); if (!cond) fail++; };
const rnd = (s) => () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);

// 1. 하늘 + 구름: 왼쪽(해 쪽)은 밝고 오른쪽은 어두움 → 반대/해쪽 < 0.5
const W = 256, H = 256;
const cloud = make(W, H, (x, y) => (y > 64 && y < 192 ? (() => { const v = 250 - 160 * x / W; return [v, v, v]; })() : [70, 130, 220]));
const m1 = measure(cloud, { sunPx: { x: -50, y: 128 } });
ok('구름 비율 ≈ 0.5', Math.abs(m1.cloudFrac - 0.5) < 0.02, m1.cloudFrac);
ok('반대/해쪽 대비 < 0.5', m1.shade.antiOverSun < 0.5, m1.shade);
const flat = make(W, H, (x, y) => (y > 64 && y < 192 ? [230, 230, 230] : [70, 130, 220]));
ok('평평한 구름은 대비 ≈ 1', measure(flat, { sunPx: { x: -50, y: 128 } }).shade.antiOverSun > 0.95, '');

// 2. 고른 회색에 고립 점 100개 → 점 지표가 잡음
const R = rnd(7);
const dots = new Set(); while (dots.size < 100) dots.add(Math.floor(R() * (W - 4) + 2) + Math.floor(R() * (H - 4) + 2) * W);
const sp = make(W, H, (x, y) => (dots.has(y * W + x) ? [10, 10, 10] : [180, 180, 180]));
const m2 = measure(sp);
ok('고립 어두운 점을 잡음', m2.speckle.darkPer1k > 1.2 && m2.speckle.brightPer1k === 0, m2.speckle);
ok('점 없는 그림은 0', measure(flat).speckle.darkPer1k === 0, '');

// 3. 저해상도(×4 최근접 확대) 잡음 → 주기 4px 봉우리, 매끈한 잡음보다 규칙 지표 큼
const lo = new Float32Array((W / 4) * (H / 4)).map(rnd(3));
const blocky = make(W, H, (x, y) => { const v = 60 + 150 * lo[(y >> 2) * (W / 4) + (x >> 2)]; return [v, v, v]; });
const R2 = rnd(5);
const fine = make(W, H, () => { const v = 60 + 150 * R2(); return [v, v, v]; });
const fb = measure(blocky).fourier, ff = measure(fine).fourier;
ok('확대 격자는 규칙 지표 > 잡음', fb.peakRatio > ff.peakRatio + 0.3, { blocky: fb, fine: ff });

// 4. 해 투영: 시선과 같은 방향이면 화면 가운데
const s = sunScreen({ az: 180, el: 30, fov: 60 }, { az: 180, el: 30 }, 390, 844);
ok('해 투영 가운데', Math.abs(s.x - 195) < 1 && Math.abs(s.y - 422) < 1, s);
const s2 = sunScreen({ az: 180, el: 30, fov: 60 }, { az: 200, el: 30 }, 390, 844);
ok('해가 서쪽(오른쪽)이면 x 증가', s2.x > 195, s2);

process.exit(fail ? 1 : 0);
