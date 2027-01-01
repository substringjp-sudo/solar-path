#!/usr/bin/env node
/**
 * verify-coast.js — 바닷가 고도 맞추기(`coast_bake.h`)가 약속을 지키는지. 앱 · 웹과 같은 통로(C++/WASM)로, 네트워크 · 브라우저 없이.
 *   안벽(3 m)이 지도와 몇 m 어긋난 합성 항구에서
 *   1. 지도의 바다가 땅 위로 오르지 않고, 지도의 땅이 잠기지 않음(경계에서 3 m 넘는 자리)
 *   2. 경계에서 먼 땅 · 높은 강 · 해수면 아래 넓은 평지는 그대로
 *   4. 물과 섞여 낮게 읽힌 물가 칸을 도로 · 건물 바닥이 따라 내려가 물에 잠기지 않음
 *   3. 바다로 이어지는 낮은 강(폭 120 m)에서 수면 높이와 물빛 표시(알파)가 계단 없이 이어짐
 */
const path = require('path'), os = require('os'), fs = require('fs'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
let bad = 0;
const check = (name, fn) => { try { const m = fn(); console.log(`PASS ${name}${m ? ` — ${m}` : ''}`); } catch (e) { bad++; console.log(`FAIL ${name} — ${String(e.message).split('\n')[0]}`); } };
const N = 256, T = 15, C = N / 2, WN = 512, HALF = (N * T) / 2, CELL = (2 * HALF) / WN;
// 비스듬한 해안: 바다 쪽이 +. 기울기 0.3.
const L = Math.hypot(1, 0.3), shore = (e, s) => (s - 0.3 * e - 40) / L;
const river = (e, s) => 15 - Math.abs(e + 600);                       // 폭 30 m, 고도 20 m 땅 위
const polder = (e, s) => e > 300 && e < 900 && s < -500 && s > -1000;  // 해수면 아래 평지(지도는 땅)
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coast-')), entry = path.join(dir, 'e.ts'), out = path.join(dir, 'm.cjs'), stub = path.join(__dirname, 'rn-stub.cjs');
  fs.writeFileSync(entry, `export { nativeFlattenDemPatch } from '${ROOT}/modules/native-bake';\nexport { packRoads } from '${ROOT}/src/utils/terrain/roadGrade';\nexport { ROAD_SOLVE_HEADER } from '${ROOT}/src/utils/buildings/roadSurfaceMesh';\n`);
  execFileSync('npx', ['esbuild', entry, '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:expo=${stub}`, `--alias:react-native=${stub}`, `--alias:expo-modules-core=${stub}`, '--loader:.cjs=js', `--outfile=${out}`, '--log-level=error'], { cwd: process.env.PW_DIR || ROOT });
  const { nativeFlattenDemPatch, packRoads, ROAD_SOLVE_HEADER } = require(out);
  const at = (h, e, s) => { const x = e / T + C - 0.5, y = s / T + C - 0.5, i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, g = (a, b) => h[b * N + a]; return (g(i, j) * (1 - u) + g(i + 1, j) * u) * (1 - v) + (g(i, j + 1) * (1 - u) + g(i + 1, j + 1) * u) * v; };
  /** shiftM: 고도 자료의 안벽이 지도 경계에서 밀린 거리(+ 면 바다 쪽으로 땅이 튀어나옴). */
  const run = async (shiftM, low = null, built = null) => {
    const before = new Float32Array(N * N), rgba = new Uint8Array(N * N * 4), sdf = new Uint8Array(WN * WN);
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
      const e = (i + 0.5 - C) * T, s = (j + 0.5 - C) * T, d = shore(e, s) - shiftM;
      let h = polder(e, s) ? -2 : d > 0 ? Math.max(-4, 3 - d / 5) : 3 + Math.min(17, -d * 0.02);
      if (built) h = Math.max(0, Math.min(3, 1.5 - d * 0.1));   // 30 m 에 걸쳐 바다와 섞인 안벽
      if (low && low(e, s) > 0 && d <= 0) h = Math.min(h, Math.max(0, -d * 0.004));
      const q = Math.round((h + 32768) * 256), k = j * N + i;
      before[k] = q / 256 - 32768; rgba[4 * k] = q >> 16; rgba[4 * k + 1] = (q >> 8) & 255; rgba[4 * k + 2] = q & 255; rgba[4 * k + 3] = 255;
    }
    for (let j = 0; j < WN; j++) for (let i = 0; i < WN; i++) {
      const e = (i + 0.5) * CELL - HALF, s = (j + 0.5) * CELL - HALF, d = Math.max(shore(e, s), low ? low(e, s) : river(e, s)) / CELL;
      sdf[j * WN + i] = Math.max(0, Math.min(255, Math.round((0.5 + d / 5.5) * 255)));
    }
    const r = await nativeFlattenDemPatch({ rgba, n: N, tileSpanM: 256 * T, observerU: C / 256, observerV: C / 256, coverSize: 8, coverHalfM: HALF, coverData: new Uint8Array(64), water: [{ size: WN, halfM: HALF, data: sdf }], footprints: [], pave: null, roads: null , ...built });
    return { before, solid: r.solidRoads, alpha: Float32Array.from(before, (_, k) => r.rgba[4 * k + 3]), after: Float32Array.from(before, (_, k) => r.rgba[4 * k] * 256 + r.rgba[4 * k + 1] + r.rgba[4 * k + 2] / 256 - 32768) };
  };
  const miss = (h) => {
    let hill = 0, flood = 0, n = 0;
    for (let s = -900; s < 900; s += 2) for (let e = -450; e < 280; e += 4) {
      const d = shore(e, s); if (Math.abs(d) < 3 || Math.abs(d) > 60) continue;
      n++; const v = at(h, e, s); if (d > 0 && v > 0) hill++; if (d < 0 && v <= 0) flood++;
    }
    return { hill: hill / n, flood: flood / n };
  };
  const pct = (v) => `${(v * 100).toFixed(1)}%`;
  for (const shift of [0, 12, -25]) {
    const r = await run(shift), a = miss(r.before), b = miss(r.after);
    check(`안벽이 지도와 ${shift} m 어긋남`, () => { assert(b.hill < 0.01 && b.flood < 0.01, `언덕 ${pct(b.hill)} 침수 ${pct(b.flood)}`); return `언덕 ${pct(a.hill)} → ${pct(b.hill)}, 침수 ${pct(a.flood)} → ${pct(b.flood)}`; });
    check('  먼 땅 · 해수면 아래 평지 그대로', () => {
      let m = 0;
      for (let j = 4; j < N - 4; j++) for (let i = 4; i < N - 4; i++) { const e = (i + 0.5 - C) * T, s = (j + 0.5 - C) * T; if (shore(e, s) < -60 && Math.abs(river(e, s) - 15) > 120) m = Math.max(m, Math.abs(r.after[j * N + i] - r.before[j * N + i])); }
      assert(m < 0.02, `${m.toFixed(2)} m 바뀜`);
    });
    check('  강은 바다 높이로 안 내려감', () => { for (let s = -900; s < -400; s += 20) assert(at(r.after, -600, s) > 2, `${s}: ${at(r.after, -600, s)}`); });
  }
  const low = (e, s) => 60 - Math.abs(e), r = await run(0, low);
  const clear = (s) => { const i = Math.round(C - 0.5), j = Math.round(s / T + C - 0.5); return (r.alpha[j * N + i] - 208) / 47; };
  check('강어귀 수면 · 바닥이 계단 없이 이어짐', () => {
    let m = 0;
    for (const e of [-52.5, 0, 52.5]) for (let s = -900; s < -60; s += T) m = Math.max(m, Math.abs(at(r.after, e, s + T) - at(r.after, e, s)) / T);   // 가운데와 물가 칸
    assert(m < 0.06, `기울기 ${(m * 100).toFixed(1)}%`);
    return `가장 가파른 곳 ${(m * 100).toFixed(1)}%`;
  });
  check('  물빛은 강물에서 시작해 바다에서 맑아짐', () => {
    let first = null, prev = 0, jump = 0;
    for (let s = -900; s < 900; s += T) { const v = clear(s); if (v < 0) continue; if (first === null) first = v; jump = Math.max(jump, Math.abs(v - prev)); prev = v; }
    assert(first !== null && first < 0.05, `시작 ${first}`); assert(jump < 0.15, `한 칸에 ${jump.toFixed(2)}`); assert(prev > 0.95, `먼바다 ${prev}`);
    return `시작 ${first.toFixed(2)}, 한 칸 최대 ${jump.toFixed(2)}, 먼바다 ${prev.toFixed(2)}`;
  });
  {
    // 해안을 따라 땅 쪽으로 d m 들어간 줄의 점
    const on = (e, d) => [e, 0.3 * e + 40 + d * L], rows = [-8, -24], box = (e, w) => Float32Array.from([...on(e, -4), ...on(e + w, -4), ...on(e + w, -18), ...on(e, -18)]);
    const roads = packRoads(rows.map((d, i) => ({ pts: Float32Array.from([-400, -200, 0, 200].flatMap((e) => on(e, d))), z: new Float32Array(4).fill(i ? 0.5 : 0.3), widthM: 7, maxGrade: 0.1 })), ROAD_SOLVE_HEADER);
    const footprints = [-380, -330, -280, 40, 90, 140].map((e) => box(e, 40));
    for (const [name, built] of [['도로', { roads }], ['건물', { footprints }], ['도로 + 건물', { roads, footprints }]]) {
      const r = await run(0, null, built), b = miss(r.after);
      check(`섞인 안벽 칸 위의 ${name} — 물에 안 잠김`, () => { assert(b.hill < 0.01 && b.flood < 0.002, `언덕 ${pct(b.hill)} 침수 ${pct(b.flood)}`); return `언덕 ${pct(b.hill)}, 침수 ${pct(b.flood)}`; });
      if (built.roads) check('  낮게 구워진 노면이 마른 땅 높이로', () => { let m = 9; for (let i = 0; i < r.solid.length; i += 4) if (Math.abs(r.solid[i]) < 380) m = Math.min(m, r.solid[i + 2]); assert(m > 1.8, `${m.toFixed(2)} m`); return `가장 낮은 곳 ${m.toFixed(2)} m`; });
      if (built.footprints) check('  건물 터가 마른 땅 높이로', () => { let m = 9; for (const e of [-360, -310, 60, 110]) m = Math.min(m, at(r.after, ...on(e, -11))); assert(m > 1.5, `${m.toFixed(2)} m`); return `가장 낮은 곳 ${m.toFixed(2)} m`; });
    }
  }
  process.exit(bad ? 1 : 0);
})();
