/**
 * webgpuTypes.ts — WebGPU 엔진 공통 타입 및 최소 DOM WebGPU 인터페이스.
 *
 * `@webgpu/types` 외부 패키지 없이 `tsc --noEmit` 이 깨끗하게 통과하도록
 * 실제 사용하는 WebGPU API 표면만 선언합니다.
 */

import type { PrecipitationState } from '../engine/scene/precipitationState';
import type { HazeInput } from '../engine/volumetric/hazeTypes';
import type { GroundInput } from '../engine/volumetric/groundBounce';
import type { WeatherTileChannel } from '../engine/volumetric/gpuWeatherTile';
import type { CloudDistLayers, CloudDistMacro } from './WebGpuCloudDistValues.web';

export type WebRenderBackendPref = 'webgl' | 'auto' | 'webgpu';
export type ResolvedRenderBackend = 'webgl' | 'webgpu';

export interface WebGpuCapability {
  supported: boolean;
  reason: string;
  isWindows: boolean;
  adapterName: string | null;
  vendor: string | null;
  architecture: string | null;
  isFallbackAdapter: boolean;
  float32Filterable: boolean;
  maxStorageBufferBindingSize: number;
  maxComputeWorkgroupSizeX: number;
  preferredFormat: string | null;
}

export interface WebGpuDemPatchData {
  rgba: Uint8Array;
  size: number;
  zoom: number;
  originTileX: number;
  originTileY: number;
  blockTiles: number;
  tileSpanM: number;
  observerU: number;
  observerV: number;
  seaMask: Uint8Array | null;
}

export interface WebGpuSkyFrameInput {
  width: number;
  height: number;
  dpr: number;
  cameraAzDeg: number;
  cameraElDeg: number;
  fovDeg: number;
  sunAzDeg: number;
  sunAltDeg: number;
  moonAzDeg: number;
  moonAltDeg: number;
  moonFraction: number;
  moonDistKm: number;
  eyeHeightM: number;
  observerGroundElevM: number;
  latitudeDeg: number;
  longitudeDeg: number;
  dateMs: number;
  /** 구름 이동용 시각 — dateMs 가 띄엄띄엄 바뀌어도 매끄럽게 이어지는 값 */
  cloudDateMs: number;
  exposureScale: number;
  starBrightness: number;
  showSun: boolean;
  showMoon: boolean;
  showStars: boolean;
  showMilkyWay: boolean;
  showClouds: boolean;
  showBuildings: boolean;
  /** 태양·달 하루 궤도 가이드 리본 표시 여부 */
  showPaths?: boolean;
  highQuality: boolean;
  nightWindowRate: number;
  nightWindowGlow: number;
  // Phase 3: 3층 구름 · 바람 · 강수 · 후처리
  cloudLow: number;
  cloudMid: number;
  cloudHigh: number;
  cloudAltLowKm: number;
  /** 저층 바람(m/s, 동 · 북) — 구름 장면이 오기 전 임시 저층 구름이 흐르는 방향 */
  windU: number;
  windV: number;
  /** 비 · 눈 세기 · 비율 · 지표 바람 — 앱 입자와 같은 식 */
  precip: PrecipitationState;
  /** 공기 뿌염 — 앱과 같은 hazeFromObs. 구름 장면이 준비되면 그 장면의 값이 우선 */
  haze: HazeInput | undefined;
  shadowLift?: number;
  /** 설정 "톤 색 유지" */
  toneChroma: boolean;
  interacting?: boolean;
  /** 구름 반해상도 타깃 배율 (기본 0.5, 가버너가 0.35..0.50 사이로 조절) */
  cloudScale?: number;
  /** 지표 기후(적설·설선·강수 젖음·계절·생물군계, computeSurfaceClimate) */
  snowCover?: number;
  snowLineM?: number;
  snowBeltM?: number;
  snowLatSign?: number;
  rainWetness?: number;
  seasonPhase?: number;
  temperateFactor?: number;
  /** 스타일라이즈드 바닥(단색 면 + IGN 디더 경계 + 셀 셰이딩, TERRAIN_LOOK.stylized) */
  stylizedGround?: boolean;
  /** 로드된 씬 원점 기준 눈 수평 이동 오프셋(동쪽 +X, 남쪽 +Z, m) */
  eyeEastM?: number;
  eyeSouthM?: number;
  /** 망원 리포커스(자동초점) 블러 강도 (0..1) */
  focusBlur?: number;
  timeSec: number;
}

/* ── 최소 WebGPU 브라우저 API 타입 (DOM lib 확장 없이 독립 사용) ── */

export interface MinimalGPUAdapterInfo {
  vendor?: string;
  architecture?: string;
  device?: string;
  description?: string;
}

