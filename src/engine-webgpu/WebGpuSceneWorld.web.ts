/**
 * WebGpuSceneWorld.web.ts — Phase 2+ 순수 WebGPU 지형 · 해수면 · 내륙 하천 · 근거리/원거리 도로 · 3D 건물 · 원거리 건물 렌더러.
 *
 * - 근거리/원거리 Terrarium DEM 텍스처(`rgba8unorm`, 256바이트 행 정렬 업로드) + 외해 바다 마스크
 * - MVT 도시·수계 텍스처(`urbanTex`: R=도시, G=강/호수, B=건물 주변) + 포장·하천·가로등 텍스처(`paveTex`: R=시멘트 SDF, G=아스팔트 SDF, B=고해상도 하천, A=가로등 빛웅덩이)
 * - 동심원 극좌표 지형/해수면 메쉬 정점·인덱스 버퍼
 * - 근거리 3D 건물(`BuildingMeshData`) + 원거리 건물 실루엣(`FarBuildingLightData`) + 원거리 간선도로 리본(`FarRoadMeshData`)
 * - 명시적 공용 BindGroupLayout(binding 0..11) + Reverse-Z `depth32float` 깊이 테스트
 */
import { AIR_REGION_FLOATS, writeAirRegion } from './shaders/airRegion.wgsl';
import type { BuildingMeshData } from '../utils/buildings/buildingTiles';
import { buildDeckHeightRgba, DECK_HEIGHT_TEX_SIZE } from '../utils/buildings/bridgeDecks';
import type { FarBuildingLightData, FarRoadMeshData } from '../utils/buildings/farBuildingsLoad';
import type { UrbanMaskResult } from '../utils/buildings/mvtTiles';
import { NATURE_LEVELS, NATURE_SIZE } from '../utils/terrain/landcoverTiles';
import { BUILDINGS_WGSL } from './shaders/buildings.wgsl';
import { CANOPY_SHELL_WGSL } from './shaders/canopyShell.wgsl';
import { FAR_BLD_SIL_WGSL, FAR_ROAD_WGSL } from './shaders/farCity.wgsl';
import { TERRAIN_SEA_WGSL } from './shaders/terrainSea.wgsl';
import type { WebGpuAtmosphereLut } from './WebGpuAtmosphereLut.web';
import { WebGpuBridgeDecks } from './WebGpuBridgeDecks.web';
import { WebGpuSolidRoads } from './WebGpuSolidRoads.web';
import { WebGpuStreetLamps } from './WebGpuStreetLamps.web';
import { buildRadialTerrainMesh } from './WebGpuTerrainMesh.web';
import {
  GPU_BUFFER_USAGE,
  GPU_SHADER_STAGE,
  GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUDevice,
  type MinimalGPURenderPassEncoder,
  type MinimalGPUTexture,
  type WebGpuDemPatchData,
} from './webgpuTypes';
import { HAZE_FLOATS, writeHaze, type WebGpuHaze } from './WebGpuHaze.web';

// WorldUniforms: 12 x vec4<f32> = 48 floats = 192 bytes
const WORLD_AIR_OFFSET = 48;
const WORLD_HAZE_OFFSET = WORLD_AIR_OFFSET + AIR_REGION_FLOATS;
const WORLD_UNIFORM_FLOATS = WORLD_HAZE_OFFSET + HAZE_FLOATS;
const WORLD_UNIFORM_BYTES = WORLD_UNIFORM_FLOATS * 4;
// TerrainExtraUniforms: 3 x vec4<f32> = 12 floats = 48 bytes (landcoverMeta + bldHeightMeta + biomeMeta)
const TERRAIN_EXTRA_FLOATS = 12;
const TERRAIN_EXTRA_BYTES = TERRAIN_EXTRA_FLOATS * 4;
// BuildingExtraUniforms: 2 x vec4<f32> = 8 floats = 32 bytes (bldHeightMeta + roofRegion)
const BLD_SHADOW_UNIFORM_FLOATS = 8;
const BLD_SHADOW_UNIFORM_BYTES = BLD_SHADOW_UNIFORM_FLOATS * 4;
import { BUILDING_HEIGHT_HALF_M } from '../utils/buildings/buildingTiles';
const BLD_HEIGHT_SIZE = 512;
const BLD_HEIGHT_HALF_M = BUILDING_HEIGHT_HALF_M;
const NATURE_ATLAS_HEIGHT = NATURE_SIZE * NATURE_LEVELS.length;

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

function floatToHalf(val: number): number {
  _f32[0] = val;
  const x = _u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 127 + 15;
  const mant = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    const m = (mant | 0x800000) >>> (1 - exp);
    return sign | ((m + 0x1000) >>> 13);
  }
  if (exp >= 31) return sign | 0x7bff;
  return sign | (exp << 10) | ((mant + 0x1000) >>> 13);
}

function createPlaceholderR16Texture(device: MinimalGPUDevice, label: string): MinimalGPUTexture {
  const tex = device.createTexture({
    label,
    size: [1, 1, 1],
    format: 'r16float',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
  });
  const zeroRow = new Uint16Array(128);
  device.queue.writeTexture(
    { texture: tex },
    zeroRow,
    { bytesPerRow: 256, rowsPerImage: 1 },
    [1, 1, 1],
  );
  return tex;
}

function createPlaceholderRgba16FTexture(device: MinimalGPUDevice, label: string): MinimalGPUTexture {
  const tex = device.createTexture({
    label,
    size: [1, 1, 1],
    format: 'rgba16float',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
  });
  const row = new Uint16Array(128);
  row[3] = floatToHalf(1.0);
  device.queue.writeTexture(
    { texture: tex },
    row,
    { bytesPerRow: 256, rowsPerImage: 1 },
    [1, 1, 1],
  );
  return tex;
}

