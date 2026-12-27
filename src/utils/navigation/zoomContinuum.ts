/**
 * zoomContinuum.ts
 *
 * **하늘 → 상공 → 지도 → 지구본 줌이 한 줄로 이어지게 하는 순수 함수들.**
 *
 * ## 왜 따로 떼었는가
 *
 * 예전에는 진행도(0~3) → 고도·시야각·지도 폭을 푸는 식이 `SkyScene3D` 안에
 * 네 군데(손짓 이동·놓기·끊김·착륙 애니메이션) 복사돼 있었고, 서로 달랐습니다
 * (끊김 처리만 `/0.4` 가 빠져 고도가 2.5배 늦게 올라감, 단계 문턱 1.05 vs 1.35).
 * 그리고 3D 와 지도가 **서로 다른 축척**을 썼습니다 — 20 km 상공·세로 시야각 90°
 * 3D 화면은 세로 폰에서 땅 폭이 약 18 km 인데, 넘겨받는 지도는 0.08°(≈7 km)로
 * 시작해 바꾸는 순간 땅이 2.6 배 툭 커졌습니다.
 *
 * ## 이어 붙이는 원칙
 *
 * - **한 고도**: 진행도 → 고도 하나. 3D 카메라는 그 고도에서, 지도는 그 고도의
 *   **화면 땅 폭**(가로 시야각·화면비로 셈)을 경도 폭으로 씁니다. 지도에 넘어간
 *   뒤에는 고도가 가상으로 계속 오르고 지도 폭이 그대로 따라갑니다.
 * - **속도도 잇기**: 지상 1.6 m → 20 km 는 로그 고도에서 9.4 만큼이라 지도 단계
 *   (0.2° → 180°, 로그 6.8 을 1.6 진행도에)보다 훨씬 빠릅니다. 그대로 두면 넘기는
 *   순간 줌 속도가 4~5 배 뚝 떨어져 "걸리는" 느낌이 납니다. 로그 고도를 2차식으로
 *   두어 **넘기는 점에서 기울기가 지도 단계와 같게** 합니다(처음엔 빨리 떠오르고
 *   넘길 때쯤 지도 속도로 내려앉음).
 * - **넘기기 전에 내려다보기를 끝내기**: 시선 −90°·시야각 90°·북쪽 위 정렬을
 *   `P_TILT_END` 에서 끝내고, 그 뒤에 지도를 겹칩니다. 기울어진 화면과 평면 지도를
 *   겹치면 무엇을 맞춰도 어긋납니다.
 * - **북쪽 위**: 지도는 회전이 꺼져 있어(북쪽 위) 3D 도 내려다보는 동안 방위를
 *   0° 로 돌려 둡니다. 예전에는 −85° 에서 `camera.up` 을 바꿔 화면이 방위각만큼
 *   한 프레임에 돌았습니다.
 */

import { D2R as RAD, clamp01, smoothstep01 as smoothstep, wrap180 } from '../math';

export { clamp01, smoothstep, wrap180 };

/** 0~1: 지상 시야각 30° → 120°. */
export const P_FOV_END = 1.0;
/** 이 진행도(~120 m)까지는 상하 각도 조절 허용, 이후 P_TILT_END 까지 수직 아래(-90°)로 강제 숙임. */
export const P_PITCH_LOCK_START = 1.12;
/** 이 진행도에서 내려다보기(시선 −90°·시야각 46°)가 끝납니다. */
export const P_TILT_END = 1.28;
/** 지상 눈높이(오른쪽 고도 눈금): 100 m 까지 상하 각도 자유 조절, 100→300 m 에서 수직 아래(-90°)로 강제 고정. */
export const EYE_PITCH_LOCK_M = 100;
export const EYE_MAX_ALT_M = 300;
/** 위성 브릿지가 3D 위로 겹쳐 오르기 시작. */
export const P_FADE_START = 1.3;
/** 넘기는 점 — 위성 브릿지가 다 덮고 3D 는 멈춥니다. 고도 = `HANDOFF_ALT_M`. */
export const P_HANDOFF = 1.38;
/** 지구본(GL)을 마운트하는 진행도 — 위성 브릿지 진입 직후 2차 GL 컨텍스트·대용량 텍스처 업로드 경합을 피하기 위해 전환 직전(1.80)까지 지연합니다. */
export const P_MAP_MOUNT = 1.80;
/** 위성 브릿지 위로 지구본(EarthGlobeGL)이 겹쳐 오르기 시작(~215km 폭, 메르카토르 구간). */
export const P_GLOBE_FADE_START = 1.92;
/** 지구본이 위성 브릿지를 완전히 덮는 진행도(~510km 폭). */
export const P_GLOBE_FADE_END = 2.12;
export const P_MAX = 3.0;

