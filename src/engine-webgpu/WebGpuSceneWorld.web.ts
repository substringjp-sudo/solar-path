/**
 * WebGpuSceneWorld.web.ts — Phase 2+ 순수 WebGPU 지형 · 해수면 · 내륙 하천 · 근거리/원거리 도로 · 3D 건물 · 원거리 건물 렌더러.
 *
 * - 근거리/원거리 Terrarium DEM 텍스처(`rgba8unorm`, 256바이트 행 정렬 업로드) + 외해 바다 마스크
 * - MVT 도시·수계 텍스처(`urbanTex`: R=도시, G=강/호수, B=건물 주변) + 포장·하천·가로등 텍스처(`paveTex`: R=시멘트 SDF, G=아스팔트 SDF, B=고해상도 하천, A=가로등 빛웅덩이)
 * - 동심원 극좌표 지형/해수면 메쉬 정점·인덱스 버퍼
 * - 근거리 3D 건물(`BuildingMeshData`) + 원거리 건물 실루엣(`FarBuildingLightData`) + 도로망 메시(`WebGpuRoads`)
 * - 명시적 공용 BindGroupLayout(binding 0..11) + Reverse-Z `depth32float` 깊이 테스트
 */
import { packCityPatch } from '../utils/buildings/cityStructure';
import type { NightPatch } from '../utils/buildings/nightRadiance';
import { AIR_REGION_FLOATS, writeAirRegion } from './shaders/airRegion.wgsl';
import type { BuildingMeshData } from '../utils/buildings/buildingTiles';
import type { PackedBuildings } from '../utils/buildings/bakedBuildings';
import { farVertsOf } from '../utils/buildings/farVerts';
import { BAKED_BYTES, BAKED_INTS, BAKED_TILE_SLOTS, BAKED_XZ, BAKED_Y } from '../utils/buildings/bakedTileCodec';
import { buildDeckHeightRgba, DECK_HEIGHT_TEX_SIZE } from '../utils/buildings/bridgeDecks';
import { maskNearBuildingPaveChannel } from '../utils/buildings/buildingAprons';
import { buildWaterPontoonFloats, type PontoonFloats } from '../utils/buildings/waterPontoonsNative';
import type { FarBuildingLightData } from '../utils/buildings/farBuildingsLoad';
import type { UrbanMaskResult } from '../utils/buildings/mvtTiles';
import { NATURE_LEVELS, NATURE_SIZE } from '../utils/terrain/landcoverTiles';
import { BUILDINGS_WGSL } from './shaders/buildings.wgsl';
import { FAR_BLD_SIL_WGSL } from './shaders/farCity.wgsl';
import { TERRAIN_SEA_WGSL } from './shaders/terrainSea.wgsl';
import type { WebGpuAtmosphereLut } from './WebGpuAtmosphereLut.web';
import { WebGpuBridgeDecks } from './WebGpuBridgeDecks.web';
import { WebGpuRoads } from './WebGpuRoads.web';
import type { RoadMesh } from '../utils/buildings/roadSurfaceMesh';
import { buildingCells, chunkCells, pushVisibleCells, viewWedge, type ViewCells, type ViewWedge } from '../utils/terrain/viewCells';
import { PIT_VEC4S } from '../utils/buildings/roadPits';
import { WebGpuStreetLamps } from './WebGpuStreetLamps.web';
import { WebGpuCanopy } from './WebGpuCanopy.web';
import { buildRadialTerrainMesh, drawRadialMesh } from './WebGpuTerrainMesh.web';
import { WebGpuFarCityLights } from './WebGpuFarCityLights.web';
import { WebGpuTerrainShade } from './WebGpuTerrainShade.web';
import { createRenderPipelineAsyncSafe } from './webgpuPipelineAsync.web';
import type { CityLightPointData } from '../utils/buildings/cityLightPoints';
import {
  GPU_BUFFER_USAGE,
  GPU_SHADER_STAGE,
  GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUCommandEncoder,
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
// TerrainExtraUniforms: 5 x vec4<f32> (landcoverMeta + bldHeightMeta + biomeMeta + climateSnow + climateSeason) + pitReach + pits
const TERRAIN_EXTRA_FLOATS = 24 + PIT_VEC4S * 4;   // 뒤쪽 = 지하차도 구덩이(roadMask.ts)
const TERRAIN_EXTRA_BYTES = TERRAIN_EXTRA_FLOATS * 4;
// BuildingExtraUniforms: 4 x vec4<f32> = 16 floats = 64 bytes (bldHeightMeta + roofRegion + climateSnow + farCityMeta)
const BLD_SHADOW_UNIFORM_FLOATS = 16;
/** 매 프레임 쓰는 앞부분 뒤에 미리 만든 건물 타일의 원점들(건물을 바꿀 때만 씀) */
const BLD_TILE_OFFSET = BLD_SHADOW_UNIFORM_FLOATS * 4;
const BLD_SHADOW_UNIFORM_BYTES = BLD_TILE_OFFSET + BAKED_TILE_SLOTS * 16;
const BAKED_PLACE = { shaderLocation: 0, offset: 0, format: 'sint16x4' };
const BAKED_VERTEX_BUFFERS = [
  { arrayStride: BAKED_INTS * 2, attributes: [BAKED_PLACE, { shaderLocation: 1, offset: 8, format: 'sint16x2' }, { shaderLocation: 2, offset: 12, format: 'sint16x4' }] },
  { arrayStride: BAKED_BYTES, attributes: [{ shaderLocation: 3, offset: 0, format: 'snorm8x4' }] },
];
import { BUILDING_HEIGHT_HALF_M } from '../utils/buildings/buildingTiles';
const TERRAIN_SPOKES = 160;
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

const BLD_HEIGHT_BAKE_WGSL = /* wgsl */ `
struct BldHeightVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) localY: f32,
};

@vertex
fn vsMain(@location(0) position: vec3<f32>) -> BldHeightVsOut { return fromAbove(position); }

fn fromAbove(position: vec3<f32>) -> BldHeightVsOut {
  var out: BldHeightVsOut;
  let invHalf = ${(1 / BLD_HEIGHT_HALF_M).toFixed(8)};
  out.pos = vec4<f32>(position.x * invHalf, -position.z * invHalf, 0.0, 1.0);
  out.localY = position.y;
  return out;
}

// 미리 만든 타일(정수 정점): 먼 쪽 건물 유니폼의 bldTile 자리(앞 vec4 4개 뒤)
struct BakedTiles { skip: array<vec4<f32>, 4>, tile: array<vec4<f32>, ${BAKED_TILE_SLOTS}> };
@group(0) @binding(0) var<uniform> baked: BakedTiles;

@vertex
fn vsBaked(@location(0) place: vec4<i32>) -> BldHeightVsOut {
  let o = baked.tile[place.w - 1];
  let xz = o.xy + vec2<f32>(place.xz) * o.zw / ${BAKED_XZ}.0;
  return fromAbove(vec3<f32>(xz.x, f32(place.y) / ${BAKED_Y}.0, xz.y));
}

@fragment
fn fsMain(in: BldHeightVsOut) -> @location(0) vec4<f32> {
  if (in.localY <= 0.5) {
    discard;
  }
  return vec4<f32>(in.localY, 0.0, 0.0, 1.0);
}
`;

function createBuildingHeightTexture(device: MinimalGPUDevice): MinimalGPUTexture {
  return device.createTexture({
    label: 'ForeScape.BldHeightTex',
    size: [BLD_HEIGHT_SIZE, BLD_HEIGHT_SIZE, 1],
    format: 'r16float',
    usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.RENDER_ATTACHMENT,
  });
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

// (건물 높이맵은 GPU 직교 투영 max-블렌드 렌더패스로 래스터화)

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
  cells: ViewCells[];
  vertexCount: number;
  /** 높이맵에 넣을 정점 수(떠 있는 폰툰 제외) */
  heightVerts: number;
  buildingCount: number;
}

interface FarSilGpuBuffers {
  positions: MinimalGPUBuffer;
  sides: MinimalGPUBuffer;
  indices: MinimalGPUBuffer;
  indexCount: number;
  silCount: number;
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
  /** [aridity, volcanic, tropical, boreal] */
  biomeMeta: readonly [number, number, number, number];
  /** [korea, japan, europe, naGlobal] 권역별 지붕 가중치 (합=1) */
  roofRegion: readonly [number, number, number, number];
  /** [snowCover, snowLineM, snowBeltM, snowLatSign] */
  climateSnow: readonly [number, number, number, number];
  /** [rainWetness, seasonPhase, temperateFactor, stylized] */
  climateSeason: readonly [number, number, number, number];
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
  private terrainPipeline: unknown = null;
  private buildingPipeline: unknown = null;
  /** 미리 만든 먼 쪽 건물(정수 정점) */
  private bakedPipeline: unknown = null;
  private baked: { of: PackedBuildings; ints: MinimalGPUBuffer; bytes: MinimalGPUBuffer }[] = [];
  private bakedHeightPipeline: unknown = null;
  private bakedHeightBindGroup: unknown = null;
  private farSilPipeline: unknown = null;
  private bldHeightBakePipeline: unknown = null;
  private readonly terrainShade: WebGpuTerrainShade;

  // 지형 동심원 메쉬 버퍼
  private readonly terrainVb: MinimalGPUBuffer;
  private readonly terrainIb: MinimalGPUBuffer;
  private readonly terrainIndexCount: number;
  private wedge: ViewWedge = null;
  private eyeX = 0;
  private eyeZ = 0;

  // DEM / 바다 / 도시 / 포장·하천 / 토지피복·자연아틀라스 텍스처 및 메타
  private nearDemTex: MinimalGPUTexture;
  private farDemTex: MinimalGPUTexture;
  private seaMaskTex: MinimalGPUTexture;
  private urbanTex: MinimalGPUTexture;
  private paveTex: MinimalGPUTexture;
  private landcoverTex: MinimalGPUTexture;
  private natureTex: MinimalGPUTexture;
  private bldHeightTex: MinimalGPUTexture;
  private bldHeightView: unknown;
  private bldHeightValid = false;
  private deckHeightTex: MinimalGPUTexture;
  /** 둘레 ±60 km 밤 불빛 지도 — 먼 땅의 도시 색 */
  private cityPatchTex: MinimalGPUTexture;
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
  private rawBuildingMesh: BuildingMeshData | null = null;
  private rawUrbanMask: UrbanMaskResult | null = null;
  /** 물 위 건물의 받침. 건물과 물 지도가 그대로면 다시 만들지 않음 */
  private pontoon: { pick: unknown; mask: unknown; mesh: PontoonFloats | null } | null = null;
  private buildingBuffers: BuildingGpuBuffers | null = null;
  private teleBuffers: BuildingGpuBuffers | null = null;
  private teleSector: { azRad: number; cosHalf: number; outerM: number } | null = null;
  private farSilBuffers: FarSilGpuBuffers | null = null;
  private readonly bridgeDecks: WebGpuBridgeDecks;
  private readonly roads: WebGpuRoads;
  private readonly canopy: WebGpuCanopy;
  private readonly streetLamps: WebGpuStreetLamps;
  private readonly farCityLights: WebGpuFarCityLights;
  private lampEyeHeightM = 0;
  private lampGlow = 0;
  private farCityInnerM = 900;
  private farCityFadeIn1M = 1050;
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
    this.bldHeightTex = createBuildingHeightTexture(device);
    this.bldHeightView = this.bldHeightTex.createView();
    this.deckHeightTex = createPlaceholderTexture(device, 0, 0, 0, 0, 'ForeScape.DeckHeightPlaceholder');
    this.cityPatchTex = createPlaceholderTexture(device, 0, 0, 0, 0, 'ForeScape.CityPatchPlaceholder');
    this.cloudHalfPlaceholderTex = createPlaceholderRgba16FTexture(device, 'ForeScape.CloudHalfPlaceholder');
    this.cloudHalfPlaceholderView = this.cloudHalfPlaceholderTex.createView();

    // 동심원 지형 메쉬 업로드
    const mesh = buildRadialTerrainMesh(TERRAIN_SPOKES, 110, 65000);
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

    // 지형 전용 @group(1): MVT 4채널 토지피복 + 위성 ESA WorldCover 3겹 아틀라스 + 건물 높이맵 + 반해상도 구름 반사 + 교량 높이맵 + 사전 베이크 지형 그림자/차폐 (공용 @group(0) 미변경, 총 16/16 텍스처)
    this.terrainBindGroupLayout = device.createBindGroupLayout({
      label: 'ForeScape.TerrainSurfaceBGL',
      entries: [
        { binding: 0, visibility: vf, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 2, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 3, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 4, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 5, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 6, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 7, visibility: GPU_SHADER_STAGE.VERTEX, texture: { sampleType: 'float', viewDimension: '2d' } },   // 픽셀 단계는 16장이 다 참
      ],
    });
    const terrainPipelineLayout = device.createPipelineLayout({
      label: 'ForeScape.TerrainPipelineLayout',
      bindGroupLayouts: [this.bindGroupLayout, this.terrainBindGroupLayout],
    });

    // 건물·고가도로·교각·원거리 실루엣 공용 @group(1)/@group(2): 메타 유니폼 + 건물 높이맵 + 교량/교각 높이맵
    this.buildingShadowBindGroupLayout = device.createBindGroupLayout({
      label: 'ForeScape.BuildingShadowBGL',
      entries: [
        { binding: 0, visibility: vf, buffer: { type: 'uniform' } },
        { binding: 1, visibility: vf, texture: { sampleType: 'float', viewDimension: '2d' } },
        { binding: 2, visibility: GPU_SHADER_STAGE.FRAGMENT, texture: { sampleType: 'float', viewDimension: '2d' } },
      ],
    });
    const buildingPipelineLayout = device.createPipelineLayout({
      label: 'ForeScape.BuildingPipelineLayout',
      bindGroupLayouts: [this.bindGroupLayout, this.buildingShadowBindGroupLayout],
    });

    this.roads = new WebGpuRoads(device, format, terrainPipelineLayout);
    this.canopy = new WebGpuCanopy(device, format, this.bindGroupLayout, this.terrainExtraUniformBuffer);

    // 1) 지형 + 해수면 + 하천 + 근거리 도로 파이프라인 (백그라운드 비동기 병렬 컴파일)
    const terrainModule = device.createShaderModule({
      label: 'ForeScape.TerrainSeaWGSL',
      code: TERRAIN_SEA_WGSL,
    });
    void createRenderPipelineAsyncSafe(device, {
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
    }).then((p) => {
      if (!this.disposed) this.terrainPipeline = p;
    });

    // 2) 근거리 3D 건물 + 창문 내부/반사 파이프라인 (5개 정점 속성 슬롯)
    const buildingModule = device.createShaderModule({
      label: 'ForeScape.BuildingsWGSL',
      code: BUILDINGS_WGSL,
    });
    const floatBuffers = [
      { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
      { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
      { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: 'float32x2' }] },
      { arrayStride: 16, attributes: [{ shaderLocation: 3, offset: 0, format: 'float32x4' }] },
      { arrayStride: 4, attributes: [{ shaderLocation: 4, offset: 0, format: 'float32' }] },
    ];
    for (const [entryPoint, buffers] of [['vsMain', floatBuffers], ['vsBaked', BAKED_VERTEX_BUFFERS]] as const) void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.BuildingsPipeline',
      layout: buildingPipelineLayout,
      vertex: {
        module: buildingModule,
        entryPoint,
        buffers,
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
    }).then((p) => {
      if (this.disposed) return;
      if (entryPoint === 'vsMain') this.buildingPipeline = p; else this.bakedPipeline = p;
    });

    // 3) 원거리 건물 실루엣 + 야간 창문 파이프라인 (900m ~ 30km, buildingPipelineLayout 으로 bldHeightTex·farCityMeta 공유)
    const farSilModule = device.createShaderModule({
      label: 'ForeScape.FarBldSilWGSL',
      code: FAR_BLD_SIL_WGSL,
    });
    void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.FarBldSilPipeline',
      layout: buildingPipelineLayout,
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
    }).then((p) => {
      if (!this.disposed) this.farSilPipeline = p;
    });

    // 5) 다리 상판 · 가로등 · 30km+ 먼 도시 불빛 · 지형 그림자 베이크 · 건물 높이맵 GPU 래스터라이저
    this.bridgeDecks = new WebGpuBridgeDecks(device, format, this.bindGroupLayout, this.buildingShadowBindGroupLayout);
    this.streetLamps = new WebGpuStreetLamps(device, format, pipelineLayout);
    this.farCityLights = new WebGpuFarCityLights(device, format, pipelineLayout);
    this.terrainShade = new WebGpuTerrainShade(device, buildingPipelineLayout);
    const bldHeightBakeModule = device.createShaderModule({
      label: 'ForeScape.BldHeightBakeWGSL',
      code: BLD_HEIGHT_BAKE_WGSL,
    });
    const heightBuffers = [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }];
    const bakedHeightBuffers = [{ arrayStride: BAKED_INTS * 2, attributes: [BAKED_PLACE] }];
    for (const [entryPoint, buffers] of [['vsMain', heightBuffers], ['vsBaked', bakedHeightBuffers]] as const) void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.BldHeightBakePipeline',
      layout: 'auto',
      vertex: {
        module: bldHeightBakeModule,
        entryPoint,
        buffers,
      },
      fragment: {
        module: bldHeightBakeModule,
        entryPoint: 'fsMain',
        targets: [
          {
            format: 'r16float',
            blend: {
              color: { operation: 'max', srcFactor: 'one', dstFactor: 'one' },
              alpha: { operation: 'max', srcFactor: 'one', dstFactor: 'one' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    }).then((p) => {
      if (this.disposed) return;
      if (entryPoint === 'vsMain') this.bldHeightBakePipeline = p;
      else {
        this.bakedHeightPipeline = p;
        this.bakedHeightBindGroup = device.createBindGroup({
          label: 'ForeScape.BakedHeightBindGroup',
          layout: (p as { getBindGroupLayout: (i: number) => unknown }).getBindGroupLayout(0),
          entries: [{ binding: 0, resource: { buffer: this.buildingShadowUniformBuffer } }],
        });
      }
      if (this.buildingBuffers) {
        this.bakeBuildingHeightMapOnGpu();
        this.bldHeightValid = true;
        this.terrainShade.invalidate();
      }
    });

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
        { binding: 3, resource: this.bldHeightView },
        { binding: 4, resource: this.cloudHalfView ?? this.cloudHalfPlaceholderView },
        { binding: 5, resource: this.deckHeightTex.createView() },
        { binding: 6, resource: this.terrainShade.view },
        { binding: 7, resource: this.cityPatchTex.createView() },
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
        { binding: 1, resource: this.bldHeightView },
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
    this.terrainShade.invalidate();

    try { prevNear.destroy(); } catch { /* ignore */ }
    try { prevFar.destroy(); } catch { /* ignore */ }
    try { prevSea.destroy(); } catch { /* ignore */ }
  }

  setRoads(mesh: RoadMesh | null): void {
    if (!this.disposed) this.roads.setRoads(mesh);
  }

  setUrbanMask(mask: UrbanMaskResult | null): void {
    if (this.disposed) return;
    this.rawUrbanMask = mask;
    this.streetLamps.setNear(mask?.lamps, mask?.lampDirs);
    this.streetLamps.setProps(mask);
    this.bridgeDecks.setNearLamps(mask?.lamps, mask?.lampDirs);
    if (this.rawBuildingMesh) {
      this.rebuildBuildingVertexBuffers(this.rawBuildingMesh);
    }

    const prevUrban = this.urbanTex;
    const prevPave = this.paveTex;
    const prevLandcover = this.landcoverTex;
    const prevNature = this.natureTex;

    if (!mask || mask.size <= 0) {
      this.canopy.setMask(null, null);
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
    const zData = mask.zone;
    // 건물 덮개(512²)를 urban 크기(256²)로 축소해 B 채널에 패킹, A 채널 = OSM 세분 구역 코드(×20, 1..12)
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
        uRgba[o + 3] = zData ? (zData[idx] ?? 0) : 0;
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
      maskNearBuildingPaveChannel(mask, pRgba, pn, mask.pave.halfM);
      this.paveTex = uploadRgba8Texture(this.device, pRgba, pn, pn, 'ForeScape.PaveTex');
      paveHalfM = mask.pave.halfM;
      this.terrainExtraData[20] = mask.pave.pits?.reachM ?? 1e6;
      this.terrainExtraData.fill(0, 24);
      if (mask.pave.pits) this.terrainExtraData.set(mask.pave.pits.vec4s, 24);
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
    this.canopy.setMask(mask, natureValid ? this.natureTex : null);

    try { prevUrban.destroy(); } catch { /* ignore */ }
    try { prevPave.destroy(); } catch { /* ignore */ }
    try { prevLandcover.destroy(); } catch { /* ignore */ }
    try { prevNature.destroy(); } catch { /* ignore */ }
  }

  /** 정수 정점을 그대로 올립니다: 미리 만든 타일과, 그 자리에서 만들어 바꿔 둔 것(`farVerts.ts`). 다리만 바뀌었으면 다시 올리지 않습니다. */
  private syncBaked(want: PackedBuildings[]): void {
    const old = this.baked;
    if (old.length === want.length && old.every((b, i) => b.of === want[i])) return;
    for (const b of old) if (!want.includes(b.of)) { try { b.ints.destroy(); b.bytes.destroy(); } catch { /* ignore */ } }
    const upload = (data: Int16Array | Int8Array, label: string) => {
      const buf = this.device.createBuffer({ label, size: data.byteLength, usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST });
      this.device.queue.writeBuffer(buf, 0, data);
      return buf;
    };
    // 뒤의 것의 자리 표가 앞의 것을 포함함
    if (want.length) this.device.queue.writeBuffer(this.buildingShadowUniformBuffer, BLD_TILE_OFFSET, want[want.length - 1].tiles);
    this.baked = want.map((p) => old.find((b) => b.of === p) ?? { of: p, ints: upload(p.ints, 'ForeScape.BakedBldVB'), bytes: upload(p.bytes, 'ForeScape.BakedBldNormVB') });
  }

  /** 다 만든 받침. 아직이면 별도 스레드에 맡기고, 생기면 버퍼를 다시 만듦 */
  private pontoonFor(all: BuildingMeshData): PontoonFloats | null {
    const pick = all.pick, mask = this.rawUrbanMask;
    if (!pick || !mask) return null;
    if (this.pontoon?.pick === pick && this.pontoon.mask === mask) return this.pontoon.mesh;
    const job = this.pontoon = { pick, mask, mesh: null as PontoonFloats | null };
    void buildWaterPontoonFloats(pick, mask).then((m) => {
      if (this.disposed || this.pontoon !== job || !m) return;
      job.mesh = m;
      if (this.rawBuildingMesh?.pick === pick) this.rebuildBuildingVertexBuffers(this.rawBuildingMesh);
    });
    return null;
  }

  private rebuildBuildingVertexBuffers(all: BuildingMeshData): void {
    this.destroyBuildingBuffers();
    // 정수 정점으로 올렸으면 여기서는 폰툰만
    const none = new Float32Array(0), verts = farVertsOf(all), mesh = this.baked.some((b) => b.of === verts) ? { ...all, positions: none, normals: none, groundPos: none, wallCoords: none, styles: none, vertexCount: 0 } : all;
    const baseStyles = mesh.styles && mesh.styles.length === mesh.vertexCount
      ? mesh.styles
      : new Float32Array(mesh.vertexCount);
    const pontoon = this.pontoonFor(all);
    const joinF32 = (a: Float32Array, b: Float32Array | undefined): Float32Array => {
      if (!b || b.length === 0) return a;
      const out = new Float32Array(a.length + b.length);
      out.set(a, 0);
      out.set(b, a.length);
      return out;
    };
    const positions = pontoon ? joinF32(mesh.positions, pontoon.positions) : mesh.positions;
    const normals = pontoon ? joinF32(mesh.normals, pontoon.normals) : mesh.normals;
    const groundPos = pontoon ? joinF32(mesh.groundPos, pontoon.groundPos) : mesh.groundPos;
    const wallCoords = pontoon ? joinF32(mesh.wallCoords, pontoon.wallCoords) : mesh.wallCoords;
    const styles = pontoon ? joinF32(baseStyles, pontoon.styles) : baseStyles;
    const totalVerts = mesh.vertexCount + (pontoon?.vertexCount ?? 0);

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
      heightVerts: mesh.vertexCount,
      positions: makeVb(positions, 'ForeScape.BldPosVB'),
      normals: makeVb(normals, 'ForeScape.BldNormVB'),
      groundPos: makeVb(groundPos, 'ForeScape.BldGroundVB'),
      wallCoords: makeVb(wallCoords, 'ForeScape.BldWallVB'),
      styles: makeVb(styles, 'ForeScape.BldStyleVB'),
      vertexCount: totalVerts,
      cells: [...(mesh.vertexCount ? [buildingCells(mesh)] : []), ...(pontoon ? [chunkCells((k, axis) => pontoon.positions[k * 3 + axis], mesh.vertexCount, pontoon.vertexCount)] : [])],
      buildingCount: mesh.buildingCount,
    };
  }

  private bakeBuildingHeightMapOnGpu(): void {
    if (!this.bldHeightBakePipeline) return;
    const b = this.buildingBuffers;
    const enc = this.device.createCommandEncoder({ label: 'ForeScape.BldHeightBakeEncoder' });
    const pass = enc.beginRenderPass({
      label: 'ForeScape.BldHeightBakePass',
      colorAttachments: [
        {
          view: this.bldHeightView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
        },
      ],
    });
    if (b && b.heightVerts > 0) {
      pass.setPipeline(this.bldHeightBakePipeline);
      pass.setVertexBuffer(0, b.positions);
      pass.draw(b.heightVerts, 1, 0, 0);
    }
    if (this.baked.length && this.bakedHeightPipeline) {
      pass.setPipeline(this.bakedHeightPipeline);
      pass.setBindGroup(0, this.bakedHeightBindGroup);
      for (const b of this.baked) {
        pass.setVertexBuffer(0, b.ints);
        pass.draw(b.of.vertexCount, 1, 0, 0);
      }
    }
    pass.end();
    this.device.queue.submit([enc.finish()]);
  }

  setBuildings(mesh: BuildingMeshData | null): void {
    if (this.disposed) return;
    this.rawBuildingMesh = mesh;
    const verts = mesh && farVertsOf(mesh);
    this.syncBaked([...(mesh?.packed ? [mesh.packed] : []), ...(verts ? [verts] : [])]);
    this.destroyBuildingBuffers();
    this.bridgeDecks.setDecks(mesh?.bridges, mesh?.tunnelPortals);
    this.streetLamps.setDecks(mesh?.bridges);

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

    if (!mesh || (mesh.vertexCount <= 0 && !mesh.packed)) {
      this.farCityInnerM = 900;
      this.farCityFadeIn1M = 1050;
      this.bakeBuildingHeightMapOnGpu();
      this.bldHeightValid = false;
      this.rebuildTerrainBindGroup();
      this.rebuildBuildingShadowBindGroup();
      this.terrainShade.invalidate();
      try { prevDeckHeight.destroy(); } catch { /* ignore */ }
      return;
    }

    // WebGL2 BuildingField.ts 와 동일한 동적 원거리 실루엣 시작 거리 계산 (1.2~3.8 km 공백 방지)
    let endM = (mesh.detailEndM != null && Number.isFinite(mesh.detailEndM))
      ? Math.max(1000, Math.min(BLD_HEIGHT_HALF_M, mesh.detailEndM))
      : 1200;
    if (mesh.partial) endM = Math.min(endM, 1100);
    this.farCityInnerM = Math.max(900, endM - 250);
    this.farCityFadeIn1M = Math.max(1050, endM + 50);

    this.rebuildBuildingVertexBuffers(mesh);
    this.bakeBuildingHeightMapOnGpu();
    this.bldHeightValid = true;
    this.rebuildTerrainBindGroup();
    this.rebuildBuildingShadowBindGroup();
    this.terrainShade.invalidate();
    try { prevDeckHeight.destroy(); } catch { /* ignore */ }
  }

  /** 망원 줌 시 시야 부채꼴(3.75~10.5 km) 정밀 3D 건물 전용 슬롯 업로드 (근거리 360° 버퍼와 완전 분리) */
  setTeleSectorBuildings(
    mesh: BuildingMeshData | null,
    sector: { azDeg: number; halfWidthDeg: number; outerM: number } | null,
  ): void {
    if (this.disposed) return;
    this.destroyTeleBuffers();
    if (!mesh || mesh.vertexCount <= 0 || !sector) {
      this.teleSector = null;
      return;
    }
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
    this.teleBuffers = {
      heightVerts: 0,
      positions: makeVb(mesh.positions, 'ForeScape.TeleBldPosVB'),
      normals: makeVb(mesh.normals, 'ForeScape.TeleBldNormVB'),
      groundPos: makeVb(mesh.groundPos, 'ForeScape.TeleBldGroundVB'),
      wallCoords: makeVb(mesh.wallCoords, 'ForeScape.TeleBldWallVB'),
      styles: makeVb(styles, 'ForeScape.TeleBldStyleVB'),
      vertexCount: mesh.vertexCount,
      cells: [buildingCells(mesh)],
      buildingCount: mesh.buildingCount,
    };
    const azRad = (((sector.azDeg % 360) + 360) % 360) * (Math.PI / 180);
    const cosHalf = Math.max(0.05, Math.min(0.999, Math.cos(Math.max(1, Math.min(85, sector.halfWidthDeg)) * (Math.PI / 180))));
    const outerM = Math.max(0, Math.min(30_000, sector.outerM));
    this.teleSector = { azRad, cosHalf, outerM };
  }

  /** 밤 불빛 지도(nightRadiance.ts). 없으면 먼 땅은 맨땅 색 그대로 */
  setCityPatch(patch: NightPatch | null): void {
    if (this.disposed) return;
    const prev = this.cityPatchTex;
    if (patch && patch.n > 0 && patch.patch.length >= patch.n * patch.n) {
      const t = packCityPatch(patch.patch, patch.n);
      this.cityPatchTex = uploadRgba8Texture(this.device, t.rgba, t.n, t.n, 'ForeScape.CityPatchTex');
      this.terrainExtraData[21] = patch.halfKm * 1000;
    } else {
      this.cityPatchTex = createPlaceholderTexture(this.device, 0, 0, 0, 0, 'ForeScape.CityPatchPlaceholder');
      this.terrainExtraData[21] = 0;
    }
    this.rebuildTerrainBindGroup();
    try { prev.destroy(); } catch { /* ignore */ }
  }

  setFarCity(lights: FarBuildingLightData | null): void {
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
  }

  setFarLamps(xz: Float32Array | null): void {
    if (this.disposed) return;
    this.streetLamps.setFar(xz);
  }

  setFarCityLightPoints(data: CityLightPointData | null): void {
    if (this.disposed) return;
    this.farCityLights.setPoints(data);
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
    const ty = params.tanHalfFovY, tx = ty * params.aspect;
    this.eyeX = params.eyePosM[0];
    this.eyeZ = params.eyePosM[2];
    this.wedge = viewWedge(params.camRight, params.camUp, params.camFwd, -tx, tx, -ty, ty);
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
    d[47] = this.urbanMeta.paveValid ? 1 : 0;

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
    te[12] = params.climateSnow[0];
    te[13] = params.climateSnow[1];
    te[14] = params.climateSnow[2];
    te[15] = params.climateSnow[3];
    te[16] = params.climateSeason[0];
    te[17] = params.climateSeason[1];
    te[18] = params.climateSeason[2];
    te[19] = params.climateSeason[3];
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
    bs[8] = params.climateSnow[0];
    bs[9] = params.climateSnow[1];
    bs[10] = params.climateSnow[2];
    bs[11] = params.climateSeason[0];
    bs[12] = this.farCityInnerM;
    bs[13] = this.farCityFadeIn1M;
    bs[14] = this.teleSector ? this.teleSector.azRad : -1;
    bs[15] = this.teleSector ? Math.floor(this.teleSector.outerM / 10) + this.teleSector.cosHalf : 0;
    this.device.queue.writeBuffer(this.buildingShadowUniformBuffer, 0, bs);
  }

  encodeShadeBake(
    encoder: MinimalGPUCommandEncoder,
    sunDir: readonly [number, number, number],
    showBuildings: boolean,
    interacting: boolean,
  ): void {
    if (this.disposed || !this.hasDem()) return;
    this.terrainShade.encodeIfNeeded(
      encoder,
      this.worldBindGroup,
      this.buildingShadowBindGroup,
      sunDir,
      showBuildings,
      interacting,
    );
  }

  encodeIntoPass(pass: MinimalGPURenderPassEncoder, showBuildings: boolean): void {
    if (this.disposed) return;

    // 1) DEM 지형 + 해수면 + 내륙 하천 + 근거리 도로/인도
    if (this.hasDem()) {
      this.canopy.encode(pass, this.worldBindGroup, this.wedge);   // 숲 덮개를 먼저 — 가려진 땅의 칠을 아낌
      if (this.terrainPipeline) {
        pass.setPipeline(this.terrainPipeline);
        pass.setBindGroup(0, this.worldBindGroup);
        pass.setBindGroup(1, this.terrainBindGroup);
        pass.setVertexBuffer(0, this.terrainVb);
        pass.setIndexBuffer(this.terrainIb, 'uint32');
        drawRadialMesh(pass, this.terrainIndexCount, TERRAIN_SPOKES, this.wedge);
      }
      this.roads.encode(pass, this.worldBindGroup, this.terrainBindGroup, this.wedge, this.eyeX, this.eyeZ);
    }

    // 2.5) 다리 · 고가도로 상판 및 교각 (지형 · 원거리 도로 위, 건물 · 가로등 아래)
    if (this.hasDem()) {
      this.bridgeDecks.encode(pass, this.worldBindGroup, this.buildingShadowBindGroup);
    }

    // 3) 근거리 3D 건물 + 3D 창문 내부 & 하늘 반사
    const b = this.buildingBuffers;
    if (showBuildings && this.buildingPipeline && b && b.vertexCount > 0) {
      pass.setPipeline(this.buildingPipeline);
      pass.setBindGroup(0, this.worldBindGroup);
      pass.setBindGroup(1, this.buildingShadowBindGroup);
      pass.setVertexBuffer(0, b.positions);
      pass.setVertexBuffer(1, b.normals);
      pass.setVertexBuffer(2, b.groundPos);
      pass.setVertexBuffer(3, b.wallCoords);
      pass.setVertexBuffer(4, b.styles);
      const ranges: number[] = [];
      for (const c of b.cells) pushVisibleCells(c, this.wedge, this.eyeX, this.eyeZ, 0, ranges);
      for (let i = 0; i < ranges.length; i += 2) pass.draw(ranges[i + 1], 1, ranges[i], 0);
    }
    if (showBuildings && this.bakedPipeline && this.baked.length) {
      pass.setPipeline(this.bakedPipeline);
      pass.setBindGroup(0, this.worldBindGroup);
      pass.setBindGroup(1, this.buildingShadowBindGroup);
      for (const b of this.baked) {
        pass.setVertexBuffer(0, b.ints);
        pass.setVertexBuffer(1, b.bytes);
        const ranges: number[] = [];
        pushVisibleCells(b.of.cells, this.wedge, this.eyeX, this.eyeZ, 0, ranges);
        for (let i = 0; i < ranges.length; i += 2) pass.draw(ranges[i + 1], 1, ranges[i], 0);
      }
    }
    const tb = this.teleBuffers;
    if (showBuildings && this.buildingPipeline && tb && tb.vertexCount > 0) {
      pass.setPipeline(this.buildingPipeline);
      pass.setBindGroup(0, this.worldBindGroup);
      pass.setBindGroup(1, this.buildingShadowBindGroup);
      pass.setVertexBuffer(0, tb.positions);
      pass.setVertexBuffer(1, tb.normals);
      pass.setVertexBuffer(2, tb.groundPos);
      pass.setVertexBuffer(3, tb.wallCoords);
      pass.setVertexBuffer(4, tb.styles);
      const ranges: number[] = [];
      for (const c of tb.cells) pushVisibleCells(c, this.wedge, this.eyeX, this.eyeZ, 0, ranges);
      for (let i = 0; i < ranges.length; i += 2) pass.draw(ranges[i + 1], 1, ranges[i], 0);
    }

    // 4) 원거리 건물 실루엣 + 야간 층별 창문 불빛 (900m ~ 30km)
    const fs = this.farSilBuffers;
    if (showBuildings && this.farSilPipeline && fs && fs.indexCount > 0) {
      pass.setPipeline(this.farSilPipeline);
      pass.setBindGroup(0, this.worldBindGroup);
      pass.setBindGroup(1, this.buildingShadowBindGroup);
      pass.setVertexBuffer(0, fs.positions);
      pass.setVertexBuffer(1, fs.sides);
      pass.setIndexBuffer(fs.indices, 'uint32');
      pass.drawIndexed(fs.indexCount, 1, 0, 0, 0);
    }

    // 5) 가로등(입체 기둥·등 + 밤 빛점) 및 30~330 km 먼 도시 밤 불빛 점
    if (this.hasDem()) {
      this.streetLamps.encodeMesh(pass, this.worldBindGroup, this.lampEyeHeightM);
      this.streetLamps.encodeGlow(pass, this.worldBindGroup, this.lampEyeHeightM, this.lampGlow);
      this.farCityLights.encode(pass, this.worldBindGroup, this.lampEyeHeightM, this.lampGlow);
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

  private destroyTeleBuffers(): void {
    const b = this.teleBuffers;
    this.teleBuffers = null;
    this.teleSector = null;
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
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.syncBaked([]);
    this.destroyBuildingBuffers();
    this.destroyTeleBuffers();
    this.destroyFarCityBuffers();
    this.bridgeDecks.dispose();
    this.roads.dispose();
    this.canopy.dispose();
    this.streetLamps.dispose();
    this.farCityLights.dispose();
    this.terrainShade.dispose();
    try { this.terrainVb.destroy(); } catch { /* ignore */ }
    try { this.terrainIb.destroy(); } catch { /* ignore */ }
    try { this.nearDemTex.destroy(); } catch { /* ignore */ }
    try { this.farDemTex.destroy(); } catch { /* ignore */ }
    try { this.seaMaskTex.destroy(); } catch { /* ignore */ }
    try { this.urbanTex.destroy(); } catch { /* ignore */ }
    try { this.paveTex.destroy(); } catch { /* ignore */ }
    try { this.landcoverTex.destroy(); } catch { /* ignore */ }
    try { this.natureTex.destroy(); } catch { /* ignore */ }
    try { this.bldHeightTex.destroy(); } catch { /* ignore */ }
    try { this.deckHeightTex.destroy(); } catch { /* ignore */ }
    try { this.cityPatchTex.destroy(); } catch { /* ignore */ }
    try { this.cloudHalfPlaceholderTex.destroy(); } catch { /* ignore */ }
    try { this.terrainExtraUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.buildingShadowUniformBuffer.destroy(); } catch { /* ignore */ }
    try { this.worldUniformBuffer.destroy(); } catch { /* ignore */ }
  }
}
