/**
 * engineProfile.ts — 볼륨 구름·대기 엔진의 플랫폼/기능/예산 프로파일.
 *
 * 기존 코드 전반에 흩어져 있던 `IS_WEB` / `isWebEnv` 분기에는 서로 다른 3가지 축이 섞여 있었습니다:
 * 1. **런타임 플랫폼** (`platform`): 브라우저 WebGL2 vs `expo-gl` (fenceSync, getContextAttributes, 디스크 캐시, 비동기 컴파일 등)
 * 2. **그래픽 백엔드/드라이버 기능** (`capabilities`): 2-패스 표면 분리(VolSurfacePass), 16 샘플러 한도 회피(`cityAz[36]` vs `cityAzTex`), 기본 LUT 정밀도·파장 수
 * 3. **성능/품질 예산** (`budget`): 레이마치·햇빛 스텝, 고도/시선각 스케일, 드래그/스크러빙 중 시뮬레이션 생략, 노이즈 슬라이스 분할 크기
 *
 * 1단계(현재): 기존 동작과 **바이트/수치 단위로 완전히 동일**한 기본 프로파일을 중앙화합니다.
 */
import { isBrowserRuntime } from '../../utils/browserRuntime';

export type EnginePlatform = 'web' | 'native';

export interface EngineCapabilities {
  /** WebGL 컨텍스트의 `getContextAttributes()` 반환값으로 손실 여부를 판별할지 여부 (`expo-gl`은 미구현) */
  hasGetContextAttributes: boolean;
  /** `gl.fenceSync` + `requestAnimationFrame` 기반 GPU 동기화 양보를 사용할지 여부 */
  useFenceSync: boolean;
  /** `KHR_parallel_shader_compile` 기반 비동기 순차 컴파일을 사용할지 여부 */
  useAsyncCompile: boolean;
  /** 3D 노이즈·대기 표(LUT)를 디스크에 리드백 저장할지 여부 (웹은 PBO 비동기 읽기) */
  useDiskBakeCache: boolean;
  /** 웹 로딩 단계 진단 로그(`[ForeScape WebGL Diag:vol-stage]`) 출력 여부 */
  logWebDiag: boolean;
  /** Windows ANGLE/FXC TDR 회피용 2-패스 분리(`VolSurfacePass` + `VolWebComposer`) 사용 여부 */
  useTwoPassSurface: boolean;
  /** 도시 방위광 게인을 1D 텍스처(`cityAzTex`)로 전달할지 여부 (`false`면 `uniform float cityAz[36]` 사용하여 ES 3.0 16샘플러 한도 유지) */
  useCityAzTexture: boolean;
  /** 대기 표(LUT) 생성 시 지원되면 HalfFloat 타입을 기본으로 사용할지 여부 */
  useHalfFloatLutByDefault: boolean;
  /** 옵션 미지정 시 15파장 분광 LUT를 기본 사용할지 여부 (`false`면 3파장 기본) */
  defaultSpectral: boolean;
  /** 지표면 구름 그림자에 3탭 소프트 페넘브라를 인라인 확장할지 여부 (웹 FXC 컴파일 타임아웃 회피용 `false`) */
  useSoftCloudShadowPenumbra: boolean;
  /** 구름 레이마치를 본체 · 먼 지평선 · 빛내림/비 셰이더로 나눠 컴파일할지 여부 (웹: Windows FXC 시간 단축) */
  splitCloudStages: boolean;
}

export interface EngineBudget {
  /** 시선 고각(el > 20°)에 따른 1차 행진 횟수 하한 비율 및 최대 감소폭 */
  elScaleFloor: number;
  elScaleDrop: number;
  /** 관측 고도(alt > 180m)에 따른 1차 행진 횟수 하한 비율 및 최대 감소폭 */
  altScaleFloor: number;
  altScaleDrop: number;
  /** 고고도(alt > 250m)에서 보폭을 넓히는 LOD 완화 사용 여부 */
  useHighAltLod: boolean;
  /** 상호작용 중 원거리 일사 지도를 저해상도(draft)로 먼저 계산할지 여부 */
  useDraftWhileInteracting: boolean;
  /** 상호작용 중 물리 빛 해 쪽 행진 걸음 수 */
  sunTopNInteracting: number;
  /** 상호작용 중 GPU 중규모 기상/구름 성장/원거리 일사 PDE 갱신을 건너뛸지 여부 */
  skipSimWhileInteracting: boolean;
  /** 자체 볼륨 구름 1차 레이마치 기본 스텝 범위 및 배율 */
  maxStepsFloor: number;
  maxStepsCeil: number;
  maxStepsRatio: number;
  /** 시간 스크러빙 중 레이마치 스텝 하한 및 배율 */
  scrubStepsFloor: number;
  scrubStepsRatio: number;
  /** 카메라 상호작용 중 레이마치 스텝 축소 사용 여부 및 하한·배율 */
  useInteractStepDrop: boolean;
  interactStepsFloor: number;
  interactStepsRatio: number;
  /** 자체 볼륨 구름 햇빛 행진 스텝 (기본 / GPU 가드 레벨 2 / 스크러빙·상호작용) */
  sunStepsBase: number;
  sunStepsGuard: number;
  sunStepsInteract: number | null;
  /** 3D 구름 노이즈 분할 굽기 시 슬라이스당 레이어 수 (일반 / 소프트웨어 렌더러) */
  noiseSliceLayers: number;
  noiseSliceLayersSoftware: number;
  /** 수면 파도 법선 계산 최대 거리(km, 저사양 가드 / 일반) */
  waterWaveMaxKmGuard: number;
  waterWaveMaxKmNormal: number;
  /** 건물 이웃 그림자 레이마치 스텝 수 및 최대/페이드 거리(m) */
  bldShadowSteps: number;
  bldShadowMaxDistM: number;
  bldShadowFadeStartM: number;
}

