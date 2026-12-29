/**
 * streetProps.ts — 별도 외부 API 없이 기존 MVT 타일·도시 마스크만으로 생성하는
 * 근·중거리(420 m 이내) 도시 소품:
 *  1) 교차로 신호등(3지 이상 간선도로 교차점, 캔틸레버 암 + 적/녹 신호 렌즈)
 *  2) 기후·위도·토지용도·해안 인접도에 맞춰 5종 수형(활엽수 · 해송/소나무 · 침엽수 · 야자수 · 지중해/건조수)으로
 *     절차 생성하는 가로수(보도) 및 공원·녹지·숲 나무
 *
 * 가로등 3D 인스턴스 파이프라인(WebGL2 LAMP_3D / WebGPU LAMP_MESH_WGSL)의
 * part ID 규약을 공유합니다:
 *  - 0: 금속 기둥·암·갓
 *  - 1: 가로등 전구
 *  - 2: 나무 줄기·가지
 *  - 3.00: 온대 활엽수 수관 (계절·벚꽃·단풍·적설 반응)
 *  - 3.25: 상록 소나무·침엽수 수관 (연중 짙은 상록 + 적설 반응)
 *  - 3.50: 열대·아열대 야자수 잎
 *  - 3.75: 지중해·건조 사이프러스/올리브 수관
 *  - 4: 신호등 함체, 5: 적색등, 6: 녹색등
 *  - 7.00: 중·원거리 활엽/혼합 숲 군락 크로스카드
 *  - 7.25: 중·원거리 상록 소나무·침엽 숲 군락 크로스카드
 *  - 7.50: 중·원거리 열대 숲 군락 크로스카드
 *  - 7.75: 중·원거리 지중해·건조 숲 군락 크로스카드
 */
import { computeBiomeProfile } from '../../engine/terrain/biomeProfile';
import { fetchCustomSignalsTile } from '../geo/geoTileRouter';
import { deckAt, type BridgeDeck, type BridgeMvtLoader } from './bridgeDecks';
import type { UrbanMaskResult } from './mvtTiles';
import { isLeftDrive } from './roadLampAlign';
import { decodeSig1Tile } from './sig1TileCodec';

export const TREE_SPECIES_COUNT = 5;
export const FOREST_CLUMP_SPECIES_COUNT = 4;

export interface StreetPropInstances {
  /** (eastM, southM) 쌍 */
  xz: Float32Array;
  /**
   * (dx, dz) 쌍:
   * - 신호등: 도로 중심 쪽 단위 벡터 (length === 1)
   * - 나무: (scale * cos(angle), scale * sin(angle)) (length === scale ∈ [0.72, 1.38])
   */
  dirs: Float32Array;
}

export interface PropMeshPrototype {
  positions: Float32Array;
  normals: Float32Array;
  parts: Float32Array;
  /** WebGPU 정점 버퍼용 [x, y, z, nx, ny, nz, part] 인터리브 배열 */
  interleaved: Float32Array;
  vertexCount: number;
}

export interface TreeExtractOptions {
  lat?: number;
  lon?: number;
  maxRadiusM?: number;
  /** urbanMask 좌표 → 건물(decks) 좌표 보정 오프셋 (m) */
  deckOffset?: { dx: number; dz: number };
}

type Vec3 = readonly [number, number, number];

function normalize3(x: number, y: number, z: number): Vec3 {
  const l = Math.hypot(x, y, z);
  if (l < 1e-6) return [0, 1, 0];
  return [x / l, y / l, z / l];
}

function createProtoBuilder() {
  const pos: number[] = [];
  const norm: number[] = [];
  const parts: number[] = [];

  const pushTri = (a: Vec3, b: Vec3, c: Vec3, n: Vec3, part: number) => {
    for (const p of [a, b, c]) {
      pos.push(p[0], p[1], p[2]);
      norm.push(n[0], n[1], n[2]);
      parts.push(part);
    }
  };

  const pushTriSmooth = (
    a: Vec3, na: Vec3,
    b: Vec3, nb: Vec3,
    c: Vec3, nc: Vec3,
    part: number,
  ) => {
    pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    norm.push(na[0], na[1], na[2], nb[0], nb[1], nb[2], nc[0], nc[1], nc[2]);
    parts.push(part, part, part);
  };

  const faceNormal = (a: Vec3, b: Vec3, c: Vec3): Vec3 | null => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-6) return null;
    return [nx / l, ny / l, nz / l];
  };

  const pushBlendedTri = (a: Vec3, b: Vec3, c: Vec3, center: Vec3, radialWeight: number, part: number) => {
    const fn = faceNormal(a, b, c);
    if (!fn) return;
    const fw = 1 - radialWeight;
    const blend = (p: Vec3): Vec3 => {
      const rn = normalize3(p[0] - center[0], (p[1] - center[1]) * 1.15, p[2] - center[2]);
      return normalize3(fn[0] * fw + rn[0] * radialWeight, fn[1] * fw + rn[1] * radialWeight, fn[2] * fw + rn[2] * radialWeight);
    };
    pushTriSmooth(a, blend(a), b, blend(b), c, blend(c), part);
  };

  const pushQuad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, n: Vec3, part: number) => {
    pushTri(a, b, c, n, part);
    pushTri(a, c, d, n, part);
  };

  const addTaperBox = (
    x0: number, x1: number,
    y0: number, y1: number,
    z0: number, z1: number,
    topScaleXZ: number,
    part: number,
  ) => {
    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    const tx0 = cx + (x0 - cx) * topScaleXZ;
    const tx1 = cx + (x1 - cx) * topScaleXZ;
    const tz0 = cz + (z0 - cz) * topScaleXZ;
    const tz1 = cz + (z1 - cz) * topScaleXZ;

    pushQuad([tx0, y1, tz1], [tx1, y1, tz1], [tx1, y1, tz0], [tx0, y1, tz0], [0, 1, 0], part);
    pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], part);
    pushQuad([x0, y0, z1], [x1, y0, z1], [tx1, y1, tz1], [tx0, y1, tz1], [0, 0, 1], part);
    pushQuad([x1, y0, z0], [x0, y0, z0], [tx0, y1, tz0], [tx1, y1, tz0], [0, 0, -1], part);
    pushQuad([x1, y0, z1], [x1, y0, z0], [tx1, y1, tz0], [tx1, y1, tz1], [1, 0, 0], part);
    pushQuad([x0, y0, z0], [x0, y0, z1], [tx0, y1, tz1], [tx0, y1, tz0], [-1, 0, 0], part);
  };

  /**
   * 임의의 두 3D 점 사이를 잇는 다각 원기둥/가지 세그먼트.
   * 직교 기저를 구성해 기울어진 줄기·가지를 깔끔한 외향 법선으로 생성합니다.
   */
  const addTubeSegment = (
    p0: Vec3, r0: number,
    p1: Vec3, r1: number,
    sides: number,
    part: number,
    capTop = false,
  ) => {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return;
    const ax = dx / len, ay = dy / len, az = dz / len;
    // 축과 평행하지 않은 참조 벡터 선택
    const ref: Vec3 = Math.abs(ay) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const ux0 = ay * ref[2] - az * ref[1];
    const uy0 = az * ref[0] - ax * ref[2];
    const uz0 = ax * ref[1] - ay * ref[0];
    const u = normalize3(ux0, uy0, uz0);
    const v = normalize3(ay * u[2] - az * u[1], az * u[0] - ax * u[2], ax * u[1] - ay * u[0]);

    const botRing: Vec3[] = [];
    const topRing: Vec3[] = [];
    const radNormals: Vec3[] = [];
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const nx = u[0] * ca + v[0] * sa;
      const ny = u[1] * ca + v[1] * sa;
      const nz = u[2] * ca + v[2] * sa;
      radNormals.push([nx, ny, nz]);
      botRing.push([p0[0] + nx * r0, p0[1] + ny * r0, p0[2] + nz * r0]);
      topRing.push([p1[0] + nx * r1, p1[1] + ny * r1, p1[2] + nz * r1]);
    }
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      const b0 = botRing[i], b1 = botRing[j];
      const t0 = topRing[i], t1 = topRing[j];
      const n0 = radNormals[i], n1 = radNormals[j];
      // 외향 CCW 와인딩 확인
      const fn = faceNormal(b0, b1, t1);
      if (fn && fn[0] * n0[0] + fn[1] * n0[1] + fn[2] * n0[2] < 0) {
        pushTriSmooth(b0, n0, t1, n1, b1, n1, part);
        pushTriSmooth(b0, n0, t0, n0, t1, n1, part);
      } else {
        pushTriSmooth(b0, n0, b1, n1, t1, n1, part);
        pushTriSmooth(b0, n0, t1, n1, t0, n0, part);
      }
      if (capTop) {
        const upN: Vec3 = [ax, ay, az];
        const capFn = faceNormal(t0, t1, p1);
        if (capFn && capFn[0] * ax + capFn[1] * ay + capFn[2] * az < 0) {
          pushTri(t0, p1, t1, upN, part);
        } else {
          pushTri(t0, t1, p1, upN, part);
        }
      }
    }
  };

  /**
   * 2단 위도 링을 가진 유기적 로우폴리 수관 덩어리(Puff).
   * 면 법선(40%) + 수관 중심 기준 외향 구면 법선(60%)을 블렌딩해 다이아몬드 각짐 없이
   * 부드러운 입체 볼륨과 자연스러운 그늘을 만듭니다.
   */
  const addFoliagePuff = (
    cx: number, cy: number, cz: number,
    rx: number, ry: number, rz: number,
    crownCenter: Vec3,
    sides: number,
    seed: number,
    part: number,
    radialWeight = 0.60,
  ) => {
    const jitter = (idx: number, layer: number) => {
      const s = Math.sin((idx + 1) * 19.37 + layer * 41.13 + seed * 73.1) * 43758.5453;
      return (s - Math.floor(s)) * 2 - 1;
    };
    const bot: Vec3 = [cx, cy - ry * 0.92, cz];
    const top: Vec3 = [cx, cy + ry * 0.96, cz];
    const lowRing: Vec3[] = [];
    const hiRing: Vec3[] = [];
    for (let i = 0; i < sides; i++) {
      const a0 = seed + (i / sides) * Math.PI * 2;
      const a1 = a0 + Math.PI / sides;
      const rLow = 0.88 + 0.14 * jitter(i, 1);
      const rHi = 0.74 + 0.14 * jitter(i, 2);
      const yLow = -0.26 + 0.08 * jitter(i, 3);
      const yHi = 0.38 + 0.08 * jitter(i, 4);
      lowRing.push([cx + Math.cos(a0) * rx * rLow, cy + ry * yLow, cz + Math.sin(a0) * rz * rLow]);
      hiRing.push([cx + Math.cos(a1) * rx * rHi, cy + ry * yHi, cz + Math.sin(a1) * rz * rHi]);
    }
    const pushOut = (a: Vec3, b: Vec3, c: Vec3) => {
      const fn = faceNormal(a, b, c);
      if (!fn) return;
      const mx = (a[0] + b[0] + c[0]) / 3 - cx;
      const my = (a[1] + b[1] + c[1]) / 3 - cy;
      const mz = (a[2] + b[2] + c[2]) / 3 - cz;
      if (fn[0] * mx + fn[1] * my + fn[2] * mz < 0) {
        pushBlendedTri(a, c, b, crownCenter, radialWeight, part);
      } else {
        pushBlendedTri(a, b, c, crownCenter, radialWeight, part);
      }
    };
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      // 하단 캡
      pushOut(lowRing[j], bot, lowRing[i]);
      // 중단 띠 (어긋난 두 링 연결)
      pushOut(lowRing[i], hiRing[i], lowRing[j]);
      pushOut(lowRing[j], hiRing[i], hiRing[j]);
      // 상단 캡
      pushOut(hiRing[i], top, hiRing[j]);
    }
  };

  /** 침엽수(전나무·가문비)의 가지 끝이 처진 불규칙 원뿔 층(Tier). */
  const addConiferTier = (
    cx: number, cz: number,
    yBot: number, yTop: number,
    rBot: number, rTop: number,
    sides: number,
    seed: number,
    part: number,
  ) => {
    const center: Vec3 = [cx, (yBot + yTop) * 0.45, cz];
    const botRing: Vec3[] = [];
    const topRing: Vec3[] = [];
    const botCenter: Vec3 = [cx, yBot + 0.18, cz];
    const topApex: Vec3 = [cx, yTop, cz];
    for (let i = 0; i < sides; i++) {
      const a = seed + (i / sides) * Math.PI * 2;
      const scallop = i % 2 === 0 ? 1.12 : 0.84;
      const droop = i % 2 === 0 ? -0.14 : 0.12;
      botRing.push([cx + Math.cos(a) * rBot * scallop, yBot + droop, cz + Math.sin(a) * rBot * scallop]);
      if (rTop > 0.05) {
        topRing.push([cx + Math.cos(a) * rTop, yTop, cz + Math.sin(a) * rTop]);
      }
    }
    const pushOut = (a: Vec3, b: Vec3, c: Vec3, refY: number) => {
      const fn = faceNormal(a, b, c);
      if (!fn) return;
      const mx = (a[0] + b[0] + c[0]) / 3 - cx;
      const my = (a[1] + b[1] + c[1]) / 3 - refY;
      const mz = (a[2] + b[2] + c[2]) / 3 - cz;
      if (fn[0] * mx + fn[1] * my + fn[2] * mz < 0) {
        pushBlendedTri(a, c, b, center, 0.50, part);
      } else {
        pushBlendedTri(a, b, c, center, 0.50, part);
      }
    };
    for (let i = 0; i < sides; i++) {
      const j = (i + 1) % sides;
      if (rTop > 0.05) {
        pushOut(botRing[i], topRing[i], botRing[j], yBot);
        pushOut(botRing[j], topRing[i], topRing[j], yBot);
      } else {
        pushOut(botRing[i], topApex, botRing[j], yBot);
      }
      // 아래쪽 닫기 (눈높이에서 올려다볼 때 속이 비어 보이지 않게)
      pushOut(botRing[j], botCenter, botRing[i], yTop);
    }
  };

  /** 야자수 잎줄기(Frond) — 3단 아치형 V자 잎을 양면(윗면/아랫면)으로 생성해 아래서 올려다봐도 사라지지 않음. */
  const addPalmFrond = (
    cx: number, cy: number, cz: number,
    yaw: number,
    rise: number,
    droop: number,
    len: number,
    halfWidth: number,
    part: number,
  ) => {
    const fx = Math.cos(yaw), fz = Math.sin(yaw);
    const rx = -fz, rz = fx;
    const steps = 3;
    const widths = [0.22, 1.0, 0.72, 0.08];
    const spine: Vec3[] = [];
    const lefts: Vec3[] = [];
    const rights: Vec3[] = [];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const dist = len * t;
      const y = cy + rise * t - droop * t * t;
      const w = halfWidth * widths[s];
      const vDrop = w * 0.30;
      spine.push([cx + fx * dist, y, cz + fz * dist]);
      lefts.push([cx + fx * dist - rx * w, y - vDrop, cz + fz * dist - rz * w]);
      rights.push([cx + fx * dist + rx * w, y - vDrop, cz + fz * dist + rz * w]);
    }
    const emitBothSides = (a: Vec3, b: Vec3, c: Vec3, preferUp: boolean) => {
      const fn = faceNormal(a, b, c);
      if (!fn) return;
      const flip = preferUp ? fn[1] < 0 : fn[1] > 0;
      const p1 = a, p2 = flip ? c : b, p3 = flip ? b : c;
      const nTop: Vec3 = flip ? [-fn[0], -fn[1], -fn[2]] : fn;
      const nBot: Vec3 = [-nTop[0], -nTop[1], -nTop[2]];
      pushTri(p1, p2, p3, nTop, part);
      pushTri(p1, p3, p2, nBot, part);
    };
    for (let s = 0; s < steps; s++) {
      // 왼쪽 날개
      emitBothSides(spine[s], lefts[s], lefts[s + 1], true);
      emitBothSides(spine[s], lefts[s + 1], spine[s + 1], true);
      // 오른쪽 날개
      emitBothSides(spine[s], rights[s + 1], rights[s], true);
      emitBothSides(spine[s], spine[s + 1], rights[s + 1], true);
    }
  };

  const finish = (): PropMeshPrototype => {
    const vertexCount = pos.length / 3;
    const positions = new Float32Array(pos);
    const normals = new Float32Array(norm);
    const partArr = new Float32Array(parts);
    const interleaved = new Float32Array(vertexCount * 7);
    for (let i = 0; i < vertexCount; i++) {
      const o = i * 7;
      interleaved[o + 0] = positions[i * 3 + 0];
      interleaved[o + 1] = positions[i * 3 + 1];
      interleaved[o + 2] = positions[i * 3 + 2];
      interleaved[o + 3] = normals[i * 3 + 0];
      interleaved[o + 4] = normals[i * 3 + 1];
      interleaved[o + 5] = normals[i * 3 + 2];
      interleaved[o + 6] = partArr[i];
    }
    return { positions, normals, parts: partArr, interleaved, vertexCount };
  };

  return { addTaperBox, addTubeSegment, addFoliagePuff, addConiferTier, addPalmFrond, finish };
}

