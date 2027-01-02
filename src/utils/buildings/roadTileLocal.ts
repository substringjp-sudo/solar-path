/**
 * roadTileLocal.ts — 가까운 도로 타일(z13)을 관측점 기준 m 로 풂. C++ 별도 스레드(road_mesh_bake.h localTile)가 풀고, 핵이 없거나 옛 꼴(RDN1)이면 JS(roadTilePack.ts).
 * 시부야는 여섯 장에 점이 15만 개라 화면 스레드에서 풀면 한 번에 0.1초쯤 멈췄습니다(2027-01-02 측정).
 */
import { nativeBuildRoads } from '../../../modules/native-bake';
import {
  RDN1_BRIDGE_STRUCTS, RDN1_CLASS_NAMES, RDN1_FLAG_BAKED_DECK, RDN1_FLAG_BRIDGE, RDN1_FLAG_NO_SIDEWALK, RDN1_FLAG_ONEWAY, RDN1_FLAG_RAMP, RDN1_FLAG_REV_ONEWAY, RDN1_FLAG_TUNNEL,
  RDN1_HFLAG_GLOBAL_BAKED, RDN1_HFLAG_HAS_PROPS, RDN1_HFLAG_HAS_Z, RDN1_HFLAG_ROAD_Z, RDN1_NO_NODE, RDN1_PROP_LINE_KINDS, RDN1_PROP_POINT_KINDS, type Rdn1Edge, type Rdn1PropLine, type Rdn1PropPoint,
} from '../terrain/rdn1TileCodec';
import { decodeRoadTile } from '../terrain/roadTilePack';

interface XZ { x: number; z: number }
export type LocalEdge = Omit<Rdn1Edge, 'pts' | 'banksDeg'> & { pts: XZ[]; /** 점마다 해발 m, 없으면 null */ elevM: (number | null)[]; hasAllZ: boolean; banksRad?: number[] };
export type LocalPropLine = Omit<Rdn1PropLine, 'pts'> & { pts: XZ[]; absElevM: (number | null)[] };
export type LocalPropPoint = Omit<Rdn1PropPoint, 'lat' | 'lon' | 'zM' | 'yawDeg'> & XZ & { absElevM: number | null; yawRad: number };
export interface LocalRoadTile { hasZ: boolean; globalBaked: boolean; roadZ: boolean; edges: LocalEdge[]; propLines: LocalPropLine[]; propPoints: LocalPropPoint[] }

/** 0 = 모두, 1 = 땅속으로 내려가는 상판만, 2 = 도로 없이 시설물 선만(먼 다리의 주탑 · 케이블) */
export type RoadTilePart = 0 | 1 | 2;

const M_LAT = 111320, EDGE_INTS = 5, LINE_INTS = 4, PROP_NUMS = 8;
/** 땅속으로 내려가는 상판(지하차도) */
const sunk = (e: { tunnel: boolean; bakedDeck: boolean; layer: number; pts: { length: number } }) => !e.tunnel && e.bakedDeck && e.layer < 0 && e.pts.length >= 2;

export function localRoadTileJs(raw: Uint8Array, lat: number, lon: number, only: RoadTilePart = 0): LocalRoadTile | null {
  const t = decodeRoadTile(raw), mLon = M_LAT * Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  if (!t) return null;
  const at = (la: number, lo: number): XZ => ({ x: (lo - lon) * mLon, z: -(la - lat) * M_LAT });
  return {
    hasZ: t.hasZ, globalBaked: t.globalBaked, roadZ: t.roadZ,
    edges: (only === 2 ? [] : only ? t.edges.filter(sunk) : t.edges).map(({ pts, banksDeg, ...e }) => ({ ...e, pts: pts.map((p) => at(p[0], p[1])), elevM: pts.map((p) => p[2]), hasAllZ: pts.every((p) => p[2] !== null), banksRad: banksDeg?.map((d) => (d * Math.PI) / 180) })),
    propLines: only === 1 ? [] : (t.propLines ?? []).map((l) => ({ ...l, pts: l.pts.map((p) => at(p[0], p[1])), absElevM: l.pts.map((p) => p[2]) })),
    propPoints: only ? [] : (t.propPoints ?? []).map(({ lat: la, lon: lo, zM, yawDeg, ...p }) => ({ ...p, ...at(la, lo), absElevM: zM, yawRad: (yawDeg * Math.PI) / 180 })),
  };
}

/** buildRoads(road_mesh_bake.h) 입력: [실수 9개, 타일 1장] */
export function packRoadTileInput(raw: Uint8Array, lat: number, lon: number, only: RoadTilePart): Uint8Array {
  const TILE = 4, head = 32 + 72, out = new Uint8Array(head + ((raw.byteLength + 3) & ~3));
  new Uint32Array(out.buffer, 0, 8).set([9, 0, 0, 0, 1, 0, raw.byteLength, 13]);
  new Float64Array(out.buffer, 32, 4).set([TILE, lat, lon, only]);
  out.set(raw, head);
  return out;
}

