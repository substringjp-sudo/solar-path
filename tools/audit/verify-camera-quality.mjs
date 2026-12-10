/**
 * verify-camera-quality.mjs — Phase 4 #14 실제 카메라 결과 퀄리티 고도화 회귀 검증.
 *
 * 검증 항목:
 *  1) 장면별 프로파일 분화 (daylight_hdr / sunset_hdr / night_handheld / astro_tracked / astro_trails)
 *     - astro_trails는 별 궤적 보존을 위해 mfnrSigmaClip === 0, astro_tracked는 위성/핫픽셀 거부를 위해 > 0
 *     - 고ISO / 야간일수록 chromaDenoiseStrength 및 recommendedBurstFrames 증가
 *     - Bortle 광해 등급이 높을수록 subtractBlackPercentile 증가
 *  2) MFNR 로버스트 융합:
 *     - 가우시안 노이즈 스택(N=9)의 표준편차가 단일 프레임 대비 1/sqrt(N) 수준으로 감소
 *     - 핫픽셀·위성 궤적(단일 프레임 극단 아웃라이어)이 단순 평균 대비 강하게 억제됨
 *     - 온라인 단일 패스 가중치(evaluateOnlineMfnrWeight)가 정상 프레임=1.0, 극단 아웃라이어<<0.25 반환
 *  3) 색상 보존형 HDR 톤매핑(toneMapScalarHdr / toneMapHdrColorPreserving):
 *     - 단조 증가 및 [0, 1] 유계 보장
 *     - 1.0 초과 HDR 하이라이트(>2.0)가 부드럽게 압축되며 색조(R:G:B 순서/비율)가 왜곡되지 않음
 *     - shadowLift 적용 시 암부 계조가 들려 올라오되 0 입력은 정확히 0 유지
 */
import assert from 'node:assert/strict';
import {
  resolveCameraQualityProfile,
  evaluateOnlineMfnrWeight,
  fuseMfnrPixelStack,
  toneMapScalarHdr,
  toneMapHdrColorPreserving,
} from '../../src/utils/photo/algorithms/cameraQualityProfiles.ts';

// 1. 장면별 프로파일 분화 검증
const pDay = resolveCameraQualityProfile({ mode: 'photo', sunAltDeg: 35, iso: 100 });
const pSunset = resolveCameraQualityProfile({ mode: 'sunset_bracket', sunAltDeg: 2, iso: 200 });
const pNight = resolveCameraQualityProfile({ mode: 'photo', sunAltDeg: -14, iso: 1600 });
const pTrackedDark = resolveCameraQualityProfile({ mode: 'astro_tracked', sunAltDeg: -20, iso: 1600, bortleClass: 2 });
const pTrackedCity = resolveCameraQualityProfile({ mode: 'astro_tracked', sunAltDeg: -20, iso: 3200, bortleClass: 8 });
const pTrails = resolveCameraQualityProfile({ mode: 'astro_trails', sunAltDeg: -20, iso: 1600, bortleClass: 5 });

assert.equal(pDay.id, 'daylight_hdr');
assert.equal(pSunset.id, 'sunset_hdr');
assert.equal(pNight.id, 'night_handheld');
assert.equal(pTrackedDark.id, 'astro_tracked');
assert.equal(pTrails.id, 'astro_trails');

assert.ok(pTrackedDark.mfnrSigmaClip > 1.5, 'astro_tracked must enable MFNR sigma clipping');
assert.equal(pTrails.mfnrSigmaClip, 0, 'astro_trails must disable MFNR clipping to preserve star trails');
assert.ok(pNight.recommendedBurstFrames >= 3, 'night_handheld must recommend >= 3 burst frames');
assert.equal(pDay.recommendedBurstFrames, 1, 'daylight should remain single-shot');
assert.ok(pNight.chromaDenoiseStrength > pDay.chromaDenoiseStrength * 2, 'night chroma denoise > daylight');
assert.ok(pTrackedCity.subtractBlackPercentile > pTrackedDark.subtractBlackPercentile, 'higher Bortle needs higher sky floor percentile');
assert.ok(pSunset.highlightRolloff > pTrackedDark.highlightRolloff, 'sunset HDR needs stronger highlight roll-off');

// 2. MFNR 노이즈 감소 & 아웃라이어(위성·핫픽셀) 거부 검증
// 결정적 PRNG(LCG)로 가우시안 근사 노이즈(Box-Muller) 생성
let seed = 1234567;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return (seed + 0.5) / 4294967296;
};
const randn = () => Math.sqrt(-2 * Math.log(rand())) * Math.cos(2 * Math.PI * rand());

