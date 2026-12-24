/**
 * **해수면 — 따로 있는 면** (docs/COASTLINE_PLAN.md 4단계).
 *
 * 해안선을 마스크로 그리는 대신, 물을 **진짜 면**으로 두고 땅과 만나게
 * 합니다. 그러면 만·곶·섬이 따로 손대지 않아도 제 모양으로 나옵니다.
 * 방위 해상도 12° 라는 한계 자체가 사라집니다 — 30m 격자가 정하니까요.
 *
 * ## 땅과 **같은 투영**을 씁니다
 *
 * `groundProjection.ts` 의 `gp_project` 하나를 양쪽이 씁니다. 44절에서 지면과
 * 구름이 서로 다른 지평선을 쓰다가 0.79° 짜리 띠가 벌어진 적이 있습니다.
 * 눈높이도 **DEM 이 정한 같은 값**을 씁니다 — 어긋나면 해안선이 교선이
 * 아니게 됩니다.
 *
 * ## 왜 지면 격자보다 훨씬 멀리 가는가
 *
 * 지면 격자는 3km 에서 끝나는데, 눈높이 43.6m 의 진짜 수평선은 **23.6km**
 * 밖입니다. 2단계 판정에서 그 사이 **0.634°** 가 안 덮이는 것을 쟀습니다.
 * 바다가 그 자리를 이어받아야 물 위에 하늘이 새지 않습니다.
 *
 * ## 수평선 너머는 접습니다
 *
 * 구면에서 눈높이 h 의 수평선 거리는 `sqrt(2Rh)` 이고, 그 지점의 고도각이
 * 정확히 `−dip` 입니다. 그보다 먼 바다는 **안 보입니다.** 포물선 근사를
 * 그대로 두면 각이 다시 내려가 면이 접히므로, 거리를 수평선 거리로
 * 잘라 정점을 수평선 위에 모읍니다.
 */
import * as THREE from 'three';
import { makeDemUniforms, setDemObserver, type DemPatch } from '../../utils/terrain/demTiles';
import {
  createConcentricGeometry, seaHorizonDistM,
} from './groundProjection';
import {
  makeTuningUniforms,
} from '../../utils/weather/atmosphere';
import {
  CLOUD_SHADOW_HALF_M, createOpenSkyShadowTexture,
} from '../../utils/weather/cloudShadowMap';
import { LAYER_TERRAIN_DIST, LAYER_TERRAIN_LIT } from './SceneComposer';
import { bindTerrainLook, makeTerrainLookUniforms } from './terrainLook';
import { SEA_VERT, SEA_FRAG } from './SeaPlaneShaders';

/**
 * 바다 격자가 뻗는 거리 (m).
 *
 * 눈높이 1.6m 면 수평선이 4.5km, 100m 산이면 35.7km 입니다. 셰이더가 실제
 * 수평선 거리로 자르므로 여기는 **넉넉하게** 잡으면 됩니다.
 *
 * ⚠ **다만 "넉넉하게" 를 여기 숫자 하나로 올리면 안 됩니다.** 산꼭대기처럼
 * 눈높이가 이 값의 진짜 수평선 거리보다 낮은 자리에서 격자가 수평선에
 * 못 닿아 하늘 구멍이 남는데, 이 상수를 200km 로 올려 봤더니 (구멍화소로
 * 재면) **오히려 나빠졌습니다**(1,134 → 1,785화소, verify-disc-horizon) —
 * 아래 고정 고리 수(SEA_RINGS)가 12m~200km 전체에 다시 퍼지며 60km 언저리
 * (물가 판정이 재는 자리)의 밀도까지 옅어졌기 때문입니다. 수평선에 닿아야
 * 하는 자리는 SEA_TAIL_* 로 따로 늘립니다 — 아래 참고.
 */
export const SEA_FAR_M = 60000;

export const SEA_RINGS = 96;
export const SEA_SPOKES = 256;

