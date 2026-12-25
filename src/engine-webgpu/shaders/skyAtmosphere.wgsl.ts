/**
 * skyAtmosphere.wgsl.ts — 물리 대기 · 태양 · 달 · 별 · 은하수 WGSL 셰이더.
 *
 * ForeScape 표준 오른손 좌표계(+X = 동, +Y = 천정, +Z = 남 / -Z = 북)로 통일해
 * Phase 2 DEM 지형·해수면·3D 건물과 1:1 정렬됩니다.
 */
import { BRUNETON_COMMON_WGSL } from './brunetonCommon.wgsl';

export const SKY_ATMOSPHERE_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

struct FrameUniforms {
  // x: camAzRad, y: camElRad, z: tanHalfFovY, w: aspect
  cam: vec4<f32>,
  // xyz: sunDir (동+X, 천정+Y, 남+Z), w: sunAltRad
  sun: vec4<f32>,
  // xyz: moonDir (동+X, 천정+Y, 남+Z), w: moonFraction (0..1)
  moon: vec4<f32>,
  // x: eyeAltitudeKm, y: urbanGlow (0..1), z: starBrightness, w: lstRad (지방항성시)
  obs: vec4<f32>,
  // x: latRad, y: showFlags (bit0:sun, bit1:moon, bit2:stars, bit3:milkyway), z: timeSec, w: horizonHazeExt
  flags: vec4<f32>,
};

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var<uniform> frame: FrameUniforms;
@group(0) @binding(2) var transmittanceTex: texture_2d<f32>;
@group(0) @binding(3) var scatteringTex: texture_3d<f32>;
@group(0) @binding(4) var singleMieTex: texture_3d<f32>;
@group(0) @binding(5) var irradianceTex: texture_2d<f32>;
@group(0) @binding(6) var linearSamp: sampler;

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
  // Reverse-Z 원거리 배경(0.0)
  out.pos = vec4<f32>(p, 0.0, 1.0);
  out.ndc = p;
  return out;
}

// ForeScape 표준 좌표계: +X = 동, +Y = 천정, +Z = 남 (-Z = 북)
fn cameraRay(ndc: vec2<f32>) -> vec3<f32> {
  let az = frame.cam.x;
  let el = frame.cam.y;
  let cosEl = cos(el);
  let fwd = vec3<f32>(sin(az) * cosEl, sin(el), -cos(az) * cosEl);
  let right = normalize(vec3<f32>(cos(az), 0.0, sin(az)));
  let up = normalize(cross(right, fwd));
  let tanY = frame.cam.z;
  let tanX = tanY * frame.cam.w;
  return normalize(fwd + right * (ndc.x * tanX) + up * (ndc.y * tanY));
}

// 지평 좌표(동+X, 천정+Y, 남+Z → 북=-rd.z) -> 적도 직교 좌표 (항성시 · 위도 반영)
fn horizonToEquatorial(rd: vec3<f32>, lat: f32, lst: f32) -> vec3<f32> {
  let sinLat = sin(lat);
  let cosLat = cos(lat);
  let north = -rd.z;
  let xHa = rd.y * cosLat - north * sinLat;
  let yHa = -rd.x;
  let zEq = rd.y * sinLat + north * cosLat;
  let cosL = cos(lst);
  let sinL = sin(lst);
  return normalize(vec3<f32>(
    xHa * cosL - yHa * sinL,
    xHa * sinL + yHa * cosL,
    zEq,
  ));
}

fn hash33(p: vec3<f32>) -> vec3<f32> {
  var q = fract(p * vec3<f32>(0.1031, 0.1030, 0.0973));
  q = q + dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yxx) * q.zyx);
}

