/**
 * PickedOutlineOverlay.tsx — 3D 장면에서 선택된 객체(건물 · 산/지형)의 외곽에 파란 발광 띠를 표시합니다.
 *
 * - 건물: 발자국 폴리곤과 지반/지붕 높이에서 현재 카메라 시점의 실루엣 엣지만 추출해 테두리 전체에 파란 띠 표시
 * - 산/지형: 선택한 지점 주변 능선 샘플(`ridgePts`)을 따라 파란 띠를 그리되 멀어질수록 투명하게 페이드아웃
 */
import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Line } from 'react-native-svg';
import { curvatureDropM } from '../../utils/earth';
import type { PickedTarget } from '../../utils/terrain/demPick';

const DEG2RAD = Math.PI / 180;

export interface PickedOutlineCam {
  az: number;
  el: number;
  fov: number;
}

interface Props {
  picked: PickedTarget | null;
  width: number;
  height: number;
  cam: PickedOutlineCam;
}

interface ScreenPt {
  x: number;
  y: number;
}

interface CamBasis {
  fwdX: number; fwdY: number; fwdZ: number;
  rightX: number; rightZ: number;
  upX: number; upY: number; upZ: number;
  tanY: number;
  aspect: number;
  width: number;
  height: number;
}

function buildBasis(cam: PickedOutlineCam, width: number, height: number): CamBasis {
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
  const aspect = Math.max(1, width) / Math.max(1, height);
  const tanY = Math.tan(Math.max(1, Math.min(140, cam.fov)) * 0.5 * DEG2RAD);
  return { fwdX, fwdY, fwdZ, rightX, rightZ, upX, upY, upZ, tanY, aspect, width, height };
}

function projectDir(dx: number, dy: number, dz: number, b: CamBasis): ScreenPt | null {
  const cd = dx * b.fwdX + dy * b.fwdY + dz * b.fwdZ;
  if (cd <= 0.02) return null;
  const cx = (dx * b.rightX + dz * b.rightZ) / (cd * b.tanY * b.aspect);
  const cy = (dx * b.upX + dy * b.upY + dz * b.upZ) / (cd * b.tanY);
  if (cx < -2.6 || cx > 2.6 || cy < -2.6 || cy > 2.6) return null;
  return {
    x: (cx * 0.5 + 0.5) * b.width,
    y: (0.5 - cy * 0.5) * b.height,
  };
}

function projectAzEl(azDeg: number, elDeg: number, b: CamBasis): ScreenPt | null {
  const a = azDeg * DEG2RAD;
  const e = elDeg * DEG2RAD;
  const ce = Math.cos(e);
  return projectDir(Math.sin(a) * ce, Math.sin(e), -Math.cos(a) * ce, b);
}

function projectWorld(eastM: number, southM: number, elevM: number, eyeElevM: number, b: CamBasis): ScreenPt | null {
  const distM = Math.hypot(eastM, southM);
  const y = elevM - eyeElevM - curvatureDropM(distM);
  const len = Math.hypot(eastM, y, southM);
  if (len < 1e-4) return null;
  return projectDir(eastM / len, y / len, southM / len, b);
}

interface Seg2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  opacity: number;
}

