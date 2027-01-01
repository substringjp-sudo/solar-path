#!/usr/bin/env node
/**
 * 미리 만든 건물 타일(BLT1) 왕복: 앱의 C++ 건물 빌더 → bakedTileCodec 싸기 → C++ baked_buildings.h 펼치기 → 풀기.
 * 원래 기하와 삼각형까지 같은지, 거리 · 수 한도 · 칸 · 색인이 맞는지, 깨진 타일을 거르는지 봅니다(커밋된 WASM 으로).
 * 사용: node tools/precompute/verify-baked-buildings.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bldt-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs'), U = `${ROOT}/src/utils/buildings`;
fs.writeFileSync(f('e.ts'), `export { buildMergedBuildingGeometryNative } from '${U}/buildingTiles';\nexport * from '${U}/bakedTileCodec';\nexport { assembleBakedBuildings, unpackBakedCells } from '${U}/bakedBuildings';`);
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
const { buildMergedBuildingGeometryNative, encodeBakedTile, bakedTileCenter, assembleBakedBuildings, unpackBakedCells, BAKED_FROM_M } = require(f('m.cjs'));

const Z = 14, X = 13970, Y = 6344;
const SHAPES = [[[0, 0], [20, 0], [20, 14], [0, 14]], [[0, 0], [30, 0], [30, 10], [12, 10], [12, 26], [0, 26]], [[0, 0], [14, 3], [18, 17], [7, 25], [-6, 15]], [[0, 0], [9, 0], [9, 0.15], [9, 8], [0, 8]]];
const TAGS = [{ height: '12' }, { height: '45' }, { height: '90', min_height: '30' }, { height: '9', 'roof:shape': 'gabled' }, { height: '15', 'roof:shape': 'hipped', 'roof:height': '4' }, { height: '8', 'roof:shape': 'skillion' }, { height: '3' }];

/** 타일 안에 90 m 간격으로, 모양 × 태그를 두루 */
function buildings(c, seed) {
  const kx = 111320 * Math.cos((c.lat * Math.PI) / 180), out = [];
  for (let i = 0; i < 20; i++) for (let j = 0; j < 20; j++) {
    const n = i * 20 + j + seed, s = SHAPES[n % SHAPES.length], a = n * 0.7, x0 = (i - 9.5) * 90, z0 = (j - 9.5) * 90;
    out.push({ type: 'way', id: n, tags: { building: 'yes', ...TAGS[(n * 5 + i) % TAGS.length] }, geometry: [...s, s[0]].map(([x, z]) => ({ lat: c.lat - (z0 + x * Math.sin(a) + z * Math.cos(a)) / 111320, lon: c.lon + (x0 + x * Math.cos(a) - z * Math.sin(a)) / kx })) });
  }
  return out;
}

let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
/** 건물(지반 자리)마다 정점 줄 */
const byBuilding = (m) => {
  const o = new Map();
  for (let v = 0; v < m.vertexCount; v++) {
    const k = `${Math.round(m.groundPos[2 * v])},${Math.round(m.groundPos[2 * v + 1])}`;
    if (!o.has(k)) o.set(k, []);
    o.get(k).push([m.positions[3 * v], m.positions[3 * v + 1], m.positions[3 * v + 2], m.wallCoords[4 * v], m.wallCoords[4 * v + 1], m.wallCoords[4 * v + 2], m.wallCoords[4 * v + 3], m.normals[3 * v], m.normals[3 * v + 1], m.normals[3 * v + 2], m.styles[v]]);
  }
  return o;
};
const nearKey = (map, k) => { const [x, z] = k.split(',').map(Number); for (const i of [0, 1, -1]) for (const j of [0, 1, -1]) { const hit = map.get(`${x + i},${z + j}`); if (hit) return hit; } return null; };

