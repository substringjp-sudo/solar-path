/**
 * src/engine/terrain/terrainPassKey.ts — 지형 거리/조명 패스를 다시 그릴지 정하는 키.
 *
 * 전에는 연결 코드(SkyScene3D/skyScene3DGlVolStep)가 지형·건물 uniform 을 직접 읽어 키를 만들었습니다.
 * 키에 무엇이 들어가는지가 곧 "무엇이 바뀌면 지형을 다시 굽는가"의 계약이라 엔진 쪽에 둡니다.
 */
export interface TerrainKeySource {
  mesh: { visible: boolean; uuid: string };
  material: { uniforms: Record<string, { value: any }> };
}
export interface BuildingKeySource {
  mesh: { visible: boolean };
  material: { uniforms: Record<string, { value: any }> };
  geomSerial: () => number;
}

/** 해 방향 키. 깊은 밤(< -6.5°)에는 직달광이 0이라 해 각도 대신(달이 밝을 때만) 달 각도를 넣는다. */
export function lightDirKeyOf(sunAltDeg: number, sunAzDeg: number, qSunStep: number, terrain: TerrainKeySource | null | undefined, building: BuildingKeySource | null | undefined): string {
  if (sunAltDeg >= -6.5) return `${Math.round(sunAltDeg * qSunStep)}|${Math.round(sunAzDeg * qSunStep)}`;
  const tu = terrain?.material.uniforms ?? building?.material.uniforms;
  const mAltRad = (tu?.uMoonAltRad?.value as number | undefined) ?? -1;
  const mRadVec = tu?.uMoonRadiance?.value as { lengthSq(): number } | undefined;
  if (mAltRad > -0.02 && mRadVec && mRadVec.lengthSq() > 1e-8) {
    const mAltDeg = (mAltRad * 180) / Math.PI;
    const mAzDeg = (((tu?.uMoonAzRad?.value as number | undefined) ?? 0) * 180) / Math.PI;
    return `night|m:${Math.round(mAltDeg * qSunStep)}|${Math.round(mAzDeg * qSunStep)}`;
  }
  return 'night|0';
}

export function terrainPassKeyOf(a: { viewKey: string; lightDirKey: string; terrain: TerrainKeySource | null | undefined; building: BuildingKeySource | null | undefined; urbanSerial: number; demSerial: number }): string {
  const terrainOn = !!a.terrain?.mesh.visible;
  const bldSerial = a.building?.mesh.visible ? a.building.geomSerial() : -1;
  const u = a.terrain?.material.uniforms;
  const bu = a.building?.material.uniforms;
  const qSnow = Math.round(((u?.uSnowCover?.value as number | undefined) ?? 0) * 50);
  const qSnowLine = Math.round(((u?.uSnowLineM?.value as number | undefined) ?? 6000) / 25);
  const qWinGlow = Math.round(((bu?.uWinGlow?.value as number | undefined) ?? 0) * 20);
  const qWinRate = Math.round(((bu?.uWinRate?.value as number | undefined) ?? 0) * 20);
  const cityOn = ((u?.uCityPatchValid?.value as number | undefined) ?? 0) > 0.5 ? 1 : 0;   // 먼 도시 땅색이 불빛 지도를 읽음
  return `${a.viewKey}|${cityOn}|${a.lightDirKey}|${a.terrain?.mesh.uuid ?? ''}|${terrainOn ? 1 : 0}|${bldSerial}|${a.urbanSerial}|${a.demSerial}|${qSnow}|${qSnowLine}|${qWinGlow}|${qWinRate}`;
}
