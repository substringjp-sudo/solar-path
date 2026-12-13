/**
 * SpaceDataView.tsx — 우주(지구본) 단계 데이터 페이지:
 * 해·달 직하점과 낮 면적 비율, 계절·지구-태양 거리, 오로라(Kp), 달 위상, 전 지구 구름 정보를 카드로 표시합니다.
 */
import React, { useMemo } from 'react';
import { Text, View } from 'react-native';
import { L3, type Language } from '../../utils/ui/i18n';
import { mono, space, type } from '../../theme/tokens';
import { RING } from '../../theme/glassTokens';
import { makeStyles, useThemeColors } from '../../theme/useTheme';
import { computeSpaceData, fmtCoordPair } from '../../utils/learn/stageDataCalc';
import { fmtDistKmFull, fmtScaleX, type StageViewTelemetry } from '../../utils/scene/stageDialConfig';
import type { KpInfo } from '../../utils/astronomy/auroraModel';

interface SpaceDataViewProps {
  language: Language;
  telemetry: StageViewTelemetry;
  lat: number;
  lon: number;
  date: Date;
  tzHours: number;
  auroraInfo: KpInfo | null;
  globalCloudLayerOn: boolean;
}

const MetricRow: React.FC<{ label: string; value: string; sub?: string }> = ({ label, value, sub }) => {
  const styles = useStyles();
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <View style={styles.rowRight}>
        <Text style={styles.rowValue}>{value}</Text>
        {sub ? <Text style={styles.rowSub}>{sub}</Text> : null}
      </View>
    </View>
  );
};

