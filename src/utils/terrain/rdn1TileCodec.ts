/**
 * rdn1TileCodec.ts — 사전 계산된 3D 위상 도로망(RDN1 v1/v2/v3) 바이너리 타일 디코더.
 *
 * Python 빌더(`tools/geo/build-road-network-pmtiles.py`)가 생성한 `RDN1` v1/v2/v3 규격을 해석합니다:
 * - Header (32B, Little-Endian):
 *   magic="RDN1"(4B), version(u8: 1|2|3), zoom(u8), flags(u16: bit0=hasZ, bit1=globalBaked, bit2=hasProps, bit3=roadZ),
 *   tileLat(f64), tileLon(f64), edgeCount(u32), junctionCount(u32)
 * - Junctions (junctionCount * 12B):
 *   dLat(f32), dLon(f32), elevDm(i16, -32768=없음), degree(u16)
 * - Edges:
 *   Header (12B): uNode(u16), vNode(u16), widthDm(u16), clsId(u8: low4=class, high4=bridgeStruct),
 *                 flags(u8), lanes(u8), layer(i8), ptCount(u16)
 *                 터널 엣지의 high4 는 상판 종류가 아니라 산악 터널 입구를 세우지 않을 끝(bit0 = 시작, bit1 = 끝)
 *   Vertices v1 (10B): dLat(f32), dLon(f32), zDm(i16)
 *   Vertices v2/v3 (12B): dLat(f32), dLon(f32), zDm(i16), liftDm(u8, 0.1m), bankQ(i8, 0.25deg)
 * - Props (v3, hFlags & 4 일 때 후미에 포함):
 *   PropHeader (8B): propLineCount(u32), propPointCount(u32)
 *   PropLines: Header (5B) <BBBH (kind, heightDm, flags, ptCount) + Verts (10B) <ffh (dLat, dLon, zDm)
 *   PropPoints (16B): <ffhBBBBH (dLat, dLon, zDm, kind, heightDm, width2Dm[0.2m], flags, yawCdeg[0.01deg])
 */
import { gunzipSync } from 'fflate';

export const RDN1_HEADER_SIZE = 32;
export const RDN1_JUNC_SIZE = 12;
export const RDN1_EDGE_SIZE = 12;
export const RDN1_VERT_V1_SIZE = 10;
export const RDN1_VERT_V2_SIZE = 12;
export const RDN1_PROP_HDR_SIZE = 8;
export const RDN1_PROP_LINE_SIZE = 5;
export const RDN1_PROP_LINE_VERT_SIZE = 10;
export const RDN1_PROP_PT_SIZE = 16;
export const RDN1_NO_NODE = 0xffff;
const NO_ELEV_DM = -32768;

export const RDN1_HFLAG_HAS_Z = 1;
export const RDN1_HFLAG_GLOBAL_BAKED = 2;
export const RDN1_HFLAG_HAS_PROPS = 4;
/** 땅 도로도 다리와 한 식으로 푼 제 높이를 가짐(road_profile.py) — 화면에서 다시 풀지 않고, 땅을 도로에 맞춤 */
export const RDN1_HFLAG_ROAD_Z = 8;

export const RDN1_PROP_FLAG_HAS_Z = 1;
export const RDN1_PROP_FLAG_ON_DECK = 2;

export const RDN1_FLAG_BRIDGE = 1;
export const RDN1_FLAG_TUNNEL = 2;
export const RDN1_FLAG_RAMP = 4;
export const RDN1_FLAG_NO_SIDEWALK = 8;
export const RDN1_FLAG_ONEWAY = 16;
export const RDN1_FLAG_REV_ONEWAY = 32;
export const RDN1_FLAG_HAS_Z = 64;
export const RDN1_FLAG_BAKED_DECK = 128;

export const RDN1_CLASS_NAMES = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'minor',
  'service',
  'rail',
  'subway',
  'light_rail',
  'monorail',
  'tram',
] as const;

export type Rdn1ClassName = (typeof RDN1_CLASS_NAMES)[number];

