/**
 * FarHorizonField.ts — 적응형 초원거리 산악 실루엣 메시 (Stage 1: 3~400 km).
 *
 * `TerrainField`(r ≤ 470, 최대 55 km)와 `SeaPlane`(r ≤ 470) 바로 뒤의 구면 반경
 * r = 474 / 476 / 478 에 3개 거리대 능선 리본을 단일 메시로 배치합니다.
 *
 * - `LAYER_MID` (`mesh`, renderOrder = -0.49): 비볼륨 폴백 렌더 및 볼륨 경로 깊이 버퍼 기록.
 * - `LAYER_TERRAIN_DIST` (`distMesh`): `terrainDistEncode(vSlantM / 1000.0)` (최대 1,048 km 지원)
 *   → 구름 차폐(구름 앞/뒤 산맥), 볼륨 대기 원근, 수면 SSR 반사가 자동으로 동작합니다.
 * - `LAYER_TERRAIN_LIT` (`litMesh`): MRT×3 (`TerrainFieldShaders.ts` 와 동일한 인코딩)
 *   → 태양/달 방향광, 설선(후지산 만년설 등), 볼륨 대기 산란이 근거리 지형과 이음새 없이 이어집니다.
 * - 동적 눈높이: 버텍스 셰이더가 `uObsElevM + uEyeHeightM` 으로 매 프레임 `gp_elevAngle` 을
 *   재계산하므로 고도 슬라이더(1.6 m ↔ 300 m) 조작 시 재스캔 없이 실시간으로 시야가 변합니다.
 */
import * as THREE from 'three';
import { ATMOSPHERE_GLSL, GROUND_DISPLAY_GLSL, makeTuningUniforms } from '../../utils/weather/atmosphere';
import { LAYER_TERRAIN_DIST, LAYER_TERRAIN_LIT, TERRAIN_DIST_GLSL } from './SceneComposer';
import { LIT2_ENCODE_GLSL, TERRAIN_LOOK } from './terrainLook';
import { TERRAIN_SKY_DIR_CORE_GLSL } from './terrainSkyDir';
import { GROUND_AERIAL_LUT_GLSL } from '../atmosphere/brunetonAerialGlsl';
import { EARTH_RADIUS_EFFECTIVE_M_GLSL, GROUND_PROJECT_GLSL, TERRAIN_NOISE_GLSL } from './groundProjection';
import {
  FAR_HORIZON_AZ_BINS,
  FAR_HORIZON_BANDS,
  type FarHorizonProfile,
} from '../../utils/terrain/farHorizonScanner';

const BAND_RADII = [474, 476, 478] as const;

const FAR_HORIZON_VERT = /* glsl */ `
precision highp float;
${GROUND_PROJECT_GLSL}
attribute vec4 aPeak;   // (elevM, distM, gradE, gradS)
attribute float aValid; // 1 = 유효 육지, 0 = 바다/가림

uniform float uObsElevM;
uniform float uEyeHeightM;

varying float vValid;
varying float vElevM;
varying float vPeakElevM;
varying float vDistM;
varying float vSlantM;
varying vec3  vNormal;
varying vec3  vViewDir;

void main() {
  float azRad = position.x;
  float radius = position.y;
  float isTop = position.z;

  float peakElevM = aPeak.x;
  float distM = max(1000.0, aPeak.y);
  vec2 gradES = aPeak.zw;

  float eyeElevM = uObsElevM + uEyeHeightM;
  float topElevRad = gp_elevAngle(distM, peakElevM, eyeElevM);
  float seaDipRad = -sqrt(max(0.0, 2.0 * max(eyeElevM, 0.0) / GP_R_EARTH));
  // 하단 스커트는 수평선 아래로 충분히 내려가 지형/해수면 뒤로 틈 없이 이어집니다.
  float botElevRad = min(topElevRad, seaDipRad) - 0.08;
  float e = isTop > 0.5 ? topElevRad : botElevRad;

  // 무효(열린 바다/완전 가림) 정점은 지평선 아래로 접어 프래그먼트 비용을 최소화합니다.
  if (aValid < 0.01 && isTop > 0.5) {
    e = seaDipRad - 0.12;
  }

  float ce = cos(e);
  vec3 p = vec3(sin(azRad) * ce * radius, sin(e) * radius, -cos(azRad) * ce * radius);

  float hNow = isTop > 0.5 ? max(0.0, peakElevM) : 0.0;
  float dzM = hNow - eyeElevM - distM * distM / (2.0 * ${EARTH_RADIUS_EFFECTIVE_M_GLSL});
  vSlantM = sqrt(distM * distM + dzM * dzM);
  vElevM = hNow;
  vPeakElevM = max(1.0, peakElevM);
  vDistM = distM;
  vValid = aValid;
  vNormal = normalize(vec3(-gradES.x, 1.0, -gradES.y));
  vViewDir = normalize(p);

  vec4 wp = modelMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FAR_HORIZON_FRAG = /* glsl */ `
