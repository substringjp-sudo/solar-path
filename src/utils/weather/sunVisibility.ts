/**
 * sunVisibility.ts — 태양 원반이 **얼마나 또렷이 보이는가**의 물리 (문서 §151).
 *
 * 같은 연무라도 어떤 날은 원반이 선명한 주황 공으로 보이고 어떤 날은 번짐에 묻힙니다. 그 갈림은 세 양으로 정해집니다.
 *
 * ① 원반 휘도 L_d = L0·T      (L0 = E0/Ω ≈ 2×10⁹ cd/m², T = exp(−τ_ext)).
 *    눈으로 편히 보려면 L_d 가 약 10⁵~10⁶ cd/m² 아래여야 합니다. 그보다 밝으면 눈 안 산란(Stiles–Holladay 눈부심 막 10E/θ²)과
 *    카메라 블룸이 원반 경계를 지워 "빛나는 별"이 됩니다 → 높은 해·맑은 날에 원반이 안 보이는 까닭.
 * ② 원반과 둘레의 대비 R = L_d / (L_aur + L_diff).
 *    해를 바라보는 시선의 단일산란 둘레빛은 균질층에서 L_aur(θ) = E0·e^(−τ)·Σ τ_s,i·P_i(θ) 입니다.
 *    (해 쪽으로 본 광로에서 직달 감쇠와 시선 감쇠가 곱해져 e^(−s)·e^(−(τ−s)) = e^(−τ) 로 상쇄) 그러면 원반 대 둘레빛의 비는
 *    L_d/L_aur = 1/(Ω·τ_s·P(θ)) — T 에는 안 달려 있고 **산란 광학두께와 앞산란 위상함수**로만 정해집니다. 입자가 크고(앞산란 P 가 큼)
 *    산란이 많을수록(τ_s) 원반이 둘레빛에 묻힙니다. 여기에 다중산란으로 채워진 확산 하늘빛 L_diff 가 더해집니다.
 *    시각 문턱: Weber 대비 (L_d−L_b)/L_b ≳ 2 → R ≳ 3 에서 보이기 시작, R ≳ 30 이면 뚜렷.
 * ③ 경계 흐림 — 원반 둘레의 앞산란 비율이 크면(τ_a·m_a·ω 가 클 때) 경계가 번집니다.
 *
 * 시선 공기량 m 은 평면 대기 근사가 아니라 지수 대기(척도 높이 H)·곡률·굴절을 적분한 Chapman 함수입니다:
 *   m(h) = (1/H) ∫₀^∞ exp(−(r(s)−Re)/H) ds,  r(s) = √(Re² + s² + 2·Re·s·sin h),  Re = (R+z)/(1−k).
 * 에어로졸은 낮은 곳에 몰려(H≈1.5 km) 지평선 근처 공기량이 레일리(H≈8.4 km)보다 오히려 커서(수평선에서 약 29 대 25.5, 5° 에서 10.5 대 9.9),
 * 낮은 해에서 연무가 원반을 훨씬 세게 깎습니다.
 *
 * ⚠ 상수(눈부심 문턱 10⁵~3×10⁷ cd/m², 확산광 식, 앞산란 비율)는 문헌 수준의 추정이며 사진으로 맞춘 값이 아닙니다.
 */
const R_EARTH_KM = 6371;
/** 굴절을 담은 유효 지구 반지름 배율 (표준 굴절 계수 k ≈ 0.13) */
const REFRACTION_K = 0.13;
/** 태양 직달 조도(대기 밖, lux)와 원반 입체각(sr) → 원반 휘도 L0 */
const E0_LUX = 1.33e5;
const SUN_SOLID_ANGLE = Math.PI * Math.pow((0.267 * Math.PI) / 180, 2);
export const SUN_L0_CDM2 = E0_LUX / SUN_SOLID_ANGLE;   // ≈ 2.0e9
const H_RAY_KM = 8.4;
export const H_AER_KM = 1.5;
const TAU_RAY_550 = 0.0973;
const TAU_OZONE_550 = 0.03;
const EDGE_DEG = 0.3;                                    // 원반 가장자리 바로 바깥

