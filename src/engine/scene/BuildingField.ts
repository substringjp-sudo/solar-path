/**
 * BuildingField.ts — 반경 1 km LOD1 건물 고도 매스 메시 (구면 투영 + 지형 3패스 호환).
 *
 * TerrainField / SeaPlane 과 동일한 `GROUND_PROJECT_GLSL` 및 `ringRadius` 깊이 규약을 쓰므로,
 * 산·언덕·지평선·구름·해·달과의 앞뒤 가림(depth)이 정확히 일치하며
 * 볼륨 하늘의 `LAYER_TERRAIN_DIST`(구름 차단) · `LAYER_TERRAIN_LIT`(하늘/태양/연무 조도)에도 함께 들어갑니다.
 */
import { nearDetailDefines, nearDetailOn } from './terrainLook'; import { refineNearWalls } from '../../utils/buildings/nearWalls';
import * as THREE from 'three';
import { makeDemUniforms, setDemObserver, type DemPatch } from '../../utils/terrain/demTiles';
import { makeTuningUniforms } from '../../utils/weather/atmosphere';
import { LAYER_TERRAIN_DIST, LAYER_TERRAIN_LIT } from './SceneComposer';
import {
  BUILDING_HEIGHT_HALF_M,
  buildBuildingHeightTexture,
  createBuildingThreeGeometry,
  createEmptyBuildingHeightTexture,
  type BuildingMeshData,
} from '../../utils/buildings/buildingTiles';
import { appendDeckMesh, buildDeckHeightTexture, buildDeckMesh, createEmptyDeckHeightTexture, deckAt, deckLampEncoding, DECK_LAMPS_MAX, type DeckMesh } from '../../utils/buildings/bridgeDecks';
import { SKY_TINT } from './terrainSkyDir';
import { LAMP_ARM_REACH_M, LAMP_POLE_HEIGHT_M } from '../../utils/buildings/roadLampAlign';
import { clamp01, smoothstep01 as smooth01 } from '../../utils/math';
import { markCameraEvent } from '../../utils/perf/cameraPerfTrace';
import type { FarBuildingLightData, FarRoadMeshData } from '../../utils/buildings/farBuildingsLoad';
import type { CityLightPointData } from '../../utils/buildings/cityLightPoints';
import type { UrbanMaskResult } from '../../utils/buildings/mvtTiles';
import { buildForestClumpPrototypes, buildSignalPrototype, buildTreePrototypes, extractForestClumps, extractStreetTreesBySpecies, type PropMeshPrototype, type StreetPropInstances } from '../../utils/buildings/streetProps';
import {
  BUILDING_VERT,
  LAMP_VERT, LAMP_FRAG,
  FAR_ROAD_VERT, FAR_ROAD_FRAG,
  FAR_BLD_LIGHT_VERT, FAR_BLD_LIGHT_FRAG,
} from './BuildingFieldShaders';
import { BUILDING_FRAG } from './BuildingFieldShadersMain';
import { FAR_BLD_SIL_VERT, FAR_BLD_SIL_FRAG, FAR_BLD_SIL_LIT_FRAG, FAR_BLD_SIL_WINDOW_FRAG, FAR_BLD_SHADOW_VERT, FAR_BLD_SHADOW_LIT_FRAG, CITY_LIGHT_VERT, CITY_LIGHT_FRAG, LAMP_3D_VERT, LAMP_3D_FRAG, FOREST_CLUMP_LIT_FRAG } from './BuildingFieldShadersFar';

/**
 * 위경도 기반 건축 지붕 권역 가중치 (x=한국, y=일본, z=유럽, w=북미/기타, 합=1).
 * 셰이더에서 평지붕 방수 도장(한국형 녹색 우레탄 등)·경사지붕 기와/테라코타/슁글 색감을 분기합니다.
 */
function computeRoofRegionWeights(lat: number, lon: number, out: THREE.Vector4): void {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    out.set(0, 0, 0, 1);
    return;
  }
  const band = (v: number, lo: number, hi: number, pad: number) =>
    smooth01((v - (lo - pad)) / pad) * (1 - smooth01((v - hi) / pad));
  const kr = band(lat, 33.0, 39.2, 0.8) * band(lon, 124.4, 129.45, 0.45);
  const jp = band(lat, 24.0, 46.0, 1.0) * band(lon, 129.55, 146.5, 0.55) * (1 - kr);
  const eu = band(lat, 35.0, 71.0, 2.0) * band(lon, -11.0, 40.0, 2.5);
  const sum = kr + jp + eu;
  if (sum >= 1) {
    out.set(kr / sum, jp / sum, eu / sum, 0);
  } else {
    out.set(kr, jp, eu, 1 - sum);
  }
}

/**
 * 현지 시각(0~24h)에 따른 야간 창문 점등 비율 (0~1).
 * - 저녁(16:00~21:30): 약 46% 점등
 * - 늦은 밤~자정(21:30~24:00): 46% -> 22% 점진 감소
 * - 심야(00:00~02:00): 22% -> 1% 감소
 * - 새벽 2시 이후(02:00~05:30): 1%(0.01) 유지 (건물당 floor 내림으로 소형 시골 건물은 완전 소등)
 */
export function computeNightWindowRate(localHour: number): number {
  const h = ((localHour % 24) + 24) % 24;
  if (h >= 2 && h < 5.5) return 0.01;
  if (h < 2) return 0.22 - (0.22 - 0.01) * smooth01(h / 2.0);
  if (h >= 21.5) return 0.46 - (0.46 - 0.22) * smooth01((h - 21.5) / 2.5);
  if (h >= 16) return 0.46;
  if (h < 8.5) return 0.01 + (0.24 - 0.01) * smooth01((h - 5.5) / 3.0);
  return 0.24 + (0.46 - 0.24) * smooth01((h - 8.5) / 7.5);
}

/** 태양 고도(°), 도시 불빛 옵션 및 지역 빛지도 밝기(localNorm)에 따른 창문 발광 세기. */
export function computeNightWindowGlow(sunAltDeg: number, cityLightsEnabled: boolean = true, localNorm: number = 1): number {
  if (!cityLightsEnabled || !Number.isFinite(sunAltDeg)) return 0;
  const regionScale = 0.25 + 0.75 * Math.max(0, Math.min(1, localNorm));
  return smooth01((6.0 - sunAltDeg) / 10.0) * regionScale;
}


/**
 * 2026-11-23 근·중거리(400 m 이내, 300 m 까지 원형 유지)의 가로등을 실제 3D 형태(기둥 · 팔 · 갓 · 전구)로 그리는 프로토타입 기하.
 * +X 방향을 도로 안쪽으로 두고(셰이더에서 aLampDir 로 회전), part=0 은 기둥·팔·갓, part=1 은 아래쪽 전구 발광면.
 */
function createLampPrototypeGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const parts: number[] = [];

  const pushQuad = (
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    n: [number, number, number],
    part: number,
  ) => {
    for (const p of [a, b, c, a, c, d]) {
      positions.push(p[0], p[1], p[2]);
      normals.push(n[0], n[1], n[2]);
      parts.push(part);
    }
  };

  const addTaperBox = (
    x0: number, x1: number,
    y0: number, y1: number,
    z0: number, z1: number,
    topScaleXZ: number,
    part: number,
  ) => {
    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;
    const tx0 = cx + (x0 - cx) * topScaleXZ;
    const tx1 = cx + (x1 - cx) * topScaleXZ;
    const tz0 = cz + (z0 - cz) * topScaleXZ;
    const tz1 = cz + (z1 - cz) * topScaleXZ;

    pushQuad([tx0, y1, tz1], [tx1, y1, tz1], [tx1, y1, tz0], [tx0, y1, tz0], [0, 1, 0], part);
    pushQuad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], part);
    pushQuad([x0, y0, z1], [x1, y0, z1], [tx1, y1, tz1], [tx0, y1, tz1], [0, 0, 1], part);
    pushQuad([x1, y0, z0], [x0, y0, z0], [tx0, y1, tz0], [tx1, y1, tz0], [0, 0, -1], part);
    pushQuad([x1, y0, z1], [x1, y0, z0], [tx1, y1, tz0], [tx1, y1, tz1], [1, 0, 0], part);
    pushQuad([x0, y0, z0], [x0, y0, z1], [tx0, y1, tz1], [tx0, y1, tz0], [-1, 0, 0], part);
  };

  // 1) 기둥 (0 ~ 8.6m, 아래 0.26m → 위 0.16m)
  addTaperBox(-0.13, 0.13, 0.0, 8.60, -0.13, 0.13, 0.62, 0.0);
  // 2) 수평 암 / 브래킷 (기둥 꼭대기에서 도로 안쪽 +X 로 1.45m 뻗음)
  addTaperBox(0.02, 1.45, 8.38, 8.54, -0.06, 0.06, 1.0, 0.0);
  // 3) 등기구 갓 (위쪽과 옆쪽을 덮는 갓 — 밤하늘 위에서도 가로등 윤곽이 뚜렷함)
  addTaperBox(1.12, 1.80, 8.50, 8.68, -0.22, 0.22, 0.88, 0.0);
  // 4) 아래쪽 발광 전구판 (갓 아래에만 위치해 위쪽 별과 섞이지 않음)
  addTaperBox(1.18, 1.72, 8.43, 8.50, -0.16, 0.16, 1.0, 1.0);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('aPart', new THREE.Float32BufferAttribute(parts, 1));
  return geo;
}

export interface BuildingFieldHandle {
  mesh: THREE.Mesh;
  distMesh: THREE.Mesh;
  litMesh: THREE.Mesh;
  windowMesh: THREE.Mesh;
  /** 2026-11-18 중·원거리 가로등 점(지평선 아래 도로용). 부르는 쪽이 씬의 LAYER_MID 에 넣습니다. */
  lampPoints: THREE.Points;
  /** 원거리 건물 층별 야간 불빛 점(3D 메시 없이 밤에만 표시). */
  farLightPoints: THREE.Points;
  /** 원거리 건물 세로 실루엣 띠(불빛 점 사이가 투명해 보이지 않게 가림). */
  farLightSilhouettes: THREE.Mesh;
  /** 원거리 건물 실루엣의 볼륨 MRT 쌍둥이(지형·3D 건물과 동일한 대기원근·연무·구름 그림자 적용). */
  farLightSilhouettesLit: THREE.Mesh;
  /** 원거리 건물 실루엣 표면의 야간 층별 창문 발광 메쉬(silGeo 재사용, AdditiveBlending). */
  farLightSilhouettesWindows: THREE.Mesh;
  /** 원거리 건물 투영 그림자(기존 silGeo 재사용, LAYER_TERRAIN_LIT 직달광 알파만 감쇠). */
  farLightShadowsLit: THREE.Mesh;
  /** 주간 중·원거리(820 m ~ 26 km) 연속 도로 리본 메시. */
  farRoadMesh: THREE.Mesh;
  setFarBuildingLights: (data: FarBuildingLightData | null) => void;
  setFarRoads: (data: FarRoadMeshData | null) => void;
  /** 먼 도시(24~330 km) 불빛 점(밤 불빛 지도에서). 부르는 쪽이 씬의 LAYER_MID 에 넣습니다. */
  cityLightPoints: THREE.Points;
  setCityLights: (data: CityLightPointData | null) => void;
  /** 먼 도시 불빛의 밤 정도(0~1). 지역 빛지도 배율은 곱하지 않습니다. */
  setCityLightGlow: (glow: number) => void;
  /** 2026-11-23 근·중거리(400 m 이내, 300 m 까지 원형 유지)의 실제 3D 가로등 형태(기둥·팔·갓·전구). */
  lampMesh3D: THREE.Mesh;
  /** 근·중거리(420 m 이내) 보도 가로수 및 공원·녹지 나무 3D 인스턴스 그룹(수종별 5개 메시). */
  treeMesh3D: THREE.Group;
  /** 중·원거리(140 m ~ 3.45 km) 산림 군락 3면 크로스카드 그룹(LAYER_MID 깊이·폴백 패스). */
  forestClumpGroup: THREE.Group;
  /** 중·원거리 산림 군락의 볼륨 MRT 쌍둥이 그룹(LAYER_TERRAIN_LIT — 지형과 동일한 물리 조도·연무). */
  forestClumpLitGroup: THREE.Group;
  /** 중·원거리 산림 군락 깊이·폴백 재질(볼륨 하늘 모드에서 colorWrite=false 전환용). */
  forestClumpMaterial: THREE.ShaderMaterial;
  /** 근·중거리(420 m 이내) 간선도로 교차로 신호등 3D 인스턴스 메시. */
  signalMesh3D: THREE.Mesh;
  /** 도시 마스크로부터 근·중거리 가로수/공원 나무와 교차로 신호등을 갱신합니다. */
  setStreetProps: (mask: UrbanMaskResult | null | undefined, lat?: number, lon?: number) => void;
  /** 가로등 자리(동 x, 남 z, m) 쌍과 선택적 도로 방향 벡터(dx, dz). null 이면 지웁니다. */
  setLamps: (xz: Float32Array | null | undefined, dirs?: Float32Array | null | undefined) => void;
  /** 원거리(1~30 km) 도로 중심선 일렬 가로등 자리(동 x, 남 z, m) 쌍. */
  setFarLamps: (xz: Float32Array | null | undefined) => void;
  /** 가로등 밝기(0 = 끔)와 화면 배율(점 크기). */
  setLampGlow: (glow: number, pixelRatio?: number) => void;
  material: THREE.ShaderMaterial;
  setBuildings: (data: BuildingMeshData | null) => void;
  setPatch: (patch: DemPatch | null, eyePatch?: DemPatch | null, farPatch?: DemPatch | null) => void;
  setObserver: (lat: number, lon: number) => void;
  setEyeOffset: (eastM: number, southM: number) => void;
  setUrbanEyeOffset: (eastM: number, southM: number) => void;
  setVisible: (v: boolean) => void;
  setWindowLighting: (rate: number, glow: number) => void;
  /** 지형과 공유하는 지표 기상 텍스처(적설·강우 젖음)를 연결합니다. */
  setSurfaceWeather: (tex: THREE.Texture | null, valid: boolean) => void;
  hasGeometry: () => boolean;
  geomSerial: () => number;
  /** 건물 및 고가도로·교각 높이장 텍스처(지형 및 이웃 건물 그림자 캐스팅용). */
  heightMap: () => { texture: THREE.Texture | null; halfM: number; deckTexture: THREE.Texture | null };
  dispose: () => void;
}

