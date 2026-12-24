/**
 * hazeTypes.ts — 연무 · 지역 분포 공용 타입(순환 참조 방지용 말단 타입 파일).
 */

/** q: 방위마다 (연무 50 km, 140 km, 안개 50 km, 140 km). 연무는 관측점 AOD 에 대한 배율, 안개는 fogRefKm 에 대한 배율. fogC = 관측점 안개 배율. */
export interface HazeRegion {
  q: number[];
  fogRefKm: number;
  fogTopKm: number;
  fogDepthKm: number;
  fogC: number;
}

/**
 * §146 연무. 높이 H=1.5 km 로 지수 감쇠하는 에어로졸 층의 시선 광학두께로 하늘·구름·지형을 뿌옇게 합니다.
 * aod: 550nm 광학두께(배경 초과분) · alpha: Ångström 지수(클수록 푸른빛을 더 산란 — 초미세먼지) ·
 * g: 비대칭도(클수록 해 쪽으로 앞산란 — 조대 먼지) · omega: 단일 산란 반사율.
 * fog*: 땅 붙은 안개층(지표 소광 km⁻¹ · 꼭대기 해발 km · 두께 km). 없으면 안개 없음.
 */
export interface HazeInput {
  aod: number;
  alpha: number;
  g: number;
  omega: number;
  fogExtKm?: number;
  fogTopKm?: number;
  fogDepthKm?: number;
  /** 연무 연직 분포: aod 중 혼합층 몫 · 혼합층 두께(km) · 위쪽 지수 높이(km) · 땅(해발 km) */
  mixTau?: number;
  mixKm?: number;
  upperHKm?: number;
  groundKm?: number;
  /** 지역 분포(둘레 16곳) */
  region?: HazeRegion;
}
