/**
 * biomeProfile.ts — 위도·경도 기반 전역 경량 바이옴 프로파일 LUT.
 *
 * 외부 텍스처나 네트워크 요청 없이 O(1) 순수 수학 커널만으로
 * 사막/건조(aridity), 화산/현무암(volcanic), 열대 우림(tropical), 아한대/타이가(boreal)
 * 4개 연속 가중치(0..1)를 산출해 지형 셰이더(`uBiomeParams`)로 전달합니다.
 */

export interface BiomeProfile {
  /** 0..1 건조·사막·스텝 지수 (사하라·아라비아·고비·호주 내륙·모하비·아타카마 등) */
  aridity: number;
  /** 0..1 화산·현무암·화산재 지수 (제주·울릉·백두·후지/일본 화산대·아이슬란드·하와이·안데스 등) */
  volcanic: number;
  /** 0..1 열대 다우림 지수 */
  tropical: number;
  /** 0..1 아한대 침엽수림·툰드라 지수 */
  boreal: number;
}

interface RegionKernel {
  lat: number;
  lon: number;
  rLat: number;
  rLon: number;
  weight: number;
}

const VOLCANIC_ZONES: readonly RegionKernel[] = [
  // 한반도 및 인근 화산 지대
  { lat: 33.38, lon: 126.53, rLat: 0.42, rLon: 0.62, weight: 0.95 }, // 제주도 · 한라산
  { lat: 37.50, lon: 130.86, rLat: 0.22, rLon: 0.28, weight: 0.90 }, // 울릉도
  { lat: 42.00, lon: 128.05, rLat: 0.85, rLon: 1.05, weight: 0.90 }, // 백두산 · 개마 화산대
  // 일본 열도 화산호
  { lat: 35.36, lon: 138.73, rLat: 0.85, rLon: 0.95, weight: 0.95 }, // 후지산 · 이즈
  { lat: 32.35, lon: 130.90, rLat: 1.65, rLon: 1.30, weight: 0.85 }, // 규슈(아소·사쿠라지마)
  { lat: 39.20, lon: 140.70, rLat: 2.20, rLon: 1.10, weight: 0.65 }, // 도호쿠 화산대
  { lat: 43.10, lon: 142.80, rLat: 1.45, rLon: 2.10, weight: 0.72 }, // 홋카이도 화산대
  // 대서양·태평양·유럽·미주·동남아 주요 화산대
  { lat: 64.90, lon: -18.50, rLat: 2.40, rLon: 5.20, weight: 1.00 }, // 아이슬란드
  { lat: 19.85, lon: -155.60, rLat: 1.50, rLon: 2.10, weight: 1.00 }, // 하와이
  { lat: 28.30, lon: -16.50, rLat: 1.30, rLon: 2.40, weight: 0.95 }, // 카나리아 제도
  { lat: 38.40, lon: 14.80, rLat: 1.50, rLon: 1.60, weight: 0.85 }, // 에트나 · 베수비오
  { lat: 44.50, lon: -121.80, rLat: 4.50, rLon: 1.50, weight: 0.78 }, // 캐스케이드 산맥
  { lat: 55.50, lon: 160.00, rLat: 4.20, rLon: 2.60, weight: 0.92 }, // 캄차카 반도
  { lat: -7.60, lon: 111.00, rLat: 2.20, rLon: 6.50, weight: 0.88 }, // 인도네시아 자바·발리
  { lat: 0.50, lon: 100.50, rLat: 4.50, rLon: 2.50, weight: 0.78 }, // 수마트라 화산호
  { lat: 14.00, lon: 121.50, rLat: 2.80, rLon: 1.80, weight: 0.75 }, // 필리핀 루손
  { lat: -18.50, lon: -68.50, rLat: 6.50, rLon: 2.40, weight: 0.85 }, // 중부 안데스
  { lat: -38.50, lon: -71.50, rLat: 5.50, rLon: 1.80, weight: 0.82 }, // 남부 안데스
  { lat: 38.50, lon: -28.00, rLat: 1.40, rLon: 2.40, weight: 0.92 }, // 아조레스
  { lat: -21.10, lon: 55.50, rLat: 0.70, rLon: 0.80, weight: 0.95 }, // 레위니옹
  { lat: -2.50, lon: 36.80, rLat: 3.20, rLon: 2.20, weight: 0.72 }, // 동아프리카 지구대 · 킬리만자로
];

