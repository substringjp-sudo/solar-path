/**
 * OpticsScrubBox.tsx — 광학 수치(초점거리 · 조리개 · 초점 · 노출 · 셔터 · ISO · WB)를
 * 값 박스 하나를 누른 채 좌우로 드래그해 조절하는 공용 컨트롤.
 *
 * - continuous: 초점거리·노출처럼 부드럽게 이어지는 값 (기준점 통과 시에만 강한 틱)
 * - stepped: 조리개·셔터·ISO·초점·WB처럼 한 칸씩 뚝뚝 끊기는 값 (앱에서 칸마다 햅틱 진동)
 * - 더블탭/더블클릭 시 기본값(자동 / 0 EV / 1×)으로 복귀
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useCelestialStore } from '../../store/useCelestialStore';
import { mono } from '../../theme/tokens';
import { useThemeColors } from '../../theme/useTheme';
import { hapticTick, hapticTickMajor } from '../../utils/ui/haptics';
import type { LensRow } from './standardLensRows';

export interface OpticsScrubBoxProps {
  row: LensRow;
  /** desktop: 데스크탑 광학 탭, card: 촬영 시트 카드, compact: 왼쪽 빠른 트레이 */
  variant?: 'desktop' | 'card' | 'compact';
}

const fireNativeTick = (major: boolean) => {
  if (Platform.OS === 'web') return;
  if (major) hapticTickMajor();
  else hapticTick();
};

