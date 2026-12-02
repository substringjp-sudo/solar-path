#!/usr/bin/env node
/**
 * 육지 고도 지도(정거원통 2048×1024, 8비트 회색) — AWS 공개 고도 타일(terrarium, 앱 DEM 과 같은 출처) z3(64 장)을 받아 다시 투영(2026-12-02).
 *   node tools/globe-preview/make-land-elev.js <tileCacheDir> assets/earth/elev_2048.png
 * 값 v: 고도 h = 9000 m · (v/255)² (낮은 땅을 촘촘히), 0 = 바다·0 m 이하. 위도 ±85.05° 밖은 가장자리 행을 늘림.
 * 지구본 산(높이 과장 4 배)과 산 음영용 — 앱 내장 DEM(z0 256 px, 약 150 km)보다 8 배 촘촘.
 */
const fs = require('fs'), path = require('path'), https = require('https');
const { PNG } = require(path.join(__dirname, '../qr-report/node_modules/pngjs'));
const [cache, out] = process.argv.slice(2); const HMAX = 9000;
const Z = 3, N = 1 << Z, T = 256, W = 2048, H = 1024, DMAX = 8000;
fs.mkdirSync(cache, { recursive: true });
const get = (url, file) => new Promise((res, rej) => {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) return res();
  https.get(url, { headers: { 'User-Agent': 'globe-preview/1.0' } }, r => {
    if (r.statusCode !== 200) return rej(new Error(url + ' ' + r.statusCode));
    const ws = fs.createWriteStream(file); r.pipe(ws); ws.on('finish', res);
  }).on('error', rej);
});
(async () => {
  const tiles = [];
  for (let x = 0; x < N; x++) for (let y = 0; y < N; y++) tiles.push([x, y]);
  for (let i = 0; i < tiles.length; i += 8)
    await Promise.all(tiles.slice(i, i + 8).map(([x, y]) => get(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${Z}/${x}/${y}.png`, path.join(cache, `${Z}_${x}_${y}.png`))));
  const M = N * T, elev = new Float32Array(M * M);   // 메르카토르 모자이크
  for (const [tx, ty] of tiles) {
    const p = PNG.sync.read(fs.readFileSync(path.join(cache, `${Z}_${tx}_${ty}.png`)));
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
      const i = (y * T + x) * 4;
      elev[(ty * T + y) * M + tx * T + x] = p.data[i] * 256 + p.data[i + 1] + p.data[i + 2] / 256 - 32768;
    }
  }
  const sample = (u, v) => {   // 쌍선형(경도 이음매 감음)
    const fx = u * M - 0.5, fy = Math.min(M - 1.001, Math.max(0, v * M - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
    const X = (x) => ((x % M) + M) % M, e = (x, y) => elev[y * M + X(x)];
    return (e(x0, y0) * (1 - ax) + e(x0 + 1, y0) * ax) * (1 - ay) + (e(x0, y0 + 1) * (1 - ax) + e(x0 + 1, y0 + 1) * ax) * ay;
  };
  const png = new PNG({ width: W, height: H, colorType: 0, inputColorType: 0, bitDepth: 8, inputHasAlpha: false });
  const buf = Buffer.alloc(W * H);
  for (let y = 0; y < H; y++) {
    const lat = Math.max(-85.05, Math.min(85.05, 90 - (y + 0.5) / H * 180)) * Math.PI / 180;
    const v = 0.5 - Math.log(Math.tan(Math.PI / 4 + lat / 2)) / (2 * Math.PI);
    for (let x = 0; x < W; x++) {
      const h = sample((x + 0.5) / W, v);
      buf[y * W + x] = h <= 0 ? 0 : Math.max(1, Math.round(255 * Math.sqrt(Math.min(h, HMAX) / HMAX)));
    }
  }
  png.data = buf;
  fs.writeFileSync(out, PNG.sync.write(png, { colorType: 0, inputColorType: 0, inputHasAlpha: false }));
  console.log(`${out} ${W}x${H} · ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
})();