/** 0: 온대 활엽 가로수·공원수 (느티·은행·벚나무 계열, part=3.0) */
function buildBroadleafTree(): PropMeshPrototype {
  const b = createProtoBuilder();
  // 뿌리 퍼짐 + 6각 줄기 + 3개 주가지
  b.addTubeSegment([0, 0, 0], 0.23, [0.02, 1.35, -0.01], 0.155, 6, 2.0);
  b.addTubeSegment([0.02, 1.30, -0.01], 0.155, [0.05, 3.25, 0.02], 0.115, 6, 2.0);
  b.addTubeSegment([0.04, 2.65, 0.01], 0.095, [0.88, 4.10, 0.36], 0.055, 5, 2.0);
  b.addTubeSegment([0.04, 2.80, 0.01], 0.090, [-0.82, 4.25, 0.42], 0.055, 5, 2.0);
  b.addTubeSegment([0.04, 2.95, 0.01], 0.088, [-0.14, 4.35, -0.88], 0.052, 5, 2.0);

  // 7개 비대칭 수관 덩어리 (부드러운 외향 법선 블렌딩)
  const cc: Vec3 = [0.0, 5.15, 0.0];
  b.addFoliagePuff(0.0, 5.30, 0.0, 1.65, 1.45, 1.65, cc, 7, 0.2, 3.0);
  b.addFoliagePuff(1.22, 4.55, 0.46, 1.32, 1.12, 1.24, cc, 6, 1.1, 3.0);
  b.addFoliagePuff(-1.18, 4.65, 0.54, 1.28, 1.10, 1.26, cc, 6, 2.3, 3.0);
  b.addFoliagePuff(-0.22, 4.70, -1.24, 1.30, 1.12, 1.22, cc, 6, 3.4, 3.0);
  b.addFoliagePuff(0.85, 4.85, -0.95, 1.15, 1.02, 1.12, cc, 6, 4.5, 3.0);
  b.addFoliagePuff(-0.72, 5.95, -0.25, 1.18, 1.08, 1.15, cc, 6, 5.6, 3.0);
  b.addFoliagePuff(0.32, 6.45, 0.28, 1.12, 1.02, 1.10, cc, 6, 6.7, 3.0);
  return b.finish();
}

/** 1: 해송·소나무 (굽은 줄기 + 우산형 층상 수관, part=3.25) */
function buildCoastalPineTree(): PropMeshPrototype {
  const b = createProtoBuilder();
  // 자연스럽게 휘어진 3단 줄기 + 옆으로 뻗는 가지 3개
  b.addTubeSegment([0, 0, 0], 0.24, [0.16, 1.55, 0.08], 0.17, 6, 2.0);
  b.addTubeSegment([0.16, 1.50, 0.08], 0.17, [-0.08, 3.25, 0.18], 0.13, 6, 2.0);
  b.addTubeSegment([-0.08, 3.20, 0.18], 0.13, [0.18, 4.85, -0.06], 0.095, 6, 2.0);
  b.addTubeSegment([-0.04, 3.15, 0.15], 0.095, [-1.42, 3.85, 0.58], 0.055, 5, 2.0);
  b.addTubeSegment([0.08, 3.90, 0.04], 0.090, [1.45, 4.55, -0.45], 0.055, 5, 2.0);
  b.addTubeSegment([0.14, 4.45, -0.02], 0.080, [-0.35, 5.20, -1.18], 0.050, 5, 2.0);

  // 납작하고 넓은 4단 우산형 소나무 수관 패드
  const cc: Vec3 = [0.05, 5.0, 0.0];
  b.addFoliagePuff(-1.45, 4.20, 0.60, 1.55, 0.62, 1.42, cc, 7, 0.8, 3.25, 0.55);
  b.addFoliagePuff(1.42, 4.90, -0.42, 1.62, 0.66, 1.48, cc, 7, 2.1, 3.25, 0.55);
  b.addFoliagePuff(-0.32, 5.55, -1.10, 1.45, 0.60, 1.38, cc, 7, 3.5, 3.25, 0.55);
  b.addFoliagePuff(0.18, 6.25, 0.12, 1.85, 0.78, 1.72, cc, 7, 4.9, 3.25, 0.55);
  return b.finish();
}

