/**
 * TerrainRing.ts
 *
 * Why: 기존 panoramicAngles (360° 지형 프로필)를 3D 원통형 geometry로 변환하고,
 * 지평선 하단을 메우는 3D 땅(Ground Plane) 및 지평선 방위(Compass) 표시 라인 그룹을 생성합니다.
 */
import * as THREE from 'three';
import { clamp01 } from '../../utils/weather/sunsetPhysics';
import { seaHorizonDipDeg as earthSeaHorizonDipDeg } from '../../utils/earth';
import { makeTuningUniforms } from '../../utils/weather/atmosphere';
import { BAND_VERT, BAND_FRAG, GROUND_VERT, GROUND_FRAG } from './TerrainRingShaders';

/**
 * 지표 알베도 — 지면이 받은 빛 중 되쏘는 비율.
 *
 * 지적대로 **대지는 햇빛을 그렇게 반사하지 않습니다.** 이 낮은 값이 곧
 * "땅은 하늘보다 훨씬 어둡다"는 결론이고, 예전 화면이 부자연스러웠던 이유가
 * 그 반대였기 때문입니다.
 *
 * | 지표 | 알베도 |
 * |---|---|
 * | 숲 | 0.12 |
 * | 도시 (아스팔트·콘크리트 혼합) | 0.15 |
 * | 풀·농지 | 0.23 |
 * | 눈 | 0.75 |
 *
 * 관측점의 지표 종류를 알 방법이 없으므로 도시와 초지 사이의 대표값을 씁니다.
 *
 * 색은 **따뜻한 쪽(흙·마른 풀·아스팔트)** 으로 기울입니다. 이유가 있습니다:
 * 해 질 녘 수평면이 받는 빛은 대부분 **천정 쪽 파란 하늘**에서 옵니다
 * (직달광은 스치는 각이라 약합니다). 알베도까지 중립이면 결과가 푸르뎅뎅한
 * 회색이 되고, 초록으로 두면 이끼색이 됩니다 — 렌더로 확인한 사항입니다.
 */
export const GROUND_ALBEDO = { r: 0.22, g: 0.17, b: 0.13 };

/**
 * **수체(water body) 알베도** — 물속으로 들어갔다 되돌아 나오는 몫.
 *
 * 물은 가시광에서 알베도가 0.02~0.06 로 아주 낮고, 붉은빛은 몇 m 안에
 * 흡수돼 청록만 되돌아옵니다. 그래서 물은 **어둡고**, 밝아 보이는 것은
 * 거의 전부 **표면 반사**(하늘·태양)입니다.
 *
 * ⚠ 예전에는 이 항이 `oceanBodyColor * 1.5` 라는 **상수 발광**이었습니다
 * (에메랄드 0.6 / 코발트 1.1 수준). 조도와 무관하니 한밤에도 바다가
 * 보라색으로 빛나고, 이미 톤 곡선 꼭대기라 윤슬이 얹힐 자리가 없었습니다.
 * 실측: 태양 반대쪽 물 238.8 대 육지 119 — 물이 육지보다 **두 배 밝고**
 * 태양 쪽(212.2)보다도 밝았습니다. 윤슬 폭은 두 풍속 모두 0 이었습니다.
 *
 * 땅과 **같은 식**(조도 × 알베도)으로 바꿉니다. 그러면 낮·노을·밤이
 * 저절로 맞습니다 — 둘 다 같은 하늘빛에서 나오기 때문입니다.
 */

/**
 * 지면에만 거는 국소 순응 배율. 물리가 아니라 **표시** 선택입니다 —
 * 자세한 근거는 `GROUND_FRAG`의 "국소 순응" 주석.
 *
 * 렌더로 훑어 고른 값입니다 (태양 고도 4°, 하늘 휘도 253 기준):
 *
 *   ×1.0  지면 15 (하늘의 6%)   검은 띠
 *   ×1.8  지면 68 (27%)
 *   ×2.2  지면 80 (32%)         ← 채택
 *   ×3.2  지면 113 (45%)
 *   ×6.0  지면 163 (64%)        땅이 하늘만큼 밝아짐
 */
export const GROUND_EXPOSURE = 2.2;

/**
 * 능선 각도 상한.
 *
 * 예전 값 8°는 관측점에서 5km 떨어진 **700m 산까지**밖에 못 담습니다.
 * 설악(1708m)이 5km 앞이면 18.9°, 2000m면 21.8°입니다. 25°면 국내 어떤
 * 산도 잘리지 않습니다.
 */
export const TERRAIN_MAX_ANGLE_DEG = 25;

const TERRAIN_RING_RADIUS = 480; // 스카이돔(500) 바로 안쪽
const TERRAIN_SEGMENTS = 72;     // 5° 간격으로 충분히 부드러운 실루엣

/**
 * panoramicAngles 배열로부터 360° 지형 링 메시를 생성합니다.
 */
