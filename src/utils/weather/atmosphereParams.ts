/** atmosphere.ts 분할 조각 — 같은 모양으로 atmosphere.ts 가 다시 내보냅니다. */
import { aerosolBeta, type RGB } from './sunsetPhysics';
import { EARTH_RADIUS_KM } from '../earth';
import { getTuning } from './skyTuning';


/**
 * 앱 오존 배율(display-path-design §23): 지금 Bruneton 기본(300 DU)을 그대로 쓰면 해가 낮을 때 해 곁 하늘이 사진보다 진하게 파랗다.
 * .75 면 노을 ③(28–36°÷3–8°) 0.50→0.44 로 합격선 여유가 생기고 박명 천정 색(자주·청보라)은 대부분 유지(.5 는 갈색으로 탁해짐).
 * 해석식(위도별 DU) · 분광 LUT(spectralAtmosphere) · 3파장 기본(AtmosphereParameters)이 모두 이 값을 곱해 같은 오존을 본다.
 */
export const OZONE_APP_SCALE = 0.75;

// ── 물리 상수 (TS·GLSL 공용) ───────────────────────────────────────────────
/** 대표 파장 (nm) — sunsetPhysics와 동일 */
export const LAMBDA_RGB: [number, number, number] = [650, 550, 450];
/** 해수면 천정 방향 550nm Rayleigh 광학두께 */
export const TAU_R_550 = 0.0972;
/** Rayleigh 파장 지수 (이론값 4, 실측 보정 4.05) */
export const TAU_R_EXP = 4.05;
/**
 * 오존 Chappuis 흡수 계수 (R/G/B, 300DU 연직 기준).
 *
 * **밴드 적분값입니다. 단일 파장 샘플이 아닙니다.**
 *
 * Why: 이전에는 LAMBDA_RGB(650/550/450nm)에서 σ를 한 점씩 읽어
 * [0.024, 0.034, 0.003]을 썼습니다. 그런데 Chappuis 대역의 정점은 **602nm** —
 * sRGB 적색 채널 한가운데입니다. 650nm는 정점에서 이미 40% 내려온 자락이라,
 * 한 점 샘플링은 적색 흡수를 절반 가까이 과소평가합니다.
 *
 * 그 결과가 τ_R(0.024) < τ_G(0.034) 이었고, 박명에 오존 경로가 20~40배로
 * 늘어나면 **녹색만 깎이고 적·청이 남아 하늘이 자홍색**이 됐습니다.
 * 실제 박명 하늘은 파랗습니다 — 오존이 녹색만이 아니라 500~700nm **전체**를
 * 걷어내고 청색만 남기기 때문입니다.
 *
 * 여기 값은 σ(λ)를 CIE 등색함수(Wyman et al. 2013 해석 근사) × D65 × sRGB
 * 변환에 걸어 적분한 **채널 유효 τ**입니다. slant 배수 1~50에서 거의 일정합니다
 * (τ_R 0.041→0.047, τ_G 0.0237→0.0231). 박명 대표 배수 20에서의 값을 씁니다.
 * 유도 스크립트는 `tools/shader-preview/derive-ozone-tau.js`, 배경은
 * docs/TWILIGHT.md §5.
 *
 * 청색만 예외입니다. 적분값은 0.0000 부근으로 나오는데, 그 대역에서는
 * XYZ→sRGB 변환의 음의 로브가 결과를 지배해 신뢰할 수 없습니다. 청색은
 * 흡수가 원래 미미하므로 단일파장(450nm, σ≈0.17e-21) 값을 그대로 씁니다.
 */
export const OZONE_TAU: [number, number, number] = [0.043, 0.0233, 0.0014];
/** Mie 위상함수 비대칭 인자 (에어로졸: 전방산란 우세) */
export const MIE_G = 0.80;
/** 구름 물방울 위상함수 비대칭 인자 (강한 전방산란) */
export const CLOUD_G = 0.85;

/** 산란 이득 — 물리량을 화면 밝기로 옮기는 노출 상수 (아트 디렉션 지점) */
export const RAYLEIGH_GAIN = 1.0;
export const MIE_GAIN = 1.0;
/** 최종 노출 (물리 복사휘도 → 화면 밝기) */
export const SKY_EXPOSURE = 22.0;

