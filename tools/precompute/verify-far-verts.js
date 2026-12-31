#!/usr/bin/env node
/**
 * 건물 메시 → 정수 정점 24 B(farVerts.ts · building_verts_bake.h, 커밋된 WASM): 셰이더와 같은 식으로 풀었을 때 단계마다의 반올림 안에 드는지,
 * 무늬 씨앗(지반 2 m 칸)이 그대로인지, 미리 만든 타일의 자리를 건드리지 않는지, 안 되는 경우 float 으로 남는지 봅니다.
 * 사용: node tools/precompute/verify-far-verts.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fverts-')), f = (n) => path.join(dir, n);
fs.writeFileSync(f('e.ts'), `export { nativePackBuildingVerts } from '${ROOT}/modules/native-bake';\nexport * from '${ROOT}/src/utils/buildings/farVerts';`);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs');
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', ...['expo', 'react-native', 'expo-modules-core'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
let code = fs.readFileSync(f('m.cjs'), 'utf8');
const T = (globalThis.__T = { off: false });
code = code.replace(/function nativePackBuildingVerts\([^)]*\) \{/, (m) => m + 'if (__T.off) return null;');
if (!code.includes('__T.off')) throw new Error('nativePackBuildingVerts 를 묶음에서 찾지 못함');
fs.writeFileSync(f('m.cjs'), code);
const M = require(f('m.cjs'));

let seed = 7;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
/** 건물마다 [지반 동, 지반 남, 반경, 정점 수] */
function mesh(blds) {
  const V = blds.reduce((a, b) => a + b[3], 0), F = (k) => new Float32Array(V * k);
  const m = { positions: F(3), normals: F(3), groundPos: F(2), wallCoords: F(4), styles: F(1), vertexCount: V, buildingCount: blds.length };
  let v = 0;
  for (const [gx, gz, r, n] of blds) for (let k = 0; k < n; k++, v++) {
    const a = rnd() * 6.283, l = Math.hypot(Math.cos(a), 0.3), e = k < 2 ? 1 : rnd();
    m.positions.set([gx + (k ? r * e : -r * e), rnd() * 900 - 19.2, gz + (rnd() * 2 - 1) * r], 3 * v);
    m.normals.set([Math.cos(a) / l, 0.3 / l, 0], 3 * v); m.groundPos.set([gx, gz], 2 * v);
    m.wallCoords.set(k % 3 ? [rnd() * 900, rnd() * 900 - 19, (rnd() * 300) | 0, (rnd() * 300) | 0] : [-1, -1, 0, 0], 4 * v);
    m.styles[v] = ((rnd() * 4) | 0) + [0, 0.2, 0.4][(rnd() * 3) | 0];
  }
  return m;
}
/** 셰이더와 같은 식으로 풀어 가장 큰 차이(거리에 대한 비율은 5 km 밖만) */
function compare(m, p) {
  const o = { near: 0, farRatio: 0, y: 0, u: 0, grid: 0, style: 0, normal: 1, seeds: 0, slots: new Set() };
  for (let v = 0; v < m.vertexCount; v++) {
    const a = v * 10, q = v * 4, s = (p.ints[a + 3] - 1) * 4, t = p.tiles, dec = (i, c) => Math.fround(t[s + c] + Math.fround(p.ints[i] * t[s + 2 + c]) * 0.04);
    o.slots.add(p.ints[a + 3]);
    const g = [m.groundPos[2 * v], m.groundPos[2 * v + 1]], d = Math.max(Math.abs(g[0]), Math.abs(g[1]));
    for (const c of [0, 1]) {
      const e = Math.abs(dec(a + c * 2, c) - m.positions[3 * v + c * 2]), sg = dec(a + 4 + c, c);
      if (t[s + 2] === 1) o.near = Math.max(o.near, e); else o.farRatio = Math.max(o.farRatio, e / d);
      if (t[s + 2] < 64 && Math.floor(sg * 0.5) !== Math.floor(g[c] * 0.5)) o.seeds++;
    }
    o.y = Math.max(o.y, Math.abs(p.ints[a + 1] / 32 - m.positions[3 * v + 1]), Math.abs(p.ints[a + 7] / 32 - m.wallCoords[4 * v + 1]));
    o.u = Math.max(o.u, Math.abs(p.ints[a + 6] / 16 - m.wallCoords[4 * v]));
    o.grid = Math.max(o.grid, Math.abs(p.ints[a + 8] - m.wallCoords[4 * v + 2]), Math.abs(p.ints[a + 9] - m.wallCoords[4 * v + 3]));
    o.style = Math.max(o.style, Math.abs((p.bytes[q + 3] / 127) * 12.7 - m.styles[v]));
    const n = [0, 1, 2].map((c) => p.bytes[q + c]), l = Math.hypot(...n);
    o.normal = Math.min(o.normal, (n[0] * m.normals[3 * v] + n[1] * m.normals[3 * v + 1] + n[2] * m.normals[3 * v + 2]) / l);
  }
  return o;
}
let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
const pack = async (m) => { await M.prepareFarVerts(m); return M.farVertsOf(m); };
const ok = (o) => o.near <= 0.0205 && o.farRatio < 4e-5 && o.y <= 0.0157 && o.u <= 0.0313 && o.grid === 0 && o.style < 0.01 && o.normal > 0.9998 && o.seeds === 0;
const say = (o) => `자리 ${(o.near * 100).toFixed(1)} cm(5 km 안) · 먼 곳 ${(Math.atan(o.farRatio) * 57.3).toFixed(4)}° · 높이 ${(o.y * 100).toFixed(1)} cm · 씨앗 바뀜 ${o.seeds} · 자리 표 ${o.slots.size}`;
(async () => {
  const around = (n, reach, r, k) => Array.from({ length: n }, () => [(rnd() * 2 - 1) * reach, (rnd() * 2 - 1) * reach, 5 + rnd() * r, k]);
  const city = mesh(around(9000, 4900, 40, 36)), pc = await pack(city), oc = compare(city, pc);
  check(ok(oc) && oc.slots.size === 25, `도시 ${city.vertexCount} 정점: ${say(oc)}`);
  const wide = mesh([...around(3000, 4900, 40, 18), ...around(900, 11000, 60, 18), ...around(900, 47000, 100, 18), ...around(500, 180000, 100, 18)]), ow = compare(wide, await pack(wide));
  check(ok(ow) && ow.slots.size <= 61, `먼 랜드마크까지: ${say(ow)}`);
  const long = mesh([[990, 10, 900, 600], [10, 10, 1290, 60]]), ol = compare(long, await pack(long));
  check(ol.seeds === 0 && ol.farRatio * 990 <= 0.0825, `칸 가장자리의 아주 긴 건물은 한 단계 거칠게(${(ol.farRatio * 99000).toFixed(1)} cm)`);
  const edge = mesh(Array.from({ length: 4000 }, (_, i) => [(i % 80) * 2 - 80 + [-1e-3, 0, 1e-3, 0.019][i % 4], ((i / 80) | 0) * 2 - 50 + [0.02, 1e-3, 0, -0.019][i % 4], 8, 6])), oe = compare(edge, await pack(edge));
  check(oe.seeds === 0, `2 m 칸의 경계에 선 건물도 무늬 씨앗이 그대로(${edge.buildingCount} 채)`);
  const small = mesh(around(400, 1500, 30, 12)), tiles = new Float32Array(256);
  for (let i = 0; i < 36; i++) tiles.set([i * 7, -i * 9, 1.0003, 1], (i % 6 + 8 * ((i / 6) | 0)) * 4);
  small.packed = { tiles }; const ps = await pack(small), os2 = compare(small, ps);
  let kept = true; for (let i = 0; i < 256; i++) if (tiles[i] !== 0 && ps.tiles[i] !== tiles[i]) kept = false;
  check(ok(os2) && kept && [...os2.slots].every((s) => tiles[(s - 1) * 4 + 2] === 0), '미리 만든 타일의 자리는 그대로 두고 빈 자리를 씀');
  const full = mesh(around(30, 900, 20, 9)); full.packed = { tiles: new Float32Array(256).fill(1) };
  check((await pack(full)) === null, '빈 자리가 없으면 float 그대로');
  const tall = mesh([[0, 0, 20, 9]]); tall.positions[1] = 1100; check((await pack(tall)) === null, '범위를 넘는 값이 있으면 float 그대로');
  const join = (a, b) => { const o = { ...a, vertexCount: a.vertexCount + b.vertexCount }; for (const k of ['positions', 'normals', 'groundPos', 'wallCoords', 'styles']) { o[k] = new Float32Array(a[k].length + b[k].length); o[k].set(a[k]); o[k].set(b[k], a[k].length); } return o; };
  const far = mesh(around(500, 20000, 60, 18)), all = join(city, far), again = join(city, far); M.noteHead(all, city);
  const pa = await pack(all), pb = await pack(again);
  check(ok(compare(all, pa)) && Buffer.compare(Buffer.from(pa.ints.buffer), Buffer.from(pb.ints.buffer)) === 0 && Buffer.compare(Buffer.from(pa.bytes.buffer), Buffer.from(pb.bytes.buffer)) === 0, '먼 건물을 이어 붙이면 앞부분은 다시 쓰고, 전부 새로 한 것과 같음');
  T.off = true; check((await pack(mesh(around(9, 900, 20, 9)))) === null, '핵이 없으면 float 그대로');
  console.log(bad ? `실패 ${bad}` : '모두 통과'); process.exit(bad ? 1 : 0);
})();
