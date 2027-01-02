/**
 * skySceneWebGpuHelpers.ts — SkySceneWebGPU용 카메라 투영 · 3D 피킹 · HUD 동기화 · 좌표 변환 헬퍼.
 */
import * as THREE from 'three';
import { nativeHorizonProfileAsync } from '../../../modules/native-bake';
import type { WebGpuDemPatchData } from '../../engine-webgpu/webgpuTypes';
import { curvatureDropM, REFRACTION_K } from '../../utils/earth';
import { GROUND_BASE_VFOV_DEG } from '../../utils/photo/lensInfo';
import { groundXZ, type HeightSampler, type PickedTarget } from '../../utils/terrain/demPick';
import { NO_TERRAIN, type HorizonProfile } from '../../utils/terrain/horizon';
import { pickTargetAt } from '../../utils/terrain/pickTarget';
import type { BuildingPickIndex } from '../../utils/buildings/buildingPick';
import { TELE_MAX, TELE_MIN } from './SkyScene3DTypes';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const EARTH_M_PER_DEG_LAT = 111_320;

export interface WebGpuCamPose {
  az: number;
  el: number;
  fov: number;
}

/** 망원 배율(0.5×~20×) → 수직 시야각(°) */
export function fovForTelephoto(telephotoX: number): number {
  const t = Math.max(TELE_MIN, Math.min(TELE_MAX, Number.isFinite(telephotoX) ? telephotoX : 1));
  return Math.max(1.5, Math.min(120, GROUND_BASE_VFOV_DEG / t));
}

/** 관측지 기준 (eastM, southM) → 위경도 변환 함수 생성 */
export function makeToLatLon(latDeg: number, lonDeg: number): (eastM: number, southM: number) => { latitude: number; longitude: number } {
  const cosLat = Math.max(0.05, Math.cos(latDeg * DEG2RAD));
  return (eastM: number, southM: number) => ({
    latitude: latDeg - southM / EARTH_M_PER_DEG_LAT,
    longitude: lonDeg + eastM / (EARTH_M_PER_DEG_LAT * cosLat),
  });
}

/** 화면 좌표 (px, py) → 방위각/고도각 (deg) 역투영 (ForeScape 좌표계: +X=동, +Y=위, +Z=남) */
export function screenPointToAzEl(
  px: number,
  py: number,
  width: number,
  height: number,
  cam: WebGpuCamPose,
): { azDeg: number; elDeg: number } {
  const ndcX = (px / Math.max(1, width)) * 2 - 1;
  const ndcY = 1 - (py / Math.max(1, height)) * 2;
  const aspect = Math.max(1, width) / Math.max(1, height);
  const tanY = Math.tan(Math.max(1, Math.min(140, cam.fov)) * 0.5 * DEG2RAD);

  const az = cam.az * DEG2RAD;
  const el = Math.max(-89, Math.min(89, cam.el)) * DEG2RAD;
  const cosEl = Math.cos(el);
  const fwdX = Math.sin(az) * cosEl;
  const fwdY = Math.sin(el);
  const fwdZ = -Math.cos(az) * cosEl;
  const rightX = Math.cos(az);
  const rightZ = Math.sin(az);
  const upX = -rightZ * fwdY;
  const upY = rightZ * fwdX - rightX * fwdZ;
  const upZ = rightX * fwdY;

  const rx = fwdX + rightX * (ndcX * tanY * aspect) + upX * (ndcY * tanY);
  const ry = fwdY + upY * (ndcY * tanY);
  const rz = fwdZ + rightZ * (ndcX * tanY * aspect) + upZ * (ndcY * tanY);
  const len = Math.hypot(rx, ry, rz) || 1;
  const elDeg = Math.asin(Math.max(-1, Math.min(1, ry / len))) * RAD2DEG;
  const azDeg = ((Math.atan2(rx, -rz) * RAD2DEG) % 360 + 360) % 360;
  return { azDeg, elDeg };
}

/** 방위각/고도각 (deg) → 화면 좌표 (px, py) 투영 (화면 뒤쪽이면 null) */
export function azElToScreenPoint(
  targetAzDeg: number,
  targetElDeg: number,
  width: number,
  height: number,
  cam: WebGpuCamPose,
): { x: number; y: number } | null {
  const tAz = targetAzDeg * DEG2RAD;
  const tEl = targetElDeg * DEG2RAD;
  const dx = Math.sin(tAz) * Math.cos(tEl);
  const dy = Math.sin(tEl);
  const dz = -Math.cos(tAz) * Math.cos(tEl);

  const az = cam.az * DEG2RAD;
  const el = Math.max(-89, Math.min(89, cam.el)) * DEG2RAD;
  const cosEl = Math.cos(el);
  const fwdX = Math.sin(az) * cosEl;
  const fwdY = Math.sin(el);
  const fwdZ = -Math.cos(az) * cosEl;
  const rightX = Math.cos(az);
  const rightZ = Math.sin(az);
  const upX = -rightZ * fwdY;
  const upY = rightZ * fwdX - rightX * fwdZ;
  const upZ = rightX * fwdY;

  const cd = dx * fwdX + dy * fwdY + dz * fwdZ;
  if (cd <= 0.02) return null;
  const aspect = Math.max(1, width) / Math.max(1, height);
  const tanY = Math.tan(Math.max(1, Math.min(140, cam.fov)) * 0.5 * DEG2RAD);
  const cx = (dx * rightX + dz * rightZ) / (cd * tanY * aspect);
  const cy = (dx * upX + dy * upY + dz * upZ) / (cd * tanY);
  if (cx < -1.1 || cx > 1.1 || cy < -1.1 || cy > 1.1) return null;
  return {
    x: (cx * 0.5 + 0.5) * width,
    y: (0.5 - cy * 0.5) * height,
  };
}

