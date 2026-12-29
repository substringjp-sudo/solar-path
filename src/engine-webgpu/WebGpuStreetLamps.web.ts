/** WebGpuStreetLamps.web.ts — 가로등 입체(400 m 안), 교차로 신호등, 가로수/공원나무, 밤 빛점(240 m ~ 30 km)의 버퍼 · 파이프라인. */
import { deckAt, deckLampEncoding, type BridgeDeck } from '../utils/buildings/bridgeDecks';
import type { UrbanMaskResult } from '../utils/buildings/mvtTiles';
import {
  buildForestClumpPrototypes,
  buildSignalPrototype,
  buildTreePrototypes,
  extractForestClumps,
  extractStreetTreesBySpecies,
  FOREST_CLUMP_SPECIES_COUNT,
  TREE_SPECIES_COUNT,
  type StreetPropInstances,
} from '../utils/buildings/streetProps';
import { LAMP_GLOW_WGSL, LAMP_MESH_WGSL } from './shaders/streetLamps.wgsl';
import {
  GPU_BUFFER_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUDevice,
  type MinimalGPURenderPassEncoder,
} from './webgpuTypes';

const MESH_RADIUS_M = 420;
const CLUMP_RADIUS_M = 3480;
/** 이 눈높이 위에서는 WebGL2 엔진처럼 입체 / 빛점을 그리지 않습니다. */
const MESH_MAX_EYE_M = 220;
const CLUMP_MAX_EYE_M = 1800;
const GLOW_MAX_EYE_M = 1800;
/** 도로 자료(가까운 것 · 먼 것)가 겹치는 곳에서 같은 등을 두 번 켜지 않게 하는 칸 크기 */
const DEDUPE_CELL_M = 22;
/** 인스턴스 stride: lamp(4) + deckAB(4) + deckT(1) = 9 floats (36 bytes) */
const INST_FLOATS = 9;
const INST_BYTES = INST_FLOATS * 4;
const LAMP_DECK_PAD_M = 5.5;

/** 정점 = 위치 3 + 법선 3 + 부위 1(0 기둥·팔·갓, 1 전구). +X 가 도로 쪽. BuildingField 의 원형과 같은 치수. */
function buildLampMesh(): Float32Array {
  const out: number[] = [];
  type V = readonly [number, number, number];
  const quad = (a: V, b: V, c: V, d: V, n: V, part: number) => {
    for (const p of [a, b, c, a, c, d]) out.push(p[0], p[1], p[2], n[0], n[1], n[2], part);
  };
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, top: number, part: number) => {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const u0 = cx + (x0 - cx) * top, u1 = cx + (x1 - cx) * top;
    const w0 = cz + (z0 - cz) * top, w1 = cz + (z1 - cz) * top;
    quad([u0, y1, w1], [u1, y1, w1], [u1, y1, w0], [u0, y1, w0], [0, 1, 0], part);
    quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], part);
    quad([x0, y0, z1], [x1, y0, z1], [u1, y1, w1], [u0, y1, w1], [0, 0, 1], part);
    quad([x1, y0, z0], [x0, y0, z0], [u0, y1, w0], [u1, y1, w0], [0, 0, -1], part);
    quad([x1, y0, z1], [x1, y0, z0], [u1, y1, w0], [u1, y1, w1], [1, 0, 0], part);
    quad([x0, y0, z0], [x0, y0, z1], [u0, y1, w1], [u0, y1, w0], [-1, 0, 0], part);
  };
  box(-0.13, 0.13, 0, 8.6, -0.13, 0.13, 0.62, 0);
  box(0.02, 1.45, 8.38, 8.54, -0.06, 0.06, 1, 0);
  box(1.12, 1.8, 8.5, 8.68, -0.22, 0.22, 0.88, 0);
  box(1.18, 1.72, 8.43, 8.5, -0.16, 0.16, 1, 1);
  return new Float32Array(out);
}

export class WebGpuStreetLamps {
  private readonly device: MinimalGPUDevice;
  private readonly meshPipeline: unknown;
  private readonly glowPipeline: unknown;
  private readonly meshVb: MinimalGPUBuffer;
  private readonly meshVertexCount: number;
  private readonly treeVbs: MinimalGPUBuffer[];
  private readonly treeVertexCounts: number[];
  private readonly clumpVbs: MinimalGPUBuffer[];
  private readonly clumpVertexCounts: number[];
  private readonly signalVb: MinimalGPUBuffer;
  private readonly signalVertexCount: number;
  private near: { xz: Float32Array; dirs: Float32Array | null } | null = null;
  private farXz: Float32Array | null = null;
  private decks: BridgeDeck[] | null = null;
  private urbanMask: UrbanMaskResult | null = null;
  private urbanLat: number | undefined;
  private urbanLon: number | undefined;
  private meshInstances: MinimalGPUBuffer | null = null;
  private meshCount = 0;
  private treeInstances: (MinimalGPUBuffer | null)[] = new Array(TREE_SPECIES_COUNT).fill(null);
  private treeCounts: number[] = new Array(TREE_SPECIES_COUNT).fill(0);
  private clumpInstances: (MinimalGPUBuffer | null)[] = new Array(FOREST_CLUMP_SPECIES_COUNT).fill(null);
  private clumpCounts: number[] = new Array(FOREST_CLUMP_SPECIES_COUNT).fill(0);
  private signalInstances: MinimalGPUBuffer | null = null;
  private signalCount = 0;
  private glowInstances: MinimalGPUBuffer | null = null;
  private glowCount = 0;

