/**
 * WebGpuWaterSsr.web.ts — 순수 WebGPU 수면 스크린 공간 반사(SSR) 패스.
 *
 * HdrScenePass에서 완성된 선형 HDR 컬러(`sceneHdrTex`)와 Reverse-Z 깊이(`depth32float`)를 읽어,
 * 수면 픽셀(`hdr.a < 0.996`)에 한해 지수 24스텝 + 이진 탐색 4스텝으로 반사 광선을 추적합니다.
 * - 지형(산·능선·해안선), 3D 건물·야간 창문, 교각·다리·상판·난간, 원거리 도시 실루엣까지
 *   화면에 그려진 모든 요소를 실제 HDR 휘도 그대로 수면에 반사합니다.
 * - 비수면 픽셀은 첫 `textureLoad` 직후 즉시 통과해 추가 부하가 거의 없습니다.
 */
import { createRenderPipelineAsyncSafe } from './webgpuPipelineAsync.web';
import {
  GPU_BUFFER_USAGE,
  GPU_TEXTURE_USAGE,
  type MinimalGPUBuffer,
  type MinimalGPUCommandEncoder,
  type MinimalGPUDevice,
  type MinimalGPUTexture,
} from './webgpuTypes';

// 5 x vec4<f32> = 20 floats = 80 bytes
const SSR_UNIFORM_FLOATS = 20;

