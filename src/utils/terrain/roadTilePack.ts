/**
 * roadTilePack.ts — 도로 · 다리 타일(RDN1)을 작게 다시 싼 `RDC1`. 화면에 쓰는 내용은 같고 받는 크기만 약 1/3 입니다.
 *
 * RDN1 은 점마다 12 B 를 나란히 적어 압축이 잘 안 됩니다. 여기서는 같은 뜻의 값끼리 모으고(열), 앞 점과의 차로 적고, 자릿수(바이트)마다 떼어 놓습니다.
 * 앱이 쓰지 않는 교차로 표와 노드 번호(높이를 미리 푼 타일에는 필요 없음), 상판이 아닌 도로의 띄움 · 기울기는 뺍니다.
 *
 * 규격(little-endian, 바깥은 gzip): u32 × 10 [표식, 줌 | 깃발 << 8, 1 m 당 눈금, 엣지, 점, 상판 점, 선 구조물, 그 점, 점 구조물, 0] · f64 × 2 [타일 위도, 경도] · 열들.
 * 열 = u8 바이트 수 n + 값마다 zigzag 의 아래 바이트 전부, 다음 바이트 전부, … 차례는 `COLUMNS`. 먼 도로는 C++(`road_mesh_bake.h` readFarTile)가 바로 읽습니다.
 */
import { gunzipSync } from 'fflate';
import {
  decodeRdn1Tile, RDN1_BRIDGE_STRUCTS, RDN1_CLASS_NAMES, RDN1_FLAG_BAKED_DECK, RDN1_FLAG_BRIDGE, RDN1_FLAG_NO_SIDEWALK, RDN1_FLAG_ONEWAY,
  RDN1_FLAG_RAMP, RDN1_FLAG_REV_ONEWAY, RDN1_FLAG_TUNNEL, RDN1_HFLAG_GLOBAL_BAKED, RDN1_HFLAG_HAS_PROPS, RDN1_HFLAG_HAS_Z, RDN1_HFLAG_ROAD_Z, RDN1_NO_NODE, RDN1_PROP_LINE_KINDS, RDN1_PROP_POINT_KINDS,
  type Rdn1Edge, type Rdn1TileData,
} from './rdn1TileCodec';

const MAGIC = 0x31434452; // 'RDC1'
const HEAD_BYTES = 56;
const NO_Z = -32768;
const M_PER_DEG = 111320;
/** 자리의 눈금(1 m 당): 가까이 보는 타일 2 cm, 3 km 밖 20 cm, 12 km 밖 50 cm */
const unitsFor = (zoom: number) => (zoom >= 13 ? 50 : zoom >= 11 ? 5 : 2);
const EDGE = ['kind', 'width', 'lanes', 'layer', 'count'] as const, POINT = ['x', 'y', 'z'] as const;
/** 앞쪽(lift 까지)은 C++ 도 읽으므로 차례를 바꾸면 함께 고침 */
const COLUMNS = [
  ...EDGE.map((k) => [k, 'edges'] as const), ...POINT.map((k) => [k, 'points'] as const), ['lift', 'deckPoints'], ['bank', 'deckPoints'],
  ['lineKind', 'lines'], ['lineHeight', 'lines'], ['lineOnDeck', 'lines'], ['lineCount', 'lines'], ['lineX', 'linePoints'], ['lineY', 'linePoints'], ['lineZ', 'linePoints'],
  ['propX', 'props'], ['propY', 'props'], ['propZ', 'props'], ['propKind', 'props'], ['propHeight', 'props'], ['propWidth', 'props'], ['propYaw', 'props'], ['propOnDeck', 'props'],
] as const;
type Column = (typeof COLUMNS)[number][0];

const isGzip = (b: Uint8Array) => b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;
const isPack = (b: Uint8Array) => b.length >= HEAD_BYTES && b[0] === 0x52 && b[1] === 0x44 && b[2] === 0x43 && b[3] === 0x31;

/** C++ 에 그대로 넘길 수 있는 RDC1 바이트(gzip 은 풀어서). RDN1 이면 null */
export function roadPackBytes(raw: Uint8Array): Uint8Array | null {
  if (isPack(raw)) return raw;
  if (!isGzip(raw)) return null;
  const b = gunzipSync(raw);
  return isPack(b) ? b : null;
}

/** 도로 타일 한 장(RDN1 · RDC1 어느 쪽이든). */
export function decodeRoadTile(raw: Uint8Array): Rdn1TileData | null {
  try {
    const b = isGzip(raw) ? gunzipSync(raw) : raw;
    return isPack(b) ? decodePack(b) : decodeRdn1Tile(b);
  } catch {
    return null;
  }
}

