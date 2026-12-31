/**
 * SceneComposerShaders.ts
 * SceneComposer가 쓰는 2D 합성 · 확대 · 블룸 · 박명광선 · 디더 · 장노출 누적 GLSL 셰이더 모음.
 * (CATMULL_GLSL · DENOISE_GLSL 원문은 capture-test.mjs 정합 검사를 위해 SceneComposer.ts에 유지합니다.)
 */

/**
 * 지형 거리의 부호화(§117). 8비트 RGBA 두 칸(R·G)에 16비트로 log2 거리를 담습니다 — 1m ~ 1048km 를
 * 20옥타브로, 한 칸 0.02%. 부동소수 렌더 타깃은 GLES2 기기에서 갈리므로 쓰지 않습니다. 지운 값(1,1)은
 * "지형 없음" 입니다(`terrainDistDecodeKm` 가 1e9 를 냄).
 */
export const TERRAIN_DIST_GLSL = `
vec4 terrainDistEncode(float km){
  float t = clamp(log2(max(km, 1e-3) / 1e-3) / 20.0, 0.0, 0.9999);
  float v = floor(t * 65535.0 + 0.5);
  float hi = floor(v / 256.0);
  return vec4(hi / 255.0, (v - hi * 256.0) / 255.0, 0.0, 1.0);
}
float terrainDistDecodeKm(vec4 c){
  float t = (floor(c.r * 255.0 + 0.5) * 256.0 + floor(c.g * 255.0 + 0.5)) / 65535.0;
  return t > 0.99995 ? 1e9 : 1e-3 * exp2(t * 20.0);
}
`;

export const BLIT_VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  // 전체화면 사각형 — 변환 없이 클립 공간에 그대로 놓습니다.
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const makeBlitFrag = (catmullGlsl: string) => `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexSize;
uniform sampler2D uDist;
uniform float uDistOn;
varying vec2 vUv;
${catmullGlsl}
${TERRAIN_DIST_GLSL}
float distClass(vec2 uv){
  float km = terrainDistDecodeKm(texture2D(uDist, uv));
  return km > 1e8 ? 40.0 : log2(km);          // 하늘(지형 없음)은 멀리 떨어진 한 값
}
void main() {
  vec4 base = catmullRom(uTex, vUv, uTexSize);
  if (uDistOn < 0.5) { gl_FragColor = base; return; }
  float here = distClass(vUv);
  vec2 p = vUv * uTexSize - 0.5;
  vec2 f = fract(p), i0 = floor(p);
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  bool mismatch = false;
  for (int k = 0; k < 4; k++) {
    vec2 o = vec2(mod(float(k), 2.0), floor(float(k) / 2.0));
    vec2 uvT = (i0 + o + 0.5) / uTexSize;
    bool same = abs(distClass(uvT) - here) < 0.5;   // 거리 41% 안 — 같은 사면·같은 하늘
    if (!same) mismatch = true;
    float w = (o.x > 0.5 ? f.x : 1.0 - f.x) * (o.y > 0.5 ? f.y : 1.0 - f.y) * (same ? 1.0 : 0.0);
    acc += w * texture2D(uTex, uvT);
    wsum += w;
  }
  if (!mismatch) { gl_FragColor = base; return; }
  gl_FragColor = wsum > 1e-4 ? acc / wsum : texture2D(uTex, (floor(vUv * uTexSize) + 0.5) / uTexSize);
}
`;

/** §127 선형 → sRGB 부호화. */
export const SRGB_ENCODE_GLSL = `
vec3 linearToSrgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
`;

