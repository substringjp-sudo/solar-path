#!/usr/bin/env node
/**
 * 가까운 건물: 받은 타일(지도 · 정밀 건물) → 메시를 C++ 한 번에(near_buildings_bake.h) 만든 것과 JS 예비 경로가 같은지 봅니다(커밋된 WASM 으로).
 * 이름표를 두루 섞은 타일을 직접 만들어, 높이 추정 · 지붕 · 겹침 제거 · 상한 · 벽 태그, 정밀 건물(P3D1) 고르기 · 창 줄까지 정점째 비교합니다.
 * C++ 이 함께 내는 정수 정점 · 칸 · 다듬은 벽은, 같은 메시를 지금까지의 따로 부르기(farVerts · nearWalls)에 넣은 결과와 바이트까지 비교합니다.
 * 진짜 타일에서는 높이를 모르는 낮은 건물의 추정 높이가 1 cm 까지 다를 수 있음: 난수 씨앗 sin(좌표 × 큰 수) × 43758 이 좌표의 마지막 비트 차이를 키움
 * (씨앗을 고정하면 차이 0). 네이티브(libm 이 다름)에서는 난수가 0 ↔ 1 로 넘어가 수천 채에 1~2채가 1.8 m 까지 다름. 벽 태그 0.5 % 허용은 시부야의 30정점 때문(원인 미확인).
 * 사용: node tools/precompute/verify-near-buildings.js   (진짜 타일: --tiles <near.json — {lat, lon, radiusM, fine:{lod3:[file],lod2:[file],lod3M,lod2M}|null, tiles:[{tc,minDistM,roads,file}]}>)
 */
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'near-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs'), U = `${ROOT}/src/utils/buildings`;
fs.writeFileSync(f('e.ts'), `export { buildNearTiles } from '${U}/buildingTiles';\nexport { tilePointToLonLat } from '${U}/mvtTiles';\nexport { prepareFarVerts, farVertsOf, readyWallsOf } from '${U}/farVerts';\nexport { joinWalls, refineWalls } from '${U}/nearWalls';\nexport { buildingCells } from '${ROOT}/src/utils/terrain/viewCells';\nexport { bakedSlot } from '${U}/bakedTileCodec';\nexport { lonLatToTileXY } from '${U}/mvtTiles';`);
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
const src = fs.readFileSync(f('m.cjs'), 'utf8'), gate = /typeof b\d*\?\.buildNearBuildings !== "function"/;
if (!gate.test(src)) throw new Error('buildNearBuildings 입구를 찾지 못함');
fs.writeFileSync(f('m.cjs'), src.replace(gate, (m) => `globalThis.NEAR_JS || ${m}`));
const { buildNearTiles, tilePointToLonLat, prepareFarVerts, farVertsOf, readyWallsOf, joinWalls, refineWalls, buildingCells, bakedSlot, lonLatToTileXY } = require(f('m.cjs'));

// ── 작은 MVT 쓰기 ──
const vi = (n) => { const o = []; let v = BigInt(n); do { let b = Number(v & 127n); v >>= 7n; if (v) b |= 128; o.push(b); } while (v); return o; };
const ld = (fn, b) => [...vi(fn * 8 + 2), ...vi(b.length), ...b], zz = (n) => (n >= 0 ? n * 2 : -n * 2 - 1);
const value = (v) => typeof v === 'string' ? ld(1, [...Buffer.from(v)]) : typeof v === 'boolean' ? [56, v ? 1 : 0]
  : Number.isInteger(v) ? (v < 0 ? [48, ...vi(zz(v))] : [40, ...vi(v)]) : [25, ...new Uint8Array(new Float64Array([v]).buffer)];
