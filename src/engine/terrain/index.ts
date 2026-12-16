/**
 * src/engine/terrain/index.ts — 통합 TerrainEngine 퍼사드.
 *
 * 4단계로 구성된 지형 엔진 아키텍처의 진입점입니다:
 * - Layer 1 (Tile Cache & Native Bake): `TBK1` 타일 단위 바이너리 캐시 (`terrainTileCache.ts`)
 * - Layer 2 (GPU FBO Pass Manager): 지형 5종 오프스크린 베이크 통합 (`TerrainBaker.ts`)
 * - Layer 3 (Clipmap & Telephoto Streaming): L0~L3 중첩 클립맵 링 + 망원 FOV 섹터 보강 (`TerrainClipmapManager.ts`)
 */
export {
  TBK1_TILE_PX,
  TBK1_MAGIC,
  TBK1_HEADER_BYTES,
  TBK1_NODATA_U16,
  TBK1_MAX_QUANT,
  TBK1_RAW_BYTES,
  makeTbk1CacheKey,
  encodeTbk1TileFromRgba,
  decodeTbk1TileIntoRgba,
  selectCoveredBlockTiles,
  readBakedTerrainTile,
  writeBakedTerrainTile,
} from '../../utils/terrain/terrainTileCache';

export {
  createTerrainBaker,
  type TerrainBakerHandle,
} from './TerrainBaker';

export {
  CLIPMAP_RINGS,
  createTerrainClipmapManager,
  type ClipmapRingSpec,
  type TerrainClipmapDeps,
  type TerrainClipmapSyncOptions,
  type TerrainClipmapCameraTick,
  type TerrainClipmapState,
  type TerrainClipmapManager,
} from './TerrainClipmapManager';

export {
  computeBiomeProfile,
  type BiomeProfile,
} from './biomeProfile';

export {
  createDemService,
  publishBuildingPatch,
  type DemService,
  type DemServiceConsumers,
  type DemPatchConsumer,
} from './demService';

export { lightDirKeyOf, terrainPassKeyOf, type TerrainKeySource, type BuildingKeySource } from './terrainPassKey';

export { computeSurfaceClimate, applySurfaceClimate, type SurfaceClimate } from './surfaceClimate';

export { bakeTerrainFrame, type BakeFrameTerrain, type BakeFrameBuilding } from './bakeFrame';
