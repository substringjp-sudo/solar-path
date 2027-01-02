/**
 * skyScene3DState.tsx — SkyScene3D 의 한 덩어리: 상태 · 참조 · 조명 지도 · 줌 · 정착.
 *
 * SkyScene3D.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sky-screen.js --real3d (GL 그리기 경로는 못 봄 — tsc 와 글자 그대로 옮김이 보증).
 */
import { perfBegin, perfEnd, perfSpan } from '../../utils/perf/appPerf';
import { getNightPatch } from '../../utils/buildings/nightRadiance';
import { useRef, useCallback, useEffect, useState } from 'react';
import { useWindowDimensions, Animated, PixelRatio, Platform } from 'react-native';
import { ExpoWebGLRenderingContext } from 'expo-gl';
import * as THREE from 'three';
import { type PickedTarget } from '../../utils/terrain/demPick';
import { buildHorizonProfile, skylineAngleDeg, type HorizonProfile } from '../../utils/terrain/horizon';
import { blockCovers, denseRadiusM } from '../../utils/terrain/demGeometry';
import { VOLUMETRIC_SKY_ENABLED, sceneHeightSampler, mergeBuildingsAsync, type VolumetricSceneState } from '../../engine';
import { type SunHandle } from '../../engine';
import { markCameraEvent, notifyReactComponentRenderStart, notifyReactComponentRenderEnd } from '../../utils/perf/cameraPerfTrace';
import { recordAscent, recordAscentState } from '../../utils/perf/ascentTrace';
import { type MoonHandle } from '../../engine';
import { type DemPatch } from '../../utils/terrain/demTiles';
import { type TerrainFieldHandle } from '../../engine';
import { type FarHorizonFieldHandle } from '../../engine';
import { type BuildingFieldHandle } from '../../engine';
import { readyBuildings, type BuildingMeshData } from '../../utils/buildings/buildingTiles';
import type { LoadProgress } from '../../utils/perf/loadProgress';
import { farEyeIsHigh, farPlanEyeM } from '../../utils/buildings/farBuildings';
import { type FarBuildingLightData, type FarTileData } from '../../utils/buildings/farBuildingsLoad';
import { buildFarLightsAndLampsAsync } from '../../utils/buildings/farLightsNative';
import { loadTallLandmarks } from '../../utils/buildings/farLandmarks';
import { FAR_PROMOTE_M } from '../../utils/buildings/farStage';
import { buildCityLightPointsAsync, collectCityLightOccPoints } from '../../utils/buildings/cityLightPoints';
import { type BuildingCover } from '../../utils/terrain/demBuildingFlatten';
import { type SeaPlaneHandle } from '../../engine';
import { type StarFieldHandle } from '../../engine';
import { type MilkyWayHandle } from '../../engine';
import { getCachedNightLights } from '../../utils/buildings/nightLightsAsset';
import { cityGlowDirection, cityLightField, estimateLightPollution, getPrehydratedCityLightField, getPrehydratedLightPollution, hasNightLightData, type CityLightField, type LightPollutionEstimate, type NightLights } from '../../utils/buildings/cityLightMap';
import type { VolumetricScene } from '../../engine';
import { type ResolutionGovernor } from '../../utils/perf/volumetricGovernor';
import { getVolumetricStatus } from '../../engine';

import { isStartupPrewarmBoost, type VolDateSyncState } from '../../utils/time/sliderSettle';
import { CelestialPathsGroup } from '../../engine';
import { type SkyTimeline } from '../../utils/weather/skyTimeline';
import { type SceneComposerHandle } from '../../engine';
import { type MapCanvasHandle } from '../IsolineMap/MapCanvas';
import { type MapGlobeHandle } from '../IsolineMap/MapGlobe';
import { farLightPlanIsHigh } from './skySurfaceUniforms';
import { useSatelliteBridgeState } from './SatelliteBridge';
import { globeRadiusForDelta, type MapMode } from '../../utils/terrain/mapProjection';
import { P_FOV_END, P_FADE_START, P_HANDOFF, P_MAP_MOUNT, P_GLOBE_FADE_START, P_GLOBE_FADE_END, altitudeForProgress, lonDeltaForProgress, bridgeOpacityForProgress, globeOpacityForProgress, glVisibleForProgress, homeCenterStep, globeMorphForLonDelta, flingProgress, settleProgress, settleDurationMs, easeOutCubic, resolveObliqueSpaceCenter, type ObliqueSpaceAnchor } from '../../utils/navigation/zoomContinuum';
import { type CloudPathData } from '../../utils/weather/weather';
import { type MetarObs } from '../../utils/weather/metar';
import { type ColumnOptics } from '../../utils/weather/skyColumn';
import { useCelestialStore } from '../../store/useCelestialStore';
import type { ToyboxMode } from '../../engine';
import type { PickedOutlineCam } from './PickedOutlineOverlay';
import type { C0 } from './skyScene3DShared';