/** 지수 대기의 시선 공기량(Chapman 함수 수치적분). 겉보기 고도 apparentAltDeg, 관측점 해발 elevM. 수직(90°)에서 1. */
export function chapmanAirmass(scaleHeightKm: number, apparentAltDeg: number, elevM = 0): number {
  const h = Math.max(-1, Math.min(90, apparentAltDeg));
  const sinH = Math.sin((h * Math.PI) / 180);
  const Re = ((R_EARTH_KM + elevM / 1000) / (1 - REFRACTION_K));
  const H = scaleHeightKm;
  // s = H·u² 로 치환해 위쪽 꼬리를 성기게(du 균일). 15H 에서 지수가 e^-15 로 충분히 작음.
  const U = Math.sqrt(30);
  const N = 480;
  let sum = 0, prev = 0;
  for (let i = 0; i <= N; i++) {
    const u = (U * i) / N;
    const s = H * u * u;
    const r = Math.sqrt(Re * Re + s * s + 2 * Re * s * sinH);
    const f = Math.exp(-(r - Re) / H) * 2 * H * u / H;   // ds = 2·H·u du, 1/H 곱
    if (i > 0) sum += 0.5 * (f + prev) * (U / N);
    prev = f;
  }
  return sum;
}

/** Henyey–Greenstein 위상함수 (sr⁻¹) */
const hg = (g: number, cosT: number) => (1 - g * g) / (4 * Math.PI * Math.pow(Math.max(1 + g * g - 2 * g * cosT, 1e-9), 1.5));

export interface AerosolOptics {
  /** 550nm 광학두께(전체) */
  aod: number;
  /** Ångström 지수 */
  alpha: number;
  /** 비대칭도(앞산란) */
  g: number;
  /** 단일산란 반사율 */
  omega: number;
  /** 땅에 붙은 안개층(`aod` 에 이 층의 τ 가 이미 들어 있음). 없으면 안개 아님. */
  fog?: GroundFog;
  /** 땅에서 잰 연무 기둥(안개층 제외)과 연직 분포. `aod` 는 눈 위로 남은 몫. */
  mix?: HazeMix;
}
/** 연무 기둥 col = 혼합층(두께 mixKm, 고르게) 몫 mixTau + 위로 옅어지는 지수(높이 upperHKm) 몫. */
export interface HazeMix { col: number; mixTau: number; mixKm: number; upperHKm: number }
/** 땅 붙은 안개층: 지표 소광(km⁻¹) · 땅 위 꼭대기(m) · 눈 위로 남은 광학두께. */
export interface GroundFog { extKm: number; depthM: number; tau: number }


// ── 분광 투과율 → 원반 색 ────────────────────────────────────────────────────────
// 원반 스펙트럼 = 태양(5772 K 흑체) × T(λ), T(λ) = exp(−[(τ_R(λ)+τ_oz(λ))·m_R + τ_a(λ)·m_a]).
//   τ_R(λ) = 0.0973·(λ/550)^−4.05 (레일리), τ_a(λ) = AOD·(λ/550)^−α (Ångström), 오존 샤퓌 흡수대(600 nm 중심, 300 DU 에서 최대 0.045).
// CIE 등색 함수(Wyman 외 2013 다중 가우스 근사)로 XYZ → 선형 sRGB, 대기가 없을 때(T=1)의 색을 흰색으로 맞춘 뒤(폰 크리스 식 순응) 최댓값 1 로 정규화.
// 해가 낮아질수록 파장이 짧은 쪽부터 사라져 흰 → 노랑 → 주황 → 붉은색으로 가고, 연무(Ångström α 가 작은 조대 입자는 덜 붉게)와 해 고도에 따라 달라짐.
const WL = Array.from({ length: 17 }, (_, i) => 380 + i * 20);
const planck = (nm: number) => { const l = nm * 1e-9; return Math.pow(l, -5) / (Math.exp(1.4388e-2 / (l * 5772)) - 1); };
const lobe = (l: number, mu: number, s1: number, s2: number) => { const t = (l - mu) / (l < mu ? s1 : s2); return Math.exp(-0.5 * t * t); };
const cieX = (l: number) => 1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
const cieY = (l: number) => 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
const cieZ = (l: number) => 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
const SUN_SPEC = WL.map(planck);
function spectrumToLinearRgb(trans: (nm: number) => number): { r: number; g: number; b: number; Y: number } {
  let X = 0, Y = 0, Z = 0;
  WL.forEach((l, i) => { const w = SUN_SPEC[i] * trans(l); X += w * cieX(l); Y += w * cieY(l); Z += w * cieZ(l); });
  return { r: 3.2406 * X - 1.5372 * Y - 0.4986 * Z, g: -0.9689 * X + 1.8758 * Y + 0.0415 * Z, b: 0.0557 * X - 0.2040 * Y + 1.0570 * Z, Y };
}
const WHITE = spectrumToLinearRgb(() => 1);
const ozoneTau = (nm: number) => 0.045 * Math.exp(-0.5 * Math.pow((nm - 600) / 55, 2));

