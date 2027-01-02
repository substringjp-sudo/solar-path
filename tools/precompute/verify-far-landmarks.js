#!/usr/bin/env node
/**
 * 입체로 세울 먼 건물 고르기: C++(far_landmark_bake.h, 커밋된 WASM) ↔ JS(farBuildingsLoad.ts candidatesFromLayer · farLandmarks.ts standsOut)가 같은지,
 * 낮은 집은 세우지 않는지, 세운 건물이 굽은 타일의 윤곽에서 빠지는지(farSame.ts), 깨진 입력을 거르는지 봅니다.
 * 사용: node tools/precompute/verify-far-landmarks.js
 */
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'farm-')), f = (n) => path.join(dir, n);
const stub = path.join(ROOT, 'tools/audit/rn-stub.cjs'), U = `${ROOT}/src/utils/buildings`;
fs.writeFileSync(f('e.ts'), `export { nativeSelectLandmarks } from '${ROOT}/modules/native-bake';\nexport { packLandmarkSelect, unpackLandmarkSelect, selectLandmarksJs } from '${U}/farLandmarks';\nexport { dropSameBuildings } from '${U}/farSame';\nexport { buildHorizonProfile } from '${ROOT}/src/utils/terrain/horizon';\nexport { makeDemSampler } from '${ROOT}/src/utils/terrain/demSampler';`);
execFileSync('npx', ['esbuild', f('e.ts'), '--bundle', '--format=cjs', '--platform=node', '--define:__DEV__=false', `--alias:@=${ROOT}/src`, ...['expo', 'react-native', 'expo-modules-core', 'expo-asset', 'expo-constants'].map((m) => `--alias:${m}=${stub}`), '--loader:.cjs=js', `--outfile=${f('m.cjs')}`, '--log-level=error'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
const M = require(f('m.cjs'));

let seed = 5, bad = 0;
const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; }, pickOf = (a) => a[Math.floor(rnd() * a.length)];
const check = (ok, msg) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); };
const lat0 = 35.6595, lon0 = 139.7005;