const ARID_ZONES: readonly RegionKernel[] = [
  { lat: 23.5, lon: 12.0, rLat: 9.5, rLon: 23.0, weight: 1.00 },   // 사하라 사막
  { lat: 23.0, lon: 46.5, rLat: 8.5, rLon: 11.0, weight: 0.98 },   // 아라비아 사막
  { lat: 32.0, lon: 55.5, rLat: 6.5, rLon: 9.0, weight: 0.85 },    // 이란 고원 · 다슈트
  { lat: 41.5, lon: 62.0, rLat: 6.0, rLon: 11.0, weight: 0.78 },   // 중앙아시아 카라쿰·키질쿰
  { lat: 41.5, lon: 93.0, rLat: 6.0, rLon: 14.0, weight: 0.90 },   // 타클라마칸 · 고비 사막
  { lat: 27.0, lon: 71.5, rLat: 4.5, rLon: 5.0, weight: 0.85 },    // 타르 사막
  { lat: -24.5, lon: 133.0, rLat: 8.5, rLon: 14.0, weight: 0.95 }, // 호주 아웃백
  { lat: 32.5, lon: -112.5, rLat: 5.5, rLon: 7.5, weight: 0.90 },  // 모하비 · 소노라 · 치와와
  { lat: 39.5, lon: -116.5, rLat: 4.5, rLon: 5.5, weight: 0.72 },  // 그레이트 베이슨
  { lat: -23.0, lon: -69.5, rLat: 6.0, rLon: 2.8, weight: 0.96 },  // 아타카마 사막
  { lat: -23.5, lon: 18.0, rLat: 6.5, rLon: 6.0, weight: 0.88 },   // 나미브 · 칼라하리
  { lat: -44.0, lon: -68.5, rLat: 6.5, rLon: 4.0, weight: 0.70 },  // 파타고니아 스텝
  { lat: 8.0, lon: 46.5, rLat: 5.5, rLon: 6.0, weight: 0.82 },     // 아프리카의 뿔
];

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function wrapDeltaLon(lonA: number, lonB: number): number {
  let d = lonA - lonB;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

function evalZoneMax(lat: number, lon: number, zones: readonly RegionKernel[]): number {
  let best = 0;
  for (let i = 0; i < zones.length; i++) {
    const z = zones[i];
    const dLat = (lat - z.lat) / z.rLat;
    if (Math.abs(dLat) > 2.2) continue;
    const dLon = wrapDeltaLon(lon, z.lon) / z.rLon;
    if (Math.abs(dLon) > 2.2) continue;
    const r2 = dLat * dLat + dLon * dLon;
    if (r2 >= 4.84) continue;
    const v = z.weight * Math.exp(-r2 * 1.15);
    if (v > best) best = v;
  }
  return clamp01(best);
}

export function computeBiomeProfile(lat: number, lon: number): BiomeProfile {
  const safeLat = Number.isFinite(lat) ? lat : 37.5665;
  const safeLon = Number.isFinite(lon) ? lon : 126.978;
  const absLat = Math.abs(safeLat);

  const aridity = evalZoneMax(safeLat, safeLon, ARID_ZONES);
  const volcanic = evalZoneMax(safeLat, safeLon, VOLCANIC_ZONES);
  const tropical = clamp01(smoothstep(26, 8, absLat) * (1 - aridity * 0.90));
  const boreal = clamp01(smoothstep(50, 66, absLat) * (1 - aridity * 0.70));

  return { aridity, volcanic, tropical, boreal };
}
