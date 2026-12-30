/**
 * WebGpuFarCityLights.web.ts — 30 km ~ 330 km 원거리 도시 밤 불빛 점 (`CityLightPointData`, NLB1) WebGPU 렌더러.
 *
 * WebGL2 `BuildingField`의 `CITY_LIGHT_VERT/FRAG`와 같은 입력(`buildCityLightPoints`)을
 * 32 B 인터리브 인스턴스 버퍼 1개 + 단일 드로우콜(가산 블렌드, Reverse-Z 깊이 테스트)로 렌더링합니다.
 */
import type { CityLightPointData } from '../utils/buildings/cityLightPoints';
import { WORLD_COMMON_WGSL } from './shaders/worldCommon.wgsl';
import { createRenderPipelineAsyncSafe } from './webgpuPipelineAsync.web';
import {
  GPU_BUFFER_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUDevice,
  type MinimalGPURenderPassEncoder,
} from './webgpuTypes';

const INST_FLOATS = 8; // posAmp(4) + meta(4: thresh, tone, size, mid)
const INST_BYTES = INST_FLOATS * 4;
const MAX_EYE_M = 6000;

const FAR_CITY_LIGHTS_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

struct ClVsIn {
  @builtin(vertex_index) vid: u32,
  @location(0) posAmp: vec4<f32>,
  @location(1) lightInfo: vec4<f32>,
};

struct ClVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) quadUv: vec2<f32>,
  @location(1) tone: f32,
  @location(2) amp: f32,
  @location(3) distKm: f32,
  @location(4) worldPos: vec3<f32>,
};

const QUAD_CORNERS = array<vec2<f32>, 6>(
  vec2<f32>(-1.0, -1.0),
  vec2<f32>( 1.0, -1.0),
  vec2<f32>( 1.0,  1.0),
  vec2<f32>(-1.0, -1.0),
  vec2<f32>( 1.0,  1.0),
  vec2<f32>(-1.0,  1.0),
);

@vertex
fn vsMain(in: ClVsIn) -> ClVsOut {
  var out: ClVsOut;
  let glow = world.building.y;
  let winRate = world.building.x;
  let keep = clamp(0.30 + 0.70 * winRate / 0.46, 0.0, 1.0);
  let g = vec2<f32>(in.posAmp.x, in.posAmp.z);
  let distM = max(length(g), 1.0);
  let isMid = in.lightInfo.w > 0.5;

  if (glow <= 0.002 || in.lightInfo.x >= keep || distM < 12000.0) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let gElev = select(0.0, max(sampleDemElevM(g), 0.0), isMid);
  let seaCut = select(1.0, select(1.0, 0.0, gElev < 0.4 && distM > 6000.0), isMid);
  let h = in.posAmp.y + gElev;
  let eyeM = max(world.eye.y, 1.0);
  let dHor = sqrt(2.0 * EARTH_RADIUS_M * eyeM) + sqrt(2.0 * EARTH_RADIUS_M * max(h, 0.0));
  let vis = (1.0 - smoothstep(0.95 * dHor, 1.03 * dHor, distM)) * seaCut;
  let nearIn = select(
    smoothstep(24000.0, 36000.0, distM),
    smoothstep(12000.0, 16000.0, distM) * (1.0 - smoothstep(26000.0, 36000.0, distM)),
    isMid,
  );
  let amp = in.posAmp.w * vis * nearIn;
  if (amp <= 0.003) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let curv = earthCurvatureDrop(g);
  let worldPos = vec3<f32>(g.x, h - curv, g.y);
  let clip = projectWorld(worldPos);
  if (clip.w <= 1.0) {
    out.pos = vec4<f32>(2.0, 2.0, 0.0, 1.0);
    return out;
  }

  let corner = QUAD_CORNERS[in.vid];
  let vpH = max(world.haze.w, 300.0);
  let aspect = max(world.camRight.w, 0.5);
  let dpr = max(world.building.w, 1.0);
  let zoomScale = clamp(0.57735 / max(world.camUp.w, 0.05), 0.35, 3.0);
  let hazeBoost = 1.0 + clamp((world.haze.x + world.haze.y) * distM * 0.00012, 0.0, 1.2);
  let pxRad = clamp(in.lightInfo.z * 0.65 * dpr * sqrt(zoomScale) * hazeBoost, 1.1 * dpr, 7.5 * dpr);
  let ndcOff = vec2<f32>((corner.x * pxRad * 2.0) / (vpH * aspect), (corner.y * pxRad * 2.0) / vpH);

  // Reverse-Z: 지형(65km)보다 살짝 앞이 아니라 실제 깊이 유지해 앞 산맥에 가려지게 함
  out.pos = vec4<f32>(clip.xy + ndcOff * clip.w, clip.z, clip.w);
  out.quadUv = corner;
  out.tone = in.lightInfo.y;
  out.amp = amp;
  out.distKm = distM * 0.001;
  out.worldPos = worldPos;
  return out;
}