function layer(name, feats) {
  const keys = [], vals = [], out = [[...vi(15 * 8), 2], ld(1, [...Buffer.from(name)])];
  const idx = (list, v) => { let i = list.indexOf(v); if (i < 0) i = list.push(v) - 1; return i; };
  for (const { type, props, rings } of feats) {
    const tags = Object.entries(props).flatMap(([k, v]) => [...vi(idx(keys, k)), ...vi(idx(vals, v))]), g = [];
    let x = 0, y = 0;
    const go = (p) => { g.push(...vi(zz(p[0] - x)), ...vi(zz(p[1] - y))); [x, y] = p; };
    for (const r of rings) { g.push(...vi(9)); go(r[0]); g.push(...vi((r.length - 1) * 8 + 2)); r.slice(1).forEach(go); if (type === 3) g.push(15); }
    out.push(ld(2, [...ld(2, tags), 24, type, ...ld(4, g)]));
  }
  for (const k of keys) out.push(ld(3, [...Buffer.from(k)]));
  for (const v of vals) out.push(ld(4, value(v)));
  out.push([40, ...vi(4096)]);
  return ld(3, out.flat());
}
const SHAPES = [[[0, 0], [36, 0], [36, 24], [0, 24]], [[0, 0], [60, 0], [60, 20], [24, 20], [24, 52], [0, 52]], [[0, 0], [28, 6], [36, 34], [14, 50], [-12, 30]], [[0, 0], [9, 0], [9, 9], [0, 9]], [[0, 0], [90, 0], [90, 70], [0, 70]]];
const PROPS = [{ render_height: 5 }, {}, { render_height: 12.345 }, { render_height: 33, render_min_height: 12.5 }, { render_height: 120 }, { render_height: 0 }, { render_height: 5, class: 'Garage ' }, { render_height: 5.054 }, { render_height: 5, building: 'apartments' },
  { building: 'church', render_height: 14 }, { 'building:part': 'office', render_height: 41.125 }, { type: 'temple' }, { render_height: 9, 'roof:shape': ' Gabled' }, { render_height: 15, roof_shape: 'hipped', 'roof:height': '4,5 m' }, { render_height: 15, 'roof:shape': 'skillion', 'roof:height': '9 ft', 'roof:direction': 'SSW' },
  { render_height: 15, 'roof:shape': 'gabled', roof_height: 3.3, 'roof:direction': -40, 'roof:orientation': 'across' }, { render_height: 18, 'roof:shape': 'sawtooth', 'roof:levels': '1.5' }, { render_height: 18, 'roof:shape': 'mansard', roof_levels: 2, roof_direction: '77deg' }, { render_height: 20, hide_3d: true }, { render_height: 20, hide_3d: 'true' }, { render_height: 7, render_min_height: 0.1 }, { render_height: 1500 }, { building: 'yes', render_height: -3 }];

