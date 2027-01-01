/**
 * SkyScene3DTypes.ts — SkyScene3D의 공개 인터페이스, 기본 설정, 상수 및 구름 광학 주석 헬퍼.
 */
import { Platform } from 'react-native';
import { lastGenusDeckW } from '../../engine';
import type { PickedTarget, TargetPoint } from '../../utils/terrain/demPick';
import type { HorizonProfile } from '../../utils/terrain/horizon';
import { GROUND_BASE_VFOV_DEG } from '../../utils/photo/lensInfo';
import type { LoadProgress } from '../../utils/perf/loadProgress';
import type { SkyTimeline } from '../../utils/weather/skyTimeline';
import type { ToyboxMode } from '../../engine';
import type {
  EyeState,
  FarBuildingsResult,
  LayerState,
  LongExposureSimOptions,
  LongExposureSimResult,
  SkyRenderState,
  SkySettings,
} from '../../engine';

export function layerOpticsNote(
  layers: readonly { genus?: string | null; thicknessM?: number | null }[] | undefined,
  phys: readonly ({ tauRendered: number } | null)[] | null | undefined,
): string {
  if (!layers?.length) return '';
  const parts = layers.slice(0, 4).map((L, i) => {
    if (!L?.genus) return null;
    const t = phys?.[i]?.tauRendered;
    const tauTxt = t != null && Number.isFinite(t) ? ` τ${t > 0 && t < 1.5 ? t.toFixed(1) : t.toFixed(0)}` : '';
    return `${L.genus} ${L.thicknessM ? `${Math.round(L.thicknessM)}m` : '기본'}${tauTxt}`;
  }).filter(Boolean);
  // 판 확산 가중치(0~1) — 1 에 가까우면 그 층이 통째로 고른 확산광을 받아 그늘이 사라짐(2026-11-29 기기 확인용).
  const dw = lastGenusDeckW.slice(0, layers.length).map(v => v.toFixed(2)).join('/');
  return parts.length ? ` · 층 ${parts.join(' / ')} · 판확산 ${dw}` : '';
}
// §126.7 볼륨 하늘 — 메인 시뮬레이션 기본 경로로 활성화

export { CLOUD_DIFFUSE_3D_APP } from '../../engine/volumetric/customCloudLight';
export const VOL_REFINE_FRAMES = 6;
/** 다듬기 시간 상한(ms) — 체커보드 수렴 직후 짧게만 다듬고 빠르게 정지합니다. */
export const VOL_REFINE_MAX_MS = 220;

/** 사용자 설정('auto' | 'legacy' | 'custom')을 실제 실행할 볼륨 구름 엔진으로 해석합니다. */
export function resolveVolumetricCloudEngine(
  pref: SkySettings['volumetricCloudEngine'],
  isLowSpec = false,
): 'legacy' | 'custom' {
  if (pref === 'legacy' || pref === 'takram') return 'legacy'; // 'takram': 옛 저장값(이름 변경 전)
  if (pref === 'custom' || !pref) return 'custom';
  // 'auto': 모바일 네이티브(iOS/Android) 및 저사양 도트 모드에서는 경량 2패스 자체 엔진 사용
  return (Platform.OS === 'ios' || Platform.OS === 'android' || isLowSpec) ? 'custom' : 'legacy';
}

