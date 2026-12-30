/**
 * WebGpuCelestialPaths.web.ts — 순수 WebGPU 태양·달 하루 궤도 가이드 리본 렌더러.
 *
 * WebGL2 `CelestialPathMesh.ts`와 동일한 천문 궤도(`getSunPath`/`getMoonPath` + `getApparentAltitude`)와
 * 리본 시각 규약(과거 옅음→미래 진함, 현재 원반 주변 투명 비움, 정시 눈금, 미래 방향 화살표 `>`, 지평선 아래 점선)을
 * Reverse-Z 깊이 버퍼(`d = 90 km`, `depthCompare = 'greater'`) 위에 그려 산 능선·건물 뒤로 자연스럽게 가려지게 합니다.
 */
import { getMoonPath, getSunPath } from '../utils/astronomy/celestial';
import { getApparentAltitude } from '../utils/weather/sunsetPhysics';
import { createRenderPipelineAsyncSafe } from './webgpuPipelineAsync.web';
import {
  GPU_BUFFER_USAGE,
  GPU_SHADER_STAGE,
  type MinimalGPUBuffer,
  type MinimalGPUDevice,
  type MinimalGPURenderPassEncoder,
} from './webgpuTypes';

const MAX_POINTS = 128;
const MAX_VERTS = MAX_POINTS * 2;
const MAX_INDICES = (MAX_POINTS - 1) * 6;
// positionDir(3) + tangentDir(3) + meta(3: side, hours, altDeg) = 9 floats (36 bytes)
const VERT_FLOATS = 9;
const VERT_BYTES = VERT_FLOATS * 4;
// PathUniforms: camRight(4) + camUp(4) + camFwd(4) + colorOpacity(4) + timing(4) = 20 floats = 80 bytes
const UNIFORM_FLOATS = 20;
const UNIFORM_BYTES = UNIFORM_FLOATS * 4;
// Reverse-Z(near=1.5): d=90km → ndcZ=1.67e-5 (지형 65km ndcZ>=2.3e-5 보다 뒤, 하늘 0.0 보다 앞)
const PATH_DIST_M = 90000.0;
const RIBBON_HALF_RAD = 3.4 / 478.0; // CelestialPathMesh.ts RIBBON_HALF_WIDTH / PATH_RADIUS
const NEAR_FADE_INNER_H = 0.12;
const NEAR_FADE_OUTER_H = 0.40;
const DEG2RAD = Math.PI / 180;