export const EYE_ALT_M = 1.6;
export const HANDOFF_ALT_M = 20000;
/** 상공·3D 위성 브릿지 핸드오프 시선 고도각(°) 및 대응 기울기(°) — 수직 아래(nadir). */
export const HANDOFF_ELEV_DEG = -90;
export const HANDOFF_TILT_DEG = 0;
/** 상공·위성 핸드오프 세로 시야각(°) — SatelliteBridgeScene(CAMERA_FOV_DEG = 46°)과 1:1 일치. */
export const NADIR_FOV_DEG = 46;
/** 위성 브릿지 → 우주 지구본(평면 메르카토르, tilt=0°, 정북 위) 전환 직전에만 수직·정북으로 세우는 진행도 구간. */
export const P_BRIDGE_STRAIGHTEN_START = 1.76;
export const P_BRIDGE_STRAIGHTEN_END = P_GLOBE_FADE_START;
/** 진행도 끝(P_MAX)의 지도 폭(경도, °) — 지구본을 더 멀리 줌아웃해 우주 거리 천체를 볼 수 있게 260°까지 허용. */
export const MAX_LON_DELTA = 260;

const KM_PER_DEG = 111.31949;

const cosLat = (latDeg: number) => Math.max(0.1, Math.cos(latDeg * RAD));

/** 세로 시야각 `fovV`, 화면비 `aspect`(가로/세로), 고도·기울기에서 화면 가로가 담는 땅 폭(km). */
export const footprintWidthKm = (
  altM: number,
  fovVDeg: number,
  aspect: number,
  tiltDeg: number = HANDOFF_TILT_DEG,
) => {
  const slantM = altM / Math.max(0.2, Math.cos(tiltDeg * RAD));
  return (2 * slantM * Math.tan((fovVDeg * RAD) / 2) * aspect) / 1000;
};

/** 지상 3D 카메라가 관측점 상공 `altM` 에서 북쪽 −45° 로 내려다볼 때 화면 중앙이 닿는 지면 좌표. */
export const handoffTargetCenter = (
  home: { latitude: number; longitude: number },
  altM: number,
): { latitude: number; longitude: number } => {
  const northKm = (Math.max(0, altM) / 1000) * Math.tan(HANDOFF_TILT_DEG * RAD);
  return {
    latitude: Math.max(-85, Math.min(85, home.latitude + northKm / KM_PER_DEG)),
    longitude: home.longitude,
  };
};

/** 땅 폭(km) → 그 위도의 경도 폭(°). */
export const lonDeltaForWidthKm = (widthKm: number, latDeg: number) => widthKm / (KM_PER_DEG * cosLat(latDeg));

/** 넘기는 점의 지도 폭(°) — 20 km 상공 −45° 시선(46° FOV) 화면의 땅 폭. */
export const handoffLonDelta = (latDeg: number, aspect: number) =>
  lonDeltaForWidthKm(footprintWidthKm(HANDOFF_ALT_M, NADIR_FOV_DEG, aspect), latDeg);

