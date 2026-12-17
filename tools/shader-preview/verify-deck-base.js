/**
 * METAR 층별 덱 밑면 → 장면 구름 밑면(`src/utils/weather/deckBaseObs.ts`) 합격 판정 — esbuild 로 순수 모듈만 묶음(네이티브 굽기 모듈은 빈 껍데기).
 *   node tools/shader-preview/verify-deck-base.js
 *  [1] 띠별 밑면 규칙: SCT 이상 가장 낮은 층, 없으면 FEW — FEW 조각이 BKN 덱을 끌어내리지 않음. 중층 띠는 2~6.5 km 만.
 *  [2] 관측점 동화: 바로 위 공항 BKN008 → 목표 밑면이 예보 단면 덱에서 관측 쪽으로, 단면 덱도 옮겨지고 장면 밑면 = 목표(두께 유지).
 *  [3] 중층: BKN090 → 중층 목표 · 단면 덱이 관측 쪽으로, 저층 윗면은 중층 밑면 아래로 잘림.
 *  [4] 바람 이류: 바람이 공항 쪽에서 불어오는(풍상) 2 시간 전 보고가 풍하 같은 거리 보고보다 밑면을 더 끌어당김.
 *  [5] 먼 공항(300 km)·보고 없음 → 예보 밑면 · 단면 그대로(같은 객체).
 */
