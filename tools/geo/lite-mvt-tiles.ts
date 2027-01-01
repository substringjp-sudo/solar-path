/**
 * lite-mvt-tiles.ts — 벡터 지도(MVT) 타일을 앱이 첫 화면에서 쓰는 것만 남겨 가볍게. `tools/geo/build-mvtlite-pmtiles.py` 가 묶어서 돌립니다.
 *
 * - 줌 9~13: 건물 · 이름표 층과 안 쓰는 속성을 빼고, 건물은 "있음" 점지도로(타일 필드 15 맨 앞 = u16 N + N² 비트, 북 → 남 · 서 → 동).
 *   점지도는 도시 지도의 먼 쪽(12.5 m 칸)에만 씀 → C++ `mvt_decode.h` coverRuns.
 * - 줌 14: 건물 윤곽만(속성 없음). 도시 지도의 1.7 km 안.
 * 표준 MVT 라 다른 해독기는 필드 15 를 모르는 값으로 건너뜁니다.
 *
 * 사용: node <묶은 파일> <입력> <출력> — 둘 다 타일마다 u32 [z, x, y, 길이] + 바이트(출력은 gzip)
 */
import fs from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';

import { decodeMvtTile, extractOuterRings } from '@/utils/buildings/mvtTiles';

const GROUND = new Set(['landuse', 'landcover', 'park', 'transportation', 'water', 'waterway', 'aeroway']);
const KEYS = new Set(['class', 'subclass', 'brunnel', 'layer', 'oneway', 'ramp', 'surface', 'service']);
const COVER_N = 1024;

function* fields(b: Buffer): Generator<{ no: number; wire: number; v: number; at: number; end: number }> {
  let p = 0;
  const varint = () => { let v = 0, m = 1; for (;;) { const c = b[p++]; v += (c & 127) * m; if (c < 128) return v; m *= 128; } };
  while (p < b.length) {
    const t = varint(), wire = t & 7;
    let v = 0, at = p;
    if (wire === 0) v = varint(); else { const n = wire === 2 ? varint() : wire === 5 ? 4 : 8; at = p; p += n; }
    yield { no: t >> 3, wire, v, at, end: p };
  }
}
const varintOf = (v: number) => { const o: number[] = []; while (v > 127) { o.push((v % 128) | 128); v = Math.floor(v / 128); } o.push(v); return Buffer.from(o); };
const bytes = (no: number, b: Buffer) => Buffer.concat([varintOf(no * 8 + 2), varintOf(b.length), b]);
const number = (no: number, v: number) => Buffer.concat([varintOf(no * 8), varintOf(v)]);

/** 층 하나를 남길 속성만으로 다시 씀. 기하 바이트는 그대로. */
function slimLayer(layer: Buffer, keep: Set<string>): { name: string; out: Buffer } {
  const keys: string[] = [], values: Buffer[] = [], feats: Buffer[] = [];
  let name = '', extent = 4096;
  for (const f of fields(layer)) {
    const b = layer.subarray(f.at, f.end);
    if (f.no === 1) name = b.toString(); else if (f.no === 2) feats.push(b); else if (f.no === 3) keys.push(b.toString()); else if (f.no === 4) values.push(b); else if (f.no === 5) extent = f.v;
  }
  const keyAt = new Map<string, number>(), valueAt = new Map<string, number>(), outFeats: Buffer[] = [];
  const idx = (m: Map<string, number>, k: string) => { let i = m.get(k); if (i === undefined) m.set(k, i = m.size); return i; };
  for (const feat of feats) {
    const tags: number[] = [], rest: Buffer[] = [];
    for (const f of fields(feat)) {
      if (f.no === 3) rest.push(number(3, f.v));
      else if (f.no === 4) rest.push(bytes(4, feat.subarray(f.at, f.end)));
      else if (f.no === 2) {
        let v = 0, m = 1;
        for (let p = f.at; p < f.end; p++) { v += (feat[p] & 127) * m; if (feat[p] < 128) { tags.push(v); v = 0; m = 1; } else m *= 128; }
      }
    }
    const kept: Buffer[] = [];
    for (let i = 0; i < tags.length; i += 2) if (keep.has(keys[tags[i]])) kept.push(varintOf(idx(keyAt, keys[tags[i]])), varintOf(idx(valueAt, values[tags[i + 1]].toString('latin1'))));
    outFeats.push(bytes(2, Buffer.concat([...(kept.length ? [bytes(2, Buffer.concat(kept))] : []), ...rest])));
  }
  return {
    name,
    out: Buffer.concat([number(15, 2), bytes(1, Buffer.from(name)), ...outFeats, ...[...keyAt.keys()].map((k) => bytes(3, Buffer.from(k))), ...[...valueAt.keys()].map((v) => bytes(4, Buffer.from(v, 'latin1'))), number(5, extent)]),
  };
}

