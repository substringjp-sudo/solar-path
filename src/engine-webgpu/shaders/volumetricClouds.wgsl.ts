/**
 * volumetricClouds.wgsl.ts — 순수 WebGPU 3층 볼류메트릭 구름 셰이더.
 *
 * - 저층(적운/층적운): 3D 레이마칭 + Beer-Powder 산란 + 이중 Henyey-Greenstein(전방 은빛 테두리 + 후방 확산) + 태양 방향 광학두께 적분
 * - 어디에 구름이 있는지(운량)는 앱과 같은 식으로 구운 **분포 지도**만 읽음(`cloudLane` · `cloudFarDens`, 앱 GLSL 을 자동으로 옮긴 CLOUD_DIST_READ). 여기에 분포 식을 따로 쓰지 말 것.
 * - 중·상층(고적운·고층운·권운·권층운): 얇은 층 행진(`marchLane`).
 *   물방울 층은 문턱 밀도 + 세포 무늬 + 깎기, 빙정 층은 문턱 없는 밀도 + 바람결(가장자리가 부드럽게 풀림)
 * - 표본 하나의 빛(해 · 확산 · 하늘 · 땅)은 앱과 같은 식(`cloudSampleLit` · `cloudFarLit`, customCloudLight.ts 를 자동으로 옮긴 CLOUD_LIGHT). 여기에 빛 식을 따로 쓰지 말 것.
 * - 선형 HDR 복사휘도(`rgb`)와 투과율(`a = T`)을 출력해 `L_out = L_cloud + T * L_sky`로 물리 합성
 */
import { PIPELINE_THRESHOLDS } from '../../engine/volumetric/pipelineThresholds';
import { AIR_HAZE_FIELDS, airHazeWgsl } from './airHaze.wgsl';
import { BRUNETON_COMMON_WGSL } from './brunetonCommon.wgsl';
import { airRegionWgsl } from './airRegion.wgsl';
import { CLOUD_DIST_READ, CLOUD_GROUND, CLOUD_LIGHT } from './cloudWeather.generated';

const NIGHT_W = PIPELINE_THRESHOLDS.sun.nightW;

/** 구름 그림자 지도의 자리 ↔ 땅 거리(m). 가까운 곳은 촘촘히(가운데 한 칸 약 23 m), 멀수록 성기게. 굽는 쪽과 읽는 쪽(worldCommon)이 함께 씀. */
export const CLOUD_SHADOW_N = 1024;
export const CLOUD_SHADOW_WARP_WGSL = /* wgsl */ `
const SHADOW_NEAR_M: f32 = 12000.0;
const SHADOW_BEND: f32 = 0.8154;   // 1 − 12 km / 65 km
fn shadowUvOf(xz: vec2<f32>) -> vec2<f32> { return xz / (SHADOW_NEAR_M + SHADOW_BEND * abs(xz)) * 0.5 + 0.5; }
fn shadowXzOf(uv: vec2<f32>) -> vec2<f32> { let u = uv * 2.0 - 1.0; return SHADOW_NEAR_M * u / (1.0 - SHADOW_BEND * abs(u)); }
// 높이가 다른 땅은 같은 햇빛 길을 따라 눈높이 평면으로 옮겨 읽음
fn shadowSunLean(sunDir: vec3<f32>) -> vec2<f32> { return sunDir.xz / max(sunDir.y, 0.045); }
`;

export const VOLUMETRIC_CLOUDS_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

${CLOUD_DIST_READ.wgsl}

${CLOUD_LIGHT.wgsl}

${CLOUD_GROUND.wgsl}

${CLOUD_SHADOW_WARP_WGSL}

const LANES: i32 = 3;
// 앱의 3D 무늬(3.3 km 마다 반복, 한 변에 큰 덩이 4개, cloudData.ts)의 덩이 크기 km
const SHAPE_KM: f32 = 0.833;   // 구운 3D 무늬의 반복은 3.33 km(좌표 * 0.25). 두 배로 늘리면 2차원 지도가 안 깎여 세로 기둥이 섬

// 중 · 상층 구름 한 층 (WebGpuCloudWeather.web.ts 의 WebGpuCloudLane)
struct CloudLane {
  // x: baseKm, y: topKm, z: sigmaPerKm, w: 날씨 타일 채널
  geom: vec4<f32>,
  // x: ice, y: mode, z: edge, w: densPow
  shape: vec4<f32>,
  // x: envBase, y: envTop, z: floor, w: wisp
  env: vec4<f32>,
  // 연직 소광 단면: x·exp(y·h) + z·h + w
  prof: vec4<f32>,
  // xy: 바람 방향(동, 북), zw: 이동(동, 북 km)
  wind: vec4<f32>,
  // x: 세포 세기, y: 세포 파장 km, z: erode, w: carve
  cell: vec4<f32>,
  // x: 하늘빛 가림 세기, y: 위층을 지난 직사광 몫, z: 땅 그림자용 기둥 두께(앱 farTauV)
  light: vec4<f32>,
};

struct CloudUniforms {
  // xyz: camRight (+X=East, +Y=Up, +Z=South), w: aspect
  camRight: vec4<f32>,
  // xyz: camUp, w: tanHalfFovY
  camUp: vec4<f32>,
  // xyz: camFwd, w: eyeAltitudeKm
  camFwd: vec4<f32>,
  // xyz: sunDir, w: sunAltRad
  sun: vec4<f32>,
  // xyz: moonDir, w: moonFraction
  moon: vec4<f32>,
  // x: lowCover (0..1), y: 구름 밑 공기에 남는 하늘빛 몫, z: 0 (0..1), w: highQuality (0/1)
  cover: vec4<f32>,
  // x: lowAltKm, y: 중·상층 나타남 비율(0..1), z: 구름 밑 공기 그늘(0..1), w: timeSec
  altTime: vec4<f32>,
  // x: windU (m/s East), y: windV (m/s North), z: 중·상층 층 수, w: 한 화소의 각(rad)
  wind: vec4<f32>,
  // x: 조각구름 3차원 확산광 배율, y: lowLane 활성(0/1), z: urbanGlow (0..1), w: hazeExt
  lifeParams: vec4<f32>,
  lowLane: CloudLane,
  lanes: array<CloudLane, 3>,
  // 흐린 날 채우기 덱(저 · 중층을 합친 한 층). x: baseKm, y: topKm, z: sigmaPerKm, w: 켬(0/1)
  waveGeom: vec4<f32>,
  // x: 무늬 한 변 m, y: 단면 밑면 m, z: 단면 두께 m, w: 밀려간 거리 km
  waveBox: vec4<f32>,
  // x: 문턱, y: 대류성, z: 가장자리 기울기, w: 덮은 비율
  waveP: vec4<f32>,
  // xy: 이동(동, 북 m), zw: 이동 방향
  waveDrift: vec4<f32>,
  // x: 하늘빛 가림 세기, y: 위층을 지난 직사광 몫, z: 땅 그림자용 기둥 두께
  waveLight: vec4<f32>,
  // 구름 아래 공기 그늘의 지역 분포(airRegion.wgsl)
  airOn: vec4<f32>,
  air: array<vec4<f32>, 8>,
  // 구름 아래 땅의 반사율(groundBounce.ts). ground0.x = 관측점, ground[k] = 방위 k × 45° 의 거리별 값
  ground0: vec4<f32>,
  ground: array<vec4<f32>, 8>,
${AIR_HAZE_FIELDS}
};

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var<uniform> cloud: CloudUniforms;
@group(0) @binding(2) var transmittanceTex: texture_2d<f32>;
@group(0) @binding(3) var scatteringTex: texture_3d<f32>;
@group(0) @binding(4) var singleMieTex: texture_3d<f32>;
@group(0) @binding(5) var irradianceTex: texture_2d<f32>;
@group(0) @binding(6) var linearSamp: sampler;
// 7..11: 분포 지도 조각(CLOUD_DIST_READ) — 값 · 무늬 타일 · 지도
@group(0) @binding(12) var waveTex: texture_3d<f32>;
// 13..14: 사전 베이크된 64³ 타일 가능 3D 노이즈 (R: fbm3+세부, G: waveNoise)
@group(0) @binding(13) var shape3dTex: texture_3d<f32>;
@group(0) @binding(14) var shape3dSamp: sampler;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) ndc: vec2<f32>,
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
  out.ndc = p;
  return out;
}

