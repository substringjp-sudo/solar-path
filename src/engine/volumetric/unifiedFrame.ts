/**
 * unifiedFrame.ts — 기상 PDE · 카메라 변환 · 볼륨 구름 · 대기/후처리가 공유하는 통합 프레임 상태(Zero-GC).
 *
 * 기존 파이프라인에서는 매 프레임마다 placeCamera / sunSpotGoal / stepGpuWeather / stepCustomClouds 가
 * 각자 Matrix4·Vector3·튜플·파라미터 객체를 새로 할당하고 동일한 ECEF 역행렬·고도 보정·매크로 보간을 중복 계산했습니다.
 * 이 모듈은 프레임당 1회만 갱신되는 단일 공유 스냅샷과 재사용 스크래치 버퍼를 제공해
 * 기상 → 구름 → 대기 → 노출/톤매핑 단계를 유기적으로 연결하고 프레임당 GC 할당을 0으로 유지합니다.
 */
import { Matrix4, Texture, Vector2, Vector3, Vector4 } from 'three';
import type { CustomCloudRenderInput } from './customCloudPass';

export interface UnifiedFrameState {
  // ── 카메라 · ECEF 공유 변환 (placeCamera / setSize / 원점 변경 시에만 재계산) ──
  camViewSerial: number;
  lastSyncedSerial: number;
  lastSsrSerial: number;
  lastObsKmX: number;
  lastObsKmY: number;
  lastFrameRef: string;

  readonly camToEcef: Matrix4;
  readonly invProj: Matrix4;
  readonly ecefToWorld: Matrix4;
  readonly altCorrMat: Matrix4;
  readonly viewProjEcef: Matrix4;
  readonly worldToEcefTmp: Matrix4;
  readonly camRelTmp: Matrix4;

  readonly camPosEcef: Vector3;
  readonly altCorr: Vector3;
  readonly originM: Vector3;
  readonly north: Vector3;
  readonly up: Vector3;
  readonly east: Vector3;
  readonly viewDirEcef: Vector3;
  readonly lookTargetTmp: Vector3;

  // ── 기상 PDE · 매크로 공유 상태 (stepGpuWeather → stepCustomClouds · aerial far2D) ──
  macroTex: Texture | null;
  macroMix: number;
  macroOn: boolean;
  macroExtentM: number;
  readonly windLow: [number, number];
  readonly windMid: [number, number];
  readonly windHigh: [number, number];

  // ── 자체 2패스 구름 패스용 재사용 버퍼 및 파라미터 객체 (프레임당 GC 0) ──
  readonly minH: Vector4;
  readonly maxH: Vector4;
  readonly dens: Vector4;
  readonly profExpTerms: Vector4;
  readonly profExponents: Vector4;
  readonly profLinearTerms: Vector4;
  readonly profConstTerms: Vector4;
  readonly densPow: Vector4;
  readonly ice: Vector4;
  readonly driftU: Vector4;
  readonly driftV: Vector4;
  readonly macroBand: Vector4;
  readonly moonDir: Vector3;
  readonly cityUp: Vector3;
  readonly nightCloudAmb: Vector3;
  readonly cityShiftM: Vector2;
  readonly hazeP: Vector2;
  readonly hazeL: Vector4;
  readonly hazeG: Vector4;
  readonly jitterGrid: Vector2;
  readonly lightningPos: Vector4;
  readonly lightningColor: Vector4;
  readonly orographicP: Vector4;
  readonly anvilLanes: Vector4;
  readonly turbulence: Vector4;
  readonly overlay: { map: Texture };
  readonly cloudInput: CustomCloudRenderInput;

  // ── 진단 통계 ──
  cameraCacheHits: number;
  mergedToneFrames: number;
  splitToneFrames: number;

  invalidateCamera(): void;
}

