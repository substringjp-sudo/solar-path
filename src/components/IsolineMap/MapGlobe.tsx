import React, { useEffect, useState, useRef, useMemo, useCallback, useImperativeHandle, useId } from 'react';
import { Platform, StyleSheet, View, PanResponder } from 'react-native';
import { useAppActive } from '../../hooks/useAppActive';
import Svg, { Circle, Path, G, Defs, RadialGradient, LinearGradient, Stop, Text as SvgText, TSpan, Rect, ClipPath } from 'react-native-svg';
import * as d3 from 'd3-geo';
import { WORLD_LAND } from '../../utils/terrain/worldLand';
import { EarthGlobeGL } from './EarthGlobeGL';
import { useCelestialStore } from '../../store/useCelestialStore';
import { kpAt } from '../../utils/astronomy/auroraModel';
import { L3 } from '../../utils/ui/i18n';
import { IsochronePoint, getSubsolarPoint, getTerminatorSegments, getSublunarPoint, getMoonPhase } from '../../utils/astronomy/celestial';
import { subscribeScrubTime } from '../../utils/time/liveClock';
import { RadarFrame, windArrow } from '../../utils/weather/cloudRadar';
import type { CloudPathData } from '../../utils/weather/weather'; import { dataColor } from '../../theme/tokens';
import {
  joinOnSphere,
  makeProjection,
  geoPathFor,
  pickTerminatorMainLabelPt,
  buildSubTerminatorPaths,
  computeSpaceBodies,
  computeSpaceAtmosphere,
  computeOrbitalSunrise,
} from './globeGeometry';

interface MapGlobeProps {
  subsolar: IsochronePoint;
  terminator: { sunrise: IsochronePoint[][]; sunset: IsochronePoint[][] };
  allTerminators?: Array<{ time: Date; sunrise: IsochronePoint[][]; sunset: IsochronePoint[][] }>;
  lat?: number;
  lon?: number;
  hasLocation?: boolean;
  theme: any;
  isActive?: boolean;
  /** 그릴 칸의 크기(px). 지도 카드와 같은 크기여야 지도와 축척이 맞습니다. */
  width: number;
  height: number;
  /** 처음 볼 곳 — 지도에서 넘어왔으면 지도가 보던 한가운데입니다. */
  initialCenter: { latitude: number; longitude: number };
  /** 처음 반지름(px) — 지도에서 넘어왔으면 지도와 같은 축척(`globeRadiusForDelta`). */
  initialRadius: number;
  minRadius: number;
  maxRadius: number;
  /** 손을 뗄 때마다 지금 보는 한가운데와 반지름을 알립니다(지도로 돌아갈지 여기서 정합니다). */
  onViewChange?: (v: { latitude: number; longitude: number; radius: number; zoomedIn: boolean }) => void;
  /** 구름 레이더 — 평면 지도와 **같은 칸**을 구 위에 씌웁니다(§120). */
  radar?: RadarFrame | null; cloudRing?: CloudPathData[] | null; cloudRingCenter?: { lat: number; lon: number } | null;
  selectedDate?: Date;
  /** 특정 위치 롱프레스 시 해당 위경도 전달 */
  onSelectLocation?: (coord: { latitude: number; longitude: number }) => void;
  /** 길게 눌러 고른(아직 확인 전) 자리 — 핀으로 보입니다. */
  pickPin?: { latitude: number; longitude: number } | null;
  /** 달 직하점(`getSublunarPoint`) — 있으면 달을 그 자리에 위상 모양으로 그립니다. */
  sublunar?: IsochronePoint | null;
  /** 달 밝은 부분 비율 0~1(`getMoonPhase`). */
  moonFraction?: number;
  /**
   * 보이는가. false 면 손잡이(`setView`)로 받은 축척·한가운데를 **기억만** 하고 다시 그리지 않습니다 —
   * 지도 단계에서 미리 띄워 둔 구가 프레임마다 육지 경로를 풀지 않게. true 가 되는 순간 기억한 값으로 한 번 그립니다.
   */
  visible?: boolean;
  /**
   * 손을 받는가 — 기본은 `visible`. 지도 단계에서는 구가 안 보여도(타일만 보일 때) 손을 받아, 끌기·길게 누르기를
   * 형태 0(타일과 같은 메르카토르)로 풀고 부모가 밑의 지도를 옮깁니다. 네이티브 지도가 손가락을 가져가면 두 손가락
   * 줌이 하늘 탭에 닿지 않는 기기가 있었습니다(§154).
   */
  interactive?: boolean;
  /** 처음 형태 — 0 = 타일과 같은 메르카토르, 1 = 정사영 구(§153). */
  initialMorph?: number;
  onViewChanging?: (v: { latitude: number; longitude: number; radius: number }) => void;
  onGlobeReadyChange?: (ready: boolean) => void;
}

/** `joinOnSphere` — `globeGeometry.ts`로 추출. */

/**
 * 부모가 리렌더 없이 구를 움직입니다 — 하늘 탭의 줌이 손가락 이벤트마다 반지름(지도와 같은
 * 축척)과 한가운데를 넘깁니다. 구 안의 손짓처럼 한 프레임에 한 번으로 모아 그립니다.
 */
export interface MapGlobeHandle {
  setView: (v: { radius?: number; center?: { latitude: number; longitude: number }; morph?: number; fovZoom?: number }) => void;
  stopMotion?: () => void;
}