/** 지도 단계의 로그 줌 속도(진행도 1 당 ln 배율). */
export const mapZoomRate = (latDeg: number, aspect: number) =>
  Math.log(MAX_LON_DELTA / Math.min(MAX_LON_DELTA * 0.999, handoffLonDelta(latDeg, aspect))) / (P_MAX - P_HANDOFF);

/**
 * 진행도 → 카메라 고도(m). 0~1 은 지상, 1~P_HANDOFF 는 로그 고도 2차식(넘기는 점에서
 * 값·기울기가 지도와 같음), 그 뒤는 지도 폭을 따라가는 **가상** 고도입니다.
 */
export const altitudeForProgress = (p: number, latDeg: number, aspect: number): number => {
  if (p <= P_FOV_END) return EYE_ALT_M;
  const m = mapZoomRate(latDeg, aspect);
  const sh = P_HANDOFF - P_FOV_END;
  if (p >= P_HANDOFF) return HANDOFF_ALT_M * Math.exp(m * (p - P_HANDOFF));
  const L = Math.log(HANDOFF_ALT_M / EYE_ALT_M);
  const s = p - P_FOV_END;
  // ln alt = ln 1.6 + b s + c s²,  ln alt(sh) = ln 20000,  기울기(sh) = m
  let c = (sh * m - L) / (sh * sh);
  let b = m - 2 * c * sh;
  if (c > 0) { c = 0; b = L / sh; }   // 지도 속도가 비정상적으로 빠르면(이론상만) 직선
  return EYE_ALT_M * Math.exp(b * s + c * s * s);
};

/** 내려다보기 섞임 0→1 (P_PITCH_LOCK_START → P_TILT_END, 부드럽게). */
export const tiltBlend = (p: number) => smoothstep((p - P_PITCH_LOCK_START) / (P_TILT_END - P_PITCH_LOCK_START));

/** 지상 눈높이(100→300 m)에서 수직 아래(-90°)로 강제 숙여지는 섞임 0→1. */
export const groundEyePitchBlend = (eyeHeightM?: number): number =>
  eyeHeightM !== undefined && eyeHeightM > EYE_PITCH_LOCK_M
    ? smoothstep((eyeHeightM - EYE_PITCH_LOCK_M) / (EYE_MAX_ALT_M - EYE_PITCH_LOCK_M))
    : 0;

/** 상하 각도(pitch) 조작이 잠기는 구간인지 여부(핀치 P_PITCH_LOCK_START 이상 또는 지상 눈높이 100 m 초과). */
export const isPitchLocked = (p: number, eyeHeightM?: number): boolean =>
  p >= P_PITCH_LOCK_START || (p <= P_FOV_END && (eyeHeightM ?? EYE_ALT_M) > EYE_PITCH_LOCK_M);

export interface CameraPose {
  altitudeM: number;
  /** 세로 시야각(°). */
  fovDeg: number;
  /** 시선 고도각(°). */
  elevDeg: number;
  /** 시선 방위각(°, 0 = 북, 시계 방향). */
  azDeg: number;
  /** three.js 좌표(+Y 위, −Z 북, +X 동)의 화면 위쪽 벡터 — 시선과 수직, 끊김 없음. */
  up: [number, number, number];
}

/** 시선(고도각 e, 방위 a)에 수직인 화면 위쪽. e=0 → +Y, e=−90° → 방위 a 쪽 수평. */
export const cameraUp = (elevDeg: number, azDeg: number): [number, number, number] => {
  const e = elevDeg * RAD, a = azDeg * RAD;
  return [-Math.sin(e) * Math.sin(a), Math.cos(e), Math.sin(e) * Math.cos(a)];
};

/**
 * 진행도 → 3D 카메라 자세. `groundFov`·`groundElev`·`groundAz` 는 지상에서 사용자가
 * 둔 값(지상 시야각은 진행도 0~1 이 정하므로 `groundFov` 는 외부 주입 FOV 용).
 */
