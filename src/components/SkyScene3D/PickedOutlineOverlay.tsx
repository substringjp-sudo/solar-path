/**
 * PickedOutlineOverlay.tsx — 3D 장면에서 선택된 객체(건물 · 산/지형)의 외곽에 파란 발광 띠를 표시합니다.
 *
 * - 건물: 발자국 폴리곤과 지반/지붕 높이에서 현재 카메라 시점의 실루엣 엣지만 추출해 테두리 전체에 파란 띠 표시
 * - 산/지형: 선택한 지점 주변 능선 샘플(`ridgePts`)을 따라 파란 띠를 그리되 멀어질수록 투명하게 페이드아웃
 */
import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import { Info, Navigation, X } from '../ui/icons';
import { curvatureDropM } from '../../utils/earth';
import type { PickedTarget } from '../../utils/terrain/demPick';

const DEG2RAD = Math.PI / 180;

export interface PickedOutlineCam {
  az: number;
  el: number;
  fov: number;
  /** 실시간 카메라 눈 해발(m). 생략 시 picked.eyeElevM 사용 */
  eyeElevM?: number;
  /** 카메라 setViewOffset 세로 오프셋 비율 (WebGL 해·달 정렬 시 사용) */
  offsetYFrac?: number;
  /** 카메라 롤 각도(°) */
  rollDeg?: number;
  /** 선택 당시 위치 대비 현재 눈의 수평 이동 오프셋(동 +m, 남 +m) */
  eyeShiftE?: number;
  eyeShiftS?: number;
}

export interface PickedQuickActions {
  onMove: () => void;
  onDetail: () => void;
  onClear: () => void;
  moveLabel: string;
  detailLabel: string;
  topInset?: number;
  bottomInset?: number;
}

interface Props {
  picked: PickedTarget | null;
  width: number;
  height: number;
  cam: PickedOutlineCam;
  /** selected: 파란 선택 테두리, preview: 우클릭 초록 프리뷰(테두리 + 바닥 파동 + 수직 점선) */
  tone?: 'selected' | 'preview';
  /** 선택 객체 근처에 띄울 빠른 액션 팝업(이동하기 / 상세보기) */
  quickActions?: PickedQuickActions | null;
}

interface ScreenPt {
  x: number;
  y: number;
}

interface CamBasis {
  fwdX: number; fwdY: number; fwdZ: number;
  rightX: number; rightY: number; rightZ: number;
  upX: number; upY: number; upZ: number;
  tanY: number;
  aspect: number;
  width: number;
  height: number;
  offsetYFrac: number;
}

function buildBasis(cam: PickedOutlineCam, width: number, height: number): CamBasis {
  const az = cam.az * DEG2RAD;
  const el = Math.max(-89, Math.min(89, cam.el)) * DEG2RAD;
  const cosEl = Math.cos(el);
  const fwdX = Math.sin(az) * cosEl;
  const fwdY = Math.sin(el);
  const fwdZ = -Math.cos(az) * cosEl;
  const baseRightX = Math.cos(az);
  const baseRightZ = Math.sin(az);
  const baseUpX = -baseRightZ * fwdY;
  const baseUpY = baseRightZ * fwdX - baseRightX * fwdZ;
  const baseUpZ = baseRightX * fwdY;
  let rightX = baseRightX;
  let rightY = 0;
  let rightZ = baseRightZ;
  let upX = baseUpX;
  let upY = baseUpY;
  let upZ = baseUpZ;
  if (cam.rollDeg && Math.abs(cam.rollDeg) > 1e-4) {
    const r = cam.rollDeg * DEG2RAD;
    const cr = Math.cos(r);
    const sr = Math.sin(r);
    rightX = baseRightX * cr - baseUpX * sr;
    rightY = -baseUpY * sr;
    rightZ = baseRightZ * cr - baseUpZ * sr;
    upX = baseUpX * cr + baseRightX * sr;
    upY = baseUpY * cr;
    upZ = baseUpZ * cr + baseRightZ * sr;
  }
  const aspect = Math.max(1, width) / Math.max(1, height);
  const tanY = Math.tan(Math.max(1, Math.min(140, cam.fov)) * 0.5 * DEG2RAD);
  return { fwdX, fwdY, fwdZ, rightX, rightY, rightZ, upX, upY, upZ, tanY, aspect, width, height, offsetYFrac: cam.offsetYFrac ?? 0 };
}

