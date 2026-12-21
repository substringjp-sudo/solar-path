/**
 * TimeRuler.tsx — 시간 자(목업 "4차 b"). 상자 없이 눈금만, 가운데 파란 핀은 고정이고 눈금이 손가락을 따라 움직입니다.
 * 계산은 `utils/timeRuler.ts`(판정 verify-time-ruler.js). 왼쪽 날짜 단추 · 가운데 시각 숫자 · 오른쪽 "지금" 단추는 유리 알약/막 위 큰 글자(글자 대비는 glassTokens 판정).
 *
 * 성능 최적화(2026-11-22):
 * - 터치 순간 JS 스레드 레이아웃 재계산을 유발하던 `height: trackH` (`useNativeDriver: false`) 애니메이션을 제거했습니다.
 *   트랙 컨테이너 높이를 고정하고 눈금 스케일/투명도 전환으로 반응해 터치 시작 시 프레임 드랍이 발생하지 않습니다.
 * - 눈금(`rulerTicks`)과 노을 점수 띠(`rulerBand`) 계산을 `useMemo`로 감싸 불필요한 배열 재할당을 줄였습니다.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, PanResponder, Pressable, StyleSheet, Text, View, type LayoutChangeEvent, Platform } from 'react-native';
import { Sun } from '../ui/icons';
import { color as DARK, mono } from '../../theme/tokens';
import { TEXT, RING } from '../../theme/glassTokens';
import { dateLabel, dragTimeMs, daySwipeSteps, edgeAutoScroll, EDGE_TIME_MAX_MS_PER_SEC, markerX, PX_PER_HOUR, rulerBand, rulerFade, rulerTicks, RULER_WIDTH, timeText, type ScoreSample } from '../../utils/time/timeRuler';
import { L3 } from '../../utils/ui/i18n';
import { DockCollapseContext } from './DockSheet';
import { GlassChip } from './GlassChip';
import { glassTextShadow } from './GlassSurface';
import { useAppActive } from '../../hooks/useAppActive';
import { useGlassInk } from './useGlassTone';
import { isRecentDrag, markDragEnd } from './dragGuard';
import { emitScrubTime } from '../../utils/time/liveClock';
import { hapticTick, hapticTickMajor } from '../../utils/ui/haptics';

type Lang = 'ko' | 'en' | 'ja';

interface Props {
  timeMs: number;
  tz: number;
  nowMs: number;
  language: Lang;
  onChange: (ms: number) => void;
  onCommit?: (ms: number) => void;
  /** 끌기를 시작할 때(바깥이 "시각을 끄는 중" 표시를 켤 때). */
  onDragStart?: () => void;
  /** 자 위에 뜨는 일몰 표시(없으면 안 그림) */
  sunsetMs?: number | null;
  sunsetLabel?: string;
  /** 시간대별 점수 표본(없으면 띠를 안 그림). 높을수록 진한 주황 띠가 자 위에 깔립니다. */
  scoreSamples?: readonly ScoreSample[] | null;
  /** 날짜 단추 글을 직접 정할 때(칩 줄에 어제 · 오늘 · 내일이 이미 있으면 날짜 자체를 보여 같은 것이 두 번 안 보이게). 없으면 오늘 · 어제 · 내일 글. */
  dateText?: string;
  onDatePress?: () => void;
  /** 날짜 단추를 위아래로 밀었을 때 옮길 날 수(위로 + · 아래로 −, 20 px 마다 하루). 없으면 밀기를 받지 않음. */
  onDayShift?: (days: number) => void;
  /** 세로 날짜 휠 드래그 시작/드래그 중 미리보기/손 뗌 커밋(ms). */
  onDayDragStart?: () => void;
  onDayPreview?: (ms: number) => void;
  onDayCommit?: (ms: number) => void;
  /** 현재 시각/위치와 다를 때만 "지금" 단추를 보임. */
  showNow?: boolean;
  onNow?: () => void;
  /** '지금' 실시간 추종 여부(true면 매초 시각·눈금을 자동 진행) */
  live?: boolean;
  /** 슬라이더 우측 상단의 작은 태양 따라가기 아이콘 버튼 */
  sunTracked?: boolean;
  onToggleTrackSun?: () => void;
}