export const cameraPoseForProgress = (
  p: number, groundElev: number, groundAz: number, latDeg: number, aspect: number,
  groundFov: number = 30 + clamp01(p) * 90,
  eyeHeightM?: number,
): CameraPose => {
  const pTilt = tiltBlend(p);
  const eyeTilt = p <= P_FOV_END ? groundEyePitchBlend(eyeHeightM) : 0;
  const pitchT = Math.max(pTilt, eyeTilt);
  const elevDeg = groundElev + (HANDOFF_ELEV_DEG - groundElev) * pitchT;
  const fovT = smoothstep((p - P_FOV_END) / (P_TILT_END - P_FOV_END));
  const fovDeg = p <= P_FOV_END ? groundFov : 120 + (NADIR_FOV_DEG - 120) * fovT;
  // 수직 아래(-90°)로 내려다보는 상태에서도 사용자가 돌린 좌우 방위각(azDeg)을 유지해 위성뷰와 1:1로 이어 붙입니다.
  const azDeg = ((groundAz % 360) + 360) % 360;
  const altitudeM = p <= P_FOV_END && eyeHeightM !== undefined
    ? eyeHeightM
    : altitudeForProgress(Math.min(p, P_HANDOFF), latDeg, aspect);
  return {
    altitudeM,
    fovDeg, elevDeg, azDeg, up: cameraUp(elevDeg, azDeg),
  };
};

/**
 * 진행도 → 지도 폭(경도, °). 넘기는 점 앞(겹치는 동안)은 3D 의 지금 고도에서 내려다본
 * 땅 폭, 뒤는 가상 고도의 땅 폭 = 넘기는 점 폭에서 지수로 P_MAX 의 180° 까지.
 * 지도를 미리 띄우는 구간(P_MAP_MOUNT~P_FADE_START)은 겹치기 시작하는 폭에 둡니다.
 */
export const lonDeltaForProgress = (p: number, latDeg: number, aspect: number): number => {
  const q = Math.max(p, P_FADE_START);
  const alt = altitudeForProgress(q, latDeg, aspect);
  return Math.min(MAX_LON_DELTA, lonDeltaForWidthKm(footprintWidthKm(alt, NADIR_FOV_DEG, aspect), latDeg));
};

/** `progressForLonDelta` 와 같지만 `P_HANDOFF` 아래(위성 브릿지 → 3D 줌인 구간)까지 연속으로 진행도를 풉니다. */
export const progressForContinuumLonDelta = (lonDelta: number, latDeg: number, aspect: number): number => {
  const d0 = handoffLonDelta(latDeg, aspect);
  const p = P_HANDOFF + Math.log(Math.max(1e-5, lonDelta) / d0) / mapZoomRate(latDeg, aspect);
  return Math.max(P_FADE_START - 0.02, Math.min(P_MAX, p));
};

/** `lonDeltaForProgress` 의 역(넘기는 점 뒤에서만) — 구·지도에서 손으로 바꾼 축척을 진행도로. */
export const progressForLonDelta = (lonDelta: number, latDeg: number, aspect: number): number => {
  const d0 = handoffLonDelta(latDeg, aspect);
  if (lonDelta <= d0) return P_HANDOFF;
  const p = P_HANDOFF + Math.log(lonDelta / d0) / mapZoomRate(latDeg, aspect);
  return Math.min(P_MAX, p);
};

/** 위성 브릿지 → 우주 지구본(평면 메르카토르, tilt=0°) 전환 직전 수직 정렬 계수(0→1). */
export const bridgeStraightenFactor = (lonDelta: number, latDeg: number, aspect: number): number => {
  const lo = lonDeltaForProgress(P_BRIDGE_STRAIGHTEN_START, latDeg, aspect);
  const hi = lonDeltaForProgress(P_BRIDGE_STRAIGHTEN_END, latDeg, aspect);
  if (lonDelta <= lo || hi <= lo) return 0;
  if (lonDelta >= hi) return 1;
  return smoothstep(Math.log(lonDelta / lo) / Math.log(hi / lo));
};

