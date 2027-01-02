/**
 * WebGpuSkyEngine.web.ts — 순수 WebGPU(GPUDevice + WGSL) 캔버스 라이프사이클 및 통합 HDR 렌더러.
 *
 * Phase 1: Bruneton (2017) 4차 다중 산란 Compute LUT + 물리 하늘·태양·달·별·은하수
 * Phase 2: Reverse-Z `depth32float` 깊이 버퍼 + DEM 지형 · 해수면 · 3D 건물(건물별 랜덤 창문)
 * Phase 3: `rgba16float` 선형 HDR 버퍼 + 3층 볼류메트릭 구름 · 강수(비/눈) · 블룸/ACES 후처리 · GPU 장노출 누적
 */
import type { NightPatch } from '../utils/buildings/nightRadiance';
import type { RoadMesh } from '../utils/buildings/roadSurfaceMesh';
import { groundBounceOf, newGroundBounce } from '../engine/volumetric/groundBounce';
import type { BuildingMeshData } from '../utils/buildings/buildingTiles';
import type { CityLightPointData } from '../utils/buildings/cityLightPoints';
import type { FarBuildingLightData } from '../utils/buildings/farBuildingsLoad';
import type { UrbanMaskResult } from '../utils/buildings/mvtTiles';
import { RAIN_FALL_MPS, SNOW_FALL_MPS } from '../engine/scene/precipitationState';
import { computeBiomeProfile } from '../engine/terrain/biomeProfile';
import { smoothstep01 } from '../utils/math';
import type { HazeInput } from '../engine/volumetric/hazeTypes';
import { HAZE_FLOATS, webGpuHazeOf, writeHaze } from './WebGpuHaze.web';
import { AIR_REGION_FLOATS, writeAirRegion } from './shaders/airRegion.wgsl';
import { SKY_ATMOSPHERE_WGSL } from './shaders/skyAtmosphere.wgsl';
import { WebGpuAtmosphereEffects } from './WebGpuAtmosphereEffects.web';
import { WebGpuAtmosphereLut } from './WebGpuAtmosphereLut.web';
import { WebGpuCelestialPaths } from './WebGpuCelestialPaths.web';
import { WebGpuSkyLight, type SkyLightFrame } from './WebGpuSkyLight.web';
import { WebGpuSceneWorld } from './WebGpuSceneWorld.web';
import { WebGpuWaterSsr } from './WebGpuWaterSsr.web';
import { WebGpuEarthViews, type WebGpuEarthViewParams } from './WebGpuEarthViews.web';
import { createRenderPipelineAsyncSafe } from './webgpuPipelineAsync.web';
import {
  GPU_BUFFER_USAGE,
  GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUCanvasContext,
  type MinimalGPUCommandEncoder,
  type MinimalGPUDevice,
  type MinimalGPUTexture,
  type MinimalNavigatorGPU,
  type WebGpuCloudWeatherData,
  type WebGpuDemPatchData,
  type WebGpuSkyFrameInput,
} from './webgpuTypes';

const DEG2RAD = Math.PI / 180;
// 앞 20칸 + 관측점 공기 4 + 둘레 공기 36 + 연무 16
const FRAME_AIR_OFFSET = 24;
const FRAME_HAZE_OFFSET = FRAME_AIR_OFFSET + AIR_REGION_FLOATS;
const FRAME_UNIFORM_FLOATS = FRAME_HAZE_OFFSET + HAZE_FLOATS;
const FRAME_UNIFORM_BYTES = FRAME_UNIFORM_FLOATS * 4;

/** UTC ms + 경도(deg) → 지방 항성시(Local Sidereal Time, rad) */
function computeLstRad(dateMs: number, lonDeg: number): number {
  const jd = dateMs / 86400000 + 2440587.5;
  const d = jd - 2451545.0;
  const gmstDeg = (280.46061837 + 360.98564736629 * d) % 360;
  const lstDeg = ((gmstDeg + lonDeg) % 360 + 360) % 360;
  return lstDeg * DEG2RAD;
}

