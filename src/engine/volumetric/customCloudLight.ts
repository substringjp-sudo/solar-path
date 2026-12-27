/**
 * 구름 한 표본이 내는 빛 — **앱(WebGL2)과 웹(WebGPU)이 함께 쓰는 식 한 벌.** WebGPU 쪽은 tools/webgpu/gen-cloud-wgsl.js 가 이 글자를 그대로 WGSL 로 옮김(CLOUD_LIGHT).
 * 균일변수 · 텍스처를 읽지 않고 인자로만 받으므로 어느 셰이더에도 끼울 수 있음. 여기를 고치면 두 엔진이 함께 바뀜(고친 뒤 생성기를 다시 돌릴 것).
 */
import { BEAM } from './cloudBeam';
import { OPTICS_RATIOS } from './opticsRatios';
import { REGION_RINGS_KM } from '../../utils/weather/regionRings';
import { GROUND_RINGS_KM } from '../../utils/terrain/groundAlbedo';

const S = OPTICS_RATIOS.surface;
const UP = OPTICS_RATIOS.cloud.upperShade;
const gStart = [0, ...GROUND_RINGS_KM.slice(0, 3)], G0 = `vec4(${gStart.map((v) => v.toFixed(1)).join(', ')})`;
const G1 = `vec4(${GROUND_RINGS_KM.map((v, i) => (1 / (v - gStart[i])).toFixed(6)).join(', ')})`;

/** 조각구름 3차원 확산광 배율(앱 · 웹 공통, cloudSampleLit 의 k.x) */
export const CLOUD_DIFFUSE_3D_APP = OPTICS_RATIOS.cloud.diffuse3D;

export const CLOUD_LIGHT_CONST_GLSL = 'const float RECIPROCAL_PI4 = 0.07957747155;';