function rasterizeBuildingHeightTex(device: MinimalGPUDevice, mesh: BuildingMeshData): MinimalGPUTexture {
  const size = BLD_HEIGHT_SIZE;
  const halfM = BLD_HEIGHT_HALF_M;
  const invSpan = size / (2 * halfM);
  const heights = new Float32Array(size * size);
  const pos = mesh.positions;
  const triCount = Math.floor(mesh.vertexCount / 3);

  for (let t = 0; t < triCount; t++) {
    const o = t * 9;
    const x0 = pos[o];
    const y0 = pos[o + 1];
    const z0 = pos[o + 2];
    const x1 = pos[o + 3];
    const y1 = pos[o + 4];
    const z1 = pos[o + 5];
    const x2 = pos[o + 6];
    const y2 = pos[o + 7];
    const z2 = pos[o + 8];

    const topY = Math.max(y0, Math.max(y1, y2));
    if (topY <= 0.5) continue;

    const minX = Math.min(x0, Math.min(x1, x2));
    const maxX = Math.max(x0, Math.max(x1, x2));
    const minZ = Math.min(z0, Math.min(z1, z2));
    const maxZ = Math.max(z0, Math.max(z1, z2));
    if (maxX < -halfM || minX > halfM || maxZ < -halfM || minZ > halfM) continue;

    const u0 = (x0 + halfM) * invSpan;
    const v0 = (z0 + halfM) * invSpan;
    const u1 = (x1 + halfM) * invSpan;
    const v1 = (z1 + halfM) * invSpan;
    const u2 = (x2 + halfM) * invSpan;
    const v2 = (z2 + halfM) * invSpan;

    const area2 = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
    if (Math.abs(area2) < 1e-4) continue;

    const c0 = Math.max(0, Math.floor((minX + halfM) * invSpan));
    const c1 = Math.min(size - 1, Math.floor((maxX + halfM) * invSpan));
    const r0 = Math.max(0, Math.floor((minZ + halfM) * invSpan));
    const r1 = Math.min(size - 1, Math.floor((maxZ + halfM) * invSpan));
    if (c1 - c0 > 64 || r1 - r0 > 64) continue;

    // 1텍셀 이하 초소형 지붕은 보수적 채움으로 누락 방지
    if (c0 === c1 && r0 === r1) {
      const idx = r0 * size + c0;
      if (topY > heights[idx]) heights[idx] = topY;
      continue;
    }

    const invArea2 = 1 / area2;
    const sign = area2 > 0 ? 1 : -1;
    for (let r = r0; r <= r1; r++) {
      const py = r + 0.5;
      const rowOff = r * size;
      for (let c = c0; c <= c1; c++) {
        const px = c + 0.5;
        const w0 = ((u1 - px) * (v2 - py) - (u2 - px) * (v1 - py)) * sign;
        const w1 = ((u2 - px) * (v0 - py) - (u0 - px) * (v2 - py)) * sign;
        const w2 = ((u0 - px) * (v1 - py) - (u1 - px) * (v0 - py)) * sign;
        if (w0 >= 0 && w1 >= 0 && w2 >= 0) {
          const b0 = w0 * sign * invArea2;
          const b1 = w1 * sign * invArea2;
          const b2 = w2 * sign * invArea2;
          const h = b0 * y0 + b1 * y1 + b2 * y2;
          const idx = rowOff + c;
          if (h > heights[idx]) heights[idx] = h;
        }
      }
    }
  }

  const packed = new Uint16Array(size * size);
  for (let i = 0; i < heights.length; i++) {
    packed[i] = floatToHalf(heights[i]);
  }

  const tex = device.createTexture({
    label: 'ForeScape.BldHeightTex',
    size: [size, size, 1],
    format: 'r16float',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
  });
  device.queue.writeTexture(
    { texture: tex },
    packed,
    { bytesPerRow: size * 2, rowsPerImage: size },
    [size, size, 1],
  );
  return tex;
}

function uploadRgba8Texture(
  device: MinimalGPUDevice,
  rgba: Uint8Array,
  width: number,
  height: number,
  label: string,
): MinimalGPUTexture {
  const tex = device.createTexture({
    label,
    size: [width, height, 1],
    format: 'rgba8unorm',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
  });

  const unalignedBytesPerRow = width * 4;
  const bytesPerRow = Math.ceil(unalignedBytesPerRow / 256) * 256;
  let uploadData: Uint8Array;
  if (bytesPerRow === unalignedBytesPerRow) {
    uploadData = rgba;
  } else {
    uploadData = new Uint8Array(bytesPerRow * height);
    for (let y = 0; y < height; y++) {
      const srcOff = y * unalignedBytesPerRow;
      uploadData.set(rgba.subarray(srcOff, srcOff + unalignedBytesPerRow), y * bytesPerRow);
    }
  }

  device.queue.writeTexture(
    { texture: tex },
    uploadData,
    { bytesPerRow, rowsPerImage: height },
    [width, height, 1],
  );
  return tex;
}

function createPlaceholderTexture(device: MinimalGPUDevice, r: number, g: number, b: number, a: number, label: string): MinimalGPUTexture {
  const px = new Uint8Array([r, g, b, a]);
  return uploadRgba8Texture(device, px, 1, 1, label);
}

interface BuildingGpuBuffers {
  positions: MinimalGPUBuffer;
  normals: MinimalGPUBuffer;
  groundPos: MinimalGPUBuffer;
  wallCoords: MinimalGPUBuffer;
  styles: MinimalGPUBuffer;
  vertexCount: number;
  buildingCount: number;
}

interface FarSilGpuBuffers {
  positions: MinimalGPUBuffer;
  sides: MinimalGPUBuffer;
  indices: MinimalGPUBuffer;
  indexCount: number;
  silCount: number;
}

interface FarRoadGpuBuffers {
  positions: MinimalGPUBuffer;
  offsets: MinimalGPUBuffer;
  indices: MinimalGPUBuffer;
  indexCount: number;
  segCount: number;
}

export interface WorldFrameParams {
  eyePosM: readonly [number, number, number];
  eyeAltitudeKm: number;
  camRight: readonly [number, number, number];
  camUp: readonly [number, number, number];
  camFwd: readonly [number, number, number];
  aspect: number;
  tanHalfFovY: number;
  sunDir: readonly [number, number, number];
  sunAltRad: number;
  moonDir: readonly [number, number, number];
  moonFraction: number;
  timeSec: number;
  highQuality: boolean;
  showBuildings: boolean;
  nightWindowRate: number;
  nightWindowGlow: number;
  cloudSunTrans: number;
  /** 둘레의 구름 그늘(airRegion.ts). 없으면 관측점 값 */
  airRegion: readonly number[] | null;
  /** 구름층을 지난 확산광 몫(앱 cloudSkyT) */
  cloudSkyT: number;
  haze: WebGpuHaze;
  eyeHeightM: number;
  viewportHeight: number;
  dpr: number;
  /** [aridity, tropical, boreal, treelineM] */
  biomeMeta: readonly [number, number, number, number];
  /** [korea, japan, europe, naGlobal] 권역별 지붕 가중치 (합=1) */
  roofRegion: readonly [number, number, number, number];
}

export class WebGpuSceneWorld {
  private readonly device: MinimalGPUDevice;
  private readonly atmLut: WebGpuAtmosphereLut;
  private readonly worldUniformBuffer: MinimalGPUBuffer;
  private readonly worldData = new Float32Array(WORLD_UNIFORM_FLOATS);
  private readonly bindGroupLayout: unknown;
  private readonly terrainBindGroupLayout: unknown;
  private readonly terrainExtraUniformBuffer: MinimalGPUBuffer;
  private readonly terrainExtraData = new Float32Array(TERRAIN_EXTRA_FLOATS);
  private readonly buildingShadowBindGroupLayout: unknown;
  private readonly buildingShadowUniformBuffer: MinimalGPUBuffer;
  private readonly buildingShadowData = new Float32Array(BLD_SHADOW_UNIFORM_FLOATS);
  private readonly terrainPipeline: unknown;
  private readonly canopyShellPipeline: unknown;
  private readonly buildingPipeline: unknown;
  private readonly farSilPipeline: unknown;
  private readonly farRoadPipeline: unknown;

