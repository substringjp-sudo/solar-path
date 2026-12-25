/**
 * volumetricClouds.wgsl.ts — 순수 WebGPU 3층 볼류메트릭 구름 셰이더.
 *
 * - 저층(적운/층적운): 3D 레이마칭 + Beer-Powder 산란 + 이중 Henyey-Greenstein(전방 은빛 테두리 + 후방 확산) + 태양 방향 광학두께 적분
 * - 중·상층(고적운·고층운·권운·권층운): WebGL2 엔진과 같은 날씨 타일(24 km)을 읽는 얇은 층 행진(`marchLane`).
 *   물방울 층은 문턱 밀도 + 세포 무늬 + 깎기, 빙정 층은 문턱 없는 밀도 + 바람결(가장자리가 부드럽게 풀림)
 * - 선형 HDR 복사휘도(`rgb`)와 투과율(`a = T`)을 출력해 `L_out = L_cloud + T * L_sky`로 물리 합성
 */
import { BRUNETON_COMMON_WGSL } from './brunetonCommon.wgsl';

export const VOLUMETRIC_CLOUDS_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

const LANES: i32 = 3;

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
  // xy: 시트 A uv 이동, zw: 시트 B uv 이동
  drift: vec4<f32>,
  // xy: 바람 방향(동, 북), zw: 이동(동, 북 km)
  wind: vec4<f32>,
  // x: 세포 세기, y: 세포 파장 km, z: erode, w: carve
  cell: vec4<f32>,
  // x: sMid (목표 운량 문턱), y: sLo (소멸 위상 문턱), z: sHi (형성 위상 문턱), w: cycleClock
  // 문턱이 음수면 자르지 않고 빈 곳을 채움(비 내리는 판구름): cov' = (cov − s)/(1 − s), s = −c/(1−c) 이면 mix(cov, 1, c)
  macroCover: vec4<f32>,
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
  // x: lowCover (0..1), y: midCover (0..1), z: highCover (0..1), w: highQuality (0/1)
  cover: vec4<f32>,
  // x: lowAltKm, y: 중·상층 나타남 비율(0..1), z: 날씨 타일 한 변 km, w: timeSec
  altTime: vec4<f32>,
  // x: windU (m/s East), y: windV (m/s North), z: 중·상층 층 수, w: 한 화소의 각(rad)
  wind: vec4<f32>,
  // xy: 현재 생애 무늬 오프셋, zw: 다음 생애 무늬 오프셋
  life: vec4<f32>,
  // x: lifeW (0..1 crossfade), y: lowLane 활성(0/1), z: urbanGlow (0..1), w: hazeExt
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
};

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var<uniform> cloud: CloudUniforms;
@group(0) @binding(2) var transmittanceTex: texture_2d<f32>;
@group(0) @binding(3) var scatteringTex: texture_3d<f32>;
@group(0) @binding(4) var singleMieTex: texture_3d<f32>;
@group(0) @binding(5) var irradianceTex: texture_2d<f32>;
@group(0) @binding(6) var linearSamp: sampler;
@group(0) @binding(7) var weatherTex: texture_2d<f32>;
@group(0) @binding(8) var noiseTex: texture_2d<f32>;
@group(0) @binding(9) var repeatSamp: sampler;
@group(0) @binding(10) var waveTex: texture_3d<f32>;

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

fn hash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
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
  let baseN = fbm3(samplePos);
  let detailN = noise3(samplePos * 3.1 + vec3<f32>(4.2, -2.1, 8.7));
  let shaped = baseN * 0.78 + detailN * 0.22;

  let threshold = mix(0.82, 0.24, pow(clamp(cover, 0.0, 1.0), 0.78));
  let d = clamp((shaped - threshold) / max(1.0 - threshold, 0.08), 0.0, 1.0);
  return d * heightShape;
}

// ───── 중 · 상층 (WebGL2 엔진 customCloudRaymarch1·2·3 의 밀도 · 빛 식) ─────

fn sheetWeight(pKm: vec2<f32>) -> f32 {
  let a = sin(dot(pKm, vec2<f32>(0.2588, 0.9659)) * (6.2831853 / 37.0) + 0.7);
  let b = sin(dot(pKm, vec2<f32>(0.9063, -0.4226)) * (6.2831853 / 61.0) + 2.2);
  return smoothstep(-0.45, 0.45, 0.6 * a + 0.4 * b);
}

// 두 시트를 섞어도 운량 분포가 유지되는 혼합(genusSheetMix)
fn sheetMix(a: f32, b: f32, w: f32) -> f32 {
  let m = mix(a, b, w);
  let s = max(sqrt((1.0 - w) * (1.0 - w) + w * w), 1e-3);
  let dryMix = clamp(0.5 + (m - 0.5) / s, 0.0, 1.0);
  let mu = clamp(mix(sqrt(a), sqrt(b), w), 0.0, 1.0);
  let al = min(w, 1.0 - w);
  let be = max(1.0 - al, 1e-3);
  let denom = max(2.0 * al * be, 1e-3);
  var u = mu;
  if (al > 1e-3) {
    if (mu < al) { u = clamp(mu * mu / denom, 0.0, 1.0); }
    else if (mu < be) { u = clamp((mu - 0.5 * al) / be, 0.0, 1.0); }
    else { u = clamp(1.0 - (1.0 - mu) * (1.0 - mu) / denom, 0.0, 1.0); }
  }
  let satMix = max(u * u, min(a, b) * 0.85);
  return clamp(mix(dryMix, satMix, smoothstep(0.0, 1.5 / 255.0, min(a, b))), 0.0, 1.0);
}

fn weatherAt(uv: vec2<f32>, lod: f32, channel: i32) -> f32 {
  return textureSampleLevel(weatherTex, repeatSamp, uv, lod)[channel];
}

// 2-phase 생애 교차 페이드(uLife) — 같은 타일이 제자리에서 굳지 않고 서서히 새 자리로 바뀜
fn weatherLife(uv: vec2<f32>, lod: f32, channel: i32) -> f32 {
  let lw = cloud.lifeParams.x;
  if (lw <= 0.002) {
    return weatherAt(uv + cloud.life.xy, lod, channel);
  }
  if (lw >= 0.998) {
    return weatherAt(uv + cloud.life.zw, lod, channel);
  }
  let v0 = weatherAt(uv + cloud.life.xy, lod, channel);
  let v1 = weatherAt(uv + cloud.life.zw, lod, channel);
  return mix(v0, v1, lw);
}