export const CLOUD_LIGHT_GLSL = /* glsl */ `mediump float hgPhase(mediump float cosTheta, mediump float g) {
  mediump float g2 = g * g;
  return RECIPROCAL_PI4 * (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * cosTheta, 1e-2), 1.5);
}

mediump float cloudPhase(mediump float cosTheta, mediump float atten, mediump float iceF) {
  // 물방울·빙정의 Mie 산란 위상함수는 광원(태양/달) 종류와 무관한 순수 매질 고유 특성
  mediump float g1 = mix(0.85, 0.78, iceF) * atten;
  mediump float g2 = mix(-0.32, -0.24, iceF) * atten;
  mediump float mixW = mix(0.28, 0.32, iceF);
  return mix(hgPhase(cosTheta, g1), hgPhase(cosTheta, g2), mixW);
}

mediump float approxMS(mediump float tauIn, mediump float cosTheta, mediump vec4 ph0, mediump vec4 ph1) {
  // ForeScape MULTI_SCATTER_FAST: exp(-tau * 0.5^o) = sqrt 체인으로 exp 8회 → 1회 축소 (수치 완전 동일)
  mediump float tau = clamp(tauIn, 0.0, 64.0);
  mediump float gC1 = mix(1.25, 2.15, smoothstep(-0.45, 0.75, cosTheta));
  mediump float gC2 = mix(0.28, 0.62, smoothstep(-0.45, 0.75, cosTheta));
  mediump float gSimT = 1.0 / (1.0 + gC1 * tau + gC2 * tau * tau);
  mediump float e0 = exp(-tau);
  mediump float e1 = sqrt(e0);
  mediump float e2 = sqrt(e1);
  mediump float e3 = sqrt(e2);
  mediump float e4 = sqrt(e3);
  mediump float e5 = sqrt(e4);
  mediump float e6 = sqrt(e5);
  mediump float e7 = sqrt(e6);
  mediump vec4 b0 = vec4(e0, min(e1, gSimT), min(e2, gSimT), min(e3, gSimT));
  mediump vec4 b1 = vec4(min(e4, gSimT), min(e5, gSimT), min(e6, gSimT), min(e7, gSimT));
  return dot(b0 * vec4(1.0, 0.5, 0.25, 0.125), ph0) + dot(b1 * vec4(0.0625, 0.03125, 0.015625, 0.0078125), ph1);
}

// ForeScape cloudDiffuse.ts 두-흐름 확산장 (g=0.85, K=0.75)
mediump float genusDiffuseField(mediump float tauAbove, mediump float tauTotal, mediump float k) {
  mediump float ta = max(0.0, tauAbove) * 0.15;
  mediump float tt = max(ta, max(0.0, tauTotal) * 0.15);
  if (tt <= 1e-4) return 0.0;
  mediump float T = 1.0 / (1.0 + 0.75 * tt);
  mediump float x = clamp(ta / tt, 0.0, 1.0);
  return max(0.0, (2.0 - T) * (1.0 - x) + T * x - exp(-ta * k));
}

// 가루(powder) 효과: 얇은 물방울 가장자리의 앞쪽 산란 부족
mediump float cloudPowder(mediump float density, mediump float cosTheta, mediump float sunTau, mediump float viewTau, mediump float iceF) {
  mediump float powderMask = 1.0 - smoothstep(0.90, 0.99, cosTheta) * exp(-1.2 * sunTau) * exp(-0.8 * viewTau);
  return mix(1.0, 1.0 - 0.80 * powderMask * exp(-density * 150.0), 1.0 - iceF);
}

// 높이 · 하늘빛 가림에 따른 하늘 확산광 몫
mediump float cloudVertAmb(mediump float iceF, mediump float hClamped, mediump float cAO, mediump float cDepth) {
  mediump float iceThinW = smoothstep(0.45, 0.85, iceF);
  mediump float gAoTerm = max(0.48, exp(-0.34 * cAO * cDepth));
  return mix(mix(0.58, 0.94, iceThinW), 1.08, smoothstep(0.04, 0.82, hClamped)) * mix(mix(0.65, 0.94, iceThinW), 1.0, gAoTerm);
}

// 구름 아래 땅의 반사율(groundBounce.ts): q = 시선 방위의 ${GROUND_RINGS_KM.join(' · ')} km 값, a0 = 관측점 값. 표본마다 거리만 넣으면 되게 이웃 거리와의 차로 바꿔 둠
mediump vec4 cloudGroundSteps(mediump vec4 q, mediump float a0) { return vec4(q.x - a0, q.yzw - q.xyz); }
mediump float cloudGroundAlb(mediump vec4 st, mediump float a0, float dKm) {
  return a0 + dot(clamp((vec4(dKm) - ${G0}) * ${G1}, vec4(0.0), vec4(1.0)), st);
}

// 걷는 표본 하나의 빛(해 + 구름 속 확산 + 하늘 + 땅에서 올라오는 빛). skyIrr 는 2π 를 곱한 스칼라 하늘 조도, k = (3차원 확산광 배율 · 하늘빛 배율 · 구름 아래 땅의 반사율).
mediump vec3 cloudSampleLit(mediump vec3 sunIrr, mediump vec3 skyIrr, float muLocal, float upDot, mediump float cosTheta, mediump float fwdW, mediump vec4 ph0, mediump vec4 ph1,
    mediump float sunTau, mediump float viewTau, mediump float tauAbove, mediump float tauTotal, mediump float hClamped, mediump float density, mediump float iceF,
    mediump float cAO, mediump float cDepth, mediump float cBeamT, mediump float effBeamT, mediump float farT, mediump float isWaveDeck, vec3 k) {
  // 복사전달 확산 극한(Diffusion Limit): 광학두께가 두꺼워질수록 다중산란 위상함수가 연속적으로 등방(1/4π)화되어 두꺼운 구름 중심의 역광 핫스팟을 막고 얇은 가장자리 은테(silver lining)만 살림
  mediump float tauPath = sunTau + viewTau + 0.35 * tauTotal;
  mediump float dirFrac = exp(-mix(0.18, 0.34, fwdW) * tauPath);
  mediump vec4 effPh0 = mix(vec4(RECIPROCAL_PI4), ph0, dirFrac);
  mediump vec4 effPh1 = mix(vec4(RECIPROCAL_PI4), ph1, dirFrac);
  // Oz Volumes 8옥타브 다중산란(gSimT 클램프) + 역광/자기 그늘 대비(THRU_BLOCK 1:1) + Legacy 파우더
  mediump float ms = approxMS(sunTau, cosTheta, effPh0, effPh1);
  mediump float thinRim = exp(-0.55 * sunTau) * exp(-0.45 * viewTau);
  mediump float frontShadow = 1.0 / (1.0 + 0.14 * sunTau + 0.010 * sunTau * sunTau);
  // approxMS 내부 gSimT가 이미 2차 감쇠를 수행하므로 역광 자기음영은 과도한 이중 제곱 감쇠를 피해 밑면 흑화를 방지
  mediump float backShadow = mix(
    max(0.24, 1.0 / (1.0 + 0.24 * sunTau + 0.14 * viewTau)),
    1.0 / (1.0 + 0.12 * sunTau),
    thinRim
  );
  mediump float sunSelfAtten = mix(frontShadow, backShadow, fwdW) * mix(1.0, max(0.48, exp(-0.05 * max(0.0, tauTotal - 2.0))), fwdW * (1.0 - dirFrac));
  mediump float powder = cloudPowder(density, cosTheta, sunTau, viewTau, iceF);
  // ForeScape DIFF3D (두-흐름 다중산란 투과광은 구름 내부에서 등방화되므로 역광 시에도 밑면 확산광 바닥을 유지; 얇은 고층 빙정은 단일산란 위주로 감쇠)
  mediump vec3 diff3DTerm = vec3(0.0);
  if (k.x > 0.0 && isWaveDeck < 0.5) {
    mediump float gT3 = 1.0 / (1.0 + 0.1125 * sunTau);
    mediump float gMu3D = smoothstep(-0.015, 0.20, muLocal);
    mediump float gDiff3DBack = mix(1.0, 0.52 + 0.48 * exp(-0.28 * sunTau), smoothstep(0.10, 0.85, cosTheta));
    mediump float thinIceDiffFade = mix(1.0, smoothstep(0.25, 1.4, tauTotal), smoothstep(0.5, 0.85, iceF));
    diff3DTerm = sunIrr * (k.x * 0.159155 * farT * effBeamT * gMu3D * gDiff3DBack * gT3 * (1.0 - exp(-sunTau)) * thinIceDiffFade);
  }
  // 파동장 덱(rain_wave_deck) 전용 두-흐름 확산장 gJ (경사 광학두께 보정으로 저고도 태양 밑면 과암화 방지)
  mediump vec3 deckDiffTerm = vec3(0.0);
  if (isWaveDeck > 0.5 && tauTotal > 0.01) {
    mediump float muPos = max(0.0, muLocal);
    mediump float gMu0 = sqrt(muPos * muPos + 0.0625 * smoothstep(-0.015, 0.14, muLocal)) * smoothstep(-0.018, 0.035, muLocal);
    mediump float gDsun = genusDiffuseField(tauAbove, tauTotal, 1.0 / max(gMu0, 0.03));
    mediump float gDsky = genusDiffuseField(tauAbove, tauTotal, 2.0);
    mediump float gSunW = 0.428571 * (1.0 + 2.0 * max(0.05, gMu0));
    // sunTau는 경사 경로이므로 수직 tauAbove를 경사 보정(1/mu)한 값과 비교해 외부 구름 그림자만 분리
    mediump float selfSlantTau = tauAbove / max(gMu0, 0.22);
    mediump float gExtShadow = max(0.32, exp(-min(max(0.0, sunTau - selfSlantTau * 0.95) * 0.25, 6.0)));
    mediump float gDiffBacklit = mix(1.0, 0.58 + 0.42 * exp(-0.18 * max(0.0, tauTotal - 1.5)), smoothstep(0.15, 0.88, cosTheta));
    mediump vec3 gJ = (sunIrr * (effBeamT * gExtShadow * gDiffBacklit * gMu0 * gSunW * gDsun) + skyIrr * (0.159155 * gDsky)) * 0.159155;
    mediump float gTn = 1.0 / (1.0 + 0.1125 * tauTotal);
    mediump float gDir = max(0.0, 1.0 + clamp(gTn / max(gDsun, 1e-3), 0.0, 1.0) * upDot);
    deckDiffTerm = gJ * gDir;
  }
  // 하늘 확산광 (skyIrr 가 이미 2π 를 포함하므로 1/(4π²) = 0.025330 기준으로 스케일 일치; 얇은 고층 빙정은 밑면 암화 제거)
  mediump float iceThinW = smoothstep(0.45, 0.85, iceF);
  mediump float gVertAmb = cloudVertAmb(iceF, hClamped, cAO, cDepth);
  mediump float gAntiSolarAmb = mix(mix(0.62, 0.88, iceThinW), 1.0, exp(-0.18 * sunTau));
  mediump float gSkyPhys = (genusDiffuseField(tauAbove, tauTotal, 2.0) + exp(-0.3 * tauAbove)) * 0.025330 * gVertAmb * gAntiSolarAmb;
  mediump float skyGrad = mix(0.58 + 0.42 * hClamped, 0.94 + 0.08 * hClamped, iceThinW) * max(mix(0.50, 0.88, iceThinW), exp(-0.75 * cAO * cDepth));
  mediump float gSkyOld = mix(0.025330, 0.025330 * exp(-0.24 * tauAbove), isWaveDeck) * skyGrad * gAntiSolarAmb;
  mediump float gOverSkyT = mix(0.48, 1.0, cBeamT);
  mediump float gSkyBr = max(gSkyPhys, gSkyOld * gOverSkyT);
  mediump vec3 skyTerm = skyIrr * mix(gSkyBr, gSkyOld, isWaveDeck) * k.y;
  // 지표면 반사 상향광 (구름 밑면은 지표에서 직접 조사되므로 위쪽 tauAbove가 아닌 아래쪽 gTbS로만 감쇠, 파동 덱에도 반영)
  mediump float gTbS = tauAbove * (hClamped / max(1.0 - hClamped, 0.12));
  mediump float gGndTrans = (genusDiffuseField(gTbS, max(gTbS, tauTotal), 2.0) + exp(-0.35 * gTbS)) * 0.5;
  mediump vec3 gGndIrr = (sunIrr * max(0.0, muLocal) * (0.25 + 0.55 * cBeamT) + skyIrr * 0.22) * 0.159155;
  mediump vec3 groundBounce = gGndIrr * (gGndTrans * mix(1.0, 0.65, isWaveDeck) * k.y * k.z);
  return sunIrr * (ms * powder * farT * effBeamT * sunSelfAtten) + diff3DTerm + deckDiffTerm + skyTerm + groundBounce;
}

// 위층이 해를 가리는 몫 — 해 쪽으로 만난 자리의 운량을 1 로 본 정규화 밀도(× 밀도 배율 × 비스듬한 두께 = 광학두께)
float cloudUpperShade(float cov, float densPow, float iceF) {
  return pow(max(cov, 1e-4), densPow) * mix(${UP.water.toFixed(2)}, ${UP.ice.toFixed(2)}, iceF);
}

// 먼 지평선 구름(걷지 않고 한 겹으로 그림)의 빛 — 위 식의 기둥 평균판
mediump vec3 cloudFarLit(mediump vec3 sunIrr, mediump vec3 skyIrr, float muLocal, mediump float cosTheta, mediump float fwdW, mediump vec4 ph0, mediump vec4 ph1,
    mediump float sunTau, mediump float tauCol, mediump float tauRay, mediump float iceF, mediump float beamT, mediump float farT, mediump float isWaveDeck, vec3 k) {
  mediump float fDirFrac = exp(-mix(0.18, 0.34, fwdW) * (sunTau + 0.45 * tauRay));
  mediump vec4 fPh0 = mix(vec4(RECIPROCAL_PI4), ph0, fDirFrac);
  mediump vec4 fPh1 = mix(vec4(RECIPROCAL_PI4), ph1, fDirFrac);
  mediump float fMs = approxMS(sunTau, cosTheta, fPh0, fPh1);
  mediump float fFrontS = 1.0 / (1.0 + 0.14 * sunTau + 0.010 * sunTau * sunTau);
  mediump float fBackS = max(0.28, 1.0 / (1.0 + 0.24 * sunTau + 0.12 * tauRay));
  mediump float fPowderMask = 1.0 - smoothstep(0.90, 0.99, cosTheta) * exp(-1.2 * sunTau) * exp(-0.8 * tauRay);
  mediump float fPowder = mix(1.0, 1.0 - 0.65 * fPowderMask * exp(-tauCol * 0.8), 1.0 - iceF);
  mediump vec3 fSunTerm = sunIrr * (fMs * fPowder * farT * beamT * mix(fFrontS, fBackS, fwdW));

  mediump vec3 fDiffTerm = vec3(0.0);
  if (isWaveDeck > 0.5) {
    mediump float fMuPos = max(0.0, muLocal);
    mediump float fMu0 = sqrt(fMuPos * fMuPos + 0.0625 * smoothstep(-0.015, 0.14, muLocal)) * smoothstep(-0.018, 0.035, muLocal);
    mediump float fDsun = genusDiffuseField(tauCol * 0.5, tauCol, 1.0 / max(fMu0, 0.03));
    mediump float fDsky = genusDiffuseField(tauCol * 0.5, tauCol, 2.0);
    mediump float fSunW = 0.428571 * (1.0 + 2.0 * max(0.05, fMu0));
    mediump float fDiffBack = mix(1.0, 0.58 + 0.42 * exp(-0.18 * max(0.0, tauCol - 1.5)), smoothstep(0.15, 0.88, cosTheta));
    fDiffTerm = (sunIrr * (farT * beamT * fDiffBack * fMu0 * fSunW * fDsun) + skyIrr * (0.159155 * fDsky)) * 0.159155;
  } else if (k.x > 0.0) {
    mediump float fT3 = 1.0 / (1.0 + 0.1125 * sunTau);
    mediump float fMu3D = smoothstep(-0.015, 0.20, muLocal);
    mediump float fDiff3DBack = mix(1.0, 0.52 + 0.48 * exp(-0.28 * sunTau), smoothstep(0.10, 0.85, cosTheta));
    fDiffTerm = sunIrr * (k.x * 0.159155 * farT * beamT * fMu3D * fDiff3DBack * fT3 * (1.0 - exp(-sunTau)));
  }

  mediump float fAntiSolar = mix(0.62, 1.0, exp(-0.18 * sunTau));
  mediump float fSkyW = mix(0.025330 * mix(0.65, 1.0, beamT), 0.025330 * exp(-0.24 * tauCol * 0.5), isWaveDeck) * fAntiSolar;
  mediump vec3 fSkyTerm = skyIrr * (fSkyW * k.y);
  mediump float fGndTrans = (genusDiffuseField(tauCol * 0.45, max(tauCol, 0.01), 2.0) + exp(-0.35 * tauCol * 0.45)) * 0.5;
  mediump vec3 fGroundBounce = (sunIrr * max(0.0, muLocal) * (0.25 + 0.55 * beamT) + skyIrr * 0.22) * (0.159155 * fGndTrans * mix(1.0, 0.65, isWaveDeck) * k.y * k.z);
  return fSunTerm + fDiffTerm + fSkyTerm + fGroundBounce;
}
`;