/** 2: 아한대·산지 침엽수 (전나무·가문비·삼나무, 5단 불규칙 원뿔, part=3.25) */
function buildConiferTree(): PropMeshPrototype {
  const b = createProtoBuilder();
  b.addTubeSegment([0, 0, 0], 0.22, [0, 3.6, 0], 0.13, 6, 2.0);
  b.addTubeSegment([0, 3.5, 0], 0.13, [0, 7.0, 0], 0.05, 6, 2.0);

  b.addConiferTier(0, 0, 1.65, 3.75, 2.10, 0.95, 8, 0.10, 3.25);
  b.addConiferTier(0, 0, 2.95, 5.05, 1.78, 0.78, 8, 0.48, 3.25);
  b.addConiferTier(0, 0, 4.25, 6.25, 1.45, 0.60, 8, 0.86, 3.25);
  b.addConiferTier(0, 0, 5.45, 7.35, 1.08, 0.42, 8, 1.24, 3.25);
  b.addConiferTier(0, 0, 6.60, 8.65, 0.72, 0.0, 8, 1.62, 3.25);
  return b.finish();
}

/** 3: 열대·아열대 야자수 (곡선 5단 줄기 + 8개 아치형 잎줄기, part=3.5) */
function buildPalmTree(): PropMeshPrototype {
  const b = createProtoBuilder();
  // 우아하게 휘어진 5단 줄기
  const pts: [Vec3, number][] = [
    [[0.00, 0.00, 0.00], 0.24],
    [[0.18, 1.50, 0.06], 0.17],
    [[0.40, 3.15, 0.14], 0.145],
    [[0.52, 4.85, 0.18], 0.125],
    [[0.46, 6.45, 0.14], 0.11],
    [[0.36, 7.55, 0.10], 0.12],
  ];
  for (let i = 0; i < pts.length - 1; i++) {
    b.addTubeSegment(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], 6, 2.0, i === pts.length - 2);
  }
  const top = pts[pts.length - 1][0];
  // 바깥쪽 길게 처지는 잎 6장
  for (let i = 0; i < 6; i++) {
    const yaw = (i / 6) * Math.PI * 2 + 0.25;
    b.addPalmFrond(top[0], top[1] - 0.08, top[2], yaw, 1.05, 2.05, 2.75, 0.46, 3.5);
  }
  // 위쪽으로 솟는 새잎 3장
  for (let i = 0; i < 3; i++) {
    const yaw = (i / 3) * Math.PI * 2 + 0.78;
    b.addPalmFrond(top[0], top[1] + 0.05, top[2], yaw, 1.55, 1.15, 1.95, 0.36, 3.5);
  }
  return b.finish();
}

/** 4: 지중해·건조 수형 (슬림 사이프러스 / 건조지 수목, part=3.75) */
function buildMediterraneanTree(): PropMeshPrototype {
  const b = createProtoBuilder();
  b.addTubeSegment([0, 0, 0], 0.18, [0, 2.1, 0], 0.11, 6, 2.0);
  const cc: Vec3 = [0, 4.4, 0];
  b.addFoliagePuff(0.0, 2.75, 0.0, 0.98, 1.45, 0.98, cc, 7, 0.3, 3.75, 0.58);
  b.addFoliagePuff(0.06, 4.35, -0.05, 0.90, 1.55, 0.90, cc, 7, 1.4, 3.75, 0.58);
  b.addFoliagePuff(-0.05, 5.95, 0.04, 0.72, 1.45, 0.72, cc, 7, 2.5, 3.75, 0.58);
  b.addFoliagePuff(0.02, 7.35, 0.0, 0.46, 1.15, 0.46, cc, 6, 3.6, 3.75, 0.58);
  return b.finish();
}

let cachedTreeProtos: PropMeshPrototype[] | null = null;
let cachedForestClumpProtos: PropMeshPrototype[] | null = null;
let cachedSignalProto: PropMeshPrototype | null = null;

/** 5종 기후·용도별 경량 나무 프로토타입 배열(인덱스 0..4)을 반환합니다. */
export function buildTreePrototypes(): PropMeshPrototype[] {
  if (cachedTreeProtos) return cachedTreeProtos;
  cachedTreeProtos = [
    buildBroadleafTree(),
    buildCoastalPineTree(),
    buildConiferTree(),
    buildPalmTree(),
    buildMediterraneanTree(),
  ];
  return cachedTreeProtos;
}

/**
 * 중·원거리(140 m ~ 3.45 km) 산림 군락용 3면 별형(*) 크로스카드 프로토타입 (6삼각형, 18정점).
 * 0°/60°/120° 3면 교차로 어느 방위·고시점에서도 얇아지지 않으며,
 * 폭 38 m(±19 m), 높이 24 m 규모로 서로 겹치며 연속된 숲 수관층을 형성합니다.
 * 각 면의 법선 (-sin a, 0, cos a)을 이용해 셰이더에서 수평 UV = dot(pos.xz, vec2(n.z, -n.x)) / 19.0 을 복원합니다.
 */
function buildForestClumpProto(part: number): PropMeshPrototype {
  const hw = 19.0;
  const h = 24.0;
  const angles = [0, Math.PI / 3, (2 * Math.PI) / 3];
  const posArr: number[] = [];
  const normArr: number[] = [];
  for (const a of angles) {
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const x0 = -hw * ca, z0 = -hw * sa;
    const x1 = hw * ca, z1 = hw * sa;
    const nx = -sa, nz = ca;
    posArr.push(
      x0, 0, z0,  x1, 0, z1,  x1, h, z1,
      x0, 0, z0,  x1, h, z1,  x0, h, z0,
    );
    for (let k = 0; k < 6; k++) normArr.push(nx, 0, nz);
  }
  const pos = new Float32Array(posArr);
  const norm = new Float32Array(normArr);
  const vertexCount = 18;
  const parts = new Float32Array(vertexCount).fill(part);
  const interleaved = new Float32Array(vertexCount * 7);
  for (let i = 0; i < vertexCount; i++) {
    const o = i * 7;
    interleaved[o + 0] = pos[i * 3 + 0];
    interleaved[o + 1] = pos[i * 3 + 1];
    interleaved[o + 2] = pos[i * 3 + 2];
    interleaved[o + 3] = norm[i * 3 + 0];
    interleaved[o + 4] = norm[i * 3 + 1];
    interleaved[o + 5] = norm[i * 3 + 2];
    interleaved[o + 6] = part;
  }
  return { positions: pos, normals: norm, parts, interleaved, vertexCount };
}

/** 4종 기후별 중·원거리 숲 군락 크로스카드 프로토타입 [0:활엽/혼합, 1:상록/침엽, 2:열대, 3:지중해/건조]. */
export function buildForestClumpPrototypes(): PropMeshPrototype[] {
  if (cachedForestClumpProtos) return cachedForestClumpProtos;
  cachedForestClumpProtos = [
    buildForestClumpProto(7.0),
    buildForestClumpProto(7.25),
    buildForestClumpProto(7.5),
    buildForestClumpProto(7.75),
  ];
  return cachedForestClumpProtos;
}

/** 하위 호환용 단일 프로토타입 반환 (0번 온대 활엽수). */
export function buildTreePrototype(): PropMeshPrototype {
  return buildTreePrototypes()[0];
}

/**
 * 교차로 캔틸레버 신호등 원형 메시 (+X 가 도로 안쪽).
 * part=0: 철주/암, part=4: 신호등 함체, part=5: 적색 렌즈, part=6: 녹색 렌즈.
 */
export function buildSignalPrototype(): PropMeshPrototype {
  if (cachedSignalProto) return cachedSignalProto;
  const b = createProtoBuilder();
  // 1) 수직 기둥 (0 ~ 6.2m)
  b.addTaperBox(-0.14, 0.14, 0.0, 6.20, -0.14, 0.14, 0.72, 0.0);
  // 2) 수평 캔틸레버 암 (+X 로 4.3m)
  b.addTaperBox(0.04, 4.30, 5.55, 5.75, -0.09, 0.09, 1.0, 0.0);
  // 3) 차량용 3구 가로 신호등 함체
  b.addTaperBox(1.85, 3.65, 5.38, 5.92, -0.20, 0.20, 1.0, 4.0);
  // 4) 적색·녹색 렌즈 (양면 ±Z 로 살짝 돌출해 어느 방향에서 봐도 시인성 확보)
  b.addTaperBox(2.02, 2.38, 5.50, 5.80, 0.20, 0.25, 1.0, 5.0);
  b.addTaperBox(2.02, 2.38, 5.50, 5.80, -0.25, -0.20, 1.0, 5.0);
  b.addTaperBox(3.12, 3.48, 5.50, 5.80, 0.20, 0.25, 1.0, 6.0);
  b.addTaperBox(3.12, 3.48, 5.50, 5.80, -0.25, -0.20, 1.0, 6.0);
  // 5) 기둥 측면 보행자 신호 함체
  b.addTaperBox(0.14, 0.42, 2.85, 3.45, -0.15, 0.15, 1.0, 4.0);
  cachedSignalProto = b.finish();
  return cachedSignalProto;
}

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/** 저주파 2D 밸류 노이즈 [0, 1] — 산림 수종이 점묘처럼 흩어지지 않고 자연스러운 군락(Stand)을 이루게 함. */
function standNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return (a + (b - a) * ux) * (1 - uz) + (c + (d - c) * ux) * uz;
}

function pointInFlatRing(px: number, pz: number, ring: Float32Array): boolean {
  let inside = false;
  const n = ring.length >>> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2], zi = ring[i * 2 + 1];
    const xj = ring[j * 2], zj = ring[j * 2 + 1];
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-9) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

type TreeContext = 'street' | 'park' | 'forest';

/**
 * 기후 바이옴별 수고 배율(온대 기준 1.0×):
 * - 자연림: 열대 다우림 ~1.48×(22~30 m), 온대 1.0×(14~20 m), 아한대/타이가 ~0.72×(10~15 m), 건조 관목 ~0.38×(4~8 m)
 * - 도시 가로수: 관수·전정 영향으로 자연림보다 완만한 기후 편차(0.78~1.18×)
 */