export interface SunDiscSpectrum {
  /** 최댓값 1 로 정규화한 선형 sRGB 색(대기 밖 태양 = 흰색 기준) */
  rgb: { r: number; g: number; b: number };
  /** 휘도 투과율 T_Y = Y(T)/Y(1) */
  transmittanceY: number;
}
export function sunDiscSpectrum(mR: number, mA: number, tauRayV: number, tauAerV: number, alpha: number): SunDiscSpectrum {
  const c = spectrumToLinearRgb(nm => Math.exp(-((tauRayV * Math.pow(nm / 550, -4.05) + ozoneTau(nm)) * mR + tauAerV * Math.pow(nm / 550, -alpha) * mA)));
  const rel = [Math.max(0, c.r / WHITE.r), Math.max(0, c.g / WHITE.g), Math.max(0, c.b / WHITE.b)];
  const mx = Math.max(rel[0], rel[1], rel[2], 1e-30);
  return { rgb: { r: rel[0] / mx, g: rel[1] / mx, b: rel[2] / mx }, transmittanceY: c.Y / WHITE.Y };
}

export interface SunVisibility {
  tauRay: number; tauAer: number; tauTotal: number;
  /** 550nm 직달 투과율 */
  transmittance: number;
  /** 원반 휘도(cd/m²) */
  discLum: number;
  /** 원반 가장자리 바로 바깥 단일산란 둘레빛·확산 하늘빛(cd/m²) */
  aureoleLum: number; diffuseLum: number;
  /** 원반 대 둘레 대비 R = L_d / (L_aur + L_diff) */
  contrast: number;
  /** 눈부심 0(편안)~1(경계가 지워지는 눈부심) */
  dazzle: number;
  /** 둘레에 묻힘 정도의 반대: 0(묻힘)~1(뚜렷) */
  distinct: number;
  /** 경계 흐림 0~1 (원반 둘레 앞산란 비율) */
  edgeBlur: number;
  /** 셰이더용: 둘레빛 / 원반 (≤ 1) */
  aureoleRel: number;
  /** 셰이더용: 눈부심 계수(원반 대비, r⁻² 꼬리 앞 계수) */
  glareGain: number;
  /** 원반 색(최댓값 1 선형 sRGB, 분광 모형) */
  rgb: { r: number; g: number; b: number };
  /** 표시 단계 색(최댓값 1)에 곱할 배율(노출 적용 후, ACES 입력) — 목표 휘도 ÷ 색의 휘도. 눈부신 흰색 ↔ 어두운 주황·붉은색 */
  displayPeak: number;
}

const sstep = (a: number, b: number, x: number) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * 표시 단계(노출 적용 후) 해 원반 밝기 — **하늘과 같은 노출 단위**로(2026-12-02).
 *
 * 옛 방식은 원반 휘도 L_d 를 0.2 제곱으로 눌러 고정 목표(낮은 해 ≈ 0.4)에 맞췄다. 노출과 무관한 값이라, 표 노출이 해 쪽 시선에서 하늘을 날려도
 * (맥북 하네스: 해 −0.5° 하늘 평균 0.86) 원반은 0.4 에 머물러 하늘보다 어둡게 — "해가 검붉고 어두워짐" — 보였다. 실제 해는 하늘보다
 * 수천 배 밝아 노출을 하늘에 맞추면 무조건 포화(노랑~흰색)이고, 해에 맞춰야 하늘이 어두운 붉은색이 된다(사진: 해에 노출을 맞춘 불타는 일출).
 * 표 노출은 하늘 휘도 중앙값을 L 0.187(사진 312장)에 놓도록 맞춘 값이므로, 같은 노출에서 원반의 표시 휘도는
 *   Y_t = 0.187 · (L_d / L_하늘) · 노출배율,   L_하늘 = 둘레빛 + 확산 하늘빛(아래 contrast 의 분모)
 * 노출배율은 표 노출 대비 지금 노출(EV · ISO · 셔터 · 측광) — 하늘이 어두워지게 노출을 낮추면 원반도 따라 어두워지되 대비(수천 배)만큼 늦게.
 * 색(rgb)은 휘도 기준으로 정규화한 뒤 곱하므로, 낮은 해는 붉은 채널이 먼저 포화해 주황 → 노랑 → 흰색으로 올라간다.
 */
