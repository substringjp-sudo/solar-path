/**
 * waterPontoons.ts — 수면(강·호수·바다) 위에 놓인 건물을 떠받치는 3D 부유 콘크리트 폰툰(데크 + 선체 스커트) 메시 빌더.
 *
 * - 지형 셰이더(`TerrainField`)는 모바일 16/16 텍스처 샘플러 한도에 도달해 있어 별도 텍스처를 늘리지 않고,
 *   건물 기하(`BuildingField` / `WebGpuSceneWorld`)에 `DECK_STYLE = 4` (`deckT = 0`) 정점으로 합칩니다.
 * - `deckT = 0` 이므로 정점 셰이더가 건물과 동일한 `baseElevM`(= 건물 중심 지반/수면 고도)에 정확히 정렬하며,
 *   `TERRAIN_LIT_OUT` 에서 `bldDist.b = 0.4`(비수면)로 기록되어 판 아래 물 반사를 깔끔하게 차단합니다.
 */
import type { BuildingPickIndex } from './buildingPick';
import { subdivideFootprintXZ, triangulatePolygonXZ } from './buildingTiles';
import { DECK_STYLE, type DeckMesh } from './bridgeDecks';
import type { UrbanMaskResult } from './mvtTiles';

interface PtXZ {
  x: number;
  z: number;
}

/** `DECK_MATERIAL_GLSL` / `buildings.wgsl.ts` 에서 부유 콘크리트 판 재질을 구분하는 `aWallCoord.z` 코드. */
export const PONTOON_DECK_CODE = -5.0;
export const PONTOON_HULL_CODE = -6.0;

/** 수면 판정 임계값 (`BuildingField.ts` 의 `isLampInWater` 와 동일 기준). */
const WATER_THRESH = 60;
/** 콘크리트 상판 윗면 높이(수면 기준 자유수면고, m). */
const DECK_TOP_Y = 0.82;
/** 외곽 테두리 연석(코핑) 상단 높이(m) 및 폭(m). */
const CURB_TOP_Y = 0.98;
const CURB_WIDTH_M = 0.65;
/** 콘크리트 상판 밑면(오버행 소피트) 높이(m). */
const DECK_BOT_Y = 0.24;
/** 하부 폰툰 선체(바지선) 수중 스커트 바닥 깊이(m). */
const HULL_BOT_Y = -6.5;
/** 상판 외곽 대비 하부 선체 안쪽 들여쓰기(m, 오버행 입체감). */
const HULL_INSET_M = 0.28;
/** 둘레를 물 지도와 견주는 간격(m) */
const SHORE_STEP_M = 3;
/** 면을 나누는 간격(m). 깊이를 거리의 로그로 눌러 꼭짓점에서만 재므로, 큰 삼각형은 가운데 깊이가 틀려 뒤의 건물을 가림(눈높이마다 다름) */
const EDGE_SUBDIV_M = 18;
const FACE_SUBDIV_M = 26;

function signedAreaXZ(pts: readonly PtXZ[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.z - q.x * p.z;
  }
  return a * 0.5;
}

/** 너무 짧은 변(< minEdgeM)을 정리해 오프셋 시 미터 튐을 방지합니다. */
function cleanRingXZ(pts: readonly PtXZ[], minEdgeM = 0.5): PtXZ[] {
  const out: PtXZ[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (out.length === 0) {
      out.push(p);
      continue;
    }
    const prev = out[out.length - 1];
    if (Math.hypot(p.x - prev.x, p.z - prev.z) >= minEdgeM) {
      out.push(p);
    }
  }
  if (out.length >= 3) {
    const f = out[0];
    const l = out[out.length - 1];
    if (Math.hypot(l.x - f.x, l.z - f.z) < minEdgeM) out.pop();
  }
  return out;
}