/** 다시 쌀 수 있는 타일만(높이를 미리 푼 v2 이상). gzip 은 부르는 쪽이 함. */
export function encodeRoadPack(t: Rdn1TileData): Uint8Array {
  if (t.version < 2 || !t.globalBaked) throw new Error(`다시 쌀 수 없는 도로 타일: v${t.version}, 높이 풀이 ${t.globalBaked}`);
  const c = Object.fromEntries(COLUMNS.map(([k]) => [k, [] as number[]])) as Record<Column, number[]>;
  const q = unitsFor(t.zoom), kx = M_PER_DEG * Math.cos((t.tileLat * Math.PI) / 180);
  const line = (pts: readonly (readonly [number, number, number | null])[], from: { x: number; y: number }, x: number[], y: number[], z: number[]) => {
    let pz = 0;
    for (const p of pts) {
      const nx = Math.round((p[1] - t.tileLon) * kx * q), ny = Math.round((p[0] - t.tileLat) * M_PER_DEG * q), nz = p[2] === null ? NO_Z : Math.round(p[2] * 10);
      x.push(nx - from.x); y.push(ny - from.y); z.push(nz - pz);
      from.x = nx; from.y = ny; pz = nz;
    }
  };
  const at = { x: 0, y: 0 };
  for (const e of t.edges) {
    const flags = (e.bridge ? RDN1_FLAG_BRIDGE : 0) | (e.tunnel ? RDN1_FLAG_TUNNEL : 0) | (e.ramp ? RDN1_FLAG_RAMP : 0) | (e.noSidewalk ? RDN1_FLAG_NO_SIDEWALK : 0)
      | (e.oneway === 1 ? RDN1_FLAG_ONEWAY : e.oneway === -1 ? RDN1_FLAG_REV_ONEWAY : 0) | (e.bakedDeck ? RDN1_FLAG_BAKED_DECK : 0);
    const high = e.tunnel ? (e.plainEnds?.[0] ? 1 : 0) + (e.plainEnds?.[1] ? 2 : 0) : RDN1_BRIDGE_STRUCTS.indexOf(e.bridgeStruct);
    c.kind.push(RDN1_CLASS_NAMES.indexOf(e.cls) | (high << 4) | (flags << 8));
    c.width.push(Math.round(e.widthM * 10)); c.lanes.push(e.lanes); c.layer.push(e.layer); c.count.push(e.pts.length);
    line(e.pts, at, c.x, c.y, c.z);
    if (e.bakedDeck) e.pts.forEach((_, k) => { c.lift.push(Math.round((e.lifts?.[k] ?? 0) * 10)); c.bank.push(Math.round((e.banksDeg?.[k] ?? 0) * 4)); });
  }
  const lineAt = { x: 0, y: 0 };
  for (const l of t.propLines ?? []) {
    c.lineKind.push(RDN1_PROP_LINE_KINDS.indexOf(l.kind)); c.lineHeight.push(Math.round(l.heightM * 10)); c.lineOnDeck.push(l.onDeck ? 1 : 0); c.lineCount.push(l.pts.length);
    line(l.pts, lineAt, c.lineX, c.lineY, c.lineZ);
  }
  const propAt = { x: 0, y: 0 };
  for (const p of t.propPoints ?? []) {
    line([[p.lat, p.lon, p.zM]], propAt, c.propX, c.propY, c.propZ);
    c.propKind.push(RDN1_PROP_POINT_KINDS.indexOf(p.kind)); c.propHeight.push(Math.round(p.heightM * 10)); c.propWidth.push(Math.round(p.widthM * 5));
    c.propYaw.push(Math.round(p.yawDeg * 100)); c.propOnDeck.push(p.onDeck ? 1 : 0);
  }
  const cols = COLUMNS.map(([k]) => {
    const zz = Uint32Array.from(c[k], (v) => ((v << 1) ^ (v >> 31)) >>> 0), top = zz.reduce((m, v) => Math.max(m, v), 0), planes = top === 0 ? 0 : Math.ceil((32 - Math.clz32(top)) / 8);
    const o = new Uint8Array(1 + zz.length * planes);
    o[0] = planes;
    for (let b = 0; b < planes; b++) for (let i = 0; i < zz.length; i++) o[1 + b * zz.length + i] = (zz[i] >>> (8 * b)) & 255;
    return o;
  });
  const out = new Uint8Array(cols.reduce((s, o) => s + o.length, HEAD_BYTES)), hf = (t.hasZ ? RDN1_HFLAG_HAS_Z : 0) | RDN1_HFLAG_GLOBAL_BAKED | (t.propLines || t.propPoints ? RDN1_HFLAG_HAS_PROPS : 0) | (t.roadZ ? RDN1_HFLAG_ROAD_Z : 0);
  new Uint32Array(out.buffer, 0, 10).set([MAGIC, t.zoom | (hf << 8), q, c.kind.length, c.x.length, c.lift.length, c.lineKind.length, c.lineX.length, c.propX.length, 0]);
  new Float64Array(out.buffer, 40, 2).set([t.tileLat, t.tileLon]);
  let o = HEAD_BYTES;
  for (const col of cols) { out.set(col, o); o += col.length; }
  return out;
}

