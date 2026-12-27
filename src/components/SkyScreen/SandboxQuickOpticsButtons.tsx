/**
 * SandboxQuickOpticsButtons.tsx — 샌드박스 좌측 상단 통합 글래스 광학 레일 & 토이박스(주기적 하늘 이벤트) 확장 트레이.
 *
 * 디자인 연속성:
 *  - 접힌 상태: 렌즈·필터·필름 단일 프로스트 세로 캡슐(레일) 바로 아래에 토이박스 원형 버튼이 위치하며,
 *    장착된 광학이나 실행 중인 토이박스 이벤트가 있으면 옆에 짧은 요약 배지로 현재 상태를 즉시 보여줍니다.
 *  - 펼친 상태: 광학 레일 또는 토이박스 옆으로 단일 프로스트 트레이가 스프링 슬라이드로 열립니다.
 *    토이박스는 단일 선택(라디오) 방식이며, 방금 누른 항목 1개만 주기적으로 동작합니다.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Dimensions, Pressable, ScrollView, StyleSheet, Text, View, Platform } from 'react-native';
import {
  Aperture,
  CircleDot,
  Contrast,
  Disc,
  Droplets,
  Film,
  Layers,
  Maximize2,
  MoveHorizontal,
  Plane,
  Rainbow,
  RotateCcw,
  Shield,
  Sparkles,
  Stars,
  SunDim,
  Sunset,
  WandSparkles,
  X,
  Zap,
} from '../ui/icons';
import { DotIcon } from '../glass/pixelIcons';
import { GlassSurface } from '../glass/GlassSurface';
import { ChamferBorder } from '../glass/ChamferBorder';
import { useGlassInk } from '../glass/useGlassTone';
import type { GlassInk } from '../../theme/glassTokens';
import { MiniFilterRingIcon, MiniLensBarrelIcon } from '../AstroCamera/CameraLensZoomSection';
import { mono } from '../../theme/tokens';
import { NATIVE, timeTo } from '../../theme/motion';
import { hapticTick } from '../../utils/ui/haptics';
import { L3, type Language } from '../../utils/ui/i18n';
import {
  summarizeGearForCell,
  toggleFrontFilter,
  type CameraGearBagState,
  type FilmBackMode,
  type FrontFilterId,
  type OpticalLensMount,
} from '../../utils/photo/algorithms';
import {
  evaluateToyboxAvailability,
  TOYBOX_ITEMS,
  toyboxDisabledReason,
  toyboxLabel,
  type ToyboxItemId,
  type ToyboxMode,
  type ToyboxWeatherInput,
} from '../../engine';
import { DEFAULT_STANDARD_LENS, standardLensBadge } from '../../utils/photo/standardLens';
import type { StandardLensControls } from './standardLensRows';
import { QuickOpticsParamBar, type QuickOpticsTab } from './SandboxQuickOpticsParamBar';

type QuickMenu = QuickOpticsTab | 'toybox' | null;

const EFFECT_LENS_ITEMS: ReadonlyArray<{
  id: OpticalLensMount;
  label: (lang: Language) => string;
  renderIcon: (active: boolean, ink: GlassInk) => React.ReactNode;
}> = [
  { id: 'standard', label: l => L3(l, '표준', 'Std', '標準'), renderIcon: (a, ink) => <DotIcon Icon={Aperture} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'scheimpflug', label: l => L3(l, '틸트', 'Tilt', 'チルト'), renderIcon: (a, ink) => <DotIcon Icon={Layers} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'dolly', label: l => L3(l, '원근압축', 'Dolly', '圧縮'), renderIcon: (a, ink) => <DotIcon Icon={Maximize2} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'anamorphic', label: l => L3(l, '아나모픽', 'Anamorp', 'アナモル'), renderIcon: (a, ink) => <DotIcon Icon={MoveHorizontal} size={13} color={a ? ink.accent : ink.text} /> },
];

const QUICK_FILTER_ITEMS: ReadonlyArray<{
  id: FrontFilterId;
  label: (lang: Language) => string;
  renderIcon: (active: boolean, ink: GlassInk) => React.ReactNode;
}> = [
  { id: 'gnd', label: () => 'GND', renderIcon: (a, ink) => <DotIcon Icon={Contrast} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'cpl', label: () => 'CPL', renderIcon: (a, ink) => <DotIcon Icon={Disc} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'nd1000', label: () => 'ND1000', renderIcon: (a, ink) => <DotIcon Icon={SunDim} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'dehaze', label: l => L3(l, '연무', 'Dehaze', '霞'), renderIcon: (a, ink) => <DotIcon Icon={Droplets} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'proMist', label: () => 'Mist', renderIcon: (a, ink) => <DotIcon Icon={Sparkles} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'astroClear', label: l => L3(l, '광해컷', 'Astro', '光害'), renderIcon: (a, ink) => <DotIcon Icon={Stars} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'ghostClean', label: l => L3(l, '고스트', 'Ghost', 'ゴースト'), renderIcon: (a, ink) => <DotIcon Icon={Shield} size={13} color={a ? ink.accent : ink.text} /> },
];

const QUICK_FILM_ITEMS: ReadonlyArray<{
  id: FilmBackMode;
  label: (lang: Language) => string;
  renderIcon: (active: boolean, ink: GlassInk) => React.ReactNode;
}> = [
  { id: 'natural', label: l => L3(l, '표준', 'Natural', '標準'), renderIcon: (a, ink) => <DotIcon Icon={CircleDot} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'sunsetWb', label: l => L3(l, '노을', 'Sunset', '夕焼'), renderIcon: (a, ink) => <DotIcon Icon={Sunset} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'monoZone', label: l => L3(l, '흑백', 'B&W', '白黒'), renderIcon: (a, ink) => <DotIcon Icon={Contrast} size={13} color={a ? ink.accent : ink.text} /> },
];

function renderToyboxIcon(id: ToyboxItemId, active: boolean, ink: GlassInk): React.ReactNode {
  const color = active ? ink.accent : ink.text;
  switch (id) {
    case 'meteor':
      return <DotIcon Icon={Sparkles} size={13} color={color} />;
    case 'airplane':
      return <DotIcon Icon={Plane} size={13} color={color} />;
    case 'fireworks':
      return <DotIcon Icon={Stars} size={13} color={color} />;
    case 'lightning':
      return <DotIcon Icon={Zap} size={13} color={color} />;
    case 'rainbow':
      return <DotIcon Icon={Rainbow} size={13} color={color} />;
  }
}

interface Props {
  language: Language;
  top: number;
  left?: number;
  teleX?: number;
  onChangeTeleX?: (x: number) => void;
  gearBag: CameraGearBagState;
  onChangeGearBag: React.Dispatch<React.SetStateAction<CameraGearBagState>>;
  /** 표준 렌즈 하위 설정("일반" 촬영에서만) */
  lensControls?: StandardLensControls | null;
  toyboxMode?: ToyboxMode;
  onChangeToyboxMode?: (next: ToyboxMode) => void;
  sunAltitude?: number;
  weatherObs?: ToyboxWeatherInput | null;
  isLowSpec?: boolean;
}

