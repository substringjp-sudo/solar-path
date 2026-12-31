#!/usr/bin/env node
/**
 * 가까운 벽 다듬기와 건물 겹 나누기(buildingLayers.ts):
 *   ① C++(near_walls_bake.h, 커밋된 WASM) ↔ JS(refineNearWalls)가 바이트까지 같은지
 *   ② 가까운 칸만 다듬고 나머지를 그대로 그린 것이 메시 전체를 다듬은 것과 같은 삼각형인지
 *   ③ 별도 스레드가 늦거나 실패하거나 도중에 건물 · 눈 자리가 바뀌어도 끝 그림이 맞는지
 * 사용: node tools/precompute/verify-near-walls.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nwall-')), f = (n) => path.join(dir, n), U = `${ROOT}/src/utils`;
fs.writeFileSync(f('e.ts'), `export * from '${U}/buildings/nearWalls';\nexport { buildMergedBuildingGeometry } from '${U}/buildings/buildingTiles';\nexport { buildingCells, cellKeyOf, splitCells } from '${U}/terrain/viewCells';\nexport { createBuildingLayers } from '${ROOT}/src/engine/scene/buildingLayers';\nexport { initNativeBakeWasm } from '${ROOT}/modules/native-bake/wasm/wasmAdapter';\nexport * as THREE from 'three';`);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs');
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', ...['expo', 'react-native', 'expo-modules-core'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
let code = fs.readFileSync(f('m.cjs'), 'utf8');
/** off = 핵 없음, fail = C++ 실패, gate = 결과를 붙잡아 둠 */
const T = (globalThis.__T = { js: 0, off: false, fail: false, gate: null });
const patch = (re, to) => { if (!re.test(code)) throw new Error(`묶음에서 찾지 못함: ${re}`); code = code.replace(re, to); };
patch(/function refineJs\([^)]*\) \{/, (m) => `${m}__T.js++;`);
patch(/function nativeCanRefineNearWalls\(\) \{/, (m) => `${m}if (__T.off) return false;`);
patch(/function nativeRefineNearWalls\(pack\) \{/, () => `function nativeRefineNearWalls(pack) { const r = nativeRefine0(pack); return r && (async () => { if (__T.gate) await __T.gate; const v = await r; return __T.fail ? null : v; })(); }\nfunction nativeRefine0(pack) {`);
fs.writeFileSync(f('m.cjs'), code);
const M = require(f('m.cjs')), { THREE } = M;

let seed = 5;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const LAT = 37.5665, LON = 126.978, mLat = 1 / 111320, mLon = mLat / Math.cos(LAT * Math.PI / 180);
function city(n, reachM) {
  const els = Array.from({ length: n }, () => {
    const d = 5 + reachM * Math.sqrt(rnd()), a = rnd() * 6.283, x = Math.sin(a) * d, y = Math.cos(a) * d, rot = rnd() * 3, w = 4 + rnd() * 50, l = 4 + rnd() * 90;
    const pts = rnd() < 0.4 ? [[-w, -l], [w, -l], [w, 0], [0, 0], [0, l], [-w, l]] : [[-w, -l], [w, -l], [w, l], [-w, l]];
    return { key: M.cellKeyOf(x, -y), tags: { height: String((3 + rnd() * rnd() * 240).toFixed(1)), building: ['yes', 'office', 'retail', 'warehouse'][(rnd() * 4) | 0] }, geometry: pts.map(([p, q]) => ({ lat: LAT + (y + (p * Math.sin(rot) + q * Math.cos(rot)) / 2) * mLat, lon: LON + (x + (p * Math.cos(rot) - q * Math.sin(rot)) / 2) * mLon })) };
  });
  els.sort((a, b) => a.key - b.key);   // 앱처럼 칸 순서로
  return M.buildMergedBuildingGeometry(els, LAT, LON, reachM + 200);
}
const KEYS = ['positions', 'normals', 'groundPos', 'wallCoords', 'styles', 'start'];
const same = (a, b) => a.vertexCount === b.vertexCount && KEYS.every((k) => Buffer.compare(Buffer.from(a[k].buffer, a[k].byteOffset, a[k].byteLength), Buffer.from(b[k].buffer, b[k].byteOffset, b[k].byteLength)) === 0);
const partOf = (m, e, s) => { const c = M.buildingCells(m), { near } = M.splitCells(c, e, s, M.REFINE_RADIUS_M + 45); return M.joinWalls(near.map((i) => ({ from: m, start: c.start[i], count: c.count[i] }))); };
let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };

/** 삼각형마다 정점 값 전부를 한 줄로 → 정렬해 비교(순서는 상관없음) */
const NAMES = [['position', 3], ['normal', 3], ['aGroundPos', 2], ['aWallCoord', 4], ['aStyle', 1]];
const tris = (list) => list.flatMap(({ get, start, count }) => Array.from({ length: count / 3 }, (_, t) => { let s = ''; for (let v = start + t * 3; v < start + t * 3 + 3; v++) for (const [n, k] of NAMES) { const a = get(n); for (let j = 0; j < k; j++) s += `${a[v * k + j]},`; } return s; })).sort();
const ofMesh = (m) => tris([{ get: (n) => ({ position: m.positions, normal: m.normals, aGroundPos: m.groundPos, aWallCoord: m.wallCoords, aStyle: m.styles })[n], start: 0, count: m.vertexCount }]);
const eqList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

(async () => {
  await M.initNativeBakeWasm();
  const small = city(500, 1500), big = city(9000, 4000), noStyle = { ...small, styles: undefined };
  const odd = { ...small, positions: small.positions.slice(), normals: small.normals.slice(), wallCoords: small.wallCoords.slice() };
  for (let i = 0; i < odd.vertexCount; i += 97) { odd.positions[i * 3] += rnd() * 3; odd.normals[i * 3] += rnd() * 0.01; odd.wallCoords[i * 4] = -1; }   // 네모가 아닌 벽
  for (const [name, m, e, s] of [['작은 도시', small, 0, 0], ['옮겨 간 눈', small, 312.7, -221.3], ['모양 없음', noStyle, 40, 12], ['어긋난 벽', odd, -60, 80], ['큰 도시', big, 0, 0]]) for (const nd of [true, false]) {
    const part = partOf(m, e, s);
    T.js = 0; const t0 = Date.now(), c = await M.refineWalls(part, e, s, nd), t1 = Date.now(), byCpp = T.js === 0;
    T.off = true; const j = M.refineWalls(part, e, s, nd), t2 = Date.now(); T.off = false;
    check(byCpp && !(j instanceof Promise) && same(c, j), `${name}${nd ? '' : '(정밀 끔)'}: C++ = JS, 정점 ${part.src.vertexCount} → ${c.vertexCount}, C++ ${t1 - t0} ms · JS ${t2 - t1} ms`);
  }
  T.fail = true; T.js = 0;
  { const p = partOf(small, 0, 0), r = await M.refineWalls(p, 0, 0, true); T.fail = false; check(T.js === 1 && same(r, await M.refineWalls(p, 0, 0, true)), 'C++ 가 실패하면 JS 로, 결과 같음'); }

  // ② ③ — 실제 겹(three 메시)에서 그리는 구간을 모두 모음(카메라를 똑바로 아래로 = 사방이 다 보임)
  const rig = () => {
    const parents = [0, 1].map(() => new THREE.Mesh(new THREE.BufferGeometry(), new THREE.ShaderMaterial())), eye = new THREE.Vector2();
    let swaps = 0; const L = M.createBuildingLayers(parents, new Float32Array(192), eye, () => { swaps++; });
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 10); cam.up.set(0, 0, -1); cam.lookAt(0, -1, 0); cam.updateMatrixWorld();
    const drawn = () => {
      const list = [];
      for (const o of [parents[0], ...parents[0].children]) {
        if (o !== parents[0] && !o.visible) continue;
        const g = o.geometry, arr = [];
        o.onBeforeRender(null, null, cam, g);
        if (g.drawRange.count) arr.push(g.drawRange.start, g.drawRange.count);
        const multi = { multiDrawArraysWEBGL: (_m, st, i0, ct, j0, n) => { for (let i = 0; i < n; i++) arr.push(st[i0 + i], ct[j0 + i]); } };
        o.onAfterRender({ getContext: () => ({ drawArrays: (_m, a, b) => arr.push(a, b), getExtension: () => multi }) }, null, cam, g);
        for (let i = 0; i < arr.length; i += 2) list.push({ get: (n) => g.getAttribute(n).array, start: arr[i], count: arr[i + 1] });
      }
      return tris(list);
    };
    return { L, eye, drawn, swaps: () => swaps };
  };
  const whole = (m, e, s) => ofMesh(M.refineNearWalls(m, { eyeEastM: e, eyeSouthM: s, nearDetail: true }));
  const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
  const other = city(400, 1200);
  {
    const r = rig(); r.L.setBuildings(small); await settle();
    check(eqList(r.drawn(), whole(small, 0, 0)) && r.swaps() === 1, '나눠 그린 삼각형 = 전체를 다듬은 것');
    r.eye.set(30, 0); r.L.moveEye(); await settle(); check(r.swaps() === 1, '45 m 안의 움직임은 다시 다듬지 않음');
    r.eye.set(400, 210); r.L.moveEye(); await settle(); check(eqList(r.drawn(), whole(small, 400, 210)), '눈이 옮겨 가면 그 자리로 다시 다듬음');
    let open; T.gate = new Promise((g) => { open = g; });
    r.L.setBuildings(other); await settle(); check(eqList(r.drawn(), whole(small, 400, 210)), '같은 자리의 새 건물: 다 될 때까지 앞 그림을 둠');
    r.eye.set(0, 0); r.L.moveEye(); await settle(); check(eqList(r.drawn(), ofMesh(other)), '도중에 멀리 옮겨 가면 받은 그대로 먼저 보임');
    T.gate = null; open(); await settle(); check(eqList(r.drawn(), whole(other, 0, 0)), '늦은 결과 뒤에도 마지막 자리로 끝남');
    T.gate = new Promise((g) => { open = g; }); r.eye.set(200, 0); r.L.moveEye(); await settle(); r.L.setBuildings(null); T.gate = null; open(); await settle();
    check(r.drawn().length === 0, '비운 뒤 늦게 온 결과는 버림');
    r.L.setBuildings(small); await settle(); check(eqList(r.drawn(), whole(small, 200, 0)), '비운 뒤 다시 채움'); r.L.dispose();
  }
  T.off = true;
  { const r = rig(); r.L.setBuildings(small); check(eqList(r.drawn(), whole(small, 0, 0)), '핵이 없으면 그 자리에서'); r.L.dispose(); }
  console.log(bad ? `실패 ${bad}` : '모두 통과'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
