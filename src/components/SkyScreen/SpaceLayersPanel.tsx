/**
 * SpaceLayersPanel.tsx — 우주 모드(지구본)에서 아래 막대를 끌어올리면 보이는 "표시 요소" 시트.
 * 켜고 끈 값은 `useCelestialStore.spaceLayers`(저장됨)에 들어가고 MapGlobe 와 지구본 셰이더가 읽습니다.
 */
import React from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { Sunrise, Clock, MapPin, Wind, Cloud, Sparkles, CloudSun, type LucideIcon } from 'lucide-react-native';
import { useCelestialStore, type SpaceLayers } from '../../store/useCelestialStore';
import { L3 } from '../../utils/i18n';
import { TEXT } from '../../theme/glassTokens';

type Lang = 'ko' | 'en' | 'ja';

const ICONS: Record<keyof SpaceLayers, LucideIcon> = {
  subLines: Clock, mainLines: Sunrise, myLocation: MapPin, localCloud: Wind, globalCloud: Cloud, aurora: Sparkles, cloudShadow: CloudSun,
};

const ROWS: { key: keyof SpaceLayers; ko: string; en: string; ja: string; hint: [string, string, string] }[] = [
  { key: 'subLines', ko: '등시선', en: 'Hourly lines', ja: '等時線', hint: ['1시간 간격 일출·일몰선', 'Hourly sunrise/sunset lines', '1時間ごとの日の出・日没線'] },
  { key: 'mainLines', ko: '일출·일몰선', en: 'Sunrise/sunset line', ja: '日の出・日没線', hint: ['지금 시각의 경계선과 이름표', 'The line for the selected time, with labels', '選択時刻の境界線とラベル'] },
  { key: 'myLocation', ko: '현재 위치', en: 'My location', ja: '現在地', hint: ['내 자리 점', 'Dot for where you are', '自分の位置の点'] },
  { key: 'localCloud', ko: '내 주변 구름', en: 'Local cloud', ja: '周辺の雲', hint: ['내 주변 예보 구름의 바람 방향', 'Wind direction of the local forecast cloud', '周辺予報雲の風向き'] },
  { key: 'globalCloud', ko: '구름', en: 'Clouds', ja: '雲', hint: ['전 지구 구름', 'Global cloud cover', '全球の雲'] },
  { key: 'aurora', ko: '오로라', en: 'Aurora', ja: 'オーロラ', hint: ['Kp 지수에 따라 위치 · 세기 · 색이 바뀜', 'Position, strength and colour follow the Kp index', 'Kp指数で位置・強さ・色が変わる'] },
  { key: 'cloudShadow', ko: '구름 그림자', en: 'Cloud shadows', ja: '雲の影', hint: ['땅·바다에 드리운 그림자', 'Shadows on land and sea', '地面・海に落ちる影'] },
];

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
  const layers = useCelestialStore(st => st.spaceLayers);
  const setLayer = useCelestialStore(st => st.setSpaceLayer);
  const aurora = useCelestialStore(st => st.auroraInfo);
  return (
    <View testID="space-layers">
      <Text style={styles.title}>{L3(language, '우주 모드 표시 요소', 'Space view layers', '宇宙モードの表示')}</Text>
      {ROWS.map(r => (
        <View key={r.key} style={styles.row}>
          {React.createElement(ICONS[r.key], { size: 18, color: TEXT, style: styles.icon })}
          <View style={styles.labels}>
            <Text style={styles.label}>{L3(language, r.ko, r.en, r.ja)}</Text>
            <Text style={styles.hint}>{L3(language, r.hint[0], r.hint[1], r.hint[2])}</Text>
          </View>
          <Switch
            testID={`space-layer-${r.key}`}
            value={layers[r.key]}
            onValueChange={(v) => setLayer(r.key, v)}
            accessibilityLabel={L3(language, r.ko, r.en, r.ja)}
          />
        </View>
      ))}
      {layers.aurora && aurora ? (
        <Text style={styles.note}>
          {L3(language,
            `오로라 근거: Kp ${aurora.kp.toFixed(1)} · ${SRC[aurora.source][0]}. ${kpHint(aurora.kp, 0)}`,
            `Aurora basis: Kp ${aurora.kp.toFixed(1)} · ${SRC[aurora.source][1]}. ${kpHint(aurora.kp, 1)}`,
            `オーロラの根拠: Kp ${aurora.kp.toFixed(1)} · ${SRC[aurora.source][2]}。${kpHint(aurora.kp, 2)}`)}
        </Text>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  icon: { marginRight: 10, opacity: 0.85 },
  title: { color: TEXT, fontSize: 15, fontWeight: '700', marginBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 },
  labels: { flex: 1, paddingRight: 12 },
  label: { color: TEXT, fontSize: 14, fontWeight: '600' },
  note: { color: 'rgba(241,245,249,0.7)', fontSize: 11.5, marginTop: 10, lineHeight: 16 },
  hint: { color: 'rgba(241,245,249,0.6)', fontSize: 11.5, marginTop: 2 },
});
