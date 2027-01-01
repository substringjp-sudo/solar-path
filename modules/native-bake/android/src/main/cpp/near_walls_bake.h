#pragma once
/**
 * near_walls_bake.h — 가까운 건물의 벽 · 지붕을 눈까지의 거리에 맞춰 잘게 나눔. JS 짝: src/utils/buildings/nearWalls.ts refineNearWalls(식 · 상수의 뜻은 거기).
 *
 * 입력(LE): u32 × 4 = 정점 수 n, 표시(1 모양 | 2 가까운 정밀), 자리표 수 m, 0 → f64 × 2 = 눈(동, 남 m)
 *   → u32 marks m → f32 positions 3n · normals 3n · groundPos 2n · wallCoords 4n · [styles n]
 * 출력: u32 × 2 = 정점 수 v, m → u32 marks m(다듬은 뒤의 자리) → f32 positions 3v · normals 3v · groundPos 2v · wallCoords 4v · styles v
 * 입력이 모자라면 빈 벡터. JS 와 바이트까지 같습니다.
 */
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>
#include "deck_ribbon_bake.h"

namespace bake {
namespace nearwalls {

static constexpr double H_STEP_RATIO = 0.14, H_STEP_MIN_M = 1.5, V_STEP_RATIO = 0.16, V_STEP_MIN_M = 2.5;
static constexpr double ROOF_STEP_RATIO = 0.18, ROOF_STEP_MIN_M = 3.0, WALL_TRI_RATIO = 0.14, WALL_TRI_MIN_M = 2.0;
static constexpr int ROOF_MAX_DEPTH = 3, WALL_TRI_MAX_DEPTH = 4;
static constexpr double EYE_MARGIN_M = 35, REFINE_RADIUS_M = 650, CELL_M = 3.2;

struct Pt { double x, y, z, u, v; };
struct Quad { size_t idx, k0, k1; double u0, u1, len, yMin, yMax, vMin, vMax; };

struct Refiner {
  const float *P, *N, *G, *W, *S;
  size_t nV;
  double eyeE, eyeS;
  bool nearDetail;
  std::vector<float> pos, nor, gnd, wall, sty;

  void push(double px, double py, double pz, const float* n, const float* g, double w0, double w1, double w2, double w3, float st) {
    const float p[3] = {(float)px, (float)py, (float)pz}, w[4] = {(float)w0, (float)w1, (float)w2, (float)w3};
    pos.insert(pos.end(), p, p + 3);
    nor.insert(nor.end(), n, n + 3);
    gnd.insert(gnd.end(), g, g + 2);
    wall.insert(wall.end(), w, w + 4);
    sty.push_back(st);
  }
  void copyBulk(size_t a, size_t b) {
    pos.insert(pos.end(), P + a * 3, P + b * 3);
    nor.insert(nor.end(), N + a * 3, N + b * 3);
    gnd.insert(gnd.end(), G + a * 2, G + b * 2);
    wall.insert(wall.end(), W + a * 4, W + b * 4);
    if (S) sty.insert(sty.end(), S + a, S + b); else sty.resize(sty.size() + (b - a), 0.f);
  }
  float styleAt(size_t k) const { return S ? S[k] : 0.f; }
  double effDist(double x, double z) const { return std::max(8.0, deck::hyp(x - eyeE, z - eyeS) - EYE_MARGIN_M); }