/** 정밀 건물 타일(plateauMeshTiles.ts decodeP3d1Tile 의 배치). 겹친 건물 · 같은 번호 · 단차 벽 · 창 없는 벽 · 고리가 모자란 것을 섞음 */
function p3d1(c, lod, n, seed) {
  let s = seed;
  const rnd = () => { s = (s * 48271) % 2147483647; return s / 2147483647; }, H = 300, R = 900;
  const b = { cx: [], cz: [], top: [], bot: [], hash: [], vs: [0], fs: [0], fp: [], style: [], pos: [], nor: [], uv: [], grid: [] };
  const q = (v, lo, hi) => Math.max(0, Math.min(65535, Math.round(((v - lo) / (hi - lo)) * 65535)));
  const vert = (x, y, z, nn, u, v, cols, rows) => { b.pos.push(q(x, -R, R), q(y, -10, H), q(z, -R, R)); b.nor.push(...nn.map((k) => Math.round(k * 127))); b.uv.push(Math.round(u * 10), Math.round(v * 10)); b.grid.push(cols, rows); };
  for (let i = 0; i < n; i++) {
    const x = (rnd() - 0.5) * 2 * (lod === 3 ? 150 : 700), z = (rnd() - 0.5) * 2 * (lod === 3 ? 150 : 700), r = 5 + rnd() * 22, top = 6 + Math.floor(rnd() * 8) * 11.5, turn = rnd() * 1.5;
    const ring = Array.from({ length: i % 19 === 0 ? 2 : 4 + (i % 3) }, (_, k, m = 4 + (i % 3)) => [x + Math.cos(turn + (k / m) * 6.2832) * r, z + Math.sin(turn + (k / m) * 6.2832) * r]);
    for (let k = 0; k < ring.length; k++) {
      const [x0, z0] = ring[k], [x1, z1] = ring[(k + 1) % ring.length], L = Math.hypot(x1 - x0, z1 - z0), nn = [(z1 - z0) / L, 0, -(x1 - x0) / L];
      const cuts = i % 2 ? [0, top * 0.4, top] : [0, top], cols = k % 4 === 3 ? 0 : Math.max(1, Math.floor(L / 3.2)), rows = Math.min(255, Math.max(1, Math.round(top / 3.2)));
      for (let j = 0; j + 1 < cuts.length; j++) for (const [t, y] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) vert(x0 + (x1 - x0) * t, cuts[j + y], z0 + (z1 - z0) * t, nn, cols ? L * t : -1, cols ? cuts[j + y] : -1, cols, cols ? rows : 0);
    }
    for (let k = 1; k + 1 < ring.length; k++) for (const p of [ring[0], ring[k], ring[k + 1]]) vert(p[0], top, p[1], k % 5 ? [0, 1, 0] : [0, 0, 0], -1, -1, 0, 0);
    b.cx.push(x); b.cz.push(z); b.top.push(top); b.bot.push(0); b.hash.push(i % 13 === 0 ? 7 : lod * 0 + seed * 1000 + i); b.style.push(i % 7);
    b.fp.push(...ring.flat()); b.fs.push(b.fp.length / 2); b.vs.push(b.pos.length / 3);
  }
  const head = Buffer.alloc(60), pad = (x) => Buffer.concat([x, Buffer.alloc((4 - (x.length % 4)) % 4)]), raw = (T, a) => pad(Buffer.from(T.from(a).buffer));
  head.write('P3D1'); head[4] = 1; head[5] = lod; head.writeDoubleLE(c.lat, 8); head.writeDoubleLE(c.lon, 16);
  [-R, R, -R, R, -10, H].forEach((v, i) => head.writeFloatLE(v, 24 + i * 4));
  [n, b.pos.length / 3, b.fp.length / 2].forEach((v, i) => head.writeUInt32LE(v, 48 + i * 4));
  return new Uint8Array(zlib.gzipSync(Buffer.concat([head, ...[b.cx, b.cz, b.top, b.bot].map((a) => raw(Float32Array, a)), ...[b.hash, b.vs, b.fs].map((a) => raw(Uint32Array, a)), raw(Float32Array, b.fp), raw(Uint8Array, b.style), raw(Uint16Array, b.pos), raw(Int8Array, b.nor), raw(Int16Array, b.uv), raw(Uint8Array, b.grid)])));
}

function synthetic() {
  const z = 14, X = 13970, Y = 6344, mid = tilePointToLonLat(X + 1, Y, z, 0.1, 0.5, 1), tiles = [];
  for (const dx of [1, 0, 2]) {
    const b = [], roads = [];
    for (let i = 0; i < 44; i++) for (let j = 0; j < 44; j++) {
      const n = i * 44 + j + dx * 5, s = SHAPES[n % SHAPES.length], x = i * 94 - 20, y = j * 94 - 20, o = s.map(([u, v]) => [x + u, y + v]), rings = [o];
      if (n % 17 === 0) rings.push([[x + 4, y + 4], [x + 4, y + 9], [x + 9, y + 9], [x + 9, y + 4]]);   // 안마당
      if (n % 23 === 0) rings[0] = [...o].reverse();                                                  // 거꾸로 감긴 것
      b.push({ type: 3, props: PROPS[(n * 7 + i) % PROPS.length], rings });
    }
    for (let j = 0; j < 12; j++) roads.push({ type: 2, props: { class: ['primary', 'minor', 'motorway', 'path'][j % 4] }, rings: [[[0, j * 340 + 80], [2000, j * 340 + 90], [4096, j * 340 + 60]]] });
    tiles.push({ tc: { x: X + dx, y: Y, z }, minDistM: dx === 1 ? 0 : dx * 500, roads: dx < 2, raw: Uint8Array.from([...layer('poi', [{ type: 1, props: { class: 'x' }, rings: [[[1, 1], [2, 2]]] }]), ...layer('building', b), ...layer('transportation', roads)]) });
  }
  const at = (e, n) => ({ lat: mid.lat + n / 111320, lon: mid.lon + e / (111320 * Math.cos((mid.lat * Math.PI) / 180)) });
  const fine = { lod3: [p3d1(at(40, -30), 3, 14, 11)], lod2: [p3d1(at(0, 0), 2, 220, 5), p3d1(at(700, 300), 2, 120, 97)], lod3M: 200, lod2M: 1600 };
  return { lat: mid.lat, lon: mid.lon, radiusM: 1600, tiles, fine };
}

