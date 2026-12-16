import { Vector3 } from 'three';

/** 실험 '햇빛 사면 상승' uniform 두 개를 만들고(addSolarSlopeUniforms) 값을 쓰는(writeSolarSlope) 순수 도우미 — 생성 함수 크기 예산 때문에 밖에 둠. */
export const addSolarSlopeUniforms = (u: Record<string, { value: unknown }>) => { u.uSolarSlope = { value: 0 }; u.uSunENU = { value: new Vector3(0, 0, 1) }; };
export const writeSolarSlope = (u: Record<string, { value: unknown }>, strength: number, sunAltDeg: number, sunAzDeg: number) => {
  const alt = sunAltDeg * Math.PI / 180, az = sunAzDeg * Math.PI / 180;
  u.uSolarSlope.value = Math.max(0, Math.min(1, strength));
  (u.uSunENU.value as Vector3).set(Math.sin(az) * Math.cos(alt), Math.cos(az) * Math.cos(alt), Math.sin(alt));
};

