/** atmosphere.ts 분할 조각 — 같은 모양으로 atmosphere.ts 가 다시 내보냅니다. */
import { directBeamRGB, airMass, clamp01, type RGB } from './sunsetPhysics';
import { getTuning } from './skyTuning';
import { CLOUD_G, SCALE_HEIGHT_KM } from './atmosphereParams';
import { skyRadiance } from './atmosphereSky';


/**
 * 원경 대기 투시(aerial perspective) 세기. 1.0 = 물리 그대로.
 * 관측자와 구름 사이의 대기가 구름을 흐리게 하고 하늘색을 덧씌웁니다.
 * 200km 밖 구름이 지평선 연무에 잠겨 실루엣만 남는 현상이 여기서 나옵니다.
 */
export const AERIAL_STRENGTH = 1.0;

/**
 * 그늘진 구름이 황혼에 받는 두 환경광의 비중 (docs/CLOUD_PHYSICS.md §5).
 *
 * 구름 아랫면·그늘면은 반구를 봅니다. 그 반구의 절반쯤은 지평선 노을빛이고
 * 절반쯤은 머리 위 천공빛이라, 두 광원을 각각 이 비중으로 더합니다.
 *
 * **채널별 가중치가 아닙니다.** 예전에는 `[R,G,B] = [0.28, 0.15, 0.45]`로
 * 지평선빛의 R·G와 천공빛의 B만 뽑아 섞었는데, 녹색 가중치가 적·청의 절반이라
 * **없는 자홍색을 만들어 냈습니다** — 태양 -4°에서 층적운 그늘면의 72%가
 * rgb(193,0,93)으로 덮였습니다. 실제 황혼 구름 그늘은 회보라·회갈색이지
 * 마젠타가 아닙니다.
 *
 * 지금은 두 광원의 **RGB 전체**를 더합니다. 색은 광원이 정하고, 여기 상수는
 * 세기만 정합니다.
 */
export const TWILIGHT_TINT_HORIZON = 0.22;
export const TWILIGHT_TINT_ZENITH = 0.38;

/**
 * 구름 도감(CloudPreset)의 scattering 값에서 광학두께를 역산합니다.
 *
 * Why: 도감에는 종류별 "투과율"이 적혀 있고(예: 권운 95%), 사용자에게도 그렇게
 * 보여줍니다. 2-stream 투과율 T = 2/(τ(1-g)+2)를 τ에 대해 풀면, 도감에 적힌
 * 그 숫자가 화면에서 실제로 성립합니다. 즉 도감과 렌더가 어긋나지 않습니다.
 *
 * docs/CLOUD_PHYSICS.md의 τ 공식과도 정합합니다. 문서는 τ에 k=0.25를 곱해
 * 쓰는데, 여기서는 (1-g)=0.15가 같은 역할을 하므로 유효 광학두께가 비슷합니다.
 *
 * @param scattering 도감의 투과율 (0~1)
 * @param cover      구름량 (0~1) — 부분적으로 낀 구름은 더 얇게
 */
export function cloudOpticalDepthFromDb(scattering: number, cover: number): number {
  const s = Math.max(0.02, Math.min(0.98, scattering));
  const tauEff = 2 / s - 2;              // 2-stream 역산
  const tau = tauEff / (1 - CLOUD_G);
  // 구름량이 적으면 광학적으로도 얇아집니다.
  return Math.max(0.03, tau * (0.25 + 0.75 * clamp01(cover)));
}

/** 태양 상수 (W/m²) */
export const SOLAR_CONSTANT = 1361;

/**
 * **직달광을 하늘과 같은 눈금으로 올리는 배수.**
 *
 * ## 왜 필요한가 — 직달에는 태양 상수가 빠져 있었습니다
 *
 * directBeamRGB 가 돌려주는 것은 **투과율**입니다 (0~1). 대기가 얼마나
 * 깎아 먹는지만 있고, 깎이기 전의 절대 밝기가 없습니다. 반면 하늘 쪽
 * skyRadiance 는 사진에 맞춰 눈금이 잡힌 복사휘도입니다. 둘을 그대로
 * 더하면 **직달이 확산보다 어두운** 세상이 됩니다:
 *
 *   해 30° 에서 하늘 L̄ = 0.74, 수평면 직달 = beam·sin/π = 0.10
 *   → 직달/확산 = 0.14. 실제 맑은 하늘은 3.7 입니다.
 *
 * 스물여섯 배가 통째로 빠져 있었던 것이고, 이것이 낮 지형에 입체감이 없던
 * 진짜 원인입니다 — 사면이 향을 바꿔도 움직이는 몫이 전체의 12% 뿐이라
 * 어느 쪽을 보든 같은 밝기가 나옵니다.
 *
 * ## 값의 근거 — 하나의 상수로 맞는가
 *
 * 필요한 배수는 "물리 직달/확산 비"를 우리 눈금으로 되돌린 값입니다:
 *
 *   S(고도) = ρ(고도) · π · L̄ / (beam · sin(고도))
 *
 * ρ 는 이 파일이 이미 쓰는 Meinel & Meinel 짝: 직달 0.7^(AM^0.678),
 * 확산 0.3·(1 − 0.7^AM). 태양 고도 6°~80° 에서 재면
 *
 *   80° 35.7 · 60° 25.7 · 40° 24.8 · 20° 22.7 · 10° 25.7 · 6° 30.2
 *
 * 중앙값 26, 폭 22.7~35.7. **상수 하나로 −12%/+37% 안에 듭니다** — 빠져
 * 있던 것이 고도에 따라 변하는 무엇이 아니라 그냥 눈금이었다는 뜻입니다.
 *
 * ⚠ 4° 아래에서는 S 가 발산합니다 (3° 45, 1° 110). Meinel 의 확산 근사가
 * 큰 대기질량에서 무너지기 때문입니다. 그 자리에서는 sin(고도) 가 작아
 * 직달 항 자체가 거의 0 이라 화면에 안 나타납니다. 억지로 맞추려고 고도별
 * 곡선을 넣지 않습니다 — 근거가 없는 자리입니다.
 */
