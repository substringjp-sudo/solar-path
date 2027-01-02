#!/usr/bin/env node
/**
 * 먼 건물 불빛 · 윤곽 · 가로등: C++(far_lights_bake.h, 커밋된 WASM) ↔ JS(farBuildingsLoad.ts)가 같은지,
 * 빈 곳을 채우는 시가지를 나눠 만든 것이 한 번에 만든 것과 같은지, 깨진 입력을 거르는지 봅니다.
 * 사용: node tools/precompute/verify-far-lights.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'farl-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs'), U = `${ROOT}/src/utils/buildings`;
fs.writeFileSync(f('e.ts'), `export { makeDemSampler } from '${ROOT}/src/utils/terrain/demSampler';\nexport { nativeBuildFarLights } from '${ROOT}/modules/native-bake';\nexport { stageFarPicks } from '${U}/farStage';\nexport { packFarLights, packSynth, buildFarLightsAndLampsAsync } from '${U}/farLightsNative';\nexport { buildFarBuildingLights, buildFarRoadLamps, unpackFarLightBundle } from '${U}/farBuildingsLoad';\nexport { buildSyntheticFarCityBlocks, buildSyntheticFarCityBlocksAsync } from '${U}/farCitySynth';`);
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
const M = require(f('m.cjs'));

const lat0 = 37.5665, lon0 = 126.978;
let seed = 7;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const ROOFS = [undefined, 'flat', 'Pyramidal', 'cone', 'dome', 'round', 'gabled', 'hipped ', 'skillion'];
/** 높이 · 폭 · 지붕 · 거리 · 뭉치 · 겹친 열쇠를 두루 섞은 타일들 */
function tiles(n, per, clusters) {
  return Array.from({ length: n }, (_, t) => ({
    key: `far1:12/${t}/0`, bytes: 0,
    roadLamps: t % 3 ? Float32Array.from({ length: 401 }, (_, i) => (i % 2 ? lon0 + (rnd() - 0.5) * 0.8 : lat0 + (rnd() - 0.5) * 0.7)) : undefined,
    picks: Array.from({ length: per }, (_, i) => {
      const d = 900 + rnd() ** 2 * 34000, a = rnd() * 6.283, isCluster = clusters && i % 2 === 0, w = 3 + rnd() * 80, turn = rnd() * 3.1416, h = rnd() < 0.2 ? 60 + rnd() * 300 : 3 + rnd() * 50;
      const ring = clusters ? i % 3 : 0;
      return {
        distM: d, azDeg: 0, visibleDeg: Math.round(rnd() * 40) / 10,
        item: {
          lat: lat0 + (Math.cos(a) * d) / 111320, lon: lon0 + (Math.sin(a) * d) / 88200, heightM: h, minHeightM: rnd() < 0.1 ? h * 0.4 : 0,
          ring: !isCluster && rnd() < 0.05 ? [{}, {}, {}, {}] : [], areaM2: Math.round(rnd() * 60) * 50, roofShape: ROOFS[i % ROOFS.length], roofHeight: i % 7 === 0 ? '6.5' : i % 11 === 0 ? 'x' : undefined,
          ...(i % 5 ? { halfWidthM: w, majorHalfM: w * (1 + rnd()), axisE: Math.cos(turn), axisS: Math.sin(turn) } : {}),
          ...(isCluster ? { isCluster: true, clusterRing: ring, clusterKey: i % 10 ? `${ring}:${Math.floor(rnd() * per)}:${i % 4}` : undefined, clusterCover: i % 8 ? rnd() : undefined } : {}),
        },
      };
    }),
  }));
}
let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
/** 다른 값의 수와 가장 큰 차이 */
function diff(a, b) {
  if (!a || !b) return { n: a === b || (!a && !b) ? 0 : Infinity, max: 0 };
  if (a.length !== b.length) return { n: Infinity, max: Infinity };
  let n = 0, max = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) { n++; max = Math.max(max, Math.abs(a[i] - b[i])); }
  return { n, max };
}
const KEYS = ['positions', 'seeds', 'silPositions', 'silSides', 'silIndices'];
async function both(list, synth, name, stage) {
  const js = M.buildFarBuildingLights(list, lat0, lon0, { syntheticBlocks: synth, stage }), jl = M.buildFarRoadLamps(list, lat0, lon0);
  const t0 = performance.now(), input = M.packFarLights(list, lat0, lon0, synth, stage), t1 = performance.now();
  const raw = await M.nativeBuildFarLights(() => input), t2 = performance.now(), c = raw && M.unpackFarLightBundle(raw);
  if (!c) return check(false, `${name}: C++ 결과 없음`);
  const all = [...KEYS.map((k) => diff(js?.[k], c.lights?.[k])), diff(jl, c.lamps)], n = all.reduce((s, d) => s + d.n, 0), max = Math.max(...all.map((d) => d.max)), total = (js?.count ?? 0) * 5 + (js?.silCount ?? 0) * 22;
  check(n <= 4 + total * 1e-5 && max < 1e-5,   // sin · atan2 의 마지막 자리 차이만
     `${name} — 불빛 ${js?.count ?? 0}, 윤곽 ${js?.silCount ?? 0}, 가로등 ${(jl?.length ?? 0) / 2}: 다른 값 ${n}개(최대 ${max}), 옮겨 적기 ${(t1 - t0).toFixed(0)} ms, C++ ${(t2 - t1).toFixed(0)} ms`);
}