export function createBuildingField(opts: { observerElevM?: number; eyeHeightM?: number } = {}): BuildingFieldHandle {
  const emptyBldHeightTex = createEmptyBuildingHeightTexture();
  const emptyDeckHeightTex = createEmptyDeckHeightTexture();
  let activeBldHeightTex: THREE.DataTexture | null = null;
  let activeDeckHeightTex: THREE.DataTexture | null = null;
  let activeBldHeightHalfM = BUILDING_HEIGHT_HALF_M;

  const uniforms: Record<string, THREE.IUniform> = {
    ...makeTuningUniforms(),
    ...makeDemUniforms(null),
    ...makeDemUniforms(null, 'demEye'),
    ...makeDemUniforms(null, 'demFar'),
    uObsElevM: { value: opts.observerElevM ?? 0 },
    uEyeHeightM: { value: opts.eyeHeightM ?? 1.6 },
    uBlendInner: { value: 0.30 },
    uBldEyeOffset: { value: new THREE.Vector2(0, 0) },
    uUrbanEyeOffset: { value: new THREE.Vector2(0, 0) },
    uBldHeightTex: { value: emptyBldHeightTex },
    uBldHeightValid: { value: 0 },
    uBldHeightHalfM: { value: BUILDING_HEIGHT_HALF_M },
    uDeckHeightTex: { value: emptyDeckHeightTex },
    uDeckHeightValid: { value: 0 },
    uDepthOnly: { value: 0 },
    uSunAzRad: { value: 0 },
    uSunAltRad: { value: 0.5 },
    uSunAltDeg: { value: 30 },
    uMoonAzRad: { value: 0 },
    uMoonAltRad: { value: -0.5 },
    uSurfaceIrr: { value: new THREE.Vector3(0.3, 0.3, 0.3) },
    uSunRadiance: { value: new THREE.Vector3(1.5, 1.4, 1.2) },
    uMoonRadiance: { value: new THREE.Vector3(0, 0, 0) },
    uExposure: { value: 1 },
    uSaturation: { value: 1 },
    uHazeRadiance: { value: new THREE.Vector3(0.3, 0.4, 0.6) },
    uAerial: { value: 1 },
    uUseLutAerial: { value: 0.0 },
    uLutSkyGain: { value: 0.0 },
    uLutHazeSrc: { value: 0.0 },
    uLutFogExtKm: { value: 0.0 },
    tTerrainAerial: { value: null as THREE.Texture | null },
    uBeta: { value: 0.08 },
    uFogExtKm: { value: 0.0 },
    uAngstrom: { value: 1.3 },
    uElevScale: { value: 1 },
    uOzoneDU: { value: 300 },
    uOvercast: { value: 0 },
    uDiagRaw: { value: 0 },
    uCityWallGain: { value: 0 },
    uFlatFacade: { value: 0 },
    uGroundGrain: { value: 0 },
    uGroundGrainCell: { value: 2 },
    uCityDirXZ: { value: new THREE.Vector2(0, -1) },
    uWinRate: { value: 0.46 },
    uWinGlow: { value: 0 },
    uCityGlow: { value: 0 },
    uLampGlow: { value: 0 },
    uLampPx: { value: 1 },
    uSnowCover: { value: 0 },
    uSnowLineM: { value: 6000 },
    uSnowBeltM: { value: 180 },
    uSeasonPhase: { value: 0.45 },
    uTemperateFactor: { value: 1.0 },
    uBiomeParams: { value: new THREE.Vector4(0, 0, 0, 0) },
    uRoofRegion: { value: new THREE.Vector4(0, 0, 0, 1) },
    uSurfaceWeatherTex: { value: emptyBldHeightTex },
    uSurfaceWeatherValid: { value: 0 },
    // 밤 불빛 지도 — 값은 땅 재질에서 프레임마다 옮김(skyScene3DGlFrame). 먼 도시 점이 늘 읽으므로 물길 시험판과 무관하게 둠.
    uCityPatchTex: { value: null }, uCityPatchValid: { value: 0 }, uCityPatchHalfM: { value: 60000 }, uCityPatchScale: { value: 1 }, uFarUrban: { value: 0 },
    // 16비트 log2 지형 거리 판 기반 픽셀 단위 야간 불빛 가림 (Timewarp 회전 중에도 동일 호모그래피로 샘플링)
    uTerrainDistTex: { value: null }, uTerrainDistOn: { value: 0 }, uTerrainDistRes: { value: new THREE.Vector2(1, 1) },
    uTerrainDistTimewarpOn: { value: 0 }, uTerrainDistTimewarpH: { value: new THREE.Matrix3() },
  };

  Object.assign(uniforms, { uDeckLamps: { value: Array.from({ length: DECK_LAMPS_MAX }, () => new THREE.Vector3()) }, uSkyTFlat: SKY_TINT.flat, uLampColor: { value: new THREE.Vector3(0.30, 0.26, 0.20) } });

  const material = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: BUILDING_VERT,
    fragmentShader: BUILDING_FRAG,
    side: THREE.FrontSide,
    depthWrite: true,
    depthTest: true,
  });

  const distMaterial = material.clone();
  distMaterial.uniforms = material.uniforms;
  distMaterial.defines = { TERRAIN_DIST_OUT: 1 };
  distMaterial.transparent = false;
  distMaterial.blending = THREE.NoBlending;

  const litMaterial = material.clone();
  litMaterial.uniforms = material.uniforms;
  litMaterial.defines = { TERRAIN_LIT_OUT: 1, ...nearDetailDefines() };
  litMaterial.transparent = false;
  litMaterial.blending = THREE.NoBlending;

  const windowMaterial = material.clone();
  windowMaterial.uniforms = material.uniforms;
  windowMaterial.defines = { TERRAIN_WINDOW_OUT: 1, ...nearDetailDefines() };
  windowMaterial.transparent = true;
  windowMaterial.blending = THREE.AdditiveBlending;
  windowMaterial.depthWrite = false;
  windowMaterial.depthTest = true;
  windowMaterial.depthFunc = THREE.LessEqualDepth;
  windowMaterial.polygonOffset = true;
  windowMaterial.polygonOffsetFactor = -2;
  windowMaterial.polygonOffsetUnits = -4;

  const emptyGeo = new THREE.BufferGeometry();
  const mesh = new THREE.Mesh(emptyGeo, material);
  mesh.name = 'buildingField';
  mesh.frustumCulled = false;
  mesh.visible = false;

  const distMesh = new THREE.Mesh(emptyGeo, distMaterial);
  distMesh.name = 'buildingFieldDist';
  distMesh.frustumCulled = false;
  distMesh.visible = false;
  distMesh.layers.set(LAYER_TERRAIN_DIST);

  const litMesh = new THREE.Mesh(emptyGeo, litMaterial);
  litMesh.name = 'buildingFieldLit';
  litMesh.frustumCulled = false;
  litMesh.visible = false;
  litMesh.layers.set(LAYER_TERRAIN_LIT);

  const windowMesh = new THREE.Mesh(emptyGeo, windowMaterial);
  windowMesh.name = 'buildingFieldWindows';
  windowMesh.frustumCulled = false;
  windowMesh.visible = false;

  // 2026-11-18 중·원거리 가로등 점(밤에 지평선 아래 도로만 보임).
  const lampMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: LAMP_VERT,
    fragmentShader: LAMP_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
  });
  const lampPoints = new THREE.Points(new THREE.BufferGeometry(), lampMaterial);
  lampPoints.name = 'streetLamps';
  lampPoints.frustumCulled = false;
  lampPoints.visible = false;

  const farLightMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: FAR_BLD_LIGHT_VERT,
    fragmentShader: FAR_BLD_LIGHT_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
  });
  const farLightPoints = new THREE.Points(new THREE.BufferGeometry(), farLightMaterial);
  farLightPoints.name = 'farBuildingLights';
  farLightPoints.frustumCulled = false;
  farLightPoints.visible = false;

  const farSilMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: FAR_BLD_SIL_VERT,
    fragmentShader: FAR_BLD_SIL_FRAG,
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: true,
    depthTest: true,
  });
  const farSilEmptyGeo = new THREE.BufferGeometry();
  const farLightSilhouettes = new THREE.Mesh(farSilEmptyGeo, farSilMaterial);
  farLightSilhouettes.name = 'farBuildingSilhouettes';
  farLightSilhouettes.frustumCulled = false;
  farLightSilhouettes.visible = false;

  const farSilLitMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: FAR_BLD_SIL_VERT,
    fragmentShader: FAR_BLD_SIL_LIT_FRAG,
    side: THREE.DoubleSide,
    transparent: false,
    blending: THREE.NoBlending,
    depthWrite: true,
    depthTest: true,
  });
  const farLightSilhouettesLit = new THREE.Mesh(farSilEmptyGeo, farSilLitMaterial);
  farLightSilhouettesLit.name = 'farBuildingSilhouettesLit';
  farLightSilhouettesLit.frustumCulled = false;
  farLightSilhouettesLit.visible = false;
  farLightSilhouettesLit.layers.set(LAYER_TERRAIN_LIT);

  const farSilWindowMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: FAR_BLD_SIL_VERT,
    fragmentShader: FAR_BLD_SIL_WINDOW_FRAG,
    side: THREE.DoubleSide,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    depthFunc: THREE.LessEqualDepth,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const farLightSilhouettesWindows = new THREE.Mesh(farSilEmptyGeo, farSilWindowMaterial);
  farLightSilhouettesWindows.name = 'farBuildingSilhouettesWindows';
  farLightSilhouettesWindows.frustumCulled = false;
  farLightSilhouettesWindows.visible = false;

  const farShadowLitMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: FAR_BLD_SHADOW_VERT,
    fragmentShader: FAR_BLD_SHADOW_LIT_FRAG,
    side: THREE.DoubleSide,
    transparent: true,
    blending: THREE.CustomBlending,
    blendEquation: THREE.AddEquation,
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.OneFactor,
    blendEquationAlpha: THREE.AddEquation,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    depthWrite: false,
    depthTest: true,
  });
  const farLightShadowsLit = new THREE.Mesh(farSilEmptyGeo, farShadowLitMaterial);
  farLightShadowsLit.name = 'farBuildingShadowsLit';
  farLightShadowsLit.frustumCulled = false;
  farLightShadowsLit.visible = false;
  farLightShadowsLit.renderOrder = 1;
  farLightShadowsLit.layers.set(LAYER_TERRAIN_LIT);

  const farRoadMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: FAR_ROAD_VERT,
    fragmentShader: FAR_ROAD_FRAG,
    side: THREE.DoubleSide,
    transparent: true,
    blending: THREE.NormalBlending,
    depthWrite: false,
    depthTest: true,
  });
  const farRoadMesh = new THREE.Mesh(new THREE.BufferGeometry(), farRoadMaterial);
  farRoadMesh.name = 'farRoadMesh';
  farRoadMesh.frustumCulled = false;
  farRoadMesh.visible = false;

  const cityLightMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: CITY_LIGHT_VERT,
    fragmentShader: CITY_LIGHT_FRAG,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
  });
  const cityLightPoints = new THREE.Points(new THREE.BufferGeometry(), cityLightMaterial);
  cityLightPoints.name = 'farCityLights';
  cityLightPoints.frustumCulled = false;
  cityLightPoints.visible = false;

  // 2026-11-23 아주 가까운 가로등 3D 형태(기둥·팔·갓·전구). 불투명 메시라 밤하늘 별을 가리고 형태가 구분됨.
  const lampProto = createLampPrototypeGeometry();
  const lamp3DMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: LAMP_3D_VERT,
    fragmentShader: LAMP_3D_FRAG,
    side: THREE.FrontSide,
    transparent: true,
    depthWrite: true,
    depthTest: true,
  });
  const makeProtoGeo = (proto: PropMeshPrototype): THREE.BufferGeometry => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(proto.positions, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(proto.normals, 3));
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(proto.parts, 1));
    return g;
  };
  const makeEmptyInstGeo = (protoGeo: THREE.BufferGeometry): THREE.InstancedBufferGeometry => {
    const g = new THREE.InstancedBufferGeometry();
    g.attributes.position = protoGeo.attributes.position;
    g.attributes.normal = protoGeo.attributes.normal;
    g.attributes.aPart = protoGeo.attributes.aPart;
    g.instanceCount = 0;
    return g;
  };
  const lampMesh3D = new THREE.Mesh(makeEmptyInstGeo(lampProto), lamp3DMaterial);
  lampMesh3D.name = 'streetLamps3D';
  lampMesh3D.frustumCulled = false;
  lampMesh3D.visible = false;

  const forestClumpMaterial = lamp3DMaterial.clone();
  forestClumpMaterial.uniforms = uniforms;
  forestClumpMaterial.side = THREE.DoubleSide;
  forestClumpMaterial.transparent = false;
  forestClumpMaterial.blending = THREE.NoBlending;

  const forestClumpLitMaterial = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: LAMP_3D_VERT,
    fragmentShader: FOREST_CLUMP_LIT_FRAG,
    side: THREE.DoubleSide,
    transparent: false,
    blending: THREE.NoBlending,
    depthWrite: true,
    depthTest: true,
  });

  const treeProtos = buildTreePrototypes().map(makeProtoGeo);
  const forestClumpProtos = buildForestClumpPrototypes().map(makeProtoGeo);
  const treeMesh3D = new THREE.Group();
  treeMesh3D.name = 'streetTrees3D';
  treeMesh3D.frustumCulled = false;
  treeMesh3D.visible = false;
  const treeSpeciesMeshes: THREE.Mesh[] = treeProtos.map((proto, i) => {
    const m = new THREE.Mesh(makeEmptyInstGeo(proto), lamp3DMaterial);
    m.name = `streetTrees3D_${i}`;
    m.frustumCulled = false;
    m.renderOrder = -0.467;
    m.visible = false;
    treeMesh3D.add(m);
    return m;
  });

  const forestClumpGroup = new THREE.Group();
  forestClumpGroup.name = 'forestClumps3D';
  forestClumpGroup.frustumCulled = false;
  forestClumpGroup.visible = false;
  const forestClumpLitGroup = new THREE.Group();
  forestClumpLitGroup.name = 'forestClumps3DLit';
  forestClumpLitGroup.frustumCulled = false;
  forestClumpLitGroup.visible = false;
  forestClumpLitGroup.layers.set(LAYER_TERRAIN_LIT);

  const forestClumpMeshes: THREE.Mesh[] = [];
  const forestClumpLitMeshes: THREE.Mesh[] = [];
  for (let i = 0; i < forestClumpProtos.length; i++) {
    const sharedGeo = makeEmptyInstGeo(forestClumpProtos[i]);
    const m = new THREE.Mesh(sharedGeo, forestClumpMaterial);
    m.name = `forestClumps3D_${i}`;
    m.frustumCulled = false;
    m.renderOrder = -0.471;
    m.visible = false;
    forestClumpGroup.add(m);
    forestClumpMeshes.push(m);

    const mLit = new THREE.Mesh(sharedGeo, forestClumpLitMaterial);
    mLit.name = `forestClumps3DLit_${i}`;
    mLit.frustumCulled = false;
    mLit.visible = false;
    mLit.layers.set(LAYER_TERRAIN_LIT);
    forestClumpLitGroup.add(mLit);
    forestClumpLitMeshes.push(mLit);
  }
  const treeSpeciesCounts = new Array<number>(treeProtos.length).fill(0);
  const forestClumpCounts = new Array<number>(forestClumpProtos.length).fill(0);

  const signalProto = makeProtoGeo(buildSignalPrototype());
  const signalMesh3D = new THREE.Mesh(makeEmptyInstGeo(signalProto), lamp3DMaterial);
  signalMesh3D.name = 'trafficSignals3D';
  signalMesh3D.frustumCulled = false;
  signalMesh3D.visible = false;

  let hasLamps = false;
  let hasFarLights = false;
  let hasFarRoads = false;
  let hasCityLights = false;
  let nearLampCount = 0;
  let nearTreeCount = 0;
  let nearClumpCount = 0;
  let nearSignalCount = 0;
  let rawLampXZ: Float32Array | null = null;
  let rawLampDirs: Float32Array | null = null;
  let rawFarLampXZ: Float32Array | null = null;
  let rawUrbanMask: UrbanMaskResult | null = null;
  let rawUrbanLat: number | undefined;
  let rawUrbanLon: number | undefined;
  let rawTreePropsBySpecies: (StreetPropInstances | null)[] | null = null;
  let rawForestClumpsBySpecies: (StreetPropInstances | null)[] | null = null;
  let rawSignalProps: StreetPropInstances | null = null;
  let lastLampFilterEastM = Number.NaN;
  let lastLampFilterSouthM = Number.NaN;
  let lastPropFilterEastM = Number.NaN;
  let lastPropFilterSouthM = Number.NaN;
  const NEAR_LAMP_RADIUS_M = 435;
  const FOREST_CLUMP_RADIUS_M = 3480;

  let currentGeo = emptyGeo;
  let rawBuildingData: BuildingMeshData | null = null;
  let deckMesh: DeckMesh | null = null;   // 물길 시험판의 다리 상판
  let rawFarRoads: FarRoadMeshData | null = null;
  let deckLampDx = 0, deckLampDz = 0;     // 가로등 좌표(포장 지도 기준) → 건물 좌표
  const decksNow = () => rawBuildingData?.bridges ?? [];
  const LAMP_DECK_PAD_M = 5.5;
  /** 수면(waterHi) 위 좌표 판정: 상판에 걸리지 않은 가로등이 강물 속으로 떨어지는 현상을 방지합니다. */
  const isLampInWater = (x: number, z: number): boolean => {
    const wh = rawUrbanMask?.waterHi;
    if (!wh) return false;
    const c = Math.floor(((x + wh.halfM) / (2 * wh.halfM)) * wh.size);
    const r = Math.floor(((z + wh.halfM) / (2 * wh.halfM)) * wh.size);
    if (c < 0 || c >= wh.size || r < 0 || r >= wh.size) return false;
    return wh.data[r * wh.size + c] > 60;
  };
  /** 가로등이 상판 위면 상판 높이에 세웁니다(aDeckAB · aDeckT). 좌표는 가로등 쪽 기준으로 되돌려 넣습니다. */
  const deckLampAttrs = (n: number, at: (i: number) => [number, number, boolean]) => {
    const ab = new Float32Array(n * 4), t = new Float32Array(n), decks = decksNow();
    if (decks.length > 0) for (let i = 0; i < n; i++) {
      const [x, z, urban] = at(i), dx = urban ? deckLampDx : 0, dz = urban ? deckLampDz : 0;
      const hit = deckAt(decks, x + dx, z + dz, LAMP_DECK_PAD_M);
      if (!hit) continue;
      const enc = deckLampEncoding(hit, dx, dz);
      ab.set(enc.ab, i * 4);
      t[i] = enc.t;
    }
    return { ab, t };
  };
  /** 상판 위 가로등 가운데 가까운 것들을 셰이더로 — 밤에 상판도 땅 위 도로처럼 빛 웅덩이를 받게. */
  let deckLampEyeX = Number.NaN, deckLampEyeZ = Number.NaN;
  const syncDeckLampLights = (force: boolean) => {
    const eye = uniforms.uBldEyeOffset.value as THREE.Vector2;
    if (!force && Math.hypot(eye.x - deckLampEyeX, eye.y - deckLampEyeZ) < 25) return;
    deckLampEyeX = eye.x; deckLampEyeZ = eye.y;
    const decks = decksNow(), found: { x: number; z: number; d: number }[] = [];
    if (rawLampXZ && decks.length > 0) {
      for (let i = 0; i + 1 < rawLampXZ.length; i += 2) {
        const x = rawLampXZ[i] + deckLampDx, z = rawLampXZ[i + 1] + deckLampDz, d = Math.hypot(x - eye.x, z - eye.y);
        if (d > 1500 || !deckAt(decks, x, z, LAMP_DECK_PAD_M)) continue;
        found.push({ x: x + (rawLampDirs?.[i] ?? 0) * LAMP_ARM_REACH_M, z: z + (rawLampDirs?.[i + 1] ?? 0) * LAMP_ARM_REACH_M, d });
      }
      found.sort((a, b) => a.d - b.d);
    }
    (uniforms.uDeckLamps.value as THREE.Vector3[]).forEach((v, i) => { const f = found[i]; if (f) v.set(f.x, f.z, 1); else v.set(0, 0, 0); });
  };
  let lastRefineEastM = Number.NaN;
  let lastRefineSouthM = Number.NaN;
  const REBUILD_WALL_MOVE_M = 45;
  let hasData = false;
  let enabled = false;
  let serial = 0;

  const rebuildBuildingGeometry = (eastM: number, southM: number) => {
    lastRefineEastM = eastM;
    lastRefineSouthM = southM;
    const nextGeo = rawBuildingData
      ? createBuildingThreeGeometry(refineNearWalls(rawBuildingData, { eyeEastM: eastM, eyeSouthM: southM, nearDetail: nearDetailOn() }))
      : new THREE.BufferGeometry();
    if (rawBuildingData) appendDeckMesh(nextGeo, deckMesh);
    mesh.geometry = nextGeo;
    distMesh.geometry = nextGeo;
    litMesh.geometry = nextGeo;
    windowMesh.geometry = nextGeo;
    if (currentGeo !== nextGeo) currentGeo.dispose();
    currentGeo = nextGeo;
  };

  const rebuildNearLamps3D = (eastM: number, southM: number, force = false) => {
    if (!force && Number.isFinite(lastLampFilterEastM) && Math.hypot(eastM - lastLampFilterEastM, southM - lastLampFilterSouthM) < 25) {
      return;
    }
    markCameraEvent('lamp3DRebuild');
    lastLampFilterEastM = eastM;
    lastLampFilterSouthM = southM;

    const old3D = lampMesh3D.geometry;
    const instGeo = new THREE.InstancedBufferGeometry();
    instGeo.attributes.position = lampProto.attributes.position;
    instGeo.attributes.normal = lampProto.attributes.normal;
    instGeo.attributes.aPart = lampProto.attributes.aPart;

    const xz = rawLampXZ;
    const dirs = rawLampDirs;
    const n = xz ? Math.floor(xz.length / 2) : 0;
    if (n > 0) {
      const r2 = NEAR_LAMP_RADIUS_M * NEAR_LAMP_RADIUS_M;
      const decks = decksNow();
      const keepIdx: number[] = [];
      for (let i = 0; i < n; i++) {
        const lx = xz![i * 2], lz = xz![i * 2 + 1];
        const dx = lx - eastM;
        const dz = lz - southM;
        if (dx * dx + dz * dz > r2) continue;
        if (isLampInWater(lx, lz) && !deckAt(decks, lx + deckLampDx, lz + deckLampDz, LAMP_DECK_PAD_M)) continue;
        keepIdx.push(i);
      }
      const m = keepIdx.length;
      nearLampCount = m;
      if (m > 0) {
        const xzAttr = new Float32Array(m * 2);
        const dirAttr = new Float32Array(m * 2);
        for (let k = 0; k < m; k++) {
          const i = keepIdx[k];
          xzAttr[k * 2] = xz![i * 2];
          xzAttr[k * 2 + 1] = xz![i * 2 + 1];
          if (dirs && dirs.length >= (i + 1) * 2) {
            dirAttr[k * 2] = dirs[i * 2];
            dirAttr[k * 2 + 1] = dirs[i * 2 + 1];
          } else {
            dirAttr[k * 2] = 1;
            dirAttr[k * 2 + 1] = 0;
          }
        }
        instGeo.setAttribute('aLampXZ', new THREE.InstancedBufferAttribute(xzAttr, 2));
        instGeo.setAttribute('aLampDir', new THREE.InstancedBufferAttribute(dirAttr, 2));
        {
          const dk = deckLampAttrs(m, (i) => [xzAttr[i * 2], xzAttr[i * 2 + 1], true]);
          instGeo.setAttribute('aDeckAB', new THREE.InstancedBufferAttribute(dk.ab, 4));
          instGeo.setAttribute('aDeckT', new THREE.InstancedBufferAttribute(dk.t, 1));
        }
        instGeo.instanceCount = m;
      } else {
        instGeo.instanceCount = 0;
      }
    } else {
      nearLampCount = 0;
      instGeo.instanceCount = 0;
    }
    lampMesh3D.geometry = instGeo;
    old3D.dispose();
  };

  const rebuildPropInstancedMesh = (
    targetMesh: THREE.Mesh,
    protoGeo: THREE.BufferGeometry,
    props: StreetPropInstances | null,
    eastM: number,
    southM: number,
    radiusM = NEAR_LAMP_RADIUS_M,
  ): number => {
    const oldGeo = targetMesh.geometry;
    const instGeo = makeEmptyInstGeo(protoGeo);
    const xz = props?.xz;
    const dirs = props?.dirs;
    const n = xz ? Math.floor(xz.length / 2) : 0;
    let kept = 0;
    if (n > 0) {
      const r2 = radiusM * radiusM;
      const keepIdx: number[] = [];
      for (let i = 0; i < n; i++) {
        const dx = xz![i * 2] - eastM;
        const dz = xz![i * 2 + 1] - southM;
        if (dx * dx + dz * dz <= r2) keepIdx.push(i);
      }
      kept = keepIdx.length;
      if (kept > 0) {
        const xzAttr = new Float32Array(kept * 2);
        const dirAttr = new Float32Array(kept * 2);
        for (let k = 0; k < kept; k++) {
          const i = keepIdx[k];
          xzAttr[k * 2] = xz![i * 2];
          xzAttr[k * 2 + 1] = xz![i * 2 + 1];
          if (dirs && dirs.length >= (i + 1) * 2) {
            dirAttr[k * 2] = dirs[i * 2];
            dirAttr[k * 2 + 1] = dirs[i * 2 + 1];
          } else {
            dirAttr[k * 2] = 1;
            dirAttr[k * 2 + 1] = 0;
          }
        }
        instGeo.setAttribute('aLampXZ', new THREE.InstancedBufferAttribute(xzAttr, 2));
        instGeo.setAttribute('aLampDir', new THREE.InstancedBufferAttribute(dirAttr, 2));
        {
          instGeo.setAttribute('aDeckAB', new THREE.InstancedBufferAttribute(new Float32Array(kept * 4), 4));
          instGeo.setAttribute('aDeckT', new THREE.InstancedBufferAttribute(new Float32Array(kept), 1));
        }
        instGeo.instanceCount = kept;
      }
    }
    targetMesh.geometry = instGeo;
    oldGeo.dispose();
    return kept;
  };

  const rebuildNearStreetProps = (eastM: number, southM: number, force = false) => {
    if (!force && Number.isFinite(lastPropFilterEastM) && Math.hypot(eastM - lastPropFilterEastM, southM - lastPropFilterSouthM) < 25) {
      return;
    }
    lastPropFilterEastM = eastM;
    lastPropFilterSouthM = southM;
    let totalTrees = 0;
    for (let s = 0; s < treeSpeciesMeshes.length; s++) {
      const c = rebuildPropInstancedMesh(treeSpeciesMeshes[s], treeProtos[s], rawTreePropsBySpecies?.[s] ?? null, eastM, southM, NEAR_LAMP_RADIUS_M);
      treeSpeciesCounts[s] = c;
      totalTrees += c;
    }
    nearTreeCount = totalTrees;
    let totalClumps = 0;
    for (let s = 0; s < forestClumpMeshes.length; s++) {
      const c = rebuildPropInstancedMesh(forestClumpMeshes[s], forestClumpProtos[s], rawForestClumpsBySpecies?.[s] ?? null, eastM, southM, FOREST_CLUMP_RADIUS_M);
      forestClumpLitMeshes[s].geometry = forestClumpMeshes[s].geometry;
      forestClumpCounts[s] = c;
      totalClumps += c;
    }
    nearClumpCount = totalClumps;
    nearSignalCount = rebuildPropInstancedMesh(signalMesh3D, signalProto, rawSignalProps, eastM, southM, NEAR_LAMP_RADIUS_M);
  };

  const rebuildLampPointsGeometry = () => {
    const old = lampPoints.geometry;
    const geo = new THREE.BufferGeometry();
    const nNear = rawLampXZ ? Math.floor(rawLampXZ.length / 2) : 0;
    const nFar = rawFarLampXZ ? Math.floor(rawFarLampXZ.length / 2) : 0;
    if (nNear + nFar > 0) {
      const coords: number[] = [];
      const frames: number[] = [];
      const CELL = 22;
      const seen = nNear > 0 && nFar > 0 ? new Set<number>() : null;
      const decks = decksNow();
      if (rawLampXZ) {
        for (let i = 0; i < nNear; i++) {
          const bx = rawLampXZ[i * 2], bz = rawLampXZ[i * 2 + 1];
          if (isLampInWater(bx, bz) && !deckAt(decks, bx + deckLampDx, bz + deckLampDz, LAMP_DECK_PAD_M)) continue;
          const dx = rawLampDirs && rawLampDirs.length >= (i + 1) * 2 ? rawLampDirs[i * 2] : 0;
          const dz = rawLampDirs && rawLampDirs.length >= (i + 1) * 2 ? rawLampDirs[i * 2 + 1] : 0;
          const x = bx + dx * LAMP_ARM_REACH_M;
          const z = bz + dz * LAMP_ARM_REACH_M;
          coords.push(x, LAMP_POLE_HEIGHT_M, z);
          frames.push(0);
          if (seen) seen.add(Math.floor(x / CELL) * 100003 + Math.floor(z / CELL));
        }
      }
      if (rawFarLampXZ) {
        for (let i = 0; i < nFar; i++) {
          const x = rawFarLampXZ[i * 2];
          const z = rawFarLampXZ[i * 2 + 1];
          if (isLampInWater(x - deckLampDx, z - deckLampDz) && !deckAt(decks, x, z, LAMP_DECK_PAD_M)) continue;
          if (seen) {
            const gx = Math.floor(x / CELL), gz = Math.floor(z / CELL);
            if (seen.has(gx * 100003 + gz) || seen.has((gx - 1) * 100003 + gz) || seen.has((gx + 1) * 100003 + gz) || seen.has(gx * 100003 + (gz - 1)) || seen.has(gx * 100003 + (gz + 1))) continue;
          }
          coords.push(x, LAMP_POLE_HEIGHT_M, z);
          frames.push(1);
        }
      }
      if (coords.length > 0) {
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(coords), 3));
        geo.setAttribute('aLampFrame', new THREE.BufferAttribute(new Float32Array(frames), 1));
        {
          const dk = deckLampAttrs(frames.length, (i) => [coords[i * 3], coords[i * 3 + 2], frames[i] === 0]);
          geo.setAttribute('aDeckAB', new THREE.BufferAttribute(dk.ab, 4));
          geo.setAttribute('aDeckT', new THREE.BufferAttribute(dk.t, 1));
        }
      }
      hasLamps = coords.length > 0;
    } else { hasLamps = false; }
    lampPoints.geometry = geo;
    old.dispose();
    serial++;
  };

  /** 상판이나 두 기준점의 차이가 바뀌면 가로등 높이를 다시 정합니다. */
  const refreshDeckLamps = (force: boolean) => {
    const u = uniforms.uUrbanEyeOffset.value as THREE.Vector2, b = uniforms.uBldEyeOffset.value as THREE.Vector2;
    const dx = b.x - u.x, dz = b.y - u.y;
    if (!force && Math.hypot(dx - deckLampDx, dz - deckLampDz) < 1) { syncDeckLampLights(false); return; }
    deckLampDx = dx; deckLampDz = dz;
    syncDeckLampLights(true);
    if (!hasLamps || (!force && decksNow().length === 0)) return;
    rebuildLampPointsGeometry();
    rebuildNearLamps3D(u.x, u.y, true);
  };
  /** 상판 위를 지나는 먼 도로 리본(땅에 붙어 그림)은 물 위에 또 그려지므로 뺍니다. */
  const farRoadIndices = (data: FarRoadMeshData): Uint32Array => {
    const decks = decksNow();
    if (decks.length === 0) return data.indices;
    const keep: number[] = [];
    for (let s = 0; s < data.segCount; s++) {
      const o = s * 12, x = (data.positions[o] + data.positions[o + 6]) / 2, z = (data.positions[o + 2] + data.positions[o + 8]) / 2;
      if (Math.hypot(x, z) < 3600 && deckAt(decks, x, z, 6)) continue;
      for (let i = s * 6; i < s * 6 + 6; i++) keep.push(data.indices[i]);
    }
    return Uint32Array.from(keep);
  };

  const syncVisibility = () => {
    const eyeH = Number(uniforms.uEyeHeightM?.value ?? 1.6);
    const show = enabled && hasData;
    mesh.visible = show;
    distMesh.visible = show;
    litMesh.visible = show;
    uniforms.uBldHeightValid.value = show && activeBldHeightTex ? 1 : 0;
    uniforms.uDeckHeightValid.value = enabled && activeDeckHeightTex ? 1 : 0;
    windowMesh.visible = show && eyeH <= 650 && Number(uniforms.uWinGlow.value) > 0.001 && Number(uniforms.uWinRate.value) > 0;
    lampPoints.visible = hasLamps && eyeH <= 1800 && Number(uniforms.uLampGlow.value) > 0.005;
    farLightPoints.visible = hasFarLights && eyeH <= 1800 && Number(uniforms.uWinGlow.value) > 0.001 && Number(uniforms.uWinRate.value) > 0;
    farLightSilhouettes.visible = hasFarLights && eyeH <= 1800;
    farLightSilhouettesLit.visible = farLightSilhouettes.visible;
    farLightSilhouettesWindows.visible = farLightSilhouettes.visible && Number(uniforms.uWinGlow.value) > 0.001 && Number(uniforms.uWinRate.value) > 0;
    farLightShadowsLit.visible = farLightSilhouettes.visible;
    farRoadMesh.visible = hasFarRoads && eyeH <= 1800;
    cityLightPoints.visible = hasCityLights && eyeH <= 6000 && Number(uniforms.uCityGlow.value) > 0.001;
    lampMesh3D.visible = hasLamps && nearLampCount > 0 && eyeH <= 220;
    const showNearTrees = eyeH <= 220;
    const showClumps = eyeH <= 1800;
    for (let s = 0; s < treeSpeciesMeshes.length; s++) {
      treeSpeciesMeshes[s].visible = showNearTrees && treeSpeciesCounts[s] > 0;
    }
    for (let s = 0; s < forestClumpMeshes.length; s++) {
      const vis = showClumps && forestClumpCounts[s] > 0;
      forestClumpMeshes[s].visible = vis;
      forestClumpLitMeshes[s].visible = vis;
    }
    treeMesh3D.visible = showNearTrees && nearTreeCount > 0;
    forestClumpGroup.visible = showClumps && nearClumpCount > 0;
    forestClumpLitGroup.visible = forestClumpGroup.visible;
    signalMesh3D.visible = nearSignalCount > 0 && eyeH <= 220;
  };

  return {
    mesh,
    distMesh,
    litMesh,
    windowMesh,
    lampPoints,
    farLightPoints,
    farLightSilhouettes,
    farLightSilhouettesLit,
    farLightSilhouettesWindows,
    farLightShadowsLit,
    farRoadMesh,
    cityLightPoints,
    setCityLights: (data) => {
      const old = cityLightPoints.geometry;
      const geo = new THREE.BufferGeometry();
      if (data && data.count > 0) {
        geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
        geo.setAttribute('aLightSeed', new THREE.BufferAttribute(data.seeds, 2));
        geo.setAttribute('aAmp', new THREE.BufferAttribute(data.amps, 1));
        geo.setAttribute('aSize', new THREE.BufferAttribute(data.sizes, 1));
        geo.setAttribute('aMid', new THREE.BufferAttribute(data.mids, 1));
        hasCityLights = true;
      } else {
        hasCityLights = false;
      }
      cityLightPoints.geometry = geo;
      old.dispose();
      syncVisibility();
    },
    setCityLightGlow: (glow) => {
      uniforms.uCityGlow.value = clamp01(glow);
      syncVisibility();
    },
    lampMesh3D,
    treeMesh3D,
    forestClumpGroup,
    forestClumpLitGroup,
    forestClumpMaterial,
    signalMesh3D,
    material,
    setFarBuildingLights: (data) => {
      const old = farLightPoints.geometry;
      const oldSil = farLightSilhouettes.geometry;
      const geo = new THREE.BufferGeometry();
      const silGeo = new THREE.BufferGeometry();
      if (data && data.count > 0) {
        geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
        geo.setAttribute('aLightSeed', new THREE.BufferAttribute(data.seeds, 2));
        if (data.silCount > 0) {
          silGeo.setAttribute('position', new THREE.BufferAttribute(data.silPositions, 3));
          silGeo.setAttribute('aSide', new THREE.BufferAttribute(data.silSides, 1));
          silGeo.setIndex(new THREE.BufferAttribute(data.silIndices, 1));
        }
        hasFarLights = true;
      } else {
        hasFarLights = false;
      }
      farLightPoints.geometry = geo;
      farLightSilhouettes.geometry = silGeo;
      farLightSilhouettesLit.geometry = silGeo;
      farLightSilhouettesWindows.geometry = silGeo;
      farLightShadowsLit.geometry = silGeo;
      old.dispose();
      oldSil.dispose();
      syncVisibility();
    },
    setFarRoads: (data) => {
      rawFarRoads = data;
      const oldRoad = farRoadMesh.geometry;
      const roadGeo = new THREE.BufferGeometry();
      if (data && data.segCount > 0) {
        roadGeo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
        roadGeo.setAttribute('aRoadOffset', new THREE.BufferAttribute(data.offsets, 3));
        roadGeo.setIndex(new THREE.BufferAttribute(farRoadIndices(data), 1));
        hasFarRoads = true;
      } else {
        hasFarRoads = false;
      }
      farRoadMesh.geometry = roadGeo;
      oldRoad.dispose();
      syncVisibility();
      if (__DEV__) {
        console.log('[FarRoads]', { segCount: data?.segCount ?? 0, visible: farRoadMesh.visible, eyeH: Number(uniforms.uEyeHeightM?.value ?? 0) });
      }
    },
    setLamps: (xz, dirs) => {
      const n = xz ? Math.floor(xz.length / 2) : 0;
      rawLampXZ = n > 0 && xz ? xz : null;
      rawLampDirs = n > 0 && dirs ? dirs : null;
      rebuildLampPointsGeometry();
      const curOff = material.uniforms.uUrbanEyeOffset?.value as THREE.Vector2 | undefined;
      rebuildNearLamps3D(curOff?.x ?? 0, curOff?.y ?? 0, true);
      syncDeckLampLights(true);
      syncVisibility();
    },
    setFarLamps: (xz) => {
      const n = xz ? Math.floor(xz.length / 2) : 0;
      rawFarLampXZ = n > 0 && xz ? xz : null;
      rebuildLampPointsGeometry();
      syncVisibility();
    },
    setLampGlow: (glow, pixelRatio) => {
      const g = Math.max(0, Math.min(1.5, Number.isFinite(glow) ? glow : 0));
      uniforms.uLampGlow.value = g;
      if (pixelRatio != null && Number.isFinite(pixelRatio)) uniforms.uLampPx.value = Math.max(1, pixelRatio);
      syncVisibility();
    },
    setStreetProps: (mask, lat, lon) => {
      rawUrbanMask = mask ?? null;
      rawUrbanLat = lat;
      rawUrbanLon = lon;
      if (lat != null && lon != null) {
        computeRoofRegionWeights(lat, lon, uniforms.uRoofRegion.value as THREE.Vector4);
      }
      rawTreePropsBySpecies = mask ? extractStreetTreesBySpecies(mask, decksNow(), { maxRadiusM: 420, lat, lon }) : null;
      rawForestClumpsBySpecies = mask ? extractForestClumps(mask, decksNow(), { lat, lon }) : null;
      rawSignalProps = mask?.signals ?? null;
      const curOff = material.uniforms.uUrbanEyeOffset?.value as THREE.Vector2 | undefined;
      rebuildNearStreetProps(curOff?.x ?? 0, curOff?.y ?? 0, true);
      if (hasLamps) {
        rebuildLampPointsGeometry();
        rebuildNearLamps3D(curOff?.x ?? 0, curOff?.y ?? 0, true);
      }
      syncVisibility();
    },
    setBuildings: (data) => {
      serial++;
      const decksBefore = rawBuildingData?.bridges;
      const portalsBefore = rawBuildingData?.tunnelPortals;
      rawBuildingData = data;
      if (data?.bridges !== decksBefore || data?.tunnelPortals !== portalsBefore) {
        deckMesh = (data?.bridges?.length || data?.tunnelPortals?.length) ? buildDeckMesh(data?.bridges ?? [], data?.tunnelPortals) : null;
        refreshDeckLamps(true);
        if (rawFarRoads) farRoadMesh.geometry.setIndex(new THREE.BufferAttribute(farRoadIndices(rawFarRoads), 1));
        if (rawUrbanMask) {
          rawTreePropsBySpecies = extractStreetTreesBySpecies(rawUrbanMask, data?.bridges, { maxRadiusM: 420, lat: rawUrbanLat, lon: rawUrbanLon });
          rawForestClumpsBySpecies = extractForestClumps(rawUrbanMask, data?.bridges, { lat: rawUrbanLat, lon: rawUrbanLon });
          const uOff = material.uniforms.uUrbanEyeOffset?.value as THREE.Vector2 | undefined;
          rebuildNearStreetProps(uOff?.x ?? 0, uOff?.y ?? 0, true);
        }
      }
      const curOff = material.uniforms.uBldEyeOffset?.value as THREE.Vector2 | undefined;
      rebuildBuildingGeometry(curOff?.x ?? 0, curOff?.y ?? 0);
      hasData = !!data && data.vertexCount > 0;
      if (activeBldHeightTex) {
        activeBldHeightTex.dispose();
        activeBldHeightTex = null;
      }
      if (activeDeckHeightTex) {
        activeDeckHeightTex.dispose();
        activeDeckHeightTex = null;
      }
      if (hasData && data?.pick) {
        const hm = buildBuildingHeightTexture(data.pick);
        if (hm) {
          activeBldHeightTex = hm.texture;
          activeBldHeightHalfM = hm.halfM;
        }
      }
      if (data?.bridges && data.bridges.length > 0) {
        const dm = buildDeckHeightTexture(data.bridges, activeBldHeightHalfM);
        if (dm) activeDeckHeightTex = dm;
      }
      uniforms.uBldHeightTex.value = activeBldHeightTex ?? emptyBldHeightTex;
      uniforms.uBldHeightHalfM.value = activeBldHeightHalfM;
      uniforms.uDeckHeightTex.value = activeDeckHeightTex ?? emptyDeckHeightTex;
      syncVisibility();
    },
    setObserver: (lat, lon) => {
      computeRoofRegionWeights(lat, lon, uniforms.uRoofRegion.value as THREE.Vector4);
      const dp = material.userData.demPatches as Record<string, DemPatch | null | undefined> | undefined;
      if (!dp) return;
      for (const k of ['dem', 'demEye', 'demFar']) setDemObserver(material.uniforms, k, dp[k], lat, lon);
    },
    setEyeOffset: (eastM, southM) => {
      const ex = Number.isFinite(eastM) ? eastM : 0;
      const sz = Number.isFinite(southM) ? southM : 0;
      const v = material.uniforms.uBldEyeOffset?.value as THREE.Vector2 | undefined;
      if (v) v.set(ex, sz);
      if (rawBuildingData && (!Number.isFinite(lastRefineEastM) || Math.hypot(ex - lastRefineEastM, sz - lastRefineSouthM) >= REBUILD_WALL_MOVE_M)) {
        rebuildBuildingGeometry(ex, sz);
      }
      refreshDeckLamps(false);
    },
    setUrbanEyeOffset: (eastM, southM) => {
      const ex = Number.isFinite(eastM) ? eastM : 0;
      const sz = Number.isFinite(southM) ? southM : 0;
      const v = material.uniforms.uUrbanEyeOffset?.value as THREE.Vector2 | undefined;
      if (v) v.set(ex, sz);
      refreshDeckLamps(false);
      let needSync = false;
      if (hasLamps) { rebuildNearLamps3D(ex, sz, false); needSync = true; }
      if (rawTreePropsBySpecies || rawForestClumpsBySpecies || rawSignalProps) { rebuildNearStreetProps(ex, sz, false); needSync = true; }
      if (needSync) syncVisibility();
    },
    setPatch: (patch, eyePatch, farPatch) => {
      const dp = (material.userData.demPatches ??= {}) as Record<string, DemPatch | null | undefined>;
      dp.dem = patch;
      if (eyePatch !== undefined) dp.demEye = eyePatch;
      if (farPatch !== undefined) dp.demFar = farPatch;
      const put = (u: Record<string, { value: unknown }>) => {
        Object.entries(u).forEach(([k, v]) => {
          if (material.uniforms[k]) material.uniforms[k].value = v.value;
        });
      };
      put(makeDemUniforms(patch));
      if (eyePatch !== undefined) put(makeDemUniforms(eyePatch, 'demEye'));
      if (farPatch !== undefined) {
        put(makeDemUniforms(farPatch, 'demFar'));
        if (material.uniforms.uDemFarDespike) material.uniforms.uDemFarDespike.value = 1;
      }
    },
    setVisible: (v) => {
      enabled = v;
      syncVisibility();
    },
    setWindowLighting: (rate, glow) => {
      uniforms.uWinRate.value = clamp01(rate);
      uniforms.uWinGlow.value = clamp01(glow);
      syncVisibility();
    },
    setSurfaceWeather: (tex, valid) => {
      uniforms.uSurfaceWeatherTex.value = tex ?? emptyBldHeightTex;
      uniforms.uSurfaceWeatherValid.value = tex && valid ? 1 : 0;
    },
    hasGeometry: () => hasData,
    geomSerial: () => serial,
    heightMap: () => ({
      texture: enabled && hasData ? activeBldHeightTex : null,
      halfM: activeBldHeightHalfM,
      deckTexture: enabled ? activeDeckHeightTex : null,
    }),
    dispose: () => {
      rawBuildingData = null;
      currentGeo.dispose();
      activeBldHeightTex?.dispose();
      activeBldHeightTex = null;
      emptyBldHeightTex.dispose();
      activeDeckHeightTex?.dispose();
      activeDeckHeightTex = null;
      emptyDeckHeightTex.dispose();
      material.dispose();
      distMaterial.dispose();
      litMaterial.dispose();
      windowMaterial.dispose();
      lampPoints.geometry.dispose();
      lampMaterial.dispose();
      farLightPoints.geometry.dispose();
      farLightMaterial.dispose();
      farLightSilhouettes.geometry.dispose();
      farSilMaterial.dispose();
      farSilLitMaterial.dispose();
      farSilWindowMaterial.dispose();
      farShadowLitMaterial.dispose();
      farRoadMesh.geometry.dispose();
      farRoadMaterial.dispose();
      cityLightPoints.geometry.dispose();
      cityLightMaterial.dispose();
      lampMesh3D.geometry.dispose();
      lampProto.dispose();
      for (const m of treeSpeciesMeshes) m.geometry.dispose();
      for (const p of treeProtos) p.dispose();
      for (const m of forestClumpMeshes) m.geometry.dispose();
      for (const p of forestClumpProtos) p.dispose();
      forestClumpMaterial.dispose();
      forestClumpLitMaterial.dispose();
      signalMesh3D.geometry.dispose();
      signalProto.dispose();
      lamp3DMaterial.dispose();
    },
  };
}

