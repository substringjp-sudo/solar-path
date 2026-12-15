// C++17 변분 자료동화 커널(assimilation_bake.h) 단독 검증 테스트.
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>
#include "../android/src/main/cpp/assimilation_bake.h"

static void assertNear(const char* name, double actual, double expected, double tol) {
  if (std::fabs(actual - expected) > tol) {
    std::fprintf(stderr, "FAIL %s: actual=%.6f expected=%.6f tol=%.6f\n", name, actual, expected, tol);
    std::exit(1);
  }
  std::printf("PASS %s: %.6f (expected %.6f)\n", name, actual, expected);
}

int main() {
  // 1) 서울 야간 CLR(3660m) + 4.5km 중층 87% 보존 검증
  {
    const double scalars[6] = { 0.0, 14.8, 12.0, 8.0, 0.25, 0.25 };
    // 관측소 1개: 중심(0,0), dtH=0.3, lowPct=0, lowObsH=1.0, midPct=-1(관측불가), midObsH=0.0
    const double stations[7] = { 0.0, 0.0, 0.3, 0.0, 1.0, -1.0, 0.0 };
    // 고리 점 2개: 저층 중심(0km, 0.52), 중층 중심(0km, 0.87)
    const double ring[6] = {
      0.0, 0.0, 0.52,
      0.0, 0.0, 0.87,
    };
    double out[2] = { 0.0, 0.0 };
    int used = bake::assimilateMacroRingCpp(1, 1, 1, scalars, stations, ring, out);
    assertNear("seoul_used", (double)used, 1.0, 1e-6);
    assertNear("seoul_low_cleared", out[0], 0.125147, 1e-4);
    assertNear("seoul_mid_preserved", out[1], 0.87, 1e-6);
  }

  // 2) 풍상 이류 미래 예보(+2h 피크, +8h NWP 복귀) 검증
  {
    const double windU = 30.0, windV = 0.0; // 서풍 30 km/h -> 동쪽으로 이동
    const double k0 = bake::assim_detail::spdeSpaceTimeKernel(-60.0, 0.0, 0.0, windU, windV, bake::assim_detail::kLowParams);
    const double k2 = bake::assim_detail::spdeSpaceTimeKernel(-60.0, 0.0, 2.0, windU, windV, bake::assim_detail::kLowParams);
    const double k8 = bake::assim_detail::spdeSpaceTimeKernel(-60.0, 0.0, 8.0, windU, windV, bake::assim_detail::kLowParams);
    std::printf("Advection kernel: k(0h)=%.4f, k(+2h)=%.4f, k(+8h)=%.4f\n", k0, k2, k8);
    if (!(k2 > k0 && k8 == 0.0)) {
      std::fprintf(stderr, "FAIL advection peak ordering\n");
      return 1;
    }
    std::printf("PASS advection peak ordering\n");
  }

  // 3) Huber-IRLS 이상치 견제 (3 CLR + 1 OVC vs NWP 5%)
  {
    const double scalars[6] = { 5.0, 0.0, 5.0, 0.0, 0.25, 0.25 };
    const double stations[4 * 7] = {
       5.0,  0.0, 0.1,   0.0, 1.0, -1.0, 0.0,
      -5.0,  0.0, 0.1,   0.0, 1.0, -1.0, 0.0,
       0.0,  5.0, 0.1,   0.0, 1.0, -1.0, 0.0,
       0.0, -5.0, 0.1, 100.0, 1.0, -1.0, 0.0,
    };
    const double ring[3] = { 0.0, 0.0, 0.05 };
    double out[1] = { 0.0 };
    int used = bake::assimilateMacroRingCpp(1, 0, 4, scalars, stations, ring, out);
    assertNear("huber_used", (double)used, 4.0, 1e-6);
    if (!(out[0] < 0.05)) {
      std::fprintf(stderr, "FAIL huber outlier suppression: out=%.4f\n", out[0]);
      return 1;
    }
    std::printf("PASS huber outlier suppression: %.4f (< 0.05)\n", out[0]);
  }

  std::printf("ALL ASSIMILATION C++ TESTS PASSED\n");
  return 0;
}
