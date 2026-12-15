/**
 * volumetricSceneSetup.ts — createVolumetricScene 의 한 덩어리: 효과 · 대기 · 조명 · 빛 마칭 · 먼 해 · 파동장 · 틴 · 굽기.
 *
 * volumetricScene.ts 의 createVolumetricScene 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 여러 단계에 걸쳐 바뀌는 `let` 상태는 `st` 객체의
 * 속성으로 바뀌었고(`x` → `st.x`), 그 밖의 이름은 앞 단계가 돌려준 `c` 에서 받습니다. 그림 고정 시험: tools/audit/golden-volsky.js.
 */
import { ClampToEdgeWrapping, Texture, Data3DTexture, DataTexture, HalfFloatType, LinearFilter, Matrix4, PerspectiveCamera, RedFormat, RepeatWrapping, Scene, Uniform, Vector2, Vector3, Vector4 } from 'three';
import { EffectPass } from 'postprocessing';
import { type CityLightField, type NightLights } from '../../utils/buildings/cityLightMap';
import { AerialPerspectiveEffect } from '@takram/three-atmosphere';
import { CloudsEffect } from '@takram/three-clouds';
import { radians } from '@takram/three-geospatial';
import { sharedWaveCpuCache, touchWaveCpuCache, WAVE_CACHE_SIZE, waveCpuEntryToField, waveFieldToCpuEntry, writeWaveDiskCache, type MacroBand } from './volumetricCache';
import { patchAerialAtmosphereEffect, patchCloudsDepthAndLod, patchCloudsHazeAndCity, patchCloudsNanAndAccum, patchShadowPassNan } from './volumetricShaders';
import { renderAtmosphere } from './spectralAtmosphere';
import { patchSunMarchLite, patchSunBake, setGenusDebugView, setGenusDiff3D, setGenusLight, setTakramSunLite, patchMultiScatterCache, patchGenusShader, setGenusDiffuse, setGenusPhysics, setGrainKnobs, setLightingFix, withDeferredVariantRefresh } from './cloudGenusShaders';
import { type GenusLayer, GENUS } from './cloudGenus';
import { buildFarCoverGrids, buildFarSunMap, buildFarSunMapAsync, patchFarSunShader, setFarSunUniforms, type FarCoverGrids, type FarSunMap } from './farSun';
import { patchCellShader } from './cloudCells';
import { HAZE_SCALE_HEIGHT_KM } from '../../utils/weather/sunVisibility';
import { glCallDelta } from '../../utils/perf/glCallStats';
import { patchEdgeShader, setEdgePixelRad, setEdgeRough } from './cloudEdge';
import { patchBillowShader } from './cloudBillow';
import { patchWaveShader, type WaveField } from './cloudWave';
import { applyLightingFixAerial, applyLightingFixCloudsVertex, type LightingFixFlags } from './lightingFix';
import { validateTsunOptions, type TsunAtlas } from './cloudTsun';
import { type LayerPhysics } from './cloudPhysics';
import { patchFlowShader } from './cloudFlowShader';
import { patchMacroShader, updateMacroPairTexture } from './macroShader';
import { createGpuWeatherSim } from './gpuWeatherSim';
import { createGpuWeatherTile } from './gpuWeatherTile';
import { createGpuFarSun } from './gpuFarSun';
import { createGpuCloudGrowthSim } from './gpuCloudGrowthSim';
import { createCustomCloudPass } from './customCloudPass';
import { type MacroField, type MacroSample, type MacroState } from '../../utils/weather/macroField';
import { hasNativeFarSunMap } from '../../../modules/native-bake';
import { perfMark } from '../../utils/perf/appPerf';
import type { VolC0 } from './volumetricSceneShared';
import { VolumetricOptions, DEFAULT_VOLUMETRIC_OPTIONS, VolumetricQuality, readCapabilities, GENUS_TILE_KM, VolumetricSceneInput, HazeInput, SUN_MARCH_MAX_M, FAR_NEAR_KM, type CustomCloudFxOptions } from './volumetricSceneCore';

