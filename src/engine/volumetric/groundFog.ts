/**
 * 땅에 붙은 안개층 — 소광 σ(z) = σ0 / (1 + e^((z − 꼭대기)/번짐)) 한 층을 해석적으로 적분합니다(표본 · 텍스처 없음).
 * 입력은 `aerosolOpticsFromObs().fog`(시정 → 소광 직접, 습도 단면 → 꼭대기). 1.5 km 연무층(hazeP)과는 따로라 짙어도 하늘 전체가 막히지 않습니다.
 * 빛: 보존 산란에 가까운 물방울층의 2류(two-stream) 플럭스 + 앞산란 봉우리를 뺀(δ 축척) 직달 한 번 산란.
 */
import { FOG_G } from '../../utils/weather/sunVisibility';

/** δ 축척: 앞으로 거의 그대로 가는 몫(g²)을 뺀 유효 소광 비율 · 확산 저항 0.75(1 − g). */
const FOG_DELTA = 1 - FOG_G * FOG_G, FOG_K = 0.75 * (1 - FOG_G);

/** 카메라 높이에서 본 안개층: 지면 물체에 쓸 평균 소광(km⁻¹)과 눈 위로 남은 광학두께. 눈이 층 위면 시선 중 층 안 길이 비율만. */
export function groundFogAt(p: { heightM?: number; altitudeM?: number; haze?: { fogExtKm?: number; fogTopKm?: number } } | null | undefined): { extKm: number; tauAbove: number } {
  const k = p?.haze?.fogExtKm ?? 0;
  if (!(k > 0)) return { extKm: 0, tauAbove: 0 };
  const ground = (p?.heightM ?? 0) / 1000, eye = ground + Math.max(0, p?.altitudeM ?? 0) / 1000, top = p?.haze?.fogTopKm ?? 0;
  return { extKm: eye <= top ? k : (k * Math.max(0, top - ground)) / Math.max(1e-3, eye - ground), tauAbove: k * Math.max(0, top - eye) };
}

/** 공용 함수: 층 적분 F(z) · 눈에서 시선 거리까지의 광학두께(지구 곡률 포함) · 그 높이까지 내려온 빛. fogP = (σ0, 꼭대기 해발 km, 번짐 km, 연직 τ).
 * volFogFlux: 층 꼭대기 조도(직달 법선 sunE · 확산 skyE)가 높이 z 에 남기는 직달 비율 dirT · 아래로 가는 확산 fluxD · 위로 가는 확산 fluxU. */
export const GROUND_FOG_GLSL = `
uniform vec4 fogP;
float volFogF(float z) { float zc = min(z, fogP.y + 40.0 * fogP.z); return zc - fogP.z * log(1.0 + exp((zc - fogP.y) / fogP.z)); }
float volFogTau(float zE, float s, float distKm) {
  float zTop = fogP.y + 6.0 * fogP.z, dT = zTop - zE, zLow = zE - 3180.0 * s * s;
  float L = dT > 0.0 ? (sqrt(s * s + dT / 3180.0) - s) * 6360.0 : (s < 0.0 && zLow < zTop ? -12720.0 * s : 0.0);
  float zEnd = dT > 0.0 ? zTop : zLow;
  float useDist = max(step(distKm, L), step(dT, 0.0) * step(distKm, 1e8));
  L = mix(L, min(distKm, 1e4), useDist);
  zEnd = mix(zEnd, zE + s * L + L * L / 12720.0, useDist);
  float dZ = zEnd - zE;
  float zMid = min((0.5 * (zE + zEnd) - fogP.y) / fogP.z, 40.0);
  float avg = abs(dZ) < 0.002 ? 1.0 / (1.0 + exp(zMid)) : (volFogF(zEnd) - volFogF(zE)) / dZ;
  return min(fogP.x * L * clamp(avg, 0.0, 1.0), 60.0);
}
void volFogFlux(float z, float muS, float q, vec3 sunE, vec3 skyE, out float dirT, out vec3 fluxD, out vec3 fluxU) {
  float tV = fogP.w * q, ta = clamp(fogP.x * q * (fogP.y - volFogF(z)), 0.0, tV);
  float m = max(muS, 0.0);
  dirT = exp(-${FOG_DELTA.toFixed(4)} * ta / max(muS, 0.06));
  vec3 total = (sunE * m + skyE) / (1.0 + ${FOG_K.toFixed(4)} * tV);
  float below = ${FOG_K.toFixed(4)} * (tV - ta);
  fluxD = max(total * (1.0 + below) - sunE * m * dirT, vec3(0.0));
  fluxU = total * (below + 0.15);
}
`;