export function createTerrainRing(
  panoramicAngles: number[],
  maxVisualAngle: number = 8
): THREE.Mesh {
  const angleCount = panoramicAngles.length;
  if (angleCount === 0) {
    return new THREE.Mesh(
      new THREE.BufferGeometry(),
      new THREE.MeshBasicMaterial({ visible: false })
    );
  }

  const vertexCount = TERRAIN_SEGMENTS * 2;
  const positions = new Float32Array(vertexCount * 3);
  const colors = new Float32Array(vertexCount * 3);
  const indices: number[] = [];

  for (let i = 0; i < TERRAIN_SEGMENTS; i++) {
    const azFrac = i / TERRAIN_SEGMENTS;
    const azRad = azFrac * Math.PI * 2;

    const angleIdx = azFrac * (angleCount - 1);
    const idx0 = Math.floor(angleIdx);
    const idx1 = Math.min(idx0 + 1, angleCount - 1);
    const frac = angleIdx - idx0;
    const terrainAngleDeg = panoramicAngles[idx0] * (1 - frac) + panoramicAngles[idx1] * frac;

    const terrainElevRad = (Math.min(terrainAngleDeg, maxVisualAngle) * Math.PI) / 180;
    const baseElevRad = (-2 * Math.PI) / 180;

    const dirX = Math.sin(azRad);
    const dirZ = -Math.cos(azRad); // Three.js: -Z = North

    const bIdx = i * 2;
    positions[bIdx * 3] = dirX * TERRAIN_RING_RADIUS * Math.cos(baseElevRad);
    positions[bIdx * 3 + 1] = TERRAIN_RING_RADIUS * Math.sin(baseElevRad);
    positions[bIdx * 3 + 2] = dirZ * TERRAIN_RING_RADIUS * Math.cos(baseElevRad);

    const tIdx = i * 2 + 1;
    positions[tIdx * 3] = dirX * TERRAIN_RING_RADIUS * Math.cos(terrainElevRad);
    positions[tIdx * 3 + 1] = TERRAIN_RING_RADIUS * Math.sin(terrainElevRad);
    positions[tIdx * 3 + 2] = dirZ * TERRAIN_RING_RADIUS * Math.cos(terrainElevRad);

    colors[bIdx * 3] = 0.05; colors[bIdx * 3 + 1] = 0.06; colors[bIdx * 3 + 2] = 0.08;
    colors[tIdx * 3] = 0.08; colors[tIdx * 3 + 1] = 0.09; colors[tIdx * 3 + 2] = 0.11;

    const nextI = (i + 1) % TERRAIN_SEGMENTS;
    const b0 = i * 2, t0 = i * 2 + 1;
    const b1 = nextI * 2, t1 = nextI * 2 + 1;
    indices.push(b0, t0, b1);
    indices.push(b1, t0, t1);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    // ⚠ 예전에는 `FrontSide` 였고, 그래서 **한 번도 화면에 안 나왔습니다.**
    // 이 링은 관측자를 둘러싼 원통이라 항상 **안쪽에서** 봅니다. 그런데 감김
    // 방향상 안쪽이 뒷면이라 통째로 컬링됐습니다 (검은 배경에 지형만 그려
    // 세어 보니 0픽셀). 지면 원반이 그리기 순서 때문에 안 보이던 것과 같은
    // 종류의 버그입니다 — 둘 다 코드를 읽어서는 안 잡히고, 씬에서 빼 보거나
    // 단독으로 그려 봐야 드러납니다.
    side: THREE.DoubleSide,
    depthWrite: true,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'terrainRing';
  mesh.renderOrder = 0;
  
  return mesh;
}



/**
 * 방위별 수역 비율을 가로 한 줄짜리 텍스처로 굽습니다.
 *
 * uniform 배열을 동적 인덱스로 읽는 것은 GLSL ES 1.0에서 보장되지 않으므로
 * 텍스처를 씁니다 (텍스처 조회는 언제나 동적 인덱싱이 됩니다).
 *
 * `RepeatWrapping` + 선형 보간이라 방위 0°/360° 이음매가 자연히 이어지고,
 * 해안선이 계단이 아니라 부드러운 경계로 나옵니다.
 */
export function makeWaterTexture(waterFrac: number[] | null): THREE.DataTexture {
  const N = 64;
  const data = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) {
    let v = 0;
    if (waterFrac && waterFrac.length > 0) {
      // 방위 i/N 에 해당하는 입력 표본을 선형 보간합니다.
      const t = (i / N) * waterFrac.length;
      const a = Math.floor(t) % waterFrac.length;
      const b = (a + 1) % waterFrac.length;
      const f = t - Math.floor(t);
      v = waterFrac[a] * (1 - f) + waterFrac[b] * f;
    }
    const b8 = Math.round(Math.max(0, Math.min(1, v)) * 255);
    data[i * 4] = b8; data[i * 4 + 1] = b8; data[i * 4 + 2] = b8; data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, N, 1, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 관측 고도에서 **바다 수평선**의 내려앉음(dip)을 구합니다 (도).
 *
 *     dip = acos(R / (R + h))
 *
 * 30m에서 0.176°, 100m에서 0.32°. 지형선과 달리 수평선은 완벽하게 평평하고
 * 이 각도 하나로 정해집니다 — 그래서 물은 "없는 걸 안 만들어도 되는" 지표면
 * 입니다.
 */
export function seaHorizonDipDeg(observerElevM: number): number {
  // ⚠ 지구는 utils/earth.ts 한 곳에서만 정의합니다. 여기와 지형각(weather.ts),
  //   지면·해수면 메시(groundProjection.ts)가 **같은 지구**를 써야 합니다 —
  //   44절에서 지면과 구름이 갈라져 0.79° 띠가 벌어진 적이 있습니다.
  return earthSeaHorizonDipDeg(observerElevM);
}

/**
 * 지면 원반을 **바다 수평선 각도에 맞춰** 내립니다.
 *
 * 원반 가장자리가 곧 보이는 지평선입니다. 예전에는 y = −8 (가장자리 −0.95°)
 * 로 고정이었는데, 실제 30m 관측점의 수평선은 −0.176° 입니다 — 5배 아래로
 * 내려가 있었습니다. 육지에서는 지형이 가려 안 보이지만 바다에서는 바로
 * 드러납니다.
 */
export function setGroundHorizon(mesh: THREE.Mesh, observerElevM: number): void {
  const dip = seaHorizonDipDeg(observerElevM);
  mesh.position.y = -TERRAIN_RING_RADIUS * Math.tan((dip * Math.PI) / 180);
}

/** 거리대 하나에 해당하는 능선 링 */
export interface TerrainBand {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  distanceKm: number;
}

export interface TerrainBandsHandle {
  group: THREE.Group;
  bands: TerrainBand[];
  dispose: () => void;
}

/**
 * **거리대별 능선 링**을 만듭니다 (docs/GROUND_PLAN.md 3단계).
 *
 * 예전 `createTerrainRing`은 세 거리(5·15·40km)의 지형각을 **최댓값 하나로
 * 뭉개** 띠 하나로 그렸습니다. 그러면 "가까운 언덕 뒤에 먼 산"이라는 정보가
 * 사라지고, 대기 투시를 걸 대상도 없어집니다 — 화면에 깊이가 안 생깁니다.
 *
 * 여기서는 거리대마다 링을 하나씩 만들고 **먼 것부터** 그립니다. 가까운
 * 능선이 먼 능선을 가리므로(화가 알고리즘) 겹침이 그대로 나타납니다.
 *
 * @param bandAngles     `[거리대][방위]` 지형각 (도)
 * @param distancesKm    각 거리대의 거리
 */
export function createTerrainBands(
  bandAngles: number[][],
  distancesKm: number[],
  maxVisualAngle: number = TERRAIN_MAX_ANGLE_DEG,
  waterFrac?: number[] | null,
  observerElevM: number = 50
): TerrainBandsHandle {
  const group = new THREE.Group();
  group.name = 'terrainBands';
  const bands: TerrainBand[] = [];

  // 관측자 해발 고도에 따른 바다 수평선 침강각 (도, 음수)
  const dipDeg = seaHorizonDipDeg(observerElevM);

  // 먼 거리대를 먼저 그립니다. renderOrder가 클수록 나중이므로 가까울수록 큽니다.
  const order = distancesKm
    .map((d, i) => ({ d, i }))
    .sort((a, b) => b.d - a.d);

  order.forEach(({ d, i }, rank) => {
    const angles = bandAngles[i];
    if (!angles || angles.length === 0) return;

    const vertexCount = TERRAIN_SEGMENTS * 2;
    const positions = new Float32Array(vertexCount * 3);
    const elevAttr = new Float32Array(vertexCount);
    const hazeAttr = new Float32Array(vertexCount * 3);
    const indices: number[] = [];

    for (let s = 0; s < TERRAIN_SEGMENTS; s++) {
      const azFrac = s / TERRAIN_SEGMENTS;
      const azRad = azFrac * Math.PI * 2;

      const angleIdx = azFrac * (angles.length - 1);
      const i0 = Math.floor(angleIdx);
      const i1 = Math.min(i0 + 1, angles.length - 1);
      const f = angleIdx - i0;
      const raw = angles[i0] * (1 - f) + angles[i1] * f;

      // 산 능선 고도각 처리:
      // 관측자 해발 고도에 따른 바다 수평선 침강각(-dipDeg)보다 위로 솟아오른 실제 산 지형만 메쉬를 만듭니다.
      // 바다 방위이거나 수평선 아래인 지형(raw <= -dipDeg + 0.005)은 topDeg = botDeg = -dipDeg로 높이를 0으로 두어
      // 발밑부터 수평선까지 펼쳐지는 바다 수면(푸른 물과 윤슬)을 가리는 회색 벽이 생기지 않도록 합니다.
      const hasMountain = raw > (-dipDeg + 0.005);
      const topDeg = hasMountain ? Math.min(raw, maxVisualAngle) : -dipDeg;
      const botDeg = -dipDeg; // 산의 기슭은 지평선/수면(-dipDeg)과 빈틈없이 밀착됩니다.

      const dirX = Math.sin(azRad);
      const dirZ = -Math.cos(azRad);

      // 거리대마다 반지름을 조금씩 달리해 z-fighting을 피합니다.
      const R = TERRAIN_RING_RADIUS - rank * 3;

      const put = (vi: number, deg: number) => {
        const e = (deg * Math.PI) / 180;
        positions[vi * 3] = dirX * R * Math.cos(e);
        positions[vi * 3 + 1] = R * Math.sin(e);
        positions[vi * 3 + 2] = dirZ * R * Math.cos(e);
        elevAttr[vi] = deg;
      };
      put(s * 2, botDeg);
      put(s * 2 + 1, topDeg);

      // 연무 버퍼 어트리뷰트(aHaze) 기본값 초기화 (첫 프레임에서 검은색 잔상 방지)
      hazeAttr[s * 2 * 3] = 0.20;
      hazeAttr[s * 2 * 3 + 1] = 0.28;
      hazeAttr[s * 2 * 3 + 2] = 0.42;
      hazeAttr[(s * 2 + 1) * 3] = 0.20;
      hazeAttr[(s * 2 + 1) * 3 + 1] = 0.28;
      hazeAttr[(s * 2 + 1) * 3 + 2] = 0.42;

      const n = (s + 1) % TERRAIN_SEGMENTS;
      indices.push(s * 2, s * 2 + 1, n * 2);
      indices.push(n * 2, s * 2 + 1, n * 2 + 1);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aElevDeg', new THREE.BufferAttribute(elevAttr, 1));
    geometry.setAttribute('aHaze', new THREE.BufferAttribute(hazeAttr, 3));
    geometry.setIndex(indices);

    const material = new THREE.ShaderMaterial({
      uniforms: {
        ...makeTuningUniforms(),
        uTerrainRadiance: { value: new THREE.Vector3(0.02, 0.018, 0.014) },
        uDistanceKm: { value: d },
        uBeta: { value: 0.08 },
        uAngstrom: { value: 1.3 },
        uElevScale: { value: 1.0 },
        uSunAltDeg: { value: 30 },
        uSaturation: { value: 1.0 },
        uExposure: { value: GROUND_EXPOSURE },
      },
      vertexShader: BAND_VERT,
      fragmentShader: BAND_FRAG,
      // 안쪽에서 보는 원통이라 감김 방향에 기대지 않습니다 (위 주석 참고).
      side: THREE.DoubleSide,
      depthWrite: true,
      depthTest: true,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `terrainBand_${d}km`;
    // 지면 원반(−0.5)보다 뒤(화면 앞쪽), 천체 궤적(-0.2)보다 뒤. 먼 거리대일수록 먼저.
    mesh.renderOrder = -0.4 + rank * 0.05;
    group.add(mesh);
    bands.push({ mesh, material, distanceKm: d });
  });

  return {
    group,
    bands,
    dispose: () => {
      for (const b of bands) {
        b.mesh.geometry.dispose();
        b.material.dispose();
      }
    },
  };
}

/**
 * 거리대별 능선의 색을 갱신합니다. 지면 원반과 **같은 조도 × 알베도**를 쓰되,
 * 능선은 사면이라 하늘을 조금 덜 봅니다.
 */
export function updateTerrainBands(
  handle: TerrainBandsHandle,
  sunAltitude: number,
  opts: {
    skyMean: { r: number; g: number; b: number };
    /**
     * **방위·고도별** 하늘색 (연무). 먼 능선이 자기 뒤 하늘에 잠깁니다.
     *
     * 고도까지 받는 이유: 고정 고도(예: 1°)에서 뽑으면 능선 꼭대기가 조금
     * 높은 띠가 자기 뒤 하늘보다 밝게 칠해집니다. 실측에서 40km 띠가 15km
     * 띠보다 대비가 커지는 역전이 그래서 생겼습니다.
     */
    hazeAt: (azimuthDeg: number, elevDeg: number) => { r: number; g: number; b: number };
    beam?: { r: number; g: number; b: number };
    sunTransmittance?: number;
    betaMie: number;
    angstrom: number;
    elevScale: number;
    saturation?: number;
    moonIrradiance?: { r: number; g: number; b: number } | null;
  }
): void {
  const sunT = clamp01(opts.sunTransmittance ?? 1);
  const sinAlt = Math.max(0, Math.sin((sunAltitude * Math.PI) / 180));
  const beam = opts.beam ?? { r: 0, g: 0, b: 0 };
  const direct = (sinAlt * sunT) / Math.PI;
  const mIrr = opts.moonIrradiance ?? { r: 0, g: 0, b: 0 };

  // 능선은 수평면이 아니라 사면이라 하늘을 덜 봅니다 (하늘 가림 ≈ 0.72).
  const SKY_VIEW = 0.72;
  const r = (opts.skyMean.r * SKY_VIEW + beam.r * direct + mIrr.r * SKY_VIEW) * GROUND_ALBEDO.r;
  const g = (opts.skyMean.g * SKY_VIEW + beam.g * direct + mIrr.g * SKY_VIEW) * GROUND_ALBEDO.g;
  const b = (opts.skyMean.b * SKY_VIEW + beam.b * direct + mIrr.b * SKY_VIEW) * GROUND_ALBEDO.b;

  for (const band of handle.bands) {
    const u = band.material.uniforms;
    (u.uTerrainRadiance.value as THREE.Vector3).set(r, g, b);

    // 방위별 연무를 정점 속성에 씁니다. 정점은 방위 s 마다 2개(아래/위)입니다.
    const hz = band.mesh.geometry.getAttribute('aHaze') as THREE.BufferAttribute;
    const el = band.mesh.geometry.getAttribute('aElevDeg') as THREE.BufferAttribute;
    for (let s = 0; s < TERRAIN_SEGMENTS; s++) {
      const az = (s / TERRAIN_SEGMENTS) * 360;
      // 능선 꼭대기 바로 뒤 하늘을 씁니다. 아래쪽 정점은 -30°라 하늘이
      // 없으므로 같은 값을 넣습니다 (거기는 어차피 앞 띠에 가려집니다).
      const topDeg = Math.max(0.3, el.getX(s * 2 + 1));
      const h = opts.hazeAt(az, topDeg);
      hz.setXYZ(s * 2, h.r, h.g, h.b);
      hz.setXYZ(s * 2 + 1, h.r, h.g, h.b);
    }
    hz.needsUpdate = true;
    u.uBeta.value = opts.betaMie;
    u.uAngstrom.value = opts.angstrom;
    u.uElevScale.value = opts.elevScale;
    u.uSunAltDeg.value = sunAltitude;
    u.uSaturation.value = (opts.saturation ?? 1.0) * 0.55;
  }
}

/**
 * 1x1 기본 육지 마스크 2D 텍스처를 생성합니다.
 */
export function createDummyWaterMask2D(): THREE.DataTexture {
  const data = new Uint8Array(4);
  data[0] = 0; data[1] = 0; data[2] = 0; data[3] = 255;
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.needsUpdate = true;
  return tex;
}

/**
 * 지평선 발 아래 전체를 덮는 3D 대지(Ground Plane) 원반 Mesh를 생성합니다.
 */
export function createGroundPlane(): THREE.Mesh {
  const geometry = new THREE.CircleGeometry(TERRAIN_RING_RADIUS, 64);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      ...makeTuningUniforms(),
      // 지면이 되쏘는 복사휘도 (선형). 하늘과 **같은 단위**입니다.
      uGroundRadiance: { value: new THREE.Vector3(0.02, 0.019, 0.015) },
      uSunAzRad: { value: 0 },
      uSunAltDeg: { value: 30 },
      uSaturation: { value: 1.0 },
      uSheen: { value: 0.0 },
      uExposure: { value: 1.0 },
      uWaterTex2D: { value: createDummyWaterMask2D() },
      uSurfaceIrr: { value: new THREE.Vector3(0.05, 0.06, 0.08) },
      uHasWater: { value: 0.0 },
      uSunRadiance: { value: new THREE.Vector3(0, 0, 0) },
      uSunAltRad: { value: 0.5 },
      uSlopeVar: { value: 0.03 },
      uBeta: { value: 0.08 },
      uAngstrom: { value: 1.3 },
      uElevScale: { value: 1.0 },
      uOzoneDU: { value: 330 },
      uMoonRadiance: { value: new THREE.Vector3(0, 0, 0) },
      uMoonAzRad: { value: 0 },
      uMoonAltRad: { value: 0 },
      uNightFactor: { value: 0.0 },
    },
    vertexShader: GROUND_VERT,
    fragmentShader: GROUND_FRAG,
    side: THREE.DoubleSide,
    depthWrite: false, // 산 능선 메쉬를 가리지 않도록 깊이 기록을 끕니다.
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: 3,
    polygonOffsetUnits: 3,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'groundPlane';
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = -0.5; // 발밑 바로 아래 배치하여 산 능선 및 바다 링과 z-fighting 차단
  // ── renderOrder: 스카이돔(−1) 뒤, 지형 링(-0.4 ~ -0.3) 앞 ──────────────────────
  mesh.renderOrder = -0.5;

  return mesh;
}

/**
 * 3D 씬 내부에 지평선 방위 링과 N, E, S, W 방위 표시 선 및 포인트를 생성하는 그룹을 만듭니다.
 */
export function createCompassGroup(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'compassGroup';

  // 1. 방위 링 (Circle Line)
  const ringRadius = 475;
  const ringPoints: THREE.Vector3[] = [];
  const segments = 72;
  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    ringPoints.push(new THREE.Vector3(Math.sin(theta) * ringRadius, 0.2, -Math.cos(theta) * ringRadius));
  }
  const ringGeom = new THREE.BufferGeometry().setFromPoints(ringPoints);
  const ringMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.35,
  });
  const ringLine = new THREE.Line(ringGeom, ringMat);
  group.add(ringLine);

  // 2. 주요 방위축 가장자리 눈금선 (N, S, E, W — 천정 바로 위 (0, 0.2, 0)을 가로지르는 십자선이 생기지 않도록 지평선 링 안쪽 짧은 구간만 표시)
  const innerTickR = ringRadius * 0.94;
  const axisPoints: THREE.Vector3[] = [
    // N
    new THREE.Vector3(0, 0.2, -innerTickR),
    new THREE.Vector3(0, 0.2, -ringRadius),
    // S
    new THREE.Vector3(0, 0.2, innerTickR),
    new THREE.Vector3(0, 0.2, ringRadius),
    // W
    new THREE.Vector3(-innerTickR, 0.2, 0),
    new THREE.Vector3(-ringRadius, 0.2, 0),
    // E
    new THREE.Vector3(innerTickR, 0.2, 0),
    new THREE.Vector3(ringRadius, 0.2, 0),
  ];
  const axisGeom = new THREE.BufferGeometry().setFromPoints(axisPoints);
  const axisMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.2,
  });
  const axisLines = new THREE.LineSegments(axisGeom, axisMat);
  group.add(axisLines);

  // 3. 주요 8방위 노치 마커 (월드 공간 3D 다이아몬드 메쉬)
  // ⚠ 기존 THREE.Points + PointsMaterial({ size: 10 })은 Three.js 내부에서
  //   도트 모드 렌더 타깃(rtPixel, 세로 80~180px)이 아니라 전체 화면 버퍼
  //   (drawingBufferHeight) 기준으로 gl_PointSize(약 25텍셀)를 계산해,
  //   도트 모드에서 화면의 15~25%를 덮는 거대한 사각형으로 뻥튀기되었습니다.
  //   월드 좌표계 3D 다이아몬드 기하로 그리면 카메라 화각(0.5x~20x)과 도트 해상도에
  //   맞춰 투영 행렬로 정확히 스케일링됩니다.
  const markerPositions: number[] = [];
  const markerColors: number[] = [];
  const markerIndices: number[] = [];
  const directions = [
    { name: 'N', az: 0, main: true },
    { name: 'NE', az: 45, main: false },
    { name: 'E', az: 90, main: true },
    { name: 'SE', az: 135, main: false },
    { name: 'S', az: 180, main: true },
    { name: 'SW', az: 225, main: false },
    { name: 'W', az: 270, main: true },
    { name: 'NW', az: 315, main: false },
  ];

  directions.forEach((dir, idx) => {
    const rad = (dir.az * Math.PI) / 180;
    const sinR = Math.sin(rad);
    const cosR = Math.cos(rad);
    const cx = sinR * ringRadius;
    const cy = 0.5;
    const cz = -cosR * ringRadius;
    // 접선 벡터 (방위 링 원주 방향)
    const tx = cosR;
    const tz = sinR;
    const hw = dir.main ? 1.6 : 1.1;
    const hh = dir.main ? 1.6 : 1.1;

    // 상(0), 우(1), 하(2), 좌(3) 4정점 다이아몬드
    markerPositions.push(
      cx, cy + hh, cz,
      cx + tx * hw, cy, cz + tz * hw,
      cx, cy - hh, cz,
      cx - tx * hw, cy, cz - tz * hw,
    );

    let r = 0.6, g = 0.7, b = 0.8;
    if (dir.name === 'N') {
      // 북쪽(N)은 붉은색 강렬한 마커
      r = 0.94; g = 0.25; b = 0.37;
    } else if (dir.main) {
      // 동, 남, 서는 연푸른색
      r = 0.22; g = 0.74; b = 0.97;
    }
    for (let v = 0; v < 4; v++) {
      markerColors.push(r, g, b);
    }

    const base = idx * 4;
    markerIndices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  });

  const markerGeom = new THREE.BufferGeometry();
  markerGeom.setAttribute('position', new THREE.Float32BufferAttribute(markerPositions, 3));
  markerGeom.setAttribute('color', new THREE.Float32BufferAttribute(markerColors, 3));
  markerGeom.setIndex(markerIndices);

  const markerMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
  });
  const markers = new THREE.Mesh(markerGeom, markerMat);
  group.add(markers);

  return group;
}