precision highp float;
${ATMOSPHERE_GLSL}
${GROUND_DISPLAY_GLSL}
${TERRAIN_DIST_GLSL}
${TERRAIN_SKY_DIR_CORE_GLSL}
uniform float uObsElevM;
uniform float uEyeHeightM;
uniform float uDepthOnly;
uniform vec3  uSurfaceIrr;
uniform vec3  uSunRadiance;
uniform float uSunAzRad;
uniform float uSunAltRad;
uniform float uSunAltDeg;
uniform vec3  uMoonRadiance;
uniform float uMoonAzRad;
uniform float uMoonAltRad;
uniform vec3  uAlbedo;
uniform vec3  uLitAlbedo;
uniform float uExposure;
uniform float uSaturation;
uniform vec3  uHazeRadiance;
#if !defined(FAR_LIT_OUT) && !defined(FAR_DIST_OUT)
${GROUND_AERIAL_LUT_GLSL}
#endif
// 거리 패스(FAR_DIST_OUT)는 main 에서 먼저 return 하지만 뒤 코드도 컴파일되므로 아래 함수는 늘 있어야 함.
${TERRAIN_NOISE_GLSL}
// 원거리 산악 사면의 지맥(spur)·능선·계곡 3D 기복 (0=깊은 계곡, 1=돌출 지맥)
float farRidgeFbm(vec2 worldXZ, float elevM) {
  vec2 p1 = worldXZ * 0.00032 + vec2(elevM * 0.00062, -elevM * 0.00048);
  float r1 = 1.0 - abs(2.0 * tn_gnoise(p1) - 1.0);
  r1 = r1 * r1;

  vec2 p2 = TN_ROT * (worldXZ * 0.00078) + vec2(-elevM * 0.00110, elevM * 0.00085);
  float r2 = 1.0 - abs(2.0 * tn_gnoise(p2) - 1.0);
  r2 = r2 * r2;

  vec2 p3 = TN_ROT * (TN_ROT * (worldXZ * 0.00185)) + vec2(elevM * 0.00190, elevM * 0.00150);
  float r3 = 1.0 - abs(2.0 * tn_noise(p3) - 1.0);

  return r1 * 0.56 + r2 * 0.30 + r3 * 0.14;
}
uniform float uOzoneDU;
uniform float uBeta;
uniform float uAngstrom;
uniform float uElevScale;
uniform float uOvercast;
uniform float uSnowCover;
uniform float uSnowLineM;
uniform float uSnowBeltM;
uniform float uSnowLatSign;

varying float vValid;
varying float vElevM;
varying float vPeakElevM;
varying float vDistM;
varying float vSlantM;
varying vec3  vNormal;
varying vec3  vViewDir;

#ifdef FAR_LIT_OUT
layout(location = 1) out highp vec4 pc_fragColor1;
layout(location = 2) out highp vec4 pc_fragColor2;
${LIT2_ENCODE_GLSL}
#endif