/**
 * 반시계 방향(`signedAreaXZ >= 0`, +x=동, +z=남) 단순 다각형을 바깥쪽으로 `offsetM` 만큼 확장합니다.
 * 예각 코너는 `2.2 * offsetM` 으로 마이터 길이를 제한해 뾰족한 스파이크를 막습니다.
 */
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
      // CCW(+x=동, +z=남)에서 바깥쪽 법선은 (+ez, -ex)
      edgeNx[i] = ez / len;
      edgeNz[i] = -ex / len;
    }
  }
  const maxMiter = Math.abs(offsetM) * 2.2;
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
      const cosHalf = Math.max(0.42, ux * nx1 + uz * nz1);
      const dist = Math.min(maxMiter, Math.abs(offsetM) / cosHalf) * (offsetM >= 0 ? 1 : -1);
      out[i] = { x: pts[i].x + ux * dist, z: pts[i].z + uz * dist };
    }
  }
  return out;
}

/** 퇴화·자기교차로 삼각분할이 실패한 발자국에 대한 안전한 최소 외접 사각형(CCW) 폴백. */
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
  // +x=동, +z=남 기준 CCW: (minX,minZ) -> (maxX,minZ) -> (maxX,maxZ) -> (minX,maxZ) => signedArea > 0
  return [
    { x: minX, z: minZ },
    { x: maxX, z: minZ },
    { x: maxX, z: maxZ },
    { x: minX, z: maxZ },
  ];
}

function sampleWaterMask(mask: UrbanMaskResult, ux: number, uz: number): boolean {
  const wh = mask.waterHi;
  if (wh && wh.size > 0 && wh.halfM > 0 && Math.abs(ux) < wh.halfM && Math.abs(uz) < wh.halfM) {
    const c = Math.floor(((ux + wh.halfM) / (2 * wh.halfM)) * wh.size);
    const r = Math.floor(((uz + wh.halfM) / (2 * wh.halfM)) * wh.size);
    if (c >= 0 && c < wh.size && r >= 0 && r < wh.size) {
      return wh.data[r * wh.size + c] > WATER_THRESH;
    }
  }
  const w = mask.water;
  if (w && mask.size > 0 && mask.halfM > 0 && Math.abs(ux) < mask.halfM && Math.abs(uz) < mask.halfM) {
    const c = Math.floor(((ux + mask.halfM) / (2 * mask.halfM)) * mask.size);
    const r = Math.floor(((uz + mask.halfM) / (2 * mask.halfM)) * mask.size);
    if (c >= 0 && c < mask.size && r >= 0 && r < mask.size) {
      return w[r * mask.size + c] > WATER_THRESH;
    }
  }
  return false;
}

/** 발자국 둘레가 통째로 물 위인가. 한쪽이라도 땅에 닿으면 안벽 · 호안에 선 건물이라 떠 있지 않음(여유 5 % 는 물 지도의 칸 어림). */
export function footprintAfloat(ring: ArrayLike<number>, s0: number, s1: number, mask: UrbanMaskResult, offsetDx = 0, offsetDz = 0): boolean {
  let wet = 0, total = 0;
  for (let j = s0; j < s1; j++) {
    const k = j + 1 < s1 ? j + 1 : s0;
    const x0 = ring[2 * j], z0 = ring[2 * j + 1], ex = ring[2 * k] - x0, ez = ring[2 * k + 1] - z0;
    const n = Math.max(1, Math.ceil(Math.hypot(ex, ez) / SHORE_STEP_M));
    for (let i = 0; i < n; i++) if (sampleWaterMask(mask, x0 + (ex * i) / n - offsetDx, z0 + (ez * i) / n - offsetDz)) wet++;
    total += n;
    if (total - wet > 3 && total > 2 * wet) return false;   // 뭍의 건물은 일찍 끝냄
  }
  return total > 0 && wet >= 0.95 * total;
}