(async () => {
  const eye = { lat: bakedTileCenter(Z, X, Y).lat - 0.016, lon: bakedTileCenter(Z, X, Y).lon + 0.004 };   // 남쪽 약 1.8 km
  const raws = [];
  let rawVerts = 0, clipped = 0, verts = 0;
  const want = new Map();
  for (const dx of [0, 1]) {
    const c = bakedTileCenter(Z, X + dx, Y), els = buildings(c, dx * 7);
    const mesh = await buildMergedBuildingGeometryNative(els, c.lat, c.lon, -BAKED_FROM_M);
    if (!mesh) { check(false, 'C++ 건물 빌더'); process.exit(1); }
    const r = encodeBakedTile(Z, X + dx, Y, mesh);
    raws.push(r.raw); rawVerts += r.rawVerts; clipped += r.clipped; verts += mesh.vertexCount;
    // 같은 건물을 보는 자리 기준으로 옮김
    const kx = 111320 * Math.cos((eye.lat * Math.PI) / 180), sx = kx / (111320 * Math.cos((c.lat * Math.PI) / 180)), ox = (c.lon - eye.lon) * kx, oz = -(c.lat - eye.lat) * 111320;
    const m = { ...mesh, positions: mesh.positions.map((v, i) => (i % 3 === 0 ? ox + v * sx : i % 3 === 2 ? oz + v : v)), groundPos: mesh.groundPos.map((v, i) => (i % 2 ? oz + v : ox + v * sx)) };
    for (const [k, v] of byBuilding(m)) want.set(k, v);
  }
  check(clipped === 0 && rawVerts > 0 && rawVerts < verts * 0.6, `싸기: 정점 ${verts} 중 ${rawVerts} 만 정점째(지붕 모양이 있는 건물), 잘린 값 ${clipped}`);

  const all = await assembleBakedBuildings(raws, eye.lat, eye.lon, 6000, 0), p = all?.packed;
  if (!p) { check(false, 'C++ 펼치기'); process.exit(1); }
  const got = byBuilding(unpackBakedCells(p, [...Array(p.cells.n).keys()]));
  let missing = 0, off = 0, worst = 0;
  for (const [k, w] of want) {
    const g = nearKey(got, k), [x, z] = k.split(',').map(Number);
    if (Math.hypot(x, z) < BAKED_FROM_M + 2) continue;
    if (!g) { missing++; continue; }
    if (g.length !== w.length) { off++; continue; }
    for (let i = 0; i < w.length; i++) {
      const d = Math.max(Math.abs(g[i][0] - w[i][0]), Math.abs(g[i][1] - w[i][1]), Math.abs(g[i][2] - w[i][2]));
      worst = Math.max(worst, d);
      const dot = g[i][7] * w[i][7] + g[i][8] * w[i][8] + g[i][9] * w[i][9];
      if (d > 0.03 || Math.abs(g[i][3] - w[i][3]) > 0.3 || Math.abs(g[i][4] - w[i][4]) > 0.07 || g[i][5] !== w[i][5] || g[i][6] !== w[i][6] || dot < 0.97 || Math.abs(g[i][10] - w[i][10]) > 0.06) { off++; break; }
    }
  }
  check(missing === 0 && off === 0 && want.size > 500, `왕복: 건물 ${want.size} 채, 없는 것 ${missing} · 다른 것 ${off}, 자리 차이 최대 ${(worst * 100).toFixed(1)} cm`);
  check(p.cells.start.every((s, i) => s === (i ? p.cells.start[i - 1] + p.cells.count[i - 1] : 0)) && p.cells.start.at(-1) + p.cells.count.at(-1) === p.vertexCount, `칸 ${p.cells.n} 개가 정점을 빈틈없이 나눔`);
  let out = 0;
  const each = unpackBakedCells(p, [...Array(p.cells.n).keys()]);
  for (let c = 0; c < p.cells.n; c++) for (let v = p.cells.start[c]; v < p.cells.start[c] + p.cells.count[c]; v++) {
    const x = each.positions[3 * v], z = each.positions[3 * v + 2], b = p.cells.box.subarray(4 * c, 4 * c + 4);
    if (x < b[0] - 0.05 || z < b[1] - 0.05 || x > b[2] + 0.05 || z > b[3] + 0.05) out++;
  }
  check(out === 0, `칸 범위 밖 정점 ${out}`);
  check(all.pick.count === p.buildingCount && all.pick.ringStart[all.pick.count] * 2 === all.pick.ring.length, `색인 ${all.pick.count} 채`);
  const some = await assembleBakedBuildings(raws, eye.lat, eye.lon, 6000, 200), d = Array.from(all.pick.cx, (x, i) => Math.hypot(x, all.pick.cz[i])).sort((a, b) => a - b);
  check(some.packed.buildingCount >= 200 && some.packed.buildingCount <= 202 && Math.abs(some.endM - d[199]) < 0.1, `가까운 200 채만: ${some.packed.buildingCount} 채, 끝 ${some.endM.toFixed(0)} m`);
  check((await assembleBakedBuildings([raws[0].slice(0, -4)], eye.lat, eye.lon, 6000, 0)) === null && (await assembleBakedBuildings([new Uint8Array(40)], eye.lat, eye.lon, 6000, 0)) === null, '잘린 타일 · 모르는 타일은 거름');
  const every3 = await buildMergedBuildingGeometryNative(buildings(bakedTileCenter(Z, X, Y), 0), bakedTileCenter(Z, X, Y).lat, bakedTileCenter(Z, X, Y).lon, -BAKED_FROM_M);
  const flag = encodeBakedTile(Z, X, Y, every3, Array.from({ length: every3.pick.count }, (_, i) => i % 3 === 0)).raw, plain = encodeBakedTile(Z, X, Y, every3).raw;
  const count = async (raw, fineM, pick) => (await assembleBakedBuildings([raw], eye.lat, eye.lon, 6000, 0, fineM ? { reachM: fineM, pick } : null));
  const [full, noFine, wide, part] = [await count(plain, 0), await count(flag, 0), await count(flag, 6000), await count(flag, 1600)];
  const lost = full.pick.count - wide.pick.count, beyond = (r) => Array.from(r.pick.cx, (x, i) => Math.hypot(x, r.pick.cz[i])).filter((v) => v > 1600).length;
  check(noFine.pick.count === full.pick.count && lost > full.pick.count * 0.25 && beyond(part) === beyond(full) && part.pick.count < full.pick.count && part.pick.count > wide.pick.count, `가려진 건물: 정밀 건물이 없으면 ${noFine.pick.count} 채 그대로, 끝까지 있으면 ${lost} 채 뺌, 1.6 km 까지면 그 밖 ${beyond(part)} 채는 그대로`);
  // 정밀 건물이 끝나는 거리 안팎: 거리로 자르지 않고, 놓인 정밀 건물과 겹치는 것만 빠짐
  const far = (r, i) => Math.hypot(r.pick.cx[i], r.pick.cz[i]), at = (r) => new Set(Array.from(r.pick.cx, (x, i) => `${x.toFixed(1)},${r.pick.cz[i].toFixed(1)}`));
  const reach = 1900, kept = at(wide), marked = Array.from(full.pick.cx, (_, i) => i).filter((i) => !kept.has(`${full.pick.cx[i].toFixed(1)},${full.pick.cz[i].toFixed(1)}`) && Math.abs(far(full, i) - reach) < 250);
  const placed = marked.filter((_, i) => i % 2 === 0), ring = placed.flatMap((i) => [...full.pick.ring.subarray(2 * full.pick.ringStart[i], 2 * full.pick.ringStart[i + 1])].map((v) => v + 1.5));
  const start = [0]; for (const i of placed) start.push(start.at(-1) + full.pick.ringStart[i + 1] - full.pick.ringStart[i]);
  const pick = { count: placed.length, cx: Float32Array.from(placed, (i) => full.pick.cx[i] + 1.5), cz: Float32Array.from(placed, (i) => full.pick.cz[i] + 1.5), rad: Float32Array.from(placed, (i) => full.pick.rad[i]), ringStart: Uint32Array.from(start), ring: Float32Array.from(ring) };
  const edge = at(await count(flag, reach, pick)), key = (i) => `${full.pick.cx[i].toFixed(1)},${full.pick.cz[i].toFixed(1)}`;
  const both = placed.filter((i) => edge.has(key(i))).length, gap = marked.filter((i) => !placed.includes(i) && !edge.has(key(i))).length;
  check(placed.length > 10 && both === 0 && gap === 0, `정밀 건물 경계 ± 250 m: 정밀 건물과 함께 놓인 것 ${both} / ${placed.length}, 둘 다 빠진 것 ${gap} / ${marked.length - placed.length}`);
  const none = await assembleBakedBuildings([encodeBakedTile(Z, X, Y, null).raw], eye.lat, eye.lon, 6000, 0);
  check(none && none.packed === null, '빈 타일 = 건물 없음');
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
