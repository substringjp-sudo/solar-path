#!/usr/bin/env node
/**
 * verify-cloud-weather.js — 구름용 날씨 값이 한곳(cloudWeather.ts)에서만 계산되고, 관측점 층과 둘레 고리가 같은 운량을 쓰는지.
 * 쓰기: node tools/audit/verify-cloud-weather.js
 */
const path = require('path'), os = require('os'), fs = require('fs'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
let bad = 0;
const check = (name, fn) => { try { const m = fn(); console.log(`PASS ${name}${m ? ` — ${m}` : ''}`); } catch (e) { bad++; console.log(`FAIL ${name} — ${String(e.message).split('\n')[0]}`); } };
const near = (a, b, e = 1e-6) => assert(Math.abs(a - b) <= e, `${a} ≠ ${b}`);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-weather-'));
  const entry = path.join(dir, 'entry.ts'), out = path.join(dir, 'm.mjs'), stub = path.join(__dirname, 'rn-stub.cjs');
  fs.writeFileSync(entry, [
    `export * from '${ROOT}/src/engine/volumetric/cloudWeather';`,
    `export { buildLiveScene } from '${ROOT}/src/engine/volumetric/liveScene';`,
    `export { toMacroRing } from '${ROOT}/src/engine/volumetric/liveSceneHaze';`,
    `export * from '${ROOT}/src/engine/volumetric/groundBounce';`,
    `export * from '${ROOT}/src/utils/terrain/groundAlbedo';`,
    `export { REGION_WX_VARS, REGION_RINGS_KM } from '${ROOT}/src/utils/weather/regionalAir';`,
    `export { satelliteDateRange, fetchSatelliteIrradiance } from '${ROOT}/src/utils/weather/satelliteIrradiance';`,
    `export { webGpuLayersOf } from '${ROOT}/src/engine-webgpu/WebGpuCloudWeather.web';`,
  ].join('\n'));
  execFileSync('npx', ['esbuild', entry, '--bundle', '--format=esm', '--platform=node', '--define:__DEV__=false', `--alias:react-native=${stub}`, `--alias:expo-file-system/legacy=${stub}`, '--loader:.png=dataurl', '--log-level=error', `--outfile=${out}`], { cwd: ROOT });
  const M = await import('file://' + out);

  check('높이 습도가 수증기 양에 들어감', () => {
    const th = (rh) => ({ groundM: 0, t2mC: 10, td2mC: 5, rhLevels: [{ zM: 800, rhPct: rh }, { zM: 1500, rhPct: rh }, { zM: 3000, rhPct: rh }] });
    const dry = M.cloudAirOf(th(20)).moisture, wet = M.cloudAirOf(th(95)).moisture;
    near(wet - dry, 0.55 * 0.75, 0.02);
    return `20 % → ${dry.toFixed(2)}, 95 % → ${wet.toFixed(2)}`;
  });
  check('마른 날은 예보 운량 그대로', () => {
    for (let c = 0; c <= 100; c += 5) near(M.drawnCoversOf({ low: c, mid: 0, high: 0, total: c, precipitation: 0 }).low, c / 100);
  });
  check('운량 · 비 · 총운량이 늘면 그릴 운량도 늘고, 갑자기 뛰지 않음', () => {
    let maxStep = 0;
    for (const total of [undefined, 60, 95]) for (const mid of [0, 40, 90]) {
      let prev = -1;
      for (let low = 0; low <= 100; low++) { const v = M.drawnCoversOf({ low, mid, high: 0, total, precipitation: 0 }).low; assert(v >= prev - 0.012, `저층 ${low}: ${prev} → ${v}`); prev = v; }
      for (let low = 5; low < 100; low += 5) { prev = null; for (let p = 0; p <= 2; p += 0.01) { const v = M.drawnCoversOf({ low, mid, high: 0, total, precipitation: p }).low; if (prev != null) { assert(v >= prev - 1e-9); maxStep = Math.max(maxStep, v - prev); } prev = v; } }
    }
    assert(maxStep < 0.06, `0.01 mm 에 ${maxStep}`);
    return `비 0.01 mm 당 최대 ${maxStep.toFixed(3)}`;
  });
  check('구름 아래 땅 반사율 = 그 자리의 땅', () => {
    const bounce = (lat, lon, day, snow, alt = 40, shade = 0) => M.groundBounceOf({ lat, lon, dateMs: Date.parse(day), snow: new Array(17).fill(snow) }, (alt * Math.PI) / 180, shade, null, M.newGroundBounce());
    near(bounce(37.75, 128.4, '2026-07-01', 0).a0, 0.1);   // 지도를 읽기 전에는 세계 평균
    M.primeGroundAlbedo(new Uint8Array(fs.readFileSync(path.join(ROOT, 'assets/ground/albedo_v1.bin'))));
    assert.deepEqual([...M.GROUND_RINGS_KM.slice(2)], [...M.REGION_RINGS_KM], '둘레 날씨와 같은 거리');
    assert(M.REGION_WX_VARS.length === 10 && M.REGION_WX_VARS.includes('snow_depth'), '둘레 적설을 받고 변수는 10개');
    const forest = bounce(37.75, 128.4, '2026-07-01', 0).a0, city = bounce(37.5665, 126.978, '2026-07-01', 0).a0, desert = bounce(24.7, 46.0, '2026-07-01', 0).a0;
    const snow = bounce(43.06, 141.35, '2026-01-20', 1), sea = bounce(30, 150, '2026-07-01', 0), low = bounce(30, 150, '2026-07-01', 0, 5), lowGrey = bounce(30, 150, '2026-07-01', 0, 5, 1);
    assert(forest > 0.03 && forest < 0.07 && city > forest && city < 0.13 && desert > 0.2 && desert < 0.45, `숲 ${forest} 도시 ${city} 사막 ${desert}`);
    assert(snow.a0 > 0.3 && sea.a0 < 0.07 && low.a0 > 0.15, `눈 ${snow.a0} 바다 ${sea.a0} 낮은 해 바다 ${low.a0}`); near(lowGrey.a0, 0.06, 1e-3);
    // 부산 앞바다: 남쪽은 바다, 북쪽은 땅. 날짜 변경선 · 극에서도 숫자가 나옴
    const busan = bounce(35.15, 129.12, '2026-02-01', 1).q; assert(busan[2] > 2 * busan[4 * 4 + 2], `북 ${busan[2]} 남 ${busan[18]}`);
    for (const [la, lo] of [[89.9, 0], [-89.9, 10], [0, 180], [0, -180], [65, 179.99]]) assert(bounce(la, lo, '2026-03-01', 0).q.every((v) => v > 0.01 && v <= 0.95), `${la},${lo}`);
    return `숲 ${forest.toFixed(3)} 도시 ${city.toFixed(3)} 사막 ${desert.toFixed(2)} 눈 덮인 삿포로 ${snow.a0.toFixed(2)} 바다 ${sea.a0.toFixed(3)}(낮은 해 ${low.a0.toFixed(2)})`;
  });
  check('위성 일사 요청이 UTC 의 오늘을 넘는 날짜를 청하지 않음', () => {
    const t = new Date(2026, 11, 27, 7);
    assert.equal(M.satelliteDateRange(t, 1, Date.UTC(2026, 11, 26, 22)), '&past_days=1&forecast_days=1&timezone=auto');
    assert.equal(M.satelliteDateRange(t, 1, Date.UTC(2026, 11, 27, 3)), '&start_date=2026-12-26&end_date=2026-12-27&timezone=auto');
  });
  check('관측점 층 = 둘레 고리 = WebGPU 층 운량', () => {
    let n = 0, rings = 0;
    for (const low of [20, 60, 80, 95]) for (const precipitation of [0, 0.2, 2]) {
      const obs = { distance: 0, azimuthOffset: 0, latitude: 36, longitude: 140, low, mid: 0, high: 0, total: low, precipitation, capeJkg: 0, humidity: 70, t2mC: 9, td2mC: 4, windSpeed: 20, windDirection: 300, weatherCode: 3, layerAltLowKm: 1 };
      const ring = [obs];
      for (const distance of [10, 70, 200]) for (let a = -180; a < 180; a += 45) ring.push({ ...obs, distance, azimuthOffset: a });
      const s = M.buildLiveScene({ lat: 36, lon: 140, heightM: 20, date: new Date('2026-12-24T03:30:00Z'), obs, interpolatedWeather: ring, satCloud: null, az: 180, el: 10, fov: 70 });
      const L = s.input.layers.find((q) => q.genus && (q.band ?? 'low') === 'low' && !q.opts?.wave);
      if (!L) continue;
      const want = M.toMacroRing(ring).low[0].cover;
      near(L.cover, want); if (s.input.macro?.low) { rings++; for (const q of s.input.macro.low) near(q.cover, want); }
      const w = M.webGpuLayersOf(s).lanes.find((l) => l.band === 'low'); if (w) near(w.cover, want);
      n++;
    }
    assert(n >= 6 && rings >= 6, `장면 ${n} · 고리 ${rings}`); return `${n} 장면`;
  });
  check('WebGPU 가 운량에 비를 두 번 넣지 않음', () => {
    const s = fs.readFileSync(path.join(ROOT, 'src/engine-webgpu/WebGpuAtmosphereEffects.web.ts'), 'utf8');
    assert(!/\(1 - \w+\) \* rainClose/.test(s), '비로 운량을 다시 올림');
  });
  check('날씨 해석이 다른 파일에 없음', () => {
    const hits = [];
    const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.tsx?$/.test(f.name) && !/cloudWeather\.ts$/.test(f.name)) fs.readFileSync(p, 'utf8').split('\n').forEach((l, i) => { if (/(precipitation|precipMm)[^/]{0,12}\)?\s*\/\s*0\.\d|[cC]ape\w*(\([^)]*\))?\s*\/\s*\d|closedBandCoverOf|obs\.humidity \?\? \d/.test(l) && !/^\s*(\*|\/\/)/.test(l)) hits.push(`${path.relative(ROOT, p)}:${i + 1}`); }); } };
    walk(path.join(ROOT, 'src/engine/volumetric')); walk(path.join(ROOT, 'src/engine-webgpu'));
    assert(!hits.length, hits.join(', '));
  });
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
