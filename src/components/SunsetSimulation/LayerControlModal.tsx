/**
 * LayerControlModal.tsx
 *
 * 3D 시뮬레이션 뷰의 천체 · 대기 · 도시 · 안내 레이어를 공용 OptionToggleTile로
 * 제어하고, 별(별 밝기) · 주변 건물(먼 건물 불러오기)은 활성화된 상자 안에서 확장 조절하는 시트.
 */
import React from 'react';
import { StyleSheet, View, Text, Modal, ScrollView, Alert } from 'react-native';
import type { LayerState, SkySettings } from '../../engine';
import type { FarStatus } from '../SkyScreen/SandboxPanel';
import { SheetHeader, SectionLabel } from '../ui/SettingsKit';
import { GenericSlider } from '../GenericSlider';
import { GlassSurface } from '../glass/GlassSurface';
import { ChamferBorder } from '../glass/ChamferBorder';
import { OptionToggleTile, toneContrast } from '../glass/OptionToggleTile';
import { useCelestialStore } from '../../store/useCelestialStore';
import { t, L3 } from '../../utils/ui/i18n';
import { Sun, Moon, Sparkles, Star, Cloud, Navigation, Milestone, Building, Building2, type LucideIcon } from '../ui/icons';
import { dataColor as DARK_DATA, radius, mono, tint } from '../../theme/tokens';
import { PressScale, DotSpinner } from '../ui';
import { OVERLAY_THEME, makeStyles, useThemeColors } from '../../theme/useTheme';

interface LayerControlModalProps {
  visible: boolean;
  onClose: () => void;
  layers: LayerState;
  onToggleLayer: (key: keyof LayerState) => void;
  skySettings: SkySettings;
  onChangeSkySettings: (next: Partial<SkySettings>) => void;
  far?: { status: FarStatus | null; onLoad: () => void };
  theme: any;
}

interface LayerTileDef {
  key: keyof LayerState;
  label: string;
  Icon: LucideIcon;
  tone: string;
  fullWidth?: boolean;
}

const fmtMB = (b: number) => `${(b / 1048576).toFixed(b >= 10485760 ? 0 : 1)} MB`;
const BRIGHT_MIN = 0.2;
const BRIGHT_MAX = 2.0;

