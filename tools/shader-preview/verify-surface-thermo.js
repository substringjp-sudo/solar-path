/**
 * METAR 지상 기온 · 이슬점 → 관측점 t2m · td2m · LCL · 혼합층 깊이(`src/utils/weather/surfaceThermoObs.ts`) 합격 판정.
 *   node tools/shader-preview/verify-surface-thermo.js
 *  [1] 같은 고도 바로 옆 공항 +2 K → 이득 1/(1+0.6) 만큼(+1.25 K), 이슬점 · 습도도 같이, LCL 이 오름.
 *  [2] 높이 맞춤: 500 m 아래 공항 10 °C → 관측점 6.75 °C(6.5 K/km), 이슬점 1.8 K/km. 고도 모르면 안 씀.
 *  [3] 혼합층: 표준 감률 단면에서 지상 +2 K → 깊이 ≈ +2/(9.8−6.5) km, 1.5 km 역전 뚜껑이면 거기서 멈춤.
 *  [4] 밤(지면 역전): 지상 +1 K 로는 혼합층이 거의 안 변함. 먼 공항(400 km) · 보고 없음 → 그대로.
 */
const path = require('path'); const os = require('os'); const fs = require('fs');
const ROOT = path.resolve(__dirname, '..', '..');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS: ' + m); } else { fail++; console.log('  FAIL: ' + m); } };
(async () => {
  let esbuild = null;
  for (const b of [ROOT, process.env.PW_DIR, '/tmp/pw', '/tmp/gs'].filter(Boolean)) { try { esbuild = require(require.resolve('esbuild', { paths: [b] })); break; } catch { /* next */ } }
  if (!esbuild) { console.error('오류 — esbuild 를 찾지 못했습니다(/tmp/pw 또는 PW_DIR 확인).'); process.exit(1); }
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'surft-')), 'surft.mjs');
  await esbuild.build({
    stdin: { contents: "export * from './src/utils/weather/surfaceThermoObs'; export { assimilateObserverWeather } from './src/utils/weather/dataAssimilation'; export { lclHeightM } from './src/engine/volumetric/cloudPhysics';", resolveDir: ROOT, loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'error',
    plugins: [{ name: 'stub-native', setup(b) { b.onResolve({ filter: /modules\/native-bake$/ }, () => ({ path: 'nb', namespace: 'stub' })); b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const nativeAssimilateMacroRingSync = () => null;' })); } }],
  });
  const S = await import('file://' + out);
  const T0 = Date.UTC(2026, 11, 17, 4);
  // 기압면 단면(1000~500 hPa 높이 m) — 표준 감률 6.5 K/km, 지상 10 °C
  const H = [110, 760, 1460, 2990, 5570];
  const std = (tSfc, g) => H.map(h => tSfc - 6.5 * (h - g) / 1000);
  const baseObs = (over = {}) => ({ low: 20, mid: 0, high: 0, humidity: 60, t2mC: 10, td2mC: 2.5, pblM: 900,
    profileHeightM: H.slice(), profileTempC: std(10, 50), windULow: 0, windVLow: 0, windUMid: 0, windVMid: 0, ...over });
  const metar = (o = {}) => ({ icao: 'TEST', lat: 37.5, lon: 127, distanceKm: 0, timeMs: T0, raw: '', layers: [{ cover: 'FEW', baseFtAgl: 3000 }], clearBelowM: null, wx: null, tempC: 12, dewC: 2.5, elevM: 50, visM: 9999, ...o });
  const run = (ms, obs = baseObs(), groundM = 50) => S.assimilateObserverWeather({ obs, lat: 37.5, lon: 127, groundM, sceneMs: T0, sunAltDeg: 30, metars: ms, nearestMetar: ms[0] ?? null }).obs;

  console.log('[1] 같은 고도 +2 K');
  { const o = run([metar()]), g = 1 / 1.6;
    const lcl0 = S.lclHeightM(10, 2.5), lcl1 = S.lclHeightM(o.t2mC, o.td2mC);
    ok(Math.abs(o.t2mC - (10 + 2 * g)) < 0.06 && Math.abs(o.td2mC - 2.5) < 0.06, `t2m 10 → ${o.t2mC} °C (기대 ${(10 + 2 * g).toFixed(2)}) · 이슬점 ${o.td2mC}`);
    ok(o.humidity < 60 && lcl1 > lcl0 + 100, `습도 60 → ${o.humidity} % · LCL ${lcl0.toFixed(0)} → ${lcl1.toFixed(0)} m`); }

  console.log('[2] 높이 맞춤');
  { const o = run([metar({ tempC: 10, dewC: 4, elevM: 50 })], baseObs({ t2mC: 6, td2mC: 2, profileTempC: std(6, 550) }), 550), g = 1 / 1.6;
    const tE = 10 - 6.5 * 0.5, tdE = 4 - 1.8 * 0.5;
    ok(Math.abs(o.t2mC - (6 + g * (tE - 6))) < 0.06 && Math.abs(o.td2mC - (2 + g * (tdE - 2))) < 0.06, `관측점 550 m: t2m ${o.t2mC} (기대 ${(6 + g * (tE - 6)).toFixed(2)}) · td ${o.td2mC} (기대 ${(2 + g * (tdE - 2)).toFixed(2)})`);
    const o2 = run([metar({ elevM: undefined })]);
    ok(o2.t2mC === 10 && o2.pblM === 900, `고도 모름 → 그대로(t2m ${o2.t2mC}, pbl ${o2.pblM})`); }

  console.log('[3] 혼합층 깊이');
  { const z0 = S.mixedLayerDepthM(10, 10, 50, H, std(10, 50)), z1 = S.mixedLayerDepthM(12, 10, 50, H, std(10, 50));
    const want = 2 / (9.8 - 6.5) * 1000;
    ok(Math.abs((z1 - z0) - want) < 60, `표준 감률: 0.5 K 여분 깊이 ${z0.toFixed(0)} m → +2 K ${z1.toFixed(0)} m (증분 ${(z1 - z0).toFixed(0)}, 기대 ${want.toFixed(0)})`);
    const capT = H.map(h => h < 1400 ? 10 - 9.0 * (h - 50) / 1000 : 10 - 9.0 * 1.35 + 3 - 6.5 * (h - 1400) / 1000);   // 1.4 km 위 +3 K 역전
    const c0 = S.mixedLayerDepthM(10, 10, 50, H, capT), c1 = S.mixedLayerDepthM(13, 10, 50, H, capT);
    ok(c1 > c0 && c1 < 1700, `역전 뚜껑: ${c0.toFixed(0)} → +3 K ${c1.toFixed(0)} m (1.4 km 역전 근처에서 멈춤)`);
    const o = run([metar()]);
    ok(o.pblM > 900 + 250 && o.pblM < 900 + 500, `동화 pblM 900 → ${o.pblM} m(+1.25 K 의 혼합층 증분)`); }

  console.log('[4] 밤 · 먼 공항');
  { const night = H.map(h => (h < 800 ? 2 + 6 * (h - 50) / 750 : 8 - 6.5 * (h - 800) / 1000));   // 지면 역전 +6 K
    const n0 = S.mixedLayerDepthM(2, 2, 50, H, night), n1 = S.mixedLayerDepthM(3, 2, 50, H, night);
    ok(n1 - n0 < 150, `지면 역전: 혼합층 ${n0.toFixed(0)} → +1 K ${n1.toFixed(0)} m`);
    const far = run([metar({ lat: 41.1 })]), none = run([]);
    ok(far.t2mC === 10 && none.t2mC === 10, `400 km 공항 t2m ${far.t2mC} · 보고 없음 ${none.t2mC}`); }

  console.log(`\n${fail === 0 ? 'ALL PASS' : 'FAILURES'} — ${pass} pass / ${fail} fail`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
