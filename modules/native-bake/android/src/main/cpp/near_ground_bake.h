#pragma once
/**
 * near_ground_bake.h — 근경 정밀 지면(±400 m, 512×512)의
 * 건물 거리(R) · 보행자 광장 SDF(G) · 독립 보행로 SDF(B) 래스터화를
 * C++17(Android JNI / Web WASM)에서 일괄 계산합니다.
 *
 * 입력 바이너리 (LE, 4B 정렬):
 *   int32[5]: N, texW, bldCount, plazaCount, footwayCount
 *   float32[4]: halfM, bldDistM, plazaHalfM, footwayHalfM
 *   건물 폴리곤 bldCount개:     int32 nVerts + float32[2 * nVerts]
 *   광장 폴리곤 plazaCount개:   int32 nVerts + float32[2 * nVerts]
 *   보행로 선분 footwayCount개: int32 nVerts + float32 halfW + float32[2 * nVerts]
 *
 * 출력 바이너리:
 *   uint8[texW * N * 4] (RGBA8: R=건물거리, G=광장SDF, B=보행로SDF, A=255)
 */
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>

namespace bake {

namespace near_ground_detail {

inline bool readI32(const uint8_t* p, size_t len, size_t& off, int32_t& out) {
  if (off + 4 > len) return false;
  std::memcpy(&out, p + off, 4);
  off += 4;
  return true;
}

inline bool readF32(const uint8_t* p, size_t len, size_t& off, float& out) {
  if (off + 4 > len) return false;
  std::memcpy(&out, p + off, 4);
  off += 4;
  return true;
}

}  // namespace near_ground_detail

static inline std::vector<uint8_t> rasterNearGroundCpp(const uint8_t* in, size_t len) {
  using namespace near_ground_detail;
  if (!in || len < 36) return {};
  size_t off = 0;
  int32_t N = 0, texW = 0, bldCount = 0, plazaCount = 0, footwayCount = 0;
  float H = 400.0f, bldR = 12.0f, plazaR = 6.0f, fwR = 4.0f;
  if (!readI32(in, len, off, N) || !readI32(in, len, off, texW) ||
      !readI32(in, len, off, bldCount) || !readI32(in, len, off, plazaCount) ||
      !readI32(in, len, off, footwayCount) ||
      !readF32(in, len, off, H) || !readF32(in, len, off, bldR) ||
      !readF32(in, len, off, plazaR) || !readF32(in, len, off, fwR)) {
    return {};
  }
  if (N <= 0 || N > 2048 || texW < N || texW > 4096 || H <= 0.0f || bldR <= 0.0f || plazaR <= 0.0f || fwR <= 0.0f) {
    return {};
  }

  const float cell = (2.0f * H) / (float)N;
  const float invCell = 1.0f / cell;
  const size_t totalCells = (size_t)N * (size_t)N;
  std::vector<uint8_t> out((size_t)texW * (size_t)N * 4, 0);
  std::vector<float> xs;
  xs.reserve(64);

  // 1) 건물 거리 (R 채널)
  {
    std::vector<float> dist(totalCells, bldR);
    for (int32_t bi = 0; bi < bldCount; bi++) {
      int32_t n = 0;
      if (!readI32(in, len, off, n) || n < 0) return {};
      const size_t bytes = (size_t)n * 8;
      if (off + bytes > len) return {};
      const float* f = reinterpret_cast<const float*>(in + off);
      off += bytes;
      if (n < 3) continue;

      float x0 = 1e30f, x1 = -1e30f, z0 = 1e30f, z1 = -1e30f;
      for (int32_t i = 0; i < n; i++) {
        const float px = f[2 * i], pz = f[2 * i + 1];
        if (px < x0) x0 = px;
        if (px > x1) x1 = px;
        if (pz < z0) z0 = pz;
        if (pz > z1) z1 = pz;
      }
      if (x1 < -H - bldR || x0 > H + bldR || z1 < -H - bldR || z0 > H + bldR) continue;

      for (int32_t i = 0; i < n; i++) {
        const int32_t k = (i + 1 == n) ? 0 : (i + 1);
        const float ax = f[2 * i], az = f[2 * i + 1];
        const float ex = f[2 * k] - ax, ez = f[2 * k + 1] - az;
        const float l2 = std::max(1e-6f, ex * ex + ez * ez);
        const float invL2 = 1.0f / l2;
        const int c0 = std::max(0, (int)std::floor((std::min(ax, ax + ex) - bldR + H) * invCell));
        const int c1 = std::min(N - 1, (int)std::ceil((std::max(ax, ax + ex) + bldR + H) * invCell));
        const int r0 = std::max(0, (int)std::floor((std::min(az, az + ez) - bldR + H) * invCell));
        const int r1 = std::min(N - 1, (int)std::ceil((std::max(az, az + ez) + bldR + H) * invCell));
        for (int j = r0; j <= r1; j++) {
          const float z = ((float)j + 0.5f) * cell - H - az;
          float* row = dist.data() + (size_t)j * (size_t)N;
          for (int q = c0; q <= c1; q++) {
            const float x = ((float)q + 0.5f) * cell - H - ax;
            const float t = std::min(1.0f, std::max(0.0f, (x * ex + z * ez) * invL2));
            const float dx = x - ex * t, dz = z - ez * t;
            const float d = std::sqrt(dx * dx + dz * dz);
            if (d < row[q]) row[q] = d;
          }
        }
      }
      const int sr0 = std::max(0, (int)std::floor((z0 + H) * invCell));
      const int sr1 = std::min(N - 1, (int)std::ceil((z1 + H) * invCell));
      for (int j = sr0; j <= sr1; j++) {
        const float z = ((float)j + 0.5f) * cell - H;
        xs.clear();
        for (int32_t i = 0, k = n - 1; i < n; k = i++) {
          const float zi = f[2 * i + 1], zk = f[2 * k + 1];
          if ((zi <= z && zk > z) || (zk <= z && zi > z)) {
            xs.push_back(f[2 * i] + ((z - zi) * (f[2 * k] - f[2 * i])) / (zk - zi));
          }
        }
        std::sort(xs.begin(), xs.end());
        float* row = dist.data() + (size_t)j * (size_t)N;
        for (size_t p = 0; p + 1 < xs.size(); p += 2) {
          const int a = std::max(0, (int)std::ceil((xs[p] + H) * invCell - 0.5f));
          const int b = std::min(N - 1, (int)std::floor((xs[p + 1] + H) * invCell - 0.5f));
          for (int q = a; q <= b; q++) row[q] = 0.0f;
        }
      }
    }
    const float invBldR = 255.0f / bldR;
    for (int j = 0; j < N; j++) {
      const float* row = dist.data() + (size_t)j * (size_t)N;
      uint8_t* dst = out.data() + (size_t)j * (size_t)texW * 4;
      for (int i = 0; i < N; i++) {
        dst[i * 4] = (uint8_t)std::lround(std::min(255.0f, std::max(0.0f, row[i] * invBldR)));
        dst[i * 4 + 3] = 255;
      }
    }
  }

  // 2) 보행자 광장 SDF (G 채널)
  if (plazaCount > 0) {
    std::vector<float> sdf(totalCells, -plazaR);
    std::vector<float> localDist;
    std::vector<uint8_t> localIn;
    for (int32_t pi = 0; pi < plazaCount; pi++) {
      int32_t n = 0;
      if (!readI32(in, len, off, n) || n < 0) return {};
      const size_t bytes = (size_t)n * 8;
      if (off + bytes > len) return {};
      const float* f = reinterpret_cast<const float*>(in + off);
      off += bytes;
      if (n < 3) continue;

      float x0 = 1e30f, x1 = -1e30f, z0 = 1e30f, z1 = -1e30f;
      for (int32_t i = 0; i < n; i++) {
        const float px = f[2 * i], pz = f[2 * i + 1];
        if (px < x0) x0 = px;
        if (px > x1) x1 = px;
        if (pz < z0) z0 = pz;
        if (pz > z1) z1 = pz;
      }
      if (x1 < -H - plazaR || x0 > H + plazaR || z1 < -H - plazaR || z0 > H + plazaR) continue;
      const int bc0 = std::max(0, (int)std::floor((x0 - plazaR + H) * invCell));
      const int bc1 = std::min(N - 1, (int)std::ceil((x1 + plazaR + H) * invCell));
      const int br0 = std::max(0, (int)std::floor((z0 - plazaR + H) * invCell));
      const int br1 = std::min(N - 1, (int)std::ceil((z1 + plazaR + H) * invCell));
      const int bw = bc1 - bc0 + 1, bh = br1 - br0 + 1;
      if (bw <= 0 || bh <= 0) continue;

      localDist.assign((size_t)bw * (size_t)bh, plazaR);
      localIn.assign((size_t)bw * (size_t)bh, 0);

      for (int32_t i = 0; i < n; i++) {
        const int32_t k = (i + 1 == n) ? 0 : (i + 1);
        const float ax = f[2 * i], az = f[2 * i + 1];
        const float ex = f[2 * k] - ax, ez = f[2 * k + 1] - az;
        const float invL2 = 1.0f / std::max(1e-6f, ex * ex + ez * ez);
        const int c0 = std::max(bc0, (int)std::floor((std::min(ax, ax + ex) - plazaR + H) * invCell));
        const int c1 = std::min(bc1, (int)std::ceil((std::max(ax, ax + ex) + plazaR + H) * invCell));
        const int r0 = std::max(br0, (int)std::floor((std::min(az, az + ez) - plazaR + H) * invCell));
        const int r1 = std::min(br1, (int)std::ceil((std::max(az, az + ez) + plazaR + H) * invCell));
        for (int j = r0; j <= r1; j++) {
          const float z = ((float)j + 0.5f) * cell - H - az;
          float* ldRow = localDist.data() + (size_t)(j - br0) * (size_t)bw;
          for (int q = c0; q <= c1; q++) {
            const float x = ((float)q + 0.5f) * cell - H - ax;
            const float t = std::min(1.0f, std::max(0.0f, (x * ex + z * ez) * invL2));
            const float dx = x - ex * t, dz = z - ez * t;
            const float d = std::sqrt(dx * dx + dz * dz);
            const int lq = q - bc0;
            if (d < ldRow[lq]) ldRow[lq] = d;
          }
        }
      }
      const int sr0 = std::max(br0, (int)std::floor((z0 + H) * invCell));
      const int sr1 = std::min(br1, (int)std::ceil((z1 + H) * invCell));
      for (int j = sr0; j <= sr1; j++) {
        const float z = ((float)j + 0.5f) * cell - H;
        xs.clear();
        for (int32_t i = 0, k = n - 1; i < n; k = i++) {
          const float zi = f[2 * i + 1], zk = f[2 * k + 1];
          if ((zi <= z && zk > z) || (zk <= z && zi > z)) {
            xs.push_back(f[2 * i] + ((z - zi) * (f[2 * k] - f[2 * i])) / (zk - zi));
          }
        }
        std::sort(xs.begin(), xs.end());
        uint8_t* liRow = localIn.data() + (size_t)(j - br0) * (size_t)bw;
        for (size_t p = 0; p + 1 < xs.size(); p += 2) {
          const int a = std::max(bc0, (int)std::ceil((xs[p] + H) * invCell - 0.5f));
          const int b = std::min(bc1, (int)std::floor((xs[p + 1] + H) * invCell - 0.5f));
          for (int q = a; q <= b; q++) liRow[q - bc0] = 1;
        }
      }
      for (int j = br0; j <= br1; j++) {
        const float* ldRow = localDist.data() + (size_t)(j - br0) * (size_t)bw;
        const uint8_t* liRow = localIn.data() + (size_t)(j - br0) * (size_t)bw;
        float* outRow = sdf.data() + (size_t)j * (size_t)N;
        for (int q = bc0; q <= bc1; q++) {
          const int lq = q - bc0;
          const float sVal = liRow[lq] ? ldRow[lq] : -ldRow[lq];
          if (sVal > outRow[q]) outRow[q] = sVal;
        }
      }
    }
    const float invPlazaR = 1.0f / plazaR;
    for (int j = 0; j < N; j++) {
      const float* row = sdf.data() + (size_t)j * (size_t)N;
      uint8_t* dst = out.data() + (size_t)j * (size_t)texW * 4;
      for (int i = 0; i < N; i++) {
        const float v = row[i];
        if (v <= -plazaR + 1e-3f) continue;
        const int enc = (int)std::lround(((v * invPlazaR) * 0.5f + 0.5f) * 255.0f);
        dst[i * 4 + 1] = (uint8_t)std::max(1, std::min(255, enc));
      }
    }
  }

  // 3) 독립 보행로 SDF (B 채널)
  if (footwayCount > 0) {
    std::vector<float> sdf(totalCells, -fwR);
    for (int32_t fi = 0; fi < footwayCount; fi++) {
      int32_t n = 0;
      float hw = 1.4f;
      if (!readI32(in, len, off, n) || n < 0 || !readF32(in, len, off, hw)) return {};
      const size_t bytes = (size_t)n * 8;
      if (off + bytes > len) return {};
      const float* pts = reinterpret_cast<const float*>(in + off);
      off += bytes;
      if (n < 2) continue;

      const float pad = hw + fwR;
      for (int32_t i = 1; i < n; i++) {
        const float ax = pts[2 * (i - 1)], az = pts[2 * (i - 1) + 1];
        const float bx = pts[2 * i], bz = pts[2 * i + 1];
        const float ex = bx - ax, ez = bz - az;
        const float l2 = ex * ex + ez * ez;
        if (l2 < 0.04f) continue;
        const float invL2 = 1.0f / l2;
        const int c0 = std::max(0, (int)std::floor((std::min(ax, bx) - pad + H) * invCell));
        const int c1 = std::min(N - 1, (int)std::ceil((std::max(ax, bx) + pad + H) * invCell));
        const int r0 = std::max(0, (int)std::floor((std::min(az, bz) - pad + H) * invCell));
        const int r1 = std::min(N - 1, (int)std::ceil((std::max(az, bz) + pad + H) * invCell));
        for (int j = r0; j <= r1; j++) {
          const float z = ((float)j + 0.5f) * cell - H - az;
          float* outRow = sdf.data() + (size_t)j * (size_t)N;
          for (int q = c0; q <= c1; q++) {
            const float x = ((float)q + 0.5f) * cell - H - ax;
            const float t = std::min(1.0f, std::max(0.0f, (x * ex + z * ez) * invL2));
            const float dx = x - ex * t, dz = z - ez * t;
            const float sVal = hw - std::sqrt(dx * dx + dz * dz);
            if (sVal > outRow[q]) outRow[q] = sVal;
          }
        }
      }
    }
    const float invFwR = 1.0f / fwR;
    for (int j = 0; j < N; j++) {
      const float* row = sdf.data() + (size_t)j * (size_t)N;
      uint8_t* dst = out.data() + (size_t)j * (size_t)texW * 4;
      for (int i = 0; i < N; i++) {
        const float v = row[i];
        if (v <= -fwR + 1e-3f) continue;
        const int enc = (int)std::lround(((v * invFwR) * 0.5f + 0.5f) * 255.0f);
        dst[i * 4 + 2] = (uint8_t)std::max(1, std::min(255, enc));
      }
    }
  }

  return out;
}

}  // namespace bake