export const OpticsScrubBox: React.FC<OpticsScrubBoxProps> = ({ row, variant = 'card' }) => {
  const color = useThemeColors();
  const boxRef = useRef<any>(null);
  const rowRef = useRef(row);
  rowRef.current = row;
  const [scrubbing, setScrubbing] = useState(false);
  const lastTapAtRef = useRef(0);
  const wheelAccumRef = useRef(0);

  const applyDelta = (startVal: number, lastValRef: { current: number }, dxPx: number) => {
    const spec = rowRef.current.scrub;
    if (spec.mode === 'stepped') {
      const stepPx = spec.stepPx ?? 22;
      const deltaIdx = Math.trunc(dxPx / stepPx);
      const nextIdx = Math.max(0, Math.min(spec.count - 1, startVal + deltaIdx));
      if (nextIdx !== lastValRef.current) {
        lastValRef.current = nextIdx;
        spec.onIndex(nextIdx);
        fireNativeTick(spec.detentIndex != null && nextIdx === spec.detentIndex);
      }
      return;
    }
    const spanPx = spec.spanPx ?? 180;
    const nextNorm = Math.max(0, Math.min(1, startVal + dxPx / spanPx));
    if (spec.detentNorm != null) {
      const prevSide = Math.sign(lastValRef.current - spec.detentNorm);
      const nextSide = Math.sign(nextNorm - spec.detentNorm);
      if ((prevSide !== 0 && nextSide !== prevSide) || (prevSide !== 0 && Math.abs(nextNorm - spec.detentNorm) < 0.008)) {
        fireNativeTick(true);
      }
    }
    lastValRef.current = nextNorm;
    spec.onNorm(nextNorm);
  };

  const handleTapReset = () => {
    const now = Date.now();
    if (now - lastTapAtRef.current < 320) {
      lastTapAtRef.current = 0;
      if (rowRef.current.onReset) {
        rowRef.current.onReset();
        fireNativeTick(true);
      }
    } else {
      lastTapAtRef.current = now;
    }
  };

  // 웹: window 포인터 추적으로 박스 밖으로 드래그해도 유지 + 박스 위 휠 조절 지원
  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const node = boxRef.current as HTMLElement | null;
    if (!node || typeof node.addEventListener !== 'function') return undefined;

    let cleanupDrag: (() => void) | null = null;

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      // 우측 보조 버튼(예: 가운데 맞춤) 클릭은 통과
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-scrub-action="true"]')) return;
      e.preventDefault();
      e.stopPropagation();

      const pointerId = e.pointerId;
      const startX = e.clientX;
      const spec0 = rowRef.current.scrub;
      const startVal = spec0.mode === 'stepped' ? spec0.index : spec0.norm;
      const lastVal = { current: startVal };
      let dragged = false;
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.userSelect = 'none';

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        if (ev.pointerType === 'mouse' && ev.buttons === 0) {
          finish(false);
          return;
        }
        const dx = ev.clientX - startX;
        if (!dragged && Math.abs(dx) < 4) return;
        if (!dragged) {
          dragged = true;
          setScrubbing(true);
          document.body.style.cursor = 'ew-resize';
        }
        applyDelta(startVal, lastVal, dx);
      };

      const finish = (cancelled: boolean) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('blur', onCancel);
        cleanupDrag = null;
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        if (dragged) {
          setScrubbing(false);
        } else if (!cancelled) {
          handleTapReset();
        }
      };

      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        finish(false);
      };
      const onCancel = () => finish(true);

      cleanupDrag = () => finish(true);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('blur', onCancel);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const raw = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : -e.deltaY;
      if (raw === 0) return;
      const spec = rowRef.current.scrub;
      if (spec.mode === 'stepped') {
        if (wheelAccumRef.current !== 0 && Math.sign(raw) !== Math.sign(wheelAccumRef.current)) {
          wheelAccumRef.current = 0;
        }
        wheelAccumRef.current += raw;
        if (Math.abs(wheelAccumRef.current) < 60) return;
        const step = wheelAccumRef.current > 0 ? 1 : -1;
        wheelAccumRef.current = 0;
        const nextIdx = Math.max(0, Math.min(spec.count - 1, spec.index + step));
        if (nextIdx !== spec.index) spec.onIndex(nextIdx);
      } else {
        const deltaNorm = Math.max(-0.08, Math.min(0.08, raw / 900));
        spec.onNorm(Math.max(0, Math.min(1, spec.norm + deltaNorm)));
      }
    };

    node.addEventListener('pointerdown', onPointerDown, { passive: false });
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      cleanupDrag?.();
      node.removeEventListener('pointerdown', onPointerDown);
      node.removeEventListener('wheel', onWheel);
    };
  }, []);

  // 네이티브: PanResponder 수평 드래그 잠금 + 햅틱
  const panStateRef = useRef({ startVal: 0, lastVal: { current: 0 }, dragged: false });
  const panResponder = useMemo(() => {
    if (Platform.OS === 'web') return null;
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 4 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        const spec = rowRef.current.scrub;
        const sv = spec.mode === 'stepped' ? spec.index : spec.norm;
        panStateRef.current = { startVal: sv, lastVal: { current: sv }, dragged: false };
        useCelestialStore.getState().setGestureBlocked(true);
        setScrubbing(true);
      },
      onPanResponderMove: (_, g) => {
        if (!panStateRef.current.dragged && Math.abs(g.dx) < 4) return;
        panStateRef.current.dragged = true;
        applyDelta(panStateRef.current.startVal, panStateRef.current.lastVal, g.dx);
      },
      onPanResponderRelease: () => {
        useCelestialStore.getState().setGestureBlocked(false);
        setScrubbing(false);
        if (!panStateRef.current.dragged) handleTapReset();
      },
      onPanResponderTerminate: () => {
        useCelestialStore.getState().setGestureBlocked(false);
        setScrubbing(false);
      },
    });
  }, []);

  const progress = row.scrub.mode === 'stepped'
    ? (row.scrub.count <= 1 ? 0 : row.scrub.index / (row.scrub.count - 1))
    : row.scrub.norm;
  const tickCount = row.scrub.mode === 'stepped' ? Math.min(row.scrub.count, 13) : 0;

  const isDesktop = variant === 'desktop';
  const isCompact = variant === 'compact';
  const accent = isDesktop ? '#38BDF8' : color.accent;
  const labelColor = isDesktop ? '#94A3B8' : color.textDim;
  const valueColor = scrubbing ? accent : (isDesktop ? '#F8FAFC' : color.text);

  return (
    <View
      ref={boxRef}
      accessibilityRole="adjustable"
      accessibilityLabel={`${row.title} ${row.value}`}
      {...(panResponder ? panResponder.panHandlers : null)}
      style={[
        styles.box,
        isDesktop ? styles.boxDesktop : isCompact ? styles.boxCompact : [styles.boxCard, { backgroundColor: color.panel, borderColor: 'rgba(148, 163, 184, 0.22)' }],
        scrubbing && { borderColor: accent, backgroundColor: isDesktop ? 'rgba(56, 189, 248, 0.16)' : 'rgba(56, 189, 248, 0.14)' },
      ]}
    >
      <View style={styles.topRow}>
        <Text selectable={false} style={[styles.title, { color: labelColor }]} numberOfLines={1}>
          {row.title}
        </Text>
        {row.action ? (
          <Pressable
            onPress={() => {
              fireNativeTick(true);
              row.action?.onPress();
            }}
            hitSlop={4}
            // @ts-expect-error web data attribute for pointerdown passthrough
            dataSet={{ scrubAction: 'true' }}
            style={[styles.actionBtn, { borderColor: accent }]}
          >
            <Text selectable={false} style={[styles.actionText, { color: accent }]}>{row.action.label}</Text>
          </Pressable>
        ) : null}
      </View>

      <View style={styles.valRow}>
        <Text selectable={false} style={[styles.arrow, { color: scrubbing ? accent : labelColor }]}>‹</Text>
        <Text selectable={false} style={[styles.value, isCompact && styles.valueCompact, { color: valueColor }]} numberOfLines={1}>
          {row.value}
        </Text>
        <Text selectable={false} style={[styles.arrow, { color: scrubbing ? accent : labelColor }]}>›</Text>
      </View>

      {/* 하단 진행 바 · 끊김 눈금 */}
      <View style={styles.meterTrack} pointerEvents="none">
        <View style={[styles.meterFill, { width: `${Math.round(progress * 100)}%`, backgroundColor: accent }]} />
        {tickCount > 2 ? (
          <View style={styles.tickRow}>
            {Array.from({ length: tickCount }, (_, i) => (
              <View key={i} style={styles.tickDot} />
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  box: {
    position: 'relative',
    justifyContent: 'space-between',
    borderWidth: 1,
    overflow: 'hidden',
    ...(Platform.OS === 'web' ? ({ cursor: 'ew-resize', touchAction: 'none', userSelect: 'none' } as any) : null),
  },
  boxDesktop: {
    width: '48.5%',
    minHeight: 46,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingTop: 5,
    paddingBottom: 6,
    backgroundColor: 'rgba(30, 41, 59, 0.62)',
    borderColor: 'rgba(148, 163, 184, 0.18)',
  },
  boxCard: {
    width: '48.5%',
    minHeight: 48,
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingTop: 5,
    paddingBottom: 6,
  },
  boxCompact: {
    minWidth: 96,
    height: 42,
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingTop: 4,
    paddingBottom: 5,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    borderColor: 'rgba(148, 163, 184, 0.24)',
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 4,
  },
  title: {
    fontFamily: mono,
    fontSize: 9.5,
    fontWeight: '700',
    letterSpacing: 0.3,
    flexShrink: 1,
  },
  actionBtn: {
    borderWidth: 1,
    borderRadius: 3,
    paddingHorizontal: 4,
    paddingVertical: 1,
  },
  actionText: {
    fontFamily: mono,
    fontSize: 8.5,
    fontWeight: '700',
  },
  valRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
    gap: 4,
  },
  arrow: {
    fontSize: 12,
    fontWeight: '700',
    opacity: 0.65,
  },
  value: {
    fontFamily: mono,
    fontSize: 11.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
    textAlign: 'center',
  },
  valueCompact: {
    fontSize: 10.5,
  },
  meterTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 2,
    backgroundColor: 'rgba(148, 163, 184, 0.16)',
  },
  meterFill: {
    height: '100%',
    opacity: 0.85,
  },
  tickRow: {
    ...StyleSheet.absoluteFillObject,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 3,
  },
  tickDot: {
    width: 1,
    height: 2,
    backgroundColor: 'rgba(15, 23, 42, 0.65)',
  },
});
