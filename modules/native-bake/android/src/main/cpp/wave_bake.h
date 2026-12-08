// wave_bake.h — 3D 구름 파동장 원시 볼륨(packed float32) 및 프로파일 모드 전체 후처리(mix3d·skew·문턱·3D흐림·구멍메우기·half16·colMean) C++ 멀티스레드 생성.
// skyWorklet.ts / cloudWave.ts 와 수학적으로 동일.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <list>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>
#include "parallel.h"

namespace bake {

// modes 레이아웃:
//   [0 .. nWarp*9)                 : m=0..nWarp-1 의 [kx, ky, kz, ph, amp, phWarp, ex, ey, ez]
//   [nWarp*9 .. nWarp*9 + (nAll-nWarp)*5) : m=nWarp..nAll-1 의 [kx, ky, kz, ph, amp]
inline bool waveRaw(
    int n, int nz, double half, double zb, double zMin, double zMax,
    int nWarp, int nAll, const double* modes, float* packed,
    const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
  int n2 = n * n;
  double spanXY = 2.0 * half;
  double dx = spanXY / n;
  double x0 = -half + 0.5 * dx;
  double invN = 1.0 / n;
  double invNz = 1.0 / nz;
  double spanZ = zMax - zMin;

  std::vector<double> wKx(nAll), wKy(nAll), wKz(nAll), wPh(nAll), wAmp(nAll);
  std::vector<double> wPhWarp(nWarp), wEx(nWarp), wEy(nWarp), wEz(nWarp);
  const double* p = modes;
  for (int m = 0; m < nWarp; m++, p += 9) {
    wKx[m] = p[0]; wKy[m] = p[1]; wKz[m] = p[2]; wPh[m] = p[3]; wAmp[m] = p[4];
    wPhWarp[m] = p[5]; wEx[m] = p[6]; wEy[m] = p[7]; wEz[m] = p[8];
  }
  for (int m = nWarp; m < nAll; m++, p += 5) {
    wKx[m] = p[0]; wKy[m] = p[1]; wKz[m] = p[2]; wPh[m] = p[3]; wAmp[m] = p[4];
  }

  std::vector<double> warpCosD(nWarp), warpSinD(nWarp);
  for (int m = 0; m < nWarp; m++) {
    double d = wKx[m] * dx;
    warpCosD[m] = std::cos(d);
    warpSinD[m] = std::sin(d);
  }
  std::vector<double> bigCosD(nAll), bigSinD(nAll);
  for (int m = 0; m < nAll; m++) {
    double d = wKx[m] * dx;
    bigCosD[m] = std::cos(d);
    bigSinD[m] = std::sin(d);
  }

  int totalRows = (nz + 1) * n;
  return parallelFor(totalRows, [&](int rowIdx) {
    if (cancel.isCancelled()) return;
    double y, z;
    size_t dstOff;
    if (rowIdx < n) {
      int iy = rowIdx;
      y = -half + (iy + 0.5) * invN * spanXY;
      z = zb;
      dstOff = (size_t)iy * n;
    } else {
      int rem = rowIdx - n;
      int iz = rem / n;
      int iy = rem % n;
      y = -half + (iy + 0.5) * invN * spanXY;
      z = zMin + (iz + 0.5) * invNz * spanZ;
      dstOff = (size_t)n2 + (size_t)iz * n2 + (size_t)iy * n;
    }

    // 스레드 지역 행 버퍼 (n <= 512 규모라 스택으로 안전)
    double wxRow[512], wyRow[512], wzRow[512], fRow[512];
    std::vector<double> dynBuf;
    double *wx = wxRow, *wy = wyRow, *wz = wzRow, *fr = fRow;
    if (n > 512) {
      dynBuf.resize((size_t)n * 4);
      wx = dynBuf.data();
      wy = wx + n;
      wz = wy + n;
      fr = wz + n;
    }
    for (int ix = 0; ix < n; ix++) { wx[ix] = 0.0; wy[ix] = 0.0; wz[ix] = 0.0; }

    for (int m = 0; m < nWarp; m++) {
      double ang0 = wKx[m] * x0 + wKy[m] * y + wKz[m] * z + wPhWarp[m];
      double s = std::sin(ang0), c = std::cos(ang0);
      double cd = warpCosD[m], sd = warpSinD[m];
      double ex = wEx[m], ey = wEy[m], ez = wEz[m];
      for (int ix = 0; ix < n; ix++) {
        wx[ix] += s * ex;
        wy[ix] += s * ey;
        wz[ix] += s * ez;
        double ns = s * cd + c * sd;
        c = c * cd - s * sd;
        s = ns;
      }
    }
    for (int ix = 0; ix < n; ix++) fr[ix] = 0.0;
    for (int m = 0; m < nAll; m++) {
      double kx = wKx[m], ky = wKy[m], kz = wKz[m], amp = wAmp[m];
      double cd = bigCosD[m], sd = bigSinD[m];
      double p0 = kx * x0 + ky * y + kz * z + wPh[m];
      double c = std::cos(p0), s = std::sin(p0);
      for (int ix = 0; ix < n; ix++) {
        double eps = kx * wx[ix] + ky * wy[ix] + kz * wz[ix];
        double eps2 = eps * eps;
        fr[ix] += amp * ((1.0 - 0.5 * eps2) * c - eps * (1.0 - 0.16666667 * eps2) * s);
        const double nc = c * cd - s * sd;
        s = s * cd + c * sd;
        c = nc;
      }
    }
    for (int ix = 0; ix < n; ix++) packed[dstOff + ix] = (float)fr[ix];
  }, cancel);
}

// ───── C++ 내부 원시 파동 볼륨 LRU 캐시 (최대 6개 ≈ 36MB) ─────
inline std::shared_ptr<std::vector<float>> getCachedOrComputeWaveRaw(
    int n, int nz, double half, double zb, double zMin, double zMax,
    int nWarp, int nAll, const double* modes,
    const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return nullptr;
  static std::mutex mtx;
  static std::list<std::pair<std::string, std::shared_ptr<std::vector<float>>>> items;
  static std::unordered_map<std::string, decltype(items)::iterator> index;
  constexpr size_t MAX_ENTRIES = 6;

  size_t modeDoubles = (size_t)nWarp * 9 + (size_t)(nAll - nWarp) * 5;
  std::string key;
  key.resize(sizeof(int) * 4 + sizeof(double) * 4 + modeDoubles * sizeof(double));
  char* dst = &key[0];
  int hdrI[4] = { n, nz, nWarp, nAll };
  double hdrD[4] = { half, zb, zMin, zMax };
  std::memcpy(dst, hdrI, sizeof(hdrI)); dst += sizeof(hdrI);
  std::memcpy(dst, hdrD, sizeof(hdrD)); dst += sizeof(hdrD);
  std::memcpy(dst, modes, modeDoubles * sizeof(double));

  {
    std::lock_guard<std::mutex> lk(mtx);
    auto it = index.find(key);
    if (it != index.end()) {
      items.splice(items.begin(), items, it->second);
      return it->second->second;
    }
  }

  auto computed = std::make_shared<std::vector<float>>((size_t)n * n * (nz + 1));
  if (!waveRaw(n, nz, half, zb, zMin, zMax, nWarp, nAll, modes, computed->data(), cancel)) {
    return nullptr;
  }

  {
    std::lock_guard<std::mutex> lk(mtx);
    auto it = index.find(key);
    if (it != index.end()) {
      items.splice(items.begin(), items, it->second);
      return it->second->second;
    }
    items.emplace_front(key, computed);
    index[key] = items.begin();
    while (items.size() > MAX_ENTRIES) {
      index.erase(items.back().first);
      items.pop_back();
    }
  }
  return computed;
}

// ───── IEEE-754 float32 → float16 (Three.js DataUtils.toHalfFloat 호환, round-to-nearest-even) ─────
inline uint16_t float32ToHalf(float val) {
  if (val > 60000.0f) val = 60000.0f;
  else if (val < -60000.0f) val = -60000.0f;
  uint32_t f;
  std::memcpy(&f, &val, sizeof(uint32_t));
  uint32_t sign = (f >> 16) & 0x8000u;
  uint32_t rest = f & 0x7FFFFFFFu;
  if (rest >= 0x47800000u) {
    // Inf / NaN / Overflow (이미 ±60000 클램프됨)
    return (uint16_t)(sign | 0x7BFFu);
  }
  if (rest < 0x38800000u) {
    // Subnormal or zero
    if (rest < 0x33000000u) return (uint16_t)sign;
    uint32_t e = rest >> 23;
    uint32_t m = (rest & 0x007FFFFFu) | 0x00800000u;
    uint32_t shift = 113u - e;
    uint32_t halfBit = 1u << (shift - 1u);
    uint32_t frac = m >> shift;
    uint32_t rem = m & ((1u << shift) - 1u);
    if (rem > halfBit || (rem == halfBit && (frac & 1u))) frac++;
    return (uint16_t)(sign | frac);
  }
  uint32_t exp = ((rest >> 23) - 112u) << 10;
  uint32_t mant = rest & 0x007FFFFFu;
  uint32_t frac = mant >> 13;
  uint32_t rem = mant & 0x1FFFu;
  if (rem > 0x1000u || (rem == 0x1000u && (frac & 1u))) {
    frac++;
    if (frac == 0x0400u) {
      frac = 0;
      exp += 0x0400u;
    }
  }
  return (uint16_t)(sign | exp | frac);
}

namespace wave_detail {

inline std::vector<int32_t> buildBlurIndexMap(int n, int r) {
  std::vector<int32_t> map(n + 2 * r + 1);
  for (size_t i = 0; i < map.size(); i++) {
    int k = (int)i - r;
    map[i] = ((k % n) + n) % n;
  }
  return map;
}

inline bool blurXPass(const float* a, float* b, int n, int nz, int r, const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
  if (r <= 0) {
    std::memcpy(b, a, (size_t)n * n * nz * sizeof(float));
    return !cancel.isCancelled();
  }
  double invCnt = 1.0 / (2 * r + 1);
  auto idx = buildBlurIndexMap(n, r);
  const int32_t* idxP = idx.data();
  int win = 2 * r + 1;
  size_t n2 = (size_t)n * n;
  return parallelFor(nz, [&](int iz) {
    size_t sliceOff = (size_t)iz * n2;
    for (int iy = 0; iy < n; iy++) {
      if (cancel.isCancelled()) return;
      size_t rowOff = sliceOff + (size_t)iy * n;
      double sum = 0.0;
      for (int k = 0; k < win; k++) sum += (double)a[rowOff + idxP[k]];
      for (int ix = 0; ix < n - 1; ix++) {
        b[rowOff + ix] = (float)(sum * invCnt);
        sum += (double)a[rowOff + idxP[ix + win]] - (double)a[rowOff + idxP[ix]];
      }
      b[rowOff + n - 1] = (float)(sum * invCnt);
    }
  }, cancel);
}

inline bool blurYPass(const float* a, float* b, int n, int nz, int r, const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
  if (r <= 0) {
    std::memcpy(b, a, (size_t)n * n * nz * sizeof(float));
    return !cancel.isCancelled();
  }
  double invCnt = 1.0 / (2 * r + 1);
  auto idx = buildBlurIndexMap(n, r);
  const int32_t* idxP = idx.data();
  int win = 2 * r + 1;
  size_t n2 = (size_t)n * n;
  return parallelFor(nz, [&](int iz) {
    size_t sliceOff = (size_t)iz * n2;
    std::vector<double> colSum(n, 0.0);
    for (int k = 0; k < win; k++) {
      size_t srcOff = sliceOff + (size_t)idxP[k] * n;
      for (int ix = 0; ix < n; ix++) colSum[ix] += (double)a[srcOff + ix];
    }
    for (int iy = 0; iy < n; iy++) {
      if (cancel.isCancelled()) return;
      size_t dstOff = sliceOff + (size_t)iy * n;
      for (int ix = 0; ix < n; ix++) b[dstOff + ix] = (float)(colSum[ix] * invCnt);
      if (iy + 1 < n) {
        size_t leaveOff = sliceOff + (size_t)idxP[iy] * n;
        size_t enterOff = sliceOff + (size_t)idxP[iy + win] * n;
        for (int ix = 0; ix < n; ix++) colSum[ix] += (double)a[enterOff + ix] - (double)a[leaveOff + ix];
      }
    }
  }, cancel);
}

inline bool blurZPass(const float* a, float* b, int n, int nz, int rz, const CancelToken& cancel = CancelToken::none()) {
  if (cancel.isCancelled()) return false;
  if (rz <= 0) {
    std::memcpy(b, a, (size_t)n * n * nz * sizeof(float));
    return !cancel.isCancelled();
  }
  size_t n2 = (size_t)n * n;
  return parallelFor(nz, [&](int iz) {
    int k0 = std::max(0, iz - rz);
    int k1 = std::min(nz - 1, iz + rz);
    double invZ = 1.0 / (k1 - k0 + 1);
    size_t dstOff = (size_t)iz * n2;
    for (size_t i = 0; i < n2; i++) {
      if ((i & 255u) == 0 && cancel.isCancelled()) return;
      double sum = 0.0;
      for (int jz = k0; jz <= k1; jz++) sum += (double)a[(size_t)jz * n2 + i];
      b[dstOff + i] = (float)(sum * invZ);
    }
  }, cancel);
}

inline double fastQuantileSlice(const float* src, size_t count, double frac) {
  constexpr int HIST_BINS = 512;
  double lo = std::numeric_limits<double>::infinity();
  double hi = -std::numeric_limits<double>::infinity();
  for (size_t i = 0; i < count; i++) {
    double v = (double)src[i];
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  double span = hi - lo;
  if (!(span > 1e-6)) return lo;
  if (!(frac > 0.0)) return lo - 1e-6 * std::max(1.0, span);
  int32_t hist[HIST_BINS] = {0};
  double invSpan = (double)(HIST_BINS - 1) / span;
  for (size_t i = 0; i < count; i++) {
    int bin = (int)(((double)src[i] - lo) * invSpan);
    if (bin < 0) bin = 0;
    else if (bin >= HIST_BINS) bin = HIST_BINS - 1;
    hist[bin]++;
  }
  int target = std::min((int)count - 1, std::max(0, (int)std::floor(frac * (double)count)));
  int acc = 0;
  for (int b = 0; b < HIST_BINS; b++) {
    int before = acc;
    acc += hist[b];
    if (acc > target) {
      double f = (double)(target - before + 0.5) / std::max(1, hist[b]);
      return lo + (((double)b + std::min(1.0, f)) / (double)HIST_BINS) * span;
    }
  }
  return hi;
}

inline void cutSliceAt(float* slice, size_t n2, double cz, double edge) {
  if (cz <= 0.002) {
    for (size_t i = 0; i < n2; i++) slice[i] = -5.0f;
    return;
  }
  double t = fastQuantileSlice(slice, n2, 1.0 - std::min(1.0, cz));
  double lift = (1.0 / std::max(0.2, edge)) * std::min(1.0, std::max(0.0, (cz - 0.85) / 0.15));
  for (size_t i = 0; i < n2; i++) {
    double v = (double)slice[i] - t;
    slice[i] = (float)(v > 0.0 ? v + lift : v);
  }
}

}  // namespace wave_detail

struct WaveProfileBakeMeta {
  double vMin = 0.0;
  double vMax = 0.0;
  double coverMeasured = 0.0;
  double colMean = 0.0;
  bool cancelled = false;
};

// 프로파일 모드 3D 파동장 전체 굽기 → half16 (n*n*nz uint16) + 메타(vMin, vMax, coverMeasured, colMean).
// scalars[0..12]: half, zb, zMin, zMax, cover, chi, edge, mix3d, smoothM, smoothZ, fillM, baseM, thickM
// profile[0..profLen*2): [zM_0, cover_0, ...]
inline WaveProfileBakeMeta waveBakeProfile(
    int n, int nz, int nWarp, int nAll, int profLen,
    const double* scalars, const double* modes, const double* profileArr,
    uint16_t* halfOut, const CancelToken& cancel = CancelToken::none()) {
  WaveProfileBakeMeta cancelledMeta;
  cancelledMeta.cancelled = true;
  if (cancel.isCancelled()) return cancelledMeta;
  double half = scalars[0], zb = scalars[1], zMin = scalars[2], zMax = scalars[3];
  double cover = scalars[4], chi = scalars[5], edge = scalars[6], mix3d = scalars[7];
  double smoothM = scalars[8], smoothZ = scalars[9], fillM = scalars[10];
  double baseM = scalars[11], thickM = scalars[12];

  auto packedPtr = getCachedOrComputeWaveRaw(n, nz, half, zb, zMin, zMax, nWarp, nAll, modes, cancel);
  if (!packedPtr || cancel.isCancelled()) return cancelledMeta;
  const float* packed = packedPtr->data();

  size_t n2 = (size_t)n * n;
  size_t totalVox = n2 * nz;

  struct ProfPt { double zM; double cover; };
  std::vector<ProfPt> prof(profLen);
  for (int i = 0; i < profLen; i++) {
    prof[i] = { profileArr[i * 2], profileArr[i * 2 + 1] };
  }
  std::sort(prof.begin(), prof.end(), [](const ProfPt& a, const ProfPt& b) { return a.zM < b.zM; });

  auto coverAt = [&](double z) -> double {
    if (z <= prof[0].zM) {
      double dz = prof[0].zM - z;
      if (dz >= 250.0) return 0.0;
      double t = 1.0 - dz / 250.0;
      return prof[0].cover * (t * t * (3.0 - 2.0 * t));
    }
    for (int i = 1; i < profLen; i++) {
      if (z <= prof[i].zM) {
        double t = (z - prof[i - 1].zM) / (prof[i].zM - prof[i - 1].zM);
        return prof[i - 1].cover + t * (prof[i].cover - prof[i - 1].cover);
      }
    }
    return (z - prof[profLen - 1].zM) < 150.0 ? prof[profLen - 1].cover : 0.0;
  };

  double sigTop = prof[0].zM;
  for (int i = 0; i < profLen; i++) if (prof[i].cover >= 0.2) sigTop = prof[i].zM;
  double c = std::min(0.999, std::max(0.001, cover));
  double colFloor = 0.6 * c * c;
  std::vector<double> czList(nz);
  for (int iz = 0; iz < nz; iz++) {
    double zc = zMin + ((iz + 0.5) / nz) * (zMax - zMin);
    double cz0 = coverAt(zc);
    double d = std::min(zc - (prof[0].zM - 250.0), sigTop + 250.0 - zc);
    double t = std::min(1.0, std::max(0.0, d / 250.0));
    double env = t * t * (3.0 - 2.0 * t);
    czList[iz] = cz0 + (1.0 - cz0) * colFloor * env;
  }

  double kappa = 0.6 * chi;
  double eK = std::exp((kappa * kappa) * 0.5);
  double sK = std::sqrt(std::exp(kappa * kappa) * (std::exp(kappa * kappa) - 1.0));

  std::vector<float> vox(totalVox);
  bool ok = true;
  if (mix3d >= 1.0) {
    if (kappa < 1e-3) {
      std::memcpy(vox.data(), packed + n2, totalVox * sizeof(float));
      ok = parallelFor(nz, [&](int iz) {
        wave_detail::cutSliceAt(vox.data() + (size_t)iz * n2, n2, czList[iz], edge);
      }, cancel);
    } else {
      ok = parallelFor(nz, [&](int iz) {
        const float* src = packed + n2 + (size_t)iz * n2;
        float* dst = vox.data() + (size_t)iz * n2;
        for (size_t i = 0; i < n2; i++) dst[i] = (float)((std::exp(kappa * (double)src[i]) - eK) / sK);
        wave_detail::cutSliceAt(dst, n2, czList[iz], edge);
      }, cancel);
    }
  } else if (kappa < 1e-3) {
    ok = parallelFor(nz, [&](int iz) {
      const float* src = packed + n2 + (size_t)iz * n2;
      float* dst = vox.data() + (size_t)iz * n2;
      for (size_t i = 0; i < n2; i++) {
        double g2 = (double)packed[i];
        dst[i] = (float)(g2 + mix3d * ((double)src[i] - g2));
      }
      wave_detail::cutSliceAt(dst, n2, czList[iz], edge);
    }, cancel);
  } else {
    std::vector<float> base2(n2);
    for (size_t i = 0; i < n2; i++) base2[i] = (float)((std::exp(kappa * (double)packed[i]) - eK) / sK);
    ok = parallelFor(nz, [&](int iz) {
      const float* src = packed + n2 + (size_t)iz * n2;
      float* dst = vox.data() + (size_t)iz * n2;
      for (size_t i = 0; i < n2; i++) {
        double g2 = (double)base2[i];
        dst[i] = (float)(g2 + mix3d * ((std::exp(kappa * (double)src[i]) - eK) / sK - g2));
      }
      wave_detail::cutSliceAt(dst, n2, czList[iz], edge);
    }, cancel);
  }
  if (!ok || cancel.isCancelled()) return cancelledMeta;

  std::vector<float> tmp;
  if (smoothM > 0.0 || smoothZ > 0.0) {
    int rs = std::max(0, (int)std::floor(smoothM / ((2.0 * half) / n) + 0.5));
    int rz = std::max(0, (int)std::floor(smoothZ + 0.5));
    tmp.resize(totalVox);
    for (int rep = 0; rep < 2; rep++) {
      if (rs > 0) {
        if (!wave_detail::blurXPass(vox.data(), tmp.data(), n, nz, rs, cancel)) return cancelledMeta;
        if (!wave_detail::blurYPass(tmp.data(), vox.data(), n, nz, rs, cancel)) return cancelledMeta;
      }
      if (rz > 0) {
        if (!wave_detail::blurZPass(vox.data(), tmp.data(), n, nz, rz, cancel)) return cancelledMeta;
        vox.swap(tmp);
      }
    }
    if (!parallelFor(nz, [&](int iz) {
      wave_detail::cutSliceAt(vox.data() + (size_t)iz * n2, n2, czList[iz], edge);
    }, cancel)) return cancelledMeta;
  }

  if (fillM > 0.0) {
    int r = std::max(1, (int)std::floor(fillM / ((2.0 * half) / n) + 0.5));
    std::vector<float> blur = vox;
    if (tmp.size() != totalVox) tmp.resize(totalVox);
    for (int rep = 0; rep < 2; rep++) {
      if (!wave_detail::blurXPass(blur.data(), tmp.data(), n, nz, r, cancel)) return cancelledMeta;
      if (!wave_detail::blurYPass(tmp.data(), blur.data(), n, nz, r, cancel)) return cancelledMeta;
    }
    if (!parallelFor(nz, [&](int iz) {
      size_t o = (size_t)iz * n2;
      size_t zm = (size_t)std::max(0, iz - 1) * n2;
      size_t zp = (size_t)std::min(nz - 1, iz + 1) * n2;
      for (size_t i = 0; i < n2; i++) {
        float m = (float)(((double)blur[zm + i] + 2.0 * (double)blur[o + i] + (double)blur[zp + i]) * 0.25);
        if (m > vox[o + i]) vox[o + i] = m;
      }
      wave_detail::cutSliceAt(vox.data() + o, n2, czList[iz], edge);
    }, cancel)) return cancelledMeta;
  }

  // 최종 통계(vMin, vMax, colMean) + half16 변환을 슬라이스 병렬로 한 번에 처리
  std::vector<double> sliceMin(nz, std::numeric_limits<double>::infinity());
  std::vector<double> sliceMax(nz, -std::numeric_limits<double>::infinity());
  std::vector<double> sliceQSum(nz, 0.0);
  double chiScale = 0.3 * (1.0 - chi);
  double safeThick = std::max(thickM, 1.0);

  if (!parallelFor(nz, [&](int iz) {
    size_t off = (size_t)iz * n2;
    const float* src = vox.data() + off;
    uint16_t* dst = halfOut + off;
    double z = zMin + ((iz + 0.5) / nz) * (zMax - zMin);
    double fb = std::min(1.0, std::max(0.0, (z - baseM) / safeThick));
    double profW = 0.25 + 0.75 * std::pow(fb, 2.0 / 3.0);
    double lo = std::numeric_limits<double>::infinity();
    double hi = -std::numeric_limits<double>::infinity();
    double qSum = 0.0;
    for (size_t i = 0; i < n2; i++) {
      float vf = src[i];
      double v = (double)vf;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      dst[i] = float32ToHalf(vf);
      double cVal = edge * v;
      if (cVal > 0.0) {
        qSum += profW * (cVal >= 1.0 ? 1.0 : cVal) * (1.0 + chiScale * std::tanh(v));
      }
    }
    sliceMin[iz] = lo;
    sliceMax[iz] = hi;
    sliceQSum[iz] = qSum;
  }, cancel)) return cancelledMeta;

  // 기둥 덮임률(covered) 병렬 집계
  std::vector<int> rowCov(n, 0);
  if (!parallelFor(n, [&](int iy) {
    int cnt = 0;
    size_t rowBase = (size_t)iy * n;
    for (int ix = 0; ix < n; ix++) {
      size_t col = rowBase + ix;
      for (int iz = 0; iz < nz; iz++) {
        if (vox[(size_t)iz * n2 + col] > 0.0f) { cnt++; break; }
      }
    }
    rowCov[iy] = cnt;
  }, cancel)) return cancelledMeta;

  WaveProfileBakeMeta meta;
  meta.vMin = std::numeric_limits<double>::infinity();
  meta.vMax = -std::numeric_limits<double>::infinity();
  double qTotal = 0.0;
  for (int iz = 0; iz < nz; iz++) {
    if (sliceMin[iz] < meta.vMin) meta.vMin = sliceMin[iz];
    if (sliceMax[iz] > meta.vMax) meta.vMax = sliceMax[iz];
    qTotal += sliceQSum[iz];
  }
  int covered = 0;
  for (int iy = 0; iy < n; iy++) covered += rowCov[iy];
  meta.coverMeasured = (double)covered / (double)n2;
  meta.colMean = qTotal / (double)totalVox;
  return meta;
}

}  // namespace bake