const [R1, R2] = REGION_RINGS_KM.map((r) => r.toFixed(1));
/**
 * 지역 분포(연무 · 안개 · 구름 그늘)를 읽는 식. 8방위 × 2고리 값을 고리 사이는 직선, 방위 사이는 부드럽게 잇고 바깥 고리 너머는 그대로 둠.
 * q = (첫째 값 가까운 고리, 먼 고리, 둘째 값 가까운 고리, 먼 고리), c = 관측점의 두 값.
 */
export const REGION_SEG_GLSL = /* glsl */ `float volRegArea(float c, float a1, float a2, float r) {
  float a = min(r, ${R1}), b = clamp(r - ${R1}, 0.0, ${R2} - ${R1});
  return c * a + (a1 - c) * (a * a / (2.0 * ${R1})) + a1 * b + (a2 - a1) * (b * b / (2.0 * (${R2} - ${R1}))) + a2 * max(r - ${R2}, 0.0);
}
// 수평 거리 r0 ~ r1 km 구간의 평균
vec2 volRegSeg(vec4 q, vec2 c, float r0, float r1) {
  return vec2(volRegArea(c.x, q.x, q.y, r1) - volRegArea(c.x, q.x, q.y, r0), volRegArea(c.y, q.z, q.w, r1) - volRegArea(c.y, q.z, q.w, r0)) / (r1 - r0);
}
// (동, 북) 방향 → (방위 칸 0~7, 다음 칸 비중)
vec2 volRegAz(vec2 en) {
  float az = (length(en) > 1e-4 ? atan(en.x, en.y) : 0.0) * 1.2732395 + 8.0;
  return vec2(mod(floor(az), 8.0), smoothstep(0.0, 1.0, az - floor(az)));
}
`;

