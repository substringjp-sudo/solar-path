/**
 * DesktopStepperChip.tsx — 데스크탑 웹 하단 바용 수치 스텝퍼(클릭 · 수평 드래그 스크럽 · 호버 휠 스크롤 지원).
 */
import React, { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { mono as monoFont } from '../../theme/tokens';

export interface DesktopStepperChipProps {
  label: string;
  valueText: string;
  value: number;
  onDec: () => void;
  onInc: () => void;
  onReset: () => void;
  onScrub: (next: number) => void;
  computeDrag: (startVal: number, dxPx: number) => number;
  computeWheel: (currentVal: number, deltaSteps: number) => number;
  onScrubStart?: () => void;
  onScrubEnd?: () => void;
  renderRuler?: (state: { active: boolean; dragging: boolean }) => React.ReactNode;
}

export const DesktopStepperChip: React.FC<DesktopStepperChipProps> = ({
  label, valueText, value, onDec, onInc, onReset, onScrub, computeDrag, computeWheel,
  onScrubStart, onScrubEnd, renderRuler,
}) => {
  const chipRef = useRef<any>(null);
  const decRef = useRef<any>(null);
  const incRef = useRef<any>(null);
  const valRef = useRef(value);
  valRef.current = value;
  const onDecRef = useRef(onDec);
  onDecRef.current = onDec;
  const onIncRef = useRef(onInc);
  onIncRef.current = onInc;
  const onResetRef = useRef(onReset);
  onResetRef.current = onReset;
  const onScrubRef = useRef(onScrub);
  onScrubRef.current = onScrub;
  const computeDragRef = useRef(computeDrag);
  computeDragRef.current = computeDrag;
  const computeWheelRef = useRef(computeWheel);
  computeWheelRef.current = computeWheel;
  const onScrubStartRef = useRef(onScrubStart);
  onScrubStartRef.current = onScrubStart;
  const onScrubEndRef = useRef(onScrubEnd);
  onScrubEndRef.current = onScrubEnd;
  const wheelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [wheelActive, setWheelActive] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'web') return undefined;
    const node = chipRef.current as HTMLElement | null;
    if (!node || typeof node.addEventListener !== 'function') return undefined;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const raw = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : -e.deltaY;
      if (raw === 0) return;
      const steps = Math.max(-2.5, Math.min(2.5, raw / 60));
      setWheelActive(true);
      if (wheelTimerRef.current) clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = setTimeout(() => {
        setWheelActive(false);
        wheelTimerRef.current = null;
      }, 1100);
      onScrubRef.current(computeWheelRef.current(valRef.current, steps));
    };

    let cleanupActiveDrag: (() => void) | null = null;

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const target = e.target as Node | null;
      const decEl = decRef.current as HTMLElement | null;
      const incEl = incRef.current as HTMLElement | null;
      const zone: 'dec' | 'inc' | 'val' =
        decEl && target && decEl.contains(target)
          ? 'dec'
          : incEl && target && incEl.contains(target)
            ? 'inc'
            : 'val';

      const pointerId = e.pointerId;
      const startX = e.clientX;
      const startVal = valRef.current;
      let dragged = false;
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = 'none';

      try {
        node.setPointerCapture?.(pointerId);
      } catch {
        // 일부 브라우저·합성 이벤트에서는 pointer capture 생략
      }

      const onMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const dx = ev.clientX - startX;
        if (!dragged && Math.abs(dx) > 3) {
          dragged = true;
          setScrubbing(true);
          document.body.style.cursor = 'ew-resize';
          onScrubStartRef.current?.();
        }
        if (dragged) {
          onScrubRef.current(computeDragRef.current(startVal, dx));
        }
      };

      const finish = (cancelled: boolean) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('blur', onCancel);
        cleanupActiveDrag = null;
        try {
          if (node.hasPointerCapture?.(pointerId)) node.releasePointerCapture(pointerId);
        } catch {
          // ignore
        }
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        if (dragged) {
          setScrubbing(false);
          onScrubEndRef.current?.();
        } else if (!cancelled) {
          if (zone === 'dec') onDecRef.current();
          else if (zone === 'inc') onIncRef.current();
          else onResetRef.current();
        }
      };

      const onUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        finish(false);
      };
      const onCancel = () => finish(true);

      cleanupActiveDrag = () => finish(true);
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('blur', onCancel);
    };

    node.addEventListener('wheel', onWheel, { passive: false });
    node.addEventListener('pointerdown', onPointerDown, { passive: false });
    return () => {
      cleanupActiveDrag?.();
      if (wheelTimerRef.current) {
        clearTimeout(wheelTimerRef.current);
        wheelTimerRef.current = null;
      }
      node.removeEventListener('wheel', onWheel);
      node.removeEventListener('pointerdown', onPointerDown);
    };
  }, []);

  const isWeb = Platform.OS === 'web';
  const rulerActive = scrubbing || wheelActive;

  return (
    <View style={[styles.chipHost, rulerActive && styles.chipHostActive]}>
      {rulerActive && renderRuler ? renderRuler({ active: rulerActive, dragging: scrubbing }) : null}
      <View ref={chipRef} style={[styles.stepper, scrubbing && styles.stepperScrubbing]}>
        <TouchableOpacity ref={decRef} onPress={isWeb ? undefined : onDec} style={styles.stepBtn} activeOpacity={0.7}>
          <Text selectable={false} style={styles.stepBtnText}>−</Text>
        </TouchableOpacity>
        <View style={styles.stepDragHit}>
          <TouchableOpacity onPress={isWeb ? undefined : onReset} style={styles.stepValWrap} activeOpacity={0.7}>
            <Text selectable={false} style={styles.stepLabel}>{label}</Text>
            <Text selectable={false} style={styles.stepValue}>{valueText}</Text>
          </TouchableOpacity>
        </View>
        <TouchableOpacity ref={incRef} onPress={isWeb ? undefined : onInc} style={styles.stepBtn} activeOpacity={0.7}>
          <Text selectable={false} style={styles.stepBtnText}>+</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  chipHost: {
    position: 'relative',
    overflow: 'visible',
    zIndex: 1,
  },
  chipHostActive: {
    zIndex: 50,
  },
  stepper: {
    flexDirection: 'row', alignItems: 'center', height: 30, borderRadius: 8,
    backgroundColor: 'rgba(30, 41, 59, 0.78)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.18)', overflow: 'hidden',
    ...(Platform.OS === 'web' ? ({ touchAction: 'none', userSelect: 'none' } as any) : null),
  },
  stepperScrubbing: { borderColor: '#38BDF8', backgroundColor: 'rgba(56, 189, 248, 0.16)' },
  stepBtn: {
    width: 24, height: '100%', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(15, 23, 42, 0.4)',
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer', userSelect: 'none', touchAction: 'none' } as any) : null),
  },
  stepBtnText: { color: '#CBD5E1', fontSize: 14, fontWeight: '700', lineHeight: 16 },
  stepDragHit: {
    height: '100%', justifyContent: 'center',
    ...(Platform.OS === 'web' ? ({ cursor: 'ew-resize', userSelect: 'none', touchAction: 'none' } as any) : null),
  },
  stepValWrap: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, height: '100%' },
  stepLabel: { fontSize: 10.5, fontWeight: '600', color: '#94A3B8' },
  stepValue: { fontFamily: monoFont, fontSize: 11.5, fontWeight: '700', color: '#F8FAFC', fontVariant: ['tabular-nums'] },
});
