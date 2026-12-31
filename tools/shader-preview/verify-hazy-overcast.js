/**
 * verify-hazy-overcast.js — 무강수 중층 흐림 + 고농도 연무(수원 2026-12-31 10:49) 회귀 검증.
 *   node tools/shader-preview/verify-hazy-overcast.js
 *  [1] 수원 2026-12-31 10:49: 예보 DNI 383·GHI 290·AOD 0.325·PBL 250m·중층 70%(편차 2.9%p)·WMO 3
 *  [2] 12/19 서울 건조 거짓 중층운(30%): 필터 유지
 *  [3] 맑은 연무 날(운량 0%): 구름 없음 + 연무 AOD 유지
 *  [4] 맑은 날 흩어진 고적운(ac 40%): 세포 무늬(cellScale) 유지
 *  [5] HAZE_EVAL_GLSL → airHazeWgsl 변환 무결성
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
let pass = 0;
let fail = 0;
const ok = (c, m) => {
  if (c) { pass++; console.log('  PASS: ' + m); }
  else { fail++; console.log('  FAIL: ' + m); }
};

(async () => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hazy-ovc-'));
  const entry = path.join(outDir, 'entry.ts');
  const out = path.join(outDir, 'bundle.mjs');
  const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs');
  fs.writeFileSync(entry, [
    `export { buildLiveScene } from '${ROOT}/src/engine/volumetric/liveScene';`,
    `export { midHumidityGate, irradianceSignalsOf } from '${ROOT}/src/engine/volumetric/liveSceneHaze';`,
    `export { cloudShadeOf } from '${ROOT}/src/engine/volumetric/skyLight';`,
    `export { HAZE_EVAL_GLSL } from '${ROOT}/src/engine/volumetric/hazeLayer';`,
    `export { airHazeWgsl } from '${ROOT}/src/engine-webgpu/shaders/airHaze.wgsl';`,
    `export { PROFILE_LEVELS, THERMO_TEMP_LEVELS, THERMO_RH_LEVELS } from '${ROOT}/src/utils/weather/weather';`,
  ].join('\n'));
  execFileSync('npx', [
    'esbuild', entry, '--bundle', '--format=esm', '--platform=node', '--define:__DEV__=false',
    `--alias:react-native=${stub}`, `--alias:expo-file-system/legacy=${stub}`,
    `--alias:@react-native-async-storage/async-storage=${path.join(ROOT, 'tools/genus-ruler/shape/async-storage-stub.js')}`,
    '--loader:.png=dataurl', '--loader:.json=json', '--log-level=error', `--outfile=${out}`,
  ], { cwd: ROOT, stdio: 'inherit' });
  const M = await import('file://' + out);

  const profH = [110, 320, 540, 760, 990, 1460, 1950, 2470, 3010, 4200, 5570, 7180, 9160, 10360, 11780];
  const profTemp = M.THERMO_TEMP_LEVELS.map((_, k) => 1.0 - 6.0 * ((profH[k] ?? 0) / 1000));
  const makeRing = (obs) => {
    const ring = [obs];
    const pts = [];
    for (const a of [0, 60, 120, 180, -120, -60]) pts.push([5, a]);
    for (const d of [10, 30, 70, 130, 200, 280, 380]) for (let a = 0; a < 360; a += 45) pts.push([d, a > 180 ? a - 360 : a]);
    for (const [distance, azimuthOffset] of pts) ring.push({ ...obs, distance, azimuthOffset });
    return ring;
  };
  const lat = 37.2588, lon = 127.0563, heightM = 57;
  // 2026-12-31 10:49 KST (01:49 UTC) → 해 고도 ≈ 24.7°
  const date = new Date('2026-12-31T01:49:00Z');

  console.log('[1] 수원 2026-12-31 10:49 (중층 흐림 + 얕은 PBL 연무)');
  const suwonObs = {
    distance: 0, azimuthOffset: 0,
    low: 30, mid: 70, high: 27, total: 83,
    spreadLow: 8.7, spreadMid: 2.9, spreadHigh: 27.9,
    layerAltLowKm: 1.8, layerAltMidKm: 3.4, layerAltHighKm: 10.0,
    lowDeckBaseKm: 1.24, lowDeckTopKm: 6.02,
    t2mC: 1.0, td2mC: -4.2, humidity: 58, pressureMsl: 1015.9,
    visibility: 34600, precipitation: 0, snowDepthCm: 0,
    gustKmh: 10.9, showers: 0, weatherCode: 3,
    directNormalIrradiance: 383, shortwaveRadiation: 290,
    capeJkg: 0, cinJkg: 0, freezingLevelM: 823, pblM: 250,
    aod550: 0.325, dust: 3.2, pm25: 36.7, pm10: 42.2, ozone: 13.7, no2: 42.7,
    windULow: 15.1, windVLow: -18.0, windUMid: 76.4, windVMid: 14.8, windUHigh: 209.6, windVHigh: 14.7,
    profileHeightM: profH,
    profileCoverPct: [0, 0, 0, 0, 0, 3, 5, 9, 24, 6, 8, 0, 0, 0, 0],
    profileTempC: profTemp,
    profileRhPct: M.THERMO_RH_LEVELS.map((p) => (p >= 600 && p <= 750 ? 74 : p >= 500 ? 60 : 58)),
  };
  const suwonScene = M.buildLiveScene({ lat, lon, heightM, date, obs: suwonObs, interpolatedWeather: makeRing(suwonObs), satCloud: null });
  const suwonMid = suwonScene.input.layers.find((l) => l && l.band === 'mid');
  const suwonMidMacroNear = (suwonScene.input.macro?.mid ?? []).filter((q) => q.distance <= 30);
  const suwonMidMacroMean = suwonMidMacroNear.reduce((s, q) => s + q.cover, 0) / Math.max(1, suwonMidMacroNear.length);
  const suwonShade = M.cloudShadeOf(suwonScene.input.layers, 24.7).shade;
  ok(suwonScene.tauDni != null && suwonScene.tauDni > 0.25, `tauDni ${suwonScene.tauDni?.toFixed(3)} > 0.25`);
  ok(!!suwonMid && suwonMid.cover >= 0.60, `mid cover ${suwonMid?.cover.toFixed(3)} >= 0.60`);
  ok(!!suwonMid && (suwonMid.opts?.cellScale ?? 1) <= 0.45, `mid cellScale ${suwonMid?.opts?.cellScale} <= 0.45`);
  ok(!!suwonMid && (suwonMid.opts?.flowFloor ?? 0) >= 0.18, `mid flowFloor ${suwonMid?.opts?.flowFloor} >= 0.18`);
  ok(!!suwonMid && (suwonMid.opts?.thru ?? 0) >= 0.50, `mid thru ${suwonMid?.opts?.thru} >= 0.50`);
  ok(!!suwonMid && (suwonMid.opts?.flowCarve ?? 1) <= 0.80, `mid flowCarve ${suwonMid?.opts?.flowCarve} <= 0.80`);
  ok(suwonMidMacroMean >= 0.55, `macro.mid(<=30km) mean ${suwonMidMacroMean.toFixed(3)} >= 0.55`);
  ok(suwonShade >= 0.65, `cloudShade ${suwonShade.toFixed(3)} >= 0.65`);
  ok((suwonScene.input.haze?.aod ?? 0) > 0.25, `haze.aod ${suwonScene.input.haze?.aod?.toFixed(3)} > 0.25`);

  console.log('[2] 12/19 서울 건조 거짓 중층운 (30%)');
  const dryMidObs = {
    distance: 0, azimuthOffset: 0,
    low: 0, mid: 30, high: 0, total: 30,
    spreadMid: 22, weatherCode: 1,
    directNormalIrradiance: 550, shortwaveRadiation: 340,
    capeJkg: 0, cinJkg: 0, t2mC: 3, td2mC: -5, humidity: 45, aod550: 0.12,
    profileHeightM: profH,
    profileCoverPct: profH.map((z) => (z >= 2400 && z <= 5000 ? 20 : 0)),
    profileTempC: profTemp,
    profileRhPct: M.THERMO_RH_LEVELS.map((p) => (p >= 500 && p <= 750 ? 65 : 45)),
  };
  const dryMidScene = M.buildLiveScene({ lat, lon, heightM, date, obs: dryMidObs, interpolatedWeather: makeRing(dryMidObs), satCloud: null });
  const dryMid = dryMidScene.input.layers.find((l) => l && l.band === 'mid');
  ok(!!dryMid && dryMid.cover <= 0.12, `dry mid cover ${dryMid?.cover.toFixed(3)} <= 0.12`);

  console.log('[3] 맑은 연무 날 (구름 0%)');
  const clearHazeObs = {
    distance: 0, azimuthOffset: 0,
    low: 0, mid: 0, high: 0, total: 0, weatherCode: 0,
    directNormalIrradiance: 620, shortwaveRadiation: 360,
    aod550: 0.35, pm25: 40, pm10: 50, pblM: 250, t2mC: 2, td2mC: -6, humidity: 50, visibility: 25000,
    profileHeightM: profH,
    profileCoverPct: profH.map(() => 0),
    profileTempC: profTemp,
    profileRhPct: M.THERMO_RH_LEVELS.map(() => 40),
  };
  const clearScene = M.buildLiveScene({ lat, lon, heightM, date, obs: clearHazeObs, interpolatedWeather: makeRing(clearHazeObs), satCloud: null });
  ok(clearScene.input.layers.every((l) => !l.genus || l.cover === 0), '활성 구름층 없음');
  ok((clearScene.input.haze?.aod ?? 0) > 0.25, `clear haze.aod ${clearScene.input.haze?.aod?.toFixed(3)} > 0.25`);

  console.log('[4] 맑은 날 흩어진 고적운 (ac 40%)');
  const fairAcObs = {
    distance: 0, azimuthOffset: 0,
    low: 10, mid: 40, high: 0, total: 45, weatherCode: 2,
    directNormalIrradiance: 480, shortwaveRadiation: 320,
    capeJkg: 100, cinJkg: 0, t2mC: 10, td2mC: 4, humidity: 65, aod550: 0.12,
    profileHeightM: profH,
    profileCoverPct: profH.map((z) => (z >= 2400 && z <= 4500 ? 40 : 0)),
    profileTempC: profTemp,
    profileRhPct: M.THERMO_RH_LEVELS.map((p) => (p >= 500 && p <= 750 ? 92 : 60)),
  };
  const fairAcScene = M.buildLiveScene({ lat, lon, heightM, date, obs: fairAcObs, interpolatedWeather: makeRing(fairAcObs), satCloud: null });
  const fairAcMid = fairAcScene.input.layers.find((l) => l && l.band === 'mid');
  ok(!!fairAcMid && (fairAcMid.opts?.cellScale ?? 0) >= 0.85, `fair ac cellScale ${fairAcMid?.opts?.cellScale} >= 0.85`);
  ok(!!fairAcMid && (fairAcMid.opts?.flowFloor ?? 1) <= 0.05, `fair ac flowFloor ${fairAcMid?.opts?.flowFloor} <= 0.05`);

  console.log('[5] GLSL → WGSL 변환 무결성');
  let wgsl = '';
  let wgslErr = null;
  try { wgsl = M.airHazeWgsl('x'); } catch (e) { wgslErr = e; }
  ok(!wgslErr, `airHazeWgsl 변환 성공${wgslErr ? ' — ' + wgslErr.message : ''}`);
  ok(wgsl.includes('fn volEvalHaze('), 'fn volEvalHaze( 포함');
  ok(!/\b(float|vec3 |highp|hdKeep|hazeP\b(?<!x\.hazeP)|fogP)\b/.test(wgsl), '미변환 GLSL 토큰 없음');
  ok(M.HAZE_EVAL_GLSL.includes('max(cloudAirShade, farAirShade)') && M.HAZE_EVAL_GLSL.includes('cloudSkyT'), 'airRegion 치환 토큰 유지');

  console.log(`\n${pass}/${pass + fail} 통과`);
  fs.rmSync(outDir, { recursive: true, force: true });
  process.exit(fail ? 1 : 0);
})();
