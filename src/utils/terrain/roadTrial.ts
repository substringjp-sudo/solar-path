/**
 * roadTrial.ts — 입체 도로 시험판 스위치(기본 끔).
 *
 * 켜면 가까운 도로를 땅에 칠하는 대신, 도로 다듬기가 푼 높이를 그대로 가진 면(옆은 땅속까지 내린 벽)으로 놓고 그 밑의 땅을 살짝 낮춥니다.
 * 웹 주소 `?roads3d=1`, 앱 시험판 빌드 `EXPO_PUBLIC_ROADS3D=1`. 시작할 때 한 번 정해집니다.
 */
const on =
  (typeof window !== 'undefined' && /[?&]roads3d=1/.test(window.location?.search ?? '')) ||
  (typeof process !== 'undefined' && process.env.EXPO_PUBLIC_ROADS3D === '1');

export const roads3dOn = (): boolean => on;
