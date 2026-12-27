/**
 * photoPipeline.ts — Skia GPU(SkSL RuntimeEffect) + 멀티프레임 촬영 실행 파이프라인.
 *
 * `photoAlgorithms/*` 순수 엔진이 산출한 3×3 호모그래피, 3×3 색 보정 행렬, 1D 톤 LUT,
 * 2D 공간 그리드(GND · CPL · Koschmieder 연무 · 광해 노치 · CoC · 능선 층)를 받아
 * 실제 사진 비트맵에 GPU 가속으로 적용하고, 멀티프레임(3단 브라켓 · ND1000 구름 결 · 럭키 Drizzle · 시간차 합성)을 실행합니다.
 */
import { APERTURE_N } from './exposureAdvice';
import { isStandardLensActive, standardLensCocGrid, type StandardLensState } from './standardLens';
import {
  Skia,
  AlphaType,
  ColorType,
  FilterMode,
  ImageFormat,
  MipmapMode,
  TileMode,
  rect,
  type SkImage,
  type SkRuntimeEffect,
} from '@shopify/react-native-skia';
import * as FileSystem from 'expo-file-system/legacy';
import {
  nativeCanvasPackOpticalMasks,
  nativeCanvasRgbaToLuma,
} from '../../../modules/native-bake';
import {
  dirFromAzEl,
  project,
  type Attitude,
  type GroundElevation,
  type HorizonProfile,
  type Intrinsics,
} from './arVision';
import {
  bakeContourGndGrid,
  buildSunsetToneLut,
  computeCloudFlowKernel,
  computeContourGndCurve,
  computeGroundStabilizationHomography,
  computeKoschmiederDehazeMap,
  computeLensOpticsProfile,
  computeLightPollutionNotchGrid,
  computeMonochromeFilterWeights,
  computeRayleighCplGrid,
  computeRidgeLayerBands,
  computeScheimpflugCocGrid,
  computeSunstarAndFlareParams,
  computeSunsetWbCorrection,
  computeTerrainDepthGrid,
  computeVerticalShiftHomography,
  computeVirtualDollyWarpGrid,
  computeZoneSystemHistogram,
  estimateSubpixelShift,
  hasActiveOpticalGear,
  predictBacklightGhosts,
  refineSkylineWithImagePrior,
  scoreFrameSharpness,
  selectLuckyFrames,
  type CameraGearBagState,
  type CameraQualityProfile,
  type GuidedSkylineResult,
  type WindLayerInput,
  type ZoneHistogramResult,
} from './algorithms';
import { COLOR_SKSL, GEOM_SKSL, SPATIAL_SKSL, TIME_SHIFT_SKSL } from './photoPipelineShaders';
import { HDR_FINISH_SKSL, MFNR_BLEND_SKSL } from './photoBurstShaders';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const GRID_W = 48;
const GRID_H = 36;
const MAX_WORK_EDGE = 1536;

function disposeSk(...items: Array<{ dispose?: () => void } | null | undefined>): void {
  for (const item of items) {
    try {
      item?.dispose?.();
    } catch {
      // 이미 해제된 JSI 호스트 객체 무시
    }
  }
}

export interface PhotoProcessContext {
  gear: CameraGearBagState;
  attitude: Attitude;
  intrinsics: Intrinsics;
  horizon?: HorizonProfile | null;
  elev?: GroundElevation | null;
  eyeElevM?: number;
  sunAzDeg: number;
  sunAltDeg: number;
  aod?: number;
  humidityPct?: number;
  cloudCover01?: number;
  bortleClass?: number;
  windLayers?: readonly WindLayerInput[];
  /** 표준 렌즈의 조리개 · 초점(샌드박스 3D 화면만 — 거리를 아는 그림이라 흐림을 물리 식으로 계산). 표준 렌즈가 아니면 무시. */
  standardLens?: StandardLensState | null;
  /** 화면 격자의 실제 거리(m)를 재는 함수. 표준 렌즈의 흐림에 씁니다. */
  viewDepthGrid?: ((gridW: number, gridH: number) => Float32Array | null) | null;
}

export interface PhotoProcessResult {
  uri: string;
  zoneHistogram: ZoneHistogramResult | null;
  recommendedCloudSec: number | null;
  appliedTags: string[];
  skyline?: GuidedSkylineResult | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Skia 헬퍼 & SkSL 셰이더 캐시
// ─────────────────────────────────────────────────────────────────────────────

function makeOpaqueRgbaImage(rgba: Uint8Array, width: number, height: number): SkImage | null {
  const data = Skia.Data.fromBytes(rgba);
  try {
    return Skia.Image.MakeImage(
      { width, height, colorType: ColorType.RGBA_8888, alphaType: AlphaType.Opaque },
      data,
      width * 4,
    );
  } finally {
    disposeSk(data);
  }
}

function imgShader(img: SkImage) {
  return img.makeShaderOptions(
    TileMode.Clamp,
    TileMode.Clamp,
    FilterMode.Linear,
    MipmapMode.None,
  );
}

async function loadSkImageFromUri(uri: string): Promise<SkImage | null> {
  let data: ReturnType<typeof Skia.Data.fromBase64> | null = null;
  try {
    data = uri.startsWith('data:')
      ? Skia.Data.fromBase64(uri.split(';base64,')[1] ?? '')
      : await Skia.Data.fromURI(uri);
    return Skia.Image.MakeImageFromEncoded(data);
  } catch {
    return null;
  } finally {
    disposeSk(data);
  }
}

async function saveSkImageToTempJpeg(img: SkImage, quality = 92, tag = 'opt'): Promise<string> {
  const base64 = img.encodeToBase64(ImageFormat.JPEG, quality);
  const dir = FileSystem.cacheDirectory ?? '';
  if (!dir) return `data:image/jpeg;base64,${base64}`;
  const outPath = `${dir}photo_${tag}_${Date.now()}_${Math.floor(Math.random() * 1000)}.jpg`;
  await FileSystem.writeAsStringAsync(outPath, base64, {
    encoding: FileSystem.EncodingType.Base64,
  });
  return outPath;
}

// SkSL 셰이더 본문은 ./photoPipelineShaders.ts 에 분리되어 있습니다.
let geomEffect: SkRuntimeEffect | null | undefined;
let spatialEffect: SkRuntimeEffect | null | undefined;
let colorEffect: SkRuntimeEffect | null | undefined;
let timeShiftEffect: SkRuntimeEffect | null | undefined;
let mfnrBlendEffect: SkRuntimeEffect | null | undefined;
let hdrFinishEffect: SkRuntimeEffect | null | undefined;

function getEffects() {
  if (geomEffect === undefined) geomEffect = Skia.RuntimeEffect.Make(GEOM_SKSL);
  if (spatialEffect === undefined) spatialEffect = Skia.RuntimeEffect.Make(SPATIAL_SKSL);
  if (colorEffect === undefined) colorEffect = Skia.RuntimeEffect.Make(COLOR_SKSL);
  if (timeShiftEffect === undefined) timeShiftEffect = Skia.RuntimeEffect.Make(TIME_SHIFT_SKSL);
  if (mfnrBlendEffect === undefined) mfnrBlendEffect = Skia.RuntimeEffect.Make(MFNR_BLEND_SKSL);
  if (hdrFinishEffect === undefined) hdrFinishEffect = Skia.RuntimeEffect.Make(HDR_FINISH_SKSL);
  return { geomEffect, spatialEffect, colorEffect, timeShiftEffect, mfnrBlendEffect, hdrFinishEffect };
}

function estimateSkyRgbFromSkImage(
  img: SkImage,
  horizonYNorm: Float32Array | null,
): [number, number, number] {
  const sw = 48;
  const sh = 36;
  const surf = Skia.Surface.Make(sw, sh);
  if (!surf) return [0.5, 0.5, 0.5];
  const c = surf.getCanvas();
  const paint = Skia.Paint();
  c.drawImageRect(img, rect(0, 0, img.width(), img.height()), rect(0, 0, sw, sh), paint);
  surf.flush();
  const snap = surf.makeImageSnapshot();
  const px = snap.readPixels(0, 0, {
    width: sw,
    height: sh,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Unpremul,
  });
  disposeSk(snap, paint, surf);
  if (!px || !(px instanceof Uint8Array)) return [0.5, 0.5, 0.5];

  const toLin = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };

  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (let x = 0; x < sw; x++) {
    const colIdx = horizonYNorm
      ? Math.min(horizonYNorm.length - 1, Math.floor((x / sw) * horizonYNorm.length))
      : 0;
    const hy = horizonYNorm && Number.isFinite(horizonYNorm[colIdx]) ? horizonYNorm[colIdx] : 0.45;
    const maxY = clamp(Math.floor(hy * sh), 2, Math.floor(sh * 0.65));
    for (let y = 0; y < maxY; y++) {
      const idx = (y * sw + x) * 4;
      rSum += toLin(px[idx]);
      gSum += toLin(px[idx + 1]);
      bSum += toLin(px[idx + 2]);
      count++;
    }
  }
  if (count === 0) return [0.5, 0.5, 0.5];
  return [rSum / count, gSum / count, bSum / count];
}