export const DEFAULT_SKY_SETTINGS: SkySettings = {
  starBrightness: 1.0,
  starMagLimit: 6.5,
  pixelArtRows: 0,
  volumetricSky: true,
  volumetricQuality: Platform.OS === 'web' ? 'high' : 'medium',
  volumetricCloudEngine: 'custom',
  volumetricRes: Platform.OS === 'web' ? 1.0 : 0.5,
  volumetricAutoRes: true,
  // 대기 흐름 구름 모형과 층별 바람 드리프트/전단 기울임(flowUv)을 기본으로 켭니다. 개발 패널 FLOW/UV 칩으로 끌 수 있습니다.
  volumetricFlow: true,
  volumetricFlowUv: true,
  volumetricPhysics: true,   // §25.7 미세물리 단면·소광 기본(층적운 한낮 그늘)
  volumetricPhysicsIce: false,
  volumetricMacro: 1,
  volumetricMorph: false,
  volumetricBillow: true,
  volumetricFill: true,
  volumetricSatCloud: false,
  volumetricAccurateSun: true,
  volumetricLowSunShadow: true,
  volumetricFarSun: true,
  volumetricSheetDiffuse: true,
  volumetricClampInscatter: true,
  volumetricIrradianceLogMu: true,
  volumetricGroundGrain: Platform.OS === 'web' ? 0 : 1,
  volumetricAntiAlias: false,
};

export interface SkyContextMenuPick {
  x: number;
  y: number;
  containerW: number;
  containerH: number;
  target: PickedTarget | null;
}