export const FXAA_SAMPLE_GLSL = `
float fxaaSampleLuma(vec3 c, float encodeSrgb) {
  vec3 s = encodeSrgb > 0.5 ? linearToSrgb(c) : c;
  return dot(s, vec3(0.299, 0.587, 0.114));
}
vec4 fxaaSample(sampler2D tex, vec2 uv, vec2 invRes, float encodeSrgb) {
  vec4 rgbaM = texture2D(tex, uv);
  vec3 rgbM  = rgbaM.rgb;
  vec3 rgbNW = texture2D(tex, uv + vec2(-1.0, -1.0) * invRes).rgb;
  vec3 rgbNE = texture2D(tex, uv + vec2( 1.0, -1.0) * invRes).rgb;
  vec3 rgbSW = texture2D(tex, uv + vec2(-1.0,  1.0) * invRes).rgb;
  vec3 rgbSE = texture2D(tex, uv + vec2( 1.0,  1.0) * invRes).rgb;
  float lumaM  = fxaaSampleLuma(rgbM, encodeSrgb);
  float lumaNW = fxaaSampleLuma(rgbNW, encodeSrgb);
  float lumaNE = fxaaSampleLuma(rgbNE, encodeSrgb);
  float lumaSW = fxaaSampleLuma(rgbSW, encodeSrgb);
  float lumaSE = fxaaSampleLuma(rgbSE, encodeSrgb);
  float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  float lumaRange = lumaMax - lumaMin;
  if (lumaRange < max(0.025, lumaMax * 0.125)) return rgbaM;
  vec2 dir;
  dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
  dir.y =  ((lumaNW + lumaSW) - (lumaNE + lumaSE));
  float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 1.0 / 128.0);
  float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * invRes;
  vec3 rgbA = 0.5 * (
    texture2D(tex, uv + dir * (1.0 / 3.0 - 0.5)).rgb +
    texture2D(tex, uv + dir * (2.0 / 3.0 - 0.5)).rgb
  );
  vec3 rgbB = rgbA * 0.5 + 0.25 * (
    texture2D(tex, uv + dir * -0.5).rgb +
    texture2D(tex, uv + dir *  0.5).rgb
  );
  float lumaB = fxaaSampleLuma(rgbB, encodeSrgb);
  return vec4((lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB, rgbaM.a);
}
`;

export const TIMEWARP_UV_GLSL = `
uniform float uTimewarpOn;
uniform mat3 uTimewarpH;
vec2 timewarpUv(vec2 uv) {
  if (uTimewarpOn < 0.5) return uv;
  vec3 h = uTimewarpH * vec3(uv * 2.0 - 1.0, 1.0);
  if (h.z <= 1e-4) return clamp(uv, 0.001, 0.999);
  return clamp((h.xy / h.z) * 0.5 + 0.5, 0.001, 0.999);
}
`;

export const makeExtMaskFrag = (catmullGlsl: string, denoiseGlsl: string) => `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexSize;
uniform sampler2D uDist;
uniform float uDistOn;
varying vec2 vUv;
${TERRAIN_DIST_GLSL}
${catmullGlsl}
${denoiseGlsl}
${SRGB_ENCODE_GLSL}
${TIMEWARP_UV_GLSL}
void main() {
  vec2 wuv = timewarpUv(vUv);
  vec4 t = texture2D(uTex, wuv);
  float hasTer = (uDistOn > 0.5 && terrainDistDecodeKm(texture2D(uDist, wuv)) < 1e8) ? 1.0 : 0.0;
  gl_FragColor = vec4(linearToSrgb(t.rgb), clamp(max(t.a, hasTer), 0.0, 1.0));
}
`;

export const makeExtFrontFrag = (catmullGlsl: string, denoiseGlsl: string) => `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexSize;
uniform sampler2D uDist;
uniform float uTerrainLitOn;
uniform float uAntiAlias;
varying vec2 vUv;
${TERRAIN_DIST_GLSL}
${catmullGlsl}
${denoiseGlsl}
${SRGB_ENCODE_GLSL}
${FXAA_SAMPLE_GLSL}
${TIMEWARP_UV_GLSL}
void main() {
  vec2 wuv = timewarpUv(vUv);
  if (uTerrainLitOn < 0.5 && terrainDistDecodeKm(texture2D(uDist, wuv)) > 1e8) discard;
  vec4 t;
  if (uAntiAlias > 0.5) {
    t = fxaaSample(uTex, wuv, 1.0 / max(uTexSize, vec2(1.0)), 1.0);
  } else {
    t = texture2D(uTex, wuv);
  }
  float a = clamp(t.a, 0.0, 1.0);
  if (a <= 0.002) discard;
  vec3 srgb = linearToSrgb(t.rgb);
  gl_FragColor = vec4(uTerrainLitOn > 0.5 ? srgb * a : srgb, a);
}
`;

