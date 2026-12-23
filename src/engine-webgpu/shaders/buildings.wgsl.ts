/**
 * buildings.wgsl.ts — Phase 2 순수 WebGPU 3D 건물 + 건물별 랜덤 창문 셰이더.
 *
 * 기존 `fetchNearbyBuildings`가 생성한 `BuildingMeshData` 5개 정점 버퍼
 * (`positions`, `normals`, `groundPos`, `wallCoords`, `styles`)를 그대로 소비합니다.
 * - 정점 셰이더: 건물 중심 `groundPos`에서 DEM 고도 + 지구 곡률 낙차를 샘플링해 경사지에서도 지붕 수평 유지
 * - 프래그먼트 셰이더: 4종 건축 양식(0=아파트/주거, 1=오피스 커튼월, 2=상가 벽돌·석재, 3=창고/산업),
 *   건물별 고유 시드 기반 창문 비율·격자·점등률·층별 편차·방 클러스터·색온도 랜덤화,
 *   Bruneton 물리 조명 및 공중 원근 합성
 */
import { WORLD_COMMON_WGSL } from './worldCommon.wgsl';

export const BUILDINGS_WGSL = /* wgsl */ `
${WORLD_COMMON_WGSL}

struct BuildingVsIn {
  @location(0) position: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) groundPos: vec2<f32>,
  @location(3) wallCoord: vec4<f32>,
  @location(4) style: f32,
};

struct BuildingVsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) normal: vec3<f32>,
  @location(2) groundPos: vec2<f32>,
  @location(3) wallCoord: vec4<f32>,
  @location(4) style: f32,
  @location(5) baseElevM: f32,
};

@vertex
fn vsMain(in: BuildingVsIn) -> BuildingVsOut {
  let baseElevM = sampleDemElevM(in.groundPos);
  let worldXZ = vec2<f32>(in.position.x, in.position.z);
  let curv = earthCurvatureDrop(worldXZ);
  let worldPos = vec3<f32>(in.position.x, baseElevM + in.position.y - curv, in.position.z);

  var out: BuildingVsOut;
  out.pos = projectWorld(worldPos);
  out.worldPos = worldPos;
  out.normal = in.normal;
  out.groundPos = in.groundPos;
  out.wallCoord = in.wallCoord;
  out.style = in.style;
  out.baseElevM = baseElevM;
  return out;
}

fn bHash21(p: vec2<f32>) -> f32 {
  var q = fract(p * vec2<f32>(127.1, 311.7));
  q += dot(q, q + 34.53);
  return fract(q.x * q.y);
}

fn bHash31(p: vec3<f32>) -> f32 {
  var q = fract(p * vec3<f32>(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

@fragment
fn fsMain(in: BuildingVsOut) -> @location(0) vec4<f32> {
  let toSurf = in.worldPos - world.eye.xyz;
  let distM = length(toSurf);
  let rd = toSurf / max(distM, 1e-4);
  let N = normalize(in.normal);
  let sunDir = normalize(world.sun.xyz);
  let highQ = world.render.w > 0.5;
  let light = computeBrunetonLighting(max(in.baseElevM, 0.0));

  // 건물 중심 좌표 기반 고유 시드 (건물별 외벽 톤·창문 패턴 독립화)
  let bSeed = floor(in.groundPos * 0.5);
  let h0 = bHash21(bSeed);
  let h1 = bHash21(bSeed + vec2<f32>(17.3, 41.9));
  let h2 = bHash21(bSeed + vec2<f32>(83.1, 12.7));
  let h3 = bHash21(bSeed + vec2<f32>(5.9, 97.3));

  let isRoof = in.wallCoord.x < -0.5;
  let st = i32(in.style + 0.5);

  // 건축 양식별 기본 외벽/지붕 알베도
  var wallCol: vec3<f32>;
  var roofCol: vec3<f32>;
  var glassReflect = 0.08;
  if (st == 1) {
    // 오피스 커튼월
    wallCol = mix(vec3<f32>(0.16, 0.20, 0.25), vec3<f32>(0.24, 0.28, 0.32), h0);
    roofCol = vec3<f32>(0.17, 0.18, 0.19);
    glassReflect = 0.34;
  } else if (st == 2) {
    // 상가 벽돌·석재
    wallCol = mix(vec3<f32>(0.29, 0.21, 0.17), vec3<f32>(0.34, 0.30, 0.25), h0);
    roofCol = vec3<f32>(0.21, 0.20, 0.19);
    glassReflect = 0.12;
  } else if (st == 3) {
    // 창고·산업
    wallCol = mix(vec3<f32>(0.25, 0.26, 0.28), vec3<f32>(0.32, 0.33, 0.34), h0);
    roofCol = vec3<f32>(0.24, 0.25, 0.27);
    glassReflect = 0.06;
  } else {
    // 아파트·주거
    wallCol = mix(vec3<f32>(0.31, 0.30, 0.28), vec3<f32>(0.40, 0.38, 0.35), h0);
    roofCol = vec3<f32>(0.22, 0.23, 0.24);
    glassReflect = 0.10;
  }

  var albedo = select(wallCol, roofCol, isRoof);
  var emission = vec3<f32>(0.0);
  var specWeight = 0.04;

  // 근거리 창문 디테일 (고성능 모드 & 외벽 & 창문 격자 존재 시)
  if (!isRoof && highQ && in.wallCoord.z > 0.5 && in.wallCoord.w > 0.5) {
    let distFade = 1.0 - smoothstep(650.0, 1400.0, distM);
    if (distFade > 0.01) {
      let winCellM = 3.2;
      let cellU = in.wallCoord.x / winCellM;
      let cellV = in.wallCoord.y / winCellM;
      // 지하 스커트(v < 0) 및 1층 바닥 아래에는 창문을 그리지 않음
      if (cellV >= 0.15) {
        let rows = max(1.0, in.wallCoord.w);
        let colIdx = floor(cellU);
        let rowIdx = floor(cellV);
        let fU = fract(cellU);
        let fV = fract(cellV);

        // 건물별 랜덤 창문 크기/비율/멀리언
        let padX = select(mix(0.14, 0.28, h1), mix(0.05, 0.12, h1), st == 1);
        let padY = select(mix(0.16, 0.30, h2), mix(0.08, 0.16, h2), st == 1);
        let inWinX = step(padX, fU) * step(fU, 1.0 - padX);
        let inWinY = step(padY, fV) * step(fV, 1.0 - padY);
        var winMask = inWinX * inWinY;

        // 일부 건물은 중앙 창틀 멀리언 분할
        if (h3 > 0.45 && st != 1) {
          let mullion = step(0.035, abs(fU - 0.5));
          winMask *= mullion;
        }

        if (winMask > 0.5 && rowIdx < rows) {
          // 창문별 · 방 클러스터별 랜덤 점등
          let roomCol = floor((colIdx + floor(h2 * 3.0)) * 0.5);
          let winRnd = bHash31(vec3<f32>(colIdx + bSeed.x * 0.37, rowIdx + bSeed.y * 0.41, h0 * 19.0));
          let roomRnd = bHash31(vec3<f32>(roomCol + bSeed.x * 0.23, rowIdx + bSeed.y * 0.53, h1 * 13.0));
          let combinedRnd = mix(winRnd, roomRnd, 0.55);

          // 건물별 점등률 편차 + 저층/고층 편차
          let floorNorm = rowIdx / max(rows, 1.0);
          let floorBias = mix(0.85, 1.15, select(1.0 - floorNorm, floorNorm, h3 > 0.5));
          let bRate = clamp(world.building.x * mix(0.55, 1.45, h1) * floorBias, 0.0, 0.95);
          let isLit = step(1.0 - bRate, combinedRnd);

          // 유리 반사 알베도 (주간 어두운 청회색 유리)
          let glassBase = mix(vec3<f32>(0.035, 0.05, 0.075), vec3<f32>(0.05, 0.08, 0.115), h2);
          albedo = mix(albedo, glassBase, distFade);
          specWeight = mix(specWeight, glassReflect, distFade);

          // 야간 실내등 발광 (따뜻한 전구색 ~ 중성 백색 ~ 차가운 형광등 분포)
          let glow = world.building.y;
          if (isLit > 0.5 && glow > 0.005) {
            let tempRnd = bHash31(vec3<f32>(colIdx, rowIdx, bSeed.x * 0.11 + bSeed.y * 0.17));
            let warmCol = vec3<f32>(1.0, 0.76, 0.44);
            let neutralCol = vec3<f32>(1.0, 0.92, 0.78);
            let coolCol = vec3<f32>(0.78, 0.88, 1.0);
            var litCol = mix(warmCol, neutralCol, smoothstep(0.0, 0.65, tempRnd));
            litCol = mix(litCol, coolCol, smoothstep(0.75, 1.0, tempRnd));
            let brightVar = mix(0.55, 1.25, winRnd);
            // 노출 스케일에 맞춘 물리 발광 강도
            emission = litCol * glow * brightVar * 0.022 * distFade;
          }
        }
      }
    }
  }

  // Bruneton 직사 태양광 + 천공 반구 조도 + 높이 AO
  let ndotl = max(dot(N, sunDir), 0.0);
  let skyVis = 0.42 + 0.58 * max(N.y * 0.5 + 0.5, 0.15);
  let ao = mix(0.72, 1.0, smoothstep(0.0, 18.0, max(in.worldPos.y - in.baseElevM, 0.0)));
  let directSun = light.sunIrr * ndotl * smoothstep(-0.03, 0.05, sunDir.y);

  // 유리 정반사 하이라이트
  let V = -rd;
  let H = normalize(sunDir + V);
  let spec = pow(max(dot(N, H), 0.0), 48.0) * specWeight;
  let sunSpec = light.sunIrr * spec * smoothstep(-0.02, 0.06, sunDir.y);

  let surfaceRad = albedo * (directSun + light.skyIrr * skyVis) * ao * (1.0 / PI) + sunSpec + emission;
  let finalRad = applyAerialPerspective(surfaceRad, in.worldPos);
  return vec4<f32>(max(finalRad, vec3<f32>(0.0)), 1.0);
}
`;