export const MapGlobe = React.memo(React.forwardRef<MapGlobeHandle, MapGlobeProps>(({
  subsolar: subsolarProp,
  terminator: terminatorProp,
  allTerminators = [],
  lat,
  lon,
  hasLocation = false,
  theme,
  isActive = true,
  width,
  height,
  initialCenter,
  initialRadius,
  minRadius,
  maxRadius,
  onViewChange,
  radar = null, cloudRing = null, cloudRingCenter = null,
  selectedDate: selectedDateProp,
  onSelectLocation,
  pickPin = null,
  sublunar: sublunarProp = null,
  moonFraction: moonFractionProp = 0.5,
  visible = true,
  interactive,
  initialMorph = 1, onViewChanging, onGlobeReadyChange,
}, ref) => {
  // 2026-11-18 시간 막대를 끄는 동안에도 해·달·밤 경계가 따라 움직이게(사용자 요청). 막대는 손을 뗄 때만
  // 시각을 커밋하므로(createIdleCommit) 그동안은 emitScrubTime 의 시각으로 직접 셉니다. 분이 바뀔 때만,
  // 한 프레임에 한 번. 커밋된 시각(부모 props)이 바뀌면 그쪽으로 돌아갑니다.
  const [scrubMin, setScrubMin] = useState<number | null>(null);
  useEffect(() => { setScrubMin(null); }, [subsolarProp]);
  useEffect(() => {
    if (!isActive) return;
    let raf: number | null = null;
    let want: number | null = null;
    const unsub = subscribeScrubTime((ms) => {
      want = Math.floor(ms / 60000);
      if (raf == null) raf = requestAnimationFrame(() => { raf = null; if (want != null) setScrubMin(want); });
    });
    return () => { unsub(); if (raf != null) cancelAnimationFrame(raf); };
  }, [isActive]);
  const scrubLive = useMemo(() => {
    if (scrubMin == null) return null;
    const d = new Date(scrubMin * 60000);
    return { date: d, subsolar: getSubsolarPoint(d), terminator: getTerminatorSegments(d), sublunar: getSublunarPoint(d), moonFraction: getMoonPhase(d).fraction };
  }, [scrubMin]);
  const subsolar = scrubLive?.subsolar ?? subsolarProp;
  const terminator = scrubLive?.terminator ?? terminatorProp;
  const sublunar = scrubLive?.sublunar ?? sublunarProp;
  const moonFraction = scrubLive?.moonFraction ?? moonFractionProp;
  const selectedDate = scrubLive?.date ?? selectedDateProp;

  const W = Math.max(1, width);
  const H = Math.max(1, height);
  const CX = W / 2;
  const CY = H / 2;
  const sunOutsideClipId = `spaceSunOutsideEarth_${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const onGlobeReadyChangeRef = useRef(onGlobeReadyChange);
  onGlobeReadyChangeRef.current = onGlobeReadyChange;
  const handleGlGlobeReady = useCallback((r: boolean) => {
    setGlGlobeReady(r);
    onGlobeReadyChangeRef.current?.(r);
  }, []);

  const clampR = (r: number) => Math.max(minRadius, Math.min(maxRadius, r));
  const [scale, setScale] = useState(() => clampR(initialRadius));
  const [fovZoom, setFovZoom] = useState(1); const RADIUS = scale * fovZoom;
  const clampMorph = (m: number) => (m <= 0.001 ? 0 : m >= 0.999 ? 1 : m);
  const [morph, setMorph] = useState(() => clampMorph(initialMorph));

  const [isInteracting, setIsInteracting] = useState(false);

  // d3 의 rotate 는 [-경도, -위도] 가 화면 한가운데로 옵니다.
  const [rotate, setRotate] = useState<[number, number]>(
    [-initialCenter.longitude, -Math.max(-89, Math.min(89, initialCenter.latitude))],
  );
  const mapData = WORLD_LAND;

  // ⚠ PanResponder 는 한 번만 만듭니다. 그 안에서 props·상태를 직접 읽으면
  //   **처음 그린 때의 값**에 묶입니다(탭이 비활성일 때 떠 있던 구는 영영
  //   손을 안 받았습니다). 모두 ref 로 읽습니다.
  const appActive = useAppActive();
  const live = useRef({ rotate, scale, fovZoom, morph, isActive, onViewChange, onViewChanging, minRadius, maxRadius, onSelectLocation, visible,
    /** 구 자신의 손짓·관성이 움직이는 중 — 그동안 부모의 `setView` 는 형태만 받습니다(한 프레임 늦은 자리로 되돌려 떨지 않게). */
    selfDriving: false });
  live.current.isActive = isActive && appActive && (interactive ?? visible);
  live.current.visible = visible;
  /** 숨은 동안 손잡이로 받은 값이 아직 그려지지 않았는가 — 그동안은 상태로 live 를 덮어쓰지 않습니다. */
  const hiddenDirty = useRef(false);
  live.current.onViewChange = onViewChange;
  live.current.onViewChanging = onViewChanging;
  live.current.minRadius = minRadius;
  live.current.maxRadius = maxRadius;
  live.current.onSelectLocation = onSelectLocation;

  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartLocRef = useRef<{ x: number; y: number } | null>(null);

  const clearLongPress = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchStartLocRef.current = null;
  };

  // 손가락 움직임마다 상태를 바꾸면 한 프레임에 여러 번 육지 경로를 다시
  // 풉니다. 한 프레임에 한 번으로 모읍니다.
  const frame = useRef<number | null>(null);
  /**
   * 하늘 탭의 줌이 손잡이로 구를 움직이는 동안(손가락은 하늘 탭 것이라 `isInteracting` 이 false)에도
   * 24 시간 등시선 48 줄과 이름표를 프레임마다 다시 풀어 버벅였습니다. 손잡이로 움직이는 동안은
   * 그것들을 빼고, 마지막 움직임 뒤 0.2 초가 지나면 한 번 그립니다.
   */
  const [settled, setSettled] = useState(true);
  const movingRef = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = () => {
    frame.current = null;
    hiddenDirty.current = false;
    if (movingRef.current) setSettled(false);
    setRotate(live.current.rotate);
    setScale(live.current.scale); setFovZoom(live.current.fovZoom); setMorph(live.current.morph);
    if (live.current.selfDriving) notifyChanging();
  };
  const schedule = () => {
    if (!live.current.visible) { hiddenDirty.current = true; if (live.current.selfDriving) notifyChanging(); return; }
    if (frame.current !== null) return;
    frame.current = typeof requestAnimationFrame === 'function'
      ? requestAnimationFrame(flush)
      : (setTimeout(flush, 16) as unknown as number);
  };
  useEffect(() => () => {
    if (frame.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame.current);
    if (settleTimer.current) clearTimeout(settleTimer.current);
    if (inertiaFrame.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(inertiaFrame.current);
  }, []);
  // 숨었다가 보이는 순간, 숨은 동안 받은 축척·한가운데로 곧바로 그립니다(한 프레임 늦으면 옛 자리가 번쩍임).
  useEffect(() => {
    if (visible && hiddenDirty.current) flush();
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({
    setView: ({ radius, center, morph: m, fovZoom: fz }) => {
      if (m !== undefined && Number.isFinite(m)) live.current.morph = clampMorph(m);
      if (fz !== undefined && Number.isFinite(fz)) live.current.fovZoom = Math.max(0.5, Math.min(3.0, fz));
      if (!live.current.selfDriving && radius !== undefined && Number.isFinite(radius)) {
        live.current.scale = Math.max(live.current.minRadius, Math.min(live.current.maxRadius, radius));
      }
      if (center && (!live.current.selfDriving || initialPinchDist.current !== null)) {
        live.current.rotate = [-center.longitude, -Math.max(-89, Math.min(89, center.latitude))];
      }
      if (live.current.visible) {
        movingRef.current = true;
        if (settleTimer.current) clearTimeout(settleTimer.current);
        settleTimer.current = setTimeout(() => {
          settleTimer.current = null;
          movingRef.current = false;
          setSettled(true);
        }, 200);
      }
      schedule();
    },
    stopMotion: () => {
      live.current.selfDriving = false;
      setIsInteracting(false);
      stopInertia();
      dragSamples.current = [];
    },
  }), []);

  const startRotate = useRef<[number, number]>([0, 0]);
  const startX = useRef(0);
  const startY = useRef(0);

  const initialPinchDist = useRef<number | null>(null);
  const initialScaleRef = useRef<number>(scale);
  /** 이번 손짓을 시작할 때의 반지름 — 손을 뗄 때 확대했는지 가립니다. */
  const gestureStartScale = useRef<number>(scale);

  const getTouchDistance = (touches: any[]) => {
    const [t1, t2] = touches;
    if (!t1 || !t2) return 0;
    const dx = t1.pageX - t2.pageX;
    const dy = t1.pageY - t2.pageY;
    return Math.sqrt(dx * dx + dy * dy);
  };

  const invertScreenCoord = (px: number, py: number): [number, number] | null => {
    const proj = makeProjection(live.current.morph, live.current.rotate, live.current.scale, CX, CY);
    const inv = proj.invert ? proj.invert([px, py]) : null;
    if (!inv || isNaN(inv[0]) || isNaN(inv[1])) return null;
    const dist = d3.geoDistance(inv, [-live.current.rotate[0], -live.current.rotate[1]]);
    if (dist > Math.PI / 2) return null;
    return inv;
  };

  const centerOf = () => {
    const [l, p] = live.current.rotate;
    return { latitude: -p, longitude: ((-l + 180) % 360 + 360) % 360 - 180 };
  };
  /** 손짓·관성이 한 걸음 움직일 때마다 부모에게 알립니다. */
  const notifyChanging = () => {
    live.current.onViewChanging?.({ ...centerOf(), radius: live.current.scale });
  };
  const finishView = () => {
    live.current.selfDriving = false;
    setIsInteracting(false);
    if (frame.current !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame.current);
      flush();
    }
    live.current.onViewChange?.({ ...centerOf(), radius: live.current.scale,
      zoomedIn: live.current.scale > gestureStartScale.current * 1.001 });
  };

  /**
   * 끌기 관성(§153) — 손을 떼도 손가락 속도로 구가 조금 더 돌다가 멎습니다. 예전에는 손을 떼는 자리에서
   * 툭 멈췄습니다. 속도는 마지막 0.1 초의 끌기 표본에서, 감속은 지수(τ).
   */
  const INERTIA_TAU_S = 0.35;
  const dragSamples = useRef<Array<{ t: number; l: number; p: number }>>([]);
  const inertiaFrame = useRef<number | null>(null);
  const stopInertia = () => {
    if (inertiaFrame.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(inertiaFrame.current);
    inertiaFrame.current = null;
  };
  useEffect(() => {
    if (!isActive || !visible || !appActive) {
      live.current.selfDriving = false;
      setIsInteracting(false);
      stopInertia();
      if (frame.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
    }
  }, [isActive, visible, appActive]);
  const pushSample = () => {
    const now = Date.now();
    const arr = dragSamples.current;
    arr.push({ t: now, l: live.current.rotate[0], p: live.current.rotate[1] });
    while (arr.length > 2 && now - arr[0].t > 100) arr.shift();
  };
  const startInertia = (): boolean => {
    const arr = dragSamples.current;
    dragSamples.current = [];
    if (arr.length < 2 || typeof requestAnimationFrame !== 'function') return false;
    const a = arr[0], b = arr[arr.length - 1];
    const dt = (b.t - a.t) / 1000;
    if (dt < 0.016 || Date.now() - b.t > 80) return false;
    let vl = (b.l - a.l) / dt, vp = (b.p - a.p) / dt;   // °/s
    // 화면에서 초당 몇 px 인가 — 느리면 관성 없이 멈춥니다.
    const pxPerDeg = live.current.scale * Math.PI / 180;
    const cosPhi = Math.max(0.2, Math.cos(b.p * Math.PI / 180));
    const speedPx = Math.hypot(vl * cosPhi, vp) * pxPerDeg;
    if (speedPx < 120) return false;
    const maxPx = 4000;
    if (speedPx > maxPx) { vl *= maxPx / speedPx; vp *= maxPx / speedPx; }
    let last = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const step = () => {
      if (!live.current.isActive || !live.current.visible) {
        inertiaFrame.current = null;
        live.current.selfDriving = false;
        setIsInteracting(false);
        return;
      }
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const h = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      const decay = Math.exp(-h / INERTIA_TAU_S);
      // 이 구간의 이동 = v·τ·(1 − e^(−h/τ)) — 프레임 길이가 들쭉날쭉해도 같은 궤적.
      const [l0, p0] = live.current.rotate;
      live.current.rotate = [l0 + vl * INERTIA_TAU_S * (1 - decay), Math.max(-89, Math.min(89, p0 + vp * INERTIA_TAU_S * (1 - decay)))];
      vl *= decay; vp *= decay;
      schedule();
      if (Math.hypot(vl * cosPhi, vp) * pxPerDeg < 6) {
        inertiaFrame.current = null;
        finishView();
        return;
      }
      inertiaFrame.current = requestAnimationFrame(step);
    };
    inertiaFrame.current = requestAnimationFrame(step);
    return true;
  };

  const endGesture = () => {
    clearLongPress();
    useCelestialStore.getState().setGestureBlocked(false);
    const wasPinch = initialPinchDist.current !== null;
    initialPinchDist.current = null;
    if (!live.current.isActive) {
      live.current.selfDriving = false;
      setIsInteracting(false);
      dragSamples.current = [];
      return;
    }
    if (!wasPinch && startInertia()) return;
    dragSamples.current = [];
    finishView();
  };

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => !!live.current.isActive,
      onMoveShouldSetPanResponder: () => !!live.current.isActive,
      // 바깥(탭 넘기기 등)이 손을 빼앗지 못하게 합니다. 단 두 번째 손가락이 닿으면 하늘 탭의 줌에 넘깁니다(§154) —
      // 구가 두 손가락을 쥐고 있으면 구 반지름으로만 줌해 지도·지상까지 내려가지 못했습니다.
      onPanResponderTerminationRequest: (evt) => !live.current.isActive || (evt.nativeEvent.touches?.length ?? 0) >= 2,
      onPanResponderGrant: (evt) => {
        useCelestialStore.getState().setGestureBlocked(true);
        setIsInteracting(true);
        stopInertia();
        dragSamples.current = [];
        live.current.selfDriving = true;
        gestureStartScale.current = live.current.scale;
        const touches = evt.nativeEvent.touches;
        if (touches && touches.length >= 2) {
          clearLongPress();
          initialPinchDist.current = getTouchDistance(touches);
          initialScaleRef.current = live.current.scale;
        } else {
          startX.current = evt.nativeEvent.pageX;
          startY.current = evt.nativeEvent.pageY;
          startRotate.current = [...live.current.rotate];
          initialPinchDist.current = null;

          const locX = evt.nativeEvent.locationX;
          const locY = evt.nativeEvent.locationY;
          touchStartLocRef.current = { x: locX, y: locY };
          if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
          longPressTimerRef.current = setTimeout(() => {
            if (touchStartLocRef.current && live.current.onSelectLocation) {
              const inverted = invertScreenCoord(locX, locY);
              if (inverted) {
                live.current.onSelectLocation({ longitude: inverted[0], latitude: inverted[1] });
              }
            }
          }, 600);
        }
      },
      onPanResponderMove: (evt, gestureState) => {
        if (!live.current.isActive) return;
        const touches = evt.nativeEvent.touches;
        if (touches && touches.length >= 2) {
          clearLongPress();
          if (initialPinchDist.current === null) {
            initialPinchDist.current = getTouchDistance(touches);
            initialScaleRef.current = live.current.scale;
            return;
          }
          const currentDist = getTouchDistance(touches);
          if (currentDist > 0 && initialPinchDist.current > 0) {
            const ratio = currentDist / initialPinchDist.current;
            live.current.scale = Math.max(live.current.minRadius,
              Math.min(live.current.maxRadius, initialScaleRef.current * ratio));
            schedule();
          }
        } else {
          if (initialPinchDist.current !== null) {
            // 두 손가락에서 한 손가락으로 — 여기서 끌기를 새로 시작합니다.
            startX.current = evt.nativeEvent.pageX;
            startY.current = evt.nativeEvent.pageY;
            startRotate.current = [...live.current.rotate];
            initialPinchDist.current = null;
            dragSamples.current = [];
            clearLongPress();
            return;
          }
          const dx = evt.nativeEvent.pageX - startX.current;
          const dy = evt.nativeEvent.pageY - startY.current;
          if (Math.hypot(dx, dy) > 7) {
            clearLongPress();
          }
          // ⚠ 예전에는 0.28°/px 로 고정이라, 확대하면 땅이 손가락보다 몇 배
          //   빨리 달아났습니다. 한가운데에서 1px = 1/R 라디안이므로 이렇게
          //   두면 손가락 밑의 땅이 손가락을 따라옵니다.
          //   가로는 한가운데 위도의 cos 로 나눕니다 — 경도 1° 가 그 위도에서는
          //   cosφ 만큼 짧은 땅이라, 안 나누면 서울에서 손가락의 79% 만 따라왔습니다.
          const k = 180 / (Math.PI * live.current.scale);
          const cosPhi = Math.max(0.2, Math.cos(startRotate.current[1] * Math.PI / 180));
          const nextLambda = startRotate.current[0] + dx * k / cosPhi;
          const nextPhi = Math.max(-89, Math.min(89, startRotate.current[1] - dy * k));
          live.current.rotate = [nextLambda, nextPhi];
          pushSample();
          schedule();
        }
      },
      onPanResponderRelease: endGesture,
      // 빼앗겼을 때는 관성 없이 멈춥니다(두 손가락 줌으로 넘어가는 중).
      onPanResponderTerminate: () => { dragSamples.current = []; endGesture(); },
    })
  ).current;

  const canvasWrapperRef = useRef<any>(null);
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return undefined;

    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let zoomBurstActive = false;
    const scheduleFinish = () => {
      if (settleTimer) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => {
        settleTimer = null;
        zoomBurstActive = false;
        if (live.current.selfDriving) finishView();
      }, 160);
    };

    const applyGlobeZoom = (factor: number) => {
      if (!live.current.isActive) return;
      stopInertia();
      dragSamples.current = [];
      if (!zoomBurstActive) {
        zoomBurstActive = true;
        gestureStartScale.current = live.current.scale;
      }
      live.current.selfDriving = true;
      setIsInteracting(true);
      live.current.scale = Math.max(
        live.current.minRadius,
        Math.min(live.current.maxRadius, live.current.scale * factor),
      );
      schedule();
      scheduleFinish();
    };

    const applyGlobeRotate = (dLambda: number, dPhi: number) => {
      if (!live.current.isActive) return;
      stopInertia();
      dragSamples.current = [];
      if (!zoomBurstActive) {
        gestureStartScale.current = live.current.scale;
      }
      live.current.selfDriving = true;
      setIsInteracting(true);
      const [l0, p0] = live.current.rotate;
      live.current.rotate = [l0 + dLambda, Math.max(-89, Math.min(89, p0 + dPhi))];
      schedule();
      scheduleFinish();
    };

    const getNode = () => canvasWrapperRef.current as HTMLElement | null;
    const onPointerDown = (e: PointerEvent) => {
      const el = getNode();
      if (el && live.current.isActive && el.contains(e.target as Node) && el.style) {
        el.style.cursor = 'grabbing';
      }
    };
    const onPointerUp = () => {
      const el = getNode();
      if (el?.style) el.style.cursor = 'grab';
    };

    const onWheel = (e: WheelEvent) => {
      if (!live.current.isActive) return;
      const el = getNode();
      if (el && !el.contains(e.target as Node)) return;
      e.preventDefault();
      if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const dir = e.deltaY > 0 ? -1 : 1;
        window.dispatchEvent(new CustomEvent('forescape:time-scrub', { detail: { deltaMinutes: dir * 10 } }));
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        const pinchStep = Math.max(-2.5, Math.min(2.5, -e.deltaY / 35));
        if (Math.abs(pinchStep) > 0.005) applyGlobeZoom(Math.pow(1.12, pinchStep));
        return;
      }
      const step = -Math.sign(e.deltaY) * Math.min(2, Math.max(0.35, Math.abs(e.deltaY) / 120));
      applyGlobeZoom(Math.pow(1.14, step));
    };

    let lastGestureScale = 1;
    const onGestureStart = (e: Event) => {
      if (!live.current.isActive) return;
      e.preventDefault();
      const s = (e as { scale?: number }).scale;
      lastGestureScale = typeof s === 'number' && s > 0 ? s : 1;
    };
    const onGestureChange = (e: Event) => {
      if (!live.current.isActive) return;
      e.preventDefault();
      const s = (e as { scale?: number }).scale;
      if (typeof s !== 'number' || s <= 0) return;
      const ratio = s / (lastGestureScale || 1);
      lastGestureScale = s;
      if (Math.abs(ratio - 1) > 0.002) applyGlobeZoom(ratio);
    };
    const onGestureEnd = (e: Event) => {
      if (!live.current.isActive) return;
      e.preventDefault();
      lastGestureScale = 1;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!live.current.isActive) return;
      const k = e.key;
      const code = e.code;
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        if (k === '=' || k === '+' || code === 'Equal' || code === 'NumpadAdd') {
          e.preventDefault();
          applyGlobeZoom(1.18);
          return;
        }
        if (k === '-' || k === '_' || code === 'Minus' || code === 'NumpadSubtract') {
          e.preventDefault();
          applyGlobeZoom(1 / 1.18);
          return;
        }
        if (k === '0' || code === 'Digit0' || code === 'Numpad0') {
          e.preventDefault();
          const targetR = Math.max(live.current.minRadius, Math.min(live.current.maxRadius, Math.min(W, H) * 0.36));
          applyGlobeZoom(targetR / Math.max(1, live.current.scale));
          return;
        }
        return;
      }
      if (e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const mult = e.shiftKey ? 2.5 : 1;
      const stepDeg = Math.max(0.4, Math.min(14, (45 * 180) / (Math.PI * Math.max(40, live.current.scale)))) * mult;
      const cosPhi = Math.max(0.2, Math.cos(live.current.rotate[1] * Math.PI / 180));
      if (k === 'ArrowLeft' || k === 'a' || k === 'A') {
        e.preventDefault();
        applyGlobeRotate(stepDeg / cosPhi, 0);
      } else if (k === 'ArrowRight' || k === 'd' || k === 'D') {
        e.preventDefault();
        applyGlobeRotate(-stepDeg / cosPhi, 0);
      } else if (k === 'ArrowUp' || k === 'w' || k === 'W') {
        e.preventDefault();
        applyGlobeRotate(0, -stepDeg);
      } else if (k === 'ArrowDown' || k === 's' || k === 'S') {
        e.preventDefault();
        applyGlobeRotate(0, stepDeg);
      } else if (k === 'e' || k === 'E' || code === 'KeyE') {
        e.preventDefault();
        applyGlobeZoom(1 / (e.shiftKey ? 1.4 : 1.18));
      } else if (k === 'q' || k === 'Q' || code === 'KeyQ') {
        e.preventDefault();
        applyGlobeZoom(e.shiftKey ? 1.4 : 1.18);
      } else if (k === '=' || k === '+') {
        e.preventDefault();
        applyGlobeZoom(1.18);
      } else if (k === '-' || k === '_') {
        e.preventDefault();
        applyGlobeZoom(1 / 1.18);
      } else if (k === '0') {
        e.preventDefault();
        const targetR = Math.max(live.current.minRadius, Math.min(live.current.maxRadius, Math.min(W, H) * 0.36));
        applyGlobeZoom(targetR / Math.max(1, live.current.scale));
      }
    };

    const initEl = getNode();
    if (initEl?.style) initEl.style.cursor = 'grab';
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown, { passive: false });
    window.addEventListener('gesturestart', onGestureStart, { passive: false });
    window.addEventListener('gesturechange', onGestureChange, { passive: false });
    window.addEventListener('gestureend', onGestureEnd, { passive: false });
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      if (settleTimer) {
        clearTimeout(settleTimer);
        setIsInteracting(false);
      }
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('gesturestart', onGestureStart);
      window.removeEventListener('gesturechange', onGestureChange);
      window.removeEventListener('gestureend', onGestureEnd);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [W, H]);
  if (frame.current === null && !hiddenDirty.current && inertiaFrame.current === null) {
    live.current.rotate = rotate;
    live.current.scale = scale;
    live.current.morph = morph;
  }

  const projection = useMemo(() => makeProjection(morph, rotate, RADIUS, CX, CY), [morph, rotate, RADIUS, CX, CY]);
  const geoPath = useMemo(() => geoPathFor(projection), [projection]);

  const [glGlobeReady, setGlGlobeReady] = useState(false);
  const showGlGlobe = isActive;
  const useGlGlobe = showGlGlobe && glGlobeReady;
  /** 구의 둘레(보이는 반구의 테두리) — 정사영 구(morph>=1)는 <Circle>을 쓰므로 불필요한 d3 경로 생성을 건너뜁니다. */
  const spherePath = useMemo(() => (morph >= 1 ? '' : geoPath({ type: 'Sphere' } as any) || ''), [morph, geoPath]);
  /** GL 지구본이 움직이는 동안(끌기 · 줌 · 시간 바꾸기)은 해안선 · 격자 · 일출일몰선 SVG 경로를 프레임마다 다시 풀지 않음 — 멈추면 한 번 그림. */
  const hideStaticPaths = useGlGlobe && (!settled || isInteracting);
  const graticulePath = useMemo(() => {
    if (!visible || hideStaticPaths) return null;
    return geoPath(d3.geoGraticule()());
  }, [visible, geoPath, hideStaticPaths]);

  const landPath = useMemo(() => {
    // GL 지구본이 켜진 상태에서 확대(반지름 > 화면 폭 1.4배)하면 110m 저해상도 폴리곤 외곽선이 4096 해안선 SDF와 어긋나므로 생략
    if (!visible || !mapData || hideStaticPaths || (useGlGlobe && RADIUS > W * 1.4)) return null;
    return geoPath(mapData as any);
  }, [visible, mapData, geoPath, hideStaticPaths, useGlGlobe, RADIUS, W]);



  /**
   * 등시선을 구 위에 그립니다. d3 가 구의 가장자리(지평)에서 선을 정확히 자르고,
   * 날짜변경선은 `joinOnSphere` 가 이어 둡니다. 예전에는 점마다 보이는지 따로
   * 재고 ±178.5° 를 빼서, 가장자리에서 선이 한 칸씩 모자랐고 날짜변경선에 틈이
   * 났습니다.
   */
  /** 레이더 바람 화살표(관측점에서 바람이 가는 쪽)만 구 위에 그립니다. 칸·가장자리는 GL 지구본이 구름을 직접 그려 더 이상 쓰지 않습니다. */
  const windPath = useMemo(() => {
    if (!visible || !radar?.wind || lat === undefined || lon === undefined) return null;
    const line = { type: 'LineString', coordinates: windArrow(lat, lon, radar.wind.toBearingDeg, radar.wind.speedKmh)
      .map(p => [p.longitude, p.latitude]) } as any;
    return geoPath(line);
  }, [visible, radar, lat, lon, geoPath]);


  const makeTerminatorPath = useCallback((segments: IsochronePoint[][]) => {
    const lines = joinOnSphere(segments);
    if (lines.length === 0) return null;
    return geoPath({ type: 'MultiLineString', coordinates: lines } as any) || null;
  }, [geoPath]);

  // 시간을 HH:MM 으로 — **관측지 현지 시각**(지도 조작부와 같은 기준, 점검 2026-09-29).
  const layers = useCelestialStore(st => st.spaceLayers);
  const groundGrainOn = useCelestialStore(st => (st.skySettings.volumetricGroundGrain ?? (Platform.OS === 'web' ? 0 : 1)) > 0 && (st.skySettings.pixelArtRows ?? 0) <= 0);
  const volResForGrain = useCelestialStore(st => st.skySettings.volumetricRes ?? 0.5);
  // 오로라 근거 Kp(NOAA 관측 · 예보, 범위 밖이면 계절 평균) — 3 시간 칸이 바뀔 때만 다시 읽음.
  const [auroraKp, setAuroraKp] = useState(2);
  const kpBucket = Math.floor((selectedDate ?? new Date()).getTime() / (3 * 3600_000));
  useEffect(() => {
    if (!visible) return;
    let live = true;
    void kpAt(new Date((kpBucket + 0.5) * 3 * 3600_000)).then((info) => {
      if (!live) return;
      setAuroraKp(info.kp);
      useCelestialStore.getState().setAuroraInfo(info);
    });
    return () => { live = false; };
  }, [kpBucket, visible]);
  const tzHours = useCelestialStore(st => st.timezoneOffsetHours) ?? 0;
  const language = useCelestialStore(st => st.language);
  const formatTime = useCallback((date: Date) => {
    const l = new Date(date.getTime() + tzHours * 3600000);
    const hours = String(l.getUTCHours()).padStart(2, '0');
    const minutes = String(l.getUTCMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
  }, [tzHours]);

  const showMainLines = visible && layers.mainLines && !hideStaticPaths;
  const sunrisePath = useMemo(() => (showMainLines ? makeTerminatorPath(terminator.sunrise) : null), [showMainLines, terminator.sunrise, makeTerminatorPath]);
  const sunsetPath = useMemo(() => (showMainLines ? makeTerminatorPath(terminator.sunset) : null), [showMainLines, terminator.sunset, makeTerminatorPath]);

  const mainSunriseLabelPt = useMemo(
    () => (showMainLines ? pickTerminatorMainLabelPt(terminator.sunrise, projection, rotate, morph, RADIUS, CX, CY) : null),
    [showMainLines, terminator.sunrise, projection, rotate, morph, RADIUS, CX, CY],
  );
  const mainSunsetLabelPt = useMemo(
    () => (showMainLines ? pickTerminatorMainLabelPt(terminator.sunset, projection, rotate, morph, RADIUS, CX, CY) : null),
    [showMainLines, terminator.sunset, projection, rotate, morph, RADIUS, CX, CY],
  );

  const showSubTerminators = settled && !isInteracting && visible && layers.subLines;
  const subTerminatorPathsLive = useMemo(
    () => buildSubTerminatorPaths({
      allTerminators,
      showSubTerminators,
      makeTerminatorPath,
      rotate,
      projection,
      formatTime,
      mainSunriseLabelPt,
      mainSunsetLabelPt,
      morph,
      cx: CX,
      cy: CY,
      radius: RADIUS,
    }),
    [allTerminators, showSubTerminators, makeTerminatorPath, rotate, projection, formatTime, mainSunriseLabelPt, mainSunsetLabelPt, morph, CX, CY, RADIUS],
  );
  // 지구를 돌리는 동안 등시선 · 일출일몰선을 잠깐 숨김 — 사라질 때 · 나타날 때 페이드(사라지는 동안은 마지막으로 푼 서브 등시선 경로를 그대로 두고 흐리게).
  const subTerminatorPathsLast = useRef(subTerminatorPathsLive);
  if (subTerminatorPathsLive.length > 0) subTerminatorPathsLast.current = subTerminatorPathsLive;
  const lineTarget = settled && !isInteracting ? 1 : 0;
  const [lineFade, setLineFade] = useState(1);
  const lineFadeRef = useRef(1);
  useEffect(() => {
    if (!isActive || !visible || !appActive) {
      lineFadeRef.current = lineTarget;
      setLineFade(lineTarget);
      return;
    }
    let raf = 0;
    let last = Date.now();
    const step = () => {
      const now = Date.now();
      const dt = now - last; last = now;
      const cur = lineFadeRef.current;
      // 사라질 때 0.15 초, 나타날 때 0.35 초.
      const next = lineTarget > cur ? Math.min(1, cur + dt / 350) : Math.max(0, cur - dt / 150);
      lineFadeRef.current = next;
      setLineFade(next);
      if (next !== lineTarget) raf = requestAnimationFrame(step);
    };
    if (lineFadeRef.current !== lineTarget) raf = requestAnimationFrame(step);
    return () => { if (raf) cancelAnimationFrame(raf); };
  }, [lineTarget, isActive, visible, appActive]);
  const subTerminatorPaths = lineFade > 0.01 ? (subTerminatorPathsLive.length > 0 ? subTerminatorPathsLive : subTerminatorPathsLast.current) : subTerminatorPathsLive;

  const sunMarker = useMemo(() => {
    const pt: [number, number] = [subsolar.longitude, subsolar.latitude];
    const dist = d3.geoDistance(pt, [-rotate[0], -rotate[1]]);
    if (dist < Math.PI / 2) {
      const pos = projection(pt);
      if (pos) {
        return { x: pos[0], y: pos[1], visible: true };
      }
    }
    return { x: 0, y: 0, visible: false };
  }, [subsolar, rotate, projection]);

  const spaceBodies = useMemo(
    () => computeSpaceBodies({ morph, radius: RADIUS, rotate, width, height, cx: CX, cy: CY, subsolar, sublunar }),
    [morph, RADIUS, rotate, width, height, CX, CY, subsolar, sublunar],
  );



  const spaceAtmosphere = useMemo(
    () => computeSpaceAtmosphere({ morph, radius: RADIUS, rotate, subsolar }),
    [morph, RADIUS, rotate, subsolar],
  );

  const orbitalSunrise = useMemo(
    () => computeOrbitalSunrise({ morph, radius: RADIUS, cx: CX, cy: CY, spaceBodies, camZ: (Math.max(width, height) * 0.9) / Math.max(RADIUS, 1) }),
    [morph, RADIUS, CX, CY, spaceBodies, width, height],
  );

  const renderSpaceSun = (sun: { sx: number; sy: number; sr: number }) => {
    const r = sun.sr;
    const rayL = r * 5.2;
    const rayS = r * 3.4;
    const rayW = Math.max(0.8, r * 0.22);
    const rayWs = Math.max(0.5, r * 0.14);
    return (
      <G pointerEvents="none" transform={`translate(${sun.sx} ${sun.sy})`}>
        <Circle cx={0} cy={0} r={r * 8.5} fill="url(#spaceSunOuterCorona)" />
        <Circle cx={0} cy={0} r={r * 3.1} fill="url(#spaceSunInnerCorona)" />
        <G transform="rotate(12)">
          <Path d={`M ${-rayL} 0 Q 0 ${-rayW} ${rayL} 0 Q 0 ${rayW} ${-rayL} 0 Z`} fill="#FFFBEB" opacity={0.22} />
          <Path d={`M 0 ${-rayL} Q ${rayW} 0 0 ${rayL} Q ${-rayW} 0 0 ${-rayL} Z`} fill="#FFFBEB" opacity={0.22} />
          <G transform="rotate(45)">
            <Path d={`M ${-rayS} 0 Q 0 ${-rayWs} ${rayS} 0 Q 0 ${rayWs} ${-rayS} 0 Z`} fill="#FEF3C7" opacity={0.14} />
            <Path d={`M 0 ${-rayS} Q ${rayWs} 0 0 ${rayS} Q ${-rayWs} 0 0 ${-rayS} Z`} fill="#FEF3C7" opacity={0.14} />
          </G>
        </G>
        <Circle cx={0} cy={0} r={r * 1.07} fill="#FDBA74" opacity={0.45} />
        <Circle cx={0} cy={0} r={r} fill="url(#spaceSunDisc)" />
        <Circle cx={0} cy={0} r={r * 0.55} fill="#FFFFFF" opacity={0.65} />
      </G>
    );
  };

  const MOON_R = 7;
  const moonMarker = useMemo(() => {
    if (!sublunar) return null;
    const pt: [number, number] = [sublunar.longitude, sublunar.latitude];
    if (d3.geoDistance(pt, [-rotate[0], -rotate[1]]) >= Math.PI / 2) return null;
    const pos = projection(pt);
    if (!pos) return null;
    const toSun = d3.geoInterpolate(pt, [subsolar.longitude, subsolar.latitude]);
    let angleDeg = 0;
    for (const t of [0.02, 0.005]) {
      const q = projection(toSun(t));
      if (q && Math.hypot(q[0] - pos[0], q[1] - pos[1]) > 1e-3) {
        angleDeg = Math.atan2(q[1] - pos[1], q[0] - pos[0]) * 180 / Math.PI;
        break;
      }
    }
    const f = Math.max(0, Math.min(1, moonFraction));
    const r = MOON_R;
    const rx = Math.abs(2 * f - 1) * r;
    // 해 쪽 = +x. 위(0,−r) → 해 쪽 반원 → 아래(0,r) → 명암 경계 반타원 → 위.
    const lit = f < 0.005 ? null
      : f > 0.995 ? 'full'
      : `M0 ${-r} A${r} ${r} 0 0 1 0 ${r} A${rx} ${r} 0 0 ${f > 0.5 ? 1 : 0} 0 ${-r} Z`;
    return { x: pos[0], y: pos[1], angleDeg, lit };
  }, [sublunar, subsolar, moonFraction, rotate, projection]);

  const myLocationMarker = useMemo(() => {
    if (!hasLocation || lat === undefined || lon === undefined) {
      return { x: 0, y: 0, visible: false };
    }
    const pt: [number, number] = [lon, lat];
    const dist = d3.geoDistance(pt, [-rotate[0], -rotate[1]]);
    if (dist < Math.PI / 2) {
      const pos = projection(pt);
      if (pos) {
        return { x: pos[0], y: pos[1], visible: true };
      }
    }
    return { x: 0, y: 0, visible: false };
  }, [lat, lon, hasLocation, rotate, projection]);

  const pickMarker = useMemo(() => {
    if (!pickPin) return null;
    const pt: [number, number] = [pickPin.longitude, pickPin.latitude];
    if (d3.geoDistance(pt, [-rotate[0], -rotate[1]]) >= Math.PI / 2) return null;
    const pos = projection(pt);
    return pos ? { x: pos[0], y: pos[1] } : null;
  }, [pickPin, rotate, projection]);

  const strokeColor = theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)';
  const isOrbitSphere = morph >= 0.9;
  const isSpaceMode = visible;
  const orbitalStrength = orbitalSunrise ? Math.max(orbitalSunrise.arcStrength, orbitalSunrise.flareStrength) : 0;
  // 우주모드에서 대기에 태양이 걸릴 때는 선을 더 옅게 눌러 대기 광채가 그대로 살아나게 합니다.
  // 일출 · 일몰선이 지구 가장자리에 붙으면(해가 거의 정면 · 정반대) 원반을 가르는 구분선 구실을 못 하고 림의 노을빛에 묻히므로 서서히 지움.
  //   낮밤 경계(큰 원)의 정사영 타원 짧은 반지름 = R·|cosφ|(φ = 해와 카메라 축의 각). 0 이면 원반 한가운데를 가로지르는 직선, 1 이면 가장자리 원.
  const terminatorEdge = Math.abs(Math.cos(d3.geoDistance([subsolar.longitude, subsolar.latitude], [-rotate[0], -rotate[1]])));
  const terminatorEdgeFade = (() => { const t = Math.max(0, Math.min(1, (terminatorEdge - 0.78) / (0.96 - 0.78))); return 1 - t * t * (3 - 2 * t); })();
  const lineFadeEff = isSpaceMode ? lineFade : 1;
  const edgeFade = (isOrbitSphere ? terminatorEdgeFade : 1) * lineFadeEff;
  const spaceMainLineOp = Math.max(0.34, 0.90 * (1 - 0.55 * orbitalStrength)) * edgeFade;
  const spaceSubLineOp = Math.max(0.16, 0.50 * (1 - 0.60 * orbitalStrength)) * lineFadeEff;

  const renderMainTerminatorBadge = (
    pt: { x: number; y: number } | null,
    sideLabel: string,
    legacyFill: string,
    accentHex: string,
    strokeTint: string,
  ) => {
    if (!pt || !selectedDate) return null;
    const hhmm = formatTime(selectedDate);
    if (isOrbitSphere && edgeFade < 0.02) return null;
    if (!isSpaceMode) {
      return (
        <G>
          <Rect x={pt.x - 12} y={pt.y - 6} width={24} height={12} rx={3.5} fill={legacyFill} />
          <SvgText x={pt.x} y={pt.y} fill="#FFFFFF" fontSize="8" fontWeight="bold" textAnchor="middle" dy={3.2}>
            {hhmm}
          </SvgText>
        </G>
      );
    }
    const W_PILL = 46;
    const H_PILL = 14;
    return (
      <G opacity={0.92 * edgeFade}>
        <Rect
          x={pt.x - W_PILL / 2}
          y={pt.y - H_PILL / 2}
          width={W_PILL}
          height={H_PILL}
          rx={H_PILL / 2}
          fill="rgba(7, 11, 22, 0.76)"
          stroke={strokeTint}
          strokeWidth={0.75}
        />
        <SvgText x={pt.x} y={pt.y} fontSize="7.5" fontWeight="700" textAnchor="middle" dy={2.7}>
          <TSpan fill={accentHex}>{`${sideLabel} `}</TSpan>
          <TSpan fill="#F8FAFC">{hhmm}</TSpan>
        </SvgText>
      </G>
    );
  };

  return (
    <View style={styles.container}>
      <View ref={canvasWrapperRef} style={[styles.canvasWrapper, { width: W, height: H }]} {...panResponder.panHandlers}>
        {showGlGlobe && (
          <EarthGlobeGL
            width={W}
            height={H}
            cx={CX}
            cy={CY}
            radius={RADIUS}
            morph={morph}
            rotate={rotate}
            subsolar={subsolar}
            selectedDate={selectedDate}
            opacity={visible ? 1 : 0}
            auroraKp={auroraKp}
            showAurora={layers.aurora}
            sublunar={sublunar}
            moonFraction={moonFraction}
            showClouds={layers.globalCloud}
            showCloudShadow={layers.cloudShadow} cloudRing={layers.localCloud ? cloudRing : null} cloudRingCenter={cloudRingCenter}
            groundGrain={groundGrainOn}
            groundGrainCell={1 / Math.max(0.15, volResForGrain)}
            onReadyChange={handleGlGlobeReady}
          />
        )}
        <Svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
          <Defs>
            <RadialGradient id="globeShadow" cx={spaceAtmosphere?.cxPct ?? '35%'} cy={spaceAtmosphere?.cyPct ?? '35%'} rx="75%" ry="75%">
              <Stop offset="0%" stopColor={theme.dark ? '#145388' : '#7cb6e8'} stopOpacity="1" />
              <Stop offset="62%" stopColor={theme.dark ? '#08294D' : '#4a7eb5'} stopOpacity="1" />
              <Stop offset="100%" stopColor={theme.dark ? '#020712' : '#253f63'} stopOpacity="1" />
            </RadialGradient>
            <RadialGradient id="earthLandGrad" cx={spaceAtmosphere?.cxPct ?? '35%'} cy={spaceAtmosphere?.cyPct ?? '35%'} rx="75%" ry="75%">
              <Stop offset="0%" stopColor={theme.dark ? '#5E8861' : '#7ba675'} stopOpacity="0.92" />
              <Stop offset="62%" stopColor={theme.dark ? '#3D5E4C' : '#597f5c'} stopOpacity="0.88" />
              <Stop offset="100%" stopColor={theme.dark ? '#18232E' : '#334a45'} stopOpacity="0.85" />
            </RadialGradient>
            <RadialGradient id="sunMarkerGlow" cx="50%" cy="50%" rx="50%" ry="50%">
              <Stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
              <Stop offset="30%" stopColor={dataColor.sunrise} stopOpacity="0.8" />
              <Stop offset="100%" stopColor={dataColor.sunrise} stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="spaceSunOuterCorona" cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor="#FEF3C7" stopOpacity="0.28" />
              <Stop offset="35%" stopColor="#FDE68A" stopOpacity="0.12" />
              <Stop offset="70%" stopColor="#F59E0B" stopOpacity="0.03" />
              <Stop offset="100%" stopColor="#F59E0B" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="spaceSunInnerCorona" cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.98" />
              <Stop offset="28%" stopColor="#FEF9C3" stopOpacity="0.82" />
              <Stop offset="55%" stopColor="#FDE047" stopOpacity="0.34" />
              <Stop offset="82%" stopColor="#F59E0B" stopOpacity="0.08" />
              <Stop offset="100%" stopColor="#EA580C" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="spaceSunDisc" cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
              <Stop offset="58%" stopColor="#FFFBEB" stopOpacity="1" />
              <Stop offset="82%" stopColor="#FEF08A" stopOpacity="1" />
              <Stop offset="94%" stopColor="#FBBF24" stopOpacity="1" />
              <Stop offset="100%" stopColor="#F59E0B" stopOpacity="1" />
            </RadialGradient>
            <RadialGradient id="spaceMoonGlow" cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor="#E2E8F0" stopOpacity="0.32" />
              <Stop offset="100%" stopColor="#E2E8F0" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="orbitalLimbBlue" cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor="#7DD3FC" stopOpacity="0.46" />
              <Stop offset="38%" stopColor="#38BDF8" stopOpacity="0.24" />
              <Stop offset="72%" stopColor="#2563EB" stopOpacity="0.08" />
              <Stop offset="100%" stopColor="#1D4ED8" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="orbitalLimbSunset" cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor="#FEF08A" stopOpacity="0.82" />
              <Stop offset="26%" stopColor="#FB923C" stopOpacity="0.52" />
              <Stop offset="58%" stopColor="#EA580C" stopOpacity="0.20" />
              <Stop offset="84%" stopColor="#9A3412" stopOpacity="0.05" />
              <Stop offset="100%" stopColor="#7C2D12" stopOpacity="0" />
            </RadialGradient>
            <RadialGradient id="orbitalSunriseFlare" cx="50%" cy="50%" r="50%">
              <Stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.96" />
              <Stop offset="18%" stopColor="#FEF9C3" stopOpacity="0.78" />
              <Stop offset="42%" stopColor="#FDBA74" stopOpacity="0.34" />
              <Stop offset="72%" stopColor="#38BDF8" stopOpacity="0.10" />
              <Stop offset="100%" stopColor="#1D4ED8" stopOpacity="0" />
            </RadialGradient>
            <LinearGradient id="orbitalRayGrad" x1="0%" y1="50%" x2="100%" y2="50%">
              <Stop offset="0%" stopColor="#FFFBEB" stopOpacity="0" />
              <Stop offset="35%" stopColor="#FEF3C7" stopOpacity="0.35" />
              <Stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.72" />
              <Stop offset="65%" stopColor="#FEF3C7" stopOpacity="0.35" />
              <Stop offset="100%" stopColor="#FFFBEB" stopOpacity="0" />
            </LinearGradient>
          </Defs>

          <G pointerEvents="none">

          {spaceBodies?.sun && !spaceBodies.sun.inFront && (() => {
            // 해가 지구 뒤로 넘어갈 때: 원근 투영 위치를 지구 원반(정사영 반지름 RADIUS) 축척으로 옮기고 원반 밖만 그려 실제 가린 만큼 가림.
            //   원근에서 지구 가장자리는 중심에서 f/√(camZ²−1) — 그 값이 RADIUS(= f/camZ)에 오도록 √(camZ²−1)/camZ 를 곱함.
            //   가까이(camZ 작음)일수록 지구가 하늘을 크게 가려 더 이른 각도부터 해가 가려지고, 멀리서는 거의 바로 뒤일 때만 가려짐.
            //   (2026-12-03 이전: 해를 가장자리에 붙여 둔 채 원 모양 그대로 두었다가 1.5° 뒤에서 한꺼번에 지웠음.)
            const sun = spaceBodies.sun;
            if (morph < 0.999) return renderSpaceSun(sun);
            const camZ = (Math.max(width, height) * 0.9) / Math.max(RADIUS, 1);
            const k = camZ > 1.0001 ? Math.sqrt(camZ * camZ - 1) / camZ : 0;
            const sx = CX + (sun.sx - CX) * k, sy = CY + (sun.sy - CY) * k;
            const d = Math.hypot(sx - CX, sy - CY);
            if (d <= RADIUS - sun.sr) return null;   // 원반이 모두 지구 뒤
            const Rr = RADIUS;
            const outside = `M0 0H${width}V${height}H0Z M${CX - Rr} ${CY} a${Rr} ${Rr} 0 1 0 ${2 * Rr} 0 a${Rr} ${Rr} 0 1 0 ${-2 * Rr} 0Z`;
            return (
              <G>
                <Defs>
                  <ClipPath id={sunOutsideClipId}>
                    <Path d={outside} clipRule="evenodd" />
                  </ClipPath>
                </Defs>
                <G clipPath={`url(#${sunOutsideClipId})`}>{renderSpaceSun({ sx, sy, sr: sun.sr })}</G>
              </G>
            );
          })()}
          {spaceBodies?.moon && !spaceBodies.moon.inFront && (morph < 0.999 || Math.hypot(spaceBodies.moon.sx - CX, spaceBodies.moon.sy - CY) >= RADIUS - spaceBodies.moon.sr * 0.25) && (() => {
            const m = spaceBodies.moon;
            const r = m.sr;
            const earthshineOp = Math.max(0.84, Math.min(0.95, 0.84 + 0.11 * m.litFrac));
            return (
              <G pointerEvents="none" transform={`translate(${m.sx} ${m.sy})`}>
                <Defs>
                  <ClipPath id="spaceMoonClipBack">
                    <Circle cx={0} cy={0} r={r} />
                  </ClipPath>
                </Defs>
                {m.litFrac > 0.05 && (
                  <Circle cx={0} cy={0} r={r * 2.1} fill="url(#spaceMoonGlow)" opacity={0.3 + 0.7 * m.litFrac} />
                )}
                <G clipPath="url(#spaceMoonClipBack)">
                  <Circle cx={0} cy={0} r={r} fill="#E2E8F0" />
                  <Circle cx={-r * 0.28} cy={-r * 0.24} r={r * 0.28} fill="#94A3B8" opacity={0.45} />
                  <Circle cx={r * 0.16} cy={-r * 0.22} r={r * 0.20} fill="#94A3B8" opacity={0.42} />
                  <Circle cx={r * 0.28} cy={r * 0.08} r={r * 0.22} fill="#64748B" opacity={0.38} />
                  <Circle cx={-r * 0.36} cy={r * 0.14} r={r * 0.25} fill="#94A3B8" opacity={0.36} />
                  <Circle cx={r * 0.42} cy={-r * 0.14} r={r * 0.11} fill="#64748B" opacity={0.42} />
                  <Circle cx={-r * 0.10} cy={r * 0.46} r={r * 0.08} fill="#FFFFFF" opacity={0.35} />
                  {m.shadowPath === 'full' ? (
                    <Circle cx={0} cy={0} r={r} fill="#0F1B33" opacity={earthshineOp} />
                  ) : m.shadowPath && (
                    <Path d={m.shadowPath} transform={`rotate(${m.angleDeg})`} fill="#0F1B33" opacity={earthshineOp} />
                  )}
                </G>
                <Circle cx={0} cy={0} r={r} fill="none" stroke="rgba(226, 232, 240, 0.22)" strokeWidth={0.5} />
              </G>
            );
          })()}
          </G>

          {!useGlGlobe && (
            morph >= 1
              ? <Circle cx={CX} cy={CY} r={RADIUS} fill="url(#globeShadow)" />
              : <Path d={spherePath} fill="url(#globeShadow)" />
          )}
          {landPath && (
            <Path
              d={landPath}
              fill={useGlGlobe ? 'none' : 'url(#earthLandGrad)'}
              stroke={theme.dark ? (useGlGlobe ? 'rgba(167, 224, 198, 0.12)' : 'rgba(167, 224, 198, 0.34)') : 'rgba(30, 80, 70, 0.25)'}
              strokeWidth={useGlGlobe ? 0.45 : 0.65}
            />
          )}
          {/* 밤쪽 해안선: GL 셰이더가 해안선 거리장으로 직접 그림(2026-12-02). 예전에는 SVG 해안선을 '밤 반구 원'으로 잘라 덧그려, GL 이 그리는 낮밤 경계와 어긋나는 영역에서 선이 끊겨 보였음. */}

          {graticulePath && (
            <Path
              d={graticulePath}
              fill="none"
              stroke={strokeColor}
              strokeWidth={0.5}
            />
          )}

          {windPath && layers.localCloud && (
            <Path d={windPath} fill="none" stroke="rgba(125, 211, 252, 0.9)" strokeWidth={2} />
          )}
          {/* 시간별 서브 등시선 (allTerminators) - 조작 중(isInteracting)일 때는 성능 극대화를 위해 렌더 생략 */}
          {subTerminatorPaths.map((paths) => (
            <React.Fragment key={paths.key}>
              {paths.sunrise && (
                <Path
                  d={paths.sunrise}
                  fill="none"
                  stroke={isSpaceMode ? '#FDBA74' : 'rgba(251, 146, 60, 0.18)'}
                  strokeOpacity={isSpaceMode ? spaceSubLineOp : 1}
                  strokeWidth={isSpaceMode ? 1.05 : 0.8}
                  strokeDasharray={isSpaceMode ? '3 3' : undefined}
                />
              )}
              {paths.sunset && (
                <Path
                  d={paths.sunset}
                  fill="none"
                  stroke={isSpaceMode ? '#F0ABFC' : 'rgba(248, 113, 113, 0.18)'}
                  strokeOpacity={isSpaceMode ? spaceSubLineOp : 1}
                  strokeWidth={isSpaceMode ? 1.05 : 0.8}
                  strokeDasharray={isSpaceMode ? '3 3' : undefined}
                />
              )}

              {/* 시간별 보조 일출선 시간 표시 */}
              {paths.sunriseLabelPt && (
                <G opacity={isSpaceMode ? Math.max(0.45, 0.78 * (1 - 0.45 * orbitalStrength)) * lineFadeEff : 1}>
                  <Rect
                    x={paths.sunriseLabelPt.x - 12}
                    y={paths.sunriseLabelPt.y - 5.5}
                    width={24}
                    height={11}
                    rx={3}
                    fill="rgba(9, 14, 26, 0.72)"
                    stroke="rgba(251, 146, 60, 0.45)"
                    strokeWidth={0.5}
                  />
                  <SvgText
                    x={paths.sunriseLabelPt.x}
                    y={paths.sunriseLabelPt.y}
                    fill="#FDBA74"
                    fontSize="7"
                    fontWeight="bold"
                    textAnchor="middle"
                    dy={2.4}
                  >
                    {paths.label}
                  </SvgText>
                </G>
              )}
              {/* 시간별 보조 일몰선 시간 표시 */}
              {paths.sunsetLabelPt && (
                <G opacity={isSpaceMode ? Math.max(0.45, 0.78 * (1 - 0.45 * orbitalStrength)) * lineFadeEff : 1}>
                  <Rect
                    x={paths.sunsetLabelPt.x - 12}
                    y={paths.sunsetLabelPt.y - 5.5}
                    width={24}
                    height={11}
                    rx={3}
                    fill="rgba(9, 14, 26, 0.72)"
                    stroke="rgba(217, 70, 239, 0.45)"
                    strokeWidth={0.5}
                  />
                  <SvgText
                    x={paths.sunsetLabelPt.x}
                    y={paths.sunsetLabelPt.y}
                    fill="#F0ABFC"
                    fontSize="7"
                    fontWeight="bold"
                    textAnchor="middle"
                    dy={2.4}
                  >
                    {paths.label}
                  </SvgText>
                </G>
              )}
            </React.Fragment>
          ))}

          {sunrisePath && layers.mainLines && (
            <Path
              d={sunrisePath}
              fill="none"
              stroke={isSpaceMode ? '#FDBA74' : dataColor.sunrise}
              strokeOpacity={isSpaceMode ? spaceMainLineOp : 1}
              strokeWidth={isSpaceMode ? 1.7 : 1.8}
              strokeDasharray={isSpaceMode ? '7 4' : undefined}
            />
          )}
          {sunsetPath && layers.mainLines && (
            <Path
              d={sunsetPath}
              fill="none"
              stroke={isSpaceMode ? '#E879F9' : '#BA55D3'}
              strokeOpacity={isSpaceMode ? spaceMainLineOp : 1}
              strokeWidth={isSpaceMode ? 1.7 : 1.8}
              strokeDasharray={isSpaceMode ? '7 4' : undefined}
            />
          )}

          {/* 메인 일출/일몰선 시간 라벨 */}
          {layers.mainLines && renderMainTerminatorBadge(
            mainSunriseLabelPt,
            L3(language, '일출', 'Rise', '出'),
            '#EA580C',
            '#FDBA74',
            'rgba(253, 186, 116, 0.55)',
          )}
          {layers.mainLines && renderMainTerminatorBadge(
            mainSunsetLabelPt,
            L3(language, '일몰', 'Set', '入'),
            '#A21CAF',
            '#F0ABFC',
            'rgba(240, 171, 252, 0.55)',
          )}

          {sunMarker.visible && (
            morph >= 0.9 ? (
              <Circle
                cx={sunMarker.x}
                cy={sunMarker.y}
                r={2.4}
                fill={dataColor.sunrise}
                opacity={0.8}
                stroke="rgba(15, 23, 42, 0.5)"
                strokeWidth={0.6}
              />
            ) : (
              <G>
                <Circle cx={sunMarker.x} cy={sunMarker.y} r={16} fill="url(#sunMarkerGlow)" />
                <Circle cx={sunMarker.x} cy={sunMarker.y} r={5} fill="#FFFFFF" stroke={dataColor.sunrise} strokeWidth={1} />
              </G>
            )
          )}

          {moonMarker && (
            morph >= 0.9 ? (
              <Circle
                cx={moonMarker.x}
                cy={moonMarker.y}
                r={2.2}
                fill="#CBD5E1"
                opacity={0.75}
                stroke="rgba(15, 23, 42, 0.5)"
                strokeWidth={0.6}
              />
            ) : (
              <G transform={`translate(${moonMarker.x} ${moonMarker.y}) rotate(${moonMarker.angleDeg})`}>
                <Circle cx={0} cy={0} r={MOON_R + 5} fill="rgba(226, 232, 240, 0.12)" />
                <Circle cx={0} cy={0} r={MOON_R} fill="#1E293B" stroke="rgba(226, 232, 240, 0.55)" strokeWidth={0.8} />
                {moonMarker.lit === 'full'
                  ? <Circle cx={0} cy={0} r={MOON_R} fill="#E2E8F0" />
                  : moonMarker.lit && <Path d={moonMarker.lit} fill="#E2E8F0" />}
              </G>
            )
          )}

          {myLocationMarker.visible && layers.myLocation && (
            <G>
              <Circle cx={myLocationMarker.x} cy={myLocationMarker.y} r={9} fill="rgba(56, 189, 248, 0.25)" />
              <Circle cx={myLocationMarker.x} cy={myLocationMarker.y} r={4.5} fill="#38BDF8" stroke="#FFFFFF" strokeWidth={1} />
            </G>
          )}

          {pickMarker && (
            <G>
              <Circle cx={pickMarker.x} cy={pickMarker.y} r={11} fill="rgba(14, 165, 233, 0.25)" />
              <Circle cx={pickMarker.x} cy={pickMarker.y} r={5} fill="#0EA5E9" stroke="#FFFFFF" strokeWidth={1.5} />
            </G>
          )}

          {morph > 0.05 && (
            morph >= 1
              ? <Circle cx={CX} cy={CY} r={RADIUS} fill="none" stroke={theme.dark ? 'rgba(148, 210, 255, 0.06)' : 'rgba(0,0,0,0.10)'} strokeWidth={0.75} />
              : <Path d={spherePath} fill="none" stroke={theme.dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.15)'} strokeWidth={1} strokeOpacity={morph} />
          )}
          {orbitalSunrise && (
            <G pointerEvents="none">
              {orbitalSunrise.arcStrength > 0.01 && (
                <G opacity={orbitalSunrise.arcStrength}>
                  {orbitalSunrise.arcs.map((arc, i) => (
                    <Path key={i} d={arc.d} fill="none" stroke={arc.stroke} strokeWidth={arc.width} strokeOpacity={arc.opacity} strokeLinecap="round" />
                  ))}
                </G>
              )}
              <G transform={`translate(${orbitalSunrise.lx} ${orbitalSunrise.ly})`}>
                {orbitalSunrise.arcStrength > 0.01 && (
                  <G transform={`rotate(${orbitalSunrise.angDeg + 90})`} opacity={orbitalSunrise.arcStrength}>
                    <G transform={`scale(3.1, ${orbitalSunrise.blueScaleY})`}>
                      <Circle cx={0} cy={0} r={orbitalSunrise.flareR * 0.95} fill="url(#orbitalLimbBlue)" />
                    </G>
                    <G transform={`scale(2.4, ${orbitalSunrise.sunsetScaleY})`}>
                      <Circle cx={0} cy={0} r={orbitalSunrise.flareR * 0.85} fill="url(#orbitalLimbSunset)" />
                    </G>
                  </G>
                )}
                {orbitalSunrise.flareStrength > 0.02 && (
                  <G opacity={orbitalSunrise.flareStrength}>
                    <Circle cx={0} cy={0} r={orbitalSunrise.flareR} fill="url(#orbitalSunriseFlare)" />
                    <G transform={`rotate(${orbitalSunrise.angDeg + 90})`}>
                      <Rect
                        x={-orbitalSunrise.rayTangential}
                        y={-1.6}
                        width={orbitalSunrise.rayTangential * 2}
                        height={3.2}
                        fill="url(#orbitalRayGrad)"
                        opacity={0.75}
                      />
                    </G>
                    <G transform={`rotate(${orbitalSunrise.angDeg})`}>
                      <Rect
                        x={-orbitalSunrise.rayNormal}
                        y={-1.2}
                        width={orbitalSunrise.rayNormal * 2}
                        height={2.4}
                        fill="url(#orbitalRayGrad)"
                        opacity={0.55}
                      />
                    </G>
                  </G>
                )}
              </G>
            </G>
          )}
          {spaceBodies?.sun && spaceBodies.sun.inFront && renderSpaceSun(spaceBodies.sun)}
          {spaceBodies?.moon && spaceBodies.moon.inFront && (() => {
            const m = spaceBodies.moon;
            const r = m.sr;
            const earthshineOp = Math.max(0.84, Math.min(0.95, 0.84 + 0.11 * m.litFrac));
            return (
              <G pointerEvents="none" transform={`translate(${m.sx} ${m.sy})`}>
                <Defs>
                  <ClipPath id="spaceMoonClipFront">
                    <Circle cx={0} cy={0} r={r} />
                  </ClipPath>
                </Defs>
                {m.litFrac > 0.05 && (
                  <Circle cx={0} cy={0} r={r * 2.1} fill="url(#spaceMoonGlow)" opacity={0.3 + 0.7 * m.litFrac} />
                )}
                <G clipPath="url(#spaceMoonClipFront)">
                  <Circle cx={0} cy={0} r={r} fill="#E2E8F0" />
                  <Circle cx={-r * 0.28} cy={-r * 0.24} r={r * 0.28} fill="#94A3B8" opacity={0.45} />
                  <Circle cx={r * 0.16} cy={-r * 0.22} r={r * 0.20} fill="#94A3B8" opacity={0.42} />
                  <Circle cx={r * 0.28} cy={r * 0.08} r={r * 0.22} fill="#64748B" opacity={0.38} />
                  <Circle cx={-r * 0.36} cy={r * 0.14} r={r * 0.25} fill="#94A3B8" opacity={0.36} />
                  <Circle cx={r * 0.42} cy={-r * 0.14} r={r * 0.11} fill="#64748B" opacity={0.42} />
                  <Circle cx={-r * 0.10} cy={r * 0.46} r={r * 0.08} fill="#FFFFFF" opacity={0.35} />
                  {m.shadowPath === 'full' ? (
                    <Circle cx={0} cy={0} r={r} fill="#0F1B33" opacity={earthshineOp} />
                  ) : m.shadowPath && (
                    <Path d={m.shadowPath} transform={`rotate(${m.angleDeg})`} fill="#0F1B33" opacity={earthshineOp} />
                  )}
                </G>
                <Circle cx={0} cy={0} r={r} fill="none" stroke="rgba(226, 232, 240, 0.22)" strokeWidth={0.5} />
              </G>
            );
          })()}
        </Svg>
      </View>
    </View>
  );
}));

/** `makeProjection`, `geoPathFor` — `globeGeometry.ts`로 추출. */

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    alignItems: 'center',
  },
  canvasWrapper: {
    position: 'relative',
    justifyContent: 'center',
    alignItems: 'center',
  },
});
