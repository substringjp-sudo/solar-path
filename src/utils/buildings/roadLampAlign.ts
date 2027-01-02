/**
 * roadLampAlign.ts — 도로 폴리라인 중심선 + 법선 인도 오프셋 단일 소스(SSOT, #5).
 *
 * `urban_bake.h`(C++/WASM), `mvtTiles.ts`(urbanMask/pave/lampPool),
 * `BuildingField.ts`(3D 가로등 · 점 가로등)가 동일한 인도 오프셋·암 돌출·높이 규약을 쓰도록 맞춥니다.
 */

/** 도로 차로 가장자리 바깥 인도 폭(m) — `urban_bake.h::ROAD_SIDEWALK_M_CPP` 와 동일. */
export const ROAD_SIDEWALK_M = 3.5;

/** 3D 가로등 수평 암(+X, 도로 안쪽 방향) 돌출 길이(m) — `createLampPrototypeGeometry` 전구 중심과 동일. */
export const LAMP_ARM_REACH_M = 1.45;

/** 가로등 전구 높이(m) — 3D 가로등 전구판(8.43~8.50m) 및 점 스프라이트 기준 고도. */
export const LAMP_POLE_HEIGHT_M = 8.5;

/** 좌측통행 나라의 대략 범위 [남, 북, 서, 동]. */
const LEFT_DRIVE_BOXES: [number, number, number, number][] = [
  [30.9, 45.6, 129.4, 146], [24, 30.9, 122.9, 131.5],           // 일본
  [49.9, 60.9, -10.7, 1.8],                                     // 영국 · 아일랜드
  [-47.5, -10, 112, 179],                                       // 호주 · 뉴질랜드
  [5.5, 20.4, 97.3, 105.6], [-11, 7.4, 95, 119.3],              // 태국 · 말레이시아 · 싱가포르 · 인도네시아
  [6, 35.5, 68, 92.7],                                          // 인도 · 스리랑카 · 방글라데시
  [-35, -17, 11.7, 40.9], [22.1, 22.6, 113.8, 114.5],           // 남아프리카 · 홍콩
];

export function isLeftDrive(lat: number, lon: number): boolean {
  return LEFT_DRIVE_BOXES.some(([s, n, w, e]) => lat >= s && lat <= n && lon >= w && lon <= e);
}

/** 중앙선이 노란 나라(남북아메리카 · 한국 · 중국 · 대만). 그 밖은 흰 선. */
export function isYellowCentre(lat: number, lon: number): boolean {
  if (lon < -30) return true;
  return lat > 18 && lat < 54 && lon > 73.5 && lon < 135 && !isLeftDrive(lat, lon);
}

/** 도로 폭(m) → 차로 수(두 방향 합). 0 이면 선 없음. */
/** 셰이더로 보내는 3비트 차로 수. 1차로는 차선이 없어 0 과 같으므로, 빈 값 1 을 8차로(이상)로 씁니다. 셰이더에서는 `LANES_OF_FIELD` 로 풉니다. */
export function laneField(lanes: number): number {
  return lanes >= 8 ? 1 : lanes >= 2 ? lanes : 0;
}
export const LANES_OF_FIELD = {
  glsl: (v: string) => `(abs(${v} - 1.0) < 0.5 ? 8.0 : ${v})`,
  wgsl: (v: string) => `select(${v}, 8.0, abs(${v} - 1.0) < 0.5)`,
};

export function laneCountFor(widthM: number): number {
  if (widthM >= 20) return 6;
  if (widthM >= 12) return 4;
  if (widthM >= 10) return 2;
  return 0;
}

