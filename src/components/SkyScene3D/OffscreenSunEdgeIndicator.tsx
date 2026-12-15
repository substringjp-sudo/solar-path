/**
 * OffscreenSunEdgeIndicator.tsx
 *
 * 시뮬레이션 및 샌드박스 지상 하늘 뷰에서 태양이 현재 카메라 화면(뷰포트) 밖에 있을 때,
 * 어느 방향에 해가 있는지 화면 가장자리에 아주 살짝 선의 색과 굵기 변화만으로
 * 시야를 방해하지 않으면서 직관적으로 알려 주는 테두리 인디케이터.
 */
import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Defs, Path, RadialGradient, Stop } from 'react-native-svg';
import * as THREE from 'three';
import { smoothstep, clamp01, lerp } from '../../utils/math';
import { getApparentAltitude } from '../../utils/weather/sunsetPhysics';

export interface OffscreenSunEdgeRenderData {
  keySig: string;
  vw: number;
  vh: number;
  cx: number;
  cy: number;
  radius: number;
  coreColor: string;
  midColor: string;
  edgeColor: string;
  peakOpacity: number;
  haloPath: string;
  mainPath: string;
  corePath: string;
}

export interface OffscreenSunEdgeIndicatorHandle {
  updateFromCamera: (args: {
    camera: THREE.PerspectiveCamera;
    vw: number;
    vh: number;
    bottomInset: number;
    sunAltDeg: number;
    sunAzDeg: number;
    moonAltDeg?: number;
    moonAzDeg?: number;
    sunVisible?: boolean;
    moonVisible?: boolean;
    visible: boolean;
    isInteracting?: boolean;
  }) => void;
}

/** 지평선 아래 판정 임계 고도각(대기 굴절 + 시반경 포함). */
const HORIZON_EDGE_MIN_ALT_DEG = -0.833;

const tempSunWorld = new THREE.Vector3();
const tempSunCam = new THREE.Vector3();
const tempInvQuat = new THREE.Quaternion();





