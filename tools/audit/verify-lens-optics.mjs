#!/usr/bin/env node
/**
 * verify-lens-optics.mjs — #13 가상 렌즈 단일 물리 광학 모델 기준 장면 회귀 시험.
 *
 * 실행: node --experimental-strip-types tools/audit/verify-lens-optics.mjs
 *
 * 검증 축:
 *  1) 기준 장면 5종(13mm 초광각 · 24mm 광각 · 50mm f/1.4 · 135mm 망원 · 40mm 아나모픽) 물리 일관성
 *  2) 센서 크기(FF > APS-C > MFT > 1/1.28") 동일 환산 화각·조리개에서 착란원(CoC) ∝ 1/cropFactor 불변식
 *  3) Brown-Conrady 방사 왜곡 중심 불변 · 경계 [0,1] 안전 · 배럴/무왜곡/핀쿠션 단조성
 *  4) 자연 cos⁴(θ) + 개방 조리개 기계적 비네팅 단조성 및 아나모픽 타원 비대칭
 *  5) 조리개 회절 선스타(조일수록 강함, 짝수/홀수 날 광선 수) & 노출 삼각형 EV100/exposureScale 상호성
 */
import assert from 'node:assert/strict';
import {
  APSC_SENSOR,
  FULL_FRAME_35MM,
  MFT_SENSOR,
  PHONE_MAIN_SENSOR,
  applyRadialDistortionUv,
  computeDiffractionFlareFactors,
  computeExposureDeltaEv,
  computeExposureEv100,
  computeExposureScale,
  computeLensOpticsProfile,
  computeThinLensCoc,
  evalVignetteGain,
  focalLengthFromIntrinsics,
  sensorCropFactor,
} from '../../src/utils/photo/algorithms/lensOpticsModel.ts';

const near = (a, b, eps = 1e-6, label = '') => {
  assert.ok(Math.abs(a - b) <= eps, `${label}: expected ${a} ≈ ${b} (eps=${eps})`);
};

// ── 1. 기준 장면 5종 프로파일 일관성 ─────────────────────────────────────────
const uw13 = computeLensOpticsProfile({ focalMm35: 13, apertureF: 2.2, focusDistM: 15, sunstarBlades: 8 });
const main24 = computeLensOpticsProfile({ focalMm35: 24, apertureF: 1.8, focusDistM: 15, sunstarBlades: 8 });
const fast50 = computeLensOpticsProfile({ focalMm35: 50, apertureF: 1.4, focusDistM: 15, sunstarBlades: 8 });
const tele135 = computeLensOpticsProfile({ focalMm35: 135, apertureF: 2.8, focusDistM: 15, sunstarBlades: 8 });
const tele135Stopped = computeLensOpticsProfile({ focalMm35: 135, apertureF: 11, focusDistM: 15, sunstarBlades: 7 });
const ana40 = computeLensOpticsProfile({ focalMm35: 40, apertureF: 2.0, focusDistM: 15, anamorphic: true });

// 1-a) 방사 왜곡 부호 & 단조성: 초광각 배럴(k1<0) < 광각 < 표준(~0) < 망원 핀쿠션(k1>0)
assert.ok(uw13.distortion.k1 < -0.04, `13mm barrel k1=${uw13.distortion.k1}`);
assert.ok(main24.distortion.k1 < 0 && main24.distortion.k1 > uw13.distortion.k1, '24mm milder barrel than 13mm');
assert.ok(Math.abs(fast50.distortion.k1) < 0.006, `50mm near-rectilinear k1=${fast50.distortion.k1}`);
assert.ok(tele135.distortion.k1 > 0.01, `135mm pincushion k1=${tele135.distortion.k1}`);
assert.ok(ana40.distortion.k1 < -0.015, `anamorphic barrel k1=${ana40.distortion.k1}`);

