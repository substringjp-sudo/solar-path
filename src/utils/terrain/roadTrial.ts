/**
 * roadTrial.ts — 입체 도로 스위치(2026-12-29 부터 기본 켬).
 *
 * 가까운 도로를 땅에 칠하는 대신, 도로 다듬기가 푼 높이를 그대로 가진 면(옆은 땅속까지 내린 벽)으로 놓고 그 밑의 땅을 살짝 낮춥니다.
 * 끄기: 웹 주소 `?roads3d=0`, 개발자 옵션(`localStorage`), 앱 빌드 `EXPO_PUBLIC_ROADS3D=0`. 끄면 예전처럼 땅에 칠합니다.
 */
const STORAGE_KEY = 'fs_dev_roads3d';

function readInitial(): boolean {
  if (typeof window !== 'undefined') {
    const q = window.location?.search ?? '';
    if (/[?&]roads3d=1/.test(q)) return true;
    if (/[?&]roads3d=0/.test(q)) return false;
    try {
      const saved = window.localStorage?.getItem(STORAGE_KEY);
      if (saved === '1') return true;
      if (saved === '0') return false;
    } catch { /* ignore */ }
  }
  return !(typeof process !== 'undefined' && process.env.EXPO_PUBLIC_ROADS3D === '0');
}

let on = readInitial();

export const roads3dOn = (): boolean => on;

/** 개발자 옵션 토글에서 실행 중 값을 바꿉니다(도로 메시 반영은 지역 다시 불러오기 또는 새로고침 필요). */
export function setRoads3dOverride(next: boolean): void {
  on = Boolean(next);
  if (typeof window !== 'undefined') {
    try { window.localStorage?.setItem(STORAGE_KEY, on ? '1' : '0'); } catch { /* ignore */ }
  }
}