/** 위경도 기반 건축 지붕 권역 가중치 (x=한국, y=일본, z=유럽, w=북미/기타, 합=1) */
function computeRoofRegion(lat: number, lon: number): readonly [number, number, number, number] {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [0, 0, 0, 1];
  const band = (v: number, lo: number, hi: number, pad: number) =>
    smoothstep01((v - (lo - pad)) / pad) * (1 - smoothstep01((v - hi) / pad));
  const kr = band(lat, 33.0, 39.2, 0.8) * band(lon, 124.4, 129.45, 0.45);
  const jp = band(lat, 24.0, 46.0, 1.0) * band(lon, 129.55, 146.5, 0.55) * (1 - kr);
  const eu = band(lat, 35.0, 71.0, 2.0) * band(lon, -11.0, 40.0, 2.5);
  const sum = kr + jp + eu;
  return sum >= 1 ? [kr / sum, jp / sum, eu / sum, 0] : [kr, jp, eu, 1 - sum];
}

export interface WebGpuSkyEngineOptions {
  canvas: HTMLCanvasElement;
  onDeviceLost?: (reason: string) => void;
}

export interface WebGpuLongExposureRequest {
  steps: number;
  lighten: boolean;
  exposureGain: number;
  shadowLift: number;
  format: 'jpeg' | 'png';
  compress: number;
  signal?: AbortSignal;
  buildFrameInput: (stepIndex: number, totalSteps: number) => WebGpuSkyFrameInput;
  onStepProgress?: (step: number, totalSteps: number) => void;
}

export class WebGpuSkyEngine {
  private readonly groundNow = newGroundBounce();
  readonly lutBakeMs: number;

  private readonly canvas: HTMLCanvasElement;
  private readonly context: MinimalGPUCanvasContext;
  private readonly device: MinimalGPUDevice;
  private readonly format: string;
  private readonly atmLut: WebGpuAtmosphereLut;
  private readonly world: WebGpuSceneWorld;
  private readonly effects: WebGpuAtmosphereEffects;
  private readonly light: WebGpuSkyLight;
  private readonly celestialPaths: WebGpuCelestialPaths;
  private readonly waterSsr: WebGpuWaterSsr;
  private earthViews: WebGpuEarthViews | null = null;
  private readonly skyPipeline: unknown;
  private readonly frameUniformBuffer: MinimalGPUBuffer;
  private readonly skyBindGroup: unknown;
  private readonly frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
  /** 구름 장면의 공기 뿌염(장면이 있을 때만; value 가 undefined 면 맑은 공기) */
  private sceneHaze: { value: HazeInput | undefined } | null = null;

  private depthTexture: MinimalGPUTexture | null = null;
  private depthView: unknown = null;
  private disposed = false;
  private lastPixelW = 0;
  private lastPixelH = 0;
  private cachedGeoKey = '';
  private cachedBiomeMeta: readonly [number, number, number, number] = [0, 0, 0, 0];
  private cachedRoofRegion: readonly [number, number, number, number] = [0, 0, 0, 1];
  private uncapturedErrorCount = 0;
  private readonly uncapturedErrorHandler: ((ev: { error?: { message?: string } }) => void) | null = null;

