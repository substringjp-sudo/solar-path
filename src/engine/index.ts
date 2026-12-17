/**
 * src/engine/index.ts — 엔진의 공개 입구. 앱(components · store · utils)은 engine/ 안쪽 파일을 직접 가리키지 말고
 * 여기서 가져옵니다. 어느 영역(볼륨 구름 · 장면 · 지형)에 있는지는 엔진 내부 사정입니다.
 *
 * 영역별 배럴: `./terrain`(지형 서비스) · `./atmosphere`(대기 LUT). 장면(scene)·볼륨(volumetric)은 아래에서 모읍니다.
 * ⚠ 이름이 겹치면 tsc 가 막습니다 — 겹치는 쪽은 한쪽만 올리세요.
 */
export * from './terrain';
export * from './volumetric/volumetricStatus';
export * from './volumetric/volumetricScene';
export * from './volumetric/sceneExport';
export * from './volumetric/volumetricCache';
export * from './scene/SceneComposer';
export * from './scene/TerrainField';
export * from './scene/SeaPlane';
export * from './scene/BuildingField';
export * from './scene/FarHorizonField';
export * from './scene/TerrainRing';
export * from './scene/ToyboxTypes';
export * from './scene/skySettingsTypes';
export * from './scene/SunMesh';
export * from './scene/MoonMesh';
export * from './scene/StarField';
export * from './scene/MilkyWayBand';
export * from './scene/CelestialPathMesh';
export * from './scene/CloudTopView';

// 컴포넌트가 엔진 안쪽 파일을 직접 가져오던 것을 이 문으로 모은다(2026-12-16).
export { SKY_GAIN_REF_45, getTerrainAerialLut } from './atmosphere/terrainAerialLut';
export { createPrecipitationField } from './scene/PrecipitationField';
export type { PrecipitationFieldHandle } from './scene/PrecipitationField';
export { PIXEL_ART_CHOICES, REMOTE_SETTLE_FRAMES, VOLUMETRIC_SKY_ENABLED, computeMoonGroundLighting, computeSeasonalSnowState, computeSkyAtmosphereMeans, computeSurfaceRainWetness, computeTrackingStep, dayOfYearOf, flattenDemForBuildingsAsync, mergeBuildings, promotedFarMesh, projectCelestialScreenLabels, resolveCelestialLabelY, sceneHeightSampler } from './scene/SkyScene3DHelpers';
export type { EyeState, FarBuildingsResult, LongExposureSimMode, LongExposureSimOptions, LongExposureSimResult, SkyRenderState } from './scene/SkyScene3DHelpers';
export { createToyboxField } from './scene/ToyboxField';
export type { ToyboxFieldHandle } from './scene/ToyboxField';
export { createTimewarpState, invalidateTimewarp, recordTimewarpReference, tryComputeTimewarp } from './scene/skyTimewarp';
export { CLOUD_PASS_REF_ALBEDO } from './terrain/surfaceClimate';
export { nativeStratiformSelfTest } from './volumetric/cloudGenus';
export { lastGenusDeckW } from './volumetric/cloudGenusShaders';
export { nativeWaveSelfTest } from './volumetric/cloudWave';
export { setExposureMeterAdaptive } from './volumetric/exposureMeter';
export { HAZE_BACKGROUND_AOD } from './volumetric/liveScene';

export type { VolumetricPhaseOf, VolumetricSceneState } from './scene/SkyScene3DHelpers';
export { meanGroundAlbedo } from './terrain/surfaceClimate';
