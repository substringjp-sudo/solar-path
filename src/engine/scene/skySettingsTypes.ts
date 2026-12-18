/**
 * skySettingsTypes.ts — 하늘 레이어 · 설정의 모양(타입만, import 없음).
 * 스토어 · 설정 창이 무거운 SkyScene3DHelpers(three · 지형 · 건물 모듈)를 끌어오지 않고 타입만 가져가게 분리.
 * SkyScene3DHelpers 가 그대로 다시 내보내므로 옛 import 도 동작한다.
 */

export interface LayerState {
  labels: boolean;
  sun: boolean;
  moon: boolean;
  stars: boolean;
  milkyway: boolean;
  planets: boolean;
  clouds: boolean;
  paths: boolean;
  cityLights: boolean;
  buildings?: boolean;
}

/** 별 표현을 사용자가 조절하는 값 (레이어 ON/OFF와 달리 연속값이라 따로 둡니다) */
export interface SkySettings {
  starBrightness: number;
  starMagLimit: number;
  pixelArtRows: number;
  volumetricSky?: boolean;
  volumetricQuality?: 'low' | 'medium' | 'high';
  /** 볼륨 구름 렌더 엔진: 'legacy'(기본) | 'custom'(자체 모바일 최적화 2패스) | 'auto'(모바일·저사양=custom, 데스크톱=legacy) */
  volumetricCloudEngine?: 'auto' | 'legacy' | 'custom' | 'takram'; // 'takram' 은 옛 저장값 별칭(= legacy)
  volumetricRes?: number;
  volumetricAutoRes?: boolean;
  volumetricFlow?: boolean;
  volumetricFlowUv?: boolean;
  volumetricPhysics?: boolean;
  volumetricPhysicsIce?: boolean;
  volumetricMacro?: 0 | 1 | 2;
  volumetricMorph?: boolean;
  volumetricBillow?: boolean;
  volumetricFill?: boolean;
  /** 위성 적외 구름 관측 동화(Himawari, satelliteCloud.ts). 실험 — 기본 끔. */
  volumetricSatCloud?: boolean;
  volumetricAccurateSun?: boolean;
  volumetricLowSunShadow?: boolean;
  volumetricFarSun?: boolean;
  /** 구름 빛 진단 보기(개발 패널, 기본 0 끔): 1 직사+확산 · 2 하늘빛 · 3 지면 반사 · 4 거짓색(빔 투과/τ/하늘빛 바닥) · 5 이상값(NaN·Inf·음수). */
  volumetricCloudDebug?: number;
  /** 조각구름 3차원 확산광(volumetricScene `cloudDiffuse3d`, 기본 켬 0.4) — 끄면 이전 빛(구름 속 고른 회색). 2026-12-02 */
  volumetricDiffuse3d?: boolean;
  /** 구름 알갱이 다듬기(표본 누적 + 정착 뒤 몇 초 더 그림, PR #171). 끄면 그 전과 같음. 기본 켬. */
  volumetricRefine?: boolean;
  /** 땅 알갱이(실험, 기본 0 끔): 1 켬(위치 표본) — 땅 · 건물을 구름과 같은 표본 방식으로(volumetricScene `GROUND_GRAIN_GLSL`). */
  volumetricGroundGrain?: number;
  /** 개발모드 안티앨리어싱(FXAA, 기본 끔) */
  volumetricAntiAlias?: boolean;
  volumetricSheetDiffuse?: boolean;
  /** 구름 이동 속도 배율(개발 패널): 1 = 예보 바람 그대로, 0.5 · 0.25 로 느리게. */
  volumetricCloudSpeed?: number;
  /** 구름 수명 배율(개발 패널): 1 = 종류별 기본, 2 · 4 로 더 오래(제자리 변화가 느려짐). */
  volumetricCloudLife?: number;
  /** 노출 방식(개발 패널): 'metered' 화면 평균 휘도 측광(기본) · 'table' 해 고도 표만(옛 방식). 샌드박스는 이 값과 무관하게 수동. */
  volumetricExposureMode?: 'metered' | 'table';
  /** 샌드박스 수동 노출 켬(SkyScreen 이 전문가 모드일 때 채움 — 저장 설정 아님). 켜면 자동 노출 없이 고정 노출 + `sandboxExposureEv`. */
  sandboxManualExposure?: boolean;
  /** 샌드박스 ISO · 셔터가 둘 다 자동(A)일 때 true — 카메라처럼 화면을 재서 노출을 맞춤(측광). 수동이면 고정 물리 노출. SkyScreen 이 채움(저장 설정 아님). */
  sandboxAutoMeter?: boolean;
  /** 샌드박스 수동 노출 보정(EV, 0 = 해 30° 맑은 하늘 기준). 설정 창 슬라이더, 저장됨. */
  sandboxExposureEv?: number;
  diagRawTerrain?: boolean;
  /** 실험(기본 끔): 지형·바다·먼 수평선·건물 공기원근을 하늘·구름과 같은 Bruneton LUT 로 — A/B 판정용. 볼륨 하늘이 없으면 효과 없음. */
  terrainLutAerial?: boolean;
  /** 실험(기본 끔, '지면 LUT 공기원근' 이 켜져 있을 때만): 지형 공기원근 끝색을 LUT 하늘(해 고도별 환산 배율)로. */
  terrainLutSkyEnd?: boolean;
  /** 실험(기본 끔, '지면 LUT 공기원근' 이 켜져 있을 때만): 지면 연무량을 날씨 β 하한 대신 엔진 연무(하늘 · 구름과 같은 hazeP 초과분) 기준으로. */
  terrainLutHazeEngine?: boolean;
  /** 표시 경로 D1(실험, 기본 꺼짐): 지면 노출이 하늘 표 노출 곡선(autoExposure)을 읽음. */
  groundSharedExposure?: boolean;
  /** 표시 경로 D4(실험, 기본 꺼짐): 채도 보존형 톤(노을 해 곁 채도). 하늘 컴포저 톤맵과 지면 atm_toneSat 둘 다 강도 .5 로. */
  toneChroma?: boolean;
  /** 진단: 해질녘 지형·건물 위 해 번짐 원인 항 끄기(0 끔 · 1 연무 직사 · 2 Bruneton 지형 앞 산란 · 3 해 쪽 지평선 강조 · 4 구름 밑 안개·빛커튼 · 5 1~4 모두 · 6 밤 지면광 · 7 NaN 자홍 · 8 지형 초록) */
  hazeGlowDiag?: number;
  /** 실험(기본 끔): 구름 밑면 지표 반사광을 지표 평균 알베도(적설 · 생물군계 · 젖음)로 */
  groundBounceAlbedo?: boolean;
  /** 실험(기본 끔): 햇빛 받는 사면 가열 → 구름 성장 상승(오후 산 적운) */
  solarSlopeLift?: boolean;
  /** 실험(기본 끔): 지형 산악파(Smith 1980 푸리에) — 층 높이의 w=(U·∇)η 와 변위 η 로 렌즈 · 모자구름 · 풍하 틈 */
  terrainWaveLift?: boolean;
  /** 실험(기본 끔): 구름 환경 질감 — 에어로졸(Twomey 밀도) · 꼭대기 기온 결빙(위상) · 건조 공기 가장자리 침식 */
  cloudEnvTexture?: boolean;
  /** 실험(기본 끔): 볼륨 하늘이 그릴 때 땅 구름 그림자를 GPU 매크로 운량장에서 굽습니다(없으면 그림자 없음). */
  gpuCloudShadow?: boolean;
  volumetricClampInscatter?: boolean;
  volumetricIrradianceLogMu?: boolean;
  cameraVolumetric?: boolean;
}