const N = 9;
const TRIALS = 400;
const trueVal = 0.22;
const noiseStd = 0.045;
let singleSqErr = 0;
let mfnrSqErr = 0;

for (let t = 0; t < TRIALS; t++) {
  const stack = [];
  for (let i = 0; i < N; i++) {
    const v = Math.max(0, trueVal + randn() * noiseStd);
    stack.push([v, v, v]);
  }
  singleSqErr += (stack[0][0] - trueVal) ** 2;
  const fused = fuseMfnrPixelStack(stack, 2.6);
  mfnrSqErr += (fused.r - trueVal) ** 2;
}
const rmsSingle = Math.sqrt(singleSqErr / TRIALS);
const rmsMfnr = Math.sqrt(mfnrSqErr / TRIALS);
assert.ok(rmsMfnr < rmsSingle * 0.45, `MFNR should reduce noise near 1/sqrt(9)=0.333 (got ${(rmsMfnr / rmsSingle).toFixed(3)})`);

// 위성/핫픽셀 아웃라이어 1프레임 주입 테스트
const cleanBg = [0.06, 0.07, 0.09];
const outlierStack = [
  cleanBg, cleanBg, cleanBg, cleanBg,
  [0.95, 0.95, 0.95], // 위성/핫픽셀 스파이크
  cleanBg, cleanBg, cleanBg, cleanBg,
];
const naiveMeanR = outlierStack.reduce((s, p) => s + p[0], 0) / outlierStack.length;
const mfnrOut = fuseMfnrPixelStack(outlierStack, 2.6);
assert.equal(mfnrOut.rejectedCount, 1, 'should detect the single outlier frame');
assert.ok(Math.abs(mfnrOut.r - cleanBg[0]) < Math.abs(naiveMeanR - cleanBg[0]) * 0.25, 'MFNR must strongly suppress outlier compared to naive mean');

// 온라인 단일 패스 가중치(AstroStackAccumulator.kt 수식 일치)
const wNormal = evaluateOnlineMfnrWeight(0.08, 0.07, 0.0004, 4.0, 2.6);
const wSpike = evaluateOnlineMfnrWeight(0.92, 0.07, 0.0004, 4.0, 2.6);
assert.equal(wNormal, 1.0, 'normal pixel should receive weight 1.0');
assert.ok(wSpike < 0.05, `spike pixel should be heavily downweighted (got ${wSpike})`);

// 3. HDR 톤매핑 단조성 · 하이라이트 롤오프 · 별/노을 색조 보존 검증
let prevY = -1;
for (let x = 0; x <= 4.0; x += 0.05) {
  const y = toneMapScalarHdr(x, 3.0, 0.7, 0.2);
  assert.ok(y >= 0 && y <= 1, `output out of bounds at x=${x}: ${y}`);
  assert.ok(y + 1e-9 >= prevY, `non-monotonic at x=${x}: ${y} < ${prevY}`);
  prevY = y;
}
assert.equal(toneMapScalarHdr(0, 10.0, 0.5, 0.3), 0, 'black input 0 must stay 0');
assert.ok(
  toneMapScalarHdr(0.05, 3.0, 0.5, 0.28) > toneMapScalarHdr(0.05, 3.0, 0.5, 0.0),
  'shadowLift must lift dark tones',
);

// 오렌지빛 별/노을 하이라이트(R > G > B, HDR peak=1.8)의 색조 보존 확인
const [rH, gH, bH] = toneMapHdrColorPreserving(1.8, 0.85, 0.25, {
  stretchGain: 1.0,
  asinhStrength: 3.0,
  highlightRolloff: 0.72,
  shadowLift: 0.15,
  starColorPreserve: 0.88,
});
assert.ok(rH > gH && gH > bH, `must preserve warm hue ordering R>G>B (got ${rH.toFixed(3)}, ${gH.toFixed(3)}, ${bH.toFixed(3)})`);
assert.ok(rH <= 1.0 && rH > 0.75, 'highlight should compress smoothly below 1.0');

console.log('ALL CAMERA QUALITY REGRESSION CHECKS PASSED', {
  noiseRatioN9: Number((rmsMfnr / rmsSingle).toFixed(3)),
  outlierNaiveErr: Number(Math.abs(naiveMeanR - cleanBg[0]).toFixed(4)),
  outlierMfnrErr: Number(Math.abs(mfnrOut.r - cleanBg[0]).toFixed(4)),
  onlineSpikeWeight: Number(wSpike.toFixed(4)),
  hdrWarmRgb: [Number(rH.toFixed(3)), Number(gH.toFixed(3)), Number(bH.toFixed(3))],
});
