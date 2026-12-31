/**
 * WebGpuBridgeDecks.web.ts — 물길 시험판 다리 상판 및 상판 위 가로등 빛웅덩이 렌더러.
 *
 * `riversOn()` 이 꺼져 있거나 상판이 없으면 버퍼를 만들지 않고 `encode` 에서 바로 반환합니다.
 */
import { buildDeckMesh, deckAt, DECK_LAMPS_MAX, type BridgeDeck, type TunnelPortal } from '../utils/buildings/bridgeDecks';
import { DECK_INTS } from '../utils/buildings/meshVerts';
import { LAMP_ARM_REACH_M } from '../utils/buildings/roadLampAlign';
import { BRIDGE_DECKS_WGSL } from './shaders/bridgeDecks.wgsl';
import { createRenderPipelineAsyncSafe } from './webgpuPipelineAsync.web';
import {
  GPU_BUFFER_USAGE,
  GPU_SHADER_STAGE,
  type MinimalGPUBuffer,
  type MinimalGPUDevice,
  type MinimalGPURenderPassEncoder,
} from './webgpuTypes';

const DECK_LAMP_UNIFORM_BYTES = DECK_LAMPS_MAX * 4 * 4;
const LAMP_DECK_PAD_M = 6;

export class WebGpuBridgeDecks {
  private readonly device: MinimalGPUDevice;
  private pipeline: unknown = null;
  private readonly lampUniformBuffer: MinimalGPUBuffer;
  private readonly lampBindGroup: unknown;
  private readonly lampData = new Float32Array(DECK_LAMPS_MAX * 4);
  private vertexBuffers: MinimalGPUBuffer[] = [];
  private vertexCount = 0;
  private decks: BridgeDeck[] | null = null;
  private nearLamps: { xz: Float32Array; dirs: Float32Array | null } | null = null;
  private disposed = false;

  constructor(device: MinimalGPUDevice, format: string, worldBindGroupLayout: unknown, shadowBindGroupLayout: unknown) {
    this.device = device;
    this.lampUniformBuffer = device.createBuffer({
      label: 'ForeScape.BridgeDeckLampsUBO',
      size: DECK_LAMP_UNIFORM_BYTES,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    const lampBindGroupLayout = device.createBindGroupLayout({
      label: 'ForeScape.BridgeDeckLampBGL',
      entries: [
        { binding: 0, visibility: GPU_SHADER_STAGE.FRAGMENT, buffer: { type: 'uniform' } },
      ],
    });
    this.lampBindGroup = device.createBindGroup({
      label: 'ForeScape.BridgeDeckLampBG',
      layout: lampBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.lampUniformBuffer } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({
      label: 'ForeScape.BridgeDeckPipelineLayout',
      bindGroupLayouts: [worldBindGroupLayout, lampBindGroupLayout, shadowBindGroupLayout],
    });
    const module = device.createShaderModule({
      label: 'ForeScape.BridgeDecksWGSL',
      code: BRIDGE_DECKS_WGSL,
    });
    void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.BridgeDecksPipeline',
      layout: pipelineLayout,
      vertex: {
        module,
        entryPoint: 'vsMain',
        buffers: [
          { arrayStride: DECK_INTS * 2, attributes: [0, 1, 2, 3].map((n) => ({ shaderLocation: n, offset: n * 8, format: 'sint16x4' })) },
          { arrayStride: 4, attributes: [{ shaderLocation: 4, offset: 0, format: 'snorm8x4' }] },
        ],
      },
      fragment: {
        module,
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
      if (!this.disposed) this.pipeline = p;
    });
  }

  setDecks(decks: readonly BridgeDeck[] | null | undefined, portals?: readonly TunnelPortal[] | null): void {
    if (this.disposed) return;
    this.destroyVertexBuffer();
    const hasDecks = Boolean(decks && decks.length > 0);
    const hasPortals = Boolean(portals && portals.length > 0);
    if (!hasDecks && !hasPortals) {
      this.decks = null;
      this.refreshLampUniforms();
      return;
    }
    this.decks = hasDecks ? [...decks!] : [];
    const mesh = buildDeckMesh(decks ?? [], portals ?? undefined);   // 사본이 아니라 원본을 — 딸린 부속 구조물 · 땅 도로를 이 목록으로 찾음
    if (mesh && mesh.vertexCount > 0) {
      this.vertexBuffers = [mesh.ints, mesh.bytes].map((data, n) => {
        const buf = this.device.createBuffer({ label: `ForeScape.BridgeDecksVB${n}`, size: data.byteLength, usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST });
        this.device.queue.writeBuffer(buf, 0, data);
        return buf;
      });
      this.vertexCount = mesh.vertexCount;
    }
    this.refreshLampUniforms();
  }

  setNearLamps(xz: Float32Array | null | undefined, dirs: Float32Array | null | undefined): void {
    if (this.disposed) return;
    this.nearLamps = xz && xz.length >= 2 ? { xz, dirs: dirs && dirs.length >= xz.length ? dirs : null } : null;
    this.refreshLampUniforms();
  }

  private refreshLampUniforms(): void {
    this.lampData.fill(0);
    if (this.decks && this.nearLamps) {
      const { xz, dirs } = this.nearLamps;
      const found: { x: number; z: number; d: number }[] = [];
      for (let i = 0; i + 1 < xz.length; i += 2) {
        const x = xz[i];
        const z = xz[i + 1];
        if (!deckAt(this.decks, x, z, LAMP_DECK_PAD_M)) continue;
        let fx = dirs ? dirs[i] : 0;
        let fz = dirs ? dirs[i + 1] : 0;
        const len = Math.hypot(fx, fz);
        if (len > 1e-3) { fx /= len; fz /= len; } else { fx = 0; fz = 0; }
        found.push({
          x: x + fx * LAMP_ARM_REACH_M,
          z: z + fz * LAMP_ARM_REACH_M,
          d: Math.hypot(x, z),
        });
      }
      found.sort((a, b) => a.d - b.d);
      const count = Math.min(DECK_LAMPS_MAX, found.length);
      for (let i = 0; i < count; i++) {
        const o = i * 4;
        this.lampData[o] = found[i].x;
        this.lampData[o + 1] = found[i].z;
        this.lampData[o + 2] = 1;
        this.lampData[o + 3] = 0;
      }
    }
    this.device.queue.writeBuffer(this.lampUniformBuffer, 0, this.lampData);
  }

  encode(pass: MinimalGPURenderPassEncoder, worldBindGroup: unknown, shadowBindGroup: unknown): void {
    if (this.disposed || !this.pipeline || !this.vertexBuffers.length || this.vertexCount <= 0) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, worldBindGroup);
    pass.setBindGroup(1, this.lampBindGroup);
    pass.setBindGroup(2, shadowBindGroup);
    this.vertexBuffers.forEach((b, n) => pass.setVertexBuffer(n, b));
    pass.draw(this.vertexCount, 1, 0, 0);
  }

  private destroyVertexBuffer(): void {
    for (const b of this.vertexBuffers) { try { b.destroy(); } catch { /* ignore */ } }
    this.vertexBuffers = [];
    this.vertexCount = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.destroyVertexBuffer();
    try { this.lampUniformBuffer.destroy(); } catch { /* ignore */ }
  }
}