  /** 네모 벽이면 6, 아니면 3 */
  int wallRun(size_t i) const {
    const size_t j = i + 3;
    if (j + 2 >= nV || std::fabs((double)N[3 * j + 1]) > 0.5) return 3;
    if (std::fabs((double)N[3 * i] - N[3 * j]) + std::fabs((double)N[3 * i + 2] - N[3 * j + 2]) > 1e-3) return 3;
    if (G[2 * i] != G[2 * j] || G[2 * i + 1] != G[2 * j + 1]) return 3;
    double u0 = deck::INF, u1 = -deck::INF, v0 = deck::INF, v1 = -deck::INF;
    for (size_t k = i; k < i + 6; k++) {
      u0 = std::min(u0, (double)W[4 * k]); u1 = std::max(u1, (double)W[4 * k]);
      v0 = std::min(v0, (double)W[4 * k + 1]); v1 = std::max(v1, (double)W[4 * k + 1]);
    }
    int mask = 0;
    for (size_t k = i; k < i + 6; k++) {
      const int cu = W[4 * k] - u0 < 0.02 ? 0 : u1 - W[4 * k] < 0.02 ? 1 : -9, cv = W[4 * k + 1] - v0 < 0.02 ? 0 : v1 - W[4 * k + 1] < 0.02 ? 2 : -9;
      if (cu < 0 || cv < 0) return 3;
      mask |= 1 << (cu + cv);
    }
    return mask == 0xF ? 6 : 3;
  }

  bool split(const Pt& a, const Pt& b, const Pt& c, bool tall, double minM, double ratio) const {
    const double ab = tall ? deck::hyp(b.x - a.x, b.y - a.y, b.z - a.z) : deck::hyp(b.x - a.x, b.z - a.z);
    const double bc = tall ? deck::hyp(c.x - b.x, c.y - b.y, c.z - b.z) : deck::hyp(c.x - b.x, c.z - b.z);
    const double ca = tall ? deck::hyp(a.x - c.x, a.y - c.y, a.z - c.z) : deck::hyp(a.x - c.x, a.z - c.z);
    const double maxE = std::max({ab, bc, ca});
    if (!(maxE > minM)) return false;
    const double dMin = std::min({effDist(a.x, a.z), effDist(b.x, b.z), effDist(c.x, c.z), effDist((a.x + b.x + c.x) / 3, (a.z + b.z + c.z) / 3)});
    return maxE > std::max(minM, ratio * dMin);
  }

  /** 삼각형 하나(정점 i 의 법선 · 땅 · 모양). 지붕은 벽 좌표가 셋 다 같음 */
  void tri(const Pt& a, const Pt& b, const Pt& c, size_t i, bool roof, int depth) {
    if (depth < (roof ? ROOF_MAX_DEPTH : WALL_TRI_MAX_DEPTH) &&
        split(a, b, c, !roof, roof ? ROOF_STEP_MIN_M : WALL_TRI_MIN_M, roof ? ROOF_STEP_RATIO : WALL_TRI_RATIO)) {
      const bool win = !roof && W[4 * i + 2] > 0 && W[4 * i + 3] > 0 && a.u >= 0 && b.u >= 0 && c.u >= 0;
      const auto mid = [&](const Pt& p, const Pt& q) {
        return Pt{(p.x + q.x) * 0.5, (p.y + q.y) * 0.5, (p.z + q.z) * 0.5, win ? (p.u + q.u) * 0.5 : p.u, win ? (p.v + q.v) * 0.5 : p.v};
      };
      const Pt ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      tri(a, ab, ca, i, roof, depth + 1);
      tri(ab, b, bc, i, roof, depth + 1);
      tri(ca, bc, c, i, roof, depth + 1);
      tri(ab, bc, ca, i, roof, depth + 1);
      return;
    }
    for (const Pt* p : {&a, &b, &c}) push(p->x, p->y, p->z, N + 3 * i, G + 2 * i, p->u, p->v, W[4 * i + 2], W[4 * i + 3], styleAt(i));
  }

  Quad quadAt(size_t base) const {
    Quad q{base, base, base, 0, 0, 0, deck::INF, -deck::INF, deck::INF, -deck::INF};
    for (size_t k = base; k < base + 6; k++) {
      if (W[4 * k] < W[4 * q.k0]) q.k0 = k;
      if (W[4 * k] > W[4 * q.k1]) q.k1 = k;
      const double y = P[3 * k + 1], v = W[4 * k + 1];
      if (y < q.yMin) q.yMin = y;
      if (y > q.yMax) q.yMax = y;
      if (v < q.vMin) q.vMin = v;
      if (v > q.vMax) q.vMax = v;
    }
    q.u0 = W[4 * q.k0]; q.u1 = W[4 * q.k1]; q.len = q.u1 - q.u0;
    return q;
  }

