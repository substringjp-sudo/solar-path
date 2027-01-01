#!/usr/bin/env node
/**
 * 가벼운 벡터 지도 타일: 만든 MVT → lite-mvt-tiles 로 줄이기 → C++ 도시 지도. 온전한 타일로 만든 지도와 비교합니다(커밋된 WASM 으로).
 * 땅 · 물 · 도로는 바이트까지 같고, 건물은 줌 14 가 덮는 안쪽은 윤곽 그대로, 바깥은 점지도 오차 안이어야 합니다.
 * 사용: node tools/precompute/verify-lite-mvt.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lite-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs');
fs.writeFileSync(f('e.ts'), `export { nativeRasterizeUrbanMaskFromPbf } from '${ROOT}/modules/native-bake';\nexport { decodeMvtTile } from '${ROOT}/src/utils/buildings/mvtTiles';`);
const bundle = (from, to) => execFileSync('npx', ['esbuild', from, '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${to}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
bundle(f('e.ts'), f('m.cjs')); bundle(path.join(ROOT, 'tools/geo/lite-mvt-tiles.ts'), f('lite.cjs'));
const { nativeRasterizeUrbanMaskFromPbf, decodeMvtTile } = require(f('m.cjs'));

const vi = (v) => { const o = []; while (v > 127) { o.push((v % 128) | 128); v = Math.floor(v / 128); } o.push(v); return Buffer.from(o); };
const by = (no, b) => Buffer.concat([vi(no * 8 + 2), vi(b.length), b]), nu = (no, v) => Buffer.concat([vi(no * 8), vi(v)]), zz = (v) => (v < 0 ? -2 * v - 1 : 2 * v);
/** feats = [종류(2 선 · 3 면), 점들, 속성] */
function layer(name, feats) {
  const keys = [], vals = [], at = (a, k) => (a.includes(k) ? a.indexOf(k) : a.push(k) - 1);
  const fs_ = feats.map(([type, pts, tags]) => {
    let x = 0, y = 0; const g = [];
    pts.forEach(([px, py], i) => { px = Math.round(px); py = Math.round(py); if (i === 0) g.push(9); if (i === 1) g.push(((pts.length - 1) << 3) | 2); g.push(zz(px - x), zz(py - y)); x = px; y = py; });
    if (type === 3) g.push(15);
    return by(2, Buffer.concat([by(2, Buffer.concat(Object.entries(tags).flatMap(([k, v]) => [vi(at(keys, k)), vi(at(vals, v))]))), nu(3, type), by(4, Buffer.concat(g.map(vi)))]));
  });
  return by(3, Buffer.concat([nu(15, 2), by(1, Buffer.from(name)), ...fs_, ...keys.map((k) => by(3, Buffer.from(k))), ...vals.map((v) => by(4, by(1, Buffer.from(v)))), nu(5, 4096)]));
}