const tempSunDir = new THREE.Vector3();
const tempNormal = new THREE.Vector3();

export function disposeTerrainRing(mesh: THREE.Mesh): void {
  mesh.geometry?.dispose();
  if (Array.isArray(mesh.material)) {
    mesh.material.forEach(m => m.dispose());
  } else {
    (mesh.material as THREE.Material)?.dispose();
  }
}

export function disposeGroundPlane(mesh: THREE.Mesh): void {
  mesh.geometry?.dispose();
  if (Array.isArray(mesh.material)) {
    mesh.material.forEach(m => m.dispose());
  } else {
    (mesh.material as THREE.Material)?.dispose();
  }
}

export function disposeCompassGroup(group: THREE.Group): void {
  group.traverse(child => {
    if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.LineSegments || child instanceof THREE.Points) {
      child.geometry?.dispose();
      if (Array.isArray(child.material)) {
        child.material.forEach(m => m.dispose());
      } else {
        (child.material as THREE.Material)?.dispose();
      }
    }
  });
}

/**
 * 지형 및 지면 색상을 태양 고도, 방위각, 날씨에 따라 입체 음영(Hillshading)으로 업데이트합니다.
 */
export function updateTerrainColors(
  mesh: THREE.Mesh,
  sunAltitude: number,
  sunAzimuth: number = 180,
  overcast: number = 0,
  dustIntensity: number = 0
): void {
  const geometry = mesh.geometry as THREE.BufferGeometry;
  const colorAttr = geometry.attributes.color as THREE.BufferAttribute;
  if (!colorAttr) return;

  const t = clamp01((sunAltitude + 6) / 14);

  const sunsetGlowFactor = Math.max(0, 1.0 - (overcast * 1.3 + dustIntensity * 0.9)) *
    (1.0 - Math.pow(Math.abs(t - 0.4) / 0.4, 2));
  const glow = clamp01(sunsetGlowFactor);

  // 태양 입사광 단위 벡터 L
  const altRad = (sunAltitude * Math.PI) / 180;
  const azRad = (sunAzimuth * Math.PI) / 180;
  tempSunDir.set(
    Math.sin(azRad) * Math.cos(altRad),
    Math.sin(altRad),
    -Math.cos(azRad) * Math.cos(altRad)
  ).normalize();

  const nightBase = { r: 0.04, g: 0.05, b: 0.10 };
  const dayBase = { r: 0.16, g: 0.22, b: 0.17 };

  const nightTop = { r: 0.07, g: 0.08, b: 0.15 };
  const dayTop = { r: 0.28, g: 0.26, b: 0.22 };
  const goldenTop = { r: 0.42, g: 0.20, b: 0.12 };

  const severity = Math.max(overcast, dustIntensity);
  const grayR = 0.15, grayG = 0.16, grayB = 0.17;

  const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

  const count = colorAttr.count; // TERRAIN_SEGMENTS * 2
  const segments = count / 2;

  for (let i = 0; i < segments; i++) {
    // 세그먼트별 지형 법선 벡터 N (지평선 원통 세그먼트 방향)
    const segAz = (i / segments) * Math.PI * 2;
    tempNormal.set(Math.sin(segAz), 0.1, -Math.cos(segAz)).normalize();

    // 태양 입사각 내적 N dot L (입체 음영 요인)
    const dot = Math.max(-0.4, Math.min(1.0, tempNormal.dot(tempSunDir)));
    const hillshade = (dot + 0.4) / 1.4; // 0 ~ 1 범위로 정규화

    const bIdx = i * 2;
    const tIdx = i * 2 + 1;

    // 하단/상단 기본 색상
    const baseB = { r: lerp(nightBase.r, dayBase.r, t), g: lerp(nightBase.g, dayBase.g, t), b: lerp(nightBase.b, dayBase.b, t) };
    const baseT = { r: lerp(nightTop.r, dayTop.r, t), g: lerp(nightTop.g, dayTop.g, t), b: lerp(nightTop.b, dayTop.b, t) };

    // 음영(Hillshading) 반영: 양지는 밝고 구릿빛, 음지는 딥블루 그림자
    const shadeFactor = 0.4 + hillshade * 0.75;
    baseB.r *= shadeFactor; baseB.g *= shadeFactor; baseB.b *= shadeFactor;
    baseT.r *= shadeFactor; baseT.g *= shadeFactor; baseT.b *= shadeFactor;

    if (glow > 0.05) {
      baseT.r = lerp(baseT.r, goldenTop.r * hillshade, glow * 0.7);
      baseT.g = lerp(baseT.g, goldenTop.g * hillshade, glow * 0.7);
      baseT.b = lerp(baseT.b, goldenTop.b * hillshade, glow * 0.7);
    }

    if (severity > 0.1) {
      baseB.r = lerp(baseB.r, grayR, severity * 0.7);
      baseB.g = lerp(baseB.g, grayG, severity * 0.7);
      baseB.b = lerp(baseB.b, grayB, severity * 0.7);
      baseT.r = lerp(baseT.r, grayR, severity * 0.7);
      baseT.g = lerp(baseT.g, grayG, severity * 0.7);
      baseT.b = lerp(baseT.b, grayB, severity * 0.7);
    }

    colorAttr.setXYZ(bIdx, baseB.r, baseB.g, baseB.b);
    colorAttr.setXYZ(tIdx, baseT.r, baseT.g, baseT.b);
  }

  colorAttr.needsUpdate = true;
}