function computeBiomeTreeHeightMul(
  biome: { aridity: number; volcanic: number; tropical: number; boreal: number },
  ctx: TreeContext | 'clump',
): number {
  if (ctx === 'street') {
    const trop = 1 + biome.tropical * 0.16;
    const bor = 1 - biome.boreal * 0.12;
    const arid = 1 - biome.aridity * 0.18;
    return Math.max(0.78, Math.min(1.18, trop * bor * arid));
  }
  if (ctx === 'park') {
    const trop = 1 + biome.tropical * 0.28;
    const bor = 1 - biome.boreal * 0.18;
    const arid = 1 - biome.aridity * 0.35;
    return Math.max(0.60, Math.min(1.30, trop * bor * arid));
  }
  if (ctx === 'clump') {
    const trop = 1 + biome.tropical * 0.38;
    const bor = 1 - biome.boreal * 0.26;
    const arid = 1 - biome.aridity * 0.58;
    return Math.max(0.40, Math.min(1.42, trop * bor * arid));
  }
  const trop = 1 + biome.tropical * 0.48;
  const bor = 1 - biome.boreal * 0.28;
  const arid = 1 - biome.aridity * 0.62;
  return Math.max(0.36, Math.min(1.50, trop * bor * arid));
}

/**
 * 위도·경도·바이옴·토지용도(가로수/공원/숲)·해안 인접도에 따라
 * 5종 수형 [0:활엽, 1:해송/소나무, 2:침엽, 3:야자, 4:지중해/건조] 중 하나를 결정론적으로 선택합니다.
 */
function pickTreeSpecies(
  lat: number,
  lon: number,
  biome: { aridity: number; volcanic: number; tropical: number; boreal: number },
  ctx: TreeContext,
  nearCoast: boolean,
  rnd: number,
): number {
  const absLat = Math.abs(lat);
  const isEastAsia = lat >= 24 && lat <= 46 && lon >= 105 && lon <= 150;
  const isMedBand =
    absLat >= 28 &&
    absLat <= 45 &&
    ((lon >= -10 && lon <= 40) ||
      (lon >= -125 && lon <= -114) ||
      (lat < 0 && ((lon >= 112 && lon <= 155) || (lon >= 15 && lon <= 26) || (lon >= -75 && lon <= -68))));

  let w0 = 0.55; // 활엽
  let w1 = 0.15; // 해송·소나무
  let w2 = 0.15; // 침엽
  let w3 = 0.00; // 야자
  let w4 = 0.00; // 지중해·건조

  if (biome.tropical > 0.45) {
    // 열대 · 아열대 다우림
    w0 = ctx === 'street' ? 0.32 : 0.58;
    w1 = 0.04;
    w2 = 0.0;
    w3 = ctx === 'street' ? (nearCoast ? 0.72 : 0.60) : (nearCoast ? 0.52 : 0.34);
    w4 = 0.02;
  } else if (biome.aridity > 0.45) {
    // 사막 · 스텝 건조 지대
    w0 = ctx === 'street' ? 0.22 : 0.15;
    w1 = 0.08;
    w2 = 0.0;
    w3 = ctx === 'street' ? 0.42 : 0.32;
    w4 = ctx === 'street' ? 0.28 : 0.45;
  } else if (biome.boreal > 0.32 || absLat >= 54) {
    // 아한대 · 고위도 침엽수림
    w0 = ctx === 'street' ? 0.48 : (ctx === 'park' ? 0.32 : 0.18);
    w1 = ctx === 'forest' ? 0.14 : 0.12;
    w2 = ctx === 'street' ? 0.40 : (ctx === 'park' ? 0.56 : 0.68);
    w3 = 0.0;
    w4 = 0.0;
  } else if (isEastAsia) {
    // 동아시아 온대·난대 (한국·일본·동부 중국)
    const warmCoastalPalm = absLat < 35.8 && nearCoast ? (ctx === 'street' ? 0.14 : 0.08) : 0.0;
    if (ctx === 'street') {
      w0 = nearCoast ? 0.48 : 0.64;
      w1 = nearCoast ? 0.34 : 0.24;
      w2 = 0.06;
      w3 = warmCoastalPalm;
      w4 = 0.02;
    } else if (ctx === 'park') {
      w0 = 0.46;
      w1 = nearCoast ? 0.40 : 0.30;
      w2 = 0.16;
      w3 = warmCoastalPalm;
      w4 = 0.02;
    } else {
      w0 = 0.36;
      w1 = nearCoast ? 0.30 : 0.22;
      w2 = 0.42;
      w3 = 0.0;
      w4 = 0.0;
    }
  } else if (isMedBand) {
    // 지중해성 기후 (남유럽 · 캘리포니아 · 호주 남부 · 칠레 중부)
    if (ctx === 'street') {
      w0 = 0.32;
      w1 = 0.16;
      w2 = 0.04;
      w3 = nearCoast ? 0.32 : 0.18;
      w4 = 0.30;
    } else if (ctx === 'park') {
      w0 = 0.28;
      w1 = 0.28;
      w2 = 0.06;
      w3 = nearCoast ? 0.18 : 0.08;
      w4 = 0.34;
    } else {
      w0 = 0.25;
      w1 = 0.35;
      w2 = 0.12;
      w3 = 0.0;
      w4 = 0.28;
    }
  } else {
    // 일반 온대 (유럽 · 북미 등)
    const warmPalm = absLat < 34 && nearCoast ? 0.16 : 0.0;
    if (ctx === 'street') {
      w0 = 0.74;
      w1 = 0.10;
      w2 = 0.08;
      w3 = warmPalm;
      w4 = 0.04;
    } else if (ctx === 'park') {
      w0 = 0.56;
      w1 = 0.18;
      w2 = 0.22;
      w3 = warmPalm * 0.5;
      w4 = 0.04;
    } else {
      w0 = 0.44;
      w1 = 0.14;
      w2 = 0.42;
      w3 = 0.0;
      w4 = 0.0;
    }
  }

  const sum = w0 + w1 + w2 + w3 + w4;
  if (sum <= 1e-6) return 0;
  let r = rnd * sum;
  if ((r -= w0) < 0) return 0;
  if ((r -= w1) < 0) return 1;
  if ((r -= w2) < 0) return 2;
  if ((r -= w3) < 0) return 3;
  return 4;
}

/**
 * UrbanMaskResult 에서 보도 가로수(가로등 사이)와 공원·녹지·숲 나무 좌표를
 * 위도·경도·기후·해안 인접도에 맞춰 5종 수형별 인스턴스 배열로 추출합니다.
 * 물, 아스팔트 차도, 건물 발자국, 다리·고가 상판 위는 모두 자동으로 제외합니다.
 */