void main() {
  if (vValid < 0.45) discard;

#ifdef FAR_DIST_OUT
  gl_FragColor = terrainDistEncode(vSlantM / 1000.0);
  return;
#endif

#ifndef FAR_LIT_OUT
  if (uDepthOnly > 0.5) {
    gl_FragColor = vec4(0.0);
    return;
  }
#endif

  // 시선 고도각에서 실제 물리 고도(m)를 역산 — 능선 정상(vPeakElevM)에서 산기슭(0 m)까지 정확한 수직 계조 확보
  vec3 viewDir = normalize(vViewDir);
  float fragElevRad = asin(clamp(viewDir.y, -1.0, 1.0));
  float eyeElevM = uObsElevM + uEyeHeightM;
  float elevAtFragM = clamp(
    eyeElevM + vDistM * tan(fragElevRad) + (vDistM * vDistM) / (2.0 * ${EARTH_RADIUS_EFFECTIVE_M_GLSL}),
    0.0,
    max(1.0, vPeakElevM)
  );
  float dropM = max(0.0, vPeakElevM - elevAtFragM);
  float ridgeProx = exp(-dropM / max(180.0, vPeakElevM * 0.24));
  float hFrac = clamp(elevAtFragM / max(60.0, vPeakElevM), 0.0, 1.0);

  // 3D 연속 월드 XZ + 고도 기반 절차적 산악 지맥·골짜기 법선 합성 (좌우 세로 줄무늬 해소)
  vec2 horizDir = normalize(viewDir.xz + vec2(1e-6, 0.0));
  vec2 worldXZ = horizDir * vDistM;
  vec2 tangXZ = vec2(-horizDir.y, horizDir.x);
  float epsH = clamp(vDistM * 0.0035, 140.0, 450.0);
  float epsV = clamp(vPeakElevM * 0.05, 40.0, 160.0);

  float relief = farRidgeFbm(worldXZ, elevAtFragM);
  float reliefH = farRidgeFbm(worldXZ + tangXZ * epsH, elevAtFragM);
  float reliefV = farRidgeFbm(worldXZ, elevAtFragM + epsV);
  float dR_dTang = clamp((reliefH - relief) * 2.6, -0.85, 0.85);
  float dR_dElev = clamp((reliefV - relief) * 2.3, -0.75, 0.75);

  vec3 nDem = normalize(vNormal);
  vec3 towardCam = vec3(-horizDir.x, 0.0, -horizDir.y);
  vec3 tangRight = vec3(tangXZ.x, 0.0, tangXZ.y);
  // 능선 아래 사면은 꼭대기 1픽셀 법선을 그대로 늘리지 않고 관측자 쪽 사면 기본 기울기와 자연스럽게 혼합
  vec3 faceBaseN = normalize(vec3(0.0, 1.12, 0.0) + towardCam * 0.46);
  float faceBlend = smoothstep(0.0, 0.80, 1.0 - ridgeProx) * 0.56;
  vec3 macroN = normalize(mix(nDem, faceBaseN, faceBlend));

  float reliefAmp = mix(0.52, 0.92, 1.0 - ridgeProx * 0.40);
  vec3 n = macroN
    - tangRight * dR_dTang * reliefAmp
    + (towardCam * 0.58 - vec3(0.0, 0.68, 0.0)) * dR_dElev * reliefAmp;
  n.y = max(n.y, 0.18);
  n = normalize(n);

  float ny = max(n.y, 1e-3);
  float slope = sqrt(max(0.0, 1.0 - ny * ny)) / ny;

  vec3 sun = vec3(cos(uSunAltRad) * sin(uSunAzRad),
                  sin(uSunAltRad),
                 -cos(uSunAltRad) * cos(uSunAzRad));
  vec3 moon = vec3(cos(uMoonAltRad) * sin(uMoonAzRad),
                   sin(uMoonAltRad),
                  -cos(uMoonAltRad) * cos(uMoonAzRad));

  float directVis = smoothstep(0.06, 0.85, clamp(1.0 - uOvercast, 0.0, 1.0));
  float ndlSunRaw = max(0.0, dot(n, sun));
  float ndlMoonRaw = max(0.0, dot(n, moon));
  float lowSunW = smoothstep(0.38, 0.03, max(0.0, sin(uSunAltRad)));
  // 저고도 태양의 급격한 스침각 증폭을 완화해 방위 간 세로 단차를 방지
  float grazingCatch = pow(ndlSunRaw, 0.72) * smoothstep(0.0, 0.28, ndlSunRaw);
  float ndlSunEff = mix(ndlSunRaw, max(ndlSunRaw, grazingCatch), lowSunW * 0.50);
  // 능선 상단과 돌출 지맥은 직사광을 받고, 계곡·산기슭은 자체 음영으로 자연스럽게 감쇠
  float spurExposure = smoothstep(0.18, 0.78, relief);
  float vertSunVis = mix(0.34, 1.0, smoothstep(0.0, 0.85, hFrac) * 0.62 + spurExposure * 0.38);
  float lowSunCrest = mix(1.0, mix(0.24, 1.0, smoothstep(0.08, 0.92, ridgeProx * 0.62 + spurExposure * 0.38)), lowSunW * 0.72);
  ndlSunEff *= vertSunVis * lowSunCrest;
  float ndlSun = ndlSunEff * directVis;
  float ndlMoon = ndlMoonRaw * vertSunVis * directVis;

  // 원거리 고산 표면 분류: 실제 픽셀 고도(elevAtFragM) 기반 수목한계선 위 암반 + 계절 설선 위 만년설
  float treelineM = min(1750.0, max(950.0, uSnowLineM - 350.0));
  float alpineRock = smoothstep(treelineM - 250.0, treelineM + 350.0, elevAtFragM);
  float steepRock = smoothstep(0.48, 0.92, slope);
  float rockMask = clamp(max(steepRock, alpineRock * 0.85), 0.0, 1.0);

  float snowMask = 0.0;
  // 지면 적설(uSnowCover)이 없는 건조한 겨울철에는 수목한계선 아래 중·고산(1,000~1,700 m)이 통째로 하얗게 칠해지지 않도록
  // 만년설 기준선을 고산대(+650 m) 위로 올려 실제 만년설봉(후지산·히말라야 등)에만 잔설이 맺히게 합니다.
  float farSnowLineM = mix(uSnowLineM + 650.0, uSnowLineM, smoothstep(0.0, 0.25, uSnowCover));
  if (uSnowCover > 0.001 || elevAtFragM > farSnowLineM - uSnowBeltM * 1.5) {
    float leeBias = -n.z * uSnowLatSign * (uSnowBeltM * 0.45) + (relief - 0.5) * (uSnowBeltM * 0.35);
    float elevSnow = smoothstep(
      farSnowLineM - uSnowBeltM * 0.90,
      farSnowLineM + uSnowBeltM * 1.15,
      elevAtFragM + leeBias
    );
    float rawSnow = max(uSnowCover, elevSnow);
    float slopeHold = 1.0 - smoothstep(0.55, 1.05, slope) * 0.55;
    snowMask = clamp(rawSnow * slopeHold, 0.0, 0.90);
  }
  float forestMask = clamp((1.0 - rockMask) * (1.0 - snowMask), 0.0, 1.0);

#ifdef FAR_LIT_OUT
  float sunLum = dot(uSunRadiance, vec3(0.2126, 0.7152, 0.0722));
  float surfLum = dot(uSurfaceIrr, vec3(0.2126, 0.7152, 0.0722));
  float moonLum = dot(uMoonRadiance, vec3(0.2126, 0.7152, 0.0722));
  float moonShare = moonLum / max(max(sunLum, surfLum) + moonLum, 1e-6);
  // 볼륨 합성(volumetricShaders.ts)이 vtCloudEffT를 한 번 곱하므로, FAR_LIT_OUT에서는 directVis를 중복 곱하지 않습니다.
  // 초원거리 저줌 메시에는 미세 능선/수관 자체 그림자가 없으므로 직사광을 소폭 눌러(0.76×) 하늘보다 밝게 튀지 않게 합니다.
  float litOut = clamp(mix(ndlSunEff * 0.76, ndlMoonRaw * vertSunVis, moonShare), 0.0, 1.0);

  // TerrainFieldShaders.ts 의 볼륨 선형 알베도 규약과 일치 (초원거리 눈은 미세 그림자 평균을 반영해 과포화 방지)
  vec3 forestLit = vec3(0.022, 0.036, 0.020);
  vec3 rockLit = vec3(0.072, 0.076, 0.082);
  vec3 snowLit = vec3(0.30, 0.33, 0.38);
  vec3 outLitAlb = mix(forestLit, rockLit, rockMask);
  outLitAlb = mix(outLitAlb, snowLit, snowMask);

  float valleyAo = mix(0.76, 1.04, relief) * mix(0.84, 1.02, hFrac);
  float ambTrap = mix(0.74, 0.94, rockMask);
  ambTrap = mix(ambTrap, 0.98, snowMask) * valleyAo;
  // 2026-12-17 방위별 하늘빛(terrainSkyDir.ts, 가림 굽기 없음): 균일한 하늘이면 예전 0.55 + 0.45·n.y 와 같음(땅 반사 0.1).
  float skyR, gndB, skyT; terrainSkyDirCore(float[8](0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0), n, skyR, gndB, skyT);
  float amb = (skyR + 0.1 * gndB) * ambTrap;
  // 구름을 뚫은 햇빛의 면 방향 몫 — 가까운 지형(TerrainFieldFrag3)과 같은 식. 밤 도시빛은 이 거리에 없음.
  float fill = ${TERRAIN_LOOK.cloudFill.toFixed(3)} * clamp(clamp((dot(n, sun) + 0.6) / 1.6, 0.0, 1.0) / clamp((sin(uSunAltRad) + 0.6) / 1.6, 0.05, 1.0), 0.0, 2.0)
    * mix(1.0, 0.72, forestMask) * valleyAo * (1.0 - smoothstep(0.035, -0.105, uSunAltRad));

  gl_FragColor = vec4(sqrt(clamp(outLitAlb, 0.0, 1.0)), litOut);
  pc_fragColor1 = lit2Encode(amb, 0.0, fill);
  pc_fragColor2 = vec4(terrainDistEncode(vSlantM / 1000.0).rgb, terrainSkyTint(skyR, skyT, 0.1 * gndB));
  return;
#endif

#if !defined(FAR_LIT_OUT) && !defined(FAR_DIST_OUT)
  // 비볼륨 폴백 경로
  vec3 albForest = uAlbedo * vec3(0.42, 0.62, 0.40);
  vec3 albRock = uAlbedo * vec3(1.12, 1.18, 1.28);
  vec3 albSnow = vec3(0.28, 0.31, 0.36);
  vec3 alb = mix(albForest, albRock, rockMask);
  alb = mix(alb, albSnow, snowMask);

  float sunUp = max(0.0, sin(uSunAltRad));
  float moonUp = max(0.0, sin(uMoonAltRad));
  vec3 directFlat = (uSunRadiance * sunUp + uMoonRadiance * moonUp) / 3.14159265;
  vec3 skyIrr = max(vec3(0.0), uSurfaceIrr - directFlat) * mix(0.74, 1.0, max(rockMask, snowMask));
  vec3 directLit = (uSunRadiance * ndlSun + uMoonRadiance * ndlMoon) / 3.14159265;
  vec3 col = alb * (skyIrr + directLit);

  vec3 T = atm_aerialTransmittance(vDistM / 1000.0, 0.0, uBeta, uAngstrom, uElevScale);
  vec3 dir = normalize(vViewDir);
  float elevDeg = degrees(asin(clamp(dir.y, -1.0, 1.0)));
  float cosG = clamp(dot(dir, sun), -1.0, 1.0);
  vec3 haze = atm_skyRadiance(max(0.5, elevDeg), cosG, uSunAltDeg,
    max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), max(50.0, uOzoneDU));
  haze = max(haze, vec3(0.0));
  float hazeScale = 1.0 / max(1e-4, uExposure * atm_groundEyeAdaptEff(uSunAltDeg));
  if (uUseLutAerial > 0.5) {
    vec3 tL, fracL;
    terrainAerialFetchW(dir, vDistM / 1000.0, sun, max(0.001, uBeta), max(0.1, uAngstrom), max(0.1, uElevScale), tL, fracL);
    if (uLutSkyGain > 0.0) haze = max(terrainAerialSkyEnd(dir, sun) * uLutSkyGain, vec3(0.0));
    col = col * tL + haze * fracL * hazeScale;
  } else {
    col = col * T + haze * (1.0 - T) * hazeScale;
  }

  gl_FragColor = vec4(atm_display_ground(col * uExposure, uSaturation, uSunAltDeg), 1.0);
