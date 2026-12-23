/**
 * volumetricScene.ts — **볼륨 구름 시험판** (2026-10-03, 문서 §123).
 *
 * 지금 하늘은 층마다 두께 한 장을 그리는 2.5D 판(CloudSlab)이라 아래에서 본 "흰 꼭대기·잿빛 밑동"을 원리적으로
 * 못 그립니다(§122, 가나자와 10/03). 업계 표준인 미리 계산한 대기(Bruneton) + 볼륨 레이마칭 구름을
 * three.js 로 구현한 legacy three-geospatial 을 **휴대폰(expo-gl)에서** 돌릴 수 있는지 재려는 판입니다.
 *
 * 앱 용량을 늘리지 않으려고 자산 파일을 싣지 않습니다:
 *  - 대기 표(25MB)는 기기 GPU 에서 PrecomputedTexturesGenerator 로 만듭니다 — float 렌더 타깃이 되는지가
 *    그 자체로 시험입니다.
 *  - 구름 모양·잔모양·난류는 legacy 의 절차 텍스처로, 지역 날씨는 여기서 잡음으로 만듭니다.
 *  - 시공간 청색 잡음(STBN, 1MB)은 백색 잡음으로 대신합니다(조금 더 거칩니다).
 *
 * 하네스(웹)와 앱이 같은 이 파일을 씁니다.
 */
import {
  Camera,
  ClampToEdgeWrapping,
  DataUtils,
  Texture,
  Data3DTexture,
  DataTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  LinearMipMapLinearFilter,
  Material,
  Matrix4,
  NearestFilter,
  NoColorSpace,
  PerspectiveCamera,
  RedFormat,
  RepeatWrapping,
  RGBAFormat,
  Scene,
  Uniform,
  UnsignedByteType,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
  WebGLArrayRenderTarget,
} from 'three';
import { EffectComposer, EffectPass, RenderPass, ToneMappingEffect, ToneMappingMode } from 'postprocessing';
import {
  cityLightField,
  CITY_REF_LOCAL,
  getPrehydratedCityLightField,
  type CityLightField,
  type NightLights,
} from '../../utils/buildings/cityLightMap';
import { getMoonPositionPrecise } from '../../utils/astronomy/moonPosition';
import { getApparentAltitude } from '../../utils/weather/sunsetPhysics';
import { seaHorizonDipDeg } from '../../utils/earth';
import type { NativeCloudState } from '../atmosphere';
import {
  atmosGeneratorCache,
  cloudNoiseCache,
  getNoiseDiskCacheAdapter,
  hashString32,
  LUT_CACHE_VERSION,
  LUT_MAGIC,
  LUT_RT_FIELDS,
  makeWhiteNoise3DAsync,
  NOISE_CACHE_HEADER,
  NOISE_CACHE_MAGIC,
  NOISE_CACHE_NAME,
  readWaveDiskCache,
  readWeatherDiskCache,
  restoreLutTextures,
  sharedWaveCpuCache,
  sharedWaveInflight,
  sharedWeatherCpuCache,
  sharedWeatherInflight,
  textureToWeatherCpuEntry,
  touchWaveCpuCache,
  touchWeatherCpuCache,
  WAVE_CACHE_SIZE,
  waveCpuEntryToField,
  waveFieldToCpuEntry,
  weatherCpuEntryToTexture,
  writeWaveDiskCache,
  writeWeatherDiskCache,
  type MacroBand,
  type WaveCpuEntry,
  type WeatherCpuEntry,
} from './volumetricCache';
export { setNoiseDiskCacheAdapter, setStbnDiskCacheAdapter } from './volumetricCache';
import { patchAerialAtmosphereEffect, patchCloudsDepthAndLod, patchCloudsNanAndAccum } from './volumetricShaders';
import { patchSpectralGenerator, renderAtmosphere, spectralBatches } from './spectralAtmosphere';
import { SUN_BAKE_N, SUN_BAKE_S, setGenusDebugView, setGenusDiff3D, setGenusLight, setLegacySunLite, genusEnvelope, genusLayerShape, setGenusFrame, setGenusDiffuse, setGenusLightFloors, setGenusPhysics, setGenusSkeleton, setGenusUniforms, setGrainKnobs, setLightingFix, setTsunShader, setTsunUniforms, withDeferredVariantRefresh } from './cloudGenusShaders';
import { flowCamCellOffsetKm, flowCoverIn, genusCoverIn, makeGenusWeather, makeGenusWeatherAsync, mergeFlowOpts, morphCoverIn, morphShapeOpts, planFlowScene, type GenusKey, type GenusLayer, type GenusParams, GENUS } from './cloudGenus';
import { morphParamsOf } from './cloudMorph';
import { buildFarCoverGrids, buildFarSunMap, buildFarSunMapAsync, setFarSunUniforms, type FarCoverGrids, type FarSunMap } from './farSun';
import { cellLanes, setCellUniforms } from './cloudCells';
import { createExposureMeter, hdrAutoExposure, meterSmooth } from './exposureMeter';
import { measureIlluminance, sampleIllum, type IlluminanceTable } from './illuminanceProbe';
import { HAZE_SCALE_HEIGHT_KM } from '../../utils/weather/sunVisibility';
import { glCallDelta, glLinkMark } from '../../utils/perf/glCallStats';
import { compileSingleMaterial, isMaterialCompiled } from '../../utils/perf/staggeredShaderCompiler';
import { cancelNativeBake, isNativeBakeGenStale, nextNativeBakeGen } from '../../../modules/native-bake';
import { PREWARM_SLICE_MS, PREWARM_SLICE_MS_STARTUP, isStartupPrewarmBoost } from '../../utils/time/sliderSettle';
import { volumetricStats } from '../../utils/perf/volumetricGovernor';
import { EDGE_ROUGH_DEFAULT, setEdgePixelRad, setEdgeRough } from './cloudEdge';
/**
 * §25.9 렌더가 구름 속 밀도를 남기는 몫(구름이 덮은 화소의 머리 위 기둥 τ 중앙값 ÷ 미세물리 tauRendered).
 * 하네스 측정(2026-11-26, 미세물리 · 흐름 · 세포 · 가장자리 거칠기 켬, 운량 0.6, 밀도 0.03 배 선형 구간):
 * 층적운 0.41, 고적운 0.38, 적운 0.20(대류 종류는 같은 값). 판 구름(st · as · ns)은 깎기가 약해 1.
 * 보정 배율은 1/남는 몫, 최대 2.5(적운 4.9 배는 탑이 과하게 짙어짐).
 */
export const PHYS_RENDER_KEEP: Partial<Record<string, number>> = { sc: 0.41, ac: 0.38, cu: 0.2, cg: 0.2, cb: 0.2, ci: 0.29 };
export function physRenderComp(genus: string): number {
  const k = PHYS_RENDER_KEEP[genus];
  return k ? Math.min(3.4, 1 / k) : 1;
}
/** §25.8 먼 거리 가림 지도가 시작하는 거리(km) — 해 쪽 추적은 지도가 켜지면 여기까지만 걷습니다. */
export const FAR_NEAR_KM = 12;
/** 해 쪽 추적 거리 상한(m) — 지도가 꺼져 있을 때. */
export const SUN_MARCH_MAX_M = 40000;
import { BILLOW_DEFAULT, setBillowUniforms, type BillowParams } from './cloudBillow';
import { bakeWaveField, bakeWaveFieldAsync, prefetchWaveRaw, setWaveDrift, setWaveUniforms, type WaveField, type WaveParams } from './cloudWave';
import { applyLightingFixAerial, applyLightingFixCloudsVertex, type LightingFixFlags } from './lightingFix';
import { archWeight, checkTsunSamplerBudget, TSUN_OPTIONS_OFF, tsunUniformValues, validateTsunAtlas, validateTsunOptions, type TsunAtlas, type TsunOptions } from './cloudTsun';
// §179 검토 반영(회귀 1): 구축기(tsunAtlas.ts)는 하네스(tools/genus-ruler/tsun/tsun-build.ts)만 부름 — 앱 묶음에는 형만(지워지는 import type).
import type { TsunBuildInput, TsunLaneInput } from './tsunAtlas';
import { GENUS_FLOW, type FlowSceneParams } from './cloudFlow';
import { iceLaneHand, layerPhysics, particleOpticalLane, type LayerPhysics, type ThermoInput } from './cloudPhysics';
import { skeletonOf, type SkeletonGenus } from './cloudSkeleton';
import { flowParam, setFlowUniforms, setGenusDrift, setGenusLife, setSkeletonTilt } from './cloudFlowShader';
import { macroLutVectors, makeMacroLutTexture, makeMacroTexture, makeMacroTextureFromBytes, macroThresholdTable, setMacroDrift, setMacroMix, setMacroUniforms, updateMacroPairTexture } from './macroShader';
import { buildMacroCoverOnly, buildMacroField, samplesFromRing, stepMacroState, type MacroField, type MacroSample, type MacroState } from '../../utils/weather/macroField';
import type { SpatialThermoField } from '../../utils/weather/spatialThermoField';
import { hasNativeFarSunMap, nativeBarnesMacroAsync, nativeBarnesMacroSync } from '../../../modules/native-bake';
import { perfMark, perfBegin, perfEnd } from '../../utils/perf/appPerf';

export type VolumetricQuality = 'low' | 'medium' | 'high';
/** §140 low 프리셋 1차 행진 최소 보폭(m) — legacy 기본 100 은 알갱이가 생김. */
export const LOW_MIN_STEP_M = 50;

export interface VolumetricPreset {
  key: string;
  label: string;
  lat: number;
  lon: number;
  heightM: number;
  iso: string;
  /** 시선 방위·고도·세로 시야(도) */
  az: number;
  el: number;
  fov: number;
  /** 층별 입력 운량 0~1 (저·중·상) — 예보 운량을 화면 면적으로 옮기는 보정은 아직 없습니다. */
  cover: [number, number, number];
  /** 층 밑면 높이(km) */
  altKm: [number, number, number];
  /** 노출(손으로 정함 — 자동 노출은 다음 단계) */
  exposure: number;
  /**
   * 층별 구름 종류(§124) — 종류별 모형을 켰을 때만 씁니다. 하나도 없으면 legacy 기본으로 그립니다.
   * 후쿠이 두 장면(고적운, 7km·노을)은 비워 둡니다: 잔 조각(간격 350m)이 먼 거리에서 화소보다 작아져
   * 밉맵 평균이 문턱 아래로 떨어지고 반짝이만 남았습니다(§124.4) — 고칠 때까지 기본.
   */
  genus: [GenusKey | null, GenusKey | null, GenusKey | null];
}