function rgbToHex(r: number, g: number, b: number): string {
  const to2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

function lerpRgbHex(c0: readonly [number, number, number], c1: readonly [number, number, number], t: number): string {
  const u = clamp01(t);
  return rgbToHex(
    lerp(c0[0], c1[0], u),
    lerp(c0[1], c1[1], u),
    lerp(c0[2], c1[2], u),
  );
}

/**
 * 태양 고도각(sunAltDeg)에 따라 가장자리 선의 색과 기본 불투명도를 부드럽게 보간합니다.
 * - 낮(> 8°): 따뜻한 햇살 금빛 (#FEF08A -> #FBBF24)
 * - 골든아워/일출몰(-2° ~ 8°): 노을 앰버 골드 (#FDE68A -> #F59E0B -> #EA580C)
 * - 박명(-12° ~ -2°): 은은한 황혼 구릿빛 앰버 (#FDBA74 -> #EA580C)
 * - 밤(< -12°): 야간 시야를 방해하지 않는 미묘한 암갈색 앰버 (#F59E0B -> #B45309, 낮은 불투명도)
 */
export function computeSunEdgePalette(sunAltDeg: number): {
  coreColor: string;
  midColor: string;
  edgeColor: string;
  baseOpacity: number;
} {
  const DAY_CORE: readonly [number, number, number] = [254, 243, 199]; // #FEF3C7
  const DAY_MID: readonly [number, number, number] = [251, 191, 36];   // #FBBF24
  const DAY_EDGE: readonly [number, number, number] = [245, 158, 11];  // #F59E0B

  const GOLDEN_CORE: readonly [number, number, number] = [253, 230, 138]; // #FDE68A
  const GOLDEN_MID: readonly [number, number, number] = [245, 158, 11];   // #F59E0B
  const GOLDEN_EDGE: readonly [number, number, number] = [234, 88, 12];   // #EA580C

  const TWILIGHT_CORE: readonly [number, number, number] = [253, 186, 116]; // #FDBA74
  const TWILIGHT_MID: readonly [number, number, number] = [234, 88, 12];    // #EA580C
  const TWILIGHT_EDGE: readonly [number, number, number] = [194, 65, 12];   // #C2410C

  const NIGHT_CORE: readonly [number, number, number] = [245, 158, 11];  // #F59E0B
  const NIGHT_MID: readonly [number, number, number] = [180, 83, 9];     // #B45309
  const NIGHT_EDGE: readonly [number, number, number] = [146, 64, 14];   // #92400E

  if (sunAltDeg >= 8) {
    return {
      coreColor: rgbToHex(DAY_CORE[0], DAY_CORE[1], DAY_CORE[2]),
      midColor: rgbToHex(DAY_MID[0], DAY_MID[1], DAY_MID[2]),
      edgeColor: rgbToHex(DAY_EDGE[0], DAY_EDGE[1], DAY_EDGE[2]),
      baseOpacity: 0.62,
    };
  }
  if (sunAltDeg >= -2) {
    const t = smoothstep(-2, 8, sunAltDeg);
    return {
      coreColor: lerpRgbHex(GOLDEN_CORE, DAY_CORE, t),
      midColor: lerpRgbHex(GOLDEN_MID, DAY_MID, t),
      edgeColor: lerpRgbHex(GOLDEN_EDGE, DAY_EDGE, t),
      baseOpacity: lerp(0.66, 0.62, t),
    };
  }
  if (sunAltDeg >= -12) {
    const t = smoothstep(-12, -2, sunAltDeg);
    return {
      coreColor: lerpRgbHex(TWILIGHT_CORE, GOLDEN_CORE, t),
      midColor: lerpRgbHex(TWILIGHT_MID, GOLDEN_MID, t),
      edgeColor: lerpRgbHex(TWILIGHT_EDGE, GOLDEN_EDGE, t),
      baseOpacity: lerp(0.46, 0.66, t),
    };
  }
  const t = smoothstep(-24, -12, sunAltDeg);
  return {
    coreColor: lerpRgbHex(NIGHT_CORE, TWILIGHT_CORE, t),
    midColor: lerpRgbHex(NIGHT_MID, TWILIGHT_MID, t),
    edgeColor: lerpRgbHex(NIGHT_EDGE, TWILIGHT_EDGE, t),
    baseOpacity: lerp(0.34, 0.46, t),
  };
}

/** 달이 지평선 위에 있을 때 사용하는 은은한 은청색 가장자리 팔레트. */
function computeMoonEdgePalette(moonAltDeg: number): {
  coreColor: string;
  midColor: string;
  edgeColor: string;
  baseOpacity: number;
} {
  const t = smoothstep(-0.833, 12, moonAltDeg);
  return {
    coreColor: '#F1F5F9',
    midColor: '#BAE6FD',
    edgeColor: '#60A5FA',
    baseOpacity: lerp(0.38, 0.52, t),
  };
}

interface RoundedRectMetrics {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  r: number;
  lTop: number;
  lArc: number;
  lRight: number;
  lBot: number;
  lLeft: number;
  perimeter: number;
}

function makeRoundedRectMetrics(w: number, h: number, pad: number, cornerRadius: number): RoundedRectMetrics {
  const x0 = pad;
  const y0 = pad;
  const x1 = Math.max(x0 + 10, w - pad);
  const y1 = Math.max(y0 + 10, h - pad);
  const r = Math.max(2, Math.min(cornerRadius, (x1 - x0) * 0.25, (y1 - y0) * 0.25));
  const lTop = Math.max(0, (x1 - x0) - 2 * r);
  const lRight = Math.max(0, (y1 - y0) - 2 * r);
  const lBot = lTop;
  const lLeft = lRight;
  const lArc = 0.5 * Math.PI * r;
  const perimeter = lTop + lRight + lBot + lLeft + 4 * lArc;
  return { x0, y0, x1, y1, r, lTop, lArc, lRight, lBot, lLeft, perimeter };
}

/**
 * 둥근 사각형 둘레의 호 길이 s (0 <= s < perimeter, 시계 방향: 상단 좌측 직선 시작점 기준)에서
 * 경계선 위의 좌표 (x, y)와 화면 안쪽을 향하는 단위 법선 벡터 (nx, ny)를 구합니다.
 */
function sampleRoundedRectAtArc(m: RoundedRectMetrics, rawS: number): {
  x: number;
  y: number;
  nx: number;
  ny: number;
} {
  const P = m.perimeter;
  let s = ((rawS % P) + P) % P;
  const { x0, y0, x1, y1, r, lTop, lArc, lRight, lBot, lLeft } = m;

  // 1. Top straight: (x0 + r, y0) -> (x1 - r, y0)
  if (s < lTop) {
    return { x: x0 + r + s, y: y0, nx: 0, ny: 1 };
  }
  s -= lTop;

  // 2. Top-Right arc: center (x1 - r, y0 + r), angle -pi/2 -> 0
  if (s < lArc) {
    const theta = -0.5 * Math.PI + (s / r);
    const c = Math.cos(theta);
    const sn = Math.sin(theta);
    return { x: (x1 - r) + r * c, y: (y0 + r) + r * sn, nx: -c, ny: -sn };
  }
  s -= lArc;

  // 3. Right straight: (x1, y0 + r) -> (x1, y1 - r)
  if (s < lRight) {
    return { x: x1, y: y0 + r + s, nx: -1, ny: 0 };
  }
  s -= lRight;

  // 4. Bottom-Right arc: center (x1 - r, y1 - r), angle 0 -> pi/2
  if (s < lArc) {
    const theta = s / r;
    const c = Math.cos(theta);
    const sn = Math.sin(theta);
    return { x: (x1 - r) + r * c, y: (y1 - r) + r * sn, nx: -c, ny: -sn };
  }
  s -= lArc;

  // 5. Bottom straight: (x1 - r, y1) -> (x0 + r, y1)
  if (s < lBot) {
    return { x: (x1 - r) - s, y: y1, nx: 0, ny: -1 };
  }
  s -= lBot;

  // 6. Bottom-Left arc: center (x0 + r, y1 - r), angle pi/2 -> pi
  if (s < lArc) {
    const theta = 0.5 * Math.PI + (s / r);
    const c = Math.cos(theta);
    const sn = Math.sin(theta);
    return { x: (x0 + r) + r * c, y: (y1 - r) + r * sn, nx: -c, ny: -sn };
  }
  s -= lArc;

  // 7. Left straight: (x0, y1 - r) -> (x0, y0 + r)
  if (s < lLeft) {
    return { x: x0, y: (y1 - r) - s, nx: 1, ny: 0 };
  }
  s -= lLeft;

  // 8. Top-Left arc: center (x0 + r, y0 + r), angle pi -> 3pi/2
  const theta = Math.PI + Math.min(0.5 * Math.PI, Math.max(0, s / r));
  const c = Math.cos(theta);
  const sn = Math.sin(theta);
  return { x: (x0 + r) + r * c, y: (y0 + r) + r * sn, nx: -c, ny: -sn };
}

/**
 * 사각형 경계 히트 지점 (bx, by)에 대응하는 둥근 사각형 둘레의 호 길이 s0 를 연속적으로 구합니다.
 */
function arcLengthForBoxHit(m: RoundedRectMetrics, bx: number, by: number): number {
  const { x0, y0, x1, y1, r, lTop, lArc, lRight, lBot, lLeft } = m;
  const sTopStart = 0;
  const sTrStart = sTopStart + lTop;
  const sRightStart = sTrStart + lArc;
  const sBrStart = sRightStart + lRight;
  const sBotStart = sBrStart + lArc;
  const sBlStart = sBotStart + lBot;
  const sLeftStart = sBlStart + lArc;
  const sTlStart = sLeftStart + lLeft;

  // Top-Left corner region
  if (bx < x0 + r && by < y0 + r) {
    let theta = Math.atan2(by - (y0 + r), bx - (x0 + r));
    if (theta < 0) theta += Math.PI * 2;
    const clamped = Math.max(Math.PI, Math.min(1.5 * Math.PI, theta));
    return sTlStart + (clamped - Math.PI) * r;
  }
  // Top-Right corner region
  if (bx > x1 - r && by < y0 + r) {
    const theta = Math.atan2(by - (y0 + r), bx - (x1 - r));
    const clamped = Math.max(-0.5 * Math.PI, Math.min(0, theta));
    return sTrStart + (clamped + 0.5 * Math.PI) * r;
  }
  // Bottom-Right corner region
  if (bx > x1 - r && by > y1 - r) {
    const theta = Math.atan2(by - (y1 - r), bx - (x1 - r));
    const clamped = Math.max(0, Math.min(0.5 * Math.PI, theta));
    return sBrStart + clamped * r;
  }
  // Bottom-Left corner region
  if (bx < x0 + r && by > y1 - r) {
    let theta = Math.atan2(by - (y1 - r), bx - (x0 + r));
    if (theta < 0) theta += Math.PI * 2;
    const clamped = Math.max(0.5 * Math.PI, Math.min(Math.PI, theta));
    return sBlStart + (clamped - 0.5 * Math.PI) * r;
  }

  // Straight edges
  const dTop = Math.abs(by - y0);
  const dRight = Math.abs(x1 - bx);
  const dBot = Math.abs(y1 - by);
  const dLeft = Math.abs(bx - x0);
  const minD = Math.min(dTop, dRight, dBot, dLeft);

  if (minD === dTop) {
    return sTopStart + Math.max(0, Math.min(lTop, bx - (x0 + r)));
  }
  if (minD === dRight) {
    return sRightStart + Math.max(0, Math.min(lRight, by - (y0 + r)));
  }
  if (minD === dBot) {
    return sBotStart + Math.max(0, Math.min(lBot, (x1 - r) - bx));
  }
  return sLeftStart + Math.max(0, Math.min(lLeft, (y1 - r) - by));
}

/**
 * 중심 호 길이 s0 주변 [-halfLen, +halfLen] 구간을 따라 양 끝(0px)에서 중심(maxInnerPx)으로
 * 부드럽게 굵어졌다 가늘어지는 테이퍼드 리본 SVG Path 문자열을 생성합니다.
 */
function buildTaperedEdgeRibbonPath(
  m: RoundedRectMetrics,
  s0: number,
  halfLen: number,
  maxInnerPx: number,
  outerOffsetPx: number,
  steps: number,
): string {
  const outerPts: string[] = [];
  const innerPts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const u = (i / steps) * 2 - 1; // -1 .. +1
    const s = s0 + u * halfLen;
    const p = sampleRoundedRectAtArc(m, s);
    // 양 끝에서 0으로 수렴하고 중심(u=0)에서 최고 굵기가 되는 매끄러운 종 모양 곡선
    const bell = Math.pow(Math.max(0, 1 - u * u), 1.85);
    const innerW = maxInnerPx * bell;
    const outerW = outerOffsetPx * bell;
    const ox = p.x - p.nx * outerW;
    const oy = p.y - p.ny * outerW;
    const ix = p.x + p.nx * innerW;
    const iy = p.y + p.ny * innerW;
    outerPts.push(`${ox.toFixed(1)},${oy.toFixed(1)}`);
    innerPts.push(`${ix.toFixed(1)},${iy.toFixed(1)}`);
  }
  innerPts.reverse();
  return `M ${outerPts[0]} L ${outerPts.slice(1).join(' L ')} L ${innerPts.join(' L ')} Z`;
}

