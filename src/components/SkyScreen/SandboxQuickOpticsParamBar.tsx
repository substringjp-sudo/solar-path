/**
 * SandboxQuickOpticsParamBar.tsx — 빠른 광학 트레이 하단의 맥락형 세부 조절 바.
 * 현재 열린 탭(렌즈 · 필터 · 필름)에서 장착된 광학 항목의 핵심 파라미터를 시트를 닫지 않고 바로 조절합니다.
 */
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { GlassInk } from '../../theme/glassTokens';
import { mono } from '../../theme/tokens';
import { ChamferBorder } from '../glass/ChamferBorder';
import { hapticTick } from '../../utils/ui/haptics';
import { L3, type Language } from '../../utils/ui/i18n';
import { buildStandardLensRows, type StandardLensControls } from './standardLensRows';
import { OpticsScrubBox } from './OpticsScrubBox';
import type { CameraGearBagState, MonochromeOpticalFilter } from '../../utils/photo/algorithms';

export type QuickOpticsTab = 'lens' | 'filter' | 'film';

interface ParamChip {
  key: string;
  label: string;
  active: boolean;
  onPress: () => void;
}

interface ParamRowSpec {
  title: string;
  /** 지금 값(제목 밑에 작게) */
  value?: string;
  chips: ParamChip[];
}

function buildParamRow(
  tab: QuickOpticsTab,
  gear: CameraGearBagState,
  setGear: React.Dispatch<React.SetStateAction<CameraGearBagState>>,
  lang: Language,
): ParamRowSpec | null {
  if (tab === 'lens') {
    if (gear.lensMount === 'scheimpflug') {
      const fStops: ReadonlyArray<1.4 | 2.0 | 2.8 | 4.0> = [1.4, 2.0, 2.8, 4.0];
      return {
        title: L3(lang, '조리개', 'Aperture', '絞り'),
        chips: fStops.map(f => ({
          key: `f${f}`,
          label: `f/${f.toFixed(f === 2 || f === 4 ? 0 : 1)}`,
          active: gear.apertureF === f,
          onPress: () => setGear(s => ({ ...s, apertureF: f })),
        })),
      };
    }
    if (gear.lensMount === 'dolly') {
      const zooms = [1.3, 1.55, 2.0, 2.4];
      return {
        title: L3(lang, '압축', 'Zoom', '圧縮'),
        chips: zooms.map(z => ({
          key: `z${z}`,
          label: `${z.toFixed(z === 2 ? 0 : 1)}×`,
          active: Math.abs(gear.dollyFarZoom - z) < 0.08,
          onPress: () => setGear(s => ({ ...s, dollyFarZoom: z })),
        })),
      };
    }
    if (gear.lensMount === 'anamorphic') {
      const blades: ReadonlyArray<6 | 8 | 10> = [6, 8, 10];
      return {
        title: L3(lang, '선스타', 'Rays', '光芒'),
        chips: blades.map(b => ({
          key: `b${b}`,
          label: `${b}${L3(lang, '날', 'bl', '枚')}`,
          active: gear.sunstarBlades === b,
          onPress: () => setGear(s => ({ ...s, sunstarBlades: b })),
        })),
      };
    }
    return {
      title: L3(lang, '수직교정', 'Shift', '垂直'),
      chips: [
        {
          key: 'vshift',
          label: gear.verticalShift ? L3(lang, '켜짐', 'On', 'オン') : L3(lang, '꺼짐', 'Off', 'オフ'),
          active: gear.verticalShift,
          onPress: () => setGear(s => ({ ...s, verticalShift: !s.verticalShift })),
        },
      ],
    };
  }

  if (tab === 'filter') {
    const activeFilter = gear.frontFilters[gear.frontFilters.length - 1];
    if (!activeFilter) return null;
    if (activeFilter === 'gnd') {
      return {
        title: 'GND',
        chips: [
          {
            key: 'rev',
            label: gear.gndMode === 'reverse' ? L3(lang, '역GND', 'Rev', '逆GND') : L3(lang, '일반', 'Std', '標準'),
            active: gear.gndMode === 'reverse',
            onPress: () => setGear(s => ({ ...s, gndMode: s.gndMode === 'reverse' ? 'standard' : 'reverse' })),
          },
          ...[1.2, 1.8, 2.5].map(ev => ({
            key: `ev${ev}`,
            label: `-${ev}EV`,
            active: Math.abs(gear.gndStops - ev) < 0.2,
            onPress: () => setGear(s => ({ ...s, gndStops: ev })),
          })),
        ],
      };
    }
    if (activeFilter === 'nd1000') {
      return {
        title: L3(lang, '노출', 'Exp', '露光'),
        chips: [6, 12, 30, 60].map(sec => ({
          key: `nd${sec}`,
          label: `${sec}s`,
          active: gear.ndDurationSec === sec,
          onPress: () => setGear(s => ({ ...s, ndDurationSec: sec })),
        })),
      };
    }
    if (activeFilter === 'cpl') {
      return {
        title: 'CPL',
        chips: [
          { k: 'lo', l: L3(lang, '약', 'Low', '弱'), v: 0.45 },
          { k: 'md', l: L3(lang, '중', 'Mid', '中'), v: 0.78 },
          { k: 'hi', l: L3(lang, '강', 'Max', '強'), v: 1.0 },
        ].map(o => ({
          key: o.k,
          label: o.l,
          active: Math.abs(gear.cplStrength - o.v) < 0.14,
          onPress: () => setGear(s => ({ ...s, cplStrength: o.v })),
        })),
      };
    }
    if (activeFilter === 'proMist') {
      const grades: ReadonlyArray<0.125 | 0.25 | 0.5 | 1> = [0.125, 0.25, 0.5, 1];
      return {
        title: 'Mist',
        chips: grades.map(g => ({
          key: `pm${g}`,
          label: g === 1 ? '1' : `1/${Math.round(1 / g)}`,
          active: gear.proMistGrade === g,
          onPress: () => setGear(s => ({ ...s, proMistGrade: g })),
        })),
      };
    }
    if (activeFilter === 'dehaze') {
      return {
        title: L3(lang, '대기', 'Haze', '霞'),
        chips: [
          { k: 'ink', l: L3(lang, '산수화', 'Ink', '山水'), v: -0.45 },
          { k: 'mid', l: L3(lang, '선명', 'Clear', '鮮明'), v: 0.55 },
          { k: 'max', l: L3(lang, '강하게', 'Deep', '強'), v: 0.9 },
        ].map(o => ({
          key: o.k,
          label: o.l,
          active: Math.abs(gear.dehazeStrength - o.v) < 0.2,
          onPress: () => setGear(s => ({ ...s, dehazeStrength: o.v })),
        })),
      };
    }
    return null;
  }

  if (gear.filmBack === 'sunsetWb') {
    return {
      title: L3(lang, '노을락', 'Tone', '色味'),
      chips: [
        ...[0.45, 0.72, 1.0].map(v => ({
          key: `wb${v}`,
          label: `${Math.round(v * 100)}%`,
          active: Math.abs(gear.wbStrength - v) < 0.12,
          onPress: () => setGear(s => ({ ...s, wbStrength: v })),
        })),
        {
          key: 'hdr3',
          label: 'HDR 3×',
          active: gear.sunsetBracket3Shot,
          onPress: () => setGear(s => ({ ...s, sunsetBracket3Shot: !s.sunsetBracket3Shot })),
        },
      ],
    };
  }
  if (gear.filmBack === 'monoZone') {
    const filters: ReadonlyArray<{ id: MonochromeOpticalFilter; label: string }> = [
      { id: 'neutral', label: L3(lang, '표준', 'Std', '標準') },
      { id: 'yellow8', label: L3(lang, '황', 'Yel', '黄') },
      { id: 'orange21', label: L3(lang, '주', 'Org', '橙') },
      { id: 'red25A', label: L3(lang, '적', 'Red', '赤') },
    ];
    return {
      title: L3(lang, '필터', 'Tone', '色'),
      chips: filters.map(f => ({
        key: f.id,
        label: f.label,
        active: gear.monoFilter === f.id,
        onPress: () => setGear(s => ({ ...s, monoFilter: f.id })),
      })),
    };
  }
  return null;
}

