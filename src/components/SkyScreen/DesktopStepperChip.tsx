/**
 * DesktopStepperChip.tsx — 데스크탑 웹 하단 바용 수치 스텝퍼(클릭 · 수평 드래그 스크럽 · 호버 휠 스크롤 지원).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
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
}

export const DesktopStepperChip: React.FC<DesktopStepperChipProps> = ({
  label, valueText, value, onDec, onInc, onReset, onScrub, computeDrag, computeWheel,
}) => {
  const chipRef = useRef<any>(null);
  const valRef = useRef(value);
  valRef.current = value;
  const onScrubRef = useRef(onScrub);
  onScrubRef.current = onScrub;
  const computeWheelRef = useRef(computeWheel);
  computeWheelRef.current = computeWheel;
  const justDraggedRef = useRef(false);
  const [scrubbing, setScrubbing] = useState(false);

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
      onScrubRef.current(computeWheelRef.current(valRef.current, steps));
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, []);

  const handleValPointerDown = useCallback((e: any) => {
    if (Platform.OS !== 'web') return;
    const startX = e?.nativeEvent?.clientX ?? e?.clientX;
    if (typeof startX !== 'number') return;
    const startVal = valRef.current;
    let dragged = false;
    const prevCursor = document.body.style.cursor;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!dragged && Math.abs(dx) > 3) {
        dragged = true;
        setScrubbing(true);
        document.body.style.cursor = 'ew-resize';
      }
      if (dragged) onScrubRef.current(computeDrag(startVal, dx));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (dragged) {
        justDraggedRef.current = true;
        setScrubbing(false);
        document.body.style.cursor = prevCursor;
        setTimeout(() => { justDraggedRef.current = false; }, 40);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, [computeDrag]);

  const handlePressVal = useCallback(() => {
    if (justDraggedRef.current) return;
    onReset();
  }, [onReset]);

  return (
    <View ref={chipRef} style={[styles.stepper, scrubbing && styles.stepperScrubbing]}>
      <TouchableOpacity onPress={onDec} style={styles.stepBtn} activeOpacity={0.7}>
        <Text style={styles.stepBtnText}>−</Text>
      </TouchableOpacity>
      <View onPointerDown={handleValPointerDown} style={styles.stepDragHit}>
        <TouchableOpacity onPress={handlePressVal} style={styles.stepValWrap} activeOpacity={0.7}>
          <Text style={styles.stepLabel}>{label}</Text>
          <Text style={styles.stepValue}>{valueText}</Text>
        </TouchableOpacity>
      </View>
      <TouchableOpacity onPress={onInc} style={styles.stepBtn} activeOpacity={0.7}>
        <Text style={styles.stepBtnText}>+</Text>
      </TouchableOpacity>
    </View>
  );
};

const styles = StyleSheet.create({
  stepper: {
    flexDirection: 'row', alignItems: 'center', height: 30, borderRadius: 8,
    backgroundColor: 'rgba(30, 41, 59, 0.78)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.18)', overflow: 'hidden',
  },
  stepperScrubbing: { borderColor: '#38BDF8', backgroundColor: 'rgba(56, 189, 248, 0.16)' },
  stepBtn: {
    width: 24, height: '100%', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(15, 23, 42, 0.4)',
    ...(Platform.OS === 'web' ? ({ cursor: 'pointer', userSelect: 'none' } as any) : null),
  },
  stepBtnText: { color: '#CBD5E1', fontSize: 14, fontWeight: '700', lineHeight: 16 },
  stepDragHit: {
    height: '100%', justifyContent: 'center',
    ...(Platform.OS === 'web' ? ({ cursor: 'ew-resize', userSelect: 'none' } as any) : null),
  },
  stepValWrap: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, height: '100%' },
  stepLabel: { fontSize: 10.5, fontWeight: '600', color: '#94A3B8' },
  stepValue: { fontFamily: monoFont, fontSize: 11.5, fontWeight: '700', color: '#F8FAFC', fontVariant: ['tabular-nums'] },
});
