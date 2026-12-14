/**
 * LayerControlModal.tsx
 *
 * 3D 시뮬레이션 뷰의 천체 · 대기 · 도시 · 안내 레이어를 공용 OptionToggleTile로
 * 제어하고, 별(별 밝기) · 주변 건물(먼 건물 불러오기)은 활성화된 상자 안에서 확장 조절하는 시트.
 */
import React from 'react';
import { StyleSheet, View, Text, Modal, ScrollView, Alert } from 'react-native';
import type { LayerState, SkySettings } from '../../engine/scene/skySettingsTypes';
import type { FarStatus } from '../SkyScreen/SandboxPanel';
import { SheetHeader, SectionLabel } from '../ui/SettingsKit';
import { GenericSlider } from '../GenericSlider';
import { GlassSurface } from '../glass/GlassSurface';
import { OptionToggleTile, toneContrast } from '../glass/OptionToggleTile';
import { useCelestialStore } from '../../store/useCelestialStore';
import { t, L3 } from '../../utils/ui/i18n';
import { Sun, Moon, Sparkles, Star, Cloud, Navigation, Milestone, Building, Building2, type LucideIcon } from '../ui/icons';
import { dataColor as DARK_DATA, radius, mono, tint } from '../../theme/tokens';
import { PressScale } from '../ui';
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
  const expertMode = useCelestialStore((st) => st.expertMode);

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
    if (key === 'buildings' && expertMode && far) {
      const loading = far.status?.state === 'loading';
      return (
        <View style={styles.innerControl}>
          <View style={styles.farTopRow}>
            <Text style={[styles.innerTitle, { color: buildingsInk.text }]}>
              {L3(language, '먼 건물 (1~30 km)', 'Far buildings (1–30 km)', '遠くの建物 (1〜30 km)')}
            </Text>
            <PressScale
              onPress={loading ? undefined : far.onLoad}
              activeOpacity={0.7}
              style={[
                styles.farBtn,
                { backgroundColor: loading ? buildingsInk.divider : buildingsInk.btnBg },
              ]}
            >
              <Text style={[styles.farBtnText, { color: loading ? buildingsInk.subText : buildingsInk.btnText }]}>
                {loading
                  ? L3(language, '받는 중…', 'Loading…', '読込中…')
                  : far.status?.state === 'done'
                    ? (far.status.truncated
                      ? L3(language, '더 불러오기', 'Load more', 'さらに読む')
                      : L3(language, '다시 받기', 'Reload', '再読込'))
                    : L3(language, '보는 방향 불러오기', 'Load view', '視線方向を読む')}
              </Text>
            </PressScale>
          </View>
          <Text style={[styles.farStatus, { color: buildingsInk.subText }]} numberOfLines={2}>
            {far.status?.state === 'loading' && `${far.status.tilesDone}/${far.status.tilesTotal}${L3(language, '장', ' tiles', '枚')} · ${fmtMB(far.status.bytes)}`}
            {far.status?.state === 'done' && `${L3(language, '건물', 'Buildings', '建物')} ${far.status.buildings ?? 0}${L3(language, '채', '', '棟')} · ${fmtMB(far.status.bytes)}${far.status.truncated ? ` · ${L3(language, '한도에서 멈춤 (다시 누르면 이어 받아요)', 'paused at limit (tap again to continue)', '上限で停止（もう一度押すと続きを読みます）')}` : ''}${far.status.failed ? ` · ${L3(language, `실패 ${far.status.failed}장`, `${far.status.failed} failed`, `失敗${far.status.failed}枚`)}` : ''}`}
            {far.status?.state === 'off' && L3(language, '지형을 아직 못 받았어요', 'Terrain is not loaded yet', '地形をまだ受信していません')}
            {far.status?.state === 'error' && L3(language, '받지 못했어요', 'Could not load', '読み込めませんでした')}
            {!far.status && L3(language, '샌드박스 전용 · 현재 보는 방향의 먼 랜드마크를 불러옵니다', 'Sandbox only · loads distant landmarks in the current view direction', 'サンドボックス専用・現在の視線方向の遠いランドマークを読み込みます')}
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
        <GlassSurface blurred style={styles.modalContainer}>
          <View style={styles.grabber} />
          <SheetHeader
            title={t('layerTitle', language)}
            subtitle={t('layerSubtitle', language)}
            onClose={onClose}
            right={(
              <View style={styles.headerMeta}>
                <View style={styles.countBadge}>
                  <Text style={styles.countText}>{activeCount}/{allKeys.length}</Text>
                </View>
                {activeCount < allKeys.length ? (
                  <PressScale onPress={enableAll} style={styles.allOnBtn}>
                    <Text style={styles.allOnText}>{L3(language, '모두 켜기', 'All on', 'すべてON')}</Text>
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
    borderRadius: 0,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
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
    borderRadius: 2,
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
    borderRadius: radius.pill,
    backgroundColor: tint(DARK.text, 0.08),
    borderWidth: 1,
    borderColor: tint(DARK.text, 0.14),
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
    borderRadius: radius.pill,
    backgroundColor: tint(DARK.accent, 0.18),
    borderWidth: 1,
    borderColor: tint(DARK.accent, 0.45),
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