export const LayerControlModal: React.FC<LayerControlModalProps> = ({
  visible,
  onClose,
  layers,
  onToggleLayer,
  skySettings,
  onChangeSkySettings,
  far,
}) => {
  const DARK = useThemeColors();
  const styles = useStyles();
  const language = useCelestialStore((st) => st.language);

  const groups: { id: string; title: string; items: LayerTileDef[] }[] = [
    {
      id: 'celestial',
      title: L3(language, '천체', 'Celestial', '天体'),
      items: [
        { key: 'sun', label: t('sunLabel', language), Icon: Sun, tone: DARK.sun },
        { key: 'moon', label: t('moonLabel', language), Icon: Moon, tone: DARK.moon },
        { key: 'milkyway', label: t('layerMilky', language), Icon: Milestone, tone: DARK_DATA.milkyway },
        { key: 'planets', label: t('layerPlanets', language), Icon: Star, tone: DARK_DATA.planets },
        { key: 'stars', label: t('layerStars', language), Icon: Sparkles, tone: DARK_DATA.stars, fullWidth: true },
      ],
    },
    {
      id: 'environment',
      title: L3(language, '대기 · 도시', 'Atmosphere & City', '大気・都市'),
      items: [
        { key: 'clouds', label: t('layerClouds', language), Icon: Cloud, tone: DARK.cloud },
        { key: 'cityLights', label: t('layerCity', language), Icon: Building2, tone: DARK_DATA.cityLights },
        { key: 'buildings', label: t('layerBuildings', language), Icon: Building, tone: DARK_DATA.qOvercast, fullWidth: true },
      ],
    },
    {
      id: 'guides',
      title: L3(language, '안내', 'Guides', 'ガイド'),
      items: [
        { key: 'paths', label: t('layerPaths', language), Icon: Navigation, tone: DARK_DATA.paths, fullWidth: true },
      ],
    },
  ];

  const allKeys = groups.flatMap((g) => g.items.map((it) => it.key));
  const activeCount = allKeys.filter((k) => Boolean(layers[k])).length;
  const brightnessPct = ((skySettings.starBrightness - BRIGHT_MIN) / (BRIGHT_MAX - BRIGHT_MIN)) * 100;
  const starsInk = toneContrast(DARK_DATA.stars);
  const buildingsInk = toneContrast(DARK_DATA.qOvercast);

  const enableAll = () => {
    for (const k of allKeys) {
      if (!layers[k]) onToggleLayer(k);
    }
  };

  const showBuildingInfo = () => {
    Alert.alert(
      t('layerBuildings', language),
      L3(
        language,
        '대략적인 건물 분포를 확인하기 위한 참고용 기능입니다. 주요 건물 위주로 표시될 수 있으며, 실제 건물의 형태·높이와는 다를 수 있습니다.',
        'This is a reference view for approximate building distribution. Only major buildings may appear, and shapes or heights may differ from reality.',
        'おおよその建物分布を確認するための参考表示です。主要な建物のみ表示される場合があり、実際の建物の形や高さとは異なることがあります。',
      ),
    );
  };

  const renderTileExtra = (key: keyof LayerState): React.ReactNode => {
    if (key === 'stars') {
      return (
        <View style={styles.innerControl}>
          <View style={styles.innerHeader}>
            <Text style={[styles.innerTitle, { color: starsInk.text }]}>{t('starBrightness', language)}</Text>
            <Text style={[styles.innerValue, { color: starsInk.text }]}>×{skySettings.starBrightness.toFixed(2)}</Text>
          </View>
          <GenericSlider
            value={Math.max(0, Math.min(100, brightnessPct))}
            onChange={(p: number) =>
              onChangeSkySettings({
                starBrightness: BRIGHT_MIN + (p / 100) * (BRIGHT_MAX - BRIGHT_MIN),
              })
            }
            theme={OVERLAY_THEME}
            fillColor={starsInk.sliderFill}
            knobColor={starsInk.sliderKnob}
            thin
          >
            <Text style={[styles.knobText, { color: starsInk.btnText }]}>×{skySettings.starBrightness.toFixed(2)}</Text>
          </GenericSlider>
        </View>
      );
    }
    if (key === 'buildings' && far) {
      const loading = far.status?.state === 'loading';
      return (
        <View style={styles.innerControl}>
          <View style={styles.farTopRow}>
            <Text style={[styles.innerTitle, { color: buildingsInk.text }]}>
              {L3(language, '현재 위치 건물 정보', 'Current location buildings', '現在地の建物情報')}
            </Text>
            <PressScale
              onPress={loading ? undefined : far.onLoad}
              activeOpacity={0.7}
              style={[styles.farBtn, { backgroundColor: 'transparent', flexDirection: 'row', alignItems: 'center', gap: 5 }]}
            >
              <ChamferBorder
                cut={3}
                strokeWidth={1.5}
                color={buildingsInk.divider}
                fill={loading ? buildingsInk.divider : buildingsInk.btnBg}
              />
              {loading && <DotSpinner size={12} color={buildingsInk.subText} />}
              <Text style={[styles.farBtnText, { color: loading ? buildingsInk.subText : buildingsInk.btnText }]}>
                {loading
                  ? L3(language, '새로 받는 중…', 'Reloading…', '再取得中…')
                  : L3(language, '건물 정보 새로 받기', 'Reload buildings', '建物情報を再取得')}
              </Text>
            </PressScale>
          </View>
          <Text style={[styles.farStatus, { color: buildingsInk.subText }]} numberOfLines={2}>
            {far.status?.state === 'loading' && (far.status.tilesTotal > 0
              ? `${far.status.tilesDone}/${far.status.tilesTotal}${L3(language, '장 받는 중…', ' tiles loading…', '枚を受信中…')}`
              : L3(language, '현재 위치의 건물 정보를 새로 받는 중…', 'Reloading buildings for current location…', '現在地の建物情報を再取得中…'))}
            {far.status?.state === 'done' && ((far.status.buildings ?? 0) > 0
              ? `${L3(language, '건물', 'Buildings', '建物')} ${far.status.buildings}${L3(language, '채 덮어씀', ' updated', '棟を更新')}${far.status.bytes > 0 ? ` · ${fmtMB(far.status.bytes)}` : ''}`
              : L3(language, '주변에 등록된 건물이 없어요', 'No buildings found nearby', '周辺に登録された建物がありません'))}
            {far.status?.state === 'off' && L3(language, '3D 장면이 아직 준비되지 않았어요', '3D scene is not ready yet', '3Dシーンの準備ができていません')}
            {far.status?.state === 'error' && L3(language, '건물 정보를 받지 못했어요 · 다시 시도해 주세요', 'Could not reload buildings · please try again', '建物情報を取得できませんでした・再試行してください')}
            {!far.status && L3(language, '현재 위치 기준으로 주변 건물 정보를 새로 받아 덮어씁니다', 'Fetches fresh building data for the current location and overwrites cached data', '現在地基準で周辺の建物情報を再取得して上書きします')}
          </Text>
        </View>
      );
    }
    return null;
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <PressScale style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
        <GlassSurface blurred solid style={styles.modalContainer}>
          <View style={styles.grabber} />
          <SheetHeader
            title={t('layerTitle', language)}
            subtitle={t('layerSubtitle', language)}
            onClose={onClose}
            right={(
              <View style={styles.headerMeta}>
                <View style={styles.countBadge}>
                  <Text style={styles.countText}>{activeCount}/{allKeys.length}</Text>
                  <ChamferBorder cut={3} strokeWidth={1.5} color={tint(DARK.text, 0.28)} />
                </View>
                {activeCount < allKeys.length ? (
                  <PressScale onPress={enableAll} style={styles.allOnBtn}>
                    <Text style={styles.allOnText}>{L3(language, '모두 켜기', 'All on', 'すべてON')}</Text>
                    <ChamferBorder cut={3} strokeWidth={1.5} color={tint(DARK.accent, 0.65)} />
                  </PressScale>
                ) : null}
              </View>
            )}
          />

          <View style={styles.layerListContainer}>
            <ScrollView style={styles.layerScrollList} showsVerticalScrollIndicator={false} nestedScrollEnabled>
              {groups.map((group, idx) => (
                <View key={group.id} style={idx === 0 ? styles.firstSection : undefined}>
                  <SectionLabel
                    trailing={`${group.items.filter((it) => layers[it.key]).length}/${group.items.length}`}
                  >
                    {group.title}
                  </SectionLabel>
                  <View style={styles.grid}>
                    {group.items.map((item) => (
                      <OptionToggleTile
                        key={item.key}
                        testID={`layer-tile-${item.key}`}
                        label={item.label}
                        Icon={item.Icon}
                        tone={item.tone}
                        fullWidth={item.fullWidth}
                        durationScale={1.35}
                        active={Boolean(layers[item.key])}
                        onPress={() => onToggleLayer(item.key)}
                        onInfo={item.key === 'buildings' ? showBuildingInfo : undefined}
                      >
                        {renderTileExtra(item.key)}
                      </OptionToggleTile>
                    ))}
                  </View>
                </View>
              ))}
            </ScrollView>
          </View>
        </GlassSurface>
      </View>
    </Modal>
  );
};