const QuickOpticsOptionStrip: React.FC<{
  openMenu: QuickOpticsTab;
  gearBag: CameraGearBagState;
  onChangeGearBag: React.Dispatch<React.SetStateAction<CameraGearBagState>>;
  language: Language;
  ink: GlassInk;
}> = ({ openMenu, gearBag, onChangeGearBag, language, ink }) => (
  <ScrollView
    horizontal
    showsHorizontalScrollIndicator={false}
    contentContainerStyle={styles.optionRow}
  >
    {openMenu === 'lens' &&
      EFFECT_LENS_ITEMS.map(item => {
        const active = gearBag.lensMount === item.id;
        return (
          <Pressable
            key={item.id}
            onPress={() => { hapticTick(); onChangeGearBag(s => ({ ...s, lensMount: item.id })); }}
            accessibilityRole="button"
            style={styles.optionChip}
          >
            <ChamferBorder
              strokeWidth={2}
              color={active ? ink.accent : 'rgba(241,245,249,0.22)'}
              fill={active ? ink.activeBg : 'rgba(255,255,255,0.07)'}
            />
            {item.renderIcon(active, ink)}
            <Text style={[styles.optionLabel, { color: active ? ink.accent : ink.text }]} numberOfLines={1}>
              {item.label(language)}
            </Text>
          </Pressable>
        );
      })}

    {openMenu === 'filter' &&
      QUICK_FILTER_ITEMS.map(f => {
        const active = gearBag.frontFilters.includes(f.id);
        return (
          <Pressable
            key={f.id}
            onPress={() => { hapticTick(); onChangeGearBag(s => toggleFrontFilter(s, f.id)); }}
            accessibilityRole="button"
            style={styles.optionChip}
          >
            <ChamferBorder
              strokeWidth={2}
              color={active ? ink.accent : 'rgba(241,245,249,0.22)'}
              fill={active ? ink.activeBg : 'rgba(255,255,255,0.07)'}
            />
            {f.renderIcon(active, ink)}
            <Text style={[styles.optionLabel, { color: active ? ink.accent : ink.text }]} numberOfLines={1}>
              {f.label(language)}
            </Text>
          </Pressable>
        );
      })}

    {openMenu === 'film' &&
      QUICK_FILM_ITEMS.map(item => {
        const active = gearBag.filmBack === item.id;
        return (
          <Pressable
            key={item.id}
            onPress={() => { hapticTick(); onChangeGearBag(s => ({ ...s, filmBack: item.id })); }}
            accessibilityRole="button"
            style={styles.optionChip}
          >
            <ChamferBorder
              strokeWidth={2}
              color={active ? ink.accent : 'rgba(241,245,249,0.22)'}
              fill={active ? ink.activeBg : 'rgba(255,255,255,0.07)'}
            />
            {item.renderIcon(active, ink)}
            <Text style={[styles.optionLabel, { color: active ? ink.accent : ink.text }]} numberOfLines={1}>
              {item.label(language)}
            </Text>
          </Pressable>
        );
      })}
  </ScrollView>
);