const RAIL_CLASS_SET = new Set<string>(['rail', 'subway', 'light_rail', 'monorail', 'tram']);
export function isRailClass(cls: string): boolean {
  return RAIL_CLASS_SET.has(cls);
}

export const RDN1_BRIDGE_STRUCTS = [
  'beam',
  'arch',
  'truss',
  'cable-stayed',
  'suspension',
] as const;
export type Rdn1BridgeStruct = (typeof RDN1_BRIDGE_STRUCTS)[number];

export const RDN1_PROP_LINE_KINDS = [
  'none',
  'noise_barrier',
  'noise_tunnel',
  'retaining_wall',
  'guard_rail',
  'jersey_barrier',
  'platform',
  'bridge_member',   // 다리 상부 구조의 강재 부재. heightM = 굵기, 점의 높이 = 부재 가운데의 절대 고도(tools/geo/bridge_frames.py)
  'bridge_tower',    // 주탑 · 가로보
  'bridge_span',     // 그리지 않음: 케이블 · 트러스 · 아치가 받쳐 교각을 세우지 않는 구간. heightM = 반폭, 점의 높이 = 노면
] as const;
export type Rdn1PropLineKind = (typeof RDN1_PROP_LINE_KINDS)[number];

export const RDN1_PROP_POINT_KINDS = [
  'none',
  'toll_booth',
  'gantry',
] as const;
export type Rdn1PropPointKind = (typeof RDN1_PROP_POINT_KINDS)[number];

export interface Rdn1Junction {
  lat: number;
  lon: number;
  elevM: number | null;
  degree: number;
}

export interface Rdn1Edge {
  uNode: number;
  vNode: number;
  widthM: number;
  cls: (typeof RDN1_CLASS_NAMES)[number];
  /** v3 전용: 교량 상부 구조 형식 (beam | arch | truss | cable-stayed | suspension). */
  bridgeStruct: Rdn1BridgeStruct;
  /** 터널만: [시작, 끝] 이 산악 터널 입구가 아님(평지 지하도 · 터널끼리 이어지는 자리). 옛 타일은 모두 false. */
  plainEnds?: [boolean, boolean];
  bridge: boolean;
  tunnel: boolean;
  ramp: boolean;
  noSidewalk: boolean;
  /** v2/v3 글로벌 3D 솔버가 3D 상판(고가 본선 + 접속 합류 램프)으로 확정한 엣지 여부. */
  bakedDeck: boolean;
  oneway: -1 | 0 | 1;
  lanes: number;
  layer: number;
  /** [lat, lon, zM | null] */
  pts: [number, number, number | null][];
  /** v2/v3 전용: 정점별 지면 대비 띄움 높이(m). */
  lifts?: number[];
  /** v2/v3 전용: 정점별 곡선부 편경사/뱅크각(deg). */
  banksDeg?: number[];
}

export interface Rdn1PropLine {
  kind: Rdn1PropLineKind;
  heightM: number;
  onDeck: boolean;
  /** [lat, lon, zM | null] */
  pts: [number, number, number | null][];
}

export interface Rdn1PropPoint {
  lat: number;
  lon: number;
  zM: number | null;
  kind: Rdn1PropPointKind;
  heightM: number;
  widthM: number;
  yawDeg: number;
  onDeck: boolean;
}

export interface Rdn1TileData {
  version: 1 | 2 | 3;
  zoom: number;
  hasZ: boolean;
  globalBaked: boolean;
  roadZ: boolean;
  tileLat: number;
  tileLon: number;
  junctions: Rdn1Junction[];
  edges: Rdn1Edge[];
  /** v3 전용: 방음벽·방음터널·옹벽·가드레일 등 선형 도로 구조물. */
  propLines?: Rdn1PropLine[];
  /** v3 전용: 요금소·톨 갠트리 등 점형 도로 구조물. */
  propPoints?: Rdn1PropPoint[];
}