export function extractStreetTreesBySpecies(
  mask: UrbanMaskResult | null | undefined,
  decks: readonly BridgeDeck[] | null | undefined,
  opts: TreeExtractOptions = {},
): (StreetPropInstances | null)[] {
  const empty: (StreetPropInstances | null)[] = Array.from({ length: TREE_SPECIES_COUNT }, () => null);
  if (!mask) return empty;

  const maxRadiusM = opts.maxRadiusM ?? 240;
  const lat = Number.isFinite(opts.lat) ? opts.lat! : 37.5665;
  const lon = Number.isFinite(opts.lon) ? opts.lon! : 126.978;
  const deckDx = opts.deckOffset?.dx ?? 0;
  const deckDz = opts.deckOffset?.dz ?? 0;
  const biome = computeBiomeProfile(lat, lon);

  const maxR2 = maxRadiusM * maxRadiusM;
  const road = mask.roadMask;
  const bldMask = mask.bld;
  const waterHi = mask.waterHi;
  const lc = mask.landcover;
  const lcSize = mask.size;
  const lcHalfM = mask.halfM;

  // 근거리 건물 발자국 AABB 선계산 (수관 반경 2.8m 마진) + 24m 공간 해시
  const bldBoxes: { minX: number; maxX: number; minZ: number; maxZ: number; ring: Float32Array }[] = [];
  const BLD_CELL = 24;
  const TREE_CLEAR_R = 2.8;
  const bldGrid = new Map<number, number[]>();
  const bldKey = (cx: number, cz: number) => cx * 65536 + cz;
  if (mask.footprints) {
    const lim = maxRadiusM + 40;
    for (let i = 0; i < mask.footprints.length; i++) {
      const r = mask.footprints[i];
      if (r.length < 6) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k + 1 < r.length; k += 2) {
        const x = r[k], z = r[k + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      if (maxX < -lim || minX > lim || maxZ < -lim || minZ > lim) continue;
      const b = { minX: minX - TREE_CLEAR_R, maxX: maxX + TREE_CLEAR_R, minZ: minZ - TREE_CLEAR_R, maxZ: maxZ + TREE_CLEAR_R, ring: r };
      const idx = bldBoxes.length;
      bldBoxes.push(b);
      const x0 = Math.floor(b.minX / BLD_CELL) + 32768;
      const x1 = Math.floor(b.maxX / BLD_CELL) + 32768;
      const z0 = Math.floor(b.minZ / BLD_CELL) + 32768;
      const z1 = Math.floor(b.maxZ / BLD_CELL) + 32768;
      for (let cz = z0; cz <= z1; cz++) {
        for (let cx = x0; cx <= x1; cx++) {
          const k = bldKey(cx, cz);
          let arr = bldGrid.get(k);
          if (!arr) { arr = []; bldGrid.set(k, arr); }
          arr.push(idx);
        }
      }
    }
  }

  const sampleWaterHi = (x: number, z: number): number => {
    if (!waterHi || waterHi.size <= 0) return 0;
    const u = ((x + waterHi.halfM) / (2 * waterHi.halfM)) * waterHi.size;
    const v = ((z + waterHi.halfM) / (2 * waterHi.halfM)) * waterHi.size;
    const c = Math.floor(u), r = Math.floor(v);
    if (c < 0 || c >= waterHi.size || r < 0 || r >= waterHi.size) return 0;
    return waterHi.data[r * waterHi.size + c];
  };

  const isNearWaterOrBeach = (x: number, z: number): boolean => {
    if (waterHi && waterHi.size > 0) {
      if (
        sampleWaterHi(x + 38, z) > 120 ||
        sampleWaterHi(x - 38, z) > 120 ||
        sampleWaterHi(x, z + 38) > 120 ||
        sampleWaterHi(x, z - 38) > 120
      ) {
        return true;
      }
    }
    if (lc && lcSize > 0 && lc.length >= lcSize * lcSize * 4) {
      const u = ((x + lcHalfM) / (2 * lcHalfM)) * lcSize;
      const v = ((z + lcHalfM) / (2 * lcHalfM)) * lcSize;
      const c = Math.floor(u), r = Math.floor(v);
      if (c >= 0 && c < lcSize && r >= 0 && r < lcSize) {
        if (lc[(r * lcSize + c) * 4 + 3] >= 65) return true;
      }
    }
    return false;
  };

  const sampleGrid = (grid: { data: Uint8Array; size: number; halfM: number } | undefined, x: number, z: number): number => {
    if (!grid || grid.size <= 0) return 0;
    const u = ((x + grid.halfM) / (2 * grid.halfM)) * grid.size;
    const v = ((z + grid.halfM) / (2 * grid.halfM)) * grid.size;
    const c = Math.floor(u), r = Math.floor(v);
    if (c < 0 || c >= grid.size || r < 0 || r >= grid.size) return 0;
    return grid.data[r * grid.size + c];
  };

  const isClear = (x: number, z: number): boolean => {
    const r2 = x * x + z * z;
    if (r2 < 36 || r2 > maxR2) return false;
    // 중심 + 2.8m 4방향 반경 검사로 수관이 물·차도·건물 외벽에 파고들지 않도록 차단
    if (
      sampleWaterHi(x, z) > 60 ||
      sampleWaterHi(x + TREE_CLEAR_R, z) > 100 || sampleWaterHi(x - TREE_CLEAR_R, z) > 100 ||
      sampleWaterHi(x, z + TREE_CLEAR_R) > 100 || sampleWaterHi(x, z - TREE_CLEAR_R) > 100
    ) return false;
    if (road && road.size > 0) {
      if (
        sampleGrid(road, x, z) > 110 ||
        sampleGrid(road, x + TREE_CLEAR_R, z) > 140 || sampleGrid(road, x - TREE_CLEAR_R, z) > 140 ||
        sampleGrid(road, x, z + TREE_CLEAR_R) > 140 || sampleGrid(road, x, z - TREE_CLEAR_R) > 140
      ) return false;
    }
    if (bldMask && bldMask.size > 0) {
      if (
        sampleGrid(bldMask, x, z) > 45 ||
        sampleGrid(bldMask, x + TREE_CLEAR_R, z) > 75 || sampleGrid(bldMask, x - TREE_CLEAR_R, z) > 75 ||
        sampleGrid(bldMask, x, z + TREE_CLEAR_R) > 75 || sampleGrid(bldMask, x, z - TREE_CLEAR_R) > 75
      ) return false;
    }
    if (decks && decks.length > 0 && deckAt(decks, x + deckDx, z + deckDz, 6.5)) return false;
    const bucket = bldGrid.get(bldKey(Math.floor(x / BLD_CELL) + 32768, Math.floor(z / BLD_CELL) + 32768));
    if (bucket) {
      for (let i = 0; i < bucket.length; i++) {
        const b = bldBoxes[bucket[i]];
        if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
          if (
            pointInFlatRing(x, z, b.ring) ||
            pointInFlatRing(x + TREE_CLEAR_R, z, b.ring) || pointInFlatRing(x - TREE_CLEAR_R, z, b.ring) ||
            pointInFlatRing(x, z + TREE_CLEAR_R, b.ring) || pointInFlatRing(x, z - TREE_CLEAR_R, b.ring)
          ) return false;
        }
      }
    }
    return true;
  };

  const isNearBuildingOrRoad = (x: number, z: number): boolean => {
    const cx0 = Math.floor(x / BLD_CELL) + 32768;
    const cz0 = Math.floor(z / BLD_CELL) + 32768;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (bldGrid.has(bldKey(cx0 + dx, cz0 + dz))) return true;
      }
    }
    if (road && road.size > 0) {
      const checkRoad = (px: number, pz: number) => {
        const u = ((px + road.halfM) / (2 * road.halfM)) * road.size;
        const v = ((pz + road.halfM) / (2 * road.halfM)) * road.size;
        const c = Math.floor(u), r = Math.floor(v);
        if (c < 0 || c >= road.size || r < 0 || r >= road.size) return false;
        return road.data[(r * road.size + c)] > 110;
      };
      if (checkRoad(x + 22, z) || checkRoad(x - 22, z) || checkRoad(x, z + 22) || checkRoad(x, z - 22)) {
        return true;
      }
    }
    return false;
  };

  const MAX_TREES = 1200;
  const STREET_TREE_CAP = 400;
  const SPATIAL_CELL = 9.0;
  const placedCoords: number[] = [];
  const spatialGrid = new Map<number, number[]>();
  const spKey = (cx: number, cz: number) => cx * 100003 + cz;
  const xzBuckets: number[][] = Array.from({ length: TREE_SPECIES_COUNT }, () => []);
  const dirBuckets: number[][] = Array.from({ length: TREE_SPECIES_COUNT }, () => []);
  let totalPlaced = 0;

  const hasNearbyTree = (x: number, z: number, minDist: number): boolean => {
    const minD2 = minDist * minDist;
    const cx0 = Math.floor(x / SPATIAL_CELL);
    const cz0 = Math.floor(z / SPATIAL_CELL);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = spatialGrid.get(spKey(cx0 + dx, cz0 + dz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const idx = arr[i];
          const px = placedCoords[idx];
          const pz = placedCoords[idx + 1];
          const ddx = x - px;
          const ddz = z - pz;
          if (ddx * ddx + ddz * ddz < minD2) return true;
        }
      }
    }
    return false;
  };

  const tryPlace = (
    x: number,
    z: number,
    minScale: number,
    maxScale: number,
    ctx: TreeContext,
    minSpacingM = 9.0,
  ): boolean => {
    if (totalPlaced >= MAX_TREES) return false;
    if (hasNearbyTree(x, z, minSpacingM)) return false;
    if (!isClear(x, z)) return false;

    const idx = placedCoords.length;
    placedCoords.push(x, z);
    const k = spKey(Math.floor(x / SPATIAL_CELL), Math.floor(z / SPATIAL_CELL));
    let bucket = spatialGrid.get(k);
    if (!bucket) {
      bucket = [];
      spatialGrid.set(k, bucket);
    }
    bucket.push(idx);

    const h1 = hash2(x, z);
    const h2 = hash2(x + 17.3, z - 31.7);
    const h3 = hash2(x * 1.37 + 5.1, z * 0.91 - 2.3);
    // 숲에서는 저주파 군락 노이즈(72%)로 활엽·소나무·침엽이 자연스러운 패치(Stand)를 이루게 함
    const standRnd = ctx === 'forest' ? standNoise2D(x / 95.0, z / 95.0) * 0.72 + h3 * 0.28 : h3;
    const nearCoast = isNearWaterOrBeach(x, z);
    const species = pickTreeSpecies(lat, lon, biome, ctx, nearCoast, standRnd);

    // 수종별 + 기후 바이옴별 자연스러운 수고 편차
    const speciesScaleMul = species === 3 ? 1.06 : species === 2 && ctx === 'forest' ? 1.14 : species === 4 ? 0.94 : 1.0;
    const biomeHeightMul = computeBiomeTreeHeightMul(biome, ctx);
    const scale = (minScale + (maxScale - minScale) * h1) * speciesScaleMul * biomeHeightMul;
    const ang = h2 * Math.PI * 2;
    xzBuckets[species].push(x, z);
    dirBuckets[species].push(Math.cos(ang) * scale, Math.sin(ang) * scale);
    totalPlaced++;
    return true;
  };

  // 1) 보도 가로수 — 가로등 사이(도로 접선 방향 ±11.5m, 보도 안쪽으로 0.9m), 최대 400그루로 제한해 공원·숲 예산 보장
  if (mask.lamps && mask.lampDirs && mask.lamps.length >= 2) {
    const lamps = mask.lamps;
    const dirs = mask.lampDirs;
    for (let i = 0; i + 1 < lamps.length && totalPlaced < STREET_TREE_CAP; i += 2) {
      const lx = lamps[i], lz = lamps[i + 1];
      if (lx * lx + lz * lz > (maxRadiusM + 20) * (maxRadiusM + 20)) continue;
      let fx = dirs[i] ?? 1, fz = dirs[i + 1] ?? 0;
      const fl = Math.hypot(fx, fz);
      if (fl > 1e-3) { fx /= fl; fz /= fl; } else { fx = 1; fz = 0; }
      const tx = -fz, tz = fx;
      for (const sgn of [1, -1]) {
        if (totalPlaced >= STREET_TREE_CAP) break;
        const px = lx - fx * 0.9 + tx * 11.5 * sgn;
        const pz = lz - fz * 0.9 + tz * 11.5 * sgn;
        tryPlace(px, pz, 0.78, 1.16, 'street', 9.0);
      }
    }
  }

  if (lc && lcSize > 0 && lc.length >= lcSize * lcSize * 4) {
    // 2) 카메라 바로 주변(6~68 m) 숲·공원 근접 링 — 최대 340그루
    const innerMaxR = Math.min(68, maxRadiusM);
    const innerMaxR2 = innerMaxR * innerMaxR;
    const innerCap = Math.min(MAX_TREES, totalPlaced + 340);
    const innerStep = 6.5;
    const innerLim = Math.floor(innerMaxR / innerStep) * innerStep;
    for (let gz = -innerLim; gz <= innerLim && totalPlaced < innerCap; gz += innerStep) {
      for (let gx = -innerLim; gx <= innerLim && totalPlaced < innerCap; gx += innerStep) {
        const jx = (hash2(gx * 0.83 + 1.7, gz * 1.29 - 3.3) - 0.5) * 4.4;
        const jz = (hash2(gx * 1.17 - 4.9, gz * 0.71 + 2.1) - 0.5) * 4.4;
        const x = gx + jx;
        const z = gz + jz;
        const d2 = x * x + z * z;
        if (d2 < 36 || d2 > innerMaxR2) continue;
        const u = ((x + lcHalfM) / (2 * lcHalfM)) * lcSize;
        const v = ((z + lcHalfM) / (2 * lcHalfM)) * lcSize;
        const c = Math.floor(u), r = Math.floor(v);
        if (c < 0 || c >= lcSize || r < 0 || r >= lcSize) continue;
        const o = (r * lcSize + c) * 4;
        const forest = lc[o];
        const grass = lc[o + 1];
        if (forest < 80 && grass < 90) continue;
        const isForest = forest >= 80;
        const prob = isForest ? 0.90 : 0.65;
        if (hash2(gx * 2.31 + 5.7, gz * 1.63 - 8.1) > prob) continue;
        if (isForest) {
          const isUnderstory = hash2(gx * 1.49 - 2.3, gz * 2.07 + 4.1) < 0.30;
          if (isUnderstory) {
            tryPlace(x, z, 0.68, 1.05, 'forest', 5.2);
          } else {
            tryPlace(x, z, 1.28, 2.05, 'forest', 5.2);
          }
        } else {
          tryPlace(x, z, 0.85, 1.32, 'park', 7.2);
        }
      }
    }

    // 3) 동심원 링(68~150m → 150~240m)으로 근거리 공원·녹지·숲 가장자리를 전방위 균등 채우기 (240m 밖 넓은 숲은 forestClump가 전담)
    const outerRings: { minR: number; maxR: number; step: number; spacing: number; budget: number }[] = [
      { minR: innerMaxR, maxR: Math.min(150, maxRadiusM), step: 10, spacing: 8.5, budget: 320 },
      { minR: 150, maxR: maxRadiusM, step: 13, spacing: 9.5, budget: 240 },
    ];
    for (const ring of outerRings) {
      if (ring.maxR <= ring.minR || totalPlaced >= MAX_TREES) continue;
      const ringCap = Math.min(MAX_TREES, totalPlaced + ring.budget);
      const minR2 = ring.minR * ring.minR;
      const ringMaxR2 = ring.maxR * ring.maxR;
      const lim = Math.floor(ring.maxR / ring.step) * ring.step;
      const candidates: { x: number; z: number; isForest: boolean; edge: boolean; ord: number }[] = [];
      for (let gz = -lim; gz <= lim; gz += ring.step) {
        for (let gx = -lim; gx <= lim; gx += ring.step) {
          const jx = (hash2(gx * 0.73, gz * 1.19) - 0.5) * ring.step * 0.72;
          const jz = (hash2(gx * 1.41 + 9.2, gz * 0.67 - 5.1) - 0.5) * ring.step * 0.72;
          const x = gx + jx;
          const z = gz + jz;
          const d2 = x * x + z * z;
          if (d2 < minR2 || d2 > ringMaxR2) continue;
          const u = ((x + lcHalfM) / (2 * lcHalfM)) * lcSize;
          const v = ((z + lcHalfM) / (2 * lcHalfM)) * lcSize;
          const c = Math.floor(u), r = Math.floor(v);
          if (c < 0 || c >= lcSize || r < 0 || r >= lcSize) continue;
          const o = (r * lcSize + c) * 4;
          const forest = lc[o];
          const grass = lc[o + 1];
          if (forest < 80 && grass < 90) continue;
          const isForest = forest >= 80;
          const prob = isForest ? 0.88 : 0.64;
          if (hash2(gx * 2.13 + 3.1, gz * 1.77 + 7.9) > prob) continue;
          const edge = isForest && isNearBuildingOrRoad(x, z);
          candidates.push({ x, z, isForest, edge, ord: hash2(gx * 3.17 - 1.3, gz * 2.71 + 4.9) });
        }
      }
      // 북→남 편향 제거: 해시 순서로 전방위 균등 배치(숲 경계 대형 수목 우선)
      candidates.sort((a, b) => (a.edge !== b.edge ? (a.edge ? -1 : 1) : a.ord - b.ord));
      for (let i = 0; i < candidates.length && totalPlaced < ringCap; i++) {
        const it = candidates[i];
        if (it.edge) {
          tryPlace(it.x, it.z, 1.38, 2.08, 'forest', ring.spacing);
        } else if (it.isForest) {
          tryPlace(it.x, it.z, 1.18, 1.78, 'forest', ring.spacing);
        } else {
          tryPlace(it.x, it.z, 0.85, 1.32, 'park', ring.spacing);
        }
      }
    }
  }

  return xzBuckets.map((xz, i) =>
    xz.length > 0 ? { xz: new Float32Array(xz), dirs: new Float32Array(dirBuckets[i]) } : null,
  );
}