/** JS 참조 구현 — RGBA8 → Rec.709 휘도 float32 변환. C++ canvasRgbaToLumaF32 와 바이트 동일. */
export function rgbaToLumaFloat32Js(px: Uint8Array, pixelCount: number): Float32Array {
  const luma = new Float32Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    luma[i] = (0.2126 * px[i * 4] + 0.7152 * px[i * 4 + 1] + 0.0722 * px[i * 4 + 2]) / 255;
  }
  return luma;
}

export interface PackOpticalMasksArgs {
  gridW: number;
  gridH: number;
  horizonYNorm: Float32Array;
  gndGrid: Float32Array;
  cplGrid?: Float32Array | null;
  dehazeEffT?: Float32Array | null;
  ridgeBandIndex?: Float32Array | null;
  ridgeEdgeStrength?: Float32Array | null;
  lpWeightGrid?: Float32Array | null;
  dollyUvOffset?: Float32Array | null;
  cocGrid?: Float32Array | null;
  depthGrid?: Float32Array | null;
}

/** JS 참조 구현 — 광학 2D 후처리 마스크 3장(maskA, maskB, geom) RGBA8 패킹. C++ canvasPackOpticalMasks 와 바이트 동일. */
export function packOpticalMasksJs(args: PackOpticalMasksArgs): {
  maskA: Uint8Array;
  maskB: Uint8Array;
  geom: Uint8Array;
} {
  const { gridW, gridH, horizonYNorm, gndGrid, cplGrid, dehazeEffT, ridgeBandIndex, ridgeEdgeStrength, lpWeightGrid, dollyUvOffset, cocGrid, depthGrid } = args;
  const cols = horizonYNorm.length;
  const nCells = gridW * gridH;
  const maskA = new Uint8Array(nCells * 4);
  const maskB = new Uint8Array(nCells * 4);
  const geom = new Uint8Array(nCells * 4);

  const hyAtU = (u: number): number => {
    const f = clamp(u, 0, 0.9999) * cols - 0.5;
    const i0 = clamp(Math.floor(f), 0, cols - 1);
    const i1 = clamp(i0 + 1, 0, cols - 1);
    const t = clamp(f - i0, 0, 1);
    const y0 = horizonYNorm[i0];
    const y1 = horizonYNorm[i1];
    if (!Number.isFinite(y0) && !Number.isFinite(y1)) return 0.55;
    return !Number.isFinite(y0) ? y1 : !Number.isFinite(y1) ? y0 : y0 * (1 - t) + y1 * t;
  };

  for (let y = 0; y < gridH; y++) {
    const v = (y + 0.5) / gridH;
    for (let x = 0; x < gridW; x++) {
      const u = (x + 0.5) / gridW;
      const i = y * gridW + x;
      const o = i * 4;

      const hy = hyAtU(u);
      const isGround = v > hy
        ? true
        : (depthGrid ? Number.isFinite(depthGrid[i]) && depthGrid[i] > 0 && v > hy - 0.02 : false);

      maskA[o] = Math.round(clamp(gndGrid[i], 0, 1) * 255);
      maskA[o + 1] = Math.round(clamp(cplGrid ? cplGrid[i] : 1, 0, 1) * 255);
      maskA[o + 2] = Math.round(clamp(dehazeEffT ? dehazeEffT[i] : 1, 0, 1) * 255);
      maskA[o + 3] = 255;

      const bIdx = ridgeBandIndex ? ridgeBandIndex[i] : -1;
      const bandNorm = bIdx < 0 ? 0 : clamp((bIdx + 1) / 5, 0.2, 1);
      maskB[o] = Math.round(clamp(lpWeightGrid ? lpWeightGrid[i] : 0, 0, 1) * 255);
      maskB[o + 1] = Math.round(clamp(ridgeEdgeStrength ? ridgeEdgeStrength[i] : 0, 0, 1) * 255);
      maskB[o + 2] = Math.round((isGround ? Math.max(0.1, bandNorm) : 0) * 255);
      maskB[o + 3] = 255;

      const du = dollyUvOffset ? dollyUvOffset[i * 2] : 0;
      const dv = dollyUvOffset ? dollyUvOffset[i * 2 + 1] : 0;
      const coc = cocGrid ? cocGrid[i] : 0;
      geom[o] = Math.round(clamp(0.5 + du / 0.8, 0, 1) * 255);
      geom[o + 1] = Math.round(clamp(0.5 + dv / 0.8, 0, 1) * 255);
      geom[o + 2] = Math.round(clamp(0.5 + coc / 0.08, 0, 1) * 255);
      geom[o + 3] = isGround ? 0 : 255;
    }
  }
  return { maskA, maskB, geom };
}

async function packOpticalMasksAsync(args: PackOpticalMasksArgs): Promise<{
  maskA: Uint8Array;
  maskB: Uint8Array;
  geom: Uint8Array;
}> {
  const nCells = args.gridW * args.gridH;
  let flagsMask = 0;
  const grids = new Float32Array(nCells * 10);
  grids.set(args.gndGrid, 0);
  if (args.cplGrid) { flagsMask |= 1; grids.set(args.cplGrid, nCells); }
  if (args.dehazeEffT) { flagsMask |= 2; grids.set(args.dehazeEffT, nCells * 2); }
  if (args.ridgeBandIndex && args.ridgeEdgeStrength) {
    flagsMask |= 4;
    grids.set(args.ridgeBandIndex, nCells * 3);
    grids.set(args.ridgeEdgeStrength, nCells * 4);
  }
  if (args.lpWeightGrid) { flagsMask |= 8; grids.set(args.lpWeightGrid, nCells * 5); }
  if (args.dollyUvOffset) {
    flagsMask |= 16;
    for (let i = 0; i < nCells; i++) {
      grids[nCells * 6 + i] = args.dollyUvOffset[i * 2];
      grids[nCells * 7 + i] = args.dollyUvOffset[i * 2 + 1];
    }
  }
  if (args.cocGrid) { flagsMask |= 32; grids.set(args.cocGrid, nCells * 8); }
  if (args.depthGrid) { flagsMask |= 64; grids.set(args.depthGrid, nCells * 9); }

  const nativeRes = await nativeCanvasPackOpticalMasks({
    gridW: args.gridW,
    gridH: args.gridH,
    horizonYNorm: args.horizonYNorm,
    flagsMask,
    grids,
  });
  return nativeRes ?? packOpticalMasksJs(args);
}

