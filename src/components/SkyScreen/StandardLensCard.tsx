/**
 * StandardLensCard.tsx — 촬영 시트 "일반"에서 표준 렌즈를 골랐을 때의 하위 설정 칸. 줄의 내용은 `standardLensRows.ts` 한 곳에서 옵니다.
 */
import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import { GlassChip } from '../glass/GlassChip';
import { mono } from '../../theme/tokens';
import { makeStyles } from '../../theme/useTheme';
import { L3, type Language } from '../../utils/ui/i18n';
import { buildStandardLensRows, type StandardLensControls } from './standardLensRows';

export const StandardLensCard: React.FC<{ controls: StandardLensControls; language: Language }> = ({ controls, language }) => {
  const styles = useStyles();
  return (
    <View style={styles.box} testID="sb-standard-lens">
      <Text style={styles.desc}>
        {controls.blur === 'lowSpec'
          ? L3(language, '저화질 모드에서는 조리개 흐림을 그리지 않습니다.', 'Aperture blur is not drawn in low quality.', '低画質モードでは絞りのボケは描画しません。')
          : controls.blur === 'web' ? L3(language, '웹에서는 조리개가 셔터·ISO 자동값에만 반영되고, 흐림은 앱에서만 그립니다.', 'On web, aperture only shifts auto shutter/ISO; blur is drawn in the app.', 'Webでは絞りは自動のシャッター・ISOにのみ反映され、ボケはアプリでのみ描画します。')
          : L3(
            language,
            '조리개를 열면 초점에서 벗어난 곳이 흐려지고, 조이면 셔터·ISO 자동값이 따라 바뀝니다. 흐림은 화면을 멈추면 나타납니다.',
            'Wider apertures blur what is out of focus; stopping down shifts auto shutter/ISO. Blur appears once the view is still.',
            '絞りを開くとピント外がぼけ、絞ると自動のシャッター・ISOが変わります。ボケは画面を止めると現れます。',
          )}
      </Text>
      {buildStandardLensRows(controls, language).map(r => (
        <View key={r.key} style={styles.row}>
          <View style={styles.head}>
            <Text style={styles.label}>{r.title}</Text>
            <Text style={styles.value}>{r.value}</Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} nestedScrollEnabled contentContainerStyle={styles.chips}>
            {r.chips.map(ch => (
              <GlassChip key={ch.key} label={ch.label} accessibilityLabel={`${r.title} ${ch.label}`} mono active={ch.active} onPress={ch.onPress} />
            ))}
          </ScrollView>
        </View>
      ))}
    </View>
  );
};

const useStyles = makeStyles((DARK) => ({
  box: { padding: 10, backgroundColor: DARK.panelRaised, gap: 8 },
  desc: { color: DARK.text, opacity: 0.85, fontSize: 11, lineHeight: 15 },
  row: { gap: 2 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  label: { fontFamily: mono, fontSize: 10, color: DARK.textDim, letterSpacing: 0.4 },
  value: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: DARK.accent },
  chips: { flexDirection: 'row', gap: 6, paddingVertical: 2 },
}));
