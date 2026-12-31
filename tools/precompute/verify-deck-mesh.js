#!/usr/bin/env node
/**
 * C++ deck_mesh_bake.h ↔ JS roadGraphMesh.ts: 고가 · 다리 메시가 비트까지 같은지(네이티브 clang++ 와 커밋된 WASM 둘 다).
 * 입력: 시부야역 둘레 900 m 의 실제 도로(OSM, fixtures/deck-mesh) + 모든 가지를 밟는 합성 도로.
 * 사용: node tools/precompute/verify-deck-mesh.js
 */
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deck-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs');
fs.writeFileSync(f('e.ts'), `export { buildRoadGraphDeckMesh } from '${ROOT}/src/utils/buildings/roadGraphMesh';\nexport { packDeckInput, unpackDeckMesh } from '${ROOT}/src/utils/buildings/deckMeshNative';\nexport { buildDeckRibbons, thinRibbon } from '${ROOT}/src/utils/buildings/deckRibbons';`);
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', ...['expo', 'react-native', 'expo-modules-core'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit' });
execFileSync('clang++', ['-std=c++17', '-O2', '-ffp-contract=off', '-pthread', path.join(ROOT, 'modules/native-bake/test/deck_mesh_main.cpp'), '-o', f('bin')], { stdio: 'inherit' });
const { buildRoadGraphDeckMesh, packDeckInput, unpackDeckMesh, buildDeckRibbons, thinRibbon } = require(f('m.cjs'));

/** 다리 형식 · 철도 · 지하차도(제 높이 / 땅 기준) · 막힌 교각 · 터널 입구 · 모든 부속물 */
function synthetic() {
  const decks = [], line = (z, n, step, bend = 0) => Array.from({ length: n }, (_, i) => ({ x: (i - n / 2) * step, z: z + bend * Math.sin(i / 3) }));
  const add = (o, z, n = 24, bend = 3) => {
    const pts = line(z, n, 11, bend), t = pts.map((_, i) => i / (n - 1));
    decks.push({ pts, t, a: pts[0], b: pts[n - 1], widthM: 9, lanes: 2, oneway: false, yellow: true, landM: 0, ...(typeof o === 'function' ? o(pts, t) : o) });
  };
  ['arch', 'truss', 'cable-stayed', 'suspension', 'beam'].forEach((bridgeStruct, i) => add({ kind: 'water', bridgeStruct, landM: i % 2 ? 20 : 0, hasPiers: true }, i * 60, 24));
  for (const isRail of [false, true]) for (const ownZ of [false, true]) add((p, t) => ({
    kind: 'viaduct', isRail, ownZ, hasPiers: true, noSidewalk: isRail, bridgeStruct: isRail ? 'truss' : undefined, widthM: isRail ? 7 : 12,
    lifts: t.map((v) => 9 * Math.sin(Math.PI * v)), absElevM: t.map((v) => 30 + 9 * Math.sin(Math.PI * v)), banksRad: t.map((v) => 0.05 * Math.sin(6 * v)), pierBlocked: t.map((_, i) => i % 5 === 0),
  }), 400 + decks.length * 45, 34, 6);
  add((p, t) => ({ kind: 'viaduct', lifts: t.map(() => 6) }), 1000);
  for (const ownZ of [false, true]) add((p, t) => ({ depressed: true, layer: -1, ownZ, absElevM: ownZ ? t.map((v) => 20 - 5 * v) : undefined, depthsM: t.map((v) => 5.4 * v) }), 1100 + (ownZ ? 40 : 0));
  const box = [{ x: 0, z: 1300 }, { x: 90, z: 1304 }, { x: 88, z: 1312 }, { x: 40, z: 1309 }, { x: 1, z: 1309 }, { x: 0, z: 1300 }];
  const kinds = ['platform', 'noise_barrier', 'noise_tunnel', 'retaining_wall', 'guard_rail', 'jersey_barrier'];
  return {
    decks, ground: [{ pts: line(420, 20, 14), elevM: line(0, 20, 14).map(() => 30), widthM: 8 }],
    portals: [{ x: 5, z: 1200, dx: 0.6, dz: 0.8, widthM: 9, absElevM: 12 }, { x: 50, z: 1200, dx: 1, dz: 0, widthM: 7 }],
    propLines: [...kinds.map((kind, i) => ({ kind, heightM: 1 + i, onDeck: false, pts: line(1400 + i * 30, 6, 12), absElevM: Array.from({ length: 6 }, (_, k) => (k % 3 ? 10 + k : null)) })), { kind: 'platform', heightM: 1.1, onDeck: false, pts: box, absElevM: box.map(() => 9) }, { kind: 'platform', heightM: 1.1, onDeck: false, pts: [...box].reverse(), absElevM: box.map(() => null) }],
    propPoints: [{ kind: 'gantry', x: 0, z: 1700, absElevM: 3, heightM: 6, widthM: 14, yawRad: 0.7, onDeck: false }, { kind: 'toll_booth', x: 60, z: 1700, absElevM: null, heightM: 5, widthM: 20, yawRad: 2.1, onDeck: false }],
  };
}