/** 디더 — 8비트로 내려앉을 때 생기는 밴딩을 흩습니다 (Jimenez interleaved gradient noise). */
export const DITHER_GLSL = `
float ditherNoise(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}
float bayer4(vec2 p) {
  vec2 m = mod(floor(p), 4.0);
  int x = int(m.x);
  int y = int(m.y);
  int idx = y * 4 + x;
  if (idx == 0) return 0.5 / 16.0;
  if (idx == 1) return 8.5 / 16.0;
  if (idx == 2) return 2.5 / 16.0;
  if (idx == 3) return 10.5 / 16.0;
  if (idx == 4) return 12.5 / 16.0;
  if (idx == 5) return 4.5 / 16.0;
  if (idx == 6) return 14.5 / 16.0;
  if (idx == 7) return 6.5 / 16.0;
  if (idx == 8) return 3.5 / 16.0;
  if (idx == 9) return 11.5 / 16.0;
  if (idx == 10) return 1.5 / 16.0;
  if (idx == 11) return 9.5 / 16.0;
  if (idx == 12) return 15.5 / 16.0;
  if (idx == 13) return 7.5 / 16.0;
  if (idx == 14) return 13.5 / 16.0;
  return 5.5 / 16.0;
}
`;

export const makeUpscaleFrag = (catmullGlsl: string, denoiseGlsl: string) => `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexSize;
uniform sampler2D uDist;
uniform float uDistOn;
uniform float uSurfaceDither;
uniform float uDither;
/** 1 이면 선형 값을 sRGB 로 부호화(§127 볼륨 하늘 텍스처). 하늘돔 버퍼는 이미 표시 값이라 0. */
uniform float uEncodeSrgb;
uniform float uAntiAlias;
/** 해 둘레 아지랑이(2026-12-03): xy = 해 화면 좌표(0..1), z = 세기(0 이면 꺼짐), w = 시간(초). 해 쪽으로 크게 당길 때만 z > 0. */
uniform vec4 uShimmer;
varying vec2 vUv;
${TERRAIN_DIST_GLSL}
${DITHER_GLSL}
${catmullGlsl}
${denoiseGlsl}
${SRGB_ENCODE_GLSL}
${FXAA_SAMPLE_GLSL}
${TIMEWARP_UV_GLSL}
vec2 shimmerUv(vec2 uv) {
  if (uShimmer.z <= 0.0) return uv;
  vec2 asp = vec2(uTexSize.x / max(uTexSize.y, 1.0), 1.0);
  vec2 d = (uv - uShimmer.xy) * asp;
  float fall = exp(-dot(d, d) / (2.0 * 0.20 * 0.20));          // 해에서 멀수록 부드럽게 0
  vec2 p = uv * asp * 16.0;
  float t = uShimmer.w;
  vec2 off = vec2(
    sin(p.y * 1.7 + t * 3.1 + sin(p.x * 1.3 + t * 1.9)) + 0.5 * sin(p.y * 4.1 - t * 5.3),
    sin(p.x * 1.9 - t * 2.7 + sin(p.y * 1.1 - t * 2.3)) + 0.5 * sin(p.x * 3.7 + t * 4.7));
  return uv + off * uShimmer.z * fall * 0.0045 / asp;
}
void main() {
  vec2 suv = timewarpUv(shimmerUv(vUv));
  bool didSurfaceDither = false;
  float surfToneDither = 0.0;
  vec3 c;
  if (uSurfaceDither > 0.5 && uDistOn > 0.5) {
    vec4 d0 = texture2D(uDist, suv);
    float km0 = terrainDistDecodeKm(d0);
    if (km0 < 1e8) {
      didSurfaceDither = true;
      float isSea = d0.b > 0.5 ? 1.0 : 0.0;
      float isBld = (d0.b > 0.25 && d0.b <= 0.5) ? 1.0 : 0.0;
      vec2 pTex = suv * uTexSize;
      vec2 cell = floor(pTex);
      float b0 = bayer4(gl_FragCoord.xy) - 0.5;
      float b1 = bayer4(gl_FragCoord.xy + vec2(2.0, 1.0)) - 0.5;
      float spread = isBld > 0.5 ? 0.58 : (isSea > 0.5 ? 0.74 : 0.68);
      vec2 dCell = floor(pTex + vec2(b0, b1) * spread);
      vec2 dUv = clamp((dCell + 0.5) / uTexSize, vec2(0.0), vec2(1.0));
      vec4 d1 = texture2D(uDist, dUv);
      float km1 = terrainDistDecodeKm(d1);
      bool sameType = abs(d1.b - d0.b) < 0.15;
      bool sameDepth = km1 < 1e8 && abs(log2(max(km1, 1e-3)) - log2(max(km0, 1e-3))) < 0.35;
      vec2 pickUv = (sameType && sameDepth) ? dUv : clamp((cell + 0.5) / uTexSize, vec2(0.0), vec2(1.0));
      c = texture2D(uTex, pickUv).rgb;
      float distFade = mix(0.24, 1.0, exp(-max(km0 - 1.2, 0.0) / 5.5));
      float toneAmp = (isBld > 0.5 ? 0.026 : (isSea > 0.5 ? 0.032 : 0.030)) * distFade;
      surfToneDither = b0 * toneAmp;
    }
  }
  if (!didSurfaceDither) {
    if (uEncodeSrgb > 0.5 && uDenoise < 0.5) {
      if (uAntiAlias > 0.5) {
        c = fxaaSample(uTex, suv, 1.0 / max(uTexSize, vec2(1.0)), 1.0).rgb;
      } else {
        c = texture2D(uTex, suv).rgb;
      }
    } else {
      c = skyDenoise(uTex, suv, uTexSize).rgb;
    }
  }
  if (uEncodeSrgb > 0.5) c = linearToSrgb(c);

  // 구식 카메라 광학 패스 (지터 기반 할레이션 · 블랙 리프트 · 미세 채도 감쇠 · 하늘과 맞춘 센서 그레인)
  {
    float n0 = ditherNoise(gl_FragCoord.xy) - 0.5;
    float n1 = ditherNoise(gl_FragCoord.xy + vec2(5.588238, 2.314159)) - 0.5;
    vec2 invTex = 1.0 / max(uTexSize, vec2(1.0));
    float rad = 2.4 + n0 * 0.9;
    float ang = n1 * 1.5707963;
    vec2 dA = vec2(cos(ang), sin(ang)) * invTex * rad;
    vec2 dB = vec2(-dA.y, dA.x);
    vec3 h0 = texture2D(uTex, clamp(suv + dA, 0.0, 1.0)).rgb;
    vec3 h1 = texture2D(uTex, clamp(suv - dA, 0.0, 1.0)).rgb;
    vec3 h2 = texture2D(uTex, clamp(suv + dB, 0.0, 1.0)).rgb;
    vec3 h3 = texture2D(uTex, clamp(suv - dB, 0.0, 1.0)).rgb;
    if (uEncodeSrgb > 0.5) {
      h0 = linearToSrgb(h0);
      h1 = linearToSrgb(h1);
      h2 = linearToSrgb(h2);
      h3 = linearToSrgb(h3);
    }
    vec3 hAvg = (h0 + h1 + h2 + h3) * 0.25;
    float hPeak = max(hAvg.r, max(hAvg.g, hAvg.b));
    float cLuma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float halMask = smoothstep(0.68, 0.96, hPeak);
    float silHal = smoothstep(0.18, 0.56, hPeak - cLuma) * smoothstep(0.45, 0.85, hPeak) * 0.055;
    c += hAvg * vec3(1.04, 0.94, 0.84) * (halMask * 0.065) + hAvg * silHal;

    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(luma), c, 0.90);

    // 암부를 과하게 회색으로 만들지 않는 미세 블랙 리프트(야간 순흑 영역은 최소 유지)
    float liftW = smoothstep(0.01, 0.18, hPeak);
    c = c * 0.985 + vec3(0.008, 0.009, 0.011) * liftW;

    // 하늘/구름의 비주기 디더(ditherNoise)와 결을 맞춘 미세 센서 그레인
    float grainEnv = (0.45 + 0.55 * (1.0 - smoothstep(0.55, 0.98, luma))) * smoothstep(0.005, 0.06, max(luma, hPeak * 0.25));
    c += vec3(n0 * 0.018 + n1 * 0.004, n0 * 0.018, n0 * 0.018 - n1 * 0.004) * grainEnv;
    c = clamp(c, 0.0, 1.0);
  }

  if (didSurfaceDither) {
    float lumaGate = smoothstep(0.02, 0.14, max(c.r, max(c.g, c.b)));
    c = clamp(c + surfToneDither * lumaGate, 0.0, 1.0);
  }
  c += (ditherNoise(gl_FragCoord.xy) - 0.5) * uDither / 255.0;
  gl_FragColor = vec4(c, 1.0);
}
`;

