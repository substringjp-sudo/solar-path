#!/usr/bin/env node
/**
 * 도로: C++ road_mesh_bake.h ↔ JS(roadSurfaceMesh · farRoads · roadMask) 가 같은 메시 · 지도를 내는지, 다시 싼 타일(RDC1)이 원본 내용을 지키는지(커밋된 WASM 으로).
 * 입력: 갈림목 · 일방통행 쌍 · 램프 · 철도 · 굽은 길 · 옆길 · 상판 · 터널을 섞은 합성 도로.
 * 사용: node tools/precompute/verify-road-mesh.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'road-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs'), B = `${ROOT}/src/utils/buildings`;
fs.writeFileSync(f('e.ts'), `export { buildRoadMesh, buildRoadMeshAsync } from '${B}/roadMesh';\nexport { packRoadVerts, unpackRoadVerts, packGridVerts } from '${B}/meshVerts';\nexport { rasterRoadMask } from '${B}/roadMask';\nexport { rasterRoadMasksNative, buildRoadMeshNative } from '${B}/roadMeshNative';\nexport { decodeRoadTile, encodeRoadPack } from '${ROOT}/src/utils/terrain/roadTilePack';\nexport { nativeBuildRoads } from '${ROOT}/modules/native-bake';\nexport { localRoadTileJs, unpackLocalTile, packRoadTileInput } from '${B}/roadTileLocal';`);
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
const { packRoadVerts, unpackRoadVerts, packGridVerts, buildRoadMesh, buildRoadMeshAsync, rasterRoadMask, rasterRoadMasksNative, decodeRoadTile, encodeRoadPack, nativeBuildRoads, buildRoadMeshNative, localRoadTileJs, unpackLocalTile, packRoadTileInput } = require(f('m.cjs'));

const LAT = 37.5665, LON = 126.978, KX = 111320 * Math.cos((LAT * Math.PI) / 180);
const CLASSES = ['minor', 'tertiary', 'service', 'secondary', 'minor', 'primary', 'trunk'], WIDTH = { minor: 6, service: 4, tertiary: 9, secondary: 14, primary: 22, trunk: 18, motorway: 20, rail: 5 };
/** 굽은 격자 도로: 갈림목마다 나뉜 엣지 */
function streets() {
  const at = (i, j) => ({ x: (i - 14) * 105 + 14 * Math.sin(j * 1.3), z: (j - 14) * 118 + 17 * Math.sin(i * 0.9) }), out = [];
  const edge = (a, b, cls, o = {}) => {
    const m = { x: (a.x + b.x) / 2 + 9 * Math.sin(a.z), z: (a.z + b.z) / 2 + 9 * Math.cos(a.x) };
    const e = { pts: o.straight ? [a, b] : [a, m, b], widthM: WIDTH[cls], lanes: Math.round(WIDTH[cls] / 3.4), oneway: false, cls, ramp: false, noSidewalk: false, bridge: false, snapM: 0.6, ...o };
    delete e.straight; out.push(e);
  };
  for (let i = 0; i < 28; i++) for (let j = 0; j < 28; j++) {
    if ((i * 7 + j * 3) % 11) edge(at(i, j), at(i + 1, j), CLASSES[j % 7], { oneway: j % 5 === 0 });
    if ((i * 5 + j) % 9) edge(at(i, j), at(i, j + 1), CLASSES[i % 7], { noSidewalk: i % 6 === 0 });
  }
  const line = (z, bend) => Array.from({ length: 40 }, (_, k) => ({ x: (k - 20) * 40, z: z + bend * Math.sin(k / 4) }));
  const push = (pts, cls, o) => out.push({ pts, widthM: WIDTH[cls], lanes: 4, oneway: false, cls, ramp: false, noSidewalk: true, bridge: false, snapM: 0.6, ...o });
  push(line(31, 6), 'motorway', { oneway: true }); push(line(46, 6).reverse(), 'motorway', { oneway: true });   // 마주 겹치는 두 차도
  push(line(-200, 30), 'rail', { lanes: 0 }); push(line(77, 3).slice(3, 12), 'primary', { ramp: true, oneway: true, widthM: 7 });
  push([{ x: 5, z: 5 }, { x: 6, z: 5 }], 'minor', { widthM: 5 });
  out.push({ ...out[3] });   // 겹쳐 실린 같은 마디
  return out;
}
/** 도로 → RDN1 타일 자료 */
function tileOf(edges, zoom, spread) {
  const deckAt = (i) => i % 6 === 0;
  return {
    version: 3, zoom, hasZ: true, globalBaked: true, roadZ: true, tileLat: LAT - 0.01, tileLon: LON + 0.01, junctions: [],
    edges: edges.map((e, i) => ({
      uNode: 0xffff, vNode: 0xffff, widthM: e.widthM, cls: e.cls, bridgeStruct: i % 8 === 0 ? 'arch' : 'beam', plainEnds: undefined, bridge: i % 8 === 0, tunnel: false, ramp: e.ramp, noSidewalk: e.noSidewalk, bakedDeck: deckAt(i),
      oneway: e.oneway ? (i % 2 ? 1 : -1) : 0, lanes: e.lanes, layer: deckAt(i) ? (i % 4 === 0 ? 1 : -1) : 0,
      pts: e.pts.map((p, k) => [LAT - (p.z * spread) / 111320, LON + (p.x * spread) / KX, i % 13 === 0 && k === 1 ? null : 21.4 + (k % 7)]),
      ...(deckAt(i) ? { lifts: e.pts.map((_, k) => (k % 5) * 1.5), banksDeg: e.pts.map((_, k) => (k % 3) * 0.5 - 0.5) } : {}),
      ...(i % 17 === 1 ? { tunnel: true, bridgeStruct: 'beam', plainEnds: [true, false] } : {}),
    })),
    propLines: [{ kind: 'noise_barrier', heightM: 3.5, onDeck: true, pts: [[LAT, LON, 20.1], [LAT + 0.001, LON, null]] }],
    propPoints: [{ lat: LAT, lon: LON, zM: 3.2, kind: 'gantry', heightM: 6, widthM: 14.2, yawDeg: 123.45, onDeck: false }],
  };
}
let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
const close = (a, b, tol) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= tol);
/** 두 메시의 가장 큰 차이(개수나 색인 · 칸이 다르면 Infinity) */
function gap(a, b) {
  if (!a || !b || a.vertices.length !== b.vertices.length || a.indices.length !== b.indices.length || a.cells.n !== b.cells.n) return Infinity;
  for (let i = 0; i < a.indices.length; i++) if (a.indices[i] !== b.indices[i]) return Infinity;
  if (!close([...a.cells.start], b.cells.start, 0) || !close([...a.cells.count], b.cells.count, 0) || !close([...a.cells.box], b.cells.box, 1e-3)) return Infinity;
  let m = 0;
  const p = unpackRoadVerts(a.vertices), q = unpackRoadVerts(b.vertices);   // 반올림 자리가 갈린 한 칸까지는 같은 것으로 봄
  for (let i = 0; i < p.length; i++) m = Math.max(m, Math.abs(p[i] - q[i]) / (i % 8 < 2 ? Math.max(1, Math.abs(p[i]) / 500) : 1));
  return m;
}