export interface MinimalGPUAdapter {
  readonly features?: ReadonlySet<string>;
  readonly limits?: Record<string, number>;
  readonly isFallbackAdapter?: boolean;
  readonly info?: MinimalGPUAdapterInfo;
  requestAdapterInfo?: () => Promise<MinimalGPUAdapterInfo>;
  requestDevice: (descriptor?: Record<string, unknown>) => Promise<MinimalGPUDevice>;
}

export interface MinimalGPUQueue {
  writeBuffer: (
    buffer: MinimalGPUBuffer,
    bufferOffset: number,
    data: ArrayBufferView | ArrayBuffer,
    dataOffset?: number,
    size?: number,
  ) => void;
  writeTexture: (
    destination: Record<string, unknown>,
    data: ArrayBufferView | ArrayBuffer,
    dataLayout: Record<string, unknown>,
    size: readonly number[],
  ) => void;
  copyExternalImageToTexture?: (
    source: Record<string, unknown>,
    destination: Record<string, unknown>,
    copySize: readonly number[],
  ) => void;
  submit: (commandBuffers: readonly unknown[]) => void;
  onSubmittedWorkDone?: () => Promise<void>;
}

export interface MinimalGPUBuffer {
  destroy: () => void;
}

export interface MinimalGPUTexture {
  createView: (descriptor?: Record<string, unknown>) => unknown;
  destroy: () => void;
}

export interface MinimalGPURenderPassEncoder {
  setPipeline: (pipeline: unknown) => void;
  setBindGroup: (index: number, bindGroup: unknown) => void;
  setVertexBuffer: (slot: number, buffer: MinimalGPUBuffer, offset?: number, size?: number) => void;
  setIndexBuffer: (buffer: MinimalGPUBuffer, indexFormat: 'uint16' | 'uint32', offset?: number, size?: number) => void;
  draw: (vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number) => void;
  drawIndexed: (
    indexCount: number,
    instanceCount?: number,
    firstIndex?: number,
    baseVertex?: number,
    firstInstance?: number,
  ) => void;
  end: () => void;
}

export interface MinimalGPUComputePassEncoder {
  setPipeline: (pipeline: unknown) => void;
  setBindGroup: (index: number, bindGroup: unknown) => void;
  dispatchWorkgroups: (workgroupCountX: number, workgroupCountY?: number, workgroupCountZ?: number) => void;
  end: () => void;
}

export interface MinimalGPUCommandEncoder {
  beginRenderPass: (descriptor: Record<string, unknown>) => MinimalGPURenderPassEncoder;
  beginComputePass: (descriptor?: Record<string, unknown>) => MinimalGPUComputePassEncoder;
  copyBufferToBuffer: (source: MinimalGPUBuffer, sourceOffset: number, destination: MinimalGPUBuffer, destinationOffset: number, size: number) => void;
  copyTextureToTexture: (
    source: Record<string, unknown>,
    destination: Record<string, unknown>,
    copySize: readonly number[],
  ) => void;
  finish: () => unknown;
}

export interface MinimalGPUDevice {
  readonly queue: MinimalGPUQueue;
  readonly lost: Promise<{ reason?: string; message?: string }>;
  createShaderModule: (descriptor: { label?: string; code: string }) => unknown;
  createBuffer: (descriptor: { label?: string; size: number; usage: number }) => MinimalGPUBuffer;
  createTexture: (descriptor: Record<string, unknown>) => MinimalGPUTexture;
  createSampler: (descriptor?: Record<string, unknown>) => unknown;
  createBindGroupLayout: (descriptor: Record<string, unknown>) => unknown;
  createPipelineLayout: (descriptor: Record<string, unknown>) => unknown;
  createBindGroup: (descriptor: Record<string, unknown>) => unknown;
  createRenderPipeline: (descriptor: Record<string, unknown>) => unknown;
  createComputePipeline: (descriptor: Record<string, unknown>) => unknown;
  createRenderPipelineAsync?: (descriptor: Record<string, unknown>) => Promise<unknown>;
  createComputePipelineAsync?: (descriptor: Record<string, unknown>) => Promise<unknown>;
  createCommandEncoder: (descriptor?: Record<string, unknown>) => MinimalGPUCommandEncoder;
  pushErrorScope?: (filter: 'validation' | 'out-of-memory' | 'internal') => void;
  popErrorScope?: () => Promise<{ message?: string } | null>;
  addEventListener?: (type: string, listener: (ev: { error?: { message?: string } }) => void) => void;
  removeEventListener?: (type: string, listener: (ev: { error?: { message?: string } }) => void) => void;
  destroy: () => void;
}