const WATER_SSR_WGSL = /* wgsl */ `
struct SsrUniforms {
  // xyz: eyePosM, w: timeSec
  eye: vec4<f32>,
  // xyz: camRight, w: aspect
  camRight: vec4<f32>,
  // xyz: camUp, w: tanHalfFovY
  camUp: vec4<f32>,
  // xyz: camFwd, w: nearPlaneM (1.5)
  camFwd: vec4<f32>,
  // x: hazeExt (1/km), y: highQuality (0/1), z: sunAltRad, w: unused
  params: vec4<f32>,
};

@group(0) @binding(0) var<uniform> ssr: SsrUniforms;
@group(0) @binding(1) var hdrTex: texture_2d<f32>;
@group(0) @binding(2) var depthTex: texture_depth_2d;
@group(0) @binding(3) var linearSamp: sampler;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VsOut {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  let p = corners[vid];
  var out: VsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.uv = vec2<f32>(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return out;
}

fn ign(p: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

// 카메라 기준 3D 상대 좌표(m) -> (uv.x, uv.y, forwardDepthM)
fn projectRel(pRel: vec3<f32>) -> vec3<f32> {
  let d = dot(pRel, ssr.camFwd.xyz);
  if (d <= 0.1) {
    return vec3<f32>(-10.0, -10.0, -1.0);
  }
  let tanY = ssr.camUp.w;
  let x = dot(pRel, ssr.camRight.xyz) / (d * tanY * ssr.camRight.w);
  let y = dot(pRel, ssr.camUp.xyz) / (d * tanY);
  return vec3<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5, d);
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let dims = vec2<i32>(textureDimensions(hdrTex, 0));
  let dimsF = vec2<f32>(dims);
  let maxPix = dims - vec2<i32>(1);
  let pix = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), maxPix);

  let base = textureLoad(hdrTex, pix, 0);
  let waterReflW = clamp(1.0 - base.a, 0.0, 1.0);
  if (waterReflW <= 0.004) {
    return vec4<f32>(base.rgb, 1.0);
  }

  let depth0 = textureLoad(depthTex, pix, 0);
  if (depth0 <= 1e-7) {
    return vec4<f32>(base.rgb, 1.0);
  }

  let nearZ = ssr.camFwd.w;
  let tanY = ssr.camUp.w;
  let tanX = tanY * ssr.camRight.w;
  let ndc = vec2<f32>(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let viewRay = ssr.camFwd.xyz + ssr.camRight.xyz * (ndc.x * tanX) + ssr.camUp.xyz * (ndc.y * tanY);
  let dWater = nearZ / depth0;
  let pWater = viewRay * dWater;
  let distWater = length(pWater);
  let maxWaterDistM = select(16000.0, 26000.0, ssr.params.y > 0.5);
  if (distWater > maxWaterDistM) {
    return vec4<f32>(base.rgb, 1.0);
  }
  let rd = pWater / max(distWater, 1e-3);

  // 완만한 수면 잔물결 법선 (WebGL2 mix(up, nWave, 0.45) 정합 — 교각/건물 반사가 찢어지지 않고 자연스럽게 출렁임)
  let worldXZ = pWater.xz + ssr.eye.xz;
  let tSec = ssr.eye.w;
  let rippleFade = 1.0 - smoothstep(1000.0, 7500.0, distWater);
  let w1 = sin(dot(worldXZ, vec2<f32>(0.34, 0.21)) - tSec * 1.85);
  let w2 = cos(dot(worldXZ, vec2<f32>(-0.27, 0.41)) - tSec * 2.35);
  let w3 = sin(dot(worldXZ, vec2<f32>(0.72, -0.49)) + tSec * 2.95) * 0.45;
  let slope = vec2<f32>(w1 + w3, w2 - w3 * 0.7) * (0.0085 * rippleFade);
  let nSsr = normalize(vec3<f32>(-slope.x, 1.0, -slope.y));

  var ssrDir = reflect(rd, nSsr);
  let minUp = max(-rd.y * 0.88, 0.002);
  if (ssrDir.y < minUp) {
    ssrDir = normalize(ssrDir + vec3<f32>(0.0, minUp - ssrDir.y, 0.0));
  }

  // 지수 스텝(1.5 m -> 28 km): 가까운 교각/다리 상판(2~200 m), 연안 건물(50~3 km), 원거리 산맥(3~28 km) 동시 포착
  let highQ = ssr.params.y > 0.5;
  let steps = select(18, 24, highQ);
  let jitter = 0.75 + 0.5 * ign(in.pos.xy);
  let tStart = 1.4 * jitter;
  let ratio = select(1.73, 1.51, highQ);

  var tPrev: f32 = 0.0;
  var tRay = tStart;
  var ssrHit = false;
  var hitT: f32 = 0.0;
  var hitUv = vec2<f32>(0.5);
  var hitRawX: f32 = 0.5;

  for (var i: i32 = 0; i < 24; i = i + 1) {
    if (i >= steps) { break; }
    let pRel = pWater + ssrDir * tRay;
    let proj = projectRel(pRel);
    if (proj.z <= 0.1) { break; }
    if (proj.x < -0.03 || proj.x > 1.03 || proj.y < 0.001 || proj.y > 0.999) { break; }

    let sUv = vec2<f32>(clamp(proj.x, 0.001, 0.999), proj.y);
    let sPix = clamp(vec2<i32>(sUv * dimsF), vec2<i32>(0), maxPix);
    let scDepth = textureLoad(depthTex, sPix, 0);
    if (scDepth > 1e-7) {
      let scFwd = nearZ / scDepth;
      let dDiff = proj.z - scFwd;
      let stepLen = max(1.8, tRay - tPrev);
      let thick = max(stepLen * 1.45, max(11.0, tRay * 0.28 + scFwd * 0.035));
      if (dDiff > 0.0 && dDiff < thick) {
        let sNdcY = 1.0 - sUv.y * 2.0;
        let scY = (ssr.camFwd.y + ssr.camUp.y * (sNdcY * tanY)) * scFwd;
        // 수면 위 객체(지형·건물·교각·상판)만 반사하고 자기 수면/전경 오탐 제외
        if (scY > pWater.y + 0.15) {
          let scAlpha = textureLoad(hdrTex, sPix, 0).a;
          if (scAlpha >= 0.994) {
            ssrHit = true;
            hitT = tRay;
            hitUv = sUv;
            hitRawX = proj.x;
            break;
          }
        }
      }
    }
    tPrev = tRay;
    tRay = tRay * ratio;
  }

  if (!ssrHit) {
    return vec4<f32>(base.rgb, 1.0);
  }

  // 이진 탐색 4스텝으로 교각·상판·건물 윤곽 접점 정밀화
  var tLo = tPrev;
  var tHi = hitT;
  for (var b: i32 = 0; b < 4; b = b + 1) {
    let tMid = 0.5 * (tLo + tHi);
    let pMid = pWater + ssrDir * tMid;
    let projM = projectRel(pMid);
    if (projM.z > 0.1 && projM.x >= -0.03 && projM.x <= 1.03 && projM.y >= 0.001 && projM.y <= 0.999) {
      let sUvM = vec2<f32>(clamp(projM.x, 0.001, 0.999), projM.y);
      let sPixM = clamp(vec2<i32>(sUvM * dimsF), vec2<i32>(0), maxPix);
      let scDepthM = textureLoad(depthTex, sPixM, 0);
      if (scDepthM > 1e-7) {
        let scFwdM = nearZ / scDepthM;
        let sNdcYM = 1.0 - sUvM.y * 2.0;
        let scYM = (ssr.camFwd.y + ssr.camUp.y * (sNdcYM * tanY)) * scFwdM;
        if (projM.z > scFwdM && scYM > pWater.y + 0.12 && textureLoad(hdrTex, sPixM, 0).a >= 0.994) {
          tHi = tMid;
          hitT = tMid;
          hitUv = sUvM;
          hitRawX = projM.x;
          continue;
        }
      }
    }
    tLo = tMid;
  }

  // 이진 탐색 후 정밀 두께 검증: 얇은 원거리 다리 철골·아치 뒤 허공을 통과한 오탐(정방향 잔상) 차단
  let pHit = pWater + ssrDir * hitT;
  let projHit = projectRel(pHit);
  let sPixH = clamp(vec2<i32>(hitUv * dimsF), vec2<i32>(0), maxPix);
  let scDepthH = textureLoad(depthTex, sPixH, 0);
  if (scDepthH <= 1e-7) {
    return vec4<f32>(base.rgb, 1.0);
  }
  let scFwdH = nearZ / scDepthH;
  let finalDiff = projHit.z - scFwdH;
  if (finalDiff <= 0.0 || finalDiff > max(18.0, (tHi - tLo) * 1.5 + hitT * 0.05)) {
    return vec4<f32>(base.rgb, 1.0);
  }

  // 물결 세로 번짐 3-tap 샘플 (하늘/수면 색 번짐 차단)
  let spreadV = clamp(0.0012 + (hitT / max(hitT + distWater, 1.0)) * 0.0055, 0.0012, 0.0068);
  var hitCol = textureSampleLevel(hdrTex, linearSamp, hitUv, 0.0).rgb;
  let uvUp = clamp(hitUv + vec2<f32>(0.0, -spreadV), vec2<f32>(0.001), vec2<f32>(0.999));
  let uvDn = clamp(hitUv + vec2<f32>(0.0,  spreadV), vec2<f32>(0.001), vec2<f32>(0.999));
  let pUp = clamp(vec2<i32>(uvUp * dimsF), vec2<i32>(0), maxPix);
  let pDn = clamp(vec2<i32>(uvDn * dimsF), vec2<i32>(0), maxPix);
  var wSum: f32 = 1.0;
  if (textureLoad(depthTex, pUp, 0) > 1e-7) {
    let cUp = textureSampleLevel(hdrTex, linearSamp, uvUp, 0.0);
    if (cUp.a >= 0.994) {
      hitCol += cUp.rgb * 0.42;
      wSum += 0.42;
    }
  }
  if (textureLoad(depthTex, pDn, 0) > 1e-7) {
    let cDn = textureSampleLevel(hdrTex, linearSamp, uvDn, 0.0);
    if (cDn.a >= 0.994) {
      hitCol += cDn.rgb * 0.42;
      wSum += 0.42;
    }
  }
  hitCol = hitCol / wSum;

  // 화면 경계·원거리·연무 감쇠
  let edgeX = 1.0 - smoothstep(0.0, 0.035, max(-hitRawX, hitRawX - 1.0));
  let edgeY = smoothstep(0.0, 0.055, hitUv.y) * smoothstep(1.0, 0.96, hitUv.y);
  let distFade = (1.0 - smoothstep(14000.0, 28000.0, hitT)) * (1.0 - smoothstep(maxWaterDistM * 0.62, maxWaterDistM, distWater));
  let hazeAtten = clamp(exp(-hitT * 0.001 * (0.015 + 0.09 * max(ssr.params.x, 0.0))), 0.25, 1.0);
  let ssrBlend = clamp(waterReflW * edgeX * edgeY * distFade * hazeAtten, 0.0, 0.94);

  return vec4<f32>(mix(base.rgb, hitCol, ssrBlend), 1.0);
}
`;