export function computeOffscreenSunEdgeData(args: {
  camera: THREE.PerspectiveCamera;
  vw: number;
  vh: number;
  bottomInset: number;
  sunAltDeg: number;
  sunAzDeg: number;
  moonAltDeg?: number;
  moonAzDeg?: number;
  sunVisible?: boolean;
  moonVisible?: boolean;
  visible: boolean;
  prevKeySig?: string;
}): OffscreenSunEdgeRenderData | 'UNCHANGED' | null {
  const { camera, vw, vh, bottomInset, sunAltDeg, sunAzDeg, moonAltDeg, moonAzDeg, sunVisible = true, moonVisible = true, visible } = args;
  if (!visible || vw < 80 || vh < 80) return null;

  // 태양·달 모두 지평선 아래에 있으면(밤 등) 테두리 글로우를 표시하지 않음
  const sunAbove = sunVisible && sunAltDeg >= HORIZON_EDGE_MIN_ALT_DEG;
  const moonAbove =
    moonVisible &&
    moonAltDeg !== undefined &&
    moonAzDeg !== undefined &&
    Number.isFinite(moonAltDeg) &&
    Number.isFinite(moonAzDeg) &&
    moonAltDeg >= HORIZON_EDGE_MIN_ALT_DEG;
  if (!sunAbove && !moonAbove) return null;

  const targetAltDeg = sunAbove ? sunAltDeg : moonAltDeg!;
  const targetAzDeg = sunAbove ? sunAzDeg : moonAzDeg!;
  const visH = Math.max(120, Math.min(vh, vh - Math.max(0, bottomInset)));

  // 1. 월드 공간의 대상 천체(태양 또는 달) 방향 단위 벡터 (겉보기 고도 기준)
  const appAltRad = (getApparentAltitude(targetAltDeg) * Math.PI) / 180;
  const azRad = (targetAzDeg * Math.PI) / 180;
  tempSunWorld.set(
    Math.cos(appAltRad) * Math.sin(azRad),
    Math.sin(appAltRad),
    -Math.cos(appAltRad) * Math.cos(azRad),
  );

  // 2. 카메라 로컬 공간으로 변환 (+X: 화면 오른쪽, +Y: 화면 위쪽, -Z: 카메라 정면)
  tempInvQuat.copy(camera.quaternion).invert();
  tempSunCam.copy(tempSunWorld).applyQuaternion(tempInvQuat);
  const vx = tempSunCam.x;
  const vy = tempSunCam.y;
  const vz = tempSunCam.z; // vz < 0 이면 카메라 앞쪽 반구, vz >= 0 이면 카메라 뒤쪽 반구

  // 3. 카메라 투영 중심 및 초점 거리(px) 계산
  const fovRad = (Math.max(1, Math.min(130, camera.fov || 60)) * Math.PI) / 180;
  const focalPx = (vh * 0.5) / Math.max(1e-4, Math.tan(fovRad * 0.5));
  const viewOffYFrac = camera.view?.enabled && camera.view.fullHeight > 0
    ? camera.view.offsetY / camera.view.fullHeight
    : 0;
  const optCx = vw * 0.5;
  const optCy = vh * 0.5 - viewOffYFrac * vh;

  // 4. 태양이 화면 안쪽에 있는지 판정 및 경계 통과 페이드(edgeFade: 0 -> 1) 계산
  let edgeFade = 1;
  let targetX = optCx;
  let targetY = optCy;

  const K_MIN_NEG_VZ = 0.18;
  if (-vz >= K_MIN_NEG_VZ) {
    const scale = focalPx / (-vz);
    targetX = optCx + vx * scale;
    targetY = optCy - vy * scale;

    // 가시 영역 [marginIn, vw - marginIn] x [marginIn, visH - marginIn] 내부 거리 판정
    const marginIn = 20;
    const fadeSpanPx = 24;
    const dxOut = Math.max(marginIn - targetX, targetX - (vw - marginIn), 0);
    const dyOut = Math.max(marginIn - targetY, targetY - (visH - marginIn), 0);
    const distOutPx = Math.hypot(dxOut, dyOut);
    if (distOutPx <= 0.5) {
      return null; // 태양이 현재 화면 안에 잘 보이므로 인디케이터 숨김
    }
    edgeFade = smoothstep(0, fadeSpanPx, distOutPx);
  } else {
    // 태양이 카메라 시야각 80° 바깥 또는 카메라 뒤쪽(vz >= 0)에 있을 때 연속 방향 벡터 유지
    const rXY = Math.hypot(vx, vy);
    const farScale = (focalPx * Math.sqrt(1 - K_MIN_NEG_VZ * K_MIN_NEG_VZ)) / K_MIN_NEG_VZ;
    const ux = rXY > 1e-5 ? vx / rXY : 0;
    const uy = rXY > 1e-5 ? -vy / rXY : -1;
    targetX = optCx + ux * farScale;
    targetY = optCy + uy * farScale;
    edgeFade = 1;
  }

  if (edgeFade <= 0.01) return null;

  // 5. 가시 영역 [0, vw] x [0, visH] 둥근 테두리와의 교점 및 호 길이 s0 계산
  const metrics = makeRoundedRectMetrics(vw, visH, 0.5, 16);
  const cx = (metrics.x0 + metrics.x1) * 0.5;
  const cy = (metrics.y0 + metrics.y1) * 0.5;
  const hw = (metrics.x1 - metrics.x0) * 0.5;
  const hh = (metrics.y1 - metrics.y0) * 0.5;
  const dx = targetX - cx;
  const dy = targetY - cy;
  const tx = Math.abs(dx) > 1e-5 ? hw / Math.abs(dx) : 1e9;
  const ty = Math.abs(dy) > 1e-5 ? hh / Math.abs(dy) : 1e9;
  const tHit = Math.min(tx, ty);
  const hitX = Math.max(metrics.x0, Math.min(metrics.x1, cx + dx * tHit));
  const hitY = Math.max(metrics.y0, Math.min(metrics.y1, cy + dy * tHit));

  const s0 = arcLengthForBoxHit(metrics, hitX, hitY);
  const centerPt = sampleRoundedRectAtArc(metrics, s0);

  // 6. 대상 천체 고도에 맞춘 색상 및 은은한 불투명도 계산
  const palette = sunAbove ? computeSunEdgePalette(sunAltDeg) : computeMoonEdgePalette(moonAltDeg!);
  const peakOpacity = Number((palette.baseOpacity * edgeFade).toFixed(3));
  if (peakOpacity <= 0.015) return null;

  const qS0 = Math.round(s0 / 4) * 4;
  const qOp = Math.round(peakOpacity * 25);
  const keySig = `${qS0}|${Math.round(visH)}|${qOp}|${palette.coreColor}|${palette.midColor}`;
  if (args.prevKeySig && keySig === args.prevKeySig) {
    return 'UNCHANGED';
  }

  // 7. 가장자리를 따라 살짝 굵기와 색이 살아나는 3중 테이퍼드 리본 Path 생성 (변경 시에만 조립)
  const halfLen = Math.min(56, Math.max(38, Math.min(vw, visH) * 0.145));
  const haloPath = buildTaperedEdgeRibbonPath(metrics, qS0, halfLen, 3.6, 0.5, 10);
  const mainPath = buildTaperedEdgeRibbonPath(metrics, qS0, halfLen * 0.85, 2.2, 0.5, 10);
  const corePath = buildTaperedEdgeRibbonPath(metrics, qS0, halfLen * 0.42, 2.7, 0.5, 6);

  return {
    keySig,
    vw,
    vh: visH,
    cx: centerPt.x,
    cy: centerPt.y,
    radius: halfLen,
    coreColor: palette.coreColor,
    midColor: palette.midColor,
    edgeColor: palette.edgeColor,
    peakOpacity,
    haloPath,
    mainPath,
    corePath,
  };
}

