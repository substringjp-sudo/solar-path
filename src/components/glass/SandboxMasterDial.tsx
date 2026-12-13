/**
 * SandboxMasterDial.tsx — 샌드박스 통합 7항목(날짜 · 시간 · 노출 · 줌 · 높이 · ISO · 셔터) 원통형 다이얼 슬라이더.
 *
 * 구조:
 *  1. 상단 7개 항목 셀 바: 각 항목의 이름과 현재 값을 한눈에 보여주고, 탭해서 아래 다이얼이 조작할 대상을 선택합니다.
 *  2. 중앙 현재 선택 항목 읽음 & 우측 빠른 액션 칩(지금 · 달력 · Auto/초기화).
 *  3. 하단 원통형 다이얼 트랙: 위에서 내려다본 카메라 다이얼처럼 촘촘한 눈금이 원통 투영(sin 압축 + cos^2.4 투명도 감쇠)으로
 *     그려지며, 좌우 스와이프로 선택된 항목을 드르륵(햅틱) 조절합니다.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, PanResponder, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { Aperture, Calendar, CalendarDays, Clock, Compass, Gauge, Layers, Mountain, Navigation, RotateCcw, RotateCw, Sliders, Sparkles, Timer, ZoomIn } from '../ui/icons';
import { color as DARK, mono } from '../../theme/tokens';
import { ACTIVE_CHIP_TEXT as ACTIVE_DARK, GLASS, RING, TEXT as TEXT_DARK } from '../../theme/glassTokens';
import { useGlassInk } from './useGlassTone';
import { SHELL_BORDER } from '../../theme/glassTokens';
import { DockCollapseContext } from './DockSheet';
import { GlassChip } from './GlassChip';
import { glassTextShadow } from './GlassSurface';
import { markDragEnd } from './dragGuard';
import { emitScrubTime } from '../../utils/time/liveClock';
import { hapticTick, hapticTickMajor } from '../../utils/ui/haptics';
import {
  dateLabel,
  dateShort,
  dragTimeMs,
  edgeAutoScroll,
  EDGE_DATE_MAX_DAYS_PER_SEC,
  EDGE_TIME_MAX_MS_PER_SEC,
  markerX,
  PX_PER_HOUR,
  rulerBand,
  RULER_WIDTH,
  timeText,
  type ScoreSample,
} from '../../utils/time/timeRuler';
import {
  EYE_RANGE,
  fmtEye,
  fmtZoom,
  roundEye,
  roundZoom,
  tToValue,
  valueToT,
  type DialRange,
} from '../../utils/scene/sandboxDials';
import {
  ISO_STEPS,
  SHUTTER_STEPS,
  shutterLabel,
  type ExposureAdvice,
} from '../../utils/photo/exposureAdvice';
import {
  ASTRO_DURATION_CHIPS_SEC,
  formatDurationLabel,
  nearestDurationChip,
} from '../../utils/photo/astroCameraUi';
import {
  DURATION_MIN_CHOICES,
  VIDEO_SEC_CHOICES,
  durationLabel,
} from '../AstroCamera/TimelapsePanel';
import { L3, type Language } from '../../utils/ui/i18n';
import { buildStageDialTicks, DEFAULT_STAGE_TELEMETRY, type StageDialParamId, type StageViewTelemetry } from '../../utils/scene/stageDialConfig';
import { buildStageParamTabs, formatStageHeadline, handleStageDialMove, handleStageDialRelease, initialStageDragVal, resetStageParam, type GlobeDialPatch, type SatDialPatch } from '../../utils/scene/stageDialHandlers';

/** 탭 아이콘: 평소엔 작게 값 위에, 선택되면 뒤로 가서 큰 무늬(배경)가 됩니다. */
const TAB_ICON: Record<string, React.ComponentType<{ size?: number; color?: string; strokeWidth?: number }>> = {
  date: CalendarDays, time: Clock, ev: Aperture, zoom: ZoomIn, height: Mountain, iso: Sparkles, shutter: Gauge,
  astroDuration: Timer, astroSubShutter: Gauge, tlDuration: Timer, tlVideoSec: Timer,
  satAlt: Mountain, satZoom: ZoomIn, satTilt: Sliders, satYaw: Compass, satExag: Layers,
  spaceDist: Mountain, spaceZoom: ZoomIn, spaceLon: RotateCw, spaceLat: Navigation,
};
/** 선택된 탭이 다른 탭보다 몇 배 넓은지. */
const SEL_WEIGHT = 2.4;

export type SandboxDialParam = StageDialParamId | 'astroDuration' | 'astroSubShutter' | 'tlDuration' | 'tlVideoSec';
const ASTRO_SUB_STEPS_SEC = [1, 2, 3, 4, 5, 6, 8, 10, 13, 15, 20, 25, 30] as const;
const ALL_DIAL_PARAMS: readonly SandboxDialParam[] = ['date', 'time', 'ev', 'zoom', 'height', 'iso', 'shutter', 'astroDuration', 'astroSubShutter', 'tlDuration', 'tlVideoSec', 'satAlt', 'satZoom', 'satTilt', 'satYaw', 'satExag', 'spaceDist', 'spaceZoom', 'spaceLon', 'spaceLat'];

const ZOOM_DIAL_RANGE: DialRange = { min: 0.5, max: 20 };
const ZOOM_MAJOR_MARKS = [0.5, 1, 1.5, 2, 3, 5, 10, 20] as const;
const EYE_MAJOR_MARKS = [1.6, 5, 10, 30, 100, 300] as const;
const DAY_MS = 24 * 3_600_000;
const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;
const TRACK_H = 40;
/** 눈금이 쉬고 있을 때 아래로 내려가 있는 거리(px). 만지면 이만큼 올라오며 숫자가 나타납니다. */
const LABEL_DROP = 13;

export interface SandboxMasterDialProps {
  language: Language;
  timeMs: number;
  tz: number;
  nowMs: number;
  live?: boolean;
  showNow?: boolean;
  onNow?: () => void;
  onOpenCalendar?: () => void;
  onTimeDragStart?: () => void;
  onTimeChange: (ms: number) => void;
  onTimeCommit?: (ms: number) => void;
  onDateDragStart?: () => void;
  onDatePreview: (ms: number) => void;
  onDateCommit?: (ms: number) => void;
  sunsetMs?: number | null;
  sunsetLabel?: string;
  /** 일출 시각 · 이름표 — 시간 눈금 아래 띠에 해 표시로 그립니다. */
  sunriseMs?: number | null;
  sunriseLabel?: string;
  scoreSamples?: readonly ScoreSample[] | null;
  exposure: number;
  onExposureChange: (ev: number) => void;
  zoomX: number;
  onZoomChange: (x: number) => void;
  onEnterSpace?: () => void;
  onEnterSpaceFromSatellite?: () => void;
  onLandToGround?: () => void;
  stageTelemetry?: StageViewTelemetry;
  onSatelliteDial?: (patch: SatDialPatch) => void;
  onGlobeDial?: (patch: GlobeDialPatch) => void;
  eyeHeightM: number;
  onEyeHeightChange: (m: number) => void;
  manualIso: number | null;
  onIsoChange: (iso: number | null) => void;
  manualShutterS: number | null;
  onShutterChange: (s: number | null) => void;
  expoAdvice: ExposureAdvice | null;
  /** 천체(장노출) · 타임랩스 모드에서 외부 셔터 탭 비활성화 */
  shutterDisabled?: boolean;
  /** 카메라 모드 등에서 숨길 탭 목록 (예: ['date', 'time', 'height']) */
  hiddenParams?: readonly SandboxDialParam[];
  /** 탭 줄 오른쪽 남는 자리에 놓을 내용(시뮬레이션: 날씨·미세먼지). 있으면 탭은 좁은 고정 폭. */
  paramTrailing?: React.ReactNode;
  /** 초기 선택 탭 (기본 'time', hiddenParams에 포함되면 첫 활성 탭으로 자동 대체) */
  initialParam?: SandboxDialParam;
  /** 조작이 멈춘 뒤 지정 시간(ms)이 지나면 자동으로 'time' 탭으로 복귀 */
  autoResetToTimeMs?: number;
  /** 천체 전용: 총 촬영 시간(초) */
  astroDurationSec?: number;
  onAstroDurationChange?: (sec: number) => void;
  /** 천체 전용: 수동 서브셔터(초, null이면 NPF 자동) */
  astroSubShutterSec?: number | null;
  astroAutoSubShutterSec?: number;
  onAstroSubShutterChange?: (sec: number | null) => void;
  /** 타임랩스 전용: 촬영 시간(분) */
  tlDurationMin?: number;
  onTlDurationChange?: (min: number) => void;
  /** 타임랩스 전용: 영상 길이(초) */
  tlVideoSec?: number;
  onTlVideoSecChange?: (sec: number) => void;
}