fn sampleStarLayer(eqDir: vec3<f32>, gridScale: f32, threshold: f32, gain: f32) -> vec3<f32> {
  let p = eqDir * gridScale;
  let cell = floor(p);
  let f = fract(p);
  let rnd = hash33(cell);
  if (rnd.x < threshold) { return vec3<f32>(0.0); }

  let center = 0.2 + 0.6 * rnd;
  let d = length(f - center);
  let starRadius = mix(0.045, 0.11, fract(rnd.y * 17.3));
  let core = exp(-(d * d) / max(starRadius * starRadius * 0.18, 1e-5));

  let temp = rnd.z;
  let starCol = mix(
    vec3<f32>(0.68, 0.80, 1.0),
    mix(vec3<f32>(1.0, 0.98, 0.95), vec3<f32>(1.0, 0.72, 0.48), smoothstep(0.45, 1.0, temp)),
    smoothstep(0.0, 0.55, temp),
  );
  let magPow = pow((rnd.x - threshold) / max(1.0 - threshold, 1e-4), 2.4);
  return starCol * core * magPow * gain;
}

fn sampleMilkyWay(eqDir: vec3<f32>) -> vec3<f32> {
  let galNorth = normalize(vec3<f32>(-0.867666, -0.198076, 0.455984));
  let galCenter = normalize(vec3<f32>(-0.054876, -0.873437, -0.483835));
  let b = abs(dot(eqDir, galNorth));
  let band = exp(-(b * b) * 34.0);
  let bulge = pow(max(dot(eqDir, galCenter), 0.0), 4.0);
  let n1 = sin(eqDir.x * 19.0 + eqDir.y * 13.0) * cos(eqDir.z * 17.0 - eqDir.x * 11.0);
  let n2 = sin(eqDir.y * 37.0 - eqDir.z * 29.0) * 0.5 + 0.5;
  let dustLane = 1.0 - 0.58 * exp(-(b * b) * 180.0) * (0.55 + 0.45 * n2);
  let intensity = band * (0.45 + 0.95 * bulge) * dustLane * (0.85 + 0.15 * n1);
  return vec3<f32>(0.62, 0.70, 0.92) * intensity * 0.00055;
}

fn acesToneMap(x: vec3<f32>) -> vec3<f32> {
  let a = 2.51;
  let b = 0.03;
  let c = 2.43;
  let d = 0.59;
  let e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), vec3<f32>(0.0), vec3<f32>(1.0));
}

