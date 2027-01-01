#!/usr/bin/env node
/**
 * 먼 땅 고도 타일(FDM1, dem-far 층):
 *   ① C++(far_dem_bake.h, 커밋된 WASM) ↔ JS(farDemTiles.ts)가 바이트까지 같은지 — 풀기 · 잇기 · 바다 가림판
 *   ② 굽는 쪽(build-far-dem-pmtiles.py)이 만든 실제 타일을 굽는 쪽이 적어 둔 높이대로 푸는지
 *   ③ 깨진 타일은 둘 다 거절하고, 줌 9 를 두 곳이 같이 불러도 한 번만 받고, 못 받으면 null(→ PNG)인지
 * 사용: node tools/precompute/verify-far-dem.js
 */
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib'), crypto = require('crypto');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fdem-')), f = (n) => path.join(dir, n), U = `${ROOT}/src/utils`;
fs.writeFileSync(f('e.ts'), `export * from '${U}/terrain/farDemTiles';\nexport { computeConnectedSeaMask } from '${U}/terrain/demTiles';\nexport { setGeoManifestUrl } from '${U}/geo/geoTileRouter';\nexport { initNativeBakeWasm } from '${ROOT}/modules/native-bake/wasm/wasmAdapter';`);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs');
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', ...['expo', 'react-native', 'expo-modules-core', 'expo-file-system'].map((m) => `--alias:${m}=${stub}`), `--alias:expo-file-system/legacy=${stub}`, '--loader:.cjs=js', '--loader:.png=dataurl', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
let code = fs.readFileSync(f('m.cjs'), 'utf8');
/** off = C++ 없음, native = C++ 결과를 쓴 횟수, tiles = 층의 응답 */
const T = (globalThis.__T = { off: false, native: 0, tiles: null, asked: 0 });
const patch = (re, to) => { if (!re.test(code)) throw new Error(`묶음에서 찾지 못함: ${re}`); code = code.replace(re, to); };
patch(/async function nativeDecodeFarDem\(pack\) \{/, () => 'async function nativeDecodeFarDem(pack) { if (__T.off) return null; const r = await nativeDecode0(pack); if (r) __T.native++; return r; }\nasync function nativeDecode0(pack) {');
patch(/async function customFarDemVersion\([^)]*\) \{/, (m) => `${m} if (__T.tiles) return 'v';`);
patch(/async function fetchCustomFarDemTile\([^)]*\) \{/, (m) => `${m} if (__T.tiles) { __T.asked++; await new Promise((r) => setTimeout(r, 5)); return __T.tiles(...arguments); }`);
fs.writeFileSync(f('m.cjs'), code);
const M = require(f('m.cjs'));

let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
const eq = (a, b) => (!a && !b) || (a && b && Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0);
let seed = 5;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
/** 규격대로 싸기(화소 높이 = q × step/256 m) */
function encode(q, step) {
  const low = Buffer.alloc(65536), esc = [];
  for (let i = 0; i < 65536; i++) {
    const x = i & 255, y = i >> 8, a = x ? q[i - 1] : 0, b = y ? q[i - 256] : 0, c = x && y ? q[i - 257] : 0;
    const p = !y ? a : !x ? b : c >= Math.max(a, b) ? Math.min(a, b) : c <= Math.min(a, b) ? Math.max(a, b) : a + b - c, d = q[i] - p, u = d >= 0 ? 2 * d : -2 * d - 1;
    low[i] = Math.min(u, 255); if (u >= 255) esc.push(u);
  }
  const h = Buffer.alloc(16), e = Buffer.alloc(esc.length * 2);
  h.writeUInt32LE(0x314d4446, 0); h.writeUInt32LE(step, 4); h.writeUInt32LE(esc.length, 8); esc.forEach((v, i) => e.writeUInt16LE(v, i * 2));
  return new Uint8Array(Buffer.concat([h, low, e]));
}
const land = (kind, scale) => { const a = rnd() * 6, b = rnd() * 6; return Int32Array.from({ length: 65536 }, (_, i) => { const x = i & 255, y = i >> 8; return kind === 'noise' ? Math.round((rnd() - 0.4) * 9000 * scale) : Math.round((Math.sin(x / 40 + a) * Math.cos(y / 55 + b) * 700 + Math.sin(x / 7) * 25 - (kind === 'coast' ? 250 : -900)) * scale); }); };
const both = async (tiles, block, sea) => { T.off = false; const n = T.native, c = await M.decodeFarDemBlock(tiles, block, sea ? M.computeConnectedSeaMask : undefined), used = T.native > n; T.off = true; const j = await M.decodeFarDemBlock(tiles, block, sea ? M.computeConnectedSeaMask : undefined); T.off = false; return { c, j, used }; };

(async () => {
  await M.initNativeBakeWasm();
  for (const [name, kind, step, block] of [['산', 'hill', 8192, 1], ['바닷가', 'coast', 64, 3], ['들쭉날쭉(넘친 값 많음)', 'noise', 256, 2], ['바닷가 1 m', 'coast', 256, 3]]) {
    const qs = Array.from({ length: block * block }, () => land(kind, 256 / step)), r = await both(qs.map((q) => encode(q, step)), block, block > 1);
    check(r.used && eq(r.c.rgba, r.j.rgba) && eq(r.c.seaMask, r.j.seaMask), `C++ = JS: ${name} ${block}×${block}`);
    const S = 256 * block; let off = 0;
    for (let i = 0; i < S * S; i++) { const x = i % S, y = (i / S) | 0, q = qs[(y >> 8) * block + (x >> 8)][(y & 255) * 256 + (x & 255)], o = i * 4, p = r.c.rgba; if (p[o] * 65536 + p[o + 1] * 256 + p[o + 2] - 8388608 !== q * step || p[o + 3] !== 255) off++; }
    check(off === 0, `  싼 높이 그대로, 자리도 맞음${block > 1 ? ` (바다 ${(100 * r.c.seaMask.reduce((s, v) => s + (v ? 1 : 0), 0) / (S * S)).toFixed(0)} %)` : ''}`);
  }
  const fx = path.join(__dirname, 'fixtures/far-dem'), want = JSON.parse(fs.readFileSync(path.join(fx, 'expected.json')));
  for (const [name, w] of Object.entries(want)) {
    const r = await both([new Uint8Array(zlib.gunzipSync(fs.readFileSync(path.join(fx, name))))], 1, false);
    check(eq(r.c?.rgba, r.j?.rgba) && crypto.createHash('sha256').update(r.c.rgba).digest('hex') === w.sha256, `구운 타일 ${name}: 굽는 쪽이 적은 높이와 같음`);
  }
  const good = encode(land('noise', 1), 256), cut = (n) => good.slice(0, n), poke = (at, v) => { const g = good.slice(); g[at] = v; return g; };
  const wrong = { '짧음': cut(good.length - 1), '머리만': cut(16), '빈 것': cut(0), '표식 다름': poke(0, 0), '넘친 값 수 다름': poke(8, good[8] ^ 1), '넘친 값 모자람': poke(16 + 65535, good[16 + 65535] === 255 ? 0 : 255), '눈금이 커 범위를 넘음': poke(6, 255) };
  for (const [n, t] of Object.entries(wrong)) { const r = await both([t], 1, false); check(!r.c && !r.j && !r.used, `깨진 타일 거절: ${n}`); }

  const coast = Array.from({ length: 9 }, () => encode(land('coast', 4), 64));
  T.tiles = (z, x, y) => coast[(y - 4) * 3 + x - 1] ?? null;
  const [blk, one] = await Promise.all([M.loadFarDemBlock(9, 1, 4, 3, M.computeConnectedSeaMask), M.loadFarDemTile(9, 2, 5)]);
  const mid = new Uint8Array(262144); for (let y = 0; y < 256; y++) mid.set(blk.rgba.subarray(((256 + y) * 768 + 256) * 4, ((256 + y) * 768 + 512) * 4), y * 1024);
  check(T.asked === 9 && eq(mid, one), `같은 때에 두 곳이 불러도 한 번씩만 받음(${T.asked} 장)`);
  check((await M.loadFarDemBlock(8, 1, 4, 3, M.computeConnectedSeaMask)) === null, '줌 8 은 땅 모양에 쓰지 않음');
  T.tiles = (z, x, y) => (x === 21 && y === 21 ? null : coast[0]);
  check((await M.loadFarDemBlock(9, 20, 20, 3, M.computeConnectedSeaMask)) === null && (await M.loadFarDemTile(9, 21, 21)) === null, '한 장이라도 없으면 null(→ PNG)');
  console.log(bad ? `실패 ${bad}` : '모두 통과'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
