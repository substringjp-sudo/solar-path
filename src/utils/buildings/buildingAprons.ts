/**
 * buildingAprons.ts — 근거리 건물 발자국(`UrbanMaskResult.footprints`)에서 각진 벡터 콘크리트 마당(Apron) 메시를 생성합니다.
 *
 * 기존 `uPaveTex.r` 의 건물 마당은 1024²(7.81 m/px) 격자에서 원형 유클리드 디스크로 팽창되어
 * 소형 건물·L자 건물 주변 기반이 둥글둥글한 원반처럼 보였습니다.
 * 근거리(`ROAD_NEAR_M`) 안쪽은 건물 외곽 폴리곤을 직각 마이터 오프셋으로 확장한 벡터 메시를
 * 도로 메시(`RoadMeshWriter`, layer 0 · 땅 위 4 cm 드레이프)에 합쳐 선명한 사각/다각 콘크리트 기반을 만듭니다.
 */
import { triangulatePolygonXZ } from './buildingTiles';
import type { UrbanMaskResult } from './mvtTiles';
import { ROAD_CODE, ROAD_DRAPE_BASE, ROAD_NEAR_M, type RoadMeshWriter } from './roadSurfaceMesh';

interface PtXZ {
  x: number;
  z: number;
}

export interface BuildingApronInput {
  footprints: readonly Float32Array[];
  water?: Uint8Array;
  waterSize?: number;
  waterHalfM?: number;
  waterHi?: { data: Uint8Array; size: number; halfM: number };
}

/** 건물 마당에 쓰는 도로 메시 코드: 상판(TOP) + 콘크리트/연석(WALK) + 교차로 비트(JUNCTION → 차선·보도블록 제외, 마당 취급). */
export const ROAD_APRON_CODE = ROAD_CODE.TOP + ROAD_CODE.WALK + ROAD_CODE.JUNCTION;

/** 땅 위 드레이프 띄움(m): 지형 위 4 cm, 차도(10 cm)·보도(12 cm) 아래에 놓여 도로와 Z-fighting 없이 겹칩니다. */
const APRON_DRAPE_H = ROAD_DRAPE_BASE + 0.04;
/** 외곽 테두리 연석 띠 폭(m). `rs_cover` 의 0.24 m 연석 중 바깥 0.12 m 만 은은한 테두리로 드러냅니다. */
const BORDER_BAND_M = 0.45;
const BORDER_OUTER_ATTR_X = 0.12;
const BORDER_INNER_ATTR_X = BORDER_OUTER_ATTR_X + BORDER_BAND_M;
const INTERIOR_ATTR_X = 2.0;
const WATER_THRESH = 60;
/** 근거리 벡터 마당이 대체하는 반경(m)과 원거리 래스터 마당으로의 페이드 구간. */
export const APRON_VECTOR_FADE_IN_M = ROAD_NEAR_M - 30;
export const APRON_VECTOR_FADE_OUT_M = ROAD_NEAR_M + 30;

function signedAreaXZ(pts: readonly PtXZ[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.z - q.x * p.z;
  }
  return a * 0.5;
}

/** 짧은 변과 거의 일직선인 중복 꼭짓점을 정리해 마이터 오프셋이 깔끔하게 꺾이도록 합니다. */
function cleanRingXZ(pts: readonly PtXZ[], minEdgeM = 0.35): PtXZ[] {
  const dedup: PtXZ[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (dedup.length === 0) {
      dedup.push(p);
      continue;
    }
    const prev = dedup[dedup.length - 1];
    if (Math.hypot(p.x - prev.x, p.z - prev.z) >= minEdgeM) {
      dedup.push(p);
    }
  }
  if (dedup.length >= 3) {
    const f = dedup[0];
    const l = dedup[dedup.length - 1];
    if (Math.hypot(l.x - f.x, l.z - f.z) < minEdgeM) dedup.pop();
  }
  if (dedup.length < 4) return dedup;
  const out: PtXZ[] = [];
  const n = dedup.length;
  for (let i = 0; i < n; i++) {
    const a = dedup[(i - 1 + n) % n];
    const b = dedup[i];
    const c = dedup[(i + 1) % n];
    const ax = b.x - a.x, az = b.z - a.z;
    const bx = c.x - b.x, bz = c.z - b.z;
    const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz);
    if (la < 1e-4 || lb < 1e-4) continue;
    const dot = (ax * bx + az * bz) / (la * lb);
    if (dot > 0.996) continue;
    out.push(b);
  }
  return out.length >= 3 ? out : dedup;
}