export function decodeRdn1Tile(rawBytes: Uint8Array): Rdn1TileData | null {
  try {
    const bytes =
      rawBytes.length >= 2 && rawBytes[0] === 0x1f && rawBytes[1] === 0x8b
        ? gunzipSync(rawBytes)
        : rawBytes;
    if (bytes.byteLength < RDN1_HEADER_SIZE) return null;
    if (
      bytes[0] !== 0x52 || // R
      bytes[1] !== 0x44 || // D
      bytes[2] !== 0x4e || // N
      bytes[3] !== 0x31    // 1
    ) {
      return null;
    }

    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = dv.getUint8(4);
    if (version !== 1 && version !== 2 && version !== 3) return null;
    const zoom = dv.getUint8(5);
    const hFlags = dv.getUint16(6, true);
    const tileLat = dv.getFloat64(8, true);
    const tileLon = dv.getFloat64(16, true);
    const edgeCount = dv.getUint32(24, true);
    const juncCount = dv.getUint32(28, true);
    const vertSize = version >= 2 ? RDN1_VERT_V2_SIZE : RDN1_VERT_V1_SIZE;

    let off = RDN1_HEADER_SIZE;
    if (off + juncCount * RDN1_JUNC_SIZE > bytes.byteLength) return null;
    const junctions: Rdn1Junction[] = new Array(juncCount);
    for (let i = 0; i < juncCount; i++) {
      const dLat = dv.getFloat32(off, true);
      const dLon = dv.getFloat32(off + 4, true);
      const elDm = dv.getInt16(off + 8, true);
      const degree = dv.getUint16(off + 10, true);
      off += RDN1_JUNC_SIZE;
      junctions[i] = {
        lat: tileLat + dLat,
        lon: tileLon + dLon,
        elevM: elDm === NO_ELEV_DM ? null : elDm * 0.1,
        degree,
      };
    }

    const edges: Rdn1Edge[] = [];
    for (let i = 0; i < edgeCount; i++) {
      if (off + RDN1_EDGE_SIZE > bytes.byteLength) return null;
      const uNode = dv.getUint16(off, true);
      const vNode = dv.getUint16(off + 2, true);
      const widthM = dv.getUint16(off + 4, true) * 0.1;
      const rawCls = dv.getUint8(off + 6);
      const clsId = rawCls & 0x0f;
      const inTunnel = (dv.getUint8(off + 7) & RDN1_FLAG_TUNNEL) !== 0;
      const bridgeStruct: Rdn1BridgeStruct =
        version >= 3 && !inTunnel ? (RDN1_BRIDGE_STRUCTS[(rawCls >> 4) & 0x0f] ?? 'beam') : 'beam';
      const ef = dv.getUint8(off + 7);
      const lanes = dv.getUint8(off + 8);
      const layer = dv.getInt8(off + 9);
      const ptCount = dv.getUint16(off + 10, true);
      off += RDN1_EDGE_SIZE;
      if (off + ptCount * vertSize > bytes.byteLength) return null;
      const pts: [number, number, number | null][] = new Array(ptCount);
      const lifts: number[] | undefined = version >= 2 ? new Array(ptCount) : undefined;
      const banksDeg: number[] | undefined = version >= 2 ? new Array(ptCount) : undefined;
      for (let k = 0; k < ptCount; k++) {
        const dLat = dv.getFloat32(off, true);
        const dLon = dv.getFloat32(off + 4, true);
        const zDm = dv.getInt16(off + 8, true);
        if (version >= 2) {
          lifts![k] = dv.getUint8(off + 10) * 0.1;
          banksDeg![k] = dv.getInt8(off + 11) * 0.25;
        }
        off += vertSize;
        pts[k] = [tileLat + dLat, tileLon + dLon, zDm === NO_ELEV_DM ? null : zDm * 0.1];
      }
      edges.push({
        uNode,
        vNode,
        widthM,
        cls: RDN1_CLASS_NAMES[clsId] ?? 'minor',
        bridgeStruct,
        plainEnds: inTunnel ? [(rawCls & 0x10) !== 0, (rawCls & 0x20) !== 0] : undefined,
        bridge: (ef & RDN1_FLAG_BRIDGE) !== 0,
        tunnel: (ef & RDN1_FLAG_TUNNEL) !== 0,
        ramp: (ef & RDN1_FLAG_RAMP) !== 0,
        noSidewalk: (ef & RDN1_FLAG_NO_SIDEWALK) !== 0,
        bakedDeck: (ef & RDN1_FLAG_BAKED_DECK) !== 0,
        oneway: (ef & RDN1_FLAG_REV_ONEWAY) !== 0 ? -1 : (ef & RDN1_FLAG_ONEWAY) !== 0 ? 1 : 0,
        lanes,
        layer,
        pts,
        lifts,
        banksDeg,
      });
    }

    let propLines: Rdn1PropLine[] | undefined;
    let propPoints: Rdn1PropPoint[] | undefined;
    if ((hFlags & RDN1_HFLAG_HAS_PROPS) !== 0 && off + RDN1_PROP_HDR_SIZE <= bytes.byteLength) {
      const propLineCount = dv.getUint32(off, true);
      const propPointCount = dv.getUint32(off + 4, true);
      off += RDN1_PROP_HDR_SIZE;

      propLines = [];
      for (let i = 0; i < propLineCount; i++) {
        if (off + RDN1_PROP_LINE_SIZE > bytes.byteLength) return null;
        const kindId = dv.getUint8(off);
        const heightM = dv.getUint8(off + 1) * 0.1;
        const pf = dv.getUint8(off + 2);
        const ptCount = dv.getUint16(off + 3, true);
        off += RDN1_PROP_LINE_SIZE;
        if (off + ptCount * RDN1_PROP_LINE_VERT_SIZE > bytes.byteLength) return null;
        const pts: [number, number, number | null][] = new Array(ptCount);
        for (let k = 0; k < ptCount; k++) {
          const dLat = dv.getFloat32(off, true);
          const dLon = dv.getFloat32(off + 4, true);
          const zDm = dv.getInt16(off + 8, true);
          off += RDN1_PROP_LINE_VERT_SIZE;
          pts[k] = [tileLat + dLat, tileLon + dLon, zDm === NO_ELEV_DM ? null : zDm * 0.1];
        }
        propLines.push({
          kind: RDN1_PROP_LINE_KINDS[kindId] ?? 'none',
          heightM,
          onDeck: (pf & RDN1_PROP_FLAG_ON_DECK) !== 0,
          pts,
        });
      }

      propPoints = [];
      for (let i = 0; i < propPointCount; i++) {
        if (off + RDN1_PROP_PT_SIZE > bytes.byteLength) return null;
        const dLat = dv.getFloat32(off, true);
        const dLon = dv.getFloat32(off + 4, true);
        const zDm = dv.getInt16(off + 8, true);
        const kindId = dv.getUint8(off + 10);
        const heightM = dv.getUint8(off + 11) * 0.1;
        const widthM = dv.getUint8(off + 12) * 0.2;
        const pf = dv.getUint8(off + 13);
        const yawDeg = dv.getUint16(off + 14, true) * 0.01;
        off += RDN1_PROP_PT_SIZE;
        propPoints.push({
          lat: tileLat + dLat,
          lon: tileLon + dLon,
          zM: zDm === NO_ELEV_DM ? null : zDm * 0.1,
          kind: RDN1_PROP_POINT_KINDS[kindId] ?? 'none',
          heightM,
          widthM,
          yawDeg,
          onDeck: (pf & RDN1_PROP_FLAG_ON_DECK) !== 0,
        });
      }
    }

    return {
      version: version as 1 | 2 | 3,
      zoom,
      hasZ: (hFlags & RDN1_HFLAG_HAS_Z) !== 0,
      globalBaked: (hFlags & RDN1_HFLAG_GLOBAL_BAKED) !== 0,
      roadZ: (hFlags & RDN1_HFLAG_ROAD_Z) !== 0,
      tileLat,
      tileLon,
      junctions,
      edges,
      propLines,
      propPoints,
    };
  } catch {
    return null;
  }
}