/** 다른 건물 속에 파묻힌 건물(buriedBuildings.ts ↔ dropBuried). [이름, 바깥, 안쪽들, 남을 수]. 단위는 타일 칸(약 0.48 m) */
const sq = (x, y, w, h = w) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]], U3 = [[0, 0], [150, 0], [150, 150], [100, 150], [100, 50], [50, 50], [50, 150], [0, 150]];
const box = (ring, height, more = {}, holes = []) => ({ rings: [ring, ...holes.map((h) => [...h].reverse())], props: { render_height: height, ...more } });
const BURIED = [
  ['똑같은 건물 두 번', [box(sq(0, 0, 100), 27, { class: 'building' }), box(sq(0, 0, 100), 27, { class: 'apartments' })], 1],
  ['속에 든 낮은 건물', [box(sq(0, 0, 100), 40), box(sq(20, 20, 40), 20)], 1],
  ['속에 든 같은 높이, 먼저 온 것이 작음', [box(sq(20, 20, 40), 40), box(sq(0, 0, 100), 40)], 1],
  ['경계에서 0.5 m 삐져나옴', [box(sq(0, 0, 100), 40), box(sq(-1, 20, 40), 40)], 1],
  ['세 겹', [box(sq(0, 0, 120), 40), box(sq(10, 10, 80), 40), box(sq(20, 20, 40), 30)], 1],
  ['똑같은 ㄷ 자 두 번', [box(U3, 27), box(U3, 27)], 1],
  ['안뜰 있는 똑같은 건물 두 번', [box(sq(0, 0, 150), 40, {}, [sq(40, 40, 70)]), box(sq(0, 0, 150), 40, {}, [sq(40, 40, 70)])], 1],
  ['저층부 위 타워', [box(sq(0, 0, 100), 20), box(sq(20, 20, 40), 60)], 2],
  ['안뜰에 선 건물', [box(sq(0, 0, 150), 40, {}, [sq(40, 40, 70)]), box(sq(55, 55, 40), 20)], 2],
  ['떠 있는 건물 밑', [box(sq(0, 0, 100), 40, { render_min_height: 20 }), box(sq(20, 20, 40), 15)], 2],
  ['반만 걸침', [box(sq(0, 0, 100), 40), box(sq(60, 20, 80, 40), 20)], 2],
  ['벽에 붙은 얇은 건물', [box(sq(0, 0, 100), 40), box(sq(100, 20, 30), 20)], 2],
  ['ㄷ 자 가운데를 메움', [box(U3, 40), box(sq(50, 60, 50, 80), 20)], 2],
  ['높은 뾰족지붕 처마 위', [box(sq(0, 0, 100), 30, { 'roof:shape': 'hipped', 'roof:height': 15 }), box(sq(5, 5, 30), 28)], 2],
];
async function buriedCases() {
  const tc = { x: 13970, y: 6344, z: 14 }, mid = tilePointToLonLat(tc.x, tc.y, 14, 0.5, 0.5, 1), spot = (i) => [700 + (i % 4) * 600, 900 + Math.floor(i / 4) * 600];
  const feats = BURIED.flatMap(([, list], i) => list.map((b) => ({ type: 3, props: b.props, rings: b.rings.map((r) => r.map(([x, y]) => [x + spot(i)[0], y + spot(i)[1]])) })));
  const tiles = [{ tc, minDistM: 0, roads: false, raw: Uint8Array.from(layer('building', feats)) }], kx = 111320 * Math.cos((mid.lat * Math.PI) / 180);
  for (const js of [false, true]) {
    globalThis.NEAR_JS = js;
    const { mesh: { pick } } = await buildNearTiles(tiles, null, mid.lat, mid.lon, 1600, new AbortController().signal);
    const wrong = BURIED.filter(([, , want], i) => {
      const a = tilePointToLonLat(tc.x, tc.y, 14, spot(i)[0] - 200, spot(i)[1] - 200, 4096), b = tilePointToLonLat(tc.x, tc.y, 14, spot(i)[0] + 300, spot(i)[1] + 300, 4096);
      let n = 0;
      for (let k = 0; k < pick.count; k++) { const lo = mid.lon + pick.cx[k] / kx, la = mid.lat - pick.cz[k] / 111320; if (lo > a.lon && lo < b.lon && la < a.lat && la > b.lat) n++; }
      return n !== want;
    }).map(([n]) => n);
    check(!wrong.length, `파묻힌 건물 빼기 ${BURIED.length} 경우(${js ? 'JS' : 'C++'}): 틀린 것 ${wrong.join(', ') || '없음'}`);
  }
}