interface DialTickItem {
  key: string | number;
  /** 정규화 선형 오프셋 (-1.15 ~ +1.15) */
  u: number;
  kind: 'major' | 'mid' | 'minor';
  label?: string;
}

/**
 * 위에서 내려다본 원통형 다이얼 투영:
 * 중심(u=0)에서는 간격이 넓고 선명하며, 양끝(|u|->1)으로 갈수록 원통 곡면을 따라 간격이 좁아지고 투명도가 크게 낮아집니다.
 */
function projectCylinderTick(u: number, width: number): { x: number; scale: number; opacity: number } | null {
  if (!Number.isFinite(u) || Math.abs(u) > 1.04) return null;
  const clamped = Math.max(-1, Math.min(1, u));
  const theta = clamped * (Math.PI * 0.465);
  const sinT = Math.sin(theta) / Math.sin(Math.PI * 0.465);
  const cosT = Math.max(0, Math.cos(theta));
  const x = width / 2 + sinT * (width / 2 - 8);
  const scale = 0.38 + 0.62 * Math.pow(cosT, 1.15);
  const opacity = Math.pow(cosT, 2.45);
  return { x, scale, opacity };
}

function nearestStepIndex(steps: readonly number[], val: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < steps.length; i++) {
    const d = Math.abs(Math.log(Math.max(1e-6, val) / Math.max(1e-6, steps[i])));
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

function buildDiscreteTicks(
  steps: readonly number[],
  curIdx: number,
  prefix: string,
  formatLabel: (val: number) => string,
  span = 5,
  majorStep = 3,
): DialTickItem[] {
  const out: DialTickItem[] = [];
  for (let sub = 0; sub <= (steps.length - 1) * 2; sub++) {
    const stepPos = sub / 2;
    const u = (stepPos - curIdx) / span;
    if (Math.abs(u) > 1.04) continue;
    const isStep = sub % 2 === 0;
    const idx = sub / 2;
    const isMajor = isStep && idx % majorStep === 0;
    out.push({
      key: `${prefix}${sub}`,
      u,
      kind: isMajor ? 'major' : isStep ? 'mid' : 'minor',
      label: isMajor ? formatLabel(steps[idx]) : undefined,
    });
  }
  return out;
}

interface DialTabItem {
  id: SandboxDialParam;
  label: string;
  value: string;
  modified: boolean;
  disabled?: boolean;
}

interface DialSnapshot {
  tabs: DialTabItem[];
  widths: Partial<Record<SandboxDialParam, number>>;
  ts: number;
}

/** 화면 전환(스카이 ↔ 카메라 등) 직후 600ms 안에 새 다이얼이 마운트될 때 탭 추가·제거·리사이즈를 이어서 애니메이션하기 위한 스냅샷. */
let lastDialSnapshot: DialSnapshot | null = null;

/** 탭 하나: 선택 정도(0~1)와 존재/폭 전환을 부드럽게 움직여 모드 전환 시에도 버튼들이 유기적으로 추가·제거·리사이즈됩니다. */
const DialTab: React.FC<{
  tab: DialTabItem;
  selected: boolean;
  disabled: boolean;
  visible: boolean;
  animateEnter: boolean;
  initialW?: number;
  targetW: number;
  ink: ReturnType<typeof useGlassInk>;
  onPress: () => void;
}> = ({ tab, selected, disabled, visible, animateEnter, initialW, targetW, ink, onPress }) => {
  const sel = useRef(new Animated.Value(selected ? 1 : 0)).current;
  const presence = useRef(new Animated.Value(animateEnter ? 0 : (visible ? 1 : 0))).current;
  const widthAnim = useRef(new Animated.Value(animateEnter ? 0 : (initialW ?? (visible ? targetW : 0)))).current;

  useEffect(() => {
    Animated.timing(sel, { toValue: selected ? 1 : 0, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [selected, sel]);

  useEffect(() => {
    Animated.parallel([
      Animated.timing(widthAnim, {
        toValue: visible ? targetW : 0,
        duration: 260,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }),
      Animated.timing(presence, {
        toValue: visible ? 1 : 0,
        duration: visible ? 240 : 180,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }),
    ]).start();
  }, [visible, targetW, presence, widthAnim]);

  const Icon = TAB_ICON[tab.id] ?? Clock;
  const pad = sel.interpolate({ inputRange: [0, 1], outputRange: [0, RING.gap] });
  const off = sel.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  const mark = sel.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1] });
  const markX = sel.interpolate({ inputRange: [0, 1], outputRange: [20, 0] });
  const wrapMargin = presence.interpolate({ inputRange: [0, 1], outputRange: [0, 1.5] });
  const wrapScale = presence.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] });

  return (
    <Animated.View
      pointerEvents={visible ? 'auto' : 'none'}
      style={{
        width: widthAnim,
        marginHorizontal: wrapMargin,
        opacity: presence,
        overflow: 'hidden',
        transform: [{ scale: wrapScale }],
      }}
    >
      <Pressable
        testID={`sb-dial-tab-${tab.id}`}
        disabled={disabled || !visible}
        onPress={onPress}
        accessibilityRole="tab"
        accessibilityState={{ selected, disabled }}
        style={[styles.paramTab, { width: '100%' }, disabled && { opacity: 0.35 }]}
      >
        <Animated.View style={[styles.tabRing, { width: '100%', backgroundColor: ink.flatGlassBg, padding: pad }]}>
          <View style={styles.tabCore}>
            <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: ink.accent, opacity: sel }]} />
            <Animated.View pointerEvents="none" style={[styles.tabWatermark, { opacity: sel, transform: [{ translateX: markX }, { scale: mark }] }]}>
              <Icon size={58} color="rgba(255,255,255,0.34)" strokeWidth={1.6} />
            </Animated.View>
            <Animated.View pointerEvents="none" style={[styles.tabLayer, { opacity: off }]}>
              <Icon size={13} color={tab.modified ? ink.accent : ink.icon} strokeWidth={RING.stroke} />
              <Text numberOfLines={1} style={[styles.paramValueSmall, { color: tab.modified ? ink.accent : ink.text }]}>{tab.value}</Text>
            </Animated.View>
            <Animated.View pointerEvents="none" style={[styles.tabLayer, styles.tabLayerSel, { opacity: sel }]}>
              <Text numberOfLines={1} style={[styles.paramLabel, styles.paramLabelActive, { color: ink.onAccent }]}>{tab.label}</Text>
              <Text numberOfLines={1} style={[styles.paramValue, styles.paramValueActive, { color: ink.onAccent }]}>{tab.value}</Text>
            </Animated.View>
          </View>
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
};