/** localTile 결과 → 객체. 틀린 모양이면 null */
export function unpackLocalTile(raw: Uint8Array): LocalRoadTile | null {
  const b = raw.byteOffset % 8 ? raw.slice() : raw;
  if (b.byteLength < 32) return null;
  const [magic, hf, nE, nP, nD, nL, nQ, nK] = new Uint32Array(b.buffer, b.byteOffset, 8), ints = (nE * EDGE_INTS + nL * LINE_INTS + 1) & ~1;
  if (magic !== 0x314c4452 || b.byteLength !== 32 + ints * 4 + (nP * 3 + nD * 2 + nQ * 3 + nK * PROP_NUMS) * 8) return null;
  const I = new Int32Array(b.buffer, b.byteOffset + 32, ints);
  let at = b.byteOffset + 32 + ints * 4;
  const take = (n: number) => { const v = new Float64Array(b.buffer, at, n); at += n * 8; return v; };
  const xz = take(nP * 2), z = take(nP), lift = take(nD), bank = take(nD), lxz = take(nQ * 2), lz = take(nQ), prop = take(nK * PROP_NUMS);
  const points = (a: Float64Array, from: number, n: number) => { const o: XZ[] = new Array(n); for (let k = 0, j = from * 2; k < n; k++, j += 2) o[k] = { x: a[j], z: a[j + 1] }; return o; };
  const heights = (a: Float64Array, from: number, n: number) => { const o: (number | null)[] = new Array(n); for (let k = 0; k < n; k++) { const v = a[from + k]; o[k] = v === v ? v : null; } return o; };
  const edges: LocalEdge[] = new Array(nE);
  let p = 0, d = 0;
  for (let i = 0, o = 0; i < nE; i++, o += EDGE_INTS) {
    const kind = I[o], flags = kind >> 8, high = (kind >> 4) & 15, n = I[o + 4], tunnel = (flags & RDN1_FLAG_TUNNEL) !== 0, deck = (flags & RDN1_FLAG_BAKED_DECK) !== 0, elevM = heights(z, p, n);
    edges[i] = {
      uNode: RDN1_NO_NODE, vNode: RDN1_NO_NODE, widthM: I[o + 1] * 0.1, cls: RDN1_CLASS_NAMES[kind & 15] ?? 'minor',
      bridgeStruct: tunnel ? 'beam' : RDN1_BRIDGE_STRUCTS[high] ?? 'beam', plainEnds: tunnel ? [(high & 1) !== 0, (high & 2) !== 0] : undefined,
      bridge: (flags & RDN1_FLAG_BRIDGE) !== 0, tunnel, ramp: (flags & RDN1_FLAG_RAMP) !== 0, noSidewalk: (flags & RDN1_FLAG_NO_SIDEWALK) !== 0, bakedDeck: deck,
      oneway: (flags & RDN1_FLAG_REV_ONEWAY) !== 0 ? -1 : (flags & RDN1_FLAG_ONEWAY) !== 0 ? 1 : 0, lanes: I[o + 2], layer: I[o + 3],
      pts: points(xz, p, n), elevM, hasAllZ: !elevM.includes(null), lifts: deck ? Array.from(lift.subarray(d, d + n)) : undefined, banksRad: deck ? Array.from(bank.subarray(d, d + n)) : undefined,
    };
    p += n;
    if (deck) d += n;
  }
  const props = (hf & RDN1_HFLAG_HAS_PROPS) !== 0;
  let q = 0;
  return {
    hasZ: (hf & RDN1_HFLAG_HAS_Z) !== 0, globalBaked: (hf & RDN1_HFLAG_GLOBAL_BAKED) !== 0, roadZ: (hf & RDN1_HFLAG_ROAD_Z) !== 0, edges,
    propLines: !props ? [] : Array.from({ length: nL }, (_, i) => {
      const o = nE * EDGE_INTS + i * LINE_INTS, n = I[o + 3], from = q;
      q += n;
      return { kind: RDN1_PROP_LINE_KINDS[I[o]] ?? 'none', heightM: I[o + 1] * 0.1, onDeck: I[o + 2] === 1, pts: points(lxz, from, n), absElevM: heights(lz, from, n) };
    }),
    propPoints: !props ? [] : Array.from({ length: nK }, (_, i) => {
      const r = prop.subarray(i * PROP_NUMS, (i + 1) * PROP_NUMS);
      return { x: r[0], z: r[1], absElevM: r[2] === r[2] ? r[2] : null, kind: RDN1_PROP_POINT_KINDS[r[3]] ?? 'none', heightM: r[4], widthM: r[5], yawRad: r[6], onDeck: r[7] === 1 };
    }),
  };
}

/** 도로 타일 한 장. 읽을 수 없으면 null */
export async function localRoadTile(raw: Uint8Array, lat: number, lon: number, only: RoadTilePart = 0): Promise<LocalRoadTile | null> {
  const out = await nativeBuildRoads(() => packRoadTileInput(raw, lat, lon, only));
  return (out && unpackLocalTile(out)) ?? localRoadTileJs(raw, lat, lon, only);
}