fn cycleHash(xIn: u32) -> u32 {
  var x = xIn;
  x ^= x >> 16u;
  x *= 0x7feb352du;
  x ^= x >> 15u;
  x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}

fn cycleCorner(c: vec2<f32>, clock: f32) -> f32 {
  let m = c - 4096.0 * floor(c / 4096.0);
  let ic = vec2<u32>(m);
  let h = cycleHash(ic.x * 1973u + ic.y * 9277u + 26699u);
  let ph = f32(h & 0xffffu) / 65536.0;
  let rate = 0.7 + 0.6 * f32(h >> 16u) / 65536.0;
  return sin(6.2831853 * fract(clock * rate + ph));
}

// 세포 파장(λ) 격자마다 다른 위상·속도로 구름 덩어리가 생기고 자라고 흩어지는 생애장 (−1..1)
fn cycleField(pKm: vec2<f32>, lamKm: f32, clock: f32) -> f32 {
  let rot = mat2x2<f32>(0.8660254, -0.5, 0.5, 0.8660254);
  let q = rot * pKm / max(lamKm, 0.3) + vec2<f32>(0.37, 0.71);
  let i = floor(q);
  let f = fract(q);
  let w = f * f * (3.0 - 2.0 * f);
  let a = cycleCorner(i, clock);
  let b = cycleCorner(i + vec2<f32>(1.0, 0.0), clock);
  let c = cycleCorner(i + vec2<f32>(0.0, 1.0), clock);
  let d = cycleCorner(i + vec2<f32>(1.0, 1.0), clock);
  return mix(mix(a, b, w.x), mix(c, d, w.x), w.y);
}

fn genusLsField(pKm: vec2<f32>) -> f32 {
  let a = sin(dot(pKm, vec2<f32>(0.8090, 0.5878)) * (6.2831853 / 55.0) + 1.3);
  let b = sin(dot(pKm, vec2<f32>(-0.3420, 0.9397)) * (6.2831853 / 89.0) + 4.1);
  let c = sin(dot(pKm, vec2<f32>(0.9945, -0.1045)) * (6.2831853 / 144.0) + 2.7);
  let d = sin(dot(pKm, vec2<f32>(0.4695, -0.8829)) * (6.2831853 / 37.0) + 0.6);
  return 0.5 + 0.5 * (0.38 * a + 0.28 * b + 0.18 * c + 0.16 * d);
}

// 세포(고적운 양떼 무늬): r = 경계 거리, g = 중심 거리, b = 너덜 잡음
fn cellField(L: CloudLane, pKm: vec2<f32>, cov: f32, footM: f32) -> f32 {
  let lam = max(L.cell.y, 0.25);
  let w = L.wind.xy;
  let q = vec2<f32>(dot(pKm, w) / 1.32, dot(pKm, vec2<f32>(-w.y, w.x))) / (8.0 * lam);
  let lod = max(0.0, log2(max(footM, 1.0) / (lam * 31.25)) - 1.0);
  let t = textureSampleLevel(noiseTex, repeatSamp, q, lod).rgb;
  let inner = clamp((t.r * 0.6 + (t.b - 0.5) * 0.44 - 0.2) / 0.12, 0.0, 1.0);
  let dome = sqrt(clamp(1.0 - t.g * 0.8 / 0.9, 0.0, 1.0));
  let farW = smoothstep(0.35 * lam * 1000.0, 1.2 * lam * 1000.0, footM);
  return min(1.0, cov * 1.8) * mix(inner * (0.55 + 0.45 * dome), 0.42, farW);
}

// 잡음 타일(A, 평균 0.5 · 표준편차 0.16)을 −1..1 로
fn tileNoise(uv: vec2<f32>, lod: f32) -> f32 {
  return clamp((textureSampleLevel(noiseTex, repeatSamp, uv, lod).a - 0.5) / 0.30, -1.0, 1.0);
}