/**
 * 지면 원반의 밝기를 **조도 × 알베도**로 계산합니다.
 *
 * 예전에는 `nightG` / `dayG` / `goldenG` 상수를 태양 고도로 섞었습니다.
 * 근거가 없었고, 무엇보다 지면이 `MeshBasicMaterial`이라 하늘과 **다른 축**에
 * 있었습니다 — 하늘만 `atm_display`(톤매핑 + 눈 순응)를 통과했으니 두 밝기를
 * 비교할 방법이 아예 없었고, 그래서 상수를 손으로 맞출 수밖에 없었습니다.
 *
 * 이제 둘 다 선형 복사휘도로 계산해 같은 `atm_display`를 통과합니다.
 *
 *     지면 휘도 = (하늘에서 온 조도 + 직달 조도) × 알베도 / π
 *
 * 하늘 조도는 반구 평균 복사휘도 `L̄` 에서 `E = π·L̄` 이므로,
 * 나눗셈이 상쇄되어 `L̄ × 알베도` 가 됩니다. 직달 쪽만 `/π` 가 남습니다.
 *
 * **결과적으로 지면은 하늘보다 알베도 배(≈0.2)만큼 어둡습니다.** 이게 실제
 * 모습이고, 예전에 지평선 아래가 하늘보다 밝았던 것이 거꾸로였습니다.
 */