export const DISC_REF_SKY_LUM = 0.187;
const DISC_PEAK_MAX = 80;
/** 상한이 깎이기 시작하는 대비(해 30° 쯤, 맑은 날). */
const DISC_CONTRAST_REF = 2.1e4;
function displayPeakFor(contrast: number, rgb: { r: number; g: number; b: number }, exposureRel = 1): number {
  const yt = Math.max(0.03, DISC_REF_SKY_LUM * Math.max(contrast, 0) * Math.max(exposureRel, 1e-3));
  const yRgb = Math.max(0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b, 1e-3);
  // 상한이 모든 고도에서 80 에 걸려(대비 1e3~2e4 라 항상 포화) 해가 내려가도 원반이 전혀 어두워지지 않았음(2026-12-03 폰: 내려갈수록 도리어 밝아 보임 —
  // 하늘 노출만 10배 오름). 두꺼운 대기를 지나며 줄어드는 만큼 상한을 대비에 비례(0.7 제곱, 연속)해 낮춤: 30° 80 → 6° ≈ 29 → 0° ≈ 12.
  // 노출을 낮추면(exposureRel < 1) 상한도 비례해 낮아져 원반이 하늘과 같은 노출 단위로 따라 어두워짐(노출 1 이상은 그대로).
  const cap = DISC_PEAK_MAX * Math.min(1, Math.pow(Math.max(contrast, 0) / DISC_CONTRAST_REF, 0.7)) * Math.min(1, Math.max(exposureRel, 1e-3));
  return Math.min(cap, yt / yRgb);
}

/** 캐시된 가시성에 지금 노출배율을 반영한 표시 밝기(원반 셰이더의 uPeak). exposureRel = 표 노출 대비 지금 노출. */
export function displayPeakAt(vis: SunVisibility, exposureRel: number): number {
  return displayPeakFor(vis.contrast, vis.rgb, exposureRel);
}

const cache = new Map<string, SunVisibility>();

export function sunVisibility(apparentAltDeg: number, observerElevM: number, a: AerosolOptics): SunVisibility {
  const key = [apparentAltDeg.toFixed(2), Math.round(observerElevM / 50), a.aod.toFixed(3), a.g.toFixed(2), a.omega.toFixed(2)].join('|');
  const hit = cache.get(key); if (hit) return hit;
  const zKm = observerElevM / 1000;
  const mR = chapmanAirmass(H_RAY_KM, apparentAltDeg, observerElevM);
  const mA = chapmanAirmass(H_AER_KM, apparentAltDeg, observerElevM);
  const tauRayV = TAU_RAY_550 * Math.exp(-zKm / H_RAY_KM);
  const tauAerV = a.aod * Math.exp(-zKm / H_AER_KM);
  const tauRay = (tauRayV + TAU_OZONE_550) * mR;
  const tauAer = tauAerV * mA;
  const tauTotal = tauRay + tauAer;   // 550 nm 소광 광학두께(참고·진단용)
  const spec = sunDiscSpectrum(mR, mA, tauRayV, tauAerV, a.alpha);
  const T = spec.transmittanceY;   // 휘도 투과율(분광 적분). 550 nm 값 exp(−τ_ext) 와 가깝지만 붉은 쪽이 더 살아 있어 약간 큼
  const discLum = SUN_L0_CDM2 * T;

  // 단일산란 둘레빛 (시선이 해 쪽): L = E0·e^(−τ)·(ω·τ_a·m_a·P_a + τ_r·m_r·P_r)
  const cosT = Math.cos((EDGE_DEG * Math.PI) / 180);
  const Pa = 0.9 * hg(a.g, cosT) + 0.1 * hg(Math.min(0.985, a.g + 0.27), cosT);   // 본체 + 회절 봉우리
  const Pr = (3 / (16 * Math.PI)) * (1 + cosT * cosT);
  const aureoleLum = E0_LUX * T * (a.omega * tauAer * Pa + tauRayV * mR * Pr);
  // 다중산란 확산 하늘빛 (추정): 수평면 확산 조도 ≈ E0·sin h·½·ω·(1−e^(−τ_수직)), 해 근처 하늘은 평균의 약 1.5배
  const tauV = tauRayV + tauAerV;
  const sinH = Math.max(Math.sin((Math.max(apparentAltDeg, 0) * Math.PI) / 180), 0.05);
  const eDiff = E0_LUX * sinH * 0.5 * a.omega * (1 - Math.exp(-tauV));
  const diffuseLum = (1.5 * eDiff) / Math.PI;
  const contrast = discLum / (aureoleLum + diffuseLum);

  const logL = Math.log10(Math.max(discLum, 1));
  const dazzle = sstep(5.0, 7.5, logL);
  const distinct = sstep(Math.log10(2), Math.log10(30), contrast);
  const fwd = 1 - Math.exp(-0.08 * a.omega * tauAer);
  const out: SunVisibility = {
    tauRay, tauAer, tauTotal, transmittance: T, discLum, aureoleLum, diffuseLum, contrast, dazzle, distinct,
    edgeBlur: Math.min(1, fwd * 1.5),
    aureoleRel: Math.min(1, 1 / Math.max(contrast, 1)),
    glareGain: 5 * dazzle,
    rgb: spec.rgb,
    displayPeak: displayPeakFor(contrast, spec.rgb),
  };
  if (cache.size > 64) cache.clear();
  cache.set(key, out);
  return out;
}

