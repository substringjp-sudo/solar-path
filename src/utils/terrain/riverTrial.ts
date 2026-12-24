/**
 * riverTrial.ts — 물길 시험판 스위치(기본 끔).
 *
 * 켜면 지형 타일을 `dem-rivers` 층(물길이 아래로만 흐르게 미리 깎은 타일, `tools/geo/carve_rivers.py`)에서 먼저 찾고,
 * 없으면 예전 순서(dem → AWS)로 갑니다. 저장해 둔 원본과 섞이지 않게 캐시 이름도 따로 씁니다.
 * 웹 주소 `?rivers=1`, 앱 시험판 빌드 `EXPO_PUBLIC_RIVERS=1`. 시작할 때 한 번 정해집니다.
 */
const on =
  (typeof window !== 'undefined' && /[?&]rivers=1/.test(window.location?.search ?? '')) ||
  (typeof process !== 'undefined' && process.env.EXPO_PUBLIC_RIVERS === '1');

export const riversOn = (): boolean => on;
/** 지형 타일 캐시 이름 앞가지(꺼져 있으면 빈 글자라 예전 캐시 그대로). */
export const RIVER_CACHE_TAG = on ? 'riv2_' : '';