fn hash31(p: vec3<f32>) -> f32 {
  var q = fract(p * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

fn noise3(p: vec3<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let n000 = hash31(i + vec3<f32>(0.0, 0.0, 0.0));
  let n100 = hash31(i + vec3<f32>(1.0, 0.0, 0.0));
  let n010 = hash31(i + vec3<f32>(0.0, 1.0, 0.0));
  let n110 = hash31(i + vec3<f32>(1.0, 1.0, 0.0));
  let n001 = hash31(i + vec3<f32>(0.0, 0.0, 1.0));
  let n101 = hash31(i + vec3<f32>(1.0, 0.0, 1.0));
  let n011 = hash31(i + vec3<f32>(0.0, 1.0, 1.0));
  let n111 = hash31(i + vec3<f32>(1.0, 1.0, 1.0));
  let nx00 = mix(n000, n100, u.x);
  let nx10 = mix(n010, n110, u.x);
  let nx01 = mix(n001, n101, u.x);
  let nx11 = mix(n011, n111, u.x);
  let nxy0 = mix(nx00, nx10, u.y);
  let nxy1 = mix(nx01, nx11, u.y);
  return mix(nxy0, nxy1, u.z);
}

fn fbm3(p: vec3<f32>) -> f32 {
  var v = 0.0;
  var a = 0.52;
  var q = p;
  for (var i = 0; i < 4; i++) {
    v += a * noise3(q);
    q = q * 2.04 + vec3<f32>(13.1, 7.7, 19.3);
    a *= 0.48;
  }
  return v;
}

// 구형 대기 껍질(반지름 rShell)과 시선(관측자 r0, 방향 rd)의 교차 거리(km)
fn intersectShellKm(r0: f32, mu: f32, rShell: f32) -> f32 {
  let disc = r0 * r0 * (mu * mu - 1.0) + rShell * rShell;
  if (disc < 0.0) { return -1.0; }
  return max(-r0 * mu + sqrt(disc), 0.0);
}

// 눈(반지름 r0)에서 높이 altKm 의 구름까지 dKm 를 지나는 공기의 투과율.
// 표의 두 값을 나누는 식(getTransmittanceSegment)은 지평선 근처에서 파란 성분이 0 으로 잘려 있어 색 띠가 생김
// → 잘리지 않는 연직 광학두께의 차를 비스듬한 비율(거리 / 높이차)로 늘림.
fn airToCloud(r0: f32, altKm: f32, dKm: f32) -> vec3<f32> {
  let r1 = atm.radiiAndMieG.x + altKm;
  let dh = r1 - r0;
  if (dKm <= 0.02 || dh <= 0.02) { return vec3<f32>(1.0); }
  let t0 = max(getTransmittanceToTop(atm, transmittanceTex, linearSamp, r0, 1.0), vec3<f32>(1e-4));
  let t1 = max(getTransmittanceToTop(atm, transmittanceTex, linearSamp, r1, 1.0), vec3<f32>(1e-4));
  return pow(min(t0 / t1, vec3<f32>(1.0)), vec3<f32>(max(dKm / dh, 1.0)));
}

fn hgPhase(cosTheta: f32, g: f32) -> f32 {
  let g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(max(1.0 + g2 - 2.0 * g * cosTheta, 1e-4), 1.5));
}

fn dualLobePhase(cosTheta: f32) -> f32 {
  return mix(hgPhase(cosTheta, 0.72), hgPhase(cosTheta, -0.25), 0.28);
}

fn sampleLowDensity(pKm: vec3<f32>, baseKm: f32, topKm: f32, cover: f32, windOffset: vec2<f32>) -> f32 {
  let h = clamp((pKm.y - baseKm) / max(topKm - baseKm, 0.1), 0.0, 1.0);
  // 적운/층적운 수직 프로파일: 밑면 평탄, 상단 둥글게 감쇠
  let heightShape = smoothstep(0.0, 0.18, h) * (1.0 - smoothstep(0.62, 1.0, h));
  if (heightShape <= 0.001) { return 0.0; }

  let samplePos = vec3<f32>(
    (pKm.x + windOffset.x) * 0.24,
    pKm.y * 0.55,
    (pKm.z + windOffset.y) * 0.24,
  );
  let shaped = textureSampleLevel(shape3dTex, shape3dSamp, samplePos * 0.25, 0.0).r;

  let threshold = mix(0.82, 0.24, pow(clamp(cover, 0.0, 1.0), 0.78));
  let d = clamp((shaped - threshold) / max(1.0 - threshold, 0.08), 0.0, 1.0);
  return d * heightShape;
}

// ───── 중 · 상층 (WebGL2 엔진 customCloudRaymarch1·2·3 의 밀도 · 빛 식) ─────

// 잡음 타일(A, 평균 0.5 · 표준편차 0.16)을 −1..1 로
fn tileNoise(uv: vec2<f32>, lod: f32) -> f32 {
  return clamp((textureSampleLevel(dm_tNoiseTile, dm_tNoiseTile_s, uv, lod).a - 0.5) / 0.30, -1.0, 1.0);
}

// x: 정규화 밀도(0..1 × 연직 단면), y: 그 기둥의 평균 밀도(위쪽 두께를 어림할 때). pKm = (동, 북), hf = 층 안 높이 0..1, detail = 결 · 깎기까지
fn laneDensity(L: CloudLane, pKm: vec2<f32>, hf: f32, footM: f32, detail: bool) -> vec2<f32> {
  let m = cloudLane(pKm * 1000.0, hf, i32(L.geom.w), footM, select(0.0, 1.0, detail));
  var cov = m.x;
  if (cov <= 1e-4) { return vec2<f32>(0.0); }
  let diff = m.y;
  let ice = L.shape.x;
  let soft = smoothstep(0.45, 0.85, ice);
  let pd = pKm + L.wind.zw;
  let nLod = max(0.0, log2(max(footM, 1.0) / 7.8));

  // 큰 결(약 1.5 km) — 층 가운데 높이와 두께를 자리마다 다르게
  var gTn = 0.0;
  if (detail) {
    gTn = tileNoise(pd * 0.17 + vec2<f32>(hf * 0.21, 0.31), max(0.0, nLod - 1.6)) * 1.2;
  }
  let floorW = smoothstep(0.05, 0.25, L.env.z);
  let core = clamp(L.env.x * 1.08 + (1.0 - cov) * 0.28 + 0.18 * diff + 0.10 * gTn, 0.16, 0.72);
  let coreElev = mix(exp(-6.5 * (hf - core) * (hf - core)), 1.0, floorW * 0.85);
  let floorMask = max(smoothstep(0.18, 0.68, cov), smoothstep(0.004, 0.12, cov) * floorW);
  cov = mix(cov, mix(L.env.z, 1.0, cov), floorMask * coreElev);

  let ramp = smoothstep(0.0, max(L.env.x, 1e-4), hf);
  let dome = ramp * pow(max(1.0 - hf, 1e-4), max(L.env.y, 0.05));
  let center = clamp(0.50 + 0.24 * diff + 0.12 * gTn, 0.20, 0.80);
  let span = max(mix(0.20, 0.28, floorW) + 0.30 * cov, 0.16);
  let lensD = clamp(abs(hf - center) / span, 1e-4, 1.0);
  let lens = clamp(1.0 - pow(lensD, mix(0.80, 1.75, floorW)) + 0.10 * gTn * (1.0 - cov * 0.5), 0.0, 1.0);
  let up = clamp((hf - core) / max(1.0 - core, 1e-3), 0.0, 1.0);
  let dn = clamp((core - hf) / max(core, 1e-3), 0.0, 1.0);
  let wedge = clamp(1.0 - max(pow(max(up, 1e-4), 0.78), pow(max(dn, 1e-4), 0.86) * 0.96) + 0.12 * gTn * (1.0 - cov * 0.45), 0.0, 1.0);
  let domeL = ramp * wedge;
  let hs = mix(mix(dome, lens, clamp(L.shape.y, 0.0, 1.0)), domeL, clamp(L.shape.y - 1.0, 0.0, 1.0));

  let col = clamp(cov * max(L.shape.z, 1.0), 0.0, 1.0) * pow(cov, L.shape.w) * smoothstep(0.0, 2.0 / 255.0, cov);
  let sdWater = (cov - (1.0 - hs)) * max(L.shape.z, 1.0);
  let sdIce = cov * hs * clamp(L.shape.z, 0.35, 1.2);
  var dens = clamp(mix(sdWater, sdIce, soft), 0.0, 1.0)
           * pow(cov, L.shape.w) * smoothstep(0.0, 2.0 / 255.0, cov) * m.z;
  if (dens <= 1e-3) { return vec2<f32>(0.0); }

  if (!detail) { dens = cloudSunCarve(dens, hf, mix(L.geom.x, L.geom.y, hf) * 1000.0, i32(L.geom.w)); }
  if (detail) {
    // 층 두께 방향으로 자리를 밀어 읽어 2D 타일을 입체 잡음처럼 씀
    let hKm = hf * (L.geom.y - L.geom.x);
    var shapeN = 0.5;
    if (ice < 0.5) {
      let n1 = tileNoise(pd * 0.62 + vec2<f32>(hKm * 0.9, -hKm * 0.7), nLod + 0.3);
      let n2 = tileNoise(vec2<f32>(pd.y, -pd.x) * 0.83 + vec2<f32>(-hKm * 0.8, hKm * 1.1), nLod + 0.7);
      shapeN = clamp(0.5 + 0.38 * (n1 + n2), 0.0, 1.0);
    }
    let wisp = clamp(L.env.w, 0.0, 1.0);
    if (wisp > 0.02) {
      // 바람 방향으로 11배 늘인 결 — 굽이는 긴 파장 잡음
      let gA = dot(pd, L.wind.xy);
      let gC = dot(pd, vec2<f32>(-L.wind.y, L.wind.x));
      let highW = smoothstep(5.2, 8.2, L.geom.x);
      let bend = tileNoise(vec2<f32>(gA, gC) * 0.021 + vec2<f32>(hf * 0.05, 0.4), 0.0);
      let across = (gC + bend * mix(0.62 + 0.52 * highW, 0.42, ice)) * 0.27;
      let s1 = tileNoise(vec2<f32>(gA * 0.27 / (6.0 + 5.0 * highW), across + hKm * 0.22), nLod - 0.9);
      let ridge = pow(max(1.0 - abs(s1), 1e-4), 1.42);
      let silky = 0.28 + 0.72 * smoothstep(-0.70, 0.80, s1);
      let feather = pow(smoothstep(-0.15, 0.82, s1), 1.35);
      let featherW = smoothstep(0.32, 0.78, hf) * smoothstep(0.18, 0.62, dens);
      let iceWisp = mix(silky, 0.48 * silky + 0.52 * feather, featherW);
      shapeN = mix(shapeN, clamp(mix(0.68, 0.90, ice) * mix(ridge, iceWisp, ice) + mix(0.32, 0.10, ice) * shapeN, 0.0, 1.0), wisp);
    }
    let fade = max(
      mix(1.0 - smoothstep(400.0, 2200.0, footM), 1.0 - smoothstep(8000.0, 45000.0, footM), wisp),
      0.52 * (1.0 - smoothstep(12000.0, 65000.0, footM)),
    );
    let raw = dens;
    // 빙정은 결이 눈에 보이도록 세기 하한
    dens *= clamp(1.0 + max(L.cell.z, 0.62 * ice) * fade * (2.0 * shapeN - 1.0), 0.0, 2.0);
    let rim = smoothstep(0.01, 0.14, raw) * (1.0 - smoothstep(0.32, 0.78, raw));
    let carve = max(L.cell.w, 0.34 * rim) * (1.0 - smoothstep(4500.0, 22000.0, footM)) * (1.0 - ice);
    if (carve > 0.01) {
      let vertEdge = (1.0 - smoothstep(0.0, 0.38, hf)) * 0.98 + smoothstep(0.34, 0.98, hf) * 1.15;
      let lo = carve * (0.82 + 0.48 * vertEdge) * pow(max(1.0 - shapeN, 1e-4), 1.12);
      dens *= smoothstep(lo * 0.28, lo * 0.94 + 1e-3, dens);
    }
  }
  return vec2<f32>(dens * max(0.0, L.prof.x * exp(L.prof.y * hf) + L.prof.z * hf + L.prof.w), col);
}

// 고정 화면 잡음(IGN) — 프레임마다 바뀌지 않아 지글거리지 않음
fn ign(p: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

// 분포 지도의 운량 안에서 3D fbm3 입체 덩어리/침식 유지
fn sampleLowWeatherDensity(
  L: CloudLane,
  p: vec3<f32>,
  baseKm: f32,
  topKm: f32,
  footM: f32,
  detail: bool,
) -> vec2<f32> {
  let thick = max(topKm - baseKm, 0.1);
  let hf = clamp((p.y - baseKm) / thick, 0.0, 1.0);
  if (hf <= 0.001 || hf >= 0.999) { return vec2<f32>(0.0); }

  let pKm = vec2<f32>(p.x, -p.z);
  let m = cloudLane(pKm * 1000.0, hf, i32(L.geom.w), footM, select(0.0, 1.0, detail));
  var cov = m.x;
  if (cov <= 1e-4) { return vec2<f32>(0.0); }
  let diff = m.y;
  let pd = pKm + L.wind.zw;

  let floorW = smoothstep(0.05, 0.25, L.env.z);
  let core = clamp(L.env.x * 1.08 + (1.0 - cov) * 0.28 + 0.18 * diff, 0.16, 0.72);
  let coreElev = mix(exp(-6.5 * (hf - core) * (hf - core)), 1.0, floorW * 0.85);
  let floorMask = max(smoothstep(0.18, 0.68, cov), smoothstep(0.004, 0.12, cov) * floorW);
  cov = mix(cov, mix(L.env.z, 1.0, cov), floorMask * coreElev);

  // 적운/층적운 연직 프로파일: 평탄 밑면 + 둥근/쐐기 상단
  let ramp = smoothstep(0.0, max(L.env.x, 1e-4), hf);
  let dome = ramp * pow(max(1.0 - hf, 1e-4), max(L.env.y, 0.05));
  let center = clamp(0.50 + 0.24 * diff, 0.20, 0.80);
  let span = max(mix(0.20, 0.28, floorW) + 0.30 * cov, 0.16);
  let lensD = clamp(abs(hf - center) / span, 1e-4, 1.0);
  let lens = clamp(1.0 - pow(lensD, mix(0.80, 1.75, floorW)), 0.0, 1.0);
  let up = clamp((hf - core) / max(1.0 - core, 1e-3), 0.0, 1.0);
  let dn = clamp((core - hf) / max(core, 1e-3), 0.0, 1.0);
  let wedge = clamp(1.0 - max(pow(max(up, 1e-4), 0.78), pow(max(dn, 1e-4), 0.86) * 0.96), 0.0, 1.0);
  let domeL = ramp * wedge;
  let hs = mix(mix(dome, lens, clamp(L.shape.y, 0.0, 1.0)), domeL, clamp(L.shape.y - 1.0, 0.0, 1.0));

  let col = clamp(cov * max(L.shape.z, 1.0), 0.0, 1.0) * pow(cov, L.shape.w) * smoothstep(0.0, 2.0 / 255.0, cov);
  let sd = (cov - (1.0 - hs)) * max(L.shape.z, 1.0);
  var dens = clamp(sd, 0.0, 1.0) * pow(cov, L.shape.w) * smoothstep(0.0, 2.0 / 255.0, cov) * m.z;
  if (dens <= 1e-3) { return vec2<f32>(0.0); }

  // 해 쪽 표본은 잡음의 평균으로(앱 evalSunDensity 와 같음)
  if (!detail) {
    return vec2<f32>(cloudSunCarve(dens, hf, p.y * 1000.0, i32(L.geom.w)) * max(0.0, L.prof.x * exp(L.prof.y * hf) + L.prof.z * hf + L.prof.w), col);
  }
  // 가장자리 침식 · 깎기는 앱과 같은 식, 3D 잡음은 사전 베이크된 64³ 텍스처 1회 읽기 (기존 40회 해시 대체)
  let samplePos = vec3<f32>(pd.x, p.y, -pd.y) / SHAPE_KM;
  let shaped = textureSampleLevel(shape3dTex, shape3dSamp, samplePos * 0.25, 0.0).r;
  dens = cloudViewCarve(dens, hf, p.y * 1000.0, footM, clamp(0.5 + (shaped - 0.48) * 2.2, 0.0, 1.0), i32(L.geom.w));
  if (dens <= 1e-3) { return vec2<f32>(0.0); }

  return vec2<f32>(dens * max(0.0, L.prof.x * exp(L.prof.y * hf) + L.prof.z * hf + L.prof.w), col);
}

fn computeUrbanSkyGlow(rdY: f32, urbanW: f32, hazeExt: f32) -> vec3<f32> {
  if (urbanW <= 0.001 || rdY <= -0.04) { return vec3<f32>(0.0); }
  let el = max(rdY, 0.0);
  let aboveHor = smoothstep(-0.04, 0.015, rdY);
  let hazeBoost = 1.0 + clamp(hazeExt * 1.4, 0.0, 1.6);
  let domeProf = exp(-el * 6.5) + 0.08 * exp(-el * 1.8);
  return vec3<f32>(1.00, 0.62, 0.34) * (0.0016 * urbanW * hazeBoost * domeProf * aboveHor);
}

fn computeCityBounce(baseKm: f32, distKm: f32, hNorm: f32, tauBelow: f32, urbanW: f32, hazeExt: f32) -> vec3<f32> {
  if (urbanW <= 0.001) { return vec3<f32>(0.0); }
  let hazeBoost = 1.0 + clamp(hazeExt * 1.2, 0.0, 1.4);
  let altFalloff = exp(-max(baseKm - 0.5, 0.0) * 0.32);
  let distFalloff = exp(-max(distKm, 0.0) * 0.016);
  let bellyMask = (1.0 - smoothstep(0.0, 0.85, hNorm)) * exp(-0.28 * max(tauBelow, 0.0));
  return vec3<f32>(1.00, 0.58, 0.28) * (0.0018 * urbanW * hazeBoost * altFalloff * distFalloff * bellyMask);
}

struct LaneRay {
  rd: vec3<f32>,
  sunDir: vec3<f32>,
  eyeKm: f32,
  r0: f32,
  mu: f32,
  muS: f32,
  nu: f32,
  jitter: f32,
  highQ: bool,
  nightAmb: vec3<f32>,
  // 눈 자리의 산란 표 값(레일리+다중 · 미) 과 밤 공기빛
  scatR: vec3<f32>,
  scatM: vec3<f32>,
  nightAir: vec3<f32>,
  urbanW: f32,
  hazeExt: f32,
  // 앞층들이 이미 가린 광학두께
  viewTau: f32,
  // 이 방위의 땅 반사율(cloudGroundSteps)
  groundSt: vec4<f32>,
};

struct SunAt { irr: vec3<f32>, mu: f32, vis: f32 };

fn sunIrrAt(r: f32, mu: f32) -> vec3<f32> {
  return atm.solarAndRadius.xyz * getTransmittanceToTop(atm, transmittanceTex, linearSamp, clampRadius(atm, r), clampCosine(mu)) * atm.sunRadToLum.xyz;
}

// 그 자리에서 본 해: 구면이라 먼 구름일수록 해 높이가 다르고, 높은 구름은 지평선 아래의 해도 받음(앱과 같은 규칙)
fn sunAt(R: LaneRay, t: f32, hKm: f32, base: vec3<f32>) -> SunAt {
  var o: SunAt;
  let botR = atm.radiiAndMieG.x;
  o.mu = R.muS;
  if (R.muS < 0.28) { o.mu = dot(normalize(vec3<f32>(R.rd.x * t, R.r0 + R.rd.y * t, R.rd.z * t)), R.sunDir); }
  let hor = -sqrt(max(0.0, 2.0 * max(hKm, 0.0) / botR));
  o.vis = smoothstep(hor - 0.009, hor + 0.009, o.mu);
  o.irr = base * o.vis;
  if (R.muS < 0.28 && o.vis > 0.001) { o.irr = sunIrrAt(botR + max(hKm, 0.0), o.mu) * o.vis; }
  return o;
}

// 해 쪽 걸음 배치(앱 marchSunOpticalDepth): 첫 걸음 24 m 대에서 등비로 늘려 층 꼭대기까지. x: 첫 걸음 km, y: 비율
fn sunSteps(topKm: f32, hKm: f32, muSun: f32, n: f32) -> vec2<f32> {
  let dTop = clamp((topKm - hKm) / max(muSun, 0.16), 0.08, 4.2);
  let ratio = max(1.85, pow(dTop / 0.024, 1.0 / (n - 1.0)));
  return vec2<f32>(dTop * (ratio - 1.0) / max(pow(ratio, n) - 1.0, 1e-4), ratio);
}

// 위에 있는 층이 해를 가리는 두께. x: 광학두께, y: 위층이 있음(0/1)
fn upperShade(R: LaneRay, pKm: vec2<f32>, hKm: f32, topKm: f32) -> vec2<f32> {
  var o = vec2<f32>(0.0);
  if (R.muS <= -0.05) { return o; }
  for (var i = 0; i < i32(cloud.wind.z); i++) {
    let U = cloud.lanes[i].geom;
    if (U.x <= topKm + 0.03) { continue; }
    o.y = 1.0;
    let d = clamp((0.5 * (U.x + U.y) - hKm) / max(R.muS, 0.06), 0.06, 48.0);
    let path = (U.y - U.x) * 1000.0 / max(R.muS, 0.22);
    o.x += cloudShadeDens((pKm + vec2<f32>(R.sunDir.x, -R.sunDir.z) * d) * 1000.0, i32(U.w), path) * path;
  }
  return o;
}

struct Phases { a: vec4<f32>, b: vec4<f32> };
fn phasesOf(nu: f32, ice: f32) -> Phases {
  return Phases(
    vec4<f32>(cloudPhase(nu, 1.0, ice), cloudPhase(nu, 0.5, ice), cloudPhase(nu, 0.25, ice), cloudPhase(nu, 0.125, ice)),
    vec4<f32>(cloudPhase(nu, 0.0625, ice), cloudPhase(nu, 0.03125, ice), cloudPhase(nu, 0.015625, ice), cloudPhase(nu, 0.0078125, ice)),
  );
}

fn lightScales(R: LaneRay, dKm: f32) -> vec3<f32> { return vec3<f32>(cloud.lifeParams.x, 1.0, cloudGroundAlb(R.groundSt, cloud.ground0.x, dKm * length(R.rd.xz))); }

// 보통 층의 표본 하나. dens = 밀도 함수의 (밀도, 기둥 밀도), sunTau = 자기 층의 해 쪽 두께
fn laneLit(L: CloudLane, R: LaneRay, sun: SunAt, sky2pi: vec3<f32>, ph: Phases, dens: vec2<f32>, hf: f32, pKm: vec2<f32>, hKm: f32, t: f32, sunTauOwn: f32, viewTau: f32) -> vec3<f32> {
  let up = upperShade(R, pKm, hKm, L.geom.y);
  let beam = L.light.y;
  let hC = clamp(hf, 0.0, 0.96);
  // 앱의 cDepth: 기둥 밀도 × 위로 남은 두께(하늘빛 가림 · 확산장의 위쪽 두께)
  let cDepth = clamp(0.95 * dens.y * max((1.0 - hf) * 0.72, 0.0) * (L.geom.y - L.geom.x) * L.geom.z * 0.25, 0.0, 1.0);
  let tauAbove = cDepth * 4.0;
  let tauTotal = tauAbove / max(1.0 - hC, 0.12);
  let lit = cloudSampleLit(sun.irr, sky2pi, sun.mu, R.rd.y, R.nu, smoothstep(0.05, 0.85, R.nu), ph.a, ph.b,
    clamp(sunTauOwn + up.x, 0.0, 64.0), viewTau, tauAbove, tauTotal, hC, dens.x * L.geom.z * 0.001, L.shape.x, L.light.x, cDepth, beam, mix(beam, mix(beam, 1.0, 0.72), up.y), 1.0, 0.0, lightScales(R, t));
  return lit + computeCityBounce(L.geom.x, t, hf, tauAbove * hC / max(1.0 - hC, 0.12), R.urbanW, R.hazeExt);
}

// 눈 ~ 구름 사이 공기가 더하는 빛(앱 computeBrunetonAerial): 두 자리 산란 표의 차이 × 구름 밑 공기 그늘
${airRegionWgsl('cloud', 'vec2<f32>(cloud.altTime.z, cloud.cover.y)')}
${airHazeWgsl('cloud')}
struct Air { trans: vec3<f32>, light: vec3<f32> };
fn airOf(R: LaneRay, altKm: f32, dKm: f32) -> Air {
  var o: Air;
  let d = min(dKm, 120.0);
  let rH = clampRadius(atm, atm.radiiAndMieG.x + altKm);
  let hit = vec3<f32>(R.rd.x * d, R.r0 + R.mu * d, R.rd.z * d);
  let muH = clampCosine((R.r0 * R.mu + d) / length(hit));
  let muSH = clampCosine(dot(normalize(hit), R.sunDir));
  o.trans = airToCloud(R.r0, altKm, d);
  let inR = max(vec3<f32>(0.0), R.scatR - o.trans * sampleScattering3D(atm, scatteringTex, linearSamp, rH, muH, muSH, R.nu, false));
  let inM = max(vec3<f32>(0.0), R.scatM - o.trans * sampleScattering3D(atm, singleMieTex, linearSamp, rH, muH, muSH, R.nu, false));
  let air = regionalAir(R.rd, 0.0, d);
  let topT = getTransmittanceToTop(atm, transmittanceTex, linearSamp, R.r0, R.mu);
  let inFrac = clamp((vec3<f32>(1.0) - o.trans) / max(vec3<f32>(1.0) - topT, vec3<f32>(1e-3)), vec3<f32>(0.0), vec3<f32>(1.0));
  o.light = (inR * rayleighPhase(R.nu) + inM * miePhase(0.8, R.nu)) * atm.skyRadToLum.xyz * mix(1.0, air.y, air.x) + R.nightAir * inFrac;
  let zE = R.r0 - atm.radiiAndMieG.x;
  let haze = airHaze(R.rd, R.sunDir, R.r0, zE, hazePathUp(zE, R.rd.y, altKm), air, hazeNightE(cloud.sun.w, cloud.moon.y, cloud.moon.w), 1.0);
  o.trans *= haze.trans;
  o.light = o.light * haze.trans + haze.light;
  return o;
}

// 한 층을 걸어 (빛, 투과율) 을 돌려줌
fn marchLane(L: CloudLane, R: LaneRay) -> vec4<f32> {
  let clear = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  let botR = atm.radiiAndMieG.x;
  let baseKm = L.geom.x;
  let thick = max(L.geom.y - baseKm, 0.05);
  if (R.eyeKm > baseKm - 0.02) { return clear; }
  let d0 = intersectShellKm(R.r0, R.mu, botR + baseKm);
  let d1 = intersectShellKm(R.r0, R.mu, botR + L.geom.y);
  let ice = L.shape.x;
  let farKm = mix(190.0, 300.0, ice);
  if (d0 <= 0.0 || d1 <= d0 || d0 > farKm) { return clear; }

  let span = d1 - d0;
  let want = span / (thick * 0.30) + select(4.0, 6.0, R.highQ);
  // 두꺼운 층(비구름 · 고층운)도 지도의 또렷한 가장자리를 건너뛰지 않게
  let fine = min(span / select(0.24, 0.14, R.highQ), select(20.0, 40.0, R.highQ)) * step(0.8, thick);
  let steps = i32(max(fine, clamp(want, mix(select(8.0, 12.0, R.highQ), select(5.0, 7.0, R.highQ), ice), mix(select(10.0, 16.0, R.highQ), select(6.0, 8.0, R.highQ), ice))));
  let dt = span / f32(steps);
  let mid = d0 + span * 0.5;
  // 구면에서 층을 가로지르는 기울기
  let muLocal = max((R.r0 * R.mu + mid) / (botR + baseKm + thick * 0.5), 0.02);
  let pixM = mid * 1000.0 * cloud.wind.w;
  let footM = max(pixM / sqrt(muLocal), dt * 1000.0 * sqrt(max(1.0 - muLocal * muLocal, 0.0)) * 0.22);

  let rMid = clampRadius(atm, botR + baseKm + thick * 0.5);
  let sunBase = sunIrrAt(rMid, R.muS);
  let sky2pi = (sampleIrradiance2D(atm, irradianceTex, linearSamp, rMid, R.muS) * atm.skyRadToLum.xyz + R.nightAmb) * (2.0 * PI);
  let ph = phasesOf(R.nu, ice);
  let sigma = L.geom.z;

  var light = vec3<f32>(0.0);
  var trans = 1.0;
  var stepIdx = 0;
  var wasEmpty = false;
  var didSkip = false;
  let allowSkip = steps > 10;
  for (var iter = 0; iter < 44; iter++) {
    if (stepIdx >= steps || trans < 0.015) { break; }
    let t = d0 + (f32(stepIdx) + mix(0.5, R.jitter, select(0.5, 1.0, thick >= 0.8))) * dt;
    let h = R.eyeKm + R.rd.y * t + t * t * (1.0 - R.rd.y * R.rd.y) / (2.0 * botR);
    let hf = clamp((h - baseKm) / thick, 0.0, 1.0);
    let pKm = vec2<f32>(R.rd.x, -R.rd.z) * t;
    let dens = laneDensity(L, pKm, hf, footM, true);
    if (dens.x <= 1e-3) {
      let doSkip = allowSkip && wasEmpty && stepIdx + 2 < steps;
      stepIdx += select(1, 2, doSkip);
      didSkip = doSkip;
      wasEmpty = true;
      continue;
    }
    if (didSkip) {
      stepIdx -= 1;
      didSkip = false;
      wasEmpty = false;
      continue;
    }
    wasEmpty = false;
    stepIdx += 1;
    let ext = dens.x * sigma;
    let sun = sunAt(R, t, h, sunBase);

    // 해 쪽 광학두께: 얇은 빙정이나 해가 진 자리는 닫힌 식
    var sunTau = ext * (1.0 - hf) * thick * 0.45 / max(R.muS, 0.18);
    if (sun.vis > 0.001 && (ice <= 0.7 || ext * dt >= 0.025)) {
      let n = select(4, 2, ice > 0.7 && ext * dt < 0.06);
      let sp = sunSteps(L.geom.y, h, R.muS, f32(n));
      var len = sp.x;
      var at = 0.0;
      sunTau = 0.0;
      for (var s = 0; s < n; s++) {
        let q = at + len * (0.25 + 0.5 * R.jitter);
        let shf = hf + R.sunDir.y * q / thick;
        if (shf >= 0.0 && shf <= 1.0) {
          sunTau += laneDensity(L, pKm + vec2<f32>(R.sunDir.x, -R.sunDir.z) * q, shf, select(max(footM, len * 1000.0), 0.0, s == 0), false).x * sigma * len;
        }
        if (sunTau > 32.0) { break; }
        at += len;
        len *= sp.y;
      }
    }
    let lit = laneLit(L, R, sun, sky2pi, ph, dens, hf, pKm, h, t, sunTau, R.viewTau - log(max(trans, 1e-4)));

    let st = exp(-ext * dt);
    light += trans * lit * (1.0 - st);
    trans *= st;
  }

  let alpha = 1.0 - trans;
  if (alpha < 0.002) { return clear; }
  // 공중 원근: 구름까지의 투과율과, 그 구간에서 더해진 하늘빛(전체 하늘빛의 비율)
  let air = airOf(R, baseKm, d0);
  let farFade = 1.0 - smoothstep(farKm * 0.6, farKm, d0);
  let k = farFade * cloud.altTime.y;
  return vec4<f32>((light * air.trans + air.light * alpha) * k, 1.0 - alpha * k);
}

// 무늬 잡음(−1.5..1.5) — 사전 베이크된 64³ 3D 텍스처 G 채널 1회 읽기 (기존 noise3 8회 해시 대체)
fn waveNoise(p: vec3<f32>) -> f32 {
  return clamp((textureSampleLevel(shape3dTex, shape3dSamp, p * 0.5, 0.0).g - 0.5) / 0.30, -1.5, 1.5);
}

// 채우기 덱 밀도(customCloudRaymarch2 의 lane0Wave 와 같은 식). x: 밀도, y: 덮임 0..1, z: 단면 안 높이 0..1
// det: 잔무늬 몫 0..1(먼 곳은 0 = 평균값으로 깎음), 음수면 깎지 않음(해 쪽 표본)
fn waveDensity(pM: vec2<f32>, altKm: f32, det: f32) -> vec3<f32> {
  let hf = (altKm - cloud.waveGeom.x) / max(cloud.waveGeom.y - cloud.waveGeom.x, 0.05);
  if (hf <= 0.0 || hf >= 1.0) { return vec3<f32>(0.0); }
  let altM = altKm * 1000.0;
  let d0 = cloud.waveBox.w;
  let wxy = pM + cloud.waveDrift.xy + cloud.waveDrift.zw * ((hf - 0.5) * 520.0);
  let wv = textureSampleLevel(waveTex, dm_tNoiseTile_s, vec3<f32>(wxy / cloud.waveBox.x + 0.5, hf), 0.0).r;
  var ws = wv - cloud.waveP.x;
  if (det > 0.01 && abs(ws) < 1.8) {
    let q1 = vec3<f32>(wxy.x, altM * 1.15, wxy.y) * 0.00038 + vec3<f32>(d0 * 0.055, 0.0, -d0 * 0.041);
    let r2 = (textureSampleLevel(dm_tNoiseTile, dm_tNoiseTile_s, wxy * 0.00042 + vec2<f32>(d0 * 0.028, -d0 * 0.022), 0.0).a - 0.5) * 2.0;
    let r3 = waveNoise(q1 * 2.35 + vec3<f32>(0.37, 0.61, 0.23));
    ws += det * (0.42 * waveNoise(q1) + 0.26 * r2 + 0.20 * r3) / max(sqrt(max(cloud.waveP.z, 1.0)), 1.0) * exp(-ws * ws * 1.15);
  }
  let hb = clamp((altM - cloud.waveBox.y) / cloud.waveBox.z, 0.0, 1.0);
  let prof = 0.25 + 0.75 * pow(max(hb, 1e-4), 0.6667) * step(1e-4, hb);
  var wc = clamp(cloud.waveP.z * ws, 0.0, 1.0);
  if (det >= 0.0 && wc > 0.001 && wc < 0.999) {
    var grain = 0.5;
    if (det > 0.01) {
      let shN = clamp(0.5 + 0.654 * waveNoise(vec3<f32>(wxy.x, altM * 1.15, wxy.y) * 0.00022 + vec3<f32>(d0 * 0.032, 0.0, d0 * 0.024)), 0.0, 1.0);
      let fine = textureSampleLevel(dm_tNoiseTile, dm_tNoiseTile_s, wxy * 0.00032 + vec2<f32>(d0 * 0.018, -d0 * 0.013), 0.0).a;
      grain = mix(0.5, mix(shN, fine, 0.38), det);
    }
    let carve = (1.0 - grain) * mix(clamp(cloud.waveP.z * 0.26, 0.24, 0.56), 1.0, cloud.waveP.y);
    wc = clamp((wc - carve) / max(1.0 - carve, 0.15), 0.0, 1.0);
  }
  return vec3<f32>(prof * wc * (1.0 + 0.3 * (1.0 - cloud.waveP.y) * tanh(clamp(wv, -4.0, 4.0))), wc, hb);
}

// 채우기 덱을 걸어 (빛, 투과율). 불투명해지기까지의 앞 8 km 를 고르게, 뒤는 점점 성기게.
fn marchWave(R: LaneRay) -> vec4<f32> {
  let clear = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  let botR = atm.radiiAndMieG.x;
  let baseKm = cloud.waveGeom.x;
  let topKm = cloud.waveGeom.y;
  if (R.eyeKm > topKm - 0.02) { return clear; }
  let d0 = select(intersectShellKm(R.r0, R.mu, botR + baseKm), 0.0, R.eyeKm >= baseKm);
  let d1 = intersectShellKm(R.r0, R.mu, botR + topKm);
  let farKm = 300.0;
  if (d1 <= d0 || d0 > farKm) { return clear; }
  let thick = max(topKm - baseKm, 0.05);
  let span = d1 - d0;
  let steps = select(20, 32, R.highQ);
  let nearKm = min(span, 8.0);
  let sigma = cloud.waveGeom.z;
  let profThickKm = cloud.waveBox.z * 0.001;

  let rBase = clampRadius(atm, botR + baseKm + thick * 0.5);
  let sunBase = sunIrrAt(rBase, R.muS);
  let sky2pi = (sampleIrradiance2D(atm, irradianceTex, linearSamp, rBase, R.muS) * atm.skyRadToLum.xyz + R.nightAmb) * (2.0 * PI);
  let ph = phasesOf(R.nu, 0.0);
  let sunH = vec2<f32>(R.sunDir.x, -R.sunDir.z);
  let beam = cloud.waveLight.y;

  var light = vec3<f32>(0.0);
  var trans = 1.0;
  for (var i = 0; i < 32; i++) {
    if (i >= steps || trans < 0.015) { break; }
    let a = f32(i) / f32(steps);
    let b = f32(i + 1) / f32(steps);
    let dt = nearKm * (b - a) + (span - nearKm) * (b * b * b - a * a * a);
    let t = d0 + nearKm * a + (span - nearKm) * a * a * a + dt * mix(0.5, R.jitter, 0.35);
    let h = R.eyeKm + R.rd.y * t + t * t * (1.0 - R.rd.y * R.rd.y) / (2.0 * botR);
    let pM = vec2<f32>(R.rd.x, -R.rd.z) * (t * 1000.0);
    let w = waveDensity(pM, h, 1.0 - smoothstep(0.15, 0.9, dt));
    if (w.x <= 1e-3) { continue; }
    let ext = w.x * sigma;
    let sun = sunAt(R, t, h, sunBase);
    var sunTau = ext * max(topKm - h, 0.0) * 0.45 / max(R.muS, 0.18);
    if (sun.vis > 0.001) {
      let sp = sunSteps(topKm, h, R.muS, 4.0);
      var len = sp.x;
      var at = 0.0;
      sunTau = 0.0;
      for (var s = 0; s < 4; s++) {
        let q = at + len * (0.25 + 0.5 * R.jitter);
        sunTau += waveDensity(pM + sunH * (q * 1000.0), h + R.sunDir.y * q, -1.0).x * sigma * len;
        if (sunTau > 32.0) { break; }
        at += len;
        len *= sp.y;
      }
    }
    let up = upperShade(R, pM * 0.001, h, topKm);
    let hC = clamp(w.z, 0.0, 0.96);
    let cDepth = w.y * (1.0 - w.z);
    let tauAbove = cDepth * profThickKm * sigma;
    let lit = cloudSampleLit(sun.irr, sky2pi, sun.mu, R.rd.y, R.nu, smoothstep(0.05, 0.85, R.nu), ph.a, ph.b,
      clamp(sunTau + up.x, 0.0, 64.0), R.viewTau - log(max(trans, 1e-4)), tauAbove, tauAbove / max(1.0 - hC, 0.12), hC, ext * 0.001, 0.0, cloud.waveLight.x, cDepth, beam, mix(beam, mix(beam, 1.0, 0.72), up.y), 1.0, 1.0, lightScales(R, t))
      + computeCityBounce(cloud.waveBox.y * 0.001, t, w.z, tauAbove * hC / max(1.0 - hC, 0.12), R.urbanW, R.hazeExt);
    let st = exp(-ext * dt);
    light += trans * lit * (1.0 - st);
    trans *= st;
  }
  let alpha = 1.0 - trans;
  if (alpha < 0.002) { return clear; }
  let air = airOf(R, baseKm, d0);
  let k = (1.0 - smoothstep(farKm * 0.75, farKm, d0)) * cloud.altTime.y;
  return vec4<f32>((light * air.trans + air.light * alpha) * k, 1.0 - alpha * k);
}

// 저고도(지평선 부근) 원거리 2D 구름 껍질 — 3D 레이마치 경계 너머 지평선 띠를 가볍게 이어 줌
fn evalFarShellLane(
  L: CloudLane,
  R: LaneRay,
  nearStartKm: f32,
  nearEndKm: f32,
  farStartKm: f32,
  farEndKm: f32,
  fadeScale: f32,
) -> vec4<f32> {
  let clear = vec4<f32>(0.0, 0.0, 0.0, 1.0);
  if (fadeScale <= 0.001) { return clear; }
  let botR = atm.radiiAndMieG.x;
  let baseKm = L.geom.x;
  let topKm = L.geom.y;
  let thick = max(topKm - baseKm, 0.05);
  let midAltKm = 0.5 * (baseKm + topKm);
  if (R.eyeKm >= midAltKm - 0.02) { return clear; }

  let rShell = botR + midAltKm;
  let tShell = intersectShellKm(R.r0, R.mu, rShell);
  if (tShell <= 0.0) { return clear; }

  let nearFade = smoothstep(nearStartKm, nearEndKm, tShell);
  if (nearFade <= 0.002) { return clear; }
  let farFade = 1.0 - smoothstep(farStartKm, farEndKm, tShell);
  if (farFade <= 0.002) { return clear; }

  // 지구 곡률에 따른 가장자리 감쇠 (접선 근처 광학두께 발산 방지)
  let sinEl = clamp((R.r0 * R.mu + tShell) / rShell, 0.0, 1.0);
  let limbFade = smoothstep(0.01, 0.06, sinEl);
  let shellFade = nearFade * farFade * limbFade * fadeScale;
  if (shellFade <= 0.002) { return clear; }

  // 낮은 시선은 층을 비스듬히 길게 지나므로 통과 구간의 세 자리 평균(앱 customCloudRaymarch4 와 같음)
  let ice = L.shape.x;
  let ch = i32(L.geom.w);
  let half = min(0.5 * thick * 1000.0 / max(sinEl, 0.02), 30000.0);
  let footM = max(tShell * 1000.0 * cloud.wind.w, half * 0.6667);
  let planeM = vec2<f32>(R.rd.x, -R.rd.z) * tShell * 1000.0;
  let stepM = normalize(vec2<f32>(R.rd.x, -R.rd.z)) * half * 0.6667;
  let dens = (cloudFarDens(planeM - stepM, ch, footM) + cloudFarDens(planeM, ch, footM) + cloudFarDens(planeM + stepM, ch, footM)) / 3.0;
  if (dens <= 1e-6) { return clear; }

  let tauCol = min(10.0, thick * 1000.0 * dens);
  let tauRay = tauCol / max(sinEl, 0.075);
  let alpha = (1.0 - exp(-tauRay)) * shellFade;
  if (alpha <= 0.003) { return clear; }

  let rMid = clampRadius(atm, rShell);
  let hitPos = vec3<f32>(R.rd.x * tShell, R.r0 + R.mu * tShell, R.rd.z * tShell);
  let hitUp = normalize(hitPos);
  let muSunHit = clampCosine(dot(hitUp, R.sunDir));
  let hor = -sqrt(2.0 * midAltKm / botR);
  let sunVis = smoothstep(hor - 0.004675, hor + 0.004675, muSunHit);
  // 지구 림 접선 광선 감쇠 및 일몰 저고도 자체 차폐(WebGL2 customCloudRaymarch4 와 일치)
  let limbAtten = smoothstep(hor - 0.004675, hor + 0.022, muSunHit);
  let sunIrr = sunIrrAt(rShell, muSunHit) * (sunVis * limbAtten);
  let sky2pi = (sampleIrradiance2D(atm, irradianceTex, linearSamp, rMid, muSunHit) * atm.skyRadToLum.xyz + R.nightAmb) * (2.0 * PI);
  let ph = phasesOf(R.nu, ice);
  let muFloor = mix(0.035, 0.16, smoothstep(-0.04, 0.16, muSunHit));
  let cloudLit = cloudFarLit(sunIrr, sky2pi, muSunHit, R.nu, smoothstep(0.05, 0.85, R.nu), ph.a, ph.b,
    clamp(tauCol * 0.55 / max(muSunHit, muFloor), 0.0, 32.0), tauCol, tauRay, ice, L.light.y, 1.0, 0.0, lightScales(R, tShell))
    + computeCityBounce(baseKm, tShell, 0.12, tauCol * 0.25, R.urbanW, R.hazeExt);

  let air = airOf(R, midAltKm, tShell);
  let outLight = (cloudLit * air.trans + air.light) * alpha;
  return vec4<f32>(outLight, 1.0 - alpha);
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let tanY = cloud.camUp.w;
  let tanX = tanY * cloud.camRight.w;
  let rd = normalize(
    cloud.camFwd.xyz +
    cloud.camRight.xyz * (in.ndc.x * tanX) +
    cloud.camUp.xyz * (in.ndc.y * tanY),
  );

  // 지평선 아래는 구름 스킵 (투과율 1.0 유지)
  if (rd.y < -0.015) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  let lowCov = clamp(cloud.cover.x, 0.0, 1.0);
  let lowLaneOn = cloud.lifeParams.y > 0.5;
  let lowActive = lowLaneOn || lowCov > 0.01;
  let laneN = i32(cloud.wind.z);
  let waveOn = cloud.waveGeom.w > 0.5;
  if (!lowActive && laneN == 0 && !waveOn) {
    return vec4<f32>(0.0, 0.0, 0.0, 1.0);
  }

  let highQ = cloud.cover.w > 0.5;
  let sunDir = normalize(cloud.sun.xyz);
  let moonDir = normalize(cloud.moon.xyz);
  let botR = atm.radiiAndMieG.x;
  let eyeKm = max(cloud.camFwd.w, 0.002);
  let r0 = clampRadius(atm, botR + eyeKm);
  let mu = clampCosine(max(rd.y, 0.004));
  let muS = clampCosine(sunDir.y);
  let nu = clampCosine(dot(rd, sunDir));
  let phase = dualLobePhase(nu);

  // 바람 드리프트 (km) — +X=동, +Z=남 (windV는 북쪽 성분이므로 -windV)
  let tDrift = cloud.altTime.w * 0.001;
  let windVec = vec2<f32>(cloud.wind.x, -cloud.wind.y) * tDrift;

  // 야간 달빛·대기광 구름 바닥 조도
  let nightW = 1.0 - smoothstep(${NIGHT_W[0].toFixed(2)}, ${NIGHT_W[1].toFixed(2)}, cloud.sun.w);
  let urbanW = clamp(cloud.lifeParams.z, 0.0, 1.0) * nightW;
  let hazeExt = max(cloud.lifeParams.w, 0.0);
  let moonUp = smoothstep(-0.02, 0.10, moonDir.y) * cloud.moon.w;
  let nightAmb = (vec3<f32>(0.00055, 0.00072, 0.0011) * moonUp + vec3<f32>(0.00018, 0.00026, 0.00042)) * nightW;

  // 원거리 대기 산란광(구름에 공중 원근 합성용)
  let scatR = sampleScattering3D(atm, scatteringTex, linearSamp, r0, mu, muS, nu, false);
  let scatM = sampleScattering3D(atm, singleMieTex, linearSamp, r0, mu, muS, nu, false);
  let nightAir = vec3<f32>(0.00018, 0.00028, 0.00048) * nightW + computeUrbanSkyGlow(rd.y, urbanW, hazeExt);
  let horizonScat = (scatR * rayleighPhase(nu) + scatM * miePhase(0.8, nu)) * atm.skyRadToLum.xyz + nightAir;

  var totalLight = vec3<f32>(0.0);
  var totalTrans = 1.0;

  var ray: LaneRay;
  ray.rd = rd;
  ray.sunDir = sunDir;
  ray.eyeKm = eyeKm;
  ray.r0 = r0;
  ray.mu = mu;
  ray.muS = muS;
  ray.nu = nu;
  ray.jitter = ign(in.pos.xy);
  ray.highQ = highQ;
  ray.nightAmb = nightAmb;
  ray.scatR = scatR;
  ray.scatM = scatM;
  ray.nightAir = nightAir;
  ray.urbanW = urbanW;
  ray.hazeExt = hazeExt;
  ray.viewTau = 0.0;
  let gAz = volRegAz(vec2<f32>(rd.x, -rd.z));
  ray.groundSt = cloudGroundSteps(mix(cloud.ground[i32(gAz.x)], cloud.ground[(i32(gAz.x) + 1) % 8], gAz.y), cloud.ground0.x);

  // ── 1) 저층 볼류메트릭 구름 (적운 / 층적운) ──
  if (lowActive) {
    let lowBase = select(max(cloud.altTime.x, eyeKm + 0.35), max(cloud.lowLane.geom.x, eyeKm + 0.15), lowLaneOn);
    let lowThick = select(mix(0.65, 1.45, lowCov), max(cloud.lowLane.geom.y - lowBase, 0.1), lowLaneOn);
    let lowTop = lowBase + lowThick;
    let d0 = intersectShellKm(r0, mu, botR + lowBase);
    let d1 = intersectShellKm(r0, mu, botR + lowTop);
    let farLimitKm = select(95.0, 130.0, lowLaneOn);
    let insideOrBelow = select(d0 > 0.0, eyeKm < lowTop - 0.02, lowLaneOn);
    if (insideOrBelow && d1 > d0 && d0 < farLimitKm) {
      let maxDist = min(d1, select(110.0, 145.0, lowLaneOn));
      // 분포 지도는 화소 크기까지 또렷하므로 걸음이 길면 세로 줄무늬가 생김 — 지나는 길이에 맞춰 걸음 수를 정함
      let spanKm = maxDist - d0;
      // 걸음이 3차원 결(약 0.2 km)보다 길면 층이 잘려 빗살처럼 겹쳐 보임
      let steps = i32(clamp(spanKm / select(0.07, 0.05, highQ), 24.0, select(48.0, 96.0, highQ)));
      let dt = (maxDist - d0) / f32(steps);
      let jitter = ign(in.pos.xy) * dt;
      let mid = d0 + (maxDist - d0) * 0.5;
      let muLocal = max((r0 * mu + mid) / (botR + lowBase + lowThick * 0.5), 0.02);
      let pixM = mid * 1000.0 * cloud.wind.w;
      let footM = max(pixM / sqrt(muLocal), dt * 1000.0 * sqrt(max(1.0 - muLocal * muLocal, 0.0)) * 0.22);

      let rCloud = clampRadius(atm, botR + lowBase + lowThick * 0.5);
      let sunIrr = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, rCloud, muS)
                 * atm.sunRadToLum.xyz * smoothstep(-0.04, 0.05, sunDir.y);
      let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, rCloud, muS) * atm.skyRadToLum.xyz + nightAmb;
      let sunBase = sunIrrAt(rCloud, muS);
      let ph = phasesOf(nu, cloud.lowLane.shape.x);

      var lowLight = vec3<f32>(0.0);
      var lowTrans = 1.0;
      let sigmaE = select(mix(0.65, 1.35, lowCov), cloud.lowLane.geom.z, lowLaneOn);

      var stepIdx = 0;
      var wasEmpty = false;
      var didSkip = false;
      for (var iter = 0; iter < 172; iter++) {
        if (stepIdx >= steps || lowTrans < 0.02) { break; }
        let dist = d0 + f32(stepIdx) * dt + jitter;
        let p = vec3<f32>(rd.x * dist, eyeKm + rd.y * dist + (dist * dist) * (1.0 - rd.y * rd.y) / (2.0 * botR), rd.z * dist);
        if (lowLaneOn) {
          let L = cloud.lowLane;
          let dens = sampleLowWeatherDensity(L, p, lowBase, lowTop, footM, true);
          if (dens.x <= 0.003) {
            let doSkip = wasEmpty && stepIdx + 2 < steps;
            stepIdx += select(1, 2, doSkip);
            didSkip = doSkip;
            wasEmpty = true;
            continue;
          }
          if (didSkip) {
            stepIdx -= 1;
            didSkip = false;
            wasEmpty = false;
            continue;
          }
          wasEmpty = false;
          stepIdx += 1;
          let ext = dens.x * sigmaE;
          let sun = sunAt(ray, dist, p.y, sunBase);
          var sunTau = ext * max(lowTop - p.y, 0.0) * 0.45 / max(muS, 0.18);
          if (sun.vis > 0.001) {
            let sp = sunSteps(lowTop, p.y, muS, 4.0);
            var len = sp.x;
            var at = 0.0;
            sunTau = 0.0;
            for (var s = 0; s < 4; s++) {
              let q = at + len * (0.25 + 0.5 * ray.jitter);
              sunTau += sampleLowWeatherDensity(L, p + sunDir * q, lowBase, lowTop, select(max(footM, len * 1000.0), 0.0, s == 0), false).x * sigmaE * len;
              if (sunTau > 32.0) { break; }
              at += len;
              len *= sp.y;
            }
          }
          let hNorm = clamp((p.y - lowBase) / max(lowThick, 0.1), 0.0, 1.0);
          let lit = laneLit(L, ray, sun, skyIrr * (2.0 * PI), ph, dens, hNorm, vec2<f32>(p.x, -p.z), p.y, dist, sunTau, -log(max(lowTrans, 1e-4)));
          let st = exp(-ext * dt);
          lowLight += lowTrans * lit * (1.0 - st);
          lowTrans *= st;
          continue;
        }
        let dens = sampleLowDensity(p, lowBase, lowTop, lowCov, windVec);
        stepIdx += 1;
        if (dens > 0.003) {
          // 층 목록이 오기 전 잠깐 쓰는 임시 저층
          var sunTau = 0.0;
          let sunStep = lowThick * 0.28;
          for (var s = 1; s <= 3; s++) {
            sunTau += sampleLowDensity(p + sunDir * (f32(s) * sunStep), lowBase, lowTop, lowCov, windVec) * sunStep * sigmaE;
          }
          let stepExt = dens * dt * sigmaE;
          let stepTrans = exp(-stepExt);
          let hNorm = clamp((p.y - lowBase) / max(lowThick, 0.1), 0.0, 1.0);
          {
            // Beer-Powder 이중 산란 근사 (구름 가장자리 은빛 테두리 + 내부 다중산란)
            let beer = exp(-sunTau * 1.15);
            let multiScat = exp(-sunTau * 0.28) * 0.45;
            let powder = 1.0 - exp(-dens * dt * sigmaE * 2.2);
            let directTerm = sunIrr * (beer * phase * 2.6 + multiScat * 0.35) * mix(0.65, 1.25, powder);
            let ambientTerm = skyIrr * mix(0.28, 0.62, hNorm) * (1.0 / PI);
            let tauBelowProc = dens * sigmaE * hNorm * lowThick * 0.72;
            let cityBounce = computeCityBounce(lowBase, dist, hNorm, tauBelowProc, urbanW, hazeExt);
            lowLight += lowTrans * (directTerm + ambientTerm + cityBounce) * (1.0 - stepTrans);
          }
          lowTrans *= stepTrans;
        }
      }

      if (lowLaneOn) {
        let air = airOf(ray, lowBase, d0);
        let farFade = 1.0 - smoothstep(farLimitKm * 0.6, farLimitKm, d0);
        let lowAlpha = (1.0 - lowTrans) * farFade;
        totalLight += totalTrans * (lowLight * air.trans * farFade + air.light * lowAlpha);
        totalTrans *= (1.0 - lowAlpha);
      } else {
        // 지평선 근처 공중 원근 감쇠
        let distFade = exp(-d0 * 0.014);
        let lowAlpha = 1.0 - lowTrans;
        let blendedLow = mix(horizonScat * lowAlpha, lowLight, distFade);
        totalLight += totalTrans * blendedLow;
        totalTrans *= mix(1.0, lowTrans, distFade);
      }
    }
  }

  // ── 2) 중 · 상층 (아래층부터 차례로) ──
  let needFarShell = rd.y > 0.0 && rd.y < 0.35 && ((lowLaneOn && lowActive) || laneN > 0);
  // 채우기 덱(저 · 중층 합친 층) — 편운(저층 칸) 위, 상층 아래
  if (waveOn && totalTrans > 0.02) {
    ray.viewTau = -log(totalTrans);
    let c = marchWave(ray);
    totalLight += totalTrans * c.rgb;
    totalTrans *= c.a;
  }
  if (laneN > 0) {
    for (var li = 0; li < LANES; li++) {
      if (li >= laneN || totalTrans < 0.02) { break; }
      ray.viewTau = -log(totalTrans);
      let c = marchLane(cloud.lanes[li], ray);
      totalLight += totalTrans * c.rgb;
      totalTrans *= c.a;
    }
  }

  // ── 3) 저고도 원거리 2D 구름 껍질 (3D 레이마치 경계 너머 지평선 연속성) ──
  if (needFarShell && totalTrans > 0.02) {
    let elevFade = smoothstep(0.0, 0.008, rd.y) * smoothstep(0.35, 0.22, rd.y);
    if (elevFade > 0.002) {
      if (lowLaneOn && lowActive) {
        let c = evalFarShellLane(cloud.lowLane, ray, 18.0, 30.0, 155.0, 220.0, elevFade);
        totalLight += totalTrans * c.rgb;
        totalTrans *= c.a;
      }
      if (laneN > 0 && totalTrans > 0.02) {
        let laneFade = elevFade * cloud.altTime.y;
        for (var li = 0; li < LANES; li++) {
          if (li >= laneN || totalTrans < 0.02) { break; }
          let ice = cloud.lanes[li].shape.x;
          let farKm = mix(190.0, 300.0, ice);
          let maxFar = mix(235.0, 340.0, smoothstep(0.45, 0.85, ice));
          let c = evalFarShellLane(cloud.lanes[li], ray, farKm * 0.55, farKm * 0.85, farKm * 0.85, maxFar, laneFade);
          totalLight += totalTrans * c.rgb;
          totalTrans *= c.a;
        }
      }
    }
  }

  // 지평선 바로 위 부드러운 페이드
  // 채우기 덱은 지평선까지 이어짐 — 지우면 그 띠로 맑은 하늘이 샘
  let horizMask = select(smoothstep(-0.01, 0.025, rd.y), smoothstep(-0.015, -0.008, rd.y), waveOn);
  let finalTrans = mix(1.0, totalTrans, horizMask);
  let finalLight = totalLight * horizMask;

  return vec4<f32>(finalLight, finalTrans);
}