/**
 * §126 일반 장면 입력 — 프리셋 대신 관측점·시각·예보 층으로 그립니다. 앱 하늘 화면이 넘길 형식입니다.
 * 층은 최대 4개(셰이더 채널 r·g·b·a). genus 가 null 인 층은 legacy 기본 잡음으로 그립니다.
 */
export interface VolumetricLayerInput {
  genus: GenusKey | null;
  /** 아래에서 본 덮인 면적 비율 0~1 */
  cover: number;
  /** 밑면 높이(km, 해발) */
  baseKm: number;
  /** 두께(m). 없으면 종류 기본값(§124 GENUS.height), 종류가 없으면 층 띠 기본값 */
  thicknessM?: number;
  /** 층 띠(저·중·상) — 종류 없는 층의 두께·밀도와 그림자 지도 사용 여부를 정합니다. 없으면 밑면 높이로 가릅니다. */
  band?: 'low' | 'mid' | 'high';
  /** 종류 손잡이 덮어쓰기(씨앗·바람 방향 등) */
  opts?: Partial<GenusParams>;
  /** 장면 시각까지 바람에 밀려간 거리(동·북 km) — 그날 지방 자정부터 시간별 바람 적분(liveScene). 날씨 캐시 키에 들어가지 않음. 없으면 0. */
  driftKm?: [number, number];
  /** §136 물리(physics 켬)일 때의 밑면(km, 해발) — 적운류 = 지면 + 응결고도. 물리가 꺼져 있으면 쓰지 않습니다. */
  physBaseKm?: number;
}
export interface VolumetricSceneInput {
  lat: number; lon: number; heightM: number;
  date: Date;
  /** 시선 방위·고도·세로 시야(도) */
  az: number; el: number; fov: number;
  /** 카메라 전방 축 기준 기울기(도, 양수=시계방향). 적도의 추적 시뮬레이션용. */
  rollDeg?: number;
  /** 카메라 고도(m). 기본값은 지상 눈높이 2m */
  altitudeM?: number;
  layers: VolumetricLayerInput[];
  /** 노출. 없으면 해 고도로 정합니다(autoExposure). */
  exposure?: number;
  /** 종류 무늬의 원점을 관측점에서 동·북으로 옮김(km) — 큰 세포(적란운) 안에 서 있지 않게 장면을 고를 때 */
  weatherOffsetKm?: [number, number];
  /** §136 열역학 입력(지상 기온·이슬점·기압면 단면). 없으면 물리는 표준대기로 물러납니다. */
  thermo?: ThermoInput;
  /** §146 에어로졸(미세먼지·연무) 추가 흐림 — 대기 표에 없는 만큼(배경 AOD 초과분)만. 없으면 끔. */
  haze?: HazeInput;
  /**
   * §156 거시 운량 격자 입력 — 관측점 둘레 고리 예보(거리 km·방위 북 0° 시계방향·운량 0~1)를 층 띠마다. 옵션 `macro` 가 0 이면 무시.
   * 타일 운량은 그 띠 표본의 상위 분위수(150 km 안)로 올려 잡고, 셰이더가 자리마다 문턱으로 깎습니다(macroShader).
   */
  macro?: Partial<Record<'low' | 'mid' | 'high', MacroRingPoint[]>>;
  /** 다음 키프레임 시각의 거시 운량 격자 입력 — `macro` 와 `macroNext` 사이를 `macroSpanMs` 구간에서 부드럽게 보간합니다. */
  macroNext?: Partial<Record<'low' | 'mid' | 'high', MacroRingPoint[]>>;
  /** 거시 운량 격자 보간 구간 [시작 ms, 끝 ms] */
  macroSpanMs?: [number, number];
  /** 하루 전체(또는 다중 시간대) 띠별 타일 기준 운량 상한 — 정시 경계에서 2D 베이스 타일이 불필요하게 재합성되지 않도록 고정합니다. */
  tileCoverEnvelope?: Partial<Record<'low' | 'mid' | 'high', number>>;
  /** 다지점 × 고도별 공간 T/RH 열역학장(64×64, 768 km) — GPU 기상·구름성장 PDE 및 공간 습도/불안정도 구동에 사용. */
  spatialThermo?: SpatialThermoField | null;
}
export interface MacroRingPoint { distance: number; azimuthOffset: number; cover: number }

/**
 * §146 연무. 높이 H=1.5 km 로 지수 감쇠하는 에어로졸 층의 시선 광학두께로 하늘·구름·지형을 뿌옇게 합니다.
 * aod: 550nm 광학두께(배경 초과분) · alpha: Ångström 지수(클수록 푸른빛을 더 산란 — 초미세먼지) ·
 * g: 비대칭도(클수록 해 쪽으로 앞산란 — 조대 먼지) · omega: 단일 산란 반사율.
 */
/** fog*: 땅 붙은 안개층(지표 소광 km⁻¹ · 꼭대기 해발 km · 두께 km). 없으면 안개 없음. */
export interface HazeInput { aod: number; alpha: number; g: number; omega: number; fogExtKm?: number; fogTopKm?: number; fogDepthKm?: number; /** 연무 연직 분포: aod 중 혼합층 몫 · 혼합층 두께(km) · 위쪽 지수 높이(km) · 땅(해발 km) */ mixTau?: number; mixKm?: number; upperHKm?: number; groundKm?: number; /** 지역 분포(둘레 16곳) */ region?: import('./hazeRegion').HazeRegion }
// 연무층 높이는 시정→AOD 환산과 같은 값이어야 하므로 한곳(sunVisibility)에 둡니다.
export { HAZE_SCALE_HEIGHT_KM };
/** 구름 자기 그림자 반폭(m) — 해 쪽으로 본 구름 앞 공기가 그 구름 그늘에 드는 길이 R/sinθ 의 R(2026-11-18). 층적운·적운 덩어리 반폭 정도. */
export const CLOUD_OWN_SHADOW_R_M = 1500;

/** 시간대(현지 시각 0~24h)별 도시 조명 감쇠 단일 함수 — 볼륨·지형·건물 공용. */
export function cityTimeScaleOf(localHour: number): number {
  const h = ((localHour % 24) + 24) % 24;
  if (h >= 22) return 1.0 - 0.32 * (h - 22) / 2;
  if (h < 2) return 0.68 - 0.33 * (h / 2);
  if (h < 5) return 0.35;
  if (h < 7) return 0.35 + 0.40 * (h - 5) / 2;
  if (h < 18) return 0.75;
  return 0.75 + 0.25 * (h - 18) / 4;
}

/**
 * 해 고도 → 기본 노출(2026-12-09, 맞춘 곡선 0.0355·sin^0.36 + 0.0063·e^(0.62α) 를 바꿈).
 *
 * 1) 그리는 대기 표에서 잰 수평면 **하늘 확산 조도** E_sky(α)(illuminanceProbe — 다중 산란 포함, 15파장).
 * 2) 장면 로그 평균 휘도 ≈ E_sky(α) 에 비례: 맥북 하네스(가나자와, 맑음, 시선 20°, 화각 60°)에서 측광 휘도 ÷ E_sky 가
 *    해 −6°~75° 내내 0.13~0.15(직달 ÷ 확산이 0 → 14 로 바뀌어도) — 시선에 든 하늘 · 그늘진 땅이 하늘빛을 따르기 때문.
 * 3) 그 휘도를 측광과 **같은** 시각 순응 곡선(hdrAutoExposure)에 넣음 → 측광이 꺼지는 해 −8.5° 아래에서도 이음매 없음.
 * 맞춤값은 한낮 기준점 하나(NOON_SCENE_LUM) — 해 75° 같은 시선의 측광 휘도 실측.
 * 측광(metered)은 그대로 화면 내용(구름 · 땅 · 해 쪽 시선)에 맞춰 이 값을 보정합니다.
 */
/** 그리는 대기 표에서 잰 해 고도별 수평 조도(illuminanceProbe). 장면을 처음 만들 때 채워집니다. */
export let illuminanceTable: IlluminanceTable | null = null;
export function getIlluminanceTable(): IlluminanceTable | null { return illuminanceTable; }
/** 해 고도 α(°)의 수평면 조도(직달, 하늘 확산) — 상대 휘도 단위. 표가 없으면 null. */
export function horizontalIlluminance(sunAltDeg: number): { sun: number; sky: number } | null {
  const t = illuminanceTable;
  if (!t) return null;
  return { sun: sampleIllum(t.sun, t.altMin, t.step, sunAltDeg), sky: sampleIllum(t.sky, t.altMin, t.step, sunAltDeg) };
}
/** 한낮 기준점: 해 75°, 맑은 하늘, 시선 20°·화각 60° 의 HDR 측광 로그 평균 휘도(상대 단위, 맥북 하네스 2026-12-09). */
export const NOON_SCENE_LUM = 0.0146;
const NOON_REF_ALT = 75;
export function autoExposure(sunAltDeg: number): number {
  const a = Math.max(-18, Math.min(90, sunAltDeg));
  const e = horizontalIlluminance(a), e0 = horizontalIlluminance(NOON_REF_ALT);
  // 표가 없을 때(조도 셰이더 실패 — 대기 효과도 같은 함수라 사실상 없음)는 한낮 값.
  if (!e || !e0 || !(e0.sky > 0)) return hdrAutoExposure(NOON_SCENE_LUM);
  return hdrAutoExposure(NOON_SCENE_LUM * e.sky / e0.sky);
}

export function presetToInput(p: VolumetricPreset): VolumetricSceneInput {
  return {
    lat: p.lat, lon: p.lon, heightM: p.heightM, date: new Date(p.iso), az: p.az, el: p.el, fov: p.fov, exposure: p.exposure,
    layers: ([0, 1, 2] as const).map(i => ({ genus: p.genus[i], cover: p.cover[i], baseKm: p.altKm[i], band: (['low', 'mid', 'high'] as const)[i] })),
  };
}

/** 사용자 QR 기록에서 가져온 세 장면. */
export const VOLUMETRIC_PRESETS: VolumetricPreset[] = [
  {
    key: 'kz1029', label: '가나자와 10:29', lat: 36.5679, lon: 136.6774, heightM: 103, iso: '2026-10-03T01:29:00Z',
    az: 161.6, el: 13.9, fov: 60, cover: [0.3, 0, 0], altKm: [1.5, 4.5, 10], exposure: 10, genus: ['cu', null, null]
  },
  {
    key: 'fk1728', label: '후쿠이 17:28', lat: 36.0209, lon: 136.2894, heightM: 23, iso: '2026-10-02T08:28:00Z',
    az: 265, el: 12, fov: 60, cover: [0, 0.6, 0], altKm: [1.5, 7.0, 10], exposure: 30, genus: [null, null, null]
  },
  {
    key: 'fk1747', label: '후쿠이 17:47 잔광', lat: 36.0209, lon: 136.2894, heightM: 23, iso: '2026-10-02T08:47:00Z',
    az: 255, el: 20, fov: 60, cover: [0, 0.6, 0], altKm: [1.5, 7.0, 10], exposure: 100, genus: [null, null, null]
  },
];