export interface WaterSsrFrameParams {
  eyePosM: readonly [number, number, number];
  timeSec: number;
  camRight: readonly [number, number, number];
  camUp: readonly [number, number, number];
  camFwd: readonly [number, number, number];
  aspect: number;
  tanHalfFovY: number;
  hazeExt: number;
  highQuality: boolean;
  sunAltRad: number;
  width: number;
  height: number;
}

export class WebGpuWaterSsr {
  private readonly device: MinimalGPUDevice;
  private readonly linearSampler: unknown;
  private readonly uniformBuffer: MinimalGPUBuffer;
  private readonly data = new Float32Array(SSR_UNIFORM_FLOATS);
  private pipeline: { getBindGroupLayout: (index: number) => unknown } | null = null;
  private outTex: MinimalGPUTexture | null = null;
  private outView: unknown = null;
  private outW = 0;
  private outH = 0;
  private bindGroup: unknown = null;
  private bgHdrView: unknown = null;
  private bgDepthView: unknown = null;
  private disposed = false;

  constructor(device: MinimalGPUDevice, linearSampler: unknown) {
    this.device = device;
    this.linearSampler = linearSampler;
    this.uniformBuffer = device.createBuffer({
      label: 'ForeScape.WaterSsrUniforms',
      size: SSR_UNIFORM_FLOATS * 4,
      usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
    });
    const mod = device.createShaderModule({
      label: 'ForeScape.WaterSsrWGSL',
      code: WATER_SSR_WGSL,
    });
    void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.WaterSsrPipeline',
      layout: 'auto',
      vertex: { module: mod, entryPoint: 'vsMain' },
      fragment: {
        module: mod,
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba16float' }],
      },
      primitive: { topology: 'triangle-list' },
    }).then((p) => {
      if (!this.disposed) this.pipeline = p as { getBindGroupLayout: (index: number) => unknown };
    });
  }

  private ensureTarget(width: number, height: number): void {
    if (this.outTex && width === this.outW && height === this.outH) return;
    if (this.outTex) {
      try { this.outTex.destroy(); } catch { /* ignore */ }
    }
    this.outTex = this.device.createTexture({
      label: 'ForeScape.SceneSsrRgba16F',
      size: [width, height, 1],
      format: 'rgba16float',
      usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_SRC,
    });
    this.outView = this.outTex.createView();
    this.outW = width;
    this.outH = height;
  }

  /**
   * 수면 SSR 패스를 실행하고 결과 HDR 뷰를 반환합니다.
   * 파이프라인이 아직 백그라운드 컴파일 중이면 원본 `hdrView`를 그대로 반환합니다.
   */
  encode(
    encoder: MinimalGPUCommandEncoder,
    hdrView: unknown,
    depthView: unknown,
    p: WaterSsrFrameParams,
  ): unknown {
    if (this.disposed || !this.pipeline || !hdrView || !depthView) return hdrView;
    this.ensureTarget(p.width, p.height);

    const d = this.data;
    d[0] = p.eyePosM[0]; d[1] = p.eyePosM[1]; d[2] = p.eyePosM[2]; d[3] = p.timeSec;
    d[4] = p.camRight[0]; d[5] = p.camRight[1]; d[6] = p.camRight[2]; d[7] = p.aspect;
    d[8] = p.camUp[0]; d[9] = p.camUp[1]; d[10] = p.camUp[2]; d[11] = p.tanHalfFovY;
    d[12] = p.camFwd[0]; d[13] = p.camFwd[1]; d[14] = p.camFwd[2]; d[15] = 1.5;
    d[16] = p.hazeExt; d[17] = p.highQuality ? 1 : 0; d[18] = p.sunAltRad; d[19] = 0;
    this.device.queue.writeBuffer(this.uniformBuffer, 0, d);

    if (!this.bindGroup || this.bgHdrView !== hdrView || this.bgDepthView !== depthView) {
      this.bgHdrView = hdrView;
      this.bgDepthView = depthView;
      this.bindGroup = this.device.createBindGroup({
        label: 'ForeScape.WaterSsrBG',
        layout: this.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuffer } },
          { binding: 1, resource: hdrView },
          { binding: 2, resource: depthView },
          { binding: 3, resource: this.linearSampler },
        ],
      });
    }

    const pass = encoder.beginRenderPass({
      label: 'ForeScape.WaterSsrPass',
      colorAttachments: [
        {
          view: this.outView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(3, 1, 0, 0);
    pass.end();
    return this.outView;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.outTex) {
      try { this.outTex.destroy(); } catch { /* ignore */ }
      this.outTex = null;
      this.outView = null;
    }
    this.bindGroup = null;
    try { this.uniformBuffer.destroy(); } catch { /* ignore */ }
  }
}