  // 지형 및 3겹 캐노피 쉘 동심원 메쉬 버퍼
  private readonly terrainVb: MinimalGPUBuffer;
  private readonly terrainIb: MinimalGPUBuffer;
  private readonly terrainIndexCount: number;
  private readonly canopyShellVb: MinimalGPUBuffer;
  private readonly canopyShellIb: MinimalGPUBuffer;
  private readonly canopyShellIndexCount: number;

  // DEM / 바다 / 도시 / 포장·하천 / 토지피복·자연아틀라스 텍스처 및 메타
  private nearDemTex: MinimalGPUTexture;
  private farDemTex: MinimalGPUTexture;
  private seaMaskTex: MinimalGPUTexture;
  private urbanTex: MinimalGPUTexture;
  private paveTex: MinimalGPUTexture;
  private landcoverTex: MinimalGPUTexture;
  private natureTex: MinimalGPUTexture;
  private bldHeightTex: MinimalGPUTexture;
  private bldHeightValid = false;
  private deckHeightTex: MinimalGPUTexture;
  private deckHeightValid = false;
  private readonly cloudHalfPlaceholderTex: MinimalGPUTexture;
  private readonly cloudHalfPlaceholderView: unknown;
  private cloudHalfView: unknown | null = null;
  private cloudHalfValid = false;
  private nearMeta = { obsU: 0, obsV: 0, tileSpanM: 1, blockTiles: 0 };
  private farMeta = { obsU: 0, obsV: 0, tileSpanM: 1, blockTiles: 0 };
  private seaMaskValid = false;
  private urbanMeta = { halfM: 3200, valid: false, paveHalfM: 1600, paveValid: false };
  private landcoverMeta = { halfM: 3200, landcoverValid: false, natureValid: false };
  private worldBindGroup: unknown;
  private terrainBindGroup: unknown;
  private buildingShadowBindGroup: unknown;

  // 3D 건물 · 원거리 건물 실루엣 · 원거리 도로 버퍼
  private buildingBuffers: BuildingGpuBuffers | null = null;
  private farSilBuffers: FarSilGpuBuffers | null = null;
  private farRoadBuffers: FarRoadGpuBuffers | null = null;
  private readonly bridgeDecks: WebGpuBridgeDecks;
  private readonly solidRoads: WebGpuSolidRoads;
  private readonly streetLamps: WebGpuStreetLamps;
  private lampEyeHeightM = 0;
  private lampGlow = 0;
  private disposed = false;