function buildBuildingSegments(picked: PickedTarget, basis: CamBasis): Seg2D[] {
  const bld = picked.building;
  const ring = bld?.ringXZ;
  if (!bld || !ring || ring.length < 3) return [];

  // 중복 끝점 제거
  const pts: Array<readonly [number, number]> = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 0.05) pts.push(p);
  }
  if (pts.length >= 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) <= 0.05) {
    pts.pop();
  }
  const n = pts.length;
  if (n < 3) return [];

  // 폴리곤 방향(부호 있는 넓이)으로 각 벽면의 바깥 법선 결정
  let area2 = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    area2 += a[0] * b[1] - b[0] * a[1];
    cx += a[0];
    cz += a[1];
  }
  const windingSign = area2 >= 0 ? 1 : -1;
  cx /= n;
  cz /= n;

  // 카메라 원점 (0, 0) 기준 각 벽면과 지붕의 가시성 판정
  const wallVis: boolean[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    // (x, z) 평면에서 area2 > 0(CCW)일 때 바깥 법선은 (ez, -ex)
    const nx = ez * windingSign;
    const nz = -ex * windingSign;
    const mx = (a[0] + b[0]) * 0.5;
    const mz = (a[1] + b[1]) * 0.5;
    wallVis[i] = nx * mx + nz * mz < 0;
  }
  const roofVis = picked.eyeElevM > bld.topElevM - curvatureDropM(Math.hypot(cx, cz));

  const topScr = pts.map(([x, z]) => projectWorld(x, z, bld.topElevM, picked.eyeElevM, basis));
  const botScr = pts.map(([x, z]) => projectWorld(x, z, bld.baseElevM, picked.eyeElevM, basis));

  const segs: Seg2D[] = [];
  const push = (a: ScreenPt | null, b: ScreenPt | null) => {
    if (!a || !b) return;
    if (Math.hypot(b.x - a.x, b.y - a.y) < 0.5) return;
    segs.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, opacity: 1 });
  };

  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const prev = (i - 1 + n) % n;
    // 1) 지붕 외곽 실루엣 (지붕과 벽면의 가시성이 다른 모서리)
    if (roofVis !== wallVis[i]) push(topScr[i], topScr[j]);
    // 2) 보이는 벽면의 지면 경계
    if (wallVis[i]) push(botScr[i], botScr[j]);
    // 3) 좌우 외곽 수직 모서리 (인접 두 벽면의 가시성이 갈리는 모서리)
    if (wallVis[i] !== wallVis[prev]) push(botScr[i], topScr[i]);
  }
  return segs;
}

function buildTerrainSegments(picked: PickedTarget, basis: CamBasis): Seg2D[] {
  const ridge = picked.ridgePts;
  if (!ridge || ridge.length < 2) return [];
  const projected = ridge.map((p) => ({ pt: projectAzEl(p.azDeg, p.elDeg, basis), t: p.t }));
  const segs: Seg2D[] = [];
  for (let i = 0; i < projected.length - 1; i++) {
    const a = projected[i];
    const b = projected[i + 1];
    if (!a.pt || !b.pt) continue;
    if (Math.hypot(b.pt.x - a.pt.x, b.pt.y - a.pt.y) > Math.max(basis.width, basis.height) * 0.45) continue;
    const tMid = (a.t + b.t) * 0.5;
    const fade = Math.pow(Math.max(0, 1 - tMid), 1.55);
    if (fade < 0.02) continue;
    segs.push({ x1: a.pt.x, y1: a.pt.y, x2: b.pt.x, y2: b.pt.y, opacity: fade });
  }
  return segs;
}

export const PickedOutlineOverlay: React.FC<Props> = React.memo(({ picked, width, height, cam }) => {
  const segs = useMemo(() => {
    if (!picked || width <= 0 || height <= 0) return [];
    const basis = buildBasis(cam, width, height);
    return picked.kind === 'building'
      ? buildBuildingSegments(picked, basis)
      : buildTerrainSegments(picked, basis);
  }, [picked, width, height, cam.az, cam.el, cam.fov]);

  if (segs.length === 0) return null;

  const isTerrain = picked?.kind === 'terrain';
  const glowW = isTerrain ? 7.5 : 6;
  const coreW = isTerrain ? 2.4 : 2.1;

  return (
    <View style={StyleSheet.absoluteFillObject} pointerEvents="none">
      <Svg width={width} height={height} style={StyleSheet.absoluteFillObject}>
        {segs.map((s, idx) => (
          <Line
            key={`g${idx}`}
            x1={s.x1}
            y1={s.y1}
            x2={s.x2}
            y2={s.y2}
            stroke="#38BDF8"
            strokeWidth={glowW}
            strokeOpacity={0.36 * s.opacity}
            strokeLinecap="round"
          />
        ))}
        {segs.map((s, idx) => (
          <Line
            key={`c${idx}`}
            x1={s.x1}
            y1={s.y1}
            x2={s.x2}
            y2={s.y2}
            stroke="#7DD3FC"
            strokeWidth={coreW}
            strokeOpacity={0.95 * s.opacity}
            strokeLinecap="round"
          />
        ))}
      </Svg>
    </View>
  );
});
PickedOutlineOverlay.displayName = 'PickedOutlineOverlay';
