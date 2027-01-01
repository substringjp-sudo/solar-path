#pragma once
/**
 * photo_cv_bake.h — 사진/AR 컴퓨터비전 핫루프 C++17 커널.
 *
 * op=1: detectSkyline (arVision.ts)
 *   입력: int32[5] = [1, w, h, ch, maskCount], float64[2] = [smooth, minStrength],
 *         float32[maskCount*2] = maskColumns, uint8[w*h*ch] = data
 *   출력: float32[w*3] = [row[w], strength[w], alt[w]]
 *
 * op=2: refineSkylineWithImagePrior (terrainMasks.ts)
 *   입력: int32[4] = [2, imgW, imgH, cols], float64[3] = [priorW, radiusNorm, smooth],
 *         float32[cols] = priorYNorm, uint8[imgW*imgH*4] = rgba
 *   출력: float32[cols*2 + 3] = [refinedYNorm[cols], confidence[cols], meanConf, meanLiftPct, snappedRatio]
 *
 * op=3: scoreFrameSharpness (captureAlignment.ts)
 *   입력: int32[7] = [3, w, h, x0, y0, x1, y1], float32[w*h] = luma
 *   출력: float64[1] = [variance]
 *
 * op=4: estimateSubpixelShift (captureAlignment.ts)
 *   입력: int32[4] = [4, w, h, maxShiftPx], float32[w*h] = refLuma, float32[w*h] = curLuma
 *   출력: float64[3] = [dx, dy, confidence]
 */
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <vector>