function decodePack(b: Uint8Array): Rdn1TileData | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), u = (i: number) => dv.getUint32(i * 4, true);
  const zoom = u(1) & 255, hf = u(1) >> 8, q = u(2), tileLat = dv.getFloat64(40, true), tileLon = dv.getFloat64(48, true);
  const size = { edges: u(3), points: u(4), deckPoints: u(5), lines: u(6), linePoints: u(7), props: u(8) };
  let at = HEAD_BYTES;
  const c = {} as Record<Column, Int32Array>;
  for (const [k, group] of COLUMNS) {
    const n = size[group], planes = b[at++];
    if (planes === undefined || planes > 4 || at + n * planes > b.length) return null;
    const v = new Int32Array(n);
    for (let p = 0; p < planes; p++, at += n) for (let i = 0; i < n; i++) v[i] |= b[at + i] << (8 * p);
    for (let i = 0; i < n; i++) v[i] = (v[i] >>> 1) ^ -(v[i] & 1);
    c[k] = v;
  }
  const kx = 1 / (M_PER_DEG * Math.cos((tileLat * Math.PI) / 180) * q), ky = 1 / (M_PER_DEG * q);
  /** 점 줄 하나를 [위도, 경도, 높이] 로 */
  const reader = (x: Int32Array, y: Int32Array, z: Int32Array) => {
    let k = 0, px = 0, py = 0;
    return (n: number): [number, number, number | null][] => {
      const pts: [number, number, number | null][] = new Array(n);
      for (let i = 0, pz = 0; i < n; i++, k++) {
        px += x[k]; py += y[k]; pz += z[k];
        pts[i] = [tileLat + py * ky, tileLon + px * kx, pz === NO_Z ? null : pz * 0.1];
      }
      return pts;
    };
  };
  const sum = (v: Int32Array) => v.reduce((s, n) => s + n, 0);
  if (sum(c.count) !== size.points || sum(c.lineCount) !== size.linePoints) return null;
  const next = reader(c.x, c.y, c.z), edges: Rdn1Edge[] = new Array(size.edges);
  for (let i = 0, d = 0; i < size.edges; i++) {
    const kind = c.kind[i], flags = kind >> 8, high = (kind >> 4) & 15, n = c.count[i], tunnel = (flags & RDN1_FLAG_TUNNEL) !== 0, deck = (flags & RDN1_FLAG_BAKED_DECK) !== 0;
    edges[i] = {
      uNode: RDN1_NO_NODE, vNode: RDN1_NO_NODE, widthM: c.width[i] * 0.1, cls: RDN1_CLASS_NAMES[kind & 15] ?? 'minor',
      bridgeStruct: tunnel ? 'beam' : RDN1_BRIDGE_STRUCTS[high] ?? 'beam', plainEnds: tunnel ? [(high & 1) !== 0, (high & 2) !== 0] : undefined,
      bridge: (flags & RDN1_FLAG_BRIDGE) !== 0, tunnel, ramp: (flags & RDN1_FLAG_RAMP) !== 0, noSidewalk: (flags & RDN1_FLAG_NO_SIDEWALK) !== 0, bakedDeck: deck,
      oneway: (flags & RDN1_FLAG_REV_ONEWAY) !== 0 ? -1 : (flags & RDN1_FLAG_ONEWAY) !== 0 ? 1 : 0, lanes: c.lanes[i], layer: c.layer[i], pts: next(n),
      lifts: deck ? Array.from(c.lift.subarray(d, d + n), (v) => v * 0.1) : undefined, banksDeg: deck ? Array.from(c.bank.subarray(d, d + n), (v) => v * 0.25) : undefined,
    };
    if (deck) d += n;
  }
  const hasProps = (hf & RDN1_HFLAG_HAS_PROPS) !== 0, nextLine = reader(c.lineX, c.lineY, c.lineZ), propX = c.propX.map(((s) => (v: number) => (s += v))(0)), propY = c.propY.map(((s) => (v: number) => (s += v))(0));
  return {
    version: 3, zoom, hasZ: (hf & RDN1_HFLAG_HAS_Z) !== 0, globalBaked: (hf & RDN1_HFLAG_GLOBAL_BAKED) !== 0, roadZ: (hf & RDN1_HFLAG_ROAD_Z) !== 0, tileLat, tileLon, junctions: [], edges,
    propLines: hasProps ? Array.from({ length: size.lines }, (_, i) => ({ kind: RDN1_PROP_LINE_KINDS[c.lineKind[i]] ?? 'none', heightM: c.lineHeight[i] * 0.1, onDeck: c.lineOnDeck[i] === 1, pts: nextLine(c.lineCount[i]) })) : undefined,
    propPoints: hasProps ? Array.from({ length: size.props }, (_, i) => ({
      lat: tileLat + propY[i] * ky, lon: tileLon + propX[i] * kx, zM: c.propZ[i] === NO_Z ? null : c.propZ[i] * 0.1, kind: RDN1_PROP_POINT_KINDS[c.propKind[i]] ?? 'none',
      heightM: c.propHeight[i] * 0.1, widthM: c.propWidth[i] * 0.2, yawDeg: c.propYaw[i] * 0.01, onDeck: c.propOnDeck[i] === 1,
    })) : undefined,
  };
}