  constructor(device: MinimalGPUDevice, format: string, pipelineLayout: unknown) {
    this.device = device;
    const mesh = buildLampMesh();
    this.meshVertexCount = mesh.length / 7;
    this.meshVb = this.makeVb(mesh, 'ForeScape.LampMeshVB');

    const treeProtos = buildTreePrototypes();
    this.treeVertexCounts = treeProtos.map((p) => p.vertexCount);
    this.treeVbs = treeProtos.map((p, i) => this.makeVb(p.interleaved, `ForeScape.TreeMeshVB_${i}`));

    const clumpProtos = buildForestClumpPrototypes();
    this.clumpVertexCounts = clumpProtos.map((p) => p.vertexCount);
    this.clumpVbs = clumpProtos.map((p, i) => this.makeVb(p.interleaved, `ForeScape.ForestClumpVB_${i}`));

    const signalProto = buildSignalPrototype();
    this.signalVertexCount = signalProto.vertexCount;
    this.signalVb = this.makeVb(signalProto.interleaved, 'ForeScape.SignalMeshVB');

    const meshModule = device.createShaderModule({ label: 'ForeScape.LampMeshWGSL', code: LAMP_MESH_WGSL });
    this.meshPipeline = device.createRenderPipeline({
      label: 'ForeScape.LampMeshPipeline',
      layout: pipelineLayout,
      vertex: {
        module: meshModule,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: 28,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32' },
            ],
          },
          {
            arrayStride: INST_BYTES,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 3, offset: 0, format: 'float32x4' },
              { shaderLocation: 4, offset: 16, format: 'float32x4' },
              { shaderLocation: 5, offset: 32, format: 'float32' },
            ],
          },
        ],
      },
      fragment: { module: meshModule, entryPoint: 'fsMain', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'greater' },
    });

    const glowModule = device.createShaderModule({ label: 'ForeScape.LampGlowWGSL', code: LAMP_GLOW_WGSL });
    const additive = { srcFactor: 'one', dstFactor: 'one', operation: 'add' };
    this.glowPipeline = device.createRenderPipeline({
      label: 'ForeScape.LampGlowPipeline',
      layout: pipelineLayout,
      vertex: {
        module: glowModule,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: INST_BYTES,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'float32x4' },
              { shaderLocation: 2, offset: 32, format: 'float32' },
            ],
          },
        ],
      },
      fragment: {
        module: glowModule,
        entryPoint: 'fsMain',
        targets: [{ format, blend: { color: additive, alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } } }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'greater-equal' },
    });
  }

  private makeVb(data: Float32Array, label: string): MinimalGPUBuffer {
    const buf = this.device.createBuffer({
      label,
      size: Math.max(16, data.byteLength),
      usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
    });
    if (data.byteLength > 0) this.device.queue.writeBuffer(buf, 0, data);
    return buf;
  }

  /** 가까운 도로의 가로등: 기둥 자리(동, 남 m)와 도로 쪽 단위 방향. */
  setNear(xz: Float32Array | null | undefined, dirs: Float32Array | null | undefined): void {
    this.near = xz && xz.length >= 2 ? { xz, dirs: dirs && dirs.length >= xz.length ? dirs : null } : null;
    this.rebuild();
  }

  /** 도시 마스크로부터 가로수·공원나무(수종별 5종) 및 교차로 신호등 인스턴스를 갱신합니다. */
  setProps(mask: UrbanMaskResult | null | undefined, lat?: number, lon?: number): void {
    this.urbanMask = mask ?? null;
    this.urbanLat = lat;
    this.urbanLon = lon;
    this.rebuildProps();
    if (this.near || this.farXz) this.rebuild();
  }

  /** 먼 도로의 가로등 자리(동, 남 m). */
  setFar(xz: Float32Array | null | undefined): void {
    this.farXz = xz && xz.length >= 2 ? xz : null;
    this.rebuild();
  }

  /** 다리 상판 목록(상판 위 가로등을 상판 높이로 올리고 나무를 제외하는 데 사용). */
  setDecks(decks: readonly BridgeDeck[] | null | undefined): void {
    this.decks = decks && decks.length > 0 ? [...decks] : null;
    this.rebuild();
    this.rebuildProps();
  }

  private isLampInWater(x: number, z: number): boolean {
    const wh = this.urbanMask?.waterHi;
    if (!wh) return false;
    const c = Math.floor(((x + wh.halfM) / (2 * wh.halfM)) * wh.size);
    const r = Math.floor(((z + wh.halfM) / (2 * wh.halfM)) * wh.size);
    if (c < 0 || c >= wh.size || r < 0 || r >= wh.size) return false;
    return wh.data[r * wh.size + c] > 60;
  }

  private pushInstance(out: number[], x: number, z: number, fx: number, fz: number): void {
    const hit = this.decks ? deckAt(this.decks, x, z, LAMP_DECK_PAD_M) : null;
    if (hit) {
      const enc = deckLampEncoding(hit);
      out.push(x, z, fx, fz, enc.ab[0], enc.ab[1], enc.ab[2], enc.ab[3], enc.t);
    } else if (!this.isLampInWater(x, z)) {
      out.push(x, z, fx, fz, 0, 0, 0, 0, 0);
    }
  }

  private buildGroundPropBuffer(props: StreetPropInstances | null | undefined, label: string, maxRadiusM = MESH_RADIUS_M): { buf: MinimalGPUBuffer | null; count: number } {
    if (!props || props.xz.length < 2) return { buf: null, count: 0 };
    const n = Math.floor(props.xz.length / 2);
    const arr = new Float32Array(n * INST_FLOATS);
    let count = 0;
    for (let i = 0; i < n; i++) {
      const x = props.xz[i * 2], z = props.xz[i * 2 + 1];
      if (Math.hypot(x, z) >= maxRadiusM) continue;
      const o = count * INST_FLOATS;
      arr[o + 0] = x;
      arr[o + 1] = z;
      arr[o + 2] = props.dirs[i * 2] ?? 1;
      arr[o + 3] = props.dirs[i * 2 + 1] ?? 0;
      count++;
    }
    if (count === 0) return { buf: null, count: 0 };
    return { buf: this.makeVb(arr.subarray(0, count * INST_FLOATS), label), count };
  }

  private rebuildProps(): void {
    this.destroyPropInstances();
    if (!this.urbanMask) return;
    const treeGroups = extractStreetTreesBySpecies(this.urbanMask, this.decks, {
      maxRadiusM: MESH_RADIUS_M,
      lat: this.urbanLat,
      lon: this.urbanLon,
    });
    for (let s = 0; s < TREE_SPECIES_COUNT; s++) {
      const built = this.buildGroundPropBuffer(treeGroups[s], `ForeScape.TreeInst_${s}`, MESH_RADIUS_M);
      this.treeInstances[s] = built.buf;
      this.treeCounts[s] = built.count;
    }
    const clumpGroups = extractForestClumps(this.urbanMask, this.decks, {
      lat: this.urbanLat,
      lon: this.urbanLon,
    });
    for (let s = 0; s < FOREST_CLUMP_SPECIES_COUNT; s++) {
      const built = this.buildGroundPropBuffer(clumpGroups[s], `ForeScape.ForestClumpInst_${s}`, CLUMP_RADIUS_M);
      this.clumpInstances[s] = built.buf;
      this.clumpCounts[s] = built.count;
    }

    const builtSignals = this.buildGroundPropBuffer(this.urbanMask.signals, 'ForeScape.SignalInst', MESH_RADIUS_M);
    this.signalInstances = builtSignals.buf;
    this.signalCount = builtSignals.count;
  }

  private rebuild(): void {
    this.destroyInstances();
    const mesh: number[] = [];
    const glow: number[] = [];
    const seen = new Set<number>();
    const cell = (x: number, z: number) => Math.floor(x / DEDUPE_CELL_M) * 100003 + Math.floor(z / DEDUPE_CELL_M);
    if (this.near) {
      const { xz, dirs } = this.near;
      for (let i = 0; i + 1 < xz.length; i += 2) {
        const x = xz[i], z = xz[i + 1];
        let fx = dirs ? dirs[i] : 1, fz = dirs ? dirs[i + 1] : 0;
        const len = Math.hypot(fx, fz);
        if (len > 1e-3) { fx /= len; fz /= len; } else { fx = 1; fz = 0; }
        if (Math.hypot(x, z) < MESH_RADIUS_M) this.pushInstance(mesh, x, z, fx, fz);
        this.pushInstance(glow, x, z, fx, fz);
        seen.add(cell(x, z));
      }
    }
    if (this.farXz) {
      const xz = this.farXz;
      for (let i = 0; i + 1 < xz.length; i += 2) {
        const x = xz[i], z = xz[i + 1];
        if (seen.size > 0) {
          const k = cell(x, z);
          if (seen.has(k) || seen.has(k - 1) || seen.has(k + 1) || seen.has(k - 100003) || seen.has(k + 100003)) continue;
        }
        this.pushInstance(glow, x, z, 0, 0);
      }
    }
    this.meshCount = mesh.length / INST_FLOATS;
    this.glowCount = glow.length / INST_FLOATS;
    if (this.meshCount > 0) this.meshInstances = this.makeVb(new Float32Array(mesh), 'ForeScape.LampMeshInst');
    if (this.glowCount > 0) this.glowInstances = this.makeVb(new Float32Array(glow), 'ForeScape.LampGlowInst');
  }

  encodeMesh(pass: MinimalGPURenderPassEncoder, bindGroup: unknown, eyeHeightM: number): void {
    const drawNear = eyeHeightM <= MESH_MAX_EYE_M;
    const drawClumps = eyeHeightM <= CLUMP_MAX_EYE_M && this.clumpCounts.some((c) => c > 0);
    const hasNear = drawNear && (Boolean(this.meshInstances) || this.treeCounts.some((c) => c > 0) || Boolean(this.signalInstances));
    if (!hasNear && !drawClumps) return;
    pass.setPipeline(this.meshPipeline);
    pass.setBindGroup(0, bindGroup);
    if (drawNear) {
      if (this.meshInstances && this.meshCount > 0) {
        pass.setVertexBuffer(0, this.meshVb);
        pass.setVertexBuffer(1, this.meshInstances);
        pass.draw(this.meshVertexCount, this.meshCount, 0, 0);
      }
      if (this.signalInstances && this.signalCount > 0) {
        pass.setVertexBuffer(0, this.signalVb);
        pass.setVertexBuffer(1, this.signalInstances);
        pass.draw(this.signalVertexCount, this.signalCount, 0, 0);
      }
      for (let s = 0; s < this.treeVbs.length; s++) {
        const inst = this.treeInstances[s];
        const count = this.treeCounts[s];
        if (inst && count > 0) {
          pass.setVertexBuffer(0, this.treeVbs[s]);
          pass.setVertexBuffer(1, inst);
          pass.draw(this.treeVertexCounts[s], count, 0, 0);
        }
      }
    }
    if (drawClumps) {
      for (let s = 0; s < this.clumpVbs.length; s++) {
        const inst = this.clumpInstances[s];
        const count = this.clumpCounts[s];
        if (inst && count > 0) {
          pass.setVertexBuffer(0, this.clumpVbs[s]);
          pass.setVertexBuffer(1, inst);
          pass.draw(this.clumpVertexCounts[s], count, 0, 0);
        }
      }
    }
  }

  encodeGlow(pass: MinimalGPURenderPassEncoder, bindGroup: unknown, eyeHeightM: number, glow: number): void {
    if (!this.glowInstances || eyeHeightM > GLOW_MAX_EYE_M || glow <= 0.005) return;
    pass.setPipeline(this.glowPipeline);
    pass.setBindGroup(0, bindGroup);
    pass.setVertexBuffer(0, this.glowInstances);
    pass.draw(6, this.glowCount, 0, 0);
  }

  private destroyInstances(): void {
    for (const b of [this.meshInstances, this.glowInstances]) {
      try { b?.destroy(); } catch { /* ignore */ }
    }
    this.meshInstances = null;
    this.glowInstances = null;
    this.meshCount = 0;
    this.glowCount = 0;
  }

  private destroyPropInstances(): void {
    for (let s = 0; s < this.treeInstances.length; s++) {
      try { this.treeInstances[s]?.destroy(); } catch { /* ignore */ }
      this.treeInstances[s] = null;
      this.treeCounts[s] = 0;
    }
    for (let s = 0; s < this.clumpInstances.length; s++) {
      try { this.clumpInstances[s]?.destroy(); } catch { /* ignore */ }
      this.clumpInstances[s] = null;
      this.clumpCounts[s] = 0;
    }
    try { this.signalInstances?.destroy(); } catch { /* ignore */ }
    this.signalInstances = null;
    this.signalCount = 0;
  }

  dispose(): void {
    this.destroyInstances();
    this.destroyPropInstances();
    try { this.meshVb.destroy(); } catch { /* ignore */ }
    for (const vb of this.treeVbs) {
      try { vb.destroy(); } catch { /* ignore */ }
    }
    for (const vb of this.clumpVbs) {
      try { vb.destroy(); } catch { /* ignore */ }
    }
    try { this.signalVb.destroy(); } catch { /* ignore */ }
  }
}
