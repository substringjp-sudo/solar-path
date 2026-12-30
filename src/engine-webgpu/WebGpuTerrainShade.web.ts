/**
 * WebGpuTerrainShade.web.ts — 지형 능선 그림자 · 건물/교량 그림자 · 8방위 하늘 차폐 · 건물 접지 AO GPU 사전 베이크.
 *
 * 매 프레임 지형·도로 픽셀마다 최대 32회 DEM 읽기 + 9회 AO 샘플을 돌리던 것을
 * 1024×1024 워프드 텍스처(근경 ~2.3 m/px ~ ±8 km) 1장에 사전 베이크해
 * DEM·건물·다리 변경 또는 태양 이동(0.015 rad, 조작 중 0.035 rad) 시에만 갱신합니다.
 *
 * 채널 패킹 (`rgba8unorm`):
 * - R: terrainSunShadow × buildingAndDeckSunShadow (0..1)
 * - G: 8방위 지평선 하늘 차폐 skyOcc (0.38..1.0, 거리 감쇠 포함 · 포장 감쇠 제외)
 * - B: 건물 접지 AO bldAo (0.46..1.0, 건물 내부 = 1.0)
 * - A: 유효 플래그 (1.0 = 베이크 완료, 플레이스홀더 = 0.0)
 */
import { DECK_HEIGHT_MAX_M } from '../utils/buildings/bridgeDecks';
import { PIPELINE_THRESHOLDS } from '../engine/volumetric/pipelineThresholds';
import { WORLD_COMMON_WGSL } from './shaders/worldCommon.wgsl';
import { createRenderPipelineAsyncSafe } from './webgpuPipelineAsync.web';
import {
  GPU_TEXTURE_USAGE,
  type MinimalGPUCommandEncoder,
  type MinimalGPUDevice,
  type MinimalGPUTexture,
} from './webgpuTypes';

const BLD_SH_FADE = PIPELINE_THRESHOLDS.lod.buildingShadowFadeM;
const BLD_SH_SUN = PIPELINE_THRESHOLDS.lod.buildingShadowSunY;

export const TERRAIN_SHADE_SIZE = 1024;

/** 워프드 UV 변환 상수·함수 — 베이크 셰이더와 지형/도로 샘플러가 공유합니다. */
export const TERRAIN_SHADE_WARP_WGSL = /* wgsl */ `
const TERRAIN_SHADE_NEAR_M: f32 = 1200.0;
const TERRAIN_SHADE_BEND: f32 = 0.85;   // 1 - 1200 / 8000 (중심 ~2.34 m/px, 최대 ±8000 m)
fn terrainShadeUvOf(xz: vec2<f32>) -> vec2<f32> {
  return xz / (TERRAIN_SHADE_NEAR_M + TERRAIN_SHADE_BEND * abs(xz)) * 0.5 + 0.5;
}
fn terrainShadeXzOf(uv: vec2<f32>) -> vec2<f32> {
  let u = uv * 2.0 - 1.0;
  return TERRAIN_SHADE_NEAR_M * u / max(vec2<f32>(1.0) - TERRAIN_SHADE_BEND * abs(u), vec2<f32>(1e-4));
}
`;

const TERRAIN_SHADE_BAKE_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

${TERRAIN_SHADE_WARP_WGSL}

struct ShadeBakeBldUniforms {
  // x: bldHeightHalfM (1200.0), y: bldShadowActive (0/1), z: bldHeightSize (512.0), w: deckShadowActive (0/1)
  shadowMeta: vec4<f32>,
  roofRegion: vec4<f32>,
};
@group(1) @binding(0) var<uniform> bakeBld: ShadeBakeBldUniforms;
@group(1) @binding(1) var bldHeightTex: texture_2d<f32>;
@group(1) @binding(2) var deckHeightTex: texture_2d<f32>;

struct BakeVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> BakeVsOut {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>( 3.0, -1.0),
    vec2<f32>(-1.0,  3.0),
  );
  let p = corners[vid];
  var out: BakeVsOut;
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.ndc = p;
  return out;
}

const BLD_SH_STEPS = array<f32, 8>(10.0, 20.0, 36.0, 58.0, 88.0, 128.0, 180.0, 250.0);
const DECK_SH_NEAR_STEPS = array<f32, 3>(1.5, 3.5, 6.5);