const path = require('path'); const os = require('os'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '..', '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS: ' + m); } else { fail++; console.log('  FAIL: ' + m); } };
(async () => {
  let esbuild = null;
  for (const b of [ROOT, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean)) { try { esbuild = require(require.resolve('esbuild', { paths: [b] })); break; } catch { /* next */ } }
  if (!esbuild) { console.error('오류 — esbuild 를 찾지 못했습니다(/tmp/pw 또는 PW_DIR 확인).'); process.exit(1); }
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'deckb-')), 'deckb.mjs');
  await esbuild.build({
    stdin: { contents: "export * from './src/utils/weather/deckBaseObs'; export { metarBandBaseKmAgl } from './src/utils/weather/metar'; export { assimilateObserverWeather } from './src/utils/weather/dataAssimilation'; export { bandDeck } from './src/utils/weather/cloudProfile';", resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error',
    plugins: [{ name: 'stub-native', setup(b) { b.onResolve({ filter: /modules\/native-bake$/ }, () => ({ path: 'nb', namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const nativeAssimilateMacroRingSync = () => null;' })); } }],
  });
  const S = await import('file://' + out);
  const L = (cover, ft) => ({ cover, baseFtAgl: ft });

  console.log('[1] 띠별 밑면 규칙');
  const lowB = (ls) => S.metarBandBaseKmAgl(ls, -Infinity, 2000), midB = (ls) => S.metarBandBaseKmAgl(ls, 2000, 6500);
  ok(Math.abs(lowB([L('FEW', 800), L('BKN', 1500)]) - 0.4572) < 1e-3, `FEW008 BKN015 → 저층 ${lowB([L('FEW', 800), L('BKN', 1500)]).toFixed(3)} km (1500 ft)`);
  ok(Math.abs(lowB([L('FEW', 800)]) - 0.2438) < 1e-3, 'FEW008 만 → 0.244 km');
  ok(Math.abs(midB([L('SCT', 2000), L('BKN', 9000)]) - 2.7432) < 1e-3 && lowB([L('BKN', 9000)]) == null, `SCT020 BKN090 → 중층 ${midB([L('SCT', 2000), L('BKN', 9000)]).toFixed(3)} km, 저층 없음`);
  ok(midB([L('BKN', 25000)]) == null, '25000 ft 는 중층 아님');

  const T0 = Date.UTC(2026, 11, 17, 3);
  const groundM = 50;
  // 기압면 단면: 1000~300 hPa 높이(m)와 운량(%) — 저층 덱 약 1.3~2.0 km, 중층 덱 약 4.2~5.6 km
  const H = [110, 320, 540, 760, 990, 1460, 1950, 2990, 4200, 5600, 7200, 9200];
  const C = [0, 0, 0, 0, 10, 85, 80, 5, 60, 55, 0, 0];
  const baseObs = () => ({
    low: 80, mid: 50, high: 0, humidity: 75, t2mC: 5,
    lowDeckBaseKm: 1.225, lowDeckTopKm: 2.47, profileHeightM: H.slice(), profileCoverPct: C.slice(),
    windULow: 0, windVLow: 0, windUMid: 0, windVMid: 0,
  });
  const deck = (o, lo, hi) => S.bandDeck(o.profileHeightM.map((h, k) => ({ pressureHPa: 0, heightM: h, coverPct: o.profileCoverPct[k] })), lo, hi);
  const fcLow = deck(baseObs(), 0, 2).baseKm, fcMid = deck(baseObs(), 2, 7).baseKm;
  const fc = { low: 'sc', mid: 'ac', high: 'ci', lowBaseKm: fcLow, lowTopKm: fcLow + 0.5, midBaseKm: fcMid, midTopKm: fcMid + 1.0, highBaseKm: 8.5, highTopKm: 9.5, midDeckLevels: 2, highDeckLevels: 1, why: '' };
  const metar = (layers, dLat = 0, dLon = 0, tMs = T0) => ({ icao: 'TEST', lat: 37.5 + dLat, lon: 127 + dLon, distanceKm: 0, timeMs: tMs, raw: '', layers, clearBelowM: null, wx: null, tempC: 5, dewC: 0, visM: 9999 });
  const run = (ms, obs = baseObs()) => S.assimilateObserverWeather({ obs, lat: 37.5, lon: 127, groundM, sceneMs: T0, sunAltDeg: 30, metars: ms, nearestMetar: ms[0] ?? null });

  console.log(`[2] 저층 밑면 (예보 단면 덱 ${fcLow.toFixed(3)} km)`);
  const r2 = run([metar([L('FEW', 500), L('BKN', 800)])]);
  const t2 = r2.obs.metarBaseKm?.low, obs2 = 0.05 + 0.2438;
  ok(t2 != null && t2 < fcLow - 0.3 && t2 > obs2 - 1e-6, `목표 밑면 ${t2?.toFixed(3)} km — 예보 ${fcLow.toFixed(3)} 와 관측 ${obs2.toFixed(3)} 사이, 관측 쪽`);
  const d2 = deck(r2.obs, 0, 2);
  ok(d2 && Math.abs(d2.baseKm - t2) < 0.3, `단면 덱 밑면이 목표로 옮겨짐 ${fcLow.toFixed(3)} → ${d2?.baseKm.toFixed(3)} km (기압면 간격 ±)`);
  const f2 = S.withObservedBases(fc, r2.obs);
  ok(Math.abs(f2.lowBaseKm - t2) < 1e-9 && Math.abs((f2.lowTopKm - f2.lowBaseKm) - 0.5) < 1e-6, `장면 저층 밑면 = 목표, 두께 0.5 유지`);
  ok(r2.obs.lowDeckBaseKm < 1.0, `저층 덱(강수 · 키) 밑면 ${r2.obs.lowDeckBaseKm.toFixed(3)} km`);

  console.log(`[3] 중층 밑면 (예보 ${fcMid.toFixed(3)} km)`);
  const r3 = run([metar([L('SCT', 3000), L('BKN', 9000)])]);
  const t3 = r3.obs.metarBaseKm?.mid;
  const f3 = S.withObservedBases(fc, r3.obs);
  ok(t3 != null && t3 < fcMid - 0.2 && t3 > 2.79 - 1e-6, `중층 목표 ${t3?.toFixed(3)} km (관측 2.793)`);
  const d3 = deck(r3.obs, 2, 7);
  ok(d3 && Math.abs(d3.baseKm - t3) < 0.7, `단면 중층 덱 ${fcMid.toFixed(3)} → ${d3?.baseKm.toFixed(3)} km (중층 면 간격 ±600 m)`);
  ok(f3.lowTopKm <= f3.midBaseKm + 1e-9 && Math.abs((f3.midTopKm - f3.midBaseKm) - 1.0) < 1e-6, `저층 윗면 ${f3.lowTopKm.toFixed(3)} ≤ 중층 밑면 ${f3.midBaseKm.toFixed(3)}, 중층 두께 1.0 유지`);

  console.log('[4] 바람 이류');
  // 서풍 40 km/h(동쪽으로 붐), 2 시간 전 보고: 서쪽 80 km 공항(풍상)의 구름이 지금 관측점 위로 옮겨옴 → 풍하 공항보다 밑면을 더 끌어당김
  const windy = () => ({ ...baseObs(), windULow: 40, windVLow: 0 });
  const dLon80 = 80 / (111.32 * Math.cos(37.5 * Math.PI / 180));
  const moved = (r) => fcLow - (r.obs.metarBaseKm?.low ?? fcLow);
  const up = run([metar([L('BKN', 800)], 0, -dLon80, T0 - 2 * 3600e3)], windy());
  const dn = run([metar([L('BKN', 800)], 0, +dLon80, T0 - 2 * 3600e3)], windy());
  ok(moved(up) > moved(dn) + 0.1, `풍상 공항이 밑면을 ${moved(up).toFixed(3)} km 내림 > 풍하 ${moved(dn).toFixed(3)} km`);

  console.log('[5] 관측 없음');
  const r5 = run([metar([L('BKN', 800)], 2.7, 0)]);
  ok(r5.obs.metarBaseKm == null && S.withObservedBases(fc, r5.obs) === fc && r5.obs.profileCoverPct.every((c, k) => c === C[k]), '300 km 공항 → 밑면 · 단면 그대로');
  ok(S.withObservedBases(fc, baseObs()) === fc && S.withObservedBases(fc, null) === fc, '보고 없음 → 같은 객체');
  console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — ${pass} pass / ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