export interface GLCapabilities {
  renderer: string;
  version: string;
  max3DTextureSize: number;
  colorBufferFloat: boolean;
  colorBufferHalfFloat: boolean;
  floatLinear: boolean;
  /** §179 WP0 조각 셰이더 텍스처 단위 수(MAX_TEXTURE_IMAGE_UNITS, WebGL2 최소 16) — T_sun 이 샘플러 하나를 더함(cloudTsun.ts checkTsunSamplerBudget). */
  maxTextureImageUnits: number;
}

export function readCapabilities(gl: WebGL2RenderingContext): GLCapabilities {
  const exts = gl.getSupportedExtensions() ?? [];
  const has = (n: string) => exts.includes(n);
  let rendererName = String(gl.getParameter(gl.RENDERER) ?? '?');
  const dbg = gl.getExtension('WEBGL_debug_renderer_info') as { UNMASKED_RENDERER_WEBGL: number } | null;
  if (dbg) rendererName = String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? rendererName);
  return {
    renderer: rendererName,
    version: String(gl.getParameter(gl.VERSION) ?? '?'),
    max3DTextureSize: Number(gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) ?? 0),
    colorBufferFloat: has('EXT_color_buffer_float'),
    colorBufferHalfFloat: has('EXT_color_buffer_half_float') || has('EXT_color_buffer_float'),
    floatLinear: has('OES_texture_float_linear'),
    // §179 검토 반영(회귀 5): 상수가 없는 GL 흉내(expo-gl 등)에서 getParameter(undefined) 가 INVALID_ENUM 을 남기지 않게 GL 값(0x8872)으로.
    maxTextureImageUnits: Number(gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS ?? 0x8872) ?? 0),
  };
}

/** 장면 내보내기에 붙는 기기 GL 정보 — 폰과 맥북 GPU 의 정밀도 · 한도 · 확장 차이를 보려는 진단(2026-11-30). 상수가 없는 GL 흉내(expo-gl)도 견디게 숫자로 직접. */
export function readGlInfo(gl: WebGL2RenderingContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const get = (k: string, v: number) => { try { return gl.getParameter(v); } catch { return null; } };
  try { Object.assign(out, readCapabilities(gl)); } catch { /* 일부 값만 */ }
  out.glslVersion = get('glsl', 0x8B8C);
  out.maxFragUniformVectors = get('mfu', 0x8DFD);
  out.maxVaryingVectors = get('mvv', 0x8DFC);
  out.maxDrawBuffers = get('mdb', 0x8824);
  out.maxColorAttachments = get('mca', 0x8CDF);
  out.maxTextureSize = get('mts', 0x0D33);
  out.max3DTextureSize = get('m3d', 0x8073);
  out.maxArrayTextureLayers = get('mal', 0x88FF);
  try {
    const f = (t: number) => { const r = gl.getShaderPrecisionFormat(0x8B30, t); return r ? { rangeMin: r.rangeMin, rangeMax: r.rangeMax, precision: r.precision } : null; };
    out.fragHighFloat = f(0x8DF2);
    out.fragMediumFloat = f(0x8DF1);
    out.fragHighInt = f(0x8DF5);
  } catch { /* 없음 */ }
  try { out.extensions = (gl.getSupportedExtensions() ?? []).slice().sort(); } catch { /* 없음 */ }
  return out;
}

