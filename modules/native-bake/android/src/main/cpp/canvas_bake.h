// canvas_bake.h — 2D 캔버스 합성 · SceneComposer 2D 후처리 · 하늘 그림자/축소 · 광학 마스크 패킹 C++17 커널.
// 기존 parallel.h(parallelFor)와 ARM NEON 감지(#if defined(__ARM_NEON))를 재사용하며,
// -fno-fast-math -ffp-contract=off 및 FMA 미사용(vmulq + vaddq 분리)으로 JS 참조 구현과 float32/바이트 완전 일치를 유지합니다.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>
#include "parallel.h"

#if defined(__ARM_NEON)
#include <arm_neon.h>
#ifndef BAKE_NEON
#define BAKE_NEON 1
#endif
#else
#ifndef BAKE_NEON
#define BAKE_NEON 0
#endif
#endif

#ifndef CANVAS_NEON_A64
#if defined(__ARM_NEON) && defined(__aarch64__)
#define CANVAS_NEON_A64 1
#else
#define CANVAS_NEON_A64 0
#endif
#endif

namespace bake {

namespace canvas_detail {

constexpr double kPi = 3.14159265358979323846;
constexpr double kD2R = kPi / 180.0;
constexpr double kR2D = 180.0 / kPi;

inline double clampD(double v, double lo, double hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

inline float clampF(float v, float lo, float hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

// JS Math.round(x) (x >= 0): 정확히 floor(x + 0.5).
inline int roundNonNegU8(double x) {
  if (x <= 0.0) return 0;
  if (x >= 255.0) return 255;
  return (int)std::floor(x + 0.5);
}

// SceneComposerShaders.ts DITHER_GLSL: Jimenez interleaved gradient noise (double 정밀도 일치).
inline double ditherNoiseD(double px, double py) {
  double d = px * 0.06711056 + py * 0.00583715;
  double f1 = d - std::floor(d);
  double p = 52.9829189 * f1;
  return p - std::floor(p);
}

#if CANVAS_NEON_A64
inline float64x2_t ditherNoise2D(float64x2_t px, float64x2_t py) {
  const float64x2_t cX = vdupq_n_f64(0.06711056);
  const float64x2_t cY = vdupq_n_f64(0.00583715);
  const float64x2_t cM = vdupq_n_f64(52.9829189);
  float64x2_t d = vaddq_f64(vmulq_f64(px, cX), vmulq_f64(py, cY));
  float64x2_t f1 = vsubq_f64(d, vrndmq_f64(d));
  float64x2_t p = vmulq_f64(cM, f1);
  return vsubq_f64(p, vrndmq_f64(p));
}
#endif

// SceneComposerShaders.ts SRGB_ENCODE_GLSL: linearToSrgb (JS Math.pow(c, 1/2.4) 일치).
inline double linearToSrgbD(double c) {
  double x = clampD(c, 0.0, 1.0);
  if (x < 0.0031308) return x * 12.92;
  return 1.055 * std::pow(x, 1.0 / 2.4) - 0.055;
}

// SceneComposerShaders.ts ACCUM_RESOLVE_FRAG: asinh & acesFilm.
inline double asinhD(double x) {
  return std::log(x + std::sqrt(x * x + 1.0));
}

inline double acesFilmD(double x) {
  double num = x * (2.51 * x + 0.03);
  double den = x * (2.43 * x + 0.59) + 0.14;
  return clampD(num / den, 0.0, 1.0);
}

// float32 RGBA 텍스처 클램프-투-에지 쌍선형 샘플링 (GL_LINEAR + CLAMP_TO_EDGE 정확 모사, float32).
inline void sampleBilinearRgbaF32(
    const float* img, int w, int h, float uvX, float uvY,
    float& outR, float& outG, float& outB) {
  float cx = uvX * (float)w - 0.5f;
  float cy = uvY * (float)h - 0.5f;
  float fx0 = std::floor(cx);
  float fy0 = std::floor(cy);
  float tx = cx - fx0;
  float ty = cy - fy0;
  int x0 = (int)fx0;
  int y0 = (int)fy0;
  int x1 = x0 + 1;
  int y1 = y0 + 1;
  if (x0 < 0) x0 = 0; else if (x0 >= w) x0 = w - 1;
  if (x1 < 0) x1 = 0; else if (x1 >= w) x1 = w - 1;
  if (y0 < 0) y0 = 0; else if (y0 >= h) y0 = h - 1;
  if (y1 < 0) y1 = 0; else if (y1 >= h) y1 = h - 1;

  const float* p00 = img + ((size_t)y0 * w + x0) * 4;
  const float* p10 = img + ((size_t)y0 * w + x1) * 4;
  const float* p01 = img + ((size_t)y1 * w + x0) * 4;
  const float* p11 = img + ((size_t)y1 * w + x1) * 4;
  float itx = 1.0f - tx;
  float ity = 1.0f - ty;

#if CANVAS_NEON_A64
  float32x4_t v00 = vld1q_f32(p00);
  float32x4_t v10 = vld1q_f32(p10);
  float32x4_t v01 = vld1q_f32(p01);
  float32x4_t v11 = vld1q_f32(p11);
  float32x4_t vItx = vdupq_n_f32(itx);
  float32x4_t vTx = vdupq_n_f32(tx);
  float32x4_t vIty = vdupq_n_f32(ity);
  float32x4_t vTy = vdupq_n_f32(ty);
  float32x4_t top = vaddq_f32(vmulq_f32(v00, vItx), vmulq_f32(v10, vTx));
  float32x4_t bot = vaddq_f32(vmulq_f32(v01, vItx), vmulq_f32(v11, vTx));
  float32x4_t res = vaddq_f32(vmulq_f32(top, vIty), vmulq_f32(bot, vTy));
  alignas(16) float tmp[4];
  vst1q_f32(tmp, res);
  outR = tmp[0];
  outG = tmp[1];
  outB = tmp[2];
#else
  float topR = p00[0] * itx + p10[0] * tx;
  float botR = p01[0] * itx + p11[0] * tx;
  outR = topR * ity + botR * ty;
  float topG = p00[1] * itx + p10[1] * tx;
  float botG = p01[1] * itx + p11[1] * tx;
  outG = topG * ity + botG * ty;
  float topB = p00[2] * itx + p10[2] * tx;
  float botB = p01[2] * itx + p11[2] * tx;
  outB = topB * ity + botB * ty;
#endif
}

} // namespace canvas_detail

// ─────────────────────────────────────────────────────────────────────────────
// 1. 프레임 캔버스 누적 합성 (frameComposite.ts: average / lighten, float32 0..255)
// ─────────────────────────────────────────────────────────────────────────────
// mode: 0 = average (누적 평균, alpha = float32(1/(count+1))), 1 = lighten (채널별 최댓값).
// count == 0 이면 accumIn 은 nullptr 허용 (첫 프레임 복사, A=255).
inline bool canvasCompositeFrameStep(
    int pixelCount, int mode, int count,
    const float* accumIn, const uint8_t* srcRgba, float* accumOut,
    const CancelToken& cancel = CancelToken::none()) {
  if (pixelCount <= 0 || !srcRgba || !accumOut) return false;
  if (cancel.isCancelled()) return false;
  const float alpha = count > 0 ? (float)(1.0 / (double)(count + 1)) : 1.0f;
  const float invAlpha = count > 0 ? (float)(1.0f - alpha) : 0.0f;
  constexpr int kChunk = 4096;
  const int chunks = (pixelCount + kChunk - 1) / kChunk;

  return parallelFor(chunks, [&](int ch) {
    if (cancel.isCancelled()) return;
    const int p0 = ch * kChunk;
    const int p1 = std::min(pixelCount, p0 + kChunk);
    int p = p0;

#if CANVAS_NEON_A64
    const float32x4_t vAlpha = vdupq_n_f32(alpha);
    const float32x4_t vInv = vdupq_n_f32(invAlpha);
    const float32x4_t v255 = vdupq_n_f32(255.0f);
    const uint32_t kMaskArr[4] = { 0u, 0u, 0u, 0xFFFFFFFFu };
    const uint32x4_t vAlphaMask = vld1q_u32(kMaskArr);

    for (; p + 4 <= p1; p += 4) {
      const size_t base = (size_t)p * 4;
      uint8x16_t raw = vld1q_u8(srcRgba + base);
      uint16x8_t lo16 = vmovl_u8(vget_low_u8(raw));
      uint16x8_t hi16 = vmovl_u8(vget_high_u8(raw));
      float32x4_t s0 = vcvtq_f32_u32(vmovl_u16(vget_low_u16(lo16)));
      float32x4_t s1 = vcvtq_f32_u32(vmovl_u16(vget_high_u16(lo16)));
      float32x4_t s2 = vcvtq_f32_u32(vmovl_u16(vget_low_u16(hi16)));
      float32x4_t s3 = vcvtq_f32_u32(vmovl_u16(vget_high_u16(hi16)));

      float32x4_t o0, o1, o2, o3;
      if (count <= 0 || !accumIn) {
        o0 = s0; o1 = s1; o2 = s2; o3 = s3;
      } else if (mode == 0) {
        float32x4_t a0 = vld1q_f32(accumIn + base + 0);
        float32x4_t a1 = vld1q_f32(accumIn + base + 4);
        float32x4_t a2 = vld1q_f32(accumIn + base + 8);
        float32x4_t a3 = vld1q_f32(accumIn + base + 12);
        o0 = vaddq_f32(vmulq_f32(a0, vInv), vmulq_f32(s0, vAlpha));
        o1 = vaddq_f32(vmulq_f32(a1, vInv), vmulq_f32(s1, vAlpha));
        o2 = vaddq_f32(vmulq_f32(a2, vInv), vmulq_f32(s2, vAlpha));
        o3 = vaddq_f32(vmulq_f32(a3, vInv), vmulq_f32(s3, vAlpha));
      } else {
        float32x4_t a0 = vld1q_f32(accumIn + base + 0);
        float32x4_t a1 = vld1q_f32(accumIn + base + 4);
        float32x4_t a2 = vld1q_f32(accumIn + base + 8);
        float32x4_t a3 = vld1q_f32(accumIn + base + 12);
        o0 = vmaxq_f32(a0, s0);
        o1 = vmaxq_f32(a1, s1);
        o2 = vmaxq_f32(a2, s2);
        o3 = vmaxq_f32(a3, s3);
      }
      vst1q_f32(accumOut + base + 0, vbslq_f32(vAlphaMask, v255, o0));
      vst1q_f32(accumOut + base + 4, vbslq_f32(vAlphaMask, v255, o1));
      vst1q_f32(accumOut + base + 8, vbslq_f32(vAlphaMask, v255, o2));
      vst1q_f32(accumOut + base + 12, vbslq_f32(vAlphaMask, v255, o3));
    }
#endif

    for (; p < p1; p++) {
      const size_t o = (size_t)p * 4;
      float sr = (float)srcRgba[o];
      float sg = (float)srcRgba[o + 1];
      float sb = (float)srcRgba[o + 2];
      if (count <= 0 || !accumIn) {
        accumOut[o] = sr;
        accumOut[o + 1] = sg;
        accumOut[o + 2] = sb;
      } else if (mode == 0) {
        accumOut[o] = accumIn[o] * invAlpha + sr * alpha;
        accumOut[o + 1] = accumIn[o + 1] * invAlpha + sg * alpha;
        accumOut[o + 2] = accumIn[o + 2] * invAlpha + sb * alpha;
      } else {
        accumOut[o] = accumIn[o] > sr ? accumIn[o] : sr;
        accumOut[o + 1] = accumIn[o + 1] > sg ? accumIn[o + 1] : sg;
        accumOut[o + 2] = accumIn[o + 2] > sb ? accumIn[o + 2] : sb;
      }
      accumOut[o + 3] = 255.0f;
    }
  }, cancel);
}

// ─────────────────────────────────────────────────────────────────────────────
// 2a. float32(0..255) 누적 캔버스 → RGBA8(Uint8) 변환 (frameComposite.ts saveToFile)
// ─────────────────────────────────────────────────────────────────────────────
inline bool canvasFloatToRgba8(
    int w, int h, const float* accumIn, uint8_t* rgbaOut,
    const CancelToken& cancel = CancelToken::none()) {
  if (w <= 0 || h <= 0 || !accumIn || !rgbaOut) return false;
  if (cancel.isCancelled()) return false;
  return parallelFor(h, [&](int y) {
    if (cancel.isCancelled()) return;
    const size_t rowBase = (size_t)y * w * 4;
    int x = 0;
#if CANVAS_NEON_A64
    const float64x2_t v0 = vdupq_n_f64(0.0);
    const float64x2_t v255 = vdupq_n_f64(255.0);
    const float64x2_t vHalf = vdupq_n_f64(0.5);
    for (; x < w; x++) {
      const size_t o = rowBase + (size_t)x * 4;
      float32x4_t vf = vld1q_f32(accumIn + o);
      float64x2_t d01 = vminq_f64(vmaxq_f64(vcvt_f64_f32(vget_low_f32(vf)), v0), v255);
      float64x2_t d23 = vminq_f64(vmaxq_f64(vcvt_high_f64_f32(vf), v0), v255);
      uint64x2_t u01 = vcvtq_u64_f64(vaddq_f64(d01, vHalf));
      uint64x2_t u23 = vcvtq_u64_f64(vaddq_f64(d23, vHalf));
      rgbaOut[o] = (uint8_t)vgetq_lane_u64(u01, 0);
      rgbaOut[o + 1] = (uint8_t)vgetq_lane_u64(u01, 1);
      rgbaOut[o + 2] = (uint8_t)vgetq_lane_u64(u23, 0);
      rgbaOut[o + 3] = 255;
    }
#else
    for (; x < w; x++) {
      const size_t o = rowBase + (size_t)x * 4;
      rgbaOut[o] = (uint8_t)canvas_detail::roundNonNegU8((double)accumIn[o]);
      rgbaOut[o + 1] = (uint8_t)canvas_detail::roundNonNegU8((double)accumIn[o + 1]);
      rgbaOut[o + 2] = (uint8_t)canvas_detail::roundNonNegU8((double)accumIn[o + 2]);
      rgbaOut[o + 3] = 255;
    }
#endif
  }, cancel);
}

// ─────────────────────────────────────────────────────────────────────────────
// 2b. SceneComposer ACCUM_RESOLVE_FRAG CPU/네이티브 동치 (장노출 누적 해소)
// ─────────────────────────────────────────────────────────────────────────────
inline bool canvasResolveAccumF32(
    int w, int h, int encodeAccum, int useFixedGround,
    double gain, double asinhK, double shadowLift, double dither,
    const float* accumIn, const float* baseIn, float* outF32,
    const CancelToken& cancel = CancelToken::none()) {
  if (w <= 0 || h <= 0 || !accumIn || !outF32) return false;
  if (cancel.isCancelled()) return false;
  const double asinhS = asinhK > 0.0 ? canvas_detail::asinhD(asinhK) : 1.0;
  const double invGamma = 1.0 / 2.2;
  const double baseGain = std::max(1.0, gain * 0.55);
  const double baseLift = shadowLift * 0.5;
  const bool enc = encodeAccum != 0;
  const bool fixGnd = useFixedGround != 0 && baseIn != nullptr;

  auto tonemapChannel = [&](double c) -> double {
    if (asinhK > 0.0) {
      double mapped = canvas_detail::clampD(canvas_detail::asinhD(asinhK * c) / asinhS, 0.0, 1.0);
      return std::pow(mapped, invGamma);
    }
    return std::pow(canvas_detail::acesFilmD(c), invGamma);
  };

  return parallelFor(h, [&](int y) {
    if (cancel.isCancelled()) return;
    const double py = (double)y + 0.5;
    const size_t rowBase = (size_t)y * w * 4;
    int x = 0;

#if CANVAS_NEON_A64
    const float64x2_t vPy = vdupq_n_f64(py);
    const float64x2_t vHalf = vdupq_n_f64(0.5);
    const float64x2_t vDitherScale = vdupq_n_f64(dither / 255.0);
    for (; x + 2 <= w; x += 2) {
      const double pxArr[2] = { (double)x + 0.5, (double)(x + 1) + 0.5 };
      float64x2_t noise2 = canvas_detail::ditherNoise2D(vld1q_f64(pxArr), vPy);
      float64x2_t dOff2 = vmulq_f64(vsubq_f64(noise2, vHalf), vDitherScale);
      double dOffs[2] = { vgetq_lane_f64(dOff2, 0), vgetq_lane_f64(dOff2, 1) };

      for (int k = 0; k < 2; k++) {
        const size_t o = rowBase + (size_t)(x + k) * 4;
        double disp[3];
        if (fixGnd && baseIn[o + 3] > 0.5f) {
          for (int c = 0; c < 3; c++) {
            double bRaw = (double)baseIn[o + c];
            double bLin = std::pow(bRaw > 0.0 ? bRaw : 0.0, 2.2);
            bLin = bLin * baseGain + baseLift * (1.0 - std::exp(-bLin * 4.0));
            disp[c] = tonemapChannel(bLin);
          }
        } else {
          for (int c = 0; c < 3; c++) {
            double aRaw = (double)accumIn[o + c];
            double lin = enc ? aRaw : std::pow(aRaw > 0.0 ? aRaw : 0.0, 2.2);
            lin = lin * gain;
            lin = lin + shadowLift * (1.0 - std::exp(-lin * 4.0));
            disp[c] = tonemapChannel(lin);
          }
        }
        double dOff = dOffs[k];
        outF32[o] = (float)(disp[0] + dOff);
        outF32[o + 1] = (float)(disp[1] + dOff);
        outF32[o + 2] = (float)(disp[2] + dOff);
        outF32[o + 3] = 1.0f;
      }
    }
#endif

    for (; x < w; x++) {
      const size_t o = rowBase + (size_t)x * 4;
      double disp[3];
      if (fixGnd && baseIn[o + 3] > 0.5f) {
        for (int c = 0; c < 3; c++) {
          double bRaw = (double)baseIn[o + c];
          double bLin = std::pow(bRaw > 0.0 ? bRaw : 0.0, 2.2);
          bLin = bLin * baseGain + baseLift * (1.0 - std::exp(-bLin * 4.0));
          disp[c] = tonemapChannel(bLin);
        }
      } else {
        for (int c = 0; c < 3; c++) {
          double aRaw = (double)accumIn[o + c];
          double lin = enc ? aRaw : std::pow(aRaw > 0.0 ? aRaw : 0.0, 2.2);
          lin = lin * gain;
          lin = lin + shadowLift * (1.0 - std::exp(-lin * 4.0));
          disp[c] = tonemapChannel(lin);
        }
      }
      double dOff = (canvas_detail::ditherNoiseD((double)x + 0.5, py) - 0.5) * (dither / 255.0);
      outF32[o] = (float)(disp[0] + dOff);
      outF32[o + 1] = (float)(disp[1] + dOff);
      outF32[o + 2] = (float)(disp[2] + dOff);
      outF32[o + 3] = 1.0f;
    }
  }, cancel);
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. SceneComposer 2D 후처리 합성 파이프라인 (BRIGHT → 5탭 가우시안 H+V → BLOOM+RAY → sRGB+DITHER)
// ─────────────────────────────────────────────────────────────────────────────
inline bool canvasSkyPostProcess(
    int w, int h, int bloomW, int bloomH, int encodeSrgb, int hasRay,
    double bloomStrengthD, double thresholdD, double kneeD, double rayStrengthD, double ditherD,
    const float* sceneIn, const float* rayIn, float* outF32,
    const CancelToken& cancel = CancelToken::none()) {
  if (w <= 0 || h <= 0 || !sceneIn || !outF32) return false;
  if (cancel.isCancelled()) return false;
  const float bloomStrength = (float)bloomStrengthD;
  const float threshold = (float)thresholdD;
  const float knee = (float)kneeD;
  const float rayStrength = (float)rayStrengthD;
  const bool bloomOn = bloomStrengthD > 0.001 && bloomW > 0 && bloomH > 0;
  const bool rayOn = hasRay != 0 && rayIn != nullptr && rayStrengthD > 0.0;
  const bool srgbOn = encodeSrgb != 0;

  std::vector<float> bloomA;
  std::vector<float> bloomB;

  if (bloomOn) {
    bloomA.resize((size_t)bloomW * bloomH * 4);
    bloomB.resize((size_t)bloomW * bloomH * 4);

    // Stage 1: BRIGHT_FRAG (소프트 무릎 추출)
    const float twoKnee = 2.0f * knee;
    const float fourKneeEps = 4.0f * knee + 1e-5f;
    if (!parallelFor(bloomH, [&](int y) {
      if (cancel.isCancelled()) return;
      const float uvY = ((float)y + 0.5f) / (float)bloomH;
      const size_t rowBase = (size_t)y * bloomW * 4;
      for (int x = 0; x < bloomW; x++) {
        const float uvX = ((float)x + 0.5f) / (float)bloomW;
        float r, g, b;
        canvas_detail::sampleBilinearRgbaF32(sceneIn, w, h, uvX, uvY, r, g, b);
        float l = r > g ? r : g;
        if (b > l) l = b;
        float soft = canvas_detail::clampF((l - threshold) + knee, 0.0f, twoKnee);
        soft = (soft * soft) / fourKneeEps;
        float diff = l - threshold;
        float num = soft > diff ? soft : diff;
        float den = l > 1e-5f ? l : 1e-5f;
        float contrib = num / den;
        const size_t o = rowBase + (size_t)x * 4;
        bloomA[o] = r * contrib;
        bloomA[o + 1] = g * contrib;
        bloomA[o + 2] = b * contrib;
        bloomA[o + 3] = 1.0f;
      }
    }, cancel)) return false;

    // Stage 2: BLUR_FRAG (5탭 분리 가능 가우시안: 가로 → 세로)
    constexpr float kW0 = 0.2270270270f;
    constexpr float kW1 = 0.3162162162f;
    constexpr float kW2 = 0.0702702703f;
    constexpr float kOff1 = 1.3846153846f;
    constexpr float kOff2 = 3.2307692308f;

    const float stepX = 1.0f / (float)bloomW;
    const float off1X = stepX * kOff1;
    const float off2X = stepX * kOff2;
    if (!parallelFor(bloomH, [&](int y) {
      if (cancel.isCancelled()) return;
      const float uvY = ((float)y + 0.5f) / (float)bloomH;
      const size_t rowBase = (size_t)y * bloomW * 4;
#if CANVAS_NEON_A64
      const float32x4_t vw0 = vdupq_n_f32(kW0);
      const float32x4_t vw1 = vdupq_n_f32(kW1);
      const float32x4_t vw2 = vdupq_n_f32(kW2);
#endif
      for (int x = 0; x < bloomW; x++) {
        const float uvX = ((float)x + 0.5f) / (float)bloomW;
        float c0[4] = { 0, 0, 0, 1 };
        float c1p[4] = { 0, 0, 0, 1 };
        float c1m[4] = { 0, 0, 0, 1 };
        float c2p[4] = { 0, 0, 0, 1 };
        float c2m[4] = { 0, 0, 0, 1 };
        canvas_detail::sampleBilinearRgbaF32(bloomA.data(), bloomW, bloomH, uvX, uvY, c0[0], c0[1], c0[2]);
        canvas_detail::sampleBilinearRgbaF32(bloomA.data(), bloomW, bloomH, uvX + off1X, uvY, c1p[0], c1p[1], c1p[2]);
        canvas_detail::sampleBilinearRgbaF32(bloomA.data(), bloomW, bloomH, uvX - off1X, uvY, c1m[0], c1m[1], c1m[2]);
        canvas_detail::sampleBilinearRgbaF32(bloomA.data(), bloomW, bloomH, uvX + off2X, uvY, c2p[0], c2p[1], c2p[2]);
        canvas_detail::sampleBilinearRgbaF32(bloomA.data(), bloomW, bloomH, uvX - off2X, uvY, c2m[0], c2m[1], c2m[2]);
        const size_t o = rowBase + (size_t)x * 4;
#if CANVAS_NEON_A64
        float32x4_t acc = vmulq_f32(vld1q_f32(c0), vw0);
        acc = vaddq_f32(acc, vmulq_f32(vld1q_f32(c1p), vw1));
        acc = vaddq_f32(acc, vmulq_f32(vld1q_f32(c1m), vw1));
        acc = vaddq_f32(acc, vmulq_f32(vld1q_f32(c2p), vw2));
        acc = vaddq_f32(acc, vmulq_f32(vld1q_f32(c2m), vw2));
        vst1q_f32(bloomB.data() + o, acc);
        bloomB[o + 3] = 1.0f;
#else
        for (int c = 0; c < 3; c++) {
          float acc = c0[c] * kW0;
          acc = acc + c1p[c] * kW1;
          acc = acc + c1m[c] * kW1;
          acc = acc + c2p[c] * kW2;
          acc = acc + c2m[c] * kW2;
          bloomB[o + c] = acc;
        }
        bloomB[o + 3] = 1.0f;
#endif
      }
    }, cancel)) return false;

    const float stepY = 1.0f / (float)bloomH;
    const float off1Y = stepY * kOff1;
    const float off2Y = stepY * kOff2;
    if (!parallelFor(bloomH, [&](int y) {
      if (cancel.isCancelled()) return;
      const float uvY = ((float)y + 0.5f) / (float)bloomH;
      const size_t rowBase = (size_t)y * bloomW * 4;
#if CANVAS_NEON_A64
      const float32x4_t vw0 = vdupq_n_f32(kW0);
      const float32x4_t vw1 = vdupq_n_f32(kW1);
      const float32x4_t vw2 = vdupq_n_f32(kW2);
#endif
      for (int x = 0; x < bloomW; x++) {
        const float uvX = ((float)x + 0.5f) / (float)bloomW;
        float c0[4] = { 0, 0, 0, 1 };
        float c1p[4] = { 0, 0, 0, 1 };
        float c1m[4] = { 0, 0, 0, 1 };
        float c2p[4] = { 0, 0, 0, 1 };
        float c2m[4] = { 0, 0, 0, 1 };
        canvas_detail::sampleBilinearRgbaF32(bloomB.data(), bloomW, bloomH, uvX, uvY, c0[0], c0[1], c0[2]);
        canvas_detail::sampleBilinearRgbaF32(bloomB.data(), bloomW, bloomH, uvX, uvY + off1Y, c1p[0], c1p[1], c1p[2]);
        canvas_detail::sampleBilinearRgbaF32(bloomB.data(), bloomW, bloomH, uvX, uvY - off1Y, c1m[0], c1m[1], c1m[2]);
        canvas_detail::sampleBilinearRgbaF32(bloomB.data(), bloomW, bloomH, uvX, uvY + off2Y, c2p[0], c2p[1], c2p[2]);
        canvas_detail::sampleBilinearRgbaF32(bloomB.data(), bloomW, bloomH, uvX, uvY - off2Y, c2m[0], c2m[1], c2m[2]);
        const size_t o = rowBase + (size_t)x * 4;
#if CANVAS_NEON_A64
        float32x4_t acc = vmulq_f32(vld1q_f32(c0), vw0);
        acc = vaddq_f32(acc, vmulq_f32(vld1q_f32(c1p), vw1));
        acc = vaddq_f32(acc, vmulq_f32(vld1q_f32(c1m), vw1));
        acc = vaddq_f32(acc, vmulq_f32(vld1q_f32(c2p), vw2));
        acc = vaddq_f32(acc, vmulq_f32(vld1q_f32(c2m), vw2));
        vst1q_f32(bloomA.data() + o, acc);
        bloomA[o + 3] = 1.0f;
#else
        for (int c = 0; c < 3; c++) {
          float acc = c0[c] * kW0;
          acc = acc + c1p[c] * kW1;
          acc = acc + c1m[c] * kW1;
          acc = acc + c2p[c] * kW2;
          acc = acc + c2m[c] * kW2;
          bloomA[o + c] = acc;
        }
        bloomA[o + 3] = 1.0f;
#endif
      }
    }, cancel)) return false;
  }

  // Stage 3: BLOOM_COMPOSITE_FRAG + SRGB_ENCODE_GLSL + DITHER_GLSL
  return parallelFor(h, [&](int y) {
    if (cancel.isCancelled()) return;
    const float uvY = ((float)y + 0.5f) / (float)h;
    const double py = (double)y + 0.5;
    const size_t rowBase = (size_t)y * w * 4;
    const size_t rayRow = (size_t)y * w;

#if CANVAS_NEON_A64
    const float32x4_t vBloomStr = vdupq_n_f32(bloomStrength);
    const float64x2_t vPy = vdupq_n_f64(py);
    const float64x2_t vHalf = vdupq_n_f64(0.5);
    const float64x2_t vDitherScale = vdupq_n_f64(ditherD / 255.0);
    int x = 0;
    for (; x + 2 <= w; x += 2) {
      double dOffs[2] = { 0.0, 0.0 };
      if (ditherD > 0.0) {
        const double pxArr[2] = { (double)x + 0.5, (double)(x + 1) + 0.5 };
        float64x2_t n2 = canvas_detail::ditherNoise2D(vld1q_f64(pxArr), vPy);
        float64x2_t d2 = vmulq_f64(vsubq_f64(n2, vHalf), vDitherScale);
        dOffs[0] = vgetq_lane_f64(d2, 0);
        dOffs[1] = vgetq_lane_f64(d2, 1);
      }
      for (int k = 0; k < 2; k++) {
        const int xi = x + k;
        const size_t o = rowBase + (size_t)xi * 4;
        float32x4_t vBase = vld1q_f32(sceneIn + o);
        float32x4_t vSum = vBase;
        if (bloomOn) {
          float glow[4] = { 0, 0, 0, 0 };
          const float uvX = ((float)xi + 0.5f) / (float)w;
          canvas_detail::sampleBilinearRgbaF32(bloomA.data(), bloomW, bloomH, uvX, uvY, glow[0], glow[1], glow[2]);
          vSum = vaddq_f32(vBase, vmulq_f32(vld1q_f32(glow), vBloomStr));
        }
        float shade = rayOn ? rayIn[rayRow + xi] : 0.0f;
        float mul = 1.0f - shade * rayStrength;
        float32x4_t vCol = vmulq_f32(vSum, vdupq_n_f32(mul));
        alignas(16) float col[4];
        vst1q_f32(col, vCol);
        double r = (double)col[0], g = (double)col[1], b = (double)col[2];
        if (srgbOn) {
          r = canvas_detail::linearToSrgbD(r);
          g = canvas_detail::linearToSrgbD(g);
          b = canvas_detail::linearToSrgbD(b);
        }
        if (ditherD > 0.0) {
          double dOff = dOffs[k];
          r += dOff; g += dOff; b += dOff;
        }
        outF32[o] = (float)r;
        outF32[o + 1] = (float)g;
        outF32[o + 2] = (float)b;
        outF32[o + 3] = 1.0f;
      }
    }
    for (; x < w; x++) {
      const size_t o = rowBase + (size_t)x * 4;
      float r = sceneIn[o], g = sceneIn[o + 1], b = sceneIn[o + 2];
      if (bloomOn) {
        float gr = 0, gg = 0, gb = 0;
        const float uvX = ((float)x + 0.5f) / (float)w;
        canvas_detail::sampleBilinearRgbaF32(bloomA.data(), bloomW, bloomH, uvX, uvY, gr, gg, gb);
        r = r + gr * bloomStrength;
        g = g + gg * bloomStrength;
        b = b + gb * bloomStrength;
      }
      float shade = rayOn ? rayIn[rayRow + x] : 0.0f;
      float mul = 1.0f - shade * rayStrength;
      double rd = (double)(r * mul), gd = (double)(g * mul), bd = (double)(b * mul);
      if (srgbOn) {
        rd = canvas_detail::linearToSrgbD(rd);
        gd = canvas_detail::linearToSrgbD(gd);
        bd = canvas_detail::linearToSrgbD(bd);
      }
      if (ditherD > 0.0) {
        double dOff = (canvas_detail::ditherNoiseD((double)x + 0.5, py) - 0.5) * (ditherD / 255.0);
        rd += dOff; gd += dOff; bd += dOff;
      }
      outF32[o] = (float)rd;
      outF32[o + 1] = (float)gd;
      outF32[o + 2] = (float)bd;
      outF32[o + 3] = 1.0f;
    }
#else
    for (int x = 0; x < w; x++) {
      const size_t o = rowBase + (size_t)x * 4;
      float r = sceneIn[o], g = sceneIn[o + 1], b = sceneIn[o + 2];
      if (bloomOn) {
        float gr = 0, gg = 0, gb = 0;
        const float uvX = ((float)x + 0.5f) / (float)w;
        canvas_detail::sampleBilinearRgbaF32(bloomA.data(), bloomW, bloomH, uvX, uvY, gr, gg, gb);
        r = r + gr * bloomStrength;
        g = g + gg * bloomStrength;
        b = b + gb * bloomStrength;
      }
      float shade = rayOn ? rayIn[rayRow + x] : 0.0f;
      float mul = 1.0f - shade * rayStrength;
      double rd = (double)(r * mul), gd = (double)(g * mul), bd = (double)(b * mul);
      if (srgbOn) {
        rd = canvas_detail::linearToSrgbD(rd);
        gd = canvas_detail::linearToSrgbD(gd);
        bd = canvas_detail::linearToSrgbD(bd);
      }
      if (ditherD > 0.0) {
        double dOff = (canvas_detail::ditherNoiseD((double)x + 0.5, py) - 0.5) * (ditherD / 255.0);
        rd += dOff; gd += dOff; bd += dOff;
      }
      outF32[o] = (float)rd;
      outF32[o + 1] = (float)gd;
      outF32[o + 2] = (float)bd;
      outF32[o + 3] = 1.0f;
    }
#endif
  }, cancel);
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. CloudTopView 2×2 미리곱 알파 다운샘플링 (CloudTopView.ts)
// ─────────────────────────────────────────────────────────────────────────────
inline bool canvasDownsamplePremul2x2(
    int size, const uint8_t* rawRgba, uint8_t* outRgba,
    const CancelToken& cancel = CancelToken::none()) {
  if (size <= 0 || !rawRgba || !outRgba) return false;
  if (cancel.isCancelled()) return false;
  const int big = size * 2;
  return parallelFor(size, [&](int y) {
    if (cancel.isCancelled()) return;
    const uint8_t* row0 = rawRgba + (size_t)(y * 2) * big * 4;
    const uint8_t* row1 = rawRgba + (size_t)(y * 2 + 1) * big * 4;
    uint8_t* dstRow = outRgba + (size_t)y * size * 4;
    int x = 0;

#if BAKE_NEON
    // arm64-v8a · armeabi-v7a 공용 정수 NEON: 8원본화소(4출력화소) 일괄 곱셈·합산
    for (; x + 4 <= size; x += 4) {
      const size_t srcOff = (size_t)x * 8;
      uint8x8x4_t p0 = vld4_u8(row0 + srcOff);
      uint8x8x4_t p1 = vld4_u8(row1 + srcOff);
      uint32x4_t rSum = vaddq_u32(vpaddlq_u16(vmull_u8(p0.val[0], p0.val[3])), vpaddlq_u16(vmull_u8(p1.val[0], p1.val[3])));
      uint32x4_t gSum = vaddq_u32(vpaddlq_u16(vmull_u8(p0.val[1], p0.val[3])), vpaddlq_u16(vmull_u8(p1.val[1], p1.val[3])));
      uint32x4_t bSum = vaddq_u32(vpaddlq_u16(vmull_u8(p0.val[2], p0.val[3])), vpaddlq_u16(vmull_u8(p1.val[2], p1.val[3])));
      uint32x4_t aSum = vaddq_u32(vpaddlq_u16(vmovl_u8(p0.val[3])), vpaddlq_u16(vmovl_u8(p1.val[3])));
      alignas(16) uint32_t rArr[4], gArr[4], bArr[4], aArr[4];
      vst1q_u32(rArr, rSum);
      vst1q_u32(gArr, gSum);
      vst1q_u32(bArr, bSum);
      vst1q_u32(aArr, aSum);
      for (int k = 0; k < 4; k++) {
        const size_t o = (size_t)(x + k) * 4;
        uint32_t a = aArr[k];
        if (a > 0) {
          dstRow[o] = (uint8_t)std::floor((double)rArr[k] / (double)a + 0.5);
          dstRow[o + 1] = (uint8_t)std::floor((double)gArr[k] / (double)a + 0.5);
          dstRow[o + 2] = (uint8_t)std::floor((double)bArr[k] / (double)a + 0.5);
        } else {
          dstRow[o] = 0;
          dstRow[o + 1] = 0;
          dstRow[o + 2] = 0;
        }
        // Math.round(a / 4) == (a + 2) >> 2 (음이 아닌 모든 정수 a 에 대해 항등)
        dstRow[o + 3] = (uint8_t)((a + 2u) >> 2);
      }
    }
#endif

    for (; x < size; x++) {
      uint32_t r = 0, g = 0, b = 0, a = 0;
      for (int dy = 0; dy < 2; dy++) {
        const uint8_t* srcRow = dy == 0 ? row0 : row1;
        for (int dx = 0; dx < 2; dx++) {
          const size_t k = (size_t)(x * 2 + dx) * 4;
          uint32_t al = srcRow[k + 3];
          r += (uint32_t)srcRow[k] * al;
          g += (uint32_t)srcRow[k + 1] * al;
          b += (uint32_t)srcRow[k + 2] * al;
          a += al;
        }
      }
      const size_t o = (size_t)x * 4;
      if (a > 0) {
        dstRow[o] = (uint8_t)std::floor((double)r / (double)a + 0.5);
        dstRow[o + 1] = (uint8_t)std::floor((double)g / (double)a + 0.5);
        dstRow[o + 2] = (uint8_t)std::floor((double)b / (double)a + 0.5);
      } else {
        dstRow[o] = 0;
        dstRow[o + 1] = 0;
        dstRow[o + 2] = 0;
      }
      dstRow[o + 3] = (uint8_t)((a + 2u) >> 2);
    }
  }, cancel);
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. 지상 구름 그림자 투과율 캔버스 (cloudShadowMap.ts: buildCloudShadowTexture)
// ─────────────────────────────────────────────────────────────────────────────
// covers 레이아웃: [3 * azSteps * elevCount] (0=low, 1=mid, 2=high).
// hasLayer[3]: 해당 층 표본 유무 (0/1).
inline bool canvasCloudShadowMap(
    int px, int azSteps, int elevCount, const int hasLayer[3],
    double halfM, double sunAltDeg, double sunAzDeg, const double tau[3],
    const double* elevs, const double* covers,
    uint8_t* rgbaOut, float* relTransOut,
    const CancelToken& cancel = CancelToken::none()) {
  if (px <= 0 || azSteps <= 0 || elevCount <= 0 || !elevs || !covers || !rgbaOut || !relTransOut) return false;
  if (cancel.isCancelled()) return false;

  constexpr double kLayerAltM[3] = { 1500.0, 4500.0, 10000.0 };
  const double elevMin = elevs[0];
  const double elevMax = elevs[elevCount - 1];
  const int layerStride = azSteps * elevCount;

  auto sampleLayer = [&](int L, double azDeg, double elevDeg) -> double {
    if (!hasLayer[L]) return 0.0;
    const double* cPtr = covers + (size_t)L * layerStride;
    double aF = (azDeg / 360.0) * (double)azSteps;
    double fl = std::floor(aF);
    int a0 = ((int)fl) % azSteps;
    if (a0 < 0) a0 += azSteps;
    int a1 = (a0 + 1) % azSteps;
    double at = aF - fl;

    int e0 = 0;
    while (e0 < elevCount - 2 && elevs[e0 + 1] < elevDeg) e0++;
    int e1 = std::min(elevCount - 1, e0 + 1);
    double span = std::max(1e-6, elevs[e1] - elevs[e0]);
    double et = canvas_detail::clampD((elevDeg - elevs[e0]) / span, 0.0, 1.0);

    double at00 = cPtr[(size_t)a0 * elevCount + e0];
    double at01 = cPtr[(size_t)a0 * elevCount + e1];
    double at10 = cPtr[(size_t)a1 * elevCount + e0];
    double at11 = cPtr[(size_t)a1 * elevCount + e1];
    return (at00 * (1.0 - et) + at01 * et) * (1.0 - at) + (at10 * (1.0 - et) + at11 * et) * at;
  };

  const bool sunLow = sunAltDeg <= 0.5;
  const double tanAlt = sunLow ? 1.0 : std::tan(sunAltDeg * canvas_detail::kD2R);
  const double sunE = sunLow ? 0.0 : std::sin(sunAzDeg * canvas_detail::kD2R);
  const double sunS = sunLow ? 0.0 : -std::cos(sunAzDeg * canvas_detail::kD2R);
  const double through[3] = {
    std::exp(-canvas_detail::clampD(tau[0], 0.0, 8.0)),
    std::exp(-canvas_detail::clampD(tau[1], 0.0, 8.0)),
    std::exp(-canvas_detail::clampD(tau[2], 0.0, 8.0)),
  };
  const double reach[3] = {
    kLayerAltM[0] / std::max(tanAlt, 1e-3),
    kLayerAltM[1] / std::max(tanAlt, 1e-3),
    kLayerAltM[2] / std::max(tanAlt, 1e-3),
  };

  auto transAt = [&](double eastM, double southM) -> double {
    if (sunLow) return 1.0;
    double t = 1.0;
    for (int L = 0; L < 3; L++) {
      double qe = eastM + sunE * reach[L];
      double qs = southM + sunS * reach[L];
      double r = std::hypot(qe, qs);
      double az = std::atan2(qe, -qs) * canvas_detail::kR2D;
      if (az < 0.0) az += 360.0;
      double elev = r < 1.0 ? 90.0 : std::atan2(kLayerAltM[L], r) * canvas_detail::kR2D;
      double e = canvas_detail::clampD(elev, elevMin, elevMax);
      double cover = sampleLayer(L, az, e);
      t *= 1.0 - cover * (1.0 - through[L]);
    }
    return canvas_detail::clampD(t, 0.0, 1.0);
  };

  const double atObs = std::max(0.05, transAt(0.0, 0.0));
  const double step = (2.0 * halfM) / (double)px;
  constexpr double kScale = 255.0 / 4.0;

  return parallelFor(px, [&](int j) {
    if (cancel.isCancelled()) return;
    const double southM = -halfM + ((double)j + 0.5) * step;
    const size_t rowPx = (size_t)j * px;
    int i = 0;

#if CANVAS_NEON_A64
    const float64x2_t vAtObs = vdupq_n_f64(atObs);
    const float64x2_t vZero = vdupq_n_f64(0.0);
    const float64x2_t vFour = vdupq_n_f64(4.0);
    const float64x2_t vScale = vdupq_n_f64(kScale);
    const float64x2_t vHalf = vdupq_n_f64(0.5);
    for (; i + 2 <= px; i += 2) {
      double t0 = transAt(-halfM + ((double)i + 0.5) * step, southM);
      double t1 = transAt(-halfM + ((double)(i + 1) + 0.5) * step, southM);
      double tPair[2] = { t0, t1 };
      float64x2_t rel = vdivq_f64(vld1q_f64(tPair), vAtObs);
      float32x2_t relF = vcvt_f32_f64(rel);
      vst1_f32(relTransOut + rowPx + i, relF);
      float64x2_t clamped = vminq_f64(vFour, vmaxq_f64(vZero, rel));
      uint64x2_t q = vcvtq_u64_f64(vaddq_f64(vmulq_f64(clamped, vScale), vHalf));
      uint8_t v0 = (uint8_t)vgetq_lane_u64(q, 0);
      uint8_t v1 = (uint8_t)vgetq_lane_u64(q, 1);
      const size_t o0 = (rowPx + i) * 4;
      rgbaOut[o0] = v0; rgbaOut[o0 + 1] = v0; rgbaOut[o0 + 2] = v0; rgbaOut[o0 + 3] = 255;
      rgbaOut[o0 + 4] = v1; rgbaOut[o0 + 5] = v1; rgbaOut[o0 + 6] = v1; rgbaOut[o0 + 7] = 255;
    }
#endif

    for (; i < px; i++) {
      double eastM = -halfM + ((double)i + 0.5) * step;
      double rel = transAt(eastM, southM) / atObs;
      relTransOut[rowPx + i] = (float)rel;
      uint8_t v = (uint8_t)std::floor(canvas_detail::clampD(rel, 0.0, 4.0) * kScale + 0.5);
      const size_t o = (rowPx + i) * 4;
      rgbaOut[o] = v; rgbaOut[o + 1] = v; rgbaOut[o + 2] = v; rgbaOut[o + 3] = 255;
    }
  }, cancel);
}

// ─────────────────────────────────────────────────────────────────────────────
// 6a. RGBA8 → Rec.709 휘도 float32 변환 (photoPipeline.ts / arVision.ts)
// ─────────────────────────────────────────────────────────────────────────────
inline bool canvasRgbaToLumaF32(
    int pixelCount, const uint8_t* rgbaIn, float* lumaOut,
    const CancelToken& cancel = CancelToken::none()) {
  if (pixelCount <= 0 || !rgbaIn || !lumaOut) return false;
  if (cancel.isCancelled()) return false;
  constexpr int kChunk = 4096;
  const int chunks = (pixelCount + kChunk - 1) / kChunk;

  return parallelFor(chunks, [&](int ch) {
    if (cancel.isCancelled()) return;
    const int p0 = ch * kChunk;
    const int p1 = std::min(pixelCount, p0 + kChunk);
    int p = p0;

#if CANVAS_NEON_A64
    const float64x2_t kR = vdupq_n_f64(0.2126);
    const float64x2_t kG = vdupq_n_f64(0.7152);
    const float64x2_t kB = vdupq_n_f64(0.0722);
    const float64x2_t k255 = vdupq_n_f64(255.0);

    for (; p + 8 <= p1; p += 8) {
      uint8x8x4_t px = vld4_u8(rgbaIn + (size_t)p * 4);
      uint16x8_t r16 = vmovl_u8(px.val[0]);
      uint16x8_t g16 = vmovl_u8(px.val[1]);
      uint16x8_t b16 = vmovl_u8(px.val[2]);
      uint32x4_t rLo = vmovl_u16(vget_low_u16(r16));
      uint32x4_t rHi = vmovl_u16(vget_high_u16(r16));
      uint32x4_t gLo = vmovl_u16(vget_low_u16(g16));
      uint32x4_t gHi = vmovl_u16(vget_high_u16(g16));
      uint32x4_t bLo = vmovl_u16(vget_low_u16(b16));
      uint32x4_t bHi = vmovl_u16(vget_high_u16(b16));

      auto packPair = [&](uint32x4_t rv, uint32x4_t gv, uint32x4_t bv, float* dst) {
        float64x2_t r0 = vcvtq_f64_u64(vmovl_u32(vget_low_u32(rv)));
        float64x2_t g0 = vcvtq_f64_u64(vmovl_u32(vget_low_u32(gv)));
        float64x2_t b0 = vcvtq_f64_u64(vmovl_u32(vget_low_u32(bv)));
        float64x2_t s0 = vdivq_f64(vaddq_f64(vaddq_f64(vmulq_f64(kR, r0), vmulq_f64(kG, g0)), vmulq_f64(kB, b0)), k255);

        float64x2_t r1 = vcvtq_f64_u64(vmovl_u32(vget_high_u32(rv)));
        float64x2_t g1 = vcvtq_f64_u64(vmovl_u32(vget_high_u32(gv)));
        float64x2_t b1 = vcvtq_f64_u64(vmovl_u32(vget_high_u32(bv)));
        float64x2_t s1 = vdivq_f64(vaddq_f64(vaddq_f64(vmulq_f64(kR, r1), vmulq_f64(kG, g1)), vmulq_f64(kB, b1)), k255);

        float32x4_t out4 = vcombine_f32(vcvt_f32_f64(s0), vcvt_f32_f64(s1));
        vst1q_f32(dst, out4);
      };
      packPair(rLo, gLo, bLo, lumaOut + p);
      packPair(rHi, gHi, bHi, lumaOut + p + 4);
    }
#endif

    for (; p < p1; p++) {
      const size_t o = (size_t)p * 4;
      lumaOut[p] = (float)((0.2126 * rgbaIn[o] + 0.7152 * rgbaIn[o + 1] + 0.0722 * rgbaIn[o + 2]) / 255.0);
    }
  }, cancel);
}

// ─────────────────────────────────────────────────────────────────────────────
// 6b. 광학 2D 후처리 마스크 캔버스 3장(maskA, maskB, geom) RGBA8 패킹 (photoPipeline.ts)
// ─────────────────────────────────────────────────────────────────────────────
// flagsMask 비트: 1=cpl, 2=dehaze, 4=ridge, 8=lp, 16=dolly, 32=coc, 64=depth
// grids 레이아웃 (10 * gridW * gridH floats):
//   0: gnd, 1: cpl, 2: dehazeEffT, 3: ridgeBandIdx, 4: ridgeEdge,
//   5: lpWeight, 6: dollyDu, 7: dollyDv, 8: coc, 9: depth
// outBytes 레이아웃 (3 * gridW * gridH * 4 bytes): [maskA, maskB, geom]
inline bool canvasPackOpticalMasks(
    int gridW, int gridH, int horizonCols, int flagsMask,
    const float* horizonYNorm, const float* grids, uint8_t* outBytes,
    const CancelToken& cancel = CancelToken::none()) {
  if (gridW <= 0 || gridH <= 0 || horizonCols <= 0 || !horizonYNorm || !grids || !outBytes) return false;
  if (cancel.isCancelled()) return false;
  const size_t nCells = (size_t)gridW * gridH;
  const float* gndGrid = grids + 0 * nCells;
  const float* cplGrid = grids + 1 * nCells;
  const float* dehazeGrid = grids + 2 * nCells;
  const float* ridgeBandGrid = grids + 3 * nCells;
  const float* ridgeEdgeGrid = grids + 4 * nCells;
  const float* lpGrid = grids + 5 * nCells;
  const float* dollyDuGrid = grids + 6 * nCells;
  const float* dollyDvGrid = grids + 7 * nCells;
  const float* cocGrid = grids + 8 * nCells;
  const float* depthGrid = grids + 9 * nCells;

  const bool hasCpl = (flagsMask & 1) != 0;
  const bool hasDehaze = (flagsMask & 2) != 0;
  const bool hasRidge = (flagsMask & 4) != 0;
  const bool hasLp = (flagsMask & 8) != 0;
  const bool hasDolly = (flagsMask & 16) != 0;
  const bool hasCoc = (flagsMask & 32) != 0;
  const bool hasDepth = (flagsMask & 64) != 0;

  uint8_t* maskA = outBytes;
  uint8_t* maskB = outBytes + nCells * 4;
  uint8_t* geom = outBytes + nCells * 8;

  auto hyAtU = [&](double u) -> double {
    double f = canvas_detail::clampD(u, 0.0, 0.9999) * (double)horizonCols - 0.5;
    int i0 = (int)canvas_detail::clampD(std::floor(f), 0.0, (double)(horizonCols - 1));
    int i1 = std::min(horizonCols - 1, i0 + 1);
    double t = canvas_detail::clampD(f - (double)i0, 0.0, 1.0);
    double y0 = (double)horizonYNorm[i0];
    double y1 = (double)horizonYNorm[i1];
    bool f0 = std::isfinite(y0);
    bool f1 = std::isfinite(y1);
    if (!f0 && !f1) return 0.55;
    if (!f0) return y1;
    if (!f1) return y0;
    return y0 * (1.0 - t) + y1 * t;
  };

  auto quantize01 = [](double v) -> uint8_t {
    return (uint8_t)std::floor(canvas_detail::clampD(v, 0.0, 1.0) * 255.0 + 0.5);
  };

  return parallelFor(gridH, [&](int y) {
    if (cancel.isCancelled()) return;
    const double v = ((double)y + 0.5) / (double)gridH;
    for (int x = 0; x < gridW; x++) {
      const double u = ((double)x + 0.5) / (double)gridW;
      const size_t i = (size_t)y * gridW + x;
      const size_t o = i * 4;

      const double hy = hyAtU(u);
      const double dep = hasDepth ? (double)depthGrid[i] : 0.0;
      const bool isGround = v > hy
        ? true
        : (hasDepth ? (std::isfinite(dep) && dep > 0.0 && v > hy - 0.02) : false);

      const double a0 = (double)gndGrid[i];
      const double a1 = hasCpl ? (double)cplGrid[i] : 1.0;
      const double a2 = hasDehaze ? (double)dehazeGrid[i] : 1.0;

      const double bIdx = hasRidge ? (double)ridgeBandGrid[i] : -1.0;
      const double bandNorm = bIdx < 0.0 ? 0.0 : canvas_detail::clampD((bIdx + 1.0) / 5.0, 0.2, 1.0);
      const double b0 = hasLp ? (double)lpGrid[i] : 0.0;
      const double b1 = hasRidge ? (double)ridgeEdgeGrid[i] : 0.0;
      const double b2 = isGround ? std::max(0.1, bandNorm) : 0.0;

      const double du = hasDolly ? (double)dollyDuGrid[i] : 0.0;
      const double dv = hasDolly ? (double)dollyDvGrid[i] : 0.0;
      const double coc = hasCoc ? (double)cocGrid[i] : 0.0;
      const double g0 = 0.5 + du / 0.8;
      const double g1 = 0.5 + dv / 0.8;
      const double g2 = 0.5 + coc / 0.08;

#if CANVAS_NEON_A64
      const float64x2_t vZero = vdupq_n_f64(0.0);
      const float64x2_t vOne = vdupq_n_f64(1.0);
      const float64x2_t v255 = vdupq_n_f64(255.0);
      const float64x2_t vHalf = vdupq_n_f64(0.5);
      auto q2 = [&](double p0, double p1, uint8_t& d0, uint8_t& d1) {
        double arr[2] = { p0, p1 };
        float64x2_t c = vminq_f64(vOne, vmaxq_f64(vZero, vld1q_f64(arr)));
        uint64x2_t uq = vcvtq_u64_f64(vaddq_f64(vmulq_f64(c, v255), vHalf));
        d0 = (uint8_t)vgetq_lane_u64(uq, 0);
        d1 = (uint8_t)vgetq_lane_u64(uq, 1);
      };
      q2(a0, a1, maskA[o], maskA[o + 1]);
      maskA[o + 2] = quantize01(a2);
      maskA[o + 3] = 255;

      q2(b0, b1, maskB[o], maskB[o + 1]);
      maskB[o + 2] = quantize01(b2);
      maskB[o + 3] = 255;

      q2(g0, g1, geom[o], geom[o + 1]);
      geom[o + 2] = quantize01(g2);
      geom[o + 3] = isGround ? 0 : 255;
#else
      maskA[o] = quantize01(a0);
      maskA[o + 1] = quantize01(a1);
      maskA[o + 2] = quantize01(a2);
      maskA[o + 3] = 255;

      maskB[o] = quantize01(b0);
      maskB[o + 1] = quantize01(b1);
      maskB[o + 2] = quantize01(b2);
      maskB[o + 3] = 255;

      geom[o] = quantize01(g0);
      geom[o + 1] = quantize01(g1);
      geom[o + 2] = quantize01(g2);
      geom[o + 3] = isGround ? 0 : 255;
#endif
    }
  }, cancel);
}

} // namespace bake
