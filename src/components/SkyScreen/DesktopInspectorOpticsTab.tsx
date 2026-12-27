/**
 * DesktopInspectorOpticsTab.tsx — 데스크탑 인스펙터 '광학 · 효과' 탭.
 *
 * 렌즈 마운트 · 원형 필터(최대 2슬롯) · 필름 백 · 토이박스 이벤트를 3D 뷰포트를 가리지 않고
 * 실시간으로 켜고 끄며 세부 슬라이더를 조절할 수 있습니다.
 */
import React, { useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Aperture, RotateCcw } from '../ui/icons';
import { L3, type Language } from '../../utils/ui/i18n';
import { mono as monoFont } from '../../theme/tokens';
import {
  createDefaultGearBag,
  hasActiveOpticalGear,
  toggleFrontFilter,
  type CameraGearBagState,
  type FilmBackMode,
  type FrontFilterId,
  type OpticalLensMount,
} from '../../utils/photo/algorithms/cameraGearBag';
import { DEFAULT_STANDARD_LENS, isStandardLensActive } from '../../utils/photo/standardLens';
import { buildStandardLensRows, type StandardLensControls } from './standardLensRows';
import type { MonochromeOpticalFilter } from '../../utils/photo/algorithms/opticalFilters';
import {
  evaluateToyboxAvailability,
  TOYBOX_ITEMS,
  toyboxDisabledReason,
  toyboxLabel,
  type ToyboxMode,
  type ToyboxWeatherInput,
} from '../../engine';

export interface DesktopInspectorOpticsTabProps {
  language: Language;
  gearBag: CameraGearBagState;
  onChangeGearBag: React.Dispatch<React.SetStateAction<CameraGearBagState>>;
  /** 표준 렌즈 하위 설정("일반" 촬영에서만) */
  lensControls: StandardLensControls | null;
  toyboxMode: ToyboxMode;
  onChangeToyboxMode: (next: ToyboxMode) => void;
  sunAltitude: number;
  weatherObs: ToyboxWeatherInput | null;
  isLowSpec: boolean;
  onOpenCameraBag: () => void;
}

const LENS_OPTIONS: { id: OpticalLensMount; ko: string; en: string; ja: string }[] = [
  { id: 'standard', ko: '표준', en: 'Standard', ja: '標準' },
  { id: 'scheimpflug', ko: '틸트-시프트', en: 'Tilt-Shift', ja: 'チルトシフト' },
  { id: 'dolly', ko: '원근 압축', en: 'Dolly Zoom', ja: '遠近圧縮' },
  { id: 'anamorphic', ko: '아나모픽', en: 'Anamorphic', ja: 'アナモル' },
];

const FILTER_OPTIONS: { id: FrontFilterId; ko: string; en: string; ja: string }[] = [
  { id: 'gnd', ko: '능선 GND', en: 'GND', ja: '稜線GND' },
  { id: 'cpl', ko: '90° CPL', en: 'CPL', ja: 'CPL' },
  { id: 'nd1000', ko: 'ND1000', en: 'ND1000', ja: 'ND1000' },
  { id: 'dehaze', ko: '연무·산수', en: 'Dehaze', ja: '霞除去' },
  { id: 'proMist', ko: 'Pro-Mist', en: 'Pro-Mist', ja: 'Pro-Mist' },
  { id: 'astroClear', ko: '광해 컷', en: 'Astro-Cut', ja: '光害カット' },
  { id: 'ghostClean', ko: '고스트 억제', en: 'Anti-Ghost', ja: 'ゴースト' },
];

const FILM_OPTIONS: { id: FilmBackMode; ko: string; en: string; ja: string }[] = [
  { id: 'natural', ko: '표준 센서', en: 'Natural', ja: '標準' },
  { id: 'sunsetWb', ko: '노을 색감 락', en: 'Sunset Lock', ja: '夕焼け固定' },
  { id: 'monoZone', ko: 'Zone 흑백', en: 'Zone B&W', ja: 'Zone白黒' },
];

