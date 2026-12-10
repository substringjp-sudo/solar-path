/**
 * SpaceLayersPanel.tsx — 우주 모드(지구본)에서 아래 막대를 끌어올리면 보이는 "표시 요소" 시트.
 * 켜고 끈 값은 `useCelestialStore.spaceLayers`(저장됨)에 들어가고 MapGlobe 와 지구본 셰이더가 읽습니다.
 */
import React from 'react';
import { Text, View } from 'react-native';
import { SectionLabel } from '../ui/SettingsKit';
import { Sunrise, Clock, MapPin, Wind, Cloud, Sparkles, CloudSun, type LucideIcon } from '../ui/icons';
import { useCelestialStore, type SpaceLayers } from '../../store/useCelestialStore';
import { L3 } from '../../utils/ui/i18n';
import { PressScale } from '../ui';
import { makeStyles, useThemeColors } from '../../theme/useTheme';
import { dataColor as DARK_DATA, mono, radius, tint } from '../../theme/tokens';

type Lang = 'ko' | 'en' | 'ja';

interface SpaceRowDef {
  key: keyof SpaceLayers;
  Icon: LucideIcon;
  tone: string;
  ko: string;
  en: string;
  ja: string;
  hint: [string, string, string];
}

const SRC: Record<string, [string, string, string]> = {
  observed: ['NOAA 관측', 'NOAA observed', 'NOAA観測'],
  estimated: ['NOAA 추정', 'NOAA estimated', 'NOAA推定'],
  predicted: ['NOAA 예보', 'NOAA forecast', 'NOAA予報'],
  climatology: ['자료 범위 밖 — 계절 평균(조용한 기본 타원)', 'outside data range — seasonal mean (quiet baseline oval)', 'データ範囲外 — 季節平均（静穏時の楕円）'],
};

const kpHint = (kp: number, i: 0 | 1 | 2): string => {
  const T: [string, string, string][] = [
    ['조용함: 극지방 둘레에 옅은 초록 타원.', 'Quiet: a faint green oval around the poles.', '静穏: 極域に淡い緑の楕円。'],
    ['활발함(Kp 4~5): 타원이 넓어지고 극 쪽 가장자리가 붉어짐.', 'Active (Kp 4–5): the oval widens and its poleward edge turns red.', '活発(Kp 4〜5): 楕円が広がり極側の縁が赤くなる。'],
    ['강한 폭풍(Kp 7 이상): 중위도까지 내려오고 붉은 번짐과 분홍 아랫단.', 'Strong storm (Kp 7+): reaches mid-latitudes with red glow and a pink lower border.', '強い嵐(Kp 7以上): 中緯度まで広がり赤い広がりとピンクの下縁。'],
  ];
  return T[kp >= 6.5 ? 2 : kp >= 3.7 ? 1 : 0][i];
};

