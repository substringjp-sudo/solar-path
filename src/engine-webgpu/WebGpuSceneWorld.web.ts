/**
 * WebGpuSceneWorld.web.ts — Phase 2 순수 WebGPU 지형 · 해수면 · 3D 건물 월드 리소스 및 렌더러.
 *
 * - 근거리/원거리 Terrarium DEM 텍스처(`rgba8unorm`, 256바이트 행 정렬 업로드) + 외해 바다 마스크
 * - 동심원 극좌표 지형/해수면 메쉬 정점·인덱스 버퍼
 * - `BuildingMeshData` 5개 정점 버퍼(positions, normals, groundPos, wallCoords, styles) 동적 업로드
 * - 명시적 공용 BindGroupLayout(binding 0..9) + Reverse-Z `depth32float` 깊이 테스트
 */
import type { BuildingMeshData } from '../utils/buildings/buildingTiles';
import { BUILDINGS_WGSL } from './shaders/buildings.wgsl';
import { TERRAIN_SEA_WGSL } from './shaders/terrainSea.wgsl';
import type { WebGpuAtmosphereLut } from './WebGpuAtmosphereLut.web';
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

// WorldUniforms: 10 x vec4<f32> = 40 floats = 160 bytes
const WORLD_UNIFORM_FLOATS = 40;
const WORLD_UNIFORM_BYTES = WORLD_UNIFORM_FLOATS * 4;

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

function createPlaceholderDemTexture(device: MinimalGPUDevice, r: number, g: number, b: number, a: number, label: string): MinimalGPUTexture {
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
  exposureScale: number;
  timeSec: number;
  highQuality: boolean;
  showBuildings: boolean;
  nightWindowRate: number;
  nightWindowGlow: number;
  cloudSunTrans: number;
}

export class WebGpuSceneWorld {
  private readonly device: MinimalGPUDevice;
  private readonly atmLut: WebGpuAtmosphereLut;
  private readonly worldUniformBuffer: MinimalGPUBuffer;
  private readonly worldData = new Float32Array(WORLD_UNIFORM_FLOATS);
  private readonly bindGroupLayout: unknown;
  private readonly terrainPipeline: unknown;
  private readonly buildingPipeline: unknown;

  // 지형 동심원 메쉬 버퍼
  private readonly terrainVb: MinimalGPUBuffer;
  private readonly terrainIb: MinimalGPUBuffer;
  private readonly terrainIndexCount: number;

  // DEM / 바다 마스크 텍스처 및 메타
  private nearDemTex: MinimalGPUTexture;
  private farDemTex: MinimalGPUTexture;
  private seaMaskTex: MinimalGPUTexture;
  private nearMeta = { obsU: 0, obsV: 0, tileSpanM: 1, blockTiles: 0 };
  private farMeta = { obsU: 0, obsV: 0, tileSpanM: 1, blockTiles: 0 };
  private seaMaskValid = false;
  private worldBindGroup: unknown;

  // 3D 건물 정점 버퍼
  private buildingBuffers: BuildingGpuBuffers | null = null;
  private disposed = false;