/** 밝은 부분만 뽑아내기 — 부드러운 무릎(soft knee). */
export const BRIGHT_FRAG = `
precision mediump float;
uniform sampler2D uTex;
uniform float uThreshold;
uniform float uKnee;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(uTex, vUv).rgb;
  float l = max(max(c.r, c.g), c.b);
  float soft = clamp(l - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  soft = soft * soft / (4.0 * uKnee + 1e-5);
  float contrib = max(soft, l - uThreshold) / max(l, 1e-5);
  gl_FragColor = vec4(c * contrib, 1.0);
}
`;

/** 분리 가능 가우시안 — 선형 표본 5탭으로 9픽셀 폭을 냅니다. */
export const BLUR_FRAG = `
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uStep;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(uTex, vUv).rgb * 0.2270270270;
  c += texture2D(uTex, vUv + uStep * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(uTex, vUv - uStep * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(uTex, vUv + uStep * 3.2307692308).rgb * 0.0702702703;
  c += texture2D(uTex, vUv - uStep * 3.2307692308).rgb * 0.0702702703;
  gl_FragColor = vec4(c, 1.0);
}
`;

/** 박명광선 — 빛을 더하지 않고 그늘을 뺍니다. */
export const RAY_FRAG = `
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uSunUv;
uniform vec2 uAspect;
uniform float uDensity;
uniform float uDecay;
uniform float uMaskInner;
uniform float uMaskOuter;
varying vec2 vUv;

const int RAY_SAMPLES = 12;

void main() {
  vec2 delta = (vUv - uSunUv) * (uDensity / float(RAY_SAMPLES));
  vec2 uv = vUv;
  float illum = 1.0;
  float acc = 0.0;
  float wsum = 0.0;
  for (int i = 0; i < RAY_SAMPLES; i++) {
    uv -= delta;
    float inside = step(0.0, uv.x) * step(uv.x, 1.0)
                 * step(0.0, uv.y) * step(uv.y, 1.0);
    acc += texture2D(uTex, uv).a * illum * inside;
    wsum += illum;
    illum *= uDecay;
  }
  float shade = acc / max(wsum, 1e-4);
  // 태양에서 멀어지면 잦아듭니다 — 화면 반대편까지 그늘이 가면 그건 광선이 아니라 비네팅입니다.
  float d = length((vUv - uSunUv) * uAspect);
  shade *= 1.0 - smoothstep(uMaskInner, uMaskOuter, d);
  // 구름 자신은 빼둡니다.
  shade *= 1.0 - texture2D(uTex, vUv).a;
  gl_FragColor = vec4(vec3(shade), 1.0);
}
`;