/** 구름 아래 땅 · 물 · 건물 · 연무가 받는 빛 — 앱의 표면/공중원근 셰이더와 웹 WebGPU 월드 셰이더가 함께 씀(CLOUD_GROUND). */
export const CLOUD_GROUND_GLSL = /* glsl */ `${REGION_SEG_GLSL}// 해 쪽으로 만난 자리의 운량 → 그 층을 지난 직사광 몫. 태양 고도 sinSun 에 따른 경사 경로(1/sinSun)를 반영하며, 빙정 층은 빛을 거의 앞으로만 흩어 그늘이 옅음.
float cloudGroundTrans(float dens, float tauV, float densPow, float isIce, float sinSun) {
  float slant = 1.0 / max(sinSun, ${BEAM.slantSinMin.toFixed(2)});
  float tr = exp(-min(tauV * pow(dens, clamp(densPow, 0.4, 2.0)) * mix(slant, ${BEAM.ice.toFixed(2)}, step(0.5, isIce)), ${BEAM.tauMax.toFixed(1)}));
  return isIce > 0.5 ? max(tr, ${BEAM.iceMin.toFixed(2)}) : tr;
}
// 구름에 덮일수록 하늘빛의 파랑이 빠짐(구름이 내보내는 빛은 색이 없음)
vec3 cloudGroundSky(vec3 skyE, float cloudy, float airShade) {
  return mix(skyE, vec3(dot(skyE, vec3(0.2126, 0.7152, 0.0722))), ${S.groundSkyDesat.toFixed(2)} * max(cloudy, airShade * ${S.groundSkyAirShadeWeight.toFixed(2)}));
}
// 그 하늘빛이 표면에 닿는 몫
float cloudGroundSkyMul(float cloudT) { return mix(${S.groundSkyMin.toFixed(2)}, 1.0, cloudT); }
// 구름을 뚫고 퍼져 내려온 햇빛: 그 자리에서 직사광이 막힌 만큼(× 면 방향 몫 = TERRAIN_LOOK.cloudFill · 법선)
float cloudGroundFillMul(float cloudT) { return (1.0 - cloudT) * mix(${S.groundFillMin.toFixed(2)}, 1.0, cloudT); }
// 건물 벽이 받는 하늘빛 몫: 구름에 덮이면 하늘이 고르게 밝아져 어두운 쪽 벽이 올라옴
float cloudGroundWallAmb(float amb, float cloudT) { return mix(amb, max(amb, ${S.wallAmbMin.toFixed(2)}), ${S.wallAmbBlend.toFixed(2)} * (1.0 - cloudT)); }
// 구름 그늘(shade) 아래 공기를 비추는 확산광. sunUpE: 구름 위 해빛의 수평면 조도, skyT: 구름층을 지난 확산광 몫(cloudSkyT).
//   덱은 해빛과 하늘빛을 모두 받아 여러 번 산란한 뒤 고르게 내보냄 → 색은 거의 흰색. 조각구름은 skyT 가 틈까지 포함하므로 구름 자체 투과만 씀.
//   Lee & Hernández-Andrés (Applied Optics, 2005): 구름이 두꺼울수록 물방울이 긴 파장을 흡수해 차가운 청회색으로 옮아감.
vec3 cloudUnderSky(vec3 sunUpE, vec3 skyE, float shade, float skyT) {
  float tdCloud = clamp(1.0 - (1.0 - skyT) / max(shade, 1e-3), 0.0, 1.0);
  vec3 cloudWaterSpecT = exp(-vec3(0.085, 0.032, 0.0) * -log(max(tdCloud, 0.05)));
  return (1.0 - shade) * skyE + shade * tdCloud * (sunUpE + skyE) * cloudWaterSpecT;
}
`;
