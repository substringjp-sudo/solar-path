/** 태양의 겉보기 반지름(라디안) — 지구–태양 거리(근일점 1월 초 ↔ 원일점 7월 초)에 따라 0.2635°~0.2719°. 관측 위치 · 고도와는 무관(태양은 사실상 무한히 멂). */
export function sunAngularRadiusRad(dateMs: number): number {
  const doy = (dateMs - Date.UTC(new Date(dateMs).getUTCFullYear(), 0, 0)) / 86400000;
  const rAu = 1 - 0.01672 * Math.cos((2 * Math.PI * (doy - 3)) / 365.25);
  return (0.266 * Math.PI / 180) / rAu;
}
