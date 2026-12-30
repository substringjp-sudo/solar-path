/** WebGpuCanopy.web.ts — 숲 덮개(`shaders/canopyShell.wgsl.ts`)의 메시 · 자료 · 그리기. WebGL 짝은 `engine/scene/terrainCanopyShell.ts`. */
import { PAVE_SDF_HALF_PX, type UrbanMaskResult } from '../utils/buildings/mvtTiles';
import { buildCanopyCover, COVER_SIZE, CROWN_TILE_SIZE, crownTile } from '../utils/terrain/canopyField';
import { NATURE_SIZE } from '../utils/terrain/landcoverTiles';
import { CANOPY_FAR_M } from '../engine/scene/terrainCanopyShellGlsl';
import type { ViewWedge } from '../utils/terrain/viewCells';
import { buildRadialTerrainMesh, drawRadialMesh } from './WebGpuTerrainMesh.web';
import { CANOPY_SHELL_WGSL } from './shaders/canopyShell.wgsl';
import { createRenderPipelineAsyncSafe } from './webgpuPipelineAsync.web';
import { GPU_BUFFER_USAGE, GPU_SHADER_STAGE, GPU_TEXTURE_USAGE, type MinimalGPUBuffer, type MinimalGPUDevice, type MinimalGPURenderPassEncoder, type MinimalGPUTexture } from './webgpuTypes';

const SPOKES = 256;

export class WebGpuCanopy {
  private readonly layout: unknown;
  private pipeline: unknown = null;
  private vb: MinimalGPUBuffer | null = null;
  private ib: MinimalGPUBuffer | null = null;
  private count = 0;
  private crown: MinimalGPUTexture | null = null;
  private cover: MinimalGPUTexture | null = null;
  private sampler: unknown = null;
  private group: unknown = null;
  private job = 0;

  constructor(private readonly device: MinimalGPUDevice, private readonly format: string, private readonly worldLayout: unknown, private readonly extra: MinimalGPUBuffer) {
    const vf = GPU_SHADER_STAGE.VERTEX | GPU_SHADER_STAGE.FRAGMENT;
    const texture = { sampleType: 'float', viewDimension: '2d' };
    this.layout = device.createBindGroupLayout({
      label: 'ForeScape.CanopyBGL',
      entries: [
        { binding: 0, visibility: vf, buffer: { type: 'uniform' } },
        { binding: 1, visibility: vf, texture },
        { binding: 2, visibility: vf, texture },
        { binding: 3, visibility: GPU_SHADER_STAGE.FRAGMENT, texture },
        { binding: 4, visibility: GPU_SHADER_STAGE.FRAGMENT, sampler: { type: 'filtering' } },
      ],
    });
  }

  /** nature = 위성 땅 종류 텍스처(±3.2 km 밖의 숲). 없으면 첫 겹 안에만 숲을 세웁니다. */
  setMask(mask: UrbanMaskResult | null, nature: MinimalGPUTexture | null): void {
    this.group = null;
    this.cover?.destroy();
    this.cover = null;
    const mine = ++this.job;   // 굽는 사이에 자리가 바뀌거나 치워지면 버림
    if (mask) void this.bake(mask, nature, mine);
  }

  private async bake(mask: UrbanMaskResult, nature: MinimalGPUTexture | null, mine: number): Promise<void> {
    const data = await buildCanopyCover(mask, NATURE_SIZE, PAVE_SDF_HALF_PX);
    if (!data || mine !== this.job) return;
    const crown = await crownTile();
    if (mine !== this.job) return;
    if (!this.crown) this.create(crown);
    this.cover = this.texture('Cover', 'r8unorm', COVER_SIZE, COVER_SIZE * 2, [data], 1);
    this.group = this.device.createBindGroup({
      label: 'ForeScape.CanopyBindGroup',
      layout: this.layout,
      entries: [
        { binding: 0, resource: { buffer: this.extra } },
        { binding: 1, resource: this.cover.createView() },
        { binding: 2, resource: (nature ?? this.cover).createView() },
        { binding: 3, resource: this.crown!.createView() },
        { binding: 4, resource: this.sampler },
      ],
    });
  }

  private texture(name: string, format: string, w: number, h: number, levels: Uint8Array[], bytes: number): MinimalGPUTexture {
    const tex = this.device.createTexture({
      label: `ForeScape.Canopy${name}`, size: [w, h, 1], format, mipLevelCount: levels.length,
      usage: GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
    });
    levels.forEach((d, mipLevel) => this.device.queue.writeTexture({ texture: tex, mipLevel }, d, { bytesPerRow: (w >> mipLevel) * bytes, rowsPerImage: h >> mipLevel }, [w >> mipLevel, h >> mipLevel, 1]));
    return tex;
  }

  private create(crown: Uint8Array): void {
    const { device } = this;
    const levels = [crown];
    for (let n = CROWN_TILE_SIZE / 2; n >= 1; n >>= 1) {
      const src = levels[levels.length - 1], out = new Uint8Array(n * n * 4), s = n * 2;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) {
        const o = (j * 2 * s + i * 2) * 4 + k;
        out[(j * n + i) * 4 + k] = (src[o] + src[o + 4] + src[o + s * 4] + src[o + s * 4 + 4] + 2) >> 2;
      }
      levels.push(out);
    }
    this.crown = this.texture('Crown', 'rgba8unorm', CROWN_TILE_SIZE, CROWN_TILE_SIZE, levels, 4);
    this.sampler = device.createSampler({ label: 'ForeScape.CanopySampler', magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat' });

    const mesh = buildRadialTerrainMesh(SPOKES, 170, CANOPY_FAR_M);
    this.vb = device.createBuffer({ label: 'ForeScape.CanopyVB', size: mesh.positionsXZ.byteLength, usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST });
    this.ib = device.createBuffer({ label: 'ForeScape.CanopyIB', size: mesh.indices.byteLength, usage: GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_DST });
    device.queue.writeBuffer(this.vb, 0, mesh.positionsXZ);
    device.queue.writeBuffer(this.ib, 0, mesh.indices);
    this.count = mesh.indexCount;

    const module = device.createShaderModule({ label: 'ForeScape.CanopyWGSL', code: CANOPY_SHELL_WGSL });
    void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.CanopyPipeline',
      layout: device.createPipelineLayout({ label: 'ForeScape.CanopyPipelineLayout', bindGroupLayouts: [this.worldLayout, this.layout] }),
      vertex: { module, entryPoint: 'vsCanopy', buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }] },
      fragment: { module, entryPoint: 'fsCanopy', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    }).then((p) => { this.pipeline = p; });
  }

  encode(pass: MinimalGPURenderPassEncoder, worldBindGroup: unknown, wedge: ViewWedge): void {
    if (!this.pipeline || !this.group || !this.vb || !this.ib) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, worldBindGroup);
    pass.setBindGroup(1, this.group);
    pass.setVertexBuffer(0, this.vb);
    pass.setIndexBuffer(this.ib, 'uint32');
    drawRadialMesh(pass, this.count, SPOKES, wedge);
  }

  dispose(): void {
    this.job++;
    for (const r of [this.vb, this.ib, this.crown, this.cover]) r?.destroy();
    this.vb = this.ib = this.crown = this.cover = null;
    this.group = null;
  }
}