/** 하늘 합성 셰이더: 연무까지 끝난 화소 위에 안개를 얹음. 눈이 층 안이면 안개가 맨 앞, 층 위면 연무가 안개 앞.
 * 직달 한 번 산란 = 넓게 퍼지는 몫(δ 축척 g' = 0.46, gWide) + 앞산란 봉우리(해 둘레 빛무리, 안 흩어진 직달만, gPeak). 층 위에서 볼 때는 내려가며 깎이는 몫 1/(1 + μ시선/μ해).
 * 밤 도시: 가로등 · 창 불빛이 물방울에 되비침 — 땅이 받는 도시빛(cityTerrainIrr, 지형과 같은 단위)의 반(위아래 평균 0.7 × 0.5). */
export const GROUND_FOG_APPLY_GLSL = `
  float gFogT = 1.0, gFogTNear = 1.0;
  if (fogP.x > 0.0) {
    float gZ = length(vCameraPosition) - 6360.0;
    // 지역 분포: 층 안 구간의 평균 안개 배율. 내 자리 배율은 가까운 구간(1.5 km)에.
    vec2 gSp = volRegSpan(gZ, hS, hKm, fogP.y, max(fogP.y - gZ, 0.0));
    float gQ = volRegMean(hEN, gSp.x, gSp.y).y;
    gFogT = exp(-volFogTau(gZ, hS, hKm) * gQ);
    gFogTNear = exp(-volFogTau(gZ, hS, min(hKm, 1.5)) * hazeR0.y);
    float gAbove = smoothstep(0.0, 0.5, (gZ - fogP.y) * fogP.x / max(fogP.w, 1e-4));
    float gDirT; vec3 gD, gU;
    volFogFlux(gZ, hSinSunRaw, max(gQ, hazeR0.y), hSunE, hSkyE - hNightSkyE + hNightFogE, gDirT, gD, gU);
    float gMu = max(hSinSunRaw, 0.06), gMv = max(-hS, 0.0) / gMu * gAbove;
    float gWide = ${FOG_DELTA.toFixed(4)} * gDirT * (0.0627 / pow(1.2116 - 0.92 * hCosS, 1.5)) / (1.0 + ${FOG_DELTA.toFixed(4)} * gMv);
    // 건물·지형 화소(hKm < 1e8)나 역광·능선 그늘(hTerSunVis) 앞 공기에는 해 둘레 앞산란 봉우리(gPeak)가 건물을 뚫고 빛나지 않게 연무(hDirScaleBg)와 동일하게 차폐합니다.
    float gPeak = ${(1 - FOG_DELTA).toFixed(4)} * pow(gDirT, ${(1 / FOG_DELTA).toFixed(3)}) * (0.01075 / pow(1.8649 - 1.86 * hCosS, 1.5)) / (1.0 + gMv) * hDirScaleBg;
    vec3 gL = mix(gU, gD, clamp(0.5 + 0.75 * hS, 0.0, 1.0)) * 0.3183 + hSunE * (hTerSunVis * (gWide + gPeak) * hSunAbove);
    gL += cityTerrainIrr * (0.35 / (1.0 + ${FOG_K.toFixed(4)} * fogP.w));
    outputColor.rgb = outputColor.rgb * gFogT + (gL * mix(vec3(1.0), hTBg, gAbove) + hFogPart * gAbove) * (1.0 - gFogT);
  }
`;