/** BottomCompassRuler · OffscreenSunEdgeIndicator용 경량 PerspectiveCamera 동기화 */
export function syncHudPerspectiveCamera(
  camera: THREE.PerspectiveCamera,
  cam: WebGpuCamPose,
  width: number,
  height: number,
): void {
  const aspect = Math.max(1, width) / Math.max(1, height);
  const fov = Math.max(1.5, Math.min(120, cam.fov));
  if (camera.fov !== fov || Math.abs(camera.aspect - aspect) > 1e-4) {
    camera.fov = fov;
    camera.aspect = aspect;
    camera.updateProjectionMatrix();
  }
  const az = cam.az * DEG2RAD;
  const el = Math.max(-89, Math.min(89, cam.el)) * DEG2RAD;
  const cosEl = Math.cos(el);
  camera.position.set(0, 0, 0);
  camera.up.set(0, 1, 0);
  camera.lookAt(Math.sin(az) * cosEl, Math.sin(el), -Math.cos(az) * cosEl);
  camera.updateMatrixWorld(true);
}

/** 클릭/우클릭 위치에서 지형·건물 3D 피킹 실행 */
export function pickWebGpuTarget(args: {
  x: number;
  y: number;
  width: number;
  height: number;
  cam: WebGpuCamPose;
  sample: HeightSampler;
  eyeM: number;
  latDeg: number;
  lonDeg: number;
  buildings: BuildingPickIndex | null;
  buildingEyeOffset?: { eastM: number; southM: number };
  exactGround?: boolean;
}): PickedTarget | null {
  const { azDeg, elDeg } = screenPointToAzEl(args.x, args.y, args.width, args.height, args.cam);
  const degPerPx = args.cam.fov / Math.max(300, args.height);
  return pickTargetAt({
    sample: args.sample,
    eyeM: args.eyeM,
    azDeg,
    elDeg,
    buildings: args.buildings,
    buildingEyeOffset: args.buildingEyeOffset,
    tolDeg: args.exactGround ? 0 : Math.min(2.5, degPerPx * 14),
    exactGround: args.exactGround,
    toLatLon: makeToLatLon(args.latDeg, args.lonDeg),
  });
}

/**
 * 웹 메인 스레드 멈춤 없이 지평선 프로필(360°×30 km)을 청크 분할 계산합니다.
 * 방위 24°씩 계산 후 이벤트 루프에 양보해 카메라 드래그·클릭이 끊기지 않습니다.
 */
/** C++ 에 넘기는 땅 높이 꼴 */
export const demNativeRef = (p?: WebGpuDemPatchData | null) =>
  p ? { rgba: p.rgba, n: p.size, spanM: p.tileSpanM, obsU: p.observerU, obsV: p.observerV } : null;

export async function buildHorizonProfileAsync(
  sample: HeightSampler,
  eyeM: number,
  opts: { azStepDeg?: number; distStepM?: number; maxDistM?: number; refractionK?: number } = {},
  signal?: AbortSignal,
  dem?: { near?: WebGpuDemPatchData | null; far?: WebGpuDemPatchData | null },
): Promise<HorizonProfile | null> {
  const azStepDeg = opts.azStepDeg ?? 1;
  const distStepM = opts.distStepM ?? 250;
  const maxDistM = opts.maxDistM ?? 15000;
  const refrK = opts.refractionK ?? REFRACTION_K;
  const nAz = Math.round(360 / azStepDeg);
  const nDist = Math.ceil(maxDistM / distStepM);

  // Web Worker C++ WASM 가속 경로 우선 시도 (메인 스레드 멈춤 0 ms)
  if (dem && (dem.near || dem.far)) {
    const wasmCum = await nativeHorizonProfileAsync({
      fine: demNativeRef(dem.near),
      far: demNativeRef(dem.far),
      eyeM,
      nAz,
      azStepDeg,
      nDist,
      distStepM,
      maxDistM,
      refrK,
    });
    if (signal?.aborted) return null;
    if (wasmCum) return { eyeM, nAz, azStepDeg, nDist, distStepM, cum: wasmCum };
  }

  const cum = new Float32Array(nAz * nDist).fill(NO_TERRAIN);
  const maxStep = distStepM / 2;
  const CHUNK_AZ = 24;

  for (let a0 = 0; a0 < nAz; a0 += CHUNK_AZ) {
    if (signal?.aborted) return null;
    const aEnd = Math.min(nAz, a0 + CHUNK_AZ);
    for (let a = a0; a < aEnd; a++) {
      const az = a * azStepDeg;
      let m = NO_TERRAIN;
      let k = 0;
      for (let d = 6; d <= maxDistM + 1e-6;) {
        const kk = Math.min(nDist - 1, Math.floor((d - 1e-9) / distStepM));
        while (k < kk) { cum[a * nDist + k] = m; k++; }
        const [e, s] = groundXZ(az, d);
        const h = sample(e, s);
        if (h != null) {
          const ang = Math.atan2(h - eyeM - curvatureDropM(d, refrK), d) * RAD2DEG;
          if (ang > m) m = ang;
        }
        d += Math.min(maxStep, Math.max(6, d * 0.012));
      }
      while (k < nDist) { cum[a * nDist + k] = m; k++; }
    }
    if (aEnd < nAz) {
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  }
  return signal?.aborted ? null : { eyeM, nAz, azStepDeg, nDist, distStepM, cum };
}
