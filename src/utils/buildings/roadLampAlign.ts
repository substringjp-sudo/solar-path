/**
 * roadLampAlign.ts — 도로 폴리라인 중심선 + 법선 인도 오프셋 단일 소스(SSOT, #5).
 *
 * `urban_bake.h`(C++/WASM), `mvtTiles.ts`(urbanMask/pave/lampPool),
 * `BuildingField.ts`(3D 가로등 · 점 가로등)가 동일한 인도 오프셋·암 돌출·높이 규약을 쓰도록 맞춥니다.
 */

/** 도로 차로 가장자리 바깥 인도 폭(m) — `urban_bake.h::ROAD_SIDEWALK_M_CPP` 와 동일. */
export const ROAD_SIDEWALK_M = 3.5;

/**
 * 아스팔트 노면 가장자리(w/2)에서 인도 안쪽으로 가로등 기둥을 세우는 거리(m).
 * 차도 안쪽(w/2 - 0.5)에 서던 기존 오차를 제거하고 인도 연석 위(w/2 + 0.65)에 배치합니다.
 */
export const LAMP_CURB_OFFSET_M = 0.65;

/** 3D 가로등 수평 암(+X, 도로 안쪽 방향) 돌출 길이(m) — `createLampPrototypeGeometry` 전구 중심과 동일. */
export const LAMP_ARM_REACH_M = 1.45;

/** 가로등 전구 높이(m) — 3D 가로등 전구판(8.43~8.50m) 및 점 스프라이트 기준 고도. */
export const LAMP_POLE_HEIGHT_M = 8.5;

/**
 * DEM(`demGeometry.ts` Web Mercator) · 이동 오프셋(`geoMove.ts`)과 일치하는
 * 위도/경도 1° 당 미터 환산 상수.
 */
export const GEO_M_PER_DEG = 111320;

export interface LampSample {
  /** 가로등 기둥 바닥 위치(동 x, 남 z, m) — 인도 연석 위 */
  poleX: number;
  poleZ: number;
  /** 도로 안쪽을 향하는 단위 방향 벡터(dx, dz) */
  dirX: number;
  dirZ: number;
  /** 전구 및 노면 빛 웅덩이 중심 위치(동 x, 남 z, m) */
  bulbX: number;
  bulbZ: number;
}

/**
 * 도로 중심선 세그먼트 (ax, az) → (bx, bz) 에서 가로등 배치 샘플과 다음 세그먼트 carry를 계산합니다.
 * `urban_bake.h` 의 Pass 2 도로 가로등 추출 루프와 동일한 수학 식을 사용합니다.
 */
export function sampleRoadSegmentLamps(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  roadWidthM: number,
  spacingM: number,
  carryIn: number,
): { samples: LampSample[]; carryOut: number } {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  if (len < 1e-3 || spacingM <= 0) return { samples: [], carryOut: carryIn };
  const nx = -dz / len;
  const nz = dx / len;
  const curbOff = Math.max(0.5, roadWidthM * 0.5) + LAMP_CURB_OFFSET_M;
  const dirX = -nx;
  const dirZ = -nz;
  const samples: LampSample[] = [];
  for (let t = spacingM - carryIn; t <= len; t += spacingM) {
    const cx = ax + (dx * t) / len;
    const cz = az + (dz * t) / len;
    const poleX = cx + nx * curbOff;
    const poleZ = cz + nz * curbOff;
    samples.push({
      poleX,
      poleZ,
      dirX,
      dirZ,
      bulbX: poleX + dirX * LAMP_ARM_REACH_M,
      bulbZ: poleZ + dirZ * LAMP_ARM_REACH_M,
    });
  }
  return { samples, carryOut: (carryIn + len) % spacingM };
}