fn bakeMacroNormal(groundXZ: vec2<f32>, distM: f32) -> vec3<f32> {
  let stepM = clamp(distM * 0.0028, 3.0, 75.0);
  let hL = sampleDemElevM(groundXZ - vec2<f32>(stepM, 0.0));
  let hR = sampleDemElevM(groundXZ + vec2<f32>(stepM, 0.0));
  let hN = sampleDemElevM(groundXZ - vec2<f32>(0.0, stepM));
  let hS = sampleDemElevM(groundXZ + vec2<f32>(0.0, stepM));
  return normalize(vec3<f32>(-(hR - hL) / (2.0 * stepM), 1.0, -(hS - hN) / (2.0 * stepM)));
}

fn bakeDeckGroundOcc(
  p: vec2<f32>,
  surfaceElevM: f32,
  t: f32,
  tanSun: f32,
  halfM: f32,
  deckSize: f32,
  deckMaxIdx: i32,
) -> f32 {
  let uv = (p + vec2<f32>(halfM)) / (2.0 * halfM);
  if (uv.x <= 0.0 || uv.x >= 1.0 || uv.y <= 0.0 || uv.y >= 1.0) {
    return 0.0;
  }
  let tc = clamp(vec2<i32>(uv * deckSize), vec2<i32>(0), vec2<i32>(deckMaxIdx));
  let dk = textureLoad(deckHeightTex, tc, 0) * ${DECK_HEIGHT_MAX_M.toFixed(1)};
  let lvl = dk.a - surfaceElevM + 63.75;
  if (dk.a < 127.25 && lvl - 127.5 * floor(lvl / 127.5) - 63.75 - 0.6 < 1.0) {
    return 0.0;
  }
  if (dk.r <= 0.4 && dk.b <= 0.4) {
    return 0.0;
  }
  let rayLocalH = (surfaceElevM - sampleDemElevM(p)) + t * tanSun;
  let soft = 0.65 + t * 0.025;
  var occ: f32 = 0.0;
  if (dk.r > 0.4) {
    let inSlab = smoothstep(dk.g - soft, dk.g + 0.35, rayLocalH) * (1.0 - smoothstep(dk.r - 0.35, dk.r + soft, rayLocalH));
    occ = max(occ, inSlab);
  }
  if (dk.b > 0.4 && t >= 2.5) {
    occ = max(occ, 1.0 - smoothstep(dk.b - 0.35, dk.b + soft, rayLocalH));
  }
  return occ;
}

fn bakeBuildingSunShadow(
  groundXZ: vec2<f32>,
  surfaceElevM: f32,
  sunDir: vec3<f32>,
  distM: f32,
  bldMeta: vec4<f32>,
) -> f32 {
  let hasBld = bldMeta.y > 0.5;
  let deckDim = textureDimensions(deckHeightTex, 0).x;
  let hasDeck = bldMeta.w > 0.5 && deckDim > 1u;
  if ((!hasBld && !hasDeck) || bldMeta.x <= 1.0 || sunDir.y <= ${BLD_SH_SUN[0].toFixed(2)} || sunDir.y > ${BLD_SH_SUN[1].toFixed(2)} || distM > ${BLD_SH_FADE[1].toFixed(1)}) {
    return 1.0;
  }
  let horizLen = length(sunDir.xz);
  if (horizLen < 1e-4) {
    return 1.0;
  }
  let dirXZ = sunDir.xz / horizLen;
  let tanSun = sunDir.y / horizLen;
  let halfM = bldMeta.x;
  let texSize = bldMeta.z;
  let maxIdx = i32(texSize) - 1;
  let deckSize = f32(deckDim);
  let deckMaxIdx = i32(deckDim) - 1;
  var occ: f32 = 0.0;

  if (hasDeck) {
    for (var k: i32 = 0; k < 3; k = k + 1) {
      let tn = DECK_SH_NEAR_STEPS[k];
      occ = max(occ, bakeDeckGroundOcc(groundXZ + dirXZ * tn, surfaceElevM, tn, tanSun, halfM, deckSize, deckMaxIdx));
      if (occ >= 0.999) {
        break;
      }
    }
  }

  for (var i: i32 = 0; i < 8; i = i + 1) {
    if (occ >= 0.999) {
      break;
    }
    let t = BLD_SH_STEPS[i];
    let p = groundXZ + dirXZ * t;
    let uv = (p + vec2<f32>(halfM)) / (2.0 * halfM);
    if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
      if (hasBld) {
        let tc = clamp(vec2<i32>(uv * texSize), vec2<i32>(0), vec2<i32>(maxIdx));
        let bldH = textureLoad(bldHeightTex, tc, 0).r;
        if (bldH > 0.5) {
          let bldTopElev = sampleDemElevM(p) + bldH;
          let shadowH = surfaceElevM + 2.0 + t * tanSun;
          let soft = 1.2 + t * 0.04;
          occ = max(occ, smoothstep(shadowH - soft, shadowH + soft, bldTopElev));
        }
      }
      if (hasDeck && occ < 0.999) {
        occ = max(occ, bakeDeckGroundOcc(p, surfaceElevM, t, tanSun, halfM, deckSize, deckMaxIdx));
      }
    }
  }

  let distFade = 1.0 - smoothstep(${BLD_SH_FADE[0].toFixed(1)}, ${BLD_SH_FADE[1].toFixed(1)}, distM);
  let sunHighFade = 1.0 - smoothstep(0.75, 0.85, sunDir.y);
  return 1.0 - occ * distFade * sunHighFade;
}