/**
 * **산꼭대기 수평선 구멍을 막는 꼬리 고리** (disc-horizon 12절).
 *
 * `SEA_FAR_M`(60km)은 해수면 관측지 기준으로 잡은 값이라, 눈높이가 그보다
 * 높은 자리(예: 455m 산꼭대기, 진짜 수평선 76km)에서는 격자가 수평선에
 * 못 미칩니다. 정점 셰이더가 관측자의 진짜 수평선(`dHor = sqrt(2Rh)`) 보다
 * 먼 정점을 그 위로 접으므로, 격자가 `dHor` 를 **넘기만** 하면 발밑 고도와
 * 무관하게 수평선에서 정확히 만납니다.
 *
 * `SEA_FAR_M` 자체를 늘리는 대신(위 ⚠) `createConcentricGeometry` 의 `tail`
 * 로 60km **이후에만** 로그 고리를 추가합니다 — 0~60km 구간의 기존 96개
 * 고리는 하나도 안 옮기므로 물가 각짐(verify-shore-sdf · shorepatch)에는
 * 영향이 없습니다.
 *
 * ⚠ **`구멍화소` 총합으로는 이 꼬리의 효과가 안 보입니다.** 산꼭대기의
 * 1,134화소 중 74% 는 수평선과 무관한 별개 결함(16~22km 밖의 복잡한 실제
 * 해안선을 근거리·광역 격자가 다르게 근사)이라, 꼬리를 넣어도 총합은 그대로
 * 1,134입니다. **수평선-도달만 따로** 재면(물이 확실한 방위 하나에서 진짜
 * 수평선까지 남는 틈 — build-disc-horizon.js 의 `수평선틈`) 0.0208° →
 * **0.0052°** 로, 화소 한 칸 폭(0.0078°)보다 좁아집니다. verify-disc-horizon
 * 에 이 틈을 직접 못 박아 뒀습니다.
 *
 * 90km 는 눈높이 `90000² / (2R) ≈ 636m` 까지의 수평선을 덮습니다 —
 * 한라산·지리산·설악산 같은 고봉을 빼면 국내 대부분의 능선·전망대를
 * 포괄합니다. 그 이상은 다음에 필요할 때 늘립니다.
 */
export const SEA_TAIL_FAR_M = 220000;
export const SEA_TAIL_RINGS = 20;

/**
 * **물이 있는지 없는지**만 가리는 성긴 높이장의 반경 (m).
 *
 * 수심·포말을 재는 촘촘한 패치는 3km 에서 끝납니다. 그 밖을 "모르니까 물"
 * 로 두었더니 **내륙 한복판에도 수평선까지 바다가 깔렸습니다** — 서울
 * 도곡동(해발 70m)에서 사방에 물이 고여 보인다는 실기 보고가 그것입니다.
 * 물 마스크는 30m 가 필요 없으므로(3km 밖의 바다는 수평선 근처 1° 안으로
 * 눌립니다) 같은 3×3 블록을 **훨씬 낮은 줌**으로 받아 60km 를 덮습니다 —
 * 줌 9, 화소 약 243m, 타일 아홉 장.
 */
export const SEA_MASK_RADIUS_M = 60000;

export { SEA_VERT, SEA_FRAG };

export interface SeaPlaneHandle {
  mesh: THREE.Mesh;
  /** §129 볼륨 하늘용 쌍둥이 — 거리 판(바다 표시 B=1)·빛 판(알베도·구름 그림자). 보임은 격자를 따라갑니다. */
  distMesh: THREE.Mesh;
  litMesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  /**
   * 높이장을 갈아 끼웁니다. 둘째 인자는 **물 마스크**(성긴 60km 패치)이고,
   * 안 주면 예전 값을 그대로 둡니다.
   */
  setPatch: (patch: DemPatch | null, maskPatch?: DemPatch | null) => void;
  /** 눈이 (lat, lon) 으로 옮겨 갔다고 알립니다(`TerrainFieldHandle.setObserver` 와 같음). */
  setObserver: (lat: number, lon: number) => void;
  setWaterMask: (
    tex: THREE.Texture | null,
    halfM?: number,
    hi?: { texture: THREE.Texture | null; halfM: number; vScale: number } | null,
  ) => void;
  setWaterMaskEyeOffset?: (eastM: number, southM: number) => void;
  dispose: () => void;
}