async function sampleZoneHistogram(img: SkImage): Promise<ZoneHistogramResult | null> {
  const sw = 64;
  const sh = 64;
  const surf = Skia.Surface.Make(sw, sh);
  if (!surf) return null;
  const paint = Skia.Paint();
  surf.getCanvas().drawImageRect(
    img,
    rect(0, 0, img.width(), img.height()),
    rect(0, 0, sw, sh),
    paint,
  );
  surf.flush();
  const snap = surf.makeImageSnapshot();
  const px = snap.readPixels(0, 0, {
    width: sw,
    height: sh,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Unpremul,
  });
  disposeSk(snap, paint, surf);
  if (!px || !(px instanceof Uint8Array)) return null;
  const luma = (await nativeCanvasRgbaToLuma(sw * sh, px)) ?? rgbaToLumaFloat32Js(px, sw * sh);
  return computeZoneSystemHistogram(luma);
}

function measureSunFluxFromLowPx(
  sunPt: { x: number; y: number } | null,
  skyLowPx: Uint8Array | null,
  intrinsics: Intrinsics,
  lowW: number,
  lowH: number,
): number {
  if (!sunPt || !skyLowPx) return 1.0;
  const su = sunPt.x / Math.max(1, intrinsics.width);
  const sv = sunPt.y / Math.max(1, intrinsics.height);
  if (su < 0 || su > 1 || sv < 0 || sv > 1) return 1.0;
  const cx = clamp(Math.floor(su * lowW), 0, lowW - 1);
  const cy = clamp(Math.floor(sv * lowH), 0, lowH - 1);
  let peakL = 0;
  let sumSur = 0;
  let cntSur = 0;
  for (let dy = -4; dy <= 4; dy++) {
    const yy = clamp(cy + dy, 0, lowH - 1);
    for (let dx = -4; dx <= 4; dx++) {
      const xx = clamp(cx + dx, 0, lowW - 1);
      const p = (yy * lowW + xx) * 4;
      const r = skyLowPx[p] / 255;
      const g = skyLowPx[p + 1] / 255;
      const b = skyLowPx[p + 2] / 255;
      const lum = Math.max(0.2126 * r + 0.7152 * g + 0.0722 * b, Math.max(r, g, b) * 0.92);
      if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) {
        if (lum > peakL) peakL = lum;
      } else {
        sumSur += lum;
        cntSur++;
      }
    }
  }
  const surL = cntSur > 0 ? sumSur / cntSur : peakL;
  const brightGate = clamp((peakL - 0.72) / 0.22, 0, 1);
  const contrastGate = clamp((peakL - surL * 0.78) / 0.16, 0, 1);
  return brightGate * (0.35 + 0.65 * contrastGate);
}

/**
 * 1장(또는 합성된 기본 이미지)에 현재 장착된 가상 광학 가방 전체(렌즈 + 필터 + 필름)를 적용합니다.
 */
