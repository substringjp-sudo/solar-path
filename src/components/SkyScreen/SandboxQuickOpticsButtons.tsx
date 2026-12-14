/**
 * SandboxQuickOpticsButtons.tsx — 샌드박스 좌측 상단 통합 글래스 광학 레일 & 연속 확장 트레이(효과렌즈 · 필터 · 필름).
 *
 * 디자인 연속성:
 *  - 접힌 상태: 3개 원형이 흩어지지 않고 단일 프로스트 글래스 세로 캡슐(레일)로 묶이며,
 *    장착된 광학이 있으면 옆에 짧은 요약 배지로 현재 상태를 즉시 보여줍니다.
 *  - 펼친 상태: 레일 옆으로 단일 프로스트 트레이가 스프링 슬라이드로 열리고,
 *    상단 탭(렌즈·필터·필름) 전환 + 옵션 칩 + 하단 맥락형 세부 조절 바가 한 흐름으로 이어집니다.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Dimensions, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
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
  RotateCcw,
  Shield,
  Sparkles,
  Stars,
  SunDim,
  Sunset,
  X,
} from '../ui/icons';
import { DotIcon } from '../glass/pixelIcons';
import { GlassSurface } from '../glass/GlassSurface';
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
import { QuickOpticsParamBar, type QuickOpticsTab } from './SandboxQuickOpticsParamBar';

type QuickMenu = QuickOpticsTab | null;

const EFFECT_LENS_ITEMS: ReadonlyArray<{
  id: OpticalLensMount;
  label: (lang: Language) => string;
  renderIcon: (active: boolean, ink: GlassInk) => React.ReactNode;
}> = [
  { id: 'standard', label: l => L3(l, '표준', 'Std', '標準'), renderIcon: (a, ink) => <Aperture size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'scheimpflug', label: l => L3(l, '틸트', 'Tilt', 'チルト'), renderIcon: (a, ink) => <DotIcon Icon={Layers} size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'dolly', label: l => L3(l, '원근압축', 'Dolly', '圧縮'), renderIcon: (a, ink) => <Maximize2 size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'anamorphic', label: l => L3(l, '아나모픽', 'Anamorp', 'アナモル'), renderIcon: (a, ink) => <MoveHorizontal size={13} color={a ? ink.accent : ink.text} /> },
];

const QUICK_FILTER_ITEMS: ReadonlyArray<{
  id: FrontFilterId;
  label: (lang: Language) => string;
  renderIcon: (active: boolean, ink: GlassInk) => React.ReactNode;
}> = [
  { id: 'gnd', label: () => 'GND', renderIcon: (a, ink) => <Contrast size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'cpl', label: () => 'CPL', renderIcon: (a, ink) => <Disc size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'nd1000', label: () => 'ND1000', renderIcon: (a, ink) => <SunDim size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'dehaze', label: l => L3(l, '연무', 'Dehaze', '霞'), renderIcon: (a, ink) => <Droplets size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'proMist', label: () => 'Mist', renderIcon: (a, ink) => <Sparkles size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'astroClear', label: l => L3(l, '광해컷', 'Astro', '光害'), renderIcon: (a, ink) => <Stars size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'ghostClean', label: l => L3(l, '고스트', 'Ghost', 'ゴースト'), renderIcon: (a, ink) => <Shield size={13} color={a ? ink.accent : ink.text} /> },
];

const QUICK_FILM_ITEMS: ReadonlyArray<{
  id: FilmBackMode;
  label: (lang: Language) => string;
  renderIcon: (active: boolean, ink: GlassInk) => React.ReactNode;
}> = [
  { id: 'natural', label: l => L3(l, '표준', 'Natural', '標準'), renderIcon: (a, ink) => <CircleDot size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'sunsetWb', label: l => L3(l, '노을', 'Sunset', '夕焼'), renderIcon: (a, ink) => <Sunset size={13} color={a ? ink.accent : ink.text} /> },
  { id: 'monoZone', label: l => L3(l, '흑백', 'B&W', '白黒'), renderIcon: (a, ink) => <Contrast size={13} color={a ? ink.accent : ink.text} /> },
];

interface Props {
  language: Language;
  top: number;
  left?: number;
  teleX?: number;
  onChangeTeleX?: (x: number) => void;
  gearBag: CameraGearBagState;
  onChangeGearBag: React.Dispatch<React.SetStateAction<CameraGearBagState>>;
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
            style={[styles.optionChip, { backgroundColor: active ? ink.activeBg : 'rgba(255,255,255,0.07)' }]}
          >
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
            style={[styles.optionChip, { backgroundColor: active ? ink.activeBg : 'rgba(255,255,255,0.07)' }]}
          >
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
            style={[styles.optionChip, { backgroundColor: active ? ink.activeBg : 'rgba(255,255,255,0.07)' }]}
          >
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
  isLowSpec = false,
}) => {
  const [openMenu, setOpenMenu] = useState<QuickMenu>(null);
  const mountAnim = useRef(new Animated.Value(0)).current;
  const trayAnim = useRef(new Animated.Value(0)).current;
  const ink = useGlassInk();

  useEffect(() => {
    timeTo(mountAnim, 1, 'base', 'enter', { useNativeDriver: NATIVE }).start();
  }, [mountAnim]);

  const lensActive = !isLowSpec && (gearBag.lensMount !== 'standard' || gearBag.verticalShift);
  const filterActive = gearBag.frontFilters.length > 0;
  const filmActive = gearBag.filmBack !== 'natural';
  const activeSummary = summarizeGearForCell(gearBag, language);
  const trayMaxWidth = Math.max(220, Dimensions.get('window').width - left - 44 - 20);

  useEffect(() => {
    if (openMenu !== null) {
      trayAnim.setValue(0);
      Animated.spring(trayAnim, {
        toValue: 1,
        tension: 210,
        friction: 22,
        useNativeDriver: true,
      }).start();
    }
  }, [openMenu !== null]);

  const toggleTab = (tab: QuickOpticsTab) => {
    hapticTick();
    setOpenMenu(m => (m === tab ? null : tab));
  };

  const tabActiveReset =
    (openMenu === 'lens' && lensActive) ||
    (openMenu === 'filter' && filterActive) ||
    (openMenu === 'film' && filmActive);

  const handleResetTab = () => {
    hapticTick();
    if (openMenu === 'lens') onChangeGearBag(s => ({ ...s, lensMount: 'standard', verticalShift: false }));
    else if (openMenu === 'filter') onChangeGearBag(s => ({ ...s, frontFilters: [] }));
    else if (openMenu === 'film') onChangeGearBag(s => ({ ...s, filmBack: 'natural' }));
  };

  const tabs: ReadonlyArray<{ id: QuickOpticsTab; label: string; active: boolean }> = [
    ...(!isLowSpec ? [{ id: 'lens' as const, label: L3(language, '렌즈', 'Lens', 'レンズ'), active: lensActive }] : []),
    { id: 'filter', label: L3(language, '필터', 'Filter', 'フィルター'), active: filterActive },
    { id: 'film', label: L3(language, '필름', 'Film', 'フィルム'), active: filmActive },
  ];

  const defaultOpenTab: QuickOpticsTab = lensActive ? 'lens' : filterActive ? 'filter' : 'film';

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
            <Film size={15} color={openMenu === 'film' || filmActive ? ink.accent : ink.icon} />
            {filmActive && <View style={[styles.activeDot, { backgroundColor: ink.accent }]} />}
          </Pressable>
        </GlassSurface>

        {openMenu === null && activeSummary.length > 0 && (
          <Pressable onPress={() => toggleTab(defaultOpenTab)} accessibilityRole="button" style={styles.summaryWrap}>
            <GlassSurface blurred style={styles.summaryPill}>
              <View style={[styles.summaryDot, { backgroundColor: ink.accent }]} />
              <Text style={[styles.summaryText, { color: ink.text }]} numberOfLines={1}>{activeSummary}</Text>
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
                <View style={styles.tabGroup}>
                  {tabs.map(t => {
                    const selected = openMenu === t.id;
                    return (
                      <Pressable
                        key={t.id}
                        onPress={() => { hapticTick(); setOpenMenu(t.id); }}
                        accessibilityRole="tab"
                        accessibilityState={{ selected }}
                        style={[styles.tabPill, selected && { backgroundColor: ink.activeBg }]}
                      >
                        <Text style={[styles.tabLabel, { color: selected ? ink.accent : ink.textDim }, selected && styles.tabLabelActive]}>
                          {t.label}
                        </Text>
                        {t.active && !selected && <View style={[styles.tabMiniDot, { backgroundColor: ink.accent }]} />}
                      </Pressable>
                    );
                  })}
                </View>

                <View style={styles.headerActions}>
                  {tabActiveReset && (
                    <Pressable onPress={handleResetTab} accessibilityRole="button" accessibilityLabel={L3(language, '초기화', 'Reset', 'リセット')} style={styles.iconAction}>
                      <RotateCcw size={13} color={ink.icon} />
                    </Pressable>
                  )}
                  <Pressable onPress={() => setOpenMenu(null)} accessibilityRole="button" accessibilityLabel={L3(language, '닫기', 'Close', '閉じる')} style={styles.iconAction}>
                    <X size={13} color={ink.icon} />
                  </Pressable>
                </View>
              </View>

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
                language={language}
                ink={ink}
              />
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
  rail: {
    width: 38,
    borderRadius: 19,
    paddingVertical: 3,
    alignItems: 'center',
  },
  railBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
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
    borderRadius: 2,
  },
  countBadge: {
    position: 'absolute',
    top: 2,
    right: 2,
    minWidth: 13,
    height: 13,
    borderRadius: 6.5,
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
    borderRadius: 14,
  },
  summaryDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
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
    borderRadius: 18,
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
    borderRadius: 10,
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
    borderRadius: 2,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  iconAction: {
    width: 24,
    height: 24,
    borderRadius: 12,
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
    borderRadius: 12,
  },
  optionLabel: {
    fontFamily: mono,
    fontSize: 10.5,
    fontWeight: '700',
  },
});