/** 반시계 방향(`signedAreaXZ >= 0`, +x=동, +z=남) 다각형을 바깥쪽으로 각지게(miter) 확장합니다. */
function offsetPolygonCCW(pts: readonly PtXZ[], offsetM: number): PtXZ[] {
  const n = pts.length;
  const edgeNx = new Float64Array(n);
  const edgeNz = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const len = Math.hypot(ex, ez);
    if (len > 1e-5) {
      edgeNx[i] = ez / len;
      edgeNz[i] = -ex / len;
    }
  }
  const maxMiter = Math.abs(offsetM) * 1.9;
  const out: PtXZ[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const ip = (i - 1 + n) % n;
    const nx0 = edgeNx[ip], nz0 = edgeNz[ip];
    const nx1 = edgeNx[i], nz1 = edgeNz[i];
    const bx = nx0 + nx1;
    const bz = nz0 + nz1;
    const bLen = Math.hypot(bx, bz);
    if (bLen < 1e-4) {
      out[i] = { x: pts[i].x + nx1 * offsetM, z: pts[i].z + nz1 * offsetM };
    } else {
      const ux = bx / bLen;
      const uz = bz / bLen;
      const cosHalf = Math.max(0.45, ux * nx1 + uz * nz1);
      const dist = Math.min(maxMiter, Math.abs(offsetM) / cosHalf) * (offsetM >= 0 ? 1 : -1);
      out[i] = { x: pts[i].x + ux * dist, z: pts[i].z + uz * dist };
    }
  }
  return out;
}

function paddedAabbRingCCW(pts: readonly PtXZ[], padM: number): PtXZ[] {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  minX -= padM;
  maxX += padM;
  minZ -= padM;
  maxZ += padM;
  return [
    { x: minX, z: minZ },
    { x: maxX, z: minZ },
    { x: maxX, z: maxZ },
    { x: minX, z: maxZ },
  ];
}

function isWaterAt(input: BuildingApronInput, x: number, z: number): boolean {
  const wh = input.waterHi;
  if (wh && wh.size > 0 && wh.halfM > 0 && Math.abs(x) < wh.halfM && Math.abs(z) < wh.halfM) {
    const c = Math.floor(((x + wh.halfM) / (2 * wh.halfM)) * wh.size);
    const r = Math.floor(((z + wh.halfM) / (2 * wh.halfM)) * wh.size);
    if (c >= 0 && c < wh.size && r >= 0 && r < wh.size) {
      return wh.data[r * wh.size + c] > WATER_THRESH;
    }
  }
  const w = input.water;
  const sz = input.waterSize ?? 0;
  const hm = input.waterHalfM ?? 0;
  if (w && sz > 0 && hm > 0 && Math.abs(x) < hm && Math.abs(z) < hm) {
    const c = Math.floor(((x + hm) / (2 * hm)) * sz);
    const r = Math.floor(((z + hm) / (2 * hm)) * sz);
    if (c >= 0 && c < sz && r >= 0 && r < sz) {
      return w[r * sz + c] > WATER_THRESH;
    }
  }
  return false;
}

/** `UrbanMaskResult` 에서 건물 마당 빌더에 필요한 최소 입력을 추출합니다. */
export function apronInputFromUrbanMask(mask: UrbanMaskResult | null | undefined): BuildingApronInput | null {
  if (!mask || !mask.footprints || mask.footprints.length === 0) return null;
  return {
    footprints: mask.footprints,
    water: mask.water,
    waterSize: mask.size,
    waterHalfM: mask.halfM,
    waterHi: mask.waterHi,
  };
}

