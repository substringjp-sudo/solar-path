#!/usr/bin/env node
/**
 * 이미지 지표 CLI — 하네스 PNG · 폰 스크린샷 · 사진(JPEG)에 같은 코드(metrics.js).
 *
 *   node tools/metrics/measure.js <이미지…> [--job jobs.json] [--sun x,y] [--sky-frac 0.7] [--json]
 *
 *  - 하네스 출력(`<이름>.png` 옆에 `<이름>.alpha.png`)이면 알파를 구름 마스크로 씁니다.
 *  - `--job`: 하네스 잡 파일. 이미지 이름 = 잡 이름이면 잡의 시선(az · el · fov)과
 *    날짜 · 위치로 해 위치를 계산해 해 쪽 / 반대편 음영대비를 냅니다.
 *  - `--sun x,y`: 해의 화면 좌표(화소)를 직접 줄 때(사진 · 폰 스크린샷).
 *  - `--sky-frac`: 위에서부터 하늘인 비율(사진의 지면 · 건물 제외).
 * 의존성: tools/qr-report 의 pngjs · jpeg-js (`cd tools/qr-report && npm install`).
 */
const fs = require('fs');
const path = require('path');
const NM = path.join(__dirname, '../qr-report/node_modules');
const { PNG } = require(path.join(NM, 'pngjs'));
const jpeg = require(path.join(NM, 'jpeg-js'));
const { measure } = require('./metrics');

function load(file) {
  const buf = fs.readFileSync(file);
  if (/\.png$/i.test(file)) { const p = PNG.sync.read(buf); return { data: p.data, W: p.width, H: p.height }; }
  const j = jpeg.decode(buf, { useTArray: true });
  return { data: j.data, W: j.width, H: j.height };
}

/** NOAA 간이식 해 방위(0 = 북, 90 = 동) · 고도(도). 해 쪽/반대편을 나누는 데는 0.1° 정도면 충분. */
function sunAzEl(iso, lat, lon) {
  const d2r = Math.PI / 180, t = new Date(iso);
  const jd = t.getTime() / 864e5 + 2440587.5, n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360, g = ((357.528 + 0.9856003 * n) % 360) * d2r;
  const lam = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * d2r, eps = (23.439 - 4e-7 * n) * d2r;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam)), dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const gmst = (18.697374558 + 24.06570982441908 * n) % 24;
  const ha = ((gmst * 15 + lon) * d2r) - ra;
  const la = lat * d2r;
  const el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(la) - Math.sin(la) * Math.cos(ha));
  return { az: ((az / d2r) + 360) % 360, el: el / d2r };
}

const args = process.argv.slice(2);
const files = [];
const opt = { json: false };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--job') opt.job = args[++i];
  else if (a === '--sun') opt.sun = args[++i].split(',').map(Number);
  else if (a === '--sky-frac') opt.skyFrac = +args[++i];
  else if (a === '--json') opt.json = true;
  else files.push(a);
}
if (!files.length) { console.error('사용: node tools/metrics/measure.js <이미지…> [--job jobs.json] [--sun x,y] [--sky-frac f] [--json]'); process.exit(1); }

let jobs = [];
if (opt.job) { const j = JSON.parse(fs.readFileSync(opt.job, 'utf8')); jobs = Array.isArray(j) ? j : [j]; }

const results = [];
for (const f of files) {
  if (/\.alpha\.png$/i.test(f)) continue;
  const img = load(f);
  const o = { skyFrac: opt.skyFrac };
  const alphaFile = f.replace(/\.png$/i, '.alpha.png');
  if (alphaFile !== f && fs.existsSync(alphaFile)) {
    const a = load(alphaFile);
    if (a.W === img.W && a.H === img.H) { o.alpha = new Float32Array(a.W * a.H); for (let i = 0; i < a.W * a.H; i++) o.alpha[i] = a.data[4 * i] / 255; }
  }
  const name = path.basename(f).replace(/\.(png|jpe?g)$/i, '');
  const job = jobs.find((j) => j.name === name);
  if (opt.sun) o.sunPx = { x: opt.sun[0], y: opt.sun[1] };
  else if (job && job.input) {
    const inp = job.input;
    o.view = { az: inp.az, el: inp.el, fov: inp.fov ?? 60 };
    o.sun = sunAzEl(inp.date, inp.lat, inp.lon);
  }
  const m = measure(img, o);
  m.file = f; m.mask = o.alpha ? 'alpha' : 'color';
  if (o.sun) m.sunAzEl = { az: +o.sun.az.toFixed(2), el: +o.sun.el.toFixed(2) };
  results.push(m);
}

if (opt.json) console.log(JSON.stringify(results, null, 1));
else {
  const rows = results.map((m) => ({
    파일: path.basename(m.file), 마스크: m.mask, 휘도: m.mean.lum, 구름: m.cloudFrac,
    'p10/p95': m.shade.ratio, '반대/해쪽': m.shade.antiOverSun ?? '-',
    '점(어둠)': m.speckle.darkPer1k, '점(밝음)': m.speckle.brightPer1k,
    '규칙log10': m.fourier?.peakRatio ?? '-', '주기px': m.fourier?.periodPx ?? '-',
  }));
  console.table(rows);
}
module.exports = { sunAzEl };
