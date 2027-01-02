#!/usr/bin/env node
/**
 * verify-pontoon.js — 물 위 받침(폰툰)이 통째로 물 위인 건물에만 깔리고, 면이 잘게 나뉘는지, C++(water_pontoon_bake.h, 커밋된 WASM)와 JS 가 같은지. 네트워크 · 브라우저 없음.
 */
const path = require('path'), os = require('os'), fs = require('fs');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pontoon-'));
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs'), out = path.join(dir, 'm.cjs'), B = `${ROOT}/src/utils/buildings`;
fs.writeFileSync(path.join(dir, 'e.ts'), `export { buildWaterPontoonMesh } from '${B}/waterPontoons';\nexport { packPontoonInput, unpackPontoonFloats, buildWaterPontoons } from '${B}/waterPontoonsNative';\nexport { unpackDeckMesh } from '${B}/deckMeshNative';\nexport { packDeckVerts } from '${B}/meshVerts';\nexport { nativeBuildPontoons } from '${ROOT}/modules/native-bake';`);
execFileSync('npx', ['esbuild', path.join(dir, 'e.ts'), '--bundle', '--format=cjs', '--platform=node', `--outfile=${out}`, '--log-level=error', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, '--loader:.cjs=js',
  ...['react-native', 'expo-file-system', 'expo-file-system/legacy', 'expo-modules-core', 'expo-asset', 'expo-constants', 'expo'].map((m) => `--alias:${m}=${stub}`)], { cwd: ROOT, env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
const { buildWaterPontoonMesh, packPontoonInput, unpackPontoonFloats, unpackDeckMesh, packDeckVerts, nativeBuildPontoons } = require(out);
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

// 여러 꼴의 건물 3천 채: 별 모양 · 거의 일직선인 점 · 겹친 점 · 물가 · 공중
let seed = 3;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
function many(n) {
  const o = { cx: [], cz: [], topH: [], botH: [], rad: [], ringStart: [0], ring: [] };
  for (let i = 0; i < n; i++) {
    const cx = (rnd() - 0.3) * 760, cz = (rnd() - 0.5) * 760, k = 3 + Math.floor(rnd() * 14), big = rnd() < 0.1 ? 90 : 18, r = 2 + rnd() * big, turn = rnd() * 6, dir = rnd() < 0.5 ? -1 : 1, star = rnd() < 0.3 ? 0.35 : 0.95;
    for (let j = 0; j < k; j++) { const a = turn + (dir * j * 2 * Math.PI) / k, q = j % 2 ? r * star : r; o.ring.push(cx + Math.cos(a) * q, cz + Math.sin(a) * q * 0.7); if (rnd() < 0.05) o.ring.push(o.ring.at(-2) + 0.1, o.ring.at(-2)); }
    o.cx.push(cx); o.cz.push(cz); o.topH.push(9); o.botH.push(rnd() < 0.05 ? 6 : -4); o.rad.push(rnd() < 0.01 ? NaN : r); o.ringStart.push(o.ring.length / 2);
  }
  return { count: n, ...Object.fromEntries(Object.entries(o).map(([k, v]) => [k, k === 'ringStart' ? Uint32Array.from(v) : Float32Array.from(v)])) };
}
const hi = { size: 300, halfM: 150, data: new Uint8Array(90000).map((_, i) => ((i % 300) + 40 * Math.sin(i / 9000) > 130 ? 200 : 0)) };
(async () => {
  const pick = many(3000);
  for (const [name, mk, dx, dz] of [['넓은 물 지도', mask, 0, 0], ['촘촘한 물 지도까지', { ...mask, waterHi: hi }, 7.5, -12]]) {
    const js = buildWaterPontoonMesh(pick, mk, dx, dz), a = await nativeBuildPontoons(() => packPontoonInput(pick, mk, dx, dz, 1)), fl = a && unpackPontoonFloats(a), q = packDeckVerts(js), c = unpackDeckMesh(await nativeBuildPontoons(() => packPontoonInput(pick, mk, dx, dz)));
    let gap = 0;
    if (fl && fl.vertexCount === js.vertexCount) for (const k of ['positions', 'normals', 'groundPos', 'wallCoords', 'styles']) js[k].forEach((v, i) => { gap = Math.max(gap, Math.abs(v - fl[k][i])); });
    else gap = Infinity;
    say(js.buildingCount > 300 && gap < 1e-4, `${name}: C++ 와 JS 가 같음`, `건물 ${js.buildingCount}채, 정점 ${js.vertexCount}, 가장 큰 차이 ${gap}`);
    say(c && c.vertexCount === q.vertexCount && q.ints.every((v, i) => Math.abs(v - c.ints[i]) <= 1) && c.cells.n === Math.ceil(q.vertexCount / 3000), `${name}: 그리는 정수 정점과 칸`);
  }
  say(unpackDeckMesh(await nativeBuildPontoons(() => packPontoonInput(box(-60, 0, -20, 20), mask, 0, 0))) === null, '물 위 건물이 없으면 null');
  const good = packPontoonInput(pick, mask, 0, 0), ref = Buffer.from(await nativeBuildPontoons(() => good.slice()));
  for (let i = 0; i < 40; i++) {
    const x = good.slice(0, i % 2 ? (i * 7919 * 13) % good.length : good.length);
    if (!(i % 2)) for (let k = 0; k < 8; k++) x[(i * 977 + k * k * 131) % (k < 4 ? 80 : x.length)] ^= 1 << (i + k) % 8;
    await nativeBuildPontoons(() => x);
  }
  say(ref.equals(Buffer.from(await nativeBuildPontoons(() => good.slice()))), '깨진 · 잘린 입력에도 멈추지 않고, 그 뒤 결과가 같음');
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
