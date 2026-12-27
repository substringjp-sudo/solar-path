/**
 * riverTrial.ts — 물길 시험판 스위치(기본 끔).
 *
 * 켜면 지형 타일을 `dem-rivers` 층(물길이 아래로만 흐르게 미리 깎은 타일, `tools/geo/carve_rivers.py`)에서 먼저 찾고,
 * 없으면 예전 순서(dem → AWS)로 갑니다. 저장해 둔 원본과 섞이지 않게 캐시 이름도 따로 씁니다.
 * 웹 주소 `?rivers=1`/`?rivers=0`, 개발자 옵션(`localStorage`), 앱 시험판 빌드 `EXPO_PUBLIC_RIVERS=1`.
 */
const STORAGE_KEY = 'fs_dev_rivers';

function readInitial(): boolean {
  if (typeof window !== 'undefined') {
    const q = window.location?.search ?? '';
    if (/[?&]rivers=1/.test(q)) return true;
    if (/[?&]rivers=0/.test(q)) return false;
    try {
      const saved = window.localStorage?.getItem(STORAGE_KEY);
      if (saved === '1') return true;
      if (saved === '0') return false;
    } catch { /* ignore */ }
  }
  return typeof process !== 'undefined' && process.env.EXPO_PUBLIC_RIVERS === '1';
}

let on = readInitial();

export const riversOn = (): boolean => on;
/** 지형 타일 캐시 이름 앞가지(꺼져 있으면 빈 글자라 예전 캐시 그대로). */
export let RIVER_CACHE_TAG = on ? 'riv2_' : '';
export const getRiverCacheTag = (): string => (on ? 'riv2_' : '');

/** 개발자 옵션 토글에서 실행 중 값을 바꿉니다(지형 타일·셰이더 반영은 지역 다시 불러오기 또는 새로고침 필요). */
export function setRiversOverride(next: boolean): void {
  on = Boolean(next);
  RIVER_CACHE_TAG = on ? 'riv2_' : '';
  if (typeof window !== 'undefined') {
    try { window.localStorage?.setItem(STORAGE_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  }
}