/**
 * 근거리(`ROAD_NEAR_M`) 건물 발자국을 각진 콘크리트 마당 메시로 `RoadMeshWriter` 에 기록합니다.
 * - 수면 위 건물(부유 폰툰이 이미 담당)은 제외합니다.
 * - 외곽 45 cm 테두리 띠 + 내부 삼각분할로 구성해 각진 외곽선을 따라 은은한 콘크리트 연석 테두리를 줍니다.
 */
export function* buildBuildingApronMesh(input: BuildingApronInput, w: RoadMeshWriter): Generator<void> {
  const fps = input.footprints;
  const hasWater = Boolean(input.waterHi || input.water);
  const maxR = ROAD_NEAR_M + 16;

  for (let fi = 0; fi < fps.length; fi++) {
    if ((fi & 63) === 63) yield;
    const fp = fps[fi];
    const nRaw = fp.length >> 1;
    if (nRaw < 3) continue;

    let sx = 0, sz = 0;
    for (let i = 0; i < nRaw; i++) {
      sx += fp[i * 2];
      sz += fp[i * 2 + 1];
    }
    const cx = sx / nRaw;
    const cz = sz / nRaw;
    const dist = Math.hypot(cx, cz);
    if (dist > maxR) continue;

    // 물에 걸친 건물에는 땅 마당을 깔지 않습니다(물 위로 판이 번짐). 통째로 물 위면 폰툰(`waterPontoons.ts`)이 받칩니다.
    if (hasWater) {
      if (isWaterAt(input, cx, cz)) continue;
      let wetHits = 0;
      let total = 0;
      const step = nRaw > 16 ? Math.ceil(nRaw / 16) : 1;
      for (let i = 0; i < nRaw; i += step) {
        if (isWaterAt(input, fp[i * 2], fp[i * 2 + 1])) wetHits++;
        total++;
      }
      if (total > 0 && wetHits / total >= 0.30) continue;
    }

    const rawRing: PtXZ[] = new Array(nRaw);
    for (let i = 0; i < nRaw; i++) {
      rawRing[i] = { x: fp[i * 2], z: fp[i * 2 + 1] };
    }
    const cleaned = cleanRingXZ(rawRing, 0.35);
    if (cleaned.length < 3) continue;
    const rawArea = signedAreaXZ(cleaned);
    const absArea = Math.abs(rawArea);
    if (absArea < 4) continue;
    const baseCCW = rawArea >= 0 ? cleaned : cleaned.reverse();

    // 건물 규모에 비례한 마당 여유폭(2.2 ~ 3.5 m): 소형 키오스크는 과장되지 않게, 대형 건물은 넉넉하게
    const apronM = Math.max(2.2, Math.min(3.5, 2.0 + Math.sqrt(absArea) * 0.045));
    const innerPadM = Math.max(0.4, apronM - BORDER_BAND_M);

    let outerRing = offsetPolygonCCW(baseCCW, apronM);
    let innerRing = offsetPolygonCCW(baseCCW, innerPadM);
    const outerArea = signedAreaXZ(outerRing);
    const innerArea = signedAreaXZ(innerRing);
    let innerTris = outerArea > innerArea && innerArea > absArea * 0.5
      ? triangulatePolygonXZ(innerRing)
      : [];

    if (innerTris.length < 3) {
      outerRing = paddedAabbRingCCW(baseCCW, apronM);
      innerRing = paddedAabbRingCCW(baseCCW, innerPadM);
      innerTris = triangulatePolygonXZ(innerRing);
      if (innerTris.length < 3) continue;
    }

    const cellSz = Math.max(6, Math.min(14, 6 + (dist - 150) / 60));
    const n = outerRing.length;
    const outerIds = new Array<number>(n);
    const innerBorderIds = new Array<number>(n);
    const innerFillIds = new Array<number>(n);

    for (let i = 0; i < n; i++) {
      const o = outerRing[i];
      const inn = innerRing[i];
      outerIds[i] = w.put(o.x, o.z, APRON_DRAPE_H, cellSz, BORDER_OUTER_ATTR_X, 0, 0, ROAD_APRON_CODE);
      innerBorderIds[i] = w.put(inn.x, inn.z, APRON_DRAPE_H, cellSz, BORDER_INNER_ATTR_X, 0, 0, ROAD_APRON_CODE);
      innerFillIds[i] = w.put(inn.x, inn.z, APRON_DRAPE_H, cellSz, INTERIOR_ATTR_X, 0, 0, ROAD_APRON_CODE);
    }

    // 1) 외곽 각진 콘크리트 테두리 띠 (outerRing -> innerRing)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      w.quad(outerIds[i], outerIds[j], innerBorderIds[i], innerBorderIds[j]);
    }

    // 2) 내부 콘크리트 마당 면 (CCW -> +Y 위쪽 와인딩)
    for (let t = 0; t < innerTris.length; t += 3) {
      w.tri(innerFillIds[innerTris[t]], innerFillIds[innerTris[t + 2]], innerFillIds[innerTris[t + 1]]);
    }
  }
}