/**
 * 예보 한 시각의 에어로졸 → 광학 입력. AOD(CAMS)가 있으면 그것, 없으면 PM(0.012·PM2.5 + 0.004·(PM10−PM2.5)),
 * 그것도 없으면 시정(`aodFromKoschmieder`: (3.912/V − 0.012)·H, H = 연무층 높이). 초미세 비중 f 가 크면 Ångström 가 크고 앞산란이 약하며, 먼지·조대 입자가 많으면 반대.
 * 모르면 null.
 *
 * 2026-11-13 습윤 성장: 지표 PM 은 건조 질량이라, 습할수록 입자가 물을 머금어 커지고 빛을 더 막습니다(Hänel).
 * PM 으로 낸 AOD 에 f(RH) = ((1−RH)/(1−0.65))^(−0.5) 를 곱합니다 — 0.012 계수가 이미 보통 습도(약 65 %)의 값이라 그 아래는 1.
 * RH 는 지표 2 m 가 아니라 연무층(975·950·925 hPa) 평균, 단면이 없을 때만 지표. RH 는 0.95 에서 자름(75 % ×1.18, 83 % ×1.43, 90 % ×1.87, 최대 ×2.65).
 *   처음(같은 날 낮)에는 기준 40 %·지표 습도로 했다가, 아침저녁 지표 99 % 에서 ×3.5 가 되어 맑은 날에도 뿌연 층이 늘 깔렸음(사용자 보고).
 * CAMS AOD 가 있어도 이 지표 추정이 더 크면 그것을 씁니다 — 안개 걷힌 뒤의 습한 연무를 CAMS 가 놓침(수원 11/13 11:52: CAMS 0.31, 사진은 해가 흐린 원반).
 */
export function hygroscopicGrowth(rhPct: number | undefined): number {
  if (rhPct == null || !Number.isFinite(rhPct)) return 1;
  const rh = Math.min(0.95, Math.max(0, rhPct / 100));
  return rh <= 0.65 ? 1 : Math.pow((1 - rh) / 0.35, -0.5);
}
/** 연무층 습도(%) — 975·950·925 hPa(THERMO_RH_LEVELS 의 1~3 번) 평균, 둘 미만이면 지표 2 m. */
export function hazeLayerRh(o: { humidity?: number; profileRhPct?: number[] }): number | undefined {
  const p = o.profileRhPct;
  if (p) {
    const v = [p[1], p[2], p[3]].filter((x): x is number => x != null && Number.isFinite(x));
    if (v.length >= 2) return v.reduce((a, b) => a + b, 0) / v.length;
  }
  return o.humidity;
}
/**
 * 연무(에어로졸) 층의 지수 감쇠 높이(km). 볼륨 하늘은 AOD 를 이 높이의 지수층 σ(z) = (AOD/H)·e^(−z/H) 로 펼쳐 그리므로,
 * 시정에서 AOD 를 만들 때도 같은 H 를 곱해야 지표 소광(AOD/H)이 관측 시정과 같아짐(임의 배율이 아니라 단위 환산 km⁻¹ → 무차원).
 */