export function useSky3D0(c: C0) {
  const { cameraAzimuthProp, sunAzimuth, cameraElevationProp, fovProp, location, onChangeTelephoto, onPinchZoomState, onZoomMinLimit, onChangeEyeHeight, pickEnabled, onPickTarget, onContextMenuPick, pickedTarget, previewTarget, onAscendedChange, isActive, sunAltitude, prediction, sim, interpolatedWeather, layers, skySettings, timeline, exposureScale, shutterS, toyboxMode, isSliding, trackingTarget, onSelectTrackingTarget, currentTime } = c;
  const eyeCoords = (): { latitude: number; longitude: number } | null => eyeRef.current ?? locationRef.current?.coords ?? null;
  /** 포커싱된 지형/건물이 있으면 이동 · 눈 높이 변경 후에도 화면 중앙에 오도록 카메라 방위 · 앙각을 맞춥니다. */
  notifyReactComponentRenderStart();
  const { width, height } = useWindowDimensions();
  
  const SCENE_WIDTH = width - 32;
  const SCENE_HEIGHT = Math.round(SCENE_WIDTH * (3 / 4));

  // 실시간 UI 방위 및 뷰파인더 눈금자용 State
  const [cameraAzimuth, setCameraAzimuth] = useState<number>(cameraAzimuthProp ?? sunAzimuth);
  const [cameraElevation, setCameraElevation] = useState<number>(cameraElevationProp ?? 13);
  const [cameraFov, setCameraFov] = useState<number>(fovProp ?? 60);
  const [celestialLabels, setCelestialLabels] = useState<Array<{ id: string; name: string; x: number; y: number; color: string }>>([]);

  // Three.js refs
  const rendererRef = useRef<any>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const terrainRef = useRef<THREE.Mesh | null>(null);
  /** 해발 고도에 따른 해수평선 부각 오프셋(m) — 카메라 기준 높이 계산용 */
  const groundYRef = useRef<number>(0);
  const compassGroupRef = useRef<THREE.Group | null>(null);
  const terrainFieldRef = useRef<TerrainFieldHandle | null>(null);
  const farHorizonFieldRef = useRef<FarHorizonFieldHandle | null>(null);
  const farHorizonKeyRef = useRef<string | null>(null);
  const farHorizonAbortRef = useRef<AbortController | null>(null);
  const urbanLoadedKeyRef = useRef<string | null>(null);
  const urbanCenterRef = useRef<{ lat: number; lng: number } | null>(null);
  const noiseOriginRef = useRef<{ lat: number; lng: number } | null>(null);
  const volSceneOriginRef = useRef<{ latitude: number; longitude: number } | null>(null);
  // 도시·포장 지도가 바뀔 때마다 올립니다. 지형 빛 판 캐시 키에 넣어, 지도가 늦게 와도 다시 그립니다.
  const urbanSerialRef = useRef(0);
  // DEM 패치·건물 패치가 바뀔 때마다 올립니다. 건물/지형 빛 판 캐시 키에 넣어, 패치가 늦게 와도 건물 외벽이 누락되지 않게 합니다.
  const demSerialRef = useRef(0);
  // 건물 덮개(지도). DEM 과 지도 중 늦게 온 쪽이 건물 자리 고도 깎기를 겁니다(demBuildingFlatten.ts).
  const bldCoverRef = useRef<{ key: string; lat: number; lng: number; cover: BuildingCover } | null>(null);
  const buildingFieldRef = useRef<BuildingFieldHandle | null>(null);
  /** 먼 건물(샌드박스): 가까운 건물 병합 기하·읽은 먼 타일·그 위치 키·진행 중 읽기. 먼 건물은 위치가 바뀌면 비웁니다. */
  const nearBuildingDataRef = useRef<BuildingMeshData | null>(null);
  // 지금 그려지는 건물(가까운 것 + 불러온 먼 것)의 병합 기하. 화면을 눌러 건물을 고를 때 `pick` 색인을 씁니다.
  const mergedBuildingRef = useRef<BuildingMeshData | null>(null);
  const farTilesRef = useRef<Map<string, FarTileData>>(new Map());
  const farLocKeyRef = useRef('');
  const farAbortRef = useRef<AbortController | null>(null);
  const tallPrefetchKeyRef = useRef('');
  const tallPrefetchAbortRef = useRef<AbortController | null>(null);
  /** 진행 중이거나 끝난 초고층 읽기(`prefetchTallLandmarks` 가 돌려줌). true = 다 읽어 `farTilesRef` 에 넣음 */
  const tallJobRef = useRef<Promise<boolean> | null>(null);
  const prefetchTallLandmarks = (lat: number, lng: number): Promise<boolean> => {
    const renderer = rendererRef.current, patch = demPatchRef.current, field = buildingFieldRef.current;
    if (!renderer || !patch || !field || (!nearBuildingDataRef.current && buildingLoadedKeyRef.current === null)) return Promise.resolve(false);
    const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
    // 먼 땅 높이가 오기 전에는 먼 초고층을 고를 수 없으므로, 오면 다시 고름
    const high = farLightPlanIsHigh() || farEyeIsHigh(eyeHeightRef.current), planKey = `${key}${high ? '|h' : ''}${demMaskPatchRef.current ? '|f' : ''}`;
    if (tallPrefetchKeyRef.current === planKey && tallJobRef.current) return tallJobRef.current;
    const sample = sceneHeightSampler(renderer, patch, demMaskPatchRef.current);
    if (!sample) return Promise.resolve(false);
    tallPrefetchKeyRef.current = planKey;
    const ground = sample(0, 0) ?? simRef.current?.terrain?.observerElevation ?? 0;
    if (farLocKeyRef.current !== key) { farTilesRef.current = new Map(); farLocKeyRef.current = key; }
    tallPrefetchAbortRef.current?.abort();
    const ctl = new AbortController();
    tallPrefetchAbortRef.current = ctl;
    const stale = () => ctl.signal.aborted || farLocKeyRef.current !== key || !buildingFieldRef.current;
    const pLoad = perfBegin('랜드마크:받기 · 고르기');
    const job = loadTallLandmarks({ lat, lon: lng, eyeM: farPlanEyeM(ground, high), sample, promoteM: FAR_PROMOTE_M, signal: ctl.signal }).then(({ tiles, complete }) => {
      perfEnd(pLoad);
      if (stale()) return false;
      farTilesRef.current = tiles;
      return complete;
    }).catch(() => false).then((done) => { if (!done && tallPrefetchAbortRef.current === ctl) tallPrefetchKeyRef.current = ''; return done; });   // 다 못 받았으면 다음에 다시
    tallJobRef.current = job;
    void job.then(async () => {
      if (stale() || (farTilesRef.current.size === 0 && mergedBuildingRef.current === nearBuildingDataRef.current)) return;
      const pMerge = perfBegin('랜드마크:건물 합치기(C++)');
      const merged = await readyBuildings(await mergeBuildingsAsync(nearBuildingDataRef.current, farTilesRef.current, lat, lng, farLightTilesRef.current, farLightCachedDataRef.current?.promoted));
      perfEnd(pMerge);
      if (stale() || !buildingFieldRef.current) return;
      mergedBuildingRef.current = merged;
      perfSpan('랜드마크:건물 필드 반영', () => buildingFieldRef.current!.setBuildings(merged));
      if (!farLightLoadingRef.current) void applyFarBuildingLights(lat, lng, { skipSynthetic: farLightTilesRef.current.size === 0 });   // 불러오는 중이면 그쪽이 마지막에 함께 만듦
      const hm = buildingFieldRef.current.heightMap();
      terrainFieldRef.current?.setBuildingHeightMap?.(hm.texture, hm.halfM, hm.deckTexture);
      demSerialRef.current += 1;
      volSettleRef.current = Math.max(volSettleRef.current, 18);
      sceneDirtyRef.current = true;
      requestRender(10);
    }).catch(() => {});
    return job;
  };
  /** 밤 전용 원거리 건물 불빛 점광(3D 메시 없이 좌표·높이만 추출). */
  const farLightTilesRef = useRef<Map<string, FarTileData>>(new Map());
  const farLightCachedDataRef = useRef<FarBuildingLightData | null>(null);
  const farLightLocKeyRef = useRef('');
  const farLightLoadingRef = useRef(false);
  const farLightAbortRef = useRef<AbortController | null>(null);
  const farLightBuildSeqRef = useRef(0);
  const applyFarBuildingLights = async (
    lat: number,
    lng: number,
    opts?: { skipSynthetic?: boolean },
  ): Promise<{ lights: FarBuildingLightData | null; lamps: Float32Array | null; raw?: Uint8Array }> => {
    const field = buildingFieldRef.current;
    if (!field) return { lights: null, lamps: null }; if (farLightTilesRef.current.size === 0 && farLightCachedDataRef.current) return { lights: farLightCachedDataRef.current, lamps: null }; // 2026-12-17 디스크 캐시로 깐 원거리 불빛·실루엣을 랜드마크만으로 다시 만들어 덮어쓰지 않음
    const seq = ++farLightBuildSeqRef.current;
    const all = [...farLightTilesRef.current.values(), ...farTilesRef.current.values()];   // 같은 건물은 만들 때 자리로 가려냄(farSame.ts)
    let synthetic: import('../../utils/buildings/farCitySynth').SyntheticFarCityOpts | undefined;
    if (!opts?.skipSynthetic && farLightTilesRef.current.size > 0 && rendererRef.current && demPatchRef.current) {
      const sample = sceneHeightSampler(rendererRef.current, demPatchRef.current, demMaskPatchRef.current);
      const nightLights = fullLightMap();
      const cityField = getNightPatch(lat, lng) ?? getCachedCityField(lat, lng)?.field ?? getPrehydratedCityLightField(lat, lng);
      if (sample && (nightLights || cityField)) {
        const ground0 = sample(0, 0) ?? simRef.current?.terrain?.observerElevation ?? 0;
        const eyeM = farPlanEyeM(ground0, farLightPlanIsHigh());
        synthetic = { sample, eyeM, ground0, profile: null, nightLights, cityField, shouldPause: () => useCelestialStore.getState().isGestureBlocked };
      }
    }
    const p = perfBegin('원거리불빛:건물·가로등빌드');
    try {
      const built = await buildFarLightsAndLampsAsync(all, lat, lng, {
        synthetic,
        syntheticSourceTiles: farLightTilesRef.current.values(),
      });
      if (farLightBuildSeqRef.current !== seq || !buildingFieldRef.current) return built;
      farLightCachedDataRef.current = built.lights;
      buildingFieldRef.current.setFarBuildingLights(built.lights);
      buildingFieldRef.current.setFarLamps(built.lamps);
      requestRender(3);
      return built;
    } finally {
      perfEnd(p);
    }
  };
  /** 먼 도시(24~330 km) 불빛 점: 밤 불빛 지도와 건물 좌표 원점(bldCenterRef)이 같을 때만 다시 만듭니다. */
  const cityLightKeyRef = useRef('');
  const cityLightBuildSeqRef = useRef(0);
  const applyCityLights = (lat: number, lng: number) => {
    const field = buildingFieldRef.current;
    const map = fullLightMap();
    if (!field || !map || farLightLoadingRef.current) return;
    // 24~330km 먼 도시 불빛은 ~1km(0.01도) 이동에 변화 없으므로 미세 이동·점진 타일 로딩 중 중복 빌드를 방지합니다.
    const cachedSil = farLightCachedDataRef.current?.silCount ?? 0;
    const key = `${lat.toFixed(2)},${lng.toFixed(2)}|${map.w}|${farLightTilesRef.current.size > 0 || cachedSil > 0 ? 1 : 0}`;
    if (cityLightKeyRef.current === key) return;
    cityLightKeyRef.current = key;
    const seq = ++cityLightBuildSeqRef.current;
    const occPts = collectCityLightOccPoints(lat, lng, [farLightTilesRef.current, farTilesRef.current], farLightCachedDataRef.current);
    const p = perfBegin('원거리불빛:도시점빌드');
    void buildCityLightPointsAsync(map, lat, lng, { occPts }).then((pts) => {
      if (cityLightBuildSeqRef.current !== seq || !buildingFieldRef.current) return;
      buildingFieldRef.current.setCityLights(pts);
      requestRender(3);
    }).catch(() => {
      if (cityLightKeyRef.current === key) cityLightKeyRef.current = '';
    }).finally(() => {
      perfEnd(p);
    });
  };
  /** 핸들(한 번만 만들어짐)이 읽는 관측 중심 위경도 — 매 렌더 갱신 */
  const bldCenterRef = useRef<{ lat: number; lng: number }>({ lat: 0, lng: 0 });
  /** 땅 프로필·스카이라인 캐시(해·달 걸기, 계산 과정 보기) — 지형 패치 번호와 눈 높이가 같은 동안 재사용. */
  const skylineCacheRef = useRef<{ key: string; prof: HorizonProfile; fn: (azDeg: number) => number | null } | null>(null);
  /** 캐시된(없으면 지금 만드는) 땅 프로필. 땅 자료가 아직 없으면 null. 핸들(한 번만 만들어짐)이 부르므로 ref 로만 읽습니다. */
  const horizonCacheRef = useRef<() => { prof: HorizonProfile; fn: (azDeg: number) => number | null } | null>(() => null);
  const horizonCache = () => horizonCacheRef.current();
  const buildingLoadedKeyRef = useRef<string | null>(null);
  /** 지금 위치의 주변 건물을 받는 진행(샌드박스의 "주변 불러오는 중 · 건물 %" 막대). 핸들 `getBuildingProgress` 가 읽습니다. */
  const buildingProgressRef = useRef<LoadProgress>({ phase: 'idle', done: 0, total: 0 });
  const buildingRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const buildingRetryCountRef = useRef(0);
  const seaPlaneRef = useRef<SeaPlaneHandle | null>(null);
  const demPatchRef = useRef<DemPatch | null>(null);
  const demMaskPatchRef = useRef<DemPatch | null>(null);
  /** 진행 중인 요청과 마지막으로 받은 좌표 — 같은 자리를 중복 요청하지 않습니다. */
  const demLoadingKeyRef = useRef<string | null>(null);
  /**
   * 지금 원하는 좌표 키. 받던 결과를 쓸지는 이것으로 가립니다 — `location` 객체가 같은 좌표로 새로 오면
   * (위치 갱신, 웹 하네스의 매 렌더 새 객체) 이펙트가 다시 돌아 예전 실행이 취소되는데, 키가 같으면
   * 받던 결과가 그대로 맞습니다. 예전에는 그 결과를 버리고 '받는 중' 표시만 남아 다시 요청하지 않았습니다(§129).
   */
  const demWantKeyRef = useRef<string | null>(null);
  /** DEM 요청 재시도 타이머와 실패 횟수 — 아래 요청 이펙트가 씁니다. */
  const demRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const demRetryCountRef = useRef(0);
  /** 땅에 지는 구름 그림자 지도. 구름·해가 바뀔 때만 다시 굽습니다. */
  const cloudShadowTexRef = useRef<THREE.DataTexture | null>(null);
  const cloudShadowKeyRef = useRef<string>('');
  const demLoadedKeyRef = useRef<string | null>(null);
  /**
   * 재시도를 이펙트에 알리는 눈금. ref 만 바꾸면 리액트가 이펙트를 다시
   * 돌리지 않으므로, 타이머가 이 값을 올려 재요청을 깨웁니다.
   */
  const [demRetryTick, setDemRetryTick] = useState(0);
  /**
   * 눈 이동(연속 이동 조이스틱 2단계, docs/SANDBOX_MODE_PLAN.md 12.2): 조이스틱이 프레임마다 눈의 경위도를 알립니다(`setEyeLocation`).
   * null 이면 `location`(커밋된 위치)을 따릅니다. 움직이는 동안 `location` 은 그대로 두어 날씨 · 건물 · 물 마스크 같은 위치별 자료를 다시 받지 않고,
   * 눈이 떨어져 있는 동안은 지형 · 바다의 `uDemObs` 만 프레임마다 옮깁니다.
   */
  const eyeRef = useRef<{ latitude: number; longitude: number } | null>(null);
  /** 눈이 커밋된 위치에서 떨어져 있는 동안 true — 건물은 커밋된 위치 기준이라 이 동안 숨깁니다. */
  const eyeMovingRef = useRef(false);
  /** 마지막으로 본 커밋된 위치 좌표 — 같은 좌표로 객체만 새로 온 것을 가립니다. */
  const prevLocCoordsRef = useRef<{ latitude: number; longitude: number } | null>(null);
  /** 새 블록 받기에 실패한 뒤 이 시각까지는 다시 요청하지 않습니다(프레임마다 두드리지 않게). */
  const demRecenterAfterRef = useRef(0);
  const [buildingSyncTick, setBuildingSyncTick] = useState(0);
  const [buildingRetryTick, setBuildingRetryTick] = useState(0);
  const sunRef = useRef<SunHandle | null>(null);
  const moonRef = useRef<MoonHandle | null>(null);
  /** 달을 광원으로 둔 지면 조도(이득 곱하기 전) — 달이 움직였을 때만 다시 구합니다. */
  const moonGroundCacheRef = useRef<{ alt: number; az: number; atmos: unknown; sky: { r: number; g: number; b: number }; beam: { r: number; g: number; b: number } } | null>(null);
  const starFieldRef = useRef<StarFieldHandle | null>(null);
  const milkyWayRef = useRef<MilkyWayHandle | null>(null);
  const celestialPathsRef = useRef<CelestialPathsGroup | null>(null);
  // 2026-11-18 장노출(renderLongExposure)을 그리는 동안 해·달 경로선을 숨김 — 결과는 사진 흉내라 안내선이 찍히면 안 됨(사용자 요청).
  const hidePathsForExposureRef = useRef(false);
  
  /** 별·은하수가 공유하는 적도→지평 회전 행렬 (프레임당 1회만 계산) */
  const equToHorizonRef = useRef(new THREE.Matrix3());
  /** 마지막 구름 기둥 광학 결과 — 태양 차폐에 사용합니다. */
  const lastCloudOpticsRef = useRef<ColumnOptics | null>(null);
  const composerRef = useRef<SceneComposerHandle | null>(null);
  const glRef = useRef<ExpoWebGLRenderingContext | null>(null);
  const animFrameRef = useRef<number>(0);
  const isSceneReadyRef = useRef<boolean>(false);

  // 카메라 회전 state (ref로 관리)
  const cameraAzRef = useRef(sunAzimuth);
  const cameraElevRef = useRef(13); // 기본 FOV 60° 기준 땅이 30%를 넘지 않도록 13°로 초기화
  const fovRef = useRef(60);
  const cameraRollRef = useRef(0);
  const viewCenterOffsetYFracRef = useRef(0);
  // 무한 줌 스펙트럼 (0~1: 지상 FOV 30°~120°, 1~2: 상공 고도 상승 1.6m~20km 구름 레이더, 2~3: 우주 궤도 3차원 지구본 및 노을 등시선)
  const zoomProgressRef = useRef((60 - 30) / 90);
  /** 망원 배율 — `applyZoomProgress` 가 지상 시야각을 이 값으로 나눕니다(props.telephotoX). */
  const teleRef = useRef(1);
  const pinchTeleRef = useRef(1);
  const onChangeTelephotoRef = useRef(onChangeTelephoto);
  onChangeTelephotoRef.current = onChangeTelephoto;
  const onPinchZoomStateRef = useRef(onPinchZoomState);
  onPinchZoomStateRef.current = onPinchZoomState;
  const onZoomMinLimitRef = useRef(onZoomMinLimit);
  onZoomMinLimitRef.current = onZoomMinLimit;
  const onChangeEyeHeightRef = useRef(onChangeEyeHeight);
  onChangeEyeHeightRef.current = onChangeEyeHeight;
  /** 샌드박스 고르기 — 탭 판정과 결과를 렌더 루프·손짓 처리가 읽습니다. */
  const pickEnabledRef = useRef(false);
  pickEnabledRef.current = pickEnabled;
  const onPickTargetRef = useRef(onPickTarget);
  onPickTargetRef.current = onPickTarget;
  const onContextMenuPickRef = useRef(onContextMenuPick);
  onContextMenuPickRef.current = onContextMenuPick;
  const pickedTargetRef = useRef<PickedTarget | null>(null);
  const pickedViewRef = useRef<{ azDeg: number; elDeg: number } | null>(null);
  if (pickedTargetRef.current !== pickedTarget) {
    pickedTargetRef.current = pickedTarget;
    pickedViewRef.current = null;
  }
  const previewTargetRef = useRef<PickedTarget | null>(null);
  previewTargetRef.current = previewTarget ?? null;
  /** 현재 눈 발밑의 실제 DEM 지반 해발(m MSL) — groundYRef(해수평선 부각 씬 Y)와 별개 */
  const eyeGroundElevRef = useRef<number | null>(null);
  const [pickedOutlineCam, setPickedOutlineCam] = useState<(PickedOutlineCam & { w: number; h: number }) | null>(null);
  const tapStartMsRef = useRef(0);
  const pickAtRef = useRef<(x: number, y: number) => PickedTarget | null>(() => null);
  const doPickRef = useRef<(x: number, y: number) => void>(() => {});
  /** 눈 높이(m) — props.eyeHeightM. 지상 단계에서 자세의 고도를 덮어씁니다. */
  const eyeHeightRef = useRef<number | undefined>(undefined);
  const applyEyeHeightRef = useRef<(eyeHeightM: number | undefined) => void>(() => {});
  const savedGroundElevRef = useRef(13);
  const [altitudeMState, setAltitudeMState] = useState(1.6);
  /**
   * ⚠ 손짓 중에는 **120 ms 에 한 번**(그리고 단계가 바뀔 때 바로)만 따라옵니다. 매 프레임
   * 따라가야 하는 것(3D 카메라·지도 위치·구 반지름·겹침 불투명도)은 ref·Animated·손잡이로
   * 리렌더 없이 갑니다(`applyZoomProgress`). 예전에는 50 ms 마다(착륙 때는 매 프레임) 이
   * 큰 컴포넌트 전체와 지도 위 선 수백 개가 다시 그려졌습니다.
   */
  const [zoomProgressState, setZoomProgressState] = useState((60 - 30) / 90);
  const [overlayMode, setOverlayMode] = useState<MapMode>('tiles');
  /**
   * 지도·구 겹을 **상승을 시작할 때** 띄우고, 지상으로 돌아온 뒤 4 초 동안 그대로 둡니다.
   * 예전에는 진행도 1.26 에서야 네이티브 지도를 띄워 그 프레임이 손짓 한가운데에서 끊겼고,
   * 지상↔상공을 오갈 때마다 지도를 새로 만들었습니다(타일도 새로 받음).
   */
  const ascended = zoomProgressState > P_FOV_END;
  const reachedMapMount = zoomProgressState >= P_MAP_MOUNT;
  useEffect(() => { onAscendedChange?.(ascended); }, [ascended, onAscendedChange]);
  /** 손으로 시선·줌을 바꾸는 중 — 고도·시야각 눈금은 이때만 보입니다(놓고 0.9초 뒤 숨김). */
  const [viewAdjusting, setViewAdjusting] = useState(false);
  const adjustTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markAdjustingRef = useRef((on: boolean) => {
    if (adjustTimerRef.current) { clearTimeout(adjustTimerRef.current); adjustTimerRef.current = null; }
    if (on) setViewAdjusting(true);
    else adjustTimerRef.current = setTimeout(() => setViewAdjusting(false), 900);
  });
  useEffect(() => () => { if (adjustTimerRef.current) clearTimeout(adjustTimerRef.current); }, []);
  const glOpacityAnim = useRef(new Animated.Value(1)).current;
  const mapOpacityAnim = useRef(new Animated.Value(0)).current;
  const { bridgeWarm, ascentNear, bridgeReady, noteEyeHeight, overlayWarm, setOverlayWarm, satelliteBridgeRef, bridgeOpacityAnim, globeReadyRef, globeReady, onGlobeReadyChange } = useSatelliteBridgeState(ascended, reachedMapMount, zoomProgressRef, mapOpacityAnim);
  const overlayLive = reachedMapMount || overlayWarm;
  const [overlayPrewarm, setOverlayPrewarm] = useState(false);
  const prewarmMinuteRef = useRef(0);
  const [divingLocation, setDivingLocationState] = useState<{ latitude: number; longitude: number } | null>(null);
  const divingLocationRef = useRef<{ latitude: number; longitude: number } | null>(null);
  const setDivingLocation = useCallback((loc: { latitude: number; longitude: number } | null) => {
    divingLocationRef.current = loc;
    setDivingLocationState(loc);
  }, []);
  const startDivingLandingRef = useRef<(targetLat: number, targetLon: number) => void>(() => {});
  const cancelSettleRef = useRef<() => void>(() => {});
  const [pendingPick, setPendingPick] = useState<{ latitude: number; longitude: number; sameCell: boolean } | null>(null);
  const lastViewMoveMsRef = useRef(0);
  const homeRef = useRef({
    latitude: location?.coords?.latitude ?? 37.5,
    longitude: location?.coords?.longitude ?? 127.0,
  });
  const mapCenterRef = useRef({ ...homeRef.current }), obliqueAnchorRef = useRef<ObliqueSpaceAnchor | null>(null);
  const viewSizeRef = useRef({ w: 390, h: 844 });
  const mapCanvasRef = useRef<MapCanvasHandle>(null);
  const mapGlobeRef = useRef<MapGlobeHandle>(null);
  const globeLatchRef = useRef(false);
  const globeMorphRef = useRef(0);
  const settleFrameRef = useRef<number | null>(null);
  const pinchSamplesRef = useRef<Array<{ t: number; p: number }>>([]);
  const driftAnchorRef = useRef<{ sceneMs: number; wallMs: number } | null>(null);
  const overlayFrameRef = useRef<number | null>(null);
  const lastZoomStateMsRef = useRef(0);
  const zoomStateKeyRef = useRef('');
  const globeOpacityAnim = useRef(new Animated.Value(0)).current;
  const cardRadiusAnim = useRef(new Animated.Value(0)).current;
  const divingAnimFrameRef = useRef<number | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartLocRef = useRef<{ x: number; y: number } | null>(null);
  const lastTouchRef = useRef<{ x: number; y: number } | null>(null);
  const pinchDistRef = useRef<number | null>(null);

  // 물리 파라미터 ref
  const sunAltRef = useRef(sunAltitude);
  const sunAzRef = useRef(sunAzimuth);
  const predictionRef = useRef(prediction);
  const simRef = useRef(sim);
  const weatherRef = useRef(interpolatedWeather);
  /** 볼륨 구름 배치용 그 시간(정시 + 30 분)의 날씨 — 시간 버킷·경로 자료·보간 날씨가 바뀔 때만 다시 계산. */
  const volBucketWxRef = useRef<{ ms: number; path: CloudPathData[]; live: unknown; wx: any[]; seen: any[] } | null>(null);
  const layersRef = useRef(layers);
  const skySettingsRef = useRef(skySettings);
  // §126.7 볼륨 하늘 — 장면·생성 중 표시·마지막 층 키(층은 바뀔 때만 다시 만듦)·실패 표시
  const volRef = useRef<VolumetricScene | null>(null);
  const volBusyRef = useRef(false);
  const volFailedRef = useRef<string | null>(null);
  const volKeyRef = useRef('');
  const volPrewarmBakeKeyRef = useRef('');
  const volSizeRef = useRef('');
  const bufSizeRef = useRef('');
  const isSnapshottingRef = useRef(false);
  /** §160 가장 가까운 공항 METAR(10 분마다). 오면 볼륨 장면 키를 비워 다시 만들게 합니다. */
  const metarRef = useRef<MetarObs | null>(null);
  /** 주변 공항 여러 곳의 최근 보고 — 거시 운량 고리 보정(liveScene `metars`). */
  const metarsRef = useRef<MetarObs[]>([]);
  /** 장면·시선이 바뀐 뒤 시간 누적(1/16 화소씩)이 차도록 더 그릴 프레임 수 */
  const volSettleRef = useRef(0);
  /** 정착 뒤 다듬기 프레임 남은 수(`VOL_REFINE_FRAMES`) — 움직이면 멈추고 다음 정착 끝에서 다시 채움. */
  const volRefineRef = useRef(0);
  const volRefineStartRef = useRef(0);
  const volAccumOnRef = useRef(false);
  const volViewRef = useRef('');
  /** §127 첫 장면이 걸리기 전에는 볼륨 하늘을 쓰지 않습니다(날씨를 잘라 만드는 동안 예전 하늘). */
  const volHasSceneRef = useRef(false);
  const lastVolSceneRef = useRef<VolumetricSceneState | null>(null);   // §165 마지막 적용 장면(QR)
  const volFreshRef = useRef(false);   // §165 마지막 적용 장면이 한 프레임 이상 실제로 그려졌는가(적용 직후 스냅샷은 옛 장면)
  /** §129 지난 프레임에 볼륨 하늘을 깔았는가 — 바다 쌍둥이(거리·빛 판)는 그때만 그립니다(평소 구름 슬랩의 가림을 바꾸지 않게). */
  const volDrewRef = useRef(false);
  const volPendingRef = useRef(false);
  const volBuildSeqRef = useRef(0);
  /** 날짜·장소 연속 변경 시 중간 요청이 네이티브 굽기 대기열에 쌓이지 않도록 막는 디바운스 타이머(200ms) */
  const VOL_BAKE_DEBOUNCE_MS = 200;
  const volBakeDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const volBakeDebounceKeyRef = useRef('');
  const clearVolBakeDebounce = useCallback(() => {
    if (volBakeDebounceTimerRef.current) {
      clearTimeout(volBakeDebounceTimerRef.current);
      volBakeDebounceTimerRef.current = null;
    }
    volBakeDebounceKeyRef.current = '';
  }, []);
  const prewarmedDayKeyRef = useRef('');
  const prewarmCancelRef = useRef<(() => void) | null>(null);
  const volGovRef = useRef<ResolutionGovernor | null>(null);
  const volQualityRef = useRef('');
  const pixelRatioRef = useRef(1);
  const sceneWidthRef = useRef(SCENE_WIDTH);
  const layoutSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 });
  const glScaleRef = useRef<number>(Platform.OS === 'web' ? Math.min(1.5, PixelRatio.get() || 1) : (PixelRatio.get() || 1));
  const syncGlDrawingBufferSize = (gl: ExpoWebGLRenderingContext | null) => {
    if (!gl) return;
    const lw = layoutSizeRef.current.w, lh = layoutSizeRef.current.h;
    if (lw <= 0 || lh <= 0) return;
    const scale = Platform.OS === 'web' ? Math.min(1.5, glScaleRef.current > 0 ? glScaleRef.current : (PixelRatio.get() || 1)) : (glScaleRef.current > 0 ? glScaleRef.current : (PixelRatio.get() || 1));
    const nextW = Math.max(1, Math.round(lw * scale)), nextH = Math.max(1, Math.round(lh * scale));
    if (Platform.OS === 'web') {
      const c = (gl as unknown as { canvas?: { width: number; height: number } }).canvas;
      if (c && (c.width !== nextW || c.height !== nextH)) { c.width = nextW; c.height = nextH; }
    } else if (gl.drawingBufferWidth !== nextW || gl.drawingBufferHeight !== nextH) {
      (gl as any).drawingBufferWidth = nextW; (gl as any).drawingBufferHeight = nextH;
    }
  };

  const timelineRef = useRef<SkyTimeline | null>(timeline);
  const isActiveRef = useRef(isActive);
  /** 촬영 화면이 빌려 쓰는 동안의 시선(renderRemote / renderLongExposure). 있으면 비활성이어도 그리고, 이 시선을 씁니다. */
  const aerialAzUnwrappedRef = useRef(false);
  const remoteViewRef = useRef<{ az: number; el: number; fov: number; rollDeg?: number } | null>(null);
  const remoteFramesRef = useRef(0);
  /** 장노출 시뮬레이션 동안 씬 시각을 스텝마다 고정 덮어쓰기 */
  const overrideSceneTimeMsRef = useRef<number | null>(null);
  /** 장노출 시뮬레이션 동안 별 밝기 추가 배율 */
  const starBoostOverrideRef = useRef<number>(1);
  /** 샌드박스 노출 배율 (EV·ISO·셔터 실시간 반영) */
  const exposureScaleRef = useRef<number>(Math.max(0.015, Math.min(64, Number.isFinite(exposureScale) ? exposureScale : 1)));
  const lastAppliedExposureScaleRef = useRef<number>(1);
  /** 샌드박스 셔터 시간(초, 별 궤적 계산용) */
  const shutterSRef = useRef<number | null>(shutterS ?? null);
  /** 샌드박스 토이박스 이벤트 모드 */
  const toyboxModeRef = useRef<ToyboxMode>(toyboxMode ?? null);
  /** 장노출 누적 패스 지시자 (animate 루프가 한 스텝씩 처리) */
  const longExpSkipVolRef = useRef<boolean>(false);
  const accumDirectiveRef = useRef<{
    begin?: boolean;
    captureStep?: { weight: number; fixedBase: boolean; lighten?: boolean };
    pendingResolve?: { gain: number; shadowLift: number; fixedGround: boolean };
    onDone?: () => void;
  } | null>(null);
  const liveAccumRef = useRef<{
    started: boolean;
    lighten: boolean;
    exposureGain: number;
    shadowLift: number;
  } | null>(null);
  /** 배치 장노출(renderLongExposure) 스텝 진행 중 매 프레임 누적 버퍼를 화면에 그대로 보여주기 위한 상태 */
  const activeBatchAccumResolveRef = useRef<{
    gain: number;
    shadowLift: number;
    fixedGround: boolean;
  } | null>(null);
  const isSlidingRef = useRef(isSliding);
  const trackingTargetRef = useRef(trackingTarget);
  const onSelectTrackingTargetRef = useRef(onSelectTrackingTarget);
  const lastTrackingHudSyncMsRef = useRef(0);
  const trackingActiveUntilRef = useRef(0);
  const lastVolContWallMsRef = useRef(0);
  const scrubSettleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const targetTimeMsRef = useRef(currentTime.getTime());
  const lastSyncedPropTimeMsRef = useRef<number | null>(null);
  const lastTargetSyncPerfRef = useRef(performance.now());
  const lastCloudRebuildMsRef = useRef(0);   // 구름 마지막 재빌드 시각 (벽시계)
  const lastCloudSunAltRef   = useRef(-999); // 구름 재빌드 당시 태양 고도
  const lastCloudSceneMsRef  = useRef(-1e15); // 구름 재빌드 당시 **씬** 시각
  /** 구름 재빌드 당시 기상 배열. 정체성 비교로 슬라이더 변화를 잡습니다. */
  const lastCloudWeatherRef  = useRef<any[] | null>(null);
  const renderedTimeMsRef = useRef(currentTime.getTime());
  /** 슬라이더 패스트 스크럽 시 구름 재빌드 디바운스/취소용 타이머 ref */
  const cloudRebuildTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 슬라이더 조작 중 3D 볼륨 구름 실시간 갱신 쓰로틀링 (150ms) */
  const lastSlidingVolBuildTimeRef = useRef<number>(0);
  /** 현재 걸린 볼륨 씬이 슬라이딩용 고속(S=128) 프리뷰였는지 여부 */
  const lastVolIsFastRef = useRef<boolean>(false);

  // ── 스마트 온디맨드 렌더링 & GPU/CPU 유휴 절전 컨트롤러 ──────────────────
  const animateRef = useRef<() => void>(() => {});
  const framesToRenderRef = useRef<number>(5);
  const isLoopRunningRef = useRef<boolean>(false);
  const lastRenderTsRef = useRef<number>(0);
  const lastRenderedSceneTimeMsRef = useRef<number>(0);
  /** 카메라 회전·줌 중 시간 무관 CPU/리렌더 스로틀링용 캐시 */
  const sceneDirtyRef = useRef<boolean>(true);
  const lastUpdateSceneTimeMsRef = useRef<number>(-1e15);
  const lastUpdateSceneWallMsRef = useRef<number>(0);
  const lastAppliedTuningRef = useRef<unknown>(null);
  const locationRef = useRef(location);
  const nightLightsRef = useRef<NightLights | null>(getCachedNightLights());
  /** 먼 불빛·먼 도시 점이 읽는 **실제 픽셀이 든** 지도. 위치별 디스크 캐시가 맞으면 nightLightsRef 는 data 가 빈 껍데기(PREHYDRATED_STUB)라 따로 풉니다. */
  const lightMapRef = useRef<NightLights | null>(null);
  const fullLightMap = (): NightLights | null => {
    const m = nightLightsRef.current;
    return hasNightLightData(m) ? m : lightMapRef.current;
  };
  const lastCityPatchRef = useRef<{ field: TerrainFieldHandle; patch: Float32Array | null } | null>(null);
  const cachedCityFieldRef = useRef<{
    map: NightLights | null;
    key: string;
    field: CityLightField;
    dir: { x: number; z: number };
  } | null>(null);
  const getCachedCityField = (lat: number, lon: number) => {
    const m = nightLightsRef.current;
    const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
    const hit = cachedCityFieldRef.current;
    if (hit && hit.map === m && hit.key === key) return hit;
    const pre = getPrehydratedCityLightField(lat, lon);
    if (!m && !pre) return null;
    const field = pre ?? cityLightField(m!, lat, lon);
    const dir = cityGlowDirection(field.azGain);
    const next = { map: m, key, field, dir };
    cachedCityFieldRef.current = next;
    return next;
  };
  const cityExpCompRef = useRef<number>(1);
  const overrideStartBucketMsRef = useRef<number | null>(null);
  const cachedLightEstRef = useRef<{ key: string; est: LightPollutionEstimate } | null>(null);
  const getLightEst = (lat: number, lon: number): LightPollutionEstimate | null => {
    const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
    if (cachedLightEstRef.current?.key === key) return cachedLightEstRef.current.est;
    const pre = getPrehydratedLightPollution(lat, lon);
    if (pre) {
      cachedLightEstRef.current = { key, est: pre };
      return pre;
    }
    const m = nightLightsRef.current;
    if (!m) return null;
    const est = estimateLightPollution(m, lat, lon);
    cachedLightEstRef.current = { key, est };
    return est;
  };
  const lastCityLightValRef = useRef<number>(-1);
  const lastVolCityLightRef = useRef<number>(-1);
  const lastVolDateSyncRef = useRef<VolDateSyncState>({ targetMs: null, wallMs: 0 });
  const lastVolContMinRef = useRef<number | null>(null);
  const prevLabelsRef = useRef<Array<{ id: string; name: string; x: number; y: number; color: string }>>([]);
  const lastSentAzElevRef = useRef<{ az: number; el: number }>({ az: -999, el: -999 });
  const volInteractingRef = useRef<boolean>(false);
  const lastInteractionEndPerfRef = useRef<number>(0);
  const prevFrameEndPerfRef = useRef<number>(0);
  const prevCamPoseRef = useRef<{ az: number; el: number; fov: number; alt: number; eyeLat: number; eyeLon: number }>({
    az: -999, el: -999, fov: -999, alt: -999, eyeLat: -999, eyeLon: -999,
  });
  const lastUpdateSubRef = useRef<{ solarAtmMs: number; uniformsMs: number; starsPathsMs: number; cloudsMs: number } | undefined>(undefined);
  useEffect(() => {
    notifyReactComponentRenderEnd();
  });

  /** 렌더링 요청: 화면 변화 시 루프를 깨우고 지정 프레임 수만큼 렌더링 후 자동 슬립 */
  const requestRender = useCallback((frames = 4) => {
    framesToRenderRef.current = Math.max(framesToRenderRef.current, frames);
    if (!isLoopRunningRef.current && (isActiveRef.current || remoteViewRef.current) && glRef.current) {
      isLoopRunningRef.current = true;
      animFrameRef.current = requestAnimationFrame(animateRef.current);
    }
  }, []);

  // 선택·프리뷰 대상 변경/해제 시 정지 상태 GL 루프를 깨워 마커·테두리 카메라를 즉시 동기화
  useEffect(() => {
    if (!pickedTarget && !previewTarget) setPickedOutlineCam(null);
    requestRender(2);
  }, [pickedTarget, previewTarget, requestRender]);

  /**
   * **줌 진행도를 바꾸는 유일한 길.** 손짓 이동·놓기·끊김·착륙 애니메이션·구 손짓이 모두
   * 여기로 옵니다(예전에는 네 군데에 식이 복사돼 서로 달랐습니다). 축척·고도는
   * `zoomContinuum.ts` 가 한 줄로 풉니다 — 3D 내려다본 땅 폭 = 지도 폭 = 구 반지름.
   *
   * - 3D 카메라: 렌더 루프가 `zoomProgressRef` 를 읽습니다.
   * - 지도·실루엣·구: 프레임마다 한 번 손잡이로 옮깁니다(리렌더 없음).
   * - 겹침 불투명도·카드 모서리: Animated 값(리렌더 없음).
   * - React 상태: 단계(지도 띄움·타일/실루엣/구·넘김)가 바뀔 때 바로, 그 밖에는 120 ms 에 한 번.
   */
  const ascentLastCallRef = useRef(0);
  const skipBridgeSyncRef = useRef(false);
  const applyZoomProgress = useCallback((p: number, opts: { force?: boolean; keepCenter?: boolean; resetToHome?: boolean; skipBridgeSync?: boolean } = {}) => {
    const traceT0 = performance.now();
    if (ascentLastCallRef.current > 0 && traceT0 - ascentLastCallRef.current < 400) recordAscent('call', p, traceT0 - ascentLastCallRef.current); // 손짓 사이 쉬는 틈은 제외
    ascentLastCallRef.current = traceT0;
    const prev = zoomProgressRef.current;
    const { w, h } = viewSizeRef.current;
    const aspect = w / h;
    // 위성/우주에서 P_HANDOFF 아래로 깊게 줌인해 내려갈 때 착륙까지 마저 내려갑니다(중간 고도에 멈춰 있지 않음). 관측점에서 1.5km 이상 떨어져 있으면 그 지점으로 옮깁니다.
    if (prev >= P_HANDOFF && p < P_HANDOFF && !opts.resetToHome && !divingLocationRef.current) {
      const cc = mapCenterRef.current;
      const hh = homeRef.current;
      const dLatM = (cc.latitude - hh.latitude) * 111320;
      const dLonM = (cc.longitude - hh.longitude) * 111320 * Math.max(0.1, Math.cos((hh.latitude * Math.PI) / 180));
      const to = Math.hypot(dLatM, dLonM) >= 1500 ? cc : hh;
      cancelSettleRef.current?.();
      startDivingLandingRef.current?.(to.latitude, to.longitude);
      return;
    }
    // 위성에서 지상으로 돌아올 때 위성뷰의 좌우 방향을 지상 수직 시점 방위각으로 이어받습니다.
    if (prev >= P_HANDOFF && p < P_HANDOFF) {
      const satYaw = satelliteBridgeRef.current?.getPose?.()?.yawDeg;
      if (satYaw !== undefined && Number.isFinite(satYaw)) {
        const normYaw = ((satYaw % 360) + 360) % 360;
        cameraAzRef.current = normYaw;
        lastSentAzElevRef.current.az = normYaw;
        setCameraAzimuth(normYaw);
      }
    }
    zoomProgressRef.current = p;
    if (Math.abs(p - prev) > 1e-6) lastViewMoveMsRef.current = Date.now();
    if (p <= P_FOV_END) {
      fovRef.current = Math.min(130, Math.max(1, (30 + p * 90) / teleRef.current));
    } else if (Math.abs(teleRef.current - 1) > 1e-6) {
      teleRef.current = 1;
      onChangeTelephotoRef.current?.(1);
    }
    // 3D 가 보이는 동안(P_FADE_START 이하) 지도 한가운데는 관측점으로 고정.
    // 우주→위성 등 P_FADE_START 이상 구간은 명시적 귀환(resetToHome)이나 다이빙 착륙 중이 아니면 카메라 중심을 유지.
    if (p <= P_FADE_START) {
      mapCenterRef.current = { ...homeRef.current };
      obliqueAnchorRef.current = null;
    } else if ((opts.resetToHome || divingLocationRef.current) && !opts.keepCenter) {
      mapCenterRef.current = homeCenterStep(mapCenterRef.current, homeRef.current, prev, p);
    }
    // ⚠ 진행도 ↔ 축척은 관측점 위도로 풀고, 우주 상승 시 위성에서 보던 기울기·방위대로 수직점을 뒤로 밀어 구도를 유지합니다.
    const lonDelta = lonDeltaForProgress(p, homeRef.current.latitude, aspect);
    mapCenterRef.current = resolveObliqueSpaceCenter(p, lonDelta, mapCenterRef.current, obliqueAnchorRef, satelliteBridgeRef.current?.getPose?.());
    // 3D 상공 → 2D 무료 위성 타일 브릿지(1.30~2.12) → 우주 지면(MapGlobe / EarthGlobeGL, morph 0→1) 순으로 배타 전환합니다.
    const morph = globeMorphForLonDelta(lonDelta);
    globeMorphRef.current = morph;
    globeLatchRef.current = true;
    const mode: MapMode = p >= P_GLOBE_FADE_START ? 'globe' : 'tiles';

    // 3D 뷰는 위성 브릿지가 완전히 덮이기 전(P_HANDOFF)까지는 100% 불투명하게 유지, 덮이면 즉시 정지
    glOpacityAnim.setValue(glVisibleForProgress(p) ? 1 : 0);
    // 2D 위성 브릿지는 3D 위로 0 -> 1로 겹쳐 올라오고, 지구본이 완전히 덮을 때까지 바탕을 지킴
    bridgeOpacityAnim.setValue(bridgeOpacityForProgress(p));
    // 우주 지면(EarthGlobeGL)은 초기화 완료 후 P_GLOBE_FADE_START~END 구간에서 위성 브릿지 위로 페이드인
    mapOpacityAnim.setValue(globeReadyRef.current ? globeOpacityForProgress(p) : 0);
    globeOpacityAnim.setValue(1);
    // 카드 모서리는 구 형태를 따라 둥글어집니다.
    cardRadiusAnim.setValue(morph * 30);

    if (overlayFrameRef.current === null) {
      skipBridgeSyncRef.current = Boolean(opts.skipBridgeSync);
      overlayFrameRef.current = requestAnimationFrame(() => {
        overlayFrameRef.current = null;
        const skipBridge = skipBridgeSyncRef.current;
        skipBridgeSyncRef.current = false;
        const pp = zoomProgressRef.current;
        if (pp < P_FADE_START - 0.04) return;
        const cc = mapCenterRef.current;
        const vs = viewSizeRef.current;
        const d = lonDeltaForProgress(pp, homeRef.current.latitude, vs.w / vs.h);
        if (!skipBridge && (pp <= P_GLOBE_FADE_END + 0.08 || !globeReadyRef.current)) {
          // 다른 GL 층과 겹치는 전환 구간(3D↔브릿지, 브릿지↔지구본)에서는 브릿지 렌더 배율을 0.6 으로 묶어 동시 GPU 부하를 줄임(2026-12-13 GPU 행)
          const overlap = pp < P_HANDOFF || (globeReadyRef.current && pp > P_GLOBE_FADE_START);
          satelliteBridgeRef.current?.setView({
            lat: cc.latitude,
            lon: cc.longitude,
            lonDelta: d,
            width: vs.w,
            qualityCap: overlap ? 0.6 : 1,
            yawDeg: pp < P_HANDOFF ? ((cameraAzRef.current % 360) + 360) % 360 : undefined,
          });
        }
        if (pp >= P_HANDOFF) {
          mapGlobeRef.current?.setView({ radius: globeRadiusForDelta(cc.latitude, d, vs.w), center: cc, morph: globeMorphRef.current });
        }
      });
    } else if (!opts.skipBridgeSync) {
      skipBridgeSyncRef.current = false;
    }

    const key = `${p > P_FOV_END}|${p > P_FADE_START}|${p >= P_HANDOFF}|${p >= P_MAP_MOUNT}|${p >= P_GLOBE_FADE_START}|${p >= P_GLOBE_FADE_END}|${mode}`;
    const now = Date.now();
    if (opts.force || key !== zoomStateKeyRef.current || now - lastZoomStateMsRef.current > 750) {
      zoomStateKeyRef.current = key;
      lastZoomStateMsRef.current = now;
      markCameraEvent('reactZoom');
      setZoomProgressState(p);
      setOverlayMode(mode);
      setAltitudeMState(altitudeForProgress(p, homeRef.current.latitude, aspect, eyeHeightRef.current));
      recordAscentState(p);
    }
    if (glVisibleForProgress(p)) requestRender(2);
    recordAscent('cost', p, performance.now() - traceT0);
  }, [requestRender]);

  // PanResponder 는 처음 한 번만 만들어지므로 ref 로 부릅니다.
  const applyZoomProgressRef = useRef(applyZoomProgress);
  applyZoomProgressRef.current = applyZoomProgress;

  /**
   * 손을 뗀 뒤(§153) — 손가락 속도로 조금 더 미끄러지고, 두 겹이 반쯤 겹친 구간(3D ↔ 지도, 타일 ↔ 구 겹)이면
   * 가까운 끝까지 마저 갑니다. 한 번의 감속 곡선이라 손을 뗀 순간의 속도가 이어집니다.
   * `rate` 는 진행도/초(양수 = 줌아웃).
   */
  const cancelSettle = useCallback(() => {
    if (settleFrameRef.current !== null) cancelAnimationFrame(settleFrameRef.current);
    settleFrameRef.current = null;
  }, []);
  const settleZoom = useCallback((rate: number) => {
    cancelSettle();
    const from = zoomProgressRef.current;
    const vs = viewSizeRef.current;
    const lat = homeRef.current.latitude;
    const flung = flingProgress(from, rate);
    const clampedFlung = from < P_FADE_START ? Math.min(P_FADE_START, flung) : flung;
    const target = settleProgress(clampedFlung, lat, vs.w / vs.h, rate);
    const duration = settleDurationMs(from, target, rate);
    if (duration <= 0) {
      if (Math.abs(target - from) >= 1e-6) {
        applyZoomProgress(from, { force: true, keepCenter: true });
      }
      return;
    }
    const t0 = performance.now();
    const step = () => {
      if (divingLocationRef.current) {
        settleFrameRef.current = null;
        return;
      }
      const now = performance.now();
      const t = Math.max(0, Math.min(1, (now - t0) / duration));
      const p = from + (target - from) * easeOutCubic(t);
      if (t < 1) {
        applyZoomProgress(p);
        if (!divingLocationRef.current) settleFrameRef.current = requestAnimationFrame(step);
      } else {
        settleFrameRef.current = null;
        applyZoomProgress(target, { force: true, keepCenter: true });
        if (!divingLocationRef.current) setCameraFov(fovRef.current);
      }
    };
    settleFrameRef.current = requestAnimationFrame(step);
  }, [applyZoomProgress, cancelSettle]);
  cancelSettleRef.current = cancelSettle;

  useEffect(() => () => {
    if (overlayFrameRef.current !== null) cancelAnimationFrame(overlayFrameRef.current);
    if (divingAnimFrameRef.current !== null) cancelAnimationFrame(divingAnimFrameRef.current);
    if (settleFrameRef.current !== null) cancelAnimationFrame(settleFrameRef.current);
  }, []);

  useEffect(() => {
    isActiveRef.current = isActive;
    if (isActive) {
      sceneDirtyRef.current = true;
      requestRender(12);
    } else {
      isLoopRunningRef.current = false;
      if (animFrameRef.current) {
        cancelAnimationFrame(animFrameRef.current);
        animFrameRef.current = 0;
      }
      if (overlayFrameRef.current !== null) {
        cancelAnimationFrame(overlayFrameRef.current);
        overlayFrameRef.current = null;
      }
      if (settleFrameRef.current !== null) {
        cancelAnimationFrame(settleFrameRef.current);
        settleFrameRef.current = null;
      }
      if (divingAnimFrameRef.current !== null) {
        cancelAnimationFrame(divingAnimFrameRef.current);
        divingAnimFrameRef.current = null;
        setDivingLocation(null);
      }
    }
  }, [isActive, requestRender]);

  useEffect(() => {
    const wasSliding = isSlidingRef.current;
    isSlidingRef.current = isSliding;
    if (!isSliding && wasSliding) {
      if (scrubSettleTimerRef.current) {
        clearTimeout(scrubSettleTimerRef.current);
        scrubSettleTimerRef.current = null;
      }
      // 슬라이더에서 손을 떼는 순간: 드래그 중 예약된 레거시 구름 타이머(180ms)가 뒤늦게 터지지 않게 즉시 플러시합니다.
      if (cloudRebuildTimerRef.current) {
        clearTimeout(cloudRebuildTimerRef.current);
        cloudRebuildTimerRef.current = null;
        lastCloudSceneMsRef.current = -1e15;
      }
      sceneDirtyRef.current = true;
      lastTargetSyncPerfRef.current = performance.now();
      if (volPendingRef.current) {
        // 비동기 빌드가 이미 대기 중이면 완료 후 1회만 수렴하도록 옛 구름 재수렴을 돌리지 않습니다.
        volSettleRef.current = 0;
        requestRender(1);
      } else {
        volSettleRef.current = Math.max(volSettleRef.current, 18);
        requestRender(4);
      }
    }
  }, [isSliding, requestRender]);

  // 볼륨 하늘 실시간 구름 유영 및 LIVE 시계 진행: 현재시간 자동재생 중일 때만 4초 간격으로 가볍게 갱신해 유휴 GPU/발열을 식힙니다.
  useEffect(() => {
    if (!isActive) return;
    const timer = setInterval(() => {
      const st = useCelestialStore.getState();
      const isLiveNow = !st.isTimeMachineEnabled && Math.abs(targetTimeMsRef.current - Date.now()) <= 60_000;
      if (
        isLiveNow &&
        volRef.current &&
        !isSlidingRef.current &&
        !volPendingRef.current &&
        volSettleRef.current <= 0 &&
        !st.isGestureBlocked
      ) {
        requestRender(1);
      }
    }, 4000);
    return () => clearInterval(timer);
  }, [isActive, requestRender]);

  // 외부(SunCamera 등)에서 3D 씬 고화질 스냅샷을 캡처할 수 있도록 핸들 노출
  //
  // ⚠ **실패하면 왜 실패했는지 남깁니다.** 예전에는 어떤 이유로 실패하든
  //   `null` 하나만 돌려줬고, 부르는 쪽(SunCamera 촬영 결과 화면)은 그걸
  //   받으면 썸네일 칸을 **통째로 안 그렸습니다**. 그래서 화면에서는 아무
  //   설명 없이 시뮬레이터 썸네일만 사라졌습니다 — 실기 보고 그대로입니다.
  //   이유를 `lastSnapshotErrorRef` 에 담아 두면 그 칸에 대신 적을 수 있습니다.
  const lastSnapshotErrorRef = useRef<string | null>(null);
  /** 스냅샷 직전에 GL 버퍼에서 직접 잰 가운데 32×32 평균 밝기. −1 = 못 쟀음. */
  const lastBufferMeanRef = useRef<number>(-1);
  /** 지금 눈 위치의 지형 틀(지반 표본). 이 자리의 지형이 아직 안 왔으면 null. */
  const groundFrame = () => {
    const renderer = rendererRef.current, patch = demPatchRef.current, here = eyeCoords();
    if (!renderer || !patch || !here) return null;
    // 받아 둔 블록이 눈 둘레를 덮는 동안만(옛 "받은 키 = 위치 키" 검사를 눈 이동에 맞게 바꿈).
    if (!blockCovers(patch, here.latitude, here.longitude, denseRadiusM(patch), 0)) return null;
    const ground = sceneHeightSampler(renderer, patch, demMaskPatchRef.current);
    if (!ground) return null;
    return { ground };
  };
  // 땅 프로필: 지형 패치 번호와 눈 높이가 같은 동안은 다시 만들지 않습니다(40 km 프로필은 샘플 십수만 번).
  horizonCacheRef.current = () => {
    const renderer = rendererRef.current, patch = demPatchRef.current;
    if (!renderer || !patch) return null;
    const sample = sceneHeightSampler(renderer, patch, demMaskPatchRef.current);
    if (!sample) return null;
    const ground = sample(0, 0) ?? simRef.current?.terrain?.observerElevation ?? 0;
    const eye = ground + (eyeHeightRef.current ?? 1.6);
    const key = `${demSerialRef.current}|${eye.toFixed(1)}`;
    if (skylineCacheRef.current?.key === key) return skylineCacheRef.current;
    const prof = buildHorizonProfile(sample, eye, { maxDistM: 40000 });
    const fn = (az: number) => { const v = skylineAngleDeg(prof, az); return v > -89 ? v : null; };
    return (skylineCacheRef.current = { key, prof, fn });
  };

  return { applyEyeHeightRef, ascentNear, bridgeReady, noteEyeHeight, eyeCoords, width, height, SCENE_WIDTH, SCENE_HEIGHT, cameraAzimuth, setCameraAzimuth, cameraElevation, setCameraElevation, cameraFov, setCameraFov, celestialLabels, setCelestialLabels, rendererRef, sceneRef, cameraRef, terrainRef, groundYRef, eyeGroundElevRef, compassGroupRef, terrainFieldRef, farHorizonFieldRef, farHorizonKeyRef, farHorizonAbortRef, urbanLoadedKeyRef, urbanCenterRef, noiseOriginRef, volSceneOriginRef, urbanSerialRef, demSerialRef, bldCoverRef, buildingFieldRef, nearBuildingDataRef, mergedBuildingRef, farTilesRef, farLocKeyRef, farAbortRef, tallPrefetchKeyRef, tallPrefetchAbortRef, prefetchTallLandmarks, farLightTilesRef, farLightCachedDataRef, farLightLocKeyRef, farLightLoadingRef, farLightAbortRef, applyFarBuildingLights, cityLightKeyRef, applyCityLights, bldCenterRef, skylineCacheRef, horizonCacheRef, horizonCache, buildingLoadedKeyRef, buildingProgressRef, buildingRetryTimerRef, buildingRetryCountRef, seaPlaneRef, demPatchRef, demMaskPatchRef, demLoadingKeyRef, demWantKeyRef, demRetryTimerRef, demRetryCountRef, cloudShadowTexRef, cloudShadowKeyRef, demLoadedKeyRef, demRetryTick, setDemRetryTick, eyeRef, eyeMovingRef, prevLocCoordsRef, demRecenterAfterRef, buildingSyncTick, setBuildingSyncTick, buildingRetryTick, setBuildingRetryTick, sunRef, moonRef, moonGroundCacheRef, starFieldRef, milkyWayRef, celestialPathsRef, hidePathsForExposureRef, equToHorizonRef, lastCloudOpticsRef, composerRef, glRef, animFrameRef, isSceneReadyRef, cameraAzRef, cameraElevRef, fovRef, cameraRollRef, viewCenterOffsetYFracRef, zoomProgressRef, teleRef, pinchTeleRef, onChangeTelephotoRef, onPinchZoomStateRef, onZoomMinLimitRef, onChangeEyeHeightRef, pickEnabledRef, onPickTargetRef, onContextMenuPickRef, pickedTargetRef, previewTargetRef, pickedViewRef, pickedOutlineCam, setPickedOutlineCam, tapStartMsRef, pickAtRef, doPickRef, eyeHeightRef, savedGroundElevRef, altitudeMState, setAltitudeMState, zoomProgressState, setZoomProgressState, overlayMode, setOverlayMode, ascended, bridgeWarm, viewAdjusting, setViewAdjusting, adjustTimerRef, markAdjustingRef, overlayWarm, setOverlayWarm, overlayLive, overlayPrewarm, setOverlayPrewarm, prewarmMinuteRef, divingLocation, divingLocationRef, setDivingLocation, startDivingLandingRef, pendingPick, setPendingPick, lastViewMoveMsRef, homeRef, mapCenterRef, obliqueAnchorRef, viewSizeRef, mapCanvasRef, mapGlobeRef, satelliteBridgeRef, globeLatchRef, globeMorphRef, globeReady, onGlobeReadyChange, settleFrameRef, pinchSamplesRef, driftAnchorRef, overlayFrameRef, lastZoomStateMsRef, zoomStateKeyRef, glOpacityAnim, bridgeOpacityAnim, mapOpacityAnim, globeOpacityAnim, cardRadiusAnim, divingAnimFrameRef, longPressTimerRef, touchStartLocRef, lastTouchRef, pinchDistRef, sunAltRef, sunAzRef, predictionRef, simRef, weatherRef, volBucketWxRef, layersRef, skySettingsRef, volRef, volBusyRef, volFailedRef, volKeyRef, volPrewarmBakeKeyRef, volSizeRef, bufSizeRef, isSnapshottingRef, metarRef, metarsRef, volSettleRef, volRefineRef, volRefineStartRef, volAccumOnRef, volViewRef, volHasSceneRef, lastVolSceneRef, volFreshRef, volDrewRef, volPendingRef, volBuildSeqRef, VOL_BAKE_DEBOUNCE_MS, volBakeDebounceTimerRef, volBakeDebounceKeyRef, clearVolBakeDebounce, prewarmedDayKeyRef, prewarmCancelRef, volGovRef, volQualityRef, pixelRatioRef, sceneWidthRef, layoutSizeRef, glScaleRef, syncGlDrawingBufferSize, timelineRef, isActiveRef, aerialAzUnwrappedRef, remoteViewRef, remoteFramesRef, overrideSceneTimeMsRef, starBoostOverrideRef, exposureScaleRef, lastAppliedExposureScaleRef, shutterSRef, toyboxModeRef, longExpSkipVolRef, accumDirectiveRef, liveAccumRef, activeBatchAccumResolveRef, isSlidingRef, trackingTargetRef, onSelectTrackingTargetRef, lastTrackingHudSyncMsRef, trackingActiveUntilRef, lastVolContWallMsRef, scrubSettleTimerRef, targetTimeMsRef, lastSyncedPropTimeMsRef, lastTargetSyncPerfRef, lastCloudRebuildMsRef, lastCloudSunAltRef, lastCloudSceneMsRef, lastCloudWeatherRef, renderedTimeMsRef, cloudRebuildTimerRef, lastSlidingVolBuildTimeRef, lastVolIsFastRef, animateRef, framesToRenderRef, isLoopRunningRef, lastRenderTsRef, lastRenderedSceneTimeMsRef, sceneDirtyRef, lastUpdateSceneTimeMsRef, lastUpdateSceneWallMsRef, lastAppliedTuningRef, locationRef, nightLightsRef, lightMapRef, fullLightMap, lastCityPatchRef, cachedCityFieldRef, getCachedCityField, cityExpCompRef, overrideStartBucketMsRef, cachedLightEstRef, getLightEst, lastCityLightValRef, lastVolCityLightRef, lastVolDateSyncRef, lastVolContMinRef, prevLabelsRef, lastSentAzElevRef, volInteractingRef, lastInteractionEndPerfRef, prevFrameEndPerfRef, prevCamPoseRef, lastUpdateSubRef, requestRender, ascentLastCallRef, applyZoomProgress, applyZoomProgressRef, cancelSettle, settleZoom, cancelSettleRef, lastSnapshotErrorRef, lastBufferMeanRef, groundFrame };
}
export type C1 = C0 & ReturnType<typeof useSky3D0>;