  /** i 에서 시작하는 네모 벽과 이어진 같은 벽면을 한 번에. 다음 자리를 돌려줌 */
  size_t wallFace(size_t i, std::vector<Quad>& quads, std::vector<double>& cuts) {
    const Quad first = quadAt(i);
    const bool win = W[4 * i + 2] > 0 && W[4 * i + 3] > 0 && first.u0 >= 0;
    quads.assign(1, first);
    double groupU1 = first.u1;
    size_t next = i + 6;
    while (win && next + 5 < nV) {
      if (std::fabs((double)N[3 * next + 1]) > 0.5 || wallRun(next) != 6) break;
      if (G[2 * next] != G[2 * i] || G[2 * next + 1] != G[2 * i + 1]) break;
      if (std::fabs((double)N[3 * next] - N[3 * i]) + std::fabs((double)N[3 * next + 2] - N[3 * i + 2]) > 1e-3) break;
      if (styleAt(next) != styleAt(i) || std::fabs((double)W[4 * next + 3] - W[4 * i + 3]) > 1e-2) break;
      const Quad q = quadAt(next);
      if (q.u0 < 0 || W[4 * next + 2] <= 0 || std::fabs(q.u0 - groupU1) > 0.05) break;
      if (std::fabs(q.yMin - first.yMin) > 0.05 || std::fabs(q.yMax - first.yMax) > 0.05 ||
          std::fabs(q.vMin - first.vMin) > 0.05 || std::fabs(q.vMax - first.vMax) > 0.05) break;
      quads.push_back(q);
      groupU1 = q.u1;
      next += 6;
    }

    const double groupLen = groupU1 - first.u0;
    const double cols = nearDetail && win ? std::floor((groupLen + 0.05) / CELL_M) : 0;
    const bool snap = nearDetail && win && cols >= 1;
    const double du = snap ? first.u0 + (groupLen - cols * CELL_M) / 2 : 0;

    for (const Quad& q : quads) {
      const double ax = P[3 * q.k0], az = P[3 * q.k0 + 2], ex = P[3 * q.k1] - ax, ez = P[3 * q.k1 + 2] - az;
      cuts.assign(1, 0.0);
      if (q.len > H_STEP_MIN_M) {
        const auto at = [&](double t) { return std::max(H_STEP_MIN_M, H_STEP_RATIO * effDist(ax + ex * t, az + ez * t)); };
        for (double t = 0; t < 1;) {
          const double step = std::min(at(t), at(std::min(1.0, t + at(t) / q.len)));
          t = t + step / q.len > 1 - 0.35 * (step / q.len) ? 1 : t + step / q.len;
          cuts.push_back(t);
        }
      } else {
        cuts.push_back(1.0);
      }
      const double hSpan = q.yMax - q.yMin, vSpan = q.vMax - q.vMin;
      int strips = 1;
      if (hSpan > V_STEP_MIN_M) {
        const double d = std::min({effDist(ax, az), effDist(ax + ex, az + ez), effDist(ax + ex * 0.5, az + ez * 0.5)});
        const double step = std::max(V_STEP_MIN_M, V_STEP_RATIO * d);
        if (hSpan > step * 1.15) strips = (int)std::min(20.0, std::ceil(hSpan / step));
      }
      if (cuts.size() == 2 && strips == 1) {
        for (size_t k = q.idx; k < q.idx + 6; k++)
          push(P[3 * k], P[3 * k + 1], P[3 * k + 2], N + 3 * k, G + 2 * k, W[4 * k] - du, W[4 * k + 1], snap ? cols : W[4 * k + 2], W[4 * k + 3], styleAt(k));
        continue;
      }
      const double yMid = q.yMin + hSpan * 0.5;
      for (int r = 0; r < strips; r++) {
        const double s0 = (double)r / strips, s1 = (double)(r + 1) / strips;
        for (size_t c = 1; c < cuts.size(); c++) {
          for (size_t k = q.idx; k < q.idx + 6; k++) {
            const double t = W[4 * k] - q.u0 < 0.5 * q.len ? cuts[c - 1] : cuts[c], s = P[3 * k + 1] < yMid ? s0 : s1;
            push(ax + ex * t, q.yMin + hSpan * s, az + ez * t, N + 3 * k, G + 2 * k,
                 q.u0 + q.len * t - du, q.vMin + vSpan * s, snap ? cols : W[4 * k + 2], W[4 * k + 3], styleAt(k));
          }
        }
      }
    }
    return next;
  }