@fragment
fn fsMain(in: VsOut) -> @location(0) vec4<f32> {
  let rd = cameraRay(in.ndc);
  let sunDir = normalize(frame.sun.xyz);
  let moonDir = normalize(frame.moon.xyz);
  let sunAlt = frame.sun.w;
  let flagBits = u32(frame.flags.y + 0.5);
  let showSun = (flagBits & 1u) != 0u;
  let showMoon = (flagBits & 2u) != 0u;
  let showStars = (flagBits & 4u) != 0u;
  let showMilkyWay = (flagBits & 8u) != 0u;

  let botR = atm.radiiAndMieG.x;
  let r = clampRadius(atm, botR + max(frame.obs.x, 0.002));
  let mu = clampCosine(rd.y);
  let muS = clampCosine(sunDir.y);
  let nu = clampCosine(dot(rd, sunDir));
  let hitsGround = rayIntersectsGround(atm, r, mu);

  let transmittance = select(
    getTransmittanceToTop(atm, transmittanceTex, linearSamp, r, mu),
    vec3<f32>(0.0),
    hitsGround,
  );
  let scat = sampleScattering3D(atm, scatteringTex, linearSamp, r, mu, muS, nu, hitsGround);
  let singleMie = sampleScattering3D(atm, singleMieTex, linearSamp, r, mu, muS, nu, hitsGround);
  var skyRad = (scat * rayleighPhase(nu) + singleMie * miePhase(atm.radiiAndMieG.z, nu)) * atm.skyRadToLum.xyz;

  let nightW = 1.0 - smoothstep(-0.18, 0.02, sunAlt);
  let airglow = vec3<f32>(0.00045, 0.00068, 0.00115) * (0.4 + 0.6 * pow(1.0 - abs(mu), 3.0)) * nightW;
  let moonAlt = asin(clamp(moonDir.y, -1.0, 1.0));
  let moonUp = smoothstep(-0.02, 0.08, moonAlt) * frame.moon.w;
  let moonMu = max(dot(rd, moonDir), 0.0);
  let moonSky = vec3<f32>(0.00095, 0.00130, 0.00200) * moonUp * (0.35 + 0.65 * pow(moonMu, 6.0) + 0.4 * pow(1.0 - max(mu, 0.0), 3.0));
  skyRad += airglow + moonSky;

  // 경계층 연무·안개 기반 지평선 베일 (태양 직달 경로 감쇠 + 두터운 안개 등방성 전환)
  let hazeExt = max(frame.flags.w, 0.0);

  // 맑은 하늘·저연무 박명 아치(Twilight Arch) · 비너스의 띠(Belt of Venus) · 대일점(Earth's Shadow) 냉각
  // 안개 낀 일출·일몰(hazeExt >= 0.45)에서는 완전히 비활성화해 d8c35e2b 감쇠 수정을 100% 보존합니다.
  let twWindow = smoothstep(-0.135, -0.020, sunAlt) * smoothstep(0.045, -0.005, sunAlt);
  let twClearSky = 1.0 - smoothstep(0.12, 0.45, hazeExt);
  if (twWindow > 0.001 && twClearSky > 0.001 && rd.y > -0.025 && rd.y < 0.42) {
    let sunH = select(vec2<f32>(1.0, 0.0), normalize(sunDir.xz), dot(sunDir.xz, sunDir.xz) > 1e-8);
    let rdH = select(vec2<f32>(1.0, 0.0), normalize(rd.xz), dot(rd.xz, rd.xz) > 1e-8);
    let cosAz = dot(rdH, sunH);
    let el = max(rd.y, 0.0);
    let horFade = smoothstep(-0.020, 0.010, rd.y);

    let rUpper = clampRadius(atm, botR + clamp(3.5 + max(-sunDir.y, 0.0) * 85.0, 3.5, 14.0));
    let twSkyRad = sampleIrradiance2D(atm, irradianceTex, linearSamp, rUpper, muS) * atm.skyRadToLum.xyz * (1.0 / PI);

    // 1) 태양 방위 지평선 살구·황금빛 여명 아치 (구면 다중산란 보정)
    let twSolarAz = pow(max(0.0, 0.34 + 0.66 * cosAz), 2.1);
    let twSolarEl = exp(-el / 0.072);
    let twSolarArch = twSkyRad * vec3<f32>(1.12, 0.92, 0.72) * (twSolarAz * twSolarEl * 0.11);

    // 2) 대일점(태양 반대편) 지구 그림자 냉각 + 상단 비너스의 띠(Belt of Venus) 장미빛 워밍
    let antiAz = pow(clamp(0.5 - 0.5 * cosAz, 0.0, 1.0), 1.7);
    let venusCenter = clamp(0.042 + max(-sunAlt, 0.0) * 0.85, 0.042, 0.135);
    let dv = (el - venusCenter) / 0.062;
    let venusBand = exp(-(dv * dv)) * smoothstep(0.0, 0.032, rd.y);
    let beltOfVenus = twSkyRad * vec3<f32>(1.18, 0.80, 0.88) * (antiAz * venusBand * 0.072);

    let shadowFade = smoothstep(0.020, -0.025, sunAlt);
    let earthShadow = exp(-el / 0.045) * antiAz * shadowFade * twWindow * twClearSky * horFade;
    skyRad *= mix(vec3<f32>(1.0), vec3<f32>(0.78, 0.88, 1.08), clamp(earthShadow * 0.85, 0.0, 0.85));

    skyRad += (twSolarArch + beltOfVenus) * (twWindow * twClearSky * horFade);
  }

  var discHazeT = vec3<f32>(1.0);
  var horizonGlow = vec3<f32>(0.0);
  var horizonFogBlend: f32 = 0.0;
  if (hazeExt > 0.015) {
    let sinV = max(rd.y, 0.0);
    let viewMass = 1.0 / (sinV + 0.065 * exp(-14.0 * sinV));
    let aeroPart = min(hazeExt, 0.45);
    let fogPart = max(hazeExt - 0.45, 0.0);
    let tauVert = aeroPart * 0.32 + fogPart * 0.14;
    let tauSky = min(tauVert * viewMass * exp(-sinV * 6.0), 4.0);
    let hazeT = exp(-tauSky);

    let rawSinS = max(sunDir.y, 0.0);
    let mSun = 1.0 / (rawSinS + 0.055 * exp(-16.0 * rawSinS));
    let tauAeroVert = min(hazeExt, 0.50) * 0.55;
    let tauFogVert = max(hazeExt - 0.50, 0.0) * 0.15;
    let tauSunHaze = vec3<f32>(0.88, 1.0, 1.18) * (tauAeroVert * 0.68 * mSun) + vec3<f32>(0.2604 * tauFogVert * mSun);
    let sunHazeT = exp(-min(tauSunHaze, vec3<f32>(40.0)));
    discHazeT = exp(-min(vec3<f32>(0.88, 1.0, 1.18) * (tauAeroVert * mSun) + vec3<f32>(tauFogVert * mSun), vec3<f32>(40.0)));

    let sunIrrH = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, r, muS)
                * sunHazeT * atm.sunRadToLum.xyz * smoothstep(-0.04, 0.06, sunDir.y);
    let skyIrrH = sampleIrradiance2D(atm, irradianceTex, linearSamp, r, muS) * atm.skyRadToLum.xyz;

    let fogIso = smoothstep(0.45, 2.5, hazeExt);
    let isoPhase = 1.0 / (4.0 * PI);
    let phaseH = mix(min(miePhase(0.68, nu), 0.65), isoPhase, fogIso * 0.85);
    let twoStreamDamp = 1.0 / (1.0 + 0.105 * tauFogVert);
    let hazeGlow = (sunIrrH * (0.035 + 0.26 * phaseH) + skyIrrH * (0.26 * twoStreamDamp)) * (1.0 / PI);
    horizonGlow = hazeGlow;
    horizonFogBlend = clamp(1.0 - exp(-hazeExt * 0.55), 0.0, 0.92);

    let horizonTarget = mix(skyRad * 0.35 + hazeGlow * 0.65, hazeGlow, fogIso * 0.85);
    skyRad = mix(horizonTarget, skyRad, hazeT);
  }

  // 야간 도시 하늘빛(Urban Skyglow Dome) — 지평선 근처 연무에 번지는 따뜻한 인공광 산란 돔
  let urbanW = clamp(frame.obs.y, 0.0, 1.0) * nightW;
  var urbanDomeMask: f32 = 0.0;
  if (urbanW > 0.001 && rd.y > -0.04) {
    let el = max(rd.y, 0.0);
    let aboveHor = smoothstep(-0.04, 0.015, rd.y);
    let hazeBoost = 1.0 + clamp(hazeExt * 1.4, 0.0, 1.6);
    let domeProf = exp(-el * 6.5) + 0.08 * exp(-el * 1.8);
    skyRad += vec3<f32>(1.00, 0.62, 0.34) * (0.0016 * urbanW * hazeBoost * domeProf * aboveHor);
    urbanDomeMask = clamp(urbanW * hazeBoost * exp(-el * 5.0) * aboveHor, 0.0, 1.0);
  }

  var radiance = skyRad;

  if (!hitsGround) {
    if (showSun) {
      let sunAngR = atm.solarAndRadius.w;
      let cosSunR = cos(sunAngR);
      let dSun = dot(rd, sunDir);
      if (dSun > cosSunR * 0.9997) {
        let angDist = acos(clamp(dSun, -1.0, 1.0)) / sunAngR;
        let discEdge = 1.0 - smoothstep(0.92, 1.06, angDist);
        let limb = 0.62 + 0.38 * sqrt(max(1.0 - min(angDist * angDist, 1.0), 0.0));
        let solarRad = (atm.solarAndRadius.xyz / (PI * sunAngR * sunAngR)) * atm.sunRadToLum.xyz;
        radiance += solarRad * transmittance * discHazeT * discEdge * limb * 0.00045;
      }
    }

    if (showMoon) {
      let moonAngR = 0.00455;
      let dMoon = dot(rd, moonDir);
      if (dMoon > cos(moonAngR * 1.4)) {
        let angDist = acos(clamp(dMoon, -1.0, 1.0)) / moonAngR;
        if (angDist < 1.08) {
          let mRight = normalize(cross(vec3<f32>(0.0, 1.0, 0.0), moonDir));
          let mUp = normalize(cross(moonDir, mRight));
          let px = dot(rd - moonDir * dMoon, mRight) / moonAngR;
          let py = dot(rd - moonDir * dMoon, mUp) / moonAngR;
          let r2 = px * px + py * py;
          if (r2 < 1.05) {
            let pz = sqrt(max(1.0 - min(r2, 1.0), 0.0));
            let surfNormal = normalize(mRight * px + mUp * py - moonDir * pz);
            let sunLit = max(dot(surfNormal, sunDir), 0.0);
            let earthshine = 0.015;
            let maria = 0.78 + 0.22 * sin(px * 4.5 + py * 2.8) * cos(py * 5.2 - px * 3.1);
            let edge = 1.0 - smoothstep(0.95, 1.04, sqrt(r2));
            let moonCol = vec3<f32>(0.92, 0.90, 0.85) * maria * (sunLit * 0.16 + earthshine);
            radiance += moonCol * transmittance * edge;
          }
        }
      }
    }

    if ((showStars || showMilkyWay) && nightW > 0.01) {
      let eqDir = horizonToEquatorial(rd, frame.flags.x, frame.obs.w);
      let starVis = nightW * frame.obs.z * smoothstep(0.0, 0.12, rd.y) * (1.0 - 0.55 * urbanDomeMask);
      if (showStars) {
        let s1 = sampleStarLayer(eqDir, 140.0, 0.985, 0.095);
        let s2 = sampleStarLayer(eqDir, 280.0, 0.990, 0.042);
        radiance += (s1 + s2) * transmittance * starVis;
      }
      if (showMilkyWay) {
        radiance += sampleMilkyWay(eqDir) * transmittance * starVis;
      }
    }
  } else {
    // 원거리 수평선 너머 배경 지면 (65km DEM 메쉬 바깥쪽을 자연스럽게 연결)
    let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, botR, muS) * atm.skyRadToLum.xyz;
    let sunIrr = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, botR, muS)
               * discHazeT * max(sunDir.y, 0.0) * atm.sunRadToLum.xyz;
    let groundAlbedo = vec3<f32>(0.055, 0.062, 0.068);
    var groundLit = groundAlbedo * (skyIrr + sunIrr) * (1.0 / PI) + vec3<f32>(0.00008, 0.00011, 0.00016);
    if (hazeExt > 0.015) {
      groundLit = mix(groundLit, horizonGlow, horizonFogBlend);
    }
    let distFade = exp(min(mu, 0.0) * 18.0);
    radiance = mix(groundLit, skyRad, distFade);
  }

  // Phase 3: 선형 HDR 출력 (노출 · Bloom · ACES · sRGB 변환은 Post-Process 패스에서 일괄 처리)
  return vec4<f32>(max(radiance, vec3<f32>(0.0)), 1.0);
}
`;
