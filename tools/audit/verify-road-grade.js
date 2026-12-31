#!/usr/bin/env node
/**
 * verify-road-grade.js — 도로 다듬기(`utils/terrain/roadGrade.ts`)가 약속을 지키는지. 네트워크 · 브라우저 없이.
 *   1. 앞뒤: 다듬은 노면을 따라 잰 기울기가 도로 종류의 한계를 넘지 않음(봉우리 · 구덩이 · 가파른 산비탈)
 *   2. 좌우: 노면 폭 안 높이 차가 작음(산허리 길)
 *   3. 옆 땅은 비탈 한계 안 · 물 칸은 도로가 아니면 그대로 · 평평한 땅과 먼 땅은 그대로
 *   4. 교차로 · 나란한 차도의 높이가 이어짐 · 5. 도로 면(노면이 땅 위로 · 메시가 푼 높이를 따름) · 6. 굽기가 정한 높이는 그대로
 */
const path = require('path'), os = require('os'), fs = require('fs'), assert = require('assert');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..');
let bad = 0;
const check = async (name, fn) => { try { const m = await fn(); console.log(`PASS ${name}${m ? ` — ${m}` : ''}`); } catch (e) { bad++; console.log(`FAIL ${name} — ${String(e.message).split('\n')[0]}`); } };
const N = 256, T = 15, C = N / 2;
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'road-')), entry = path.join(dir, 'e.ts'), out = path.join(dir, 'm.cjs'), stub = path.join(__dirname, 'rn-stub.cjs');
  fs.writeFileSync(entry, `export { nativeFlattenDemPatch } from '${ROOT}/modules/native-bake';\nexport { packRoads, ROAD_MAX_GRADE } from '${ROOT}/src/utils/terrain/roadGrade';\nexport { ROAD_SOLVE_HEADER, ROAD_FLOATS, ROAD_DRAPE_T, ROAD_DRAPE_BASE } from '${ROOT}/src/utils/buildings/roadSurfaceMesh';\nexport { unpackRoadVerts } from '${ROOT}/src/utils/buildings/meshVerts';\nexport { buildRoadMesh } from '${ROOT}/src/utils/buildings/roadMesh';\nexport { mergeSidePortals } from '${ROOT}/src/utils/buildings/bridgeDecks';\nexport { buildDeckRibbons } from '${ROOT}/src/utils/buildings/deckRibbons';\nexport { laneField, LANES_OF_FIELD } from '${ROOT}/src/utils/buildings/roadLampAlign';`);
  execFileSync('npx', ['esbuild', entry, '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:expo=${stub}`, `--alias:react-native=${stub}`, `--alias:expo-modules-core=${stub}`, '--loader:.cjs=js', `--outfile=${out}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit' });
  const { nativeFlattenDemPatch, packRoads, ROAD_MAX_GRADE, ROAD_SOLVE_HEADER, ROAD_FLOATS, ROAD_DRAPE_T, ROAD_DRAPE_BASE, buildRoadMesh, unpackRoadVerts, mergeSidePortals, buildDeckRibbons, laneField, LANES_OF_FIELD } = require(out);
  const floats = (m) => ({ ...m, vertices: unpackRoadVerts(m.vertices) });
  /** 앱 · 웹과 같은 통로(C++/WASM)로. water 는 칸마다 0/1. */
  const gradeRoads = async (h, roads, water, head) => {
    const rgba = new Uint8Array(N * N * 4);
    h.forEach((v, k) => { const q = Math.round((v + 32768) * 256); rgba[4 * k] = q >> 16; rgba[4 * k + 1] = (q >> 8) & 255; rgba[4 * k + 2] = q & 255; rgba[4 * k + 3] = 255; });
    const half = (N * T) / 2;
    const r = await nativeFlattenDemPatch({ rgba, n: N, tileSpanM: 256 * T, observerU: C / 256, observerV: C / 256, coverSize: 8, coverHalfM: half, coverData: new Uint8Array(64), water: water ? [{ size: N, halfM: half, data: water.map((v) => v * 255) }] : [], roads: packRoads(roads, head) });
    return { heights: Float32Array.from(h, (_, k) => r.rgba[4 * k] * 256 + r.rgba[4 * k + 1] + r.rgba[4 * k + 2] / 256 - 32768), stats: r.stats, solid: r.solidRoads };
  };
  const grid = (f) => { const h = new Float32Array(N * N); for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) h[y * N + x] = f((x + 0.5 - C) * T, (y + 0.5 - C) * T); return h; };
  const at = (h, e, s) => { const x = e / T + C - 0.5, y = s / T + C - 0.5, i = Math.floor(x), j = Math.floor(y), u = x - i, v = y - j, g = (a, b) => h[b * N + a]; return (g(i, j) * (1 - u) + g(i + 1, j) * u) * (1 - v) + (g(i, j + 1) * (1 - u) + g(i + 1, j + 1) * u) * v; };
  const road = (pts, widthM, maxGrade) => ({ pts: Float32Array.from(pts), widthM, maxGrade });
  /** 노면 가운데 · 양 끝을 따라 30 m 간격 기울기, 그리고 폭 안 좌우 기울기 */
  const measure = (h, [ax, ay, bx, by], w) => {
    const L = Math.hypot(bx - ax, by - ay), ux = (bx - ax) / L, uy = (by - ay) / L; let along = 0, across = 0;
    for (let d = 30; d < L - 60; d += 5) {
      for (const o of [-w / 2, 0, w / 2]) { const p = (q) => at(h, ax + ux * q - uy * o, ay + uy * q + ux * o); along = Math.max(along, Math.abs(p(d + 30) - p(d)) / 30); }
      const l = at(h, ax + ux * d - uy * w / 2, ay + uy * d + ux * w / 2), r = at(h, ax + ux * d + uy * w / 2, ay + uy * d - ux * w / 2);
      across = Math.max(across, Math.abs(l - r) / w);
    }
    return { along, across };
  };
  const seg = [-900, -210, 800, 330];
  const scenes = {
    '칸 하나짜리 봉우리 · 구덩이': (e, s) => 10 + (Math.abs(e % 200) < 9 ? 18 : 0) - (Math.abs((e + 90) % 310) < 9 ? 9 : 0),
    '넓은 언덕(폭 300 m, 60 m)': (e, s) => 60 * Math.exp(-((e / 150) ** 2)),
    '산허리(좌우 35 % 비탈)': (e, s) => 100 + 0.35 * s,
    '거친 땅': (e, s) => 40 + 12 * Math.sin(e / 47) * Math.cos(s / 39) + 8 * Math.sin(e / 21 + s / 33),
  };
  for (const [name, f] of Object.entries(scenes)) for (const cls of ['motorway', 'secondary', 'minor']) {
    const w = { motorway: 24, secondary: 12, minor: 7 }[cls], g = ROAD_MAX_GRADE[cls], h = grid(f);
    await check(`${name} · ${cls}`, async () => {
      const r = await gradeRoads(h, [road(seg, w, g)]), a = measure(h, seg, w), b = measure(r.heights, seg, w);
      const line = `앞뒤 ${(a.along * 100).toFixed(0)} → ${(b.along * 100).toFixed(1)} % (한계 ${g * 100}), 좌우 ${(a.across * 100).toFixed(0)} → ${(b.across * 100).toFixed(1)} %`;
      assert(b.along <= g * 1.05 + 0.003, line); assert(b.across <= 0.04, line); return line;
    });
  }
  await check('평평한 땅은 그대로', async () => { const h = grid((e) => 5 + 0.001 * e), r = await gradeRoads(h, [road(seg, 16, 0.08)]); assert(r.stats.maxDropM < 0.05 && r.stats.maxRaiseM < 0.05, JSON.stringify(r.stats)); });
  await check('먼 땅은 그대로 · 옆 땅 비탈', async () => {
    const h = grid(scenes['산허리(좌우 35 % 비탈)']), r = await gradeRoads(h, [road([-900, 0, 900, 0], 16, 0.08)]);
    for (let y = 0; y < N; y++) for (let x = 20; x < N - 20; x++) if (Math.abs((y + 0.5 - C) * T) > 90) assert(r.heights[y * N + x] === h[y * N + x], `${x},${y}`);
    for (let y = 40; y < N - 40; y++) assert(Math.abs(r.heights[(y + 1) * N + 80] - r.heights[y * N + 80]) <= T * 1.01, `비탈 ${y}`);
  });
  await check('물가 도로도 다듬고 물 칸은 그대로', async () => {
    const f = (e, s) => (s > 30 ? 2 : 11 + (Math.abs(e % 260) < 9 ? 18 : 0)), h = grid(f), water = new Uint8Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if ((y + 0.5 - C) * T > 30) water[y * N + x] = 1;
    const ln = [-900, 8, 900, 8], r = await gradeRoads(h, [road(ln, 20, 0.06)], water), b = measure(r.heights, ln, 20);
    assert(b.along <= 0.065 && b.across <= 0.04, JSON.stringify(b));
    for (let y = 0; y < N; y++) if ((y + 0.5 - C) * T > 60) for (let x = 0; x < N; x++) assert(r.heights[y * N + x] === h[y * N + x]);
    const e = at(r.heights, 100, 8); assert(e > 9 && e < 14, `노면 ${e}`); return `노면 ${e.toFixed(1)} m(둑 11 · 물 2)`;
  });
  await check('교차로 · 나란한 차도', async () => {
    const h = grid(scenes['거친 땅']), A = [-800, 5, 800, 5], B = [7, -800, 7, 800], P = [-800, 25, 800, 25];
    const r = await gradeRoads(h, [road(A, 16, 0.08), road(B, 10, 0.12), road(P, 16, 0.08)]);
    const a = measure(r.heights, A, 16), b = measure(r.heights, B, 10), x = Math.max(...Array.from({ length: 100 }, (_, i) => Math.abs(at(r.heights, -500 + i * 10, 5) - at(r.heights, -500 + i * 10, 25))));
    assert(a.along < 0.09 && b.along < 0.13 && x < 1, JSON.stringify({ a, b, x })); return `두 차도 높이 차 최대 ${x.toFixed(2)} m`;
  });
  await check('다리(물 위)는 새기지 않음', async () => {
    const h = grid((e) => (Math.abs(e) < 300 ? 2 : 12)), water = new Uint8Array(N * N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (Math.abs((x + 0.5 - C) * T) < 300) water[y * N + x] = 1;
    const r = await gradeRoads(h, [{ ...road([-900, 0, 900, 0], 16, 0.08), bridge: true }], water); assert(at(r.heights, 0, 0) === 2); assert(Math.abs(at(r.heights, -450, 0) - 12) < 0.5);
  });
  await check('강변을 따라 물에 걸친 다리는 둑길로 이음', async () => {
    const h = grid((e, s) => (s > 20 ? 2 : 11)), water = new Uint8Array(N * N), ln = [-900, 10, 900, 40];
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if ((y + 0.5 - C) * T > 20) water[y * N + x] = 1;
    const r = await gradeRoads(h, [{ ...road(ln, 20, 0.08), bridge: true }], water, ROAD_SOLVE_HEADER), v = r.solid;
    let lo = 1e9, steep = 0;
    for (let o = 0; o + 8 <= v.length; o += 4) { lo = Math.min(lo, v[o + 2]); const l = Math.hypot(v[o + 4] - v[o], v[o + 5] - v[o + 1]); if (v[o + 3] > 0 && l > 1) steep = Math.max(steep, Math.abs(v[o + 6] - v[o + 2]) / l); }
    const reach = Math.max(...Array.from(v).filter((_, k) => k % 4 === 0));
    assert(lo > 9 && steep <= 0.085 && reach > 880, JSON.stringify({ lo, steep, reach })); assert(at(r.heights, 700, 60) < 2.01, '물 칸이 바뀜'); return `노면 ${lo.toFixed(1)} m 이상`;
  });
  await check('도로 면: 노면 밑 땅은 노면보다 낮고, 먼 땅은 그대로', async () => {
    const h = grid(scenes['거친 땅']), roads = [road([-800, 5, 800, 5], 16, 0.08), road([7, -800, 7, 800], 10, 0.12)];
    const plain = await gradeRoads(h, roads), r = await gradeRoads(h, roads, undefined, ROAD_SOLVE_HEADER), v = r.solid;
    assert(!plain.solid, '끄면 노면 줄이 없어야 함'); assert(v && v.length > 400 && v.every(Number.isFinite), '노면 줄');
    let over = -Infinity, ends = 0, steep = 0;
    for (let o = 0; o + 8 <= v.length; o += 4) {
      if (v[o + 3] < 0) { ends++; continue; }
      const ex = v[o + 4] - v[o], ey = v[o + 5] - v[o + 1], l = Math.hypot(ex, ey), w = v[o + 3]; if (l < 1) continue;
      steep = Math.max(steep, Math.abs(v[o + 6] - v[o + 2]) / l);
      for (const t of [0, 0.5, 1]) for (const c of [-1, -0.5, 0, 0.5, 1]) {
        const e = v[o] + ex * t - (ey / l) * w * c, s = v[o + 1] + ey * t + (ex / l) * w * c;
        if (Math.abs(e) < 1900 && Math.abs(s) < 1900) over = Math.max(over, at(r.heights, e, s) - (v[o + 2] + (v[o + 6] - v[o + 2]) * t));
      }
    }
    assert(over < 0, `땅이 노면보다 ${over.toFixed(2)} m 높음`); assert(steep <= 0.13, `기울기 ${steep}`);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const e = (x + 0.5 - C) * T, s = (y + 0.5 - C) * T; if (Math.min(Math.abs(e), Math.abs(s)) > 60) assert(r.heights[y * N + x] === plain.heights[y * N + x], `${x},${y}`); }
    const edge = (r, cls) => ({ pts: [0, 2].map((k) => ({ x: r.pts[k], z: r.pts[k + 1] })), widthM: r.widthM, cls, noSidewalk: false, oneway: false, bridge: false, ramp: false, lanes: 2, snapM: 0.5 });
    const m = floats(buildRoadMesh({ lat: 37.5, lon: 127, ground: [edge(roads[0], 'primary'), edge(roads[1], 'minor')], decks: [], far: null, complete: true }, v)), nv = m.vertices.length / ROAD_FLOATS;
    assert(m.vertices.every(Number.isFinite) && m.indices.every((i) => i < nv), '메시');
    // 교차로 밖의 윗면 정점은 푼 노면 높이 + 보도 턱 안
    let off = 0, seen = 0;
    for (let i = 0; i < m.vertices.length; i += ROAD_FLOATS) {
      const e = m.vertices[i], n = m.vertices[i + 1], z = m.vertices[i + 2];
      if (z < ROAD_DRAPE_T || (Math.floor(m.vertices[i + 7]) & 1) === 0 || Math.abs(n - 5) > 8 || Math.abs(e) > 700 || Math.abs(e) < 60) continue;
      let k = 0, best = 1e9;
      for (let o = 0; o + 8 <= v.length; o += 4) if (v[o + 3] > 0 && Math.abs(v[o + 1] - 5) < 0.5 && v[o] <= e && v[o + 4] >= e && e - v[o] < best) { best = e - v[o]; k = o; }
      const t = (e - v[k]) / Math.max(1e-3, v[k + 4] - v[k]); off = Math.max(off, Math.abs(z - (v[k + 2] + (v[k + 6] - v[k + 2]) * t))); seen++;
    }
    assert(seen > 50 && off < 0.3, `메시가 푼 노면과 ${off.toFixed(2)} m 다름(${seen}점)`); return `땅 - 노면 최대 ${over.toFixed(2)} m, 삼각형 ${m.indices.length / 3}`;
  });
  await check('높이를 푼 길과 땅에 붙인 길이 만나도 노면이 솟거나 꺼지지 않음', () => {
    const edge = (pts, cls) => ({ pts, widthM: 14, cls, noSidewalk: false, oneway: false, bridge: false, ramp: false, lanes: 2, snapM: 0.5 });
    // 동서 길의 서쪽 절반만 높이 25 m 를 앎. 동쪽 절반과 남북 길은 땅에 붙음
    const rows = Float32Array.from([-60, -40, -20, 0].flatMap((e, k) => [e, 5, 25, k === 3 ? -7 : 7]));
    const m = floats(buildRoadMesh({ lat: 35.66, lon: 139.7, ground: [edge([{ x: -60, z: 5 }, { x: 60, z: 5 }], 'primary'), edge([{ x: 30, z: -60 }, { x: 30, z: 60 }], 'minor')], decks: [], far: null, complete: true }, rows));
    let set = 0, drape = 0, lo = Infinity, hi = -Infinity;
    for (let i = 0; i < m.vertices.length; i += ROAD_FLOATS) {
      const y = m.vertices[i + 2], up = y < ROAD_DRAPE_T ? y - ROAD_DRAPE_BASE : y - 25;
      if (y < ROAD_DRAPE_T) drape++; else set++;
      lo = Math.min(lo, up); hi = Math.max(hi, up);
    }
    assert(set > 50 && drape > 50, `두 방식이 다 있어야 함 ${set} · ${drape}`); assert(lo > -12.5 && hi < 0.5, `노면에서 ${lo.toFixed(0)} ~ ${hi.toFixed(0)} m 벗어남`);
    return `노면에서 ${lo.toFixed(1)} ~ ${hi.toFixed(1)} m`;
  });
  await check('굽기가 정한 높이는 그대로 · 상판을 뚫는 땅만 깎음', async () => {
    const h = grid(scenes['거친 땅']), zs = (e) => 40 + 0.03 * e, L = [];
    for (let e = -800; e <= 800; e += 100) L.push(e);
    const line = (s, z, only) => ({ ...road(L.flatMap((e) => [e, s]), 16, 1), z: Float32Array.from(L, z), only });
    const r = await gradeRoads(h, [line(5, zs), line(400, () => 45, 'cut'), line(-400, zs, 'land')], undefined, ROAD_SOLVE_HEADER), v = r.solid;
    let off = 0, n = 0;
    for (let o = 0; o < v.length; o += 4) { n++; assert(Math.abs(v[o + 1] - 5) < 1, `그리지 않을 줄이 나옴 ${v[o + 1]}`); off = Math.max(off, Math.abs(v[o + 2] - zs(v[o]))); }
    assert(n > 100 && off < 0.01, `노면 높이가 ${off.toFixed(2)} m 달라짐(${n}점)`);
    let over = -Infinity, raised = 0, land = 0;
    for (let e = -780; e <= 780; e += 5) {
      for (const w of [-8, 0, 8]) over = Math.max(over, at(r.heights, e, 5 + w) - zs(e), at(r.heights, e, 400 + w) - 45);
      raised = Math.max(raised, at(r.heights, e, 400) - at(h, e, 400)); land = Math.max(land, Math.abs(at(r.heights, e, -400) - zs(e)));
    }
    assert(over < 0, `땅이 노면보다 ${over.toFixed(2)} m 높음`); assert(raised < 0.01, `상판 밑을 ${raised.toFixed(2)} m 돋움`); assert(land < 1, `지하차도 둘레 땅이 ${land.toFixed(2)} m 어긋남`);
    return `높이 차 ${off.toFixed(3)} m, 땅 - 노면 최대 ${over.toFixed(2)} m, 지하차도 둘레 ${land.toFixed(2)} m`;
  });
  await check('나란한 터널 입구는 하나로 · 떨어진 입구와 마주 보는 입구는 그대로', () => {
    const p = (x, z, dz, absElevM, widthM = 10) => ({ x, z, dx: 0, dz, widthM, absElevM });
    const [m, ...rest] = mergeSidePortals([p(0, 0, 1, 20), p(11, 3, 1, 20.5), p(22, 0, 1, 20)]);
    assert(rest.length === 0 && Math.abs(m.x - 11) < 0.01 && Math.abs(m.widthM - 32) < 0.01 && Math.abs(m.z - 3) < 0.01, `세 입구 → ${rest.length + 1}개, 가운데 ${m.x} 폭 ${m.widthM}`);
    assert(mergeSidePortals([p(0, 0, 1, 20), p(20, 0, 1, 20)]).length === 2, '떨어진 입구를 합침');
    assert(mergeSidePortals([p(0, 0, 1, 20), p(5, 0, -1, 20)]).length === 2, '마주 보는 입구를 합침');
    assert(mergeSidePortals([p(0, 0, 1, 20), p(11, 0, 1, 26)]).length === 2, '높이가 다른 입구를 합침');
  });
  await check('넓은 차도에 묻힌 길은 보도 · 난간도 없음 · 차로 수는 8까지 그대로 셰이더로 감', () => {
    const xs = Array.from({ length: 11 }, (_, k) => k * 10);
    const deck = (z, widthM) => ({ pts: xs.map((x) => ({ x, z })), t: xs.map((x) => x / 100), widthM, noSidewalk: false, lifts: xs.map(() => 7), absElevM: xs.map(() => 20) });
    // 노량진 현충로: 폭 27 m 다리 안쪽 6 m 옆에 폭 10.8 m 길. 차도(11.4 m)는 묻히고 보도(14.9 m)만 삐져나오던 자리
    const bare = (z) => buildDeckRibbons([deck(0, 27), deck(z, 10.8)], () => true, () => [0, 0])[1].buried.reduce((a, b) => a + b, 0) / 10;
    assert(bare(6) === 1, `묻힌 길이 ${bare(6)} 만 숨음`); assert(bare(12) === 0, '걸쳐 있는 길까지 숨김');
    const back = [2, 3, 4, 5, 6, 7, 8].map((n) => { const v = laneField(n); assert(v >= 0 && v < 8, `3비트를 넘음 ${v}`); return Function(`return ${LANES_OF_FIELD.glsl(String(v)).replace('abs', 'Math.abs')}`)(); });
    assert(back.join() === '2,3,4,5,6,7,8', `차로 수가 바뀜 ${back}`); assert(laneField(1) === 0, '1차로에 차선이 생김');
  });
  await check('같은 높이의 땅 도로 위에는 난간을 세우지 않음 · 아래로 지나는 길 위에는 세움', () => {
    const xs = Array.from({ length: 11 }, (_, k) => k * 10), line = (z) => xs.map((x) => ({ x, z }));
    const deck = { pts: line(0), t: xs.map((x) => x / 100), widthM: 6, noSidewalk: true, lifts: xs.map(() => 1), absElevM: xs.map(() => 20) };
    const open = (z, y) => { const r = buildDeckRibbons([deck], () => true, () => [0, 0], [{ pts: line(z), elevM: xs.map(() => y), widthM: 20 }])[0]; return [0, 1].map((q) => r.open[q].reduce((a, b) => a + b, 0) / (r.n - 1)); };
    const side = open(11, 20), gore = open(14.5, 20), far = open(17, 20), below = open(11, 15);
    assert(Math.max(...side) > 0.95 && Math.min(...side) === 0, `붙은 길 쪽만 열려야 함 ${side}`);
    assert(Math.max(...gore) > 0.95, `좁은 틈이 메워지지 않음 ${gore}`);
    assert(Math.max(...far) === 0 && Math.max(...below) === 0, `떨어진 길 ${far} · 아래 길 ${below} 때문에 난간이 사라짐`);
  });
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