(async () => {
  const ground = streets();
  // 다시 싸기 왕복
  const t13 = tileOf(ground, 13, 1), back = decodeRoadTile(encodeRoadPack(t13));
  const plain = (t) => JSON.stringify(t.edges.map((e) => [e.widthM, e.cls, e.bridgeStruct, e.plainEnds, e.bridge, e.tunnel, e.ramp, e.noSidewalk, e.bakedDeck, e.oneway, e.lanes, e.layer, e.lifts, e.banksDeg].map((v) => (typeof v === 'number' ? +v.toFixed(3) : v))));
  check(plain(back) === plain(t13), `다시 싼 타일: 엣지 ${back.edges.length} 개의 등급 · 폭 · 차로 · 상판 · 터널 표시가 그대로`);
  const off = Math.max(...t13.edges.flatMap((e, i) => e.pts.map((p, k) => { const q = back.edges[i].pts[k]; return (p[2] === null) !== (q[2] === null) || (p[2] !== null && Math.abs(p[2] - q[2]) > 0.051) ? Infinity : Math.hypot((p[1] - q[1]) * KX, (p[0] - q[0]) * 111320); })));
  check(off < 0.015, `자리 차이 최대 ${(off * 100).toFixed(1)} cm`);
  check(back.propLines[0].kind === 'noise_barrier' && back.propLines[0].pts[1][2] === null && back.propPoints[0].kind === 'gantry' && Math.abs(back.propPoints[0].yawDeg - 123.45) < 1e-6 && Math.abs(back.propPoints[0].widthM - 14.2) < 1e-6, '방음벽 · 갠트리도 그대로');

  // 먼 도로는 타일 그대로(C++ 가 풂) ↔ JS 로 푼 줄
  const far = { z11: [{ pts: [{ x: 2500, z: 0 }, { x: 5000, z: 300 }, { x: 9000, z: -200 }], widthM: 14, cls: 'secondary' }, { pts: [{ x: 0, z: 2600 }, { x: 700, z: 6100 }, { x: 900, z: 11000 }], widthM: 12, cls: 'motorway', lifts: [7, 7, 7], elevM: [-9993, -9993, -9993] }], z9: [], tiles: [{ z: 11, bytes: encodeRoadPack(tileOf(ground, 11, 5)) }, { z: 9, bytes: encodeRoadPack(tileOf(ground, 9, 14)) }] };
  const decks = [{ pts: ground[5].pts.map((p) => ({ x: p.x + 9, z: p.z })), widthM: 9, lifts: [0.2, 1, 3] }];
  const rows = ground.flatMap((e) => e.pts.map((p, k) => [p.x, p.z, 20 + 4 * Math.sin(p.x / 90) + 3 * Math.cos(p.z / 70), ((k === e.pts.length - 1 ? -1 : 1) * e.widthM) / 2]));
  const footprints = Array.from({ length: 300 }, (_, i) => { const a = i * 2.4, r = 30 + i * 3, x = Math.cos(a) * r, z = Math.sin(a) * r; return Float32Array.from([x, z, x + 14 + (i % 9), z + 2, x + 12, z + 11 + (i % 5), x - 2, z + 9]); });
  // 물 지도(넓은 것 + 촘촘한 것), 뾰족 · 겹친 점 · 거의 일직선 · 시계 방향 · 아주 작은 발자국
  const sea = new Uint8Array(512 * 512).map((_, i) => (i % 512 > 300 ? 255 : 0)), river = new Uint8Array(400 * 400).map((_, i) => (Math.abs((i % 400) - 200 - 30 * Math.sin(i / 8000)) < 25 ? 255 : 0));
  const odd = Array.from({ length: 900 }, (_, i) => { const k = 3 + (i % 21), a0 = i * 0.7, r = 1 + (i % 37), d = 1150 * Math.sqrt((i * 0.61803) % 1), x = Math.cos(i * 2.4) * d, z = Math.sin(i * 2.4) * d, dir = i % 2 ? 1 : -1; return Float32Array.from(Array.from({ length: k }, (_, j) => { const a = a0 + (dir * j * 6.28318) / k, q = r * (i % 3 && j % 2 ? 0.4 : 1); return [x + Math.cos(a) * q, z + Math.sin(a) * q, ...(j % 5 === 4 ? [x + Math.cos(a) * q + 0.1, z + Math.sin(a) * q] : [])]; }).flat()); });
  const yards = { footprints: [...odd, ...footprints], water: sea, waterSize: 512, waterHalfM: 4000, waterHi: { data: river, size: 400, halfM: 500 } };
  const scene = (lat, lon) => ({ lat, lon, ground, decks, far, complete: true });
  for (const [name, s, h, ap] of [
    ['서울, 땅에 붙임', scene(LAT, LON), null, null], ['서울, 노면 높이 + 건물 마당', scene(LAT, LON), Float32Array.from(rows.flat()), { footprints }],
    ['좌측통행(도쿄), 먼 도로 없이', { ...scene(35.66, 139.7), far: null }, null, null], ['물가 마당', scene(LAT, LON), Float32Array.from(rows.flat()), yards], ['넓은 물 지도만', { ...scene(LAT, LON), ground: [], decks: [], far: null }, null, { ...yards, waterHi: undefined }], ['빈 도로 + 마당만', { ...scene(LAT, LON), ground: [], decks: [], far: null }, null, { footprints }],
  ]) {
    const js = buildRoadMesh(s, h, ap), t = Date.now(), c = await buildRoadMeshAsync(s, h, ap, () => false), g = gap(js, c);
    const own = await buildRoadMeshNative({ lat: s.lat, lon: s.lon, yellow: true, leftDrive: false, edges: s.ground, decks: [], far: s.far, heights: h, aprons: ap });
    if (own === undefined) check(false, `${name}: C++ 가 못 만들어 JS 로 넘어감`);
    check(g < 0.063, `${name} — 정점 ${js?.vertices.length / 8}, 삼각형 ${js?.indices.length / 3}: 가장 큰 차이 ${g}, C++ ${Date.now() - t} ms`);
  }
  check((await buildRoadMeshAsync({ ...scene(LAT, LON), ground: [], decks: [], far: null }, null, null, () => false)) === null, '그릴 것이 없으면 null');

  const specs = [{ size: 512, halfM: 4000, sdfHalfPx: 2.75 }, { size: 256, halfM: 3200, sdfHalfPx: 1 }], masks = await rasterRoadMasksNative(ground, specs);
  check(specs.every((m, i) => Buffer.from(rasterRoadMask(ground, m.size, m.halfM, m.sdfHalfPx).data).equals(Buffer.from(masks[i]))), '도로 지도 두 장이 바이트까지 같음');

  // 정수로 줄인 차이: 가까운 도로 · 산 위 · 긴 도로 · 먼 리본 · 땅 격자
  const v = [], at = (i, a, b) => a + (b - a) * ((i * 0.61803) % 1);
  for (let i = 0; i < 20000; i++) {
    const far = i % 3 === 0, R = far ? 29000 : 1100;
    v.push(at(i, -R, R), at(i * 7, -R, R), i % 4 ? at(i * 3, -100, 3899.37) : -9999.96, at(i, 6, far ? 500 : 60) + 1024 * (i % 8), at(i * 5, -60, 60), far ? at(i, -3.1415, 3.1415) : at(i, 0, 6000), at(i * 11, 0, 60), far ? 16385 + 64 * (i % 64) + (i % 2) * 32768 : i % 16384);
  }
  const src = Float32Array.from(v), dst = unpackRoadVerts(packRoadVerts(src)), worst = [0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < src.length; i++) { const c = i % 8, r = Math.max(Math.abs(src[i - c]), Math.abs(src[i - c + 1])); worst[c] = Math.max(worst[c], Math.abs(src[i] - dst[i]) / (c < 2 ? Math.max(1, r / 256) : 1)); }
  check(worst[0] < 0.0157 && worst[1] < 0.0157 && worst[2] < 0.0053 && worst[3] < 0.126 && worst[4] < 0.002 && worst[5] < 0.0315 && worst[6] < 0.0079 && worst[7] === 0, `도로 정점 16 B: 자리 ${(worst[0] * 100).toFixed(1)} cm(256 m 안) · 높이 ${(worst[2] * 100).toFixed(1)} cm · 가로 ${(worst[4] * 100).toFixed(1)} cm · 거리 ${(worst[5] * 100).toFixed(1)} cm`);
  const grid = Float32Array.from({ length: 3000 }, (_, i) => (i % 3 === 1 ? at(i, 1, 480) : at(i, -55000, 55000))), gq = new Int16Array(8000);
  packGridVerts(grid, gq);
  let gw = 0;
  for (let i = 0; i < 1000; i++) for (const [c, lo, hi, k] of [[0, 0, 4, 256], [1, 1, 6, 16384], [2, 2, 5, 256]]) gw = Math.max(gw, Math.abs((gq[i * 8 + hi] * 65536 + gq[i * 8 + lo] + 32768) / k - grid[i * 3 + c]) * k);
  check(gw <= 0.51, `땅 격자: 가장 큰 차이 ${gw.toFixed(2)} 칸(자리 1/256 m, 반경 1/16384)`);

  // 타일을 관측점 기준 m 로 풀기(승강장 같은 선 · 점 구조물까지)
  const rough = tileOf(ground, 13, 1);
  rough.propLines = Array.from({ length: 50 }, (_, i) => ({ kind: i % 2 ? 'platform' : 'guard_rail', heightM: 1 + i / 10, onDeck: i % 3 === 0, pts: Array.from({ length: 2 + (i % 9) }, (_, k) => [LAT + i * 1e-4, LON - k * 2e-4, k % 4 ? 12.3 + k : null]) }));
  rough.propPoints = Array.from({ length: 30 }, (_, i) => ({ lat: LAT - i * 1e-4, lon: LON + i * 1e-4, zM: i % 5 ? i * 0.7 : null, kind: i % 2 ? 'gantry' : 'toll_booth', heightM: 5.5, widthM: 12.4, yawDeg: i * 11.11, onDeck: i % 2 === 0 }));
  const flat = (v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 + 0 : Array.isArray(v) ? v.map(flat) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, flat(v[k])])) : v);
  const rdc = encodeRoadPack(rough);
  for (const [how, raw] of [['', rdc], [' (gzip)', new Uint8Array(require('zlib').gzipSync(rdc))]]) for (const only of [0, 1, 2]) {
    const js = localRoadTileJs(raw, LAT + 0.02, LON - 0.01, only), got = await nativeBuildRoads(() => packRoadTileInput(raw, LAT + 0.02, LON - 0.01, only)), c = got && unpackLocalTile(got);
    check(c && (only === 2 ? js.edges.length === 0 && js.propLines.length === 50 : js.edges.length > (only ? 20 : 1000)) && JSON.stringify(flat(js)) === JSON.stringify(flat(c)), `타일 풀기${how}${['', ', 지하차도만', ', 시설물 선만'][only]}: 엣지 ${js.edges.length} · 선 ${js.propLines.length} · 점 ${js.propPoints.length} 이 같음`);
  }
  let wild = 0;
  for (let i = 0; i < 60; i++) {
    const x = rdc.slice(0, i % 3 ? rdc.length : (i * 7919) % rdc.length);
    if (i % 3) for (let k = 0; k < 5; k++) x[(i * 977 + k * k * 131) % (k < 2 ? 56 : x.length)] ^= 1 << (i + k) % 8;
    const got = await nativeBuildRoads(() => packRoadTileInput(x, LAT, LON, 0));
    if (got && !unpackLocalTile(got)) wild++;
  }
  check(wild === 0, '깨진 타일은 비거나 모양이 맞는 결과만');

  const junk = new Uint8Array(24 + 72);
  new Uint32Array(junk.buffer, 0, 6).set([9, 0, 0, 0, 0, 0]);
  junk.set(new Uint8Array(Float64Array.from([3, LAT, LON, 1, 0, 1e9, 0, 0, 0]).buffer), 24);
  const cut = encodeRoadPack(t13).slice(0, 4000);
  check((await nativeBuildRoads(() => junk)) === null && (await nativeBuildRoads(() => new Uint8Array(7))) === null && decodeRoadTile(cut) === null, '깨진 입력 · 잘린 타일은 빈 결과');
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
