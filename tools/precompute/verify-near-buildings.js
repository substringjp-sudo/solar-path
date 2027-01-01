#!/usr/bin/env node
/**
 * 가까운 건물: 지도 타일 → 메시를 C++ 한 번에(near_buildings_bake.h) 만든 것과 JS 예비 경로가 같은지 봅니다(커밋된 WASM 으로).
 * 이름표를 두루 섞은 타일을 직접 만들어, 높이 추정 · 지붕 · 겹침 제거 · 상한 · 벽 태그까지 정점째 비교합니다.
 * 진짜 타일에서는 높이를 모르는 낮은 건물의 추정 높이가 1 cm 까지 다를 수 있음: 난수 씨앗 sin(좌표 × 큰 수) × 43758 이 좌표의 마지막 비트 차이를 키움
 * (씨앗을 고정하면 차이 0). 네이티브(libm 이 다름)에서는 난수가 0 ↔ 1 로 넘어가 수천 채에 1~2채가 1.8 m 까지 다름. 벽 태그 0.5 % 허용은 시부야의 30정점 때문(원인 미확인).
 * 사용: node tools/precompute/verify-near-buildings.js   (진짜 타일: --tiles <near.json — {lat, lon, radiusM, feet, tiles:[{tc,minDistM,roads,file}]}>)
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'near-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs'), U = `${ROOT}/src/utils/buildings`;
fs.writeFileSync(f('e.ts'), `export { buildNearTiles } from '${U}/buildingTiles';\nexport { tilePointToLonLat } from '${U}/mvtTiles';`);
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
const src = fs.readFileSync(f('m.cjs'), 'utf8'), gate = /typeof b\d*\?\.buildNearBuildings !== "function"/;
if (!gate.test(src)) throw new Error('buildNearBuildings 입구를 찾지 못함');
fs.writeFileSync(f('m.cjs'), src.replace(gate, (m) => `globalThis.NEAR_JS || ${m}`));
const { buildNearTiles, tilePointToLonLat } = require(f('m.cjs'));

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
  const feet = [];
  for (let k = 0; k < 60; k++) {
    const cx = (k % 10) * 60 - 300, cz = Math.floor(k / 10) * 90 - 250, r = 8 + (k % 5) * 6, ring = [[-r, -r], [r, -r * 0.6], [r * 0.8, r], [-r, r]].map(([x, zz2]) => ({ x: cx + x, z: cz + zz2 }));
    feet.push({ cx, cz, minX: cx - r, maxX: cx + r, minZ: cz - r, maxZ: cz + r, ring });
  }
  return { lat: mid.lat, lon: mid.lon, radiusM: 1600, tiles, feet };
}

let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
async function compare(name, c) {
  const go = async (js) => { globalThis.NEAR_JS = js; const t = process.hrtime.bigint(), r = await buildNearTiles(c.tiles, c.feet, c.lat, c.lon, c.radiusM, new AbortController().signal); return { ...r, ms: Number(process.hrtime.bigint() - t) / 1e6 }; };
  await go(false);
  const a = await go(false), b = await go(true);
  check(a.native && !b.native && !!a.mesh && !!b.mesh, `${name}: 두 길 모두 만들어짐 (C++ ${a.ms.toFixed(0)} ms · JS ${b.ms.toFixed(0)} ms)`);
  if (!a.mesh || !b.mesh) return;
  check(a.els === b.els && a.roads === b.roads && a.mesh.buildingCount === b.mesh.buildingCount && a.mesh.vertexCount === b.mesh.vertexCount && a.mesh.detailEndM === b.mesh.detailEndM,
    `${name}: 건물 ${a.els}/${b.els} · 큰길 ${a.roads}/${b.roads} · 세운 것 ${a.mesh.buildingCount}/${b.mesh.buildingCount} · 정점 ${a.mesh.vertexCount}/${b.mesh.vertexCount} · 끝 ${a.mesh.detailEndM}/${b.mesh.detailEndM} m`);
  if (a.mesh.vertexCount !== b.mesh.vertexCount) return;
  let worst = 0, far = 0;
  for (const k of ['positions', 'normals', 'groundPos', 'wallCoords']) for (let i = 0; i < a.mesh[k].length; i++) { const d = Math.abs(a.mesh[k][i] - b.mesh[k][i]); if (d > worst) worst = d; if (d > 0.011) far++; }
  let styles = 0, tagged = 0;
  for (let i = 0; i < a.mesh.vertexCount; i++) { if (a.mesh.styles[i] !== b.mesh.styles[i]) styles++; if (a.mesh.styles[i] % 1 > 0.1) tagged++; }
  check(far === 0, `${name}: 정점 값 차이 최대 ${worst.toExponential(1)} (추정 높이 반올림 1 cm 를 넘는 값 ${far})`);
  check(styles <= tagged * 0.005, `${name}: 벽 태그 · 겉모습이 다른 정점 ${styles} (태그 붙은 정점 ${tagged})`);
}

(async () => {
  const at = process.argv.indexOf('--tiles');
  if (at > 0) {
    const c = JSON.parse(fs.readFileSync(process.argv[at + 1], 'utf8'));
    for (const t of c.tiles) t.raw = new Uint8Array(fs.readFileSync(t.file));
    await compare(path.basename(process.argv[at + 1]), c);
  } else {
    const c = synthetic();
    await compare('만든 타일', c);
    await compare('발자국 없이 1 km', { ...c, feet: [], radiusM: 1000 });
    const cut = { ...c.tiles[0], raw: c.tiles[0].raw.slice(0, 60000) };
    globalThis.NEAR_JS = false;
    const r = await buildNearTiles([cut, { ...cut, raw: new Uint8Array(0) }], [], c.lat, c.lon, 1000, new AbortController().signal).catch(() => 'throw');
    check(r !== 'throw', '잘린 타일 · 빈 타일에도 죽지 않음');
  }
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