const Z = 13, X = 6985, Y = 3172, n = 2 ** Z;
const lon = ((X + 0.5) / n) * 360 - 180, lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (Y + 0.5)) / n))) * 180) / Math.PI;
/** 줌 13 타일 좌표(0~4096)의 건물들. 1 = 약 0.95 m */
const blds = [];
for (let i = 0; i < 48; i++) for (let j = 0; j < 48; j++) {
  const a = (i * 7 + j * 3) * 0.13, w = 14 + ((i * 5 + j) % 5) * 9, h = 12 + ((i + j * 3) % 4) * 8, cx = 44 + i * 85, cy = 44 + j * 85;
  blds.push([[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => [(cx + (x * Math.cos(a) - y * Math.sin(a)) / 2), (cy + (x * Math.sin(a) + y * Math.cos(a)) / 2)]));
}
const ground = [
  layer('landuse', [[3, [[100, 100], [1900, 200], [1500, 1700]], { class: 'commercial', name: '가' }]]), layer('park', [[3, [[2500, 2500], [3500, 2500], [3500, 3300], [2500, 3300]], { class: 'park' }]]),
  layer('transportation', [[2, [[0, 2000], [4096, 2200]], { class: 'primary', network: 'x', oneway: '1' }], [2, [[1000, 0], [1200, 4096]], { class: 'service', brunnel: 'bridge' }]]),
  layer('water', [[3, [[0, 3600], [4096, 3500], [4096, 4096], [0, 4096]], { class: 'river' }]]), layer('place', [[2, [[5, 5], [9, 9]], { name: '이름표' }]]),
];
const full13 = Buffer.concat([...ground, layer('building', blds.map((p) => [3, p, { render_height: '12', id: String(p[0][0]) }]))]);
const quarter = (qx, qy) => layer('building', blds.filter((p) => p.some(([x, y]) => x >= qx * 2048 - 60 && x < qx * 2048 + 2108 && y >= qy * 2048 - 60 && y < qy * 2048 + 2108)).map((p) => [3, p.map(([x, y]) => [(x - qx * 2048) * 2, (y - qy * 2048) * 2]), { render_height: '12' }]));
const lite = (list) => {
  fs.writeFileSync(f('in.bin'), Buffer.concat(list.flatMap(([z, x, y, b]) => [Buffer.from(new Uint32Array([z, x, y, b.length]).buffer), b])));
  execFileSync('node', [f('lite.cjs'), f('in.bin'), f('out.bin')]);
  const b = fs.readFileSync(f('out.bin')), out = [];
  for (let at = 0; at < b.length;) { const [z, x, y, len] = [0, 4, 8, 12].map((k) => b.readUInt32LE(at + k)); out.push([z, x, y, require('zlib').gunzipSync(b.subarray(at + 16, at + 16 + len))]); at += 16 + len; }
  return out;
};
const HALF = 1600, S = 256, P = 1024, B = 512;
async function mask(tiles) {
  const raw = await nativeRasterizeUrbanMaskFromPbf({ size: S, pSize: P, bldSize: B, centerLat: lat, centerLon: lon, halfM: HALF, pHalf: HALF, tiles: tiles.map(([z, x, y, bytes]) => ({ z, x, y, bytes: new Uint8Array(bytes) })) });
  if (!raw) return null;
  let at = 32; const cut = (len) => raw.subarray(at, at += len);
  return { data: cut(S * S), pave: cut(P * P * 2), lamp: cut(P * P), bld: cut(B * B), water: cut(S * S), waterHi: cut(P * P), land: cut(S * S * 4), zone: cut(S * S), foot: new DataView(raw.buffer, raw.byteOffset).getUint32(28, true) };
}
const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
/** 크게 다른 칸의 비율(%). half = 서(0) · 동(1) 반쪽만, 타일 이음새는 뺌 */
const off = (a, b, size, step, side) => { let k = 0, all = 0; for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (side ? x > size * 0.53 : x < size * 0.47) { all++; if (Math.abs(a[(y * size + x) * step] - b[(y * size + x) * step]) > 64) k++; } return (100 * k) / all; };

const gz = (b) => require('zlib').gzipSync(b, { level: 9 }).length;
let bad = 0;
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
(async () => {
  const west = [[14, X * 2, Y * 2, quarter(0, 0)], [14, X * 2, Y * 2 + 1, quarter(0, 1)]];
  const slim = lite([[Z, X, Y, full13], ...west]);
  const a = await mask([[Z, X, Y, full13]]), b = await mask(slim), layers = decodeMvtTile(slim[0][3]);
  check(slim.length === 3 && slim[0][3][0] === 0x7a && !layers.building && !layers.place && layers.transportation.features.length === 2, `건물 · 이름표를 뺌: 압축 뒤 ${gz(full13)} → ${gz(slim[0][3])} 바이트(점지도 포함)`);
  check(JSON.stringify(layers.transportation.features[0].props) === '{"class":"primary","oneway":"1"}' && JSON.stringify(layers.transportation.features[1].rings) === JSON.stringify(decodeMvtTile(full13).transportation.features[1].rings), '쓰는 속성만 남고 선은 그대로');
  check(['lamp', 'water', 'waterHi', 'land', 'zone'].every((k) => same(a[k], b[k])), '땅 · 물 · 가로등 지도는 바이트까지 같음');
  check(b.foot > a.foot * 0.5 && b.foot < a.foot * 0.6, `윤곽 목록은 줌 14 가 덮는 서쪽만: ${a.foot} → ${b.foot}`);
  const inPave = off(a.pave, b.pave, P, 2, 0), outPave = off(a.pave, b.pave, P, 2, 1), inB = off(a.bld, b.bld, B, 1, 0), outB = off(a.bld, b.bld, B, 1, 1);
  check(inPave < 3 && inB < 3, `안쪽(윤곽): 포장 ${inPave.toFixed(1)}% · 덮개 ${inB.toFixed(1)}% 다름`);
  check(outPave < 15 && outB < 12, `바깥(점지도): 포장 ${outPave.toFixed(1)}% · 덮개 ${outB.toFixed(1)}% 다름`);
  const none = await mask([slim[0]]);
  check(none.foot === 0 && off(a.bld, none.bld, B, 1, 0) < 12, '줌 14 를 못 받으면 점지도가 그 자리를 채움');
  let ok = 0;
  for (let i = 0; i < 40; i++) {
    const t = Buffer.from(slim[0][3]), cut = i % 2 ? t.subarray(0, 3 + ((i * 7919) % t.length)) : t;
    if (!(i % 2)) for (let k = 0; k < 6; k++) t[(i * 131 + k * k * 977) % (k < 3 ? 12 : t.length)] ^= 1 << (k + i) % 8;
    await mask([[Z, X, Y, cut], ...slim.slice(1)]).catch(() => null); ok++;
  }
  const again = await mask(slim);
  check(ok === 40 && Object.keys(b).every((k) => (k === 'foot' ? again.foot === b.foot : same(again[k], b[k]))), '깨진 · 잘린 타일 40 가지에도 멈추지 않고, 그 뒤 결과가 같음');
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
