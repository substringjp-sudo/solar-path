/**
 * customCloudPass.ts — ForeScape 자체 모바일 최적화 볼륨 구름 렌더러 (1~2단계).
 *
 * `@takram/three-clouds` 의 문자열 치환 패치와 무거운 4패스(ShadowPass + ShadowResolve + CloudsPass + CloudsResolve)
 * 구조를 대체하기 위한 네이티브 WebGL2/GLSL3 2패스 엔진입니다.
 *
 * 설계 핵심:
 *  1. **ShadowPass 완전 제거**: 경량 3~4스텝 태양 행진 + 원거리 일사 맵(`farSun`) + 6옥타브 해석 다중산란으로
 *     모바일 TBDR GPU(Adreno / Apple GPU)의 프레임버퍼 대역폭을 절반 이하로 축소.
 *  2. **샘플러 15개 고정**: 모바일 WebGL2 한도(16개) 대비 1유닛 여유 (15번째 = 해 쪽 굽기 tSunBake)
 *     (tWeather, tMacro, tMacroLut, tShape, tTerrainDist, tFarSun, tTransmittance, tIrradiance, tNoiseTile, tWave, tGrowth, tCity, tScattering, tSingleMieScattering).
 *     매크로 문턱 LUT(64×1 RGBA DataTexture)를 하드웨어 선형 보간 텍스처로 직결해 동적 배열 인덱싱 컴파일 폭증 제거.
 *  3. **네이티브 형태 물리 1:1 이식**: 2중 시트(genusSheetB 37°·1.618× + 3D 높이 전이) + 장파장 비주기 변조(genusLsField)
 *     → 매크로 히스토그램 문턱 LUT 컷 + A|B 쌍 보간 → 고적운·층적운 세포 무늬(cells) → 운종별 수직 단면(gDome/gLens/gDomeL)
 *     → 적운 꽃양배추 표면 혹(billow, 2옥타브×9방향) / 파동장(wave) → 3D 침식·카빙·권운 실타래
 *     → `densityProfile` + `scatteringCoefficient` 소광 계수 1:1 일치.
 *  4. **해석적 층간 빈 공간 점프(Analytical Shell Skipping) + 기본 highp / 부분 mediump 정밀도 지정**:
 *     층 사이 수 km 빈 공기를 1스텝에 건너뛰어 3층 복합 장면에서도 구름 내부 보폭을 정밀 유지.
 *  5. **네이티브 2×2(1/4) 체커보드 시간 업스케일 + 시간 수렴 TAA**:
 *     정지 화면에서도 활성 셀을 히스토리와 시간 누적 블렌딩해 2×2 체커보드 격자 없이 16프레임 내 매끄럽게 수렴.
 */