export const SOLAR_BEAM_SCALE = 26;

/** groundLighting 이 지형 셰이더에 넘길 한 벌. */
export interface GroundLighting {
  /** 수평면 총조도 / π (하늘 + 직달의 수평면 몫). uSurfaceIrr 로 갑니다. */
  surfaceIrr: RGB;
  /** 직달 복사휘도 × 태양 가림률. uSunRadiance 로 갑니다. */
  sunRadiance: RGB;
  /** 평균 밝기를 그대로 지키는 노출 보정. uExposure 에 곱합니다. */
  exposure: number;
}

/**
 * 지형 조명 한 벌 — **직달을 물리 비율로 올리고, 노출로 되맞춥니다.**
 *
 * 배수만 올리면 낮 화면이 통째로 날아갑니다. 그래서 같은 자리에서 노출을
 * 나눕니다: 평평하고 위를 보는 지면의 밝기는 **정확히 그대로**이고, 기울어진
 * 곳만 밝고 어두워집니다. 바꾸려던 것이 딱 그것입니다.
 *
 *   보정 = (L̄ + beam·sin/π) / (L̄ + S·beam·sin/π)
 *
 * 휘도로 한 번만 계산해 세 채널에 같이 겁니다 — 채널마다 따로 하면 노출이
 * 색을 바꿔 버립니다.
 */
/** 구름이 가린 직달 중 하늘 전체로 확산되어 내려오는 몫(두꺼운 구름 투과 ~0.3~0.5 중 확산분). */
export const CLOUD_DIFFUSE_GAIN = 0.35;

export function groundLighting(
  sunAltDeg: number,
  skyMean: RGB,
  beam: RGB,
  sunTransmittance = 1,
  diffuseTransmittance = 1
): GroundLighting {
  const sunT = clamp01(sunTransmittance);
  const diffT = clamp01(diffuseTransmittance);
  const sinAlt = Math.max(0, Math.sin((sunAltDeg * Math.PI) / 180));
  const direct = (sinAlt * sunT) / Math.PI;
  const lum = (c: RGB) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const S = SOLAR_BEAM_SCALE;

  // 구름·안개가 가린 직달은 다중 산란을 거치며 방향성과 붉은 노을 채도를 연속적으로 잃고 무채색 확산광으로 내려옴.
  // 두꺼운 비구름(diffT 작음)일수록 확산 투과 몫도 줄어들어 흐린 해질녘 바닥이 갑자기 붉고 환해지지 않음.
  const blocked = (sinAlt * (1 - sunT)) / Math.PI;
  const beamL = lum(beam);
  const desat = CLOUD_DIM_DESAT * (1 - sunT);
  const diffGain = CLOUD_DIFFUSE_GAIN * (0.25 + 0.75 * diffT);
  const scatR = beam.r + (beamL - beam.r) * desat;
  const scatG = beam.g + (beamL - beam.g) * desat;
  const scatB = beam.b + (beamL - beam.b) * desat;
  const sky: RGB = {
    r: skyMean.r + diffGain * S * scatR * blocked,
    g: skyMean.g + diffGain * S * scatG * blocked,
    b: skyMean.b + diffGain * S * scatB * blocked,
  };
  const before = lum(skyMean) + lum(beam) * direct;
  const after = lum(sky) + S * lum(beam) * direct;

  return {
    surfaceIrr: {
      r: sky.r + S * beam.r * direct,
      g: sky.g + S * beam.g * direct,
      b: sky.b + S * beam.b * direct,
    },
    sunRadiance: { r: S * beam.r * sunT, g: S * beam.g * sunT, b: S * beam.b * sunT },
    exposure: before / Math.max(1e-6, after),
  };
}

