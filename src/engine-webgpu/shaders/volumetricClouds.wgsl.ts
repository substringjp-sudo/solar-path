/**
 * volumetricClouds.wgsl.ts — Phase 3 순수 WebGPU 3층 볼류메트릭 구름 셰이더.
 *
 * - 저층(적운/층적운): 3D 레이마칭 + Beer-Powder 산란 + 이중 Henyey-Greenstein(전방 은빛 테두리 + 후방 확산) + 태양 방향 광학두께 적분
 * - 중층(고적운/고층운): 물결형 층운 레이어 + Bruneton 태양·하늘 조도 조명
 * - 상층(권운): 늘어진 섬유질 권운 스트릭, 낮은 광학두께로 햇빛을 부드럽게 투과
 * - 선형 HDR 복사휘도(`rgb`)와 투과율(`a = T`)을 출력해 `L_out = L_cloud + T * L_sky`로 물리 합성
 */
import { BRUNETON_COMMON_WGSL } from './brunetonCommon.wgsl';

export const VOLUMETRIC_CLOUDS_WGSL = /* wgsl */ `
${BRUNETON_COMMON_WGSL}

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
  // x: lowAltKm, y: midAltKm, z: highAltKm, w: timeSec
  altTime: vec4<f32>,
  // x: windU (m/s East), y: windV (m/s North), z: unused, w: unused
  wind: vec4<f32>,
};

@group(0) @binding(0) var<uniform> atm: AtmosphereParams;
@group(0) @binding(1) var<uniform> cloud: CloudUniforms;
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

fn noise2(p: vec2<f32>) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2<f32>(1.0, 0.0)), u.x),
    mix(hash21(i + vec2<f32>(0.0, 1.0)), hash21(i + vec2<f32>(1.0, 1.0)), u.x),
    u.y,
  );
}

fn fbm2(p: vec2<f32>) -> f32 {
  var v = 0.0;
  var a = 0.55;
  var q = p;
  for (var i = 0; i < 4; i++) {
    v += a * noise2(q);
    q = mat2x2<f32>(1.6, 1.2, -1.2, 1.6) * q + vec2<f32>(5.3, 9.1);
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
  let midCov = clamp(cloud.cover.y, 0.0, 1.0);
  let highCov = clamp(cloud.cover.z, 0.0, 1.0);
  if (lowCov + midCov + highCov < 0.005) {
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
  let moonUp = smoothstep(-0.02, 0.10, moonDir.y) * cloud.moon.w;
  let nightAmb = (vec3<f32>(0.00055, 0.00072, 0.0011) * moonUp + vec3<f32>(0.00018, 0.00026, 0.00042)) * nightW;

  // 원거리 대기 산란광(구름에 공중 원근 합성용)
  let horizonScat = (
    sampleScattering3D(atm, scatteringTex, linearSamp, r0, mu, muS, nu, false) * rayleighPhase(nu) +
    sampleScattering3D(atm, singleMieTex, linearSamp, r0, mu, muS, nu, false) * miePhase(atm.radiiAndMieG.z, nu)
  ) * atm.skyRadToLum.xyz + vec3<f32>(0.00018, 0.00028, 0.00048) * nightW;

  var totalLight = vec3<f32>(0.0);
  var totalTrans = 1.0;

  // ── 1) 저층 볼류메트릭 구름 (적운 / 층적운) ──
  if (lowCov > 0.01) {
    let lowBase = max(cloud.altTime.x, eyeKm + 0.35);
    let lowThick = mix(0.65, 1.45, lowCov);
    let lowTop = lowBase + lowThick;
    let d0 = intersectShellKm(r0, mu, botR + lowBase);
    let d1 = intersectShellKm(r0, mu, botR + lowTop);
    if (d0 > 0.0 && d1 > d0 && d0 < 95.0) {
      let maxDist = min(d1, 110.0);
      let steps = select(14, 24, highQ);
      let dt = (maxDist - d0) / f32(steps);
      let jitter = hash21(in.pos.xy + vec2<f32>(cloud.altTime.w * 7.1, 3.3)) * dt;

      let rCloud = clampRadius(atm, botR + lowBase + lowThick * 0.5);
      let sunIrr = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, rCloud, muS)
                 * atm.sunRadToLum.xyz * smoothstep(-0.04, 0.05, sunDir.y);
      let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, rCloud, muS) * atm.skyRadToLum.xyz + nightAmb;

      var lowLight = vec3<f32>(0.0);
      var lowTrans = 1.0;
      let sigmaE = mix(0.65, 1.35, lowCov);

      for (var i = 0; i < 24; i++) {
        if (i >= steps || lowTrans < 0.02) { break; }
        let dist = d0 + (f32(i) + 0.5) * dt + jitter * 0.5;
        let p = vec3<f32>(rd.x * dist, eyeKm + rd.y * dist - (dist * dist) / (2.0 * botR), rd.z * dist);
        let dens = sampleLowDensity(p, lowBase, lowTop, lowCov, windVec);
        if (dens > 0.003) {
          // 태양 방향 3-tap 광학두께 샘플링 (구름 자체 음영)
          var sunTau = 0.0;
          let sunStep = lowThick * 0.28;
          for (var s = 1; s <= 3; s++) {
            let sp = p + sunDir * (f32(s) * sunStep);
            sunTau += sampleLowDensity(sp, lowBase, lowTop, lowCov, windVec) * sunStep * sigmaE;
          }
          // Beer-Powder 이중 산란 근사 (구름 가장자리 은빛 테두리 + 내부 다중산란)
          let beer = exp(-sunTau * 1.15);
          let multiScat = exp(-sunTau * 0.28) * 0.45;
          let powder = 1.0 - exp(-dens * dt * sigmaE * 2.2);
          let directTerm = sunIrr * (beer * phase * 2.6 + multiScat * 0.35) * mix(0.65, 1.25, powder);
          let hNorm = clamp((p.y - lowBase) / max(lowThick, 0.1), 0.0, 1.0);
          let ambientTerm = skyIrr * mix(0.28, 0.62, hNorm) * (1.0 / PI);

          let stepExt = dens * dt * sigmaE;
          let stepTrans = exp(-stepExt);
          let integ = (directTerm + ambientTerm) * (1.0 - stepTrans);
          lowLight += lowTrans * integ;
          lowTrans *= stepTrans;
        }
      }

      // 지평선 근처 공중 원근 감쇠
      let distFade = exp(-d0 * 0.014);
      let lowAlpha = 1.0 - lowTrans;
      let blendedLow = mix(horizonScat * lowAlpha, lowLight, distFade);
      totalLight += totalTrans * blendedLow;
      totalTrans *= mix(1.0, lowTrans, distFade);
    }
  }

  // ── 2) 중층 구름 (고적운 / 고층운) ──
  if (midCov > 0.01 && totalTrans > 0.03) {
    let midAlt = max(cloud.altTime.y, eyeKm + 2.2);
    let dMid = intersectShellKm(r0, mu, botR + midAlt);
    if (dMid > 0.0 && dMid < 160.0) {
      let pXZ = rd.xz * dMid + windVec * 1.45;
      let nMid = fbm2(pXZ * 0.11) * 0.72 + noise2(pXZ * 0.38 + vec2<f32>(3.1, 7.4)) * 0.28;
      let thr = mix(0.84, 0.26, pow(midCov, 0.8));
      let dens = clamp((nMid - thr) / max(1.0 - thr, 0.08), 0.0, 1.0);
      if (dens > 0.005) {
        let tau = dens * mix(0.45, 1.35, midCov) / max(rd.y, 0.14);
        let tMid = exp(-min(tau, 4.5));
        let rMid = clampRadius(atm, botR + midAlt);
        let sunIrr = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, rMid, muS)
                   * atm.sunRadToLum.xyz * smoothstep(-0.06, 0.04, sunDir.y);
        let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, rMid, muS) * atm.skyRadToLum.xyz + nightAmb;
        let sunLit = exp(-dens * 1.4) * phase * 2.1 + 0.32;
        let midRad = (sunIrr * sunLit * 0.45 + skyIrr * 0.38 * (1.0 / PI)) * (1.0 - tMid);
        let distFade = exp(-dMid * 0.0085);
        totalLight += totalTrans * mix(horizonScat * (1.0 - tMid), midRad, distFade);
        totalTrans *= mix(1.0, tMid, distFade);
      }
    }
  }

  // ── 3) 상층 권운 (얇은 섬유질 빙정 구름 — 낮은 광학두께) ──
  if (highCov > 0.01 && totalTrans > 0.03) {
    let highAlt = max(cloud.altTime.z, eyeKm + 6.0);
    let dHigh = intersectShellKm(r0, mu, botR + highAlt);
    if (dHigh > 0.0 && dHigh < 240.0) {
      let pXZ = rd.xz * dHigh + windVec * 2.4;
      // 바람 방향으로 길게 늘어난 섬유질 패턴
      let streakUv = vec2<f32>(pXZ.x * 0.035 + pXZ.y * 0.015, pXZ.y * 0.12 - pXZ.x * 0.04);
      let warp = fbm2(streakUv * 0.65);
      let nHigh = fbm2(streakUv + vec2<f32>(warp * 1.4, -warp * 0.8));
      let thr = mix(0.82, 0.34, pow(highCov, 0.85));
      let dens = clamp((nHigh - thr) / max(1.0 - thr, 0.1), 0.0, 1.0);
      if (dens > 0.005) {
        // 권운은 얇고 반투명(최대 광학두께 ~0.48)
        let tau = dens * mix(0.12, 0.48, highCov) / max(rd.y, 0.22);
        let tHigh = exp(-min(tau, 1.2));
        let rHigh = clampRadius(atm, botR + highAlt);
        let sunIrr = atm.solarAndRadius.xyz * getTransmittanceToSun(atm, transmittanceTex, linearSamp, rHigh, muS)
                   * atm.sunRadToLum.xyz * smoothstep(-0.08, 0.03, sunDir.y);
        let skyIrr = sampleIrradiance2D(atm, irradianceTex, linearSamp, rHigh, muS) * atm.skyRadToLum.xyz + nightAmb;
        let highRad = (sunIrr * (0.45 + phase * 1.6) * 0.42 + skyIrr * 0.46 * (1.0 / PI)) * (1.0 - tHigh);
        let distFade = exp(-dHigh * 0.0045);
        totalLight += totalTrans * mix(horizonScat * (1.0 - tHigh), highRad, distFade);
        totalTrans *= mix(1.0, tHigh, distFade);
      }
    }
  }

  // 지평선 바로 위 부드러운 페이드
  let horizMask = smoothstep(-0.01, 0.025, rd.y);
  let finalTrans = mix(1.0, totalTrans, horizMask);
  let finalLight = totalLight * horizMask;

  return vec4<f32>(finalLight, finalTrans);
}
`;
