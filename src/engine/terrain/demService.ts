/**
 * src/engine/terrain/demService.ts — 높이 자료(DEM) 패치를 한 곳에서 나눠 주는 서비스.
 *
 * 전에는 연결 코드(SkyScene3D)가 `terrain.setPatch` · `building.setPatch` · `sea.setPatch` 를
 * 같은 순서로 세 줄씩 열 군데에서 되풀이했습니다. 소비자가 하나 늘면 열 군데를 모두 고쳐야 했고,
 * 한 군데라도 빠지면 지형만 새 높이, 바다는 옛 높이가 되었습니다.
 *
 * 이 서비스는 "지금 어떤 패치가 현재인가"를 한 곳에서 들고, 소비자(지형 · 건물 · 해수면)에게
 * 같은 값을 한 번에 줍니다. 구름 쪽(기상 PDE · 성장 · 원거리 일사)은 이미 `volumetricScene.setTerrainDemPatch`
 * 하나로 통합되어 있으므로 여기서 다루지 않습니다.
 *
 * ⚠ 소비자는 getter 로 받습니다 — ref 가 나중에 채워지거나 바뀌어도 늘 현재 것을 씁니다.
 */
import type { DemPatch } from '../../utils/terrain/demTiles';

export interface DemPatchConsumer {
  setPatch: (...args: any[]) => void;
}

export interface DemServiceConsumers {
  terrain: () => DemPatchConsumer | null | undefined;
  building: () => DemPatchConsumer | null | undefined;
  sea: () => DemPatchConsumer | null | undefined;
}

/** 건물에게 패치를 준다 — 발밑용(eye)은 촘촘한 패치와 같다는 규약을 한 곳에 둔다. 서비스가 없는 자리(굽기 도우미 등)에서도 쓴다. */
export function publishBuildingPatch(b: DemPatchConsumer | null | undefined, patch: DemPatch | null, maskPatch: DemPatch | null): void {
  b?.setPatch(patch, patch, maskPatch);
}

export interface DemService {
  /** 촘촘한 패치 + (성긴 광역/해수면 마스크) 패치를 모든 소비자에게 한 번에 준다. 발밑용 패치는 촘촘한 것과 같다. */
  publish: (patch: DemPatch | null, maskPatch: DemPatch | null) => void;
  /** 건물만 새로 그릴 때(지형은 그대로) — 같은 패치를 건물에게만 다시 준다. */
  publishBuilding: (patch: DemPatch | null, maskPatch: DemPatch | null) => void;
}

export function createDemService(c: DemServiceConsumers): DemService {
  return {
    publish: (patch, maskPatch) => {
      // 한 격자가 셋을 다 받습니다 — 촘촘한 것, 발밑용(촘촘한 것), 성긴 것.
      // ⚠ 발밑 고도는 **촘촘한** 패치로 짚습니다. 성긴 것으로 읽으면 같은 자리가 10.9m 낮아 이음매에 층계가 생깁니다.
      c.terrain()?.setPatch(patch, patch, maskPatch);
      c.building()?.setPatch(patch, patch, maskPatch);
      c.sea()?.setPatch(patch, maskPatch);
    },
    publishBuilding: (patch, maskPatch) => {
      c.building()?.setPatch(patch, patch, maskPatch);
    },
  };
}