// 표시 노출·채도·대비·눈 순응은 **skyTuning.ts 가 유일한 출처**입니다.
//
// 여기에 `DISPLAY_SATURATION` 이 있었는데 아무도 import 하지 않는 죽은
// 상수였습니다. 나중에 훑어 보니 **같은 부류가 넷 더** 있었습니다 —
// `DISPLAY_EXPOSURE`(0.62) · `ADAPT_MAX`(16.0) · `ADAPT_START_ALT`(6.0) ·
// `ADAPT_END_ALT`(-14.0). 값이 그때는 DEFAULT_TUNING 과 정확히 같았지만
// **아무것도 둘을 묶어 두지 않았습니다.** 실제로 화면에 나가는 값은 GLSL
// uniform(`DISP_EXPO`·`ADAPT_MAX`·`ADAPT_HI`·`ADAPT_LO`)이고 그 값은
// `t.displayExposure` 등에서 옵니다.
//
// ⚠ `ADAPT_MAX` 는 **쓰이는 것처럼 보였습니다** — GLSL 원문에 같은 이름의
//   uniform 이 있어 이름 검색에 걸렸기 때문입니다. 조율 화면에서 값을 바꿔도
//   TS 상수는 그대로이니, 둘이 다르다는 것을 알아차릴 방법이 없었습니다.
//   전부 지웠습니다.

// 같은 값을 두 곳에 적어 두지 않습니다.

/**
 * 박명 시 오존층 접선 통과 배율.
 *
 * Why: 태양이 지평선 아래면 햇빛이 오존층(약 22km)을 거의 접선 방향으로
 * 길게 통과합니다. Chappuis 대역이 주황~적색을 걷어내기 때문에 살아남는 빛이
 * 푸르게 되고, 이것이 박명 상공이 짙은 파랑으로 남는 이유입니다.
 * 기하 공식만으로는 이 경로 증가가 표현되지 않아 별도 항을 둡니다.
 *
 * 값이 0.55 → 0.30으로 내려온 이유: 예전 배율은 **틀린 τ에 맞춰** 튜닝된
 * 값이었습니다. τ_R을 밴드 적분값으로 고치자 같은 경로 길이가 적색을 3배 더
 * 먹어 태양 -4°에서 R 채널이 0으로 눌렸습니다. 경로 자체를 현실적인 범위
 * (태양 -4°에서 slant 배수 26 안팎)로 되돌립니다.
 */
/**
 * 박명 지평선(태양 방향)을 다중산란의 등방적 색 대신 얼마나 "잔광"(따뜻한
 * 색) 쪽으로 기울일지 (0~1). 실측·사진·docs/TWILIGHT.md 5-E/5-G 근거는
 * `skyRadiance`의 `twilightWarmMix` 주석 참고.
 */
export const TWILIGHT_WARM_MIX = 1.0;
export const OZONE_TWILIGHT_MAX = 2.4;

/**
 * 다중산란 성분에 박명 오존 경로를 얼마나 걸 것인가 (0~1).
 *
 * Why: MS_AIRMASS_FRACTION과 **같은 이유**입니다. 단일산란은 태양광이 산란점까지
 * 오는 실제 경로로 감쇠해야 하지만, 다중산란으로 들어오는 빛은 하늘 전역에서
 * 오고 그 상당 부분은 오존층(22km)보다 위에서 튕겨 온 빛이라 접선 경로를
 * 통째로 겪지 않습니다.
 *
 * 이 항이 없으면(=1.0) 태양 -8°에서 지평선 띠가 **초록**이 됩니다. 그 고도에서는
 * sunLit 0.008 : sunLitMS 0.225 로 다중산란이 거의 전부인데, 거기에 접선 오존
 * 경로를 그대로 걸면 적색만 남김없이 걷혀 녹색이 남기 때문입니다.
 * 실제 심박명의 서쪽 하늘은 탁한 주황~황토색입니다.
 */
export const MS_OZONE_TWILIGHT_FRACTION = 0.4;