fn bakeBuildingContactAo(
  groundXZ: vec2<f32>,
  distM: f32,
  bldMeta: vec4<f32>,
) -> f32 {
  if (bldMeta.y < 0.5 || bldMeta.x <= 1.0 || distM > 450.0) {
    return 1.0;
  }
  let halfM = bldMeta.x;
  let invSpan = 1.0 / (2.0 * halfM);
  let uv0 = (groundXZ + vec2<f32>(halfM)) * invSpan;
  if (uv0.x <= 0.0 || uv0.x >= 1.0 || uv0.y <= 0.0 || uv0.y >= 1.0) {
    return 1.0;
  }
  let bldH0 = textureSampleLevel(bldHeightTex, linearSamp, uv0, 0.0).r;
  if (bldH0 > 0.5) {
    return 1.0;
  }

  let uvLo = vec2<f32>(0.0);
  let uvHi = vec2<f32>(1.0);
  let rNear = 5.5 * invSpan;
  let rFar = 11.0 * invSpan;

  let nE = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( rNear, 0.0), uvLo, uvHi), 0.0).r);
  let nW = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>(-rNear, 0.0), uvLo, uvHi), 0.0).r);
  let nS = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( 0.0, rNear), uvLo, uvHi), 0.0).r);
  let nN = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( 0.0,-rNear), uvLo, uvHi), 0.0).r);
  let nearOcc = (nE + nW + nS + nN) * 0.25;

  let fE = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( rFar, 0.0), uvLo, uvHi), 0.0).r);
  let fW = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>(-rFar, 0.0), uvLo, uvHi), 0.0).r);
  let fS = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( 0.0, rFar), uvLo, uvHi), 0.0).r);
  let fN = smoothstep(1.5, 16.0, textureSampleLevel(bldHeightTex, linearSamp, clamp(uv0 + vec2<f32>( 0.0,-rFar), uvLo, uvHi), 0.0).r);
  let farOcc = (fE + fW + fS + fN) * 0.25;

  let distFade = 1.0 - smoothstep(350.0, 450.0, distM);
  let aoDrop = (nearOcc * 0.34 + farOcc * 0.14) * distFade;
  return clamp(1.0 - aoDrop, 0.46, 1.0);
}

