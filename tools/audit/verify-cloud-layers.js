#!/usr/bin/env node
/**
 * verify-cloud-layers.js — 그리기 직전 구름 층 목록(합치기까지 끝난 것)이 두 엔진에서 같은지.
 *   1. WebGPU 가 받는 층(webGpuLayersOf) = 공통 목록(buildLiveScene().input.layers): 개수 · 종류 · 운량 · 밑면 · 꼭대기 · 바람 이동
 *   2. 층 목록은 시선 방향 · 화각 · 기기 시간대와 무관
 *   3. 엔진별로 층을 다르게 만드는 길(`fill: false`)이 소스에 없음
 * 쓰기: node tools/audit/verify-cloud-layers.js
 */
const path = require('path'), os = require('os'), fs = require('fs'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
const TZ_CHILD = process.argv[2] === '--dump' ? process.argv[3] : null;
let bad = 0;
const check = (name, fn) => { try { const m = fn(); console.log(`PASS ${name}${m ? ` — ${m}` : ''}`); } catch (e) { bad++; console.log(`FAIL ${name} — ${String(e.message).split('\n')[0]}`); } };

const T0 = Date.parse('2026-12-24T00:00:00Z');
const LEVEL_M = [110, 320, 500, 800, 1000, 1500, 1900, 3000, 4200, 5600, 7200, 9200, 10400, 11800];
/** 맑음 · 층운 · 비 · 소나기 · 눈 · 상층만 · 섞임을 고루 훑는 합성 예보(난수 대신 정해진 격자). */
function scenes(M, view) {
  const list = [];
  const covers = [[0, 0, 0], [4, 2, 70], [35, 10, 0], [60, 45, 30], [92, 70, 50], [100, 100, 100], [30, 95, 90], [97, 5, 0]];
  const rains = [0, 0.1, 0.8, 4.9], capes = [0, 700];
  for (const [low, mid, high] of covers) for (const precipitation of rains) for (const capeJkg of capes) for (const hour of [3, 7, 15]) {
    const cold = hour === 15 && precipitation > 0;
    const obs = {
      distance: 0, azimuthOffset: 0, latitude: 36, longitude: 140, low, mid, high, total: Math.max(low, mid, high), precipitation, capeJkg, cinJkg: 0,
      humidity: 60 + 0.35 * Math.max(low, precipitation * 20), t2mC: cold ? 0 : 9, td2mC: cold ? -1 : 6, windSpeed: 20, windDirection: 300, gustKmh: precipitation > 1 ? 50 : 25,
      weatherCode: precipitation > 0 ? (capeJkg ? 80 : cold ? 73 : 63) : 3, layerAltLowKm: 1, layerAltMidKm: 4, layerAltHighKm: 9, shortwaveRadiation: 120,
      profileHeightM: LEVEL_M, profileCoverPct: LEVEL_M.map((z) => (z < 2500 ? low : z < 6500 ? mid : high)),
    };
    const ring = [obs];
    for (const distance of [10, 70, 200]) for (let a = -180; a < 180; a += 45) ring.push({ ...obs, distance, azimuthOffset: a });
    const date = new Date(T0 + hour * 3600e3 + 1800e3);
    list.push(M.buildLiveScene({ lat: 36, lon: 140, heightM: 20, date, obs, interpolatedWeather: ring, satCloud: null, ...view }));
  }
  return list;
}
const r = (v) => Math.round(v * 1e6) / 1e6;
/** 두 엔진 모두 물리 밑면(physBaseKm)이 있으면 그 높이에 그림(volumetricSceneScene.applyScene). */
const baseOf = (L) => L.physBaseKm ?? L.baseKm;
const topOf = (M, L, g) => r(baseOf(L) + Math.max(100, L.thicknessM ?? M.genusLayerShape(g, true).height) / 1000);
const listOf = (scene) => scene.input.layers.map((L) => [L.genus, r(L.cover), r(baseOf(L)), L.thicknessM ?? null, !!L.opts?.wave, L.driftKm ?? null]);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-layers-'));
  const entry = path.join(dir, 'entry.ts'), out = path.join(dir, 'm.mjs'), stub = path.join(__dirname, 'rn-stub.cjs');
  fs.writeFileSync(entry, [
    `export { buildLiveScene } from '${ROOT}/src/engine/volumetric/liveScene';`,
    `export { webGpuLayersOf } from '${ROOT}/src/engine-webgpu/WebGpuCloudWeather.web';`,
    `export { genusLayerShape } from '${ROOT}/src/engine/volumetric/cloudGenusShaders';`,
  ].join('\n'));
  execFileSync('npx', ['esbuild', entry, '--bundle', '--format=esm', '--platform=node', '--define:__DEV__=false', `--alias:react-native=${stub}`, `--alias:expo-file-system/legacy=${stub}`, '--loader:.png=dataurl', '--loader:.json=json', `--outfile=${out}`, '--log-level=error'], { cwd: ROOT });
  const M = await import('file://' + out);
  const all = scenes(M, { az: 180, el: 10, fov: 70 });
  if (TZ_CHILD) { fs.writeFileSync(TZ_CHILD, JSON.stringify(all.map(listOf))); return; }

  check('WebGPU 층 = 공통 층 목록', () => {
    let layers = 0, deck = 0;
    all.forEach((scene, k) => {
      const { plan, lanes, wave } = M.webGpuLayersOf(scene);
      const want = scene.input.layers.map((L, i) => ({ L, i })).filter(({ L }) => L.genus);
      const got = [...(wave ? [{ ...wave, channel: 0 }] : []), ...lanes].sort((a, b) => a.channel - b.channel);
      assert.strictEqual(got.length, want.length, `장면 ${k}: 층 ${want.length} → WebGPU ${got.length} (${want.map(({ L }) => L.genus)} / ${got.map((l) => l.genus)})`);
      want.forEach(({ L, i }, n) => {
        const g = got[n];
        assert.strictEqual(g.channel, i); assert.strictEqual(g.genus, L.genus, `장면 ${k} 종류`);
        assert.strictEqual(r(g.cover), r(L.cover), `장면 ${k} ${L.genus} 운량 ${L.cover} → ${g.cover}`);
        assert.strictEqual(r(g.baseKm), r(baseOf(L)), `장면 ${k} ${L.genus} 밑면`); assert.strictEqual(r(g.topKm), topOf(M, L, plan.gl[i]), `장면 ${k} ${L.genus} 꼭대기`);
        assert.deepStrictEqual([...g.driftKm], [L.driftKm?.[0] ?? 0, L.driftKm?.[1] ?? 0]);
        layers++;
      });
      if (wave) deck++;
    });
    assert(deck > 10 && deck < all.length, `채우기 덱 장면 ${deck}`);
    return `장면 ${all.length}, 층 ${layers}, 합친 비구름 덱 ${deck}`;
  });
  check('시선 방향 · 화각과 무관', () => assert.deepStrictEqual(scenes(M, { az: 20, el: 60, fov: 30 }).map(listOf), all.map(listOf)));
  check('기기 시간대와 무관', () => {
    const zones = ['America/Los_Angeles', 'Asia/Kolkata'];
    for (const TZ of zones) {
      const f = path.join(dir, 'tz.json');
      execFileSync(process.execPath, [__filename, '--dump', f], { env: { ...process.env, TZ } });
      assert.strictEqual(fs.readFileSync(f, 'utf8'), JSON.stringify(all.map(listOf)), TZ);
    }
    return zones.join(' · ');
  });
  check('엔진별로 층을 나누는 길이 없음', () => {
    const hits = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.tsx?$/.test(e.name) && /\bfill:\s*false\b/.test(fs.readFileSync(f, 'utf8'))) hits.push(path.relative(ROOT, f)); } };
    walk(path.join(ROOT, 'src'));
    assert.deepStrictEqual(hits, []);
  });
  console.log(bad ? `실패 ${bad}` : '모두 통과');
  process.exit(bad ? 1 : 0);
})();