  constructor(device: MinimalGPUDevice, format: string, atmLut: WebGpuAtmosphereLut) {
    this.device = device;
    this.atmLut = atmLut;

    this.worldUniformBuffer = device.createBuffer({
      label: 'ForeScape.WorldUniforms',
      size: WORLD_UNIFORM_BYTES,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });

    // 1x1 플레이스홀더 텍스처 (Terrarium 0m = R=128, G=0, B=0, A=255)
    this.nearDemTex = createPlaceholderDemTexture(device, 128, 0, 0, 255, 'ForeScape.NearDemPlaceholder');
    this.farDemTex = createPlaceholderDemTexture(device, 128, 0, 0, 255, 'ForeScape.FarDemPlaceholder');
    this.seaMaskTex = createPlaceholderDemTexture(device, 0, 0, 0, 255, 'ForeScape.SeaMaskPlaceholder');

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

    // 명시적 공용 BindGroupLayout (지형/건물 파이프라인 공용)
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
      ],
    });
    const pipelineLayout = device.createPipelineLayout({
      label: 'ForeScape.WorldPipelineLayout',
      bindGroupLayouts: [this.bindGroupLayout],
    });

    // 지형 + 해수면 파이프라인
    const terrainModule = device.createShaderModule({
      label: 'ForeScape.TerrainSeaWGSL',
      code: TERRAIN_SEA_WGSL,
    });
    this.terrainPipeline = device.createRenderPipeline({
      label: 'ForeScape.TerrainSeaPipeline',
      layout: pipelineLayout,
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

    // 3D 건물 파이프라인 (5개 정점 속성 슬롯)
    const buildingModule = device.createShaderModule({
      label: 'ForeScape.BuildingsWGSL',
      code: BUILDINGS_WGSL,
    });
    this.buildingPipeline = device.createRenderPipeline({
      label: 'ForeScape.BuildingsPipeline',
      layout: pipelineLayout,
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

    this.rebuildBindGroup();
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
      this.nearDemTex = createPlaceholderDemTexture(this.device, 128, 0, 0, 255, 'ForeScape.NearDemPlaceholder');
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
        this.seaMaskTex = createPlaceholderDemTexture(this.device, 0, 0, 0, 255, 'ForeScape.SeaMaskPlaceholder');
        this.seaMaskValid = false;
      }
    } else {
      this.farDemTex = createPlaceholderDemTexture(this.device, 128, 0, 0, 255, 'ForeScape.FarDemPlaceholder');
      this.seaMaskTex = createPlaceholderDemTexture(this.device, 0, 0, 0, 255, 'ForeScape.SeaMaskPlaceholder');
      this.farMeta = { obsU: 0, obsV: 0, tileSpanM: 1, blockTiles: 0 };
      this.seaMaskValid = false;
    }

    this.rebuildBindGroup();

    try { prevNear.destroy(); } catch { /* ignore */ }
    try { prevFar.destroy(); } catch { /* ignore */ }
    try { prevSea.destroy(); } catch { /* ignore */ }
  }

  setBuildings(mesh: BuildingMeshData | null): void {
    if (this.disposed) return;
    this.destroyBuildingBuffers();
    if (!mesh || mesh.vertexCount <= 0) return;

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

  getBuildingCount(): number {
    return this.buildingBuffers?.buildingCount ?? 0;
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
    d[33] = params.exposureScale;
    d[34] = params.timeSec;
    d[35] = params.highQuality ? 1 : 0;
    // building
    d[36] = params.nightWindowRate;
    d[37] = params.nightWindowGlow;
    d[38] = params.cloudSunTrans;
    d[39] = 0;

    this.device.queue.writeBuffer(this.worldUniformBuffer, 0, this.worldData);
  }

  encodeIntoPass(pass: MinimalGPURenderPassEncoder, showBuildings: boolean): void {
    if (this.disposed) return;

    // 1) DEM 지형 + 해수면
    if (this.hasDem()) {
      pass.setPipeline(this.terrainPipeline);
      pass.setBindGroup(0, this.worldBindGroup);
      pass.setVertexBuffer(0, this.terrainVb);
      pass.setIndexBuffer(this.terrainIb, 'uint32');
      pass.drawIndexed(this.terrainIndexCount, 1, 0, 0, 0);
    }

    // 2) 3D 건물 + 랜덤 창문
    const b = this.buildingBuffers;
    if (showBuildings && b && b.vertexCount > 0) {
      pass.setPipeline(this.buildingPipeline);
      pass.setBindGroup(0, this.worldBindGroup);
      pass.setVertexBuffer(0, b.positions);
      pass.setVertexBuffer(1, b.normals);
      pass.setVertexBuffer(2, b.groundPos);
      pass.setVertexBuffer(3, b.wallCoords);
      pass.setVertexBuffer(4, b.styles);
      pass.draw(b.vertexCount, 1, 0, 0);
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

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.destroyBuildingBuffers();
    try { this.terrainVb.destroy(); } catch { /* ignore */ }
    try { this.terrainIb.destroy(); } catch { /* ignore */ }
    try { this.nearDemTex.destroy(); } catch { /* ignore */ }
    try { this.farDemTex.destroy(); } catch { /* ignore */ }
    try { this.seaMaskTex.destroy(); } catch { /* ignore */ }
    try { this.worldUniformBuffer.destroy(); } catch { /* ignore */ }
  }
}