@fragment
fn fsMain(in: BakeVsOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(in.ndc.x, -in.ndc.y) * 0.5 + 0.5;
  let xz = terrainShadeXzOf(uv);
  let distM = length(xz);
  if (distM > 8000.0) {
    return vec4<f32>(1.0, 1.0, 1.0, 1.0);
  }
  let elevM = sampleDemElevM(xz);
  let sunDir = normalize(world.sun.xyz);

  var sunSh = sampleTerrainSunShadow(xz, elevM, sunDir, distM);
  if (sunSh > 0.001) {
    sunSh *= bakeBuildingSunShadow(xz, elevM, sunDir, distM, bakeBld.shadowMeta);
  }

  let nMacro = select(vec3<f32>(0.0, 1.0, 0.0), bakeMacroNormal(xz, distM), distM <= 6000.0);
  let skyOcc = sampleSkyHorizonOcc(xz, elevM, nMacro, distM, 0.0);
  let bldAo = bakeBuildingContactAo(xz, distM, bakeBld.shadowMeta);

  return vec4<f32>(sunSh, skyOcc, bldAo, 1.0);
}
`;

export class WebGpuTerrainShade {
  private pipeline: unknown = null;
  private readonly tex: MinimalGPUTexture;
  readonly view: unknown;
  private dirty = true;
  private lastSunX = NaN;
  private lastSunY = NaN;
  private lastSunZ = NaN;
  private lastShowBld = false;
  private lastInteracting = false;
  private disposed = false;

  constructor(device: MinimalGPUDevice, pipelineLayout: unknown) {
    const mod = device.createShaderModule({
      label: 'ForeScape.TerrainShadeBakeWGSL',
      code: TERRAIN_SHADE_BAKE_WGSL,
    });
    void createRenderPipelineAsyncSafe(device, {
      label: 'ForeScape.TerrainShadeBakePipeline',
      layout: pipelineLayout,
      vertex: { module: mod, entryPoint: 'vsMain' },
      fragment: {
        module: mod,
        entryPoint: 'fsMain',
        targets: [{ format: 'rgba8unorm' }],
      },
      primitive: { topology: 'triangle-list' },
    }).then((p) => {
      if (!this.disposed) {
        this.pipeline = p;
        this.dirty = true;
      }
    });
    this.tex = device.createTexture({
      label: 'ForeScape.TerrainShadeTex',
      size: [TERRAIN_SHADE_SIZE, TERRAIN_SHADE_SIZE, 1],
      format: 'rgba8unorm',
      usage: GPU_TEXTURE_USAGE.RENDER_ATTACHMENT | GPU_TEXTURE_USAGE.TEXTURE_BINDING | GPU_TEXTURE_USAGE.COPY_DST,
    });
    this.view = this.tex.createView();
    // 초기 미베이크 상태: A=0 으로 두어 첫 베이크 전에는 셰이더 폴백 사용
    const clearRow = new Uint8Array(256);
    device.queue.writeTexture({ texture: this.tex }, clearRow, { bytesPerRow: 256, rowsPerImage: 1 }, [1, 1, 1]);
  }

  /** DEM · 건물 · 교량이 바뀌었을 때 다음 프레임에 즉시 다시 굽도록 표시합니다. */
  invalidate(): void {
    this.dirty = true;
  }

  /**
   * 필요할 때만 1024×1024 지형 그림자·차폐 맵을 GPU에서 굽습니다.
   * - DEM/건물 변경 또는 `showBuildings` 토글: 즉시 갱신
   * - 태양 이동: 정지 시 0.015 rad(~0.86°), 스크럽/조작 중 0.035 rad(~2.0°) 양자화
   * - 조작 종료 직후 오차가 0.008 rad 이상 남으면 정밀 리베이크
   */
  encodeIfNeeded(
    encoder: MinimalGPUCommandEncoder,
    worldBindGroup: unknown,
    bldShadowBindGroup: unknown,
    sunDir: readonly [number, number, number],
    showBuildings: boolean,
    interacting: boolean,
  ): boolean {
    if (this.disposed || !this.pipeline) return false;
    const dot = Number.isFinite(this.lastSunX)
      ? Math.max(-1, Math.min(1, sunDir[0] * this.lastSunX + sunDir[1] * this.lastSunY + sunDir[2] * this.lastSunZ))
      : -1;
    const ang = Math.acos(dot);
    const settledFromInteract = this.lastInteracting && !interacting && ang > 0.008;
    const threshold = interacting ? 0.035 : 0.015;
    const needBake =
      this.dirty ||
      showBuildings !== this.lastShowBld ||
      ang > threshold ||
      settledFromInteract;
    this.lastInteracting = interacting;
    if (!needBake) return false;

    this.dirty = false;
    this.lastSunX = sunDir[0];
    this.lastSunY = sunDir[1];
    this.lastSunZ = sunDir[2];
    this.lastShowBld = showBuildings;

    const pass = encoder.beginRenderPass({
      label: 'ForeScape.TerrainShadeBakePass',
      colorAttachments: [
        {
          view: this.view,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 1, g: 1, b: 1, a: 1 },
        },
      ],
    });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, worldBindGroup);
    pass.setBindGroup(1, bldShadowBindGroup);
    pass.draw(3, 1, 0, 0);
    pass.end();
    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    try { this.tex.destroy(); } catch { /* ignore */ }
  }
}