/** 건물 있음 점지도: 칸 가운데가 윤곽 안이면 1 */
function cover(raw: Buffer): Buffer {
  const out = Buffer.alloc(2 + (COVER_N * COVER_N) / 8), layer = decodeMvtTile(raw, new Set(['building'])).building;
  out.writeUInt16LE(COVER_N, 0);
  const k = COVER_N / (layer?.extent || 4096);
  for (const f of layer?.features ?? []) {
    if (f.type !== 3) continue;
    for (const ring of extractOuterRings(f.rings)) {
      const y0 = Math.max(0, Math.ceil(Math.min(...ring.map((p) => p.y)) * k - 0.5)), y1 = Math.min(COVER_N - 1, Math.floor(Math.max(...ring.map((p) => p.y)) * k - 0.5));
      for (let y = y0; y <= y1; y++) {
        const c = (y + 0.5) / k, xs: number[] = [];
        ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]; if (a.y <= c !== b.y <= c) xs.push(a.x + ((c - a.y) / (b.y - a.y)) * (b.x - a.x)); });
        xs.sort((a, b) => a - b);
        for (let i = 0; i + 1 < xs.length; i += 2) for (let x = Math.max(0, Math.ceil(xs[i] * k - 0.5)); x <= Math.min(COVER_N - 1, Math.ceil(xs[i + 1] * k - 0.5) - 1); x++) out[2 + ((y * COVER_N + x) >> 3)] |= 1 << (x & 7);
      }
    }
  }
  return out;
}

function lite(z: number, raw: Buffer): Buffer | null {
  const layers = [...fields(raw)].filter((f) => f.no === 3).map((f) => raw.subarray(f.at, f.end)), nameOf = (b: Buffer) => { for (const f of fields(b)) if (f.no === 1) return b.subarray(f.at, f.end).toString(); return ''; };
  if (z === 14) {
    const b = layers.filter((l) => nameOf(l) === 'building');
    return b.length ? Buffer.concat(b.map((l) => bytes(3, slimLayer(l, new Set()).out))) : null;
  }
  const ground = layers.filter((l) => GROUND.has(nameOf(l)));
  if (!ground.some((l) => nameOf(l) === 'transportation')) return null;   // 도로가 빠진 경계 타일은 온전한 타일을 쓰게 둠
  return Buffer.concat([bytes(15, z >= 13 ? cover(raw) : Buffer.alloc(2)), ...ground.map((l) => bytes(3, slimLayer(l, KEYS).out))]);
}

const [inFile, outFile] = process.argv.slice(2), src = fs.readFileSync(inFile), out = fs.openSync(outFile, 'w'), sum: Record<string, number[]> = {};
for (let at = 0; at < src.length;) {
  const [z, x, y, n] = [0, 4, 8, 12].map((k) => src.readUInt32LE(at + k));
  let raw = src.subarray(at + 16, at + 16 + n);
  at += 16 + n;
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
  const t = lite(z, raw);
  if (!t) continue;
  const gz = gzipSync(t, { level: 9 }), s = sum[`z${z}`] ??= [0, 0, 0];
  s[0]++; s[1] += gzipSync(raw, { level: 6 }).length / 1e6; s[2] += gz.length / 1e6;
  fs.writeSync(out, Buffer.from(new Uint32Array([z, x, y, gz.length]).buffer));
  fs.writeSync(out, gz);
}
fs.closeSync(out);
console.log(JSON.stringify(Object.fromEntries(Object.entries(sum).map(([z, s]) => [z, s.map((v, i) => (i ? +v.toFixed(2) : v))]))));
