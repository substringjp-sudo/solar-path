/** DEM 패치 → 기상 PDE · 성장 PDE · 원거리 일사가 받는 인자로 바꾸는 순수 함수(volumetricScene.setTerrainDemPatch 용). */
import type { Texture } from 'three';

export interface DemPatchLike { texture: Texture; observerU: number; observerV: number; tileSpanM: number; blockTiles: number }

export const demPatchKey = (patch: DemPatchLike | null, serial: number): string =>
  patch ? `${serial}|${patch.texture.uuid}|${patch.observerU.toFixed(3)},${patch.observerV.toFixed(3)}` : 'none';

export const demPatchSinkArgs = (patch: DemPatchLike | null) => ({
  tex: patch ? patch.texture : null,
  opts: patch ? { scaleM: 0, strength: 0.18, observerU: patch.observerU, observerV: patch.observerV, tileSpanKm: patch.tileSpanM / 1000, blockTiles: patch.blockTiles } : undefined,
});

/** 같은 패치·serial 이면 null, 바뀌었으면 싱크에 넘길 인자를 돌려주는 상태 있는 연결기. */
export const createDemPatchLink = () => {
  let last = '';
  return (patch: DemPatchLike | null, serial: number) => {
    const k = demPatchKey(patch, serial);
    if (k === last) return null;
    last = k;
    return demPatchSinkArgs(patch);
  };
};