/**
 * 중·원거리(145 m ~ 3.4 km) 산림 영역에 3면 별형 크로스카드 숲 군락을 2~3배 중첩 밀도로 배치합니다.
 * 가까운 링(145~900 m)부터 중거리(900~2100 m), 원거리(2100~3400 m) 순으로 채워
 * 산사면과 능선을 틈 없이 덮는 연속된 숲 캐노피를 만듭니다.
 */
export function extractForestClumps(
  mask: UrbanMaskResult | null | undefined,
  decks: readonly BridgeDeck[] | null | undefined,
  opts: TreeExtractOptions = {},
): (StreetPropInstances | null)[] {
  const empty: (StreetPropInstances | null)[] = Array.from({ length: FOREST_CLUMP_SPECIES_COUNT }, () => null);
  if (!mask || !mask.landcover || mask.size <= 0) return empty;

  const lc = mask.landcover;
  const lcSize = mask.size;
  const lcHalfM = mask.halfM;
  if (lc.length < lcSize * lcSize * 4) return empty;

  const lat = Number.isFinite(opts.lat) ? opts.lat! : 37.5665;
  const lon = Number.isFinite(opts.lon) ? opts.lon! : 126.978;
  const deckDx = opts.deckOffset?.dx ?? 0;
  const deckDz = opts.deckOffset?.dz ?? 0;
  const biome = computeBiomeProfile(lat, lon);
  const absLat = Math.abs(lat);
  const isEastAsia = lat >= 24 && lat <= 46 && lon >= 105 && lon <= 150;
  const isMedBand =
    absLat >= 28 &&
    absLat <= 45 &&
    ((lon >= -10 && lon <= 40) ||
      (lon >= -125 && lon <= -114) ||
      (lat < 0 && ((lon >= 112 && lon <= 155) || (lon >= 15 && lon <= 26) || (lon >= -75 && lon <= -68))));

  const water = mask.water;
  const bld = mask.bld;
  const road = mask.roadMask;

  const isNearCoastClump = (x: number, z: number): boolean => {
    const checkW = (px: number, pz: number): boolean => {
      const u = ((px + lcHalfM) / (2 * lcHalfM)) * lcSize;
      const v = ((pz + lcHalfM) / (2 * lcHalfM)) * lcSize;
      const c = Math.floor(u), r = Math.floor(v);
      if (c < 0 || c >= lcSize || r < 0 || r >= lcSize) return false;
      if (water && water.length >= lcSize * lcSize && water[r * lcSize + c] > 90) return true;
      return lc[(r * lcSize + c) * 4 + 3] >= 65;
    };
    return checkW(x + 80, z) || checkW(x - 80, z) || checkW(x, z + 80) || checkW(x, z - 80);
  };

  const pickClumpSpecies = (rnd: number, nearCoast: boolean): number => {
    if (biome.tropical > 0.45) return rnd < (nearCoast ? 0.84 : 0.72) ? 2 : 0;
    if (biome.aridity > 0.45) return rnd < 0.68 ? 3 : 1;
    if (biome.boreal > 0.32 || absLat >= 54) return rnd < 0.80 ? 1 : 0;
    if (isEastAsia) return rnd < (nearCoast ? 0.72 : 0.56) ? 1 : 0;
    if (isMedBand) return rnd < (nearCoast ? 0.46 : 0.38) ? 3 : rnd < 0.78 ? 1 : 0;
    return rnd < (nearCoast ? 0.58 : 0.48) ? 1 : 0;
  };

  const sampleClumpGrid = (grid: { data: Uint8Array; size: number; halfM: number } | undefined, x: number, z: number): number => {
    if (!grid || grid.size <= 0) return 0;
    const u = ((x + grid.halfM) / (2 * grid.halfM)) * grid.size;
    const v = ((z + grid.halfM) / (2 * grid.halfM)) * grid.size;
    const c = Math.floor(u), r = Math.floor(v);
    if (c < 0 || c >= grid.size || r < 0 || r >= grid.size) return 0;
    return grid.data[r * grid.size + c];
  };

  const sampleWaterAt = (x: number, z: number): number => {
    if (!water || water.length < lcSize * lcSize) return 0;
    const u = ((x + lcHalfM) / (2 * lcHalfM)) * lcSize;
    const v = ((z + lcHalfM) / (2 * lcHalfM)) * lcSize;
    const c = Math.floor(u), r = Math.floor(v);
    if (c < 0 || c >= lcSize || r < 0 || r >= lcSize) return 0;
    return water[r * lcSize + c];
  };

  const isForestClear = (x: number, z: number, clearR: number): boolean => {
    const u = ((x + lcHalfM) / (2 * lcHalfM)) * lcSize;
    const v = ((z + lcHalfM) / (2 * lcHalfM)) * lcSize;
    const c = Math.floor(u), r = Math.floor(v);
    if (c < 0 || c >= lcSize || r < 0 || r >= lcSize) return false;
    const o = (r * lcSize + c) * 4;
    const forest = lc[o];
    const grass = lc[o + 1];
    // 산림(forest>=75) 및 넓은 비도시 공원 녹지(grass>=135)까지 포함
    if (forest < 75 && grass < 135) return false;
    // 중심 + 반경 4방향 검사로 넓은 군락 오브젝트가 물·건물·도로·고가도로를 덮지 않게 차단
    if (
      sampleWaterAt(x, z) > 50 ||
      sampleWaterAt(x + clearR, z) > 85 || sampleWaterAt(x - clearR, z) > 85 ||
      sampleWaterAt(x, z + clearR) > 85 || sampleWaterAt(x, z - clearR) > 85
    ) return false;
    if (bld && bld.size > 0) {
      if (
        sampleClumpGrid(bld, x, z) > 35 ||
        sampleClumpGrid(bld, x + clearR, z) > 55 || sampleClumpGrid(bld, x - clearR, z) > 55 ||
        sampleClumpGrid(bld, x, z + clearR) > 55 || sampleClumpGrid(bld, x, z - clearR) > 55
      ) return false;
    }
    if (road && road.size > 0 && Math.abs(x) < road.halfM && Math.abs(z) < road.halfM) {
      if (
        sampleClumpGrid(road, x, z) > 85 ||
        sampleClumpGrid(road, x + clearR, z) > 120 || sampleClumpGrid(road, x - clearR, z) > 120 ||
        sampleClumpGrid(road, x, z + clearR) > 120 || sampleClumpGrid(road, x, z - clearR) > 120
      ) return false;
    }
    if (decks && decks.length > 0 && deckAt(decks, x + deckDx, z + deckDz, 13.0)) return false;
    return true;
  };

  // 총 상한 7500 → 5000(-33%)로 절감하되, 큰 군락 스케일·넓은 간격·링별 공정 예산으로 산·대형 공원을 전방위 균등 채움
  const MAX_CLUMPS = 5000;
  const xzBuckets: number[][] = Array.from({ length: FOREST_CLUMP_SPECIES_COUNT }, () => []);
  const dirBuckets: number[][] = Array.from({ length: FOREST_CLUMP_SPECIES_COUNT }, () => []);
  let total = 0;

  const rings: { minR: number; maxR: number; step: number; minScale: number; maxScale: number; clearR: number; budget: number }[] = [
    { minR: 110, maxR: 850, step: 26, minScale: 1.22, maxScale: 1.72, clearR: 10, budget: 2000 },
    { minR: 850, maxR: 2100, step: 42, minScale: 1.65, maxScale: 2.35, clearR: 14, budget: 1700 },
    { minR: 2100, maxR: Math.min(3400, lcHalfM - 30), step: 64, minScale: 2.20, maxScale: 3.00, clearR: 18, budget: 1300 },
  ];

  for (const ring of rings) {
    if (ring.maxR <= ring.minR || total >= MAX_CLUMPS) continue;
    const ringCap = Math.min(MAX_CLUMPS, total + ring.budget);
    const minR2 = ring.minR * ring.minR;
    const maxR2 = ring.maxR * ring.maxR;
    const lim = Math.floor(ring.maxR / ring.step) * ring.step;
    const cands: { x: number; z: number; ord: number }[] = [];
    for (let gz = -lim; gz <= lim; gz += ring.step) {
      for (let gx = -lim; gx <= lim; gx += ring.step) {
        const jx = (hash2(gx * 0.61 + 2.3, gz * 0.97 - 5.1) - 0.5) * ring.step * 0.72;
        const jz = (hash2(gx * 1.13 - 3.7, gz * 0.53 + 8.9) - 0.5) * ring.step * 0.72;
        const x = gx + jx;
        const z = gz + jz;
        const d2 = x * x + z * z;
        if (d2 < minR2 || d2 > maxR2) continue;
        if (!isForestClear(x, z, ring.clearR)) continue;
        cands.push({ x, z, ord: hash2(gx * 2.41 - 3.1, gz * 1.87 + 6.7) });
      }
    }
    // 북→남 편향 제거: 해시 순서로 전방위 균등 배치
    if (cands.length > ringCap - total) {
      cands.sort((a, b) => a.ord - b.ord);
    }
    const biomeHeightMul = computeBiomeTreeHeightMul(biome, 'clump');
    for (let i = 0; i < cands.length && total < ringCap; i++) {
      const { x, z } = cands[i];
      const h1 = hash2(x * 0.77 + 1.9, z * 0.83 - 3.1);
      const h2 = hash2(x * 1.23 - 7.4, z * 0.67 + 5.2);
      const h3 = hash2(x * 0.43 + 9.1, z * 1.31 - 2.8);
      const standRnd = standNoise2D(x / 130.0, z / 130.0) * 0.74 + h3 * 0.26;
      const species = pickClumpSpecies(standRnd, isNearCoastClump(x, z));
      const scale = (ring.minScale + (ring.maxScale - ring.minScale) * h1) * biomeHeightMul;
      const ang = h2 * Math.PI * 2;
      xzBuckets[species].push(x, z);
      dirBuckets[species].push(Math.cos(ang) * scale, Math.sin(ang) * scale);
      total++;
    }
  }

  return xzBuckets.map((xz, i) =>
    xz.length > 0 ? { xz: new Float32Array(xz), dirs: new Float32Array(dirBuckets[i]) } : null,
  );
}

