/**
 * WebGpuBridgeDecks.web.ts — 물길 시험판 다리 상판 및 상판 위 가로등 빛웅덩이 렌더러.
 *
 * `riversOn()` 이 꺼져 있거나 상판이 없으면 버퍼를 만들지 않고 `encode` 에서 바로 반환합니다.
 */
import { buildDeckMesh, deckAt, DECK_LAMPS_MAX, type BridgeDeck, type DeckMesh, type TunnelPortal } from '../utils/buildings/bridgeDecks';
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

// position(3) + normal(3) + wallCoord(4) + deckAB(4) + deckT(1) + deckEnd(3) = 18 floats (72 bytes)
const VERTEX_FLOATS = 18;
const VERTEX_STRIDE_BYTES = VERTEX_FLOATS * 4;
const DECK_LAMP_UNIFORM_BYTES = DECK_LAMPS_MAX * 4 * 4;
const LAMP_DECK_PAD_M = 6;

function interleaveDeckVertices(mesh: DeckMesh): Float32Array {
  const count = mesh.vertexCount;
  const out = new Float32Array(count * VERTEX_FLOATS);
  for (let i = 0; i < count; i++) {
    const o = i * VERTEX_FLOATS;
    const i3 = i * 3;
    const i4 = i * 4;
    out[o] = mesh.positions[i3];
    out[o + 1] = mesh.positions[i3 + 1];
    out[o + 2] = mesh.positions[i3 + 2];
    out[o + 3] = mesh.normals[i3];
    out[o + 4] = mesh.normals[i3 + 1];
    out[o + 5] = mesh.normals[i3 + 2];
    out[o + 6] = mesh.wallCoords[i4];
    out[o + 7] = mesh.wallCoords[i4 + 1];
    out[o + 8] = mesh.wallCoords[i4 + 2];
    out[o + 9] = mesh.wallCoords[i4 + 3];
    out[o + 10] = mesh.deckAB[i4];
    out[o + 11] = mesh.deckAB[i4 + 1];
    out[o + 12] = mesh.deckAB[i4 + 2];
    out[o + 13] = mesh.deckAB[i4 + 3];
    out[o + 14] = mesh.deckT[i];
    out[o + 15] = mesh.deckEnd[i3];
    out[o + 16] = mesh.deckEnd[i3 + 1];
    out[o + 17] = mesh.deckEnd[i3 + 2];
  }
  return out;
}

export class WebGpuBridgeDecks {
  private readonly device: MinimalGPUDevice;
  private pipeline: unknown = null;
  private readonly lampUniformBuffer: MinimalGPUBuffer;
  private readonly lampBindGroup: unknown;
  private readonly lampData = new Float32Array(DECK_LAMPS_MAX * 4);
  private vertexBuffer: MinimalGPUBuffer | null = null;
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
          {
            arrayStride: VERTEX_STRIDE_BYTES,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x4' },
              { shaderLocation: 3, offset: 40, format: 'float32x4' },
              { shaderLocation: 4, offset: 56, format: 'float32' },
              { shaderLocation: 5, offset: 60, format: 'float32x3' },
            ],
          },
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
      const interleaved = interleaveDeckVertices(mesh);
      const buf = this.device.createBuffer({
        label: 'ForeScape.BridgeDecksVB',
        size: Math.max(VERTEX_STRIDE_BYTES, interleaved.byteLength),
        usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
      });
      this.device.queue.writeBuffer(buf, 0, interleaved);
      this.vertexBuffer = buf;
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
    if (this.disposed || !this.pipeline || !this.vertexBuffer || this.vertexCount <= 0) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, worldBindGroup);
    pass.setBindGroup(1, this.lampBindGroup);
    pass.setBindGroup(2, shadowBindGroup);
    pass.setVertexBuffer(0, this.vertexBuffer);
    pass.draw(this.vertexCount, 1, 0, 0);
  }

  private destroyVertexBuffer(): void {
    if (this.vertexBuffer) {
      try { this.vertexBuffer.destroy(); } catch { /* ignore */ }
      this.vertexBuffer = null;
    }
    this.vertexCount = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.destroyVertexBuffer();
    try { this.lampUniformBuffer.destroy(); } catch { /* ignore */ }
  }
}