export const SandboxMasterDial: React.FC<SandboxMasterDialProps> = React.memo(({
  language, timeMs, tz, nowMs, live = false, showNow = false, onNow, onOpenCalendar,
  onTimeDragStart, onTimeChange, onTimeCommit, onDateDragStart, onDatePreview, onDateCommit,
  sunsetMs = null, sunsetLabel, sunriseMs = null, sunriseLabel, scoreSamples = null,
  exposure, onExposureChange, zoomX, onZoomChange,
  onEnterSpace, onEnterSpaceFromSatellite, onLandToGround, stageTelemetry = DEFAULT_STAGE_TELEMETRY, onSatelliteDial, onGlobeDial,
  eyeHeightM, onEyeHeightChange, manualIso, onIsoChange, manualShutterS, onShutterChange, expoAdvice,
  shutterDisabled = false, hiddenParams, initialParam = 'time', paramTrailing, autoResetToTimeMs,
  astroDurationSec = 180, onAstroDurationChange, astroSubShutterSec = null, astroAutoSubShutterSec = 10, onAstroSubShutterChange,
  tlDurationMin = 60, onTlDurationChange, tlVideoSec = 10, onTlVideoSecChange,
}) => {
  const [width, setWidth] = useState(RULER_WIDTH);
  const ink = useGlassInk();
  const accent = ink.accent;
  const lr = ink.lineRGB.map(Math.round).join(',');
  const isParamAvailable = useCallback((p: SandboxDialParam): boolean => {
    if (hiddenParams && hiddenParams.includes(p)) return false;
    if (shutterDisabled && p === 'shutter') return false;
    if (p === 'astroDuration') return !!onAstroDurationChange;
    if (p === 'astroSubShutter') return !!onAstroSubShutterChange;
    if (p === 'tlDuration') return !!onTlDurationChange;
    if (p === 'tlVideoSec') return !!onTlVideoSecChange;
    if (p === 'satAlt' || p === 'satZoom' || p === 'satTilt' || p === 'satYaw' || p === 'satExag') return !!onSatelliteDial;
    if (p === 'spaceDist' || p === 'spaceZoom' || p === 'spaceLon' || p === 'spaceLat') return !!onGlobeDial;
    return true;
  }, [hiddenParams, shutterDisabled, onAstroDurationChange, onAstroSubShutterChange, onTlDurationChange, onTlVideoSecChange, onSatelliteDial, onGlobeDial]);

  const firstVisibleParam = useMemo<SandboxDialParam>(() => {
    if (isParamAvailable(initialParam)) return initialParam;
    return ALL_DIAL_PARAMS.find(isParamAvailable) ?? 'ev';
  }, [initialParam, isParamAvailable]);

  const [activeParam, setActiveParam] = useState<SandboxDialParam>(firstVisibleParam);
  const [dialDragging, setDialDragging] = useState(false);
  const [interactionNonce, setInteractionNonce] = useState(0);
  const bumpInteraction = useCallback(() => setInteractionNonce(n => n + 1), []);

  useEffect(() => {
    if (!isParamAvailable(activeParam)) {
      setActiveParam(firstVisibleParam);
    }
  }, [activeParam, firstVisibleParam, isParamAvailable]);

  // 샌드박스 · 시뮬레이션에서는 조작이 멈춘 뒤 일정 시간이 지나면 기본 '시간' 탭으로 자동 복귀합니다.
  useEffect(() => {
    if (!autoResetToTimeMs || autoResetToTimeMs <= 0) return;
    if (activeParam === 'time' || dialDragging) return;
    if (hiddenParams && hiddenParams.includes('time')) return;
    const id = setTimeout(() => setActiveParam('time'), autoResetToTimeMs);
    return () => clearTimeout(id);
  }, [autoResetToTimeMs, activeParam, dialDragging, hiddenParams, interactionNonce]);

  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());
  const spinAnim = useRef(new Animated.Value(0)).current;
  // 쓰는 동안(1) 눈금이 올라오고 숫자가 나타남, 손을 떼면 잠시 뒤 다시 내려가 숫자가 사라짐(0).
  const rise = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(rise, {
      toValue: dialDragging ? 1 : 0,
      duration: dialDragging ? 140 : 260,
      delay: dialDragging ? 0 : 800,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [dialDragging, rise]);
  // 항목이 바뀌면 눈금이 살짝 모였다 퍼지며 새로 나타남.
  const swap = useRef(new Animated.Value(1)).current;
  const swapFirst = useRef(true);
  useEffect(() => {
    if (swapFirst.current) { swapFirst.current = false; return; }
    swap.setValue(0);
    Animated.timing(swap, { toValue: 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [activeParam, swap]);
  const swapScale = swap.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] });
  const labelsOpacity = Animated.multiply(rise, swap);
  const riseY = rise.interpolate({ inputRange: [0, 1], outputRange: [LABEL_DROP, 0] });
  const fallOpacity = rise.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });

  const isLiveTicking = live && scrubMs === null && Math.abs(timeMs - liveNowMs) <= 65_000;

  useEffect(() => {
    if (!isLiveTicking) return;
    setLiveNowMs(Date.now());
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      const now = Date.now();
      const delay = 1000 - (now % 1000) + 16;
      timer = setTimeout(() => {
        setLiveNowMs(Date.now());
        schedule();
      }, delay);
    };
    schedule();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [isLiveTicking]);

  useEffect(() => {
    if (!isLiveTicking) {
      spinAnim.stopAnimation();
      spinAnim.setValue(0);
      return;
    }
    spinAnim.setValue(0);
    const loop = Animated.loop(
      Animated.timing(spinAnim, {
        toValue: 1,
        duration: 3600,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [isLiveTicking, spinAnim]);

  const displayMs = scrubMs ?? (isLiveTicking ? liveNowMs : timeMs);
  const effIso = manualIso ?? expoAdvice?.iso ?? 100;
  const effShutterS = manualShutterS ?? expoAdvice?.shutterS ?? (1 / 125);
  const effAstroSubS = astroSubShutterSec ?? astroAutoSubShutterSec;

  const curState = {
    activeParam, displayMs, timeMs, live, exposure, zoomX, eyeHeightM, effIso, effShutterS, manualIso, manualShutterS,
    astroDurationSec, astroSubShutterSec, effAstroSubS, tlDurationMin, tlVideoSec, bumpInteraction,
    onTimeDragStart, onTimeChange, onTimeCommit, onDateDragStart, onDatePreview, onDateCommit, onExposureChange, onZoomChange,
    onEnterSpace, onEnterSpaceFromSatellite, onLandToGround, stageTelemetry, onSatelliteDial, onGlobeDial,
    onEyeHeightChange, onIsoChange, onShutterChange, onAstroDurationChange, onAstroSubShutterChange, onTlDurationChange, onTlVideoSecChange,
  };
  const stateRef = useRef(curState);
  stateRef.current = curState;

  const trackRef = useRef<View>(null);
  const trackRectRef = useRef({ left: 0, width: RULER_WIDTH });
  const measureTrack = useCallback(() => {
    trackRef.current?.measureInWindow?.((x, _y, w) => {
      if (w > 0) trackRectRef.current = { left: x, width: w };
    });
  }, []);

  const dragStartRef = useRef<{
    param: SandboxDialParam;
    ms: number;
    lastMs: number;
    ev: number;
    zoomT: number;
    lastZoomVal: number;
    spaceTriggered: boolean;
    eyeT: number;
    stageVal: number;
    stageLastVal: number;
    isoIdx: number;
    shutterIdx: number;
    stepIdx: number;
    lastQuant: number;
    lastEmitTs: number;
  }>({
    param: 'time',
    ms: timeMs,
    lastMs: timeMs,
    ev: 0,
    zoomT: 0,
    lastZoomVal: 1,
    spaceTriggered: false,
    eyeT: 0,
    stageVal: 0,
    stageLastVal: 0,
    isoIdx: 0,
    shutterIdx: 0,
    stepIdx: 0,
    lastQuant: 0,
    lastEmitTs: 0,
  });

  const autoRef = useRef<{
    dir: -1 | 0 | 1;
    enteredAt: number;
    lastFrameAt: number;
    lastHapticAt: number;
    lastDx: number;
    lastWinX: number;
    fracDays: number;
    rafId: number | null;
  }>({
    dir: 0,
    enteredAt: 0,
    lastFrameAt: 0,
    lastHapticAt: 0,
    lastDx: 0,
    lastWinX: 0,
    fracDays: 0,
    rafId: null,
  });

  const stopAutoScroll = useCallback(() => {
    const a = autoRef.current;
    if (a.rafId !== null) {
      cancelAnimationFrame(a.rafId);
      a.rafId = null;
    }
    a.dir = 0;
    a.fracDays = 0;
  }, []);

  const stepAutoScroll = useCallback(() => {
    const a = autoRef.current;
    a.rafId = null;
    if (a.dir === 0) return;
    const now = Date.now();
    const dt = Math.min(0.05, Math.max(0, (now - a.lastFrameAt) / 1000));
    a.lastFrameAt = now;
    const rect = trackRectRef.current;
    const edge = edgeAutoScroll(a.lastWinX - rect.left, rect.width, a.lastDx, now - a.enteredAt);
    const st = stateRef.current;
    const ds = dragStartRef.current;
    if (edge.dir === 0 || (ds.param !== 'time' && ds.param !== 'date')) {
      stopAutoScroll();
      return;
    }
    if (edge.intensity > 0 && dt > 0) {
      if (ds.param === 'time') {
        ds.ms += edge.dir * edge.intensity * EDGE_TIME_MAX_MS_PER_SEC * dt;
        const ms = dragTimeMs(ds.ms, a.lastDx, { pxPerHour: 96, snapMin: 1 });
        if (ms !== ds.lastMs) {
          const prevH = Math.floor(ds.lastMs / HOUR_MS);
          const nextH = Math.floor(ms / HOUR_MS);
          if (prevH !== nextH && now - a.lastHapticAt >= 90) {
            a.lastHapticAt = now;
            hapticTick();
          }
          ds.lastMs = ms;
          ds.lastQuant = Math.floor(ms / (5 * MIN_MS));
          setScrubMs(ms);
          emitScrubTime(ms);
          if (now - ds.lastEmitTs >= 200) {
            ds.lastEmitTs = now;
            st.onTimeChange(ms);
          }
        }
      } else if (ds.param === 'date') {
        a.fracDays += edge.dir * edge.intensity * EDGE_DATE_MAX_DAYS_PER_SEC * dt;
        const whole = Math.trunc(a.fracDays);
        if (whole !== 0) {
          a.fracDays -= whole;
          ds.ms += whole * DAY_MS;
          const daySteps = Math.max(-30, Math.min(30, Math.round(-a.lastDx / 26)));
          const nextMs = ds.ms + daySteps * DAY_MS;
          if (nextMs !== ds.lastMs) {
            ds.lastMs = nextMs;
            setScrubMs(nextMs);
            emitScrubTime(nextMs);
            if (now - a.lastHapticAt >= 90) {
              a.lastHapticAt = now;
              hapticTick();
            }
          }
        }
      }
    }
    a.rafId = requestAnimationFrame(stepAutoScroll);
  }, [stopAutoScroll]);

  useEffect(() => () => {
    stopAutoScroll();
  }, [stopAutoScroll]);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 3 && Math.abs(g.dx) > Math.abs(g.dy),
        onPanResponderTerminationRequest: (_, g) => Math.abs(g.dy) > 10 && Math.abs(g.dy) > Math.abs(g.dx) * 1.5 && Math.abs(g.dx) < 10,
        onPanResponderGrant: () => {
          stopAutoScroll();
          measureTrack();
          autoRef.current.lastDx = 0;
          const st = stateRef.current;
          const startMs = st.live ? Date.now() : st.timeMs;
          const isoIdx = nearestStepIndex(ISO_STEPS, st.effIso);
          const shutterIdx = nearestStepIndex(SHUTTER_STEPS, st.effShutterS);
          const stepIdx =
            st.activeParam === 'astroDuration'
              ? Math.max(0, ASTRO_DURATION_CHIPS_SEC.indexOf(nearestDurationChip(st.astroDurationSec)))
              : st.activeParam === 'astroSubShutter'
                ? nearestStepIndex(ASTRO_SUB_STEPS_SEC, st.effAstroSubS)
                : st.activeParam === 'tlDuration'
                  ? nearestStepIndex(DURATION_MIN_CHOICES, st.tlDurationMin)
                  : st.activeParam === 'tlVideoSec'
                    ? nearestStepIndex(VIDEO_SEC_CHOICES, st.tlVideoSec)
                    : 0;
          const stageVal = initialStageDragVal(st.activeParam, st.stageTelemetry);
          dragStartRef.current = {
            param: st.activeParam,
            ms: startMs,
            lastMs: startMs,
            ev: st.exposure,
            zoomT: valueToT(st.zoomX, ZOOM_DIAL_RANGE),
            lastZoomVal: st.zoomX,
            spaceTriggered: false,
            eyeT: valueToT(st.eyeHeightM, EYE_RANGE),
            stageVal,
            stageLastVal: stageVal,
            isoIdx,
            shutterIdx,
            stepIdx,
            lastQuant:
              st.activeParam === 'time'
                ? Math.floor(startMs / (5 * MIN_MS))
                : st.activeParam === 'date'
                  ? 0
                  : st.activeParam === 'ev'
                    ? Math.round(st.exposure * 10)
                    : st.activeParam === 'zoom'
                      ? Math.round(valueToT(st.zoomX, ZOOM_DIAL_RANGE) * 40)
                      : st.activeParam === 'height'
                        ? Math.round(valueToT(st.eyeHeightM, EYE_RANGE) * 40)
                        : st.activeParam === 'iso'
                          ? isoIdx
                          : st.activeParam === 'shutter'
                            ? shutterIdx
                            : Math.round(stageVal * 40) || stepIdx,
            lastEmitTs: 0,
          };
          setDialDragging(true);
          if (st.activeParam === 'time') {
            setScrubMs(startMs);
            st.onTimeDragStart?.();
          } else if (st.activeParam === 'date') {
            setScrubMs(startMs);
            st.onDateDragStart?.();
          }
        },
        onPanResponderMove: (_, g) => {
          const st = stateRef.current;
          const ds = dragStartRef.current;
          const now = Date.now();
          const winX = g.moveX !== 0 ? g.moveX : g.x0 + g.dx;
          autoRef.current.lastDx = g.dx;
          autoRef.current.lastWinX = winX;

          if (ds.param === 'time') {
            const ms = dragTimeMs(ds.ms, g.dx, { pxPerHour: 96, snapMin: 1 });
            const q = Math.floor(ms / (5 * MIN_MS));
            if (q !== ds.lastQuant) {
              const prevH = Math.floor((ds.lastQuant * 5) / 60);
              const nextH = Math.floor((q * 5) / 60);
              if (prevH !== nextH) hapticTickMajor();
              else hapticTick();
              ds.lastQuant = q;
            }
            ds.lastMs = ms;
            setScrubMs(ms);
            emitScrubTime(ms);
            if (now - ds.lastEmitTs >= 200) {
              ds.lastEmitTs = now;
              st.onTimeChange(ms);
            }
            const rect = trackRectRef.current;
            const edge = edgeAutoScroll(winX - rect.left, rect.width, g.dx, 0);
            if (edge.dir !== 0) {
              if (autoRef.current.dir !== edge.dir) {
                autoRef.current.dir = edge.dir;
                autoRef.current.enteredAt = now;
                autoRef.current.lastFrameAt = now;
              }
              if (autoRef.current.rafId === null) {
                autoRef.current.rafId = requestAnimationFrame(stepAutoScroll);
              }
            } else {
              stopAutoScroll();
            }
            return;
          }

          if (ds.param === 'date') {
            // 손가락을 왼쪽(-dx)으로 밀면 다음 날(+step) — 드래그 중에는 UI만 갱신하고 릴리즈 시 커밋
            const daySteps = Math.max(-30, Math.min(30, Math.round(-g.dx / 26)));
            if (daySteps !== ds.lastQuant) {
              if (daySteps % 7 === 0) hapticTickMajor();
              else hapticTick();
              ds.lastQuant = daySteps;
              const nextMs = ds.ms + daySteps * DAY_MS;
              ds.lastMs = nextMs;
              setScrubMs(nextMs);
              emitScrubTime(nextMs);
            }
            const rect = trackRectRef.current;
            const edge = edgeAutoScroll(winX - rect.left, rect.width, g.dx, 0);
            if (edge.dir !== 0) {
              if (autoRef.current.dir !== edge.dir) {
                autoRef.current.dir = edge.dir;
                autoRef.current.enteredAt = now;
                autoRef.current.lastFrameAt = now;
                autoRef.current.fracDays = 0;
              }
              if (autoRef.current.rafId === null) {
                autoRef.current.rafId = requestAnimationFrame(stepAutoScroll);
              }
            } else {
              stopAutoScroll();
            }
            return;
          }

          if (ds.param === 'ev') {
            const rawEv = Math.max(-2.0, Math.min(2.0, ds.ev - g.dx / 72));
            const snappedEv = Math.round(rawEv * 10) / 10;
            const q = Math.round(snappedEv * 10);
            if (q !== ds.lastQuant) {
              if (q % 5 === 0) hapticTickMajor();
              else hapticTick();
              ds.lastQuant = q;
              st.onExposureChange(Object.is(snappedEv, -0) ? 0 : snappedEv);
            }
            return;
          }

          if (ds.param === 'zoom') {
            const nextT = Math.max(0, Math.min(1, ds.zoomT - g.dx / 240));
            // 프리셋 줌 눈금 근처에서는 자석처럼 스냅
            let magnetPreset: number | null = null;
            let bestDist = 0.036;
            for (const preset of ZOOM_MAJOR_MARKS) {
              const pt = valueToT(preset, ZOOM_DIAL_RANGE);
              const d = Math.abs(nextT - pt);
              if (d < bestDist) {
                bestDist = d;
                magnetPreset = preset;
              }
            }
            const val = magnetPreset ?? roundZoom(tToValue(nextT, ZOOM_DIAL_RANGE));
            ds.lastZoomVal = val;
            const q = magnetPreset != null ? 10000 + Math.round(magnetPreset * 10) : Math.round(nextT * 45);
            if (q !== ds.lastQuant) {
              if (magnetPreset != null || q % 9 === 0) hapticTickMajor();
              else hapticTick();
              ds.lastQuant = q;
              if (magnetPreset != null) {
                ds.lastEmitTs = now;
                st.onZoomChange(val);
                return;
              }
            }
            if (now - ds.lastEmitTs >= 32) {
              ds.lastEmitTs = now;
              st.onZoomChange(val);
            }
            return;
          }

          if (ds.param === 'height') {
            if (st.onEnterSpace && ds.eyeT >= 0.98 && -g.dx > 52 && !ds.spaceTriggered) {
              ds.spaceTriggered = true;
              hapticTickMajor();
              st.onEnterSpace();
              return;
            }
            const nextT = Math.max(0, Math.min(1, ds.eyeT - g.dx / 240));
            const q = Math.round(nextT * 45);
            if (q !== ds.lastQuant) {
              if (q % 9 === 0) hapticTickMajor();
              else hapticTick();
              ds.lastQuant = q;
            }
            if (now - ds.lastEmitTs >= 32) {
              ds.lastEmitTs = now;
              const val = roundEye(tToValue(nextT, EYE_RANGE));
              st.onEyeHeightChange(val);
            }
            return;
          }

          if (handleStageDialMove(ds, g.dx, now, st, hapticTick, hapticTickMajor)) return;

          if (ds.param === 'iso') {
            const deltaSteps = Math.round(-g.dx / 18);
            const idx = Math.max(0, Math.min(ISO_STEPS.length - 1, ds.isoIdx + deltaSteps));
            if (idx !== ds.lastQuant) {
              if (idx % 3 === 0) hapticTickMajor();
              else hapticTick();
              ds.lastQuant = idx;
              st.onIsoChange(ISO_STEPS[idx]);
            }
            return;
          }

          if (ds.param === 'shutter') {
            const deltaSteps = Math.round(-g.dx / 14);
            const idx = Math.max(0, Math.min(SHUTTER_STEPS.length - 1, ds.shutterIdx + deltaSteps));
            if (idx !== ds.lastQuant) {
              if (idx % 3 === 0) hapticTickMajor();
              else hapticTick();
              ds.lastQuant = idx;
              st.onShutterChange(SHUTTER_STEPS[idx]);
            }
            return;
          }

          const discreteMap: Partial<Record<SandboxDialParam, { steps: readonly number[]; onSelect?: (v: number) => void }>> = {
            astroDuration: { steps: ASTRO_DURATION_CHIPS_SEC, onSelect: st.onAstroDurationChange },
            astroSubShutter: { steps: ASTRO_SUB_STEPS_SEC, onSelect: st.onAstroSubShutterChange },
            tlDuration: { steps: DURATION_MIN_CHOICES, onSelect: st.onTlDurationChange },
            tlVideoSec: { steps: VIDEO_SEC_CHOICES, onSelect: st.onTlVideoSecChange },
          };
          const discrete = discreteMap[ds.param];
          if (discrete?.onSelect) {
            const deltaSteps = Math.round(-g.dx / 20);
            const idx = Math.max(0, Math.min(discrete.steps.length - 1, ds.stepIdx + deltaSteps));
            if (idx !== ds.lastQuant) {
              if (idx % 3 === 0) hapticTickMajor();
              else hapticTick();
              ds.lastQuant = idx;
              discrete.onSelect(discrete.steps[idx]);
            }
          }
        },
        onPanResponderRelease: (_, g) => {
          stopAutoScroll();
          markDragEnd();
          setDialDragging(false);
          const st = stateRef.current;
          st.bumpInteraction();
          const ds = dragStartRef.current;
          if (ds.param === 'time') {
            const finalMs = ds.lastMs;
            setScrubMs(null);
            st.onTimeChange(finalMs);
            st.onTimeCommit?.(finalMs);
          } else if (ds.param === 'date') {
            const finalMs = ds.lastMs;
            setScrubMs(null);
            st.onDatePreview(finalMs);
            st.onDateCommit?.(finalMs);
          } else if (ds.param === 'zoom') {
            st.onZoomChange(ds.lastZoomVal);
          } else if (ds.param === 'height' && !ds.spaceTriggered) {
            const nextT = Math.max(0, Math.min(1, ds.eyeT - g.dx / 240));
            st.onEyeHeightChange(roundEye(tToValue(nextT, EYE_RANGE)));
          } else { handleStageDialRelease(ds, st.stageTelemetry, st); }
        },
        onPanResponderTerminate: () => {
          stopAutoScroll();
          markDragEnd();
          setDialDragging(false);
          const st = stateRef.current;
          st.bumpInteraction();
          const ds = dragStartRef.current;
          if (ds.param === 'date') {
            const finalMs = ds.lastMs;
            setScrubMs(null);
            st.onDatePreview(finalMs);
            st.onDateCommit?.(finalMs);
          } else if (ds.param === 'time') {
            const finalMs = ds.lastMs;
            setScrubMs(null);
            st.onTimeChange(finalMs);
            st.onTimeCommit?.(finalMs);
          } else {
            setScrubMs(null);
          }
        },
      }),
    [measureTrack, stopAutoScroll, stepAutoScroll],
  );

  // ── 7개 항목 현재 표시 텍스트 ──
  const dateValText = useMemo(() => {
    const d = new Date(displayMs + tz * HOUR_MS);
    return `${d.getUTCMonth() + 1}.${String(d.getUTCDate()).padStart(2, '0')}`;
  }, [displayMs, tz]);
  const timeValText = useMemo(() => timeText(displayMs, tz, false), [displayMs, tz]);
  const evValText = `${exposure > 0 ? '+' : ''}${exposure.toFixed(1)}`;
  const zoomValText = fmtZoom(zoomX);
  const heightValText = fmtEye(eyeHeightM).replace(' m', 'm');
  const isoValText = manualIso != null ? String(manualIso) : `${effIso}A`;
  const shutterValText = manualShutterS != null ? shutterLabel(manualShutterS) : `${shutterLabel(effShutterS)}A`;

  const lang = language as 'ko' | 'en' | 'ja';
  const paramTabs: Array<{
    id: SandboxDialParam;
    label: string;
    value: string;
    modified: boolean;
    disabled?: boolean;
  }> = [
    {
      id: 'date',
      label: L3(language, '날짜', 'DATE', '日付'),
      value: dateValText,
      modified: Math.abs(displayMs - nowMs) > DAY_MS * 0.8,
    },
    {
      id: 'time',
      label: L3(language, '시간', 'TIME', '時間'),
      value: timeValText,
      modified: !isLiveTicking && Math.abs(displayMs - nowMs) > 65_000,
    },
    {
      id: 'ev',
      label: L3(language, '노출', 'EV', '露出'),
      value: evValText,
      modified: Math.abs(exposure) >= 0.05,
    },
    {
      id: 'zoom',
      label: L3(language, '줌', 'ZOOM', 'ズーム'),
      value: zoomValText,
      modified: Math.abs(zoomX - 1) >= 0.05,
    },
    {
      id: 'height',
      label: L3(language, '높이', 'HGT', '高さ'),
      value: heightValText,
      modified: Math.abs(eyeHeightM - 1.6) >= 0.15,
    },
    {
      id: 'iso',
      label: 'ISO',
      value: isoValText,
      modified: manualIso != null,
    },
    {
      id: 'shutter',
      label: L3(language, '셔터', 'SHTR', 'SS'),
      value: shutterDisabled ? '—' : shutterValText,
      modified: !shutterDisabled && manualShutterS != null,
      disabled: shutterDisabled,
    },
  ];
  if (onAstroDurationChange) {
    paramTabs.push({
      id: 'astroDuration',
      label: L3(language, '총노출', 'TOTAL', '総露光'),
      value: formatDurationLabel(astroDurationSec, lang),
      modified: astroDurationSec !== 180,
    });
  }
  if (onAstroSubShutterChange) {
    paramTabs.push({
      id: 'astroSubShutter',
      label: L3(language, '서브SS', 'SUB', 'サブSS'),
      value: astroSubShutterSec != null ? `${astroSubShutterSec}s` : `${Math.round(astroAutoSubShutterSec)}sA`,
      modified: astroSubShutterSec != null,
    });
  }
  if (onTlDurationChange) {
    paramTabs.push({
      id: 'tlDuration',
      label: L3(language, '촬영', 'CAPTURE', '撮影'),
      value: durationLabel(tlDurationMin, language),
      modified: tlDurationMin !== 60,
    });
  }
  if (onTlVideoSecChange) {
    paramTabs.push({
      id: 'tlVideoSec',
      label: L3(language, '영상', 'VIDEO', '動画'),
      value: `${Math.round(tlVideoSec)}${L3(language, '초', 's', '秒')}`,
      modified: Math.round(tlVideoSec) !== 10,
    });
  }
  if (onSatelliteDial || onGlobeDial) paramTabs.push(...buildStageParamTabs(language, stageTelemetry, !!onSatelliteDial, !!onGlobeDial));
  const visibleParamTabs = hiddenParams && hiddenParams.length > 0
    ? paramTabs.filter(tab => !hiddenParams.includes(tab.id))
    : paramTabs;

  // ── 활성 항목에 따른 촘촘한 다이얼 눈금 생성 ──
  const dialTicks = useMemo<DialTickItem[]>(() => {
    const out: DialTickItem[] = [];
    if (activeParam === 'time') {
      // 반경 ±2.5시간, 5분 간격으로 매우 촘촘하게 (총 61개 눈금)
      const spanMs = 2.5 * HOUR_MS;
      const stepMs = 5 * MIN_MS;
      const off = tz * HOUR_MS;
      const centerSnap = isLiveTicking ? displayMs : Math.round(displayMs / MIN_MS) * MIN_MS;
      const lo = centerSnap - spanMs;
      const hi = centerSnap + spanMs;
      let t = Math.ceil((lo + off) / stepMs) * stepMs - off;
      for (; t <= hi; t += stepMs) {
        const u = (t - centerSnap) / spanMs;
        const d = new Date(t + off);
        const m = d.getUTCMinutes();
        const kind = m === 0 ? 'major' : m % 15 === 0 ? 'mid' : 'minor';
        const label = m === 0 ? `${String(d.getUTCHours()).padStart(2, '0')}:00` : undefined;
        out.push({ key: t, u, kind, label });
      }
      return out;
    }

    if (activeParam === 'date') {
      // ±7일 (6시간 단위 보조 눈금 + 자정마다 날짜 주요 눈금)
      for (let q = -28; q <= 28; q++) {
        const u = q / 14;
        if (Math.abs(u) > 1.04) continue;
        const isDay = q % 4 === 0;
        const dayShift = q / 4;
        const targetMs = displayMs + dayShift * DAY_MS;
        out.push({
          key: `d${q}`,
          u,
          kind: isDay ? 'major' : q % 2 === 0 ? 'mid' : 'minor',
          label: isDay && Math.abs(dayShift) <= 3 ? dateShort(targetMs, tz, language).split(' ')[0] : undefined,
        });
      }
      return out;
    }

    if (activeParam === 'ev') {
      // -2.0 ~ +2.0 EV, 0.1 EV 단위 눈금 (총 41개)
      for (let i = -20; i <= 20; i++) {
        const v = i / 10;
        const u = (v - exposure) / 1.5;
        if (Math.abs(u) > 1.04) continue;
        const isMajor = i % 5 === 0;
        out.push({
          key: `ev${i}`,
          u,
          kind: isMajor ? 'major' : 'minor',
          label: isMajor ? `${v > 0 ? '+' : ''}${v.toFixed(1)}` : undefined,
        });
      }
      return out;
    }

    const stageTicks = buildStageDialTicks(activeParam as StageDialParamId, stageTelemetry, language);
    if (stageTicks) return stageTicks;

    if (activeParam === 'zoom') {
      const curT = valueToT(zoomX, ZOOM_DIAL_RANGE);
      const totalSub = 60;
      for (let i = 0; i <= totalSub; i++) {
        const t = i / totalSub;
        const u = (t - curT) / 0.45;
        if (Math.abs(u) > 1.04) continue;
        let nearMajor: number | null = null;
        for (const m of ZOOM_MAJOR_MARKS) {
          if (Math.abs(valueToT(m, ZOOM_DIAL_RANGE) - t) < 0.5 / totalSub) {
            nearMajor = m;
            break;
          }
        }
        out.push({
          key: `z${i}`,
          u,
          kind: nearMajor != null ? 'major' : i % 3 === 0 ? 'mid' : 'minor',
          label: nearMajor != null ? fmtZoom(nearMajor) : undefined,
        });
      }
      return out;
    }

    if (activeParam === 'height') {
      const curT = valueToT(eyeHeightM, EYE_RANGE);
      if (onEnterSpace) {
        const spaceU = (1.11 - curT) / 0.45;
        if (Math.abs(spaceU) <= 1.04) {
          out.push({
            key: 'h-space',
            u: spaceU,
            kind: 'major',
            label: L3(language, '우주↗', 'Space↗', '宇宙↗'),
          });
        }
      }
      const totalSub = 60;
      for (let i = 0; i <= totalSub; i++) {
        const t = i / totalSub;
        const u = (t - curT) / 0.45;
        if (Math.abs(u) > 1.04) continue;
        let nearMajor: number | null = null;
        for (const m of EYE_MAJOR_MARKS) {
          if (Math.abs(valueToT(m, EYE_RANGE) - t) < 0.5 / totalSub) {
            nearMajor = m;
            break;
          }
        }
        out.push({
          key: `h${i}`,
          u,
          kind: nearMajor != null ? 'major' : i % 3 === 0 ? 'mid' : 'minor',
          label: nearMajor != null ? `${nearMajor}m` : undefined,
        });
      }
      return out;
    }

    if (activeParam === 'iso') {
      const curIdx = nearestStepIndex(ISO_STEPS, effIso);
      // 각 스텝 사이에 보조 눈금 2개씩 넣어 촘촘한 다이얼 구성
      for (let sub = 0; sub <= (ISO_STEPS.length - 1) * 2; sub++) {
        const stepPos = sub / 2;
        const u = (stepPos - curIdx) / 5.5;
        if (Math.abs(u) > 1.04) continue;
        const isStep = sub % 2 === 0;
        const idx = sub / 2;
        const isMajor = isStep && idx % 3 === 0;
        out.push({
          key: `iso${sub}`,
          u,
          kind: isMajor ? 'major' : isStep ? 'mid' : 'minor',
          label: isMajor ? String(ISO_STEPS[idx]) : undefined,
        });
      }
      return out;
    }

    if (activeParam === 'astroDuration') {
      const idx = Math.max(0, ASTRO_DURATION_CHIPS_SEC.indexOf(nearestDurationChip(astroDurationSec)));
      return buildDiscreteTicks(ASTRO_DURATION_CHIPS_SEC, idx, 'ad', v => formatDurationLabel(v, lang), 5, 3);
    }

    if (activeParam === 'astroSubShutter') {
      const idx = nearestStepIndex(ASTRO_SUB_STEPS_SEC, effAstroSubS);
      return buildDiscreteTicks(ASTRO_SUB_STEPS_SEC, idx, 'as', v => `${v}s`, 5, 3);
    }

    if (activeParam === 'tlDuration') {
      const idx = nearestStepIndex(DURATION_MIN_CHOICES, tlDurationMin);
      return buildDiscreteTicks(DURATION_MIN_CHOICES, idx, 'td', v => durationLabel(v, language), 5, 3);
    }

    if (activeParam === 'tlVideoSec') {
      const idx = nearestStepIndex(VIDEO_SEC_CHOICES, tlVideoSec);
      return buildDiscreteTicks(VIDEO_SEC_CHOICES, idx, 'tv', v => `${v}${L3(language, '초', 's', '秒')}`, 5, 3);
    }

    // shutter
    const curIdx = nearestStepIndex(SHUTTER_STEPS, effShutterS);
    for (let i = 0; i < SHUTTER_STEPS.length; i++) {
      const u = (i - curIdx) / 9;
      if (Math.abs(u) > 1.04) continue;
      const isMajor = i % 3 === 0;
      out.push({
        key: `sh${i}`,
        u,
        kind: isMajor ? 'major' : 'minor',
        label: i % 6 === 0 ? shutterLabel(SHUTTER_STEPS[i]) : undefined,
      });
    }
    return out;
  }, [activeParam, displayMs, tz, isLiveTicking, language, lang, exposure, zoomX, eyeHeightM, effIso, effShutterS, astroDurationSec, effAstroSubS, tlDurationMin, tlVideoSec, onEnterSpace, stageTelemetry]);

  const trackCenterMs = isLiveTicking ? displayMs : Math.round(displayMs / MIN_MS) * MIN_MS;
  // 눈금 아래 띠: 노을 점수(밝아짐) 띠 + 일출 · 일몰 표시. 눈금과 같은 원통 투영(±2.5시간)으로 위치를 맞춥니다.
  const TIME_SPAN_MS = 2.5 * HOUR_MS;
  const band = useMemo(() => {
    if (activeParam !== 'time' || !scoreSamples || scoreSamples.length < 2) return [];
    const sorted = [...scoreSamples].filter(x => Number.isFinite(x.t)).sort((p, q) => p.t - q.t);
    const out: Array<{ x0: number; x1: number; a: number }> = [];
    for (let i = 1; i < sorted.length; i++) {
      const p0 = sorted[i - 1], p1 = sorted[i];
      if (p0.score == null || p1.score == null) continue;
      const avg = (p0.score + p1.score) / 2;
      if (!(avg > 0)) continue;
      const u0 = (p0.t - trackCenterMs) / TIME_SPAN_MS, u1 = (p1.t - trackCenterMs) / TIME_SPAN_MS;
      if (u1 < -1.04 || u0 > 1.04) continue;
      const a0 = projectCylinderTick(Math.max(-1, u0), width), a1 = projectCylinderTick(Math.min(1, u1), width);
      if (!a0 || !a1 || a1.x <= a0.x) continue;
      out.push({ x0: a0.x, x1: a1.x, a: Math.min(1, avg / 100) * ((a0.opacity + a1.opacity) / 2) });
    }
    return out;
  }, [activeParam, scoreSamples, trackCenterMs, width]);
  const sunMarks = useMemo(() => {
    if (activeParam !== 'time') return [];
    const out: Array<{ key: string; x: number; opacity: number; label?: string }> = [];
    for (const [key, ms, label] of [['rise', sunriseMs, sunriseLabel], ['set', sunsetMs, sunsetLabel]] as const) {
      if (ms == null) continue;
      const p = projectCylinderTick((ms - trackCenterMs) / TIME_SPAN_MS, width);
      if (p && p.opacity > 0.05) out.push({ key, x: p.x, opacity: p.opacity, label });
    }
    return out;
  }, [activeParam, sunriseMs, sunsetMs, sunriseLabel, sunsetLabel, trackCenterMs, width]);

  // ── 현재 선택된 항목의 중앙 읽음 문자열 ──
  const activeHeadline = useMemo(() => {
    switch (activeParam) {
      case 'date':
        return `${dateLabel(displayMs, nowMs, tz, language)} · ${dateShort(displayMs, tz, language)}`;
      case 'time':
        return timeText(displayMs, tz, isLiveTicking);
      case 'ev':
        return `${L3(language, '노출 보정', 'Exposure', '露出補正')} ${exposure > 0 ? '+' : ''}${exposure.toFixed(1)} EV`;
      case 'zoom': {
        const mm = Math.round(24 * zoomX);
        return `${fmtZoom(zoomX)} · ≈ ${mm}mm`;
      }
      case 'height':
        return `${L3(language, '카메라 높이', 'Eye Height', 'カメラ高さ')} ${fmtEye(eyeHeightM)}`;
      case 'iso':
        return `ISO ${effIso}${manualIso == null ? ` (${L3(language, '자동', 'Auto', '自動')})` : ''}`;
      case 'shutter':
        return `${shutterLabel(effShutterS)}${manualShutterS == null ? ` (${L3(language, '자동', 'Auto', '自動')})` : ''}`;
      case 'astroDuration':
        return `${L3(language, '총 촬영 시간', 'Total Exposure', '総露光時間')} ${formatDurationLabel(astroDurationSec, lang)}`;
      case 'astroSubShutter':
        return `${L3(language, '서브셔터', 'Sub-Shutter', 'サブSS')} ${effAstroSubS}s${astroSubShutterSec == null ? ` (${L3(language, '자동', 'Auto', '自動')})` : ''}`;
      case 'tlDuration':
        return `${L3(language, '촬영 시간', 'Capture Window', '撮影時間')} ${durationLabel(tlDurationMin, language)}`;
      case 'tlVideoSec':
        return `${L3(language, '영상 길이', 'Video Length', '動画の長さ')} ${Math.round(tlVideoSec)}${L3(language, '초', 's', '秒')}`;
      default:
        return formatStageHeadline(activeParam, stageTelemetry, language) ?? '';
    }
  }, [activeParam, displayMs, nowMs, tz, language, lang, isLiveTicking, exposure, zoomX, eyeHeightM, effIso, manualIso, effShutterS, manualShutterS, astroDurationSec, effAstroSubS, astroSubShutterSec, tlDurationMin, tlVideoSec, stageTelemetry]);

  const tabWidth = (sel: boolean): number => {
    const n = visibleParamTabs.length;
    const hasSel = true;
    const avail = width - 16 - 3 * (n - 1);
    const unit = avail / (hasSel ? n - 1 + SEL_WEIGHT : n);
    return Math.floor(unit * (sel ? SEL_WEIGHT : 1));
  };

  const compactTrailing = Boolean(paramTrailing) && visibleParamTabs.length >= 3;
  const trailingAvail = Math.max(176, width - 160 - 3 * (visibleParamTabs.length - 1));
  const trailingUnit = trailingAvail / (visibleParamTabs.length - 1 + 1.9);
  const wCol = compactTrailing ? Math.min(58, Math.floor(trailingUnit)) : (paramTrailing ? 60 : tabWidth(false));
  const wSel = compactTrailing ? Math.min(110, Math.floor(trailingUnit * 1.9)) : (paramTrailing ? 112 : tabWidth(true));
  const visibleKey = visibleParamTabs.map(t => t.id).join(',');

  const [renderedTabs, setRenderedTabs] = useState<Array<{ tab: DialTabItem; visible: boolean; enter: boolean; initialW?: number }>>(() => {
    const snap = lastDialSnapshot && Date.now() - lastDialSnapshot.ts < 600 ? lastDialSnapshot : null;
    if (!snap) {
      return visibleParamTabs.map(tab => ({ tab, visible: true, enter: false }));
    }
    const prevIds = new Set(snap.tabs.map(t => t.id));
    const nextIds = new Set(visibleParamTabs.map(t => t.id));
    const merged: Array<{ tab: DialTabItem; visible: boolean; enter: boolean; initialW?: number }> = [];
    for (const prev of snap.tabs) {
      if (!nextIds.has(prev.id)) {
        merged.push({ tab: prev, visible: false, enter: false, initialW: snap.widths[prev.id] });
      }
    }
    for (const tab of visibleParamTabs) {
      const survived = prevIds.has(tab.id);
      merged.push({
        tab,
        visible: true,
        enter: !survived,
        initialW: survived ? snap.widths[tab.id] : undefined,
      });
    }
    return merged;
  });

  const latestTabSnapRef = useRef({ tabs: visibleParamTabs, activeParam, wCol, wSel });
  latestTabSnapRef.current = { tabs: visibleParamTabs, activeParam, wCol, wSel };

  useEffect(() => {
    const widths: Partial<Record<SandboxDialParam, number>> = {};
    for (const t of latestTabSnapRef.current.tabs) {
      widths[t.id] = t.id === latestTabSnapRef.current.activeParam ? latestTabSnapRef.current.wSel : latestTabSnapRef.current.wCol;
    }
    lastDialSnapshot = { tabs: latestTabSnapRef.current.tabs, widths, ts: Date.now() };
  }, [visibleKey, activeParam, wCol, wSel]);

  const prevVisibleKeyRef = useRef(visibleKey);
  useEffect(() => {
    const curTabs = latestTabSnapRef.current.tabs;
    const isInitialMountWithSnapshot = prevVisibleKeyRef.current === visibleKey && renderedTabs.some(r => !r.visible || r.enter);
    if (prevVisibleKeyRef.current !== visibleKey || isInitialMountWithSnapshot) {
      prevVisibleKeyRef.current = visibleKey;
      if (!isInitialMountWithSnapshot) {
        setRenderedTabs(prev => {
          const nextById = new Map(curTabs.map(t => [t.id, t]));
          const prevById = new Map(prev.map(r => [r.tab.id, r]));
          const merged: Array<{ tab: DialTabItem; visible: boolean; enter: boolean; initialW?: number }> = [];
          const pushed = new Set<SandboxDialParam>();
          let curIdx = 0;
          // 직전 탭 순서를 최대한 유지해 퇴장하는 탭이 제자리에서 부드럽게 줄어들도록 합칩니다.
          for (const prevItem of prev) {
            const id = prevItem.tab.id;
            const nextTab = nextById.get(id);
            if (!nextTab) {
              merged.push({ tab: prevItem.tab, visible: false, enter: false });
              pushed.add(id);
            } else {
              while (curIdx < curTabs.length && curTabs[curIdx].id !== id) {
                const insertTab = curTabs[curIdx];
                if (!prevById.has(insertTab.id) && !pushed.has(insertTab.id)) {
                  merged.push({ tab: insertTab, visible: true, enter: true });
                  pushed.add(insertTab.id);
                }
                curIdx++;
              }
              if (!pushed.has(id)) {
                merged.push({ tab: nextTab, visible: true, enter: false });
                pushed.add(id);
              }
              if (curIdx < curTabs.length && curTabs[curIdx].id === id) curIdx++;
            }
          }
          for (; curIdx < curTabs.length; curIdx++) {
            const tab = curTabs[curIdx];
            if (!pushed.has(tab.id)) {
              merged.push({ tab, visible: true, enter: !prevById.has(tab.id) });
              pushed.add(tab.id);
            }
          }
          return merged;
        });
      }
      const timer = setTimeout(() => {
        setRenderedTabs(prev => prev.filter(r => r.visible).map(r => (r.enter ? { ...r, enter: false } : r)));
      }, 280);
      return () => clearTimeout(timer);
    }
  }, [visibleKey]);

  const collapseCtx = React.useContext(DockCollapseContext);
  useEffect(() => {
    if (collapseCtx.collapsed && activeParam !== 'time') {
      setActiveParam('time');
    }
  }, [collapseCtx.collapsed, activeParam]);

  const liveTabById = new Map(visibleParamTabs.map(t => [t.id, t]));

  return (
    <View
      testID="sandbox-master-dial"
      style={styles.wrap}
      onLayout={(e: LayoutChangeEvent) => {
        const w = Math.round(e.nativeEvent.layout.width) || RULER_WIDTH;
        setWidth(w);
        trackRectRef.current.width = w;
        measureTrack();
      }}
    >
      {/* 1. 슬라이더 위 항목 선택 바 (아래로 패널을 내리면 사라지고 시간 스크롤만 남김) */}
      <Animated.View
        pointerEvents={collapseCtx.collapsed ? 'none' : 'auto'}
        onLayout={(e: LayoutChangeEvent) => collapseCtx.reportAboveRulerH(e.nativeEvent.layout.height + 2)}
        style={[
          styles.paramStrip,
          paramTrailing ? { justifyContent: 'center' } : null,
          {
            opacity: collapseCtx.collapseFadeOpacity,
            transform: [{ translateY: collapseCtx.aboveTranslateY }],
          },
        ]}
      >
        {renderedTabs.map(entry => {
          const tab = liveTabById.get(entry.tab.id) ?? entry.tab;
          const selected = activeParam === tab.id && entry.visible;
          const isDisabled = !!tab.disabled;
          const targetW = selected ? wSel : wCol;
          return (
            <DialTab
              key={tab.id}
              tab={tab}
              selected={selected}
              disabled={isDisabled}
              visible={entry.visible}
              animateEnter={entry.enter}
              initialW={entry.initialW}
              targetW={targetW}
              ink={ink}
              onPress={() => {
                if (isDisabled || !entry.visible) return;
                hapticTick();
                bumpInteraction();
                if (tab.id !== activeParam) { setActiveParam(tab.id); return; }
                // 이미 고른 칸을 다시 누르면: 날짜 = 달력, 시간 = 지금, 나머지 = 자동(기본) 값으로.
                switch (tab.id) {
                  case 'date': onOpenCalendar?.(); break;
                  case 'time': onNow?.(); break;
                  case 'ev': onExposureChange(0); break;
                  case 'zoom': onZoomChange(1); break;
                  case 'height': onEyeHeightChange(1.6); break;
                  case 'iso': onIsoChange(null); break;
                  case 'shutter': onShutterChange(null); break;
                  case 'astroDuration': onAstroDurationChange?.(180); break;
                  case 'astroSubShutter': onAstroSubShutterChange?.(null); break;
                  case 'tlDuration': onTlDurationChange?.(60); break;
                  case 'tlVideoSec': onTlVideoSecChange?.(10); break;
                  default: resetStageParam(tab.id, stateRef.current); break;
                }
              }}
            />
          );
        })}
        {paramTrailing ? <View pointerEvents="none" style={styles.paramTrailingCorner}>{paramTrailing}</View> : null}
      </Animated.View>

      {/* 3. 위에서 본 원통형 다이얼 트랙 (촘촘한 눈금 + 양끝 코사인 투명도 감쇠) */}
      <View
        ref={trackRef}
        testID="ruler-track"
        onLayout={measureTrack}
        {...pan.panHandlers}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={activeHeadline}
        style={styles.track}
      >
        {/* 다이얼 원통 상·하단 림 가이드라인 */}
        <View pointerEvents="none" style={styles.dialRimTop} />
        <View pointerEvents="none" style={styles.dialRimBottom} />

        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: swap, transform: [{ translateY: riseY }, { scaleX: swapScale }] }]}>
          {band.map((b, i) => (
            <View key={`b${i}`} testID="ruler-band" pointerEvents="none" style={[styles.band, { left: b.x0, width: b.x1 - b.x0, opacity: b.a }]} />
          ))}
          {sunMarks.map(m => (
            <View key={m.key} pointerEvents="none" style={[styles.sunset, { left: m.x - 4, opacity: m.opacity }]} />
          ))}
          {dialTicks.map(t => {
            const p = projectCylinderTick(t.u, width);
            if (!p || p.opacity <= 0.015) return null;
            const baseH = t.kind === 'major' ? 18 : t.kind === 'mid' ? 12 : 7;
            const baseA = t.kind === 'major' ? 0.96 : t.kind === 'mid' ? 0.68 : 0.42;
            const tickW = t.kind === 'major' ? RING.tickMajor : t.kind === 'mid' ? RING.tickMid : RING.tickMinor;
            return (
              <View
                key={t.key}
                pointerEvents="none"
                style={[
                  styles.tick,
                  {
                    bottom: 22,
                    left: p.x - tickW / 2,
                    width: tickW,
                    height: baseH * p.scale,
                    backgroundColor: `rgba(${lr},${Math.min(1, baseA * 1.1) * p.opacity})`,
                  },
                ]}
              />
            );
          })}
        </Animated.View>
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: labelsOpacity }]}>
          {dialTicks.map(t => {
            const p = projectCylinderTick(t.u, width);
            if (!p || !t.label || p.opacity <= 0.14) return null;
            if (sunMarks.some(m => Math.abs(m.x - p.x) < 40)) return null;
            return (
              <Text
                key={`l${t.key}`}
                pointerEvents="none"
                numberOfLines={1}
                style={[
                  styles.tickLabel,
                  {
                    left: p.x - 24,
                    opacity: p.opacity,
                    transform: [{ scale: 0.8 + 0.2 * p.scale }],
                    color: ink.text,
                  },
                  glassTextShadow,
                  { textShadowColor: ink.shadow.color },
                ]}
              >
                {t.label}
              </Text>
            );
          })}
        </Animated.View>

        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { opacity: rise }]}>
          {sunMarks.map(m => m.label ? (
            <Text key={`t${m.key}`} numberOfLines={1} style={[styles.sunsetLabel, m.x > width * 0.62 ? { left: m.x - 97, textAlign: 'right' } : { left: m.x + 7 }, { opacity: m.opacity }, glassTextShadow, { color: ink.text }]}>{m.label}</Text>
          ) : null)}
        </Animated.View>

        {/* 가운데 고정 포인터 핀 */}
        <Animated.View pointerEvents="none" style={[styles.pin, { bottom: 22, left: width / 2 - 6, borderColor: ink.accent, backgroundColor: ink.frostBg, transform: [{ translateY: riseY }] }]}><View style={[styles.pinCore, { backgroundColor: ink.accent }]} /></Animated.View>


      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: {
    alignSelf: 'stretch',
    paddingTop: 2,
  },
  paramStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6.5,
    overflow: 'hidden',
    marginBottom: 2,
    minHeight: 42,
  },
  paramTab: { minHeight: 42, alignItems: 'stretch', justifyContent: 'center' },
  tabRing: { flexGrow: 1, borderWidth: 0, borderRadius: 12, overflow: 'hidden' },
  tabCore: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 2, borderRadius: 9, gap: 1, overflow: 'hidden' },
  tabLayer: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 1 },
  tabLayerSel: { flexDirection: 'row', gap: 5, paddingHorizontal: 6 },
  tabWatermark: { position: 'absolute', right: -18, bottom: -14 },
  paramValueSmall: { fontFamily: mono, fontSize: 9.5, fontWeight: '700' },
  paramTabFixed: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', width: 60 },
  paramTrailingCorner: { position: 'absolute', right: 10, top: -2, alignItems: 'flex-end' },
  paramTabActive: {
    borderColor: 'rgba(56, 189, 248, 0.75)',
    backgroundColor: `rgba(${GLASS.tintRGB.join(', ')}, ${GLASS.tintAlpha * 0.9})`,
  },
  paramLabel: {
    fontSize: 9,
    fontWeight: '600',
    color: 'rgba(241,245,249,0.58)',
    letterSpacing: 0.2,
  },
  paramLabelActive: {
    color: ACTIVE_DARK,
    fontWeight: '800',
  },
  paramLabelModified: {
    color: DARK.accent,
  },
  paramValue: {
    fontFamily: mono,
    fontSize: 10,
    fontWeight: '600',
    color: TEXT_DARK,
    marginTop: 1,
  },
  paramValueActive: {
    color: ACTIVE_DARK,
    fontWeight: '800',
  },
  paramValueModified: {
    color: DARK.accent,
  },
  readoutRow: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 2,
    flexDirection: 'row',
    alignItems: 'center',
    height: 24,
    paddingHorizontal: 12,
  },
  leftActions: {
    flexDirection: 'row',
    alignItems: 'center',
    zIndex: 2,
  },
  centerReadout: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headlineText: {
    fontFamily: mono,
    fontSize: 13.5,
    fontWeight: '700',
    color: TEXT_DARK,
    letterSpacing: 0.3,
  },
  headlineLive: {
    color: DARK.accent,
  },
  rightActions: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    zIndex: 2,
  },
  track: {
    height: TRACK_H,
    overflow: 'hidden',
    justifyContent: 'center',
  },
  dialRimTop: {
    position: 'absolute',
    top: 3,
    left: 28,
    right: 28,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(241,245,249,0.12)',
  },
  dialRimBottom: {
    position: 'absolute',
    bottom: 2,
    left: 28,
    right: 28,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(241,245,249,0.16)',
  },
  tick: {
    position: 'absolute',
    borderRadius: 1,
  },
  tickLabel: {
    position: 'absolute',
    bottom: 10,
    width: 48,
    textAlign: 'center',
    fontFamily: mono,
    fontSize: 10.5,
    fontWeight: '800',
    color: TEXT_DARK,
  },
  band: { position: 'absolute', bottom: 20, height: 4, borderRadius: 2, backgroundColor: DARK.glow },
  pin: { position: 'absolute', top: 1, width: 12, borderRadius: 6, borderWidth: RING.stroke, padding: RING.gap, alignItems: 'center' },
  pinCore: { flex: 1, width: 4, borderRadius: 2 },
  sunset: { position: 'absolute', bottom: 18, width: 8, height: 8, borderRadius: 4, backgroundColor: DARK.sun },
  sunsetLabel: { position: 'absolute', bottom: 9, width: 90, fontSize: 9.5, fontWeight: '800' },

});