export function createUnifiedFrameState(initialOverlayTex: Texture, sunDir: Vector3, solarIrradiance: Vector3): UnifiedFrameState {
  const camToEcef = new Matrix4();
  const invProj = new Matrix4();
  const ecefToWorld = new Matrix4();
  const altCorrMat = new Matrix4();
  const viewProjEcef = new Matrix4();
  const worldToEcefTmp = new Matrix4();
  const camRelTmp = new Matrix4();

  const camPosEcef = new Vector3();
  const altCorr = new Vector3();
  const originM = new Vector3();
  const north = new Vector3();
  const up = new Vector3();
  const east = new Vector3();
  const viewDirEcef = new Vector3();
  const lookTargetTmp = new Vector3();

  const minH = new Vector4();
  const maxH = new Vector4();
  const dens = new Vector4();
  const profExpTerms = new Vector4(0, 0, 0, 0);
  const profExponents = new Vector4(0, 0, 0, 0);
  const profLinearTerms = new Vector4(0.75, 0.75, 0.75, 0.75);
  const profConstTerms = new Vector4(0.25, 0.25, 0.25, 0.25);
  const densPow = new Vector4(0.7, 0.7, 0.7, 0.7);
  const ice = new Vector4();
  const driftU = new Vector4();
  const driftV = new Vector4();
  const macroBand = new Vector4(-1, -1, -1, -1);
  const moonDir = new Vector3(0, -1, 0);
  const cityUp = new Vector3();
  const nightCloudAmb = new Vector3();
  const cityShiftM = new Vector2();
  const hazeP = new Vector2(0, 1), hazeL = new Vector4(0, 1, 0.1, 1.5), hazeG = new Vector4(1, 0, 0, 0);
  const jitterGrid = new Vector2(480, 480);
  const lightningPos = new Vector4(0, 0, 0, 1200);
  const lightningColor = new Vector4(0.82, 0.90, 1.0, 0);
  const orographicP = new Vector4(0, 450, 0, 320);
  const anvilLanes = new Vector4(0, 0, 0, 0);
  const turbulence = new Vector4(0.45, 0.45, 0.45, 0.45);
  const overlay = { map: initialOverlayTex };

  const cloudInput: CustomCloudRenderInput = {
    camPosEcef,
    camToEcef,
    invProj,
    viewProjEcef,
    sunDir,
    moonDir,
    moonIrrRatio: 0,
    earthRadiusM: 6360000,
    atmosTopM: 6420000,
    originM,
    east,
    north,
    tileM: 50000,
    macroExtentM: 768000,
    macroOn: false,
    macroMix: 0,
    macroLutTex: null,
    macroDriftU: undefined,
    macroDriftV: undefined,
    weatherTex: null,
    macroTex: null,
    shapeTex: initialOverlayTex,
    terrainDistTex: null,
    farSunTex: null,
    farSunWeight: 0,
    farSunHalfM: 150000,
    transmittanceTex: null,
    irradianceTex: null,
    noiseTileTex: null,
    waveTex: null,
    minHeightsM: minH,
    maxHeightsM: maxH,
    densityScales: dens,
    profExpTerms,
    profExponents,
    profLinearTerms,
    profConstTerms,
    extUnit: 1,
    shapeRepeat: undefined,
    shapeOffset: undefined,
    densPow,
    thin: undefined,
    tauVar: undefined,
    iceFrac: ice,
    driftU,
    driftV,
    driftKmU: undefined,
    driftKmV: undefined,
    macroBandIdx: macroBand,
    life: undefined,
    lifeW: 0,
    sheetOn: true,
    lsAmt: 0.45,
    genusOn: undefined,
    genusMode: undefined,
    genusBase: undefined,
    genusTop: undefined,
    genusEdge: undefined,
    genusAO: undefined,
    genusFloor: undefined,
    beamTrans: undefined,
    erode: undefined,
    carve: undefined,
    wisp: undefined,
    grain: undefined,
    grainDir: undefined,
    cellAmp: undefined,
    cellLamKm: undefined,
    cellDir: undefined,
    turbulence,
    billowOn: false,
    billowLanes: undefined,
    billowP: undefined,
    waveOn: false,
    waveBox: undefined,
    waveP: undefined,
    waveDriftM: undefined,
    pixelAngleRad: 0.0015,
    solarIrradiance,
    sunRadToLum: undefined,
    skyRadToLum: undefined,
    cityUp,
    nightCloudAmb,
    cityTex: null,
    cityTexOn: false,
    cityExtentM: 120000,
    cityShiftM,
    cityFallback: 0,
    hazeP, hazeL, hazeG,
    cloudAirShade: 0,
    cloudSkyT: 1,
    moonLightW: 0,
    diff3D: 0,
    skyLightScale: 1,
    groundBounceScale: 1,
    maxRayM: 200000,
    minStepM: 50,
    maxSteps: 96,
    sunSteps: 4,
    temporalUpscale: true,
    temporalAlpha: 0.25,
    camMotion: 0,
    lightningPos,
    lightningColor,
    godRayIntensity: 0,
    rainShaftIntensity: 0,
    rainBaseM: 1200,
    orographicP,
    anvilLanes,
    convectionPhase: 0.5,
    growthTex: null,
    growthOn: false,
    growthExtentM: 24000,
    growthStrength: 0.55,
    fastScrub: false,
    jitterGrid,
  };

  const state: UnifiedFrameState = {
    camViewSerial: 1,
    lastSyncedSerial: 0,
    lastSsrSerial: 0,
    lastObsKmX: Number.NaN,
    lastObsKmY: Number.NaN,
    lastFrameRef: '',

    camToEcef,
    invProj,
    ecefToWorld,
    altCorrMat,
    viewProjEcef,
    worldToEcefTmp,
    camRelTmp,

    camPosEcef,
    altCorr,
    originM,
    north,
    up,
    east,
    viewDirEcef,
    lookTargetTmp,

    macroTex: null,
    macroMix: 0,
    macroOn: false,
    macroExtentM: 768000,
    windLow: [0, 0],
    windMid: [0, 0],
    windHigh: [0, 0],

    minH,
    maxH,
    dens,
    profExpTerms,
    profExponents,
    profLinearTerms,
    profConstTerms,
    densPow,
    ice,
    driftU,
    driftV,
    macroBand,
    moonDir,
    cityUp,
    nightCloudAmb,
    cityShiftM,
    hazeP, hazeL, hazeG,
    jitterGrid,
    lightningPos,
    lightningColor,
    orographicP,
    anvilLanes,
    turbulence,
    overlay,
    cloudInput,

    cameraCacheHits: 0,
    mergedToneFrames: 0,
    splitToneFrames: 0,

    invalidateCamera() {
      state.camViewSerial++;
    },
  };

  return state;
}