export function createSeaPlane(opts: {
  patch?: DemPatch | null;
  /** 물이 있는 자리를 가리는 성긴 높이장 (`SEA_MASK_RADIUS_M` 반경). */
  maskPatch?: DemPatch | null;
  observerElevM?: number;
  eyeHeightM?: number;
  waterAlbedo?: { r: number; g: number; b: number };
  rings?: number;
  spokes?: number;
} = {}): SeaPlaneHandle {
  const a = opts.waterAlbedo ?? { r: 0.005, g: 0.038, b: 0.055 };
  const material = new THREE.ShaderMaterial({
    uniforms: {
      ...makeDemUniforms(opts.patch ?? null),
      ...makeDemUniforms(opts.maskPatch ?? null, 'seaMask'),
      uObsElevM: { value: opts.observerElevM ?? 0 },
      uEyeHeightM: { value: opts.eyeHeightM ?? 1.6 },
      uSurfaceIrr: { value: new THREE.Vector3(0.05, 0.06, 0.08) },
      uSunRadiance: { value: new THREE.Vector3(0, 0, 0) },
      uSunAzRad: { value: 0 },
      uSunAltRad: { value: 0.5 },
      uMoonRadiance: { value: new THREE.Vector3(0, 0, 0) },
      uMoonAzRad: { value: 0 },
      uMoonAltRad: { value: 0 },
      uSeaDipRad: { value: 0 },
      uWaterAlbedo: { value: new THREE.Vector3(a.r, a.g, a.b) },
      // 서해안 갯벌·모래 바닥. 얕은 데서만 보입니다.
      uBedAlbedo: { value: new THREE.Vector3(0.26, 0.22, 0.17) },
      // 부서지는 자리 — 수심 0.5m 안쪽.
      uFoamDepthM: { value: 0.5 },
      uExposure: { value: 1.0 },
      uSaturation: { value: 1.0 },
      uSunAltDeg: { value: 30 },
      uHazeRadiance: { value: new THREE.Vector3(0.05, 0.06, 0.09) },
      uAerial: { value: 1.0 },
      uUseLutAerial: { value: 0.0 },
      uLutSkyGain: { value: 0.0 },
      uLutSeaReflLut: { value: 0.0 },
      uLutHazeSrc: { value: 0.0 },
      uLutFogExtKm: { value: 0.0 },
      tTerrainAerial: { value: null as THREE.Texture | null },
      uFresnel: { value: 1.0 },
      uShoreLegacy: { value: 0.0 },
      uCloudShadowTex: { value: createOpenSkyShadowTexture() },
      uCloudShadowHalfM: { value: CLOUD_SHADOW_HALF_M },
      uCloudShadow: { value: 1.0 },
      // Cox & Munk (1954). 바람이 0 이어도 잔물결이 있어 0.003 이 바닥입니다.
      uSlopeVar: { value: 0.003 + 0.00512 * 5.5 },
      // TerrainField 의 같은 이름 유니폼과 **같은 값**이어야 합니다.
      uShoreOverlapM: { value: 3 },
      uShoreMode: { value: 1 },
      uDepthOnly: { value: 0.0 },
      uGlitter: { value: 1.0 },
      uBeta: { value: 0.08 },
      uAngstrom: { value: 1.3 },
      uElevScale: { value: 1.0 },
      uOzoneDU: { value: 330 },
      uWaterMaskTex: { value: createOpenSkyShadowTexture() },
      uWaterMaskValid: { value: 0 },
      uWaterMaskHalfM: { value: 3200 },
      uWaterMaskHiTex: { value: createOpenSkyShadowTexture() },
      uWaterMaskHiValid: { value: 0 },
      uWaterMaskHiHalfM: { value: 1600 },
      uWaterMaskHiVScale: { value: 1.0 },
      uWaterMaskEyeOffset: { value: new THREE.Vector2(0, 0) },
      ...makeTerrainLookUniforms(),
      ...makeTuningUniforms(),
    },
    vertexShader: SEA_VERT,
    fragmentShader: SEA_FRAG,
    side: THREE.DoubleSide,
    depthWrite: true,
    depthTest: true,
    // 해수면 고도(0)에서 땅과 정확히 겹칩니다 — 물가가 반짝이지 않게
    // 바다를 아주 살짝 뒤로 밉니다. 땅의 가장자리가 해안선입니다.
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });

  const unbindLook = bindTerrainLook(material.uniforms);

  const mesh = new THREE.Mesh(
    createConcentricGeometry(
      opts.rings ?? SEA_RINGS, opts.spokes ?? SEA_SPOKES, SEA_FAR_M,
      undefined, { rings: SEA_TAIL_RINGS, farM: SEA_TAIL_FAR_M }),
    material,
  );
  mesh.name = 'seaPlane';
  mesh.frustumCulled = false;
  // §129 쌍둥이 — 균일변수는 격자와 같은 객체(지형 TerrainField 와 같은 방식).
  const twin = (define: string, layer: number, name: string) => {
    const m = material.clone();
    m.uniforms = material.uniforms;
    m.defines = { ...(material.defines ?? {}), [define]: 1 };
    m.transparent = false;
    m.blending = THREE.NoBlending;
    const t = new THREE.Mesh(mesh.geometry, m);
    t.name = name; t.frustumCulled = false; t.layers.set(layer); t.visible = false;
    return t;
  };
  const distMesh = twin('SEA_DIST_OUT', LAYER_TERRAIN_DIST, 'seaPlaneDist');
  const litMesh = twin('SEA_LIT_OUT', LAYER_TERRAIN_LIT, 'seaPlaneLit');

  return {
    mesh,
    distMesh,
    litMesh,
    material,
    setObserver: (lat, lon) => {
      const dp = material.userData.demPatches as Record<string, DemPatch | null | undefined> | undefined;
      if (!dp) return;
      for (const k of ['dem', 'seaMask']) setDemObserver(material.uniforms, k, dp[k], lat, lon);
    },
    setPatch: (patch, maskPatch) => {
      const dp = (material.userData.demPatches ??= {}) as Record<string, DemPatch | null | undefined>;
      dp.dem = patch;
      if (maskPatch !== undefined) dp.seaMask = maskPatch;
      const put = (u: Record<string, { value: unknown }>) => {
        Object.entries(u).forEach(([k, v]) => {
          if (material.uniforms[k]) material.uniforms[k].value = v.value;
        });
      };
      put(makeDemUniforms(patch));
      if (maskPatch !== undefined) put(makeDemUniforms(maskPatch, 'seaMask'));
    },
    setWaterMask: (tex, halfM = 3200, hi = null) => {
      if (!tex) {
        material.uniforms.uWaterMaskValid.value = 0;
        material.uniforms.uWaterMaskHiValid.value = 0;
        return;
      }
      material.uniforms.uWaterMaskTex.value = tex;
      material.uniforms.uWaterMaskHalfM.value = halfM;
      material.uniforms.uWaterMaskValid.value = 1;
      if (hi && hi.texture) {
        material.uniforms.uWaterMaskHiTex.value = hi.texture;
        material.uniforms.uWaterMaskHiHalfM.value = hi.halfM;
        material.uniforms.uWaterMaskHiVScale.value = hi.vScale;
        material.uniforms.uWaterMaskHiValid.value = 1;
      } else {
        material.uniforms.uWaterMaskHiValid.value = 0;
      }
    },
    setWaterMaskEyeOffset: (eastM, southM) => {
      const v = material.uniforms.uWaterMaskEyeOffset?.value as THREE.Vector2 | undefined;
      if (v) v.set(Number.isFinite(eastM) ? eastM : 0, Number.isFinite(southM) ? southM : 0);
    },
    dispose: () => {
      mesh.geometry.dispose();
      material.dispose();
      (distMesh.material as THREE.Material).dispose();
      (litMesh.material as THREE.Material).dispose();
      unbindLook();
    },
  };
}