const MONO_OPTIONS: { id: MonochromeOpticalFilter; label: string }[] = [
  { id: 'red25A', label: 'Red 25A' },
  { id: 'orange21', label: 'Orange 21' },
  { id: 'yellow8', label: 'Yellow 8' },
  { id: 'deepSky', label: 'IR 720nm' },
  { id: 'neutral', label: 'Neutral' },
];

const MiniSlider: React.FC<{
  label: string;
  valueText: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
}> = ({ label, valueText, min, max, step, value, onChange }) => (
  <View style={styles.sliderBlock}>
    <View style={styles.sliderHead}>
      <Text style={styles.sliderLabel}>{label}</Text>
      <Text style={styles.sliderVal}>{valueText}</Text>
    </View>
    {Platform.OS === 'web'
      ? React.createElement('input', {
          type: 'range',
          min,
          max,
          step,
          value,
          onChange: (e: any) => onChange(Number(e.target.value)),
          style: { width: '100%', accentColor: '#38BDF8', cursor: 'pointer', height: 16, margin: 0 },
        })
      : null}
  </View>
);

const OpticsDetailControls: React.FC<{
  language: Language;
  gearBag: CameraGearBagState;
  onChangeGearBag: React.Dispatch<React.SetStateAction<CameraGearBagState>>;
  isLowSpec: boolean;
}> = ({ language, gearBag, onChangeGearBag, isLowSpec }) => (
  <>
    {!isLowSpec && gearBag.lensMount === 'scheimpflug' ? (
      <View style={styles.detailBox}>
        <MiniSlider
          label={L3(language, '3D 초점 거리', 'Focus Distance', '焦点距離')}
          valueText={gearBag.focusDistM >= 1000 ? `${(gearBag.focusDistM / 1000).toFixed(1)}km` : `${gearBag.focusDistM}m`}
          min={300} max={5000} step={50} value={gearBag.focusDistM}
          onChange={(v) => onChangeGearBag((s) => ({ ...s, focusDistM: v }))}
        />
        <MiniSlider
          label={L3(language, '틸트 각도', 'Tilt Pitch', 'チルト角')}
          valueText={`${gearBag.tiltPitchDeg > 0 ? '+' : ''}${gearBag.tiltPitchDeg}°`}
          min={-16} max={16} step={1} value={gearBag.tiltPitchDeg}
          onChange={(v) => onChangeGearBag((s) => ({ ...s, tiltPitchDeg: v }))}
        />
        <View style={styles.pillRow}>
          {([1.4, 2.0, 2.8, 4.0] as const).map((f) => (
            <TouchableOpacity key={f} style={[styles.subPill, gearBag.apertureF === f && styles.subPillActive]} onPress={() => onChangeGearBag((s) => ({ ...s, apertureF: f }))}>
              <Text style={[styles.subPillText, gearBag.apertureF === f && styles.subPillTextActive]}>{`f/${f}`}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    ) : null}

    {!isLowSpec && gearBag.lensMount === 'dolly' ? (
      <View style={styles.detailBox}>
        <MiniSlider
          label={L3(language, '원경 압축 배율', 'Compression', '遠近圧縮倍率')}
          valueText={`${gearBag.dollyFarZoom.toFixed(2)}×`}
          min={1.2} max={2.2} step={0.05} value={gearBag.dollyFarZoom}
          onChange={(v) => onChangeGearBag((s) => ({ ...s, dollyFarZoom: v }))}
        />
      </View>
    ) : null}

    {gearBag.frontFilters.includes('gnd') ? (
      <View style={styles.detailBox}>
        <View style={styles.pillRow}>
          {(['reverse', 'standard'] as const).map((mode) => (
            <TouchableOpacity key={mode} style={[styles.subPill, gearBag.gndMode === mode && styles.subPillActive]} onPress={() => onChangeGearBag((s) => ({ ...s, gndMode: mode }))}>
              <Text style={[styles.subPillText, gearBag.gndMode === mode && styles.subPillTextActive]}>
                {mode === 'reverse' ? L3(language, '리버스 GND', 'Reverse', 'リバース') : L3(language, '표준 GND', 'Standard', '標準')}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
        <MiniSlider
          label={L3(language, 'GND 감광 농도', 'GND Density', 'GND減光')}
          valueText={`-${gearBag.gndStops.toFixed(1)} EV`}
          min={0.5} max={4.0} step={0.1} value={gearBag.gndStops}
          onChange={(v) => onChangeGearBag((s) => ({ ...s, gndStops: v }))}
        />
      </View>
    ) : null}

    {gearBag.frontFilters.includes('nd1000') ? (
      <View style={styles.detailBox}>
        <MiniSlider
          label={L3(language, 'ND1000 구름 노출', 'ND1000 Flow', 'ND1000露光')}
          valueText={`${gearBag.ndDurationSec}s`}
          min={3} max={60} step={1} value={gearBag.ndDurationSec}
          onChange={(v) => onChangeGearBag((s) => ({ ...s, ndDurationSec: v }))}
        />
      </View>
    ) : null}

    {gearBag.frontFilters.includes('dehaze') ? (
      <View style={styles.detailBox}>
        <MiniSlider
          label={L3(language, '연무 (-산수화 ↔ +제거)', 'Haze Control', '霞制御')}
          valueText={`${gearBag.dehazeStrength >= 0 ? '+' : ''}${Math.round(gearBag.dehazeStrength * 100)}%`}
          min={-1} max={1} step={0.05} value={gearBag.dehazeStrength}
          onChange={(v) => onChangeGearBag((s) => ({ ...s, dehazeStrength: v }))}
        />
      </View>
    ) : null}

    {gearBag.frontFilters.includes('proMist') ? (
      <View style={styles.detailBox}>
        <Text style={styles.sliderLabel}>Black Pro-Mist</Text>
        <View style={styles.pillRow}>
          {([0.125, 0.25, 0.5, 1] as const).map((gr) => (
            <TouchableOpacity key={gr} style={[styles.subPill, gearBag.proMistGrade === gr && styles.subPillActive]} onPress={() => onChangeGearBag((s) => ({ ...s, proMistGrade: gr }))}>
              <Text style={[styles.subPillText, gearBag.proMistGrade === gr && styles.subPillTextActive]}>{gr === 1 ? '1' : `1/${Math.round(1 / gr)}`}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    ) : null}

    {gearBag.filmBack === 'monoZone' ? (
      <View style={styles.detailBox}>
        <Text style={styles.sliderLabel}>{L3(language, '흑백 컬러 필터', 'B&W Color Filter', '白黒フィルター')}</Text>
        <View style={styles.pillRow}>
          {MONO_OPTIONS.map((mc) => (
            <TouchableOpacity key={mc.id} style={[styles.subPill, gearBag.monoFilter === mc.id && styles.subPillActive]} onPress={() => onChangeGearBag((s) => ({ ...s, monoFilter: mc.id }))}>
              <Text style={[styles.subPillText, gearBag.monoFilter === mc.id && styles.subPillTextActive]}>{mc.label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    ) : null}
  </>
);

export const DesktopInspectorOpticsTab: React.FC<DesktopInspectorOpticsTabProps> = ({
  language, gearBag, onChangeGearBag, lensControls, toyboxMode, onChangeToyboxMode,
  sunAltitude, weatherObs, isLowSpec, onOpenCameraBag,
}) => {
  const [toyHint, setToyHint] = useState<string | null>(null);
  const toyboxAvail = useMemo(() => evaluateToyboxAvailability(weatherObs, sunAltitude), [weatherObs, sunAltitude]);
  const anyActive = hasActiveOpticalGear(gearBag) || (lensControls !== null && isStandardLensActive(lensControls.lens)) || toyboxMode !== null;

  return (
    <View style={styles.root}>
      {/* 상단 액션: 광학 가방 전체 보기 + 초기화 */}
      <View style={styles.topActionRow}>
        <TouchableOpacity style={styles.bagBtn} activeOpacity={0.75} onPress={onOpenCameraBag}>
          <Aperture size={13} color="#38BDF8" />
          <Text style={styles.bagBtnText}>{L3(language, '광학 가방 전체 보기', 'Open Optics Bag', '光学バッグを開く')}</Text>
        </TouchableOpacity>
        {anyActive ? (
          <TouchableOpacity
            style={styles.resetBtn}
            activeOpacity={0.75}
            onPress={() => { onChangeGearBag(createDefaultGearBag()); lensControls?.onChangeLens(DEFAULT_STANDARD_LENS); onChangeToyboxMode(null); setToyHint(null); }}
          >
            <RotateCcw size={12} color="#CBD5E1" />
          </TouchableOpacity>
        ) : null}
      </View>

      {/* 1. 렌즈 마운트 */}
      {!isLowSpec ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{L3(language, '렌즈 마운트', 'Lens Mount', 'レンズマウント')}</Text>
          <View style={styles.grid2}>
            {LENS_OPTIONS.map((item) => {
              const active = gearBag.lensMount === item.id;
              return (
                <TouchableOpacity key={item.id} style={[styles.chip, active && styles.chipActive]} activeOpacity={0.75} onPress={() => onChangeGearBag((s) => ({ ...s, lensMount: item.id }))}>
                  <Text style={[styles.chipText, active && styles.chipTextActive]} numberOfLines={1}>{L3(language, item.ko, item.en, item.ja)}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <TouchableOpacity
            style={[styles.toggleRow, (gearBag.verticalShift || gearBag.lensMount === 'scheimpflug') && styles.chipActive]}
            activeOpacity={0.75}
            onPress={() => onChangeGearBag((s) => ({ ...s, verticalShift: !s.verticalShift }))}
          >
            <Text style={[styles.chipText, (gearBag.verticalShift || gearBag.lensMount === 'scheimpflug') && styles.chipTextActive]}>
              {L3(language, '건물 수직선 시프트 교정 (PC-E)', 'Vertical Shift (PC-E)', '垂直シフト補正 (PC-E)')}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {lensControls && (isLowSpec || gearBag.lensMount === 'standard') ? (
        <View style={styles.detailBox}>
          {buildStandardLensRows(lensControls, language).map((r) => (
            <View key={r.key} style={styles.sliderBlock}>
              <View style={styles.sliderHead}>
                <Text style={styles.sliderLabel}>{r.title}</Text>
                <Text style={styles.sliderVal}>{r.value}</Text>
              </View>
              <View style={styles.pillRow}>
                {r.chips.map((ch) => (
                  <TouchableOpacity key={ch.key} style={[styles.subPill, ch.active && styles.subPillActive]} accessibilityLabel={`${r.title} ${ch.label}`} onPress={ch.onPress}>
                    <Text style={[styles.subPillText, ch.active && styles.subPillTextActive]}>{ch.label}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          ))}
        </View>
      ) : null}

      {/* 2. 원형 광학 필터 (최대 2개) */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>
          {L3(language, `원형 필터 (${gearBag.frontFilters.length}/2)`, `Filters (${gearBag.frontFilters.length}/2)`, `フィルター (${gearBag.frontFilters.length}/2)`)}
        </Text>
        <View style={styles.grid2}>
          {FILTER_OPTIONS.map((item) => {
            const slot = gearBag.frontFilters.indexOf(item.id);
            const active = slot !== -1;
            return (
              <TouchableOpacity key={item.id} style={[styles.chip, active && styles.chipActive]} activeOpacity={0.75} onPress={() => onChangeGearBag((s) => toggleFrontFilter(s, item.id))}>
                <Text style={[styles.chipText, active && styles.chipTextActive]} numberOfLines={1}>{L3(language, item.ko, item.en, item.ja)}</Text>
                {active ? <Text style={styles.slotBadge}>{slot + 1}</Text> : null}
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* 3. 필름 · 센서 백 */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{L3(language, '필름 · 센서 백', 'Film & Sensor', 'フィルム・センサー')}</Text>
        <View style={styles.pillRow}>
          {FILM_OPTIONS.map((item) => {
            const active = gearBag.filmBack === item.id;
            return (
              <TouchableOpacity key={item.id} style={[styles.subPill, active && styles.subPillActive]} activeOpacity={0.75} onPress={() => onChangeGearBag((s) => ({ ...s, filmBack: item.id }))}>
                <Text style={[styles.subPillText, active && styles.subPillTextActive]}>{L3(language, item.ko, item.en, item.ja)}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* 장착된 렌즈/필터 세부 슬라이더 */}
      <OpticsDetailControls language={language} gearBag={gearBag} onChangeGearBag={onChangeGearBag} isLowSpec={isLowSpec} />

      {/* 4. 토이박스 이벤트 */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{L3(language, '토이박스 하늘 이벤트', 'Toybox Sky Events', 'トイボックスイベント')}</Text>
        <View style={styles.pillRow}>
          {TOYBOX_ITEMS.map((id) => {
            const status = toyboxAvail[id];
            const selected = toyboxMode === id;
            const disabled = !status.available;
            return (
              <TouchableOpacity
                key={id}
                style={[styles.subPill, selected && styles.subPillActive, disabled && { opacity: 0.42 }]}
                activeOpacity={0.75}
                onPress={() => {
                  if (disabled) {
                    setToyHint(`${toyboxLabel(id, language)} · ${toyboxDisabledReason(status.reasonKey, language)}`);
                    return;
                  }
                  setToyHint(null);
                  onChangeToyboxMode(selected ? null : id);
                }}
              >
                <Text style={[styles.subPillText, selected && styles.subPillTextActive]}>{toyboxLabel(id, language)}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
        {toyHint ? <Text style={styles.hintText}>{toyHint}</Text> : null}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { gap: 14 },
  topActionRow: { flexDirection: 'row', gap: 6 },
  bagBtn: {
    flex: 1, height: 32, borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    backgroundColor: 'rgba(56, 189, 248, 0.14)', borderWidth: 1, borderColor: 'rgba(56, 189, 248, 0.4)',
  },
  bagBtnText: { fontSize: 11.5, fontWeight: '700', color: '#7DD3FC' },
  resetBtn: {
    width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center',
    backgroundColor: 'rgba(30, 41, 59, 0.8)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.22)',
  },
  section: { gap: 8 },
  sectionTitle: { fontSize: 11, fontWeight: '800', color: '#94A3B8', textTransform: 'uppercase', letterSpacing: 0.6 },
  grid2: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    width: '48%', height: 30, borderRadius: 8, paddingHorizontal: 9, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: 'rgba(30, 41, 59, 0.58)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.16)',
  },
  toggleRow: {
    height: 30, borderRadius: 8, paddingHorizontal: 10, justifyContent: 'center',
    backgroundColor: 'rgba(30, 41, 59, 0.58)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.16)',
  },
  chipActive: { backgroundColor: 'rgba(56, 189, 248, 0.2)', borderColor: '#38BDF8' },
  chipText: { fontSize: 11.5, fontWeight: '600', color: '#CBD5E1', flexShrink: 1 },
  chipTextActive: { color: '#7DD3FC', fontWeight: '700' },
  slotBadge: {
    fontFamily: monoFont, fontSize: 9.5, fontWeight: '800', color: '#0F172A', backgroundColor: '#38BDF8',
    paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, overflow: 'hidden',
  },
  pillRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  subPill: {
    paddingHorizontal: 9, paddingVertical: 5, borderRadius: 7,
    backgroundColor: 'rgba(30, 41, 59, 0.65)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.16)',
  },
  subPillActive: { backgroundColor: 'rgba(56, 189, 248, 0.22)', borderColor: '#38BDF8' },
  subPillText: { fontSize: 11, fontWeight: '600', color: '#CBD5E1' },
  subPillTextActive: { color: '#7DD3FC', fontWeight: '700' },
  detailBox: {
    padding: 10, borderRadius: 8, gap: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.65)', borderWidth: 1, borderColor: 'rgba(148, 163, 184, 0.16)',
  },
  sliderBlock: { gap: 4 },
  sliderHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sliderLabel: { fontSize: 11.5, fontWeight: '600', color: '#CBD5E1' },
  sliderVal: { fontFamily: monoFont, fontSize: 11.5, fontWeight: '700', color: '#38BDF8', fontVariant: ['tabular-nums'] },
  hintText: { fontSize: 10.5, color: '#94A3B8', lineHeight: 15 },
});