/** 위성 브릿지 자동 전환 시점의 목표 기울기(45° → 0°, 지구본 페이드인 전에 0° 완료). */
export const bridgeTargetTiltForLonDelta = (lonDelta: number, latDeg: number, aspect: number): number =>
  HANDOFF_TILT_DEG * (1 - bridgeStraightenFactor(lonDelta, latDeg, aspect));

export interface ObliqueSpaceAnchor {
  latitude: number;
  longitude: number;
  tiltDeg: number;
  yawDeg: number;
}

/** 위성에서 비스듬히 보던 기울기(tiltDeg)를 우주 구면에서도 유지할 수직점 대원 이격 각거리(°). */
export const obliqueSpaceNadirOffsetDeg = (lonDelta: number, tiltDeg: number): number => {
  const maxAlpha = Math.min(62, Math.max(0, tiltDeg));
  if (maxAlpha < 2 || lonDelta <= 12) return 0;
  return Math.min(maxAlpha * logBand(lonDelta, 12, 110), lonDelta * 0.48);
};

/** 시선 반대 방위(yawDeg + 180°)로 대원 각거리만큼 밀어 우주 지구본 수직점(중심 위경도)을 계산합니다. */
export const obliqueSpaceNadirCenter = (
  anchor: ObliqueSpaceAnchor,
  lonDelta: number,
): { latitude: number; longitude: number } => {
  const alphaDeg = obliqueSpaceNadirOffsetDeg(lonDelta, anchor.tiltDeg);
  if (alphaDeg < 1e-4) return { latitude: anchor.latitude, longitude: anchor.longitude };
  const lat1 = anchor.latitude * RAD, lon1 = anchor.longitude * RAD;
  const brng = (anchor.yawDeg + 180) * RAD, d = alphaDeg * RAD;
  const sinLat2 = Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brng);
  const lat2 = Math.asin(Math.max(-1, Math.min(1, sinLat2)));
  const lon2 = lon1 + Math.atan2(Math.sin(brng) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * sinLat2);
  return { latitude: Math.max(-85, Math.min(85, lat2 / RAD)), longitude: wrap180(lon2 / RAD) };
};

/** 위성 틸트·방위 앵커를 기록하고 우주 구면 상승 시 수직점(중심 위경도)을 자동으로 조정합니다. */
export const resolveObliqueSpaceCenter = (
  p: number,
  lonDelta: number,
  center: { latitude: number; longitude: number },
  anchorRef: { current: ObliqueSpaceAnchor | null },
  bridgePose?: { lat: number; lon: number; tiltDeg: number; yawDeg: number } | null,
): { latitude: number; longitude: number } => {
  if (p < P_BRIDGE_STRAIGHTEN_START) {
    anchorRef.current = {
      latitude: center.latitude,
      longitude: center.longitude,
      tiltDeg: bridgePose ? bridgePose.tiltDeg : HANDOFF_TILT_DEG,
      yawDeg: bridgePose ? bridgePose.yawDeg : 0,
    };
    return center;
  }
  return p >= P_GLOBE_FADE_START && anchorRef.current ? obliqueSpaceNadirCenter(anchorRef.current, lonDelta) : center;
};

/** 위성 브릿지 층 불투명도 — 3D 위로 겹쳐 오릅니다(1.30 → 1.38). */
export const bridgeOpacityForProgress = (p: number) => smoothstep((p - P_FADE_START) / (P_HANDOFF - P_FADE_START));
/** 지구본 층 불투명도 — 위성 브릿지 위로 겹쳐 오릅니다(1.92 → 2.12). */
export const globeOpacityForProgress = (p: number) =>
  smoothstep((p - P_GLOBE_FADE_START) / (P_GLOBE_FADE_END - P_GLOBE_FADE_START));