export const SpaceDataView: React.FC<SpaceDataViewProps> = ({
  language,
  telemetry,
  lat,
  lon,
  date,
  tzHours,
  auroraInfo,
  globalCloudLayerOn,
}) => {
  const color = useThemeColors();
  const styles = useStyles();

  const data = useMemo(
    () =>
      computeSpaceData({
        date,
        lat,
        lon,
        tzHours,
        auroraInfo,
        globalCloudLayerOn,
        language,
      }),
    [date, lat, lon, tzHours, auroraInfo, globalCloudLayerOn, language],
  );

  const declSign = data.sunDeclinationDeg >= 0 ? '+' : '';

  return (
    <View style={styles.wrap}>
      {/* 1. 해와 달 */}
      <View style={[styles.card, { borderColor: color.sun }]}>
        <Text style={styles.cardTitle}>{L3(language, '해와 달 · 낮과 밤', 'Sun, Moon & Daylight', '太陽と月・昼夜')}</Text>
        <MetricRow
          label={L3(language, '태양 직하점', 'Subsolar Point', '太陽直下点')}
          value={data.subsolarCoord}
        />
        <MetricRow
          label={L3(language, '달 직하점', 'Sublunar Point', '月直下点')}
          value={data.sublunarCoord}
        />
        <MetricRow
          label={L3(language, '지금 낮인 지구 면적', 'Sunlit Earth Area', '現在の昼間面積')}
          value={`${data.daylightAreaPct.toFixed(1)}%`}
          sub={L3(language, '대기 굴절·시반경 포함', 'Includes refraction & solar disc', '大気屈折・視半径含む')}
        />
        <MetricRow
          label={L3(language, '현재 우주 시점', 'Orbital Viewpoint', '現在の視点')}
          value={`${fmtDistKmFull(telemetry.globeDistKm)} · ${fmtScaleX(telemetry.globeZoomX)}`}
          sub={fmtCoordPair(telemetry.globeLat, telemetry.globeLon)}
        />
      </View>

      {/* 2. 계절과 궤도 */}
      <View style={[styles.card, { borderColor: color.accent }]}>
        <Text style={styles.cardTitle}>{L3(language, '계절과 공전 궤도', 'Season & Orbit', '季節と公転軌道')}</Text>
        <MetricRow
          label={L3(language, '지구–태양 거리', 'Earth–Sun Distance', '地球–太陽距離')}
          value={`${data.earthSunDistAU.toFixed(4)} AU`}
          sub={`${data.earthSunDistMKm.toFixed(1)} ${L3(language, '백만 km', 'M km', '百万 km')}`}
        />
        <MetricRow
          label={L3(language, '해의 겉보기 크기', 'Solar Angular Diameter', '太陽の視直径')}
          value={`${data.sunAngularDiamArcmin.toFixed(1)}′`}
        />
        <MetricRow
          label={L3(language, '태양 적위', 'Solar Declination', '太陽赤緯')}
          value={`${declSign}${data.sunDeclinationDeg.toFixed(1)}°`}
        />
        <MetricRow
          label={L3(language, '다음 분점 · 지점', 'Next Equinox / Solstice', '次の分点・至点')}
          value={`${data.nextSeasonLabel} · D-${data.nextSeasonDaysLeft}`}
          sub={data.nextSeasonDateStr}
        />
      </View>

      {/* 3. 오로라 */}
      <View style={[styles.card, { borderColor: color.success }]}>
        <Text style={styles.cardTitle}>{L3(language, '오로라 활동', 'Aurora Activity', 'オーロラ活動')}</Text>
        <MetricRow
          label={L3(language, '지자기 Kp 지수', 'Geomagnetic Kp Index', '地磁気 Kp 指数')}
          value={`Kp ${data.auroraKp.toFixed(1)}`}
          sub={`${data.auroraLevelLabel} · ${data.auroraSourceLabel}`}
        />
        <MetricRow
          label={L3(language, '오로라 관측 최저 위도', 'Lowest Visible Latitude', '観測可能最低緯度')}
          value={`±${data.auroraMinLatDeg}°`}
          sub={L3(language, '지자기 위도 기준 추정', 'Estimated geomagnetic latitude', '地磁気緯度ベース推定')}
        />
      </View>

      {/* 4. 달과 전 지구 구름 */}
      <View style={[styles.card, styles.cardSubtle, { borderColor: color.moon }]}>
        <Text style={styles.cardTitle}>{L3(language, '달과 전 지구 구름', 'Moon & Global Clouds', '月と全地球の雲')}</Text>
        <MetricRow
          label={L3(language, '달 위상 · 밝기', 'Moon Phase · Illumination', '月相・輝面比')}
          value={`${data.moonPhaseLabel} (${data.moonIllumPct}%)`}
          sub={`${L3(language, '월령', 'Lunar Age', '月齢')} ${data.moonAgeDays}${L3(language, '일', 'd', '日')}`}
        />
        <MetricRow
          label={L3(language, '월출 · 월몰 (내 위치)', 'Moonrise · Moonset', '月の出・月の入り')}
          value={`${data.moonriseStr} · ${data.moonsetStr}`}
        />
        <MetricRow
          label={L3(language, '전 지구 구름 덮임', 'Global Cloud Cover', '全地球の雲量')}
          value={`≈ ${data.globalCloudMeanPct}%`}
          sub={
            data.globalCloudLayerOn
              ? L3(language, '구름 레이어 표시 중 (지구 평균 기준)', 'Cloud layer active (global mean)', '雲レイヤー表示中 (地球平均基準)')
              : L3(language, '구름 레이어 꺼짐', 'Cloud layer off', '雲レイヤーオフ')
          }
        />
      </View>
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  wrap: { gap: space.md },
  card: {
    backgroundColor: color.panel,
    borderWidth: 2,
    borderRadius: 16,
    padding: space.md + 2,
    gap: space.sm,
  },
  cardSubtle: { borderWidth: 1 },
  cardTitle: { ...type.title, color: color.text, marginBottom: 2 },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: space.sm,
    paddingVertical: 5,
    borderBottomWidth: RING.thin,
    borderBottomColor: color.border,
  },
  rowLabel: { ...type.body, color: color.textDim, flex: 1 },
  rowRight: { alignItems: 'flex-end', flexShrink: 1 },
  rowValue: { fontFamily: mono, fontSize: 13, fontWeight: '700', color: color.text },
  rowSub: { fontSize: 11, color: color.textDim, marginTop: 2, textAlign: 'right' },
}));