const RULER_TRACK_H = 38;
const DAY_STEP_PX = 20;
const DAY_ROW_H = 16;
const DAY_MS = 24 * 3_600_000;
const STEP_MS = 15 * 60_000;
const TICK_H = { hour: 16, half: 10, quarter: 6 } as const;
const TICK_A = { hour: 0.95, half: 0.7, quarter: 0.4 } as const;

export const TimeRuler: React.FC<Props> = React.memo(({ timeMs, tz, nowMs, language, onChange, onCommit, onDragStart, sunsetMs = null, sunsetLabel, scoreSamples = null, dateText, onDatePress, onDayShift, onDayDragStart, onDayPreview, onDayCommit, showNow = true, onNow, live = false, sunTracked = false, onToggleTrackSun }) => {
  const appActive = useAppActive();
  const [width, setWidth] = useState(RULER_WIDTH);
  const [rulerActive, setRulerActive] = useState(false);
  const [dayDragY, setDayDragY] = useState(0);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());
  const spinAnim = useRef(new Animated.Value(0)).current;
  const collapseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRef = useRef(timeMs);
  const lastRef = useRef(timeMs);
  const lastEmitTsRef = useRef(0);
  const dayStartMsRef = useRef<number | null>(null);
  const lastDayStepRef = useRef(0);
  const propsRef = useRef({ timeMs, live, onChange, onCommit, onDragStart, onDayDragStart, onDayPreview, onDayCommit });
  propsRef.current = { timeMs, live, onChange, onCommit, onDragStart, onDayDragStart, onDayPreview, onDayCommit };
  const trackRef = useRef<View>(null);
  const trackRectRef = useRef({ left: 0, width: RULER_WIDTH });
  const measureTrack = useCallback(() => {
    trackRef.current?.measureInWindow?.((x, _y, w) => {
      if (w > 0) trackRectRef.current = { left: x, width: w };
    });
  }, []);
  const autoRef = useRef<{
    dir: -1 | 0 | 1;
    enteredAt: number;
    lastFrameAt: number;
    lastHapticAt: number;
    lastDx: number;
    lastWinX: number;
    rafId: number | null;
  }>({
    dir: 0,
    enteredAt: 0,
    lastFrameAt: 0,
    lastHapticAt: 0,
    lastDx: 0,
    lastWinX: 0,
    rafId: null,
  });
  const stopAutoScroll = useCallback(() => {
    const a = autoRef.current;
    if (a.rafId !== null) {
      cancelAnimationFrame(a.rafId);
      a.rafId = null;
    }
    a.dir = 0;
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
    if (edge.dir === 0) {
      stopAutoScroll();
      return;
    }
    if (edge.intensity > 0 && dt > 0) {
      startRef.current += edge.dir * edge.intensity * EDGE_TIME_MAX_MS_PER_SEC * dt;
      const ms = dragTimeMs(startRef.current, a.lastDx);
      if (ms !== lastRef.current) {
        const prevHour = Math.floor(lastRef.current / 3_600_000);
        const nextHour = Math.floor(ms / 3_600_000);
        if (prevHour !== nextHour && now - a.lastHapticAt >= 90) {
          a.lastHapticAt = now;
          hapticTick();
        }
        lastRef.current = ms;
        setScrubMs(ms);
        emitScrubTime(ms);
        if (now - lastEmitTsRef.current >= 40) {
          lastEmitTsRef.current = now;
          propsRef.current.onChange(ms);
        }
      }
    }
    a.rafId = requestAnimationFrame(stepAutoScroll);
  }, [stopAutoScroll]);

  useEffect(() => () => {
    stopAutoScroll();
    if (collapseTimer.current) clearTimeout(collapseTimer.current);
  }, [stopAutoScroll]);

  // 현재시간일 때만 자동재생(isLiveTicking = true)으로 동작하며, 다른 시각으로 이동하거나 드래그하는 즉시 멈춥니다.
  const isLiveTicking = appActive && live && scrubMs === null && dayDragY === 0 && Math.abs(timeMs - liveNowMs) <= 65_000;

  // '지금' 실시간 추종 중일 때는 전체 화면을 리렌더하지 않고 TimeRuler 내부에서만 매초 시각과 눈금을 진행합니다.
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

  // 현재시간 자동재생 중일 때만 시계 바늘 아이콘을 연속 회전합니다.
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
        useNativeDriver: Platform.OS !== 'web',
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [isLiveTicking, spinAnim]);

  const spinRotate = useMemo(
    () => spinAnim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }),
    [spinAnim],
  );

  const setRulerOpen = useCallback((open: boolean) => {
    if (collapseTimer.current) { clearTimeout(collapseTimer.current); collapseTimer.current = null; }
    if (open) {
      setRulerActive(true);
    } else {
      collapseTimer.current = setTimeout(() => {
        setRulerActive(false);
      }, 240);
    }
  }, []);

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 4 && Math.abs(g.dx) > Math.abs(g.dy),
    onPanResponderTerminationRequest: (_, g) => Math.abs(g.dy) > 10 && Math.abs(g.dy) > Math.abs(g.dx) * 1.5 && Math.abs(g.dx) < 10,
    onPanResponderGrant: () => {
      stopAutoScroll();
      measureTrack();
      autoRef.current.lastDx = 0;
      startRef.current = propsRef.current.live ? Date.now() : propsRef.current.timeMs;
      lastRef.current = startRef.current;
      setScrubMs(startRef.current);
      setRulerOpen(true);
      propsRef.current.onDragStart?.();
    },
    onPanResponderMove: (_, g) => {
      const now = Date.now();
      const winX = g.moveX !== 0 ? g.moveX : g.x0 + g.dx;
      autoRef.current.lastDx = g.dx;
      autoRef.current.lastWinX = winX;

      const ms = dragTimeMs(startRef.current, g.dx);
      if (ms !== lastRef.current) {
        const prevSlot = Math.floor(lastRef.current / 300_000);
        const nextSlot = Math.floor(ms / 300_000);
        if (prevSlot !== nextSlot) {
          const prevHour = Math.floor(lastRef.current / 3_600_000);
          const nextHour = Math.floor(ms / 3_600_000);
          if (prevHour !== nextHour) hapticTickMajor();
          else hapticTick();
        }
        lastRef.current = ms;
        setScrubMs(ms);
        emitScrubTime(ms);
        if (now - lastEmitTsRef.current >= 40) {
          lastEmitTsRef.current = now;
          propsRef.current.onChange(ms);
        }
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
    },
    onPanResponderRelease: () => {
      stopAutoScroll();
      markDragEnd();
      setScrubMs(null);
      propsRef.current.onChange(lastRef.current);
      propsRef.current.onCommit?.(lastRef.current);
      setRulerOpen(false);
    },
    onPanResponderTerminate: () => {
      stopAutoScroll();
      markDragEnd();
      setScrubMs(null);
      propsRef.current.onChange(lastRef.current);
      propsRef.current.onCommit?.(lastRef.current);
      setRulerOpen(false);
    },
  }), [setRulerOpen, measureTrack, stopAutoScroll, stepAutoScroll]);

  const dayRef = useRef(onDayShift);
  dayRef.current = onDayShift;
  const dayPan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, g) => (!!dayRef.current || !!propsRef.current.onDayPreview) && Math.abs(g.dy) > 6 && Math.abs(g.dy) > Math.abs(g.dx) * 1.2,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      dayStartMsRef.current = propsRef.current.live ? Date.now() : propsRef.current.timeMs;
      lastDayStepRef.current = 0;
      propsRef.current.onDayDragStart?.();
    },
    onPanResponderMove: (_, g) => {
      setDayDragY(g.dy);
      const step = daySwipeSteps(g.dy);
      if (step !== lastDayStepRef.current) {
        lastDayStepRef.current = step;
        hapticTick();
        const base = dayStartMsRef.current ?? propsRef.current.timeMs;
        const nextMs = base + step * DAY_MS;
        emitScrubTime(nextMs);
        propsRef.current.onDayPreview?.(nextMs);
      }
    },
    onPanResponderRelease: (_, g) => {
      markDragEnd();
      const base = dayStartMsRef.current;
      dayStartMsRef.current = null;
      setDayDragY(0);
      const n = daySwipeSteps(g.dy);
      if (base != null && propsRef.current.onDayCommit) {
        const finalMs = base + n * DAY_MS;
        propsRef.current.onDayPreview?.(finalMs);
        propsRef.current.onDayCommit(finalMs);
      } else if (n !== 0) {
        dayRef.current?.(n);
      }
    },
    onPanResponderTerminate: (_, g) => {
      markDragEnd();
      const base = dayStartMsRef.current;
      dayStartMsRef.current = null;
      setDayDragY(0);
      const n = daySwipeSteps(g.dy);
      if (base != null && propsRef.current.onDayCommit) {
        propsRef.current.onDayCommit(base + n * DAY_MS);
      }
    },
  }), []);

  const displayMs = scrubMs ?? (isLiveTicking ? liveNowMs : timeMs);
  // 드래그·고정 시각에서는 1분 버킷으로 메모이제이션하고, 실시간 모드에서는 매초 눈금·마커가 부드럽게 흐르게 합니다.
  const trackCenterMs = isLiveTicking ? displayMs : Math.round(displayMs / 60_000) * 60_000;
  const ticks = useMemo(() => rulerTicks(trackCenterMs, tz, width, PX_PER_HOUR), [trackCenterMs, tz, width]);
  // 5분 간격 보조 눈금을 추가해 다이얼 눈금을 더 촘촘하게 만들고, 양끝으로 갈수록 코사인 감쇠로 투명도를 더 낮춥니다.
  const fineTicks = useMemo(() => {
    const out: { x: number; key: number }[] = [];
    const stepMs = 5 * 60_000;
    const pxPerMs = PX_PER_HOUR / 3_600_000;
    const lo = trackCenterMs - (width / 2) / pxPerMs;
    const hi = trackCenterMs + (width / 2) / pxPerMs;
    const off = tz * 3_600_000;
    let t = Math.ceil((lo + off) / stepMs) * stepMs - off;
    for (; t <= hi; t += stepMs) {
      const m = new Date(t + off).getUTCMinutes();
      if (m % 15 === 0) continue; // 기본 15분 눈금과 겹치지 않게
      const x = width / 2 + (t - trackCenterMs) * pxPerMs;
      if (x >= 4 && x <= width - 4) out.push({ x, key: t });
    }
    return out;
  }, [trackCenterMs, tz, width]);
  const dialEdgeFade = useCallback((x: number) => {
    const f = rulerFade(x, width);
    const d = Math.max(0, Math.min(1, Math.abs(x - width / 2) / Math.max(1, width / 2)));
    const cyl = Math.pow(Math.cos(d * Math.PI * 0.49), 1.85);
    return { scale: f.scale, opacity: f.opacity * cyl };
  }, [width]);
  const mx = useMemo(() => (sunsetMs == null ? null : markerX(trackCenterMs, sunsetMs, width, PX_PER_HOUR)), [trackCenterMs, sunsetMs, width]);
  const band = useMemo(() => (scoreSamples ? rulerBand(scoreSamples, trackCenterMs, width, PX_PER_HOUR) : []), [scoreSamples, trackCenterMs, width]);
  const step = useCallback((dir: 1 | -1) => { const ms = timeMs + dir * STEP_MS; onChange(ms); onCommit?.(ms); }, [timeMs, onChange, onCommit]);
  const text = timeText(displayMs, tz, isLiveTicking);

  // 세로 날짜 휠: 드래그 거리에 맞춰 위아래 날짜가 부드럽게 오르내림
  const effectiveNowMs = isLiveTicking ? displayMs : nowMs;
  const liveDays = daySwipeSteps(dayDragY);
  const previewCenterMs = (dayStartMsRef.current ?? displayMs) + liveDays * DAY_MS;
  const wheelOffsetY = dayDragY + liveDays * DAY_STEP_PX;
  const prevDayText = dateLabel(previewCenterMs - DAY_MS, effectiveNowMs, tz, language);
  const currDayText = liveDays === 0 && dateText ? dateText : dateLabel(previewCenterMs, effectiveNowMs, tz, language);
  const nextDayText = dateLabel(previewCenterMs + DAY_MS, effectiveNowMs, tz, language);

  const tickScaleY = rulerActive ? 1 : 0.6;
  const tickBottom = rulerActive ? 14 : 6;
  const collapseCtx = React.useContext(DockCollapseContext);
  const ink = useGlassInk();
  const lr = ink.lineRGB.map(Math.round).join(',');

  return (
    <View
      style={styles.wrap}
      onLayout={(e: LayoutChangeEvent) => {
        const w = Math.round(e.nativeEvent.layout.width) || RULER_WIDTH;
        setWidth(w);
        trackRectRef.current.width = w;
        measureTrack();
      }}
    >
      <Animated.View
        pointerEvents={collapseCtx.collapsed ? 'none' : 'auto'}
        onLayout={(e: LayoutChangeEvent) => collapseCtx.reportAboveRulerH(e.nativeEvent.layout.height + 2)}
        style={[
          styles.top,
          {
            opacity: collapseCtx.collapseFadeOpacity,
            transform: [{ translateY: collapseCtx.aboveTranslateY }],
          },
        ]}
      >
        <View testID="ruler-date-swipe" {...dayPan.panHandlers} style={styles.dateWheelWrap}>
          <Pressable
            testID="ruler-date"
            onPress={() => { if (!isRecentDrag()) onDatePress?.(); }}
            accessibilityRole="button"
            accessibilityLabel={L3(language, '날짜 고르기, 위아래로 밀어 바꾸기', 'Pick date, swipe vertically to change', '日付を選ぶ、上下にスワイプして変更')}
            style={styles.dateWheelBtn}
          >
            <View style={styles.dateTicksCol} pointerEvents="none">
              <View style={[styles.dateTickSmall, { backgroundColor: `rgba(${lr},0.45)` }]} />
              <View style={[styles.dateTickCenter, { backgroundColor: ink.accent }]} />
              <View style={[styles.dateTickSmall, { backgroundColor: `rgba(${lr},0.45)` }]} />
            </View>
            <View style={styles.dateWheelWindow} pointerEvents="none">
              <View style={{ transform: [{ translateY: wheelOffsetY }] }}>
                <Text numberOfLines={1} style={[styles.dateAdjacent, { color: `rgba(${lr},0.48)` }, glassTextShadow, { textShadowColor: ink.shadow.color }]}>{prevDayText}</Text>
                <Text numberOfLines={1} style={[styles.dateCurrent, { color: ink.text }, glassTextShadow, { textShadowColor: ink.shadow.color }]}>{currDayText}</Text>
                <Text numberOfLines={1} style={[styles.dateAdjacent, { color: `rgba(${lr},0.48)` }, glassTextShadow, { textShadowColor: ink.shadow.color }]}>{nextDayText}</Text>
              </View>
            </View>
          </Pressable>
        </View>

        <View pointerEvents="none" style={styles.digitsCenter}>
          {isLiveTicking ? (
            <View testID="ruler-live-clock" style={[styles.liveClockFace, { borderColor: ink.accent, backgroundColor: ink.activeBg }]}>
              <View style={[styles.liveClockHourHand, { backgroundColor: ink.accent }]} />
              <Animated.View style={[styles.liveClockSpinWrap, { transform: [{ rotate: spinRotate }] }]}>
                <View style={[styles.liveClockMinuteHand, { backgroundColor: ink.accent }]} />
              </Animated.View>
              <View style={[styles.liveClockCenterDot, { backgroundColor: ink.accent }]} />
            </View>
          ) : null}
          <Text
            testID="ruler-digits"
            style={[styles.digits, { color: isLiveTicking ? ink.accent : ink.text }, isLiveTicking ? styles.digitsLive : null, isLiveTicking ? { color: ink.accent } : null, glassTextShadow, { textShadowColor: ink.shadow.color }]}
          >
            {text}
          </Text>
        </View>

        <View style={styles.nowWrap}>
          {showNow && onNow ? (
            <GlassChip testID="ruler-now" label={L3(language, '지금', 'Now', '今')} onPress={onNow} />
          ) : null}
          {onToggleTrackSun ? (
            <GlassChip
              testID="ruler-track-sun"
              label=""
              active={sunTracked}
              icon={<Sun size={14} color={sunTracked ? (ink.scheme === 'light' ? '#B45309' : DARK.sun) : ink.text} />}
              onPress={onToggleTrackSun}
              accessibilityLabel={L3(language, '태양 따라가기', 'Track the sun', '太陽を追う')}
              style={styles.sunBtn}
            />
          ) : null}
        </View>
      </Animated.View>

      <View
        ref={trackRef}
        testID="ruler-track"
        onLayout={measureTrack}
        {...pan.panHandlers}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={L3(language, '시각, 좌우로 끌어 바꾸기', 'Time, drag sideways to change', '時刻、左右にドラッグして変更')}
        accessibilityValue={{ text }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
        style={styles.track}
      >
        {band.map((b, i) => (
          <View key={`b${i}`} testID="ruler-band" pointerEvents="none" style={[styles.band, { bottom: rulerActive ? 31 : 21, left: b.x0, width: b.x1 - b.x0, opacity: b.alpha * dialEdgeFade((b.x0 + b.x1) / 2).opacity }]} />
        ))}
        {fineTicks.map(ft => {
          const f = dialEdgeFade(ft.x);
          return (
            <View
              key={`f${ft.key}`}
              pointerEvents="none"
              style={[
                styles.tickFine,
                {
                  bottom: tickBottom,
                  left: ft.x - 0.5,
                  height: 4.5 * f.scale * tickScaleY,
                  backgroundColor: `rgba(${lr},${0.28 * f.opacity * (rulerActive ? 1 : 0.7)})`,
                },
              ]}
            />
          );
        })}
        {ticks.map(t => {
          const f = dialEdgeFade(t.x);
          return <View key={t.ms} pointerEvents="none" style={[styles.tick, { bottom: tickBottom, left: t.x - 1, height: TICK_H[t.kind] * f.scale * tickScaleY, backgroundColor: `rgba(${lr},${TICK_A[t.kind] * f.opacity * (rulerActive ? 1 : 0.72)})` }]} />;
        })}
        {rulerActive && ticks.filter(t => t.label).map(t => {
          const f = dialEdgeFade(t.x);
          return <Text key={`l${t.ms}`} pointerEvents="none" style={[styles.tickLabel, { left: t.x - 20, opacity: f.opacity, transform: [{ scale: f.scale }], color: ink.text }, glassTextShadow, { textShadowColor: ink.shadow.color }]}>{t.label}</Text>;
        })}
        {mx !== null ? <View pointerEvents="none" style={[styles.sunset, { bottom: rulerActive ? 27 : 18, left: mx - 4, opacity: dialEdgeFade(mx).opacity }]} /> : null}
        {rulerActive && mx !== null && sunsetLabel ? <Text pointerEvents="none" style={[styles.sunsetLabel, { left: mx + 8, color: ink.text }, glassTextShadow, { textShadowColor: ink.shadow.color }]}>{sunsetLabel}</Text> : null}
        <View pointerEvents="none" style={[styles.pin, { bottom: rulerActive ? 12 : 4, left: width / 2 - 1.5, backgroundColor: ink.accent }]} />
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { alignSelf: 'stretch' },
  top: { position: 'relative', flexDirection: 'row', alignItems: 'center', height: 44, paddingHorizontal: 16, marginBottom: 2 },
  dateWheelWrap: { zIndex: 2 },
  dateWheelBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 42, paddingRight: 8 },
  dateTicksCol: { width: 8, height: 24, justifyContent: 'space-between', alignItems: 'flex-start' },
  dateTickSmall: { width: 4, height: 1, backgroundColor: 'rgba(241,245,249,0.45)', borderRadius: 0 },
  dateTickCenter: { width: 8, height: 1.5, backgroundColor: DARK.accent, borderRadius: 0 },
  dateWheelWindow: { height: DAY_ROW_H * 2.4, overflow: 'hidden', justifyContent: 'center', minWidth: 68 },
  dateAdjacent: { height: DAY_ROW_H, lineHeight: DAY_ROW_H, fontSize: 9.5, fontWeight: '400', color: 'rgba(241,245,249,0.42)' },
  dateCurrent: { height: DAY_ROW_H, lineHeight: DAY_ROW_H, fontSize: 11.5, fontWeight: '500', color: TEXT },
  digitsCenter: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  digits: { fontFamily: mono, fontSize: 16, fontWeight: '500', color: TEXT, letterSpacing: 0.4 },
  digitsLive: { color: DARK.accent, fontWeight: '600' },
  liveClockFace: {
    width: 14,
    height: 14,
    borderRadius: 0,
    borderWidth: RING.stroke,
    borderColor: DARK.accent,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(56, 189, 248, 0.12)',
  },
  liveClockHourHand: {
    position: 'absolute',
    width: 3.2,
    height: 1.3,
    borderRadius: 0,
    backgroundColor: DARK.accent,
    transform: [{ translateX: 1.2 }],
  },
  liveClockSpinWrap: {
    position: 'absolute',
    width: 12,
    height: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  liveClockMinuteHand: {
    width: 1.3,
    height: 4.5,
    borderRadius: 0,
    backgroundColor: DARK.accent,
    transform: [{ translateY: -1.8 }],
  },
  liveClockCenterDot: {
    width: 2.2,
    height: 2.2,
    borderRadius: 0,
    backgroundColor: DARK.accent,
  },
  nowWrap: { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', gap: 6, zIndex: 2 },
  sunBtn: { width: 28, minHeight: 28, borderRadius: 0, paddingHorizontal: 0 },
  track: { height: RULER_TRACK_H, overflow: 'hidden' },
  tick: { position: 'absolute', width: 1.5, borderRadius: 0 },
  tickFine: { position: 'absolute', width: 1, borderRadius: 0 },
  tickLabel: { position: 'absolute', bottom: 0, width: 40, textAlign: 'center', fontFamily: mono, fontSize: 9.5, fontWeight: '400', color: TEXT },
  band: { position: 'absolute', height: 3, borderRadius: 0, backgroundColor: DARK.glow },
  pin: { position: 'absolute', top: 2, width: 2.5, borderRadius: 0, backgroundColor: DARK.accent },
  sunset: { position: 'absolute', width: 8, height: 8, borderRadius: 4, backgroundColor: DARK.sun },
  sunsetLabel: { position: 'absolute', top: 0, fontSize: 9.5, fontWeight: '500', color: TEXT },
});
