/**
 * pipelineThresholds.ts — 앱 전체 기상·구름·렌더 파이프라인의 공유 문턱값 및 연속 전환 구간(SSOT).
 *
 * 성격 분류:
 *  - 계층 A (이 파일): 여러 파일이 공유하거나 튜닝 대상인 태양 고도 창, 야간 전환 창,
 *    기상/일사 전환 램프, 효과 발현 창, LOD/그림자 거리 경계.
 *  - 계층 C (각 파일 유지): 레이마칭 early-out(`trans < 0.015` 등), 0나눗셈·NaN 방어 가드.
 */
export const PIPELINE_THRESHOLDS = {
  /** 태양 고도 · 야간 전환 창 (TS + WGSL 공용) */
  sun: {
    /** 지표·건물·원거리 도시 직달광 게이트 (sin(sunAlt)) */
    sunUpGate: [-0.03, 0.05] as readonly [number, number],
    /** 야간 대기광·별빛·구름·강수 전환 창 (sin(sunAlt), 전 셰이더 통일) */
    nightW: [-0.18, 0.04] as readonly [number, number],
    /** 원거리 야간 창문/도로 발광 페이드 (sin(sunAlt)) */
    farGlowFade: [0.105, -0.065] as readonly [number, number],
    /** BSM 층 그림자 최소 태양고도 기본값 (°) */
    shadowMinSunDeg: 12,
    /** 직달일사(DNI) 광학두께 신뢰도 연속 램프 (°: 4° 아래 0 → 10° 이상 1) */
    dniSunRampDeg: [4, 10] as readonly [number, number],
    /** 전천일사(GHI) 채우기 덱 광학두께 신뢰도 연속 램프 (°: 8° 아래 0 → 15° 이상 1) */
    ghiSunRampDeg: [8, 15] as readonly [number, number],
  },

  /** 볼륨 대기·기상 효과 발현 창 */
  effects: {
    godRays: {
      sunMinDeg: 1.5,
      sunRiseSpanDeg: 5.5,
      sunMaxDeg: 48.0,
      sunFallSpanDeg: 16.0,
      coverMin: 0.14,
      coverMax: 0.92,
      /** 덱 투과율(lastDeckT) 하한·상한 연속 램프 (하드 컷오프 제거) */
      deckTLo: [0.10, 0.22] as readonly [number, number],
      deckTHi: [0.85, 0.95] as readonly [number, number],
    },
    rainShafts: {
      /** 강수량(mm/h)에 따른 비기둥 강도 연속 램프 */
      precipRampMm: [0.05, 1.5] as readonly [number, number],
      waveMax: 0.32,
      layerMax: 0.38,
    },
  },

  /** 기상 관측 보정 · 구름/연무 생성 문턱 */
  weather: {
    clearSkyVeto: {
      /** 주간 위성 DNI 쾌청 판정 태양고도 연속 램프 (°) */
      sunAltRampDeg: [10, 18] as readonly [number, number],
      clearDniMinWm2: 350,
      /** DNI/맑은하늘 비율 0-기점 연속 램프 (기존 0.88 점프 0→0.6 제거) */
      ratioRamp: [0.84, 0.96] as readonly [number, number],
      /** 데드존 강수 감쇠 구간 (mm/h: 0→0.15 에서 데드존 컷오프를 0으로 축소) */
      precipFadeMm: [0, 0.15] as readonly [number, number],
      deadZoneBaseCut: 5,
      deadZoneClearCut: 7,
      deadZoneSpan: 5,
      totalSnapLo: 5,
      totalSnapHi: 12,
      metarMaxDtH: 3,
      metarMaxDistKm: 60,
      metarMinWeight: 0.08,
    },
    /** 흐린 날 채우기(3D 파동 덱) 활성화 기준 */
    fillRule: {
      maxZ: 7500,
      peak: 80,
      wetPct: 50,
      wetLevels: 2,
      capeMax: 300,
    },
    /** 연무 강수 상한 연속 전이 (mm/h) */
    haze: {
      precipRampMm: [0, 0.20] as readonly [number, number],
      clearCap: 3,
    },
    /** 구름 물방울 수농도(cm⁻³)에 따른 유효반지름 분산계수 연속 전이 */
    physics: {
      ncm3DispRamp: [100, 400] as readonly [number, number],
      dispLo: 1.08,
      dispHi: 1.14,
    },
  },

  /** WebGPU·WebGL 지형·건물·도로·원거리 도시 통합 LOD 및 거리 컷오프 (m) */
  lod: {
    detailEndM: 4000,
    detailFadeM: [3600, 4000] as readonly [number, number],
    buildingShadowFadeM: [3600, 4000] as readonly [number, number],
    buildingShadowSunY: [-0.02, 0.85] as readonly [number, number],
    farCityBuildingDiscardM: [3800, 30500] as readonly [number, number],
    farCityBuildingFadeInM: [3800, 4100] as readonly [number, number],
    farCityBuildingFadeOutM: [26000, 30500] as readonly [number, number],
    farCityRoadDiscardM: [3800, 30500] as readonly [number, number],
    farCityRoadFadeInM: [3800, 4200] as readonly [number, number],
    farCityRoadFadeOutM: [26000, 30500] as readonly [number, number],
    farStartM: 30500,
  },
} as const;

export function smoothRange01(x: number, e0: number, e1: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / Math.max(1e-6, e1 - e0)));
  return t * t * (3 - 2 * t);
}