// 정규화 밀도(0..1 × 연직 단면). pKm = (동, 북), hf = 층 안 높이 0..1, detail = 결 · 깎기까지
fn laneDensity(L: CloudLane, pKm: vec2<f32>, hf: f32, footM: f32, detail: bool) -> f32 {
  let ch = i32(L.geom.w);
  let tileKm = cloud.altTime.z;
  let uv = pKm / tileKm;
  let lod = max(0.0, log2(max(footM, 1.0) / (tileKm * 3.90625)));
  let ice = L.shape.x;
  // 빙정은 떨어지며 흩어져 경계가 수백 m 에 걸쳐 옅어짐 — 거친 단계를 섞어 읽음
  let soft = smoothstep(0.45, 0.85, ice);
  var a = weatherLife(uv + L.drift.xy, max(lod, 1.6 * soft), ch);
  let uvB = mat2x2<f32>(0.7986355, 0.6018150, -0.6018150, 0.7986355) * uv * 0.618034 + L.drift.zw;
  var b = weatherLife(uvB, max(lod, 1.6 * soft), ch);
  if (soft > 0.01) {
    let wide = max(lod, 3.6);
    a = mix(a, weatherLife(uv + L.drift.xy, wide, ch), 0.55 * soft);
    b = mix(b, weatherLife(uvB, wide, ch), 0.55 * soft);
  }
  let pd = pKm + L.wind.zw;
  let diff = a - b;
  let w0 = sheetWeight(pd);
  let w = clamp(mix(w0, clamp(w0 * 0.44 + 0.56 * hf + 0.14 * diff, 0.0, 1.0), 0.74), 0.0, 1.0);
  var cov = sheetMix(a, b, w);
  if (cov <= 1e-4 && L.macroCover.x >= 0.0) { return 0.0; }

  // 장파장 비주기 변조 (24 km 타일 주기성 완화)
  let ls = genusLsField(pd);
  let lsExp = exp(-0.45 * (1.0 - 0.65 * L.env.z) * 0.75 * (2.0 * ls - 1.0));
  cov = pow(max(cov, 1e-4), lsExp);

  // 층별 운량 문턱 + 덩어리 생애 (고정 타일을 예보 운량에 맞춰 자르며 자리별 형성/소멸)
  let sMid = L.macroCover.x;
  let sLo = L.macroCover.y;
  let sHi = L.macroCover.z;
  let lamCyc = max(L.cell.y, 1.5);
  let cycFade = 1.0 - smoothstep(lamCyc * 500.0, lamCyc * 2000.0, footM);
  var sCut = sMid;
  if (cycFade > 0.01 && L.macroCover.w >= 0.0) {
    let cyc = cycleField(pd, lamCyc, L.macroCover.w) * cycFade;
    sCut = select(mix(sMid, sLo, -cyc), mix(sMid, sHi, cyc), cyc >= 0.0);
    if (sCut <= 0.001 && abs(cyc) > 0.01) {
      cov = clamp(cov + 0.15 * cyc, 1e-4, 1.0);
    }
  }
  if (sCut > 0.001) {
    let lin = clamp((cov - sCut) / max(1.0 - sCut, 1e-3), 0.0, 1.0);
    if (lin <= 1e-4) { return 0.0; }
    let edgePow = mix(1.0, mix(1.65, 1.10, clamp(L.env.w, 0.0, 1.0)), clamp(sCut * 1.25, 0.0, 1.0));
    cov = pow(lin, edgePow);
  } else if (sCut < -0.001) {
    cov = (cov - sCut) / (1.0 - sCut);
  }
  if (cov <= 1e-4) { return 0.0; }

  let nLod = max(0.0, log2(max(footM, 1.0) / 7.8));
  if (detail && ice < 0.5) {
    let edgeFade = 1.0 - smoothstep(250.0, 1000.0, footM);
    cov = clamp(cov + 0.5 * edgeFade * (textureSampleLevel(noiseTex, repeatSamp, pd * 0.5, nLod).a - 0.5), 0.0, 1.0);
  }
  if (L.cell.x > 0.001) {
    cov = mix(cov, cellField(L, pd, cov, footM), L.cell.x);
  }
  if (cov <= 1e-4) { return 0.0; }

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

  let sdWater = (cov - (1.0 - hs)) * max(L.shape.z, 1.0);
  let sdIce = cov * hs * clamp(L.shape.z, 0.35, 1.2);
  var dens = clamp(mix(sdWater, sdIce, soft), 0.0, 1.0)
           * pow(cov, L.shape.w) * smoothstep(0.0, 2.0 / 255.0, cov);
  if (dens <= 1e-3) { return 0.0; }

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
      let vertEdge = smoothstep(0.38, 0.0, hf) * 0.98 + smoothstep(0.34, 0.98, hf) * 1.15;
      let lo = carve * (0.82 + 0.48 * vertEdge) * pow(max(1.0 - shapeN, 1e-4), 1.12);
      dens *= smoothstep(lo * 0.28, lo * 0.94 + 1e-3, dens);
    }
  }
  return dens * max(0.0, L.prof.x * exp(L.prof.y * hf) + L.prof.z * hf + L.prof.w);
}

fn lanePhase(nu: f32, atten: f32, ice: f32) -> f32 {
  return mix(
    hgPhase(nu, mix(0.85, 0.78, ice) * atten),
    hgPhase(nu, mix(-0.32, -0.24, ice) * atten),
    mix(0.28, 0.32, ice),
  );
}

// 다중 산란 8옥타브 근사(approxMS)
fn multiScatter(tauIn: f32, nu: f32, ph0: vec4<f32>, ph1: vec4<f32>) -> f32 {
  let tau = clamp(tauIn, 0.0, 64.0);
  let fw = smoothstep(-0.45, 0.75, nu);
  let sim = 1.0 / (1.0 + mix(1.25, 2.15, fw) * tau + mix(0.28, 0.62, fw) * tau * tau);
  let e0 = exp(-tau * vec4<f32>(1.0, 0.5, 0.25, 0.125));
  let e1 = exp(-tau * vec4<f32>(0.0625, 0.03125, 0.015625, 0.0078125));
  let b0 = vec4<f32>(e0.x, min(e0.yzw, vec3<f32>(sim)));
  let b1 = min(e1, vec4<f32>(sim));
  return dot(b0 * vec4<f32>(1.0, 0.5, 0.25, 0.125), ph0)
       + dot(b1 * vec4<f32>(0.0625, 0.03125, 0.015625, 0.0078125), ph1);
}

// 두꺼운 층을 뚫고 내려온 확산빛(두-흐름, genusDiffuseField)
fn diffuseField(tauAbove: f32, tauTotal: f32) -> f32 {
  return diffuseFieldK(tauAbove, tauTotal, 2.0);
}

fn diffuseFieldK(tauAbove: f32, tauTotal: f32, k: f32) -> f32 {
  let ta = max(0.0, tauAbove) * 0.15;
  let tt = max(ta, max(0.0, tauTotal) * 0.15);
  if (tt <= 1e-4) { return 0.0; }
  let T = 1.0 / (1.0 + 0.75 * tt);
  let x = clamp(ta / tt, 0.0, 1.0);
  return max(0.0, (2.0 - T) * (1.0 - x) + T * x - exp(-ta * k));
}

// 고정 화면 잡음(IGN) — 프레임마다 바뀌지 않아 지글거리지 않음
fn ign(p: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2<f32>(0.06711056, 0.00583715))));
}