/** 0~1 반복 가능한 값 잡음 fbm (CPU, 256²). */
function tileableFbm(size: number, seed: number, basePeriod: number): Float32Array {
  const out = new Float32Array(size * size);
  const hash = (x: number, y: number, p: number) => {
    const s = Math.sin((((x % p) + p) % p) * 127.1 + (((y % p) + p) % p) * 311.7 + seed * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const smooth = (t: number) => t * t * (3 - 2 * t);
  let amp = 0.5, total = 0;
  for (let o = 0, period = basePeriod; o < 4 && period <= size / 2; o++, period *= 2, amp *= 0.5) {
    total += amp;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const fx = (x / size) * period, fy = (y / size) * period;
      const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = smooth(fx - x0), ty = smooth(fy - y0);
      const a = hash(x0, y0, period), b = hash(x0 + 1, y0, period), c = hash(x0, y0 + 1, period), d = hash(x0 + 1, y0 + 1, period);
      out[y * size + x] += amp * ((a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty);
    }
  }
  for (let i = 0; i < out.length; i++) out[i] /= total;
  return out;
}

/**
 * 지역 날씨: 층마다 같은 잡음장을 쓰고 문턱만 입력 운량으로 옮깁니다. 잡음을 **순위**(0~1 고른 분포)로 바꾼 뒤,
 * 셰이더 문턱(층 가운데 0.5)을 순위 1 − 운량 에 맞추고 그 위를 가파르게(×2) 올려 덩어리 속이 차게 합니다.
 * (fbm 값 그대로 쓰면 값이 가운데에 몰려 문턱 위가 옅은 막이 됩니다 — 웹 하네스에서 구름이 거의 안 보였음.)
 */
export function makeWeather(cover: number[], o: VolumetricOptions): DataTexture {
  const N = 256;
  const noise = tileableFbm(N, 1.7, o.weatherPeriod);
  const order = Array.from(noise.keys()).sort((a, b) => noise[a] - noise[b]);
  const rank = new Float32Array(noise.length);
  order.forEach((idx, r) => { rank[idx] = r / (order.length - 1); });
  const data = new Uint8Array(N * N * 4);
  for (let i = 0; i < N * N; i++) {
    for (let k = 0; k < 4; k++) {
      const c = cover[k] ?? 0;
      const v = c <= 0 ? 0 : 0.5 + (rank[i] - (1 - c)) * o.weatherRamp;
      data[i * 4 + k] = Math.round(Math.min(1, Math.max(0, v)) * 255);
    }
  }
  const t = new DataTexture(data, N, N, RGBAFormat, UnsignedByteType);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.minFilter = LinearFilter; t.magFilter = LinearFilter;
  t.colorSpace = NoColorSpace;
  t.needsUpdate = true;
  return t;
}

/** 종류별 모형의 날씨 텍스처 한 장이 덮는 길이(km). 512 칸이면 47m/칸. */
export const GENUS_TILE_KM = 24;

/** 시험용 손잡이 — 기본값은 기기 시험판 그대로. */
export interface VolumetricOptions extends TsunOptions {
  /** 날씨 잡음의 가장 굵은 주기(256 칸 타일 한 장에 몇 번). 클수록 구름 덩어리가 잘다. */
  weatherPeriod: number;
  /** 문턱 위 경사 — 클수록 덩어리 속이 고르게 찬다. */
  weatherRamp: number;
  /** 층 그림자 지도를 켜는 해 고도 하한(°). */
  /**
   * 층 그림자 지도(BSM)를 켜는 해 고도 하한(°). 웹 하네스(SwiftShader)에서는 해 7° 아래에서 NaN 으로 구름이
   * 사라졌습니다(12.7° 는 정상) — 기기 GPU 에서도 그런지는 시험 화면의 "그림자 지도 켜기"로 봅니다.
   */
  shadowMinSunDeg: number;
  /** 합성 버퍼 형식 — 'half' | 'float'. */
  bufferType: 'half' | 'float';
  /** 장면 좌표 — 'local'(관측점 북·위·동 + worldToECEF) | 'ecef'(legacy 기본: 카메라를 ECEF 에 둠). */
  frame: 'local' | 'ecef';
  /** 그림자 지도가 덮는 최대 거리(m) — null 이면 legacy 기본(카메라 far × farScale). */
  shadowMaxFar: number | null;
  /** 구름 그림자를 대기(빛줄기·그림자 길이)에 넘길지. */
  atmosphereShadow: boolean;
  /** 시간 업스케일(1/16 화소씩). 끄면 매 프레임 전 화소를 행진합니다. */
  temporalUpscale: boolean;
  /** 그림자 지도의 시간 필터(TAA). */
  shadowTemporal: boolean;
  /**
   * 해 쪽 2차 행진 — legacy 기본(걸음 2번 · 첫 걸음 100m · ×2 → 300m 안쪽)은 큰 그늘을 그림자 지도에 맡깁니다.
   * 그림자 지도 없이도 덩어리 그늘이 나도록 수 km 를 걷게 합니다(걸음 수 · 첫 걸음 m · 걸음 배율).
   */
  sunMarch: [number, number, number] | null;
  /**
   * 구름 종류별 형태 모형(§124, cloudGenus.ts). 끄면 legacy 기본(같은 잡음을 운량 문턱으로 자름) — 시험 화면에서
   * 둘을 번갈아 봅니다.
   */
  genus: boolean;
  /** legacy 이 해·달 원반을 그릴지. 하늘 화면(§126.7)은 앱의 해·달 메시를 쓰므로 끕니다. */
  celestial: boolean;
  /**
   * §127 C5 종류 날씨의 거리 밉 단계. legacy 은 지상 카메라에서 날씨 텍스처를 사실상 밉 0 으로 읽어(높이 비례로 끔)
   * 먼 고적운(간격 350m)이 화소보다 작아지면 반짝이만 남았습니다(§124.5). 켜면 표본까지 거리 × 화소 각 ÷ 시선의 층 기울기로
   * 밉 단계를 정해 먼 곳은 평균 덮임이 됩니다. 값은 밉 치우침(log2) — null 이면 끔.
   */
  weatherLod: number | null;
  /**
   * §127 G4c — 해가 이 고도(°)보다 낮으면 품질 단계와 무관하게 구름 표본마다 해·하늘빛을 셉니다(legacy
   * accurateSunSkyLight). low·medium 은 이것을 끄고 **관측점 바로 위** 층 높이의 빛을 모든 구름에 씁니다 — 해가 관측점
   * 지평선 아래로 가면 해 쪽 먼 구름(아직 햇빛을 받음)까지 어두운 적갈색이 됐습니다. null 이면 품질 단계 그대로.
   */
  accurateSunBelowDeg: number | null;
  /**
   * §127 G4c — 구름 행진 최대 거리(km). 품질 low 는 100km 에서 끊습니다. 해 진 뒤 빛을 받는 구름은 대개 서쪽 지평선
   * 근처 100~300km 에 있습니다(권운 9km 는 150km 에서 고도 약 2.8°). null 이면 품질 단계 그대로.
   */
  maxRayKm: number | null;
  /** §127 종류별 운량 → 화면 면적 역표(`GENUS_COVER_REMAP`)를 쓸지 — 하네스가 고치기 전과 견줄 때만 끕니다. */
  coverRemap: boolean;
  /**
   * §130 대기 흐름 구름 모형(cloudFlow.ts) — 날씨 원시장을 "정적 도형의 합집합" 대신 **한 2-D 순압 와도 흐름이 변형한
   * 종류별 템플릿 + 대규모 수분장 + 전단파**로 만듭니다. 운량 분위수 문턱은 그대로(위에서 본 면적 = 운량). 기본 끔 —
   * 자(RULER-flow)와 운량 역표 재맞춤을 통과하면 켭니다. 비교 플래그이며 날씨 캐시 키에 들어갑니다.
   */
  flow: boolean;
  /** §130 C2 — 흐름 층의 연속 밀도(LWP 돔·d^0.5·낮춘 소광·부드러운 침식·광학두께 AO 대리값). flow 가 켜졌을 때만. */
  flowDensity: boolean;
  /** §130 C3 — 층별 바람 드리프트·전단 기울임 fetch(날씨 표본마다 fetch 4번). 기기 frameMs(+15 % 이하)를 잰 뒤 정합니다. */
  flowUv: boolean;
  /** §130 흐름 핵: 격자(64 | 128) · 반라그랑주 걸음 수 · 의사시간(h, 0.7 넘으면 대리석 무늬) · 에디 rms 속도(m/s) · Poisson 갱신 간격. */
  flowN: 64 | 128;
  flowSteps: number;
  flowHours: number;
  flowVrms: number;
  flowPsiEvery: number;
  /**
   * §131 수분장 q₀: 0 = 1회차 가우스(64², H 1), 1 = 가우스 분수 적분(flowQN², H = flowQH), 2 = 로그정규 캐스케이드 + 분수 적분
   * (RULER-flow2 Q1·Q2). 날씨 캐시 키에 들어갑니다.
   */
  flowQMode: 0 | 1 | 2;
  flowQN: 64 | 128;
  flowQH: number;
  /** §131 변형 게이트: > 0 이면 라벨맵 왜곡 s90 이 이 값에 닿을 때까지(0.25~1.2 h) 굴림(RULER-flow2 R2). 0 = 끔 */
  flowS90: number;
  /** §131 카메라 칸 조건화: 관측점을 국소 운량 ≈ 전역 운량인 칸 아래로(weatherOffsetKm 이 없을 때만, 타일 바이트 불변). RULER-flow2 K 통과로
   *  흐름 경로의 기본(flow 가 꺼져 있으면 아무 일도 하지 않음). */
  flowCamCell: boolean;
  /**
   * §136 구름 미세물리 1단계(cloudPhysics.ts) — 종류 층의 소광을 기온·기압에서 센 β(층 꼭대기)로, 세로 단면을 단열 h^(2/3)(얼음 층은
   * 평평)으로 바꾸고, 장면 입력의 physBaseKm(적운류 응결고도 밑면)을 씁니다. 날씨 텍스처는 그대로(층 값·균일변수만 바뀜).
   * 자: tools/genus-ruler/flow/RULER-physics.md(P1).
   */
  physics: boolean;
  /** §136 P2 — physics 위에 얼음 층 22°·46° 무리(구름 패스 첫 산란 차수)와 얇은 층 가루 효과 끔. physics 가 켜졌을 때만. */
  physicsIce: boolean;
  /**
   * §25.9 미세물리 렌더 보정: 날씨 무늬 · 모양 잡음 · 깎기가 구름 속 밀도를 평균으로 깎는 몫(PHYS_RENDER_KEEP)을 되돌려
   * 구름이 덮은 곳의 기둥 τ 중앙값이 미세물리 tauRendered 가 되게 합니다. physics 가 켜졌을 때만. 기본 켬.
   */
  physicsRenderComp: boolean; /** 실험(기본 끔): 구름 환경 질감 — 에어로졸 Twomey · 기온 결빙 · 건조 공기 침식(cloudEnvTexture) */ cloudEnv?: boolean;
  /**
   * §137 H1 — **물리 없이**(소광·단면은 손값) 얼음 종류(ci·cs·모루) 층에만 22°·46° 무리. 무리 상수는 physicsIce 와 같음. physics+physicsIce 가 켜져 있으면 그쪽이 우선.
   * 얼음 층이 없는 장면은 켜 두어도 셰이더·균일변수가 끈 것과 같음.
   */
  iceHalo: boolean;
  /** §137 H2 — 얼음 층(ci·cs)의 가루 효과 끔만(무리 없음). 가루 끔과 무리를 따로 재려고 나눔. */
  icePowderOff: boolean;
  /** §137 D1 진단 전용 — 조명 바닥값 [하늘빛 가림 0.35, 다중 산란 0.28] 치환. null = 끔(기본, 셰이더 글자 그대로). 기본값을 바꾸는 용도가 아님. */
  debugLightFloors: [number, number] | null;
  /**
   * §138 구름 속 확산광(RULER-physics3). 0 = 끔(기본, 셰이더 글자 그대로) · 1 = L1 thru 의 τ_up 을 기둥 광학두께로 · 2 = L2 두-흐름 확산장이 thru 를 대체 ·
   * 3 = L3 L2 + 하늘빛 항을 기둥 τ 로 감쇠(ao·바닥값 은퇴). 구름 패스에만 삽입하고, 0 이면 삽입 전 원문으로 되돌립니다.
   */
  diffuse: 0 | 1 | 2 | 3 | 4 | 9;
  /**
   * §139 구름 뼈대(cloudSkeleton.ts, RULER-shape). 0 = 끔(기본 — 날씨 바이트·셰이더 글자 그대로) · 1 = K0h 대조군(옛 무늬, 층 밑면·두께만 뼈대) ·
   * 2 = K1 뼈대(열기둥 자리·폭·깊이·뚜껑 단면·봉투 거리 밀도) · 3 = K2 = K1 + 전단 기울기(흐름 S4 fetch 레인) · 4 = K3 = K1 + 열기둥별 변이(세기·종·생애 단계·비대칭,
   * 스커트 없음 — cloudSkeleton.VARY). cu·cg·sc 층만, flow 와 함께 쓰면 throw.
   */
  skeleton: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  /** §156 거시 운량 격자: 0 끔 · 1 Barnes 만(RULER-macro 후보 B) · 2 스펙트럼 잡음까지(V). 입력 `macro` 가 있어야 켜집니다. */
  macro: 0 | 1 | 2;
  /** 거시 격자 변(2 의 거듭제곱). 768 km 를 덮으므로 128 = 6 km 칸. */
  macroN: number;
  /**
   * §171 옛 거시 기울기(§132 두 수: 100 km 당 동·북 운량 변화율을 셰이더에서 타일 운량에 곱함). 기본 끔(사용자 결정 2026-10-28) —
   * §156 거시 격자가 같은 일을 자리별로 하므로 그 위에 겹쳐 걸리던 것. 켜면 이전과 같은 바이트(비교용).
   */
  macroGrad: boolean;
  /** §139 진단 전용 — K2 전단 기울기 배율(기본 1). 자의 후보가 아니라 fetch 레인 단위 확인용. */
  skeletonTiltScale: number;
  /** §141 진단: 모든 종류 층의 밀도 단면 밑면 값을 이 값으로(null 이면 종류별 GENUS.profileBase 또는 legacy 0.25). */
  profileBase: number | null;
  /**
   * 연속 형태 생성기(cloudMorph) — 저층(band low, 적란운 제외)의 무늬를 종류 프리셋 대신 예보 연속량(대류성·얼음·바람·전단)으로 만듭니다.
   * 기본 끔(끄면 날씨 바이트 그대로). flow·skeleton 이 켜져 있으면 그쪽이 우선이고 morph 는 쓰지 않습니다(앱 화면이 throw 로 깨지지 않게).
   */
  morph: boolean;
  /** 뭉게구름(cu·cg·cb)·층적운(sc) 표면 혹 깎기(cloudBillow, docs/WAVE_FIELD_DESIGN.md §8). 해 쪽 추적은 부르는 쪽이 촘촘히 겁니다(BILLOW_SUN_MARCH). */
  billow: boolean;
  /** 고적운·층적운 세포 무늬(cloudCells, 계획 §24.11) — 흐름 모형 위에서만. 기본 켬. */
  cells: boolean;
  /** 구름 가장자리 기본 거칠기(cloudEdge, 계획 §26) — 구름 문턱을 fBm 으로 흔드는 세기(날씨 값 단위, 0 = 끔). 모든 종류 공통. */
  edgeRough: number;
  /**
   * 구름 빛(계획 문서 §25). 'physical' = 해 쪽 직선 추적을 구름층 꼭대기까지(고도 문턱 없음) · 운량으로 판 확산 섞기 · 그늘 하늘빛을 위쪽 기둥 두께로.
   * 구름 자기 그늘에 그림자 지도를 쓰지 않으므로, 빛줄기가 꺼진 품질(low)에서는 그림자 지도 패스를 건너뜁니다. 'legacy' = 예전(legacy 짧은 행진 + 그림자 지도).
   * 종류 모형(genus)이 켜져 있을 때만 의미가 있습니다.
   */
  cloudLight: 'physical' | 'legacy';
  /** 노을 3단계: 먼 거리 햇빛 가림 지도(farSun.ts). 해 10° 아래 · 장면에 고리(macro) 있을 때만. */
  farSun: boolean;
  /** 구름 아래 공기 그늘 싼 근사(low·medium, 빛줄기 없을 때). 기본 켬. */
  cloudAirShade: boolean;
  /** 밤 달빛(2026-11-13): 해가 −10° 아래이고 달이 떠 있으면 빛 방향·세기를 달로 바꿈(구름·하늘·그림자 모두 같은 길) */
  moonLight: boolean;
  /**
   * RULER-grain §8.2 알갱이 손잡이(전부 기본 끔 — 끄면 셰이더 글자·균일변수·층 값이 측정 번들과 같음, cloudGenus.ts `setGrainKnobs`).
   * E1b — 1차 행진에서 광선당 한 번, 첫 적중 표본을 직전 증분 Δ 만큼 되감아 h = max(50 m, Δ/8) 보폭으로 최대 8 표본 다시 걷기(구름 패스).
   */
  refineOnHit: 0 | 1;
  /** E2b — 해 쪽 행진(marchOpticalDepth)의 i ≥ 1 표본은 모양 텍스처 대신 shape = 0.797(구름 패스, 표지는 함수 뒤 되돌림). */
  sunLowpass: 0 | 1;
  /** E3(1) — 모양 침식을 평균 보존 곱 d·clamp(1 + e·0.35·(s − 0.7906)/0.0785, 0, 2)(두 패스) · E3b(2) — E3 + 구름 패스 화소 발자국 페이드(150~600 m). */
  erodeCentered: 0 | 1 | 2;
  /** E3b 화소 각(°) — null 이면 기기 가운데 텍셀 0.0566°(모든 틀 같음). 균일변수 `erodePixelAngle`(erodeCentered 2 일 때만 있음). */
  erodePixelAngleDeg: number | null;
  /** E4 — 1차 행진 지터를 IGN + 0.618·(frame % 64) 로(구름 패스만, 그림자 패스는 백색 잡음 그대로). */
  jitterMode: 0 | 1;
  /** E3c 진단 전용 — setScene 의 층 CloudLayer.densityScale 에 곱함(기본 1 = 손대지 않음). 채택 대상 아님. */
  debugDensityMul: number;
  /**
   * 시간 업스케일에서 새 표본의 무게(2026-11-26, 알갱이 잡음). legacy 은 이번 프레임에 그린 화소를 이력 없이 그대로 써서(1 = legacy)
   * 화소마다 표본 하나(행진 지터 잡음)가 그대로 남습니다. < 1 이면 같은 화소의 이력(재투영 · 분산 자르기)과 섞어 표본을 평균합니다.
   */
  cloudAccum: number;
  /** 구름 빛 진단 보기(cloudGenus `setGenusDebugView`, 0 끔 · 1~5). 폰 ↔ 맥북 단계별 비교용, 기본 끔. */
  cloudDebugView: number;
  /** 조각구름 3차원 확산광 배율(cloudGenus `setGenusDiff3D`, 0 끔) — 해 쪽 경로 τ 의 두-흐름 투과로 구름 속 빛이 서서히 줄게. */
  cloudDiffuse3d: number;
  /** 진단(2026-11-30, 기본 null): 물리 빛의 해 쪽 직선 추적 걸음 수(genusSunTopN) 덮어쓰기. 0 = legacy 짧은 행진 + 그림자 지도. 폰 Adreno 가르기용. */
  debugSunTopN: number | null;
  /**
   * 물리 빛인데 해 쪽 두께만 legacy 행진(marchOpticalDepth) + 그림자 지도로(2026-11-30). 폰 Adreno 840 에서 genusMarchSun 이
   * 같은 입력 · 같은 셰이더 원문인데도 해 쪽 두께를 거의 0 으로 내 구름이 하얗게 됨(폰 Chrome 재현 · 가르기, 위키 device-debugging).
   * 'auto'(기본): GL 렌더러 이름에 Adreno 가 있으면 켬. true/false 로 강제.
   */
  legacySun: boolean | 'auto';
  /**
   * legacySun 경량화(2026-12-01): marchOpticalDepth 에서 무거운 sampleMedia(3D 모양·결·카빙·billow) 대신
   * 날씨 밀도 × 층 단면만 읽고 gLite · τ>24 조기 종료를 적용(Adreno GPU 과부하 크래시 방지).
   * 'auto'(기본): legacySun 이 켜졌을 때 자동 적용. true/false 로 강제(A/B 비교용).
   */
  legacySunLite: boolean | 'auto';
  /**
   * 해 쪽 광학두께 미리 굽기(2026-12-02): 물리 빛의 해 쪽 걸음 중 가까운 2 걸음만 표본마다 걷고 나머지는 해 · 시간이 바뀔 때만 굽는 텍스처에서 읽음
   * (카메라가 돌아도 다시 계산하지 않음). 구름 패스 셰이더를 만들 때 정해짐(나중에 못 바꿈). 기본 끔.
   */
  sunBake: boolean | 'auto'; distBake?: boolean | 'auto'; /** 구름 셰이더 나누기(없으면 플랫폼 기본) */ cloudSplit?: boolean; // distBake: 먼 구름 분포 미리 굽기(customCloudDistBake.ts). 'auto' = Adreno 아니면 켬
  /**
   * §178 (e) 대기 원근 산란(GetSkyRadianceToPoint)을 0 에서 자름 — 구름 패스와 대기 효과(지형 빛 판) 둘 다. 깊은 박명(해 ≲ −9°)에 낮은 고도의
   * 높은 덮개가 음수 산란으로 검게 그려지던 결함(§177.6). 끄면 셰이더 글자가 고치기 전과 같음(A/B 용).
   * 여기 기본값은 끔(하네스 관례: 동결된 grain·tsun 꾸러미가 새 손잡이를 기본 0 으로 받음) — 앱은 SkyScene3D·VolumetricProbe 가 켜서 넘깁니다(사용자 승인 기본 켬).
   */
  clampInscatter: boolean;
  /**
   * §178 (f) GetIrradiance 의 μs 축을 로그 선형으로 읽음(lightingFix.ts) — 구름 패스 정점·조각, 대기 효과. 박명 하늘빛이 1.3~1.95 배 밝고 1.83° 주기로
   * 출렁이던 결함(§177.6). 이웃 텍셀 비로 log 가중(2 배 이하 선형 · 4 배 이상 log). 끄면 셰이더 글자가 고치기 전과 같음(A/B 용).
   * 기본값은 clampInscatter 와 같이 여기서는 끔, 앱 길에서 켬.
   */
  irradianceLogMu: boolean;
  /** 앱 런타임 전용: 맑음↔흐림 전환마다 genusPhysOn 셰이더 코드가 재컴파일되지 않도록 상시 적재하고 유니폼(0/1)만 토글합니다. 하네스 기본은 false. */
  keepIceShaderLoaded: boolean;
  /** 1차 레이마칭 스텝 예산 배율(기본 1 = 원본, 0.55 = 시공간 블루 노이즈 디더링과 결합한 스텝 절반화 + 보폭 보정). */
  primaryStepScale: number;
  /** 볼륨 구름 렌더 엔진 선택: 'custom'(기본, 자체 모바일 경량 2패스 엔진) | 'legacy'. */
  cloudEngine: 'legacy' | 'custom';
  /** 2D 날씨 타일(`tWeather`) GPU FBO 합성: 'auto'(기본, custom 엔진에서 자동 활성) | true | false(CPU/C++). */
  gpuWeatherTile: boolean | 'auto';
  // §179 T_sun·아치 빛 손잡이(tsun·tsunN·tsunRangeKm·archLight·archNoT·tsunRef·tsunRefStepM·tsunDebug·tsunSync)는 cloudTsun.ts TsunOptions —
  // 하네스 전용, 기본 끔(TSUN_OPTIONS_OFF), 앱은 넘기지 않음. 끄면 셰이더 글자·균일변수·텍스처가 이 손잡이가 없던 트리와 같음.
}
/** H 품질에서 구름 패스가 쓰는 텍스처 수(하네스 측정: 거시 A|B 합치기 · 깊이 판 제거 뒤에도 17) — 기기 MAX_TEXTURE_IMAGE_UNITS 가 이보다 작으면 M 으로 낮춤. */
export const HIGH_QUALITY_MIN_UNITS = 17;
/** 시간 업스케일 누적 — 새 표본 무게(`cloudAccum`). 0.25 ≈ 최근 표본 ~7 개 평균. */
export const CLOUD_ACCUM_DEFAULT = 0.25;
/** 샌드박스 수동 노출의 기준값(EV 0): 해 30° 맑은 하늘의 표 노출. 사용자는 EV 로 위아래로 조절. */
export const MANUAL_EXPOSURE_BASE = 7.2;
/**
 * 땅 알갱이(실험, 기본 끔): 볼륨 합성에서 땅 · 건물 판을 구름 해상도 칸(1/resolutionScale 화소)마다 확률적 위치 하나에서 읽어,
 * 구름과 같은 크기 · 같은 흩어짐으로 그립니다(재질 무늬가 아니라 표본 방식). 1 = 켬(위치 표본). 햇빛 · 하늘빛 몫을 흔드는 안(B)은 화면에 고정된 알갱이가 눈에 띄어 뺐음.
 * 칸 안 표본 자리는 화면 칸에 고정(시간에 따라 안 바뀜) — 땅은 이력 버퍼가 없어 바꾸면 끓습니다.
 */
export { GROUND_GRAIN_GLSL } from './volumetricShaders';
export const DEFAULT_VOLUMETRIC_OPTIONS: VolumetricOptions = { weatherPeriod: 16, weatherRamp: 2, shadowMinSunDeg: 12, bufferType: 'half', frame: 'local', shadowMaxFar: null, atmosphereShadow: true, temporalUpscale: true, shadowTemporal: true, sunMarch: [6, 250, 1.6], genus: false, celestial: true, weatherLod: null, accurateSunBelowDeg: null, maxRayKm: 100, coverRemap: true, flow: false, flowDensity: true, flowUv: false, flowN: 64, flowSteps: 20, flowHours: 0.5, flowVrms: 2, flowPsiEvery: 2, flowQMode: 0, flowQN: 128, flowQH: 0.5, flowS90: 0, flowCamCell: false, physics: false, physicsIce: false, physicsRenderComp: true, iceHalo: false, icePowderOff: false, debugLightFloors: null, diffuse: 0, skeleton: 0, skeletonTiltScale: 1, profileBase: null, macro: 0, macroN: 128, macroGrad: false, morph: false, billow: false, cells: true, edgeRough: EDGE_ROUGH_DEFAULT, cloudLight: 'physical', farSun: true, cloudAirShade: true, moonLight: true, refineOnHit: 0, sunLowpass: 0, erodeCentered: 0, erodePixelAngleDeg: null, jitterMode: 0, debugDensityMul: 1, cloudAccum: CLOUD_ACCUM_DEFAULT, cloudDebugView: 0, cloudDiffuse3d: 0, debugSunTopN: null, legacySun: 'auto', legacySunLite: 'auto', sunBake: false, distBake: false, clampInscatter: false, irradianceLogMu: false, keepIceShaderLoaded: false, primaryStepScale: 1, cloudEngine: 'custom', gpuWeatherTile: 'auto', ...TSUN_OPTIONS_OFF };

/** 자체 2패스 볼륨 구름 엔진 전용 확장 물리 효과 제어 옵션. */
export interface CustomCloudFxOptions {
  /** 구름 틈 빛내림(God Rays): 'auto'(저고도·조각구름 자동) 또는 0..2 수동 세기. */
  godRays?: number | 'auto';
  /** 구름 아래 비기둥/미류운(Rain Shafts/Virga): 'auto'(ns/cb/파동장 자동) 또는 0..2 수동 세기. */
  rainShafts?: number | 'auto';
  /** 계곡 운해(Sea of Clouds) 세기 (0..1.5, 기본 0). */
  seaOfClouds?: number;
  /** 계곡 운해 상단 고도 (m, 기본 450). */
  seaOfCloudsCeilingM?: number;
  /** 산악 지형성 모자구름(Orographic Cap) 세기 (0..1.5, 기본 0). */
  orographicCap?: number;
  /** 산악 모자구름 응결 두께 (m, 기본 320). */
  orographicCapThickM?: number;
  /** 일중 대류 위상: 'auto'(태양시 오후 15시 정점) 또는 0..1 수동 위상. */
  convectionPhase?: number | 'auto';
  /** 적란운(cb) 층 존재 시 구름 내부 번개 자동 발현 여부 (기본 true). */
  lightningAuto?: boolean;
}

export interface LightningTriggerOptions {
  azimuthDeg?: number;
  distanceKm?: number;
  altitudeM?: number;
  intensity?: number;
  radiusM?: number;
}

export interface VolumetricScene {
  camera: Camera;
  setPreset(p: VolumetricPreset): void;
  /** 일반 장면 입력(§126). setPreset 은 이것의 얇은 포장입니다. 날씨 텍스처를 만들므로(캐시에 없으면) 층이 바뀔 때만 부릅니다. */
  setScene(input: VolumetricSceneInput): void;
  /**
   * §127 setScene 의 비동기판 — 날씨를 잘라 만드는 동안 이전 장면을 계속 그립니다(폰에서 JS 를 1초 넘게 막지 않게).
   * 더 새 setScene/setSceneAsync 가 오면 버려지고 false. isFast 가 참이면 드래그 중 S=128 초고속 모드로 생성합니다.
   */
  setSceneAsync(input: VolumetricSceneInput, isFast?: boolean, sliceMs?: number, onProgress?: (frac: number) => void, gen?: number): Promise<boolean>;
  /** 해당 장면의 날씨·파동 텍스처가 이미 캐시에 있어 0ms 동기 전환 가능한지 확인합니다. */
  hasCachedScene?(input: VolumetricSceneInput, isFast?: boolean): boolean;
  /** 날짜/날씨 변경 시 하루치 여러 시간대(24h)의 날씨·파동 텍스처를 미리 구워 캐시에 적재합니다. */
  prewarmScenesAsync?(
    inputs: VolumetricSceneInput[],
    shouldAbort?: () => boolean,
    onProgress?: (done: number, total: number, bucketFrac?: number) => void,
    shouldPause?: () => boolean,
    /** 끄는(상호작용) 동안에도 굽기 — 조각을 PREWARM_SLICE_MS.interacting 으로 짧게. 기본 거짓(예전처럼 멈춤). */
    allowWhileInteracting?: boolean,
  ): Promise<number>;
  /** 진행 중인 setSceneAsync 생성을 즉시 취소합니다(슬라이더 조작 완료 직후 등). */
  cancelAsync?(): void;
  /** 분할 셰이더 컴파일: 패스 재컴파일 시 프레임당 1개만 링크하고 완료 전에는 이전 텍스처를 유지합니다. */
  setStaggeredCompile?(enabled: boolean): void;
  /** 볼륨 합성기 내부 패스 셰이더를 프레임당 maxPerFrame 개씩 미리 링크합니다. */
  precompileStep?(maxPerFrame?: number): { compiled: number; remaining: number; done: boolean };
  /** 시선 및 고도만 바꿉니다(매 프레임 싸게). */
  /** offsetYFrac: 화면 중심을 세로로 옮긴 몫(three 카메라 setViewOffset 과 같은 값, −0.45~0.45). 하늘 화면 카메라와 맞춰야 구름·해/달 빛이 겹침. */
  setView(az: number, el: number, fov: number, altitudeM?: number, rollDeg?: number, offsetYFrac?: number): void;
  /** 지금 장면 입력 · 옵션 · 시선을 볼륨 하네스 작업(jobs.json 한 항목) JSON 으로 — 폰 화면 재현용(개발 패널 '장면 내보내기'). 장면이 없으면 null. */
  exportJob(): string | null;
  /**
   * 눈이 장면 원점(관측 위치)에서 가로로 떨어진 거리(m, 북 · 동) — 연속 이동 조이스틱이 눈을 옮기는 동안 구름 · 대기 카메라도 같이 옮깁니다.
   * 장면(구름 층)은 원점 기준 그대로라, 눈이 가면 구름이 그만큼 시차로 움직입니다. 값이 같으면 아무것도 안 합니다.
   */
  setEyeOffset?(northM: number, eastM: number): void;
  /** 시각만 바꿉니다(해 방향·노출·바람 드리프트). driftSec 는 §155 바람 드리프트 시각(초), 없으면 date. */
  setDate(date: Date, driftSec?: number): void;
  /** 2D 베이스 타일 재생성 없이 연속 보간된 층 높이·두께·밀도·연무·거시 격자 키프레임을 부드럽게 갱신합니다. */
  updateContinuousScene?(input: VolumetricSceneInput): void;
  /** 도시 불빛 세기 0~1(광공해 설정: 6.5 등급 0 ~ 3 등급 1). 매 프레임 불러도 됨(값이 같으면 아무것도 안 함). */
  setCityLight(v: number): void;
  /** 개발자 튜닝 노출 배율(기본 1.0). 매 프레임 불러도 됨(값이 같으면 아무것도 안 함). */
  setExposureScale(s: number): void;
  /** 지금 화면 노출이 표 노출(해 고도) 대비 몇 배인지(EV · ISO · 셔터 배율 × 측광 이득). 해 원반 밝기를 같은 노출 단위로 맞추는 데 씀. */
  exposureRel(): number;
  /** 볼륨 하늘이 현재 지형·3D 건물에 적용 중인 경계층 연무 + 저층 구름/비안개(ns·st·구름 속) 수평 소광 계수(km⁻¹). LAYER_MID 의 불빛·불빛건물에 그대로 동기화. */
  surfaceFogExtinctionKm?(): number;
  /** 땅 구름 그림자 지도를 GPU(매크로 운량장)에서 구워 돌려줍니다. 매크로가 없으면 null. CPU 지도와 같은 규약. */
  /** 채도 보존형 톤(기본 0): 컴포저 톤맵에 색도 복원을 섞는 강도 0~1(해 15→35° 에서 서서히 꺼짐). 지면 DISP_TONE_CHROMA 와 같은 식. */
  setToneChroma?(strength: number): void; setHazeDiag?(mode: number): void; setGroundBounceScale?(scale: number): void; setSolarSlope?(strength: number, sunAltDeg: number, sunAzDeg: number): void; setTerrainWave?(on: boolean): void; // setHazeDiag: 해질녘 번짐 진단(0 끔, 1~6 항 끄기, 7 NaN 표시, 8 지형 판정 표시) · setGroundBounceScale: 구름 밑면 지표 반사광 배율(평균 알베도/0.14, 1=옛 동작)
  renderGroundCloudShadow?(p: { tau: [number, number, number]; layerKm: [number, number, number]; sunAzDeg: number; sunAltDeg: number; halfM: number }): Texture | null;
  /** 하늘·구름이 읽는 Bruneton 대기 LUT(지형 공기원근이 같은 표를 읽도록). 아직 안 만들어졌으면 null. */
  atmosphereLuts?(): { transmittance: Texture; irradiance: Texture; scattering: Texture; singleMie: Texture; earthRadiusM: number; atmosTopM: number } | null;
  /** 실제 볼륨 구름(광학두께 τ · 원거리 가림)과 안개(시정 소광)를 통과해 지표·건물에 닿는 연속 직달/구름/확산 투과율(0~1). */
  surfaceSunTransmittance?(): { direct: number; cloudDirect?: number; diffuse: number };
  /** 장노출 시 지형·건물 도시광 과노출 억제 배율(pow(gain, 0.65)/gain). */
  setCityTerrainExpScale?(s: number): void;
  /** 장노출 다중 스텝 누적 중 16프레임 TAA 잔상 고정(temporalUpscale)을 잠시 끄고 매 스텝 구름 이동을 즉시 반영합니다. */
  setAccumulating?(active: boolean): void;
  /** 밤 불빛 지도(cityLightMap.ts). 있으면 도시 쪽 지평선·도심 위 구름만 더 밝게. null 이면 고르게. */
  setCityMap(m: NightLights | null): void;
  /**
   * 화면 대신 텍스처로 그립니다(§126.7 — 하늘 화면 합성기가 하늘 층으로 씁니다). 반환 텍스처는 다음 호출까지 유효.
   * rgb 는 톤매핑 뒤 **선형** 색(하늘 + 구름 — 화면에 낼 때 sRGB 로 부호화해야 함, §127: §126.8 은 이것을 빠뜨려
   * 하늘 화면이 어둡고 채도가 높았음), **알파는 구름 불투명도**(1 − 투과율) — 합성기가 천체를 구름 뒤로 보내고
   * 지형 앞 구름을 다시 얹는 데 씁니다. 지형 거리 판을 넘겼으면 지형 화소의 하늘은 검게(지형 앞 구름만) 그립니다.
   */
  renderToTexture(deltaSec: number): Texture | null;
  getLastOutputTexture?(): Texture | null;
  /** 구름 셰이더를 기다리며 구름 없는 하늘을 그리는 중(웹 첫 실행). */
  cloudsWaiting?(): boolean;
  /** 자체 엔진 MRT 1번 출력: (frontDistKm, transmittance, opticalDepthProxy, hitValid). */
  getCloudDepthTexture?(): Texture | null;
  /** 자체 엔진 전용 +@ 볼륨 물리 효과(빛내림·비기둥·운해·모자구름·대류 위상·번개 자동화) 설정. */
  setCustomCloudFx?(fx: Partial<CustomCloudFxOptions>): void;
  /** 구름 내부 3D 번개 점광원 산란을 즉시 발현시킵니다. */
  triggerLightning?(opts?: LightningTriggerOptions): void;
  /** 타임라인 스크럽 중 60fps 고속 수렴 모드 활성화/해제 (FBO 재할당 없음). */
  setScrubbing?(active: boolean): void;
  /**
   * §127 지형 거리 판(SceneComposer.terrainDistanceTexture, 원해상도·log2 거리 부호화). 주면 구름 행진이 지형에서
   * 멈춰 산 뒤 구름이 사라지고, 지형 화소의 하늘을 검게 남깁니다. **같은 프레임**의 판이어야 시선을 돌릴 때 능선이
   * 밀리지 않습니다(SceneComposer.prepareTerrainDistance 를 먼저 부름). null 이면 지형을 모름(예전처럼 구름은 늘 지형 뒤).
   * lit(§129, SceneComposer.terrainLitTexture — 알베도·햇빛 몫)을 주면 지형 화소를 검게 비우는 대신 legacy 의 해·하늘 조도와
   * 대기 원근으로 칠하고 알파 1 로 냅니다(합성기의 지형 앞 덮기가 지형을 통째로 바꿈).
   */
  setTerrainDistance(tex: Texture | null, lit?: Texture | null, sunRidge?: Texture | null, seaSlopeVar?: number, lit2?: Texture | null): void;
  /** DEM 패치 하나를 기상 PDE · 성장 PDE · 원거리 일사에 한 번에 연결(같은 패치·serial 이면 건너뜀). null 이면 지형 항 비활성. */
  setTerrainDemPatch?(patch: { texture: Texture; observerU: number; observerV: number; tileSpanM: number; blockTiles: number } | null, serial: number): void;
  setWaterWind?(dirEast?: number, dirNorth?: number, speedMs?: number, phaseSec?: number): void;
  /** 마지막으로 그린 장면의 해 고도(°)와 쓴 노출 — 시험 화면 표시용. */
  lastScene(): { sunAltDeg: number; exposure: number } | null;
  /** 품질 단계를 겁니다. 구름 해상도 배율은 바꾸지 않습니다(§169 — 해상도는 setResolutionScale 몫). */
  setQuality(q: VolumetricQuality): void;
  /** 상호작용 중(드래그/줌) 레이마칭 보폭·2차 해 행진을 낮춰 응답성을 높이고, 떼면 원복합니다. */
  setInteracting?(active: boolean, deferFarSun?: boolean): void;
  /** GPU 안전장치 단계(0 정상 · 1 경고 · 2 비상) — 유니폼/걸음 수만 낮춰 셰이더 재컴파일 없이 GPU 타임아웃을 방지합니다. */
  setGpuGuardLevel?(level: 0 | 1 | 2): void;
  /** 표본 누적(`cloudAccum`) 토글(다듬기 전용) · 카메라 회전 잔상 억제 모션(0..1). */
  setCloudAccumActive(on: boolean): void;
  setCamMotion?(motion: number): void;
  /** 땅 알갱이(실험): 0 끔(점묘 무늬), 1 위치 표본(A), 2 + 빛 표본(B). `GROUND_GRAIN_GLSL` 참고. */
  setGroundGrain(mode: number): void;
  /** 노출 방식. 'metered' 화면 평균 휘도 측광(기본) · 'table' 해 고도 표만 · 'manual' 고정(ev 는 MANUAL_EXPOSURE_BASE 기준 EV). */
  setExposureMode(mode: 'metered' | 'table' | 'manual', ev?: number): void;
  setResolutionScale(s: number): void;
  /** §169 지금 실제로 쓰는 구름 해상도 배율(legacy resolutionScale) — 성능 표시용. */
  resolutionScale(): number;
  /** 손잡이를 바꾸고 지금 장면에 다시 겁니다. */
  /** 옵션을 바꿉니다. reapply=false 면 장면을 다시 걸지 않습니다(호출자가 setSceneAsync 로 다시 만듦 — §130 흐름 날씨는 동기로 만들면 수 초 멈춤). */
  setOptions(o: Partial<VolumetricOptions>, reapply?: boolean): void;
  render(deltaSec: number): void;
  setSize(width: number, height: number): void;
  dispose(): void;
  /** 마지막 날씨 텍스처 생성 시간(ms). */
  weatherMs(): number;
  /** §131 진단: 흐름 핵의 왜곡 s90·실제 의사시간(h), 카메라 칸 오프셋(km) — 흐름이 꺼졌으면 null 들 */
  flowInfo(): { s90: number | null; hoursUsed: number | null; camKm: [number, number] | null };
  /** 파동 합성 장 진단(굽는 시간·문턱·잰 운량) — 꺼져 있으면 null */
  waveInfo(): Record<string, number> | null;
  /** 먼 거리 햇빛 가림 진단 */
  farInfo(): Record<string, number> | null;
  /** 구름 아래 공기 그늘 비율(0~1) */
  airShade(): number;
  cityInfo(): { artCd: number; baseCd: number; adaptCd: number; timeF: number } | null;
  /** §136 진단: 마지막 장면의 층별 물리 값(β·τ·얼음·무리·가루) — 물리가 꺼져 있으면 null */
  physicsInfo(): (LayerPhysics | null)[] | null;
  /**
   * §179 T_sun 아틀라스를 겁니다(하네스 전용 — 구축기 WP2 의 출력, 형식은 cloudTsun.ts TsunAtlas). null 이면 '아틀라스 없음'(gTsunOn 0 = C0ps 빛).
   * 옵션(tsunN·tsunRangeKm·archLight)·지금 장면(tsunSceneSerial)과 안 맞으면 throw. 텍스처는 부른 쪽이 소유(dispose 하지 않음). applyScene 은 아틀라스를 버림.
   */
  setTsunAtlas(atlas: TsunAtlas | null): void;
  /** §179 지금 장면 번호 — applyScene 마다 1 씩 오름. 아틀라스는 이 값을 sceneSerial 로 들고 와야 함. */
  tsunSceneSerial(): number;
  /** §179 T_sun 상태(하네스 meta·렌더 전 확인용). */
  tsunInfo(): TsunInfo;
  /**
   * §179 하네스 구축(tools/genus-ruler/tsun/tsun-build.ts)이 받을 입력 — 지금 장면의 종류 틀·해·레인·거시 격자. 종류 장면이 아니면 null.
   * (§179 검토 반영 회귀 1: 처음 판의 자동 동기 구축 setTsunFixture 는 앱 묶음에 구축기를 실었음(+51 KB 축소 [measured]) — 하네스로 옮김.)
   */
  tsunBuildInput(): TsunBuildInput | null;
  /** 진단용 — 하네스에서만 씁니다. */
  /** cloudPass: 하네스가 구름 패스 결과만 읽을 때 사용. */
  debug: { clouds: NativeCloudState; toneMapping: ToneMappingEffect; cloudPass: { readonly texture: import('three').Texture } };
  /** §128 대기 표가 파장 15개(분광 휘도)인지 — false 면 legacy 3파장. */
  readonly spectral: boolean;
}

/** §179 T_sun 상태(tsunInfo) — injected = 글자가 들어감(tsun 1 · 해 ≤ shadowMinSunDeg), atlasValid = gTsunOn 1. */
export interface TsunInfo {
  enabled: boolean; injected: boolean; arch: boolean; belowShadow: boolean | null; atlasValid: boolean; reason: string | null;
  /** §179 WP6·WP8 기준 팔(0 · 1 REF_v2 · 2 REF_val)·진단(0 · 1 D-1) — injected 는 T 팔 또는 REF 팔의 글자가 들어간 상태. */
  ref: number; debug: number;
  archW: number; samplers: { count: number; limit: number; limitKnown: boolean } | null; sceneSerial: number;
  atlasMeta: TsunAtlas['meta'] | null;
}

export const bandOfInput = (L: VolumetricLayerInput): MacroBand => L.band ?? (L.baseKm >= 7 ? 'high' : L.baseKm >= 2 ? 'mid' : 'low');

const macroTileCover = (pts: MacroRingPoint[] | undefined, cover: number, nextPts?: MacroRingPoint[], envCover?: number) => {
  if (envCover != null && envCover > 0) return Math.max(cover, envCover);
  const calc = (arr: MacroRingPoint[] | undefined) => {
    if (!arr || arr.length < 12) return cover;
    const pick = (maxKm: number, q: number) => {
      const v = arr.filter(x => x.distance <= maxKm).map(x => Math.min(1, Math.max(0, x.cover))).sort((a, b) => a - b);
      return v.length < 6 ? 0 : v[Math.min(v.length - 1, Math.floor(v.length * q))];
    };
    return Math.max(cover, pick(150, 0.75), pick(400, 0.9));
  };
  return Math.max(calc(pts), nextPts ? calc(nextPts) : 0);
};

/** 파동 장 캐시 키 — tauTarget 은 굽기에 안 쓰므로 뺌(일사가 바뀌어도 다시 굽지 않음). */
export function waveKey(wp: WaveParams): string { return JSON.stringify({ ...wp, tauTarget: undefined }); }

export function weatherPlanForOptions(opt: VolumetricOptions, p: VolumetricSceneInput, isFast = false) {
  const S = isFast ? 128 : 256;
  const quantStep = isFast ? 0.05 : 0.01;
  const quantCover = (c: number) => Math.round(Math.max(0, Math.min(1, c)) / quantStep) * quantStep;
  const inputs = p.layers.slice(0, 4).map(L => {
    const b = bandOfInput(L);
    return opt.macro > 0 && p.macro ? { ...L, cover: macroTileCover(p.macro[b], L.cover, p.macroNext?.[b], p.tileCoverEnvelope?.[b]) } : L;
  });
  const useFlow = opt.flow && opt.genus;
  const useMorph = opt.morph && opt.genus && !useFlow && !opt.skeleton;
  const gl0: (GenusLayer | null)[] = inputs.map((L, i) => {
    if (!L.genus || !(L.cover > 0)) return null;
    const qc = quantCover(L.cover);
    if (useMorph && bandOfInput(L) === 'low' && L.genus !== 'cb' && L.genus !== 'cbanvil') {
      const above = inputs.slice(i + 1).find(o => o.baseKm > L.baseKm);
      const m = morphParamsOf({ ...L.opts, baseKm: L.baseKm, thicknessM: L.thicknessM ?? GENUS[L.genus].height, shearDzKm: Math.max(0.5, (above?.baseKm ?? L.baseKm + 3) - L.baseKm) }, p.thermo ?? null);
      return { genus: L.genus, cover: opt.coverRemap ? morphCoverIn(m, qc) : qc, opts: { ...L.opts, ...morphShapeOpts(m), morph: m } };
    }
    if (!useFlow) return { genus: L.genus, cover: opt.coverRemap ? genusCoverIn(L.genus, qc) : qc, opts: L.opts };
    const above = inputs.slice(i + 1).find(o => o.baseKm > L.baseKm);
    const shearDzKm = L.opts?.shearDzKm ?? Math.max(0.5, (above?.baseKm ?? L.baseKm + 3) - L.baseKm);
    const merged = mergeFlowOpts({ genus: L.genus, cover: flowCoverIn(L.genus, qc), opts: { ...L.opts, shearDzKm } });
    const origCover = quantCover(p.layers[i]?.cover ?? L.cover);
    const rawCarve = (merged.opts as { flowCarve?: number } | undefined)?.flowCarve;
    if (typeof rawCarve === 'number' && rawCarve > 0) {
      const tCarve = Math.max(0, Math.min(1, (origCover - 0.55) / 0.41));
      const carveScale = 1 - tCarve * tCarve * (3 - 2 * tCarve);
      merged.opts = { ...merged.opts, flowCarve: Math.round(rawCarve * carveScale * 100) / 100 };
    }
    if (L.genus !== 'ci') {
      const tFl = Math.max(0, Math.min(1, (origCover - 0.55) / 0.41));
      const autoFl = Math.round(tFl * tFl * (3 - 2 * tFl) * 0.36 * 20) / 20;
      const curFl = (merged.opts as { flowFloor?: number } | undefined)?.flowFloor ?? 0;
      if (autoFl > curFl) merged.opts = { ...merged.opts, flowFloor: autoFl };
    }
    return merged;
  });
  const gl: (GenusLayer | null)[] = gl0.map((g, i) => (g ? { ...g, visCover: p.layers[i]?.cover } : null));
  const skel = opt.genus ? opt.skeleton : 0;
  if (skel && useFlow) throw new Error('volumetricScene: skeleton 과 flow 는 함께 쓸 수 없습니다');
  if (skel) {
    for (let i = 0; i < gl.length; i++) {
      const G = gl[i], L = inputs[i];
      if (!G || !(G.genus === 'cu' || G.genus === 'cg' || G.genus === 'sc')) continue;
      const genus = G.genus as SkeletonGenus;
      const sk = skeletonOf({ genus, cover: quantCover(L.cover), baseKm: L.baseKm, thicknessM: L.thicknessM }, p.thermo ?? null, GENUS_TILE_KM, G.opts?.seed ?? 7 + i * 1000, { vary: skel === 4, k4: skel === 5, k5: skel === 6 });
      gl[i] = skel === 1
        ? { ...G, opts: { ...G.opts, skelGeom: { baseM: sk.baseM, heightM: sk.heightM } } }
        : { genus, cover: quantCover(L.cover), opts: { ...G.opts, skeleton: sk, ...(genus === 'sc' ? { mode: 3, domePow: 0.5 } : {}) } };
    }
  }
  const useGenus = opt.genus && gl.some(Boolean);
  const plain = useGenus ? inputs.map((L, i) => (gl[i] ? 0 : quantCover(L.cover))) : [0, 1, 2, 3].map(i => inputs[i]?.cover ?? 0);
  const flow: FlowSceneParams | null = useFlow ? planFlowScene(gl, { n: opt.flowN, steps: opt.flowSteps, hours: opt.flowHours, vrms: opt.flowVrms, psiEvery: opt.flowPsiEvery, qMode: opt.flowQMode, qN: opt.flowQN, qH: opt.flowQH, s90: opt.flowS90 }) : null;
  const glForKey = gl.map((g, i) => {
    if (!g || !g.opts) return g;
    if (i === 0 && (g.opts as { wave?: unknown }).wave) return { waveChannel: true };
    const {
      beamTransmittance: _bt,
      beamTop: _btop,
      sunGap: _sg,
      macroGradX: _gx,
      macroGradY: _gy,
      wave: _wv,
      billow: _bl,
      skelGeom: _sk,
      densityScale: _ds,
      ao: _ao,
      thru: _th,
      base: _bs,
      top: _tp,
      edge: _ed,
      spectralSigmaKm: _ssk,
      flowLifeSec: _fls,
      haloWeight: _hw,
      powderWeight: _pw,
      effectiveG: _eg,
      tileGenus: _tg,
      flowCoreWindU: _fcu,
      flowCoreWindV: _fcv,
      flowCoreAniso: _fca,
      flowMode: _fm,
      flowTop: _ft,
      flowEdge: _fe,
      flowTilt: _fti,
      densPow: _fd,
      flowErode: _fer,
      flowCarve: _fc,
      flowGrain: _fg,
      flowWisp: _fw,
      flowFloor: _ffl,
      ...restOpts
    } = g.opts as Record<string, unknown>;
    if (useFlow) delete restOpts.spacingKm;
    const keyGenus = (typeof _tg === 'string' && _tg ? _tg : g.genus) as GenusKey;
    return { genus: keyGenus, cover: g.cover, opts: restOpts };
  });
  const flowNeeded = !!flow && gl.some((g, i) => !!g && g.cover > 0 && !(i === 0 && (g.opts as { wave?: unknown }).wave) && ((g.opts?.flow ?? 0) > 0));
  const hasFlowCore = !!flow && gl.some((g, i) => !!g && g.cover > 0 && !(i === 0 && (g.opts as { wave?: unknown }).wave) && ((g.opts?.flow ?? 0) > 0) && !((g.opts?.flowLaminar ?? 0) > 0));
  const texFlow = flowNeeded ? flow : null;
  const key = JSON.stringify([useGenus, glForKey, plain, useGenus ? (texFlow ? (hasFlowCore ? ['flow', texFlow] : 'laminar') : 0) : [opt.weatherPeriod, opt.weatherRamp], S]);
  return { inputs, gl, useGenus, plain, key, flow: texFlow, S };
}
export type WeatherPlan = ReturnType<typeof weatherPlanForOptions>;

export async function getOrBakeWeatherCpu(
  plan: WeatherPlan,
  opt: VolumetricOptions,
  sliceFn: () => number,
  cancelled: () => boolean,
  isFast = false,
  isPaused?: () => boolean,
  onProgress?: (f: number) => void,
  gen?: number,
): Promise<WeatherCpuEntry | null> {
  if (cancelled() || isNativeBakeGenStale('weather', gen)) return null;
  const hit = sharedWeatherCpuCache.get(plan.key);
  if (hit) {
    touchWeatherCpuCache(plan.key, hit);
    onProgress?.(1);
    return hit;
  }
  const existing = sharedWeatherInflight.get(plan.key);
  if (existing) {
    const res = await existing;
    if (cancelled() || isNativeBakeGenStale('weather', gen)) return null;
    if (res) { onProgress?.(1); return res; }
  }
  if (cancelled() || isNativeBakeGenStale('weather', gen)) return null;
  const disk = await readWeatherDiskCache(plan.key);
  if (cancelled() || isNativeBakeGenStale('weather', gen)) return null;
  if (disk) {
    touchWeatherCpuCache(plan.key, disk);
    perfMark('구름굽기:날씨 디스크캐시 복원', { S: disk.S });
    onProgress?.(1);
    return disk;
  }
  if (cancelled() || isNativeBakeGenStale('weather', gen)) return null;
  const pr = (async (): Promise<WeatherCpuEntry | null> => {
    try {
      if (cancelled() || isNativeBakeGenStale('weather', gen)) return null;
      const tex = plan.useGenus
        ? await makeGenusWeatherAsync(plan.gl, plan.S, GENUS_TILE_KM, 7, plan.plain, sliceFn, cancelled, plan.flow, 0, isPaused, onProgress, gen)
        : makeWeather(plan.plain, opt);
      if (!tex) return null;
      const entry = textureToWeatherCpuEntry(tex);
      tex.dispose();
      touchWeatherCpuCache(plan.key, entry);
      if (!isFast && plan.S >= 256) void writeWeatherDiskCache(plan.key, entry);
      return entry;
    } catch {
      return null;
    }
  })();
  sharedWeatherInflight.set(plan.key, pr);
  try {
    return await pr;
  } finally {
    sharedWeatherInflight.delete(plan.key);
  }
}

export async function getOrBakeWaveCpu(
  wp: WaveParams,
  wKey: string,
  sliceFn: () => number,
  cancelled: () => boolean,
  isFast = false,
  isPaused?: () => boolean,
  gen?: number,
): Promise<WaveCpuEntry | null> {
  if (cancelled() || isNativeBakeGenStale('wave', gen)) return null;
  const hit = sharedWaveCpuCache.get(wKey);
  if (hit) {
    touchWaveCpuCache(wKey, hit);
    return hit;
  }
  const existing = sharedWaveInflight.get(wKey);
  if (existing) {
    const res = await existing;
    if (cancelled() || isNativeBakeGenStale('wave', gen)) return null;
    if (res) return res;
  }
  if (cancelled() || isNativeBakeGenStale('wave', gen)) return null;
  const disk = await readWaveDiskCache(wKey);
  if (cancelled() || isNativeBakeGenStale('wave', gen)) return null;
  if (disk) {
    touchWaveCpuCache(wKey, disk);
    perfMark('구름굽기:파동장 디스크캐시 복원', { n: disk.n, nz: disk.nz });
    return disk;
  }
  if (cancelled() || isNativeBakeGenStale('wave', gen)) return null;
  const pr = (async (): Promise<WaveCpuEntry | null> => {
    try {
      if (cancelled() || isNativeBakeGenStale('wave', gen)) return null;
      const field = await bakeWaveFieldAsync(wp, cancelled, sliceFn, 0, isPaused, gen);
      if (!field) return null;
      const entry = waveFieldToCpuEntry(field);
      field.tex.dispose();
      touchWaveCpuCache(wKey, entry);
      if (!isFast) void writeWaveDiskCache(wKey, entry);
      return entry;
    } catch {
      return null;
    }
  })();
  sharedWaveInflight.set(wKey, pr);
  try {
    return await pr;
  } finally {
    sharedWaveInflight.delete(wKey);
  }
}

/** 현재 옵션·장면 계획에서 GPU FBO 2D 날씨 타일 합성을 사용할지 판별합니다(특수 CPU 바이트 의존 모드는 자동 폴백). */
export function shouldUseGpuWeatherTile(opt: VolumetricOptions, plan: WeatherPlan): boolean {
  const want = opt.gpuWeatherTile === true || (opt.gpuWeatherTile === 'auto' && opt.cloudEngine === 'custom');
  if (!want) return false;
  if (opt.skeleton || opt.morph) return false;
  if (plan.flow && opt.flowCamCell) return false;
  if (opt.tsun === 1 || opt.tsunRef !== 0) return false;
  return true;
}

/**
 * createVolumetricScene 이 GL/노이즈/LUT 를 준비하는 동안 백그라운드 스레드 풀(C++)과 디스크 캐시로
 * 첫 장면의 날씨 텍스처 · 3D 파동장을 미리 구워 공용 CPU 캐시에 올려둡니다.
 */
export async function prewarmVolumetricBake(
  p: VolumetricSceneInput,
  options: Partial<VolumetricOptions> = {},
  isFast = false,
): Promise<void> {
  const opt: VolumetricOptions = { ...DEFAULT_VOLUMETRIC_OPTIONS, ...options };
  const plan = weatherPlanForOptions(opt, p, isFast);
  const wp = (plan.gl?.[0]?.opts as { wave?: WaveParams } | undefined)?.wave;
  const gen = nextNativeBakeGen(['weather', 'wave']);
  const tasks: Promise<unknown>[] = [];
  if (!shouldUseGpuWeatherTile(opt, plan)) {
    tasks.push(getOrBakeWeatherCpu(plan, opt, () => PREWARM_SLICE_MS_STARTUP, () => isNativeBakeGenStale('weather', gen), isFast, undefined, undefined, gen));
  }
  if (wp) {
    const wKey = waveKey(wp);
    tasks.push(getOrBakeWaveCpu(wp, wKey, () => PREWARM_SLICE_MS_STARTUP, () => isNativeBakeGenStale('wave', gen), isFast, undefined, gen));
  }
  if (tasks.length > 0) await Promise.all(tasks);
}

/** 분해(2026-12-09): 단계 파일에서 모듈 수준 `illuminanceTable` 을 바꾸기 위한 setter(가져온 바인딩은 대입 불가). */
export function setIlluminanceTable(v: IlluminanceTable | null): void { illuminanceTable = v; }