export async function runVolStage0(c: VolC0) {
  const { renderer, options, width, height } = c;
  const vst = {} as {
  spectral: boolean;
  baseAccurate: boolean;
  lastSunAltForLight: number;
  curQuality: VolumetricQuality;
  baseMaxRay: number;
  isInteracting: boolean;
  baseMinStepSize: number;
  baseMaxIter: number;
  lastViewElDeg: number;
  lastViewAltM: number;
  isAccumulating: boolean;
  renderedFrames: number;
  macroDirtyWhileInteracting: boolean;
  farSunDirtyWhileInteracting: boolean;
  savedAccumResScale: number | null;
  activeBillowOn: boolean;
  gpuGuardLevel: 0 | 1 | 2;
  bakeReady: boolean;
  viewW: number;
  viewH: number;
  customCamMotion: number;
  farCover: { ringSig: number; draft: boolean; grids: FarCoverGrids } | null;
  farMap: { key: string; ringSig: number; altDeg: number; azDeg: number; draft: boolean; map: FarSunMap } | null;
  macroPairTex: DataTexture | null;
  refineToken: number;
  refineTimer: ReturnType<typeof setTimeout> | null;
  farAirShadeV: number;
  activeWaveField: WaveField | null;
  accumActive: boolean;
  tsunAtlas: TsunAtlas | null;
  tsunAtlasValid: boolean;
  tsunReason: string | null;
  tsunSamplers: { count: number; limit: number; limitKnown: boolean } | null;
  tsunArchW: number;
  sceneSerial: number;
  tsunObsKm: [number, number];
  samplerProbeN: number;
  staggeredVolCompile: boolean;
  lastVolOutTex: Texture | null;
  weather: Texture | null;
  weatherMs: number;
  genLayers: (GenusLayer | null)[];
  genDate: Date | null;
  genUv: boolean;
  macro: {
    samples: Partial<Record<MacroBand, MacroSample[]>>; states: Partial<Record<MacroBand, MacroState>>; fields: Partial<Record<MacroBand, MacroField>>;
    texA: DataTexture; texB: DataTexture; lut: DataTexture; laneBand: Array<MacroBand | null>; n: number; extentKm: number;
    lastSec: number | null;
    spanMs?: [number, number];
    cachedTex?: boolean;
  } | null;
  driftSecOverride: number | null;
  lastCamKm: [number, number] | null;
  lastWaveInfo: Record<string, number> | null;
  lastFarInfo: Record<string, number> | null;
  lastAirShade: number;
  lastPhysics: (LayerPhysics | null)[] | null;
  lastInput: VolumetricSceneInput | null;
  last: { sunAltDeg: number; exposure: number } | null;
  curPos: Vector3;
  curNue: Matrix4;
  lastShadow: boolean | null;
  castEligible: boolean[];
  lastTrueSunAlt: number;
  cityLight: number;
  cityTerrainExpScale: number;
  cityMap: NightLights | null;
  cityField: { key: string; f: CityLightField; tex: DataTexture } | null;
  cityState: { artCd: number; baseCd: number; adaptCd: number; timeF: number } | null;
  lastDeckT: number;
  exposureScale: number;
  exposureMode: 'metered' | 'table' | 'manual';
  manualExposure: number;
  meterGain: number;
  spotGain: number;
  sceneToken: number;
  disposed: boolean;
  viewOffsetYFrac: number;
  eyeNorthM: number;
  eyeEastM: number;
  isScrubbing: boolean;
  customFx: Required<CustomCloudFxOptions>;
  lightningState: {
    active: boolean;
    posEcef: Vector3;
    radiusM: number;
    intensity: number;
    ageSec: number;
    durationSec: number;
    nextAutoSec: number;
    flashesLeft: number;
  };
};

  const sun = new Vector3();

  // ⚠ expo-gl(React Native) 대응:
  // three.js의 readRenderTargetPixelsAsync는 WebGL2 PBO를 사용해 gl.readPixels(..., 0) 및 fenceSync를 호출합니다.
  // expo-gl은 PBO offset 인자(ARG(6) Object 기대)와 fenceSync를 지원하지 않아 JSI에서
  // "Value is a number, expected an object" 예외가 발생합니다.
  // takram 대기 생성기의 CPU 픽셀 데이터(userData.imageData)는 GPU 셰이더 샘플러를 쓰는
  // CloudsEffect/AerialPerspectiveEffect에서 전혀 쓰이지 않으므로, 버퍼를 즉시 반환하여 통과시킵니다.
  if (renderer.readRenderTargetPixelsAsync) {
    renderer.readRenderTargetPixelsAsync = async function (
      _rt: unknown, _x: number, _y: number, _w: number, _h: number, buffer: any,
    ) {
      return buffer;
    };
  }
  const opt: VolumetricOptions = { ...DEFAULT_VOLUMETRIC_OPTIONS, ...options };
  // §179 T_sun 손잡이 점검(정해진 값·의존 — 하네스가 잘못 준 팔이 조용히 C0 이 되지 않게).
  validateTsunOptions(opt);
  /** §178 조명 결함 고침 플래그(lightingFix.ts) — 옵션에서 읽음. */
  const lightingFlags = (): LightingFixFlags => ({ clampInscatter: !!opt.clampInscatter, irradianceLogMu: !!opt.irradianceLogMu });
  const baseMarch = { n: 0, step: 0, scale: 0 };
  const camera = new PerspectiveCamera(60, width / height, 1, 1e7);
  const scene = new Scene();

  // §128 분광 표면 하늘 환산 상수가 683(상대)입니다 — 표를 만들기 전에 효과를 만들므로 여기서 정하고, 생성기 패치가
  // 실패하면 아래에서 3파장 값으로 되돌립니다(균일변수가 이 Vector3 를 그대로 가리킴).
  vst.spectral = !options.precomputed && (options.spectral ?? true);
  const atmosphereParams = renderAtmosphere(vst.spectral);
  /**
   * 계측: 직전 표식 이후 걸린 시간(앞구간ms)과, 그때까지 GL 스레드에 쌓인 일을 기다린 시간(GL대기ms)을 따로 남깁니다.
   * getError 는 expo-gl 에서 GL 스레드가 따라잡을 때까지 막히므로, 앞구간 − GL대기 ≈ JS 계산(양보 시간 포함).
   */
  let ckptT = Date.now();
  const ptimes = new Map<string, number>();
function ptime(name: string, fn: () => void): void {
  const t = Date.now(); fn();
  ptimes.set(name, (ptimes.get(name) ?? 0) + (Date.now() - t));
}
function ptimeReport(): void {
  const o: Record<string, number> = {};
  for (const [k, v] of ptimes) if (v >= 5) o[k] = v;
  perfMark('장면생성:셰이더 패치별 ms(5ms 이상)', o);
}
const ckpt = (label: string) => {
    const t0 = Date.now();
    try { (renderer.getContext() as WebGL2RenderingContext).getError(); } catch { /* 무시 */ }
    perfMark(`장면생성:${label}`, { 앞구간ms: t0 - ckptT, GL대기ms: Date.now() - t0, ...glCallDelta() });
    ckptT = Date.now();
  };
  ckpt('시작');
  perfMark('장면생성:AerialPerspectiveEffect 만들기 전');
  const aerial = new AerialPerspectiveEffect(camera, undefined, atmosphereParams);
  aerial.sky = true;
  aerial.sun = opt.celestial;
  aerial.moon = opt.celestial;
  aerial.sunLight = false;
  aerial.skyLight = false;

  const clouds = new CloudsEffect(camera, undefined, atmosphereParams);
  if (!options.precomputed) await new Promise<void>(r => setTimeout(r, 0));
  perfMark('장면생성:CloudsEffect 만든 뒤');
  clouds.qualityPreset = 'low';
  // 물방울 구름 Mie 이중 Henyey-Greenstein 위상(전방 g1=0.85 비중 72%, 후방 g2=-0.32 비중 28%):
  // 정면 반사 밝기(cosTheta≈-0.9)는 기존과 동일하게 유지하면서, 빛이 직접 닿는 얇은 외곽은 전방 산란만으로 자연스럽게 빛납니다.
  clouds.scatterAnisotropy1 = 0.85;
  clouds.scatterAnisotropy2 = -0.32;
  clouds.scatterAnisotropyMix = 0.28;
  /** 품질 단계가 정한 accurateSunSkyLight — 해가 낮을 때 켰다가 되돌릴 값. */
  vst.baseAccurate = clouds.clouds.accurateSunSkyLight;
  vst.lastSunAltForLight = 90;
  /** §179 지금 품질 단계(T_sun 샘플러 한도 점검용) — setQuality 가 바꿈. */
  vst.curQuality = 'low';
  const applySunLight = () => {
    // §179 T_sun 은 해 ≤ shadowMinSunDeg(그림자 지도 꺼짐과 같은 한 불리언 — v2.1 eng m3)에서 표본별 해·하늘빛을 강제합니다(설계 v2 §4.2). 끄면 이전 식과 같은 값.
    // §179 WP6 REF(tsunRef)도 같은 조건으로 강제(팔은 accurateSunBelowDeg 90 을 명시하므로 같은 값 — 빠뜨린 잡이 해 조도 길을 바꾸지 않게).
    const want = vst.baseAccurate || (opt.accurateSunBelowDeg != null && vst.lastSunAltForLight < opt.accurateSunBelowDeg) || ((opt.tsun === 1 || opt.tsunRef !== 0) && !(vst.lastSunAltForLight > opt.shadowMinSunDeg));
    if (clouds.clouds.accurateSunSkyLight !== want) clouds.clouds.accurateSunSkyLight = want;   // 셰이더 정의가 바뀌어 한 번 다시 컴파일
  };
  baseMarch.n = clouds.clouds.maxIterationCountToSun;
  baseMarch.step = clouds.clouds.minSecondaryStepSize;
  baseMarch.scale = clouds.clouds.secondaryStepScale;
  // (아래 applySunMarch 가 품질 단계 뒤에 2차 행진 값을 다시 겁니다.)
  if (opt.shadowMaxFar != null) clouds.shadow.maxFar = opt.shadowMaxFar;
  clouds.temporalUpscale = opt.temporalUpscale;
  clouds.shadow.temporalPass = opt.shadowTemporal;
  vst.baseMaxRay = clouds.clouds.maxRayDistance;
  const applyMaxRay = () => {
    clouds.clouds.maxRayDistance = opt.maxRayKm != null ? opt.maxRayKm * 1000 : vst.baseMaxRay;
    const fc = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms?.get('farCutKm');
    if (fc) fc.value = clouds.clouds.maxRayDistance / 1000;
  };
  vst.isInteracting = false;
  vst.baseMinStepSize = clouds.clouds.minStepSize;
  vst.baseMaxIter = clouds.clouds.maxIterationCount;
  vst.lastViewElDeg = 14;
  vst.lastViewAltM = 2;
  /**
   * 천정/고고도 적응형 1차 광선 행진 수 조절(Horizon-Adaptive Step Budget):
   * 지평선 부근(el <= 20°)은 광선이 구름 슬랩을 수십 km 비스듬히 통과하므로 baseMaxIter 100% 유지.
   * 고고도/천정(el > 25°)은 구름 슬랩(두께 1~2km)을 수직에 가깝게 통과해 조기 탈출하므로 상한을 70%까지 줄이고,
   * 상공 줌아웃(lastViewAltM > 180m) 및 드래그/스크러빙(isInteracting) 중에는 보폭과 행진 횟수를 낮춰 GPU 프레임 드랍을 방어합니다.
   */
  vst.isAccumulating = false;
  vst.renderedFrames = 0;
  vst.macroDirtyWhileInteracting = false;
  vst.farSunDirtyWhileInteracting = false;
  vst.savedAccumResScale = null;
  vst.activeBillowOn = false;
  // Adreno 840 실측(2026-12-02): takramSunLite 4걸음 [4, 160, 2.0](총 600m) = 16.1ms/f, 3걸음 [3, 210, 2.3](총 601m) = 15.9ms/f.
  const TAKRAM_SUN_LITE_MARCH: readonly [number, number, number] = [4, 160, 2.0];
  const TAKRAM_SUN_LITE_INTERACT: readonly [number, number, number] = [3, 210, 2.3];
  vst.gpuGuardLevel = 0;
  const syncBillowInteractionUniform = () => {
    for (const m of [clouds.cloudsPass.currentMaterial, clouds.shadowPass.currentMaterial]) {
      const u = (m as unknown as { uniforms?: Record<string, { value: unknown }> }).uniforms;
      if (u?.billowOn) u.billowOn.value = !vst.isInteracting && vst.gpuGuardLevel < 2 && vst.activeBillowOn ? 1 : 0;
    }
  };
  const primaryStepBudget = () => Math.max(0.4, Math.min(1, opt.primaryStepScale ?? 1));
  const applyPrimaryMarch = () => {
    const elAbs = Math.abs(vst.lastViewElDeg);
    const elScale = elAbs <= 20 ? 1.0 : Math.max(0.68, 1.0 - ((elAbs - 20) / 70) * 0.32);
    const altScale = vst.lastViewAltM <= 180 ? 1.0 : Math.max(0.55, 1.0 - Math.min(1, Math.log(vst.lastViewAltM / 180) / Math.log(12000 / 180)) * 0.45);
    const interactScale = vst.isInteracting ? Math.min(0.58, primaryStepBudget()) : 1.0;
    const accumScale = vst.isAccumulating ? 0.48 : 1.0;
    const guardScale = vst.gpuGuardLevel === 2 ? 0.50 : vst.gpuGuardLevel === 1 ? 0.72 : 1.0;
    clouds.clouds.maxIterationCount = Math.max(32, Math.round(vst.baseMaxIter * elScale * altScale * interactScale * accumScale * guardScale));
  };
  /** §25 물리 빛이 켜졌는가(종류 모형 필요). 켜지면 takram 의 짧은 해 쪽 행진은 0 걸음(셰이더의 genusMarchSun 이 대신). */
  const physLight = () => opt.cloudLight === 'physical' && opt.genus;
  /** Adreno GPU 인가(takramSun 'auto'). expo-gl 은 WEBGL_debug_renderer_info 가 없어도 RENDERER 가 기기 이름을 줌. */
  const isAdreno = (() => { try { return /adreno/i.test(readCapabilities(renderer.getContext() as WebGL2RenderingContext).renderer); } catch { return false; } })();
  const takramSun = () => opt.takramSun === true || (opt.takramSun === 'auto' && isAdreno);
  const takramSunLite = () => opt.takramSunLite === true || (opt.takramSunLite === 'auto' && takramSun());
  const resolvedSunMarch = (): [number, number, number] | null => {
    if (takramSunLite() && opt.takramSunLite === 'auto' && (!opt.sunMarch || opt.sunMarch[0] > TAKRAM_SUN_LITE_MARCH[0])) {
      return [...TAKRAM_SUN_LITE_MARCH];
    }
    return opt.sunMarch ? [...opt.sunMarch] : null;
  };
  perfMark('장면생성:해 굽기 상태 선언');
  // ── 해 쪽 두께 굽기(patchSunBake) 상태 ──
  // 'auto' = Adreno 이 아니면 켬(폰 Adreno 에서 굽기 셰이더가 맞게 도는지 확인되기 전까지는 끔 — 개발 패널에서 강제로 켜 시험).
  const bakeEnabled = options.sunBake === 'auto' ? !isAdreno : !!options.sunBake;
  vst.bakeReady = false;
  const bakeActive = () => bakeEnabled && vst.bakeReady && opt.cloudLight === 'physical' && opt.genus && !clouds.lightShafts;
  const applySunMarch = () => {
    if (bakeEnabled && physLight()) { clouds.clouds.maxIterationCountToSun = 0; return; }
    if (physLight() && !takramSun()) { clouds.clouds.maxIterationCountToSun = 0; return; }
    const m = resolvedSunMarch();
    if (!m) {
      if (baseMarch.n > 0) {   // 품질 단계 기본값으로 되돌림
        clouds.clouds.maxIterationCountToSun = vst.gpuGuardLevel > 0 ? Math.min(baseMarch.n, 3) : baseMarch.n;
        clouds.clouds.minSecondaryStepSize = baseMarch.step;
        clouds.clouds.secondaryStepScale = baseMarch.scale;
      }
      return;
    }
    if (vst.gpuGuardLevel > 0 && m[0] > 3) {
      clouds.clouds.maxIterationCountToSun = TAKRAM_SUN_LITE_INTERACT[0];
      clouds.clouds.minSecondaryStepSize = TAKRAM_SUN_LITE_INTERACT[1];
      clouds.clouds.secondaryStepScale = TAKRAM_SUN_LITE_INTERACT[2];
      return;
    }
    clouds.clouds.maxIterationCountToSun = m[0];
    clouds.clouds.minSecondaryStepSize = m[1];
    clouds.clouds.secondaryStepScale = m[2];
  };
  const applyInteractionLod = () => {
    const highAlt = vst.lastViewAltM > 250, guardStepScale = vst.gpuGuardLevel === 2 ? 1.5 : vst.gpuGuardLevel === 1 ? 1.25 : 1.0;
    const b = primaryStepBudget(), stepMul = vst.isInteracting && b < 0.99 ? 1 / Math.sqrt(b) : 1.0;
    if (vst.isInteracting || highAlt || vst.gpuGuardLevel > 0) {
      const baseScale = vst.isInteracting && highAlt ? 2.1 : highAlt ? 1.5 : vst.isInteracting ? 1.6 : 1.0;
      clouds.clouds.minStepSize = Math.round(vst.baseMinStepSize * stepMul * baseScale * guardStepScale);
      if ((bakeEnabled && physLight()) || (physLight() && !takramSun())) {
        clouds.clouds.maxIterationCountToSun = 0;
      } else if (takramSunLite() && (vst.isInteracting || vst.gpuGuardLevel > 0)) {
        clouds.clouds.maxIterationCountToSun = TAKRAM_SUN_LITE_INTERACT[0];
        clouds.clouds.minSecondaryStepSize = TAKRAM_SUN_LITE_INTERACT[1];
        clouds.clouds.secondaryStepScale = TAKRAM_SUN_LITE_INTERACT[2];
      } else {
        const m = resolvedSunMarch();
        clouds.clouds.maxIterationCountToSun = Math.max(3, Math.round((m ? m[0] : (baseMarch.n || 6)) * (vst.isInteracting ? 0.5 : 0.75)));
      }
    } else {
      clouds.clouds.minStepSize = vst.baseMinStepSize;
      applySunMarch();
    }
    const fss = (aerial as unknown as { uniforms?: Map<string, Uniform> }).uniforms?.get('farSoftShadow'); if (fss) fss.value = !vst.isInteracting && vst.gpuGuardLevel === 0 ? 1 : 0; syncBillowInteractionUniform();
    applyPrimaryMarch();
    applyCloudLight();
  };
  applySunMarch();
  applyMaxRay();
  // 셰이더: 밀도 = remap(mix(날씨, 1, w), 1 − coverage·h, … + w). 층 가운데에서 날씨 0.5 가 문턱 →
  // coverage = 0.5·(1 − w).
  const CFW = 0.6;
  clouds.coverage = 0.5 * (1 - CFW);
  clouds.events.addEventListener('change', () => {
    if (opt.cloudEngine === 'custom') return;
    aerial.overlay = clouds.atmosphereOverlay;
    aerial.shadow = opt.atmosphereShadow ? clouds.atmosphereShadow : null;
    aerial.shadowLength = opt.atmosphereShadow ? clouds.atmosphereShadowLength : null;
  });
  patchCloudsNanAndAccum(clouds, opt.cloudEngine === 'custom');
  perfMark('장면생성:지형 거리 패치 시작');
  patchCloudsDepthAndLod(clouds, GENUS_TILE_KM);
  const lodUniforms = (clouds.cloudsPass.currentMaterial as unknown as { uniforms: Record<string, { value: unknown }> }).uniforms;
  vst.viewW = width;
  vst.viewH = height;
  vst.customCamMotion = 0;
  vst.isScrubbing = false;
  vst.customFx = {
    godRays: 'auto',
    rainShafts: 'auto',
    seaOfClouds: 0,
    seaOfCloudsCeilingM: 450,
    orographicCap: 0,
    orographicCapThickM: 320,
    convectionPhase: 'auto',
    lightningAuto: true,
  };
  vst.lightningState = {
    active: false,
    posEcef: new Vector3(),
    radiusM: 2200,
    intensity: 0,
    ageSec: 0,
    durationSec: 0.36,
    nextAutoSec: 6.5,
    flashesLeft: 0,
  };
  /** 화소 각(라디안) = 세로 시야 ÷ 구름 버퍼 높이(화면 × 구름 해상도 배율). 시간 업스케일은 여러 프레임에 걸쳐 이 격자를 채웁니다. */
  const updateLod = () => {
    lodUniforms.weatherLodOn.value = opt.weatherLod != null && opt.genus ? 1 : 0;
    lodUniforms.weatherLodBias.value = opt.weatherLod ?? 0;
    lodUniforms.weatherPixelAngle.value = radians(camera.fov) / Math.max(1, vst.viewH * clouds.resolutionScale);
    setEdgePixelRad(clouds.cloudsPass.currentMaterial as never, lodUniforms.weatherPixelAngle.value as number);
  };
  /** §178 대기 효과의 고치기 전 글자(앱 패치까지 넣은 것) — clampInscatter·irradianceLogMu 를 켜고 끌 때 여기서 다시 만듭니다. */
  let aerialBase = '';
  perfMark('장면생성:지형/공기 효과 패치 시작');
  aerialBase = patchAerialAtmosphereEffect(aerial, {
    genusTileKm: GENUS_TILE_KM,
    hazeScaleHeightKm: HAZE_SCALE_HEIGHT_KM,
    initFarCutKm: opt.maxRayKm != null ? opt.maxRayKm : vst.baseMaxRay / 1000,
    lightingFlags: lightingFlags(),
  });
  const setTerrainDistance = (tex: Texture | null, lit: Texture | null = null, ridge: Texture | null = null, seaSlope = 0.03, lit2: Texture | null = null) => {
    const cu = (clouds.cloudsPass.currentMaterial as unknown as { uniforms: Record<string, { value: unknown }> }).uniforms;
    cu.terrainDistBuffer.value = tex; cu.terrainDistOn.value = tex ? 1 : 0;
    const au = (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms;
    au.get('terrainDist')!.value = tex; au.get('terrainDistOn')!.value = tex ? 1 : 0;
    au.get('terrainLit')!.value = tex ? lit : null; au.get('terrainLit2')!.value = tex ? lit2 : null;
    au.get('terrainLitOn')!.value = tex && lit && lit2 ? 1 : 0;
    au.get('sunRidgeTex')!.value = ridge; au.get('sunRidgeOn')!.value = tex && lit && ridge ? 1 : 0; au.get('seaSlopeVar')!.value = seaSlope;
  };
  const setWaterWind = (dirEast?: number, dirNorth?: number, speedMs?: number, phaseSec?: number) => {
    const w = (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms.get('waterWind')?.value as Vector4 | undefined;
    if (!w) return;
    if (dirEast != null && Number.isFinite(dirEast)) w.x = dirEast; if (dirNorth != null && Number.isFinite(dirNorth)) w.y = dirNorth;
    if (speedMs != null && Number.isFinite(speedMs)) w.z = Math.max(0, speedMs); if (phaseSec != null && Number.isFinite(phaseSec)) w.w = phaseSec;
  };
  /** 구름 아래 공기 그늘(싼 근사): 층마다 운량 × 종류별 불투명도로 햇빛이 공기에 닿는 비율 T 를 곱하고, 그늘 비율 1 − T 와 가장 높은 구름 꼭대기를 넘김. */
  const AIR_OPACITY: Record<string, number> = { cu: 0.9, cg: 0.95, cb: 1, sc: 0.85, st: 0.95, ns: 1, ac: 0.6, as: 0.85, ci: 0.1, cs: 0.3, cbanvil: 0.8 };
  const applyCloudAir = (p: VolumetricSceneInput) => {
    const au = (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms;
    let T = 1, top = 0, base = 50, baseW = 0, baseSum = 0, gapW = 0, gapSum = 0;
    for (const L of p.layers) {
      if (!L || !(L.cover > 0)) continue;
      const baseOp = L.genus ? AIR_OPACITY[L.genus] ?? 0.7 : 0.7;
      const ds = L.opts?.densityScale ?? (L.genus ? GENUS[L.genus].densityScale : undefined);
      const th = L.thicknessM ?? (L.genus ? GENUS[L.genus].height : 1000);
      const tauEst = typeof ds === 'number' && Number.isFinite(ds) ? ds * th * 0.04 : undefined;
      // 얇은 densityScale(박무·연한 구름)이 지정된 층은 실제 광학두께(1 - exp(-tau))를 상한으로 반영해 τ=0.04 박무가 불투명도 0.95 층운 천장으로 둔갑하지 않게 합니다.
      const effOp = L.genus === 'ci' || L.genus === 'cs'
        ? Math.min(1, Math.max(baseOp, tauEst != null ? 1 - Math.exp(-tauEst) : 0))
        : tauEst != null && L.opts?.densityScale != null
          ? Math.min(baseOp, 1 - Math.exp(-tauEst * 1.15))
          : baseOp;
      // 2026-12-03: 일사로 두께를 잰 파동 덱(wave.tauTarget)은 그 τ 를 "예보·위성 일사 = 전부 확산광"으로 되짚은 값이라 직사광 틈이 0 이라는 뜻이고,
      //   채우기 층이 틈도 메움 — 층 운량(0.83 등)으로 17 % 해빛을 공기에 남기면 일사 10 % 예보와 모순되어 해 쪽 연무가 번졌음(기기 12-03 08:52 분당, 빔 68 %).
      const wv = (L.opts as { wave?: { cover?: number; tauTarget?: number; baseM?: number } } | undefined)?.wave;
      const covAir = wv ? (typeof wv.tauTarget === 'number' && Number.isFinite(wv.tauTarget) ? 1 : Math.max(L.cover, wv.cover ?? 0)) : L.cover;
      const o = Math.min(1, covAir) * effOp;
      if (o <= 0.02) continue;
      T *= 1 - o;
      // 상층 얇은 권운(o < 0.15)이 cloudAirTopKm 를 9~10km 로 끌어올려 저층 연무 그림자 길이를 100km 이상 부풀리지 않도록 실질 차폐 층만 꼭대기 고도에 반영합니다.
      // 파동 덱(채우기)은 층 baseKm 가 0 이고 실제 밑면은 wave.baseM — 0 을 쓰면 눈이 늘 구름 속으로 판정돼 하늘 전체가 안개 막이었음(2026-12-03).
      const bKm = wv && typeof wv.baseM === 'number' && Number.isFinite(wv.baseM) ? Math.max(L.baseKm, wv.baseM / 1000) : L.baseKm;
      if (o >= 0.12 || top === 0) top = Math.max(top, L.baseKm + (L.thicknessM ?? 1000) / 1000);
      base = Math.min(base, bKm);
      baseSum += bKm * o;
      baseW += o;
      const sg = (L.opts as { sunGap?: number } | undefined)?.sunGap;
      if (typeof sg === 'number' && Number.isFinite(sg)) { gapSum += sg * o; gapW += o; }
    }
    const avgGap = gapW > 0 ? Math.min(1, Math.max(0, gapSum / gapW)) : 0;
    const gapEase = T > 0.25 ? 1 - 0.35 * avgGap * Math.min(1, (T - 0.25) / 0.45) : 1;
    const shade = (1 - T) * gapEase;
    const repBase = baseW > 0 ? baseSum / baseW : base;
    au.get('cloudAirShade')!.value = opt.cloudAirShade ? shade : 0;
    // 구름 패스 연무는 빛줄기(SHADOW_LENGTH)가 켜진 high 에서는 그 값이 맡으므로 0.
    lastAirShadeC = opt.cloudAirShade && !aerial.shadowLength ? shade : 0;
    (clouds.cloudsPass.currentMaterial as unknown as { uniforms: Record<string, { value: unknown }> }).uniforms.cloudAirShadeC.value = Math.max(lastAirShadeC, vst.farAirShadeV);
    au.get('cloudAirTopKm')!.value = Math.max(0.2, top - (p.heightM ?? 0) / 1000);
    // 연무를 구름 앞까지만 셀 때 쓰는 불투명도 가중 대표 밑면(눈 위 km). 구름이 없으면 50(= 연무층 전체).
    au.get('cloudAirBaseKm')!.value = base >= 50 ? 50 : Math.max(0.05, repBase - (p.heightM ?? 0) / 1000 - (p.altitudeM ?? 0) / 1000);
    // 눈에서 밑면까지(자르지 않음, 음수 = 눈이 밑면 위). 셰이더의 '눈이 구름 속/위' 연속 가중치용 — 예전엔 눈 기준 값(cloudAirBaseKm)에서 해발 zCam 을 또 빼 두 번 셌음.
    au.get('cloudAirBaseRelKm')!.value = base >= 50 ? 50 : repBase - (p.heightM ?? 0) / 1000 - (p.altitudeM ?? 0) / 1000;
    vst.lastAirShade = opt.cloudAirShade ? shade : 0;
  };
  const applyHaze = (h: HazeInput | undefined) => {
    const au = (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms;
    const cu = (clouds.cloudsPass.currentMaterial as unknown as { uniforms: Record<string, { value: unknown }> }).uniforms;
    const on = !!h && h.aod > 0.005;
    au.get('hazeOn')!.value = on ? 1 : 0;
    if (on && h) {
      (au.get('hazeP')!.value as Vector4).set(h.aod, h.alpha, h.g, h.omega);
      (cu.cloudHazeP?.value as Vector2 | undefined)?.set(h.aod, h.alpha);
    } else {
      (cu.cloudHazeP?.value as Vector2 | undefined)?.set(0, 1);
    }
  };
  const setCloudAlphaOut = (on: boolean) => {
    (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms.get('cloudAlphaOut')!.value = on ? 1 : 0;
  };
  ckpt('셰이더 패치 전');
  // §124 종류별 모형 패치 — 늘 걸어 두고 층별 genusOn 으로 켭니다(끄면 takram 그대로).
  // 자체 2패스 엔진(custom) 부팅 시 shadowPass 셰이더 패치는 건너뛰고 Takram 전환 시 지연 적용합니다.
  ptime('patchGenusShader', () => patchGenusShader(clouds.cloudsPass.currentMaterial as never));
  // 위키 optimization-review A2 · A3: 다중 산란 위상을 화소마다 한 번, 감쇠 exp 를 제곱으로(같은 값).
  ptime('patchMultiScatterCache', () => patchMultiScatterCache(clouds.cloudsPass.currentMaterial as never));
  // §130 흐름 모형 셰이더(연속 밀도·층별 fetch) — 종류 패치 직후. 레인이 0 이면 화소 단위로 이전과 같습니다.
  ptime('patchFlowShader', () => patchFlowShader(clouds.cloudsPass.currentMaterial as never));
  // 고적운·층적운 세포 무늬 — 흐름 패치 직후(그 문장 앞에 끼움). 레인 세기 0 이면 날씨 값 그대로.
  ptime('patchCellShader', () => patchCellShader(clouds.cloudsPass.currentMaterial as never));
  // §26 가장자리 거칠기 — 세포 다음(세포 경계까지 거칠게), 같은 문장 앞.
  ptime('patchEdgeShader', () => patchEdgeShader(clouds.cloudsPass.currentMaterial as never));
  ptime('patchMacroShader', () => patchMacroShader(clouds.cloudsPass.currentMaterial as never));
  // 파동 합성 장(하네스 시제품, docs/WAVE_FIELD_DESIGN.md) — 층 opts.wave 가 있을 때만 켬. 종류 패치 뒤(genusOrigin 사용).
  ptime('patchWaveShader', () => patchWaveShader(clouds.cloudsPass.currentMaterial as never));
  // 뭉게구름 표면 혹(하네스 시제품, 층 opts.billow 가 있을 때만) — 종류 패치 뒤.
  ptime('patchBillowShader', () => patchBillowShader(clouds.cloudsPass.currentMaterial as never));
  // 해 쪽 추적 전용 가벼운 날씨 읽기(진단) — 모든 패치 뒤.
  ptime('patchSunMarchLite', () => patchSunMarchLite(clouds.cloudsPass.currentMaterial as never, options.debugSunMarch ?? 0));
  if (bakeEnabled) patchSunBake(clouds.cloudsPass.currentMaterial as never);
  {
    const sp = clouds.shadowPass as unknown as { update: (r: unknown, f: number, d: number) => void };
    const orig = sp.update.bind(sp);
    // §25 물리 빛에서 그림자 지도를 읽는 곳은 빛줄기(SHADOW_LENGTH)뿐 — 빛줄기가 꺼진 품질이면 패스를 건너뜀.
    sp.update = (r, f, d) => { if (opt.cloudEngine === 'custom') return; if (!(physLight() && !clouds.lightShafts)) orig(r, f, d); };
  }
  // 먼 거리 햇빛 가림(노을 3단계, 구름 패스만, 기본 꺼짐).
  ptime('patchFarSunShader', () => patchFarSunShader(clouds.cloudsPass.currentMaterial as never));
  patchCloudsHazeAndCity(clouds);
  vst.farCover = null;
  vst.farMap = null;
  const farSunTexPool = new Map<number, DataTexture>();
  vst.macroPairTex = null;
  const getMacroPairTex = (a: DataTexture, b: DataTexture, targetN: number): DataTexture => {
    vst.macroPairTex = updateMacroPairTexture(a, b, vst.macroPairTex, targetN);
    return vst.macroPairTex;
  };
  // 256×256 GPU 핑퐁 FBO 중규모 기상 PDE 다운스케일러 (추가 텍스처 유닛 0개)
  const gpuWeatherSim = createGpuWeatherSim(renderer, 256);
  // 256×256 GPU FBO 2D 날씨 타일(tWeather) 실시간 합성기 (CPU→GPU 업로드 0회, readPixels 0회)
  const gpuWeatherTile = createGpuWeatherTile(renderer, 256);
  // 64×64 GPU FBO 곡면 지구 원거리 태양광 추적기 (실시간 PDE 구름 + 광역 DEM 산맥 차폐, readPixels 0회)
  const gpuFarSun = createGpuFarSun(renderer, 64);
  // 256×256 (2×2 아틀라스, 층당 128×128) GPU 핑퐁 FBO 근거리 구름 생성·성장 PDE 솔버
  const gpuCloudGrowthSim = createGpuCloudGrowthSim(renderer, 256);
  // 1~3단계 자체 모바일 최적화 2패스 볼륨 구름 렌더러 (Takram 기본 모드에서는 1×1 휴면 상태로 VRAM 절감)
  const customCloudPass = createCustomCloudPass(width, height, clouds.resolutionScale, opt.cloudEngine === 'custom');
  vst.refineToken = 0;
  vst.refineTimer = null;
  const cancelRefine = () => {
    vst.refineToken++;
    if (vst.refineTimer != null) { clearTimeout(vst.refineTimer); vst.refineTimer = null; }
  };
  /** 먼 구름 가림의 관측점 공기 그늘(1 − T_air) — 대기 패스(열린 하늘·연무·구름 너머 하늘)와 구름 패스 공기 원근에 곱함. */
  vst.farAirShadeV = 0;
  const setFarAirShade = (v: number) => {
    vst.farAirShadeV = Math.min(1, Math.max(0, v));
    (aerial as unknown as { uniforms: Map<string, Uniform> }).uniforms.get('farAirShade')!.value = vst.farAirShadeV;
    const cu = (clouds.cloudsPass.currentMaterial as unknown as { uniforms: Record<string, { value: unknown }> }).uniforms;
    cu.cloudAirShadeC.value = Math.max(lastAirShadeC, vst.farAirShadeV);
  };
  let lastAirShadeC = 0;
  // §25.8 해 쪽 추적 거리 상한 — 먼 거리 가림 지도가 켜지면 그 지도가 FAR_NEAR_KM 너머를 맡으므로 추적은 거기까지만(그늘 두 번 셈 방지).
  const setSunMaxM = (m: number) => { for (const mat of [clouds.cloudsPass.currentMaterial, clouds.shadowPass.currentMaterial]) { const u = (mat as unknown as { uniforms: Record<string, { value: number }> }).uniforms.genusSunMaxM; if (u) u.value = m; } };
  const applyFarSun = (p: VolumetricSceneInput, sunAltDeg: number, forceDraft = false) => {
    const cm = clouds.cloudsPass.currentMaterial as never;
    const farSunT = Math.min(1, Math.max(0, (12 - sunAltDeg) / 4.0));
    const farSunWeight = farSunT * farSunT * (3 - 2 * farSunT);
    if (!opt.farSun || !p.macro || farSunWeight <= 0) { setFarSunUniforms(cm, null, [0, 1, 2, 2], 0); vst.lastFarInfo = null; setFarAirShade(0); setSunMaxM(SUN_MARCH_MAX_M); return; }
    const ls = p.layers.slice(0, 4);
    const bandRange = (b: 'low' | 'mid' | 'high', d: [number, number]): [number, number] => {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < ls.length; i++) {
        const x = ls[i];
        if (x && x.band === b && (x.cover ?? 0) > 0) {
          if (x.baseKm < lo) lo = x.baseKm;
          const top = x.baseKm + (x.thicknessM ?? 1000) / 1000;
          if (top > hi) hi = top;
        }
      }
      return lo <= hi ? [lo, hi] : d;
    };
    const obsCover: Partial<Record<'low' | 'mid' | 'high', number>> = { low: 0, mid: 0, high: 0 };
    for (let i = 0; i < ls.length; i++) {
      const x = ls[i];
      if (x && x.band && (x.cover ?? 0) > (obsCover[x.band] ?? 0)) obsCover[x.band] = Math.min(1, Math.max(0, x.cover));
    }
    const bands = { low: bandRange('low', [0.8, 2.5]), mid: bandRange('mid', [2.5, 6]), high: bandRange('high', [7, 11]) };
    const sl = sun.clone().transformDirection(vst.curNue.clone().invert());   // 국소 북(x)·위(y)·동(z)
    const sunAz = ((Math.atan2(sl.z, sl.x) * 180) / Math.PI + 360) % 360;
    // 고리 운량 전체의 간단한 지문(점 순서·운량) — 첫 점만 보면 해 쪽만 다른 두 장면이 같은 지도를 썼음(1차 하네스).
    let ringSig = Math.round((obsCover.low ?? 0) * 100) * 10007 + Math.round((obsCover.mid ?? 0) * 100) * 101 + Math.round((obsCover.high ?? 0) * 100);
    for (const b of ['low', 'mid', 'high'] as const) {
      const arr = p.macro[b];
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const q = arr[i];
        ringSig = (ringSig * 31 + Math.round(q.cover * 100) * (i + 1) + Math.round(q.distance) + Math.round(q.azimuthOffset) * 7) % 1000000007;
      }
    }
    const draft = vst.isInteracting || forceDraft;
    const azQ = draft ? Math.round(sunAz / 3) : Math.round(sunAz * 5);
    const altQ = draft ? Math.round(sunAltDeg / 1.5) : Math.round(sunAltDeg * 10);
    const key = `${bands.low[0].toFixed(2)},${bands.low[1].toFixed(2)}|${bands.mid[0].toFixed(2)},${bands.mid[1].toFixed(2)}|${bands.high[0].toFixed(2)},${bands.high[1].toFixed(2)}|${azQ}|${altQ}|${ringSig}|${draft ? 1 : 0}`;
    const reuseFullDuringDraft = draft && vst.farMap && !vst.farMap.draft && vst.farMap.ringSig === ringSig
      && Math.abs(vst.farMap.altDeg - sunAltDeg) < 1.2 && Math.abs(vst.farMap.azDeg - sunAz) < 2.5;
    if (!vst.farMap || (vst.farMap.key !== key && !reuseFullDuringDraft)) {
      const useNativeFar = hasNativeFarSunMap();
      if (!useNativeFar && (!vst.farCover || vst.farCover.ringSig !== ringSig || (!draft && vst.farCover.draft))) {
        vst.farCover = { ringSig, draft, grids: buildFarCoverGrids(p.macro, obsCover, 300, 420, draft ? 40 : 96) };
      }
      const mapN = draft ? 24 : 32;
      const map = buildFarSunMap(
        { ring: p.macro, bands, sunAzDeg: sunAz, sunAltDeg, obsCover },
        mapN,
        300,
        FAR_NEAR_KM,
        420,
        draft ? 12 : 8,
        useNativeFar ? undefined : vst.farCover?.grids,
        farSunTexPool.get(mapN),
      );
      farSunTexPool.set(mapN, map.tex);
      vst.farMap = { key, ringSig, altDeg: sunAltDeg, azDeg: sunAz, draft, map };
    }
    const ch = ls.map(x => (x?.band === 'mid' ? 1 : x?.band === 'high' ? 2 : 0));
    while (ch.length < 4) ch.push(0);
    setFarSunUniforms(cm, vst.farMap.map, ch as [number, number, number, number], farSunWeight);
    if (farSunWeight >= 0.999) setSunMaxM(FAR_NEAR_KM * 1000);
    else setSunMaxM(Math.round(SUN_MARCH_MAX_M + (FAR_NEAR_KM * 1000 - SUN_MARCH_MAX_M) * farSunWeight));
    vst.lastFarInfo = { ms: vst.farMap.map.ms, tLow: vst.farMap.map.meanT[0], tMid: vst.farMap.map.meanT[1], tHigh: vst.farMap.map.meanT[2], tAir: vst.farMap.map.meanT[3], tAirHere: vst.farMap.map.centerT[3] };
    // 일몰 후(태양 고도 < −0.5°) 및 고도 12°→8° 구간에서 부드럽게 감쇠해 farSun 온/오프 경계 단차를 없앱니다.
    const airSunWeight = Math.min(1, Math.max(0, (sunAltDeg + 0.5) / 1.3));
    setFarAirShade((1 - vst.farMap.map.centerT[3]) * airSunWeight * farSunWeight);
  };
  const applyFarSunAsync = async (p: VolumetricSceneInput, sunAltDeg: number, isStale: () => boolean) => {
    const cm = clouds.cloudsPass.currentMaterial as never;
    const farSunT = Math.min(1, Math.max(0, (12 - sunAltDeg) / 4.0));
    const farSunWeight = farSunT * farSunT * (3 - 2 * farSunT);
    if (!opt.farSun || !p.macro || farSunWeight <= 0) { applyFarSun(p, sunAltDeg, false); return; }
    const ls = p.layers.slice(0, 4);
    const bandRange = (b: 'low' | 'mid' | 'high', d: [number, number]): [number, number] => {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < ls.length; i++) {
        const x = ls[i];
        if (x && x.band === b && (x.cover ?? 0) > 0) {
          if (x.baseKm < lo) lo = x.baseKm;
          const top = x.baseKm + (x.thicknessM ?? 1000) / 1000;
          if (top > hi) hi = top;
        }
      }
      return lo <= hi ? [lo, hi] : d;
    };
    const obsCover: Partial<Record<'low' | 'mid' | 'high', number>> = { low: 0, mid: 0, high: 0 };
    for (let i = 0; i < ls.length; i++) {
      const x = ls[i];
      if (x && x.band && (x.cover ?? 0) > (obsCover[x.band] ?? 0)) obsCover[x.band] = Math.min(1, Math.max(0, x.cover));
    }
    const bands = { low: bandRange('low', [0.8, 2.5]), mid: bandRange('mid', [2.5, 6]), high: bandRange('high', [7, 11]) };
    const sl = sun.clone().transformDirection(vst.curNue.clone().invert());
    const sunAz = ((Math.atan2(sl.z, sl.x) * 180) / Math.PI + 360) % 360;
    let ringSig = Math.round((obsCover.low ?? 0) * 100) * 10007 + Math.round((obsCover.mid ?? 0) * 100) * 101 + Math.round((obsCover.high ?? 0) * 100);
    for (const b of ['low', 'mid', 'high'] as const) {
      const arr = p.macro[b];
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const q = arr[i];
        ringSig = (ringSig * 31 + Math.round(q.cover * 100) * (i + 1) + Math.round(q.distance) + Math.round(q.azimuthOffset) * 7) % 1000000007;
      }
    }
    const azQ = Math.round(sunAz * 5);
    const altQ = Math.round(sunAltDeg * 10);
    const key = `${bands.low[0].toFixed(2)},${bands.low[1].toFixed(2)}|${bands.mid[0].toFixed(2)},${bands.mid[1].toFixed(2)}|${bands.high[0].toFixed(2)},${bands.high[1].toFixed(2)}|${azQ}|${altQ}|${ringSig}|0`;
    if (!vst.farMap || vst.farMap.key !== key) {
      const useNativeFar = hasNativeFarSunMap();
      if (!useNativeFar && (!vst.farCover || vst.farCover.ringSig !== ringSig || vst.farCover.draft)) {
        vst.farCover = { ringSig, draft: false, grids: buildFarCoverGrids(p.macro, obsCover, 300, 420, 96) };
      }
      const mapN = 32;
      const map = await buildFarSunMapAsync(
        { ring: p.macro, bands, sunAzDeg: sunAz, sunAltDeg, obsCover },
        mapN,
        300,
        FAR_NEAR_KM,
        420,
        8,
        useNativeFar ? undefined : vst.farCover?.grids,
        farSunTexPool.get(mapN),
      );
      if (isStale()) return;
      farSunTexPool.set(mapN, map.tex);
      vst.farMap = { key, ringSig, altDeg: sunAltDeg, azDeg: sunAz, draft: false, map };
    }
    const ch = ls.map(x => (x?.band === 'mid' ? 1 : x?.band === 'high' ? 2 : 0));
    while (ch.length < 4) ch.push(0);
    setFarSunUniforms(cm, vst.farMap.map, ch as [number, number, number, number], farSunWeight);
    if (farSunWeight >= 0.999) setSunMaxM(FAR_NEAR_KM * 1000);
    else setSunMaxM(Math.round(SUN_MARCH_MAX_M + (FAR_NEAR_KM * 1000 - SUN_MARCH_MAX_M) * farSunWeight));
    vst.lastFarInfo = { ms: vst.farMap.map.ms, tLow: vst.farMap.map.meanT[0], tMid: vst.farMap.map.meanT[1], tHigh: vst.farMap.map.meanT[2], tAir: vst.farMap.map.meanT[3], tAirHere: vst.farMap.map.centerT[3] };
    const airSunWeight = Math.min(1, Math.max(0, (sunAltDeg + 0.5) / 1.3));
    setFarAirShade((1 - vst.farMap.map.centerT[3]) * airSunWeight * farSunWeight);
  };
  const waveCacheMap = new Map<string, WaveField>();
  const waveGpuLru = new Set<string>();
  // Adreno KGSL syncobj 고갈 및 VRAM 폭주를 막기 위해 GPU 에 실제 상주하는 3D HalfFloat 텍스처는 최근 3개만 유지하고 나머지는 CPU 배열(image)만 보존
  const GPU_WAVE_TEX_MAX = 3;
  vst.activeWaveField = null;
  const ensureWaveGpuTex = (key: string, f: WaveField): WaveField => {
    const rawTex = f.tex as Data3DTexture & { __gpuDisposed?: boolean };
    if (rawTex.__gpuDisposed) {
      const img = rawTex.image as { data: Uint16Array; width: number; height: number; depth: number };
      const fresh = new Data3DTexture(img.data, img.width, img.height, img.depth);
      fresh.format = RedFormat;
      fresh.type = HalfFloatType;
      fresh.minFilter = LinearFilter;
      fresh.magFilter = LinearFilter;
      fresh.wrapS = RepeatWrapping;
      fresh.wrapT = RepeatWrapping;
      fresh.wrapR = ClampToEdgeWrapping;
      fresh.unpackAlignment = 1;
      fresh.needsUpdate = true;
      f.tex = fresh;
    }
    waveGpuLru.delete(key);
    waveGpuLru.add(key);
    for (const oldKey of waveGpuLru) {
      if (waveGpuLru.size <= GPU_WAVE_TEX_MAX) break;
      const oldField = waveCacheMap.get(oldKey);
      if (!oldField || oldField === vst.activeWaveField || oldKey === key) continue;
      waveGpuLru.delete(oldKey);
      oldField.tex.dispose();
      (oldField.tex as Data3DTexture & { __gpuDisposed?: boolean }).__gpuDisposed = true;
    }
    return f;
  };
  const waveCacheGet = (key: string): WaveField | null => {
    let f = waveCacheMap.get(key);
    if (!f) {
      const cpu = sharedWaveCpuCache.get(key);
      if (!cpu) return null;
      touchWaveCpuCache(key, cpu);
      f = waveCpuEntryToField(cpu);
      waveCacheMap.set(key, f);
      for (const [k, old] of waveCacheMap) {
        if (waveCacheMap.size <= WAVE_CACHE_SIZE) break;
        if (old === vst.activeWaveField || k === key) continue;
        waveCacheMap.delete(k);
        waveGpuLru.delete(k);
        old.tex.dispose();
      }
    } else {
      waveCacheMap.delete(key);
      waveCacheMap.set(key, f);
      const cpuHit = sharedWaveCpuCache.get(key);
      if (cpuHit) touchWaveCpuCache(key, cpuHit);
    }
    return ensureWaveGpuTex(key, f);
  };
  const waveCachePut = (key: string, field: WaveField, keepOnGpu = true, persistDisk = false) => {
    const cpuEntry = waveFieldToCpuEntry(field);
    touchWaveCpuCache(key, cpuEntry);
    if (persistDisk) void writeWaveDiskCache(key, cpuEntry);
    const prev = waveCacheMap.get(key);
    if (prev && prev !== field && prev !== vst.activeWaveField) {
      waveGpuLru.delete(key);
      prev.tex.dispose();
      (prev.tex as Data3DTexture & { __gpuDisposed?: boolean }).__gpuDisposed = true;
    }
    waveCacheMap.set(key, field);
    if (keepOnGpu) {
      ensureWaveGpuTex(key, field);
    } else if (field !== vst.activeWaveField) {
      field.tex.dispose();
      (field.tex as Data3DTexture & { __gpuDisposed?: boolean }).__gpuDisposed = true;
    }
    for (const [k, old] of waveCacheMap) {
      if (waveCacheMap.size <= WAVE_CACHE_SIZE) break;
      if (old === vst.activeWaveField || k === key) continue;
      waveCacheMap.delete(k);
      waveGpuLru.delete(k);
      old.tex.dispose();
    }
  };
  const genusMats = [clouds.cloudsPass.currentMaterial] as never[];
  let shadowPatched = false;
  /** §25 물리 빛 균일변수. 끌기 중에는 해 쪽 걸음을 6 으로. */
  /** 시간 업스케일 표본 누적을 지금 쓰는지(`setCloudAccumActive`). 꺼져 있으면 takram 그대로. */
  vst.accumActive = false;
  function applyCloudLight(): void {
    // 그늘 하늘빛(skyPhys): 2026-11-25 단위 오류(takram 하늘 조도 = 평면 × 2π)를 고쳐 다시 켬(계획 문서 §25.5 · §25.6).
    const light = physLight() ? { sunTopN: takramSun() || bakeEnabled ? 0 : opt.debugSunTopN ?? (vst.isInteracting ? 6 : 8), skyPhys: true, deck: true } : null;
    if (light && light.sunTopN > 0 && vst.gpuGuardLevel > 0) light.sunTopN = Math.min(light.sunTopN, vst.gpuGuardLevel === 2 ? 4 : 5);
    for (const m of genusMats) setGenusLight(m, light);
    setTakramSunLite(clouds.cloudsPass.currentMaterial as never, !bakeEnabled && takramSunLite());
    for (const m of genusMats) setGenusDebugView(m, opt.cloudDebugView);
    for (const m of genusMats) setGenusDiff3D(m, opt.cloudDiffuse3d);
    // §26 가장자리 거칠기(종류 모형이 켜진 경우만 — 끄면 takram 그대로).
    for (const m of genusMats) setEdgeRough(m as never, opt.genus ? opt.edgeRough : 0);
    const rmU = (clouds.cloudsPass.resolveMaterial as unknown as { uniforms: Record<string, { value: unknown }> }).uniforms;
    // 누적은 가만히 있을 때(다듬기 중)만 — 움직이는 동안 섞으면 구름이 일렁이고 끌립니다(기기, 2026-11-26).
    if (rmU.cloudAccum) rmU.cloudAccum.value = vst.accumActive ? Math.max(0.02, Math.min(1, opt.cloudAccum)) : 1;
  }
  const ensureTakramShadowPatched = (syncFromClouds = true) => {
    if (shadowPatched) return;
    shadowPatched = true;
    patchShadowPassNan(clouds);
    const sm = clouds.shadowPass.currentMaterial as never;
    ptime('patchGenusShader', () => patchGenusShader(sm));
    ptime('patchFlowShader', () => patchFlowShader(sm));
    ptime('patchCellShader', () => patchCellShader(sm));
    ptime('patchEdgeShader', () => patchEdgeShader(sm));
    ptime('patchMacroShader', () => patchMacroShader(sm));
    ptime('patchWaveShader', () => patchWaveShader(sm));
    ptime('patchBillowShader', () => patchBillowShader(sm));
    ptime('patchSunMarchLite', () => patchSunMarchLite(sm, options.debugSunMarch ?? 0));
    genusMats.push(sm);
    if (syncFromClouds) {
      const srcU = (clouds.cloudsPass.currentMaterial as unknown as { uniforms?: Record<string, { value: unknown }> }).uniforms;
      const dstU = (clouds.shadowPass.currentMaterial as unknown as { uniforms?: Record<string, { value: unknown }> }).uniforms;
      if (srcU && dstU) {
        for (const k of Object.keys(dstU)) {
          if (!(k in srcU)) continue;
          const sv = srcU[k].value;
          const dv = dstU[k].value;
          if (sv && dv && typeof (dv as { copy?: (x: unknown) => void }).copy === 'function' && (sv as object).constructor === (dv as object).constructor) {
            (dv as { copy: (x: unknown) => void }).copy(sv);
          } else {
            dstU[k].value = sv;
          }
        }
      }
      withDeferredVariantRefresh([sm], () => {
        applyCloudLight();
        const initGrain = { refine: opt.refineOnHit, sunLowpass: opt.sunLowpass, erode: opt.erodeCentered, jitter: opt.jitterMode };
        if (opt.refineOnHit || opt.sunLowpass || opt.erodeCentered || opt.jitterMode) {
          setGrainKnobs(sm, initGrain, opt.erodePixelAngleDeg);
        }
        if (opt.diffuse) setGenusDiffuse(sm, opt.diffuse);
        if (opt.keepIceShaderLoaded) setGenusPhysics(sm, [], false, true);
      });
    }
  };
  if (opt.cloudEngine !== 'custom') {
    ensureTakramShadowPatched(false);
  }
  // §178 조명 결함 고침 — 구름 패스 조각 셰이더는 cloudGenus 변형(setLightingFix, 원문 기억)이, 정점 셰이더와 대기 효과는 여기서 붙든 원문에서
  // 다시 만듭니다. 끄면 세 글자 모두 고치기 전과 바이트가 같습니다(verify-lighting-fixes.js).
  const cloudVert = clouds.cloudsPass.currentMaterial as unknown as { vertexShader: string; needsUpdate: boolean };
  const cloudVertBase = cloudVert.vertexShader;
  const aerialFx = aerial as unknown as { getFragmentShader(): string; setFragmentShader(s: string): void };
  const applyLightingFix = () => {
    const f = lightingFlags();
    setLightingFix(clouds.cloudsPass.currentMaterial as never, f);
    const vs = applyLightingFixCloudsVertex(cloudVertBase, f);
    if (cloudVert.vertexShader !== vs) { cloudVert.vertexShader = vs; cloudVert.needsUpdate = true; }
    const fs = applyLightingFixAerial(aerialBase, f);
    if (aerialFx.getFragmentShader() !== fs) aerialFx.setFragmentShader(fs);   // EffectPass 가 change 사건으로 다시 합칩니다
  };
  withDeferredVariantRefresh(genusMats, () => {
    applyCloudLight();
    applyLightingFix();
    const initGrain = { refine: opt.refineOnHit, sunLowpass: opt.sunLowpass, erode: opt.erodeCentered, jitter: opt.jitterMode };
    for (const m of genusMats) {
      if (opt.refineOnHit || opt.sunLowpass || opt.erodeCentered || opt.jitterMode) {
        setGrainKnobs(m, initGrain, opt.erodePixelAngleDeg);
      }
      if (opt.diffuse) setGenusDiffuse(m, opt.diffuse);
      if (opt.keepIceShaderLoaded) setGenusPhysics(m, [], false, true);
    }
  });
  if (!options.precomputed) await new Promise<void>(r => setTimeout(r, 0));

  return { opt, lightingFlags, baseMarch, camera, scene, atmosphereParams, ptimes, ptime, ptimeReport, ckpt, aerial, clouds, applySunLight, applyMaxRay, TAKRAM_SUN_LITE_MARCH, TAKRAM_SUN_LITE_INTERACT, syncBillowInteractionUniform, applyPrimaryMarch, physLight, isAdreno, takramSun, takramSunLite, resolvedSunMarch, bakeEnabled, bakeActive, applySunMarch, applyInteractionLod, CFW, lodUniforms, updateLod, setTerrainDistance, setWaterWind, AIR_OPACITY, applyCloudAir, applyHaze, setCloudAlphaOut, farSunTexPool, getMacroPairTex, gpuWeatherSim, gpuWeatherTile, gpuFarSun, gpuCloudGrowthSim, customCloudPass, cancelRefine, setFarAirShade, setSunMaxM, applyFarSun, applyFarSunAsync, waveCacheMap, waveGpuLru, GPU_WAVE_TEX_MAX, ensureWaveGpuTex, waveCacheGet, waveCachePut, genusMats, ensureTakramShadowPatched, applyCloudLight, cloudVert, cloudVertBase, aerialFx, applyLightingFix, sun, vst };
}
export type VolC1 = VolC0 & Awaited<ReturnType<typeof runVolStage0>>;
