/**
 * ValueDialStrip.tsx — 촬영 시간 · 동영상 길이 · 총 노출 · 서브셔터 · ISO 등을
 * 도트 지터 슬라이더(GenericSlider)로 부드럽게 조절하는 카메라 파라미터 바.
 *
 * - 유효한 옵션 목록을 0..100 슬라이더에 매핑해 드래그/탭 시 가장 가까운 스텝으로 스냅합니다.
 * - 좌우 끝 눈금 라벨과 드래그 중 플로팅 칩으로 현재 값을 직관적으로 확인합니다.
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { GlassSurface, glassTextShadow } from './GlassSurface';
import { useGlassInk } from './useGlassTone';
import { GenericSlider } from '../GenericSlider';
import { TEXT } from '../../theme/glassTokens';
import { color as DARK, mono, type } from '../../theme/tokens';

export interface DialOption<T extends number | string> {
  value: T;
  label: string;
  testID?: string;
  disabled?: boolean;
  major?: boolean;
}

interface Props<T extends number | string> {
  label?: string;
  valueText?: string;
  options: readonly DialOption<T>[];
  selectedValue: T;
  onSelect: (value: T) => void;
  isSelected?: (optionValue: T, selectedValue: T) => boolean;
  testID?: string;
  /** 좌측 고정 액션 칩 (예: 'NPF 자동' 토글) */
  leadingChip?: React.ReactNode;
}

export function ValueDialStrip<T extends number | string>({
  label,
  valueText,
  options,
  selectedValue,
  onSelect,
  isSelected,
  testID,
  leadingChip,
}: Props<T>) {
  const ink = useGlassInk();
  const accent = ink.accent;
  const lr = ink.lineRGB.map(Math.round).join(',');

  const enabledOptions = useMemo(
    () => options.filter((o) => !o.disabled),
    [options],
  );

  const checkSelected = useCallback(
    (optVal: T) => {
      if (isSelected) return isSelected(optVal, selectedValue);
      if (typeof optVal === 'number' && typeof selectedValue === 'number') {
        return Math.abs(optVal - selectedValue) < 1e-4;
      }
      return optVal === selectedValue;
    },
    [isSelected, selectedValue],
  );

  const activeIdx = useMemo(() => {
    const idx = enabledOptions.findIndex((o) => checkSelected(o.value));
    return idx;
  }, [enabledOptions, checkSelected]);

  const count = enabledOptions.length;
  const sliderPct = count <= 1 || activeIdx < 0 ? 0 : (activeIdx / (count - 1)) * 100;
  const lastIdxRef = useRef(activeIdx);
  lastIdxRef.current = activeIdx;

  const handleSliderChange = useCallback(
    (pct: number) => {
      if (count === 0) return;
      const idx = count === 1 ? 0 : Math.min(count - 1, Math.max(0, Math.round((pct / 100) * (count - 1))));
      if (idx !== lastIdxRef.current) {
        lastIdxRef.current = idx;
        onSelect(enabledOptions[idx].value);
      }
    },
    [count, enabledOptions, onSelect],
  );

  const [dragging, setDragging] = useState(false);
  const activeLabel = activeIdx >= 0 ? enabledOptions[activeIdx]?.label : (valueText ?? '');
  const firstLabel = enabledOptions[0]?.label;
  const lastLabel = count > 1 ? enabledOptions[count - 1]?.label : undefined;

  return (
    <View testID={testID} style={[styles.wrap, dragging && styles.wrapDragging]}>
      {(label || valueText) ? (
        <View style={styles.headerRow}>
          {label ? <Text style={[styles.label, { color: ink.textDim }]} numberOfLines={1}>{label}</Text> : <View />}
          {valueText ? <Text style={[styles.valueBadge, { color: accent }]}>{valueText}</Text> : null}
        </View>
      ) : null}

      <GlassSurface style={styles.trackSurface}>
        <View style={styles.trackRow}>
          {leadingChip ? <View style={[styles.leadingWrap, { borderRightColor: `rgba(${lr},0.16)` }]}>{leadingChip}</View> : null}
          <View style={styles.sliderCol}>
            <GenericSlider
              thin
              value={sliderPct}
              onChange={handleSliderChange}
              onGrant={() => setDragging(true)}
              onRelease={() => setDragging(false)}
              fillColor={accent}
              knobColor={accent}
            >
              <Text numberOfLines={1} style={[styles.knobText, { color: ink.text }]}>
                {activeLabel}
              </Text>
            </GenericSlider>
            {(firstLabel || lastLabel) ? (
              <View style={styles.rangeRow} pointerEvents="none">
                <Text style={[styles.rangeLabel, { color: ink.textDim }]}>{firstLabel}</Text>
                <Text style={[styles.rangeLabel, { color: ink.textDim }]}>{lastLabel}</Text>
              </View>
            ) : null}
          </View>
        </View>
      </GlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    gap: 5,
    position: 'relative',
    zIndex: 1,
  },
  wrapDragging: {
    zIndex: 60,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 2,
  },
  label: {
    ...type.label,
    flex: 1,
    color: DARK.textDim,
    ...glassTextShadow,
  },
  valueBadge: {
    fontFamily: mono,
    fontSize: 11.5,
    fontWeight: '700',
    color: DARK.accent,
    ...glassTextShadow,
  },
  trackSurface: {
    borderRadius: 0,
    paddingVertical: 4,
    paddingHorizontal: 4,
    // 드래그 중 GenericSlider 위로 뜨는 수치 칩이 GlassSurface 경계에서 잘리지 않도록 허용
    overflow: 'visible',
  },
  trackRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  leadingWrap: {
    paddingLeft: 4,
    paddingRight: 8,
    marginRight: 4,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: 'rgba(255,255,255,0.14)',
  },
  sliderCol: {
    flex: 1,
    minWidth: 0,
  },
  knobText: {
    fontFamily: mono,
    fontSize: 10.5,
    fontWeight: '700',
    color: TEXT,
  },
  rangeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    marginTop: -4,
    marginBottom: 2,
  },
  rangeLabel: {
    fontFamily: mono,
    fontSize: 9.5,
    opacity: 0.72,
  },
});