const CELESTIAL_PATH_WGSL = /* wgsl */ `
struct PathUniforms {
  // xyz: camRight, w: aspect
  camRight: vec4<f32>,
  // xyz: camUp, w: tanHalfFovY
  camUp: vec4<f32>,
  // xyz: camFwd, w: nearPlaneM (1.5)
  camFwd: vec4<f32>,
  // rgb: HDR 보정 리본 색, a: 기본 불투명도
  colorAlpha: vec4<f32>,
  // x: nowHours, y: halfWidthRad, z: nearFadeInnerH, w: nearFadeOuterH
  timing: vec4<f32>,
};

@group(0) @binding(0) var<uniform> pu: PathUniforms;

struct PathVsIn {
  @location(0) dir: vec3<f32>,
  @location(1) tangent: vec3<f32>,
  @location(2) info: vec3<f32>, // x: side (-1/+1), y: hours (0..24), z: altDeg
};

struct PathVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) hours: f32,
  @location(1) altDeg: f32,
  @location(2) across: f32,
};

@vertex
fn vsMain(in: PathVsIn) -> PathVsOut {
  let radial = normalize(in.dir);
  let tang = normalize(in.tangent);
  let sideVec = normalize(cross(radial, tang));
  // 줌인해도 리본이 화면을 과도하게 덮지 않도록 시야각에 비례해 폭 보정
  let fovScale = clamp(pu.camUp.w / 0.57735, 0.25, 1.4);
  let halfW = pu.timing.y * fovScale;
  let relDir = normalize(radial + sideVec * (in.info.x * halfW));
  let rel = relDir * ${PATH_DIST_M.toFixed(1)};

  let x = dot(rel, pu.camRight.xyz);
  let y = dot(rel, pu.camUp.xyz);
  let d = dot(rel, pu.camFwd.xyz);

  var out: PathVsOut;
  out.pos = vec4<f32>(x / (pu.camUp.w * pu.camRight.w), y / pu.camUp.w, pu.camFwd.w, d);
  out.hours = in.info.y;
  out.altDeg = in.info.z;
  out.across = in.info.x;
  return out;
}

@fragment
fn fsMain(in: PathVsOut) -> @location(0) vec4<f32> {
  let core = 1.0 - smoothstep(0.35, 1.0, abs(in.across));
  let dt = in.hours - pu.timing.x;
  let past = smoothstep(-3.5, 0.0, dt);
  let timeFade = mix(0.28, 1.0, past);
  let nearMask = smoothstep(pu.timing.z, pu.timing.w, abs(dt));

  // 정시 눈금
  let tick = smoothstep(0.93, 1.0, abs(fract(in.hours) * 2.0 - 1.0));
  // 미래 방향 화살표 (> > >)
  let arrowFrac = fract(in.hours * 1.5);
  let vShape = (1.0 - abs(in.across)) * 0.16;
  let arrowLine = smoothstep(0.04, 0.0, abs(arrowFrac - vShape - 0.4)) * smoothstep(0.05, 0.2, 1.0 - abs(in.across));

  // 지평선 아래 구간 점선
  let below = step(in.altDeg, 0.0);
  let dash = step(0.5, fract(in.hours * 6.0));
  let belowMask = mix(1.0, dash * 0.45, below);

  var a = core * timeFade * belowMask * pu.colorAlpha.a;
  a += tick * core * 0.35;
  a += arrowLine * 0.75;
  a *= nearMask;
  if (a <= 0.004) {
    discard;
  }

  let boost = 1.0 + tick * 0.28 + arrowLine * 0.65;
  let col = pu.colorAlpha.rgb * boost;
  return vec4<f32>(col, clamp(a, 0.0, 0.95));
}
`;

export interface CelestialPathsFrameParams {
  camRight: readonly [number, number, number];
  camUp: readonly [number, number, number];
  camFwd: readonly [number, number, number];
  aspect: number;
  tanHalfFovY: number;
  latDeg: number;
  lonDeg: number;
  dateMs: number;
  /** HDR 노출 보정용 (가이드 색이 낮·노을·밤·저노출에서도 일정하게 읽히도록) */
  exposure: number;
  showSun: boolean;
  showMoon: boolean;
}

interface RibbonGpu {
  vb: MinimalGPUBuffer;
  ub: MinimalGPUBuffer;
  bg: unknown;
  uData: Float32Array;
  indexCount: number;
  t0Ms: number;
}

function dirFromAltAz(altDeg: number, azDeg: number): [number, number, number] {
  const a = altDeg * DEG2RAD;
  const z = azDeg * DEG2RAD;
  const ca = Math.cos(a);
  return [ca * Math.sin(z), Math.sin(a), -ca * Math.cos(z)];
}