const useStyles = makeStyles((DARK) => ({
  backdrop: {
    flex: 1,
    backgroundColor: DARK.scrim,
    justifyContent: 'flex-end',
    alignItems: 'center',
  },
  modalContainer: {
    width: '100%',
    maxWidth: 520,
    maxHeight: '86%',
    borderRadius: radius.lg,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 24,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.35,
    shadowRadius: 20,
    elevation: 14,
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 0,
    backgroundColor: tint(DARK.text, 0.28),
    marginBottom: 10,
  },
  headerMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  countBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 0,
    backgroundColor: tint(DARK.text, 0.08),
    borderWidth: 0,
  },
  countText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: mono,
    color: DARK.textDim,
  },
  allOnBtn: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 0,
    backgroundColor: tint(DARK.accent, 0.18),
    borderWidth: 0,
  },
  allOnText: {
    fontSize: 11,
    fontWeight: '700',
    color: DARK.accent,
  },
  layerListContainer: {
    flexShrink: 1,
  },
  layerScrollList: {
    flexGrow: 0,
    flexShrink: 1,
  },
  firstSection: {
    marginTop: -8,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  innerControl: {
    gap: 6,
  },
  innerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  innerTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  innerValue: {
    fontSize: 12,
    fontWeight: '800',
    fontFamily: mono,
  },
  knobText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: mono,
    letterSpacing: -0.2,
  },
  farTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  farBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radius.sm,
  },
  farBtnText: {
    fontSize: 11,
    fontWeight: '800',
  },
  farStatus: {
    fontSize: 11,
    lineHeight: 15,
  },
}));
