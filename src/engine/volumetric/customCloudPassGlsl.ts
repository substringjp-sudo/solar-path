/**
 * customCloudPass 의 GLSL 소스(정점 · 레이마치 · 합성) — 2,600줄 파일에서 셰이더 글자만 따로 뺌(안정화 큰 파일 분할).
 * 파이프라인(렌더 타깃 · uniform 연결 · 프레임 단계)은 customCloudPass.ts, 여기에는 문자열과 그 문자열이 쓰는 상수만 둡니다.
 */
import { RAYMARCH_PART_1 } from './customCloudRaymarch1';
import { RAYMARCH_PART_2 } from './customCloudRaymarch2';
import { RAYMARCH_PART_3 } from './customCloudRaymarch3';
import { RAYMARCH_PART_4 } from './customCloudRaymarch4';
export { BILLOW_DIR_COUNT } from './customCloudBillow';



export const FULLSCREEN_VERT = /* glsl */ `
precision highp float;
in vec3 position;
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/**
 * Pass 1: 모바일 최적화 구면 볼륨 레이마처 (GLSL 300 es).
 * - 구면 교차 및 지구 좌표: highp
 * - 밀도 평가, 2중 시트/장파장, 매크로 LUT 컷, 세포/혹/파동장 형태, 3D 침식/권운 결, 다중산란: mediump
 */
export const CLOUD_RAYMARCH_FRAG = RAYMARCH_PART_1 + RAYMARCH_PART_2 + RAYMARCH_PART_3 + RAYMARCH_PART_4;

/**
 * Pass 2: 네이티브 2×2 체커보드 시간 업스케일 + 시간 수렴 TAA.
 * - 정지 화면에서 활성 셀도 히스토리와 시간 누적 블렌딩해 IGN 지터 노이즈와 2×2 체커보드 격자를 완전히 제거.
 */
export const CLOUD_RESOLVE_FRAG = /* glsl */ `
precision highp float;

in vec2 vUv;
layout(location = 0) out vec4 fragColor;
layout(location = 1) out vec4 fragDepth;

uniform sampler2D tCurrent;
uniform sampler2D tHistory;
uniform sampler2D tCurrentDepth;
uniform sampler2D tHistoryDepth;
uniform mat4 uInvProj;
uniform mat4 uCamToEcef;
uniform mat4 uPrevViewProj;
uniform vec3 uCamPosEcef;
uniform float uEarthRadiusM;
uniform float uReprojAltM;
uniform vec2 uFullSize;
uniform vec2 uCurSize;
uniform vec2 uCurrentScale;
uniform vec2 uActiveCell;
uniform float uUpscaleOn;
uniform float uHasHistory;
uniform float uTemporalAlpha;
uniform float uCamMotion;
uniform float uFastScrub;

bool resBadV4(vec4 v) {
  return !(v.x >= -1e20 && v.x <= 1e20 && v.y >= -1e20 && v.y <= 1e20 && v.z >= -1e20 && v.z <= 1e20 && v.w >= -1e20 && v.w <= 1e20);
}

vec4 clean4(vec4 v) {
  return resBadV4(v) ? vec4(0.0) : v;
}

vec4 cleanDepth(vec4 v) {
  return resBadV4(v) ? vec4(250.0, 1.0, 0.0, 0.0) : v;
}

