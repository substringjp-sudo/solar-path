#!/usr/bin/env node
/**
 * 건물 높이 지도: C++(terrain_bake.h rasterizeBuildingHeightRgba, 커밋된 WASM) ↔ JS 가 같은지,
 * 미리 만들어 둔 것(withBuildingHeight)을 한 번만 꺼내 쓰는지, 워커가 밀리거나 실패해도 건물이 늦지 않는지 봅니다.
 * 사용: node tools/precompute/verify-building-height.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bldh-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs');
fs.writeFileSync(f('e.ts'), `export { nativeBuildingHeightTexAsync } from '${ROOT}/modules/native-bake';\nexport { buildBuildingHeightTexture, withBuildingHeight, rasterBuildingHeightJs, BUILDING_HEIGHT_HALF_M, BUILDING_HEIGHT_TEX_SIZE } from '${ROOT}/src/utils/buildings/buildingTiles';`);
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
// 부른 횟수를 세고, 늦거나 실패하는 워커를 흉내 냅니다.
const T = (globalThis.__T = { mode: 'ok', async: 0, sync: 0 });
let code = fs.readFileSync(f('m.cjs'), 'utf8');
for (const [name, add] of [['nativeBuildingHeightTexAsync', "__T.async++; if (__T.mode === 'stuck') return new Promise(() => {}); if (__T.mode === 'fail') return null;"], ['nativeBuildingHeightTexSync', '__T.sync++;']]) {
  const at = new RegExp(`function ${name}\\([^)]*\\) \\{`);
  if (!at.test(code)) throw new Error(`${name} 을 묶음에서 찾지 못함`);
  code = code.replace(at, (m) => m + add);
}
fs.writeFileSync(f('m.cjs'), code);
const M = require(f('m.cjs'));

let seed = 11;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
/** 크기 · 높이 · 오목한 꼴 · 가장자리에 걸친 것 · 빈 고리를 섞은 도시 */
function city(n) {
  const topH = [], start = [0], ring = [];
  for (let i = 0; i < n; i++) {
    const k = i % 50 === 0 ? 2 : 3 + Math.floor(rnd() * 14), r = 3 + rnd() ** 3 * 90, x = (rnd() - 0.5) * 2.2 * M.BUILDING_HEIGHT_HALF_M, z = (rnd() - 0.5) * 2.2 * M.BUILDING_HEIGHT_HALF_M;
    for (let j = 0; j < k; j++) { const a = (j / k) * 6.2832, q = r * (0.4 + 0.6 * rnd()); ring.push(x + Math.cos(a) * q, z + Math.sin(a) * q); }
    start.push(ring.length / 2); topH.push(i % 40 === 0 ? 600 : i % 41 === 0 ? 1 : rnd() * 330);
  }
  const zero = new Float32Array(n);
  return { count: n, cx: zero, cz: zero, rad: zero, botH: zero, topH: Float32Array.from(topH), ringStart: Uint32Array.from(start), ring: Float32Array.from(ring) };
}
let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
const same = (a, b) => !!a && !!b && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.length), Buffer.from(b.buffer, b.byteOffset, b.length)) === 0;

(async () => {
  const H = M.BUILDING_HEIGHT_HALF_M, S = M.BUILDING_HEIGHT_TEX_SIZE;
  for (const n of [1, 300, 20000]) {
    const p = city(n), js = M.rasterBuildingHeightJs(p, H, S), c = await M.nativeBuildingHeightTexAsync(p.count, S, H, p.topH, p.ringStart, p.ring);
    let filled = 0; for (let i = 0; i < js.length; i += 4) if (js[i] || js[i + 1] || js[i + 2]) filled++;
    check(same(js, c) && (n === 1 || filled > 100), `건물 ${n}채: C++ 와 JS 가 바이트까지 같음(채운 칸 ${filled})`);
  }
  const p = city(3000), data = { pick: p }, want = M.rasterBuildingHeightJs(p, H, S);
  const reset = (mode) => { T.mode = mode; T.async = T.sync = 0; };
  const image = () => M.buildBuildingHeightTexture(p).texture.image.data;
  reset('ok');
  const back = await M.withBuildingHeight(data), a = image();
  check(back === data && T.async === 1 && T.sync === 0 && same(a, want), '미리 만든 것을 씀 — 올릴 때 다시 만들지 않음');
  const b = image();
  check(T.sync === 1 && same(b, want), '두 번째에는 새로 만듦(4 MB 를 붙들고 있지 않음)');
  reset('stuck'); const t0 = Date.now(); await M.withBuildingHeight(data); const waited = Date.now() - t0;
  check(waited >= 350 && waited < 900 && same(image(), want) && T.sync === 1, `워커가 밀리면 ${waited} ms 만 기다리고 올리면서 만듦`);
  reset('fail'); await M.withBuildingHeight(data);
  check(same(image(), want) && T.sync === 1, '워커가 실패해도 같은 결과');
  reset('ok');
  check((await M.withBuildingHeight(null)) === null && (await M.withBuildingHeight({})) !== null && T.async === 0, '건물이 없으면 그냥 지나감');
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
