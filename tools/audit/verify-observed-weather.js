#!/usr/bin/env node
/**
 * verify-observed-weather.js — 관측 보정(METAR)이 **한 곳**에서만 일어나고 모든 화면이 같은 값을 읽는지.
 *   1. 구름 엔진의 관측점 = `getInterpolatedWeather` 가 다른 화면에 주는 관측점(같은 값)
 *   2. 보정이 매달린 고리를 넘긴 엔진 출력 = 예보 + 공항 보고를 따로 넘긴 엔진 출력(두 번 보정하지 않음)
 *   3. 관측이 닿지 않는 먼 시각은 예보와 같음 · 원본 고리는 안 바뀜 · 같은 입력이면 같은 배열
 *   5. 뽑아 쓰는 값(공기 탁도 · 총운량 · 구름 종류)은 `derivedWeather` 하나
 *   4. 예보 그대로(`getForecastWeather`)와 동화 함수를 직접 부르는 파일은 정해진 곳뿐
 */
const path = require('path'), os = require('os'), fs = require('fs'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
let bad = 0;
const check = (name, fn) => { try { const m = fn(); console.log(`PASS ${name}${m ? ` — ${m}` : ''}`); } catch (e) { bad++; console.log(`FAIL ${name} — ${String(e.message).split('\n')[0]}`); } };

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'observed-'));
  const entry = path.join(dir, 'entry.ts'), out = path.join(dir, 'm.mjs'), stub = path.join(__dirname, 'rn-stub.cjs');
  fs.writeFileSync(entry, [
    `export { buildLiveScene } from '${ROOT}/src/engine/volumetric/liveScene';`,
    `export { getInterpolatedWeather, getForecastWeather } from '${ROOT}/src/utils/weather/weather';`,
    `export { observedPath, observerCorrectionAt } from '${ROOT}/src/utils/weather/observedWeather';`,
    `export { putObservations } from '${ROOT}/src/utils/weather/observationStore';`,
    `export { nearestStationLatest, parseMetarItem } from '${ROOT}/src/utils/weather/metar';`,
    `export { scenePrediction } from '${ROOT}/src/utils/scene/scenePrediction';`,
    `export { effectiveAodOf, totalCoverOf } from '${ROOT}/src/utils/weather/derivedWeather';`,
    `export { aerosolOpticsFromObs } from '${ROOT}/src/utils/weather/sunVisibility';`,
    `export { starWeatherOf } from '${ROOT}/src/utils/astronomy/starTonight';`,
    `export { aerosolBeta } from '${ROOT}/src/utils/weather/sunsetPhysics';`,
    `export { effectiveVolSceneKey } from '${ROOT}/src/engine/volumetric/sceneKey';`,
    `export { observationsFor } from '${ROOT}/src/utils/weather/observationStore';`,
    `export { snowFractionOf } from '${ROOT}/src/utils/weather/precipPhase';`,
    `export { computePrecipitationState } from '${ROOT}/src/engine/scene/precipitationState';`,
    `export { hazeFromObs } from '${ROOT}/src/engine/volumetric/liveSceneHaze';`,
    `export { webGpuHazeOf } from '${ROOT}/src/engine-webgpu/WebGpuHaze.web';`,
    `export { airHazeWgsl } from '${ROOT}/src/engine-webgpu/shaders/airHaze.wgsl';`,
    `export { buildMacroWeatherField } from '${ROOT}/src/utils/weather/macroWeatherField';`,
  ].join('\n'));
  execFileSync('npx', ['esbuild', entry, '--bundle', '--format=esm', '--platform=node', '--define:__DEV__=false', `--alias:react-native=${stub}`, `--alias:expo-file-system/legacy=${stub}`, '--loader:.png=dataurl', '--loader:.json=json', `--outfile=${out}`, '--log-level=error'], { cwd: ROOT });
  const M = await import('file://' + out);

  const lat = 35.55, lon = 139.78, groundM = 10, t0 = Date.parse('2026-12-25T00:00:00Z'), now = t0 + 7 * 3600e3;
  const timeMs = Array.from({ length: 72 }, (_, h) => t0 + h * 3600e3), all = (v) => timeMs.map(() => v);
  const pts = [[0, 0]]; for (const d of [5, 10, 30, 70, 130, 200, 280]) for (let a = -180; a < 180; a += 30) pts.push([d, a]);
  const ring = pts.map(([distance, azimuthOffset]) => ({ distance, azimuthOffset, source: 'standard', hourly: {
    time: timeMs.map((m) => new Date(m).toISOString().slice(0, 16)), timeMs, low: all(15), mid: all(20), high: all(30), total: all(52),
    ...(distance ? {} : { precipitation: all(0), humidity: all(70), visibility: all(24000), t2mC: all(9), td2mC: all(4), aod550: all(0.15) }) } }));
  const before = JSON.stringify(ring.map((p) => [p.hourly.low, p.hourly.precipitation, p.hourly.t2mC]));
  const report = (icao, dLat, dLon, clouds) => M.parseMetarItem({ icaoId: icao, lat: lat + dLat, lon: lon + dLon, obsTime: (now - 10 * 60e3) / 1000, reportTime: new Date(now - 10 * 60e3).toISOString(), rawOb: `${icao} 250650Z 20005KT 5000 -RA BKN020 07/06 Q1010`, wxString: '-RA', visib: 3.1, temp: 7, dewp: 6, clouds, elev: 6 }, lat, lon);
  const metars = [report('RJTT', 0, 0, [{ cover: 'BKN', base: 2000 }]), report('RJTF', 0.12, -0.25, [{ cover: 'BKN', base: 2500 }])].filter(Boolean);
  const site = { lat, lon, groundM };
  const plain = M.observedPath(ring, site);
  const plainWx = M.getInterpolatedWeather(plain, new Date(now));
  M.putObservations(lat, lon, metars);
  const obsPath = M.observedPath(ring, site), date = new Date(now);
  const fc = M.getForecastWeather(ring, date), wx = M.getInterpolatedWeather(obsPath, date);
  const strip = (o) => JSON.stringify(o);

  check('공항 보고가 관측점을 바꿈', () => { assert(metars.length === 2, '보고 해석 실패'); assert(wx[0].low > fc[0].low + 20, `저층 ${fc[0].low} → ${wx[0].low}`); return `저층 ${fc[0].low} → ${wx[0].low} %, 강수 ${fc[0].precipitation} → ${wx[0].precipitation} mm, 시정 ${wx[0].visibilityObs} m`; });
  check('가까운 고리도 함께 움직이고 먼 고리는 덜', () => { const d = (km) => { const i = wx.map((p, k) => [p, k]).filter(([p]) => p.distance === km); return i.reduce((s, [p, k]) => s + p.low - fc[k].low, 0) / i.length; }; assert(d(5) > d(70) && d(70) >= d(280) && Math.abs(d(280)) < 5, `${d(5)} ${d(70)} ${d(280)}`); return `5 km +${d(5).toFixed(0)}, 70 km +${d(70).toFixed(0)}, 280 km +${d(280).toFixed(1)} %p`; });

  const nearest = M.nearestStationLatest(metars);
  const args = { lat, lon, heightM: groundM, date, obs: fc[0], interpolatedWeather: fc, metar: nearest, metars, satCloud: null };
  const viaRing = M.buildLiveScene({ ...args, pathData: obsPath }), viaArgs = M.buildLiveScene({ ...args, pathData: ring });
  check('엔진: 매달린 고리 = 따로 넘긴 보고(두 번 보정 없음)', () => { assert.strictEqual(strip(viaRing), strip(viaArgs)); });
  check('엔진 관측점 = 다른 화면 관측점', () => { for (const k of ['low', 'high', 'precipitation', 'humidity', 't2mC', 'td2mC', 'lowDeckBaseKm', 'visibilityObs', 'visibilityObsWeight']) { assert(wx[0][k] != null, `${k} 없음`); assert.strictEqual(viaRing.obs[k], wx[0][k], k); } });
  check('노을 점수가 보정된 날씨를 읽음', () => { const p = (r) => M.scenePrediction({ pathData: r, time: date, sunAltDeg: 1, sunAzDeg: 240, obs: M.getInterpolatedWeather(r, date)[0], latitude: lat, observerElevM: groundM }); const a = p(ring), b = p(obsPath); assert(a.factors.overheadOvercast < b.factors.overheadOvercast); return `점수 ${a.score} → ${b.score}`; });

  check('노을 점수 · 별 · 하늘이 같은 공기 탁도 · 총운량', () => {
    const o = wx[0], aod = M.aerosolOpticsFromObs(o).aod;
    assert(Math.abs(aod - o.aod550) > 0.05, `표본이 구별 못함: ${aod} ${o.aod550}`);
    assert.strictEqual(M.effectiveAodOf(o), aod);
    const p = M.scenePrediction({ pathData: obsPath, time: date, sunAltDeg: 1, sunAzDeg: 240, obs: o, latitude: lat, observerElevM: groundM });
    assert.strictEqual(p.factors.aerosolBeta, M.aerosolBeta(o.visibility, o.humidity, aod));
    const s = M.starWeatherOf(o); assert.strictEqual(s.aod550, aod); assert.strictEqual(s.cloudPct, M.totalCoverOf(o));
    return `AOD 예보 ${o.aod550} → 쓰는 값 ${aod.toFixed(2)}, 총운량 ${M.totalCoverOf(o).toFixed(0)} %`;
  });

  // 2026-12-27 마무리 점검 ①~⑤
  const wide = [...metars, report('RJTO', -0.1, -0.8, [{ cover: 'OVC', base: 2500 }])].filter(Boolean);
  const keyOf = (o) => M.effectiveVolSceneKey({ sceneMs: now, lat, lon, elevM: groundM, metarId: '', obs: fc[0], sample: wx[4], satSig: '', ...o });
  check('다시 만들기 키 = 그리는 값', () => { const k = keyOf({ path: obsPath }); assert.strictEqual(k, keyOf({ metars, metar: nearest })); assert.strictEqual(k, keyOf({ obs: wx[0] })); assert.notStrictEqual(k, keyOf({})); });
  check('해 쪽 빛 · 기울기가 보정된 둘레를 봄', () => { const az = 232, alt = 9.9, a = M.buildMacroWeatherField(wx, az, alt), b = M.buildMacroWeatherField(fc, az, alt); assert(a.sunGap < b.sunGap - 0.01, `${b.sunGap} → ${a.sunGap}`); return `틈 ${b.sunGap.toFixed(2)} → ${a.sunGap.toFixed(2)}`; });
  check('비 · 눈 비율은 한 식(입자 · 연무 · Windows)', () => {
    for (const [t2mC, td2mC, freezingLevelM] of [[3, -4, 700], [0.8, 0.5, 900], [1, -3, 300], [-1, -2, 0], [12, 8, 2500]]) {
      const o = { ...wx[0], t2mC, td2mC, freezingLevelM, precipitation: 1.5, snowfallCm: null };
      assert.strictEqual(M.computePrecipitationState(o, 2, groundM).snowFrac, M.snowFractionOf(o, groundM, 2));
    }
    assert.strictEqual(M.snowFractionOf({}), 0);
  });
  check('Windows 공기 뿌염 = 앱 뿌염', () => {
    for (const w of [{}, { precipitation: 8, humidity: 96 }, { precipitation: 1, t2mC: -3, td2mC: -4, freezingLevelM: 0 }, { visibilityObs: null, visibility: 400, humidity: 99 }]) {
      const h = M.hazeFromObs({ ...wx[0], ...w }, 2, groundM), g = M.webGpuHazeOf(h, groundM / 1000);
      assert.strictEqual(g.p[0], h?.aod ?? 0); assert.strictEqual(g.fogExtKm, h?.fogExtKm ?? 0); assert.strictEqual(g.p[1], h?.alpha ?? 1.3);
    }
  });

  check('앱 연무 · 안개 식이 Windows 셰이더로 그대로 옮겨짐', () => { const w = M.airHazeWgsl('x'); for (const n of ['fn volEvalHaze(', 'fn volFogF(', 'fn volFogFlux(']) assert(w.includes(n), n); assert(!/\b(float|vec3 |highp|hdKeep|hazeP\b(?<!x\.hazeP)|fogP)\b/.test(w), '안 옮겨진 GLSL 이 남음'); });

  const far = new Date(now + 30 * 3600e3);
  check('먼 시각은 예보 그대로', () => { assert.strictEqual(strip(M.getInterpolatedWeather(obsPath, far)), strip(M.getForecastWeather(ring, far))); });
  check('관측이 없으면 예보 그대로', () => { assert.strictEqual(strip(plainWx), strip(fc)); });
  check('원본 고리는 안 바뀜 · 같은 입력이면 같은 배열 · 다시 매달아도 원본에서', () => { assert.strictEqual(JSON.stringify(ring.map((p) => [p.hourly.low, p.hourly.precipitation, p.hourly.t2mC])), before); assert.strictEqual(M.observedPath(ring, site), obsPath); assert.strictEqual(M.observedPath(obsPath, site), obsPath); assert.notStrictEqual(plain, obsPath); });

  const grep = (re) => { const hits = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.tsx?$/.test(e.name) && re.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(path.join(ROOT, 'src'), p)); } }; walk(path.join(ROOT, 'src')); return hits.sort(); };
  const only = (name, re, allow) => check(name, () => { const extra = grep(re).filter((f) => !allow.includes(f)); assert(!extra.length, `새로 쓰는 곳: ${extra.join(', ')}`); });
  only('예보 그대로를 읽는 곳은 엔진 입력 · 원자료 표뿐', /\bgetForecastWeather\b/, ['utils/weather/weatherInterp.ts', 'utils/weather/weather.ts', 'utils/weather/observedWeather.ts', 'engine/volumetric/liveScene.ts', 'engine/volumetric/liveSceneHaze.ts', 'components/SkyScene3D/skyScene3DGlVolPrep.tsx', 'components/SkyScene3D/skyScene3DGlVolStep.tsx', 'components/SkyScene3D/SkySceneWebGPU.web.tsx', 'components/LearnScreen/RawSamplesPanel.tsx']);
  only('관측점 동화를 부르는 곳은 observedWeather 뿐', /\bassimilateObserverWeather\(/, ['utils/weather/dataAssimilation.ts', 'utils/weather/observedWeather.ts']);
  // 원자료를 보여 주는 표 · 받는 곳, 눈높이를 넣어 같은 식을 직접 부르는 화면, 응결핵(입자 수 — 안개 물방울은 안 셈)만 모형 AOD 를 직접 읽음.
  only('모형 AOD 를 직접 읽는 곳은 정해진 곳뿐', /\.aod550\b/, ['utils/weather/derivedWeather.ts', 'utils/weather/sunVisibility.ts', 'utils/weather/weather.ts', 'utils/weather/weatherInterp.ts', 'utils/weather/weatherTypes.ts', 'utils/weather/regionalAir.ts', 'utils/weather/skyTimeline.ts', 'utils/astronomy/starVisibility.ts', 'utils/astronomy/starTonight.ts', 'utils/learn/learnNoteData.ts', 'utils/learn/timeBriefing.ts', 'components/SkyScene3D/SkySceneWebGPU.web.tsx', 'components/SkyScene3D/skyScene3DUpdBase.tsx', 'components/LearnScreen/DataSection.tsx', 'components/LearnScreen/RawSamplesPanel.tsx', 'engine/volumetric/liveSceneBase.ts', 'engine/volumetric/liveSceneHaze.ts', 'engine/volumetric/cloudEnvTexture.ts']);
  only('구름 종류를 가르는 곳은 derivedWeather 를 거침', /\bclassifyGenus\(/, ['utils/weather/cloudGenusForecast.ts', 'utils/weather/derivedWeather.ts', 'components/LearnScreen/SkyCloudLayersTable.tsx']);
  only('METAR 를 받는 곳은 observationStore 뿐', /\bfetchMetarReports\(/, ['utils/weather/metar.ts', 'utils/weather/observationStore.ts']);
  only('비 · 눈 비율 식은 precipPhase 뿐', /coldSnowFrac = precip > 0\s*\?\s*clamp|tempC <= |wetBulbApprox\) \/ /, []);
  check('한 공항만 새로 보고해도 보관함이 바뀜', () => {
    const b = { ...wide[1], raw: `${wide[1].raw} X`, layers: [{ cover: 'OVC', baseFtAgl: 2500 }] };
    M.putObservations(lat, lon, wide); M.putObservations(lat, lon, [wide[0], b, wide[2]]);
    assert(M.observationsFor(lat, lon).some((m) => m.icao === b.icao && m.layers[0].cover === 'OVC'), '옛 보고가 남음');
  });
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