  constructor(device: MinimalGPUDevice, format: string, atmLut: WebGpuAtmosphereLut, private readonly cloudShadowView: unknown) {
    this.device = device;
    this.atmLut = atmLut;

    this.worldUniformBuffer = device.createBuffer({
      label: 'ForeScape.WorldUniforms',
      size: WORLD_UNIFORM_BYTES,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    this.terrainExtraUniformBuffer = device.createBuffer({
      label: 'ForeScape.TerrainExtraUniforms',
      size: TERRAIN_EXTRA_BYTES,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    this.buildingShadowUniformBuffer = device.createBuffer({
      label: 'ForeScape.BuildingShadowUniforms',
      size: BLD_SHADOW_UNIFORM_BYTES,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });

    // 1x1 플레이스홀더 텍스처 (Terrarium 0m = R=128, G=0, B=0, A=255)
    this.nearDemTex = createPlaceholderTexture(device, 128, 0, 0, 255, 'ForeScape.NearDemPlaceholder');
    this.farDemTex = createPlaceholderTexture(device, 128, 0, 0, 255, 'ForeScape.FarDemPlaceholder');
    this.seaMaskTex = createPlaceholderTexture(device, 0, 0, 0, 255, 'ForeScape.SeaMaskPlaceholder');
    this.urbanTex = createPlaceholderTexture(device, 0, 0, 0, 255, 'ForeScape.UrbanPlaceholder');
    this.paveTex = createPlaceholderTexture(device, 0, 0, 0, 0, 'ForeScape.PavePlaceholder');
    this.landcoverTex = createPlaceholderTexture(device, 0, 0, 0, 0, 'ForeScape.LandcoverPlaceholder');
    this.natureTex = createPlaceholderTexture(device, 0, 0, 0, 0, 'ForeScape.NaturePlaceholder');
    this.bldHeightTex = createPlaceholderR16Texture(device, 'ForeScape.BldHeightPlaceholder');
    this.deckHeightTex = createPlaceholderTexture(device, 0, 0, 0, 0, 'ForeScape.DeckHeightPlaceholder');
    this.cloudHalfPlaceholderTex = createPlaceholderRgba16FTexture(device, 'ForeScape.CloudHalfPlaceholder');
    this.cloudHalfPlaceholderView = this.cloudHalfPlaceholderTex.createView();

    // 동심원 지형 메쉬 업로드
    const mesh = buildRadialTerrainMesh(160, 110, 65000);
    this.terrainIndexCount = mesh.indexCount;
    this.terrainVb = device.createBuffer({
      label: 'ForeScape.TerrainRadialVB',
      size: mesh.positionsXZ.byteLength,
      usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
    });
    device.queue.writeBuffer(this.terrainVb, 0, mesh.positionsXZ);

    this.terrainIb = device.createBuffer({
      label: 'ForeScape.TerrainRadialIB',
      size: mesh.indices.byteLength,
      usage: GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_DST,
    });
    device.queue.writeBuffer(this.terrainIb, 0, mesh.indices);

    // 근·중거리 산림 5겹 캐노피 쉘 전용 경량 동심원 메쉬 (8.6 km 이내)
    const shellMesh = buildRadialTerrainMesh(144, 56, 8600);
    this.canopyShellIndexCount = shellMesh.indexCount;
    this.canopyShellVb = device.createBuffer({
      label: 'ForeScape.CanopyShellVB',
      size: shellMesh.positionsXZ.byteLength,
      usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
    });
    device.queue.writeBuffer(this.canopyShellVb, 0, shellMesh.positionsXZ);
    this.canopyShellIb = device.createBuffer({
      label: 'ForeScape.CanopyShellIB',
      size: shellMesh.indices.byteLength,
      usage: GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_DST,
    });
    device.queue.writeBuffer(this.canopyShellIb, 0, shellMesh.indices);

    // 명시적 공용 BindGroupLayout (지형/건물/원거리 도시 파이프라인 공용, binding 0..12)
    const vf = GPU_SHADER_STAGE.VERTEX | GPU_SHADER_STAGE.FRAGMENT;
    this.bindGroupLayout = device.createBindGroupLayout({
      label: 'ForeScape.WorldBGL',
      entries: [
        { binding: 0, visibility: vf, buffer: { type: 'uniform' } },
        { binding: 1, visibility: vf, buffer: { type: 'uniform' } },
        { binding: 2, visibility: vf, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 3, visibility: vf, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 4, visibility: vf, texture: { sampleType: 'float', viewDimension: '3d' } },
        { binding: 5, visibility: vf, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 6, visibility: vf, sampler: { type: 'filtering' } },
        { binding: 7, visibility: vf, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 8, visibility: vf, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 9, visibility: vf, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 10, visibility: vf, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 11, visibility: vf, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 12, visibility: vf, texture: { sampleType: 'float', viewDimension: '2d' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({
      label: 'ForeScape.WorldPipelineLayout',
      bindGroupLayouts: [this.bindGroupLayout],
    });

    // 지형 전용 @group(1): MVT 4채널 토지피복 + 위성 ESA WorldCover 3겹 아틀라스 + 건물 높이맵 + 반해상도 구름 반사 (공용 @group(0) 미변경)
    this.terrainBindGroupLayout = device.createBindGroupLayout({
      label: 'ForeScape.TerrainSurfaceBGL',
      entries: [
        { binding: 0, visibility: vf, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 2, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 3, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 4, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 5, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
      ],
    });
    const terrainPipelineLayout = device.createPipelineLayout({
      label: 'ForeScape.TerrainPipelineLayout',
      bindGroupLayouts: [this.bindGroupLayout, this.terrainBindGroupLayout],
    });

    // 건물·고가도로·교각 그림자 전용 @group(1)/@group(2): 메타 유니폼 + 건물 높이맵 + 교량/교각 높이맵
    this.buildingShadowBindGroupLayout = device.createBindGroupLayout({
      label: 'ForeScape.BuildingShadowBGL',
      entries: [
        { binding: 0, visibility: GPU_SHADER_STAGE.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 2, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
      ],
    });
    const buildingPipelineLayout = device.createPipelineLayout({
      label: 'ForeScape.BuildingPipelineLayout',
      bindGroupLayouts: [this.bindGroupLayout, this.buildingShadowBindGroupLayout],
    });

    this.solidRoads = new WebGpuSolidRoads(device, format, terrainPipelineLayout);

    // 1) 지형 + 해수면 + 하천 + 근거리 도로 파이프라인
    const terrainModule = device.createShaderModule({
      label: 'ForeScape.TerrainSeaWGSL',
      code: TERRAIN_SEA_WGSL,
    });
    this.terrainPipeline = device.createRenderPipeline({
      label: 'ForeScape.TerrainSeaPipeline',
      layout: terrainPipelineLayout,
      vertex: {
        module: terrainModule,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: 8,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
          },
        ],
      },
      fragment: {
        module: terrainModule,
        entryPoint: 'fsMain',
        targets: [{ format }],
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: 'none',
      },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
    });

    // 1.5) 근·중거리 산림 3겹 인스턴스 캐노피 쉘 파이프라인
    const canopyShellModule = device.createShaderModule({
      label: 'ForeScape.CanopyShellWGSL',
      code: CANOPY_SHELL_WGSL,
    });
    this.canopyShellPipeline = device.createRenderPipeline({
      label: 'ForeScape.CanopyShellPipeline',
      layout: terrainPipelineLayout,
      vertex: {
        module: canopyShellModule,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: 8,
            attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }],
          },
        ],
      },
      fragment: {
        module: canopyShellModule,
        entryPoint: 'fsMain',
        targets: [{ format }],
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: 'none',
      },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
    });

    // 2) 근거리 3D 건물 + 창문 내부/반사 파이프라인 (5개 정점 속성 슬롯)
    const buildingModule = device.createShaderModule({
      label: 'ForeScape.BuildingsWGSL',
      code: BUILDINGS_WGSL,
    });
    this.buildingPipeline = device.createRenderPipeline({
      label: 'ForeScape.BuildingsPipeline',
      layout: buildingPipelineLayout,
      vertex: {
        module: buildingModule,
        entryPoint: 'vsMain',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
          { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] },
          { arrayStride: 16, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x4' }] },
          { arrayStride: 4, attributes: [{ shaderLocation: 4, offset: 0, format: 'float32' }] },
        ],
      },
      fragment: {
        module: buildingModule,
        entryPoint: 'fsMain',
        targets: [{ format }],
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: 'none',
      },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
    });

    // 3) 원거리 건물 실루엣 + 야간 창문 파이프라인 (900m ~ 30km)
    const farSilModule = device.createShaderModule({
      label: 'ForeScape.FarBldSilWGSL',
      code: FAR_BLD_SIL_WGSL,
    });
    this.farSilPipeline = device.createRenderPipeline({
      label: 'ForeScape.FarBldSilPipeline',
      layout: pipelineLayout,
      vertex: {
        module: farSilModule,
        entryPoint: 'vsMain',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32' }] },
        ],
      },
      fragment: {
        module: farSilModule,
        entryPoint: 'fsMain',
        targets: [{ format }],
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: 'none',
      },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'greater',
      },
    });

    // 4) 원거리 연속 간선도로 리본 파이프라인 (820m ~ 26km, 알파 블렌딩)
    const farRoadModule = device.createShaderModule({
      label: 'ForeScape.FarRoadWGSL',
      code: FAR_ROAD_WGSL,
    });
    this.farRoadPipeline = device.createRenderPipeline({
      label: 'ForeScape.FarRoadPipeline',
      layout: pipelineLayout,
      vertex: {
        module: farRoadModule,
        entryPoint: 'vsMain',
        buffers: [
          { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
        ],
      },
      fragment: {
        module: farRoadModule,
        entryPoint: 'fsMain',
        targets: [
          {
            format,
            blend: {
              color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: 'none',
      },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      },
    });

    // 5) 다리 상판 및 가로등(입체 + 밤 빛점)
    this.bridgeDecks = new WebGpuBridgeDecks(device, format, this.bindGroupLayout, this.buildingShadowBindGroupLayout);
    this.streetLamps = new WebGpuStreetLamps(device, format, pipelineLayout);

    this.rebuildBindGroup();
    this.rebuildTerrainBindGroup();
    this.rebuildBuildingShadowBindGroup();
  }

  private rebuildBindGroup(): void {
    this.worldBindGroup = this.device.createBindGroup({
      label: 'ForeScape.WorldBindGroup',
      layout: this.bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.atmLut.atmParamsBuffer } },
        { binding: 1, resource: { buffer: this.worldUniformBuffer } },
        { binding: 2, resource: this.atmLut.transmittanceView },
        { binding: 3, resource: this.atmLut.scatteringView },
        { binding: 4, resource: this.atmLut.singleMieView },
        { binding: 5, resource: this.atmLut.irradianceView },
        { binding: 6, resource: this.atmLut.linearSampler },
        { binding: 7, resource: this.nearDemTex.createView() },
        { binding: 8, resource: this.farDemTex.createView() },
        { binding: 9, resource: this.seaMaskTex.createView() },
        { binding: 10, resource: this.urbanTex.createView() },
        { binding: 11, resource: this.paveTex.createView() },
        { binding: 12, resource: this.cloudShadowView },
      ],
    });
  }

  private rebuildTerrainBindGroup(): void {
    this.terrainBindGroup = this.device.createBindGroup({
      label: 'ForeScape.TerrainSurfaceBindGroup',
      layout: this.terrainBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.terrainExtraUniformBuffer } },
        { binding: 1, resource: this.landcoverTex.createView() },
        { binding: 2, resource: this.natureTex.createView() },
        { binding: 3, resource: this.bldHeightTex.createView() },
        { binding: 4, resource: this.cloudHalfView ?? this.cloudHalfPlaceholderView },
        { binding: 5, resource: this.deckHeightTex.createView() },
      ],
    });
  }

  setCloudHalfView(view: unknown | null, valid: boolean): void {
    if (this.disposed) return;
    const nextValid = Boolean(valid && view);
    const nextView = nextValid ? view : null;
    if (nextView !== this.cloudHalfView) {
      this.cloudHalfView = nextView;
      this.rebuildTerrainBindGroup();
    }
    if (nextValid !== this.cloudHalfValid) {
      this.cloudHalfValid = nextValid;
      this.terrainExtraData[7] = nextValid ? 1 : 0;
      this.device.queue.writeBuffer(this.terrainExtraUniformBuffer, 0, this.terrainExtraData);
    }
  }

  private rebuildBuildingShadowBindGroup(): void {
    this.buildingShadowBindGroup = this.device.createBindGroup({
      label: 'ForeScape.BuildingShadowBindGroup',
      layout: this.buildingShadowBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.buildingShadowUniformBuffer } },
        { binding: 1, resource: this.bldHeightTex.createView() },
        { binding: 2, resource: this.deckHeightTex.createView() },
      ],
    });
  }

  setDemPatches(near: WebGpuDemPatchData | null, far: WebGpuDemPatchData | null): void {
    if (this.disposed) return;

    const prevNear = this.nearDemTex;
    const prevFar = this.farDemTex;
    const prevSea = this.seaMaskTex;

    if (near) {
      this.nearDemTex = uploadRgba8Texture(this.device, near.rgba, near.size, near.size, 'ForeScape.NearDemTex');
      this.nearMeta = {
        obsU: near.observerU,
        obsV: near.observerV,
        tileSpanM: near.tileSpanM,
        blockTiles: near.blockTiles,
      };
    } else {
      this.nearDemTex = createPlaceholderTexture(this.device, 128, 0, 0, 255, 'ForeScape.NearDemPlaceholder');
      this.nearMeta = { obsU: 0, obsV: 0, tileSpanM: 1, blockTiles: 0 };
    }

    if (far) {
      this.farDemTex = uploadRgba8Texture(this.device, far.rgba, far.size, far.size, 'ForeScape.FarDemTex');
      this.farMeta = {
        obsU: far.observerU,
        obsV: far.observerV,
        tileSpanM: far.tileSpanM,
        blockTiles: far.blockTiles,
      };
      if (far.seaMask && far.seaMask.length >= far.size * far.size) {
        const total = far.size * far.size;
        const rgba = new Uint8Array(total * 4);
        for (let i = 0; i < total; i++) {
          const v = far.seaMask[i];
          const o = i * 4;
          rgba[o] = v;
          rgba[o + 1] = v;
          rgba[o + 2] = v;
          rgba[o + 3] = 255;
        }
        this.seaMaskTex = uploadRgba8Texture(this.device, rgba, far.size, far.size, 'ForeScape.SeaMaskTex');
        this.seaMaskValid = true;
      } else {
        this.seaMaskTex = createPlaceholderTexture(this.device, 0, 0, 0, 255, 'ForeScape.SeaMaskPlaceholder');
        this.seaMaskValid = false;
      }
    } else {
      this.farDemTex = createPlaceholderTexture(this.device, 128, 0, 0, 255, 'ForeScape.FarDemPlaceholder');
      this.seaMaskTex = createPlaceholderTexture(this.device, 0, 0, 0, 255, 'ForeScape.SeaMaskPlaceholder');
      this.farMeta = { obsU: 0, obsV: 0, tileSpanM: 1, blockTiles: 0 };
      this.seaMaskValid = false;
    }

    this.rebuildBindGroup();

    try { prevNear.destroy(); } catch { /* ignore */ }
    try { prevFar.destroy(); } catch { /* ignore */ }
    try { prevSea.destroy(); } catch { /* ignore */ }
  }

  /** 입체 도로 시험판의 노면 줄(`solidRoads.ts`). */
  setSolidRoads(pts: Float32Array | null | undefined): void {
    if (!this.disposed) this.solidRoads.setRoads(pts);
  }

  setUrbanMask(mask: UrbanMaskResult | null): void {
    if (this.disposed) return;
    this.streetLamps.setNear(mask?.lamps, mask?.lampDirs);
    this.streetLamps.setProps(mask);
    this.bridgeDecks.setNearLamps(mask?.lamps, mask?.lampDirs);

    const prevUrban = this.urbanTex;
    const prevPave = this.paveTex;
    const prevLandcover = this.landcoverTex;
    const prevNature = this.natureTex;

    if (!mask || mask.size <= 0) {
      this.urbanTex = createPlaceholderTexture(this.device, 0, 0, 0, 255, 'ForeScape.UrbanPlaceholder');
      this.paveTex = createPlaceholderTexture(this.device, 0, 0, 0, 0, 'ForeScape.PavePlaceholder');
      this.landcoverTex = createPlaceholderTexture(this.device, 0, 0, 0, 0, 'ForeScape.LandcoverPlaceholder');
      this.natureTex = createPlaceholderTexture(this.device, 0, 0, 0, 0, 'ForeScape.NaturePlaceholder');
      this.urbanMeta = { halfM: 3200, valid: false, paveHalfM: 1600, paveValid: false };
      this.landcoverMeta = { halfM: 3200, landcoverValid: false, natureValid: false };
      this.rebuildBindGroup();
      this.rebuildTerrainBindGroup();
      try { prevUrban.destroy(); } catch { /* ignore */ }
      try { prevPave.destroy(); } catch { /* ignore */ }
      try { prevLandcover.destroy(); } catch { /* ignore */ }
      try { prevNature.destroy(); } catch { /* ignore */ }
      return;
    }

    const n = mask.size;
    const uRgba = new Uint8Array(n * n * 4);
    const wData = mask.water;
    // 건물 덮개(512²)를 urban 크기(256²)로 축소해 B 채널에 패킹
    const bldData = mask.bld?.data;
    const bldSize = mask.bld?.size ?? 0;
    const scale = bldSize > 0 ? bldSize / n : 0;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const idx = y * n + x;
        const o = idx * 4;
        uRgba[o] = mask.data[idx] ?? 0;
        uRgba[o + 1] = wData ? (wData[idx] ?? 0) : 0;
        if (bldData && bldSize > 0) {
          const bx = Math.min(bldSize - 1, Math.floor(x * scale));
          const by = Math.min(bldSize - 1, Math.floor(y * scale));
          uRgba[o + 2] = Math.max(mask.data[idx] ?? 0, bldData[by * bldSize + bx] ?? 0);
        } else {
          uRgba[o + 2] = mask.data[idx] ?? 0;
        }
        uRgba[o + 3] = 255;
      }
    }
    this.urbanTex = uploadRgba8Texture(this.device, uRgba, n, n, 'ForeScape.UrbanTex');

    let paveValid = false;
    let paveHalfM = 1600;
    if (mask.pave && mask.pave.size > 0 && mask.pave.data.length >= mask.pave.size * mask.pave.size * 2) {
      const pn = mask.pave.size;
      const pd = mask.pave.data;
      const wh = mask.waterHi && mask.waterHi.size === pn ? mask.waterHi.data : null;
      const lp = mask.pave.lamp && mask.pave.lamp.length >= pn * pn ? mask.pave.lamp : null;
      const pRgba = new Uint8Array(pn * pn * 4);
      for (let i = 0; i < pn * pn; i++) {
        const o = i * 4;
        pRgba[o] = pd[i * 2];
        pRgba[o + 1] = pd[i * 2 + 1];
        pRgba[o + 2] = wh ? wh[i] : 0;
        pRgba[o + 3] = lp ? lp[i] : 0;
      }
      this.paveTex = uploadRgba8Texture(this.device, pRgba, pn, pn, 'ForeScape.PaveTex');
      paveHalfM = mask.pave.halfM;
      paveValid = true;
    } else {
      this.paveTex = createPlaceholderTexture(this.device, 0, 0, 0, 0, 'ForeScape.PavePlaceholder');
    }

    let landcoverValid = false;
    if (mask.landcover && mask.landcover.length >= n * n * 4) {
      const lcData = mask.landcover.subarray(0, n * n * 4);
      this.landcoverTex = uploadRgba8Texture(this.device, lcData, n, n, 'ForeScape.LandcoverTex');
      landcoverValid = true;
    } else {
      this.landcoverTex = createPlaceholderTexture(this.device, 0, 0, 0, 0, 'ForeScape.LandcoverPlaceholder');
    }

    let natureValid = false;
    const natureByteLen = NATURE_SIZE * NATURE_ATLAS_HEIGHT * 4;
    if (mask.nature && mask.nature.length >= natureByteLen) {
      const natData = mask.nature.subarray(0, natureByteLen);
      this.natureTex = uploadRgba8Texture(this.device, natData, NATURE_SIZE, NATURE_ATLAS_HEIGHT, 'ForeScape.NatureAtlasTex');
      natureValid = true;
    } else {
      this.natureTex = createPlaceholderTexture(this.device, 0, 0, 0, 0, 'ForeScape.NaturePlaceholder');
    }

    this.urbanMeta = {
      halfM: mask.halfM,
      valid: true,
      paveHalfM,
      paveValid,
    };
    this.landcoverMeta = {
      halfM: mask.halfM,
      landcoverValid,
      natureValid,
    };
    this.rebuildBindGroup();
    this.rebuildTerrainBindGroup();

    try { prevUrban.destroy(); } catch { /* ignore */ }
    try { prevPave.destroy(); } catch { /* ignore */ }
    try { prevLandcover.destroy(); } catch { /* ignore */ }
    try { prevNature.destroy(); } catch { /* ignore */ }
  }

  setBuildings(mesh: BuildingMeshData | null): void {
    if (this.disposed) return;
    this.destroyBuildingBuffers();
    this.bridgeDecks.setDecks(mesh?.bridges, mesh?.tunnelPortals);
    this.streetLamps.setDecks(mesh?.bridges);

    const prevBldHeight = this.bldHeightTex;
    const prevDeckHeight = this.deckHeightTex;
    const deckRgba = mesh?.bridges && mesh.bridges.length > 0
      ? buildDeckHeightRgba(mesh.bridges, BLD_HEIGHT_HALF_M, DECK_HEIGHT_TEX_SIZE)
      : null;
    if (deckRgba) {
      this.deckHeightTex = uploadRgba8Texture(
        this.device,
        deckRgba,
        DECK_HEIGHT_TEX_SIZE,
        DECK_HEIGHT_TEX_SIZE,
        'ForeScape.DeckHeightTex',
      );
      this.deckHeightValid = true;
    } else {
      this.deckHeightTex = createPlaceholderTexture(this.device, 0, 0, 0, 0, 'ForeScape.DeckHeightPlaceholder');
      this.deckHeightValid = false;
    }

    if (!mesh || mesh.vertexCount <= 0) {
      this.bldHeightTex = createPlaceholderR16Texture(this.device, 'ForeScape.BldHeightPlaceholder');
      this.bldHeightValid = false;
      this.rebuildTerrainBindGroup();
      this.rebuildBuildingShadowBindGroup();
      try { prevBldHeight.destroy(); } catch { /* ignore */ }
      try { prevDeckHeight.destroy(); } catch { /* ignore */ }
      return;
    }

    this.bldHeightTex = rasterizeBuildingHeightTex(this.device, mesh);
    this.bldHeightValid = true;
    this.rebuildTerrainBindGroup();
    this.rebuildBuildingShadowBindGroup();
    try { prevBldHeight.destroy(); } catch { /* ignore */ }
    try { prevDeckHeight.destroy(); } catch { /* ignore */ }

    const styles = mesh.styles && mesh.styles.length === mesh.vertexCount
      ? mesh.styles
      : new Float32Array(mesh.vertexCount);

    const makeVb = (data: Float32Array, label: string): MinimalGPUBuffer => {
      const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
      const buf = this.device.createBuffer({
        label,
        size,
        usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
      });
      this.device.queue.writeBuffer(buf, 0, data);
      return buf;
    };

    this.buildingBuffers = {
      positions: makeVb(mesh.positions, 'ForeScape.BldPosVB'),
      normals: makeVb(mesh.normals, 'ForeScape.BldNormVB'),
      groundPos: makeVb(mesh.groundPos, 'ForeScape.BldGroundVB'),
      wallCoords: makeVb(mesh.wallCoords, 'ForeScape.BldWallVB'),
      styles: makeVb(styles, 'ForeScape.BldStyleVB'),
      vertexCount: mesh.vertexCount,
      buildingCount: mesh.buildingCount,
    };
  }

  setFarCity(lights: FarBuildingLightData | null, roads: FarRoadMeshData | null): void {
    if (this.disposed) return;
    this.destroyFarCityBuffers();

    const makeVb = (data: Float32Array, label: string): MinimalGPUBuffer => {
      const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
      const buf = this.device.createBuffer({
        label,
        size,
        usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
      });
      this.device.queue.writeBuffer(buf, 0, data);
      return buf;
    };

    const makeIb = (data: Uint32Array, label: string): MinimalGPUBuffer => {
      const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
      const buf = this.device.createBuffer({
        label,
        size,
        usage: GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_DST,
      });
      this.device.queue.writeBuffer(buf, 0, data);
      return buf;
    };

    if (lights && lights.silCount > 0 && lights.silIndices.length > 0) {
      this.farSilBuffers = {
        positions: makeVb(lights.silPositions, 'ForeScape.FarSilPosVB'),
        sides: makeVb(lights.silSides, 'ForeScape.FarSilSideVB'),
        indices: makeIb(lights.silIndices, 'ForeScape.FarSilIB'),
        indexCount: lights.silIndices.length,
        silCount: lights.silCount,
      };
    }

    if (roads && roads.segCount > 0 && roads.indices.length > 0) {
      this.farRoadBuffers = {
        positions: makeVb(roads.positions, 'ForeScape.FarRoadPosVB'),
        offsets: makeVb(roads.offsets, 'ForeScape.FarRoadOffVB'),
        indices: makeIb(roads.indices, 'ForeScape.FarRoadIB'),
        indexCount: roads.indices.length,
        segCount: roads.segCount,
      };
    }
  }

  setFarLamps(xz: Float32Array | null): void {
    if (this.disposed) return;
    this.streetLamps.setFar(xz);
  }

  getBuildingCount(): number {
    return this.buildingBuffers?.buildingCount ?? 0;
  }

  getFarBuildingCount(): number {
    return this.farSilBuffers?.silCount ?? 0;
  }

  hasDem(): boolean {
    return this.nearMeta.blockTiles > 0 || this.farMeta.blockTiles > 0;
  }

  updateUniforms(params: WorldFrameParams): void {
    if (this.disposed) return;
    const d = this.worldData;
    // eye
    d[0] = params.eyePosM[0];
    d[1] = params.eyePosM[1];
    d[2] = params.eyePosM[2];
    d[3] = params.eyeAltitudeKm;
    // camRight
    d[4] = params.camRight[0];
    d[5] = params.camRight[1];
    d[6] = params.camRight[2];
    d[7] = params.aspect;
    // camUp
    d[8] = params.camUp[0];
    d[9] = params.camUp[1];
    d[10] = params.camUp[2];
    d[11] = params.tanHalfFovY;
    // camFwd
    d[12] = params.camFwd[0];
    d[13] = params.camFwd[1];
    d[14] = params.camFwd[2];
    d[15] = 1.5; // nearPlaneM
    // sun
    d[16] = params.sunDir[0];
    d[17] = params.sunDir[1];
    d[18] = params.sunDir[2];
    d[19] = params.sunAltRad;
    // moon
    d[20] = params.moonDir[0];
    d[21] = params.moonDir[1];
    d[22] = params.moonDir[2];
    d[23] = params.moonFraction;
    // nearDem
    d[24] = this.nearMeta.obsU;
    d[25] = this.nearMeta.obsV;
    d[26] = this.nearMeta.tileSpanM;
    d[27] = this.nearMeta.blockTiles;
    // farDem
    d[28] = this.farMeta.obsU;
    d[29] = this.farMeta.obsV;
    d[30] = this.farMeta.tileSpanM;
    d[31] = this.farMeta.blockTiles;
    // render
    d[32] = this.seaMaskValid ? 1 : 0;
    d[33] = params.cloudSkyT;
    d[34] = params.timeSec;
    d[35] = params.highQuality ? 1 : 0;
    // building
    d[36] = params.nightWindowRate;
    d[37] = params.nightWindowGlow;
    d[38] = params.cloudSunTrans;
    d[39] = params.dpr;
    // haze
    const hz = params.haze;
    d[40] = hz.surfExtKm;
    d[41] = hz.fogExtKm;
    d[42] = hz.f[1];
    writeHaze(d, WORLD_HAZE_OFFSET, hz);
    d[43] = params.viewportHeight;
    // urbanMeta
    d[44] = this.urbanMeta.halfM;
    d[45] = this.urbanMeta.valid ? 1 : 0;
    d[46] = this.urbanMeta.paveHalfM;
    d[47] = this.urbanMeta.paveValid ? (this.solidRoads.active ? 2 : 1) : 0;   // 2 = 입체 도로가 놓임(땅에 도로를 칠하지 않음)

    writeAirRegion(d, WORLD_AIR_OFFSET, params.airRegion);

    this.lampEyeHeightM = params.eyeHeightM;
    this.lampGlow = params.nightWindowGlow;

    this.device.queue.writeBuffer(this.worldUniformBuffer, 0, this.worldData);

    const bldShadowActive = this.bldHeightValid && params.showBuildings ? 1 : 0;
    const te = this.terrainExtraData;
    te[0] = this.landcoverMeta.halfM;
    te[1] = this.landcoverMeta.landcoverValid ? 1 : 0;
    te[2] = this.landcoverMeta.natureValid ? 1 : 0;
    te[3] = NATURE_SIZE;
    te[4] = BLD_HEIGHT_HALF_M;
    te[5] = bldShadowActive;
    te[6] = BLD_HEIGHT_SIZE;
    te[7] = this.cloudHalfValid ? 1 : 0;
    te[8] = params.biomeMeta[0];
    te[9] = params.biomeMeta[1];
    te[10] = params.biomeMeta[2];
    te[11] = params.biomeMeta[3];
    this.device.queue.writeBuffer(this.terrainExtraUniformBuffer, 0, te);

    const bs = this.buildingShadowData;
    bs[0] = BLD_HEIGHT_HALF_M;
    bs[1] = bldShadowActive;
    bs[2] = BLD_HEIGHT_SIZE;
    bs[3] = this.deckHeightValid ? 1 : 0;
    bs[4] = params.roofRegion[0];
    bs[5] = params.roofRegion[1];
    bs[6] = params.roofRegion[2];
    bs[7] = params.roofRegion[3];
    this.device.queue.writeBuffer(this.buildingShadowUniformBuffer, 0, bs);
  }

  encodeIntoPass(pass: MinimalGPURenderPassEncoder, showBuildings: boolean): void {
    if (this.disposed) return;

    // 1) DEM 지형 + 해수면 + 내륙 하천 + 근거리 도로/인도
    if (this.hasDem()) {
      this.solidRoads.encode(pass, this.worldBindGroup, this.terrainBindGroup);   // 먼저 그려 밑의 땅을 깊이로 거름
      pass.setPipeline(this.terrainPipeline);
      pass.setBindGroup(0, this.worldBindGroup);
      pass.setBindGroup(1, this.terrainBindGroup);
      pass.setVertexBuffer(0, this.terrainVb);
      pass.setIndexBuffer(this.terrainIb, 'uint32');
      pass.drawIndexed(this.terrainIndexCount, 1, 0, 0, 0);

      // 비탈면 등고선 뒤틀림 제거: 수평 5겹 수관 쉘을 끄고 직립 수목(streetLamps/clumps)으로 통일합니다.
      const enableCanopyShell = false;
      if (enableCanopyShell) {
        pass.setPipeline(this.canopyShellPipeline);
        pass.setBindGroup(0, this.worldBindGroup);
        pass.setBindGroup(1, this.terrainBindGroup);
        pass.setVertexBuffer(0, this.canopyShellVb);
        pass.setIndexBuffer(this.canopyShellIb, 'uint32');
        pass.drawIndexed(this.canopyShellIndexCount, 5, 0, 0, 0);
      }
    }

    // 2) 원거리 간선도로 리본 (820m ~ 26km)
    const fr = this.farRoadBuffers;
    if (fr && fr.indexCount > 0) {
      pass.setPipeline(this.farRoadPipeline);
      pass.setBindGroup(0, this.worldBindGroup);
      pass.setVertexBuffer(0, fr.positions);
      pass.setVertexBuffer(1, fr.offsets);
      pass.setIndexBuffer(fr.indices, 'uint32');
      pass.drawIndexed(fr.indexCount, 1, 0, 0, 0);
    }

    // 2.5) 다리 · 고가도로 상판 및 교각 (지형 · 원거리 도로 위, 건물 · 가로등 아래)
    if (this.hasDem()) {
      this.bridgeDecks.encode(pass, this.worldBindGroup, this.buildingShadowBindGroup);
    }

    // 3) 근거리 3D 건물 + 3D 창문 내부 & 하늘 반사
    const b = this.buildingBuffers;
    if (showBuildings && b && b.vertexCount > 0) {
      pass.setPipeline(this.buildingPipeline);
      pass.setBindGroup(0, this.worldBindGroup);
      pass.setBindGroup(1, this.buildingShadowBindGroup);
      pass.setVertexBuffer(0, b.positions);
      pass.setVertexBuffer(1, b.normals);
      pass.setVertexBuffer(2, b.groundPos);
      pass.setVertexBuffer(3, b.wallCoords);
      pass.setVertexBuffer(4, b.styles);
      pass.draw(b.vertexCount, 1, 0, 0);
    }

    // 4) 원거리 건물 실루엣 + 야간 층별 창문 불빛 (900m ~ 30km)
    const fs = this.farSilBuffers;
    if (showBuildings && fs && fs.indexCount > 0) {
      pass.setPipeline(this.farSilPipeline);
      pass.setBindGroup(0, this.worldBindGroup);
      pass.setVertexBuffer(0, fs.positions);
      pass.setVertexBuffer(1, fs.sides);
      pass.setIndexBuffer(fs.indices, 'uint32');
      pass.drawIndexed(fs.indexCount, 1, 0, 0, 0);
    }

    // 5) 가로등: 입체 기둥 · 등, 그 위에 밤 빛점(가산)
    if (this.hasDem()) {
      this.streetLamps.encodeMesh(pass, this.worldBindGroup, this.lampEyeHeightM);
      this.streetLamps.encodeGlow(pass, this.worldBindGroup, this.lampEyeHeightM, this.lampGlow);
    }
  }

  private destroyBuildingBuffers(): void {
    const b = this.buildingBuffers;
    this.buildingBuffers = null;
    if (!b) return;
    try { b.positions.destroy(); } catch { /* ignore */ }
    try { b.normals.destroy(); } catch { /* ignore */ }
    try { b.groundPos.destroy(); } catch { /* ignore */ }
    try { b.wallCoords.destroy(); } catch { /* ignore */ }
    try { b.styles.destroy(); } catch { /* ignore */ }
  }

  private destroyFarCityBuffers(): void {
    const fs = this.farSilBuffers;
    this.farSilBuffers = null;
    if (fs) {
      try { fs.positions.destroy(); } catch { /* ignore */ }
      try { fs.sides.destroy(); } catch { /* ignore */ }
      try { fs.indices.destroy(); } catch { /* ignore */ }
    }
    const fr = this.farRoadBuffers;
    this.farRoadBuffers = null;
    if (fr) {
      try { fr.positions.destroy(); } catch { /* ignore */ }
      try { fr.offsets.destroy(); } catch { /* ignore */ }
      try { fr.indices.destroy(); } catch { /* ignore */ }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.destroyBuildingBuffers();
    this.destroyFarCityBuffers();
    this.bridgeDecks.dispose();
    this.solidRoads.dispose();
    this.streetLamps.dispose();
    try { this.terrainVb.destroy(); } catch { /* ignore */ }
    try { this.terrainIb.destroy(); } catch { /* ignore */ }
    try { this.canopyShellVb.destroy(); } catch { /* ignore */ }
    try { this.canopyShellIb.destroy(); } catch { /* ignore */ }
    try { this.nearDemTex.destroy(); } catch { /* ignore */ }
    try { this.farDemTex.destroy(); } catch { /* ignore */ }
    try { this.seaMaskTex.destroy(); } catch { /* ignore */ }
    try { this.urbanTex.destroy(); } catch { /* ignore */ }
    try { this.paveTex.destroy(); } catch { /* ignore */ }
    try { this.landcoverTex.destroy(); } catch { /* ignore */ }
    try { this.natureTex.destroy(); } catch { /* ignore */ }
    try { this.bldHeightTex.destroy(); } catch { /* ignore */ }
    try { this.deckHeightTex.destroy(); } catch { /* ignore */ }
    try { this.cloudHalfPlaceholderTex.destroy(); } catch { /* ignore */ }
    try { this.terrainExtraUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.buildingShadowUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.worldUniformBuffer.destroy(); } catch { /* ignore */ }
  }
}