// ── 땅에 지는 구름 그림자(앱 volEvalSurfaceCloudTrans) ──
// 눈높이 평면의 한 점에서 해 쪽으로 각 층의 밑에서 35 % 높이까지 가, 그 자리 운량으로 직사광 몫을 곱함. r: 직사광 몫, g: 값 있음
fn groundLaneTrans(L: CloudLane, xzKm: vec2<f32>, lean: vec2<f32>, footM: f32, sinSun: f32) -> f32 {
  let t = L.geom.x + 0.35 * max(L.geom.y - L.geom.x, 0.2) - cloud.camFwd.w;
  if (t < 0.03 || L.light.z <= 1e-4) { return 1.0; }
  let q = xzKm + lean * min(t, 65.0 * max(cloud.sun.y, 0.045));
  let cov = cloudCov(vec2<f32>(q.x, -q.y) * 1000.0, i32(L.geom.w), footM);
  return select(cloudGroundTrans(cov, L.light.z, L.shape.w, L.shape.x, sinSun), 1.0, cov <= 0.005);
}

@fragment
fn fsShadow(in: VsOut) -> @location(0) vec4<f32> {
  let uv = vec2<f32>(in.ndc.x, -in.ndc.y) * 0.5 + 0.5;
  let u = abs(uv * 2.0 - 1.0);
  let xz = shadowXzOf(uv) * 0.001;
  let sunDirN = normalize(cloud.sun.xyz);
  let sinSun = sunDirN.y;
  let lean = shadowSunLean(sunDirN);
  // 지도 한 칸의 크기보다 잔 무늬는 평균으로
  let w = 1.0 - SHADOW_BEND * max(u.x, u.y);
  let footM = 2.0 * SHADOW_NEAR_M / (${CLOUD_SHADOW_N}.0 * w * w);
  var tr = 1.0;
  if (cloud.lifeParams.y > 0.5) { tr *= groundLaneTrans(cloud.lowLane, xz, lean, footM, sinSun); }
  for (var i = 0; i < i32(cloud.wind.z); i++) { tr *= groundLaneTrans(cloud.lanes[i], xz, lean, footM, sinSun); }
  if (cloud.waveGeom.w > 0.5) {
    // 채우기 덱: 코어 단면(waveBox.y..waveBox.y+waveBox.z) 내 세 높이에서 잰 덮임의 평균
    let wBaseKm = cloud.waveBox.y * 0.001;
    let wTopKm = (cloud.waveBox.y + cloud.waveBox.z) * 0.001;
    var c = 0.0;
    for (var k = 0; k < 3; k++) {
      let h = mix(wBaseKm, wTopKm, 0.25 + 0.2 * f32(k));
      let q = xz + lean * max(h - cloud.camFwd.w, 0.0);
      c += waveDensity(vec2<f32>(q.x, -q.y) * 1000.0, h, -1.0).y / 3.0;
    }
    tr *= cloudGroundTrans(c, cloud.waveLight.z, 1.0, 0.0, sinSun);
  }
  return vec4<f32>(tr, 1.0, 0.0, 1.0);
}
`;

export const CLOUD_COMPOSITE_WGSL = /* wgsl */ `
@group(0) @binding(0) var cloudHalfTex: texture_2d<f32>;
@group(0) @binding(1) var linearSamp: sampler;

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

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  // 구름 경계(투과율 차가 큰 곳)는 선명하게 보존하고, 내부 IGN 행진 지터 잡음만 좁은 5-tap 양방향 필터로 정돈
  let o = 0.5 / vec2<f32>(textureDimensions(cloudHalfTex));
  let c0 = textureSampleLevel(cloudHalfTex, linearSamp, in.uv, 0.0);
  let c1 = textureSampleLevel(cloudHalfTex, linearSamp, in.uv + vec2<f32>(-o.x, -o.y), 0.0);
  let c2 = textureSampleLevel(cloudHalfTex, linearSamp, in.uv + vec2<f32>(o.x, -o.y), 0.0);
  let c3 = textureSampleLevel(cloudHalfTex, linearSamp, in.uv + vec2<f32>(-o.x, o.y), 0.0);
  let c4 = textureSampleLevel(cloudHalfTex, linearSamp, in.uv + o, 0.0);
  let w1 = exp(-abs(c1.a - c0.a) * 14.0) * 0.45;
  let w2 = exp(-abs(c2.a - c0.a) * 14.0) * 0.45;
  let w3 = exp(-abs(c3.a - c0.a) * 14.0) * 0.45;
  let w4 = exp(-abs(c4.a - c0.a) * 14.0) * 0.45;
  let wSum = 1.0 + w1 + w2 + w3 + w4;
  return (c0 + c1 * w1 + c2 * w2 + c3 * w3 + c4 * w4) / wSum;
}
`;