/**
 * 지평선 아래 감광.
 *
 * Why: 스카이돔은 구 전체라 지평선 아래에도 하늘색이 칠해집니다. 그대로 두면
 * 화면 하단이 형광색 단색 벽이 되어 가장 먼저 눈에 거슬립니다. 실제로 그 방향을
 * 보면 하늘이 아니라 지면과 지면 부근 연무를 보게 되므로, 더 어둡고 채도가
 * 낮은 색으로 부드럽게 깔아줍니다. (지형 링이 덮지 못하는 틈도 이걸로 메워집니다)
 */
export const GROUND_DARKEN: RGB = { r: 0.20, g: 0.185, b: 0.175 };
export const GROUND_FADE_DEG = 5.5;

/** 대기광이 완전히 사라지는 태양 고도 (천문박명) */
export const TWILIGHT_END_DEG = -16.0;
/** 밤하늘 바닥 색 (별빛 + 대기광, linear) */
export const NIGHT_SKY: RGB = { r: 0.0008, g: 0.0011, b: 0.0026 };

/**
 * 유효 산란 고도 — 시선 고도에 따른 대기 척도고도(scale height) 배수.
 *
 * Why: 하늘 전체에 태양 대기질량 하나를 쓰면, 해가 지평선에 걸렸을 때 천정까지
 * 빨갛게 물듭니다. 실제로는 시선 방향마다 산란이 일어나는 대표 고도가 다릅니다.
 *  - 지평선을 보면 관측자 근처의 짙은 저고도 대기를 봅니다 → 햇빛이 두꺼운 대기를
 *    통과해 와서 붉습니다.
 *  - 천정을 보면 머리 위 기둥의 고고도를 봅니다 → 그 높이의 공기를 비추는 햇빛은
 *    훨씬 얇은 대기만 지나므로 파랑이 살아남습니다.
 * 이것이 일몰에 지평선만 붉고 천정은 푸르게 남는 이유(박명 아치)입니다.
 */
export const SCATTER_HEIGHT_HORIZON = 0.15;

/**
 * 투과율 계산에 쓸 태양 고도의 하한.
 *
 * Why: 태양이 지평선 아래로 가면 Kasten-Young 대기질량이 포화되어 투과율이
 * 0으로 떨어집니다. 하지만 박명은 **상층 대기가 아직 햇빛을 받아** 생기는
 * 현상이라 색은 남아 있어야 합니다. 색은 이 하한에서 고정하고, 밝기만
 * `earthShadowLit`으로 줄입니다.
 *
 * **왜 -1이 아니라 0인가** (일몰 직후 급격한 암전 수정):
 * Kasten-Young은 지표 관측자용 식이라 0° 부근에서 폭발합니다 —
 * 0° → 37.9, -1° → 55.8. 하한이 -1이면 이 구간이 살아 있어서
 * 지평선을 넘는 **1도 사이에 지평선 글로우가 5.1배** 떨어집니다.
 * 그 뒤로는 하한에 걸려 도당 0.7배로 완만해집니다. 절벽 다음 평지 —
 * 실제 박명(완만하게 시작해 점점 가팔라짐)과 정확히 반대 모양입니다.
 *
 * 애초에 해가 진 뒤의 하늘을 밝히는 빛은 지표 대기를 통과하지 않습니다.
 * 관측자보다 **위**로 들어와 고층을 스치는 경로라, 지표 대기질량 식을
 * 지평선 아래로 외삽하는 것 자체가 무의미합니다. 0에서 얼리는 것이 맞습니다.
 */
export const TRANSMITTANCE_MIN_SUN_ALT = 0.0;

/** 지구 반경 (km) — 지구 그림자 높이 계산용 */
export const EARTH_RADIUS_KM_ATM = EARTH_RADIUS_KM;

/**
 * 태양이 지평선 아래 δ도일 때, 아직 햇빛이 닿는 **최저 고도** (km).
 *
 * 해가 지면 지구 그림자가 대기를 아래에서 위로 쓸고 올라갑니다.
 * 기하는 단순합니다 — 관측자 접선 방향으로 나아간 빛이 지구를 스치는 높이는
 * `R(sec δ − 1)` 입니다.
 *
 *   δ=1° → 0.97km,  δ=2° → 3.9km,  δ=4° → 15.5km,  δ=6° → 34.9km
 *
 * 6°(시민박명 끝)에서 이미 산란 대기 대부분을 지나갑니다. 관측과 맞습니다.
 */
