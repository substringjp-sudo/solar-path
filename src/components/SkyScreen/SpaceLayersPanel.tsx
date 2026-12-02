/**
 * SpaceLayersPanel.tsx — 우주 모드(지구본)에서 아래 막대를 끌어올리면 보이는 "표시 요소" 시트.
 * 켜고 끈 값은 `useCelestialStore.spaceLayers`(저장됨)에 들어가고 MapGlobe 와 지구본 셰이더가 읽습니다.
 */
import React from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { useCelestialStore, type SpaceLayers } from '../../store/useCelestialStore';
import { L3 } from '../../utils/i18n';
import { TEXT } from '../../theme/glassTokens';

type Lang = 'ko' | 'en' | 'ja';

const ROWS: { key: keyof SpaceLayers; ko: string; en: string; ja: string; hint: [string, string, string] }[] = [
  { key: 'subLines', ko: '등시선', en: 'Hourly lines', ja: '等時線', hint: ['1시간 간격 일출·일몰선', 'Hourly sunrise/sunset lines', '1時間ごとの日の出・日没線'] },
  { key: 'mainLines', ko: '일출·일몰선', en: 'Sunrise/sunset line', ja: '日の出・日没線', hint: ['지금 시각의 경계선과 이름표', 'The line for the selected time, with labels', '選択時刻の境界線とラベル'] },
  { key: 'myLocation', ko: '현재 위치', en: 'My location', ja: '現在地', hint: ['내 자리 점', 'Dot for where you are', '自分の位置の点'] },
  { key: 'localCloud', ko: '내 주변 구름', en: 'Local cloud', ja: '周辺の雲', hint: ['내 주변 예보 구름의 바람 방향', 'Wind direction of the local forecast cloud', '周辺予報雲の風向き'] },
  { key: 'globalCloud', ko: '구름', en: 'Clouds', ja: '雲', hint: ['전 지구 구름', 'Global cloud cover', '全球の雲'] },
  { key: 'cloudShadow', ko: '구름 그림자', en: 'Cloud shadows', ja: '雲の影', hint: ['땅·바다에 드리운 그림자', 'Shadows on land and sea', '地面・海に落ちる影'] },
];

export const SpaceLayersPanel: React.FC<{ language: Lang }> = ({ language }) => {
  const layers = useCelestialStore(st => st.spaceLayers);
  const setLayer = useCelestialStore(st => st.setSpaceLayer);
  return (
    <View testID="space-layers">
      <Text style={styles.title}>{L3(language, '우주 모드 표시 요소', 'Space view layers', '宇宙モードの表示')}</Text>
      {ROWS.map(r => (
        <View key={r.key} style={styles.row}>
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
    </View>
  );
};

const styles = StyleSheet.create({
  title: { color: TEXT, fontSize: 15, fontWeight: '700', marginBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 },
  labels: { flex: 1, paddingRight: 12 },
  label: { color: TEXT, fontSize: 14, fontWeight: '600' },
  hint: { color: 'rgba(241,245,249,0.6)', fontSize: 11.5, marginTop: 2 },
});