/**
 * 지면 격자와 **같이** 눈에 맞춥니다. 하나만 옮기면 교선이 어긋납니다.
 *
 * ⚠ Y 는 0 으로 고정합니다 — `TerrainField.updateTerrainFieldEye` 와 같은
 * 이유입니다. 카메라의 `position.y` 는 이 씬에서 화면단위 dip 트릭 값이라
 * (실제 미터가 아님), 메시에 그대로 더하면 셰이더가 이미 미터로 계산한
 * 눈높이와 겹쳐 이중으로 셉니다.
 */
export function updateSeaPlaneEye(handle: SeaPlaneHandle, camera: THREE.Camera): void {
  // 지형 격자와 **같은 규약**입니다 — 눈이 메시 원점에 있어야 버텍스가
  // 계산한 고도각이 화면에 그대로 나옵니다. 어긋나면 물가가 두 면의
  // 교선이 아니게 됩니다. 자세한 것은 updateTerrainFieldEye 주석.
  handle.mesh.position.copy(camera.position);
  for (const t of [handle.distMesh, handle.litMesh]) {
    if (!t) continue;   // 하네스 몇은 쌍둥이 없는 손잡이를 넘김
    t.position.copy(camera.position);
    t.visible = handle.mesh.visible;
  }
}

/** 눈높이에서 수평선까지의 지상 거리 (m) — 판정이 같이 씁니다. */
export { seaHorizonDistM };
