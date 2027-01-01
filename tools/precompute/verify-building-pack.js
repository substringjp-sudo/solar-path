#!/usr/bin/env node
/**
 * 건물 메시 저장용 싸기(BLM2): C++(building_pack_bake.h, 커밋된 WASM) ↔ JS(packBuildingMeshData)가 바이트까지 같은지,
 * 싼 것을 다시 풀 수 있는지, 배열이 모자라거나 핵이 없으면 JS 로 가는지 봅니다.
 * 사용: node tools/precompute/verify-building-pack.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bpack-')), f = (n) => path.join(dir, n);
fs.writeFileSync(f('e.ts'), `export { nativePackBuildingMesh } from '${ROOT}/modules/native-bake';\nexport * from '${ROOT}/src/utils/buildings/buildingMeshCodec';`);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs');
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', ...['expo', 'react-native', 'expo-modules-core'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
let code = fs.readFileSync(f('m.cjs'), 'utf8');
const T = (globalThis.__T = { js: 0, off: false });
for (const [name, add] of [['packBuildingMeshData', '__T.js++;'], ['nativePackBuildingMesh', 'if (__T.off) return null;']]) {
  const at = new RegExp(`function ${name}\\([^)]*\\) \\{`);
  if (!at.test(code)) throw new Error(`${name} 을 묶음에서 찾지 못함`);
  code = code.replace(at, (m) => m + add);
}
fs.writeFileSync(f('m.cjs'), code);
const M = require(f('m.cjs'));

let seed = 7;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const arr = (n, g) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = g(i); return a; };
function mesh(v, n, o = {}) {
  const m = {
    vertexCount: v, buildingCount: n, positions: arr(v * 3, (i) => (i % 3 === 1 ? rnd() * 300 - 8 : (rnd() - 0.5) * 6000)), normals: arr(v * 3, () => rnd() * 2.2 - 1.1),
    groundPos: arr(v * 2, () => (rnd() - 0.5) * 6100), wallCoords: arr(v * 4, (i) => (i % 4 === 3 ? (rnd() * 9) | 0 : rnd() * 80 - 5)),
  };
  if (o.styles) m.styles = arr(v, () => rnd() * 270 - 6);
  if (o.end) m.detailEndM = 1234.567;
  if (n && o.pick !== false) {
    const rs = [0], ring = [];
    for (let i = 0; i < n; i++) { const k = i % 9 === 0 ? 0 : 3 + ((rnd() * 9) | 0); for (let j = 0; j < k; j++) ring.push((rnd() - 0.5) * 6300, (rnd() - 0.5) * 6300); rs.push(ring.length / 2); }
    m.pick = { count: n, cx: arr(n, () => (rnd() - 0.5) * 6000), cz: arr(n, () => (rnd() - 0.5) * 6000), topH: arr(n, () => rnd() * 300), botH: arr(n, () => 0), rad: arr(n, () => rnd() * 90), ringStart: Uint32Array.from(rs), ring: Float32Array.from(ring) };
  }
  return m;
}
const same = (a, b) => !!a && !!b && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.length), Buffer.from(b.buffer, b.byteOffset, b.length)) === 0;
let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
(async () => {
  const odd = mesh(600, 5, { styles: true });
  [NaN, Infinity, -Infinity, -0].forEach((x, i) => { odd.normals[i * 7] = x; odd.wallCoords[i * 16 + i] = x; odd.styles[i * 3] = x; });
  const zeros = mesh(140000, 3); for (let i = 0; i < 140000; i++) { zeros.positions[i * 3 + 1] = i % 2 ? -0 : 4; zeros.wallCoords[i * 4] = i < 131072 ? 0 : -0; }
  const longer = mesh(500, 4, { styles: false }); longer.positions = arr(1800, () => rnd() * 50);   // 뒤에 안 쓰는 칸
  const cases = { '빈 메시(JS)': mesh(0, 0), '조각 경계': mesh(131072, 40, { styles: true }), '조각 경계 + 1': mesh(131073, 40), '작은 것': mesh(3, 1, { styles: true, end: true }), '모양 · 고르기 없음': mesh(900, 6, { pick: false }), '평평한 값(폭 0)': { ...mesh(300, 0), positions: new Float32Array(900).fill(5) }, 'NaN · 무한대': odd, '0 과 −0': zeros, '남는 배열': longer, '큰 것': mesh(400000, 9000, { styles: true, end: true }) };
  for (const [name, m] of Object.entries(cases)) {
    const t0 = Date.now(), js = M.packBuildingMeshData(m), t1 = Date.now(); T.js = 0;
    const c = await M.packBuildingMeshDataAsync(m), t2 = Date.now();
    check(same(js, c) && T.js === (m.vertexCount ? 0 : 1), `${name}: C++ = JS, ${js.length} 바이트, JS ${t1 - t0} ms · C++ ${t2 - t1} ms`);
  }
  const big = cases['큰 것'], back = M.unpackBuildingMeshData(await M.packBuildingMeshDataAsync(big));
  let far = 0; for (let i = 0; i < big.positions.length; i++) far = Math.max(far, Math.abs(big.positions[i] - back.positions[i]));
  check(back.vertexCount === big.vertexCount && back.pick.count === big.pick.count && far < 0.1, `다시 풀림 — 자리 차이 최대 ${far.toFixed(3)} m`);
  T.js = 0; const short = mesh(90, 2); short.normals = short.normals.slice(0, 200);
  check(same(await M.packBuildingMeshDataAsync(short), M.packBuildingMeshData(short)) && T.js === 2, '배열이 모자라면 JS 로');
  T.off = true; T.js = 0;
  check(same(await M.packBuildingMeshDataAsync(odd), M.packBuildingMeshData(odd)) && T.js === 2, '핵이 없으면 JS 로');
  console.log(bad ? `실패 ${bad}` : '모두 통과'); process.exit(bad ? 1 : 0);
})();