// 저층 날씨 타일(weatherLife + sCut + ls + cycle + cell + L.prof) 마스크 안에서 3D fbm3 입체 덩어리/침식 유지
fn sampleLowWeatherDensity(
  L: CloudLane,
  p: vec3<f32>,
  baseKm: f32,
  topKm: f32,
  footM: f32,
  detail: bool,
) -> f32 {
  let thick = max(topKm - baseKm, 0.1);
  let hf = clamp((p.y - baseKm) / thick, 0.0, 1.0);
  if (hf <= 0.001 || hf >= 0.999) { return 0.0; }

  let ch = i32(clamp(L.geom.w, 0.0, 3.0));
  let tileKm = max(cloud.altTime.z, 1.0);
  let pKm = vec2<f32>(p.x, -p.z);
  let uv = pKm / tileKm;
  let lod = max(0.0, log2(max(footM, 1.0) / (tileKm * 3.90625)));

  let a = weatherLife(uv + L.drift.xy, lod, ch);
  let uvB = mat2x2<f32>(0.7986355, 0.6018150, -0.6018150, 0.7986355) * uv * 0.618034 + L.drift.zw;
  let b = weatherLife(uvB, lod, ch);
  if (a <= 1e-4 && b <= 1e-4 && L.macroCover.x >= 0.0) { return 0.0; }

  let pd = pKm + L.wind.zw;
  let diff = a - b;
  let w0 = sheetWeight(pd);
  let w = clamp(mix(w0, clamp(w0 * 0.44 + 0.56 * hf + 0.14 * diff, 0.0, 1.0), 0.74), 0.0, 1.0);
  var cov = sheetMix(a, b, w);
  if (cov <= 1e-4 && L.macroCover.x >= 0.0) { return 0.0; }

  // 장파장 비주기 변조 (24 km 타일 주기성 완화)
  let ls = genusLsField(pd);
  let lsExp = exp(-0.45 * (1.0 - 0.65 * L.env.z) * 0.75 * (2.0 * ls - 1.0));
  cov = pow(max(cov, 1e-4), lsExp);

  // 층별 운량 문턱 + 덩어리 생애 (고정 타일을 예보 운량에 맞춰 자르며 자리별 형성/소멸)
  let sMid = L.macroCover.x;
  let sLo = L.macroCover.y;
  let sHi = L.macroCover.z;
  let lamCyc = max(L.cell.y, 1.5);
  let cycFade = 1.0 - smoothstep(lamCyc * 500.0, lamCyc * 2000.0, footM);
  var sCut = sMid;
  if (cycFade > 0.01 && L.macroCover.w >= 0.0) {
    let cyc = cycleField(pd, lamCyc, L.macroCover.w) * cycFade;
    sCut = select(mix(sMid, sLo, -cyc), mix(sMid, sHi, cyc), cyc >= 0.0);
    if (sCut <= 0.001 && abs(cyc) > 0.01) {
      cov = clamp(cov + 0.15 * cyc, 1e-4, 1.0);
    }
  }
  if (sCut > 0.001) {
    let lin = clamp((cov - sCut) / max(1.0 - sCut, 1e-3), 0.0, 1.0);
    if (lin <= 1e-4) { return 0.0; }
    let edgePow = mix(1.0, mix(1.65, 1.10, clamp(L.env.w, 0.0, 1.0)), clamp(sCut * 1.25, 0.0, 1.0));
    cov = pow(lin, edgePow);
  } else if (sCut < -0.001) {
    cov = (cov - sCut) / (1.0 - sCut);
  }
  if (cov <= 1e-4) { return 0.0; }

  if (L.cell.x > 0.001) {
    cov = mix(cov, cellField(L, pd, cov, footM), L.cell.x);
  }
  if (cov <= 1e-4) { return 0.0; }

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

  let sd = (cov - (1.0 - hs)) * max(L.shape.z, 1.0);
  var dens = clamp(sd, 0.0, 1.0) * pow(cov, L.shape.w) * smoothstep(0.0, 2.0 / 255.0, cov);
  if (dens <= 1e-3) { return 0.0; }

  // 날씨 마스크 내부에 3D fbm3 입체 덩어리 · 가장자리 침식 보존 (바람 이동 동기화)
  let samplePos = vec3<f32>(pd.x * 0.24, p.y * 0.55, -pd.y * 0.24);
  let baseN = fbm3(samplePos);
  var shaped = baseN;
  if (detail) {
    let detailN = noise3(samplePos * 3.1 + vec3<f32>(4.2, -2.1, 8.7));
    shaped = baseN * 0.78 + detailN * 0.22;
  }
  let puffSigned = clamp((shaped - 0.48) / 0.22, -1.0, 1.0);
  let detailFade = 1.0 - smoothstep(150.0, 900.0, footM);
  let raw = dens;
  let erodeAmt = clamp(max(L.cell.z, 0.55) * 0.38, 0.12, 0.48) * (1.0 - 0.45 * floorW);
  dens *= clamp(1.0 + erodeAmt * detailFade * puffSigned, 0.0, 2.0);
  let rim = smoothstep(0.01, 0.16, raw) * (1.0 - smoothstep(0.32, 0.78, raw));
  let carve = max(L.cell.w, 0.34 * rim) * detailFade * (1.0 - 0.65 * floorW);
  if (carve > 0.01) {
    let vertEdge = smoothstep(0.38, 0.0, hf) * 0.98 + smoothstep(0.34, 0.98, hf) * 1.15;
    let lo = carve * (0.82 + 0.48 * vertEdge) * pow(max(1.0 - (0.5 + 0.5 * puffSigned), 1e-4), 1.12);
    dens *= smoothstep(lo * 0.28, lo * 0.94 + 1e-3, dens);
  }
  if (dens <= 1e-3) { return 0.0; }

  return dens * max(0.0, L.prof.x * exp(L.prof.y * hf) + L.prof.z * hf + L.prof.w);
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
  skyRad: vec3<f32>,
  urbanW: f32,
  hazeExt: f32,
};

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
  let steps = i32(clamp(want, mix(select(8.0, 12.0, R.highQ), select(5.0, 7.0, R.highQ), ice), mix(select(10.0, 16.0, R.highQ), select(6.0, 8.0, R.highQ), ice)));
  let dt = span / f32(steps);
  let mid = d0 + span * 0.5;
  // 구면에서 층을 가로지르는 기울기
  let muLocal = max((R.r0 * R.mu + mid) / (botR + baseKm + thick * 0.5), 0.02);
  let pixM = mid * 1000.0 * cloud.wind.w;
  let footM = max(pixM / sqrt(muLocal), dt * 1000.0 * sqrt(max(1.0 - muLocal * muLocal, 0.0)) * 0.22);

  let rMid = clampRadius(atm, botR + baseKm + thick * 0.5);
  let sunIrr = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, rMid, R.muS) * atm.sunRadToLum.xyz;
  let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, rMid, R.muS) * atm.skyRadToLum.xyz + R.nightAmb;
  let muSun = max(R.sunDir.y, 0.0);
  let ph0 = vec4<f32>(lanePhase(R.nu, 1.0, ice), lanePhase(R.nu, 0.5, ice), lanePhase(R.nu, 0.25, ice), lanePhase(R.nu, 0.125, ice));
  let ph1 = vec4<f32>(lanePhase(R.nu, 0.0625, ice), vec3<f32>(1.0 / (4.0 * PI)));
  let sigma = L.geom.z;

  var light = vec3<f32>(0.0);
  var trans = 1.0;
  for (var i = 0; i < 16; i++) {
    if (i >= steps || trans < 0.015) { break; }
    let t = d0 + (f32(i) + mix(0.5, R.jitter, 0.5)) * dt;
    let h = R.eyeKm + R.rd.y * t + t * t * (1.0 - R.rd.y * R.rd.y) / (2.0 * botR);
    let hf = clamp((h - baseKm) / thick, 0.0, 1.0);
    let pKm = vec2<f32>(R.rd.x, -R.rd.z) * t;
    let dens = laneDensity(L, pKm, hf, footM, true);
    if (dens <= 1e-3) { continue; }
    let ext = dens * sigma;

    // 해 쪽 광학두께: 빙정 층은 닫힌 식, 물방울 층은 두 점
    let up = (1.0 - hf) * thick;
    var sunTau = ext * up * 0.45 / max(muSun, 0.18);
    if (ice < 0.5) {
      let sLen = min(up / max(muSun, 0.16), 4.2);
      let sHoriz = vec2<f32>(R.sunDir.x, -R.sunDir.z);
      let sFoot = max(footM, sLen * 180.0);
      let q1 = sLen * 0.16;
      let q2 = sLen * 0.62;
      let s1 = laneDensity(L, pKm + sHoriz * q1, clamp(hf + R.sunDir.y * q1 / thick, 0.0, 1.0), sFoot, false);
      // 이미 가려진 뒤쪽 표본은 가까운 한 점으로 충분
      var s2 = s1;
      if (trans > 0.25) {
        s2 = laneDensity(L, pKm + sHoriz * q2, clamp(hf + R.sunDir.y * q2 / thick, 0.0, 1.0), sFoot, false);
      }
      sunTau = sigma * sLen * (0.34 * s1 + 0.66 * s2);
    }
    let tauAbove = ext * up * 0.72;
    let tauTotal = ext * thick * 0.72;
    let tauBelow = ext * hf * thick * 0.72;

    let direct = sunIrr * multiScatter(sunTau, R.nu, ph0, ph1);
    let deck = sunIrr * (muSun * diffuseField(tauAbove, tauTotal) * (0.35 / PI));
    let sky = skyIrr * (mix(0.34, 0.62, hf) * mix(1.0, 0.55, clamp(tauAbove * 0.12, 0.0, 1.0)) / PI);
    let ground = (sunIrr * muSun * 0.55 + skyIrr * 0.22) * (0.14 / (2.0 * PI)) * exp(-0.35 * tauBelow);
    let cityBounce = computeCityBounce(baseKm, t, hf, tauBelow, R.urbanW, R.hazeExt);

    let st = exp(-ext * dt);
    light += trans * (direct + deck + sky + ground + cityBounce) * (1.0 - st);
    trans *= st;
  }

  let alpha = 1.0 - trans;
  if (alpha < 0.002) { return clear; }
  // 공중 원근: 구름까지의 투과율과, 그 구간에서 더해진 하늘빛(전체 하늘빛의 비율)
  let segT = airToCloud(R.r0, baseKm, d0);
  let topT = getTransmittanceToTop(atm, transmittanceTex, linearSamp, R.r0, R.mu);
  let inFrac = clamp((vec3<f32>(1.0) - segT) / max(vec3<f32>(1.0) - topT, vec3<f32>(1e-3)), vec3<f32>(0.0), vec3<f32>(1.0));
  let farFade = 1.0 - smoothstep(farKm * 0.6, farKm, d0);
  let k = farFade * cloud.altTime.y;
  return vec4<f32>((light * segT + R.skyRad * inFrac * alpha) * k, 1.0 - alpha * k);
}