export function earthShadowHeightKm(sunDepressionDeg: number): number {
  const d = (Math.max(0, sunDepressionDeg) * Math.PI) / 180;
  return EARTH_RADIUS_KM_ATM * (1 / Math.cos(d) - 1);
}

/**
 * 박명 조명의 **유효 척도고도** (km).
 *
 * 지표 척도고도(8.4km)가 아닙니다. 박명을 만드는 빛은 대기를 **접선으로**
 * 지나며 고층에서 산란되고, 다중산란이 그 빛을 아래로 퍼뜨립니다. 그래서
 * 유효 발광 고도가 지표 밀도 분포보다 높게 잡힙니다 (오존층 22km도 참여).
 *
 * 8.4km를 그대로 쓰면 너무 빨리 죽습니다 — 측정: 시민박명(-6°) 하늘이
 * 밤하늘 바닥의 2.1배까지 떨어져, 해 지고 20분 만에 한밤중이 됐습니다.
 * 13km는 0→-6° 감소폭을 실측 천정휘도 감소(약 40배)에 맞춘 값입니다.
 */
export const TWILIGHT_SCALE_HEIGHT_KM = 13.0;

/**
 * 아직 햇빛을 받고 있는 산란 대기의 비율 (0~1).
 *
 * 대기 밀도가 척도고도 H로 지수 감소하므로, 그림자가 높이 h까지 올라오면
 * 남은 산란 질량은 `exp(-h/H)` 입니다. 이 항 **하나가** 지평선 아래의
 * 어두워짐을 전부 담당합니다.
 *
 * 이전 구현은 `pow((alt+16)/16, 2.2)` 라는 임의 램프였는데, 고도에 선형인
 * 값을 거듭제곱한 것이라 물리적 근거가 없었고, 위 대기질량 절벽과 겹쳐
 * "쿵 떨어지고 나서 한참 안 어두워지는" 곡선을 만들었습니다.
 *
 *   δ=0° → 1.00,  δ=1° → 0.93,  δ=2° → 0.74,  δ=4° → 0.30,  δ=6° → 0.067
 *
 * **완만하게 시작해 점점 가팔라지는** 실제 박명의 모양입니다.
 */
export function earthShadowLit(sunAltDeg: number): number {
  if (sunAltDeg >= 0) return 1;
  if (sunAltDeg <= TWILIGHT_END_DEG) return 0;
  return Math.exp(-earthShadowHeightKm(-sunAltDeg) / getTuning().twilightScaleKm);
}

/**
 * 다중산란 성분의 유효 척도고도 (km).
 *
 * 단일산란보다 큽니다. 다중산란 빛은 내 머리 위 기둥이 아니라 **아직 햇빛을
 * 받고 있는 먼 상층 대기**에서 여러 번 튕겨 오기 때문에, 그림자가 내 위를
 * 덮어도 바로 사라지지 않습니다.
 *
 * 이 항이 없으면 박명이 -5° 근처에서 뚝 끊깁니다 — 렌더로 확인했습니다:
 * 화면 밝기가 -4°에서 23/255, -6°에서 2.7/255, -8°에서 0. 일몰 절벽을
 * 고치고 나서 **그 절벽을 5도 뒤로 옮긴 것**뿐이었습니다.
 *
 * **42는 "어느 고도에서도 기존보다 어두워지지 않는" 최소값입니다.**
 * 렌더한 화면 밝기를 수정 전과 나눈 값 (서쪽 지평선 띠):
 *
 *   H_MS   -1°    -2°    -4°    -6°    -8°
 *   22    2.15x  2.23x  2.37x  0.77x  0.02x  ← 늦은 박명이 기존보다 **어두워짐**
 *   30    2.17x  2.28x  2.69x  1.11x  0.48x
 *   34    2.18x  2.30x  2.79x  1.42x  0.65x
 *   42    2.20x  2.32x  2.95x  2.38x  0.94x  ← 선택. 회귀 없음
 *
 * 22가 실측 천정휘도(0°→-6° 약 40배 감소)에는 더 가깝습니다(20.9배 vs 10.8배).
 * 그런데 그 값을 쓰면 -6°/-8°가 **지금 배포된 앱보다 어두워집니다.**
 * 사용자가 재보지도 않을 측광비를 맞추려고 이미 나가 있는 화면을 퇴화시키는
 * 것은 잘못된 거래입니다. 일몰 절벽을 고치면서 늦은 박명을 건드리지 않는
 * 쪽을 택했습니다.
 *
 * **알려진 한계**: 그래서 늦은 박명의 **천정**이 실제보다 밝게 남습니다.
 * 근본 원인은 이 항이 스칼라라는 것입니다 — 실제로는 시선 방향마다 그림자에
 * 들어가는 시점이 다릅니다. 천정 기둥은 일찍 그늘에 들어가고, 태양 쪽
 * 지평선을 따라가는 경로는 훨씬 오래 빛을 받습니다. `sunLitMS`를 시선
 * 의존으로 만들면 두 관측을 동시에 만족시킬 수 있습니다. 기기 확인 후
 * 손대는 것이 맞다고 봅니다.
 */
