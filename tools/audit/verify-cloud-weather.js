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
