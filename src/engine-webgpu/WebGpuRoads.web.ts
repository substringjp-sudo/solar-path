/** WebGpuRoads.web.ts — 도로망 메시(`utils/buildings/roadMesh.ts`)를 땅 위에 그림. 화소보다 가는 먼 도로는 덮는 몫만큼 땅과 섞습니다. */
import type { RoadMesh } from '../utils/buildings/roadSurfaceMesh';
import { ROAD_INTS } from '../utils/buildings/meshVerts';
import { pushVisibleCells, type ViewCells, type ViewWedge } from '../utils/terrain/viewCells';
import { ROADS_WGSL } from './shaders/roads.wgsl';
import { createRenderPipelineAsyncSafe } from './webgpuPipelineAsync.web';
import { GPU_BUFFER_USAGE, type MinimalGPUBuffer, type MinimalGPUDevice, type MinimalGPURenderPassEncoder } from './webgpuTypes';

export class WebGpuRoads {
  private pipeline: unknown = null;
  private compileStarted = false;
  private disposed = false;
  private vb: MinimalGPUBuffer | null = null;
  private ib: MinimalGPUBuffer | null = null;
  private cells: ViewCells | null = null;
  private readonly ranges: number[] = [];

  constructor(private readonly device: MinimalGPUDevice, private readonly format: string, private readonly layout: unknown) {
    this.startCompile();
  }

  setRoads(mesh: RoadMesh | null): void {
    this.destroyBuffers();
    if (!mesh || mesh.indices.length === 0) return;
    this.startCompile();
    this.vb = this.device.createBuffer({ label: 'ForeScape.RoadsVB', size: mesh.vertices.byteLength, usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST });
    this.ib = this.device.createBuffer({ label: 'ForeScape.RoadsIB', size: mesh.indices.byteLength, usage: GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_DST });
    this.device.queue.writeBuffer(this.vb, 0, mesh.vertices);
    this.device.queue.writeBuffer(this.ib, 0, mesh.indices);
    this.cells = mesh.cells;
  }

  private startCompile(): void {
    if (this.compileStarted || this.disposed) return;
    this.compileStarted = true;
    const module = this.device.createShaderModule({ label: 'ForeScape.RoadsWGSL', code: ROADS_WGSL });
    void createRenderPipelineAsyncSafe(this.device, {
      label: 'ForeScape.RoadsPipeline',
      layout: this.layout,
      vertex: {
        module,
        entryPoint: 'vsRoad',
        buffers: [{
          arrayStride: ROAD_INTS * 2,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'sint16x4' },
            { shaderLocation: 1, offset: 8, format: 'sint16x4' },
          ],
        }],
      },
      fragment: {
        module,
        entryPoint: 'fsRoad',
        targets: [{
          format: this.format,
          blend: {
            color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            // 교각·상판·도로가 수면 위에 그려질 때 알파를 1.0으로 덮어써 수면 SSR 오탐을 차단
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    }).then((p) => {
      if (!this.disposed) this.pipeline = p;
    });
  }

  /** ex · ez = 메시 좌표에서 눈의 자리(WASD 이동) */
  encode(pass: MinimalGPURenderPassEncoder, worldBindGroup: unknown, terrainBindGroup: unknown, wedge: ViewWedge, ex: number, ez: number): void {
    if (this.disposed || !this.pipeline || !this.vb || !this.ib || !this.cells) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, worldBindGroup);
    pass.setBindGroup(1, terrainBindGroup);
    pass.setVertexBuffer(0, this.vb);
    pass.setIndexBuffer(this.ib, 'uint32');
    this.ranges.length = 0;
    pushVisibleCells(this.cells, wedge, ex, ez, 0, this.ranges);
    for (let i = 0; i < this.ranges.length; i += 2) pass.drawIndexed(this.ranges[i + 1], 1, this.ranges[i], 0, 0);
  }

  private destroyBuffers(): void {
    this.vb?.destroy();
    this.ib?.destroy();
    this.vb = this.ib = null;
    this.cells = null;
  }

  dispose(): void {
    this.disposed = true;
    this.destroyBuffers();
  }
}