function packRibbonVertices(
  pts: readonly { altitude: number; azimuth: number; time: Date }[],
  out: Float32Array,
): { indexCount: number; t0Ms: number } {
  const n = Math.min(pts.length, MAX_POINTS);
  if (n < 2) return { indexCount: 0, t0Ms: 0 };
  const t0Ms = pts[0].time.getTime();

  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const next = pts[Math.min(i + 1, n - 1)];
    const prev = pts[Math.max(i - 1, 0)];
    const appAlt = getApparentAltitude(p.altitude);
    const [dx, dy, dz] = dirFromAltAz(appAlt, p.azimuth);
    const [nx, ny, nz] = dirFromAltAz(getApparentAltitude(next.altitude), next.azimuth);
    const [px, py, pz] = dirFromAltAz(getApparentAltitude(prev.altitude), prev.azimuth);
    let tx = nx - px;
    let ty = ny - py;
    let tz = nz - pz;
    const tLen = Math.hypot(tx, ty, tz);
    if (tLen > 1e-6) {
      tx /= tLen; ty /= tLen; tz /= tLen;
    } else {
      tx = 1; ty = 0; tz = 0;
    }
    const hours = (p.time.getTime() - t0Ms) / 3_600_000;

    for (let s = 0; s < 2; s++) {
      const o = (i * 2 + s) * VERT_FLOATS;
      out[o + 0] = dx;
      out[o + 1] = dy;
      out[o + 2] = dz;
      out[o + 3] = tx;
      out[o + 4] = ty;
      out[o + 5] = tz;
      out[o + 6] = s === 0 ? -1 : 1;
      out[o + 7] = hours;
      out[o + 8] = p.altitude;
    }
  }
  return { indexCount: (n - 1) * 6, t0Ms };
}

export class WebGpuCelestialPaths {
  private readonly device: MinimalGPUDevice;
  private pipeline: unknown = null;
  private readonly ib: MinimalGPUBuffer;
  private readonly sun: RibbonGpu;
  private readonly moon: RibbonGpu;
  private readonly scratchVerts = new Float32Array(MAX_VERTS * VERT_FLOATS);
  private lastBuildKey = '';
  private disposed = false;

