/**
 * WebGpuSolidRoads.web.ts — 입체 도로 시험판(`roadTrial.ts`). 메시는 앱과 같은 `solidRoads.ts`, 겉칠은 땅 프래그먼트 그대로.
 *
 * 시험판이 꺼져 있거나 도로가 없으면 버퍼도 파이프라인도 만들지 않습니다.
 */
import { roads3dOn } from '../utils/terrain/roadTrial';
import { buildSolidRoadMesh, SOLID_ROAD_FLOATS } from '../utils/terrain/solidRoads';
import { SOLID_ROADS_WGSL } from './shaders/solidRoads.wgsl';
import { GPU_BUFFER_USAGE, type MinimalGPUBuffer, type MinimalGPUDevice, type MinimalGPURenderPassEncoder } from './webgpuTypes';

export class WebGpuSolidRoads {
  private pipeline: unknown = null;
  private vb: MinimalGPUBuffer | null = null;
  private ib: MinimalGPUBuffer | null = null;
  /** 그릴 노면이 있음 — 땅의 도로 칠을 끄는 데 씀 */
  get active(): boolean { return this.count > 0; }
  private count = 0;

  constructor(private readonly device: MinimalGPUDevice, private readonly format: string, private readonly layout: unknown) {}

  setRoads(pts: Float32Array | null | undefined): void {
    this.dispose();
    const mesh = roads3dOn() ? buildSolidRoadMesh(pts) : null;
    if (!mesh || mesh.indices.length === 0) return;
    this.pipeline ??= this.createPipeline();
    this.vb = this.device.createBuffer({ label: 'ForeScape.SolidRoadsVB', size: mesh.vertices.byteLength, usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST });
    this.ib = this.device.createBuffer({ label: 'ForeScape.SolidRoadsIB', size: mesh.indices.byteLength, usage: GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_DST });
    this.device.queue.writeBuffer(this.vb, 0, mesh.vertices);
    this.device.queue.writeBuffer(this.ib, 0, mesh.indices);
    this.count = mesh.indices.length;
  }

  private createPipeline(): unknown {
    const module = this.device.createShaderModule({ label: 'ForeScape.SolidRoadsWGSL', code: SOLID_ROADS_WGSL });
    return this.device.createRenderPipeline({
      label: 'ForeScape.SolidRoadsPipeline',
      layout: this.layout,
      vertex: {
        module,
        entryPoint: 'vsSolidRoad',
        buffers: [{
          arrayStride: SOLID_ROAD_FLOATS * 4,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x4' },
            { shaderLocation: 1, offset: 16, format: 'float32x4' },
          ],
        }],
      },
      fragment: { module, entryPoint: 'fsSolidRoad', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    });
  }

  encode(pass: MinimalGPURenderPassEncoder, worldBindGroup: unknown, terrainBindGroup: unknown): void {
    if (!this.pipeline || !this.vb || !this.ib) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, worldBindGroup);
    pass.setBindGroup(1, terrainBindGroup);
    pass.setVertexBuffer(0, this.vb);
    pass.setIndexBuffer(this.ib, 'uint32');
    pass.drawIndexed(this.count, 1, 0, 0, 0);
  }

  dispose(): void {
    this.vb?.destroy();
    this.ib?.destroy();
    this.vb = this.ib = null;
    this.count = 0;
  }
}