export async function applyOpticalGearToPhoto(
  uri: string,
  ctx: PhotoProcessContext,
): Promise<PhotoProcessResult> {
  const { gear } = ctx;
  const aod = ctx.aod ?? 0.25;
  const humidityPct = ctx.humidityPct ?? 55;
  const cloudCover01 = ctx.cloudCover01 ?? 0.3;

  // 구름 노출 추천 시간 계산 (필터와 무관하게 HUD/요약용으로 산출)
  const cloudFlow = ctx.windLayers && ctx.windLayers.length > 0
    ? computeCloudFlowKernel(ctx.windLayers, ctx.attitude, ctx.intrinsics, {
        durationSec: gear.ndDurationSec,
        taps: 13,
      })
    : null;

  const stdLens = gear.lensMount === 'standard' && ctx.standardLens && isStandardLensActive(ctx.standardLens) ? ctx.standardLens : null;
  const lensApertureF = stdLens ? stdLens.apertureF ?? APERTURE_N : gear.apertureF;

  if (!hasActiveOpticalGear(gear) && !stdLens) {
    return {
      uri,
      zoneHistogram: null,
      recommendedCloudSec: cloudFlow?.recommendedDurationSec ?? null,
      appliedTags: [],
    };
  }

  const srcRaw = await loadSkImageFromUri(uri);
  if (!srcRaw) {
    return {
      uri,
      zoneHistogram: null,
      recommendedCloudSec: cloudFlow?.recommendedDurationSec ?? null,
      appliedTags: [],
    };
  }

  const scale = Math.min(1, MAX_WORK_EDGE / Math.max(srcRaw.width(), srcRaw.height()));
  const workW = Math.max(16, Math.round(srcRaw.width() * scale));
  const workH = Math.max(16, Math.round(srcRaw.height() * scale));

  // 작업용 해상도로 리사이즈된 기준 SkImage 확보 후 원본 고해상도 버퍼는 즉시 해제
  const workSurf0 = Skia.Surface.Make(workW, workH);
  if (!workSurf0) {
    disposeSk(srcRaw);
    return { uri, zoneHistogram: null, recommendedCloudSec: null, appliedTags: [] };
  }
  const paint0 = Skia.Paint();
  workSurf0.getCanvas().drawImageRect(
    srcRaw,
    rect(0, 0, srcRaw.width(), srcRaw.height()),
    rect(0, 0, workW, workH),
    paint0,
  );
  workSurf0.flush();
  let curImg = workSurf0.makeImageSnapshot();
  disposeSk(paint0, workSurf0, srcRaw);

  const { geomEffect: gFx, spatialEffect: sFx, colorEffect: cFx } = getEffects();
  const appliedTags: string[] = [];

  const needDepth =
    gear.lensMount === 'scheimpflug' ||
    gear.lensMount === 'dolly' ||
    gear.frontFilters.includes('dehaze') ||
    gear.frontFilters.includes('nd1000');

  const depthGrid = needDepth
    ? computeTerrainDepthGrid(
        { elev: ctx.elev, eyeElevM: ctx.eyeElevM, horizon: ctx.horizon },
        ctx.attitude,
        ctx.intrinsics,
        GRID_W,
        GRID_H,
      )
    : null;

  const fallbackHorizon: HorizonProfile = ctx.horizon ?? {
    stepDeg: 5,
    elevDeg: new Float32Array(72).fill(0),
  };

  // 1) 3D DEM 지형 가이드 기반 초기 스카이라인 계산
  const SKYLINE_COLS = 72;
  const priorGndCurve = computeContourGndCurve(fallbackHorizon, ctx.attitude, ctx.intrinsics, {
    mode: gear.gndMode,
    maxStops: gear.gndStops,
    columns: SKYLINE_COLS,
  });

  // 2) 3D 지형 가이드를 시작점으로 삼아 실제 이미지 픽셀(건물·나무·능선 명암 경계)에서 스카이라인 정밀 추론
  let skylineRes: GuidedSkylineResult | null = null;
  let skyLowPx: Uint8Array | null = null;
  const SKY_LOW_W = SKYLINE_COLS;
  const SKY_LOW_H = 54;
  {
    const sw = SKY_LOW_W;
    const sh = SKY_LOW_H;
    const skySurf = Skia.Surface.Make(sw, sh);
    if (skySurf) {
      const skyPaint = Skia.Paint();
      skySurf.getCanvas().drawImageRect(
        curImg,
        rect(0, 0, curImg.width(), curImg.height()),
        rect(0, 0, sw, sh),
        skyPaint,
      );
      skySurf.flush();
      const skySnap = skySurf.makeImageSnapshot();
      const skyPx = skySnap.readPixels(0, 0, {
        width: sw,
        height: sh,
        colorType: ColorType.RGBA_8888,
        alphaType: AlphaType.Unpremul,
      });
      disposeSk(skySnap, skyPaint, skySurf);
      if (skyPx && skyPx instanceof Uint8Array) {
        skyLowPx = skyPx;
        skylineRes = refineSkylineWithImagePrior(skyPx, sw, sh, priorGndCurve.horizonYNorm, {
          priorWeight: gear.skylinePriorWeight ?? 0.45,
          searchRadiusNorm: gear.skylineSearchNorm ?? 0.14,
        });
      }
    }
  }

  const gndCurve = skylineRes
    ? computeContourGndCurve(fallbackHorizon, ctx.attitude, ctx.intrinsics, {
        mode: gear.gndMode,
        maxStops: gear.gndStops,
        columns: SKYLINE_COLS,
        overrideHorizonYNorm: skylineRes.refinedYNorm,
      })
    : priorGndCurve;
  const gndGrid = bakeContourGndGrid(gndCurve, GRID_W, GRID_H);

  // 2-b) 개선된 이미지 스카이라인(refinedYNorm)과 3D 깊이 버퍼(depthGrid) 양방향 정합:
  // - 스카이라인 위쪽(y < topRow)은 하늘(Infinity)로 명확히 정리해 연무·산수화·능선 띠가 하늘로 번지지 않게 합니다.
  // - 스카이라인 아래쪽(y >= topRow) 중 지형선 위로 솟은 건물 기둥 구간은 건물 하단(지면 접점)의 거리를
  //   건물 꼭대기까지 수직 전파해 틸트-시프트·원근 압축·연무 필터가 실제 건물 실루엣을 정확히 따르게 합니다.
  if (depthGrid && skylineRes) {
    for (let x = 0; x < GRID_W; x++) {
      const u = (x + 0.5) / GRID_W;
      const colIdx = clamp(Math.floor(u * SKYLINE_COLS), 0, SKYLINE_COLS - 1);
      const refY = skylineRes.refinedYNorm[colIdx];
      const priY = priorGndCurve.horizonYNorm[colIdx];
      if (!Number.isFinite(refY)) continue;
      const basePriorY = Number.isFinite(priY) ? Math.max(refY, priY) : refY + 0.06;
      const lift = Math.max(0, basePriorY - refY);
      const footV = clamp(basePriorY + Math.max(0.04, lift * 0.9), 0.15, 0.94);
      const footRow = clamp(Math.floor(footV * GRID_H), 0, GRID_H - 1);
      let colBaseDist = depthGrid[footRow * GRID_W + x];
      if (!Number.isFinite(colBaseDist) || colBaseDist <= 0 || colBaseDist > 4500) {
        colBaseDist = gear.focusDistM > 0 ? clamp(gear.focusDistM, 450, 3200) : 1200;
      }
      const topRow = clamp(Math.floor(refY * GRID_H), 0, GRID_H - 1);
      for (let y = 0; y < topRow; y++) {
        depthGrid[y * GRID_W + x] = Number.POSITIVE_INFINITY;
      }
      for (let y = topRow; y <= footRow; y++) {
        const idx = y * GRID_W + x;
        const curD = depthGrid[idx];
        if (!Number.isFinite(curD) || curD <= 0 || curD > colBaseDist) {
          depthGrid[idx] = colBaseDist;
        }
      }
    }
  }

  const activeSkylineYNorm = gndCurve.horizonYNorm;

  const useCpl = gear.frontFilters.includes('cpl');
  const cplGrid = useCpl
    ? computeRayleighCplGrid(ctx.sunAzDeg, ctx.sunAltDeg, ctx.attitude, ctx.intrinsics, GRID_W, GRID_H, {
        strength: gear.cplStrength,
        skylineYNorm: activeSkylineYNorm,
      })
    : null;

  const useDehaze = gear.frontFilters.includes('dehaze');
  const dehazeRes = useDehaze && depthGrid
    ? computeKoschmiederDehazeMap(depthGrid, GRID_W, GRID_H, {
        aod,
        humidityPct,
        strength: gear.dehazeStrength,
      })
    : null;
  const ridgeRes = useDehaze && depthGrid ? computeRidgeLayerBands(depthGrid, GRID_W, GRID_H) : null;

  // 광해 컷(나트륨·수은 노치) 필터는 해가 지평선 아래로 내려간 박명/야간(-0.5° 이하)에서만 활성화
  const lpTwilightGate = ctx.sunAltDeg < -0.5 ? clamp((-0.5 - ctx.sunAltDeg) / 5.5, 0, 1) : 0;
  const useLp = gear.frontFilters.includes('astroClear') && lpTwilightGate > 0.01;
  const lpRes = useLp
    ? computeLightPollutionNotchGrid(ctx.attitude, ctx.intrinsics, GRID_W, GRID_H, {
        bortleClass: ctx.bortleClass ?? 7,
        aod,
        horizon: ctx.horizon,
        skylineYNorm: activeSkylineYNorm,
        strength: gear.lightPollutionStrength * lpTwilightGate,
      })
    : null;

  const useAnamorphic = gear.lensMount === 'anamorphic';
  const opticsProfile = computeLensOpticsProfile({
    intrinsics: ctx.intrinsics,
    apertureF: lensApertureF,
    focusDistM: stdLens ? stdLens.focusM ?? 1e7 : gear.focusDistM,
    sunstarBlades: gear.sunstarBlades,
    anamorphic: useAnamorphic,
  });

  const stdDepth = stdLens ? ctx.viewDepthGrid?.(GRID_W, GRID_H) ?? null : null;
  const useBokeh = gear.lensMount === 'scheimpflug' || !!stdDepth;
  const cocGrid = stdLens && stdDepth
    ? standardLensCocGrid(stdDepth, opticsProfile.focalMm35, lensApertureF, stdLens.focusM, ctx.intrinsics.width, ctx.intrinsics.height)
    : gear.lensMount === 'scheimpflug' && depthGrid
    ? computeScheimpflugCocGrid(depthGrid, GRID_W, GRID_H, ctx.attitude, ctx.intrinsics, {
        focusDistM: gear.focusDistM,
        tiltPitchDeg: gear.tiltPitchDeg,
        apertureF: gear.apertureF,
        focal35mm: opticsProfile.focalMm35,
      })
    : null;

  const useDolly = gear.lensMount === 'dolly';
  let horizonMeanV = 0.52;
  {
    let sumV = 0;
    let cntV = 0;
    for (let i = 0; i < gndCurve.horizonYNorm.length; i++) {
      const hy = gndCurve.horizonYNorm[i];
      if (Number.isFinite(hy) && hy > 0.05 && hy < 0.95) {
        sumV += hy;
        cntV++;
      }
    }
    if (cntV > 0) horizonMeanV = clamp(sumV / cntV, 0.22, 0.82);
  }
  const dollyRes = useDolly && depthGrid
    ? computeVirtualDollyWarpGrid(depthGrid, GRID_W, GRID_H, {
        farZoom: gear.dollyFarZoom,
        anchorUv: [0.5, horizonMeanV],
      })
    : null;

  const { maskA: maskABytes, maskB: maskBBytes, geom: geomBytes } = await packOpticalMasksAsync({
    gridW: GRID_W,
    gridH: GRID_H,
    horizonYNorm: gndCurve.horizonYNorm,
    gndGrid,
    cplGrid,
    dehazeEffT: dehazeRes?.effectiveTransmission ?? null,
    ridgeBandIndex: ridgeRes?.bandIndex ?? null,
    ridgeEdgeStrength: ridgeRes?.ridgeEdgeStrength ?? null,
    lpWeightGrid: lpRes?.pollutionWeightGrid ?? null,
    dollyUvOffset: dollyRes?.uvOffset ?? null,
    cocGrid,
    depthGrid,
  });

  const maskAImg = makeOpaqueRgbaImage(maskABytes, GRID_W, GRID_H);
  const maskBImg = makeOpaqueRgbaImage(maskBBytes, GRID_W, GRID_H);
  const geomImg = makeOpaqueRgbaImage(geomBytes, GRID_W, GRID_H);

  // Pass A: 방사 왜곡(Brown-Conrady) · 수직 시프트 교정 · 가상 돌리 줌 워핑
  const useShift = gear.verticalShift;
  const useDistort = Math.abs(opticsProfile.distortion.k1) > 0.0005;
  if ((useShift || useDolly || useDistort) && gFx && geomImg) {
    const shiftRes = computeVerticalShiftHomography(ctx.attitude, ctx.intrinsics, {
      strength: gear.shiftStrength,
    });
    const h = shiftRes.dstToSrcUv;
    const cb = shiftRes.cropBox;
    const surf = Skia.Surface.Make(workW, workH);
    if (surf) {
      const ch0 = imgShader(curImg);
      const ch1 = imgShader(geomImg);
      const shader = gFx.makeShaderWithChildren(
        [
          workW, workH,
          GRID_W, GRID_H,
          h[0], h[1], h[2],
          h[3], h[4], h[5],
          h[6], h[7], h[8],
          cb.u0, cb.v0, cb.u1, cb.v1,
          useShift ? 1 : 0,
          useDolly ? 1 : 0,
          opticsProfile.distortion.k1,
          opticsProfile.distortion.k2,
          opticsProfile.distortion.edgeScale,
        ],
        [ch0, ch1],
      );
      const p = Skia.Paint();
      p.setShader(shader);
      surf.getCanvas().drawRect(rect(0, 0, workW, workH), p);
      surf.flush();
      const nextImg = surf.makeImageSnapshot();
      disposeSk(p, shader, ch0, ch1, surf, curImg);
      curImg = nextImg;
      if (useShift) appliedTags.push('Vertical-Shift');
      if (useDolly) appliedTags.push(`Dolly ${gear.dollyFarZoom.toFixed(1)}×`);
    }
  }

  // Pass B: 공간 광학 효과 (Tilt-Shift 보케 · ND1000 구름 결 · 고스트 억제 · 선스타/아나모픽/Pro-Mist · cos⁴ 비네팅)
  const useCloud = gear.frontFilters.includes('nd1000') && !!cloudFlow;
  const useProMist = gear.frontFilters.includes('proMist');
  const useGhostClean = gear.frontFilters.includes('ghostClean');

  // 실제 태양 고도로 투영 (지평선 아래로 진 태양을 억지로 끌어올리지 않음)
  const sunPt = project(dirFromAzEl(ctx.sunAzDeg, ctx.sunAltDeg), ctx.attitude, ctx.intrinsics);
  const sunIn = !!sunPt;

  const measuredSunFlux = measureSunFluxFromLowPx(sunPt, skyLowPx, ctx.intrinsics, SKY_LOW_W, SKY_LOW_H);

  const flareRes = (useAnamorphic || useProMist || useGhostClean) && sunIn
    ? computeSunstarAndFlareParams(ctx.sunAzDeg, ctx.sunAltDeg, ctx.attitude, ctx.intrinsics, {
        horizon: ctx.horizon,
        skylineYNorm: skylineRes?.refinedYNorm ?? priorGndCurve.horizonYNorm,
        measuredSourceFlux: measuredSunFlux,
        aod,
        apertureBlades: gear.sunstarBlades,
        apertureF: lensApertureF,
        focalMm35: opticsProfile.focalMm35,
        proMistGrade: gear.proMistGrade,
      })
    : null;
  // 아나모픽 다중 반사 결상(고스트 체인)과 고스트 억제 필터 모두 광축 대칭 반사 광선 추적 결과를 공유
  const ghostRes = (useGhostClean || (useAnamorphic && flareRes?.visible))
    ? predictBacklightGhosts(ctx.sunAzDeg, ctx.sunAltDeg, ctx.attitude, ctx.intrinsics, {
        sunStrength: flareRes?.anamorphicIntensity ?? 1.0,
        apertureF: lensApertureF,
        focalMm35: opticsProfile.focalMm35,
      })
    : null;

  const useVignette = opticsProfile.vignetting.cornerGain < 0.99;
  const needSpatial = useBokeh || useCloud || useProMist || useGhostClean || useAnamorphic || useVignette;
  if (needSpatial && sFx && maskAImg && geomImg) {
    // 틸트시프트 큰 CoC 구간 및 Pro-Mist 소프트 할레이션을 위한 3단 피라미드 다운샘플링(1/2 → 1/4 → 1/8)
    let bokehLowImg: SkImage = curImg;
    if (useBokeh || useProMist) {
      let downImg = curImg;
      for (const div of [2, 4, 8]) {
        const dw = Math.max(16, Math.round(workW / div));
        const dh = Math.max(16, Math.round(workH / div));
        const ds = Skia.Surface.Make(dw, dh);
        if (ds) {
          const dp = Skia.Paint();
          ds.getCanvas().drawImageRect(
            downImg,
            rect(0, 0, downImg.width(), downImg.height()),
            rect(0, 0, dw, dh),
            dp,
          );
          ds.flush();
          const nextDown = ds.makeImageSnapshot();
          if (downImg !== curImg) disposeSk(downImg);
          disposeSk(dp, ds);
          downImg = nextDown;
        }
      }
      // 원본 해상도로 1/8 저주파 이미지를 매핑해 셰이더 내 coord 좌표계와 1:1 일치시킴
      const upSurf = Skia.Surface.Make(workW, workH);
      if (upSurf) {
        const upP = Skia.Paint();
        upSurf.getCanvas().drawImageRect(
          downImg,
          rect(0, 0, downImg.width(), downImg.height()),
          rect(0, 0, workW, workH),
          upP,
        );
        upSurf.flush();
        bokehLowImg = upSurf.makeImageSnapshot();
        disposeSk(upP, upSurf);
      }
      if (downImg !== curImg && downImg !== bokehLowImg) disposeSk(downImg);
    }
    const g0 = ghostRes?.ghosts[0];
    const g1 = ghostRes?.ghosts[1];
    const g2 = ghostRes?.ghosts[2];
    const surf = Skia.Surface.Make(workW, workH);
    if (surf) {
      const ch0 = imgShader(curImg);
      const ch1 = imgShader(bokehLowImg);
      const ch2 = imgShader(maskAImg);
      const ch3 = imgShader(geomImg);
      const shader = sFx.makeShaderWithChildren(
        [
          workW, workH,
          GRID_W, GRID_H,
          useBokeh ? 1 : 0,
          useCloud ? 1 : 0,
          cloudFlow ? cloudFlow.flowUv[0] : 0,
          cloudFlow ? cloudFlow.flowUv[1] : 0,
          useAnamorphic || (flareRes && flareRes.visible && gear.filmBack === 'sunsetWb') ? 1 : 0,
          flareRes?.visible ? (flareRes.sunUv?.[0] ?? -2.0) : -2.0,
          flareRes?.visible ? (flareRes.sunUv?.[1] ?? -2.0) : -2.0,
          flareRes?.visible ? (flareRes.sunstarIntensity ?? 0) : 0,
          flareRes?.rayCount ?? (gear.sunstarBlades % 2 === 0 ? gear.sunstarBlades : gear.sunstarBlades * 2),
          flareRes?.sunstarLengthNorm ?? 0.18,
          useAnamorphic ? (flareRes?.visible ? Math.max(0.25, flareRes.anamorphicIntensity) : 0.45) : 0,
          flareRes?.anamorphicHalfWidthNorm ?? 0.36,
          useProMist ? (0.35 + 0.75 * gear.proMistGrade) : 0,
          0.025 + 0.055 * gear.proMistGrade,
          useGhostClean ? 1 : 0,
          g0 ? g0.u : 0, g0 ? g0.v : 0, g0 ? g0.radiusNorm : 0.03, g0 ? g0.intensity : 0,
          g1 ? g1.u : 0, g1 ? g1.v : 0, g1 ? g1.radiusNorm : 0.04, g1 ? g1.intensity : 0,
          g2 ? g2.u : 0, g2 ? g2.v : 0, g2 ? g2.radiusNorm : 0.05, g2 ? g2.intensity : 0,
          opticsProfile.vignetting.tanHalfDiag,
          opticsProfile.vignetting.cos4Weight,
          opticsProfile.vignetting.mechStrength,
          opticsProfile.vignetting.anamorphicYRatio,
        ],
        [ch0, ch1, ch2, ch3],
      );
      const p = Skia.Paint();
      p.setShader(shader);
      surf.getCanvas().drawRect(rect(0, 0, workW, workH), p);
      surf.flush();
      const nextImg = surf.makeImageSnapshot();
      if (bokehLowImg !== curImg) disposeSk(bokehLowImg);
      disposeSk(p, shader, ch0, ch1, ch2, ch3, surf, curImg);
      curImg = nextImg;
      if (stdLens) appliedTags.push(`f/${lensApertureF}`);
      else if (useBokeh) appliedTags.push('3D-Scheimpflug');
      if (useCloud) appliedTags.push(`ND1000-${gear.ndDurationSec}s`);
      if (useProMist) appliedTags.push(`ProMist`);
      if (useGhostClean) appliedTags.push('Anti-Ghost');
    } else if (bokehLowImg !== curImg) {
      disposeSk(bokehLowImg);
    }
  }

  // Pass C: 대기 · 색감 · 스펙트럼 필터 (노을 WB + LUT + GND + CPL + 광해 + 연무 + 존 모노크롬)
  const useWb = gear.filmBack === 'sunsetWb';
  const useGnd = gear.frontFilters.includes('gnd');
  const useMono = gear.filmBack === 'monoZone';

  const needColor = useWb || useGnd || useCpl || useDehaze || useLp || useMono;
  if (needColor && cFx && maskAImg && maskBImg) {
    const measuredSky = useWb
      ? estimateSkyRgbFromSkImage(curImg, gndCurve.horizonYNorm)
      : ([0.5, 0.5, 0.5] as const);
    const wbRes = computeSunsetWbCorrection({
      sunAltDeg: ctx.sunAltDeg,
      aod,
      humidityPct,
      cloudCover01,
      measuredSkyRgb: measuredSky,
      strength: gear.wbStrength,
    });
    const lutArr = buildSunsetToneLut({
      highlightRollOff: useWb ? 0.72 : 0.45,
      silhouetteDepth: useWb ? 0.5 : 0.25,
      size: 256,
    });
    const lutBytes = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      const v = Math.round(clamp(lutArr[i], 0, 1) * 255);
      lutBytes[i * 4] = v;
      lutBytes[i * 4 + 1] = v;
      lutBytes[i * 4 + 2] = v;
      lutBytes[i * 4 + 3] = 255;
    }
    const lutImg = makeOpaqueRgbaImage(lutBytes, 256, 1);

    const monoRes = computeMonochromeFilterWeights(gear.monoFilter, ctx.sunAltDeg, aod);
    const rawM = wbRes.colorMatrix;
    // 이미 따뜻한 3D 시뮬레이션 화면에서도 '노을 색감 락' 강도(wbStrength)에 비례해 황금·진홍 노을 톤이 확실히 살아나도록 보강
    const warmBoost = useWb ? gear.wbStrength * 0.34 : 0;
    const m: [number, number, number, number, number, number, number, number, number] = [
      rawM[0] * (1 + warmBoost), rawM[1], rawM[2],
      rawM[3], rawM[4] * (1 + warmBoost * 0.18), rawM[5],
      rawM[6], rawM[7], rawM[8] * Math.max(0.55, 1 - warmBoost * 0.75),
    ];

    if (lutImg) {
      const surf = Skia.Surface.Make(workW, workH);
      if (surf) {
        const ch0 = imgShader(curImg);
        const ch1 = imgShader(maskAImg);
        const ch2 = imgShader(maskBImg);
        const ch3 = imgShader(lutImg);
        const shader = cFx.makeShaderWithChildren(
          [
            workW, workH,
            GRID_W, GRID_H,
            m[0], m[1], m[2],
            m[3], m[4], m[5],
            m[6], m[7], m[8],
            useWb ? 1 : 0,
            useWb ? 0.75 : 0,
            useGnd ? 1 : 0,
            useCpl ? 1 : 0,
            gear.cplStrength,
            useDehaze ? gear.dehazeStrength : 0,
            useDehaze ? gear.ridgeBandContrast : 0,
            useLp ? 1 : 0,
            lpRes?.sodiumCastRgb[0] ?? 1,
            lpRes?.sodiumCastRgb[1] ?? 0.74,
            lpRes?.sodiumCastRgb[2] ?? 0.22,
            useMono ? 1 : 0,
            monoRes.channelWeights[0],
            monoRes.channelWeights[1],
            monoRes.channelWeights[2],
            monoRes.skyDarkenStops,
            monoRes.reliefContrastBoost,
          ],
          [ch0, ch1, ch2, ch3],
        );
        const p = Skia.Paint();
        p.setShader(shader);
        surf.getCanvas().drawRect(rect(0, 0, workW, workH), p);
        surf.flush();
        const nextImg = surf.makeImageSnapshot();
        disposeSk(p, shader, ch0, ch1, ch2, ch3, surf, curImg);
        curImg = nextImg;
        if (useWb) appliedTags.push(`SunsetWB ${wbRes.reference.horizonCctK}K`);
        if (useGnd) appliedTags.push(`GND-${gear.gndStops.toFixed(1)}EV`);
        if (useCpl) appliedTags.push('CPL');
        if (useDehaze) appliedTags.push(gear.dehazeStrength >= 0 ? 'Dehaze' : 'Ink-Haze');
        if (useLp) appliedTags.push('Astro-Clear');
        if (useMono) appliedTags.push(`Zone-${gear.monoFilter}`);
      }
      disposeSk(lutImg);
    }
  }

  // Pass D: 2.39:1 아나모픽 시네마 레터박스
  // 1:1 비율을 유지한 채 중앙 2.39:1 밴드만 크롭해 레터박스를 적용 (건물 찌그러짐 방지)
  if (useAnamorphic) {
    const targetH = Math.max(16, Math.round(workW / 2.39));
    if (targetH < workH - 8) {
      const barH = Math.round((workH - targetH) / 2);
      const surf = Skia.Surface.Make(workW, workH);
      if (surf) {
        const canvas = surf.getCanvas();
        const bgPaint = Skia.Paint();
        bgPaint.setColor(Skia.Color('#000000'));
        canvas.drawRect(rect(0, 0, workW, workH), bgPaint);

        const drawP = Skia.Paint();
        canvas.drawImageRect(
          curImg,
          rect(0, barH, workW, targetH),
          rect(0, barH, workW, targetH),
          drawP,
        );
        surf.flush();
        const nextImg = surf.makeImageSnapshot();
        disposeSk(drawP, bgPaint, surf, curImg);
        curImg = nextImg;
        appliedTags.push('2.39:1 Anamorphic');
      }
    }
  }

  const zoneHistogram = useMono || useWb ? await sampleZoneHistogram(curImg) : null;
  const outUri = await saveSkImageToTempJpeg(curImg, 91, 'opt');
  disposeSk(curImg, maskAImg, maskBImg, geomImg);

  return {
    uri: outUri,
    zoneHistogram,
    recommendedCloudSec: cloudFlow?.recommendedDurationSec ?? null,
    appliedTags,
    skyline: skylineRes,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 멀티프레임 / 시간차 특수 촬영 합성
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 해·달 걸기 럭키 이미징 + 2× 서브픽셀 Drizzle 합성.
 * 버스트 프레임들 중 Laplacian Variance 상위 35%를 고르고 서브픽셀 위상차만큼 정렬해
 * 2배 해상도 격자에 누적합니다.
 */
export async function mergeLuckyDrizzleBurst(
  frameUris: readonly string[],
  keepRatio = 0.35,
): Promise<string | null> {
  if (frameUris.length === 0) return null;
  if (frameUris.length === 1) return frameUris[0];

  const imgs: SkImage[] = [];
  for (const u of frameUris) {
    const im = await loadSkImageFromUri(u);
    if (im) imgs.push(im);
  }
  if (imgs.length === 0) return null;
  if (imgs.length === 1) return frameUris[0];

  const tw = 96;
  const th = 72;
  const lumas: Float32Array[] = [];
  const scores: number[] = [];

  for (const im of imgs) {
    const s = Skia.Surface.Make(tw, th);
    if (!s) {
      lumas.push(new Float32Array(tw * th));
      scores.push(0);
      continue;
    }
    s.getCanvas().drawImageRect(im, rect(0, 0, im.width(), im.height()), rect(0, 0, tw, th), Skia.Paint());
    s.flush();
    const px = s.makeImageSnapshot().readPixels(0, 0, {
      width: tw,
      height: th,
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    });
    const lum =
      px && px instanceof Uint8Array
        ? (await nativeCanvasRgbaToLuma(tw * th, px)) ?? rgbaToLumaFloat32Js(px, tw * th)
        : new Float32Array(tw * th);
    lumas.push(lum);
    // 화면 중앙 70% 영역(타워+해/달 걸리는 영역)의 선명도 평가
    scores.push(
      scoreFrameSharpness(lum, tw, th, {
        x0: Math.floor(tw * 0.15),
        y0: Math.floor(th * 0.15),
        x1: Math.ceil(tw * 0.85),
        y1: Math.ceil(th * 0.85),
      }),
    );
  }

  const sel = selectLuckyFrames(scores, keepRatio);
  const refIdx = sel.selectedIndices[0] ?? 0;
  const refImg = imgs[refIdx];
  const refLum = lumas[refIdx];

  // 2× 서브픽셀 Drizzle 출력 크기 (상한 3072px)
  const drizzleScale = Math.min(2, 3072 / Math.max(refImg.width(), refImg.height()));
  const outW = Math.max(64, Math.round(refImg.width() * drizzleScale));
  const outH = Math.max(64, Math.round(refImg.height() * drizzleScale));
  const surf = Skia.Surface.Make(outW, outH);
  if (!surf) return frameUris[refIdx];

  const canvas = surf.getCanvas();
  const pxScaleX = outW / tw;
  const pxScaleY = outH / th;

  let accWeight = 0;
  for (let orderPos = 0; orderPos < sel.selectedIndices.length; orderPos++) {
    const idx = sel.selectedIndices[orderPos];
    const w = sel.weights[idx];
    if (w <= 0) continue;

    const shift = idx === refIdx
      ? { dx: 0, dy: 0, confidence: 1 }
      : estimateSubpixelShift(refLum, lumas[idx], tw, th, 6);
    const dxOut = shift.confidence > 0.2 ? -shift.dx * pxScaleX : 0;
    const dyOut = shift.confidence > 0.2 ? -shift.dy * pxScaleY : 0;

    accWeight += w;
    const paint = Skia.Paint();
    paint.setAlphaf(orderPos === 0 ? 1 : clamp(w / accWeight, 0.05, 1));
    canvas.drawImageRect(
      imgs[idx],
      rect(0, 0, imgs[idx].width(), imgs[idx].height()),
      rect(dxOut, dyOut, outW, outH),
      paint,
    );
  }
  surf.flush();
  return saveSkImageToTempJpeg(surf.makeImageSnapshot(), 95, 'lucky');
}

async function sampleBurstThumbLuma(img: SkImage, tw = 96, th = 72): Promise<Float32Array> {
  const s = Skia.Surface.Make(tw, th);
  if (!s) return new Float32Array(tw * th);
  const p = Skia.Paint();
  s.getCanvas().drawImageRect(img, rect(0, 0, img.width(), img.height()), rect(0, 0, tw, th), p);
  s.flush();
  const snap = s.makeImageSnapshot();
  const px = snap.readPixels(0, 0, {
    width: tw,
    height: th,
    colorType: ColorType.RGBA_8888,
    alphaType: AlphaType.Unpremul,
  });
  disposeSk(snap, p, s);
  if (!px || !(px instanceof Uint8Array)) return new Float32Array(tw * th);
  return (await nativeCanvasRgbaToLuma(tw * th, px)) ?? rgbaToLumaFloat32Js(px, tw * th);
}

export interface MergeBurstOptions {
  mode?: 'mfnr' | 'hdr_bracket' | 'nd1000';
  profile?: CameraQualityProfile;
}

/**
 * 다중 프레임 지상 IMU + 서브픽셀 정합 + MFNR 고스트 억제 / HDR 노출 융합(ND1000 · 3단 브라켓 · 야간 버스트 공용).
 */
export async function mergeAlignedBurstFrames(
  frames: ReadonlyArray<{ uri: string; attitude?: Attitude | null }>,
  intrinsics: Intrinsics,
  weights?: readonly number[],
  options?: MergeBurstOptions,
): Promise<string | null> {
  if (frames.length === 0) return null;
  if (frames.length === 1) return frames[0].uri;

  const imgs: SkImage[] = [];
  for (const f of frames) {
    const im = await loadSkImageFromUri(f.uri);
    if (im) imgs.push(im);
  }
  if (imgs.length === 0) return null;
  if (imgs.length === 1) { disposeSk(imgs[0]); return frames[0].uri; }

  const ref = imgs[0];
  const scale = Math.min(1, MAX_WORK_EDGE / Math.max(ref.width(), ref.height()));
  const outW = Math.max(16, Math.round(ref.width() * scale));
  const outH = Math.max(16, Math.round(ref.height() * scale));
  const mode = options?.mode ?? 'mfnr';
  const profile = options?.profile;
  const { mfnrBlendEffect: mFx, hdrFinishEffect: hFx } = getEffects();

  const initSurf = Skia.Surface.Make(outW, outH);
  if (!initSurf) { disposeSk(...imgs); return frames[0].uri; }
  const p0 = Skia.Paint();
  initSurf.getCanvas().drawImageRect(ref, rect(0, 0, ref.width(), ref.height()), rect(0, 0, outW, outH), p0);
  initSurf.flush();
  let accImg = initSurf.makeImageSnapshot();
  disposeSk(p0, initSurf);

  const refAtt = frames[0].attitude;
  const useVisualAlign = mode !== 'nd1000';
  const refLum = useVisualAlign ? await sampleBurstThumbLuma(ref, 96, 72) : null;
  const sigmaClip = mode === 'nd1000' ? 0 : (profile?.mfnrSigmaClip ?? 2.8);
  const ghostFloor = profile?.mfnrGhostWeightFloor ?? 0.03;
  const hdrMode = mode === 'hdr_bracket' ? 1 : 0;
  let wSum = weights?.[0] ?? 1;

  for (let i = 1; i < imgs.length; i++) {
    const w = weights?.[i] ?? 1;
    wSum += w;
    const baseAlpha = clamp(w / wSum, 0.02, 0.98);

    // 1) IMU 호모그래피 사전 이동량 + 2) 시각 서브픽셀 정밀 보정
    let dx = 0;
    let dy = 0;
    const curAtt = frames[i].attitude;
    if (refAtt && curAtt) {
      const h = computeGroundStabilizationHomography(refAtt, curAtt, intrinsics);
      const du = h[0] * 0.5 + h[1] * 0.5 + h[2];
      const dv = h[3] * 0.5 + h[4] * 0.5 + h[5];
      const dw = h[6] * 0.5 + h[7] * 0.5 + h[8];
      if (Math.abs(dw) > 1e-4) { dx = (0.5 - du / dw) * outW; dy = (0.5 - dv / dw) * outH; }
    }
    if (refLum) {
      const curLum = await sampleBurstThumbLuma(imgs[i], 96, 72);
      const shift = estimateSubpixelShift(refLum, curLum, 96, 72, 6);
      if (shift.confidence > 0.25) {
        dx = -shift.dx * (outW / 96);
        dy = -shift.dy * (outH / 72);
      }
    }

    const curSurf = Skia.Surface.Make(outW, outH);
    const dstSurf = Skia.Surface.Make(outW, outH);
    if (!curSurf || !dstSurf) { disposeSk(curSurf, dstSurf); continue; }
    const cp = Skia.Paint();
    curSurf.getCanvas().drawImageRect(imgs[i], rect(0, 0, imgs[i].width(), imgs[i].height()), rect(0, 0, outW, outH), cp);
    curSurf.flush();
    const curNorm = curSurf.makeImageSnapshot();
    disposeSk(cp, curSurf);

    const dp = Skia.Paint();
    if (mFx) {
      const ch0 = imgShader(accImg);
      const ch1 = imgShader(curNorm);
      const sh = mFx.makeShaderWithChildren([outW, outH, dx, dy, baseAlpha, sigmaClip, ghostFloor, hdrMode], [ch0, ch1]);
      dp.setShader(sh);
      dstSurf.getCanvas().drawRect(rect(0, 0, outW, outH), dp);
      dstSurf.flush();
      const nextAcc = dstSurf.makeImageSnapshot();
      disposeSk(sh, ch0, ch1, dp, dstSurf, curNorm, accImg);
      accImg = nextAcc;
    } else {
      dstSurf.getCanvas().drawImage(accImg, 0, 0);
      dp.setAlphaf(baseAlpha);
      dstSurf.getCanvas().drawImage(curNorm, dx, dy, dp);
      dstSurf.flush();
      const nextAcc = dstSurf.makeImageSnapshot();
      disposeSk(dp, dstSurf, curNorm, accImg);
      accImg = nextAcc;
    }
  }

  if (profile && hFx) {
    const finSurf = Skia.Surface.Make(outW, outH);
    if (finSurf) {
      const ch0 = imgShader(accImg);
      const sh = hFx.makeShaderWithChildren([
        outW, outH, profile.stretchGain, profile.asinhStrength, profile.highlightRolloff,
        profile.shadowLift, profile.chromaDenoiseStrength, profile.starColorPreserve, profile.saturationBoost,
      ], [ch0]);
      const fp = Skia.Paint();
      fp.setShader(sh);
      finSurf.getCanvas().drawRect(rect(0, 0, outW, outH), fp);
      finSurf.flush();
      const finImg = finSurf.makeImageSnapshot();
      disposeSk(fp, sh, ch0, finSurf, accImg);
      accImg = finImg;
    }
  }

  const outUri = await saveSkImageToTempJpeg(accImg, 94, 'burst');
  disposeSk(accImg, ...imgs);
  return outUri;
}

/**
 * 블루아워 지형(앵커) + 한밤중 별/달 하늘을 3D DEM 능선 경계에서 자연스럽게 합성합니다.
 */
export async function blendTimeShiftBlueHourAndNight(
  blueAnchorUri: string,
  nightUri: string,
  horizonYNorm: Float32Array,
  alignOffsetUv: readonly [number, number],
): Promise<string> {
  const { timeShiftEffect: fx } = getEffects();
  const blueImg = await loadSkImageFromUri(blueAnchorUri);
  const nightImg = await loadSkImageFromUri(nightUri);
  if (!fx || !blueImg || !nightImg) return nightUri;

  const scale = Math.min(1, MAX_WORK_EDGE / Math.max(blueImg.width(), blueImg.height()));
  const w = Math.max(16, Math.round(blueImg.width() * scale));
  const h = Math.max(16, Math.round(blueImg.height() * scale));

  const cols = Math.max(8, horizonYNorm.length);
  const hBytes = new Uint8Array(cols * 4);
  for (let i = 0; i < cols; i++) {
    const y = Number.isFinite(horizonYNorm[i]) ? clamp(horizonYNorm[i], 0, 1) : 0.55;
    const v = Math.round(y * 255);
    hBytes[i * 4] = v;
    hBytes[i * 4 + 1] = v;
    hBytes[i * 4 + 2] = v;
    hBytes[i * 4 + 3] = 255;
  }
  const hImg = makeOpaqueRgbaImage(hBytes, cols, 1);
  const surf = Skia.Surface.Make(w, h);
  if (!hImg || !surf) return nightUri;

  const shader = fx.makeShaderWithChildren(
    [w, h, alignOffsetUv[0], alignOffsetUv[1], cols],
    [imgShader(blueImg), imgShader(nightImg), imgShader(hImg)],
  );
  const p = Skia.Paint();
  p.setShader(shader);
  surf.getCanvas().drawRect(rect(0, 0, w, h), p);
  surf.flush();
  return saveSkImageToTempJpeg(surf.makeImageSnapshot(), 94, 'timeshift');
}