/** 변이 maxM 보다 길면 가운데에서 가름. 가름이 변 길이에만 달려 이웃 삼각형과 어긋나지 않음 */
function splitTri(a: PtXZ, b: PtXZ, c: PtXZ, maxM: number, emit: (a: PtXZ, b: PtXZ, c: PtXZ) => void): void {
  const ab = Math.hypot(a.x - b.x, a.z - b.z), bc = Math.hypot(b.x - c.x, b.z - c.z), ca = Math.hypot(c.x - a.x, c.z - a.z);
  const m = Math.max(ab, bc, ca);
  if (m <= maxM) { emit(a, b, c); return; }
  if (ab < m && bc === m) { splitTri(b, c, a, maxM, emit); return; }
  if (ab < m) { splitTri(c, a, b, maxM, emit); return; }
  const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  splitTri(a, mid, c, maxM, emit);
  splitTri(mid, b, c, maxM, emit);
}

/**
 * 수면 위에 떠 있는 건물(`pick` + `mask.waterHi`/`mask.water`)마다 2단 부유 콘크리트 폰툰 메시를 생성합니다.
 * - `offsetDx = bldEyeX - urbanEyeX`, `offsetDz = bldEyeZ - urbanEyeZ` (건물 좌표 → 도시 마스크 좌표 변환용).
 */