// 1-b) 자연 cos⁴ + 기계적 비네팅: 13mm 코너 광량 < 135mm 코너 광량, f/11 코너 광량 > f/2.8 코너 광량
assert.ok(uw13.vignetting.cornerGain < main24.vignetting.cornerGain, '13mm vignettes more than 24mm');
assert.ok(tele135Stopped.vignetting.cornerGain > tele135.vignetting.cornerGain, 'stopping down reduces mechanical vignetting');
assert.ok(fast50.vignetting.mechStrength > tele135Stopped.vignetting.mechStrength, 'f/1.4 has stronger mech vignetting than f/11');

// 1-c) 박막 렌즈 CoC: 같은 초점거리 15m 기준, 망원 135mm f/2.8 무한원 CoC > 50mm f/1.4 > 13mm f/2.2
assert.ok(tele135.infinityCoc.signedCocNorm > fast50.infinityCoc.signedCocNorm, '135mm f/2.8 infinity CoC > 50mm f/1.4');
assert.ok(fast50.infinityCoc.signedCocNorm > uw13.infinityCoc.signedCocNorm, '50mm f/1.4 infinity CoC > 13mm f/2.2');
// 조리개를 f/2.8 -> f/11로 조이면 CoC는 정확히 2.8/11 배로 축소
near(
  tele135Stopped.infinityCoc.signedCocNorm / tele135.infinityCoc.signedCocNorm,
  2.8 / 11,
  1e-5,
  'CoC inverse proportional to aperture N',
);

// 1-d) 전경(d < s)은 음수 CoC, 초점면(d == s)은 0, 배경(d > s)은 양수 CoC
const fgCoc = computeThinLensCoc({ focalMm: 50, apertureF: 1.4, focusDistM: 10, subjectDistM: 5 });
const inCoc = computeThinLensCoc({ focalMm: 50, apertureF: 1.4, focusDistM: 10, subjectDistM: 10 });
const bgCoc = computeThinLensCoc({ focalMm: 50, apertureF: 1.4, focusDistM: 10, subjectDistM: 40 });
assert.ok(fgCoc.signedCocNorm < 0, 'foreground CoC must be negative');
near(inCoc.signedCocNorm, 0, 1e-12, 'in-focus CoC must be zero');
assert.ok(bgCoc.signedCocNorm > 0, 'background CoC must be positive');

// ── 2. 센서 크기 불변식 (동일 35mm 환산 50mm, f/2.0, s=10m) ──────────────────
const sensors = [FULL_FRAME_35MM, APSC_SENSOR, MFT_SENSOR, PHONE_MAIN_SENSOR];
const cocBySensor = sensors.map(sensor => {
  const p = computeLensOpticsProfile({ focalMm35: 50, apertureF: 2.0, sensor, focusDistM: 10 });
  return { label: sensor.label, crop: sensorCropFactor(sensor), coc: p.infinityCoc.signedCocNorm };
});
for (let i = 1; i < cocBySensor.length; i++) {
  assert.ok(
    cocBySensor[i - 1].coc > cocBySensor[i].coc,
    `larger sensor must have larger CoC: ${cocBySensor[i - 1].label} > ${cocBySensor[i].label}`,
  );
  // 원거리(s >> f)에서 정규화 CoC 비율 ≈ cropFactor 역비 (약간의 센서 종횡비 차이 허용 15%)
  const ratio = cocBySensor[0].coc / cocBySensor[i].coc;
  const expected = cocBySensor[i].crop;
  assert.ok(Math.abs(ratio - expected) / expected < 0.15, `CoC ratio ${ratio.toFixed(2)} vs crop ${expected.toFixed(2)}`);
}

// ── 3. Brown-Conrady UV 중심 불변 & 경계 안전 ────────────────────────────────
for (const profile of [uw13, main24, fast50, tele135, ana40]) {
  const [cu, cv] = applyRadialDistortionUv(0.5, 0.5, 1.5, profile.distortion);
  near(cu, 0.5, 1e-12, 'distortion center u');
  near(cv, 0.5, 1e-12, 'distortion center v');
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.25, 0.75]]) {
    const [du, dv] = applyRadialDistortionUv(u, v, 1.5, profile.distortion);
    assert.ok(du >= 0 && du <= 1 && dv >= 0 && dv <= 1, `UV out of bounds (${du}, ${dv})`);
  }
}