export interface EngineProfile {
  platform: EnginePlatform;
  capabilities: EngineCapabilities;
  budget: EngineBudget;
}

export const IS_WEB_RUNTIME: boolean = isBrowserRuntime();

const WEB_PROFILE: EngineProfile = {
  platform: 'web',
  capabilities: {
    hasGetContextAttributes: true,
    useFenceSync: true,
    useAsyncCompile: true,
    useDiskBakeCache: true,
    logWebDiag: true,
    useTwoPassSurface: true,
    useCityAzTexture: true,
    useHalfFloatLutByDefault: true,
    defaultSpectral: true,
    useSoftCloudShadowPenumbra: false,
    splitCloudStages: true,
  },
  budget: {
    elScaleFloor: 0.80,
    elScaleDrop: 0.20,
    altScaleFloor: 0.80,
    altScaleDrop: 0.20,
    useHighAltLod: false,
    useDraftWhileInteracting: false,
    sunTopNInteracting: 8,
    skipSimWhileInteracting: false,
    maxStepsFloor: 72,
    maxStepsCeil: 128,
    maxStepsRatio: 0.90,
    scrubStepsFloor: 56,
    scrubStepsRatio: 0.85,
    useInteractStepDrop: false,
    interactStepsFloor: 36,
    interactStepsRatio: 0.72,
    sunStepsBase: 4,
    sunStepsGuard: 3,
    sunStepsInteract: null,
    noiseSliceLayers: 12,
    noiseSliceLayersSoftware: 1,
    waterWaveMaxKmGuard: 3.0,
    waterWaveMaxKmNormal: 10.0,
    bldShadowSteps: 12,
    bldShadowMaxDistM: 1400,
    bldShadowFadeStartM: 1050,
  },
};

const NATIVE_PROFILE: EngineProfile = {
  platform: 'native',
  capabilities: {
    hasGetContextAttributes: false,
    useFenceSync: false,
    useAsyncCompile: false,
    useDiskBakeCache: true,
    logWebDiag: false,
    useTwoPassSurface: false,
    useCityAzTexture: false,
    useHalfFloatLutByDefault: false,
    defaultSpectral: true,
    useSoftCloudShadowPenumbra: true,
    splitCloudStages: false,
  },
  budget: {
    elScaleFloor: 0.50,
    elScaleDrop: 0.50,
    altScaleFloor: 0.55,
    altScaleDrop: 0.45,
    useHighAltLod: true,
    useDraftWhileInteracting: true,
    sunTopNInteracting: 6,
    skipSimWhileInteracting: true,
    maxStepsFloor: 48,
    maxStepsCeil: 84,
    maxStepsRatio: 0.62,
    scrubStepsFloor: 32,
    scrubStepsRatio: 0.65,
    useInteractStepDrop: true,
    interactStepsFloor: 36,
    interactStepsRatio: 0.72,
    sunStepsBase: 3,
    sunStepsGuard: 2,
    sunStepsInteract: 2,
    noiseSliceLayers: 16,
    noiseSliceLayersSoftware: 16,
    waterWaveMaxKmGuard: 1.5,
    waterWaveMaxKmNormal: 4.0,
    bldShadowSteps: 8,
    bldShadowMaxDistM: 750,
    bldShadowFadeStartM: 550,
  },
};

/** 플랫폼에 맞는 볼륨 엔진 프로파일을 반환합니다. */
export function resolveEngineProfile(
  platform: EnginePlatform = IS_WEB_RUNTIME ? 'web' : 'native',
): EngineProfile {
  return platform === 'web' ? WEB_PROFILE : NATIVE_PROFILE;
}

/** 현재 런타임의 기본 볼륨 엔진 프로파일을 반환합니다. */
export function getDefaultEngineProfile(): EngineProfile {
  return resolveEngineProfile(IS_WEB_RUNTIME ? 'web' : 'native');
}
