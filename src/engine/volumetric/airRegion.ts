/**
 * 구름 아래 공기 그늘의 지역 분포 — 관측점 하나의 그늘(cloudAirShade · cloudSkyT · farAirShade)을 화면 전체에 쓰지 않고,
 * 8방위 × 2고리(연무 지역 분포와 같은 자리) 값을 두어 시선이 지나는 공기의 평균과 그 자리의 값을 구합니다. 텍스처 없음.
 * 관측점 값은 예전 그대로이고(가운데), 고리 자료가 없으면 어디서나 관측점 값.
 */
import { DataUtils } from 'three';
import { REGION_RINGS_KM } from '../../utils/weather/regionRings';
import type { FarSunMap } from './farSun';
import { HAZE_EVAL_GLSL } from './hazeLayer';
import { macroMixAt } from './macroInput';
import { cloudShadeOf, deckTransOf } from './skyLight';
import type { MacroRingPoint, VolumetricLayerInput, VolumetricSceneInput } from './volumetricSceneCore';

const BANDS = ['low', 'mid', 'high'] as const;
type Band = (typeof BANDS)[number];
/** 관측점에 없고 둘레에만 있는 띠의 대표 종류(드문 구름 · 거의 다 덮은 구름)와 밑면 km */
const BAND_GENUS: Record<Band, { sparse: VolumetricLayerInput['genus']; deck: VolumetricLayerInput['genus']; baseKm: number }> = {
  low: { sparse: 'sc', deck: 'st', baseKm: 1.2 }, mid: { sparse: 'ac', deck: 'as', baseKm: 4 }, high: { sparse: 'ci', deck: 'cs', baseKm: 9 },
};
const DECK_COVER = 0.85;

/** 표의 자리 순서: 방위 k × 45°(북 → 동) 안에 고리 2개. (동, 북) km */
const SPOTS = Array.from({ length: 16 }, (_, i) => {
  const a = ((i >> 1) * Math.PI) / 4, r = REGION_RINGS_KM[i % 2];
  return { x: r * Math.sin(a), y: r * Math.cos(a), sigma: 0.35 * r };
});

function coverAt(pts: MacroRingPoint[], s: (typeof SPOTS)[number]): number {
  let sw = 0, sc = 0;
  for (const p of pts) {
    const a = (p.azimuthOffset * Math.PI) / 180, dx = p.distance * Math.sin(a) - s.x, dy = p.distance * Math.cos(a) - s.y;
    const d2 = dx * dx + dy * dy, w = Math.exp(-d2 / (2 * s.sigma * s.sigma)) + 1e-6 / (1 + d2);
    sw += w; sc += w * Math.min(1, Math.max(0, p.cover));
  }
  return sw > 0 ? sc / sw : 0;
}

export interface AirRegion {
  /** 방위마다 (그늘 50 km, 그늘 140 km, 확산광 몫 50 km, 확산광 몫 140 km) */
  q: number[];
  /** 둘레 구름의 대표 밑면(해발 km, 없으면 50) */
  baseKm: number;
}

/** 관측점과 같은 식(cloudShadeOf · deckTransOf)을 둘레 16곳의 운량으로 다시 계산. 고리 자료가 없으면 null. */
export function airRegionOf(p: Pick<VolumetricSceneInput, 'layers' | 'macro' | 'macroNext' | 'macroSpanMs' | 'date'>, sunAltDeg: number, waveTau?: number): AirRegion | null {
  const ring = p.macro;
  if (!ring || !BANDS.some((b) => (ring[b]?.length ?? 0) >= 12)) return null;
  const mix = p.macroNext ? macroMixAt(p.date, p.macroSpanMs) : 0;
  const wave = !!(p.layers[0]?.opts as { wave?: unknown } | undefined)?.wave;
  const tau = waveTau ?? (p.layers[0]?.opts as { wave?: { tauTarget?: number } } | undefined)?.wave?.tauTarget;
  const q = new Array<number>(32).fill(0);
  let bw = 0, bs = 0;
  SPOTS.forEach((s, i) => {
    const c: Partial<Record<Band, number>> = {};
    for (const b of BANDS) {
      const a = ring[b];
      if (!a || a.length < 12) continue;
      const n = p.macroNext?.[b], c0 = coverAt(a, s);
      c[b] = mix > 0 && n && n.length >= 12 ? c0 + (coverAt(n, s) - c0) * mix : c0;
    }
    // 채우기 덱은 저 · 중층을 합친 한 층
    if (wave) { c.low = 1 - (1 - (c.low ?? 0)) * (1 - (c.mid ?? 0)); delete c.mid; }
    const here: VolumetricLayerInput[] = [], seen = new Set<Band>();
    p.layers.forEach((L, k) => {
      const b = L?.band, at = b ? c[b] : undefined;
      let cover = L?.cover ?? 0;
      if (cover > 0 && b && at != null) {
        // 한 띠에 층이 여럿이면 가장 넓은 층에 대한 비율을 지킴
        const top = Math.max(...p.layers.filter((o) => o?.band === b).map((o) => o.cover));
        cover = at * (cover / top);
        seen.add(b);
      }
      // 채우기 덱의 운량은 이 자리 값을 씀(덱 전체의 평균 운량 표시는 뗌). 두께는 실제로 구운 값
      const wv = k === 0 ? (L?.opts as { wave?: { baseM?: number } } | undefined)?.wave : undefined;
      here.push(wv ? { ...L, cover, opts: { ...L.opts, wave: { baseM: wv.baseM } } as VolumetricLayerInput['opts'] } : { ...L, cover });
    });
    for (const b of BANDS) {
      const at = c[b] ?? 0;
      if (seen.has(b) || at < 0.02) continue;
      const g = BAND_GENUS[b];
      here.push({ genus: at > DECK_COVER ? g.deck : g.sparse, cover: at, baseKm: g.baseKm, band: b });
    }
    const sh = cloudShadeOf(here, sunAltDeg, tau), o = 4 * (i >> 1) + (i % 2);
    q[o] = sh.shade; q[o + 2] = Math.max(0.05, deckTransOf(here, tau));
    if (sh.baseKm < 50) { bw += sh.shade; bs += sh.shade * sh.repBaseKm; }
  });
  return { q, baseKm: bw > 0.05 ? bs / bw : 50 };
}

