#!/usr/bin/env node
/**
 * 먼 건물 타일(FAR2) 풀기 + 보이는 것 고르기: C++(far_select_bake.h, 커밋된 WASM) ↔ JS(far2TileCodec.ts · farLodLoad.ts selectFar2)가 같은지,
 * 깨진 입력을 거르는지, 받은 타일 자리에 지어낸 시가지를 겹쳐 세우지 않는지 봅니다.
 * 사용: node tools/precompute/verify-far-select.js
 */
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fars-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs'), U = `${ROOT}/src/utils/buildings`;
fs.writeFileSync(f('e.ts'), `export { nativeSelectFarBuildings } from '${ROOT}/modules/native-bake';\nexport { selectFar2, packFar2Select, unpackFar2Select } from '${U}/farLodLoad';\nexport { decodeFar2Tile } from '${U}/far2TileCodec';\nexport { packPicks, unpackPick, PICK_REC } from '${U}/farPickPack';\nexport { buildSyntheticFarCityBlocks } from '${U}/farCitySynth';\nexport { buildFarBuildingLights } from '${U}/farBuildingsLoad';\nexport { buildFarLightsAndLampsAsync } from '${U}/farLightsNative';\nexport { buildHorizonProfile } from '${ROOT}/src/utils/terrain/horizon';\nexport { makeDemSampler } from '${ROOT}/src/utils/terrain/demSampler';`);
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
const M = require(f('m.cjs'));

let seed = 11, bad = 0;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
const lat0 = 35.6595, lon0 = 139.7005;
const tx = (lon, z) => ((lon + 180) / 360) * 2 ** z, ty = (lat, z) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z;

/** 굽기(build-far-lod-pmtiles.py)와 같은 바이트 꼴의 지어낸 타일 */
function tile(z, x, y, n, gridN, nLamp, hasMin) {
  const bits = 10, side = 8, cells = gridN ? Array.from({ length: gridN * gridN }, (_, c) => c).filter(() => rnd() < 0.4) : [];
  const head = Buffer.alloc(40);
  head.write('FAR2', 0, 'latin1'); head[4] = 1; head[5] = z; head.writeUInt16LE(hasMin ? 1 : 0, 6);
  head.writeUInt32LE(x, 8); head.writeUInt32LE(y, 12); head.writeUInt32LE(n, 16); head.writeUInt32LE(nLamp, 20); head.writeUInt32LE(cells.length, 24);
  head.writeFloatLE(z === 12 ? 11 : z === 13 ? 6 : 0, 28); head.writeUInt16LE(gridN, 32); head.writeUInt16LE(bits, 34);
  const plane = (k, fn) => Buffer.from(Array.from({ length: k }, fn)), byte = () => Math.floor(rnd() * 256);
  const places = (k) => {
    if (!k) return Buffer.alloc(0);
    const cnt = new Array(side * side).fill(0);
    for (let i = 0; i < k; i++) cnt[Math.floor(rnd() * cnt.length)]++;
    const b = Buffer.alloc(cnt.length * 2);
    cnt.forEach((c, i) => b.writeUInt16LE(c, i * 2));
    return Buffer.concat([b, plane(k, () => Math.floor(rnd() * 128)), plane(k, () => Math.floor(rnd() * 128))]);
  };
  const wide = (v) => [Buffer.from(v.map((a) => a & 255)), Buffer.from(v.map((a) => a >> 8))];
  const hs = Array.from({ length: n }, () => Math.round((rnd() < 0.05 ? 60 + rnd() * 250 : 2 + rnd() * 30) * 10)), on = Buffer.alloc(Math.ceil((gridN * gridN) / 8));
  for (const c of cells) on[c >> 3] |= 1 << (c & 7);
  const k = cells.length;
  return zlib.gzipSync(Buffer.concat([head, places(n), ...wide(hs), ...wide(hs.map(() => Math.round((2 + rnd() * 40) * 4))), plane(n, () => 31 + Math.floor(rnd() * 90)), plane(n, byte), plane(n, () => 5 + Math.floor(rnd() * 60)), plane(n, () => (rnd() < 0.1 ? 1 : 0)),
    ...(hasMin && n ? wide(hs.map((h) => (rnd() < 0.1 ? Math.floor(h * 0.4) : 0))) : []), places(nLamp),
    ...(k ? [on, plane(k, () => 1 + Math.floor(rnd() * 20)), ...wide(cells.map(() => 30 + Math.floor(rnd() * 3000))), plane(k, () => 60 + Math.floor(rnd() * 90)), plane(k, () => 100 + Math.floor(rnd() * 120)), ...[0, 1, 2, 3, 4].map(() => plane(k, byte))] : [])]));
}
function dem(tiles, span, hole) {
  const n = 256 * tiles, rgba = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const e = ((i + 0.5) / 256 - tiles / 2) * span, s = ((j + 0.5) / 256 - tiles / 2) * span, h = 32768 + 30 + 25 * Math.sin(e / 1500) * Math.cos(s / 1300) + (e > 6000 && e < 7000 ? 90 : 0), o = (j * n + i) * 4;
    rgba[o] = h >> 8; rgba[o + 1] = h & 255; rgba[o + 2] = (h * 256) & 255; rgba[o + 3] = hole && e < -9000 ? 0 : 255;
  }
  return { blockTiles: tiles, rawRgba: rgba, tileSpanM: span, observerU: tiles / 2, observerV: tiles / 2 };
}
const fine = M.makeDemSampler({}, dem(2, 3000, false)), far = M.makeDemSampler({}, dem(2, 20000, true));
const sample = Object.assign((e, s) => fine(e, s) ?? far(e, s) ?? null, { __demNative: { fine: fine.__demNative.fine, far: far.__demNative.fine } });