export const SpaceLayersPanel: React.FC<{ language: Lang }> = ({ language }) => {
  const DARK = useThemeColors();
  const styles = useStyles();
  const layers = useCelestialStore((st) => st.spaceLayers);
  const setLayer = useCelestialStore((st) => st.setSpaceLayer);
  const aurora = useCelestialStore((st) => st.auroraInfo);

  const groups: { id: string; title: string; rows: SpaceRowDef[] }[] = [
    {
      id: 'lines',
      title: L3(language, '경계선 · 위치', 'Lines & Location', '境界線・位置'),
      rows: [
        { key: 'mainLines', Icon: Sunrise, tone: DARK.sun, ko: '일출·일몰선', en: 'Sunrise/sunset line', ja: '日の出・日没線', hint: ['지금 시각의 경계선과 이름표', 'The line for the selected time, with labels', '選択時刻の境界線とラベル'] },
        { key: 'subLines', Icon: Clock, tone: DARK_DATA.paths, ko: '등시선', en: 'Hourly lines', ja: '等時線', hint: ['1시간 간격 일출·일몰선', 'Hourly sunrise/sunset lines', '1時間ごとの日の出・日没線'] },
        { key: 'myLocation', Icon: MapPin, tone: DARK.accent, ko: '현재 위치', en: 'My location', ja: '現在地', hint: ['내 자리 점', 'Dot for where you are', '自分の位置の点'] },
      ],
    },
    {
      id: 'atmosphere',
      title: L3(language, '대기 · 오로라', 'Atmosphere & Aurora', '大気・オーロラ'),
      rows: [
        { key: 'globalCloud', Icon: Cloud, tone: DARK.cloud, ko: '구름', en: 'Clouds', ja: '雲', hint: ['전 지구 구름', 'Global cloud cover', '全球の雲'] },
        { key: 'localCloud', Icon: Wind, tone: DARK_DATA.stars, ko: '내 주변 구름', en: 'Local cloud', ja: '周辺の雲', hint: ['내 주변 예보 구름의 바람 방향', 'Wind direction of the local forecast cloud', '周辺予報雲の風向き'] },
        { key: 'cloudShadow', Icon: CloudSun, tone: DARK_DATA.qOvercast, ko: '구름 그림자', en: 'Cloud shadows', ja: '雲の影', hint: ['땅·바다에 드리운 그림자', 'Shadows on land and sea', '地面・海に落ちる影'] },
        { key: 'aurora', Icon: Sparkles, tone: '#34d399', ko: '오로라', en: 'Aurora', ja: 'オーロラ', hint: ['Kp 지수에 따라 위치 · 세기 · 색이 바뀜', 'Position, strength and colour follow the Kp index', 'Kp指数で位置・強さ・色が変わる'] },
      ],
    },
  ];

  return (
    <View testID="space-layers" style={styles.root}>
      {groups.map((g, idx) => (
        <View key={g.id} style={idx === 0 ? styles.firstGroup : undefined}>
          <SectionLabel trailing={`${g.rows.filter((r) => layers[r.key]).length}/${g.rows.length}`}>
            {g.title}
          </SectionLabel>
          <View style={styles.cardList}>
            {g.rows.map((r) => {
              const on = Boolean(layers[r.key]);
              const Icon = r.Icon;
              const label = L3(language, r.ko, r.en, r.ja);
              return (
                <PressScale
                  key={r.key}
                  testID={`space-layer-${r.key}`}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={label}
                  onPress={() => setLayer(r.key, !on)}
                  style={[
                    styles.card,
                    on
                      ? { backgroundColor: tint(r.tone, 0.14), borderColor: tint(r.tone, 0.45) }
                      : { backgroundColor: tint(DARK.text, 0.04), borderColor: tint(DARK.text, 0.12) },
                  ]}
                >
                  <View
                    style={[
                      styles.iconChip,
                      { backgroundColor: on ? tint(r.tone, 0.22) : tint(DARK.text, 0.08) },
                    ]}
                  >
                    <Icon size={16} color={on ? r.tone : DARK.textMute} />
                  </View>
                  <View style={styles.labels}>
                    <Text style={[styles.label, !on && { color: DARK.textMute }]} numberOfLines={1}>
                      {label}
                    </Text>
                    <Text style={styles.hint} numberOfLines={1}>
                      {L3(language, r.hint[0], r.hint[1], r.hint[2])}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.pill,
                      on
                        ? { backgroundColor: tint(r.tone, 0.26), borderColor: tint(r.tone, 0.55) }
                        : { backgroundColor: 'transparent', borderColor: tint(DARK.text, 0.2) },
                    ]}
                  >
                    <Text style={[styles.pillText, { color: on ? r.tone : DARK.textMute }]}>
                      {on ? 'ON' : 'OFF'}
                    </Text>
                  </View>
                </PressScale>
              );
            })}
          </View>
        </View>
      ))}
      {layers.aurora && aurora ? (
        <View style={styles.auroraBox}>
          <Text style={styles.auroraBadge}>Kp {aurora.kp.toFixed(1)}</Text>
          <Text style={styles.note}>
            {L3(language,
              `${SRC[aurora.source][0]} · ${kpHint(aurora.kp, 0)}`,
              `${SRC[aurora.source][1]} · ${kpHint(aurora.kp, 1)}`,
              `${SRC[aurora.source][2]} · ${kpHint(aurora.kp, 2)}`)}
          </Text>
        </View>
      ) : null}
    </View>
  );
};

const useStyles = makeStyles((DARK) => ({
  root: { paddingBottom: 4 },
  firstGroup: { marginTop: -8 },
  cardList: { gap: 7 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  iconChip: {
    width: 30,
    height: 30,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  labels: { flex: 1, minWidth: 0 },
  label: { color: DARK.text, fontSize: 13.5, fontWeight: '700' },
  hint: { color: DARK.textDim, fontSize: 11, marginTop: 1 },
  pill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: 1,
    minWidth: 40,
    alignItems: 'center',
  },
  pillText: {
    fontSize: 10.5,
    fontWeight: '800',
    fontFamily: mono,
  },
  auroraBox: {
    marginTop: 10,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: radius.md,
    backgroundColor: tint('#34d399', 0.1),
    borderWidth: 1,
    borderColor: tint('#34d399', 0.28),
    gap: 4,
  },
  auroraBadge: {
    color: '#34d399',
    fontSize: 11,
    fontWeight: '800',
    fontFamily: mono,
  },
  note: { color: DARK.textDim, fontSize: 11.5, lineHeight: 16 },
}));