// ── 4. 비네팅 중심=1.0 & 아나모픽 세로 비대칭 ───────────────────────────────
near(evalVignetteGain(0.5, 0.5, 1.5, uw13.vignetting), 1.0, 1e-12, 'center vignette gain = 1');
const anaTop = evalVignetteGain(0.5, 0.05, 1.0, ana40.vignetting);
const anaSide = evalVignetteGain(0.05, 0.5, 1.0, ana40.vignetting);
assert.ok(anaTop < anaSide, `anamorphic vertical vignette (${anaTop.toFixed(3)}) < horizontal (${anaSide.toFixed(3)})`);

// ── 5. 회절 선스타(조리개·날 수) & 노출 삼각형 상호성 ────────────────────────
const diffWide = computeDiffractionFlareFactors(50, 1.4, 8);
const diffStop = computeDiffractionFlareFactors(50, 11, 7);
assert.equal(diffWide.rayCount, 8, 'even blades -> same ray count');
assert.equal(diffStop.rayCount, 14, 'odd blades -> 2x ray count');
assert.ok(diffStop.sunstarApertureGain > diffWide.sunstarApertureGain * 2, 'stopped-down sunstar >> wide-open');
assert.ok(diffWide.veilingFlareGain > diffStop.veilingFlareGain, 'wide-open veiling flare > stopped-down');

const refExp = { apertureF: 2.0, shutterS: 1 / 100, iso: 100 };
const recipIso = { apertureF: 2.0, shutterS: 1 / 200, iso: 200 };
const recipAperture = { apertureF: 2.0 * Math.SQRT2, shutterS: 1 / 50, iso: 100 };
near(computeExposureEv100(refExp), computeExposureEv100(recipIso), 1e-9, 'ISO-shutter reciprocity');
near(computeExposureEv100(refExp), computeExposureEv100(recipAperture), 1e-9, 'aperture-shutter reciprocity');
near(computeExposureDeltaEv(recipIso, refExp), 0, 1e-9, 'reciprocity deltaEV = 0');
near(computeExposureScale(recipAperture, refExp, 0), 1.0, 1e-9, 'reciprocity exposureScale = 1');
near(computeExposureScale({ apertureF: 2.0 * Math.SQRT2, shutterS: 1 / 100, iso: 100 }, refExp, 0), 0.5, 1e-9, '-1 stop aperture -> 0.5x');
near(computeExposureScale(refExp, refExp, 1.0), 2.0, 1e-9, '+1 EV bias -> 2.0x');

// ── 6. Intrinsics ↔ 35mm 환산 초점거리 왕복 일관성 ──────────────────────────
// 36mm 풀프레임 50mm 렌즈: 긴 변 1500px → fx = (50 / 36) * 1500 = 2083.333px
const fLand = focalLengthFromIntrinsics({ width: 1500, height: 1000, fx: (50 / 36) * 1500, fy: (50 / 36) * 1500 });
const fPort = focalLengthFromIntrinsics({ width: 1000, height: 1500, fx: (50 / 36) * 1500, fy: (50 / 36) * 1500 });
near(fLand.focalMm35, 50, 1e-4, 'landscape 50mm recovery');
near(fPort.focalMm35, 50, 1e-4, 'portrait 50mm recovery');

console.log(
  `ALL LENS OPTICS REGRESSION CHECKS PASSED (13mm k1=${uw13.distortion.k1.toFixed(4)}, 50mm f/1.4 corner=${fast50.vignetting.cornerGain.toFixed(3)}, 135mm f/2.8 infCoC=${tele135.infinityCoc.signedCocNorm.toFixed(5)})`,
);