export interface SkyScene3DProps {
  sim: any;
  currentTime: Date;
  sunAltitude: number;
  sunAzimuth: number;
  prediction: any;
  location: any;
  interpolatedWeather: any[];
  theme: any;
  layers?: LayerState;
  fullScreen?: boolean;
  skySettings?: SkySettings;
  trackingTarget?: string | null;
  onSelectTrackingTarget?: (target: string | null) => void;
  /**
   * 사전 계산된 하루치 하늘. 있으면 매 갱신마다 다시 푸는 대신
   * 키프레임 사이를 보간해서 씁니다 (utils/skyTimeline.ts).
   */
  timeline?: SkyTimeline | null;
  isActive?: boolean;
  /** 사용자가 날짜/시간 슬라이더를 드래그 중인지 여부 (드래그 중에는 무거운 볼륨 씬 재생성을 보류) */
  isSliding?: boolean;
  /** 외부에서 강제 주입하는 카메라 방위각 (AR 카메라 실시간 연동 시 사용) */
  cameraAzimuthProp?: number;
  /** 외부에서 강제 주입하는 카메라 고도각 (AR 카메라 실시간 연동 시 사용) */
  cameraElevationProp?: number;
  /** 외부에서 강제 주입하는 카메라 시야각 FOV (카메라 줌 배율 연동 시 사용) */
  fovProp?: number;
  /** 외부(카메라 오버레이 등)에서 제스처를 직접 처리할 때 씬 내부 PanResponder 비활성화 */
  disableGestures?: boolean;
  /** 내부 FOV HUD 배지 숨김 여부 */
  hideHudOverlay?: boolean;
  /** 내부 하단 나침반 눈금자 Bar 숨김 여부 */
  hideCompassBar?: boolean;
  /** 땅을 떠나 위로 올라갔는지(지상 시야각 단계를 넘었는지) 바뀔 때. 화면이 "지도로" 버튼을 숨기는 데 씁니다. */
  onAscendedChange?: (ascended: boolean) => void;
  /** 우주 모드(지구본)에 들어가거나 나올 때. 화면이 끌어올린 시트에 '우주 표시 요소'를 보이는 데 씁니다. */
  onSpaceModeChange?: (space: boolean) => void;
  /**
   * 망원 배율(1 이상, 기본 1). 2026-11-19 샌드박스: 지상 시야각(30~120°)을 이 값으로 나눕니다. 20 배면 1.5~6°(달이 화면 3분의 1).
   * 손가락 줌(30~120°)은 그대로 기본 시야각을 정하고, 망원은 그 위에 곱해집니다. 시야각을 읽는 곳(드래그 속도·해 크기·눈금)이 모두 같이 따라갑니다.
   */
  telephotoX?: number;
  /** 망원 배율이 핀치 줌아웃이나 상공 상승으로 초기화·변경될 때 호스트에 알립니다. */
  onChangeTelephoto?: (nextTeleX: number) => void;
  /** 화면에서 두 손가락 핀치로 지상 줌을 조작 중인지(시작/종료) 호스트에 알립니다. */
  onPinchZoomState?: (active: boolean) => void;
  /** 최소 줌(0.5×)에서 더 이상 축소되지 않을 때 호스트에 알립니다. */
  onZoomMinLimit?: () => void;
  /** 샌드박스: 눈금자에 렌즈 정보(35mm 환산, 쓸 렌즈, 디지털 배율)를 함께 보입니다. */
  showLensInfo?: boolean;
  /** 위에 떠 있는 것(앱 머리줄)이 가리는 높이(px). 위쪽 알림 · 렌즈 배지를 그만큼 내립니다. 기본 0. */
  topInset?: number;
  /** 아래에 떠 있는 것(하단 독 패널)이 가리는 높이(px). 화면 밖 태양 방향 가장자리 선이 가려진 영역 위에 표시되게 합니다. 기본 0. */
  bottomInset?: number;
  /**
   * 샌드박스: 짧게 탭하면 그 방향에서 눈에 처음 닿는 땅이나 건물(멀면 가까운 봉우리·건물 꼭대기로 붙임)을 골라 `onPickTarget` 으로 알립니다.
   * 하늘·바다 쪽을 탭하면 null. 지상 단계에서만 동작합니다.
   */
  pickEnabled?: boolean;
  onPickTarget?: (t: PickedTarget | null) => void;
  /** 웹 전용 우클릭 컨텍스트 메뉴 콜백: 클릭한 컨테이너 좌표와 그 지점의 피킹 결과를 전달합니다. */
  onContextMenuPick?: (info: SkyContextMenuPick) => void;
  /** 고른 대상 — 화면에 표시(고리)합니다. null 이면 표시 없음. */
  pickedTarget?: PickedTarget | null;
  /** 웹 우클릭 컨텍스트 메뉴 프리뷰 대상 — 초록 바닥 파동 · 수직 점선 · 객체 테두리 표시. */
  previewTarget?: PickedTarget | null;
  /** 모바일 선택 객체 근처 플로팅 액션 팝업(이동하기 / 상세보기 / 닫기) */
  pickQuickActions?: {
    onMove: () => void;
    onDetail: () => void;
    onClear: () => void;
    moveLabel: string;
    detailLabel: string;
  } | null;
  /**
   * 땅 위 눈 높이(m, 기본 1.6). 지형·건물·구름이 이 높이의 눈으로 다시 그려집니다. 위성으로 올라갈 때는 이 높이에서 출발합니다.
   */
  eyeHeightM?: number;
  /** 착륙이 눈 높이를 지상(1.6 m)으로 되돌릴 때 부모 상태도 맞추라고 알립니다. */
  onChangeEyeHeight?: (m: number) => void;
  /** 샌드박스: 3D 볼류메트릭 및 셰이더 노출 배율 (기본 1). EV·ISO·셔터 조절 시 실시간 반영됩니다. */
  exposureScale?: number;
  /** 샌드박스: 셔터 시간(초, 기본 null). 0.8초 이상일 때 실시간 별 궤적을 그립니다. */
  shutterS?: number | null;
  /** 샌드박스 토이박스: 현재 선택된 주기적 3D 하늘 이벤트 모드 (단일 선택, null=끄기). */
  toyboxMode?: ToyboxMode;
  /** 하늘 화면의 장면을 다른 화면(촬영)이 renderRemote 로 빌려 쓰게 등록합니다(primarySky.ts). */
  registerPrimary?: boolean;
}