// 작은 MVT 만들기
const varint = (v) => { const o = []; v = BigInt(v); do { o.push(Number(v & 127n) | (v > 127n ? 128 : 0)); v >>= 7n; } while (v); return Buffer.from(o); };
const bytes = (n, b) => Buffer.concat([varint((n << 3) | 2), varint(b.length), b]), zz = (n) => (n << 1) ^ (n >> 31);
function value(v) {
  if (typeof v === 'string') return bytes(1, Buffer.from(v));
  if (typeof v === 'boolean') return Buffer.from([7 << 3, v ? 1 : 0]);
  const b = Buffer.alloc(9); b[0] = (3 << 3) | 1; b.writeDoubleLE(v, 1); return b;
}
function mvt(feats, ext) {
  const keys = [], vals = [], kAt = new Map(), vAt = new Map(), id = (l, m, k, v) => { if (!m.has(k)) { m.set(k, l.length); l.push(v); } return m.get(k); };
  const body = feats.map(({ props, rings }) => {
    const tags = [], geom = [];
    for (const [k, v] of Object.entries(props)) if (v !== undefined) tags.push(id(keys, kAt, k, k), id(vals, vAt, typeof v + v, v));
    let x = 0, y = 0;
    for (const r of rings) {
      r.forEach(([px, py], i) => { if (i === 0) geom.push(9); else if (i === 1) geom.push(((r.length - 1) << 3) | 2); geom.push(zz(px - x) >>> 0, zz(py - y) >>> 0); x = px; y = py; });
      geom.push(15);
    }
    return bytes(2, Buffer.concat([bytes(2, Buffer.concat(tags.map(varint))), Buffer.from([3 << 3, 3]), bytes(4, Buffer.concat(geom.map(varint)))]));
  });
  return new Uint8Array(bytes(3, Buffer.concat([bytes(1, Buffer.from('building')), ...body, ...keys.map((k) => bytes(3, Buffer.from(k))), ...vals.map((v) => bytes(4, value(v))), Buffer.from([5 << 3]), varint(ext), Buffer.from([15 << 3, 2])])));
}
const CLS = [undefined, 'yes', 'Apartments', 'office', ' warehouse', 'garage', 'tower', 'temple'], ROOF = [undefined, undefined, 'flat', 'Pyramidal', 'dome', 'gabled'];
function tile(n, ext) {
  return mvt(Array.from({ length: n }, () => {
    const cx = (rnd() * 1.06 - 0.03) * ext, cy = (rnd() * 1.06 - 0.03) * ext, big = rnd() < 0.05, r = ((big ? 60 : 8) + rnd() * (big ? 90 : 30)) * (ext / 4096), k = big && rnd() < 0.5 ? 18 : 4 + Math.floor(rnd() * 5), turn = rnd() * 6, cut = rnd() < 0.05;
    const loop = (q, dir) => Array.from({ length: k }, (_, i) => { const a = turn + (dir * i * 6.2832) / k; return [Math.round(cx + Math.cos(a) * q * (1 + (i % 2) * 0.4)), Math.round(cy + Math.sin(a) * q)]; });
    return {
      rings: [loop(r, 1), ...(cut ? [loop(r * 0.4, -1)] : [])],
      props: {
        render_height: rnd() < 0.1 ? undefined : rnd() < 0.15 ? 5 : rnd() < 0.15 ? 30 + rnd() * 250 : Math.round(3 + rnd() * 26), render_min_height: rnd() < 0.05 ? 12 : rnd() < 0.3 ? 0 : undefined, hide_3d: rnd() < 0.02 ? true : undefined,
        [pickOf(['building', 'class', 'building:part'])]: pickOf(CLS), 'roof:shape': pickOf(ROOF), 'roof:height': pickOf([undefined, 4.5, '6', '3 m']), [pickOf(['roof:direction', 'roof_direction'])]: pickOf([undefined, 120.25, 'NE']), roof_orientation: pickOf([undefined, 'across']),
      },
    };
  }), ext);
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
const NUM = ['lat', 'lon', 'heightM', 'minHeightM', 'halfWidthM', 'majorHalfM', 'axisE', 'axisS', 'areaM2'], TXT = ['roofShape', 'roofHeight', 'roofDirection', 'roofOrientation', 'bClass', 'isComplexShape'];

(async () => {
  const z = 14, n = 2 ** z, x0 = Math.floor(((lon0 + 180) / 360) * n), y0 = Math.floor(((1 - Math.asinh(Math.tan((lat0 * Math.PI) / 180)) / Math.PI) / 2) * n);
  const tiles = [[1, 0, 4096], [2, -1, 4096], [-3, 2, 4096], [0, 5, 8192], [6, -4, 4096], [-12, 3, 4096]].map(([dx, dy, ext]) => ({ tc: { z, x: x0 + dx, y: y0 + dy }, raw: tile(2500, ext) }));
  for (const [name, eyeM, promoteM] of [['길 위의 눈', 35, 6000], ['높은 눈', 650, 9000]]) {
    const profile = M.buildHorizonProfile(sample, eyeM), raw = await M.nativeSelectLandmarks(() => M.packLandmarkSelect(profile, sample.__demNative, lat0, lon0, tiles, promoteM)), got = raw && M.unpackLandmarkSelect(raw, tiles.length);
    if (!got) { check(false, `${name}: C++ 결과 없음`); continue; }
    let total = 0, wrong = 0, max = 0, low = 0, near = 0;
    tiles.forEach(({ tc, raw: r }, i) => {
      const js = M.selectLandmarksJs(profile, sample, lat0, lon0, tc, r, promoteM), c = got[i];
      total += js.length;
      if (js.length !== c.length) { wrong += Math.abs(js.length - c.length) + 1; return; }
      js.forEach((a, k) => {
        const b = c[k], d = Math.max(...NUM.map((q) => Math.abs(a.item[q] - b.item[q])), Math.abs(a.distM - b.distM), Math.abs(a.visibleDeg - b.visibleDeg), ...a.item.ring.map((q, m) => Math.abs(q.lat - b.item.ring[m]?.lat) + Math.abs(q.lon - b.item.ring[m]?.lon)));
        max = Math.max(max, d);
        if (!(d < 1e-6) || a.item.ring.length !== b.item.ring.length || TXT.some((q) => (a.item[q] || undefined) !== (b.item[q] || undefined))) wrong++;
        if (b.item.heightM < 30) { low++; if (b.item.isComplexShape || b.item.areaM2 * b.item.heightM >= 120000) near++; }
      });
    });
    check(!wrong && total > 300, `${name}: 1만 5천 채 가운데 ${total}채, 다른 것 ${wrong}(가장 큰 차이 ${max.toExponential(1)})`);
    check(low > 0 && low === near, `${name}: 30 m 아래로 세운 ${low}채는 모두 모양이 복잡하거나 부피가 큼`);
  }

  // 같은 건물을 굽은 타일의 눈금(자리 ±2 m · 높이 0.1 m · 면적 제곱근 1 m)으로 다시 적은 것은 빠지고, 밑단 · 옆 건물 · 더 높은 탑은 남아야 함
  const tower = (e, s, h, major, area, ring, turn = 0.4) => ({ distM: 0, azDeg: 0, visibleDeg: 1, item: { lat: lat0 - s / 111320, lon: lon0 + e / (111320 * Math.cos((lat0 * Math.PI) / 180)), heightM: h, minHeightM: 0, areaM2: area, majorHalfM: major, halfWidthM: Math.sqrt(area) * 0.52, axisE: Math.cos(turn), axisS: Math.sin(turn), ring: ring ? [{}, {}, {}, {}] : [] } });
  const up = Array.from({ length: 400 }, (_, i) => { const w = 15 + rnd() * 25; return tower(2000 + (i % 20) * 190, (Math.floor(i / 20) - 10) * 190, 30 + rnd() * 200, w, w * 4 * (8 + rnd() * 10), true, rnd() * 3); });
  const again = up.map(({ item: b, ...p }) => ({ ...p, item: { ...b, lat: b.lat + (rnd() - 0.5) * 3.6e-5, lon: b.lon + (rnd() - 0.5) * 4.4e-5, heightM: Math.round(b.heightM * 10) / 10, areaM2: Math.round(Math.sqrt(b.areaM2)) ** 2, ring: [] } }));
  const base = tower(2000, 0, 12, 60, 9000, false), side = tower(2000 + 95, 0, 40, 12, 400, false), top = tower(2000, 0, 400, 10, 300, false), left = M.dropSameBuildings([...up, ...again, base, side, top], lat0, lon0);
  check(left.length === up.length + 3 && [base, side, top].every((p) => left.includes(p)) && up.every((p) => left.includes(p)), `두 번 적힌 ${again.length}채가 모두 빠지고 밑단 · 옆 건물 · 더 높은 탑은 남음(${left.length - up.length}채)`);

  const profile = M.buildHorizonProfile(sample, 60), good = M.packLandmarkSelect(profile, sample.__demNative, lat0, lon0, tiles.slice(0, 2), 6000), ref = Buffer.from(await M.nativeSelectLandmarks(() => good.slice()));
  for (let i = 0; i < 40; i++) {
    const b = good.slice(0, i % 2 ? (i * 7919 * 13) % good.length : good.length);
    if (!(i % 2)) for (let k = 0; k < 30; k++) b[k < 4 ? (i * 977 + k * 131) % 224 : b.length - 1 - ((i * 9973 + k * 7907) % 200000)] ^= 1 << (i + k) % 8;
    await M.nativeSelectLandmarks(() => b);
  }
  check(ref.equals(Buffer.from(await M.nativeSelectLandmarks(() => good.slice()))), '깨진 · 잘린 입력에도 멈추지 않고, 그 뒤 결과가 같음');
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(bad ? 1 : 0);
})();