  constructor(device: MinimalGPUDevice, format: string) {
    this.device = device;
    const bgl = device.createBindGroupLayout({
      label: 'ForeScape.CelestialPathBGL',
      entries: [
        {
          binding: 0,
          visibility: GPU_SHADER_STAGE.VERTEX | GPU_SHADER_STAGE.FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const layout = device.createPipelineLayout({
      label: 'ForeScape.CelestialPathLayout',
      bindGroupLayouts: [bgl],
    });

    const indices = new Uint16Array(MAX_INDICES);
    for (let i = 0; i < MAX_POINTS - 1; i++) {
      const a = i * 2;
      const o = i * 6;
      indices[o + 0] = a;
      indices[o + 1] = a + 1;
      indices[o + 2] = a + 2;
      indices[o + 3] = a + 1;
      indices[o + 4] = a + 3;
      indices[o + 5] = a + 2;
    }
    this.ib = device.createBuffer({
      label: 'ForeScape.CelestialPathIB',
      size: Math.ceil(indices.byteLength / 4) * 4,
      usage: GPU_BUFFER_USAGE.INDEX | GPU_BUFFER_USAGE.COPY_DST,
    });
    device.queue.writeBuffer(this.ib, 0, indices);

    const makeRibbon = (name: string): RibbonGpu => {
      const vb = device.createBuffer({
        label: `ForeScape.${name}PathVB`,
        size: MAX_VERTS * VERT_BYTES,
        usage: GPU_BUFFER_USAGE.VERTEX | GPU_BUFFER_USAGE.COPY_DST,
      });
      const ub = device.createBuffer({
        label: `ForeScape.${name}PathUBO`,
        size: UNIFORM_BYTES,
        usage: GPU_BUFFER_USAGE.UNIFORM | GPU_BUFFER_USAGE.COPY_DST,
      });
      const bg = device.createBindGroup({
        label: `ForeScape.${name}PathBG`,
        layout: bgl,
        entries: [{ binding: 0, resource: { buffer: ub } }],
      });
      return { vb, ub, bg, uData: new Float32Array(UNIFORM_FLOATS), indexCount: 0, t0Ms: 0 };
    };
    this.sun = makeRibbon('Sun');
    this.moon = makeRibbon('Moon');

    const mod = device.createShaderModule({
      label: 'ForeScape.CelestialPathWGSL',
      code: CELESTIAL_PATH_WGSL,
    });
    void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.CelestialPathPipeline',
      layout,
      vertex: {
        module: mod,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: VERT_BYTES,
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x3' },
              { shaderLocation: 1, offset: 12, format: 'float32x3' },
              { shaderLocation: 2, offset: 24, format: 'float32x3' },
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
              color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: 'depth32float',
        depthWriteEnabled: false,
        depthCompare: 'greater',
      },
    }).then((p) => {
      if (!this.disposed) this.pipeline = p;
    });
  }

  private ensureGeometry(dateMs: number, latDeg: number, lonDeg: number): void {
    const hourBucket = Math.floor(dateMs / 3_600_000);
    const key = `${latDeg.toFixed(2)}_${lonDeg.toFixed(2)}_${hourBucket}`;
    if (this.lastBuildKey === key) return;
    this.lastBuildKey = key;

    const date = new Date(dateMs);
    const sunPts = getSunPath(date, latDeg, lonDeg);
    const sunRes = packRibbonVertices(sunPts, this.scratchVerts);
    this.sun.indexCount = sunRes.indexCount;
    this.sun.t0Ms = sunRes.t0Ms;
    if (sunRes.indexCount > 0) {
      this.device.queue.writeBuffer(this.sun.vb, 0, this.scratchVerts);
    }

    const moonPts = getMoonPath(date, latDeg, lonDeg);
    const moonRes = packRibbonVertices(moonPts, this.scratchVerts);
    this.moon.indexCount = moonRes.indexCount;
    this.moon.t0Ms = moonRes.t0Ms;
    if (moonRes.indexCount > 0) {
      this.device.queue.writeBuffer(this.moon.vb, 0, this.scratchVerts);
    }
  }

  encode(pass: MinimalGPURenderPassEncoder, p: CelestialPathsFrameParams): void {
    if (this.disposed || !this.pipeline || (!p.showSun && !p.showMoon)) return;
    this.ensureGeometry(p.dateMs, p.latDeg, p.lonDeg);

    // HDR 노출 역보정: 톤맵 후에도 태양(황금)·달(하늘색) 궤도 가이드가 일정하게 읽히게 유지
    const invExp = 0.85 / Math.max(p.exposure, 0.01);

    const drawOne = (r: RibbonGpu, col: readonly [number, number, number], alpha: number) => {
      if (r.indexCount <= 0) return;
      const d = r.uData;
      d[0] = p.camRight[0]; d[1] = p.camRight[1]; d[2] = p.camRight[2]; d[3] = p.aspect;
      d[4] = p.camUp[0];    d[5] = p.camUp[1];    d[6] = p.camUp[2];    d[7] = p.tanHalfFovY;
      d[8] = p.camFwd[0];   d[9] = p.camFwd[1];   d[10] = p.camFwd[2];  d[11] = 1.5;
      d[12] = col[0] * invExp;
      d[13] = col[1] * invExp;
      d[14] = col[2] * invExp;
      d[15] = alpha;
      d[16] = (p.dateMs - r.t0Ms) / 3_600_000;
      d[17] = RIBBON_HALF_RAD;
      d[18] = NEAR_FADE_INNER_H;
      d[19] = NEAR_FADE_OUTER_H;
      this.device.queue.writeBuffer(r.ub, 0, d);

      pass.setPipeline(this.pipeline);
      pass.setBindGroup(0, r.bg);
      pass.setVertexBuffer(0, r.vb);
      pass.setIndexBuffer(this.ib, 'uint16');
      pass.drawIndexed(r.indexCount, 1, 0, 0, 0);
    };

    if (p.showSun) drawOne(this.sun, [1.0, 0.72, 0.25], 0.85);
    if (p.showMoon) drawOne(this.moon, [0.62, 0.78, 1.0], 0.60);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const b of [this.ib, this.sun.vb, this.sun.ub, this.moon.vb, this.moon.ub]) {
      try { b.destroy(); } catch { /* ignore */ }
    }
  }
}