export const TWILIGHT_MS_SCALE_HEIGHT_KM = 42.0;

/** 다중산란 성분에 적용할 지구 그림자 감쇠 — 단일산란보다 훨씬 완만합니다. */
export function earthShadowLitMS(sunAltDeg: number): number {
  if (sunAltDeg >= 0) return 1;
  if (sunAltDeg <= TWILIGHT_END_DEG) return 0;
  return Math.exp(-earthShadowHeightKm(-sunAltDeg) / getTuning().twilightMsScaleKm);
}

// ── 1) 대기 파라미터 ───────────────────────────────────────────────────────

export interface AtmosphereParams {
  /** 550nm 에어로졸 광학두께 (혼탁도) */
  betaMie: number;
  /** Ångström 지수 — 입자 크기 지표. 작을수록 큰 입자(황사/안개) */
  angstrom: number;
  /** 관측자 고도에 따른 공기 기둥 밀도 배율 */
  elevScale: number;
  /** 위도 기반 오존 컬럼 (DU) */
  ozoneDU: number;
  /** 연중 일수 (지구-태양 거리 보정) */
  dayOfYear: number;
  /** 관측자 고도 (m) */
  observerElevM: number;
  /** 위도 */
  latitude: number;
}

export interface AtmosphereInput {
  visibilityM?: number;
  humidityPct?: number;
  /** 미세먼지 PM2.5 (µg/m³). AOD 가 없을 때만 혼탁도에 가산 */
  pm25?: number;
  /** CAMS 에어로졸 광학두께(550nm). 있으면 β 를 이것으로 잡습니다(`sunsetPhysics.aerosolBeta`). */
  aod550?: number;
  /** CAMS 지표 먼지·PM10 (µg/m³). 둘 다 있으면 먼지 비중으로 Ångström 지수를 정합니다. */
  dustUgM3?: number;
  pm10?: number;
  observerElevM?: number;
  latitude?: number;
  dayOfYear?: number;
}

/**
 * 관측 가능한 기상값에서 대기 광학 파라미터를 유도합니다.
 *
 * - 가시거리 → Koschmieder 관계로 소산계수 → β
 * - 습도 → 에어로졸 흡습 성장 (80% 이상에서 급증)
 * - PM2.5 → β에 직접 가산하고, 큰 입자가 늘어나므로 Ångström 지수를 낮춤
 *   (Ångström 지수가 낮아지면 파장 의존성이 줄어 하늘이 희뿌옇게 변합니다)
 */
