/**
 * terrainData.ts — 지형 파노라마 자료의 모양(타입만, import 없음).
 * presetTerrains 와 weather 가 서로 import 하며 엮이던 것을 끊기 위해 weather.ts 에서 분리. weather.ts 가 그대로 다시 내보낸다.
 */

export interface TerrainData {
  panoramicAngles: number[]; // Max of all distances (near/mid/far)
  farAngles: number[];       // Only distant mountains (15km, 40km)
  /**
   * 거리대별 지형각 `[거리대][방위]`.
   *
   * 위 두 배열은 거리를 최댓값으로 뭉갠 것이라 "가까운 능선 뒤에 먼 능선"이
   * 사라집니다. 그 정보가 거리별 대기 투시의 재료입니다
   * (docs/GROUND_PLAN.md 3단계).
   */
  bandAngles: number[][];
  /** 지형각을 잰 곡률 모델(utils/earth.ts TERRAIN_CURVATURE_MODEL). 저장 자료의 낡음을 가립니다. */
  curvatureModel?: string;
  /** `bandAngles`의 거리 (km) */
  bandDistancesKm: number[];
  /**
   * 방위별 수역 비율 0~1.
   *
   * Open-Meteo elevation API는 **해상에서 정확히 0.0**을 반환합니다
   * (육지는 0이 아닌 정수). 새 데이터원 없이 바다를 읽을 수 있습니다.
   * ⚠ 해수면 높이의 해안 평야도 0으로 읽힙니다 — 드물고 시각적으로 물
   * 근처라 실패해도 크게 어긋나지 않지만, 한계로 남겨 둡니다.
   */
  waterFrac: number[];
  minAz: number;
  maxAz: number;
  observerElevation?: number; // Observer elevation in meters
  /** 각 샘플 포인트(SAMPLES 31 × DISTANCES 3)의 실제 고도값 (미터). 2D 수역 마스크 보간에 사용 */
  elevations?: number[];
  /** API 실패로 인해 0으로 채워진 fallback 데이터임을 나타냄. 캐싱 금지. */
  isFallback?: boolean;
}
