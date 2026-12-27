/**
 * cloudBeam.ts — 구름층이 해를 가리는 정도를 계산하는 한 곳.
 *
 * 전에는 공기 그늘 · 땅과 해 원반 · 확산 투과 · 위층이 아래층을 가리는 몫이 저마다 두께와 불투명도를 정해, 중층이 다 덮은 날
 * 땅에는 해가 0 인데 그 아래 공기에는 40 % 가 남았음. 이제 두께 · 덮임을 여기서만 정하고 아래 세 값만 다름(물리적으로 다른 양):
 *   beam     땅 · 공기에 닿는 직사광(얼음 구름이 앞으로만 흩은 빛 포함) — 화면의 구름 그림자(GLSL cloudGroundTrans)와 같은 식의 평균
 *   disc     흩어지지 않고 곧장 온 빛 = 해 원반
 *   diffuse  여러 번 흩어져 내려온 빛까지 합친 몫(두-흐름)
 */
import { GENUS } from './cloudGenus';
import { OPTICS_RATIOS } from './opticsRatios';
import type { VolumetricLayerInput } from './volumetricSceneCore';

/** 층 평균 밀도 ÷ 층 최대 밀도: 광학두께 = densityScale(1/m) × 두께(m) × 이 값 */
export const COLUMN_FILL = OPTICS_RATIOS.cloud.columnFill;
/** 그림자 식의 상수(GLSL cloudGroundTrans 에도 같은 값이 들어감). slantSinMin: 비스듬한 길 1/sin(해 높이)의 바닥, ice: 앞으로 흩은 빛을 뺀 몫, iceMin: 얼음 구름 그늘의 바닥 */
export const BEAM = OPTICS_RATIOS.cloud.beam;

type Layer = Pick<VolumetricLayerInput, 'genus' | 'cover' | 'opts' | 'thicknessM'>;
type Layers = readonly (Layer | null | undefined)[];

export const isIceGenus = (g: string | null | undefined): boolean => g === 'ci' || g === 'cs' || g === 'cbanvil';

/** 밀도 · 두께 → 연직 광학두께 */
export const columnTau = (densityScale: number, thicknessM: number): number => COLUMN_FILL * densityScale * thicknessM;

export interface CloudColumn { tau: number; cover: number; ice: boolean }

/** 한 층의 연직 광학두께와 덮은 비율. 없는 층이면 null. waveTau: 채우기 덱에 실제로 구운 광학두께. */
export function cloudColumnOf(L: Layer | null | undefined, waveTau?: number): CloudColumn | null {
  if (!L || !L.genus || !(L.cover > 0)) return null;
  const g = GENUS[L.genus], wave = (L.opts as { wave?: { cover?: number; tauTarget?: number } } | undefined)?.wave;
  const target = wave?.tauTarget;
  const measured = typeof target === 'number' && target > 0;
  const tau = wave && waveTau != null && Number.isFinite(waveTau) ? waveTau : measured ? target : columnTau(L.opts?.densityScale ?? g.densityScale, L.thicknessM ?? g.height);
  // 일사로 잰 덱의 τ 는 하늘 전체의 평균이라 틈까지 이미 들어 있음
  const cover = wave ? (measured ? 1 : Math.max(L.cover, wave.cover ?? 0)) : L.cover;
  return { tau: Math.max(0, tau), cover: Math.min(1, cover), ice: isIceGenus(L.genus) };
}

const under = (c: CloudColumn, t: number): number => 1 - c.cover * (1 - t);
/** 물구름을 비스듬히 지나는 길이의 배수 1/sin(해 높이) — GLSL cloudGroundTrans 의 slant 와 같은 식 */
export const beamSlantOf = (sunAltDeg: number): number => 1 / Math.max(BEAM.slantSinMin, Math.sin((sunAltDeg * Math.PI) / 180));
/** 한 층 아래에 남는 직사광 */
export const beamUnder = (c: CloudColumn, sunAltDeg: number): number => {
  const t = Math.exp(-Math.min(BEAM.tauMax, c.tau * (c.ice ? BEAM.ice : beamSlantOf(sunAltDeg))));
  return under(c, c.ice ? Math.max(BEAM.iceMin, t) : t);
};
/** 한 층 아래에 남는 빛(흩어진 빛 포함): 두-흐름 1/(1 + 0.75·(1−g)·τ), g = 0.85 */
export const diffuseUnder = (c: CloudColumn): number => under(c, Math.max(0.05, 1 / (1 + 0.1125 * c.tau)));

const product = (layers: Layers, waveTau: number | undefined, f: (c: CloudColumn) => number): number =>
  layers.reduce((T, L) => { const c = cloudColumnOf(L, waveTau); return c ? T * f(c) : T; }, 1);

/** 구름을 지나 땅 · 공기에 닿는 직사광의 평균 몫 */
export const cloudBeamOf = (layers: Layers, sunAltDeg: number, waveTau?: number): number => product(layers, waveTau, (c) => beamUnder(c, sunAltDeg));
/** 해 원반이 비쳐 보이는 몫. 해가 낮을수록 구름을 비스듬히 길게 지남 */
export const cloudDiscOf = (layers: Layers, sunAltDeg: number, waveTau?: number): number => {
  const s = Math.max(0.06, Math.sin((Math.max(0, sunAltDeg) * Math.PI) / 180));
  return product(layers, waveTau, (c) => under(c, Math.exp(-Math.min(25, c.tau / s))));
};
/** 구름층을 지난 확산빛까지 합친 몫 */
export const cloudDiffuseOf = (layers: Layers, waveTau?: number): number => product(layers, waveTau, diffuseUnder);