/** 기존 호환 별칭: 브릿지/지도 층 진입 불투명도. */
export const mapOpacityForProgress = bridgeOpacityForProgress;
/** 3D 를 그릴 필요가 있는가 — 위성 브릿지가 완전히 덮으면 멈춥니다. */
export const glVisibleForProgress = (p: number) => p < P_HANDOFF;
/**
 * ## 평면 지도 → 구 (§153)
 *
 * 지도 폭(경도°)으로 두 구간을 둡니다. 둘 다 진행도가 아니라 **지도 폭**으로 정해 위도·화면비와 상관없이
 * 같은 축척에서 일어납니다.
 *
 * 1. **겹 바꾸기** `VEC_FADE_LO_DEG → VEC_FADE_HI_DEG`: 구 겹(벡터 그림)이 구글 타일 위로 오릅니다. 이 구간의 구 겹은
 *    형태 0, 곧 **타일과 똑같은 메르카토르**라(같은 한가운데·같은 축척) 겹쳐도 땅이 두 겹으로 번지지 않습니다.
 *    예전에는 정사영 구를 메르카토르 타일 위에 바로 겹쳐, 넓은 축척일수록 해안선이 두 벌로 보였습니다.
 * 2. **형태 바꾸기** `MORPH_LO_DEG → MORPH_HI_DEG`: 메르카토르 → 정사영 구로 투영 자체를 섞습니다(점마다 두 투영의 화면
 *    자리를 섞음). 한가운데의 축척은 두 투영이 같아서(메르카토르를 cos φ₀ 로 줄여 맞춤) 가운데 땅은 제자리에 있고
 *    가장자리만 구의 둘레로 휘어 들어갑니다.
 */
export const VEC_FADE_LO_DEG = 10;
export const VEC_FADE_HI_DEG = 18;
export const MORPH_LO_DEG = 20;
/**
 * 형태 바꾸기의 끝. ⚠ 형태 < 1 인 동안 극이 화면 밖이어야 합니다(`morphClipAngle`). 정사영에서 극은 한가운데
 * 위로 R·cos φ₀ = W / Δλ(라디안) 에 있어, Δλ < 2·(W/H) 라디안이면 화면 밖입니다 — 가장 길쭉한 폰(W/H ≈ 0.43)에서 49°. 모서리와 한가운데 위도 75° 까지 여유를 두어 42°.
 */
export const MORPH_HI_DEG = 42;
const logBand = (d: number, lo: number, hi: number) =>
  d <= lo ? 0 : d >= hi ? 1 : smoothstep(Math.log(d / lo) / Math.log(hi / lo));
/** 구 겹(우주 지면·지구본) 불투명도 — 구글 타일 지도를 거치지 않고 처음부터 우주 지면을 바로 보여줍니다. */
export const globeLayerOpacityForLonDelta = (_lonDelta: number) => 1;
/** 메르카토르(0) → 정사영 구(1) 섞임 — 지도 폭(경도°)으로. */
export const globeMorphForLonDelta = (lonDelta: number) => logBand(lonDelta, MORPH_LO_DEG, MORPH_HI_DEG);

/**
 * ## 손을 뗀 뒤 (§153)
 *
 * 두 겹이 반쯤 겹친 상태(3D ↔ 우주 지면)에서 손을 떼면 가까운 쪽 끝으로 마저 갑니다.
 * 형태 바꾸기 구간(메르카토르 ↔ 구)은 어디서 멈춰도 한 장의 연속된 우주 지면이라 그대로 둡니다.
 */