/** 하위 호환용 단일 인스턴스 배열 반환 (모든 수종 병합). */
export function extractStreetTrees(
  mask: UrbanMaskResult | null | undefined,
  decks: readonly BridgeDeck[] | null | undefined,
  maxRadiusM = 420,
): StreetPropInstances | null {
  const bySpecies = extractStreetTreesBySpecies(mask, decks, { maxRadiusM });
  let total = 0;
  for (const s of bySpecies) if (s) total += s.xz.length;
  if (total === 0) return null;
  const xz = new Float32Array(total);
  const dirs = new Float32Array(total);
  let off = 0;
  for (const s of bySpecies) {
    if (!s) continue;
    xz.set(s.xz, off);
    dirs.set(s.dirs, off);
    off += s.xz.length;
  }
  return { xz, dirs };
}

const SIGNAL_ROAD_CLASSES = new Set(['trunk', 'primary', 'secondary', 'tertiary']);
const SIGNAL_LAYERS = new Set(['transportation']);

/**
 * 이미 캐시된 z=13 MVT transportation 타일에서 3지 이상 간선도로 평면 교차점을 탐지해
 * 실제 그려진 도로(`mask.roadMask`) 연석·횡단보도 바깥 보도 위에 신호등을 정렬·배치합니다.
 * 캔틸레버 암(+X)은 보도에서 차로 안쪽으로 정확히 수직 돌출하도록 맞춥니다.
 */