/** (원본 + 블룸) × 그늘. 디더는 여기가 아니라 확대 패스가 겁니다. */
export const BLOOM_COMPOSITE_FRAG = `
precision mediump float;
uniform sampler2D uTex;
uniform sampler2D uBloom;
uniform sampler2D uRay;
uniform float uStrength;
uniform float uRayStrength;
varying vec2 vUv;
void main() {
  vec3 base = texture2D(uTex, vUv).rgb;
  vec3 glow = texture2D(uBloom, vUv).rgb;
  float shade = texture2D(uRay, vUv).r;
  gl_FragColor = vec4((base + glow * uStrength) * (1.0 - shade * uRayStrength), 1.0);
}
`;

export const PIXEL_COPY_FRAG = `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uTexSize;
uniform float uFactor;
uniform float uJitter;
varying vec2 vUv;
${DITHER_GLSL}
void main() {
  if (uJitter > 0.5) {
    vec2 pTex = vUv * uTexSize;
    vec2 baseUv = clamp((floor(pTex) + 0.5) / uTexSize, vec2(0.0), vec2(1.0));
    vec3 baseCol = texture2D(uTex, baseUv).rgb;
    float peak = max(baseCol.r, max(baseCol.g, baseCol.b));
    // 4x4 Bayer 주기 행렬 대신 비주기 Interleaved Gradient Noise 를 써서
    // 빽빽한 야간 불빛 영역에서 생기는 4px 주기 모아레(줄패턴)를 제거합니다.
    float n0 = ditherNoise(gl_FragCoord.xy) - 0.5;
    float n1 = ditherNoise(gl_FragCoord.xy + vec2(5.588238, 2.314159)) - 0.5;
    float spread = mix(0.62, 0.24, smoothstep(0.45, 0.92, peak));
    vec2 dCell = floor(pTex + vec2(n0, n1) * spread);
    vec2 dUv = clamp((dCell + 0.5) / uTexSize, vec2(0.0), vec2(1.0));
    vec3 c = texture2D(uTex, dUv).rgb;
    float lumaGate = smoothstep(0.02, 0.14, max(c.r, max(c.g, c.b)));
    c = clamp(c + n0 * 0.022 * lumaGate, 0.0, 1.0);
    gl_FragColor = vec4(c, 1.0);
    return;
  }
  vec2 t = (floor(gl_FragCoord.xy / uFactor) + 0.5) / uTexSize;
  gl_FragColor = texture2D(uTex, t);
}
`;