export const HAZE_SCALE_HEIGHT_KM = 1.5;
/** 550 nm 공기 분자(레일리) 소광 계수(km⁻¹, 해면) — Koschmieder 소광에서 빼는 몫. */
export const RAYLEIGH_EXT_550_PER_KM = 0.012;
/** Koschmieder: 시정 V(m) → 지표 에어로졸 소광 σ = 3.912/V − σ_R → 기둥 AOD = ∫σ·e^(−z/H)dz = σ·H. */
export function aodFromKoschmieder(visM: number): number {
  return Math.max(0, 3.912 / (visM / 1000) - RAYLEIGH_EXT_550_PER_KM) * HAZE_SCALE_HEIGHT_KM;
}
/** 지표 NO₂(청·보라 단파 흡수 → 도심 지평선 갈색 스모그 · ω₀ 저하)와 광화학 O₃ 스모그 광학 보정. */
function applyTraceGasOptics(aod: number, alpha: number, g: number, omega: number, no2?: number, ozone?: number, surfaceScale = 1): AerosolOptics {
  const sNo2 = Math.max(0, Math.min(1.35, surfaceScale));
  const sO3 = Math.sqrt(sNo2);
  const no2Ex = no2 != null && Number.isFinite(no2) && no2 > 12 ? (no2 - 12) * sNo2 : 0;
  const o3Ex = ozone != null && Number.isFinite(ozone) && ozone > 80 ? (ozone - 80) * sO3 : 0;
  if (no2Ex <= 0 && o3Ex <= 0) return { aod, alpha, g, omega };
  const extraAod = Math.min(0.08, no2Ex * 0.0005) + Math.min(0.05, o3Ex * 0.00025);
  const nextAlpha = Math.max(0.05, Math.min(1.85, alpha + Math.min(0.30, no2Ex * 0.0032) + Math.min(0.10, o3Ex * 0.0008)));
  const nextOmega = Math.max(0.80, Math.min(0.995, omega - Math.min(0.06, no2Ex * 0.00065)));
  return { aod: aod + extraAod, alpha: nextAlpha, g, omega: nextOmega };
}
/** 안개 물방울의 앞산란 비대칭도(Mie, 반지름 5~10 µm 가시광). */
export const FOG_G = 0.86;
/** 시정이 나쁜 몫 가운데 얕은 물방울층(안개 · 박무)이 맡는 비율: WMO 구분대로 5 km(박무 시작) 0 → 1 km(안개) 1. */
const fogShareOf = (visM: number) => { const t = Math.max(0, Math.min(1, (5000 - visM) / 4000)); return t * t * (3 - 2 * t); };
/** 1000 · 975 · 950 · 925 · 900 hPa 의 표준대기 높이(m, 해면기압 1013) — `THERMO_RH_LEVELS` 앞 5칸. */
const FOG_LEVEL_Z_M = [111, 324, 540, 762, 988];
/** 안개 꼭대기(땅 위 m) = 포화한 지표에서 위로 습도가 93 % 아래로 처음 떨어지는 높이(선형 보간). 단면이 없으면 복사안개 통상값 200 m. */
export function fogDepthOf(o: { profileRhPct?: number[]; pressureMsl?: number }, groundM = 0): number {
  const dz = o.pressureMsl != null && Number.isFinite(o.pressureMsl) ? (o.pressureMsl - 1013) * 8.3 : 0;
  let z0 = 0, r0 = 100;
  for (let i = 0; i < FOG_LEVEL_Z_M.length; i++) {
    const z = FOG_LEVEL_Z_M[i] + dz - groundM, rh = o.profileRhPct?.[i];
    if (rh == null || !Number.isFinite(rh) || z < 20) continue;
    if (rh < 93) return Math.max(80, Math.min(600, z0 + ((z - z0) * (r0 - 93)) / (r0 - rh)));
    z0 = z; r0 = rh;
  }
  return z0 > 0 ? Math.min(600, Math.max(80, z0)) : 200;
}
/**
 * 기둥(col)과 지표 소광(surf, 1.5 km 눈금)을 함께 맞추는 연직 분포. 혼합층을 모르면 예전 지수층(1.5 km) 하나.
 * 기둥이 지표 소광 × 1.5 km 보다 두꺼우면 위에 뜬 층이므로 지수 높이를 늘리고(최대 3 km), 얇으면 모자라는 만큼 혼합층에 모읍니다.
 */