export async function loadTrafficSignals(
  lat: number,
  lon: number,
  loader: BridgeMvtLoader,
  maxRadiusM = 420,
  signal?: AbortSignal,
  mask?: UrbanMaskResult | null,
): Promise<StreetPropInstances | null> {
  const tiles = loader.tileListForRadius(lat, lon, maxRadiusM + 80, 13);
  const mPerDegLat = 111320;
  const mPerDegLon = 111320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180));

  interface NodeInfo {
    xSum: number;
    zSum: number;
    count: number;
    maxWidthM: number;
    arms: { dx: number; dz: number; w: number }[];
  }
  const nodes = new Map<number, NodeInfo>();
  const BUCKET_M = 4.0;
  const nodeKey = (x: number, z: number) => Math.round(x / BUCKET_M) * 100003 + Math.round(z / BUCKET_M);

  const addArm = (x: number, z: number, dx: number, dz: number, w: number) => {
    const k = nodeKey(x, z);
    let info = nodes.get(k);
    if (!info) {
      info = { xSum: 0, zSum: 0, count: 0, maxWidthM: w, arms: [] };
      nodes.set(k, info);
    }
    info.xSum += x;
    info.zSum += z;
    info.count += 1;
    if (w > info.maxWidthM) info.maxWidthM = w;
    // 이미 비슷한 방향(22° 이내)의 arm 이 있으면 중복 등록하지 않음
    for (let i = 0; i < info.arms.length; i++) {
      if (info.arms[i].dx * dx + info.arms[i].dz * dz > 0.927) {
        if (w > info.arms[i].w) info.arms[i].w = w;
        return;
      }
    }
    info.arms.push({ dx, dz, w });
  };

  /** 교차점 정점에서 폴리라인을 18m 따라가 짧은 모따기/회전차로 조각에 흔들리지 않는 실제 도로 축 방향을 구합니다. */
  const walkDir = (
    pts: readonly { x: number; z: number }[],
    startIdx: number,
    step: 1 | -1,
    targetDistM = 18,
  ): { dx: number; dz: number } | null => {
    const origin = pts[startIdx];
    let acc = 0;
    let initDx = 0;
    let initDz = 0;
    let hasInit = false;
    let endX = origin.x;
    let endZ = origin.z;

    for (let i = startIdx; ; i += step) {
      const next = i + step;
      if (next < 0 || next >= pts.length) break;
      const ax = pts[i].x, az = pts[i].z;
      const bx = pts[next].x, bz = pts[next].z;
      const segDx = bx - ax, segDz = bz - az;
      const segLen = Math.hypot(segDx, segDz);
      if (segLen < 0.2) continue;
      const sux = segDx / segLen, suz = segDz / segLen;
      if (!hasInit || (acc < 4.0 && segLen >= 8.0)) {
        initDx = sux;
        initDz = suz;
        hasInit = true;
      } else if (acc >= 4.0 && initDx * sux + initDz * suz < 0.766) {
        // 40° 이상 급격히 꺾이는 코너 이전까지만 도로 직선 축으로 인정
        break;
      }
      if (acc + segLen >= targetDistM) {
        const t = (targetDistM - acc) / segLen;
        endX = ax + segDx * t;
        endZ = az + segDz * t;
        acc = targetDistM;
        break;
      }
      acc += segLen;
      endX = bx;
      endZ = bz;
    }

    const dx = endX - origin.x;
    const dz = endZ - origin.z;
    const len = Math.hypot(dx, dz);
    if (len < 3.5) return null;
    return { dx: dx / len, dz: dz / len };
  };

  const prebakedJunctions: { x: number; z: number; d2: number; w: number; arms: { dx: number; dz: number; w: number }[] }[] = [];
  const maxR2Init = maxRadiusM * maxRadiusM;

  await Promise.all(
    tiles.map(async (tc) => {
      try {
        // 1순위: 사전 베이킹된 SIG1 타일이 있으면 protobuf 디코딩·walkDir 탐색 없이 교차점 노드를 바로 적재
        const sigRaw = await fetchCustomSignalsTile(tc.z, tc.x, tc.y, signal);
        if (sigRaw && !signal?.aborted) {
          const decoded = decodeSig1Tile(sigRaw);
          if (decoded) {
            for (const jn of decoded.junctions) {
              const x = (jn.lon - lon) * mPerDegLon;
              const z = -(jn.lat - lat) * mPerDegLat;
              const d2 = x * x + z * z;
              if (d2 < 64 || d2 > maxR2Init) continue;
              prebakedJunctions.push({ x, z, d2, w: jn.maxWidthM, arms: jn.arms });
            }
            return;
          }
        }

        // 2순위 폴백: SIG1 미커버 권역 또는 디코드 실패 시 기존 z=13 MVT transportation 탐색
        const raw = await loader.fetchMvtTileRaw(tc);
        if (!raw || signal?.aborted) return;
        const layers = loader.decodeMvtTile(raw, SIGNAL_LAYERS);
        const tr = layers.transportation;
        if (!tr) return;
        const lim2 = (maxRadiusM + 40) ** 2;
        for (const f of tr.features) {
          if (f.type !== 2) continue;
          const br = String(f.props.brunnel ?? '');
          if (br === 'bridge' || br === 'tunnel') continue;
          const cls = String(f.props.class ?? '').toLowerCase();
          if (!SIGNAL_ROAD_CLASSES.has(cls)) continue;
          const w = loader.roadWidthM[cls] ?? 10;
          if (w < 10) continue;

          for (const line of f.rings) {
            if (line.length < 2) continue;
            const pts: { x: number; z: number }[] = [];
            for (let i = 0; i < line.length; i++) {
              const ll = loader.tilePointToLonLat(tc.x, tc.y, tc.z, line[i].x, line[i].y, tr.extent ?? 4096);
              pts.push({
                x: (ll.lon - lon) * mPerDegLon,
                z: -(ll.lat - lat) * mPerDegLat,
              });
            }
            for (let i = 0; i < pts.length; i++) {
              const p = pts[i];
              if (p.x * p.x + p.z * p.z > lim2) continue;
              if (i + 1 < pts.length) {
                const fwd = walkDir(pts, i, 1);
                if (fwd) addArm(p.x, p.z, fwd.dx, fwd.dz, w);
              }
              if (i > 0) {
                const bwd = walkDir(pts, i, -1);
                if (bwd) addArm(p.x, p.z, bwd.dx, bwd.dz, w);
              }
            }
          }
        }
      } catch { /* ignore individual tile failure */ }
    }),
  );

  if (signal?.aborted) return null;

  // 실제 그려진 아스팔트 SDF(roadMask: 128 = 연석 경계, >128 = 차도 안, <128 = 보도 밖), 수면, 건물 발자국 검증기
  const road = mask?.roadMask;
  const waterHi = mask?.waterHi;

  const sampleAsphalt = (x: number, z: number): number => {
    if (!road || road.size <= 0) return -1;
    const fx = ((x + road.halfM) / (2 * road.halfM)) * road.size - 0.5;
    const fz = ((z + road.halfM) / (2 * road.halfM)) * road.size - 0.5;
    const x0 = Math.floor(fx), z0 = Math.floor(fz);
    if (x0 < 0 || z0 < 0 || x0 + 1 >= road.size || z0 + 1 >= road.size) return -1;
    const tx = fx - x0, tz = fz - z0;
    const s = road.size;
    const a00 = road.data[(z0 * s + x0)];
    const a10 = road.data[(z0 * s + x0 + 1)];
    const a01 = road.data[((z0 + 1) * s + x0)];
    const a11 = road.data[((z0 + 1) * s + x0 + 1)];
    return (a00 * (1 - tx) + a10 * tx) * (1 - tz) + (a01 * (1 - tx) + a11 * tx) * tz;
  };

  const isInWater = (x: number, z: number): boolean => {
    if (!waterHi || waterHi.size <= 0) return false;
    const u = ((x + waterHi.halfM) / (2 * waterHi.halfM)) * waterHi.size;
    const v = ((z + waterHi.halfM) / (2 * waterHi.halfM)) * waterHi.size;
    const c = Math.floor(u), r = Math.floor(v);
    if (c < 0 || c >= waterHi.size || r < 0 || r >= waterHi.size) return false;
    return waterHi.data[r * waterHi.size + c] > 60;
  };

  const bldBoxes: { minX: number; maxX: number; minZ: number; maxZ: number; ring: Float32Array }[] = [];
  const BLD_CELL = 24;
  const bldGrid = new Map<number, number[]>();
  const bldKey = (cx: number, cz: number) => cx * 65536 + cz;
  if (mask?.footprints) {
    const lim = maxRadiusM + 40;
    for (let i = 0; i < mask.footprints.length; i++) {
      const r = mask.footprints[i];
      if (r.length < 6) continue;
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let k = 0; k + 1 < r.length; k += 2) {
        const x = r[k], z = r[k + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
      if (maxX < -lim || minX > lim || maxZ < -lim || minZ > lim) continue;
      const b = { minX: minX - 0.9, maxX: maxX + 0.9, minZ: minZ - 0.9, maxZ: maxZ + 0.9, ring: r };
      const idx = bldBoxes.length;
      bldBoxes.push(b);
      const x0 = Math.floor(b.minX / BLD_CELL) + 32768;
      const x1 = Math.floor(b.maxX / BLD_CELL) + 32768;
      const z0 = Math.floor(b.minZ / BLD_CELL) + 32768;
      const z1 = Math.floor(b.maxZ / BLD_CELL) + 32768;
      for (let cz = z0; cz <= z1; cz++) {
        for (let cx = x0; cx <= x1; cx++) {
          const k = bldKey(cx, cz);
          let arr = bldGrid.get(k);
          if (!arr) { arr = []; bldGrid.set(k, arr); }
          arr.push(idx);
        }
      }
    }
  }

  const isInBuilding = (x: number, z: number): boolean => {
    const bucket = bldGrid.get(bldKey(Math.floor(x / BLD_CELL) + 32768, Math.floor(z / BLD_CELL) + 32768));
    if (!bucket) return false;
    for (let i = 0; i < bucket.length; i++) {
      const b = bldBoxes[bucket[i]];
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
        if (pointInFlatRing(x, z, b.ring)) return true;
      }
    }
    return false;
  };

  // 3지 이상 교차점만 추려 가까운 순서대로 정렬 (SIG1 사전 베이킹 노드 + MVT 폴백 노드 병합)
  const junctions: { x: number; z: number; d2: number; w: number; arms: { dx: number; dz: number; w: number }[] }[] = [
    ...prebakedJunctions,
  ];
  const maxR2 = maxRadiusM * maxRadiusM;
  for (const info of nodes.values()) {
    if (info.arms.length < 3) continue;
    const x = info.xSum / info.count;
    const z = info.zSum / info.count;
    const d2 = x * x + z * z;
    if (d2 < 64 || d2 > maxR2) continue;
    junctions.push({ x, z, d2, w: info.maxWidthM, arms: info.arms });
  }
  junctions.sort((a, b) => a.d2 - b.d2);

  const primarySideSign = isLeftDrive(lat, lon) ? -1 : 1;
  const placedCenters: { x: number; z: number }[] = [];
  const placedPoles: { x: number; z: number }[] = [];
  const xzOut: number[] = [];
  const dirOut: number[] = [];
  const MAX_JUNCTIONS = 42;
  const ALONG_OFFSETS = [0, 2.4, 4.8, -2.0, 7.2];
  const LAT_OFFSETS = [0, 0.9, -0.9, 1.8, 2.7, 3.6, 4.5, 5.4, 6.3, -1.8];

  for (const j of junctions) {
    if (placedCenters.length >= MAX_JUNCTIONS) break;
    let tooClose = false;
    for (let i = 0; i < placedCenters.length; i++) {
      if (Math.hypot(j.x - placedCenters[i].x, j.z - placedCenters[i].z) < 26) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    // 가장 넓은 진입로 1개와 그와 가장 직교에 가까운 진입로 1개를 고름 (램프·완만한 분기점은 제외)
    const sortedArms = [...j.arms].sort((a, b) => b.w - a.w);
    const a0 = sortedArms[0];
    let a1 = sortedArms[1];
    let bestOrth = Infinity;
    for (let i = 1; i < sortedArms.length; i++) {
      const dotAbs = Math.abs(a0.dx * sortedArms[i].dx + a0.dz * sortedArms[i].dz);
      if (dotAbs < bestOrth) {
        bestOrth = dotAbs;
        a1 = sortedArms[i];
      }
    }
    if (bestOrth > 0.78) continue;
    placedCenters.push({ x: j.x, z: j.z });

    for (const arm of [a0, a1]) {
      // 교차하는 수직 도로의 반폭 + 횡단보도(약 4.5m) + 여유(1.0m)만큼 뒤로 물러서야 횡단보도/교차로 한복판을 피함
      let crossHalfW = 0;
      for (let i = 0; i < j.arms.length; i++) {
        const o = j.arms[i];
        if (Math.abs(arm.dx * o.dx + arm.dz * o.dz) < 0.60) {
          if (o.w * 0.5 > crossHalfW) crossHalfW = o.w * 0.5;
        }
      }
      if (crossHalfW <= 0) crossHalfW = j.w * 0.5;
      const baseAlong = crossHalfW + 5.5;
      const baseLat = arm.w * 0.5 + 1.15;

      let bestCand: { px: number; pz: number; dirX: number; dirZ: number; score: number } | null = null;
      const sideOrder = [primarySideSign, -primarySideSign];

      for (let si = 0; si < sideOrder.length; si++) {
        const sgn = sideOrder[si];
        // +X=동, +Z=남 기준 진행 방향의 오른쪽 보도 = (-dz, dx), 좌측통행 국가는 반대편
        const curbX = sgn * -arm.dz;
        const curbZ = sgn * arm.dx;
        // 캔틸레버 암(+X)은 보도에서 차로 안쪽(-curb)으로 수직 돌출
        const dirX = -curbX;
        const dirZ = -curbZ;

        for (let ai = 0; ai < ALONG_OFFSETS.length; ai++) {
          const along = baseAlong + ALONG_OFFSETS[ai];
          for (let li = 0; li < LAT_OFFSETS.length; li++) {
            const latOff = baseLat + LAT_OFFSETS[li];
            if (latOff < arm.w * 0.35) continue;
            const px = j.x + arm.dx * along + curbX * latOff;
            const pz = j.z + arm.dz * along + curbZ * latOff;
            if (px * px + pz * pz > maxR2) continue;
            if (isInWater(px, pz) || isInBuilding(px, pz)) continue;

            let poleDup = false;
            for (let p = 0; p < placedPoles.length; p++) {
              if (Math.hypot(px - placedPoles[p].x, pz - placedPoles[p].z) < 11.0) {
                poleDup = true;
                break;
              }
            }
            if (poleDup) continue;

            if (road && road.size > 0) {
              const poleAsph = sampleAsphalt(px, pz);
              // 기둥은 반드시 아스팔트(128) 바깥 보도(<=120) 위에 서야 함
              if (poleAsph < 0 || poleAsph > 120) continue;
              // 교차로 쪽 1.8m 앞도 차도 한복판이 아니어야 횡단보도/모따기 침범을 막음
              const frontAsph = sampleAsphalt(px - arm.dx * 1.8, pz - arm.dz * 1.8);
              if (frontAsph > 142) continue;
              // 캔틸레버 암 끝(3.2m 안쪽)과 중간(1.8m 안쪽)이 실제로 차도 아스팔트 위에 걸려야 함
              const tipAsph = sampleAsphalt(px + dirX * 3.2, pz + dirZ * 3.2);
              const midAsph = sampleAsphalt(px + dirX * 1.8, pz + dirZ * 1.8);
              if (tipAsph < 134 || midAsph < 118) continue;

              // 연석 바로 뒤(poleAsph ≈ 108, 차도 경계에서 약 1.3m 보도 안쪽)일수록 높은 점수
              const curbPenalty = Math.abs(poleAsph - 108) * 0.08;
              const score =
                si * 3.5 +
                Math.abs(ALONG_OFFSETS[ai]) * 0.45 +
                Math.abs(LAT_OFFSETS[li]) * 0.35 +
                curbPenalty +
                (tipAsph < 148 ? 1.5 : 0);
              if (!bestCand || score < bestCand.score) {
                bestCand = { px, pz, dirX, dirZ, score };
              }
            } else {
              bestCand = { px, pz, dirX, dirZ, score: 0 };
              break;
            }
          }
          if (!road && bestCand) break;
        }
        // 주 통행 방향 쪽에서 깔끔한 연석 자리를 찾았으면 반대편 탐색 생략
        if (bestCand && bestCand.score < 3.0) break;
      }

      if (bestCand) {
        placedPoles.push({ x: bestCand.px, z: bestCand.pz });
        xzOut.push(bestCand.px, bestCand.pz);
        dirOut.push(bestCand.dirX, bestCand.dirZ);
      }
    }
  }

  if (xzOut.length === 0) return null;
  return {
    xz: new Float32Array(xzOut),
    dirs: new Float32Array(dirOut),
  };
}