namespace bake {

namespace photo_cv_detail {

inline double clampD(double v, double lo, double hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}
inline float clampF(float v, float lo, float hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

static std::vector<uint8_t> opDetectSkyline(const uint8_t* in, size_t len) {
  if (len < 20 + 16) return {};
  int32_t iv[5];
  double sc[2];
  std::memcpy(iv, in, 20);
  std::memcpy(sc, in + 20, 16);
  const int w = iv[1], h = iv[2], ch = iv[3], maskCount = iv[4];
  if (w <= 0 || h <= 0 || (ch != 3 && ch != 4) || maskCount < 0 || w > 8192 || h > 8192) return {};
  const size_t maskBytes = static_cast<size_t>(maskCount) * 8;
  const size_t imgBytes = static_cast<size_t>(w) * static_cast<size_t>(h) * static_cast<size_t>(ch);
  size_t off = 36;
  if (off + maskBytes + imgBytes > len) return {};

  const float* masks = reinterpret_cast<const float*>(in + off);
  off += maskBytes;
  const uint8_t* data = in + off;

  const double smooth = sc[0];
  const double minStrength = sc[1];

  const size_t wh = static_cast<size_t>(w) * static_cast<size_t>(h);
  std::vector<float> L(wh), Bl(wh);
  const float inv255 = 1.0f / 255.0f;
  for (size_t i = 0, p = 0; i < wh; i++, p += static_cast<size_t>(ch)) {
    const float r = data[p] * inv255;
    const float g = data[p + 1] * inv255;
    const float b = data[p + 2] * inv255;
    L[i] = 0.2126f * r + 0.7152f * g + 0.0722f * b;
    Bl[i] = b - 0.5f * (r + g);
  }

  const int K = std::max(2, static_cast<int>(std::lround(static_cast<double>(h) / 80.0)));
  std::vector<float> score(wh, 0.0f);
  std::vector<float> absScore(wh, 0.0f);
  const float invK = 1.0f / static_cast<float>(K);
  for (int x = 0; x < w; x++) {
    for (int y = K; y < h - K; y++) {
      float la = 0.0f, lb = 0.0f, ba = 0.0f, bb = 0.0f;
      for (int t = 1; t <= K; t++) {
        const size_t ia = static_cast<size_t>(y - t) * w + x;
        const size_t ib = static_cast<size_t>(y + t - 1) * w + x;
        la += L[ia]; lb += L[ib]; ba += Bl[ia]; bb += Bl[ib];
      }
      const float s = (la - lb) * invK + 0.5f * (ba - bb) * invK;
      score[static_cast<size_t>(y) * w + x] = s > 0.0f ? s : 0.0f;
      absScore[static_cast<size_t>(y) * w + x] = std::fabs(s);
    }
  }

  std::vector<uint8_t> masked(w, 0);
  for (int m = 0; m < maskCount; m++) {
    float x0 = 0, x1 = 0;
    std::memcpy(&x0, masks + m * 2, 4);
    std::memcpy(&x1, masks + m * 2 + 1, 4);
    const int i0 = std::max(0, static_cast<int>(std::floor(x0)));
    const int i1 = std::min(w, static_cast<int>(std::ceil(x1)));
    for (int x = i0; x < i1; x++) masked[x] = 1;
  }

  const float stepCost = static_cast<float>(smooth * 0.01);
  const float INF = 1e9f;
  std::vector<float> prev(h, 0.0f), cur(h, 0.0f), best(h, 0.0f);
  std::vector<int16_t> arg(h, 0);
  std::vector<int16_t> back(wh, 0);

  for (int x = 0; x < w; x++) {
    for (int y = 0; y < h; y++) { best[y] = prev[y]; arg[y] = static_cast<int16_t>(y); }
    for (int y = 1; y < h; y++) {
      if (best[y - 1] + stepCost < best[y]) { best[y] = best[y - 1] + stepCost; arg[y] = arg[y - 1]; }
    }
    for (int y = h - 2; y >= 0; y--) {
      if (best[y + 1] + stepCost < best[y]) { best[y] = best[y + 1] + stepCost; arg[y] = arg[y + 1]; }
    }
    const bool isM = masked[x] != 0;
    int16_t* bCol = back.data() + static_cast<size_t>(x) * h;
    for (int y = 0; y < h; y++) {
      const float s = isM ? 0.0f : score[static_cast<size_t>(y) * w + x];
      cur[y] = best[y] - s;
      bCol[y] = arg[y];
    }
    prev.swap(cur);
  }

  int yEnd = 0;
  float vEnd = INF;
  for (int y = 0; y < h; y++) {
    if (prev[y] < vEnd) { vEnd = prev[y]; yEnd = y; }
  }

  auto refine = [&](int x, int y0, int sign) -> float {
    int bestY = y0;
    float bestG = -std::numeric_limits<float>::infinity();
    auto g = [&](int yy) -> float {
      const size_t a = static_cast<size_t>(yy - 1) * w + x;
      const size_t b2 = static_cast<size_t>(yy) * w + x;
      const float d = (L[a] - L[b2]) + 0.5f * (Bl[a] - Bl[b2]);
      return sign > 0 ? d : std::fabs(d);
    };
    const int lo = std::max(1, y0 - K);
    const int hi = std::min(h - 1, y0 + K);
    for (int yy = lo; yy <= hi; yy++) {
      const float v = g(yy);
      if (v > bestG) { bestG = v; bestY = yy; }
    }
    if (bestY > 1 && bestY < h - 1) {
      const float gm = g(bestY - 1), g0 = bestG, gp = g(bestY + 1);
      const float den = gm - 2.0f * g0 + gp;
      if (den < 0.0f) return static_cast<float>(bestY) + clampF(0.5f * (gm - gp) / den, -0.5f, 0.5f);
    }
    return static_cast<float>(bestY);
  };

  std::vector<uint8_t> out(static_cast<size_t>(w) * 3 * sizeof(float));
  float* outRow = reinterpret_cast<float*>(out.data());
  float* outStr = outRow + w;
  float* outAlt = outStr + w;
  const float qNan = std::numeric_limits<float>::quiet_NaN();
  std::fill(outAlt, outAlt + w, qNan);

  constexpr float ALT_FLOOR = 0.02f;
  constexpr float ALT_REL = 0.15f;
  int y = yEnd;
  for (int x = w - 1; x >= 0; x--) {
    const float s = score[static_cast<size_t>(y) * w + x];
    outRow[x] = (masked[x] || s < static_cast<float>(minStrength)) ? qNan : refine(x, y, 1);
    outStr[x] = masked[x] ? 0.0f : std::min(1.0f, s / 0.3f);
    if (!masked[x]) {
      float colMax = 0.0f;
      for (int yy = K; yy < h - K; yy++) colMax = std::max(colMax, absScore[static_cast<size_t>(yy) * w + x]);
      const float thr2 = std::max(ALT_FLOOR, ALT_REL * colMax);
      for (int yy = K + 1; yy < h - K - 1; yy++) {
        const float v = absScore[static_cast<size_t>(yy) * w + x];
        if (v < thr2 || v < absScore[static_cast<size_t>(yy - 1) * w + x] || v < absScore[static_cast<size_t>(yy + 1) * w + x]) continue;
        const float ry = refine(x, yy, 0);
        if (!std::isfinite(outRow[x]) || ry < outRow[x] - 2.0f) outAlt[x] = ry;
        break;
      }
    }
    y = back[static_cast<size_t>(x) * h + y];
  }
  return out;
}

static std::vector<uint8_t> opRefineSkylinePrior(const uint8_t* in, size_t len) {
  if (len < 16 + 24) return {};
  int32_t iv[4];
  double sc[3];
  std::memcpy(iv, in, 16);
  std::memcpy(sc, in + 16, 24);
  const int imgW = iv[1], imgH = iv[2], cols = iv[3];
  if (imgW < 8 || imgH < 8 || cols <= 0 || imgW > 8192 || imgH > 8192 || cols > 4096) return {};
  const size_t priorBytes = static_cast<size_t>(cols) * 4;
  const size_t imgBytes = static_cast<size_t>(imgW) * static_cast<size_t>(imgH) * 4;
  size_t off = 40;
  if (off + priorBytes + imgBytes > len) return {};

  std::vector<float> priorYNorm(cols);
  std::memcpy(priorYNorm.data(), in + off, priorBytes);
  off += priorBytes;
  const uint8_t* rgba = in + off;

  const double priorW = clampD(sc[0], 0.05, 0.98);
  const double radiusNorm = clampD(sc[1], 0.03, 0.32);
  const double smooth = clampD(sc[2], 0.1, 2.0);

  const size_t chGrid = static_cast<size_t>(cols) * static_cast<size_t>(imgH);
  std::vector<float> L(chGrid), C(chGrid);
  const float inv255 = 1.0f / 255.0f;
  for (int c = 0; c < cols; c++) {
    const int ix = std::max(0, std::min(imgW - 1, static_cast<int>(std::floor(((c + 0.5) / cols) * imgW))));
    for (int y = 0; y < imgH; y++) {
      const size_t p = (static_cast<size_t>(y) * imgW + ix) * 4;
      const float r = rgba[p] * inv255;
      const float g = rgba[p + 1] * inv255;
      const float b = rgba[p + 2] * inv255;
      L[static_cast<size_t>(y) * cols + c] = 0.2126f * r + 0.7152f * g + 0.0722f * b;
      C[static_cast<size_t>(y) * cols + c] = std::max(b - 0.45f * (r + g), (r * 0.6f + g * 0.4f) - 0.35f * b);
    }
  }

  const int K = std::max(2, static_cast<int>(std::lround(static_cast<double>(imgH) / 32.0)));
  const int radRows = std::max(3, static_cast<int>(std::lround(radiusNorm * imgH)));
  const float INF = 1e9f;
  std::vector<float> costMat(chGrid, INF);
  std::vector<float> edgeScoreMat(chGrid, 0.0f);
  std::vector<int16_t> back(chGrid, 0);
  const float invK = 1.0f / static_cast<float>(K);

  for (int c = 0; c < cols; c++) {
    const double pyNorm = std::isfinite(priorYNorm[c]) ? clampD(priorYNorm[c], 0.04, 0.96) : 0.52;
    const double pyRow = pyNorm * imgH;
    const double upReach = std::max(radRows * 1.1, std::round(imgH * 0.13));
    const int yMin = std::max(K, static_cast<int>(std::floor(pyRow - upReach)));
    const int yMax = std::min(imgH - K - 1, static_cast<int>(std::ceil(pyRow + radRows * 0.85)));

    float maxEdge = 1e-4f;
    for (int y = yMin; y <= yMax; y++) {
      float lAbove = 0.0f, lBelow = 0.0f, cAbove = 0.0f, cBelow = 0.0f;
      for (int t = 1; t <= K; t++) {
        lAbove += L[static_cast<size_t>(y - t) * cols + c];
        lBelow += L[static_cast<size_t>(y + t - 1) * cols + c];
        cAbove += C[static_cast<size_t>(y - t) * cols + c];
        cBelow += C[static_cast<size_t>(y + t - 1) * cols + c];
      }
      lAbove *= invK; lBelow *= invK; cAbove *= invK; cBelow *= invK;
      const float dL = lAbove - lBelow;
      const float dC = cAbove - cBelow;
      const float localStep = L[static_cast<size_t>(y - 1) * cols + c] - L[static_cast<size_t>(y) * cols + c];
      const float rawScore = std::max(0.0f, dL * 1.25f + dC * 0.45f + std::max(0.0f, localStep) * 0.7f) + std::fabs(dL) * 0.12f;
      edgeScoreMat[static_cast<size_t>(y) * cols + c] = rawScore;
      if (rawScore > maxEdge) maxEdge = rawScore;
    }

    for (int y = yMin; y <= yMax; y++) {
      const float raw = edgeScoreMat[static_cast<size_t>(y) * cols + c];
      const double normEdge = clampD(raw / std::max(0.08f, maxEdge), 0.0, 1.0) * clampD(raw / 0.13, 0.22, 1.25);
      const double dyNorm = (y - pyRow) / std::max(1, radRows);
      const double asymDy = dyNorm < 0 ? dyNorm * 0.72 : dyNorm * 1.15;
      const double priorPenalty = priorW * (asymDy * asymDy);
      const double imageReward = (1.0 - priorW * 0.62) * normEdge;
      costMat[static_cast<size_t>(y) * cols + c] = static_cast<float>(priorPenalty - imageReward);
    }
  }

  const float stepCost = static_cast<float>((smooth * 0.85) / std::max(16, imgH));
  std::vector<float> prev(imgH), best(imgH);
  std::vector<int16_t> arg(imgH);
  for (int y = 0; y < imgH; y++) prev[y] = costMat[static_cast<size_t>(y) * cols];

  for (int c = 1; c < cols; c++) {
    for (int y = 0; y < imgH; y++) { best[y] = prev[y]; arg[y] = static_cast<int16_t>(y); }
    for (int y = 1; y < imgH; y++) {
      if (best[y - 1] + stepCost < best[y]) { best[y] = best[y - 1] + stepCost; arg[y] = arg[y - 1]; }
    }
    for (int y = imgH - 2; y >= 0; y--) {
      if (best[y + 1] + stepCost < best[y]) { best[y] = best[y + 1] + stepCost; arg[y] = arg[y + 1]; }
    }
    int16_t* bCol = back.data() + static_cast<size_t>(c) * imgH;
    for (int y = 0; y < imgH; y++) {
      prev[y] = best[y] + costMat[static_cast<size_t>(y) * cols + c];
      bCol[y] = arg[y];
    }
  }

  int bestEndY = static_cast<int>(std::lround((std::isfinite(priorYNorm[cols - 1]) ? priorYNorm[cols - 1] : 0.52) * imgH));
  float minEndCost = INF;
  for (int y = 0; y < imgH; y++) {
    if (prev[y] < minEndCost) { minEndCost = prev[y]; bestEndY = y; }
  }

  std::vector<float> refinedYNorm(cols), confidence(cols);
  int curY = std::max(K, std::min(imgH - K - 1, bestEndY));
  for (int c = cols - 1; c >= 0; c--) {
    const float rawEdge = edgeScoreMat[static_cast<size_t>(curY) * cols + c];
    const float conf = clampF(rawEdge / 0.18f, 0.0f, 1.0f);
    confidence[c] = conf;

    double subY = curY;
    if (curY > K && curY < imgH - K - 1) {
      const float em = edgeScoreMat[static_cast<size_t>(curY - 1) * cols + c];
      const float e0 = rawEdge;
      const float ep = edgeScoreMat[static_cast<size_t>(curY + 1) * cols + c];
      const float den = em - 2.0f * e0 + ep;
      if (den < -1e-4f) subY += clampD(0.5 * (em - ep) / den, -0.5, 0.5);
    }
    const double detectedNorm = clampD((subY + 0.5) / imgH, 0.02, 0.98);
    const double blend = clampD((conf - 0.06) / 0.25, 0.0, 1.0) * (1.0 - priorW * 0.35);
    const float pyNorm = priorYNorm[c];
    refinedYNorm[c] = static_cast<float>(
        std::isfinite(pyNorm) ? (pyNorm * (1.0 - blend) + detectedNorm * blend) : detectedNorm);
    if (c > 0) curY = std::max(K, std::min(imgH - K - 1, static_cast<int>(back[static_cast<size_t>(c) * imgH + curY])));
  }

  const int bridgeRad = std::max(2, static_cast<int>(std::lround(static_cast<double>(cols) / 28.0)));
  std::vector<float> dilated(cols), closed(cols);
  for (int c = 0; c < cols; c++) {
    float minY = refinedYNorm[c];
    for (int d = -bridgeRad; d <= bridgeRad; d++) {
      const int nc = std::max(0, std::min(cols - 1, c + d));
      if (refinedYNorm[nc] < minY) minY = refinedYNorm[nc];
    }
    dilated[c] = minY;
  }
  for (int c = 0; c < cols; c++) {
    float maxY = dilated[c];
    for (int d = -bridgeRad; d <= bridgeRad; d++) {
      const int nc = std::max(0, std::min(cols - 1, c + d));
      if (dilated[nc] > maxY) maxY = dilated[nc];
    }
    const float valleyDepth = std::max(0.0f, refinedYNorm[c] - maxY);
    const float bridgeMix = clampF(0.65f + valleyDepth * 4.0f, 0.65f, 0.92f);
    closed[c] = refinedYNorm[c] * (1.0f - bridgeMix) + maxY * bridgeMix;
  }

  constexpr float KERNEL[5] = {1.0f, 4.0f, 6.0f, 4.0f, 1.0f};
  double confSum = 0.0, liftSum = 0.0;
  int snappedCount = 0, validCols = 0;
  for (int c = 0; c < cols; c++) {
    float acc = 0.0f, wSum = 0.0f;
    for (int k = -2; k <= 2; k++) {
      const int nc = std::max(0, std::min(cols - 1, c + k));
      const float wk = KERNEL[k + 2];
      acc += closed[nc] * wk;
      wSum += wk;
    }
    const float smoothed = acc / wSum;
    const float finalY = smoothed > closed[c] ? (closed[c] * 0.65f + smoothed * 0.35f) : smoothed;
    refinedYNorm[c] = finalY;
    if (std::isfinite(priorYNorm[c])) {
      const double lift = priorYNorm[c] - finalY;
      liftSum += lift * 100.0;
      if (std::fabs(lift) >= 0.01) snappedCount++;
      confSum += confidence[c];
      validCols++;
    }
  }

  std::vector<uint8_t> out((static_cast<size_t>(cols) * 2 + 3) * sizeof(float));
  float* outF = reinterpret_cast<float*>(out.data());
  std::memcpy(outF, refinedYNorm.data(), static_cast<size_t>(cols) * sizeof(float));
  std::memcpy(outF + cols, confidence.data(), static_cast<size_t>(cols) * sizeof(float));
  outF[cols * 2 + 0] = validCols > 0 ? static_cast<float>(confSum / validCols) : 0.0f;
  outF[cols * 2 + 1] = validCols > 0 ? static_cast<float>(liftSum / validCols) : 0.0f;
  outF[cols * 2 + 2] = validCols > 0 ? static_cast<float>(static_cast<double>(snappedCount) / validCols) : 0.0f;
  return out;
}

static std::vector<uint8_t> opScoreSharpness(const uint8_t* in, size_t len) {
  if (len < 28) return {};
  int32_t iv[7];
  std::memcpy(iv, in, 28);
  const int w = iv[1], h = iv[2], x0 = iv[3], y0 = iv[4], x1 = iv[5], y1 = iv[6];
  if (w <= 2 || h <= 2 || w > 8192 || h > 8192) return {};
  const size_t nBytes = static_cast<size_t>(w) * static_cast<size_t>(h) * sizeof(float);
  if (28 + nBytes > len) return {};

  std::vector<float> luma(static_cast<size_t>(w) * static_cast<size_t>(h));
  std::memcpy(luma.data(), in + 28, nBytes);

  const int rx0 = std::max(1, x0);
  const int ry0 = std::max(1, y0);
  const int rx1 = std::min(w - 2, x1);
  const int ry1 = std::min(h - 2, y1);
  int count = 0;
  double sum = 0.0, sumSq = 0.0;
  for (int y = ry0; y <= ry1; y++) {
    const size_t row = static_cast<size_t>(y) * w;
    for (int x = rx0; x <= rx1; x++) {
      const double c = luma[row + x];
      const double lap =
          luma[row - w + x] + luma[row + w + x] + luma[row + x - 1] + luma[row + x + 1] - 4.0 * c;
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  double variance = 0.0;
  if (count > 0) {
    const double mean = sum / count;
    variance = std::max(0.0, sumSq / count - mean * mean);
  }
  std::vector<uint8_t> out(sizeof(double));
  std::memcpy(out.data(), &variance, sizeof(double));
  return out;
}

static std::vector<uint8_t> opEstimateSubpixelShift(const uint8_t* in, size_t len) {
  if (len < 16) return {};
  int32_t iv[4];
  std::memcpy(iv, in, 16);
  const int w = iv[1], h = iv[2], maxShiftPx = iv[3];
  if (w <= 4 || h <= 4 || maxShiftPx < 1 || maxShiftPx > 64 || w > 8192 || h > 8192) return {};
  const size_t nPix = static_cast<size_t>(w) * static_cast<size_t>(h);
  const size_t nBytes = nPix * sizeof(float);
  if (16 + nBytes * 2 > len) return {};

  std::vector<float> refLuma(nPix), curLuma(nPix);
  std::memcpy(refLuma.data(), in + 16, nBytes);
  std::memcpy(curLuma.data(), in + 16 + nBytes, nBytes);

  const int R = maxShiftPx;
  const int margin = R + 1;
  double res[3] = {0.0, 0.0, 0.0};
  if (w - 2 * margin > 4 && h - 2 * margin > 4) {
    auto sadAt = [&](int sx, int sy) -> double {
      double err = 0.0;
      for (int y = margin; y < h - margin; y += 2) {
        const size_t rRow = static_cast<size_t>(y) * w;
        const size_t cRow = static_cast<size_t>(y + sy) * w;
        for (int x = margin; x < w - margin; x += 2) {
          err += std::fabs(static_cast<double>(refLuma[rRow + x]) - static_cast<double>(curLuma[cRow + x + sx]));
        }
      }
      return err;
    };

    int bestX = 0, bestY = 0;
    double bestErr = std::numeric_limits<double>::infinity();
    double worstErr = 0.0;
    for (int sy = -R; sy <= R; sy++) {
      for (int sx = -R; sx <= R; sx++) {
        const double e = sadAt(sx, sy);
        if (e < bestErr) { bestErr = e; bestX = sx; bestY = sy; }
        if (e > worstErr) worstErr = e;
      }
    }
    auto refine = [](double ePrev, double eMid, double eNext) -> double {
      const double denom = 2.0 * (ePrev - 2.0 * eMid + eNext);
      if (std::fabs(denom) < 1e-8) return 0.0;
      return clampD((ePrev - eNext) / denom, -0.5, 0.5);
    };
    const double subX = (bestX > -R && bestX < R) ? refine(sadAt(bestX - 1, bestY), bestErr, sadAt(bestX + 1, bestY)) : 0.0;
    const double subY = (bestY > -R && bestY < R) ? refine(sadAt(bestX, bestY - 1), bestErr, sadAt(bestX, bestY + 1)) : 0.0;
    res[0] = bestX + subX;
    res[1] = bestY + subY;
    res[2] = worstErr > 1e-6 ? clampD(1.0 - bestErr / worstErr, 0.0, 1.0) : 0.0;
  }

  std::vector<uint8_t> out(3 * sizeof(double));
  std::memcpy(out.data(), res, sizeof(res));
  return out;
}

}  // namespace photo_cv_detail

static inline std::vector<uint8_t> photoCvOpCpp(const uint8_t* in, size_t len) {
  if (!in || len < 4) return {};
  int32_t op = 0;
  std::memcpy(&op, in, 4);
  switch (op) {
    case 1: return photo_cv_detail::opDetectSkyline(in, len);
    case 2: return photo_cv_detail::opRefineSkylinePrior(in, len);
    case 3: return photo_cv_detail::opScoreSharpness(in, len);
    case 4: return photo_cv_detail::opEstimateSubpixelShift(in, len);
    default: return {};
  }
}

}  // namespace bake