#endif
}
`;

export interface FarHorizonFieldHandle {
  mesh: THREE.Mesh;
  distMesh: THREE.Mesh;
  litMesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  /** 스캐너 결과를 GPU 버퍼에 업로드하고 메시를 표시합니다. null 이면 숨깁니다. */
  setProfile: (profile: FarHorizonProfile | null) => void;
  hasProfile: () => boolean;
  /** 망원 줌 시야(방위·FOV·화면비·조작 여부)를 클립맵 매니저로 전달하는 옵저버를 등록합니다. */
  setCameraObserver: (cb: ((azDeg: number, vFovDeg: number, aspect: number, interacting: boolean) => void) | null) => void;
  notifyCamera: (azDeg: number, vFovDeg: number, aspect: number, interacting: boolean) => void;
  dispose: () => void;
}

function buildFarHorizonGeometry(azBins: number, numBands: number): THREE.BufferGeometry {
  const cols = azBins + 1; // 0° 와 360° 이음매 닫기
  const vertsPerBand = cols * 2;
  const totalVerts = numBands * vertsPerBand;

  const pos = new Float32Array(totalVerts * 3);
  const peak = new Float32Array(totalVerts * 4);
  const valid = new Float32Array(totalVerts);

  for (let b = 0; b < numBands; b++) {
    const r = BAND_RADII[Math.min(b, BAND_RADII.length - 1)];
    const baseV = b * vertsPerBand;
    for (let c = 0; c < cols; c++) {
      const azRad = ((c % azBins) / azBins) * Math.PI * 2;
      const vBot = baseV + c * 2;
      const vTop = vBot + 1;

      pos[vBot * 3] = azRad;
      pos[vBot * 3 + 1] = r;
      pos[vBot * 3 + 2] = 0;

      pos[vTop * 3] = azRad;
      pos[vTop * 3 + 1] = r;
      pos[vTop * 3 + 2] = 1;

      peak[vBot * 4 + 1] = 60000;
      peak[vTop * 4 + 1] = 60000;
    }
  }

  const indices = new Uint32Array(numBands * azBins * 6);
  let o = 0;
  for (let b = 0; b < numBands; b++) {
    const baseV = b * vertsPerBand;
    for (let c = 0; c < azBins; c++) {
      const b0 = baseV + c * 2;
      const t0 = b0 + 1;
      const b1 = baseV + (c + 1) * 2;
      const t1 = b1 + 1;
      indices[o++] = b0; indices[o++] = t0; indices[o++] = b1;
      indices[o++] = b1; indices[o++] = t0; indices[o++] = t1;
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geom.setAttribute('aPeak', new THREE.BufferAttribute(peak, 4));
  geom.setAttribute('aValid', new THREE.BufferAttribute(valid, 1));
  geom.setIndex(new THREE.BufferAttribute(indices, 1));
  geom.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 600);
  return geom;
}

export function createFarHorizonField(opts: {
  azBins?: number;
  numBands?: number;
} = {}): FarHorizonFieldHandle {
  const azBins = opts.azBins ?? FAR_HORIZON_AZ_BINS;
  const numBands = opts.numBands ?? FAR_HORIZON_BANDS;

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uObsElevM: { value: 0 },
      uEyeHeightM: { value: 1.6 },
      uDepthOnly: { value: 0 }, uSkyAzL: { value: Array.from({ length: 6 }, () => new THREE.Vector4(1, 1, 1, 1)) }, uSkyAzT: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0.5, 0.5, 0.5, 0.5)) }, uSkyTFlat: { value: 0.5 },
      uSurfaceIrr: { value: new THREE.Vector3(0.05, 0.06, 0.08) },
      uSunRadiance: { value: new THREE.Vector3(0, 0, 0) },
      uSunAzRad: { value: 0 },
      uSunAltRad: { value: 0.5 },
      uSunAltDeg: { value: 30 },
      uMoonRadiance: { value: new THREE.Vector3(0, 0, 0) },
      uMoonAzRad: { value: 0 },
      uMoonAltRad: { value: 0 },
      uAlbedo: { value: new THREE.Vector3(0.22, 0.17, 0.13) },
      uLitAlbedo: { value: new THREE.Vector3(0.048, 0.065, 0.048) },
      uExposure: { value: 1.0 },
      uSaturation: { value: 1.0 },
      uHazeRadiance: { value: new THREE.Vector3(0.05, 0.06, 0.09) },
      uOzoneDU: { value: 330 },
      uUseLutAerial: { value: 0.0 },
      uLutSkyGain: { value: 0.0 },
      uLutHazeSrc: { value: 0.0 },
      uLutFogExtKm: { value: 0.0 },
      tTerrainAerial: { value: null as THREE.Texture | null },
      uBeta: { value: 0.08 },
      uAngstrom: { value: 1.3 },
      uElevScale: { value: 1.0 },
      uOvercast: { value: 0.0 },
      uSnowCover: { value: 0 },
      uSnowLineM: { value: 6000 },
      uSnowBeltM: { value: 180 },
      uSnowLatSign: { value: 1 },
      ...makeTuningUniforms(),
    },
    vertexShader: FAR_HORIZON_VERT,
    fragmentShader: FAR_HORIZON_FRAG,
    side: THREE.DoubleSide,
    depthWrite: true,
    depthTest: true,
  });

  const geometry = buildFarHorizonGeometry(azBins, numBands);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'farHorizonField';
  mesh.frustumCulled = false;
  mesh.visible = false;

  const distMaterial = material.clone();
  distMaterial.uniforms = material.uniforms;
  distMaterial.defines = { FAR_DIST_OUT: 1 };
  distMaterial.transparent = false;
  distMaterial.blending = THREE.NoBlending;
  const distMesh = new THREE.Mesh(geometry, distMaterial);
  distMesh.name = 'farHorizonFieldDist';
  distMesh.frustumCulled = false;
  distMesh.layers.set(LAYER_TERRAIN_DIST);
  distMesh.visible = false;

  const litMaterial = material.clone();
  litMaterial.uniforms = material.uniforms;
  litMaterial.defines = { FAR_LIT_OUT: 1 };
  litMaterial.transparent = false;
  litMaterial.blending = THREE.NoBlending;
  const litMesh = new THREE.Mesh(geometry, litMaterial);
  litMesh.name = 'farHorizonFieldLit';
  litMesh.frustumCulled = false;
  litMesh.layers.set(LAYER_TERRAIN_LIT);
  litMesh.visible = false;

  let loaded = false;
  let cameraObserver: ((azDeg: number, vFovDeg: number, aspect: number, interacting: boolean) => void) | null = null;

  const setProfile = (profile: FarHorizonProfile | null) => {
    if (!profile || profile.bands.length === 0) {
      loaded = false;
      mesh.visible = false;
      distMesh.visible = false;
      litMesh.visible = false;
      return;
    }

    const peakAttr = geometry.getAttribute('aPeak') as THREE.BufferAttribute;
    const validAttr = geometry.getAttribute('aValid') as THREE.BufferAttribute;
    const peakArr = peakAttr.array as Float32Array;
    const validArr = validAttr.array as Float32Array;

    const cols = azBins + 1;
    const vertsPerBand = cols * 2;
    let anyValid = false;

    for (let b = 0; b < numBands; b++) {
      const band = profile.bands[b];
      const baseV = b * vertsPerBand;
      if (!band || band.elevM.length !== azBins) {
        for (let c = 0; c < cols; c++) {
          const vBot = baseV + c * 2;
          validArr[vBot] = 0;
          validArr[vBot + 1] = 0;
        }
        continue;
      }

      // 동일 산괴 내 인접 방위 5-탭 가우시안 평활 + 거시 능선 기울기 보정으로 1픽셀 DEM 법선 튐 제거
      const smGradE = new Float32Array(azBins);
      const smGradS = new Float32Array(azBins);
      const kWeights = [1, 2, 3, 2, 1];
      const dAzRad = (Math.PI * 2) / azBins;
      for (let i = 0; i < azBins; i++) {
        const elev = band.elevM[i];
        const dist = band.distM[i];
        if (!(elev > 1.0 && dist > 500)) continue;
        let sumE = 0;
        let sumS = 0;
        let sumW = 0;
        for (let k = -2; k <= 2; k++) {
          const j = (i + k + azBins) % azBins;
          const je = band.elevM[j];
          const jd = band.distM[j];
          if (je > 1.0 && jd > 500 && Math.abs(jd - dist) < dist * 0.20) {
            const w = kWeights[k + 2];
            sumE += band.gradE[j] * w;
            sumS += band.gradS[j] * w;
            sumW += w;
          }
        }
        let gE = sumW > 0 ? sumE / sumW : band.gradE[i];
        let gS = sumW > 0 ? sumS / sumW : band.gradS[i];

        const jPrev = (i + azBins - 1) % azBins;
        const jNext = (i + 1) % azBins;
        if (
          band.elevM[jPrev] > 1.0 && band.distM[jPrev] > 500 &&
          band.elevM[jNext] > 1.0 && band.distM[jNext] > 500 &&
          Math.abs(band.distM[jPrev] - dist) < dist * 0.20 &&
          Math.abs(band.distM[jNext] - dist) < dist * 0.20
        ) {
          const azRad = (i / azBins) * Math.PI * 2;
          const ridgeSlope = (band.elevM[jNext] - band.elevM[jPrev]) / Math.max(100, 2 * dist * dAzRad);
          gE = gE * 0.72 + ridgeSlope * Math.cos(azRad) * 0.28;
          gS = gS * 0.72 + ridgeSlope * Math.sin(azRad) * 0.28;
        }
        smGradE[i] = Math.max(-0.75, Math.min(0.75, gE));
        smGradS[i] = Math.max(-0.75, Math.min(0.75, gS));
      }

      for (let c = 0; c < cols; c++) {
        const i = c % azBins;
        const elev = band.elevM[i];
        const dist = band.distM[i];
        const isLand = elev > 1.0 && dist > 500;
        const vBot = baseV + c * 2;
        const vTop = vBot + 1;

        if (isLand) {
          anyValid = true;
          const gE = smGradE[i];
          const gS = smGradS[i];
          peakArr[vBot * 4] = elev;
          peakArr[vBot * 4 + 1] = dist;
          peakArr[vBot * 4 + 2] = gE;
          peakArr[vBot * 4 + 3] = gS;
          peakArr[vTop * 4] = elev;
          peakArr[vTop * 4 + 1] = dist;
          peakArr[vTop * 4 + 2] = gE;
          peakArr[vTop * 4 + 3] = gS;
          validArr[vBot] = 1;
          validArr[vTop] = 1;
        } else {
          // 인접 열이 유효한 산이면 해발 0m 로 부드럽게 내려앉아 깎인 절벽을 방지합니다.
          const prevI = (i + azBins - 1) % azBins;
          const nextI = (i + 1) % azBins;
          const prevValid = band.elevM[prevI] > 1.0 && band.distM[prevI] > 500;
          const nextValid = band.elevM[nextI] > 1.0 && band.distM[nextI] > 500;
          const refDist = prevValid ? band.distM[prevI] : (nextValid ? band.distM[nextI] : 60000);
          peakArr[vBot * 4] = 0;
          peakArr[vBot * 4 + 1] = refDist;
          peakArr[vBot * 4 + 2] = 0;
          peakArr[vBot * 4 + 3] = 0;
          peakArr[vTop * 4] = 0;
          peakArr[vTop * 4 + 1] = refDist;
          peakArr[vTop * 4 + 2] = 0;
          peakArr[vTop * 4 + 3] = 0;
          validArr[vBot] = 0;
          validArr[vTop] = 0;
        }
      }
    }

    peakAttr.needsUpdate = true;
    validAttr.needsUpdate = true;
    material.uniforms.uObsElevM.value = profile.observerGroundElevM;
    loaded = anyValid;
    mesh.visible = anyValid;
    distMesh.visible = anyValid;
    litMesh.visible = anyValid;
  };

  return {
    mesh,
    distMesh,
    litMesh,
    material,
    setProfile,
    hasProfile: () => loaded,
    setCameraObserver: (cb) => { cameraObserver = cb; },
    notifyCamera: (azDeg, vFovDeg, aspect, interacting) => {
      cameraObserver?.(azDeg, vFovDeg, aspect, interacting);
    },
    dispose: () => {
      cameraObserver = null;
      geometry.dispose();
      material.dispose();
      distMaterial.dispose();
      litMaterial.dispose();
    },
  };
}

/** 매 프레임 카메라 원점과 실시간 눈높이(1.6 m ~ 300 m)를 맞춥니다. */
export function updateFarHorizonEye(
  handle: FarHorizonFieldHandle,
  camera: THREE.Camera,
  eyeHeightM: number,
  visible: boolean,
  /** 땅이 쓰는 발밑 고도(m). 없으면 능선 자료를 만들 때의 고도. */
  eyeGroundM?: number,
): void {
  const show = visible && handle.hasProfile();
  handle.mesh.position.copy(camera.position);
  handle.mesh.visible = show;
  handle.distMesh.position.copy(camera.position);
  handle.distMesh.visible = show;
  handle.litMesh.position.copy(camera.position);
  handle.litMesh.visible = show;
  handle.material.uniforms.uEyeHeightM.value = eyeHeightM;
  if (eyeGroundM !== undefined && Number.isFinite(eyeGroundM)) handle.material.uniforms.uObsElevM.value = eyeGroundM;
}