const EDGE_UPDATE_THROTTLE_MS = 50;
const EDGE_UPDATE_THROTTLE_INTERACTING_MS = 160;

export const OffscreenSunEdgeIndicator = forwardRef<OffscreenSunEdgeIndicatorHandle, object>(
  (_props, ref) => {
    const [data, setData] = useState<OffscreenSunEdgeRenderData | null>(null);
    const lastSigRef = useRef<string>('');
    const lastUpdateMsRef = useRef<number>(0);
    const wasInteractingRef = useRef<boolean>(false);

    useImperativeHandle(ref, () => ({
      updateFromCamera: (args) => {
        const now = Date.now();
        const interacting = Boolean(args.isInteracting);
        const justSettled = wasInteractingRef.current && !interacting;
        wasInteractingRef.current = interacting;
        const hadEdge = lastSigRef.current !== '';
        const throttleMs = interacting ? EDGE_UPDATE_THROTTLE_INTERACTING_MS : EDGE_UPDATE_THROTTLE_MS;
        if (hadEdge && !justSettled && now - lastUpdateMsRef.current < throttleMs) return;
        const next = computeOffscreenSunEdgeData({ ...args, prevKeySig: lastSigRef.current });
        if (next === 'UNCHANGED') return;
        const nextSig = next?.keySig ?? '';
        if (nextSig === lastSigRef.current) return;
        lastSigRef.current = nextSig;
        lastUpdateMsRef.current = now;
        setData(next);
      },
    }), []);

    if (!data) return null;

    return (
      <View
        pointerEvents="none"
        style={[styles.overlay, { width: data.vw, height: data.vh }]}
      >
        <Svg width={data.vw} height={data.vh}>
          <Defs>
            <RadialGradient
              id="offscreenSunEdgeHaloGrad"
              gradientUnits="userSpaceOnUse"
              cx={data.cx}
              cy={data.cy}
              rx={data.radius}
              ry={data.radius}
            >
              <Stop offset="0%" stopColor={data.midColor} stopOpacity={data.peakOpacity * 0.34} />
              <Stop offset="50%" stopColor={data.edgeColor} stopOpacity={data.peakOpacity * 0.16} />
              <Stop offset="100%" stopColor={data.edgeColor} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient
              id="offscreenSunEdgeMainGrad"
              gradientUnits="userSpaceOnUse"
              cx={data.cx}
              cy={data.cy}
              rx={data.radius * 0.85}
              ry={data.radius * 0.85}
            >
              <Stop offset="0%" stopColor={data.coreColor} stopOpacity={data.peakOpacity * 0.88} />
              <Stop offset="42%" stopColor={data.midColor} stopOpacity={data.peakOpacity * 0.62} />
              <Stop offset="78%" stopColor={data.edgeColor} stopOpacity={data.peakOpacity * 0.22} />
              <Stop offset="100%" stopColor={data.edgeColor} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient
              id="offscreenSunEdgeCoreGrad"
              gradientUnits="userSpaceOnUse"
              cx={data.cx}
              cy={data.cy}
              rx={data.radius * 0.42}
              ry={data.radius * 0.42}
            >
              <Stop offset="0%" stopColor={data.coreColor} stopOpacity={Math.min(0.86, data.peakOpacity * 1.05)} />
              <Stop offset="60%" stopColor={data.midColor} stopOpacity={data.peakOpacity * 0.45} />
              <Stop offset="100%" stopColor={data.midColor} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Path d={data.haloPath} fill="url(#offscreenSunEdgeHaloGrad)" />
          <Path d={data.mainPath} fill="url(#offscreenSunEdgeMainGrad)" />
          <Path d={data.corePath} fill="url(#offscreenSunEdgeCoreGrad)" />
        </Svg>
      </View>
    );
  },
);

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    zIndex: 18,
  },
});