(async () => {
  const x0 = Math.floor(tx(lon0, 12)), y0 = Math.floor(ty(lat0, 12)), fams = [];
  for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1]]) {
    const x = x0 + dx, y = y0 + dy, kids = [];
    for (let i = 0; i < 4; i++) if (rnd() < 0.8) kids.push(tile(13, x * 2 + (i & 1), y * 2 + (i >> 1), 1500, 48, 0, i % 2 === 0));
    for (let i = 0; i < 16; i++) if (rnd() < 0.5) kids.push(tile(14, x * 4 + (i & 3), y * 4 + (i >> 2), 500, 0, 0, false));
    fams.push([tile(12, x, y, 3000, 56, dx ? 900 : 0, true), ...kids]);
  }
  const plain = (raw) => M.decodeFar2Tile(new Uint8Array(zlib.gunzipSync(raw)));
  for (const [name, eyeM, minVisibleDeg] of [['길 위의 눈', 35, 0.1], ['높은 눈', 530, 0.1], ['문턱이 높을 때', 200, 0.4]]) {
    const profile = M.buildHorizonProfile(sample, eyeM, { maxDistM: 30000 }), opts = { outerM: 14000, minVisibleDeg };
    const input = () => M.packFar2Select(profile, sample.__demNative, lat0, lon0, fams, opts);
    const raw = await M.nativeSelectFarBuildings(input), got = raw && M.unpackFar2Select(raw, fams.length);
    if (!got) { check(false, `${name}: C++ 결과 없음`); continue; }
    let n = 0, singles = 0, far = 0, max = 0, wrongN = 0;
    fams.forEach((fam, i) => {
      const [base, ...detail] = fam.map(plain), js = M.packPicks(M.selectFar2(profile, sample, lat0, lon0, { base, detail }, opts)), c = got[i].packed;
      n += js.length / M.PICK_REC;
      if (js.length !== c.length || !got[i].ok || got[i].bad) { wrongN++; return; }
      for (let k = 0; k < js.length; k++) {
        const col = k % M.PICK_REC;
        if (col === 12 && !(js[k] & 1)) singles++;
        if (Object.is(js[k], c[k]) || (Number.isNaN(js[k]) && Number.isNaN(c[k]))) continue;
        const d = Math.abs(js[k] - c[k]); max = Math.max(max, d);
        if (!(d < (col < 2 ? 1e-11 : 1e-6))) far++;
      }
    });
    check(!wrongN && !far && singles > 500 && n - singles > 500, `${name}: 낱채 ${singles} · 뭉치 ${n - singles}, 수가 다른 묶음 ${wrongN}, 다른 값 ${far}(가장 큰 차이 ${max.toExponential(1)})`);
  }

  const profile = M.buildHorizonProfile(sample, 60, { maxDistM: 30000 }), opts = { outerM: 14000, minVisibleDeg: 0.1 };
  const pack = (l) => M.packFar2Select(profile, sample.__demNative, lat0, lon0, l, opts), run = async (l) => { const r = await M.nativeSelectFarBuildings(() => pack(l)); return r && M.unpackFar2Select(r, l.length); };
  const good = await run(fams), lampsJs = plain(fams[1][0]).lamps;
  check(good[1].roadLamps.length === lampsJs.count * 2 && Math.abs(good[1].roadLamps[1] - (((x0 + 1 + lampsJs.fx[0]) / 4096) * 360 - 180)) < 1e-4, `가로등 ${lampsJs.count}개 자리`);
  const broken = await run([[fams[0][0], fams[0][1].subarray(0, 200)], [Buffer.from('nonsense'), fams[1][1]], fams[2]]);
  check(broken[0].ok && broken[0].bad === 1 && !broken[1].ok && broken[1].bad === 1 && Buffer.compare(Buffer.from(broken[2].packed.slice().buffer), Buffer.from(good[2].packed.slice().buffer)) === 0, '못 읽는 장은 세고, 나머지는 그대로');
  const small = pack(fams.slice(0, 1));
  for (let i = 0; i < 40; i++) {
    const x = small.slice(0, i % 2 ? (i * 7919 * 13) % small.length : small.length);
    if (!(i % 2)) for (let k = 0; k < 6; k++) x[(i * 977 + k * 131) % (k < 4 ? 384 : x.length)] ^= 1 << (i + k) % 8;
    await M.nativeSelectFarBuildings(() => x);
  }
  check(Buffer.compare(Buffer.from((await run(fams))[3].packed.slice().buffer), Buffer.from(good[3].packed.slice().buffer)) === 0, '깨진 · 잘린 입력에도 멈추지 않고, 그 뒤 결과가 같음');

  // 지어낸 시가지: 받은 타일 자리에는 세우지 않음
  const tiles = fams.map((fam, i) => ({ key: `far2:12/${x0 + [0, 1, -1, 0, 0, 1][i]}/${y0 + [0, 0, 0, 1, -1, 1][i]}`, picks: [], packed: good[i].packed, bytes: 1 })), keys = new Set(tiles.map((t) => t.key));
  const m = 129, synth = M.buildSyntheticFarCityBlocks(tiles, lat0, lon0, { sample: () => 30, eyeM: 60, ground0: 30, cityField: { patch: new Float32Array(m * m).fill(0.6), n: m, halfKm: 60 } });
  const on = synth.filter((p) => p.distM < 14000 && keys.has(`far2:12/${Math.floor(tx(p.item.lon, 12))}/${Math.floor(ty(p.item.lat, 12))}`)).length;
  check(synth.length > 1000 && on === 0, `채운 시가지 ${synth.length}채 가운데 받은 타일 위 ${on}채`);
  const c = await M.buildFarLightsAndLampsAsync(tiles, lat0, lon0), js = M.buildFarBuildingLights(tiles, lat0, lon0);
  check(c.raw && Math.abs(c.lights.count - js.count) <= 2 && c.lights.silCount === js.silCount, `표로 받은 타일로 만든 불빛 ${c.lights.count} · 윤곽 ${c.lights.silCount}: C++ 와 JS 가 같음`);
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
