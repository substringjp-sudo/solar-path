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
    `export * from '${ROOT}/src/engine/volumetric/cloudBeam';`,
    `export { cloudShadeOf, deckTransOf } from '${ROOT}/src/engine/volumetric/skyLight';`,
    `export { airRegionOf } from '${ROOT}/src/engine/volumetric/airRegion';`,
    `export { CLOUD_GROUND_GLSL } from '${ROOT}/src/engine/volumetric/customCloudLight';`,
    `export { REGION_WX_VARS, REGION_RINGS_KM } from '${ROOT}/src/utils/weather/regionalAir';`,
    `export { satelliteDateRange, fetchSatelliteIrradiance, missingInGk2aBox, fillFromGk2a } from '${ROOT}/src/utils/weather/satelliteIrradiance';`,
    `export * from '${ROOT}/src/utils/weather/gk2aIrradiance';`,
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
  const G = require(path.join(ROOT, 'functions/gk2a.js')), KST = 9 * 3600e3, day = Date.parse('2026-12-24T00:00:00Z') - KST;
  const stamp = (ms) => new Date(ms).toISOString().replace(/\D/g, '').slice(0, 12);
  check('천리안 서버: 인자 확인과 응답 읽기', () => {
    const now = Date.parse('2026-12-24T03:07:00Z'), q = G.gk2aQuery({ lat: '37.5665', lon: '126.978', day: '20261224' }, now);
    assert.deepEqual([q.lat, q.lon, stamp(q.from), stamp(q.to)], ['37.55', '127.00', '202612232000', '202612240300']);
    for (const b of [{ lat: '35.6', lon: '139.7', day: '20261224' }, { lat: '', lon: '127', day: '20261224' }, { lat: '37', lon: '127', day: '20260231' }, { lat: '37', lon: '127', day: '20261226' }, { lat: '37&x=1', lon: '127', day: '20261224' }]) assert.equal(G.gk2aQuery(b, now), null, JSON.stringify(b));
    const want = [[Date.UTC(2026, 11, 24, 3), 412.3], [Date.UTC(2026, 11, 24, 3, 10), null], [Date.UTC(2026, 11, 24, 3, 20), 0]];
    const wide = '#START7777\n# TMFC VAR LON LAT 202612240300 202612240310 202612240320\n 202612240330 DSR 127.00 37.55 412.3 -999.0 0\n#7777END';
    const long = '# TMFC, VAR, LON, LAT, VALUE\n202612240300,DSR,127.0,37.55,412.3\n202612240310,DSR,127.0,37.55,-999\n202612240320,DSR,127.0,37.55,0\n';
    for (const t of [wide, wide.replace(/ +/g, ','), long]) assert.deepEqual(G.parseGk2aPoint(t), want);
    for (const t of ['', '{"result":{"status":403,"message":"활용신청이 필요한 API입니다."}}', '<html>error</html>', '# TMFC VAR LON LAT\n']) assert.equal(G.parseGk2aPoint(t).length, 0);
  });
  check('천리안 → 앱이 쓰는 한 시간 평균 · 직달', () => {
    const la = 37.55, lo = 127, clear = [], half = [];
    for (let ms = day + 5 * 3600e3; ms <= day + 20 * 3600e3; ms += 600e3) { const g = 1000 * M.sunHeightMean(ms + 1800e3, la, lo); clear.push([ms, g]); half.push([ms, ms % 1800e3 ? g : null]); }
    const a = M.hourlyFromGk2a(clear, '2026-12-24', la, lo), b = M.hourlyFromGk2a(half, '2026-12-24', la, lo);
    assert.equal(a.time[12], '2026-12-24T12:00'); near(a.ghi[12], 1000 * M.sunHeightMean(day + 12 * 3600e3, la, lo), 12); assert(a.ghi[3] === null && a.ghi[23] === null);
    near(b.ghi[10], a.ghi[10], 6);   // 셋에 하나 빠져도 같음
    let prev = 0; for (let g = 0; g <= 600; g += 5) { const d = M.directFromGlobal(g, 0.5, day); assert(d >= prev - 1e-9 && d * 0.5 <= g + 1e-9, `${g} → ${d}`); prev = d; }
    // 히마와리는 그대로, 빈 시각만 채움
    const sat = { time: a.time, ghi: a.ghi.map((v, i) => (i < 10 ? v && 111 : null)), dni: a.dni.map((v, i) => (i < 10 ? v && 222 : null)), observedUntilMs: day + 9 * 3600e3 };
    const noon = day + 16 * 3600e3, f = M.fillFromGk2a(sat, a);
    assert(M.missingInGk2aBox(sat, '2026-12-24', la, lo, noon) && M.missingInGk2aBox(null, '2026-12-24', la, lo, noon) && !M.missingInGk2aBox(f, '2026-12-24', la, lo, noon));
    assert(!M.missingInGk2aBox(null, '2026-12-24', 35.68, 139.7, noon) && !M.missingInGk2aBox(null, '2026-12-24', la, lo, day + 3600e3), '일본 · 밤');
    assert(f.ghi[9] === 111 && f.dni[9] === 222 && f.ghi[12] === a.ghi[12] && f.observedUntilMs >= day + 17 * 3600e3);
    return `맑은 겨울 정오 전천 ${a.ghi[12].toFixed(0)} → 직달 ${a.dni[12].toFixed(0)} W/m²`;
  });
  {
    // 처음부터 끝까지: 가짜 기상청 → 서버 함수 → 앱 요청
    const real = globalThis.fetch, calls = []; let offset = 32400, key = 'k';
    globalThis.fetch = async (u) => {
      u = String(u); calls.push(u);
      if (u.includes('open-meteo')) return new Response(JSON.stringify({ utc_offset_seconds: offset, hourly: { time: ['2026-12-24T12:00'], shortwave_radiation: [null], direct_normal_irradiance: [null] } }));
      const p = new URL(u, 'http://x').searchParams, r = { code: 0, set() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
      await G.handleGk2a({ query: Object.fromEntries(p) }, r, async (up) => { calls.push(up); const s = []; for (let ms = day + 5 * 3600e3; ms <= day + 20 * 3600e3; ms += 600e3) s.push(`${stamp(ms)} DSR 127 37.55 300`); return new Response(s.join('\n')); }, key);
      return new Response(JSON.stringify(r.body), { status: r.code });
    };
    let seoul, china, noKey;
    const at = new Date(2026, 11, 24, 12);
    try {
      seoul = await M.fetchSatelliteIrradiance(37.5665, 126.978, at);
      const n = calls.length; offset = 28800; china = await M.fetchSatelliteIrradiance(40.1, 124.4, at); var chinaCalls = calls.length - n;
      offset = 32400; key = ''; noKey = await M.fetchSatelliteIrradiance(35.18, 129.07, at);
    } finally { globalThis.fetch = real; }
    check('히마와리가 비면 천리안으로, 키가 없으면 예보로', () => {
      near(seoul.ghi[seoul.time.indexOf('2026-12-24T12:00')], 300, 6);
      assert(china === null && chinaCalls === 1, '시간대가 다른 곳은 묻지 않음'); assert(noKey === null);
      assert(calls.filter((c) => c.includes('authKey')).every((c) => c.startsWith('https://apihub.kma.go.kr/')), '키는 기상청에만');
    });
  }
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
  check('해 가림: 공기 · 땅 · 둘레 · 화면 그림자가 같은 식', () => {
    const obsOf = (o) => ({ distance: 0, azimuthOffset: 0, latitude: 36, longitude: 140, low: 0, mid: 0, high: 0, precipitation: 0, capeJkg: 0, humidity: 70, t2mC: 9, td2mC: 4, windSpeed: 20, windDirection: 300, weatherCode: 3, layerAltLowKm: 1, ...o });
    const T = {};
    for (const [n, o] of Object.entries({ 맑음: {}, 저층60: { low: 60 }, 중층100: { mid: 100 }, 상층100: { high: 100 }, 여러층: { low: 40, mid: 40, high: 60 }, 비: { low: 100, mid: 90, high: 60, precipitation: 2, shortwaveRadiation: 60 } })) {
      const obs = obsOf(o), ring = [obs];
      for (const distance of [10, 70, 200]) for (let a = -180; a < 180; a += 45) ring.push({ ...obs, distance, azimuthOffset: a });
      const { input } = M.buildLiveScene({ lat: 36, lon: 140, heightM: 20, date: new Date('2026-12-24T03:30:00Z'), obs, interpolatedWeather: ring, satCloud: null, az: 180, el: 10, fov: 70 });
      const alt = 40, L = input.layers, beam = M.cloudBeamOf(L, alt), q = M.airRegionOf(input, alt)?.q;
      near(1 - M.cloudShadeOf(L, alt).shade, beam, 1e-9); near(M.deckTransOf(L), M.cloudDiffuseOf(L), 1e-9);
      if (q) near(1 - q[0], beam, 0.03);
      const disc = M.cloudDiscOf(L, 30); assert(disc >= 0 && disc <= 1 && M.cloudDiscOf(L, 3) <= disc + 1e-9 && M.cloudDiffuseOf(L) >= beam - 0.02, n);
      T[n] = beam;
    }
    assert(T.맑음 === 1 && T.중층100 < 0.05 && T.상층100 > 0.7 && T.비 < 0.01, JSON.stringify(T));
    // 땅 그늘 셰이더의 식을 그대로 셈해 공기 · 건물 쪽(beamUnder)과 견줌: 해 높이 -5 ~ 90°, 물 · 얼음
    const src = M.CLOUD_GROUND_GLSL, body = src.slice(src.indexOf('float cloudGroundTrans')), glsl = body.slice(body.indexOf('{') + 1, body.indexOf('\n}')).replace(/float (\w+) =/g, 'var $1 =');
    const ground = new Function('dens', 'tauV', 'densPow', 'isIce', 'sinSun', `const { exp, min, max, pow } = Math, clamp = (v, a, b) => min(b, max(a, v)), step = (e, x) => (x < e ? 0 : 1), mix = (a, b, t) => a + (b - a) * t;${glsl}`);
    for (let alt = -5; alt <= 90; alt += 5) for (const tau of [0.2, 1, 3, 20]) for (const ice of [false, true]) near(ground(1, tau, 1, ice ? 1 : 0, Math.sin((alt * Math.PI) / 180)), M.beamUnder({ tau, cover: 1, ice }, alt), 0.005);
    const thin = { tau: 1, cover: 1, ice: false }; assert(M.beamUnder(thin, 20) < M.beamUnder(thin, 60) - 0.2, '해가 낮으면 더 어두워야 함');
    // 셰이더에 들어간 상수가 같은 값인지
    assert(M.CLOUD_GROUND_GLSL.includes(`mix(slant, ${M.BEAM.ice.toFixed(2)}, step(0.5, isIce)), ${M.BEAM.tauMax.toFixed(1)})`) && M.CLOUD_GROUND_GLSL.includes(`max(tr, ${M.BEAM.iceMin.toFixed(2)})`));
    const hits = [], walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.tsx?$/.test(f.name) && f.name !== 'cloudBeam.ts') fs.readFileSync(p, 'utf8').split('\n').forEach((l, i) => { if (/(0\.0(4|57) \* [^;]*(densityScale|sigmaPerKm|dsU)|densityScale[^;]*\* 0\.0(4|57)\b)/.test(l)) hits.push(`${f.name}:${i + 1}`); }); } };
    walk(path.join(ROOT, 'src/engine/volumetric')); walk(path.join(ROOT, 'src/engine-webgpu'));
    assert(!hits.length, '두께를 따로 셈: ' + hits.join(', '));
    return Object.entries(T).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(' · ');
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