function projectDir(dx: number, dy: number, dz: number, b: CamBasis): ScreenPt | null {
  const cd = dx * b.fwdX + dy * b.fwdY + dz * b.fwdZ;
  if (cd <= 0.02) return null;
  const cx = (dx * b.rightX + dy * b.rightY + dz * b.rightZ) / (cd * b.tanY * b.aspect);
  const cy = (dx * b.upX + dy * b.upY + dz * b.upZ) / (cd * b.tanY);
  if (cx < -2.6 || cx > 2.6 || cy < -2.6 || cy > 2.6) return null;
  return {
    x: (cx * 0.5 + 0.5) * b.width,
    y: (0.5 - cy * 0.5 - b.offsetYFrac) * b.height,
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

function buildBuildingSegments(picked: PickedTarget, eyeElevM: number, basis: CamBasis, shiftE = 0, shiftS = 0): Seg2D[] {
  const bld = picked.building;
  const ring = bld?.ringXZ;
  if (!bld || !ring || ring.length < 3) return [];

  // 중복 끝점 제거 (+ 현재 눈 이동 오프셋 반영)
  const pts: Array<readonly [number, number]> = [];
  for (let i = 0; i < ring.length; i++) {
    const p: readonly [number, number] = [ring[i][0] - shiftE, ring[i][1] - shiftS];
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
  const roofVis = eyeElevM > bld.topElevM - curvatureDropM(Math.hypot(cx, cz));

  const topScr = pts.map(([x, z]) => projectWorld(x, z, bld.topElevM, eyeElevM, basis));
  const botScr = pts.map(([x, z]) => projectWorld(x, z, bld.baseElevM, eyeElevM, basis));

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

function buildTerrainSegments(picked: PickedTarget, eyeElevM: number, basis: CamBasis, shiftE = 0, shiftS = 0): Seg2D[] {
  const ridge = picked.ridgePts;
  if (!ridge || ridge.length < 2) return [];
  const projected = ridge.map((p) => ({
    pt: p.eastM != null && p.southM != null && p.elevM != null
      ? projectWorld(p.eastM - shiftE, p.southM - shiftS, p.elevM, eyeElevM, basis)
      : projectAzEl(p.azDeg, p.elDeg, basis),
    t: p.t,
  }));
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

function buildGroundRipplePaths(
  gx: number,
  gz: number,
  groundElevM: number,
  eyeElevM: number,
  distM: number,
  phase: number,
  basis: CamBasis,
): Array<{ d: string; opacity: number }> {
  const maxR = Math.max(8, Math.min(260, distM * 0.036));
  const rings: Array<{ d: string; opacity: number }> = [];
  const N = 32;
  for (const offset of [0, 0.5]) {
    const p = (phase + offset) % 1;
    const r = maxR * (0.12 + 0.88 * p);
    const opacity = Math.pow(Math.max(0, 1 - p), 1.35);
    if (opacity < 0.03) continue;
    let d = '';
    let valid = 0;
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      const pt = projectWorld(gx + Math.cos(a) * r, gz + Math.sin(a) * r, groundElevM, eyeElevM, basis);
      if (!pt) continue;
      d += `${valid === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`;
      valid++;
    }
    if (valid >= 8) rings.push({ d: `${d}Z`, opacity });
  }
  return rings;
}

export const PickedOutlineOverlay: React.FC<Props> = React.memo(({ picked, width, height, cam, tone = 'selected', quickActions = null }) => {
  const isPreview = tone === 'preview';
  const [ripplePhase, setRipplePhase] = useState(0);
  const [dismissedTarget, setDismissedTarget] = useState<PickedTarget | null>(null);

  // 우클릭 프리뷰일 때만 바닥 파동 애니메이션 실행
  useEffect(() => {
    if (!isPreview || !picked) return undefined;
    let rafId = 0;
    const start = performance.now();
    const PERIOD_MS = 1800;
    const tick = (now: number) => {
      setRipplePhase(((now - start) % PERIOD_MS) / PERIOD_MS);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPreview, picked]);

  const basis = useMemo(
    () => (picked && width > 0 && height > 0 ? buildBasis(cam, width, height) : null),
    [picked, width, height, cam.az, cam.el, cam.fov, cam.offsetYFrac, cam.rollDeg],
  );

  const liveEyeElevM = cam.eyeElevM ?? picked?.eyeElevM ?? 0;
  const shiftE = cam.eyeShiftE ?? 0;
  const shiftS = cam.eyeShiftS ?? 0;

  const segs = useMemo(() => {
    if (!picked || !basis) return [];
    return picked.kind === 'building'
      ? buildBuildingSegments(picked, liveEyeElevM, basis, shiftE, shiftS)
      : buildTerrainSegments(picked, liveEyeElevM, basis, shiftE, shiftS);
  }, [picked, basis, liveEyeElevM, shiftE, shiftS]);

  const verticalGuide = useMemo(() => {
    if (!picked || !basis) return null;
    const bld = picked.kind === 'building' ? picked.building : undefined;
    const gx = (bld ? bld.hitPoint.eastM : picked.eastM) - shiftE;
    const gz = (bld ? bld.hitPoint.southM : picked.southM) - shiftS;
    const groundElevM = bld ? bld.baseElevM : picked.elevM;
    const curDistM = Math.hypot(gx, gz);
    const defaultTopElevM = bld
      ? bld.topElevM + Math.max(12, bld.heightM * 0.35)
      : picked.elevM + Math.max(22, Math.min(350, curDistM * 0.065));
    const aboveGroundM = liveEyeElevM - groundElevM;
    const beamTopElevM = aboveGroundM > 0.5
      ? Math.max(defaultTopElevM, liveEyeElevM + Math.max(15, aboveGroundM * 0.15))
      : defaultTopElevM;
    const basePt = projectWorld(gx, gz, groundElevM, liveEyeElevM, basis);
    const topPt = projectWorld(gx, gz, beamTopElevM, liveEyeElevM, basis);
    const eyeLevelPt = aboveGroundM > 0.5
      ? projectWorld(gx, gz, liveEyeElevM, liveEyeElevM, basis)
      : null;
    return { gx, gz, groundElevM, basePt, topPt, eyeLevelPt };
  }, [picked, basis, liveEyeElevM, shiftE, shiftS]);

  const previewRings = useMemo(() => {
    if (!isPreview || !picked || !basis || !verticalGuide) return [];
    return buildGroundRipplePaths(
      verticalGuide.gx,
      verticalGuide.gz,
      verticalGuide.groundElevM,
      liveEyeElevM,
      picked.distM,
      ripplePhase,
      basis,
    );
  }, [isPreview, picked, basis, verticalGuide, liveEyeElevM, ripplePhase]);

  if (segs.length === 0 && !verticalGuide) return null;

  const isTerrain = picked?.kind === 'terrain';
  const glowColor = isPreview ? '#10B981' : '#38BDF8';
  const coreColor = isPreview ? '#6EE7B7' : '#7DD3FC';
  const glowW = isTerrain ? 7.5 : 6;
  const coreW = isTerrain ? 2.4 : 2.1;

  const quickPos = useMemo(() => {
    if (!quickActions || dismissedTarget === picked || isPreview || !verticalGuide || width <= 0 || height <= 0) return null;
    const anchor = verticalGuide.basePt ?? verticalGuide.topPt;
    if (!anchor) return null;
    const POP_W = 220;
    const POP_H = 38;
    const topMin = (quickActions.topInset ?? 0) + 12;
    const bottomMax = Math.max(topMin + POP_H, height - (quickActions.bottomInset ?? 0) - POP_H - 12);
    const rawX = anchor.x - POP_W * 0.5;
    // 객체 바로 위에 배치하되, 상단 여백이 부족하면 객체 아래로 배치
    const aboveY = anchor.y - POP_H - 18;
    const belowY = anchor.y + 18;
    const rawY = aboveY >= topMin ? aboveY : belowY;
    return {
      left: Math.max(12, Math.min(width - POP_W - 12, rawX)),
      top: Math.max(topMin, Math.min(bottomMax, rawY)),
      width: POP_W,
    };
  }, [quickActions, isPreview, verticalGuide, width, height]);

  return (
    <View style={StyleSheet.absoluteFillObject} pointerEvents="box-none">
      <View style={StyleSheet.absoluteFillObject} pointerEvents="none">
        <Svg width={width} height={height} style={StyleSheet.absoluteFillObject}>
        {/* 1) 우클릭 프리뷰: 바닥면 3D 파동 */}
        {previewRings.map((ring, idx) => (
          <React.Fragment key={`rp${idx}`}>
            <Path
              d={ring.d}
              fill="none"
              stroke={glowColor}
              strokeWidth={5}
              strokeOpacity={0.32 * ring.opacity}
            />
            <Path
              d={ring.d}
              fill="none"
              stroke={coreColor}
              strokeWidth={1.8}
              strokeOpacity={0.92 * ring.opacity}
            />
          </React.Fragment>
        ))}

        {/* 2) 선택/프리뷰 공통: 수직 상승 점선 + 바닥 점 + 내 고도 동일 높이 점 */}
        {verticalGuide && (
          <>
            {verticalGuide.basePt && verticalGuide.topPt && (
              <>
                <Line
                  x1={verticalGuide.basePt.x}
                  y1={verticalGuide.basePt.y}
                  x2={verticalGuide.topPt.x}
                  y2={verticalGuide.topPt.y}
                  stroke={glowColor}
                  strokeWidth={5}
                  strokeOpacity={0.28}
                  strokeDasharray="6 5"
                  strokeLinecap="round"
                />
                <Line
                  x1={verticalGuide.basePt.x}
                  y1={verticalGuide.basePt.y}
                  x2={verticalGuide.topPt.x}
                  y2={verticalGuide.topPt.y}
                  stroke={coreColor}
                  strokeWidth={1.9}
                  strokeOpacity={0.95}
                  strokeDasharray="6 5"
                  strokeLinecap="round"
                />
              </>
            )}
            {verticalGuide.basePt && (
              <>
                <Circle cx={verticalGuide.basePt.x} cy={verticalGuide.basePt.y} r={6.5} fill={glowColor} fillOpacity={0.3} />
                <Circle cx={verticalGuide.basePt.x} cy={verticalGuide.basePt.y} r={3} fill={coreColor} fillOpacity={0.98} />
              </>
            )}
            {verticalGuide.eyeLevelPt && (
              <>
                <Circle cx={verticalGuide.eyeLevelPt.x} cy={verticalGuide.eyeLevelPt.y} r={8} fill={glowColor} fillOpacity={0.28} />
                <Circle
                  cx={verticalGuide.eyeLevelPt.x}
                  cy={verticalGuide.eyeLevelPt.y}
                  r={4.2}
                  fill="#FFFFFF"
                  fillOpacity={0.98}
                  stroke={glowColor}
                  strokeWidth={1.8}
                />
              </>
            )}
          </>
        )}

        {/* 3) 선택/프리뷰 객체 외곽 테두리 띠 */}
        {segs.map((s, idx) => (
          <Line
            key={`g${idx}`}
            x1={s.x1}
            y1={s.y1}
            x2={s.x2}
            y2={s.y2}
            stroke={glowColor}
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
            stroke={coreColor}
            strokeWidth={coreW}
            strokeOpacity={0.95 * s.opacity}
            strokeLinecap="round"
          />
        ))}
        </Svg>
      </View>

      {/* 4) 선택 객체 근처 빠른 액션 팝업 (이동하기 / 상세보기) */}
      {quickActions && quickPos && (
        <View
          style={[
            popupStyles.wrap,
            { left: quickPos.left, top: quickPos.top, width: quickPos.width },
          ]}
        >
          <TouchableOpacity
            activeOpacity={0.75}
            style={popupStyles.btn}
            onPress={() => { setDismissedTarget(picked); quickActions.onMove(); }}
          >
            <Navigation size={13} color="#7DD3FC" />
            <Text style={popupStyles.btnText} numberOfLines={1}>{quickActions.moveLabel}</Text>
          </TouchableOpacity>
          <View style={popupStyles.divider} />
          <TouchableOpacity
            activeOpacity={0.75}
            style={popupStyles.btn}
            onPress={quickActions.onDetail}
          >
            <Info size={13} color="#E2E8F0" />
            <Text style={popupStyles.btnText} numberOfLines={1}>{quickActions.detailLabel}</Text>
          </TouchableOpacity>
          <View style={popupStyles.divider} />
          <TouchableOpacity
            activeOpacity={0.75}
            style={popupStyles.closeBtn}
            onPress={quickActions.onClear}
            hitSlop={{ top: 6, bottom: 6, left: 4, right: 6 }}
          >
            <X size={14} color="#94A3B8" />
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
});
PickedOutlineOverlay.displayName = 'PickedOutlineOverlay';

const popupStyles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    height: 38,
    borderRadius: 19,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.86)',
    borderWidth: 1,
    borderColor: 'rgba(125, 211, 252, 0.45)',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
    overflow: 'hidden',
  },
  btn: {
    flex: 1,
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 8,
  },
  btnText: {
    color: '#F1F5F9',
    fontSize: 12,
    fontWeight: '600',
  },
  divider: {
    width: 1,
    height: 18,
    backgroundColor: 'rgba(148, 163, 184, 0.32)',
  },
  closeBtn: {
    width: 34,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