// 무늬 잡음(−1.5..1.5) — WebGL2 의 3차원 결 타일 자리
fn waveNoise(p: vec3<f32>) -> f32 {
  return clamp((noise3(p * 8.0) - 0.5) / 0.30, -1.5, 1.5);
}

// 채우기 덱 밀도(customCloudRaymarch2 의 lane0Wave 와 같은 식). x: 밀도, y: 덮임 0..1, z: 단면 안 높이 0..1
// det: 잔무늬 몫 0..1(먼 곳은 0 = 평균값으로 깎음), 음수면 깎지 않음(해 쪽 표본)
fn waveDensity(pM: vec2<f32>, altKm: f32, det: f32) -> vec3<f32> {
  let hf = (altKm - cloud.waveGeom.x) / max(cloud.waveGeom.y - cloud.waveGeom.x, 0.05);
  if (hf <= 0.0 || hf >= 1.0) { return vec3<f32>(0.0); }
  let altM = altKm * 1000.0;
  let d0 = cloud.waveBox.w;
  let wxy = pM + cloud.waveDrift.xy + cloud.waveDrift.zw * ((hf - 0.5) * 520.0);
  let wv = textureSampleLevel(waveTex, repeatSamp, vec3<f32>(wxy / cloud.waveBox.x + 0.5, hf), 0.0).r;
  var ws = wv - cloud.waveP.x;
  if (det > 0.01 && abs(ws) < 1.8) {
    let q1 = vec3<f32>(wxy.x, altM * 1.15, wxy.y) * 0.00038 + vec3<f32>(d0 * 0.055, 0.0, -d0 * 0.041);
    let r2 = (textureSampleLevel(noiseTex, repeatSamp, wxy * 0.00042 + vec2<f32>(d0 * 0.028, -d0 * 0.022), 0.0).a - 0.5) * 2.0;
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
      let fine = textureSampleLevel(noiseTex, repeatSamp, wxy * 0.00032 + vec2<f32>(d0 * 0.018, -d0 * 0.013), 0.0).a;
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
  let sunIrr = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, rBase, R.muS) * atm.sunRadToLum.xyz;
  let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, rBase, R.muS) * atm.skyRadToLum.xyz + R.nightAmb;
  let muSun = max(R.sunDir.y, 0.0);
  let ph0 = vec4<f32>(lanePhase(R.nu, 1.0, 0.0), lanePhase(R.nu, 0.5, 0.0), lanePhase(R.nu, 0.25, 0.0), lanePhase(R.nu, 0.125, 0.0));
  let ph1 = vec4<f32>(lanePhase(R.nu, 0.0625, 0.0), vec3<f32>(1.0 / (4.0 * PI)));
  let sunH = vec2<f32>(R.sunDir.x, -R.sunDir.z);
  let mu0 = sqrt(muSun * muSun + 0.0625 * smoothstep(-0.015, 0.14, R.sunDir.y)) * smoothstep(-0.018, 0.035, R.sunDir.y);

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
    let up = max(topKm - h, 0.0);
    let sLen = min(up / max(muSun, 0.16), 8.0);
    var sunTau = 0.0;
    if (muSun > 0.0) {
      let q1 = sLen * 0.12;
      let q2 = sLen * 0.55;
      let s1 = waveDensity(pM + sunH * (q1 * 1000.0), h + R.sunDir.y * q1, -1.0).x;
      let s2 = waveDensity(pM + sunH * (q2 * 1000.0), h + R.sunDir.y * q2, -1.0).x;
      sunTau = sigma * sLen * (0.30 * s1 + 0.70 * s2);
    }
    let tauAbove = w.y * (1.0 - w.z) * profThickKm * sigma;
    let tauTotal = tauAbove / max(1.0 - clamp(w.z, 0.0, 0.96), 0.12);
    let direct = sunIrr * multiScatter(sunTau, R.nu, ph0, ph1);
    // 덱 속 확산광 — WebGL2 의 파동 덱 식(customCloudRaymarch3 deckDiffTerm · gSkyOld)과 같음
    let dSun = diffuseFieldK(tauAbove, tauTotal, 1.0 / max(mu0, 0.03));
    let back = mix(1.0, 0.58 + 0.42 * exp(-0.18 * max(0.0, tauTotal - 1.5)), smoothstep(0.15, 0.88, R.nu));
    let tCol = 1.0 / (1.0 + 0.1125 * tauTotal);
    let slope = max(0.0, 1.0 + clamp(tCol / max(dSun, 1e-3), 0.0, 1.0) * R.rd.y);
    let deck = (sunIrr * (back * mu0 * 0.428571 * (1.0 + 2.0 * max(0.05, mu0)) * dSun) + skyIrr * diffuseField(tauAbove, tauTotal)) * (0.159155 * slope);
    let sky = skyIrr * (0.159155 * exp(-0.24 * tauAbove) * (0.58 + 0.42 * w.z) * mix(0.62, 1.0, exp(-0.18 * sunTau)));
    // 땅 · 도시 빛이 올라오는 길의 두께 — 바로 아래(밑면까지의 가운데)를 한 번 읽음. 우묵하게 빈 자리는 얇게 셈.
    let below = max(h - baseKm, 0.0);
    let tauBelow = sigma * below * waveDensity(pM, h - 0.5 * below, -1.0).x;
    let ground = (sunIrr * muSun * 0.55 + skyIrr * 0.22) * (0.14 / (2.0 * PI)) * exp(-0.35 * tauBelow);
    let city = computeCityBounce(cloud.waveBox.y * 0.001, t, w.z, tauBelow, R.urbanW, R.hazeExt);
    let st = exp(-ext * dt);
    light += trans * (direct + deck + sky + ground + city) * (1.0 - st);
    trans *= st;
  }
  let alpha = 1.0 - trans;
  if (alpha < 0.002) { return clear; }
  let segT = airToCloud(R.r0, baseKm, d0);
  let topT = getTransmittanceToTop(atm, transmittanceTex, linearSamp, R.r0, R.mu);
  let inFrac = clamp((vec3<f32>(1.0) - segT) / max(vec3<f32>(1.0) - topT, vec3<f32>(1e-3)), vec3<f32>(0.0), vec3<f32>(1.0));
  let k = (1.0 - smoothstep(farKm * 0.75, farKm, d0)) * cloud.altTime.y;
  // 덱과 눈 사이 공기빛: 덮인 만큼은 맑은 하늘빛이 아니라 덱 밑면(휘도 L)과 땅(반사율 0.14)이 비추는 빛 — 고른 빛 속의 산란은 그 평균 휘도로 수렴
  let under = light * (0.57 * (1.0 - segT));
  let air = mix(R.skyRad * inFrac * alpha, under, cloud.waveP.w);
  return vec4<f32>((light * segT + air) * k, 1.0 - alpha * k);
}