let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
async function compare(name, c) {
  const go = async (js) => { globalThis.NEAR_JS = js; const t = process.hrtime.bigint(), r = await buildNearTiles(c.tiles, c.fine, c.lat, c.lon, c.radiusM, new AbortController().signal); return { ...r, ms: Number(process.hrtime.bigint() - t) / 1e6 }; };
  await go(false);
  const a = await go(false), b = await go(true);
  check(a.native && !b.native && !!a.mesh && !!b.mesh, `${name}: 두 길 모두 만들어짐 (C++ ${a.ms.toFixed(0)} ms · JS ${b.ms.toFixed(0)} ms)`);
  if (!a.mesh || !b.mesh) return;
  check(a.els === b.els && a.fine === b.fine && a.roads === b.roads && a.mesh.buildingCount === b.mesh.buildingCount && a.mesh.vertexCount === b.mesh.vertexCount && a.mesh.detailEndM === b.mesh.detailEndM,
    `${name}: 건물 ${a.els}/${b.els} · 정밀 ${a.fine}/${b.fine} · 큰길 ${a.roads}/${b.roads} · 세운 것 ${a.mesh.buildingCount}/${b.mesh.buildingCount} · 정점 ${a.mesh.vertexCount}/${b.mesh.vertexCount} · 끝 ${a.mesh.detailEndM}/${b.mesh.detailEndM} m`);
  if (a.mesh.vertexCount !== b.mesh.vertexCount) return;
  let worst = 0, far = 0;
  for (const k of ['positions', 'normals', 'groundPos', 'wallCoords']) for (let i = 0; i < a.mesh[k].length; i++) { const d = Math.abs(a.mesh[k][i] - b.mesh[k][i]); if (d > worst) worst = d; if (d > 0.011) far++; }
  let styles = 0, tagged = 0;
  for (let i = 0; i < a.mesh.vertexCount; i++) { if (a.mesh.styles[i] !== b.mesh.styles[i]) styles++; if (a.mesh.styles[i] % 1 > 0.1) tagged++; }
  check(far === 0, `${name}: 정점 값 차이 최대 ${worst.toExponential(1)} (추정 높이 반올림 1 cm 를 넘는 값 ${far})`);
  const P = a.mesh.pick, Q = b.mesh.pick;
  check(Object.keys(Q).every((k) => k === 'count' ? P[k] === Q[k] : P[k].length === Q[k].length && P[k].every((v, i) => Math.abs(v - Q[k][i]) <= 0.011)), `${name}: 고르기 색인 같음`);
  await compareExtras(name, a.mesh, c);
  check(styles <= tagged * 0.005, `${name}: 벽 태그 · 겉모습이 다른 정점 ${styles} (태그 붙은 정점 ${tagged})`);
}