/** 경량 모바일 FXAA(3.11 edge-blend) — 개발모드 안티앨리어싱 옵션용 최종 화면 패스. */
export const FXAA_FRAG = `
precision highp float;
uniform sampler2D uTex;
uniform vec2 uInvRes;
varying vec2 vUv;
float fxaaLuma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
void main() {
  vec3 rgbM  = texture2D(uTex, vUv).rgb;
  vec3 rgbNW = texture2D(uTex, vUv + vec2(-1.0, -1.0) * uInvRes).rgb;
  vec3 rgbNE = texture2D(uTex, vUv + vec2( 1.0, -1.0) * uInvRes).rgb;
  vec3 rgbSW = texture2D(uTex, vUv + vec2(-1.0,  1.0) * uInvRes).rgb;
  vec3 rgbSE = texture2D(uTex, vUv + vec2( 1.0,  1.0) * uInvRes).rgb;
  float lumaM  = fxaaLuma(rgbM);
  float lumaNW = fxaaLuma(rgbNW);
  float lumaNE = fxaaLuma(rgbNE);
  float lumaSW = fxaaLuma(rgbSW);
  float lumaSE = fxaaLuma(rgbSE);
  float lumaMin = min(lumaM, min(min(lumaNW, lumaNE), min(lumaSW, lumaSE)));
  float lumaMax = max(lumaM, max(max(lumaNW, lumaNE), max(lumaSW, lumaSE)));
  float lumaRange = lumaMax - lumaMin;
  if (lumaRange < max(0.0312, lumaMax * 0.125)) {
    gl_FragColor = vec4(rgbM, 1.0);
    return;
  }
  vec2 dir;
  dir.x = -((lumaNW + lumaNE) - (lumaSW + lumaSE));
  dir.y =  ((lumaNW + lumaSW) - (lumaNE + lumaSE));
  float dirReduce = max((lumaNW + lumaNE + lumaSW + lumaSE) * 0.03125, 1.0 / 128.0);
  float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
  dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * uInvRes;
  vec3 rgbA = 0.5 * (
    texture2D(uTex, vUv + dir * (1.0 / 3.0 - 0.5)).rgb +
    texture2D(uTex, vUv + dir * (2.0 / 3.0 - 0.5)).rgb
  );
  vec3 rgbB = rgbA * 0.5 + 0.25 * (
    texture2D(uTex, vUv + dir * -0.5).rgb +
    texture2D(uTex, vUv + dir *  0.5).rgb
  );
  float lumaB = fxaaLuma(rgbB);
  gl_FragColor = vec4((lumaB < lumaMin || lumaB > lumaMax) ? rgbA : rgbB, 1.0);
}
`;