/**
 * `TerrainField.updateTerrainFieldEye` 와 동일하게 카메라 원점 맞추기.
 */
export function updateBuildingFieldEye(handle: BuildingFieldHandle, camera: THREE.Camera): void {
  handle.mesh.position.copy(camera.position);
  handle.distMesh.position.copy(camera.position);
  handle.litMesh.position.copy(camera.position);
  handle.windowMesh.position.copy(camera.position);
  handle.lampPoints.position.copy(camera.position);
  handle.farRoadMesh.position.copy(camera.position);
  handle.farLightSilhouettes.position.copy(camera.position);
  handle.farLightSilhouettesLit.position.copy(camera.position);
  handle.farLightSilhouettesWindows.position.copy(camera.position);
  handle.farLightShadowsLit.position.copy(camera.position);
  handle.farLightPoints.position.copy(camera.position);
  handle.cityLightPoints.position.copy(camera.position);
  handle.lampMesh3D.position.copy(camera.position);
  handle.treeMesh3D.position.copy(camera.position);
  handle.forestClumpGroup.position.copy(camera.position);
  handle.forestClumpLitGroup.position.copy(camera.position);
  handle.signalMesh3D.position.copy(camera.position);
  handle.distMesh.visible = handle.mesh.visible;
  handle.litMesh.visible = handle.mesh.visible;
}