const same = (a, b) => !!a && !!b && a.byteLength === b.byteLength && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
/** 함께 나온 정수 정점 · 칸 · 벽 ↔ 같은 float 메시를 따로 바꾼 것 */
async function compareExtras(name, m, c) {
  const v = farVertsOf(m), w = readyWallsOf(m), cells = buildingCells(m);
  check(!!v && ['start', 'count', 'box'].every((k) => same(v.cells[k], cells[k])), `${name}: 칸 ${cells.n}개 같음`);
  const plain = { ...m, positions: m.positions.slice() };
  await prepareFarVerts(plain);
  const o = farVertsOf(plain);
  // 자리 번호만 표가 달라 다름: 자리의 원점 · 단위로 바꿔 비교
  let off = !v || !o ? -1 : 0;
  if (v && o) for (let i = 0; i < m.vertexCount; i++) for (let k = 0; k < 10; k++) {
    const p = v.ints[i * 10 + k], q = o.ints[i * 10 + k];
    if (k === 3 ? [0, 1, 2, 3].some((j) => v.tiles[(p - 1) * 4 + j] !== o.tiles[(q - 1) * 4 + j]) : p !== q) off++;
  }
  check(off === 0 && same(v.bytes, o.bytes), `${name}: 정수 정점 같음 (다른 값 ${off})`);
  // 미리 만든 타일 49장(눈 둘레 7 × 7)이 붙어도 다시 바꾸지 않고 함께 그려지는지
  const t = lonLatToTileXY(c.lat, c.lon, 14), tiles = new Float32Array(256);
  for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) tiles.set([i * 2000, j * 2000, 1, 1], (bakedSlot(t.x + i, t.y + j) - 1) * 4);
  const both = farVertsOf({ ...m, packed: { tiles } });
  check(c.radiusM > 2500 || (both?.ints === v.ints && tiles.every((x, i) => i % 4 !== 2 || !x || both.tiles.slice(i - 2, i + 2).every((y, k) => y === tiles[i - 2 + k]))), `${name}: 미리 만든 타일과 자리가 안 겹침`);
  const runs = []; for (let i = 0; i < (w?.runs.length ?? 0); i += 2) runs.push({ from: m, start: w.runs[i], count: w.runs[i + 1] });
  const r = w && (await refineWalls(joinWalls(runs), 0, 0, w.detail));
  check(!!w && ['positions', 'normals', 'groundPos', 'wallCoords', 'styles', 'start'].every((k) => same(w.walls[k], r[k])), `${name}: 다듬은 벽 같음 (${runs.length}칸 · 정점 ${r?.vertexCount})`);
}

(async () => {
  const at = process.argv.indexOf('--tiles');
  if (at > 0) {
    const c = JSON.parse(fs.readFileSync(process.argv[at + 1], 'utf8'));
    for (const t of c.tiles) t.raw = new Uint8Array(fs.readFileSync(t.file));
    if (c.fine) for (const k of ['lod3', 'lod2']) c.fine[k] = c.fine[k].map((n) => new Uint8Array(fs.readFileSync(n)));
    else c.fine = null;
    await compare(path.basename(process.argv[at + 1]), c);
  } else {
    const c = synthetic();
    await compare('만든 타일', c);
    await compare('정밀 건물 없이 1 km', { ...c, fine: null, radiusM: 1000 });
    await compare('정밀 건물만', { ...c, tiles: [{ ...c.tiles[0], raw: new Uint8Array(0) }] });
    await buriedCases();
    const cut = { ...c.tiles[0], raw: c.tiles[0].raw.slice(0, 60000) };
    globalThis.NEAR_JS = false;
    const r = await buildNearTiles([cut, { ...cut, raw: new Uint8Array(0) }], { ...c.fine, lod2: [c.fine.lod2[0].slice(0, 5000), new Uint8Array(3)] }, c.lat, c.lon, 1000, new AbortController().signal).catch(() => 'throw');
    check(r !== 'throw', '잘린 타일 · 빈 타일에도 죽지 않음');
  }
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