  private constructor(
    canvas: HTMLCanvasElement,
    context: MinimalGPUCanvasContext,
    device: MinimalGPUDevice,
    format: string,
    atmLut: WebGpuAtmosphereLut,
    skyPipeline: { getBindGroupLayout: (index: number) => unknown },
    effects: WebGpuAtmosphereEffects,
    light: WebGpuSkyLight,
    onDeviceLost?: (reason: string) => void,
  ) {
    this.canvas = canvas;
    this.context = context;
    this.device = device;
    this.format = format;
    this.atmLut = atmLut;
    this.lutBakeMs = atmLut.bakeMs;

    this.context.configure({
      device: this.device,
      format: this.format,
      alphaMode: 'opaque',
    });

    this.frameUniformBuffer = this.device.createBuffer({
      label: 'ForeScape.SkyFrameUniforms',
      size: FRAME_UNIFORM_BYTES,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });

    this.skyPipeline = skyPipeline;

    this.skyBindGroup = this.device.createBindGroup({
      label: 'ForeScape.SkyAtmosphereBindGroup',
      layout: skyPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.atmLut.atmParamsBuffer } },
        { binding: 1, resource: { buffer: this.frameUniformBuffer } },
        { binding: 2, resource: this.atmLut.transmittanceView },
        { binding: 3, resource: this.atmLut.scatteringView },
        { binding: 4, resource: this.atmLut.singleMieView },
        { binding: 5, resource: this.atmLut.irradianceView },
        { binding: 6, resource: this.atmLut.linearSampler },
      ],
    });

    this.effects = effects;
    this.world = new WebGpuSceneWorld(this.device, 'rgba16float', this.atmLut, this.effects.cloudShadowView);
    this.light = light;
    this.celestialPaths = new WebGpuCelestialPaths(this.device, 'rgba16float');
    this.waterSsr = new WebGpuWaterSsr(this.device, this.atmLut.linearSampler);

    if (typeof this.device.addEventListener === 'function') {
      this.uncapturedErrorHandler = (ev) => {
        if (this.disposed) return;
        this.uncapturedErrorCount += 1;
        const msg = ev?.error?.message || 'uncaptured-gpu-error';
        console.warn('[WebGpuSkyEngine] uncaptured GPU error:', msg);
        if (this.uncapturedErrorCount >= 3) {
          onDeviceLost?.(`uncaptured-error:${msg}`);
        }
      };
      this.device.addEventListener('uncapturederror', this.uncapturedErrorHandler);
    }

    this.device.lost.then((info) => {
      if (this.disposed) return;
      const reason = info?.message || info?.reason || 'device-lost';
      onDeviceLost?.(reason);
    }).catch(() => {});
  }

  static async create(opts: WebGpuSkyEngineOptions): Promise<WebGpuSkyEngine> {
    const gpu = (navigator as unknown as { gpu?: MinimalNavigatorGPU }).gpu;
    if (!gpu) {
      throw new Error('WebGPU API(navigator.gpu)를 사용할 수 없습니다.');
    }
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      throw new Error('사용 가능한 WebGPU 어댑터가 없습니다.');
    }
    const device = await adapter.requestDevice();
    const ctx = opts.canvas.getContext('webgpu') as unknown as MinimalGPUCanvasContext | null;
    if (!ctx) {
      device.destroy();
      throw new Error('canvas.getContext("webgpu") 초기화에 실패했습니다.');
    }
    const format = typeof gpu.getPreferredCanvasFormat === 'function'
      ? gpu.getPreferredCanvasFormat()
      : 'bgra8unorm';

    const initT0 = performance.now();
    device.pushErrorScope?.('validation');
    let engine: WebGpuSkyEngine;
    try {
      // 핵심 경로(대기 LUT + 하늘 셰이더)를 비동기 병렬 컴파일 → 이어서 후처리·측광만 대기하고 즉시 첫 프레임 진입
      // 지형·건물·도로·구름·가로등·그림자 베이크 파이프라인은 백그라운드 Dawn 워커 스레드에서 병렬 컴파일
      const skyModule = device.createShaderModule({
        label: 'ForeScape.SkyAtmosphereWGSL',
        code: SKY_ATMOSPHERE_WGSL,
      });
      const [atmLut, skyPipeRaw] = await Promise.all([
        WebGpuAtmosphereLut.create(device),
        createRenderPipelineAsyncSafe(device, {
          label: 'ForeScape.SkyAtmospherePipeline',
          layout: 'auto',
          vertex: { module: skyModule, entryPoint: 'vsMain' },
          fragment: { module: skyModule, entryPoint: 'fsMain', targets: [{ format: 'rgba16float' }] },
          primitive: { topology: 'triangle-list' },
          depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'always' },
        }),
      ]);
      const [effects, light] = await Promise.all([
        WebGpuAtmosphereEffects.create(device, format, atmLut),
        WebGpuSkyLight.create(device, atmLut),
      ]);
      engine = new WebGpuSkyEngine(
        opts.canvas,
        ctx,
        device,
        format,
        atmLut,
        skyPipeRaw as { getBindGroupLayout: (index: number) => unknown },
        effects,
        light,
        opts.onDeviceLost,
      );
      console.log(`[WebGpuSkyEngine] ready in ${Math.round(performance.now() - initT0)}ms (LUT ${atmLut.bakeMs}ms)`);
    } catch (err) {
      try { await device.popErrorScope?.(); } catch { /* ignore */ }
      device.destroy();
      throw err;
    }

    if (typeof device.popErrorScope === 'function') {
      const validationErr = await device.popErrorScope();
      if (validationErr) {
        engine.dispose();
        throw new Error(`WebGPU 파이프라인 검증 오류: ${validationErr.message || 'validation-error'}`);
      }
    }

    return engine;
  }

  setDemPatches(near: WebGpuDemPatchData | null, far: WebGpuDemPatchData | null): void {
    if (this.disposed) return;
    this.world.setDemPatches(near, far);
    this.effects.setCloudDem(far);
  }

  setBuildings(mesh: BuildingMeshData | null): void {
    if (this.disposed) return;
    this.world.setBuildings(mesh);
  }

  setTeleSectorBuildings(
    mesh: BuildingMeshData | null,
    sector: { azDeg: number; halfWidthDeg: number; outerM: number } | null,
  ): void {
    if (this.disposed) return;
    this.world.setTeleSectorBuildings(mesh, sector);
  }

  setRoads(mesh: RoadMesh | null): void {
    if (!this.disposed) this.world.setRoads(mesh);
  }

  setUrbanMask(mask: UrbanMaskResult | null): void {
    if (this.disposed) return;
    this.world.setUrbanMask(mask);
  }

  setCityPatch(patch: NightPatch | null): void {
    if (this.disposed) return;
    this.world.setCityPatch(patch);
  }

  setFarCity(lights: FarBuildingLightData | null): void {
    if (this.disposed) return;
    this.world.setFarCity(lights);
  }

  setFarLamps(xz: Float32Array | null): void {
    if (this.disposed) return;
    this.world.setFarLamps(xz);
  }

  setFarCityLightPoints(data: CityLightPointData | null): void {
    if (this.disposed) return;
    this.world.setFarCityLightPoints(data);
  }

  setCloudWeather(weather: WebGpuCloudWeatherData | null): void {
    if (this.disposed) return;
    this.effects.setCloudWeather(weather);
    this.light.setCloudSky(weather?.sky ?? null);
    this.sceneHaze = weather ? { value: weather.haze } : null;
  }

  getBuildingCount(): number {
    return this.world.getBuildingCount();
  }

  getFarBuildingCount(): number {
    return this.world.getFarBuildingCount();
  }

  private ensureTargets(input: WebGpuSkyFrameInput): { pixelW: number; pixelH: number; depthView: unknown; hdrView: unknown } {
    const pixelW = Math.max(2, Math.round(input.width * input.dpr));
    const pixelH = Math.max(2, Math.round(input.height * input.dpr));
    const resized = pixelW !== this.lastPixelW || pixelH !== this.lastPixelH;
    if (resized) {
      this.canvas.width = pixelW;
      this.canvas.height = pixelH;
    }
    if (!this.depthTexture || resized) {
      if (this.depthTexture) {
        try { this.depthTexture.destroy(); } catch { /* ignore */ }
      }
      this.depthTexture = this.device.createTexture({
        label: 'ForeScape.Depth32Float',
        size: [pixelW, pixelH, 1],
        format: 'depth32float',
        usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.TEXTURE_BINDING,
      });
      this.depthView = this.depthTexture.createView();
    }
    const hdrView = this.effects.ensureSceneHdrTarget(pixelW, pixelH, input.cloudScale ?? 1.0);
    if (resized) {
      this.lastPixelW = pixelW;
      this.lastPixelH = pixelH;
    }
    return { pixelW, pixelH, depthView: this.depthView, hdrView };
  }

  private encodeHdrScene(
    encoder: MinimalGPUCommandEncoder,
    input: WebGpuSkyFrameInput,
    pixelW: number,
    pixelH: number,
    depthView: unknown,
    hdrView: unknown,
    hold?: SkyLightFrame,
  ): { sunAltRad: number; light: SkyLightFrame; finalHdrView: unknown } {
    const camAzRad = input.cameraAzDeg * DEG2RAD;
    const camElRad = Math.max(-89, Math.min(89, input.cameraElDeg)) * DEG2RAD;
    const tanHalfFovY = Math.tan(Math.max(1, Math.min(140, input.fovDeg)) * 0.5 * DEG2RAD);
    const aspect = pixelW / Math.max(1, pixelH);

    // ForeScape 표준 좌표계: +X = 동, +Y = 천정, +Z = 남 (-Z = 북)
    const cosEl = Math.cos(camElRad);
    const fwdX = Math.sin(camAzRad) * cosEl;
    const fwdY = Math.sin(camElRad);
    const fwdZ = -Math.cos(camAzRad) * cosEl;

    const rightX = Math.cos(camAzRad);
    const rightY = 0;
    const rightZ = Math.sin(camAzRad);

    const upX = rightY * fwdZ - rightZ * fwdY;
    const upY = rightZ * fwdX - rightX * fwdZ;
    const upZ = rightX * fwdY - rightY * fwdX;

    const sunAzRad = input.sunAzDeg * DEG2RAD;
    const sunAltRad = input.sunAltDeg * DEG2RAD;
    const cosSunAlt = Math.cos(sunAltRad);
    const sunX = Math.sin(sunAzRad) * cosSunAlt;
    const sunY = Math.sin(sunAltRad);
    const sunZ = -Math.cos(sunAzRad) * cosSunAlt;

    const moonAzRad = input.moonAzDeg * DEG2RAD;
    const moonAltRad = input.moonAltDeg * DEG2RAD;
    const cosMoonAlt = Math.cos(moonAltRad);
    const moonX = Math.sin(moonAzRad) * cosMoonAlt;
    const moonY = Math.sin(moonAltRad);
    const moonZ = -Math.cos(moonAzRad) * cosMoonAlt;

    const light = this.light.frame(input, [sunX, sunY, sunZ], [moonX, moonY, moonZ], [fwdX, fwdY, fwdZ], hold);
    const cloudSunTrans = 1 - light.sky.shade;

    const eyeX = input.eyeEastM ?? 0;
    const eyeZ = input.eyeSouthM ?? 0;
    const eyeCurvDropM = (eyeX * eyeX + eyeZ * eyeZ) / (2 * 6_360_000);
    const eyeGroundY = Math.max(0.5, input.observerGroundElevM + Math.max(0.5, input.eyeHeightM));
    const eyeY = eyeGroundY - eyeCurvDropM;
    const eyeAltitudeKm = Math.max(0.002, eyeGroundY * 0.001);
    const lstRad = computeLstRad(input.dateMs, input.longitudeDeg);
    const flagBits =
      (input.showSun ? 1 : 0) |
      (input.showMoon ? 2 : 0) |
      (input.showStars ? 4 : 0) |
      (input.showMilkyWay ? 8 : 0);

    const lowCov = input.showClouds ? Math.max(0, Math.min(1, input.cloudLow)) : 0;

    // 1) 하늘 유니폼 갱신
    // 구름 장면이 있으면 앱과 같은 장면의 연무(습한 막이 맡은 몫을 뺀 값), 없으면 관측점 날씨에서 바로
    const haze = webGpuHazeOf(this.sceneHaze ? this.sceneHaze.value : input.haze, input.observerGroundElevM * 0.001);
    const horizonHazeExt = haze.surfExtKm + haze.fogExtKm;
    const nearBlds = this.world.getBuildingCount();
    const farBlds = this.world.getFarBuildingCount();
    const urbanDensity = Math.max(
      0,
      Math.min(1, Math.log1p(nearBlds + farBlds * 0.25) / Math.log1p(1200)),
    );
    const urbanGlow = Math.max(0, Math.min(1, input.nightWindowGlow * (0.15 + 0.85 * urbanDensity)));

    const f = this.frameData;
    f[0] = camAzRad;
    f[1] = camElRad;
    f[2] = tanHalfFovY;
    f[3] = aspect;
    f[4] = sunX;
    f[5] = sunY;
    f[6] = sunZ;
    f[7] = sunAltRad;
    f[8] = moonX;
    f[9] = moonY;
    f[10] = moonZ;
    f[11] = Math.max(0, Math.min(1, input.moonFraction));
    f[12] = eyeAltitudeKm;
    f[13] = urbanGlow;
    f[14] = Math.max(0, input.starBrightness);
    f[15] = lstRad;
    f[16] = input.latitudeDeg * DEG2RAD;
    f[17] = flagBits;
    f[18] = input.timeSec;
    f[19] = horizonHazeExt;
    f[20] = light.sky.shade;
    f[21] = Math.max(0.05, light.sky.deckT);
    f[22] = input.cloudAltLowKm;
    writeAirRegion(f, FRAME_AIR_OFFSET, light.sky.region);
    writeHaze(f, FRAME_HAZE_OFFSET, haze);
    this.device.queue.writeBuffer(this.frameUniformBuffer, 0, this.frameData);

    // 위치 기반 생물군계·지붕 권역은 위경도가 바뀔 때만 계산
    const geoKey = `${input.latitudeDeg.toFixed(3)},${input.longitudeDeg.toFixed(3)}`;
    if (geoKey !== this.cachedGeoKey) {
      this.cachedGeoKey = geoKey;
      const b = computeBiomeProfile(input.latitudeDeg, input.longitudeDeg);
      this.cachedBiomeMeta = [b.aridity, b.volcanic, b.tropical, b.boreal];
      this.cachedRoofRegion = computeRoofRegion(input.latitudeDeg, input.longitudeDeg);
    }

    // 2) 지형·바다·건물·원거리 도시 월드 유니폼 갱신
    this.world.updateUniforms({
      eyePosM: [eyeX, eyeY, eyeZ],
      eyeAltitudeKm,
      camRight: [rightX, rightY, rightZ],
      camUp: [upX, upY, upZ],
      camFwd: [fwdX, fwdY, fwdZ],
      aspect,
      tanHalfFovY,
      sunDir: [sunX, sunY, sunZ],
      sunAltRad,
      moonDir: [moonX, moonY, moonZ],
      moonFraction: Math.max(0, Math.min(1, input.moonFraction)),
      timeSec: input.timeSec,
      highQuality: input.highQuality,
      showBuildings: input.showBuildings,
      nightWindowRate: input.nightWindowRate,
      nightWindowGlow: input.nightWindowGlow,
      cloudSunTrans,
      airRegion: light.sky.region,
      cloudSkyT: Math.max(0.05, light.sky.deckT),
      haze,
      eyeHeightM: input.eyeHeightM,
      viewportHeight: pixelH,
      dpr: input.dpr,
      biomeMeta: this.cachedBiomeMeta,
      roofRegion: this.cachedRoofRegion,
      climateSnow: [
        input.snowCover ?? 0,
        input.snowLineM ?? 6000,
        input.snowBeltM ?? 180,
        input.snowLatSign ?? (input.latitudeDeg >= 0 ? 1 : -1),
      ],
      climateSeason: [
        input.rainWetness ?? 0,
        input.seasonPhase ?? 0.5,
        input.temperateFactor ?? Math.max(0, Math.min(1, (Math.abs(input.latitudeDeg) - 18) / 20)),
        input.stylizedGround ? 1 : 0,
      ],
    });

    // 2.5) 지형 그림자·하늘 차폐·접지 AO 사전 베이크 (DEM·건물·해 이동 시에만 실행)
    this.world.encodeShadeBake(encoder, [sunX, sunY, sunZ], input.showBuildings, Boolean(input.interacting));

    // 3) 반해상도 볼류메트릭 구름 패스 (HDR 씬 패스 이전)
    const hasClouds = input.showClouds
      ? this.effects.encodeCloudHalfPass(encoder, {
          camRight: [rightX, rightY, rightZ],
          camUp: [upX, upY, upZ],
          camFwd: [fwdX, fwdY, fwdZ],
          aspect,
          tanHalfFovY,
          eyeAltitudeKm,
          sunDir: [sunX, sunY, sunZ],
          sunAltRad,
          moonDir: [moonX, moonY, moonZ],
          moonFraction: Math.max(0, Math.min(1, input.moonFraction)),
          lowCover: lowCov,
          showLanes: input.showClouds,
          highQuality: input.highQuality && !input.interacting,
          lowAltKm: input.cloudAltLowKm,
          timeSec: input.timeSec,
          dateMs: input.cloudDateMs,
          viewportHeight: pixelH,
          windU: input.windU,
          windV: input.windV,
          urbanGlow,
          hazeExt: horizonHazeExt,
          haze,
          airShade: light.sky.shade,
          airRegion: light.sky.region,
          ground: groundBounceOf(light.sky.ground, sunAltRad, light.sky.shade, light.sky.region, this.groundNow),
          cloudSkyT: Math.max(0.05, light.sky.deckT),
        })
      : false;

    this.world.setCloudHalfView(hasClouds ? this.effects.getCloudHalfView() : null, hasClouds);

    // 4) 선형 HDR 씬 패스: 물리 하늘 → 3층 볼류메트릭 구름 합성 → DEM 지형/해수면 → 3D 건물 → 강수(비/눈)
    const pass = encoder.beginRenderPass({
      label: 'ForeScape.HdrScenePass',
      colorAttachments: [
        {
          view: hdrView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0.0, g: 0.0, b: 0.0, a: 1.0 },
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
        depthClearValue: 0.0,
      },
    });

    pass.setPipeline(this.skyPipeline);
    pass.setBindGroup(0, this.skyBindGroup);
    pass.draw(3, 1, 0, 0);

    if (hasClouds) {
      this.effects.encodeCloudComposite(pass);
    }

    this.world.encodeIntoPass(pass, input.showBuildings);

    if (input.showPaths) {
      this.celestialPaths.encode(pass, {
        camRight: [rightX, rightY, rightZ],
        camUp: [upX, upY, upZ],
        camFwd: [fwdX, fwdY, fwdZ],
        aspect,
        tanHalfFovY,
        latDeg: input.latitudeDeg,
        lonDeg: input.longitudeDeg,
        dateMs: input.dateMs,
        exposure: light.exposure,
        showSun: input.showSun,
        showMoon: input.showMoon,
      });
    }

    if (input.precip.active) {
      const pr = input.precip;
      // 화면에서 보이는 기울기 = 가로 바람 ÷ 떨어지는 속도(비 10.5 · 눈 1.35 m/s)
      const fall = RAIN_FALL_MPS + (SNOW_FALL_MPS - RAIN_FALL_MPS) * pr.snowFrac;
      const windSlant = Math.max(-0.45, Math.min(0.45, (pr.windX * rightX + pr.windZ * rightZ) / fall));
      this.effects.encodePrecipitation(pass, {
        camAzRad,
        camElRad,
        aspect,
        timeSec: input.timeSec,
        sunDir: [sunX, sunY, sunZ],
        sunAltRad,
        precipIntensity: pr.intensity,
        snowFactor: pr.snowFrac,
        windSlant,
        moonFraction: Math.max(0, Math.min(1, input.moonFraction)),
      });
    }

    pass.end();

    // 5) 수면 스크린 공간 반사(SSR): 지형·건물·교각·다리 상판·원거리 실루엣을 수면에 합성
    const finalHdrView = this.waterSsr.encode(encoder, hdrView, depthView, {
      eyePosM: [eyeX, eyeY, eyeZ],
      timeSec: input.timeSec,
      camRight: [rightX, rightY, rightZ],
      camUp: [upX, upY, upZ],
      camFwd: [fwdX, fwdY, fwdZ],
      aspect,
      tanHalfFovY,
      hazeExt: horizonHazeExt,
      highQuality: input.highQuality && !input.interacting,
      sunAltRad,
      width: pixelW,
      height: pixelH,
    });
    return { sunAltRad, light, finalHdrView };
  }

  render(input: WebGpuSkyFrameInput): void {
    if (this.disposed) return;

    // 캔버스 크기를 먼저 맞춤 — 스왑체인 텍스처를 얻은 뒤 크기를 바꾸면 그 텍스처가 파괴되어 제출이 실패함
    const { pixelW, pixelH, depthView, hdrView } = this.ensureTargets(input);
    let swapView: unknown;
    try {
      swapView = this.context.getCurrentTexture().createView();
    } catch {
      // 탭 전환·최소화 중 스왑체인 획득 실패 시 해당 프레임만 안전하게 스킵
      return;
    }

    const encoder = this.device.createCommandEncoder({ label: 'ForeScape.FrameEncoder' });
    const { sunAltRad, light, finalHdrView } = this.encodeHdrScene(encoder, input, pixelW, pixelH, depthView, hdrView);
    this.light.encodeMeter(encoder, finalHdrView, light, input.exposureScale);

    this.effects.encodePostProcess(encoder, swapView, {
      sunAltRad,
      exposure: light.exposure,
      gainView: this.light.gainView,
      toneChroma: input.toneChroma,
      shadowLift: input.shadowLift ?? 0,
      bloomStrength: input.highQuality ? 0.24 : 0.12,
      focusBlur: input.focusBlur ?? 0,
      dpr: input.dpr,
      width: pixelW,
      height: pixelH,
    }, finalHdrView);

    this.device.queue.submit([encoder.finish()]);
  }

  /**
   * GPU 핑퐁 HDR 누적 기반 장노출 시뮬레이션 (별 궤적 Lighten / 평균 노출).
   */
  async renderLongExposure(req: WebGpuLongExposureRequest): Promise<string | null> {
    if (this.disposed) return null;
    await this.effects.ensureAccumPipeline();
    if (this.disposed || req.signal?.aborted) return null;
    const totalSteps = Math.max(2, Math.min(120, Math.round(req.steps)));
    const firstInput = req.buildFrameInput(0, totalSteps);
    const { pixelW, pixelH, depthView, hdrView } = this.ensureTargets(firstInput);
    const { viewA, viewB } = this.effects.ensureAccumTargets(pixelW, pixelH);

    let lastSunAltRad = firstInput.sunAltDeg * DEG2RAD;
    let finalAccumView: unknown = viewA;
    let held: SkyLightFrame | undefined;

    for (let step = 0; step < totalSteps; step++) {
      if (this.disposed || req.signal?.aborted) return null;
      const frameInput = step === 0 ? firstInput : req.buildFrameInput(step, totalSteps);
      const prevView = step % 2 === 0 ? viewB : viewA;
      const dstView = step % 2 === 0 ? viewA : viewB;

      const encoder = this.device.createCommandEncoder({ label: `ForeScape.LongExpStep${step}` });
      const { sunAltRad, light, finalHdrView } = this.encodeHdrScene(encoder, frameInput, pixelW, pixelH, depthView, hdrView, held);
      held ??= light;
      lastSunAltRad = sunAltRad;
      this.effects.encodeAccumStep(encoder, prevView, dstView, 1 / (step + 1), req.lighten, step === 0, finalHdrView);
      this.device.queue.submit([encoder.finish()]);
      finalAccumView = dstView;

      req.onStepProgress?.(step + 1, totalSteps);
      if (step % 4 === 3 && this.device.queue.onSubmittedWorkDone) {
        await this.device.queue.onSubmittedWorkDone();
      }
    }

    if (this.disposed || req.signal?.aborted) return null;

    // 누적된 HDR 결과를 후처리(블룸·ACES·섀도우 리프트)해 스왑체인에 출력
    const finalEncoder = this.device.createCommandEncoder({ label: 'ForeScape.LongExpFinal' });
    const swapView = this.context.getCurrentTexture().createView();
    this.effects.encodePostProcess(
      finalEncoder,
      swapView,
      {
        sunAltRad: lastSunAltRad,
        exposure: held!.exposure * Math.max(0.1, req.exposureGain),
        gainView: this.light.gainView,
        toneChroma: firstInput.toneChroma,
        shadowLift: req.shadowLift,
        bloomStrength: 0.28,
        width: pixelW,
        height: pixelH,
      },
      finalAccumView,
    );
    this.device.queue.submit([finalEncoder.finish()]);
    if (this.device.queue.onSubmittedWorkDone) {
      await this.device.queue.onSubmittedWorkDone();
    }
    return this.takeSnapshot(req.format, req.compress);
  }

  takeSnapshot(format: 'jpeg' | 'png' = 'jpeg', compress = 0.92): string | null {
    if (this.disposed) return null;
    try {
      const mime = format === 'png' ? 'image/png' : 'image/jpeg';
      return this.canvas.toDataURL(mime, compress);
    } catch {
      return null;
    }
  }

  /** 지구본(우주) · 위성 모드를 기존 GPUDevice · 캔버스 위에 직접 렌더링합니다(WebGL 컨텍스트 0개). */
  renderEarthView(params: WebGpuEarthViewParams & { dpr?: number; onAssetLoaded?: () => void }): void {
    if (this.disposed) return;
    if (!this.earthViews) {
      this.earthViews = new WebGpuEarthViews(this.device, this.format, params.onAssetLoaded);
    }
    const dpr = Math.max(1, Math.min(2, params.dpr ?? 1));
    const pixelW = Math.max(2, Math.round(params.width * dpr));
    const pixelH = Math.max(2, Math.round(params.height * dpr));
    if (pixelW !== this.lastPixelW || pixelH !== this.lastPixelH) {
      this.canvas.width = pixelW;
      this.canvas.height = pixelH;
      this.lastPixelW = pixelW;
      this.lastPixelH = pixelH;
    }
    let swapView: unknown;
    try {
      swapView = this.context.getCurrentTexture().createView();
    } catch {
      return;
    }
    this.earthViews.render(swapView, {
      ...params,
      width: pixelW,
      height: pixelH,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.uncapturedErrorHandler && typeof this.device.removeEventListener === 'function') {
      try { this.device.removeEventListener('uncapturederror', this.uncapturedErrorHandler); } catch { /* ignore */ }
    }
    this.earthViews?.dispose();
    this.earthViews = null;
    this.effects.dispose();
    this.light.dispose();
    this.celestialPaths.dispose();
    this.waterSsr.dispose();
    this.world.dispose();
    this.atmLut.dispose();
    if (this.depthTexture) {
      try { this.depthTexture.destroy(); } catch { /* ignore */ }
      this.depthTexture = null;
      this.depthView = null;
    }
    try {
      this.frameUniformBuffer.destroy();
    } catch {
      // ignore
    }
    try {
      this.context.unconfigure?.();
    } catch {
      // ignore
    }
    try {
      this.device.destroy();
    } catch {
      // ignore
    }
  }
}