export function hazeMixOf(col: number, surf: number, mixKm: number | null): HazeMix {
  const H = HAZE_SCALE_HEIGHT_KM;
  if (mixKm == null || !(col > 0)) return { col, mixTau: 0, mixKm: mixKm ?? H, upperHKm: H };
  if (col >= surf) return { col, mixTau: 0, mixKm, upperHKm: Math.min(3, (H * col) / Math.max(surf, 1e-3)) };
  if (mixKm >= H) return { col, mixTau: col, mixKm, upperHKm: H };
  const upper = Math.max(0, (col - (surf * mixKm) / H) / (1 - mixKm / H));
  return { col, mixTau: Math.max(0, col - upper), mixKm, upperHKm: H };
}
export function aerosolOpticsFromObs(
  o: { aod550?: number; pm25?: number; pm10?: number; dust?: number; no2?: number; ozone?: number; pblM?: number; visibility?: number; visibilityObs?: number; visibilityObsWeight?: number; visibilityObsCapped?: boolean; humidity?: number; profileRhPct?: number[]; pressureMsl?: number; precipitation?: number; t2mC?: number; td2mC?: number },
  observerAglM = 0,
  groundM = 0,
): AerosolOptics | null {
  const ok = (v: number | undefined): v is number => v != null && Number.isFinite(v) && v >= 0;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const hg = hygroscopicGrowth(hazeLayerRh(o));
  // 지표 PM2.5/PM10·NO₂ 의 기둥 환산 계수(0.012 등)는 표준 혼합층 높이(1.5 km)를 전제합니다.
  // 겨울 해질녘 얕은 복사역전(예: pblM = 45 m)에 갇힌 도심 오염이 전체 대기 기둥(CAMS aod550)을 5배 과대 덮어쓰지 않도록
  // 경계층 깊이 비(pblFrac)를 곱합니다. 눈높이는 맨 끝에서 연직 분포(`mix`)로 — 눈 위로 남은 기둥만 셉니다.
  const pblM = ok(o.pblM) && o.pblM > 0 ? o.pblM : null;
  const pblFrac = pblM != null ? clamp(pblM / (HAZE_SCALE_HEIGHT_KM * 1000), 0.12, 1.35) : 1;
  const mixKm = pblFrac * HAZE_SCALE_HEIGHT_KM;
  let aod: number | null = null;
  const pm = ok(o.pm25) || ok(o.pm10) ? ((o.pm25 ?? 0) * 0.012 + Math.max(0, (o.pm10 ?? 0) - (o.pm25 ?? 0)) * 0.004) * hg : null;
  let pmAod = pm != null ? pm * pblFrac : null;
  if (pmAod != null && pblM == null && ok(o.aod550) && ok(o.visibility) && o.visibility >= 15000 && hg <= 1.05) {
    pmAod = Math.min(pmAod, Math.max(o.aod550, aodFromKoschmieder(o.visibility) * 1.35));
  }
  // 땅 붙은 안개층(2026-12-23): 시정이 입자(에어로졸)로 설명되는 것보다 나쁘고 공기가 포화에 가까우면, 그 초과 소광은 1.5 km 연무층이 아니라
  // 습도 단면이 말하는 얕은 층(대개 80~600 m)의 물방울 몫 — 기둥 두께로 바꾸지 않고 시정에서 소광을 바로 씀. 관측(공항) 시정이 있으면 그 무게만큼 예보 시정을 대신함.
  const spread = o.t2mC != null && o.td2mC != null && Number.isFinite(o.t2mC - o.td2mC) ? Math.max(0, o.t2mC - o.td2mC) : null;
  const near = (full: number, none: number) => { if (spread == null) return 1; const t = clamp((none - spread) / (none - full), 0, 1); return t * t * (3 - 2 * t); };
  const obsVisW = ok(o.visibilityObs) && o.visibilityObs > 0 ? clamp(Number.isFinite(o.visibilityObsWeight as number) ? (o.visibilityObsWeight as number) : 1, 0, 1) : 0;
  const obsShare = obsVisW > 0 && !o.visibilityObsCapped ? fogShareOf(o.visibilityObs as number) * near(2.5, 5) : 0;
  const fcShare = ok(o.visibility) && o.visibility > 0 ? fogShareOf(o.visibility) * near(0.8, 2.5) * Math.exp(-Math.max(0, o.precipitation ?? 0) / 0.2) : 0;
  if (ok(o.aod550)) aod = pmAod != null ? Math.max(o.aod550, pmAod) : o.aod550;
  else if (pmAod != null) aod = pmAod;
  else if (ok(o.visibility) && o.visibility > 0 && o.visibility < 60000) { const k = aodFromKoschmieder(o.visibility); aod = Math.min(k, 0.12) + Math.max(0, k - 0.12) * (1 - fcShare) * Math.min(1, pblFrac); }
  // 건조·흡습 에어로졸 기반 소광(particulateAod)을 기억해 두고, 시정 관측이 이를 초과하는 몫은 수적(안개·비안개) 비중으로 연속 혼합합니다.
  const particulateAod = aod;
  // 지표 소광(기둥 1.5 km 눈금): 땅 농도와 혼합층 높이를 둘 다 알면 PM 이 말하는 값, 아니면 기둥이 지수층이라 보고 기둥 그대로.
  const visOnly = !ok(o.aod550) && pmAod == null;
  let surfAod = pblM != null && pm != null ? pm : pblM != null && visOnly && aod != null ? Math.max(aod, 0.12 + (aod - 0.12) / Math.min(1, pblFrac)) : aod;
  const fogExtOf = (visM: number, share: number) => share > 0 ? (share * Math.max(0, aodFromKoschmieder(visM) - (surfAod ?? 0.12))) / HAZE_SCALE_HEIGHT_KM : 0;
  const fogExtKm = fogExtOf(o.visibility ?? 1e5, fcShare) * (1 - obsVisW) + fogExtOf(o.visibilityObs ?? 1e5, obsShare) * obsVisW;
  // 공항이 잰 시정(박무 · 안개 · 연무)은 모형 AOD · 입자 농도가 놓치는 물방울 연무도 포함한 직접 소광 측정 — 더 탁하면 그쪽을 씁니다(`aodFromKoschmieder`, H = `HAZE_SCALE_HEIGHT_KM`).
  // 단, 주변 공항이 전부 계기 상한(9999 · 6+SM · CAVOK, visibilityObsCapped)만 보고한 경우는 ">= 10km 맑음"이라는 뜻이므로 10km 박무(AOD ~0.61)로 덮어쓰지 않습니다.
  // 관측 시각에서 멀어질수록 visibilityObsWeight(1 -> 0)로 예보/배경 AOD 와 부드럽게 보간해 특정 분(예: 14:29)에 하늘 색이 뚝 끊기는 현상을 막습니다.
  if (!o.visibilityObsCapped && ok(o.visibilityObs) && o.visibilityObs > 0 && o.visibilityObs < 60000) {
    const obsAod = aodFromKoschmieder(o.visibilityObs);
    const w = o.visibilityObsWeight != null && Number.isFinite(o.visibilityObsWeight)
      ? Math.min(1, Math.max(0, o.visibilityObsWeight))
      : 1;
    if (w > 0) {
      // 시정은 땅에서 잰 소광 — 넘치는 몫은 혼합층 두께만큼만 기둥에 더합니다(전에는 늘 1.5 km 를 다 채웠음).
      const base = surfAod ?? 0.12;
      if (obsAod > base) {
        const add = (obsAod - base) * w * (1 - obsShare);
        surfAod = base + add;
        aod = (aod ?? 0.12) + add * Math.min(1, pblFrac);
      } else if (aod == null) {
        aod = obsAod * w; surfAod = aod;
      }
    }
  }
  let fog: GroundFog | undefined;
  if (fogExtKm > 0.02) {
    const depthM = fogDepthOf(o, groundM);
    fog = { extKm: fogExtKm, depthM, tau: (fogExtKm * Math.max(0, depthM - Math.max(0, observerAglM))) / 1000 };
  }
  if (aod == null && !fog) return null;
  const mix = hazeMixOf(aod ?? 0.12, surfAod ?? 0.12, pblM != null ? mixKm : null);
  const upK = observerAglM > 0 && Number.isFinite(observerAglM) ? observerAglM / 1000 : 0;
  const eyeFrac = upK > 0 ? (mix.mixTau * Math.max(0, 1 - upK / mix.mixKm) + (mix.col - mix.mixTau) * Math.exp(-upK / mix.upperHKm)) / Math.max(mix.col, 1e-6) : 1;
  aod = (aod ?? 0.12) * eyeFrac + (fog?.tau ?? 0);
  const fine = ok(o.pm25) && ok(o.pm10) && o.pm10 > 0 ? Math.min(1, o.pm25 / o.pm10) : 0.6;
  const dustShare = ok(o.dust) && ok(o.pm10) && o.pm10 > 0 ? Math.min(1, o.dust / o.pm10) : 0;
  const f = fine * (1 - dustShare);
  // 습윤 성장(hg: 1.0 → 2.65)에 따른 입자 반경 증가와 시정 초과분(수적 안개·비안개) 비중을 연속적으로 반영:
  // - 건조한 미세먼지/황사는 원래 α(0.3~1.6)와 낮은 ω₀를 유지
  // - 습도가 오르거나 수적 소광 비중이 커질수록 α는 0.05(무채색 대입자), g는 0.84, ω₀는 0.995로 부드럽게 이동
  const dryFrac = particulateAod != null ? clamp(particulateAod / Math.max(aod, 1e-4), 0, 1) : 1;
  const wetAlphaScale = Math.pow(hg, -0.45);
  const dryAlpha = clamp((0.3 + 1.1 * f) * wetAlphaScale, 0.25, 1.6);
  const alpha = clamp(dryAlpha * dryFrac + 0.05 * (1 - dryFrac), 0.05, 1.6);
  const dryG = 0.62 + 0.18 * (1 - f) + 0.06 * (1 - wetAlphaScale);
  const g = clamp(dryG * dryFrac + 0.84 * (1 - dryFrac), 0.55, 0.88);
  const dryOmega = clamp(0.93 + 0.05 * (1 - f) - 0.05 * dustShare, 0.84, 0.985);
  const omega = clamp(dryOmega * dryFrac + 0.995 * (1 - dryFrac), 0.84, 0.995);
  const out = applyTraceGasOptics(aod, alpha, g, omega, o.no2, o.ozone, pblFrac * eyeFrac);
  // 미량 기체가 더한 두께는 도심 스모그라 혼합층 몫으로.
  const gas = eyeFrac > 0.02 ? (out.aod - aod) / eyeFrac : 0;
  mix.col += gas; if (mix.mixTau > 0) mix.mixTau += gas;
  return fog ? { ...out, fog, mix } : { ...out, mix };
}
