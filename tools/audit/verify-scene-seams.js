#!/usr/bin/env node
/**
 * verify-scene-seams.js — 승강장 높이 · 먼 도시 고르기 · 도로 다시 받기 거리가 약속을 지키는지(네트워크 · 브라우저 없음).
 *   1. 도로 다리 밑에서 높이가 튄 승강장이 옆 선로 높이로 내려오고, 고가역 승강장은 제 층에 남음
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
export { ROAD_NEAR_M, URBAN_RELOAD_M } from '${ROOT}/src/utils/buildings/roadSurfaceMesh';`);
execFileSync('npx', ['esbuild', entry, '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:react-native=${path.join(__dirname, 'rn-stub.cjs')}`, `--alias:@=${ROOT}/src`, `--outfile=${out}`, '--log-level=error'], { cwd: ROOT });
const { seatPlatforms, EYE_MAX_ALT_M, FAR_STREET_EYE_M, farEyeIsHigh, farPlanEyeM, farLightDiskCacheKey, ROAD_NEAR_M, URBAN_RELOAD_M } = require(out);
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
process.exit(bad ? 1 : 0);
