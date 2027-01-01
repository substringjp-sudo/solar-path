#!/usr/bin/env node
/**
 * verify-pontoon.js — 물 위 받침(폰툰)이 통째로 물 위인 건물에만 깔리고, 면이 잘게 나뉘는지. 네트워크 · 브라우저 없음.
 */
const path = require('path'), os = require('os'), fs = require('fs');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pontoon-'));
const stub = path.join(dir, 'stub.js'), out = path.join(dir, 'm.cjs');
fs.writeFileSync(stub, 'module.exports = new Proxy({}, { get: () => () => null });');
execFileSync('npx', ['esbuild', `${ROOT}/src/utils/buildings/waterPontoons.ts`, '--bundle', '--format=cjs', '--platform=node', `--outfile=${out}`, '--log-level=error', '--define:__DEV__=false',
  ...['react-native', 'expo-file-system', 'expo-file-system/legacy', 'expo-modules-core', 'expo-asset'].map((m) => `--alias:${m}=${stub}`)], { cwd: ROOT, env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
const { buildWaterPontoonMesh } = require(out);
let bad = 0;
const say = (ok, name, m = '') => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${m ? ` — ${m}` : ''}`); };
// 동쪽(x > 0)이 물
const size = 400, halfM = 400, water = new Uint8Array(size * size);
for (let j = 0; j < size; j++) for (let i = size / 2; i < size; i++) water[j * size + i] = 255;
const mask = { size, halfM, water };
const box = (x0, z0, x1, z1) => {
  const ring = Float32Array.of(x0, z0, x1, z0, x1, z1, x0, z1), cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, one = (v) => Float32Array.of(v);
  return { count: 1, cx: one(cx), cz: one(cz), topH: one(10), botH: one(-19.2), rad: one(Math.hypot(x1 - cx, z1 - cz)), ringStart: Uint32Array.of(0, 4), ring };
};
const has = (b, dx = 0) => !!buildWaterPontoonMesh(b, mask, dx, 0);
say(has(box(50, 0, 80, 20)), '통째로 물 위');
say(!has(box(-60, 0, -20, 20)), '뭍');
say(!has(box(-10, 0, 30, 20)), '안벽에 서서 물로 나간 건물(중심은 물 위)');
say(!has(box(-30, 0, 20, 130)), '물에 조금 걸친 창고');
say(!has(box(50, 0, 80, 20), 100) && has(box(50, 0, 80, 20), 20), '건물과 물 지도의 기준점 차이');
const m = buildWaterPontoonMesh(box(50, 0, 180, 60), mask), P = m.positions;
let longest = 0, area = 0;
for (let t = 0; t < m.vertexCount; t += 3) {
  const q = [0, 1, 2].map((k) => [P[3 * (t + k)], P[3 * (t + k) + 2]]);
  for (let k = 0; k < 3; k++) longest = Math.max(longest, Math.hypot(q[k][0] - q[(k + 1) % 3][0], q[k][1] - q[(k + 1) % 3][1]));
  if (Math.abs(P[3 * t + 1] - 0.82) < 1e-3 && m.normals[3 * t + 1] > 0.5) area += Math.abs((q[1][0] - q[0][0]) * (q[2][1] - q[0][1]) - (q[2][0] - q[0][0]) * (q[1][1] - q[0][1])) / 2;
}
say(longest <= 27, '가장 긴 변', `${longest.toFixed(1)} m`);
const mg = 5 - 0.65;
say(Math.abs(area - (130 + 2 * mg) * (60 + 2 * mg)) < 60, '나눠도 윗면 넓이 그대로', `${area.toFixed(0)} m²`);
say([...P, ...m.normals, ...m.wallCoords].every(Number.isFinite), '모든 값이 유한');
process.exit(bad ? 1 : 0);