/** 구름 아래에서 하늘빛이 잃는 채도 비율 */
export const CLOUD_DIM_DESAT = 0.85;
/** 구름이 완전히 덮었을 때 남는 하늘빛 밝기 */
export const CLOUD_DIM_FLOOR = 0.30;

/**
 * 구름층 아래로 들어간 하늘빛.
 *
 * 두꺼운 구름 아래에서는 노을이 보이지 않습니다. 빛이 구름 안에서 여러 번
 * 산란되며 방향성과 색을 모두 잃기 때문입니다. 이 보정이 없으면 스카이돔과
 * 구름 ambient가 맑은 날의 복사휘도를 그대로 쓰고, 8/8 일몰이 시뻘겋게 탑니다.
 *
 * 스카이돔(GLSL)과 구름 배치(TS)가 **같은 식**을 써야 하므로 여기 한 번만 둡니다.
 *
 * @param diffuseFactor 구름 기둥의 확산 투과율 (1 = 맑음, 0 = 완전 차폐)
 */
export function applyCloudDimming(c: RGB, diffuseFactor: number): RGB {
  const blocked = Math.max(0, Math.min(1, 1 - diffuseFactor));
  if (blocked <= 0) return c;
  const grey = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const tune = getTuning();
  const desat = blocked * tune.cloudDimDesat;
  const scale = 1 + (tune.cloudDimFloor - 1) * blocked;
  return {
    r: (c.r + (grey - c.r) * desat) * scale,
    g: (c.g + (grey - c.g) * desat) * scale,
    b: (c.b + (grey - c.b) * desat) * scale,
  };
}

/**
 * 맑은 하늘 직달일사(DNI) 근사 — Meinel & Meinel (1976).
 *
 *   DNI_clear = S0 · 0.7^(AM^0.678)
 *
 * 간단하지만 실측과 10% 내로 맞고, 무엇보다 **절대값**을 줍니다.
 * 이게 있어야 API가 주는 DNI를 "구름이 얼마나 가렸나"로 번역할 수 있습니다.
 */
export function clearSkyDNI(sunAltDeg: number): number {
  if (sunAltDeg <= 0.5) return 0;
  const am = airMass(sunAltDeg);
  return SOLAR_CONSTANT * Math.pow(0.7, Math.pow(am, 0.678));
}

/** DNI 측정이 의미를 갖는 최대 경사 광학두께. 이 위는 직달광이 0으로 죽습니다. */
export const DNI_TAU_CEILING = 6.5;

export interface DniTauResult {
  /** 역산한 연직 광학두께 */
  tauVert: number;
  /**
   * 측정 한계에 닿았는가.
   *
   * `true`면 "τ가 최소 이만큼은 된다"는 **하한**일 뿐 정확한 값이 아닙니다.
   * 이때는 도감 τ를 그대로 쓰고, `false`일 때만 관측을 신뢰해 값을 끌어옵니다.
   */
  saturated: boolean;
}

/**
 * 관측된 DNI에서 **구름 기둥의 광학두께**를 역산합니다.
 *
 *   T_beam  = DNI / DNI_clear        (구름을 통과한 직달 투과율)
 *   τ_slant = −ln(T_beam)            (경사 경로 광학두께)
 *   τ_vert  = τ_slant · sin(고도각)   (연직 환산)
 *
 * **분해능 한계를 반드시 이해하고 쓰십시오.** 직달광은 Beer-Lambert로 죽으므로
 * τ가 조금만 커져도 DNI가 0에 붙습니다. 태양 45°에서:
 *
 *   τ=3(권운)   → 직달 1.4e-2      ← 측정 가능
 *   τ=30(고층운) → 직달 3.8e-19     ← 이미 0
 *   τ=110(난층운)→ 직달 2.8e-68     ← 완전히 0
 *
 * 즉 DNI는 τ ≲ 5까지만 분해합니다. 그 위는 전부 "0"으로 같아 보입니다.
 * 따라서 DNI의 쓸모는 **"예보는 흐림인데 실제로는 해가 비친다"** 를 잡아내는
 * 것이지, 두꺼운 구름의 두께를 재는 것이 아닙니다.
 */
export function cloudTauFromDNI(
  observedDNI: number | undefined,
  sunAltDeg: number
): DniTauResult | null {
  if (observedDNI == null || !isFinite(observedDNI)) return null;
  // 태양이 낮으면 DNI 자체가 작아 잡음이 지배합니다.
  if (sunAltDeg < 5) return null;

  const clear = clearSkyDNI(sunAltDeg);
  if (clear <= 1) return null;

  const ratio = Math.min(1, observedDNI / clear);
  const floor = Math.exp(-DNI_TAU_CEILING);
  const saturated = ratio <= floor;

  const T = Math.max(floor, ratio);
  if (T >= 0.995) return { tauVert: 0, saturated: false }; // 완전한 맑음

  const tauSlant = -Math.log(T);
  const tauVert = tauSlant * Math.sin(Math.max(5, sunAltDeg) * (Math.PI / 180));
  return { tauVert: Math.max(0, tauVert), saturated };
}

