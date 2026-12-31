/**
 * earthGlobe.wgsl.ts — 순수 WebGPU(WGSL) 해석적 지구본 · 위성 시점 통합 셰이더.
 *
 * - 단일 풀스크린 삼각형(정점 버퍼 0)으로 지구 구(R = 6371km)와 대기 껍질(R = 6471km)을 해석적으로 교차합니다.
 * - mode=0: 우주/지구본 시점 (Blue Marble · 해저 수심 · 지형 기복 음영 · 구름 · 야간 불빛 · 황혼 터미네이터 · 일몰 등시선 · 대기 산란 림 · 별빛)
 * - mode=1: 위성 고고도 시점 (20~200km, 요/틸트 지원, 곡률 있는 푸른 수평선과 대기 연무)
 */

export const EARTH_GLOBE_WGSL = /* wgsl */ `
struct EarthUniforms {
  // x=width, y=height, z=fovTanY, w=mode (0=globe, 1=satellite)
  viewport: vec4<f32>,
  // xyz=camera position (km, Earth-centered), w=altKm
  camPos: vec4<f32>,
  // xyz=camera forward unit vector, w=timeSec
  camFwd: vec4<f32>,
  // xyz=camera right unit vector, w=hasNightTex (0/1)
  camRight: vec4<f32>,
  // xyz=camera up unit vector, w=showIsoline (0/1)
  camUp: vec4<f32>,
  // xyz=subsolar unit vector, w=cloudAlpha
  sunDir: vec4<f32>,
  // xyz=sublunar unit vector, w=moonFrac
  moonDir: vec4<f32>,
  // xyz=home beacon unit vector, w=showHomePin (0/1)
  homeDir: vec4<f32>,
  // x=hasAlbedoTex, y=hasSdfTex, z=hasElevTex, w=hasBathyTex
  texFlags: vec4<f32>,
  // x=hasCloudTex, y=exposure, z=nightLightScale, w=pad
  misc: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: EarthUniforms;
@group(0) @binding(1) var sampLinear: sampler;
@group(0) @binding(2) var albedoTex: texture_2d<f32>;
@group(0) @binding(3) var sdfTex: texture_2d<f32>;
@group(0) @binding(4) var elevTex: texture_2d<f32>;
@group(0) @binding(5) var bathyTex: texture_2d<f32>;
@group(0) @binding(6) var cloudTex: texture_2d<f32>;
@group(0) @binding(7) var nightTex: texture_2d<f32>;

const PI: f32 = 3.14159265359;
const R_EARTH: f32 = 6371.0;
const R_ATM: f32 = 6475.0;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vsMain(@builtin(vertex_index) vid: u32) -> VsOut {
  var p = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let pos = p[vid];
  var out: VsOut;
  out.pos = vec4<f32>(pos, 0.0, 1.0);
  out.uv = vec2<f32>(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  return out;
}

fn earthDirToUv(n: vec3<f32>) -> vec2<f32> {
  let lat = asin(clamp(n.y, -1.0, 1.0));
  let lon = atan2(n.x, n.z);
  let uu = fract(lon / (2.0 * PI) + 0.5);
  let vv = clamp(0.5 - lat / PI, 0.001, 0.999);
  return vec2<f32>(uu, vv);
}

fn intersectSphere(ro: vec3<f32>, rd: vec3<f32>, radius: f32) -> vec2<f32> {
  let b = dot(ro, rd);
  let c = dot(ro, ro) - radius * radius;
  let disc = b * b - c;
  if (disc < 0.0) {
    return vec2<f32>(-1.0, -1.0);
  }
  let sq = sqrt(disc);
  return vec2<f32>(-b - sq, -b + sq);
}

fn hash21(p: vec2<f32>) -> f32 {
  var p3 = fract(vec3<f32>(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

fn starBackdrop(rd: vec3<f32>) -> vec3<f32> {
  var col = vec3<f32>(0.0028, 0.0046, 0.011);
  let lat = asin(clamp(rd.y, -1.0, 1.0));
  let lon = atan2(rd.x, rd.z);
  // 은은한 은하수 띠
  let gal = abs(dot(rd, normalize(vec3<f32>(0.42, 0.78, -0.46))));
  let band = exp(-gal * gal * 22.0);
  col += vec3<f32>(0.016, 0.022, 0.042) * band;
  // 선명하고 가벼운 절차적 별
  let grid = vec2<f32>(lon * 120.0, lat * 120.0);
  let cell = floor(grid);
  let f = fract(grid) - 0.5;
  let rnd = hash21(cell);
  if (rnd > 0.992) {
    let jitter = vec2<f32>(hash21(cell + 13.7), hash21(cell + 41.3)) - 0.5;
    let d = length(f - jitter * 0.5);
    let bright = (rnd - 0.992) / 0.008;
    let star = exp(-d * d * 180.0) * (0.45 + 1.15 * bright);
    let tint = mix(vec3<f32>(0.78, 0.87, 1.0), vec3<f32>(1.0, 0.90, 0.74), hash21(cell + 7.1));
    col += tint * star * 0.75;
  }
  return col;
}

fn sampleEarthColor(uv: vec2<f32>, n: vec3<f32>) -> vec4<f32> {
  // rgb = linear albedo, a = land mask [0..1]
  var land = 0.0;
  if (u.texFlags.y > 0.5) {
    let sdf = textureSampleLevel(sdfTex, sampLinear, uv, 0.0).r;
    land = smoothstep(0.47, 0.53, sdf);
  }
  var bathy = 0.35;
  if (u.texFlags.w > 0.5) {
    bathy = textureSampleLevel(bathyTex, sampLinear, uv, 0.0).r;
  }
  let deepSea = vec3<f32>(0.006, 0.020, 0.062);
  let midSea = vec3<f32>(0.012, 0.056, 0.132);
  let shelfSea = vec3<f32>(0.028, 0.128, 0.195);
  var seaCol = mix(midSea, deepSea, smoothstep(0.08, 0.78, bathy));
  seaCol = mix(shelfSea, seaCol, smoothstep(0.0, 0.16, bathy));

  var col = seaCol;
  if (u.texFlags.x > 0.5) {
    let texSrgb = textureSampleLevel(albedoTex, sampLinear, uv, 0.0).rgb;
    let texLin = pow(max(texSrgb, vec3<f32>(0.0)), vec3<f32>(2.2));
    // 육지는 실제 위성영상 그대로, 바다는 깊은 색감 보존 + 해안선 수심 블렌딩
    col = mix(mix(seaCol, texLin * 1.12, 0.36), texLin * 1.08, land);
  } else {
    let fallbackLand = vec3<f32>(0.11, 0.16, 0.09);
    col = mix(seaCol, fallbackLand, land);
  }
  return vec4<f32>(col, land);
}

fn srgbEncode(x: vec3<f32>) -> vec3<f32> {
  let c = max(x, vec3<f32>(0.0));
  let mapped = c / (c + vec3<f32>(0.85));
  return pow(clamp(mapped * 1.18, vec3<f32>(0.0), vec3<f32>(1.0)), vec3<f32>(1.0 / 2.2));
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let aspect = u.viewport.x / max(1.0, u.viewport.y);
  let ndc = vec2<f32>(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let tanY = u.viewport.z;
  let rd = normalize(u.camFwd.xyz + u.camRight.xyz * (ndc.x * aspect * tanY) + u.camUp.xyz * (ndc.y * tanY));
  let ro = u.camPos.xyz;
  let sun = normalize(u.sunDir.xyz);
  let moon = normalize(u.moonDir.xyz);
  let moonFrac = clamp(u.moonDir.w, 0.0, 1.0);
  let altKm = u.camPos.w;
  let isSat = u.viewport.w > 0.5;

  let hitE = intersectSphere(ro, rd, R_EARTH);
  let hitA = intersectSphere(ro, rd, R_ATM);
  let hitEarth = hitE.x > 0.0;

  var col = starBackdrop(rd);

  // 대기 림(지평선 뒤/가장자리 푸른 산란)
  var atmRim = vec3<f32>(0.0);
  if (hitA.y > 0.0) {
    let tStart = max(hitA.x, 0.0);
    let tEnd = select(hitA.y, hitE.x, hitEarth);
    let segLen = max(0.0, tEnd - tStart);
    let midP = ro + rd * ((tStart + tEnd) * 0.5);
    let midH = max(0.0, length(midP) - R_EARTH);
    let midN = normalize(midP);
    let sunDotM = dot(midN, sun);
    let dayW = smoothstep(-0.22, 0.25, sunDotM);
    let sunsetW = exp(-sunDotM * sunDotM * 26.0) * smoothstep(-0.28, 0.08, sunDotM);
    let optical = clamp(segLen / 1800.0, 0.0, 1.0) * exp(-midH / 28.0);
    let dayAir = mix(vec3<f32>(0.16, 0.42, 0.98), vec3<f32>(0.98, 0.44, 0.16), sunsetW * 0.72);
    atmRim = dayAir * optical * (0.10 + 1.35 * dayW);
  }

  if (!hitEarth) {
    // 우주 배경 + 태양 광륜 + 실제 달 방향 원반(위상 포함) + 대기 광륜
    let sunCos = dot(rd, sun);
    let sunHalo = pow(max(sunCos, 0.0), 420.0) * 1.4 + pow(max(sunCos, 0.0), 24.0) * 0.10;
    col += vec3<f32>(1.0, 0.92, 0.78) * sunHalo;

    let moonCos = clamp(dot(rd, moon), -1.0, 1.0);
    let moonAng = acos(moonCos);
    let moonR = 0.022;
    if (moonAng < moonR * 2.5) {
      let disc = 1.0 - smoothstep(moonR * 0.88, moonR * 1.04, moonAng);
      let moonHalo = exp(-pow(moonAng / (moonR * 1.8), 2.0)) * 0.14 * (0.25 + 0.75 * moonFrac);
      let mEast = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), moon));
      let mUp = normalize(cross(moon, mEast));
      let localX = dot(rd - moon * moonCos, mEast) / moonR;
      let localY = dot(rd - moon * moonCos, mUp) / moonR;
      let r2 = clamp(localX * localX + localY * localY, 0.0, 1.0);
      let mNormal = normalize(-moon * sqrt(max(0.0, 1.0 - r2)) + mEast * localX + mUp * localY);
      let mLit = smoothstep(-0.08, 0.12, dot(mNormal, sun));
      let maria = 0.82 + 0.18 * sin(localX * 5.2 + localY * 3.1);
      let moonCol = vec3<f32>(0.88, 0.90, 0.95) * maria * (0.04 + 1.05 * mLit);
      col = mix(col, moonCol, disc);
      col += vec3<f32>(0.75, 0.82, 0.96) * moonHalo;
    }

    col += atmRim * 1.15;
    return vec4<f32>(srgbEncode(col * u.misc.y), 1.0);
  }

  let p = ro + rd * hitE.x;
  let n = normalize(p);
  let uv = earthDirToUv(n);
  let surf = sampleEarthColor(uv, n);
  var alb = surf.rgb;
  let land = surf.a;

  // 지형 기복(산맥 음영)
  var nLit = n;
  if (u.texFlags.z > 0.5 && land > 0.15) {
    let du = 1.0 / 2048.0;
    let dv = 1.0 / 1024.0;
    let hL = textureSampleLevel(elevTex, sampLinear, uv - vec2<f32>(du, 0.0), 0.0).r;
    let hR = textureSampleLevel(elevTex, sampLinear, uv + vec2<f32>(du, 0.0), 0.0).r;
    let hD = textureSampleLevel(elevTex, sampLinear, uv + vec2<f32>(0.0, dv), 0.0).r;
    let hU = textureSampleLevel(elevTex, sampLinear, uv - vec2<f32>(0.0, dv), 0.0).r;
    let east = normalize(vec3<f32>(cos(atan2(n.x, n.z)), 0.0, -sin(atan2(n.x, n.z))));
    let north = normalize(cross(n, east));
    let relief = select(2.6, 4.2, isSat) * land;
    nLit = normalize(n + east * ((hL - hR) * relief) + north * ((hD - hU) * relief));
  }

  let sunDot = dot(n, sun);
  let ndl = max(dot(nLit, sun), 0.0);
  let twilight = smoothstep(-0.14, 0.12, sunDot);
  let viewDir = -rd;
  let nv = max(dot(n, viewDir), 0.0);

  // 낮 조명(산맥 음영 포함) + 황혼 따뜻한 띠 + 야간 달빛
  let sunsetBand = exp(-sunDot * sunDot * 52.0);
  let sunCol = mix(vec3<f32>(1.0, 0.96, 0.90), vec3<f32>(1.0, 0.52, 0.24), sunsetBand * 0.78);
  let moonNdl = max(dot(nLit, moon), 0.0);
  let moonGlow = vec3<f32>(0.10, 0.16, 0.28) * moonNdl * moonFrac * smoothstep(0.08, -0.15, sunDot) * 0.48;
  var surfaceCol = alb * (0.018 + (0.08 * twilight + 1.48 * ndl) * sunCol + moonGlow);

  // 바다 태양 반사 하이라이트
  if (land < 0.85 && sunDot > -0.02) {
    let halfV = normalize(sun + viewDir);
    let spec = pow(max(dot(n, halfV), 0.0), select(44.0, 64.0, isSat)) * (1.0 - land);
    surfaceCol += sunCol * spec * 0.42 * smoothstep(-0.02, 0.18, sunDot);
  }

  // 구름 층 (해 뜨고 지는 경계에서 주황빛으로 물듦)
  if (u.texFlags.x > 0.5 && u.misc.x > 0.5 && u.sunDir.w > 0.005) {
    let cld = textureSampleLevel(cloudTex, sampLinear, uv, 0.0).r;
    let cldMask = smoothstep(0.18, 0.82, cld) * u.sunDir.w;
    let cldCol = mix(vec3<f32>(0.90, 0.93, 0.98), vec3<f32>(1.0, 0.58, 0.30), sunsetBand * 0.85);
    let cldLit = cldCol * (0.02 + 1.32 * smoothstep(-0.08, 0.25, sunDot));
    surfaceCol = mix(surfaceCol, cldLit, cldMask * select(0.76, 0.55, isSat));
  }

  // 야간 도시 불빛 (실제 lights_v1.bin 텍스처 우선)
  let nightW = smoothstep(0.06, -0.14, sunDot) * u.misc.z;
  if (nightW > 0.005 && land > 0.12) {
    var cityLum = 0.0;
    if (u.camRight.w > 0.5) {
      cityLum = textureSampleLevel(nightTex, sampLinear, uv, 0.0).r;
      // 비선형 감마 확장으로 중소도시와 대도시 대비를 자연스럽게 표현
      cityLum = pow(clamp(cityLum, 0.0, 1.0), 0.72) * 1.15;
    } else {
      // nightTex 로딩 전 가벼운 절차적 해안/저위도 점광 폴백
      let latAbs = abs(n.y);
      let coast = smoothstep(0.0, 0.45, land) * (1.0 - smoothstep(0.55, 0.95, land));
      let n1 = hash21(floor(uv * vec2<f32>(420.0, 210.0)));
      cityLum = coast * smoothstep(0.72, 0.98, n1) * (1.0 - smoothstep(0.65, 0.92, latAbs)) * 0.45;
    }
    let cityTint = mix(vec3<f32>(1.0, 0.60, 0.24), vec3<f32>(1.0, 0.84, 0.56), clamp(cityLum, 0.0, 1.0));
    surfaceCol += cityTint * cityLum * nightW * 0.95;
  }

  // 대기 원근 산란(프레넬 림 + 위성 모드 지평선 연무)
  let fresnel = pow(1.0 - nv, select(3.2, 2.5, isSat));
  let limbColor = mix(vec3<f32>(0.20, 0.50, 1.0), vec3<f32>(1.0, 0.46, 0.20), sunsetBand * 0.72);
  let limbAmt = fresnel * (0.06 + 0.92 * smoothstep(-0.18, 0.22, sunDot)) * select(0.85, 0.62, isSat);
  surfaceCol = mix(surfaceCol, limbColor * (0.55 + 0.55 * twilight), clamp(limbAmt, 0.0, 0.85));
  if (isSat) {
    let satHaze = clamp((1.0 - nv) * (0.16 + 0.42 * smoothstep(20.0, 200.0, altKm)), 0.0, 0.62);
    surfaceCol = mix(surfaceCol, limbColor * (0.12 + 0.68 * twilight), satHaze);
  }
  surfaceCol += atmRim * 0.35;

  // 황혼 일몰 등시선 하이라이트(우주 모드에서 지구 표면 위 태양 고도 0° 경계)
  if (u.camUp.w > 0.5 && !isSat) {
    let isoLine = exp(-pow(sunDot / 0.009, 2.0));
    surfaceCol = mix(surfaceCol, vec3<f32>(1.0, 0.62, 0.22) * 1.45, isoLine * 0.78);
  }

  // 현재 위치 비콘 핀(시안)
  if (u.homeDir.w > 0.5) {
    let hd = acos(clamp(dot(n, normalize(u.homeDir.xyz)), -1.0, 1.0));
    let pinR = select(0.011, clamp(altKm / 12000.0, 0.0012, 0.008), isSat);
    let core = 1.0 - smoothstep(pinR * 0.45, pinR * 0.85, hd);
    let pulse = 0.5 + 0.5 * sin(u.camFwd.w * 2.8);
    let ringR = pinR * (1.7 + 1.2 * pulse);
    let ring = exp(-pow((hd - ringR) / (pinR * 0.28), 2.0)) * (1.0 - pulse * 0.45);
    surfaceCol = mix(surfaceCol, vec3<f32>(0.22, 0.82, 1.0) * 1.6, clamp(core + ring * 0.7, 0.0, 1.0));
  }

  col = surfaceCol;
  return vec4<f32>(srgbEncode(col * u.misc.y), 1.0);
}
`;
