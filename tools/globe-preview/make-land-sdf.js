#!/usr/bin/env node
/**
 * 위성 지표 영상(Blue Marble World.topo, 물 = 아주 어두운 색 — 깊은 바다 (2,5,20), 얕은 바다 · 내해는 조금 다름)에서 육지 SDF(회색 PNG)를 만듦(2026-12-02).
 *   node tools/globe-preview/make-land-sdf.js World.topo.2004-06.png assets/earth/land_sdf_4096.png [4096]
 * 값: 128 = 해안, 위 = 육지, 아래 = 바다. 1 화소당 K 단계(셰이더의 얕은 바다 띠 0.32~0.498 ≈ 46 단계 ≈ 약 10 화소 ≈ 적도 100 km).
 * 거리 변환은 Felzenszwalb–Huttenlocher 1D 두 번(정확한 유클리드). 경도 이음매는 무시(태평양 한가운데라 영향 작음).
 */
const fs = require('fs'), path = require('path');
const { PNG } = require(path.join(__dirname, '../qr-report/node_modules/pngjs'));
const [src, out, Wt = '4096'] = process.argv.slice(2);
const K = 4.0;
const img = PNG.sync.read(fs.readFileSync(src));
const W = +Wt, H = W / 2;
// 대상 격자 화소마다 원본 2×2 표본 다수결로 육지/바다(가장자리 깔끔하게).
const land = new Uint8Array(W * H);
const isLand = (x, y) => {
  x = Math.min(img.width - 1, Math.max(0, x)); y = Math.min(img.height - 1, Math.max(0, y));
  const i = (y * img.width + x) * 4, r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
  // 물: 깊은 바다 (2,5,20) 외에 얕은 바다 · 내해도 아주 어두운 색((0,7,10) 북해 · (0,0,3) 황해 · (0,6,4) 발트해 · (0,4,2) 카스피해).
  //   빨강 ≤ 4 · 초록 ≤ 12 · 합 ≤ 40 이면 물(가장 어두운 숲도 빨강 ~20 이상).
  return !(r <= 4 && g <= 12 && r + g + b <= 40);
};
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  let n = 0;
  for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]])
    n += isLand(Math.floor((x + dx) / W * img.width), Math.floor((y + dy) / H * img.height));
  land[y * W + x] = n >= 2 ? 1 : 0;
}
const INF = 1e20;
function edt1d(f, n, d, v, z) {
  let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
}
function edt(target) {   // 각 화소에서 target 값(0/1)인 가장 가까운 화소까지 거리(화소)
  const g = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) g[i] = land[i] === target ? 0 : INF;
  const n = Math.max(W, H), f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < W; x++) { for (let y = 0; y < H; y++) f[y] = g[y * W + x]; edt1d(f, H, d, v, z); for (let y = 0; y < H; y++) g[y * W + x] = d[y]; }
  for (let y = 0; y < H; y++) { for (let x = 0; x < W; x++) f[x] = g[y * W + x]; edt1d(f, W, d, v, z); for (let x = 0; x < W; x++) g[y * W + x] = Math.sqrt(d[x]); }
  return g;
}
const toSea = edt(0), toLand = edt(1);
// 부호 거리를 화소 단위로 모은 뒤 가우스(σ ≈ 1.2 화소, 5×5)로 부드럽게 — 땅/물을 화소마다 딱 잘라 만든 격자의 계단이
//   해안 경계(128)에 그대로 남아, 크게 확대하면 계단 도트로 보였음(2026-12-02). 원본(5400, ~7 km)보다 세밀해지진 않고 모서리만 둥글게.
const sd = new Float32Array(W * H);
for (let i = 0; i < W * H; i++) sd[i] = land[i] ? (toSea[i] - 0.5) : -(toLand[i] - 0.5);
const G = [1, 4, 6, 4, 1];
const tmp = new Float32Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  let a = 0; for (let k = -2; k <= 2; k++) a += G[k + 2] * sd[y * W + ((x + k + W) % W)]; tmp[y * W + x] = a / 16;
}
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  let a = 0; for (let k = -2; k <= 2; k++) a += G[k + 2] * tmp[Math.min(H - 1, Math.max(0, y + k)) * W + x]; sd[y * W + x] = a / 16;
}
const png = new PNG({ width: W, height: H, colorType: 0, inputColorType: 0, bitDepth: 8, inputHasAlpha: false });
const buf = Buffer.alloc(W * H);
for (let i = 0; i < W * H; i++) {
  // 육지면 바다까지 거리(+), 바다면 육지까지 거리(−). 해안 경계가 화소 사이에 오도록 0.5 빼기.
  buf[i] = Math.max(0, Math.min(255, Math.round(128 + sd[i] * K)));
}
png.data = buf;
fs.writeFileSync(out, PNG.sync.write(png, { colorType: 0, inputColorType: 0, inputHasAlpha: false }));
let nl = 0; for (let i = 0; i < W * H; i++) nl += land[i];
console.log(`${out} ${W}x${H} 육지 ${(100 * nl / (W * H)).toFixed(1)}% · ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