export const SandboxQuickOpticsButtons: React.FC<Props> = ({
  language,
  top,
  left = 12,
  gearBag,
  onChangeGearBag,
  lensControls = null,
  toyboxMode = null,
  onChangeToyboxMode,
  sunAltitude = 15,
  weatherObs = null,
  isLowSpec = false,
}) => {
  const [openMenu, setOpenMenu] = useState<QuickMenu>(null);
  const [toyboxHint, setToyboxHint] = useState<string | null>(null);
  const mountAnim = useRef(new Animated.Value(0)).current;
  const trayAnim = useRef(new Animated.Value(0)).current;
  const ink = useGlassInk();

  useEffect(() => {
    timeTo(mountAnim, 1, 'base', 'enter', { useNativeDriver: NATIVE }).start();
  }, [mountAnim]);

  const toyboxAvail = useMemo(
    () => evaluateToyboxAvailability(weatherObs, sunAltitude),
    [weatherObs, sunAltitude],
  );
  const toyboxActiveAvailable = toyboxMode !== null && toyboxAvail[toyboxMode].available;

  const stdBadge = lensControls && !isLowSpec && gearBag.lensMount === 'standard' ? standardLensBadge(lensControls.lens) : '';
  const lensActive = !isLowSpec && (gearBag.lensMount !== 'standard' || gearBag.verticalShift || stdBadge.length > 0);
  const filterActive = gearBag.frontFilters.length > 0;
  const filmActive = gearBag.filmBack !== 'natural';
  const activeSummary = [stdBadge, summarizeGearForCell(gearBag, language)].filter(Boolean).join(' · ');
  const trayMaxWidth = Math.max(220, Dimensions.get('window').width - left - 44 - 20);

  useEffect(() => {
    if (openMenu !== null) {
      trayAnim.setValue(0);
      Animated.spring(trayAnim, {
        toValue: 1,
        tension: 210,
        friction: 22,
        useNativeDriver: Platform.OS !== 'web',
      }).start();
    } else {
      setToyboxHint(null);
    }
  }, [openMenu !== null]);

  const toggleTab = (tab: Exclude<QuickMenu, null>) => {
    hapticTick();
    setToyboxHint(null);
    setOpenMenu(m => (m === tab ? null : tab));
  };

  const tabActiveReset =
    (openMenu === 'lens' && lensActive) ||
    (openMenu === 'filter' && filterActive) ||
    (openMenu === 'film' && filmActive) ||
    (openMenu === 'toybox' && toyboxMode !== null);

  const handleResetTab = () => {
    hapticTick();
    if (openMenu === 'lens') { onChangeGearBag(s => ({ ...s, lensMount: 'standard', verticalShift: false })); lensControls?.onChangeLens(DEFAULT_STANDARD_LENS); }
    else if (openMenu === 'filter') onChangeGearBag(s => ({ ...s, frontFilters: [] }));
    else if (openMenu === 'film') onChangeGearBag(s => ({ ...s, filmBack: 'natural' }));
    else if (openMenu === 'toybox') {
      setToyboxHint(null);
      onChangeToyboxMode?.(null);
    }
  };

  const tabs: ReadonlyArray<{ id: QuickOpticsTab; label: string; active: boolean }> = [
    ...(!isLowSpec ? [{ id: 'lens' as const, label: L3(language, '렌즈', 'Lens', 'レンズ'), active: lensActive }] : []),
    { id: 'filter', label: L3(language, '필터', 'Filter', 'フィルター'), active: filterActive },
    { id: 'film', label: L3(language, '필름', 'Film', 'フィルム'), active: filmActive },
  ];

  const defaultOpenTab: QuickOpticsTab = lensActive ? 'lens' : filterActive ? 'filter' : 'film';
  const isToyboxOpen = openMenu === 'toybox';

  const summaryText = useMemo(() => {
    const parts: string[] = [];
    if (activeSummary.length > 0) parts.push(activeSummary);
    if (toyboxMode !== null) parts.push(toyboxLabel(toyboxMode, language));
    return parts.join(' · ');
  }, [activeSummary, toyboxMode, language]);

  return (
    <>
      {openMenu !== null && (
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={() => setOpenMenu(null)}
          accessibilityLabel={L3(language, '닫기', 'Close', '閉じる')}
        />
      )}

      <Animated.View
        style={[
          styles.wrap,
          {
            top,
            left,
            opacity: mountAnim,
            transform: [
              { translateX: mountAnim.interpolate({ inputRange: [0, 1], outputRange: [-10, 0] }) },
              { scale: mountAnim.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) },
            ],
          },
        ]}
        pointerEvents="box-none"
      >
        <View style={styles.leftColumn}>
          <GlassSurface blurred style={styles.rail}>
            {!isLowSpec && (
              <>
                <Pressable
                  testID="sb-quick-lens-btn"
                  onPress={() => toggleTab('lens')}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: openMenu === 'lens' }}
                  accessibilityLabel={L3(language, '효과렌즈 빠른 선택', 'Quick effect lens selector', '効果レンズクイック選択')}
                  style={[styles.railBtn, openMenu === 'lens' && { backgroundColor: ink.activeBg }]}
                >
                  <MiniLensBarrelIcon active={openMenu === 'lens' || lensActive} kind="wide" />
                  {lensActive && <View style={[styles.activeDot, { backgroundColor: ink.accent }]} />}
                </Pressable>
                <View style={[styles.railDivider, { backgroundColor: ink.frostBorder }]} />
              </>
            )}

            <Pressable
              testID="sb-quick-filter-btn"
              onPress={() => toggleTab('filter')}
              accessibilityRole="button"
              accessibilityState={{ expanded: openMenu === 'filter' }}
              accessibilityLabel={L3(language, '필터 빠른 선택', 'Quick filter selector', 'フィルタークイック選択')}
              style={[styles.railBtn, openMenu === 'filter' && { backgroundColor: ink.activeBg }]}
            >
              <MiniFilterRingIcon active={openMenu === 'filter' || filterActive} />
              {gearBag.frontFilters.length > 0 && (
                <View style={[styles.countBadge, { backgroundColor: ink.accent }]}>
                  <Text style={[styles.countBadgeText, { color: ink.onAccent }]}>{gearBag.frontFilters.length}</Text>
                </View>
              )}
            </Pressable>

            <View style={[styles.railDivider, { backgroundColor: ink.frostBorder }]} />

            <Pressable
              testID="sb-quick-film-btn"
              onPress={() => toggleTab('film')}
              accessibilityRole="button"
              accessibilityState={{ expanded: openMenu === 'film' }}
              accessibilityLabel={L3(language, '필름 빠른 선택', 'Quick film selector', 'フィルムクイック選択')}
              style={[styles.railBtn, openMenu === 'film' && { backgroundColor: ink.activeBg }]}
            >
              <DotIcon Icon={Film} size={15} color={openMenu === 'film' || filmActive ? ink.accent : ink.icon} />
              {filmActive && <View style={[styles.activeDot, { backgroundColor: ink.accent }]} />}
            </Pressable>
          </GlassSurface>

          {/* 렌즈·필터·필름 레일 아래 독립 토이박스 버튼 */}
          {onChangeToyboxMode && (
            <GlassSurface blurred style={styles.toyboxRail}>
              <Pressable
                testID="sb-quick-toybox-btn"
                onPress={() => toggleTab('toybox')}
                accessibilityRole="button"
                accessibilityState={{ expanded: isToyboxOpen }}
                accessibilityLabel={L3(language, '토이박스 이벤트 선택', 'Toybox sky events', 'トイボックスイベント選択')}
                style={[styles.railBtn, (isToyboxOpen || toyboxMode !== null) && { backgroundColor: ink.activeBg }]}
              >
                <DotIcon Icon={WandSparkles} size={15} color={isToyboxOpen || toyboxMode !== null ? ink.accent : ink.icon} />
                {toyboxMode !== null && (
                  <View
                    style={[
                      styles.activeDot,
                      { backgroundColor: toyboxActiveAvailable ? ink.accent : ink.textDim },
                    ]}
                  />
                )}
              </Pressable>
            </GlassSurface>
          )}
        </View>

        {openMenu === null && summaryText.length > 0 && (
          <Pressable
            onPress={() => toggleTab(activeSummary.length > 0 ? defaultOpenTab : 'toybox')}
            accessibilityRole="button"
            style={styles.summaryWrap}
          >
            <GlassSurface blurred style={styles.summaryPill}>
              <View style={[styles.summaryDot, { backgroundColor: ink.accent }]} />
              <Text style={[styles.summaryText, { color: ink.text }]} numberOfLines={1}>{summaryText}</Text>
            </GlassSurface>
          </Pressable>
        )}

        {openMenu !== null && (
          <Animated.View
            style={[
              styles.trayAnimWrap,
              {
                maxWidth: trayMaxWidth,
                opacity: trayAnim,
                transform: [
                  { translateX: trayAnim.interpolate({ inputRange: [0, 1], outputRange: [-10, 0] }) },
                  { scale: trayAnim.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) },
                ],
              },
            ]}
          >
            <GlassSurface blurred style={styles.tray}>
              <View style={styles.trayHeader}>
                {isToyboxOpen ? (
                  <View style={styles.tabGroup}>
                    <View style={styles.tabPill}>
                      <ChamferBorder strokeWidth={2} color={ink.accent} fill={ink.activeBg} />
                      <DotIcon Icon={WandSparkles} size={11} color={ink.accent} />
                      <Text style={[styles.tabLabel, styles.tabLabelActive, { color: ink.accent }]}>
                        {L3(language, '토이박스', 'Toybox', 'トイボックス')}
                      </Text>
                    </View>
                  </View>
                ) : (
                  <View style={styles.tabGroup}>
                    {tabs.map(t => {
                      const selected = openMenu === t.id;
                      return (
                        <Pressable
                          key={t.id}
                          onPress={() => { hapticTick(); setOpenMenu(t.id); }}
                          accessibilityRole="tab"
                          accessibilityState={{ selected }}
                          style={styles.tabPill}
                        >
                          <ChamferBorder
                            strokeWidth={2}
                            color={selected ? ink.accent : 'rgba(241,245,249,0.18)'}
                            fill={selected ? ink.activeBg : 'rgba(255,255,255,0.05)'}
                          />
                          <Text style={[styles.tabLabel, { color: selected ? ink.accent : ink.textDim }, selected && styles.tabLabelActive]}>
                            {t.label}
                          </Text>
                          {t.active && !selected && <View style={[styles.tabMiniDot, { backgroundColor: ink.accent }]} />}
                        </Pressable>
                      );
                    })}
                  </View>
                )}

                <View style={styles.headerActions}>
                  {tabActiveReset && (
                    <Pressable onPress={handleResetTab} accessibilityRole="button" accessibilityLabel={L3(language, '초기화', 'Reset', 'リセット')} style={styles.iconAction}>
                      <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.08)" />
                      <DotIcon Icon={RotateCcw} size={12} color={ink.icon} />
                    </Pressable>
                  )}
                  <Pressable onPress={() => setOpenMenu(null)} accessibilityRole="button" accessibilityLabel={L3(language, '닫기', 'Close', '閉じる')} style={styles.iconAction}>
                    <ChamferBorder strokeWidth={2} color="rgba(241,245,249,0.22)" fill="rgba(255,255,255,0.08)" />
                    <X size={12} color={ink.icon} />
                  </Pressable>
                </View>
              </View>

              {isToyboxOpen ? (
                <>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.optionRow}
                  >
                    {TOYBOX_ITEMS.map(id => {
                      const status = toyboxAvail[id];
                      const selected = toyboxMode === id;
                      const disabled = !status.available;
                      return (
                        <Pressable
                          key={id}
                          testID={`sb-toybox-${id}`}
                          onPress={() => {
                            hapticTick();
                            if (disabled) {
                              setToyboxHint(
                                `${toyboxLabel(id, language)} · ${toyboxDisabledReason(status.reasonKey, language)}`,
                              );
                              return;
                            }
                            setToyboxHint(null);
                            onChangeToyboxMode?.(selected ? null : id);
                          }}
                          accessibilityRole="button"
                          accessibilityState={{ selected, disabled }}
                          style={[
                            styles.optionChip,
                            { opacity: disabled ? 0.4 : 1 },
                          ]}
                        >
                          <ChamferBorder
                            strokeWidth={2}
                            color={selected ? ink.accent : 'rgba(241,245,249,0.22)'}
                            fill={selected ? ink.activeBg : 'rgba(255,255,255,0.07)'}
                          />
                          {renderToyboxIcon(id, selected, ink)}
                          <Text
                            style={[styles.optionLabel, { color: selected ? ink.accent : ink.text }]}
                            numberOfLines={1}
                          >
                            {toyboxLabel(id, language)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>

                  {toyboxHint ? (
                    <Text style={[styles.toyboxHint, { color: ink.textDim }]} numberOfLines={1}>
                      {toyboxHint}
                    </Text>
                  ) : toyboxMode !== null && !toyboxActiveAvailable ? (
                    <Text style={[styles.toyboxHint, { color: ink.textDim }]} numberOfLines={1}>
                      {`${toyboxLabel(toyboxMode, language)} · ${toyboxDisabledReason(toyboxAvail[toyboxMode].reasonKey, language)}`}
                    </Text>
                  ) : null}
                </>
              ) : (
                <>
                  <QuickOpticsOptionStrip
                    openMenu={openMenu}
                    gearBag={gearBag}
                    onChangeGearBag={onChangeGearBag}
                    language={language}
                    ink={ink}
                  />

                  <QuickOpticsParamBar
                    tab={openMenu}
                    gearBag={gearBag}
                    onChangeGearBag={onChangeGearBag}
                    lensControls={lensControls}
                    language={language}
                    ink={ink}
                  />
                </>
              )}
            </GlassSurface>
          </Animated.View>
        )}
      </Animated.View>
    </>
  );
};

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    zIndex: 27,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  leftColumn: {
    alignItems: 'center',
    gap: 8,
  },
  rail: {
    width: 38,
    borderRadius: 0,
    paddingVertical: 3,
    alignItems: 'center',
  },
  toyboxRail: {
    width: 38,
    height: 38,
    borderRadius: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  railBtn: {
    width: 32,
    height: 32,
    borderRadius: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  railDivider: {
    width: 18,
    height: StyleSheet.hairlineWidth,
    marginVertical: 2,
  },
  activeDot: {
    position: 'absolute',
    bottom: 3,
    width: 4,
    height: 4,
    borderRadius: 0,
  },
  countBadge: {
    position: 'absolute',
    top: 2,
    right: 2,
    minWidth: 13,
    height: 13,
    borderRadius: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 2,
  },
  countBadgeText: {
    fontFamily: mono,
    fontSize: 8.5,
    fontWeight: '800',
  },
  summaryWrap: {
    maxWidth: 190,
    marginTop: 4,
  },
  summaryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 0,
  },
  summaryDot: {
    width: 5,
    height: 5,
    borderRadius: 0,
  },
  summaryText: {
    fontFamily: mono,
    fontSize: 10.5,
    fontWeight: '600',
    flexShrink: 1,
  },
  trayAnimWrap: {
    minWidth: 210,
  },
  tray: {
    borderRadius: 0,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  trayHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
    marginBottom: 8,
  },
  tabGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  tabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 0,
  },
  tabLabel: {
    fontFamily: mono,
    fontSize: 10.5,
    fontWeight: '600',
  },
  tabLabelActive: {
    fontWeight: '800',
  },
  tabMiniDot: {
    width: 4,
    height: 4,
    borderRadius: 0,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  iconAction: {
    width: 24,
    height: 24,
    borderRadius: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingRight: 4,
  },
  optionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 0,
  },
  optionLabel: {
    fontFamily: mono,
    fontSize: 10.5,
    fontWeight: '700',
  },
  toyboxHint: {
    fontFamily: mono,
    fontSize: 10,
    fontWeight: '600',
    marginTop: 7,
    paddingHorizontal: 2,
  },
});