import type { GroundBounce } from './groundBounce';
import {
  GLSL3,
  Color,
  Matrix4,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  RawShaderMaterial,
  Scene,
  Texture,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three';
import { makeBillowDirections, makeFallback2D, makeFallback3D, makeCloudRT, makeMarchMaterial, makeResolveMaterial } from './customCloudPassResources';
import { createCloudSunBake, createSunBakeUniforms } from './customCloudSunBake';
import { createCloudDistBake, createDistBakeUniforms } from './customCloudDistBake';

/** 2×2 Bayer 체커보드 순서 (4프레임에 걸쳐 전체 격자 완전 수렴). */
const BAYER_2X2: readonly [number, number][] = [
  [0, 0], [1, 1], [1, 0], [0, 1],
];

export interface CustomCloudRenderInput {
  camPosEcef: Vector3;
  camToEcef: Matrix4;
  invProj: Matrix4;
  viewProjEcef: Matrix4;
  sunDir: Vector3;
  moonDir?: Vector3;
  moonIrrRatio?: number;
  earthRadiusM: number;
  atmosTopM: number;
  originM: Vector3;
  east: Vector3;
  north: Vector3;
  tileM: number;
  macroExtentM: number;
  macroOn: boolean;
  macroMix: number;
  macroLutTex?: Texture | null;
  macroDriftU?: Vector4;
  macroDriftV?: Vector4;
  weatherTex: Texture | null;
  macroTex: Texture | null;
  shapeTex: Texture | null;
  terrainDistTex: Texture | null;
  farSunTex: Texture | null;
  farSunWeight: number;
  farSunHalfM: number;
  transmittanceTex: Texture | null;
  irradianceTex: Texture | null;
  scatteringTex?: Texture | null;
  singleMieScatteringTex?: Texture | null;
  noiseTileTex?: Texture | null;
  waveTex?: Texture | null;
  minHeightsM: Vector4;
  maxHeightsM: Vector4;
  densityScales: Vector4;
  profExpTerms?: Vector4;
  profExponents?: Vector4;
  profLinearTerms?: Vector4;
  profConstTerms?: Vector4;
  extUnit?: number;
  shapeRepeat?: Vector3;
  shapeOffset?: Vector3;
  densPow: Vector4;
  thin?: Vector4;
  tauVar?: Vector4;
  iceFrac: Vector4;
  driftU: Vector4;
  driftV: Vector4;
  driftKmU?: Vector4;
  driftKmV?: Vector4;
  macroBandIdx: Vector4;
  life?: Vector4;
  lifeW?: number; cycle?: Vector4; cycleAmp?: Vector4; // cycle·cycleAmp: 레인별 덩어리 생애 시계(주기 수)·진폭(setGenusCycle)
  sheetOn?: boolean;
  lsAmt?: number;
  genusOn?: Vector4;
  genusMode?: Vector4;
  genusBase?: Vector4;
  genusTop?: Vector4;
  genusEdge?: Vector4;
  genusAO?: Vector4;
  genusFloor?: Vector4;
  beamTrans?: Vector4;
  erode?: Vector4;
  carve?: Vector4;
  wisp?: Vector4;
  grain?: Vector4;
  grainDir?: Vector4;
  cellAmp?: Vector4;
  cellLamKm?: Vector4;
  cellDir?: Vector4;
  turbulence?: Vector4;
  billowOn?: boolean;
  billowLanes?: Vector4;
  billowP?: Vector4;
  waveOn?: boolean;
  waveBox?: Vector4;
  waveP?: Vector4;
  waveDriftM?: Vector2;
  pixelAngleRad?: number;
  solarIrradiance: Vector3;
  sunRadToLum?: Vector3;
  skyRadToLum?: Vector3;
  cityUp: Vector3;
  nightCloudAmb?: Vector3;
  cityTex?: Texture | null;
  cityTexOn?: boolean;
  cityExtentM?: number;
  cityShiftM?: Vector2;
  cityFallback?: number;
  hazeP: Vector2;
  hazeL: Vector4;
  hazeG: Vector4;
  cloudAirShade: number;
  cloudSkyT: number;
  /** 둘레 구름 그늘(airRegion.ts, 앱 합성의 airR 과 같은 값). 없으면 관측점 값만 */
  airR?: readonly Vector4[];
  moonLightW?: number;
  diff3D?: number;
  skyLightScale?: number;
  /** 구름 아래 땅의 반사율(groundBounce.ts) */
  ground?: GroundBounce;
  maxRayM: number;
  minStepM: number;
  maxSteps: number;
  sunSteps: number;
  temporalUpscale: boolean;
  temporalAlpha: number;
  camMotion: number;
  // ── 네이티브 +@ 볼륨 물리 확장 ──
  lightningPos?: Vector4;
  lightningColor?: Vector4;
  godRayIntensity?: number;
  rainShaftIntensity?: number;
  rainBaseM?: number;
  orographicP?: Vector4;
  anvilLanes?: Vector4;
  convectionPhase?: number;
  growthTex?: Texture | null;
  growthOn?: boolean;
  growthExtentM?: number;
  growthStrength?: number;
  fastScrub?: boolean;
  jitterGrid?: Vector2;
  /** 해 쪽 먼 광학두께 미리 굽기(customCloudSunBake.ts). */
  sunBake?: boolean;
}

export interface CustomCloudCompileTarget {
  label: string;
  scene: Scene;
  camera: OrthographicCamera;
  material: RawShaderMaterial;
}

export interface CustomCloudPass {
  /** `AerialPerspectiveEffect.overlay.map` 에 연결할 premultiplied HDR RGBA 텍스처. */
  readonly texture: Texture;
  /** MRT 1번 출력: (frontDistKm, transmittance, opticalDepthProxy, hitValid). */
  readonly depthTexture: Texture;
  readonly active: boolean;
  /** 구름을 한 번이라도 그렸는지. */
  readonly marched: boolean;
  /** 셰이더를 기다리는 동안 빈(투명) 결과를 냅니다. */
  readonly waiting: boolean;
  setWaiting(waiting: boolean): void;
  setActive(active: boolean): void;
  getCompileTargets(): CustomCloudCompileTarget[];
  render(renderer: WebGLRenderer, input: CustomCloudRenderInput): Texture;
  setSize(width: number, height: number, resolutionScale?: number): void;
  resetHistory(): void;
  dispose(): void;
}

export function createCustomCloudPass(
  width: number,
  height: number,
  initialScale = 0.5,
  initialActive = true,
  sunBakeAllowed = false,
  distBakeAllowed = false,
  /** 먼 지평선 구름 · 빛내림/비를 따로 컴파일(Windows FXC 시간 단축). 그림은 한 셰이더와 같음. */
  splitStages = false,
): CustomCloudPass {
  let active = initialActive;
  let fullW = Math.max(1, Math.round(width * initialScale));
  let fullH = Math.max(1, Math.round(height * initialScale));
  let allocFullW = active ? fullW : 1;
  let allocFullH = active ? fullH : 1;
  let curW = active ? Math.max(1, Math.ceil(fullW / 2)) : 1;
  let curH = active ? Math.max(1, Math.ceil(fullH / 2)) : 1;
  let allocCurW = curW;
  let allocCurH = curH;
  let resScale = initialScale;
  let lastUpscale = true;
  let marched = false;
  let waiting = false;
  let blankReady = false;
  const clearColor = new Color();
  const farOrderIdx = [0, 1, 2, 3];

  let currentRT = makeCloudRT(allocCurW, allocCurH);
  let historyRTs: [WebGLRenderTarget, WebGLRenderTarget] = [
    makeCloudRT(allocFullW, allocFullH),
    makeCloudRT(allocFullW, allocFullH),
  ];
  let histIdx = 0;
  let hasHistory = false;
  let frameCount = 0;
  const prevViewProj = new Matrix4();

  const fallbackZero = makeFallback2D(0, 0, 0, 0);
  const fallbackOne = makeFallback2D(255, 255, 255, 255);
  const fallbackWave3D = makeFallback3D();

  const quadGeo = new PlaneGeometry(2, 2);
  const orthoCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const marchMat = makeMarchMaterial({
    tWeather: { value: fallbackZero },
    tMacro: { value: fallbackOne },
    tMacroLut: { value: fallbackZero },
    tShape: { value: null },
    tTerrainDist: { value: fallbackZero },
    tFarSun: { value: fallbackOne },
    tTransmittance: { value: fallbackOne },
    tIrradiance: { value: fallbackZero },
    tNoiseTile: { value: fallbackOne },
    tWave: { value: fallbackWave3D },
    tGrowth: { value: fallbackZero },
    tCity: { value: fallbackZero },
    tScattering: { value: fallbackWave3D },
    tSingleMieScattering: { value: fallbackWave3D },
    uHasScatteringLut: { value: 0 },
    uGrowthOn: { value: 0 },
    uGrowthExtentM: { value: 24000 },
    uGrowthStrength: { value: 0.55 },
    uInvProj: { value: new Matrix4() },
    uCamToEcef: { value: new Matrix4() },
    uCamPosEcef: { value: new Vector3() },
    uSunDir: { value: new Vector3(0, 1, 0) },
    uMoonDir: { value: new Vector3(0, -1, 0) },
    uMoonIrrRatio: { value: 0 },
    uEarthRadiusM: { value: 6360000 },
    uAtmosTopM: { value: 6420000 },
    uFullSize: { value: new Vector2(fullW, fullH) },
    uActiveCell: { value: new Vector2(0, 0) },
    uUpscaleOn: { value: 1 },
    uFrameIdx: { value: 0 },
    uJitterGrid: { value: new Vector2(480, 480) },
    uMaxRayM: { value: 100000 },
    uMinStepM: { value: 50 },
    uPixelAngle: { value: 0.0015 },
    uMaxSteps: { value: 96 },
    uSunSteps: { value: 4 },
    uOriginM: { value: new Vector3() },
    uEast: { value: new Vector3(1, 0, 0) },
    uNorth: { value: new Vector3(0, 1, 0) },
    uTileM: { value: 24000 },
    uMacroExtentM: { value: 768000 },
    uMacroOn: { value: 0 },
    uMacroMix: { value: 0 },
    uMacroTexInfo: { value: new Vector2(0, 0.004) },
    uMacroDriftU: { value: new Vector4() },
    uMacroDriftV: { value: new Vector4() },
    uTerrainOn: { value: 0 },
    uFarSunOn: { value: 0 },
    uFarSunWeight: { value: 0 },
    uFarSunHalfM: { value: 150000 },
    uFarHorizonOn: { value: 1 },
    uFarOrder: { value: new Vector4(0, 1, 2, 3) },
    uMinHeightsM: { value: new Vector4() },
    uMaxHeightsM: { value: new Vector4() },
    uDensityScales: { value: new Vector4() },
    uProfExpTerms: { value: new Vector4(0, 0, 0, 0) },
    uProfExponents: { value: new Vector4(0, 0, 0, 0) },
    uProfLinearTerms: { value: new Vector4(0.75, 0.75, 0.75, 0.75) },
    uProfConstTerms: { value: new Vector4(0.25, 0.25, 0.25, 0.25) },
    uExtUnit: { value: 0.04 },
    uShapeRepeat: { value: new Vector3(3e-4, 3e-4, 3e-4) },
    uShapeOffset: { value: new Vector3() },
    uDensPow: { value: new Vector4(0.7, 0.7, 0.7, 0.7) },
    uThin: { value: new Vector4() },
    uTauVar: { value: new Vector4() },
    uTauVarMean: { value: new Vector4(1, 1, 1, 1) },
    uIceFrac: { value: new Vector4() },
    uDriftU: { value: new Vector4() },
    uDriftV: { value: new Vector4() },
    uDriftKmU: { value: new Vector4() },
    uDriftKmV: { value: new Vector4() },
    uMacroBandIdx: { value: new Vector4(-1, -1, -1, -1) },
    uLife: { value: new Vector4() },
    uLifeW: { value: 0 }, uCycle: { value: new Vector4() }, uCycleAmp: { value: new Vector4() },
    uSheetOn: { value: 1 },
    uLsAmt: { value: 0.45 },
    uGenusOn: { value: new Vector4() },
    uGenusMode: { value: new Vector4() },
    uGenusBase: { value: new Vector4(0.15, 0.15, 0.15, 0.15) },
    uGenusTop: { value: new Vector4(1, 1, 1, 1) },
    uGenusEdge: { value: new Vector4(4, 4, 4, 4) },
    uGenusAO: { value: new Vector4(1, 1, 1, 1) },
    uGenusFloor: { value: new Vector4() },
    uBeamTrans: { value: new Vector4(1, 1, 1, 1) },
    uErode: { value: new Vector4(0.45, 0.45, 0.45, 0.45) },
    uCarve: { value: new Vector4() },
    uWisp: { value: new Vector4() },
    uGrain: { value: new Vector4(1, 1, 1, 1) },
    uGrainDir: { value: new Vector4() },
    uCellAmp: { value: new Vector4() },
    uCellLamKm: { value: new Vector4(1, 1, 1, 1) },
    uCellDir: { value: new Vector4() },
    uTurbulence: { value: new Vector4(0.45, 0.45, 0.45, 0.45) },
    uBillowOn: { value: 0 },
    uBillowLanes: { value: new Vector4() },
    uBillowP: { value: new Vector4(400, 0.3, 0, 1) },
    uBillowDir: { value: makeBillowDirections(1) },
    uWaveOn: { value: 0 },
    uWaveBox: { value: new Vector4(15000, 0, 1000, 0) },
    uWaveP: { value: new Vector4(0, 0, 3, 0) },
    uWaveDriftM: { value: new Vector2() },
    uSolarIrradiance: { value: new Vector3(1.474, 1.8504, 1.91198) },
    uSunRadToLum: { value: new Vector3(1.2974946, 0.9238893, 0.8779369) },
    uSkyRadToLum: { value: new Vector3(1.5184762, 0.9417393, 0.8625578) },
    uCityUp: { value: new Vector3() },
    uNightCloudAmb: { value: new Vector3() },
    uCityTexOn: { value: 0 },
    uCityExtentM: { value: 120000 },
    uCityShiftM: { value: new Vector2() },
    uCityFallback: { value: 0 },
    uHazeP: { value: new Vector2(0, 1) },
    uHazeL: { value: new Vector4(0, 1, 0.1, 1.5) },
    uHazeG: { value: new Vector4(1, 0, 0, 0) },
    uCloudAirShade: { value: 0 },
    uCloudSkyT: { value: 1 },
    uAirR: { value: Array.from({ length: 8 }, () => new Vector4()) },
    uAirRegOn: { value: 0 },
    uDiff3D: { value: 0 },
    uSkyLightScale: { value: 1 },
    uGroundR: { value: Array.from({ length: 8 }, () => new Vector4(0.1, 0.1, 0.1, 0.1)) },
    uGround0: { value: 0.1 },
    uLightningPos: { value: new Vector4(0, 0, 0, 1200) },
    uLightningColor: { value: new Vector4(0.82, 0.90, 1.0, 0) },
    uGodRayIntensity: { value: 0 },
    uRainShaftIntensity: { value: 0 },
    uRainBaseM: { value: 1200 },
    uOrographicP: { value: new Vector4(0, 450, 0, 320) },
    uAnvilLanes: { value: new Vector4() },
    uConvectionPhase: { value: 0.5 },
    ...createSunBakeUniforms(fallbackZero),
    ...createDistBakeUniforms(fallbackZero),
  }, distBakeAllowed, sunBakeAllowed, splitStages ? 'MARCH' : undefined);
  // 나눠 그리기: 같은 uniforms 객체를 함께 씀(갱신은 한 번).
  const farMat = splitStages ? makeMarchMaterial(marchMat.uniforms, distBakeAllowed, false, 'FAR') : null;
  const subMat = splitStages ? makeMarchMaterial(marchMat.uniforms, distBakeAllowed, false, 'SUB') : null;
  const sunBake = createCloudSunBake(marchMat.uniforms, orthoCam, sunBakeAllowed, distBakeAllowed);
  const distBake = createCloudDistBake(marchMat.uniforms, orthoCam, distBakeAllowed);

  const resolveMat = makeResolveMaterial(currentRT, historyRTs[0], fullW, fullH, curW, curH);

  const marchScene = new Scene();
  marchScene.add(new Mesh(quadGeo, marchMat));
  const farScene = new Scene();
  if (farMat) farScene.add(new Mesh(quadGeo, farMat));
  const subScene = new Scene();
  if (subMat) subScene.add(new Mesh(quadGeo, subMat));
  const resolveScene = new Scene();
  resolveScene.add(new Mesh(quadGeo, resolveMat));

  // 고수위(high-water-mark) 버퍼 유지: 업스케일 전환이나 해상도 축소 시 GPU FBO 재할당(0회) 없이 뷰포트 스케일만 갱신
  const syncCurrentSize = (upscale: boolean) => {
    lastUpscale = upscale;
    if (!active) return;
    const nextW = upscale ? Math.max(1, Math.ceil(fullW / 2)) : fullW;
    const nextH = upscale ? Math.max(1, Math.ceil(fullH / 2)) : fullH;
    curW = nextW;
    curH = nextH;
    if (nextW > allocCurW || nextH > allocCurH) {
      allocCurW = Math.max(allocCurW, nextW);
      allocCurH = Math.max(allocCurH, nextH);
      currentRT.setSize(allocCurW, allocCurH);
    }
  };

  const applyActiveStorage = (nextActive: boolean) => {
    active = nextActive;
    if (!active) {
      if (allocFullW !== 1 || allocFullH !== 1) {
        allocFullW = 1;
        allocFullH = 1;
        historyRTs[0].setSize(1, 1);
        historyRTs[1].setSize(1, 1);
      }
      if (allocCurW !== 1 || allocCurH !== 1) {
        allocCurW = 1;
        allocCurH = 1;
        curW = 1;
        curH = 1;
        currentRT.setSize(1, 1);
      }
      hasHistory = false;
      return;
    }
    if (allocFullW !== fullW || allocFullH !== fullH) {
      allocFullW = fullW;
      allocFullH = fullH;
      historyRTs[0].setSize(fullW, fullH);
      historyRTs[1].setSize(fullW, fullH);
    }
    syncCurrentSize(lastUpscale);
    hasHistory = false;
  };

  return {
    get texture(): Texture {
      return historyRTs[histIdx].textures[0];
    },

    get depthTexture(): Texture {
      return historyRTs[histIdx].textures[1];
    },

    get active(): boolean {
      return active;
    },

    get marched(): boolean {
      return marched;
    },

    get waiting(): boolean {
      return waiting;
    },

    setWaiting(next: boolean) {
      if (next && !waiting) blankReady = false;
      waiting = next;
    },

    setActive(nextActive: boolean) {
      if (active === nextActive) return;
      applyActiveStorage(nextActive);
    },

    getCompileTargets(): CustomCloudCompileTarget[] {
      const bakes = [sunBake.getCompileTarget(), distBake.getCompileTarget()].filter(t => t !== null) as CustomCloudCompileTarget[];
      return [
        ...(farMat ? [{ label: 'vol:customCloudFar', scene: farScene, camera: orthoCam, material: farMat }] : []),
        ...(subMat ? [{ label: 'vol:customCloudSub', scene: subScene, camera: orthoCam, material: subMat }] : []),
        { label: 'vol:customCloudMarch', scene: marchScene, camera: orthoCam, material: marchMat },
        { label: 'vol:customCloudResolve', scene: resolveScene, camera: orthoCam, material: resolveMat },
        ...bakes,
      ];
    },

    setSize(w: number, h: number, scale?: number) {
      if (scale != null && Number.isFinite(scale)) resScale = Math.max(0.2, Math.min(1, scale));
      const nw = Math.max(1, Math.round(w * resScale));
      const nh = Math.max(1, Math.round(h * resScale));
      if (nw === fullW && nh === fullH) return;
      fullW = nw;
      fullH = nh;
      if (!active) {
        hasHistory = false;
        return;
      }
      allocFullW = fullW;
      allocFullH = fullH;
      historyRTs[0].setSize(fullW, fullH);
      historyRTs[1].setSize(fullW, fullH);
      blankReady = false;
      syncCurrentSize(lastUpscale);
      hasHistory = false;
    },

    resetHistory() {
      hasHistory = false;
      sunBake.invalidate();
      distBake.invalidate();
    },

    render(renderer: WebGLRenderer, input: CustomCloudRenderInput): Texture {
      if (!input.shapeTex) return historyRTs[histIdx].textures[0];
      if (!active) applyActiveStorage(true);
      syncCurrentSize(input.temporalUpscale);
      if (waiting) {
        if (!blankReady) {
          const prev = renderer.getRenderTarget();
          const alpha = renderer.getClearAlpha();
          renderer.getClearColor(clearColor);
          renderer.setClearColor(0x000000, 0);
          for (const rt of historyRTs) { renderer.setRenderTarget(rt); renderer.clear(true, false, false); }
          renderer.setClearColor(clearColor, alpha);
          renderer.setRenderTarget(prev);
          blankReady = true;
        }
        hasHistory = false;
        return historyRTs[histIdx].textures[0];
      }

      const cell = BAYER_2X2[frameCount & 3];
      const u = marchMat.uniforms;
      u.tWeather.value = input.weatherTex ?? fallbackZero;
      u.tMacro.value = input.macroTex ?? fallbackOne;
      u.tMacroLut.value = input.macroLutTex ?? fallbackZero;
      u.tShape.value = input.shapeTex;
      u.tTerrainDist.value = input.terrainDistTex ?? fallbackZero;
      u.tFarSun.value = input.farSunTex ?? fallbackOne;
      u.tTransmittance.value = input.transmittanceTex ?? fallbackOne;
      u.tIrradiance.value = input.irradianceTex ?? fallbackZero;
      u.tNoiseTile.value = input.noiseTileTex ?? fallbackOne;
      u.tWave.value = input.waveTex ?? fallbackWave3D;
      u.tGrowth.value = input.growthTex ?? fallbackZero;
      u.tCity.value = input.cityTex ?? fallbackZero;
      u.tScattering.value = input.scatteringTex ?? fallbackWave3D;
      u.tSingleMieScattering.value = input.singleMieScatteringTex ?? fallbackWave3D;
      u.uHasScatteringLut.value = input.scatteringTex && input.singleMieScatteringTex ? 1 : 0;
      u.uGrowthOn.value = input.growthOn && input.growthTex ? 1 : 0;
      u.uGrowthExtentM.value = input.growthExtentM ?? 24000;
      u.uGrowthStrength.value = input.growthStrength ?? 0.55;
      (u.uInvProj.value as Matrix4).copy(input.invProj);
      (u.uCamToEcef.value as Matrix4).copy(input.camToEcef);
      (u.uCamPosEcef.value as Vector3).copy(input.camPosEcef);
      (u.uSunDir.value as Vector3).copy(input.sunDir);
      if (input.moonDir) (u.uMoonDir.value as Vector3).copy(input.moonDir);
      u.uMoonIrrRatio.value = input.moonIrrRatio ?? 0;
      u.uEarthRadiusM.value = input.earthRadiusM;
      u.uAtmosTopM.value = input.atmosTopM;
      (u.uFullSize.value as Vector2).set(fullW, fullH);
      (u.uActiveCell.value as Vector2).set(cell[0], cell[1]);
      u.uUpscaleOn.value = input.temporalUpscale ? 1 : 0;
      u.uFrameIdx.value = frameCount;
      if (input.jitterGrid) (u.uJitterGrid.value as Vector2).copy(input.jitterGrid); else (u.uJitterGrid.value as Vector2).set(480, 480);
      u.uMaxRayM.value = input.maxRayM;
      u.uMinStepM.value = input.minStepM;
      u.uPixelAngle.value = input.pixelAngleRad ?? 0.0015;
      u.uMaxSteps.value = Math.max(16, Math.min(128, Math.round(input.maxSteps)));
      u.uSunSteps.value = Math.max(1, Math.min(4, Math.round(input.sunSteps)));
      (u.uOriginM.value as Vector3).copy(input.originM);
      (u.uEast.value as Vector3).copy(input.east);
      (u.uNorth.value as Vector3).copy(input.north);
      u.uTileM.value = input.tileM;
      u.uMacroExtentM.value = input.macroExtentM;
      u.uMacroOn.value = input.macroOn && input.macroTex && input.macroLutTex ? 1 : 0;
      u.uMacroMix.value = input.macroMix;
      const mImg = input.macroTex?.image as { width?: number; height?: number } | undefined;
      const mW = mImg?.width ?? 1;
      const mH = Math.max(1, mImg?.height ?? 1);
      (u.uMacroTexInfo.value as Vector2).set(mW > mH ? 1 : 0, 0.5 / mH);
      if (input.macroDriftU) (u.uMacroDriftU.value as Vector4).copy(input.macroDriftU);
      else (u.uMacroDriftU.value as Vector4).set(0, 0, 0, 0);
      if (input.macroDriftV) (u.uMacroDriftV.value as Vector4).copy(input.macroDriftV);
      else (u.uMacroDriftV.value as Vector4).set(0, 0, 0, 0);
      u.uTerrainOn.value = input.terrainDistTex ? 1 : 0;
      u.uFarSunOn.value = input.farSunTex ? 1 : 0;
      u.uFarSunWeight.value = input.farSunWeight;
      u.uFarSunHalfM.value = input.farSunHalfM;
      (u.uMinHeightsM.value as Vector4).copy(input.minHeightsM);
      (u.uMaxHeightsM.value as Vector4).copy(input.maxHeightsM);
      (u.uDensityScales.value as Vector4).copy(input.densityScales);
      if (input.profExpTerms) (u.uProfExpTerms.value as Vector4).copy(input.profExpTerms);
      else (u.uProfExpTerms.value as Vector4).set(0, 0, 0, 0);
      if (input.profExponents) (u.uProfExponents.value as Vector4).copy(input.profExponents);
      else (u.uProfExponents.value as Vector4).set(0, 0, 0, 0);
      if (input.profLinearTerms) (u.uProfLinearTerms.value as Vector4).copy(input.profLinearTerms);
      else (u.uProfLinearTerms.value as Vector4).set(0.75, 0.75, 0.75, 0.75);
      if (input.profConstTerms) (u.uProfConstTerms.value as Vector4).copy(input.profConstTerms);
      else (u.uProfConstTerms.value as Vector4).set(0.25, 0.25, 0.25, 0.25);
      u.uExtUnit.value = input.extUnit ?? 0.04;
      if (input.shapeRepeat) (u.uShapeRepeat.value as Vector3).copy(input.shapeRepeat);
      else (u.uShapeRepeat.value as Vector3).set(3e-4, 3e-4, 3e-4);
      if (input.shapeOffset) (u.uShapeOffset.value as Vector3).copy(input.shapeOffset);
      else (u.uShapeOffset.value as Vector3).set(0, 0, 0);
      (u.uDensPow.value as Vector4).copy(input.densPow);
      if (input.thin) (u.uThin.value as Vector4).copy(input.thin);
      else (u.uThin.value as Vector4).set(0, 0, 0, 0);
      if (input.tauVar) (u.uTauVar.value as Vector4).copy(input.tauVar);
      else (u.uTauVar.value as Vector4).set(0, 0, 0, 0);
      for (let i = 0; i < 4; i++) (u.uTauVarMean.value as Vector4).setComponent(i, Math.exp(-0.35 * (u.uTauVar.value as Vector4).getComponent(i)));
      (u.uIceFrac.value as Vector4).copy(input.iceFrac);
      (u.uDriftU.value as Vector4).copy(input.driftU);
      (u.uDriftV.value as Vector4).copy(input.driftV);
      if (input.driftKmU) (u.uDriftKmU.value as Vector4).copy(input.driftKmU);
      else (u.uDriftKmU.value as Vector4).set(0, 0, 0, 0);
      if (input.driftKmV) (u.uDriftKmV.value as Vector4).copy(input.driftKmV);
      else (u.uDriftKmV.value as Vector4).set(0, 0, 0, 0);
      (u.uMacroBandIdx.value as Vector4).copy(input.macroBandIdx);
      if (input.life) (u.uLife.value as Vector4).copy(input.life);
      else (u.uLife.value as Vector4).set(0, 0, 0, 0);
      u.uLifeW.value = input.lifeW ?? 0; if (input.cycle && input.cycleAmp) { (u.uCycle.value as Vector4).copy(input.cycle); (u.uCycleAmp.value as Vector4).copy(input.cycleAmp); } else (u.uCycleAmp.value as Vector4).set(0, 0, 0, 0);
      u.uSheetOn.value = input.sheetOn === false ? 0 : 1;
      u.uLsAmt.value = input.lsAmt ?? 0.45;
      if (input.genusOn) (u.uGenusOn.value as Vector4).copy(input.genusOn);
      else (u.uGenusOn.value as Vector4).set(0, 0, 0, 0);
      if (input.genusMode) (u.uGenusMode.value as Vector4).copy(input.genusMode);
      else (u.uGenusMode.value as Vector4).set(0, 0, 0, 0);
      if (input.genusBase) (u.uGenusBase.value as Vector4).copy(input.genusBase);
      else (u.uGenusBase.value as Vector4).set(0.15, 0.15, 0.15, 0.15);
      if (input.genusTop) (u.uGenusTop.value as Vector4).copy(input.genusTop);
      else (u.uGenusTop.value as Vector4).set(1, 1, 1, 1);
      if (input.genusEdge) (u.uGenusEdge.value as Vector4).copy(input.genusEdge);
      else (u.uGenusEdge.value as Vector4).set(4, 4, 4, 4);
      if (input.genusAO) (u.uGenusAO.value as Vector4).copy(input.genusAO);
      else (u.uGenusAO.value as Vector4).set(1, 1, 1, 1);
      if (input.genusFloor) (u.uGenusFloor.value as Vector4).copy(input.genusFloor);
      else (u.uGenusFloor.value as Vector4).set(0, 0, 0, 0);
      if (input.beamTrans) (u.uBeamTrans.value as Vector4).copy(input.beamTrans);
      else (u.uBeamTrans.value as Vector4).set(1, 1, 1, 1);
      if (input.erode) (u.uErode.value as Vector4).copy(input.erode);
      else (u.uErode.value as Vector4).set(0.45, 0.45, 0.45, 0.45);
      if (input.carve) (u.uCarve.value as Vector4).copy(input.carve);
      else (u.uCarve.value as Vector4).set(0, 0, 0, 0);
      if (input.wisp) (u.uWisp.value as Vector4).copy(input.wisp);
      else (u.uWisp.value as Vector4).set(0, 0, 0, 0);
      if (input.grain) (u.uGrain.value as Vector4).copy(input.grain);
      else (u.uGrain.value as Vector4).set(1, 1, 1, 1);
      if (input.grainDir) (u.uGrainDir.value as Vector4).copy(input.grainDir);
      else (u.uGrainDir.value as Vector4).set(0, 0, 0, 0);
      if (input.cellAmp) (u.uCellAmp.value as Vector4).copy(input.cellAmp);
      else (u.uCellAmp.value as Vector4).set(0, 0, 0, 0);
      if (input.cellLamKm) (u.uCellLamKm.value as Vector4).copy(input.cellLamKm);
      else (u.uCellLamKm.value as Vector4).set(1, 1, 1, 1);
      if (input.cellDir) (u.uCellDir.value as Vector4).copy(input.cellDir);
      else (u.uCellDir.value as Vector4).set(0, 0, 0, 0);
      if (input.turbulence) (u.uTurbulence.value as Vector4).copy(input.turbulence);
      else (u.uTurbulence.value as Vector4).set(0.45, 0.45, 0.45, 0.45);
      u.uBillowOn.value = input.billowOn ? 1 : 0;
      if (input.billowLanes) (u.uBillowLanes.value as Vector4).copy(input.billowLanes);
      else (u.uBillowLanes.value as Vector4).set(0, 0, 0, 0);
      if (input.billowP) (u.uBillowP.value as Vector4).copy(input.billowP);
      else (u.uBillowP.value as Vector4).set(400, 0.3, 0, 1);
      u.uWaveOn.value = input.waveOn && input.waveTex ? 1 : 0;
      if (input.waveBox) (u.uWaveBox.value as Vector4).copy(input.waveBox);
      else (u.uWaveBox.value as Vector4).set(15000, 0, 1000, 0);
      if (input.waveP) (u.uWaveP.value as Vector4).copy(input.waveP);
      else (u.uWaveP.value as Vector4).set(0, 0, 3, 0);
      if (input.waveDriftM) (u.uWaveDriftM.value as Vector2).copy(input.waveDriftM);
      else (u.uWaveDriftM.value as Vector2).set(0, 0);
      (u.uSolarIrradiance.value as Vector3).copy(input.solarIrradiance);
      if (input.sunRadToLum) (u.uSunRadToLum.value as Vector3).copy(input.sunRadToLum);
      if (input.skyRadToLum) (u.uSkyRadToLum.value as Vector3).copy(input.skyRadToLum);
      (u.uCityUp.value as Vector3).copy(input.cityUp);
      if (input.nightCloudAmb) (u.uNightCloudAmb.value as Vector3).copy(input.nightCloudAmb);
      else (u.uNightCloudAmb.value as Vector3).set(0, 0, 0);
      u.uCityTexOn.value = input.cityTexOn && input.cityTex ? 1 : 0;
      u.uCityExtentM.value = input.cityExtentM ?? 120000;
      if (input.cityShiftM) (u.uCityShiftM.value as Vector2).copy(input.cityShiftM);
      else (u.uCityShiftM.value as Vector2).set(0, 0);
      u.uCityFallback.value = input.cityFallback ?? 0;
      (u.uHazeP.value as Vector2).copy(input.hazeP);
      (u.uHazeL.value as Vector4).copy(input.hazeL); (u.uHazeG.value as Vector4).copy(input.hazeG);
      u.uCloudAirShade.value = input.cloudAirShade;
      u.uCloudSkyT.value = input.cloudSkyT;
      u.uAirRegOn.value = input.airR ? 1 : 0;
      if (input.airR) (u.uAirR.value as Vector4[]).forEach((v, k) => v.copy(input.airR![k]));
      u.uDiff3D.value = input.diff3D ?? 0;
      u.uSkyLightScale.value = input.skyLightScale ?? 1;
      if (input.ground) {
        const g = input.ground;
        u.uGround0.value = g.a0;
        (u.uGroundR.value as Vector4[]).forEach((v, k) => v.fromArray(g.q, 4 * k));
      }
      if (input.lightningPos) (u.uLightningPos.value as Vector4).copy(input.lightningPos);
      else (u.uLightningPos.value as Vector4).set(0, 0, 0, 1200);
      if (input.lightningColor) (u.uLightningColor.value as Vector4).copy(input.lightningColor);
      else (u.uLightningColor.value as Vector4).set(0.82, 0.90, 1.0, 0);
      u.uGodRayIntensity.value = input.godRayIntensity ?? 0;
      u.uRainShaftIntensity.value = input.rainShaftIntensity ?? 0;
      u.uRainBaseM.value = input.rainBaseM ?? 1200;
      if (input.orographicP) (u.uOrographicP.value as Vector4).copy(input.orographicP);
      else (u.uOrographicP.value as Vector4).set(0, 450, 0, 320);
      if (input.anvilLanes) (u.uAnvilLanes.value as Vector4).copy(input.anvilLanes);
      else (u.uAnvilLanes.value as Vector4).set(0, 0, 0, 0);
      u.uConvectionPhase.value = input.convectionPhase ?? 0.5;

      // 원거리 지평선 2D 적층용 높은 층→낮은 층(원→근) 인덱스 정렬 (Zero-GC)
      farOrderIdx[0] = 0; farOrderIdx[1] = 1; farOrderIdx[2] = 2; farOrderIdx[3] = 3;
      for (let a = 0; a < 3; a++) {
        for (let b = a + 1; b < 4; b++) {
          const ia = farOrderIdx[a], ib = farOrderIdx[b];
          if (input.minHeightsM.getComponent(ib) > input.minHeightsM.getComponent(ia)) {
            farOrderIdx[a] = ib;
            farOrderIdx[b] = ia;
          }
        }
      }
      (u.uFarOrder.value as Vector4).set(farOrderIdx[0], farOrderIdx[1], farOrderIdx[2], farOrderIdx[3]);
      u.uFarHorizonOn.value = input.weatherTex ? 1 : 0;

      // 대표 재투영 고도 계산 (활성 층의 평균 밑면 + 두께의 30%)
      let reprojSum = 0;
      let reprojW = 0;
      for (let i = 0; i < 4; i++) {
        const ds = input.densityScales.getComponent(i);
        if (ds > 1e-6) {
          const lo = input.minHeightsM.getComponent(i);
          const hi = input.maxHeightsM.getComponent(i);
          reprojSum += (lo + 0.3 * Math.max(0, hi - lo)) * ds;
          reprojW += ds;
        }
      }
      const reprojAltM = reprojW > 0 ? reprojSum / reprojW : 3000;

      const prevTarget = renderer.getRenderTarget();
      const prevAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      try {
        // Pass 0: 구름 분포 지도 → 그 지도를 읽는 해 쪽 먼 광학두께(필요할 때만 — 정지 화면에서는 건너뜀)
        distBake.update(renderer);
        sunBake.update(renderer, !!input.sunBake, distBakeAllowed ? distBake.version() : undefined);
        // Pass 1: Raymarch (고수위 할당 버퍼의 활성 영역 뷰포트에만 렌더)
        currentRT.viewport.set(0, 0, curW, curH);
        renderer.setRenderTarget(currentRT);
        if (farMat) renderer.render(farScene, orthoCam);
        renderer.render(marchScene, orthoCam);
        if (subMat && (u.uGodRayIntensity.value > 0.001 || u.uRainShaftIntensity.value > 0.001)) renderer.render(subScene, orthoCam);

        // Pass 2: Temporal Resolve & Reprojection TAA (MRT Color + Front-Depth)
        const readHist = historyRTs[histIdx];
        const writeHist = historyRTs[1 - histIdx];
        const ru = resolveMat.uniforms;
        ru.tCurrent.value = currentRT.textures[0];
        ru.tHistory.value = readHist.textures[0];
        ru.tCurrentDepth.value = currentRT.textures[1];
        ru.tHistoryDepth.value = readHist.textures[1];
        (ru.uInvProj.value as Matrix4).copy(input.invProj);
        (ru.uCamToEcef.value as Matrix4).copy(input.camToEcef);
        (ru.uPrevViewProj.value as Matrix4).copy(hasHistory ? prevViewProj : input.viewProjEcef);
        (ru.uCamPosEcef.value as Vector3).copy(input.camPosEcef);
        ru.uEarthRadiusM.value = input.earthRadiusM;
        ru.uReprojAltM.value = reprojAltM;
        (ru.uFullSize.value as Vector2).set(fullW, fullH);
        (ru.uCurSize.value as Vector2).set(curW, curH);
        (ru.uCurrentScale.value as Vector2).set(curW / Math.max(1, allocCurW), curH / Math.max(1, allocCurH));
        (ru.uActiveCell.value as Vector2).set(cell[0], cell[1]);
        ru.uUpscaleOn.value = input.temporalUpscale ? 1 : 0;
        ru.uHasHistory.value = hasHistory ? 1 : 0;
        ru.uTemporalAlpha.value = input.temporalAlpha;
        ru.uCamMotion.value = input.camMotion;
        ru.uFastScrub.value = input.fastScrub ? 1 : 0;

        renderer.setRenderTarget(writeHist);
        renderer.render(resolveScene, orthoCam);
        histIdx = 1 - histIdx;
        hasHistory = true;
        marched = true;
        prevViewProj.copy(input.viewProjEcef);
        frameCount++;
      } finally {
        renderer.setRenderTarget(prevTarget);
        renderer.autoClear = prevAutoClear;
      }

      return historyRTs[histIdx].textures[0];
    },

    dispose() {
      currentRT.dispose();
      sunBake.dispose();
      distBake.dispose();
      historyRTs[0].dispose();
      historyRTs[1].dispose();
      marchMat.dispose();
      farMat?.dispose();
      subMat?.dispose();
      resolveMat.dispose();
      quadGeo.dispose();
      fallbackZero.dispose();
      fallbackOne.dispose();
      fallbackWave3D.dispose();
    },
  };
}
