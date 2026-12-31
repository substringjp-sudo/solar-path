/**
 * pack-road-tiles.ts — 도로 타일(RDN1)을 `RDC1` 로 다시 쌉니다. 규격과 싸는 코드는 앱의 `src/utils/terrain/roadTilePack.ts`.
 * `tools/geo/build-roadpack-pmtiles.py` 가 묶어서 돌립니다. 싼 것을 다시 풀어 원본과 견주고, 다르면 실패합니다.
 *
 * 사용: node <묶은 파일> <입력> <출력> — 둘 다 타일마다 u32 [z, x, y, 길이] + 바이트(출력은 gzip)
 */
import fs from 'node:fs';
import { gzipSync } from 'node:zlib';

import { decodeRdn1Tile, type Rdn1TileData } from '@/utils/terrain/rdn1TileCodec';
import { decodeRoadTile, encodeRoadPack } from '@/utils/terrain/roadTilePack';

/** 다시 푼 것이 원본과 같은가: 자리는 눈금 안, 나머지는 그대로. 가장 크게 옮겨진 거리(m)를 돌려줌 */
function compare(a: Rdn1TileData, b: Rdn1TileData): number {
  const kx = 111320 * Math.cos((a.tileLat * Math.PI) / 180);
  let worst = 0;
  const pts = (p: Rdn1TileData['edges'][number]['pts'], q: typeof p) => p.length === q.length && p.every((v, k) => {
    worst = Math.max(worst, Math.hypot((v[1] - q[k][1]) * kx, (v[0] - q[k][0]) * 111320));
    return v[2] === null ? q[k][2] === null : q[k][2] !== null && Math.abs(v[2] - q[k][2]!) < 1e-6;
  });
  const near = (p?: number[], q?: number[]) => (p ?? []).length === (q ?? []).length && (p ?? []).every((v, k) => Math.abs(v - q![k]) < 1e-6);
  const same = a.zoom === b.zoom && a.hasZ === b.hasZ && a.roadZ === b.roadZ && a.edges.length === b.edges.length && a.propLines?.length === b.propLines?.length && a.propPoints?.length === b.propPoints?.length
    && a.edges.every((e, i) => {
      const f = b.edges[i];
      return (['cls', 'bridge', 'tunnel', 'ramp', 'noSidewalk', 'bakedDeck', 'oneway', 'lanes', 'layer', 'bridgeStruct'] as const).every((k) => e[k] === f[k])
        && Math.abs(e.widthM - f.widthM) < 1e-6 && String(e.plainEnds) === String(f.plainEnds) && pts(e.pts, f.pts) && (!e.bakedDeck || (near(e.lifts, f.lifts) && near(e.banksDeg, f.banksDeg)));
    })
    && (a.propLines ?? []).every((l, i) => { const m = b.propLines![i]; return l.kind === m.kind && l.onDeck === m.onDeck && Math.abs(l.heightM - m.heightM) < 1e-6 && pts(l.pts, m.pts); })
    && (a.propPoints ?? []).every((p, i) => { const m = b.propPoints![i]; return p.kind === m.kind && p.onDeck === m.onDeck && [p.heightM - m.heightM, p.widthM - m.widthM, p.yawDeg - m.yawDeg].every((v) => Math.abs(v) < 1e-6) && pts([[p.lat, p.lon, p.zM]], [[m.lat, m.lon, m.zM]]); });
  return same ? worst : Infinity;
}

const [inFile, outFile] = process.argv.slice(2), src = fs.readFileSync(inFile), out = fs.openSync(outFile, 'w');
const worst: Record<number, number> = {};
for (let at = 0; at < src.length;) {
  const [z, x, y, n] = [0, 4, 8, 12].map((k) => src.readUInt32LE(at + k)), t = decodeRdn1Tile(new Uint8Array(src.subarray(at + 16, at + 16 + n)));
  at += 16 + n;
  if (!t) throw new Error(`읽을 수 없는 도로 타일 ${z}/${x}/${y}`);
  const pack = encodeRoadPack(t), back = decodeRoadTile(pack), off = back ? compare(t, back) : Infinity;
  if (!(off < 1)) throw new Error(`다시 푼 것이 원본과 다름 ${z}/${x}/${y}`);
  worst[z] = Math.max(worst[z] ?? 0, off);
  const gz = gzipSync(pack, { level: 9 });
  fs.writeSync(out, Buffer.from(new Uint32Array([z, x, y, gz.length]).buffer));
  fs.writeSync(out, gz);
}
fs.closeSync(out);
console.log(JSON.stringify(Object.fromEntries(Object.entries(worst).map(([z, m]) => [`z${z}`, `${(m * 100).toFixed(1)} cm`]))));