/**
 * 근거리(`ROAD_NEAR_M`) 벡터 마당이 대체하는 구간의 `pave[ch=0]` 원형 블롭을 제거합니다.
 * 공항 계류장/유도로(`zone == 7 * 20`)는 유지하고, 1030~1090 m 구간에서 원거리 래스터 마당과 부드럽게 이어집니다.
 */
export function maskNearBuildingPaveChannel(
  mask: UrbanMaskResult,
  prgba: Uint8Array,
  pn: number,
  pHalf: number,
): void {
  if (!mask.footprints || mask.footprints.length === 0 || pn <= 0 || pHalf <= 0) return;
  const zData = mask.zone;
  const zSize = mask.size;
  const zHalf = mask.halfM;
  const scale = pn / (2 * pHalf);
  const invScale = (2 * pHalf) / pn;
  const rOut = APRON_VECTOR_FADE_OUT_M;
  const rIn = APRON_VECTOR_FADE_IN_M;
  const rOut2 = rOut * rOut;
  const rIn2 = rIn * rIn;
  const invSpan = 1 / Math.max(1, rOut - rIn);

  const c0 = Math.max(0, Math.floor((pHalf - rOut) * scale));
  const c1 = Math.min(pn - 1, Math.ceil((pHalf + rOut) * scale));
  const r0 = Math.max(0, Math.floor((pHalf - rOut) * scale));
  const r1 = Math.min(pn - 1, Math.ceil((pHalf + rOut) * scale));

  for (let y = r0; y <= r1; y++) {
    const wz = -pHalf + (y + 0.5) * invScale;
    const wz2 = wz * wz;
    const rowOff = y * pn;
    for (let x = c0; x <= c1; x++) {
      const idx4 = (rowOff + x) * 4;
      const prev = prgba[idx4];
      if (prev === 0) continue;
      const wx = -pHalf + (x + 0.5) * invScale;
      const d2 = wx * wx + wz2;
      if (d2 >= rOut2) continue;
      // 공항 계류장/유도로(zone == 7 * 20)는 보존
      if (zData && zSize > 0 && zHalf > 0 && Math.abs(wx) < zHalf && Math.abs(wz) < zHalf) {
        const zc = Math.floor(((wx + zHalf) / (2 * zHalf)) * zSize);
        const zr = Math.floor(((wz + zHalf) / (2 * zHalf)) * zSize);
        if (zc >= 0 && zc < zSize && zr >= 0 && zr < zSize) {
          const zVal = zData[zr * zSize + zc];
          if (zVal >= 130 && zVal <= 150) continue;
        }
      }
      if (d2 <= rIn2) {
        prgba[idx4] = 0;
      } else {
        const t = (Math.sqrt(d2) - rIn) * invSpan;
        prgba[idx4] = Math.round(prev * t);
      }
    }
  }
}
