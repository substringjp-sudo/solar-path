/**
 * SatelliteDataView.tsx — 위성 지도 단계 데이터 페이지:
 * 화면 가운데 지점의 위치·시야, 태양·박명, 주변 지형·산 그림자, 위성/지형 자료 출처를 카드로 표시합니다.
 */
import React, { useMemo } from 'react';
import { Text, View } from 'react-native';
import { L3, type Language } from '../../utils/ui/i18n';
import { mono, radius, space, type } from '../../theme/tokens';
import { RING } from '../../theme/glassTokens';
import { makeStyles, useThemeColors } from '../../theme/useTheme';
import {
  cardinalLabel,
  computeSatelliteData,
  fmtCoordPair,
} from '../../utils/learn/stageDataCalc';
import {
  fmtBearingShort,
  fmtDistKmFull,
  fmtScaleX,
  type StageViewTelemetry,
} from '../../utils/scene/stageDialConfig';

interface SatelliteDataViewProps {
  language: Language;
  telemetry: StageViewTelemetry;
  fallbackLat: number;
  fallbackLon: number;
  date: Date;
  tzHours: number;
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

export const SatelliteDataView: React.FC<SatelliteDataViewProps> = ({
  language,
  telemetry,
  fallbackLat,
  fallbackLon,
  date,
  tzHours,
}) => {
  const color = useThemeColors();
  const styles = useStyles();

  const lat = Number.isFinite(telemetry.satLat) ? telemetry.satLat : fallbackLat;
  const lon = Number.isFinite(telemetry.satLon) ? telemetry.satLon : fallbackLon;

  const data = useMemo(
    () =>
      computeSatelliteData({
        lat,
        lon,
        blockZoom: telemetry.satBlockZoom,
        westHorizonDeg: telemetry.satWestHorizonDeg,
        date,
        tzHours,
      }),
    [lat, lon, telemetry.satBlockZoom, telemetry.satWestHorizonDeg, date, tzHours],
  );

  const groundElevText =
    telemetry.satGroundElevM != null
      ? `${telemetry.satGroundElevM.toLocaleString('en-US')} m`
      : L3(language, '지형 로딩 중', 'Loading DEM', '地形読込中');

  const peakText =
    telemetry.satPeakElevM != null && telemetry.satPeakDistKm != null && telemetry.satPeakAzDeg != null
      ? `${telemetry.satPeakElevM.toLocaleString('en-US')} m`
      : L3(language, '주변에 뚜렷한 봉우리 없음', 'No prominent peak nearby', '付近に高い峰なし');

  const peakSub =
    telemetry.satPeakDistKm != null && telemetry.satPeakAzDeg != null
      ? `${cardinalLabel(telemetry.satPeakAzDeg, language)} ${telemetry.satPeakAzDeg}° · ${telemetry.satPeakDistKm} km`
      : undefined;

  const shadowText =
    data.shadowOnsetStr != null && data.shadowLeadMin != null
      ? `${data.shadowOnsetStr}`
      : telemetry.satWestHorizonDeg != null
        ? L3(language, '지평선 가림 없음', 'Unobstructed horizon', '遮蔽なし')
        : L3(language, '지형 분석 대기', 'Awaiting DEM', '地形解析待ち');

  const shadowSub =
    data.shadowOnsetStr != null && data.shadowLeadMin != null
      ? L3(
          language,
          `일몰 ${data.shadowLeadMin}분 전 (서쪽 능선 ${telemetry.satWestHorizonDeg?.toFixed(1)}°)`,
          `${data.shadowLeadMin}m before sunset (west ridge ${telemetry.satWestHorizonDeg?.toFixed(1)}°)`,
          `日没${data.shadowLeadMin}分前 (西稜線 ${telemetry.satWestHorizonDeg?.toFixed(1)}°)`,
        )
      : undefined;

  return (
    <View style={styles.wrap}>
      {/* 1. 위치와 시야 */}
      <View style={[styles.card, { borderColor: color.accent }]}>
        <Text style={styles.cardTitle}>{L3(language, '위치와 시야', 'Location & View', '位置と視野')}</Text>
        <MetricRow label={L3(language, '화면 중심 좌표', 'Center Coordinates', '中心座標')} value={fmtCoordPair(lat, lon)} />
        <MetricRow label={L3(language, '땅 높이 (지형 자료)', 'Ground Elevation', '標高 (DEM)')} value={groundElevText} />
        <MetricRow
          label={L3(language, '카메라 고도 · 화각 줌', 'Altitude · FOV Zoom', 'カメラ高度・ズーム')}
          value={`${fmtDistKmFull(telemetry.satAltKm)} · ${fmtScaleX(telemetry.satZoomX)}`}
        />
        <MetricRow
          label={L3(language, '화면 가로 폭', 'Horizontal Span', '画面の横幅')}
          value={fmtDistKmFull(telemetry.satSpanKm)}
          sub={`${L3(language, '기울기', 'Tilt', '傾き')} ${Math.round(telemetry.satTiltDeg)}° · ${L3(language, '방위', 'Heading', '方位')} ${fmtBearingShort(telemetry.satYawDeg)}`}
        />
      </View>

      {/* 2. 해와 박명 */}
      <View style={[styles.card, { borderColor: color.sun }]}>
        <Text style={styles.cardTitle}>{L3(language, '해와 박명', 'Sun & Twilight', '太陽と薄明')}</Text>
        <MetricRow
          label={L3(language, '태양 고도 · 방위', 'Sun Altitude · Azimuth', '太陽高度・方位')}
          value={`${data.sunAltDeg.toFixed(1)}° · ${cardinalLabel(data.sunAzDeg, language)} ${Math.round(data.sunAzDeg)}°`}
        />
        <MetricRow
          label={L3(language, '일출 · 일몰', 'Sunrise · Sunset', '日の出・日の入り')}
          value={`${data.sunriseStr} · ${data.sunsetStr}`}
        />
        <MetricRow
          label={L3(language, '시민 박명 (새벽 · 저녁)', 'Civil Twilight', '市民薄明')}
          value={`${data.civilDawnStr} · ${data.civilDuskStr}`}
        />
        <MetricRow
          label={L3(language, '항해 · 천문 박명 끝', 'Nautical · Astro Dusk', '航海・天文薄明終')}
          value={`${data.nauticalDuskStr} · ${data.astroDuskStr}`}
        />
        <MetricRow
          label={L3(language, '현지 진태양시', 'Local True Solar Time', '現地真太陽時')}
          value={data.localSolarTimeStr}
        />
      </View>

      {/* 3. 지형과 산 그림자 */}
      <View style={[styles.card, { borderColor: color.success }]}>
        <Text style={styles.cardTitle}>{L3(language, '주변 지형과 산 그림자', 'Terrain & Mountain Shadow', '周辺地形と山の影')}</Text>
        <MetricRow
          label={L3(language, '근처 가장 높은 봉우리', 'Highest Nearby Peak', '付近の最高峰')}
          value={peakText}
          sub={peakSub}
        />
        <MetricRow
          label={L3(language, '일몰 산 그림자 시작', 'Mountain Shadow Onset', '山の影の始まり')}
          value={shadowText}
          sub={shadowSub}
        />
        <MetricRow
          label={L3(language, '지형 과장 배율', 'Vertical Exaggeration', '地形強調倍率')}
          value={fmtScaleX(telemetry.satExagScale)}
        />
      </View>

      {/* 4. 자료 출처 */}
      <View style={[styles.card, styles.cardSubtle, { borderColor: color.text }]}>
        <Text style={styles.cardTitle}>{L3(language, '자료 출처 및 해상도', 'Data Sources & Resolution', 'データ出典と解像度')}</Text>
        <MetricRow
          label={L3(language, '위성 사진', 'Satellite Imagery', '衛星写真')}
          value="Esri World Imagery"
          sub={`Zoom ${telemetry.satBlockZoom} · ≈ ${Math.round(data.imageryMPerPx)} m/px`}
        />
        <MetricRow
          label={L3(language, '지형 고도 (DEM)', 'Elevation DEM', '地形標高 (DEM)')}
          value="AWS Mapzen Terrarium"
          sub={`Zoom ${telemetry.satBlockZoom} · ≈ ${Math.round(data.demMPerPx)} m/px`}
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
