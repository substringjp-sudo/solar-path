#!/usr/bin/env node
/** verify-view-cells.js — 보이는 쪽만 그리기(`utils/terrain/viewCells.ts`): 화면 안의 정점이 빠지지 않는지, 정렬이 삼각형을 잃지 않는지. */
const path = require('path'), os = require('os'), fs = require('fs'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
let bad = 0;
const check = (name, fn) => { try { const m = fn(); console.log(`PASS ${name}${m ? ` — ${m}` : ''}`); } catch (e) { bad++; console.log(`FAIL ${name} — ${String(e.message).split('\n')[0]}`); } };
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cells-')), 'm.cjs');
execFileSync('npx', ['esbuild', `${ROOT}/src/utils/terrain/viewCells.ts`, '--bundle', '--format=cjs', '--platform=node', `--outfile=${out}`, '--log-level=error'], { cwd: ROOT });
const { sortTrianglesByCell, buildingCells, chunkCells, splitCells, cellKeyOf, viewWedge, pushVisibleCells, sortGridBySector, pushVisibleSectors } = require(out);
let seed = 11;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const D = Math.PI / 180;
/** WebGPU 엔진과 같은 축에 기울임(roll)과 세로 치우침을 더한 카메라 */
const camera = () => {
  const az = rnd() * 360 * D, el = (rnd() * 178 - 89) * D, roll = rnd() < 0.5 ? 0 : (rnd() * 180 - 90) * D, ty = Math.tan((4 + rnd() * 116) * D / 2), tx = ty * (0.4 + rnd() * 2), sh = rnd() < 0.5 ? 0 : (rnd() - 0.5) * ty;
  const f = [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)], r0 = [Math.cos(az), 0, Math.sin(az)];
  const u0 = [r0[1] * f[2] - r0[2] * f[1], r0[2] * f[0] - r0[0] * f[2], r0[0] * f[1] - r0[1] * f[0]];
  const r = r0.map((v, i) => v * Math.cos(roll) + u0[i] * Math.sin(roll)), u = u0.map((v, i) => v * Math.cos(roll) - r0[i] * Math.sin(roll));
  return { f, r, u, x: [-tx, tx], y: [-ty + sh, ty + sh], w: viewWedge(r, u, f, -tx, tx, -ty + sh, ty + sh) };
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const seen = (c, p) => { const z = dot(p, c.f); if (z <= 0) return false; const x = dot(p, c.r) / z, y = dot(p, c.u) / z; return x >= c.x[0] && x <= c.x[1] && y >= c.y[0] && y <= c.y[1]; };

// 건물 4천 채(가까울수록 촘촘 · 먼 탑 조금). 정점은 건물마다 6개, 높이는 −20 ~ 300 m.
const blds = Array.from({ length: 4000 }, (_, i) => { const d = i < 40 ? 8000 + rnd() * 12000 : 5 + 4000 * rnd() * rnd(), a = rnd() * 2 * Math.PI; return [Math.sin(a) * d, -Math.cos(a) * d]; }).sort((a, b) => cellKeyOf(...a) - cellKeyOf(...b));
const nV = blds.length * 6, P = new Float32Array(nV * 3), G = new Float32Array(nV * 2);
blds.forEach(([x, z], b) => { for (let k = 0; k < 6; k++) { const v = b * 6 + k; P[3 * v] = x + (rnd() - 0.5) * 40; P[3 * v + 1] = rnd() * 320 - 20; P[3 * v + 2] = z + (rnd() - 0.5) * 40; G[2 * v] = Math.fround(x); G[2 * v + 1] = Math.fround(z); } });
const bCells = buildingCells({ positions: P, groundPos: G, vertexCount: nV });
const idx = Uint32Array.from({ length: nV }, (_, i) => i), sorted = (() => { const it = sortTrianglesByCell(idx, P, 3, 2); for (;;) { const r = it.next(); if (r.done) return r.value; } })();

const sweep = (cells, at) => () => {
  const n = at.length, hit = new Uint8Array(n);
  let drawn = 0, poses = 1500, vis = 0;
  for (let q = 0; q < poses; q++) {
    const c = camera(), ox = (rnd() - 0.5) * 200, oz = (rnd() - 0.5) * 200, o = [];
    pushVisibleCells(cells, c.w, ox, oz, 0, o);
    hit.fill(0);
    for (let i = 0; i < o.length; i += 2) for (let v = o[i]; v < o[i] + o[i + 1]; v++) { assert.equal(hit[v], 0, '같은 정점을 두 번 그림'); hit[v] = 1; drawn++; }
    for (let v = 0; v < n; v++) if (!hit[v]) { const k = at[v]; assert(!seen(c, [P[3 * k] - ox, P[3 * k + 1], P[3 * k + 2] - oz]), '화면 안의 정점이 빠짐'); } else vis++;
  }
  return `카메라 ${poses}개, 평균 ${(100 * drawn / poses / n).toFixed(0)} % 만 그림`;
};
check('건물: 화면 안의 정점은 모두, 한 번씩만', sweep(bCells, idx));
check('가까운 칸을 빼면 그 정점은 그리지 않음', () => {
  const { near, far } = splitCells(bCells, 0, 0, 700), out = new Set(near.flatMap((c) => Array.from({ length: bCells.count[c] }, (_, i) => bCells.start[c] + i)));
  assert(near.length > 1 && far.n + near.length === bCells.n);
  for (let q = 0; q < 300; q++) { const o = []; pushVisibleCells(far, camera().w, 0, 0, 0, o); for (let i = 0; i < o.length; i += 2) for (let v = o[i]; v < o[i] + o[i + 1]; v++) assert(!out.has(v), '빼 둔 칸을 그림'); }
  return `칸 ${bCells.n} 가운데 ${near.length} 뺌`;
});
check('도로(색인): 화면 안의 정점은 모두, 한 번씩만', sweep(sorted.cells, sorted.indices));
check('상판 조각: 화면 안의 정점은 모두, 한 번씩만', sweep(chunkCells((k, axis) => P[k * 3 + axis], 0, nV), idx));
check('정렬해도 삼각형이 그대로', () => { const key = (a) => Array.from({ length: a.length / 3 }, (_, t) => `${a[3 * t]},${a[3 * t + 1]},${a[3 * t + 2]}`).sort().join('|'); assert.equal(key(sorted.indices), key(idx)); });
check('땅 격자: 보이는 방위의 조각은 모두, 한 번씩만', () => {
  const S = 160, R = 20, g = new Uint32Array(S * R * 6), dirOf = (v) => { const a = ((v % S) / S) * 2 * Math.PI, d = 2 * 1.5 ** Math.floor(v / S); return [Math.sin(a) * d, -Math.cos(a) * d]; };
  for (let r = 0, o = 0; r < R; r++) for (let s = 0; s < S; s++) { const a = r * S + s, b = r * S + ((s + 1) % S); for (const v of [a, a + S, b, b, a + S, b + S]) g[o++] = v; }
  const m = sortGridBySector(g, S), tri = (a) => Array.from({ length: a.length / 3 }, (_, t) => a.slice(3 * t, 3 * t + 3).join()).sort().join('|');
  assert.equal(tri(m), tri(g));
  for (let q = 0; q < 1500; q++) {
    const c = camera(), o = [], hit = new Uint8Array(m.length), h = (rnd() - 0.7) * 200;
    pushVisibleSectors(m.length, S, 3, R, c.w, o);
    for (let i = 0; i < o.length; i += 2) for (let v = o[i]; v < o[i] + o[i + 1]; v++) { assert.equal(hit[v], 0, '두 번 그림'); hit[v] = 1; assert(Math.floor(Math.min(...m.slice(v - (v % 6), v - (v % 6) + 6)) / S) >= 3, '고리 밖'); }
    for (let v = 0; v < m.length; v++) if (!hit[v]) { const u = v - (v % 6); if (Math.floor(m[u] / S) < 3) continue; const [x, z] = dirOf(m[v]); assert(!seen(c, [x, h, z]), '화면 안의 정점이 빠짐'); }
  }
});
process.exit(bad ? 1 : 0);