/** 낮은 해를 먼 구름이 가리는 몫(farAirShade)의 같은 표: (1 − 공기 T) × weight */
export function farAirRegionOf(map: FarSunMap, weight: number): number[] {
  const { data, width: n } = map.tex.image as { data: Uint16Array; width: number };
  const at = (i: number, j: number) => DataUtils.fromHalfFloat(data[(Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))) * 4 + 3]);
  const q = new Array<number>(32).fill(0);
  SPOTS.forEach((s, i) => {
    const u = (s.x / map.extentKm + 0.5) * n - 0.5, v = (s.y / map.extentKm + 0.5) * n - 0.5, a = Math.floor(u), b = Math.floor(v), fx = u - a, fy = v - b;
    const T = (at(a, b) * (1 - fx) + at(a + 1, b) * fx) * (1 - fy) + (at(a, b + 1) * (1 - fx) + at(a + 1, b + 1) * fx) * fy;
    q[4 * (i >> 1) + (i % 2)] = Math.min(1, Math.max(0, (1 - T) * weight));
  });
  return q;
}

/**
 * 앱 합성 셰이더용. HAZE_REGION_GLSL(volRegEN) 뒤에 둡니다. 값 = (구름 그늘, 확산광 몫, 먼 구름 그늘).
 * airR0 = (켜짐, 눈에서 구름 밑면까지 km). airShadeR · airSkyTR = 지금 화소의 시선이 지나는 공기의 평균(volAirSetRay 가 채움).
 */
export const AIR_REGION_GLSL = `
uniform vec4 airR[8];
uniform vec4 airF[8];
uniform vec2 airR0;
float airShadeR = 0.0, airSkyTR = 1.0;
vec3 volAirMean(vec2 en, float d0, float d1) {
  vec3 c = vec3(cloudAirShade, cloudSkyT, farAirShade);
  if (airR0.x > 0.5) {
    float L = length(en); vec2 az = volRegAz(en);
    int i = int(az.x), j = int(mod(az.x + 1.0, 8.0));
    float r0 = d0 * L, r1 = max(d1 * L, r0 + 0.05);
    c = vec3(volRegSeg(mix(airR[i], airR[j], az.y), c.xy, r0, r1), volRegSeg(mix(airF[i], airF[j], az.y), vec2(c.z, 0.0), r0, r1).x);
  }
  return clamp(c, 0.0, 1.0);
}
/** 눈에서 relKm(km 벡터)만큼 떨어진 자리의 값 */
vec3 volAirAt(vec3 relKm) { float d = length(relKm); return volAirMean(volRegEN(relKm / max(d, 1e-4)), d, d); }
void volAirSetRay(vec3 rd, float km) {
  float s = dot(rd, normalize(vCameraPosition));
  // 하늘 시선은 구름 밑면까지의 공기만 그늘에 듦
  float shell = (sqrt(s * s + 2.0 * max(airR0.y, 0.02) / 6360.0) - s) * 6360.0;
  vec3 a = volAirMean(volRegEN(rd), 0.0, km < 1e8 ? min(km, 200.0) : clamp(shell, 0.05, 120.0));
  airShadeR = max(a.x, a.z); airSkyTR = a.y;
}
`;

const swap = (src: string, from: string, to: string): string => {
  if (!src.includes(from)) throw new Error(`airRegion: 연무 식에서 '${from}' 을 찾지 못함`);
  return src.split(from).join(to);
};
/** 연무 식(hazeLayer)이 관측점 그늘 대신 시선의 그늘을 읽게 한 것 */
export const HAZE_EVAL_REGION_GLSL = swap(swap(HAZE_EVAL_GLSL, 'max(cloudAirShade, farAirShade)', 'airShadeR'), 'cloudSkyT', 'airSkyTR');