export const ACCUM_BLEND_FRAG = `
precision highp float;
uniform sampler2D uPrev;
uniform sampler2D uTex;
uniform sampler2D uDist;
uniform float uAlpha;
uniform float uEncodePrev;
uniform float uPackGroundMask;
uniform float uLighten;
varying vec2 vUv;
float decodeDistKm(vec4 c) {
  float t = (floor(c.r * 255.0 + 0.5) * 256.0 + floor(c.g * 255.0 + 0.5)) / 65535.0;
  return t > 0.99995 ? 1e9 : 1e-3 * exp2(t * 20.0);
}
void main() {
  vec3 pRaw = texture2D(uPrev, vUv).rgb;
  vec3 cRaw = texture2D(uTex, vUv).rgb;
  if (uPackGroundMask > 0.5) {
    float isGround = decodeDistKm(texture2D(uDist, vUv)) < 5e8 ? 1.0 : 0.0;
    gl_FragColor = vec4(cRaw, isGround);
    return;
  }
  vec3 pLin = uEncodePrev > 0.5 ? pRaw : pow(max(pRaw, vec3(0.0)), vec3(2.2));
  vec3 cLin = pow(max(cRaw, vec3(0.0)), vec3(2.2));
  vec3 outLin = uLighten > 0.5 ? max(pLin, cLin) : mix(pLin, cLin, clamp(uAlpha, 0.0, 1.0));
  vec3 enc = uEncodePrev > 0.5 ? outLin : pow(clamp(outLin, 0.0, 1.0), vec3(1.0 / 2.2));
  gl_FragColor = vec4(enc, 1.0);
}
`;

export const ACCUM_RESOLVE_FRAG = `
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uBase;
uniform float uEncodeAccum;
uniform float uGain;
uniform float uAsinhK;
uniform float uShadowLift;
uniform float uUseFixedGround;
uniform float uDither;
varying vec2 vUv;
${DITHER_GLSL}
float asinhS(float x) { return log(x + sqrt(x * x + 1.0)); }
vec3 asinhV(vec3 x) { return log(x + sqrt(x * x + 1.0)); }
vec3 acesFilm(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
void main() {
  vec3 accRaw = texture2D(uTex, vUv).rgb;
  vec3 lin = uEncodeAccum > 0.5 ? accRaw : pow(max(accRaw, vec3(0.0)), vec3(2.2));
  lin *= uGain;
  // 암부 리프트(미약한 은하수·지상 윤곽을 블랙 위에서 살림)
  lin = lin + uShadowLift * (1.0 - exp(-lin * 4.0));
  vec3 displaySrgb = uAsinhK > 0.0
    ? pow(clamp(asinhV(uAsinhK * lin) / asinhS(uAsinhK), 0.0, 1.0), vec3(1.0 / 2.2))
    : pow(acesFilm(lin), vec3(1.0 / 2.2));
  if (uUseFixedGround > 0.5) {
    vec4 baseTex = texture2D(uBase, vUv);
    if (baseTex.a > 0.5) {
      vec3 baseLin = pow(max(baseTex.rgb, vec3(0.0)), vec3(2.2));
      baseLin = baseLin * max(1.0, uGain * 0.55) + uShadowLift * 0.5 * (1.0 - exp(-baseLin * 4.0));
      displaySrgb = uAsinhK > 0.0
        ? pow(clamp(asinhV(uAsinhK * baseLin) / asinhS(uAsinhK), 0.0, 1.0), vec3(1.0 / 2.2))
        : pow(acesFilm(baseLin), vec3(1.0 / 2.2));
    }
  }
  displaySrgb += (ditherNoise(gl_FragCoord.xy) - 0.5) * uDither / 255.0;
  gl_FragColor = vec4(displaySrgb, 1.0);
}
`;