export function makeAtmosphereParams(input: AtmosphereInput = {}): AtmosphereParams {
  const {
    visibilityM,
    humidityPct,
    pm25,
    aod550,
    dustUgM3,
    pm10,
    observerElevM = 0,
    latitude = 37.5665,
    dayOfYear = 172,
  } = input;

  // 혼탁도: CAMS AOD 가 있으면 그것, 없으면 가시거리 + 습도 (예측과 같은 함수)
  const hasAod = aod550 != null && Number.isFinite(aod550) && aod550 >= 0;
  let beta = aerosolBeta(visibilityM, humidityPct, hasAod ? aod550 : undefined);

  let angstrom = 1.3;
  if (hasAod && dustUgM3 != null && pm10 != null && pm10 > 0) {
    // 먼지(조대 입자) 비중만큼 파장 의존성이 약해집니다. 사막 먼지의 Ångström 지수는 0.2~0.5,
    // 도시·연기의 미세 입자는 1.3 안팎이라(AERONET 기후값) 먼지뿐이면 0.4 까지 내립니다.
    const dustShare = Math.max(0, Math.min(1, dustUgM3 / pm10));
    angstrom = 1.3 - 0.9 * dustShare;
  } else if (!hasAod && pm25 != null && pm25 > 0) {
    // 미세먼지 가산: PM2.5 25µg/m³당 약 β +0.05 (경험적 스케일). AOD 가 있으면 이미 그 안에 들어 있어
    // 다시 더하지 않습니다.
    beta += Math.min(0.35, (pm25 / 25) * 0.05);
    // 고농도일수록 조대입자 비중이 커져 파장 의존성이 약해짐
    angstrom = 1.3 - Math.min(0.85, (pm25 / 80) * 0.85);
  }
  // 고습도에서도 입자가 커져 Ångström이 내려감 (안개/연무의 흰 하늘)
  if (humidityPct != null && humidityPct > 85) {
    angstrom -= Math.min(0.35, (humidityPct - 85) / 15 * 0.35);
  }

  beta = Math.max(0.02, Math.min(0.9, beta));
  angstrom = Math.max(0.15, Math.min(1.6, angstrom));

  const latRad = (latitude * Math.PI) / 180;

  return {
    betaMie: beta,
    angstrom,
    elevScale: Math.exp(-Math.max(0, observerElevM) / 8000),
    ozoneDU: OZONE_APP_SCALE * (300 + 80 * Math.pow(Math.sin(latRad), 2)),
    dayOfYear,
    observerElevM,
    latitude,
  };
}

// ── 2) 하늘 복사휘도 ───────────────────────────────────────────────────────

/** Rayleigh 위상함수 */
export function rayleighPhase(cosGamma: number): number {
  return (3 / (16 * Math.PI)) * (1 + cosGamma * cosGamma);
}

/** Henyey-Greenstein 위상함수 */
export function hgPhase(cosGamma: number, g: number): number {
  const gg = g * g;
  const denom = 1 + gg - 2 * g * cosGamma;
  return (1 - gg) / (4 * Math.PI * Math.pow(Math.max(1e-4, denom), 1.5));
}

/** 천정 방향 Rayleigh 광학두께 (채널별) */
export function tauRayleighRGB(elevScale: number): [number, number, number] {
  return LAMBDA_RGB.map(
    l => TAU_R_550 * Math.pow(550 / l, TAU_R_EXP) * elevScale
  ) as [number, number, number];
}

/** 천정 방향 Mie 광학두께 (채널별) */
export function tauMieRGB(beta: number, angstrom: number, elevScale: number): [number, number, number] {
  return LAMBDA_RGB.map(
    l => beta * Math.pow(550 / l, angstrom) * elevScale
  ) as [number, number, number];
}

/**
 * 오존층(약 22km) 통과 경로 배율.
 * 지평선 아래에서는 접선 통과로 경로가 크게 늘어납니다(박명 파랑의 원인).
 */
export function ozoneAirMass(
  altDeg: number,
  trueSunAltDeg: number = altDeg
): { single: number; multi: number } {
  const altRad = (altDeg * Math.PI) / 180;
  const rOzone = 22.0 / EARTH_RADIUS_KM;
  const base = (1 + rOzone) / Math.sqrt(Math.max(0.001, Math.sin(altRad) ** 2 + 2 * rOzone));
  const twilight = trueSunAltDeg < 0
    ? 1 + Math.min(OZONE_TWILIGHT_MAX, -trueSunAltDeg * getTuning().ozoneTwilightGain)
    : 1;
  return {
    single: base * twilight,
    multi: base * (1 + (twilight - 1) * MS_OZONE_TWILIGHT_FRACTION),
  };
}


/** 대기 척도고도 (km) — 수평 경로의 공기 밀도 감소에 사용 */
export const SCALE_HEIGHT_KM = 8.4;