/** 3D 시뮬레이터 외부 제어 및 스냅샷 캡처 핸들 */
export interface SkyScene3DHandle {
  takeSnapshot: (options?: { format?: 'jpeg' | 'png'; compress?: number }) => Promise<string | null>;
  getLastSnapshotError: () => string | null;
  getLastBufferMean: () => number;
  getRenderState: () => SkyRenderState | null;
  isVolumetricReady: () => boolean;
  renderRemote: (view: { az: number; el: number; fov: number }, opts?: { waitMs?: number; format?: 'jpeg' | 'png'; compress?: number; requireReady?: boolean }) => Promise<{ uri: string | null; ready: boolean; error: string | null; state: SkyRenderState | null }>;
  renderLongExposure: (
    view: { az: number; el: number; fov: number; rollDeg?: number },
    opts: LongExposureSimOptions,
  ) => Promise<LongExposureSimResult>;
  cancelLongExposure?: () => void;
  beginLiveAccum?: (opts?: { lighten?: boolean; exposureGain?: number; shadowLift?: number; starBoost?: number }) => void;
  stepLiveAccum?: (timeMs: number) => void;
  endLiveAccum?: () => void;
  setCameraView?: (
    azDeg: number,
    elDeg: number,
    fovDeg?: number,
    opts?: { rollDeg?: number; centerOffsetYFrac?: number },
  ) => void;
  clearCameraLensOverride?: () => void;
  getSkyline?: () => ((azDeg: number) => number | null) | null;
  getHorizonProfile?: () => HorizonProfile | null;
  /** 지금 화면 격자의 시선마다 처음 닿는 땅 · 건물까지의 실제 거리(m, 하늘과 5 km 너머는 Infinity). 없으면 null. */
  getViewDepthGrid?: (gridW: number, gridH: number) => Float32Array | null;
  targetFromLatLon?: (latitude: number, longitude: number, elevM: number) => (TargetPoint & { eyeElevM: number }) | null;
  setEyeLocation?: (latitude: number, longitude: number) => void;
  clearEyeLocation?: () => void;
  /** 눈 높이를 React 를 거치지 않고 바로 바꿉니다(눈금 · 다이얼을 끄는 동안). 놓으면 `eyeHeightM` 으로 확정합니다. */
  setEyeHeight?: (eyeHeightM: number) => void;
  getEyeState?: () => EyeState;
  getBuildingProgress?: () => LoadProgress;
  loadFarBuildings?: (opts?: { onProgress?: (p: { tilesDone: number; tilesTotal: number; bytes: number }) => void }) => Promise<FarBuildingsResult | null>;
  /** 최소 줌/고도 끝에서 위성 지도로 부드럽게 상승 진입 */
  enterSpace?: () => void;
  /** 위성 지도에서 우주(지구본)로 부드럽게 상승 진입 */
  enterSpaceFromSatellite?: () => void;
  /** 위성 지도/우주에서 지상으로 착륙 */
  landToGround?: () => void;
  /** 위성 지도 단계 다이얼 조절(고도·화각 줌·기울기·방위·지형 과장) */
  setSatelliteDial?: (patch: { altKm?: number; fovZoom?: number; tiltDeg?: number; yawDeg?: number; exagScale?: number }) => void;
  /** 우주(지구본) 단계 다이얼 조절(거리·화각 줌·시점 경도·위도) */
  setGlobeDial?: (patch: { distKm?: number; fovZoom?: number; lat?: number; lon?: number; latDeg?: number; lonDeg?: number }) => void;
}

/** 망원/초광각 배율 범위 — 지상 시야각 30~120° 를 이 값으로 나눕니다(최소 0.5× 초광각 ~ 최대 20× 망원). */
export const TELE_MIN = 0.5;
export const TELE_MAX = 20;
/** 배줌 1× 의 기준 진행도(시야각 60°). 지상 핀치는 진행도를 여기 두고 배줌 숫자만 움직입니다. */
export const P_BASE = (GROUND_BASE_VFOV_DEG - 30) / 90;

export const DEFAULT_LAYERS: LayerState = {
  labels: true,
  sun: true,
  moon: true,
  stars: true,
  milkyway: true,
  planets: true,
  clouds: true,
  paths: true,
  cityLights: true,
  buildings: false,
};