export function buildWaterPontoonMesh(
  pick: BuildingPickIndex | undefined | null,
  mask: UrbanMaskResult | undefined | null,
  offsetDx = 0,
  offsetDz = 0,
): DeckMesh | null {
  if (!pick || pick.count <= 0 || !mask) return null;
  if (!mask.waterHi && !mask.water) return null;

  const posOut: number[] = [];
  const normOut: number[] = [];
  const gndOut: number[] = [];
  const wallOut: number[] = [];
  const styleOut: number[] = [];
  let pontoonCount = 0;

  const pushTri = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    nx: number, ny: number, nz: number,
    gx: number, gz: number,
    wx: number, wyA: number, wyB: number, wyC: number,
    wzCode: number,
  ) => {
    posOut.push(ax, ay, az, bx, by, bz, cx, cy, cz);
    normOut.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    gndOut.push(gx, gz, gx, gz, gx, gz);
    wallOut.push(
      wx, wyA, wzCode, 0,
      wx, wyB, wzCode, 0,
      wx, wyC, wzCode, 0,
    );
    styleOut.push(DECK_STYLE, DECK_STYLE, DECK_STYLE);
  };

  for (let i = 0; i < pick.count; i++) {
    // 공중 적층/캔틸레버 building:part 제외
    if (pick.botH[i] > 0.2) continue;
    const rad = pick.rad[i];
    if (!Number.isFinite(rad) || rad < 0.8 || rad > 220) continue;
    const s0 = pick.ringStart[i];
    const s1 = pick.ringStart[i + 1];
    const nRaw = s1 - s0;
    if (nRaw < 3) continue;

    const cx = pick.cx[i];
    const cz = pick.cz[i];

    if (!footprintAfloat(pick.ring, s0, s1, mask, offsetDx, offsetDz)) continue;

    const rawRing: PtXZ[] = new Array(nRaw);
    for (let j = 0; j < nRaw; j++) {
      rawRing[j] = { x: pick.ring[2 * (s0 + j)], z: pick.ring[2 * (s0 + j) + 1] };
    }
    const cleaned = cleanRingXZ(rawRing, 0.55);
    if (cleaned.length < 3) continue;
    const area = signedAreaXZ(cleaned);
    if (Math.abs(area) < 4) continue;
    const baseCCW = subdivideFootprintXZ(area >= 0 ? cleaned : cleaned.reverse(), EDGE_SUBDIV_M);

    // 건물 규모에 비례한 부유 콘크리트 판 여유폭(~ 5.0 m). 몇 m 짜리 창고에 마당만 한 판이 붙지 않게 반지름의 0.6 배까지만
    const marginM = Math.max(1.0, Math.min(5.0, 2.8 + rad * 0.06, rad * 0.6));
    let outerRing = offsetPolygonCCW(baseCCW, marginM);
    let innerRing = offsetPolygonCCW(baseCCW, Math.max(0.8, marginM - CURB_WIDTH_M));
    let hullRing = offsetPolygonCCW(baseCCW, Math.max(0.6, marginM - HULL_INSET_M));

    // 자기교차·퇴화 시 안전한 AABB 콘크리트 바지선으로 폴백
    let innerTris = triangulatePolygonXZ(innerRing);
    if (innerTris.length < 3 || signedAreaXZ(outerRing) <= 1 || signedAreaXZ(innerRing) <= 1) {
      outerRing = paddedAabbRingCCW(baseCCW, marginM);
      innerRing = paddedAabbRingCCW(baseCCW, Math.max(0.8, marginM - CURB_WIDTH_M));
      hullRing = paddedAabbRingCCW(baseCCW, Math.max(0.6, marginM - HULL_INSET_M));
      innerTris = triangulatePolygonXZ(innerRing);
      if (innerTris.length < 3) continue;
    }

    const n = outerRing.length;

    // 1) 상판 중앙 콘크리트 데크 (y = DECK_TOP_Y, +Y 위쪽 법선, wallCoord.x = 0)
    for (let t = 0; t < innerTris.length; t += 3) {
      const a = innerRing[innerTris[t]];
      const b = innerRing[innerTris[t + 1]];
      const c = innerRing[innerTris[t + 2]];
      // CCW(+x, +z)에서 +Y 법선은 (a, c, b) 와인딩 (`buildingTiles.ts` 와 동일)
      splitTri(a, c, b, FACE_SUBDIV_M, (p, q, r) => pushTri(
        p.x, DECK_TOP_Y, p.z,
        q.x, DECK_TOP_Y, q.z,
        r.x, DECK_TOP_Y, r.z,
        0, 1, 0,
        cx, cz,
        0.0, DECK_TOP_Y, DECK_TOP_Y, DECK_TOP_Y,
        PONTOON_DECK_CODE,
      ));
    }

    // 2) 외곽 테두리 연석(코핑 림: innerRing -> outerRing) + 상판 외측면 + 오버행 소피트 + 하부 폰툰 선체 스커트
    for (let k = 0; k < n; k++) {
      const kn = (k + 1) % n;
      const o0 = outerRing[k], o1 = outerRing[kn];
      const i0 = innerRing[k], i1 = innerRing[kn];
      const h0 = hullRing[k], h1 = hullRing[kn];

      const ex = o1.x - o0.x;
      const ez = o1.z - o0.z;
      const eLen = Math.hypot(ex, ez);
      if (eLen < 0.05) continue;
      const nx = ez / eLen;
      const nz = -ex / eLen;

      // 2a) 연석 안쪽 턱 (DECK_TOP_Y -> CURB_TOP_Y, 안쪽 법선 -nx, -nz)
      pushTri(
        i1.x, DECK_TOP_Y, i1.z,
        i1.x, CURB_TOP_Y, i1.z,
        i0.x, CURB_TOP_Y, i0.z,
        -nx, 0, -nz,
        cx, cz,
        1.0, DECK_TOP_Y, CURB_TOP_Y, CURB_TOP_Y,
        PONTOON_DECK_CODE,
      );
      pushTri(
        i1.x, DECK_TOP_Y, i1.z,
        i0.x, CURB_TOP_Y, i0.z,
        i0.x, DECK_TOP_Y, i0.z,
        -nx, 0, -nz,
        cx, cz,
        1.0, DECK_TOP_Y, CURB_TOP_Y, DECK_TOP_Y,
        PONTOON_DECK_CODE,
      );

      // 2b) 외곽 밝은 콘크리트 연석 윗면 (CURB_TOP_Y, +Y 법선, wallCoord.x = 1.0)
      pushTri(
        o0.x, CURB_TOP_Y, o0.z,
        i1.x, CURB_TOP_Y, i1.z,
        o1.x, CURB_TOP_Y, o1.z,
        0, 1, 0,
        cx, cz,
        1.0, CURB_TOP_Y, CURB_TOP_Y, CURB_TOP_Y,
        PONTOON_DECK_CODE,
      );
      pushTri(
        o0.x, CURB_TOP_Y, o0.z,
        i0.x, CURB_TOP_Y, i0.z,
        i1.x, CURB_TOP_Y, i1.z,
        0, 1, 0,
        cx, cz,
        1.0, CURB_TOP_Y, CURB_TOP_Y, CURB_TOP_Y,
        PONTOON_DECK_CODE,
      );

      // 2c) 상판 콘크리트 외측 슬래브 벽면 (DECK_BOT_Y -> CURB_TOP_Y)
      pushTri(
        o0.x, DECK_BOT_Y, o0.z,
        o0.x, CURB_TOP_Y, o0.z,
        o1.x, CURB_TOP_Y, o1.z,
        nx, 0, nz,
        cx, cz,
        1.0, DECK_BOT_Y, CURB_TOP_Y, CURB_TOP_Y,
        PONTOON_DECK_CODE,
      );
      pushTri(
        o0.x, DECK_BOT_Y, o0.z,
        o1.x, CURB_TOP_Y, o1.z,
        o1.x, DECK_BOT_Y, o1.z,
        nx, 0, nz,
        cx, cz,
        1.0, DECK_BOT_Y, CURB_TOP_Y, DECK_BOT_Y,
        PONTOON_DECK_CODE,
      );

      // 2d) 상판 돌출부 아랫면 소피트 (DECK_BOT_Y, -Y 법선)
      pushTri(
        o0.x, DECK_BOT_Y, o0.z,
        o1.x, DECK_BOT_Y, o1.z,
        h1.x, DECK_BOT_Y, h1.z,
        0, -1, 0,
        cx, cz,
        0.0, DECK_BOT_Y, DECK_BOT_Y, DECK_BOT_Y,
        PONTOON_HULL_CODE,
      );
      pushTri(
        o0.x, DECK_BOT_Y, o0.z,
        h1.x, DECK_BOT_Y, h1.z,
        h0.x, DECK_BOT_Y, h0.z,
        0, -1, 0,
        cx, cz,
        0.0, DECK_BOT_Y, DECK_BOT_Y, DECK_BOT_Y,
        PONTOON_HULL_CODE,
      );

      // 2e) 어두운 하부 폰툰 선체/수중 스커트 (HULL_BOT_Y -> DECK_BOT_Y)
      const hex = h1.x - h0.x;
      const hez = h1.z - h0.z;
      const hLen = Math.hypot(hex, hez);
      if (hLen < 0.05) continue;
      const hnx = hez / hLen;
      const hnz = -hex / hLen;
      pushTri(
        h0.x, HULL_BOT_Y, h0.z,
        h0.x, DECK_BOT_Y, h0.z,
        h1.x, DECK_BOT_Y, h1.z,
        hnx, 0, hnz,
        cx, cz,
        0.0, HULL_BOT_Y, DECK_BOT_Y, DECK_BOT_Y,
        PONTOON_HULL_CODE,
      );
      pushTri(
        h0.x, HULL_BOT_Y, h0.z,
        h1.x, DECK_BOT_Y, h1.z,
        h1.x, HULL_BOT_Y, h1.z,
        hnx, 0, hnz,
        cx, cz,
        0.0, HULL_BOT_Y, DECK_BOT_Y, HULL_BOT_Y,
        PONTOON_HULL_CODE,
      );
    }

    pontoonCount++;
  }

  const vertexCount = posOut.length / 3;
  if (pontoonCount === 0 || vertexCount === 0) return null;

  return {
    positions: new Float32Array(posOut),
    normals: new Float32Array(normOut),
    groundPos: new Float32Array(gndOut),
    wallCoords: new Float32Array(wallOut),
    styles: new Float32Array(styleOut),
    buildingCount: pontoonCount,
    vertexCount,
    // deckT = 0: 정점 셰이더가 건물과 동일한 baseElevM(groundPos) 기준으로 높이를 계산
    deckAB: new Float32Array(vertexCount * 4),
    deckT: new Float32Array(vertexCount),
    deckEnd: new Float32Array(vertexCount * 3),
  };
}