const KEYS = { positions: 3, normals: 3, groundPos: 2, wallCoords: 4, styles: 1, deckAB: 4, deckT: 1, deckEnd: 3 };
let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
(async () => {
  const wasm = await require(path.join(ROOT, 'modules/native-bake/wasm/native_bake_wasm.cjs'))();
  const viaWasm = (input) => {
    const p = wasm._wasm_alloc(input.byteLength);
    wasm.HEAPU8.set(new Uint8Array(input.buffer), p);
    const n = wasm._wasm_build_deck_mesh(p, input.byteLength), at = wasm._wasm_out_ptr();
    const out = wasm.HEAPU8.slice(at, at + n);
    wasm._wasm_free(p);
    return out;
  };
  const real = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures/deck-mesh/shibuya.json.gz'))));
  for (const [name, s] of [['시부야역 둘레', real], ['합성 도로', synthetic()]]) {
    let t = Date.now();
    const js = buildRoadGraphDeckMesh(s.decks, s.portals, s), jsMs = Date.now() - t, input = packDeckInput(s.decks, s.portals, s);
    fs.writeFileSync(f('in'), input);
    const cppMs = execFileSync(f('bin'), [f('in'), f('out')]).toString();
    t = Date.now();
    const w = viaWasm(input), wMs = Date.now() - t;
    check(Object.entries(KEYS).every(([k, n]) => js[k].length === js.vertexCount * n), `${name} — JS 정점 ${js.vertexCount}, 속성 길이가 모두 맞음`);
    for (const [how, raw, ms] of [['C++', new Uint8Array(fs.readFileSync(f('out'))), cppMs], ['WASM', w, wMs]]) {
      const m = unpackDeckMesh(raw), diff = Object.keys(KEYS).filter((k) => !m || !Buffer.from(js[k].buffer).equals(Buffer.from(m[k].buffer, m[k].byteOffset, m[k].byteLength)));
      check(!diff.length, `${name} — ${how} ${ms} ms(JS ${jsMs} ms)${diff.length ? ` 다른 속성 ${diff.join()}` : ' 비트까지 같음'}`);
    }
  }
  // 뺀 단면은 남은 두 단면을 이은 선에서 1 cm 안
  let before = 0, after = 0, worst = 0;
  buildDeckRibbons(real.decks, (d) => !d.depressed && (d.layer ?? 0) >= 0, () => [0, 0], real.ground).forEach((r, i) => {
    if (!r) return;
    const q = thinRibbon(r, real.decks[i], 4);
    before += r.n; after += q.n;
    const edge = (o, k, u, s) => { const p = (g) => o.pts[g][u] + o.side[g][u] * (s < 0 ? -o.half[0].w[g] : o.half[1].w[g]); return p(k); };
    for (let k = 0, a = 0; k < r.n; k++) {
      while (a < q.n - 2 && q.along[a + 1] <= r.along[k]) a++;
      const f2 = (r.along[k] - q.along[a]) / (q.along[a + 1] - q.along[a] || 1), at = (fn) => fn(q, a) + (fn(q, a + 1) - fn(q, a)) * f2;
      for (const fn of [(o, g) => edge(o, g, 'x', -1), (o, g) => edge(o, g, 'z', 1), (o, g) => (o.absElevM ? o.absElevM[g] : 0) + o.fix[g * 3 + 1]]) worst = Math.max(worst, Math.abs(fn(r, k) - at(fn)));
    }
  });
  check(after < before && worst < 0.021, `단면 ${before} → ${after}, 가장 어긋난 곳 ${(worst * 100).toFixed(2)} cm`);
  const junk = Float64Array.from([1, 5, 0, 0, 0, 0, 1e9]);
  check(viaWasm(junk).length === 0, '깨진 입력은 빈 결과');
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