// 저고도(지평선 부근) 원거리 2D 구름 껍질 — 3D 레이마치 경계 너머 지평선 띠를 가볍게 이어 줌
fn evalFarShellLane(
  L: CloudLane,
  R: LaneRay,
  topT: vec3<f32>,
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

  let pKm = vec2<f32>(R.rd.x, -R.rd.z) * tShell;
  let tileKm = max(cloud.altTime.z, 1.0);
  let uv = pKm / tileKm;
  let ch = i32(clamp(L.geom.w, 0.0, 3.0));
  let pixM = tShell * 1000.0 * cloud.wind.w;
  let footM = pixM / sqrt(max(sinEl, 0.02));
  let ice = L.shape.x;
  let soft = smoothstep(0.45, 0.85, ice);
  let lod = clamp(max(log2(max(footM, 1.0) / (tileKm * 3.90625)), 1.6 * soft), 0.8, 3.5);

  let a = weatherLife(uv + L.drift.xy, lod, ch);
  let uvB = mat2x2<f32>(0.7986355, 0.6018150, -0.6018150, 0.7986355) * uv * 0.618034 + L.drift.zw;
  let b = weatherLife(uvB, lod, ch);
  let pd = pKm + L.wind.zw;
  var cov = sheetMix(a, b, sheetWeight(pd));
  if (cov <= 1e-4 && L.macroCover.x >= 0.0) { return clear; }

  let ls = genusLsField(pd);
  let lsExp = exp(-0.45 * (1.0 - 0.65 * L.env.z) * 0.75 * (2.0 * ls - 1.0));
  cov = pow(max(cov, 1e-4), lsExp);

  let sMid = L.macroCover.x;
  let sLo = L.macroCover.y;
  let sHi = L.macroCover.z;
  let lamCyc = max(L.cell.y, 1.5);
  let cycFade = 1.0 - smoothstep(lamCyc * 500.0, lamCyc * 2000.0, footM);
  var sCut = sMid;
  if (cycFade > 0.01 && L.macroCover.w >= 0.0) {
    let cyc = cycleField(pd, lamCyc, L.macroCover.w) * cycFade;
    sCut = select(mix(sMid, sLo, -cyc), mix(sMid, sHi, cyc), cyc >= 0.0);
    if (sCut <= 0.001 && abs(cyc) > 0.01) {
      cov = clamp(cov + 0.15 * cyc, 1e-4, 1.0);
    }
  }
  if (sCut > 0.001) {
    let lin = clamp((cov - sCut) / max(1.0 - sCut, 1e-3), 0.0, 1.0);
    if (lin <= 1e-4) { return clear; }
    let edgePow = mix(1.0, mix(1.65, 1.10, clamp(L.env.w, 0.0, 1.0)), clamp(sCut * 1.25, 0.0, 1.0));
    cov = pow(lin, edgePow);
  } else if (sCut < -0.001) {
    cov = (cov - sCut) / (1.0 - sCut);
  }
  if (cov <= 1e-4) { return clear; }

  let floorW = smoothstep(0.05, 0.25, L.env.z);
  let floorMask = max(smoothstep(0.18, 0.68, cov), smoothstep(0.004, 0.12, cov) * floorW);
  cov = mix(cov, mix(L.env.z, 1.0, cov), floorMask * (0.45 + 0.40 * floorW));
  let dens = pow(max(cov, 1e-4), clamp(L.shape.w, 0.35, 2.2)) * smoothstep(0.0, 0.02, cov);
  if (dens <= 0.002) { return clear; }

  let tauCol = min(10.0, L.geom.z * thick * 0.38) * dens;
  let tauRay = tauCol / max(sinEl, 0.075);
  let alpha = (1.0 - exp(-tauRay)) * shellFade;
  if (alpha <= 0.003) { return clear; }

  let rMid = clampRadius(atm, rShell);
  let hitPos = vec3<f32>(R.rd.x * tShell, R.r0 + R.mu * tShell, R.rd.z * tShell);
  let hitUp = normalize(hitPos);
  let muSunHit = clampCosine(dot(hitUp, R.sunDir));
  let sunIrr = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, rMid, muSunHit) * atm.sunRadToLum.xyz;
  let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, rMid, muSunHit) * atm.skyRadToLum.xyz + R.nightAmb;

  let ph0 = vec4<f32>(lanePhase(R.nu, 1.0, ice), lanePhase(R.nu, 0.5, ice), lanePhase(R.nu, 0.25, ice), lanePhase(R.nu, 0.125, ice));
  let ph1 = vec4<f32>(lanePhase(R.nu, 0.0625, ice), vec3<f32>(1.0 / (4.0 * PI)));
  let muSunPos = max(muSunHit, 0.0);
  let sunTau = clamp(tauCol * 0.50 / max(muSunPos, 0.16), 0.0, 24.0);
  let direct = sunIrr * multiScatter(sunTau, R.nu, ph0, ph1);
  let deck = sunIrr * (muSunPos * diffuseField(tauCol * 0.5, tauCol) * (0.35 / PI));
  let sky = skyIrr * (0.48 * mix(1.0, 0.55, clamp(tauCol * 0.06, 0.0, 1.0)) / PI);
  let ground = (sunIrr * muSunPos * 0.55 + skyIrr * 0.22) * (0.14 / (2.0 * PI)) * exp(-0.18 * tauCol);
  let cityBounce = computeCityBounce(baseKm, tShell, 0.12, tauCol * 0.25, R.urbanW, R.hazeExt);
  let cloudLit = direct + deck + sky + ground + cityBounce;

  let segT = airToCloud(R.r0, midAltKm, tShell);
  let inFrac = clamp((vec3<f32>(1.0) - segT) / max(vec3<f32>(1.0) - topT, vec3<f32>(1e-3)), vec3<f32>(0.0), vec3<f32>(1.0));
  let outLight = (cloudLit * segT + R.skyRad * inFrac) * alpha;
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
  let lowActive = select(lowCov > 0.01, lowCov > 0.005 || cloud.lowLane.macroCover.x < 0.995, lowLaneOn);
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
  let nightW = 1.0 - smoothstep(-0.18, 0.04, cloud.sun.w);
  let urbanW = clamp(cloud.lifeParams.z, 0.0, 1.0) * nightW;
  let hazeExt = max(cloud.lifeParams.w, 0.0);
  let moonUp = smoothstep(-0.02, 0.10, moonDir.y) * cloud.moon.w;
  let nightAmb = (vec3<f32>(0.00055, 0.00072, 0.0011) * moonUp + vec3<f32>(0.00018, 0.00026, 0.00042)) * nightW;

  // 원거리 대기 산란광(구름에 공중 원근 합성용)
  let horizonScat = (
    sampleScattering3D(atm, scatteringTex, linearSamp, r0, mu, muS, nu, false) * rayleighPhase(nu) +
    sampleScattering3D(atm, singleMieTex, linearSamp, r0, mu, muS, nu, false) * miePhase(atm.radiiAndMieG.z, nu)
  ) * atm.skyRadToLum.xyz + vec3<f32>(0.00018, 0.00028, 0.00048) * nightW
    + computeUrbanSkyGlow(rd.y, urbanW, hazeExt);

  var totalLight = vec3<f32>(0.0);
  var totalTrans = 1.0;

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
      let steps = select(14, 24, highQ);
      let dt = (maxDist - d0) / f32(steps);
      let jitter = hash21(in.pos.xy + vec2<f32>(cloud.altTime.w * 7.1, 3.3)) * dt;
      let mid = d0 + (maxDist - d0) * 0.5;
      let muLocal = max((r0 * mu + mid) / (botR + lowBase + lowThick * 0.5), 0.02);
      let pixM = mid * 1000.0 * cloud.wind.w;
      let footM = max(pixM / sqrt(muLocal), dt * 1000.0 * sqrt(max(1.0 - muLocal * muLocal, 0.0)) * 0.22);

      let rCloud = clampRadius(atm, botR + lowBase + lowThick * 0.5);
      let sunIrr = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, rCloud, muS)
                 * atm.sunRadToLum.xyz * smoothstep(-0.04, 0.05, sunDir.y);
      let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, rCloud, muS) * atm.skyRadToLum.xyz + nightAmb;
      let muSun = max(sunDir.y, 0.0);
      let ph0 = vec4<f32>(lanePhase(nu, 1.0, 0.0), lanePhase(nu, 0.5, 0.0), lanePhase(nu, 0.25, 0.0), lanePhase(nu, 0.125, 0.0));
      let ph1 = vec4<f32>(lanePhase(nu, 0.0625, 0.0), vec3<f32>(1.0 / (4.0 * PI)));

      var lowLight = vec3<f32>(0.0);
      var lowTrans = 1.0;
      let sigmaE = select(mix(0.65, 1.35, lowCov), cloud.lowLane.geom.z, lowLaneOn);

      for (var i = 0; i < 24; i++) {
        if (i >= steps || lowTrans < 0.02) { break; }
        let dist = d0 + (f32(i) + 0.5) * dt + jitter * 0.5;
        let p = vec3<f32>(rd.x * dist, eyeKm + rd.y * dist - (dist * dist) / (2.0 * botR), rd.z * dist);
        var dens = 0.0;
        if (lowLaneOn) {
          dens = sampleLowWeatherDensity(cloud.lowLane, p, lowBase, lowTop, footM, true);
        } else {
          dens = sampleLowDensity(p, lowBase, lowTop, lowCov, windVec);
        }
        if (dens > 0.003) {
          // 태양 방향 3-tap 광학두께 샘플링 (구름 자체 음영)
          var sunTau = 0.0;
          let sunStep = lowThick * 0.28;
          let sFoot = max(footM, sunStep * 250.0);
          for (var s = 1; s <= 3; s++) {
            let sp = p + sunDir * (f32(s) * sunStep);
            var sdens = 0.0;
            if (lowLaneOn) {
              sdens = sampleLowWeatherDensity(cloud.lowLane, sp, lowBase, lowTop, sFoot, false);
            } else {
              sdens = sampleLowDensity(sp, lowBase, lowTop, lowCov, windVec);
            }
            sunTau += sdens * sunStep * sigmaE;
          }

          let stepExt = dens * dt * sigmaE;
          let stepTrans = exp(-stepExt);
          let hNorm = clamp((p.y - lowBase) / max(lowThick, 0.1), 0.0, 1.0);
          if (lowLaneOn) {
            let up = (1.0 - hNorm) * lowThick;
            let tauAbove = dens * sigmaE * up * 0.72;
            let tauTotal = dens * sigmaE * lowThick * 0.72;
            let tauBelow = dens * sigmaE * hNorm * lowThick * 0.72;
            let direct = sunIrr * multiScatter(sunTau, nu, ph0, ph1);
            let deck = sunIrr * (muSun * diffuseField(tauAbove, tauTotal) * (0.35 / PI));
            let sky = skyIrr * (mix(0.30, 0.62, hNorm) * mix(1.0, 0.55, clamp(tauAbove * 0.12, 0.0, 1.0)) / PI);
            let ground = (sunIrr * muSun * 0.55 + skyIrr * 0.22) * (0.14 / (2.0 * PI)) * exp(-0.35 * tauBelow);
            let cityBounce = computeCityBounce(lowBase, dist, hNorm, tauBelow, urbanW, hazeExt);
            lowLight += lowTrans * (direct + deck + sky + ground + cityBounce) * (1.0 - stepTrans);
          } else {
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
        let segT = airToCloud(r0, lowBase, d0);
        let topT = getTransmittanceToTop(atm, transmittanceTex, linearSamp, r0, mu);
        let inFrac = clamp((vec3<f32>(1.0) - segT) / max(vec3<f32>(1.0) - topT, vec3<f32>(1e-3)), vec3<f32>(0.0), vec3<f32>(1.0));
        let farFade = 1.0 - smoothstep(farLimitKm * 0.6, farLimitKm, d0);
        let lowAlpha = (1.0 - lowTrans) * farFade;
        totalLight += totalTrans * (lowLight * segT * farFade + horizonScat * inFrac * lowAlpha);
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
  var ray: LaneRay;
  if (laneN > 0 || needFarShell || waveOn) {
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
    ray.skyRad = horizonScat;
    ray.urbanW = urbanW;
    ray.hazeExt = hazeExt;
  }
  // 채우기 덱(저 · 중층 합친 층) — 편운(저층 칸) 위, 상층 아래
  if (waveOn && totalTrans > 0.02) {
    let c = marchWave(ray);
    totalLight += totalTrans * c.rgb;
    totalTrans *= c.a;
  }
  if (laneN > 0) {
    for (var li = 0; li < LANES; li++) {
      if (li >= laneN || totalTrans < 0.02) { break; }
      let c = marchLane(cloud.lanes[li], ray);
      totalLight += totalTrans * c.rgb;
      totalTrans *= c.a;
    }
  }

  // ── 3) 저고도 원거리 2D 구름 껍질 (3D 레이마치 경계 너머 지평선 연속성) ──
  if (needFarShell && totalTrans > 0.02) {
    let elevFade = smoothstep(0.0, 0.008, rd.y) * smoothstep(0.35, 0.22, rd.y);
    if (elevFade > 0.002) {
      let topT = getTransmittanceToTop(atm, transmittanceTex, linearSamp, r0, mu);
      if (lowLaneOn && lowActive) {
        let c = evalFarShellLane(cloud.lowLane, ray, topT, 18.0, 30.0, 155.0, 220.0, elevFade);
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
          let c = evalFarShellLane(cloud.lanes[li], ray, topT, farKm * 0.55, farKm * 0.85, farKm * 0.85, maxFar, laneFade);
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
  return textureSampleLevel(cloudHalfTex, linearSamp, in.uv, 0.0);
}
`;
