#!/usr/bin/env node
/**
 * verify-scene-seams.js — 승강장 높이 · 먼 도시 고르기 · 도로 다시 받기 거리가 약속을 지키는지(네트워크 · 브라우저 없음).
 *   1. 도로 다리 밑에서 높이가 튄 승강장이 옆 선로 높이로 내려오고, 고가역 승강장은 제 층에 남음
 *      · 들쭉날쭉한 선로 높이에서도 한 승강장은 곧은 한 면이고, 두 번 든 승강장은 하나만 남음
 *   2. 선로 자료가 없으면 튄 정점만 깎고 평평한 곳은 그대로
 *   3. 먼 건물을 고르는 눈이 지금 눈보다 낮지 않고, 두 단계의 저장이 섞이지 않음
 *   4. 두 엔진이 같은 거리에서, 가까운 도로가 끝나기 300 m 전에 지도를 다시 받음
 */
const path = require('path'), os = require('os'), fs = require('fs'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
let bad = 0;
const check = (name, fn) => { try { const m = fn(); console.log(`PASS ${name}${m ? ` — ${m}` : ''}`); } catch (e) { bad++; console.log(`FAIL ${name} — ${String(e.message).split('\n')[0]}`); } };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seams-')), entry = path.join(dir, 'e.ts'), out = path.join(dir, 'm.cjs');
fs.writeFileSync(entry, `export { seatPlatforms } from '${ROOT}/src/utils/buildings/platformSeat';
export { EYE_MAX_ALT_M } from '${ROOT}/src/utils/navigation/zoomContinuum';
export { FAR_STREET_EYE_M, farEyeIsHigh, farPlanEyeM } from '${ROOT}/src/utils/buildings/farBuildings';
export { farLightDiskCacheKey } from '${ROOT}/src/utils/buildings/farBuildingsLoad';
export { openArchive } from '${ROOT}/src/utils/geo/geoTileRouter';
export { decodeMvtTile } from '${ROOT}/src/utils/buildings/mvtTiles';
export { decksFromChains, deckLampEncoding, spanClearExpr } from '${ROOT}/src/utils/buildings/bridgeDecks';
export { ROAD_NEAR_M, URBAN_RELOAD_M } from '${ROOT}/src/utils/buildings/roadSurfaceMesh';`);
execFileSync('npx', ['esbuild', entry, '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:react-native=${path.join(__dirname, 'rn-stub.cjs')}`, `--alias:@=${ROOT}/src`, `--outfile=${out}`, '--log-level=error'], { cwd: ROOT });
const { seatPlatforms, EYE_MAX_ALT_M, FAR_STREET_EYE_M, farEyeIsHigh, farPlanEyeM, farLightDiskCacheKey, ROAD_NEAR_M, URBAN_RELOAD_M, decksFromChains, deckLampEncoding, spanClearExpr, decodeMvtTile, openArchive } = require(out);
fs.rmSync(dir, { recursive: true, force: true });

const pts = Array.from({ length: 21 }, (_, i) => ({ x: i * 10, z: 0 }));
const rail = (z, h) => ({ pts: [{ x: -20, z }, { x: 220, z }], absElevM: [h, h] });
// 승강장 11 m, 도로 다리(18.5 m)가 x = 80 ~ 120 을 지남
const spiked = { kind: 'platform', pts, absElevM: pts.map((p) => (p.x >= 80 && p.x <= 120 ? 18.5 : 11)) };
check('다리 밑 승강장이 선로 높이로', () => {
  const [l] = seatPlatforms([spiked], [rail(4, 11), rail(-4, 11.2)]);
  assert(l.absElevM.every((v) => Math.abs(v - 11.1) < 0.01), l.absElevM.join());
  return `18.5 → ${l.absElevM[10].toFixed(1)} m`;
});
check('고가역 승강장은 제 층에', () => {
  const [l] = seatPlatforms([{ ...spiked, absElevM: pts.map(() => 20) }], [rail(4, 20.3), rail(-4, 11)]);
  assert(l.absElevM.every((v) => Math.abs(v - 20.3) < 0.01), l.absElevM.join());
});
check('선로 자료가 없으면 튄 곳만 깎음', () => {
  const [l] = seatPlatforms([spiked], []);
  assert(l.absElevM[0] === 11 && l.absElevM[20] === 11, '평평한 곳이 바뀜');
  assert(Math.max(...l.absElevM) < 13.5, `최고 ${Math.max(...l.absElevM)}`);
  return `18.5 → ${l.absElevM[10].toFixed(1)} m`;
});
check('승강장은 곧은 한 면, 두 번 든 것은 하나', () => {
  const ring = (dx) => [[0, 0], [200, 0], [200, 8], [0, 8], [0, 0]].map(([x, z]) => ({ x: x + dx, z: z + dx }));
  const one = (dx, onDeck) => ({ kind: 'platform', onDeck, pts: ring(dx), absElevM: [9, 9, 13, 9, 9] });
  const far = { ...one(0, true), pts: ring(0).map((p) => ({ x: p.x, z: p.z + 14 })) };
  const out = seatPlatforms([one(0, false), one(1.5, true), far], [rail(-3, 9), { pts: [{ x: 190, z: 11 }, { x: 220, z: 11 }], absElevM: [12, 12] }]);
  assert.strictEqual(out.length, 2, `${out.length}개 남음`);
  assert(out[0].onDeck, '제 층을 모르는 쪽이 남음');
  for (const l of out) for (let i = 1; i < 4; i++) { const a = l.pts[i - 1], b = l.pts[i], g = Math.abs(l.absElevM[i] - l.absElevM[i - 1]) / Math.hypot(a.x - b.x, a.z - b.z); assert(g <= 0.036, `꺾임 ${(g * 100).toFixed(0)} %`); }
});
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
check('먼 건물은 길 위 · 높은 눈 두 단계로 고름', () => {
  assert(!farEyeIsHigh(undefined) && !farEyeIsHigh(1.6) && farEyeIsHigh(145), '단계');
  for (const h of [1.6, FAR_STREET_EYE_M, 30, 145, EYE_MAX_ALT_M]) assert(farPlanEyeM(10, farEyeIsHigh(h)) >= 10 + h, `눈 ${h} m 보다 낮게 고름`);
  assert(farLightDiskCacheKey(35, 139, true) !== farLightDiskCacheKey(35, 139, false), '저장 이름이 같음');
  return `눈 ${FAR_STREET_EYE_M} m 를 넘으면 땅 + ${EYE_MAX_ALT_M} m`;
});
check('가까운 도로가 끝나기 전에 다시 받음(두 엔진)', () => {
  assert(ROAD_NEAR_M - URBAN_RELOAD_M >= 300, `여유 ${ROAD_NEAR_M - URBAN_RELOAD_M} m`);
  for (const f of ['skyScene3DEffects.tsx', 'SkySceneWebGPU.web.tsx']) assert(/< URBAN_RELOAD_M\)/.test(read(`src/components/SkyScene3D/${f}`)), f);
  return `${URBAN_RELOAD_M} m 마다, 눈 앞 ${ROAD_NEAR_M - URBAN_RELOAD_M} m 는 늘 정밀한 도로`;
});
check('상자 건물 사이 · 너머는 땅에 칠한 도시(두 엔진 같은 거리)', () => {
  const gl = read('src/engine/scene/farCityGlsl.ts'), gpu = read('src/engine-webgpu/shaders/terrainSea.wgsl.ts');
  for (const s of [gl, gpu]) for (const k of ['FAR_CITY_WALL_M[0]', 'FAR_CITY_WALL_M[1]', 'FAR_CITY_GROUND_M[0]', 'CITY_FRONTAL_LAMBDA']) assert(s.includes(k), k);
  assert(/setCityPatch\(p\)/.test(read('src/components/SkyScene3D/SkySceneWebGPU.web.tsx')), 'WebGPU 에 불빛 지도를 안 넘김');
});
check('바다 위 다리 · 건물은 바닥이 아니라 수면에서 잼(두 엔진)', () => {
  const deck = read('src/utils/buildings/bridgeDecks.ts'), elev = deck.slice(deck.indexOf('float bf_deckElev('), deck.indexOf('float bf_deckLocalH('));
  assert(!/bf_groundElev\((g\)|dkAB|dkEnd)/.test(elev), 'WebGL 이 바다 바닥을 읽음');
  for (const f of ['bridgeDecks', 'streetLamps']) assert(!/sampleDemElevM\((in\.)?deck/.test(read(`src/engine-webgpu/shaders/${f}.wgsl.ts`)), `WebGPU ${f} 가 바다 바닥을 읽음`);
});
check('바다로 나가는 다리는 지도가 끝난 자리에서 물로 내려가지 않음', () => {
  const chain = { pts: [{ x: 0, z: 0 }, { x: 900, z: 0 }], widthM: 9, cls: 'motorway', layer: 1, elevated: true };
  const [d] = decksFromChains([chain], (x) => x > 100), n = d.lifts.length;
  assert(d.lifts[0] < 0.1, `땅 쪽 끝 ${d.lifts[0]} m`);
  assert(d.lifts[n - 1] > 6, `물 위 끝 ${d.lifts[n - 1]} m`);
  const [dry] = decksFromChains([chain], () => false);
  assert(dry.lifts[n - 1] < 0.1, '땅에서 끝나는 다리가 안 내려옴');
});
check('다리 위 가로등이 제 다리 밑의 땅을 읽음', () => {
  // 가로등 좌표 = 상판 좌표 - (dx, dz). 셰이더는 가로등 좌표 기준으로 땅을 읽음
  const dx = 300, dz = -120, deck = { kind: 'viaduct', a: { x: 0, z: 0 }, b: { x: 100, z: 40 } };
  const v = deckLampEncoding({ deck, t: 0.5, center: { x: 50, z: 20 }, liftM: 6.5 }, dx, dz).ab, w = deckLampEncoding({ deck: { ...deck, kind: 'water' }, t: 0.5 }, dx, dz).ab;
  assert(v[0] + dx === 50 && v[1] + dz === 20, v.join()); assert(w[0] + dx === 0 && w[1] + dz === 0 && w[2] + dx === 100 && w[3] + dz === 40, w.join());
});
check('낮은 둑 사이의 긴 다리가 바다에 깔리지 않음', () => {
  const up = new Function('min', 'distance', 'a', 'b', 't', `return ${spanClearExpr('a', 'b', 't')}`).bind(null, Math.min, (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]));
  assert(up([0, 0], [3000, 0], 1) === 0 && up([0, 0], [3000, 0], 1.5) === 6.5 && up([0, 0], [40, 0], 1.5) <= 1, '높이 식이 어긋남');
  for (const f of ['src/utils/buildings/bridgeDecks.ts', 'src/engine-webgpu/shaders/bridgeDecks.wgsl.ts', 'src/engine-webgpu/shaders/streetLamps.wgsl.ts']) assert(/\$\{spanClearExpr\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')), `${f} 가 같은 식을 안 씀`);
});
check('먼 길 · 먼 주탑은 한 타일에 걸친 여러 곳의 자료를 모두 읽음', () => {
  const src = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8'), bake = src('tools/geo/build-road-network-pmtiles.py');
  for (const f of ['src/utils/buildings/farRoads.ts', 'src/utils/buildings/bridgeDecks.ts']) assert(/await fetchCoarseRoadsTiles\(tc\.z/.test(src(f)), `${f} 가 한 곳 것만 읽음`);
  const zoom = Number(/FRAME_ZOOM = (\d+)/.exec(src('src/utils/buildings/bridgeDecks.ts'))[1]);
  assert(new RegExp(`\\(${zoom}, "\\w+", True,`).test(bake) && /if ramps else \[\]/.test(bake), `굽기가 줌 ${zoom} 에 주탑을 안 담음`);
});
check('공개 자료로 대신 받은 땅은 완성으로 치지 않고 다시 받음', () => {
  const fx = read('src/components/SkyScene3D/skyScene3DEffects.tsx');
  assert(/cur\.coverage >= 1 && blockCovers\(cur/.test(fx), '모자란 묶음을 그대로 씀');
  assert(/isDemStandIn/.test(read('src/utils/terrain/demTiles.ts')), '대신 받은 타일을 셈에 넣음');
  assert(/demHasStandIn\(near\)/.test(read('src/components/SkyScene3D/SkySceneWebGPU.web.tsx')), 'WebGPU 가 다시 안 받음');
});
check('가벼운 지도 타일의 점지도(길이 세 바이트) 뒤 층을 빠짐없이 읽음', () => {
  const vi = (v) => { const o = []; while (v > 127) { o.push((v & 127) | 128); v >>>= 7; } o.push(v); return o; };
  const sec = (no, b) => [...vi(no * 8 + 2), ...vi(b.length), ...b], str = (t) => [...Buffer.from(t)];
  const layer = (name) => sec(3, [...sec(1, str(name)), ...sec(2, [24, 2, ...sec(4, [9, 0, 0, 10, 20, 20])])]);
  const tile = Uint8Array.from([...sec(15, new Array(131074).fill(0)), ...layer('water'), ...layer('transportation')]);
  const d = decodeMvtTile(tile);
  assert(d.water && d.transportation, `읽은 층: ${Object.keys(d).join() || '없음'}`);
  for (const f of ['src/utils/buildings/mvtTiles.ts', 'src/utils/geo/geoTileRouter.ts']) assert(!/st\.p \+= readVarint/.test(read(f)), `${f}: 길이를 읽기 전 자리에 더함`);
});
check('먼 다리 · 건물도 수면에서 잼(두 엔진 같은 식)', () => {
  const gl = read('src/engine/scene/roadSurfaceGlsl.ts'), wg = read('src/engine-webgpu/shaders/roads.wgsl.ts');
  const body = (t, head) => t.slice(t.indexOf(head) + head.length, t.indexOf('\n}', t.indexOf(head))).replace(/[{}]/g, '').replace(/\s+/g, '');
  const a = body(gl, 'float rd_seat(float hGround, float lift) {'), b = body(wg, 'fn roadSeat(hGround: f32, lift: f32) -> f32 {');
  assert(a.length > 100 && a === b, `식이 다름\n${a}\n${b}`);
  assert(/fieldElev\(g\), rdRoad/.test(gl) && /roadSeat\(sampleDemElevM\(g\)/.test(wg), '도로가 안 씀');
  assert(/brunnel \?\? ''\) === 'bridge' \? mapDeckLiftM\(/.test(read('src/utils/buildings/farRoads.ts')), '먼 길이 다리 표시를 잃음');
  assert(/bf_seatElev\(g, [^)]*\)\}\) \+ position\.y : bf_groundElev/.test(read('src/engine/scene/BuildingFieldShadersFar.ts')), 'WebGL 먼 건물');
  assert(/sampleBldBaseElevM\(g\), in\.position\.y/.test(read('src/engine-webgpu/shaders/farCity.wgsl.ts')), 'WebGPU 먼 건물');
});
// 망이 한 번 끊겼다 돌아온 상황: 머리말 · 목차 · 타일 어디서 끊겨도 다음에는 다시 받아야 함
(async () => {
  const head = Buffer.alloc(16384), root = Buffer.from([1, 0, 0, 5, 1]), leaf = Buffer.from([1, 0, 1, 4, 1]);   // 목차 → 아래 목차(300) → 타일(400, 길이 4)
  head.writeUInt16LE(19792, 0); head.writeUInt8(3, 7);
  [[8, 127], [16, 5], [24, 200], [40, 300], [48, 5], [56, 400], [64, 4]].forEach(([at, v]) => head.writeBigUInt64LE(BigInt(v), at));
  head.writeUInt8(1, 96); head.writeUInt8(1, 97); head.writeUInt8(1, 98);
  root.copy(head, 127); leaf.copy(head, 300); head.write('땅', 400);
  const ab = (b) => Uint8Array.from(b).buffer;
  for (const broken of [0, 300, 400]) {
    let down = true;
    const archive = openArchive({ getKey: () => `t${broken}`, getBytes: async (o, n) => { if (down && o === broken) throw new Error('끊김'); return { data: ab(head.subarray(o, o + n)) }; } });
    const first = await archive.getZxy(0, 0, 0).then(() => '받음', () => '실패');
    down = false;
    const again = await archive.getZxy(0, 0, 0).then((r) => r.data.byteLength, (e) => String(e));
    check(`망이 끊겼다 돌아오면 다시 받음(${{ 0: '머리말', 300: '목차', 400: '타일' }[broken]})`, () => { assert(first === '실패', '첫 번째가 실패하지 않음'); assert(again === 4, `두 번째: ${again}`); });
  }
  process.exit(bad ? 1 : 0);
})();