(async () => {
  const singles = tiles(6, 700, false), mixed = tiles(12, 900, true);
  await both(singles, [], '낱채만');
  await both(mixed, [], '낱채 + 뭉치(타일을 넘는 같은 칸)');
  await both(tiles(4, 9000, true), [], '뭉치가 링 한도를 넘음');
  {
    // 입체로 세우는 건물이 다른 타일에 낱채로 또 적힌 경우
    const up = mixed.flatMap((t) => t.picks.filter((p) => p.item.ring.length)), again = up.map((p) => ({ ...p, item: { ...p.item, ring: [], lat: p.item.lat + (rnd() - 0.5) * 2e-5, heightM: p.item.heightM + rnd() * 0.5 } }));
    const twice = [...mixed, { key: 'far2:12/0/0', bytes: 0, picks: again }], a = M.buildFarBuildingLights(mixed, lat0, lon0), b = M.buildFarBuildingLights(twice, lat0, lon0);
    check(up.length > 100 && a.count === b.count && a.silCount === b.silCount, `입체로 세운 ${up.length}채가 다른 타일에 또 있어도 윤곽 · 불빛 수가 그대로(${b.silCount})`);
    await both(twice, [], '같은 건물 빼기');
  }
  await both(mixed, [], '낱채 한도를 넘어 칸으로 묶임', { singles: 2000, cells: 900, tall: 300, near: 0, nearM: 0 });
  await both(mixed, [], '가까운 입체 건물이 끝나는 곳부터 셈', { singles: 2000, cells: 900, tall: 300, near: 1500, nearM: 4000 });
  {
    // 건물 수가 늘어도 그리는 수는 한도 안이고, 바닥 면적 합은 그대로(빠뜨리거나 두 번 세지 않음)
    const P = tiles(30, 4000, true).flatMap((t) => t.picks).filter((p) => p.distM < 14000), si = P.filter((p) => !p.item.isCluster), cl = P.filter((p) => p.item.isCluster);
    const limit = { singles: 9000, cells: 7000, tall: 2000, near: 0, nearM: 0 }, r = M.stageFarPicks(si, cl, lat0, lon0, limit), sum = (l) => l.reduce((a, p) => a + Math.max(1, p.item.areaM2), 0);
    const low = r.singles.filter((p) => !p.item.ring.length && p.item.heightM < 30).length;
    check(r.merged.length > 1000 && r.merged.length <= limit.cells && r.singles.length <= limit.singles * 1.15 + limit.tall + si.filter((p) => p.item.ring.length).length, `단계 한도: 낱채 ${si.length} → ${r.singles.length}(낮은 것 ${low}), 묶음 ${r.merged.length}`);
    check(Math.abs(sum([...r.singles, ...r.clusters, ...r.merged]) / sum(P) - 1) < 1e-9, '묶은 뒤에도 바닥 면적 합이 같음');
    const from = (near, nearM) => Math.min(...M.stageFarPicks(si, cl, lat0, lon0, { ...limit, near, nearM }).merged.map((p) => p.distM));
    check(from(0, 4000) > from(9000, 4000) && from(9000, 4000) > from(0, 0), `입체 건물이 멀리까지 놓일수록 묶음이 늦게 시작: ${[from(0, 0), from(9000, 4000), from(0, 4000)].map(Math.round).join(' < ')} m`);
    const few = M.stageFarPicks(si.slice(0, 500), cl, lat0, lon0, limit);
    check(few.merged.length === 0 && few.singles.length === 500 && few.clusters === cl, '건물이 적으면 받은 그대로');
  }
  const many = { key: 'l', bytes: 0, picks: [], roadLamps: Float32Array.from({ length: 260000 }, (_, i) => (i % 2 ? lon0 + 0.05 : lat0 + 0.03)) };
  await both([many], [], '가로등이 한도를 넘고 건물이 없음');

  const m = 129, patch = new Float32Array(m * m).fill(0.6), opt = { sample: (e, s) => 30 + 10 * Math.sin(e / 5000) * Math.cos(s / 7000), eyeM: 60, ground0: 30, cityField: { patch, n: m, halfKm: 60 } };
  const s1 = M.buildSyntheticFarCityBlocks(mixed, lat0, lon0, opt);
  let turns = 0; const beat = setInterval(() => turns++, 0);
  const s2 = await M.buildSyntheticFarCityBlocksAsync(mixed, lat0, lon0, opt);
  clearInterval(beat);
  check(s1.length > 1000 && turns > 1 && JSON.stringify(s1) === JSON.stringify(s2), `채운 시가지 ${s1.length}채: 나눠 만들어도 같고, 사이에 다른 일이 ${turns}번 끼어듦`);
  await both(mixed, s1, '채운 시가지까지');
  const r = await M.buildFarLightsAndLampsAsync(mixed, lat0, lon0, { synthetic: opt });
  check(!!r.raw && diff(r.lights.positions, M.buildFarBuildingLights(mixed, lat0, lon0, { syntheticBlocks: s1 }).positions).n <= 4, '앱이 부르는 함수도 같은 결과(C++ 길)');
  {
    // 채우기까지 C++ 에서: 분포를 배울 만큼 촘촘한 타일 · 산 · 바다 · 도시 구조
    const dem = (tiles, span) => { const n = 256 * tiles, rgba = new Uint8Array(n * n * 4); for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const e = ((i + 0.5) / 256 - tiles / 2) * span, s = ((j + 0.5) / 256 - tiles / 2) * span, h = 32768 + Math.max(-1, 40 + 50 * Math.sin(e / 4000) * Math.cos(s / 3600) + (e > 15000 ? 260 * Math.sin(s / 2500) : 0)), o = (j * n + i) * 4; rgba[o] = h >> 8; rgba[o + 1] = h & 255; rgba[o + 2] = (h * 256) & 255; rgba[o + 3] = e < -24000 ? 0 : 255; } return { blockTiles: tiles, rawRgba: rgba, tileSpanM: span, observerU: tiles / 2, observerV: tiles / 2 }; };
    const fine = M.makeDemSampler({}, dem(2, 4000)), far = M.makeDemSampler({}, dem(2, 34000)), sample = Object.assign((e, s) => fine(e, s) ?? far(e, s) ?? null, { __demNative: { fine: fine.__demNative.fine, far: far.__demNative.fine } });
    const nP = 240, glow = Float32Array.from({ length: nP * nP }, (_, i) => Math.max(0, 1.25 * Math.exp(-(((i % nP) - 125) ** 2 + (Math.floor(i / nP) - 118) ** 2) / 1800))), nS = 500, share = Uint8Array.from({ length: nS * nS }, (_, i) => 60 + 120 * Math.abs(Math.sin(i / 7) * Math.cos(i / 3100)));
    const at = (lat, lon) => { const n = 4096; return [Math.floor(((lon + 180) / 360) * n), Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n)]; };
    const [x0, y0] = at(lat0, lon0), per = new Map();
    const base = tiles(1, 60000, true)[0].picks.filter((p) => p.distM < 15000 && p.item.lat > lat0 - 0.06);
    for (const p of base) { const [x, y] = at(p.item.lat, p.item.lon), k = `far2:12/${x}/${y}`; if (!per.has(k)) per.set(k, { key: k, bytes: 0, picks: [] }); per.get(k).picks.push(p); }
    const learn = [...per.values()], extra = { key: `14/${x0 * 4}/${y0 * 4}`, bytes: 0, picks: mixed[0].picks }, list = [...learn, extra];
    for (const [name, o] of [['촘촘한 도시 구조', { detail: { n: nS, halfKm: 32, share, road: share } }], ['구조 없이, 한도를 넘음', { max: 900 }]]) {
      const opts = { sample, eyeM: 130, ground0: 40, maxBlocks: o.max, cityField: { patch: glow, n: nP, halfKm: 60, detail: o.detail } };
      const t0 = performance.now(), synth = M.buildSyntheticFarCityBlocks(learn, lat0, lon0, opts), t1 = performance.now(), js = M.buildFarBuildingLights(list, lat0, lon0, { syntheticBlocks: synth });
      const pack = M.packSynth(list, learn, opts), t2 = performance.now(), raw = pack && await M.nativeBuildFarLights(() => M.packFarLights(list, lat0, lon0, [], undefined, pack)), ms = performance.now() - t2, c = raw && M.unpackFarLightBundle(raw);
      const gaps = KEYS.map((k) => diff(js[k], c?.lights?.[k])), n = gaps.reduce((s, d) => s + d.n, 0), most = Math.max(...gaps.map((d) => d.max)), tall = synth.filter((b) => b.item.heightM >= 30).length;
      check(synth.length > 500 && (o.max || tall > 20) && n <= 4 + js.silCount * 1e-3 && most < 2e-3, `채우기까지 C++ — ${name}: ${synth.length}채(높은 것 ${tall}), 윤곽 ${js.silCount}, 다른 값 ${n}개(최대 ${most}), JS 채우기 ${(t1 - t0).toFixed(0)} ms, C++ 전부 ${ms.toFixed(0)} ms`);
      const app = await M.buildFarLightsAndLampsAsync(list, lat0, lon0, { synthetic: opts, syntheticSourceTiles: learn });
      check(!!raw && !!app.raw && Buffer.from(app.raw).equals(Buffer.from(raw)), `${name}: 앱이 부르는 함수가 C++ 길을 탐`);
      if (!o.max) for (let i = 0; i < 24; i++) { const x = M.packFarLights(list, lat0, lon0, [], undefined, pack), from = x.length - pack.length; if (i % 2) for (let k = 0; k < 6; k++) x[from + ((i * 977 + k * k * 131) % (k < 3 ? 192 : pack.length))] ^= 1 << (i + k) % 8; await M.nativeBuildFarLights(() => (i % 2 ? x : x.slice(0, from + ((i * 7919 * 31) % pack.length)))); }
      if (!o.max) check(Buffer.from(await M.nativeBuildFarLights(() => M.packFarLights(list, lat0, lon0, [], undefined, pack))).equals(Buffer.from(raw)), '채울 재료가 깨지거나 잘려도 멈추지 않고, 그 뒤 결과가 같음');
    }
    check(M.packSynth(list, learn, { ...opt }) === null && M.packSynth(learn, list, { sample, eyeM: 130, cityField: { patch: glow, n: nP, halfKm: 60 } }) === null, '땅 자료가 함수뿐이거나 목록에 없는 타일에서 배우면 JS 로');
  }
  const none = await M.buildFarLightsAndLampsAsync([], lat0, lon0);
  check(none.lights === null && none.lamps === null, '타일이 없으면 null');

  const good = M.packFarLights(singles, lat0, lon0), first = await M.nativeBuildFarLights(() => good);
  let odd = 0;
  for (let i = 0; i < 40; i++) {
    const x = good.slice(0, i % 2 ? (i * 7919) % good.length : good.length);
    if (!(i % 2)) for (let k = 0; k < 8; k++) x[(i * 977 + k * k * 131) % (k < 4 ? 128 : x.length)] ^= 1 << (i + k) % 8;
    if (i % 2 && (await M.nativeBuildFarLights(() => x))) odd++; else await M.nativeBuildFarLights(() => x);
  }
  check(odd === 0 && Buffer.compare(Buffer.from(first), Buffer.from(await M.nativeBuildFarLights(() => good))) === 0, '깨진 · 잘린 입력에도 멈추지 않고, 그 뒤 결과가 같음');
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
