/**
 * 먼 도시: 밤 불빛 중간값 · 도시 구조 몫 · 타일 너머 건물(farCitySynth) · 윤곽 방향 싣기.
 * 실행: node tools/audit/verify-city-structure.js   (받는 자료 없음 — 만든 도시로만 검사)
 */
const path = require('path'); const fs = require('fs'); const Module = require('module'); const ts = require('typescript');
const ROOT = path.resolve(__dirname, '../..');
// 앱 소스를 그대로 읽음: .ts 는 그 자리에서 옮기고, 기기 모듈은 빈 것으로
require.extensions['.ts'] = (m, f) => m._compile(ts.transpileModule(fs.readFileSync(f, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, f);
const load = Module._load;
Module._load = function (id, ...rest) { return /native-bake|^react-native$|^expo/.test(id) ? {} : load.call(this, id, ...rest); };
const M = Object.assign({}, ...['nightRadiance', 'cityStructure', 'farCitySynth', 'farBuildingsLoad'].map(f => require(path.join(ROOT, `src/utils/buildings/${f}.ts`))));
let fail = 0, n = 0;
const ok = (c, m, v) => { n++; if (!c) fail++; console.log(`  ${c ? 'PASS' : 'FAIL'}: ${m}${v === undefined ? '' : ` (${v})`}`); };

// 1) 복사량 되돌리기 · 중간값
ok(Math.abs(M.RADIANCE_OF_GRAY[255] - 38.2) < 1e-4 && M.RADIANCE_OF_GRAY[7] === 0 && M.RADIANCE_OF_GRAY[0] === -1, '회색 → 복사량: 7 = 0, 255 = 38.2, 0 = 자료 없음');
ok(M.medianGray([[100], [255], [0], [104], [96]].map(a => Uint8Array.from(a)))[0] === 100, '하루 튐(255)과 빈 화소(0)가 중간값을 못 흔듦');

// 2) 구조 몫: 상한에 붙은 도시 가운데 큰길이 모인 곳은 ↑, 빈 주택가는 ↓, 둘레 평균은 1 근처
const N = 800, HALF = 60000, act = new Float32Array(N * N);
for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) if (i % (Math.hypot(i - 400, j - 400) < 12 ? 6 : 24) === 0) act[j * N + i] = 1;
(async () => {
  const share = await M.shareOf(act, N, HALF, () => 1);
  const at = (i, j) => (share[j * N + i] / 255) * M.SHARE_MAX;
  let sum = 0, c = 0; for (let j = 300; j < 500; j++) for (let i = 300; i < 500; i++) { sum += at(i, j); c++; }
  ok(at(402, 400) > 2 && at(444, 430) < 0.7, '도심 몫 ↑ · 큰길에서 먼 곳 ↓', `${at(402, 400).toFixed(2)} · ${at(444, 430).toFixed(2)}`);
  ok(sum / c > 0.6 && sum / c < 1.1, '나누기: 평균이 크게 늘거나 줄지 않음(봉우리 상한만큼만 줆)', (sum / c).toFixed(3));
  ok(Math.abs(at(10, 400) - 1) < 0.01, '자료 밖(34 km 너머)은 1');

  // 3) 타일 너머 건물: 밝은 쪽이 촘촘 · 높고, 바다엔 없고, 받은 타일 자리엔 겹치지 않고, 같은 입력 = 같은 결과
  const lat = 34.7, lon = 135.2, m = 240, patch = new Float32Array(m * m);
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) patch[j * m + i] = i < m / 2 ? 1.2 : 0.12;   // 서쪽 도심, 동쪽 변두리
  const sample = (e, s) => (s > 8000 ? -5 : 12);
  const mk = (k) => ({ item: { lat: lat + 0.09, lon: lon - 0.02 + k * 1e-4, ring: [], heightM: 60, minHeightM: 0, isCluster: true, clusterKey: `k${k}`, clusterCover: 0.6, halfWidthM: 30, majorHalfM: 40, axisE: 1, axisS: 0, areaM2: 3000 }, distM: 10000, azDeg: 0, visibleDeg: 1 });
  const z14 = 1 << 14, tx = Math.floor(((lon - 0.0195 + 180) / 360) * z14), r = ((lat + 0.09) * Math.PI) / 180, ty = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * z14);
  const tiles = [{ key: `14/${tx}/${ty}`, picks: Array.from({ length: 40 }, (_, k) => mk(k)), bytes: 0 }];
  const run = () => M.buildSyntheticFarCityBlocks(tiles, lat, lon, { sample, eyeM: 300, ground0: 12, cityField: { patch, n: m, halfKm: 60 } });
  const t0 = process.hrtime.bigint(), a = run(), ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const west = a.filter(b => b.item.lon < lon), east = a.filter(b => b.item.lon >= lon);
  ok(a.length > 5000 && a.length <= 16000, '먼 건물 수(정점 안전선 16,000 이하)', `${a.length}채 · ${ms.toFixed(0)} ms`);
  ok(west.length > east.length * 1.5, '밝은 쪽이 더 촘촘', `${west.length} : ${east.length}`);
  ok(a.every(b => (lat - b.item.lat) * 110574 <= 8001), '바다엔 없음');
  const inTile = a.filter(b => { const rr = (b.item.lat * Math.PI) / 180; return Math.floor(((b.item.lon + 180) / 360) * z14) === tx && Math.floor(((1 - Math.log(Math.tan(rr) + 1 / Math.cos(rr)) / Math.PI) / 2) * z14) === ty; });
  ok(inTile.length === 0, '받은 타일 자리엔 겹쳐 세우지 않음');
  const b2 = run(); ok(b2.length === a.length && b2.every((b, i) => b.item.lat === a[i].item.lat && b.item.heightM === a[i].item.heightM), '같은 입력 = 같은 도시');
  const dist = [3, 8, 14, 20, 27].map((k, i, arr) => a.filter(b => b.distM >= k * 1000 && b.distM < (arr[i + 1] ?? 30) * 1000).length);
  ok(dist.every(d => d > 0), '3~30 km 모든 거리에 이어짐', dist.join(' · '));

  // 4) 윤곽 폭 · 방향 싣기(셰이더 sil_halfWidthM · sil_axis 와 같은 풀기)
  let worst = 0, worstW = 0;
  for (const w of [0.12, 5.2, 17.3, 68]) for (let d = 1; d < 90; d += 7) {
    const v = Math.fround(M.packSilSide(-1, w, Math.cos((d * Math.PI) / 180), Math.sin((d * Math.PI) / 180))), k = Math.abs(v);
    worst = Math.max(worst, Math.abs(((k - Math.floor(k)) / 0.98) * 90 - d)); worstW = Math.max(worstW, Math.abs(Math.floor(k) * 0.1 - w)); if (v >= 0) ok(false, '부호');
  }
  ok(worst < 0.05 && worstW <= 0.051, '윤곽: 방향 0.05° · 폭 0.05 m 안', `${worst.toFixed(3)}° · ${worstW.toFixed(3)} m`);
  console.log(`${n - fail} 통과 / ${fail} 실패`);
  process.exit(fail ? 1 : 0);
})();