void main() {
  ivec2 fullCoord = ivec2(gl_FragCoord.xy);
  ivec2 curSize = max(ivec2(uCurSize), ivec2(1));
  ivec2 lowCoord = clamp(fullCoord / 2, ivec2(0), curSize - ivec2(1));
  vec2 allocSize = max(vec2(textureSize(tCurrent, 0)), vec2(1.0));
  vec2 halfTexel = 0.5 / allocSize;
  vec2 curUvMax = max(halfTexel, uCurrentScale - halfTexel);
  vec2 curUv = clamp(vUv * uCurrentScale, halfTexel, curUvMax);
  vec4 curSmoothRaw = texture(tCurrent, curUv);
  vec4 curSmooth = clean4(curSmoothRaw);
  vec4 curExactRaw = curSmoothRaw;
  if (uUpscaleOn > 0.5) {
    curExactRaw = texelFetch(tCurrent, lowCoord, 0);
  }
  bool curExactBad = resBadV4(curExactRaw);
  vec4 curExact = curExactBad ? vec4(0.0) : curExactRaw;
  vec4 curDSmooth = cleanDepth(texture(tCurrentDepth, curUv));
  vec4 curDExact = curDSmooth;
  if (uUpscaleOn > 0.5) {
    curDExact = cleanDepth(texelFetch(tCurrentDepth, lowCoord, 0));
  }
  if (uHasHistory < 0.5) {
    fragColor = curSmooth;
    fragDepth = curDSmooth;
    return;
  }

  vec4 ndc = vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec4 vp = uInvProj * ndc;
  vec3 rd = normalize((uCamToEcef * vec4(normalize(vp.xyz / max(abs(vp.w), 1e-6)), 0.0)).xyz);
  // 픽셀별 MRT 구름 전면 거리(tCurrentDepth.r km, .a hitValid)를 우선 사용해 이동·고도 변경 시 잔상 제거
  float hitD = -1.0;
  if (curDExact.a > 0.5 && curDExact.r > 0.05 && curDExact.r < 249.0) {
    hitD = curDExact.r * 1000.0;
  } else if (curDSmooth.a > 0.5 && curDSmooth.r > 0.05 && curDSmooth.r < 249.0) {
    hitD = curDSmooth.r * 1000.0;
  } else {
    float rTarget = uEarthRadiusM + max(uReprojAltM, 300.0);
    float camR = length(uCamPosEcef);
    float b = dot(uCamPosEcef, rd);
    float c = dot(uCamPosEcef, uCamPosEcef) - rTarget * rTarget;
    float disc = max(0.0, b * b - c);
    float sDisc = sqrt(disc);
    hitD = (camR > rTarget && -b - sDisc > 0.0) ? max(150.0, -b - sDisc) : max(150.0, -b + sDisc);
  }
  vec3 worldPos = uCamPosEcef + rd * min(max(hitD, 50.0), 250000.0);

  vec4 prevClip = uPrevViewProj * vec4(worldPos, 1.0);
  vec2 prevUv = (prevClip.xy / max(abs(prevClip.w), 1e-5)) * 0.5 + 0.5;
  bool inBounds = prevClip.w > 0.0 && all(greaterThanEqual(prevUv, vec2(0.0))) && all(lessThanEqual(prevUv, vec2(1.0)));
  if (!inBounds) {
    fragColor = curSmooth;
    fragDepth = curDSmooth;
    return;
  }

  vec4 hist = clean4(texture(tHistory, prevUv));
  vec4 histD = cleanDepth(texture(tHistoryDepth, prevUv));
  float motion = clamp(uCamMotion, 0.0, 1.0);
  bool scrubOn = uFastScrub > 0.5;

  if (uUpscaleOn > 0.5) {
    vec2 cell = mod(floor(gl_FragCoord.xy), 2.0);
    bool isUpdated = abs(cell.x - uActiveCell.x) < 0.5 && abs(cell.y - uActiveCell.y) < 0.5;
    if (isUpdated) {
      if (curExactBad) {
        fragColor = hist;
        fragDepth = histD;
        return;
      }
      // 이동 중 단일 텍셀 레이마치 누락(주변은 구름인데 해당 셀만 알파≈0)으로 흰 점이 박히는 현상 방어
      vec4 effCur = (curExact.a < 0.15 && curSmooth.a > 0.55) ? curSmooth : curExact;
      vec4 effCurD = (curExact.a < 0.15 && curSmooth.a > 0.55) ? curDSmooth : curDExact;
      // 이동 중에도 재투영 이력을 적절히 유지해 드래그 시 구름이 갑자기 흐려지거나 거칠어지는 변화를 완화
      float blendW = scrubOn ? 0.92 : mix(0.38, 0.72, motion);
      fragColor = clean4(mix(hist, effCur, blendW));
      fragDepth = cleanDepth(mix(histD, effCurD, blendW));
      return;
    }
    if (!scrubOn && motion < 0.005) {
      fragColor = hist;
      fragDepth = histD;
      return;
    }
  }

  vec2 texel = 1.0 / allocSize;
  vec4 m1 = curSmooth;
  vec4 m2 = curSmooth * curSmooth;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) continue;
      vec4 s = clean4(texture(tCurrent, clamp(curUv + vec2(float(dx), float(dy)) * texel, halfTexel, curUvMax)));
      m1 += s;
      m2 += s * s;
    }
  }
  vec4 mean = m1 / 9.0;
  vec4 stddev = sqrt(max(m2 / 9.0 - mean * mean, vec4(0.0)));
  float gamma = mix(3.0, 1.35, scrubOn ? 1.0 : motion);
  vec4 clippedHist = clamp(hist, mean - gamma * stddev, mean + gamma * stddev);

  if (uUpscaleOn > 0.5) {
    float w = scrubOn ? 0.72 : clamp(motion * 0.30, 0.0, 0.30);
    fragColor = clean4(mix(clippedHist, curSmooth, w));
    fragDepth = cleanDepth(mix(histD, curDSmooth, w));
  } else {
    if (curExactBad) {
      fragColor = hist;
      fragDepth = histD;
      return;
    }
    float alpha = scrubOn ? 0.72 : clamp(mix(uTemporalAlpha, 0.65, motion), 0.04, 1.0);
    fragColor = clean4(mix(clippedHist, curExact, alpha));
    fragDepth = cleanDepth(mix(histD, curDExact, alpha));
  }
}
`;