interface Props {
  tab: QuickOpticsTab;
  gearBag: CameraGearBagState;
  onChangeGearBag: React.Dispatch<React.SetStateAction<CameraGearBagState>>;
  /** 표준 렌즈 하위 설정("일반" 촬영에서만) */
  lensControls?: StandardLensControls | null;
  language: Language;
  ink: GlassInk;
}

export const QuickOpticsParamBar: React.FC<Props> = ({
  tab,
  gearBag,
  onChangeGearBag,
  lensControls,
  language,
  ink,
}) => {
  const row = buildParamRow(tab, gearBag, onChangeGearBag, language);
  const stdRows = tab === 'lens' && gearBag.lensMount === 'standard' && lensControls
    ? buildStandardLensRows(lensControls, language)
    : [];
  return (
    <>
      {stdRows.length > 0 ? (
        <View style={[styles.scrubGrid, { borderTopColor: ink.frostBorder }]}>
          {stdRows.map((r) => (
            <OpticsScrubBox key={r.key} row={r} variant="compact" />
          ))}
        </View>
      ) : null}
      {row ? <ParamRow key={row.title} row={row} ink={ink} wide={false} /> : null}
    </>
  );
};

const ParamRow: React.FC<{ row: ParamRowSpec; ink: GlassInk; wide: boolean }> = ({ row, ink, wide }) => {
  return (
    <View style={[styles.wrap, { borderTopColor: ink.frostBorder }]}>
      <View style={wide ? styles.wideTitle : null}>
        <Text style={[styles.title, { color: ink.textDim }]} numberOfLines={1}>
          {row.title}
        </Text>
        {row.value ? <Text style={[styles.value, { color: ink.accent }]} numberOfLines={1}>{row.value}</Text> : null}
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {row.chips.map(ch => (
          <Pressable
            key={ch.key}
            onPress={() => {
              hapticTick();
              ch.onPress();
            }}
            accessibilityRole="button"
            style={styles.chip}
          >
            <ChamferBorder
              strokeWidth={2}
              color={ch.active ? ink.accent : 'rgba(241,245,249,0.22)'}
              fill={ch.active ? ink.activeBg : 'rgba(255,255,255,0.08)'}
            />
            <Text style={[styles.chipText, { color: ch.active ? ink.accent : ink.text }]}>
              {ch.label}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingTop: 7,
    marginTop: 7,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  scrubGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingTop: 7,
    marginTop: 7,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontFamily: mono,
    fontSize: 9.5,
    fontWeight: '700',
    minWidth: 34,
  },
  wideTitle: { width: 72 },
  value: { fontFamily: mono, fontSize: 9, fontWeight: '700' },
  chips: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingRight: 4,
  },
  chip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 0,
  },
  chipText: {
    fontFamily: mono,
    fontSize: 10,
    fontWeight: '700',
  },
});