  void run(const std::vector<uint32_t>& marks, std::vector<uint32_t>& marksOut) {
    const size_t cap = nV + nV / 2;
    pos.reserve(cap * 3); nor.reserve(cap * 3); gnd.reserve(cap * 2); wall.reserve(cap * 4); sty.reserve(cap);
    std::vector<Quad> quads;
    std::vector<double> cuts;
    const auto away = [&](size_t i) {
      const double dx = G[2 * i] - eyeE, dz = G[2 * i + 1] - eyeS;
      return dx * dx + dz * dz > REFINE_RADIUS_M * REFINE_RADIUS_M;
    };
    size_t mk = 0;
    for (size_t i = 0; i + 2 < nV;) {
      while (mk < marks.size() && marks[mk] <= i) marksOut[mk++] = (uint32_t)sty.size();
      if (away(i)) {
        size_t end = i + 3;
        const size_t stop = mk < marks.size() ? marks[mk] : nV;
        while (end + 2 < nV && end < stop && away(end)) end += 3;
        copyBulk(i, end);
        i = end;
        continue;
      }
      const bool roof = std::fabs((double)N[3 * i + 1]) > 0.5;
      if (!roof && wallRun(i) == 6) { i = wallFace(i, quads, cuts); continue; }
      Pt p[3];
      for (size_t k = 0; k < 3; k++) {
        const size_t v = i + k, w = roof ? i : v;
        p[k] = {P[3 * v], P[3 * v + 1], P[3 * v + 2], W[4 * w], W[4 * w + 1]};
      }
      tri(p[0], p[1], p[2], i, roof, 0);
      i += 3;
    }
  }
};

}  // namespace nearwalls

static inline std::vector<uint8_t> refineNearWalls(const uint8_t* in, size_t len) {
  if (!in || len < 32 || (reinterpret_cast<uintptr_t>(in) & 3)) return {};
  uint32_t h[4];
  double eye[2];
  std::memcpy(h, in, 16);
  std::memcpy(eye, in + 16, 16);
  const size_t n = h[0], m = h[2];
  const bool styles = h[1] & 1;
  if (n < 3 || (uint64_t)len < 32 + (uint64_t)m * 4 + (uint64_t)n * (styles ? 13 : 12) * 4) return {};
  std::vector<uint32_t> marks(m), at(m, 0);
  if (m) std::memcpy(marks.data(), in + 32, m * 4);
  const float* f = reinterpret_cast<const float*>(in + 32 + m * 4);
  nearwalls::Refiner r{f, f + n * 3, f + n * 6, f + n * 8, styles ? f + n * 12 : nullptr, n, eye[0], eye[1], (h[1] & 2) != 0, {}, {}, {}, {}, {}};
  r.run(marks, at);
  const uint32_t head[2] = {(uint32_t)r.sty.size(), (uint32_t)m};
  std::vector<uint8_t> out(8 + m * 4 + r.sty.size() * 52);
  uint8_t* o = out.data();
  const auto put = [&](const void* p, size_t bytes) { if (bytes) std::memcpy(o, p, bytes); o += bytes; };
  put(head, 8);
  put(at.data(), m * 4);
  for (const auto* a : {&r.pos, &r.nor, &r.gnd, &r.wall, &r.sty}) put(a->data(), a->size() * 4);
  return out;
}

}  // namespace bake