export function updateGroundColors(
  mesh: THREE.Mesh,
  sunAltitude: number,
  overcast: number = 0,
  opts?: {
    /** 반구 평균 하늘 복사휘도 (선형). 없으면 태양 고도로 근사합니다. */
    skyMean?: { r: number; g: number; b: number };
    /** 지면 고도에서의 직달광 (선형, `beamAtAltitude(alt, 0, atm)`). */
    beam?: { r: number; g: number; b: number };
    /** 구름을 통과한 직달광 비율 (0~1). */
    sunTransmittance?: number;
    sunAzimuthDeg?: number;
    saturation?: number;
    /** 2D 수역 마스크 (해안선·만·반도 + 강·호수). createWaterMask2DTexture로 구운 것을 넘깁니다. */
    waterTex2D?: THREE.DataTexture | null;
    /** 하위 호환용 방위별 수역 텍스처 */
    waterTex?: THREE.DataTexture | null;
    /** 대기 파라미터 — 물이 되비출 하늘을 셰이더 안에서 직접 계산합니다. */
    betaMie?: number;
    angstrom?: number;
    elevScale?: number;
    ozoneDU?: number;
    /** 10m 고도 풍속 (m/s). 윤슬 폭이 이걸로 정해집니다. */
    windSpeedMs?: number;
    /** 달 고도, 방위각 및 위상 (밤 대지 조명용) */
    moonAltitudeDeg?: number;
    moonAzimuthDeg?: number;
    moonFraction?: number;
    /**
     * 달빛이 지면에 주는 조도/π (선형 RGB) — 하늘·구름과 **같은 달빛**(§92, `moonLight` 이득 ×
     * "해를 달 자리에 둔 낮" 의 지면 조도). 없으면 달빛을 안 씁니다.
     */
    moonIrradiance?: { r: number; g: number; b: number } | null;
  }
): void {
  const mat = mesh.material as THREE.ShaderMaterial;
  if (!mat?.uniforms?.uGroundRadiance) return;
  const u = mat.uniforms;

  const sunT = clamp01(opts?.sunTransmittance ?? 1 - overcast);
  const sinAlt = Math.max(0, Math.sin((sunAltitude * Math.PI) / 180));

  // 하늘 조도. 실측값이 없으면 태양 고도에 따른 대략적인 반구 평균으로
  // 대신합니다 (호출부가 값을 넘기면 그쪽이 항상 우선입니다).
  const sky = opts?.skyMean ?? fallbackSkyMean(sunAltitude);
  const beam = opts?.beam ?? { r: 0, g: 0, b: 0 };

  // E_sky/π = L̄  이므로 하늘 항은 알베도만 곱하면 됩니다.
  // 직달 항은 수평면 조도이므로 sin(고도)를 곱하고 π로 나눕니다.
  const direct = (sinAlt * sunT) / Math.PI;
  const r = sky.r * GROUND_ALBEDO.r + beam.r * direct * GROUND_ALBEDO.r;
  const g = sky.g * GROUND_ALBEDO.g + beam.g * direct * GROUND_ALBEDO.g;
  const b = sky.b * GROUND_ALBEDO.b + beam.b * direct * GROUND_ALBEDO.b;

  (u.uGroundRadiance.value as THREE.Vector3).set(r, g, b);
  // 수면에 닿는 **조도**를 알베도 곱하기 전 상태로 넘깁니다. 수체·거품·
  // 하늘 되비침이 전부 이 하나에서 나오므로, 낮·노을·밤이 따로 손대지
  // 않아도 맞습니다.
  if (u.uSurfaceIrr) {
    (u.uSurfaceIrr.value as THREE.Vector3).set(
      sky.r + beam.r * direct,
      sky.g + beam.g * direct,
      sky.b + beam.b * direct,
    );
  }
  u.uSunAltDeg.value = sunAltitude;
  u.uSunAzRad.value = ((opts?.sunAzimuthDeg ?? 180) * Math.PI) / 180;
  // 지면 채도는 하늘보다 낮춥니다.
  u.uSaturation.value = (opts?.saturation ?? 1.0) * 0.55;

  // 전방산란 광택은 직달광이 있을 때만 의미가 있습니다.
  const lowSun = clamp01(1 - Math.abs(sunAltitude) / 25);
  u.uSheen.value = 0.75 * sunT * lowSun * clamp01(sunAltitude / 3 + 1);

  // 국소 순응 배율
  u.uExposure.value = GROUND_EXPOSURE;

  // ── 밤 대지 조명 & 달빛 산란 (Night Factor & Moonlight) ───────────────────
  // 태양 고도가 0도 아래로 내려갈수록 밤 인자가 1에 가까워집니다.
  const nightFactor = clamp01((-sunAltitude) / 12);
  if (u.uNightFactor) {
    u.uNightFactor.value = nightFactor;
  }

  const moonAltDeg = opts?.moonAltitudeDeg ?? -90;
  const moonAzDeg = opts?.moonAzimuthDeg ?? 180;
  const moonFrac = opts?.moonFraction ?? 0;
  const moonSinAlt = Math.max(0, Math.sin((moonAltDeg * Math.PI) / 180));

  // ⚠ 예전에는 `고도 사인 × (0.038·위상 + 0.006)` 의 **가짜 상수**(보름 고도 54° 에서 0.036)였습니다.
  //   §92 에서 하늘·구름의 달빛을 물리값(이득 약 0.002)으로 바꾸면서 여기만 남았고, 밤하늘보다 열 배
  //   넘게 밝은 지면에 밤 순응(§95)이 곱해져 **땅이 하얗게** 탔습니다(마쓰모토, 2026-09-26 23:59).
  //   이제 호출부가 하늘·구름과 같은 식으로 구한 값을 받습니다.
  void moonFrac;
  if (u.uMoonRadiance) {
    const m = opts?.moonIrradiance;
    if (nightFactor > 0.01 && moonSinAlt > 0 && m) {
      (u.uMoonRadiance.value as THREE.Vector3).set(m.r, m.g, m.b);
    } else {
      (u.uMoonRadiance.value as THREE.Vector3).set(0, 0, 0);
    }
  }

  if (u.uMoonAzRad) {
    u.uMoonAzRad.value = (moonAzDeg * Math.PI) / 180;
  }
  if (u.uMoonAltRad) {
    u.uMoonAltRad.value = (moonAltDeg * Math.PI) / 180;
  }

  // ── 물 ────────────────────────────────────────────────────────────────
  const wTex = opts?.waterTex2D ?? opts?.waterTex;
  if (wTex && u.uWaterTex2D) {
    u.uWaterTex2D.value = wTex;
    u.uHasWater.value = 1.0;
  } else if (u.uHasWater) {
    u.uHasWater.value = 0.0;
  }
  const bm = opts?.beam ?? { r: 0, g: 0, b: 0 };
  (u.uSunRadiance.value as THREE.Vector3).set(bm.r * sunT, bm.g * sunT, bm.b * sunT);
  u.uSunAltRad.value = (sunAltitude * Math.PI) / 180;
  u.uBeta.value = opts?.betaMie ?? 0.08;
  u.uAngstrom.value = opts?.angstrom ?? 1.3;
  u.uElevScale.value = opts?.elevScale ?? 1.0;
  u.uOzoneDU.value = opts?.ozoneDU ?? 330;
  // Cox & Munk (1954). 풍속이 0이어도 잔물결이 있어 0.003이 바닥입니다.
  u.uSlopeVar.value = 0.003 + 0.00512 * Math.max(0, opts?.windSpeedMs ?? 5.5);
}

/**
 * 호출부가 실제 하늘 값을 못 넘길 때 쓰는 반구 평균 근사.
 * 맑은 하늘의 대략적인 밝기 곡선일 뿐이고, 실측이 있으면 항상 그쪽을 씁니다.
 */
function fallbackSkyMean(sunAltDeg: number): { r: number; g: number; b: number } {
  const day = clamp01((sunAltDeg + 6) / 14);
  const night = 0.006;
  const noon = 0.55;
  const s = night + (noon - night) * day * day;
  return { r: s * 0.85, g: s * 0.95, b: s * 1.15 };
}