@fragment
fn fsMain(in: ClVsOut) -> @location(0) vec4<f32> {
  let r2 = dot(in.quadUv, in.quadUv);
  if (r2 > 1.0 || in.amp <= 0.002) {
    discard;
  }
  let glow = world.building.y;
  if (glow <= 0.002) {
    discard;
  }
  let core = exp(-r2 * 7.5);
  let halo = exp(-r2 * 2.2) * 0.38;
  let shape = core + halo;

  let warmC = vec3<f32>(1.00, 0.68, 0.32);
  let softC = vec3<f32>(1.00, 0.88, 0.64);
  let coolC = vec3<f32>(0.84, 0.91, 1.00);
  var tint = mix(warmC, softC, smoothstep(0.0, 0.60, in.tone));
  tint = mix(tint, coolC, smoothstep(0.62, 1.0, in.tone));

  let distFalloff = 1.0 / pow(1.0 + in.distKm / 26.0, 0.85);
  let hazeExt = max(world.haze.x + world.haze.y, 0.015);
  let airTrans = exp(-hazeExt * in.distKm * 0.38);
  let rad = tint * (glow * in.amp * shape * distFalloff * airTrans * 0.016);
  return vec4<f32>(max(rad, vec3<f32>(0.0)), 1.0);
}
`;

export class WebGpuFarCityLights {
  private readonly device: MinimalGPUDevice;
  private pipeline: unknown = null;
  private instBuffer: MinimalGPUBuffer | null = null;
  private count = 0;
  private disposed = false;

  constructor(device: MinimalGPUDevice, format: string, pipelineLayout: unknown) {
    this.device = device;
    const mod = device.createShaderModule({
      label: 'ForeScape.FarCityLightsWGSL',
      code: FAR_CITY_LIGHTS_WGSL,
    });
    const additive = { srcFactor: 'one', dstFactor: 'one', operation: 'add' };
    void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.FarCityLightsPipeline',
      layout: pipelineLayout,
      vertex: {
        module: mod,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: INST_BYTES,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'float32x4' },
            ],
          },
        ],
      },
      fragment: {
        module: mod,
        entryPoint: 'fsMain',
        targets: [
          {
            format,
            blend: {
              color: additive,
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      },
    }).then((p) => {
      if (!this.disposed) this.pipeline = p;
    });
  }

  setPoints(data: CityLightPointData | null): void {
    if (this.disposed) return;
    if (this.instBuffer) {
      try { this.instBuffer.destroy(); } catch { /* ignore */ }
      this.instBuffer = null;
      this.count = 0;
    }
    if (!data || data.count <= 0) return;

    const n = data.count;
    const packed = new Float32Array(n * INST_FLOATS);
    for (let i = 0; i < n; i++) {
      const o = i * INST_FLOATS;
      packed[o + 0] = data.positions[i * 3 + 0];
      packed[o + 1] = data.positions[i * 3 + 1];
      packed[o + 2] = data.positions[i * 3 + 2];
      packed[o + 3] = data.amps[i];
      packed[o + 4] = data.seeds[i * 2 + 0];
      packed[o + 5] = data.seeds[i * 2 + 1];
      packed[o + 6] = data.sizes[i];
      packed[o + 7] = data.mids[i];
    }
    this.instBuffer = this.device.createBuffer({
      label: 'ForeScape.FarCityLightsInst',
      size: Math.max(INST_BYTES, packed.byteLength),
      usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
    });
    this.device.queue.writeBuffer(this.instBuffer, 0, packed);
    this.count = n;
  }

  encode(pass: MinimalGPURenderPassEncoder, worldBindGroup: unknown, eyeHeightM: number, glow: number): void {
    if (this.disposed || !this.pipeline || !this.instBuffer || this.count <= 0 || eyeHeightM > MAX_EYE_M || glow <= 0.002) {
      return;
    }
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, worldBindGroup);
    pass.setVertexBuffer(0, this.instBuffer);
    pass.draw(6, this.count, 0, 0);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.instBuffer) {
      try { this.instBuffer.destroy(); } catch { /* ignore */ }
      this.instBuffer = null;
    }
    this.count = 0;
  }
}