export const FLING_TAU_S = 0.24;
export const FLING_MAX_RATE = 2.2;
/** 겹치는 구간들(진행도) — 3D↔브릿지, 브릿지↔우주 지면이 반투명하게 교차하는 구간에서만 중간에 멈추지 않게 합니다. */
export const crossfadeBands = (_latDeg: number, _aspect: number): Array<[number, number]> => [
  [P_FADE_START, P_HANDOFF],
  [P_GLOBE_FADE_START, P_GLOBE_FADE_END],
];
/** 관성으로 미끄러진 끝 — 속도(진행도/초)를 상한으로 자르고 τ 만큼 더 갑니다. */
export const flingProgress = (p: number, rate: number) => {
  const v = Math.max(-FLING_MAX_RATE, Math.min(FLING_MAX_RATE, rate));
  return Math.max(0, Math.min(P_MAX, p + v * FLING_TAU_S));
};
/** 멈출 자리 — 겹치는 구간 안이면 가까운 끝(같은 거리면 움직이던 쪽), 아니면 그대로. */
export const settleProgress = (p: number, latDeg: number, aspect: number, rate = 0): number => {
  for (const [lo, hi] of crossfadeBands(latDeg, aspect)) {
    if (p > lo && p < hi) {
      const mid = (lo + hi) / 2 + (rate > 0 ? -1e-6 : rate < 0 ? 1e-6 : 0);
      return p < mid ? lo : hi;
    }
  }
  return p;
};
/**
 * 미끄러지기 + 마저 가기를 한 번의 감속 곡선으로 — easeOutCubic 의 첫 기울기(3Δ/D)가 손가락 속도와 같도록 길이 D 를 고릅니다.
 * 속도가 없거나 반대쪽이면 기본 길이. 결과 ms.
 */
export const settleDurationMs = (from: number, to: number, rate: number) => {
  const d = to - from;
  if (Math.abs(d) < 1e-6) return 0;
  const base = 240 + 260 * Math.min(1, Math.abs(d) / 0.3);
  if (rate === 0 || Math.sign(rate) !== Math.sign(d)) return base;
  return Math.max(160, Math.min(650, (3 * Math.abs(d)) / Math.abs(rate) * 1000));
};
export const easeOutCubic = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);
export const easeInOutCubic = (t: number) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
/**
 * 두 손가락 줌의 최근 표본(ms, 진행도)에서 손을 뗀 순간의 속도(진행도/초). 표본이 0.1 초 안에 없거나
 * 마지막 표본이 오래됐으면(손가락을 멈춘 뒤 뗌) 0.
 */
export const pinchRateFromSamples = (samples: Array<{ t: number; p: number }>, nowMs = Date.now()): number => {
  if (samples.length < 2) return 0;
  const a = samples[0], b = samples[samples.length - 1];
  const dt = (b.t - a.t) / 1000;
  if (dt < 0.016 || nowMs - b.t > 80) return 0;
  const r = (b.p - a.p) / dt;
  return Math.abs(r) < 0.15 ? 0 : r;
};

/**
 * 줌인으로 넘기는 점에 다가갈 때 지도 한가운데를 관측점으로 데려옵니다. 진행도가
 * `pPrev → pNew` 로 줄어든 몫만큼 남은 거리를 줄여 **넘기는 점에서 정확히 관측점**
 * (3D 카메라 바로 아래)이 됩니다. 줌아웃·넘기는 점 아래에서는 그대로 둡니다.
 */
export const homeCenterStep = (
  center: { latitude: number; longitude: number },
  home: { latitude: number; longitude: number },
  pPrev: number, pNew: number,
): { latitude: number; longitude: number } => {
  if (!(pNew < pPrev)) return center;
  const k = pPrev <= P_HANDOFF ? 1 : clamp01((pPrev - pNew) / (pPrev - P_HANDOFF));
  if (k <= 0) return center;
  return {
    latitude: center.latitude + (home.latitude - center.latitude) * k,
    longitude: wrap180(center.longitude + wrap180(home.longitude - center.longitude) * k),
  };
};

/** 손짓 배율 → 진행도 변화. 오므리기(ratio > 1)가 줌아웃입니다. 상공·위성 브릿지 구간은 속도를 완만하게 낮춰 준비 시간을 확보합니다. */
export const PINCH_GAIN = 0.28;
export const PINCH_GAIN_ASCENT = 0.19;
export const progressFromPinch = (startProgress: number, distRatio: number) => {
  const gain = startProgress >= P_FOV_END ? PINCH_GAIN_ASCENT : PINCH_GAIN;
  return Math.max(0, Math.min(P_MAX, startProgress + Math.log(distRatio) * gain));
};