export interface MinimalGPUCanvasContext {
  configure: (config: Record<string, unknown>) => void;
  unconfigure?: () => void;
  getCurrentTexture: () => MinimalGPUTexture;
}

export interface MinimalNavigatorGPU {
  requestAdapter: (options?: { powerPreference?: 'low-power' | 'high-performance'; forceFallbackAdapter?: boolean }) => Promise<MinimalGPUAdapter | null>;
  getPreferredCanvasFormat: () => string;
}

export const GPU_BUFFER_USAGE = {
  MAP_READ: 0x0001,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
} as const;

export const GPU_TEXTURE_USAGE = {
  COPY_SRC: 0x01,
  COPY_DST: 0x02,
  TEXTURE_BINDING: 0x04,
  STORAGE_BINDING: 0x08,
  RENDER_ATTACHMENT: 0x10,
} as const;

export const GPU_SHADER_STAGE = {
  VERTEX: 0x1,
  FRAGMENT: 0x2,
  COMPUTE: 0x4,
} as const;

/** 중 · 상층 구름 한 층(WebGpuCloudWeather.web.ts 가 채움). 길이는 km, 소광은 1/km. */
export interface WebGpuCloudLane {
  band: 'low' | 'mid' | 'high';
  genus: string;
  cover: number;
  /** 날씨 타일 채널(0..3) */
  channel: number;
  baseKm: number;
  topKm: number;
  sigmaPerKm: number;
  /** 연직 소광 단면: exp 항, exp 지수, 1차 항, 상수 항 */
  profile: readonly [number, number, number, number];
  ice: number;
  mode: number;
  edge: number;
  envBase: number;
  envTop: number;
  densPow: number;
  floor: number;
  erode: number;
  carve: number;
  wisp: number;
  /** 동 · 북 바람(km/h) */
  windKmh: readonly [number, number];
  /** 장면 시각까지 밀려간 거리(동 · 북 km) */
  driftKm: readonly [number, number];
  cellAmp: number;
  cellLamKm: number;
  /** 하늘빛 가림 세기 */
  ao: number;
  /** 위층을 지난 직사광 몫 */
  beamT: number;
}

/** 흐린 날 채우기 덱(저 · 중층을 합친 한 층) — WebGL2 의 파동 장(cloudWave.ts)과 같은 무늬 · 같은 밀도식. */
export interface WebGpuWaveDeck {
  /** 하늘빛 가림 세기 · 위층을 지난 직사광 몫 */
  ao: number;
  beamT: number;
  key: string;
  genus: string;
  cover: number;
  baseKm: number;
  topKm: number;
  sigmaPerKm: number;
  /** 가로 n × n · 세로 nz 칸의 반정밀도 무늬 */
  n: number;
  nz: number;
  half16: Uint16Array;
  halfM: number;
  tau: number;
  chi: number;
  edge: number;
  /** 밀도 단면 기준 밑면 · 두께(m, 해발) */
  profBaseM: number;
  profThickM: number;
  windKmh: readonly [number, number];
  driftKm: readonly [number, number];
}

/** 구름층이 하늘을 가리는 정도 — 앱의 skyLight 함수 값 */
export interface WebGpuCloudSky {
  /** 구름층을 지난 확산빛 비율(노출) */
  deckT: number;
  /** 구름 아래 공기 그늘 비율과 구름 꼭대기 · 밑면(해발 km) */
  shade: number;
  topKm: number;
  baseKm: number;
  repBaseKm: number;
  /** 둘레 16곳의 그늘 · 확산광 몫(앱 airRegionOf 의 q). 자료가 없으면 null */
  region: readonly number[] | null;
  /** 구름 아래 땅(자리 · 날짜 · 적설) */
  ground: GroundInput | null;
}
/** 해 높이(°) → 구름이 하늘을 가리는 정도 */
export type WebGpuCloudSkyAt = (sunAltDeg: number) => WebGpuCloudSky;

export interface WebGpuCloudWeatherData {
  /** 분포를 계산한 장면 시각 — 그 뒤로는 바람으로 밀림 */
  sceneMs: number;
  lanes: WebGpuCloudLane[];
  wave: WebGpuWaveDeck | null;
  /** 날씨 타일 네 채널의 값과 그 값이 바뀌었는지 보는 열쇠 */
  channels: WeatherTileChannel[];
  tileKey: string;
  /** 넓은 운량 장(예보 고리가 없으면 null) */
  macro: CloudDistMacro | null;
  dist: CloudDistLayers;
  sky: WebGpuCloudSkyAt;
  /** 이 장면의 공기 뿌염(없으면 맑음) */
  haze: HazeInput | undefined;
  /** 채우기 덱의 기둥 광학두께(없으면 undefined) */
  waveTau?: number;
}
