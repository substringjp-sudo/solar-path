/**
 * RawSamplesPanel.tsx — 수집 원본 패널: 주변 수십 개 수집 지점 미니 레이더 · 전체 지점 선택 ·
 * 각 지점에서 수집된 모든 유효 필드 목록 · 원탭 JSON 복사 버튼.
 */
import React, { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import Svg, { Circle, Line, Rect, Text as SvgText } from 'react-native-svg';
import { Check } from '../ui/icons';
import { getInterpolatedWeather, layerWindsFrom, type CloudPathData } from '../../utils/weather/weather';
import type { CloudData } from '../../utils/weather/weatherTypes';
import { L3, type Language } from '../../utils/ui/i18n';
import { mono, space, type, TOUCH } from '../../theme/tokens';
import { makeStyles, useThemeColors } from '../../theme/useTheme';
import { PressScale } from '../ui';
import { hapticTick } from '../../utils/ui/haptics';

interface Props {
  language: Language;
  latitude: number;
  longitude: number;
  at: Date;
  path: CloudPathData[];
  rawJson: string | null;
}

const CARDINAL_KO = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'] as const;
const CARDINAL_EN = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
const CARDINAL_JA = ['北', '北東', '東', '南東', '南', '南西', '西', '北西'] as const;

function bearingLabel(deg: number, lang: Language): string {
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return lang === 'ko' ? CARDINAL_KO[idx] : lang === 'ja' ? CARDINAL_JA[idx] : CARDINAL_EN[idx];
}

function pointLatLon(lat: number, lon: number, distKm: number, azDeg: number): [number, number] {
  if (distKm <= 0.01) return [lat, lon];
  const rad = (azDeg * Math.PI) / 180;
  const dLat = (distKm * Math.cos(rad)) / 111.32;
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const dLon = (distKm * Math.sin(rad)) / (111.32 * cosLat);
  return [lat + dLat, lon + dLon];
}

const fmtNum = (v: number | null | undefined, digits = 1, unit = ''): string | null =>
  v != null && Number.isFinite(v) ? `${v.toFixed(digits)}${unit}` : null;

function buildAllPointRows(
  pt: CloudData,
  meta: CloudPathData,
  lat: number,
  lon: number,
  lang: Language,
): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  const push = (label: string, val: string | null | undefined) => {
    if (val != null && val !== '') rows.push([label, val]);
  };
  const [pLat, pLon] = pointLatLon(lat, lon, pt.distance, pt.azimuthOffset);
  const tot = pt.total != null && Number.isFinite(pt.total) ? pt.total : Math.max(pt.low, pt.mid, pt.high);

  push(L3(lang, '지점 위경도', 'Coordinates', '緯度・経度'), `${pLat.toFixed(4)}°, ${pLon.toFixed(4)}°`);
  push(L3(lang, '거리 / 방위', 'Distance / Bearing', '距離 / 方位'),
    pt.distance <= 0.01
      ? L3(lang, '관측점 (0 km)', 'Observer (0 km)', '観測点 (0 km)')
      : `${Math.round(pt.distance)} km · ${bearingLabel(pt.azimuthOffset, lang)} (${Math.round(((pt.azimuthOffset % 360) + 360) % 360)}°)`);
  push(L3(lang, '자료원', 'Source', 'データ種別'),
    `${meta.source}${meta.origin ? ` · ${meta.origin}` : ''}${meta.isFallback ? ' (fallback)' : ''}`);
  push(L3(lang, '총운량', 'Total cloud', '全雲量'), fmtNum(tot, 0, '%'));
  push(L3(lang, '하층 / 중층 / 상층 운량', 'Low / Mid / High', '下層 / 中層 / 上層'),
    `${Math.round(pt.low)}% / ${Math.round(pt.mid)}% / ${Math.round(pt.high)}%`);

  if (pt.spreadLow != null || pt.spreadMid != null || pt.spreadHigh != null) {
    push(L3(lang, '모델 앙상블 편차 (하/중/상)', 'Ensemble spread (L/M/H)', 'アンサンブル偏差 (下/中/上)'),
      `${fmtNum(pt.spreadLow, 1) ?? '—'} / ${fmtNum(pt.spreadMid, 1) ?? '—'} / ${fmtNum(pt.spreadHigh, 1) ?? '—'} %p`);
  }
  if (pt.layerAltLowKm != null || pt.layerAltMidKm != null || pt.layerAltHighKm != null) {
    push(L3(lang, '층별 구름 고도 (하/중/상)', 'Layer altitude (L/M/H)', '層別雲高度 (下/中/上)'),
      `${fmtNum(pt.layerAltLowKm, 1) ?? '—'} / ${fmtNum(pt.layerAltMidKm, 1) ?? '—'} / ${fmtNum(pt.layerAltHighKm, 1) ?? '—'} km`);
  }
  if (pt.lowDeckBaseKm != null || pt.lowDeckTopKm != null) {
    push(L3(lang, '저층 구름 밑면~윗면', 'Low deck base–top', '下層雲底〜雲頂'),
      `${fmtNum(pt.lowDeckBaseKm, 2) ?? '—'} ~ ${fmtNum(pt.lowDeckTopKm, 2) ?? '—'} km`);
  }
  push(L3(lang, '기온 / 이슬점', 'Temp / Dew point', '気温 / 露点'),
    pt.t2mC != null || pt.td2mC != null ? `${fmtNum(pt.t2mC, 1, '°C') ?? '—'} / ${fmtNum(pt.td2mC, 1, '°C') ?? '—'}` : null);
  push(L3(lang, '상대습도', 'Relative humidity', '相対湿度'), fmtNum(pt.humidity, 0, '%'));
  push(L3(lang, '해면기압', 'MSL pressure', '海面気圧'), fmtNum(pt.pressureMsl, 1, ' hPa'));
  push(L3(lang, '시정 (예보)', 'Visibility (forecast)', '視程 (予報)'),
    pt.visibility != null && Number.isFinite(pt.visibility) ? `${(pt.visibility / 1000).toFixed(1)} km` : null);
  push(L3(lang, '시정 (METAR 관측)', 'Visibility (METAR)', '視程 (METAR)'),
    pt.visibilityObs != null && Number.isFinite(pt.visibilityObs)
      ? `${(pt.visibilityObs / 1000).toFixed(1)} km${pt.visibilityObsCapped ? '+' : ''}`
      : null);
  push(L3(lang, '강수량', 'Precipitation', '降水量'), fmtNum(pt.precipitation, 2, ' mm/h'));
  push(L3(lang, '적설 깊이', 'Snow depth', '積雪深'), fmtNum(pt.snowDepthCm, 1, ' cm'));
  push(L3(lang, '돌풍 / 소나기 지수', 'Wind gust / Showers', '突風 / にわか雨'),
    pt.gustKmh != null || pt.showers != null
      ? `${fmtNum(pt.gustKmh, 1, ' km/h') ?? '—'} / ${fmtNum(pt.showers, 2) ?? '—'}`
      : null);
  push(L3(lang, 'WMO 날씨 코드', 'WMO weather code', 'WMO天気コード'), fmtNum(pt.weatherCode, 0));
  push(L3(lang, '직달일사 (DNI)', 'Direct normal irradiance', '直達日射 (DNI)'), fmtNum(pt.directNormalIrradiance, 0, ' W/m²'));
  push(L3(lang, '전천일사 (GHI)', 'Global horizontal irrad.', '全天日射 (GHI)'), fmtNum(pt.shortwaveRadiation, 0, ' W/m²'));
  push(L3(lang, '위성 관측 일사 (DNI / GHI)', 'Satellite DNI / GHI', '衛星日射 (DNI / GHI)'),
    pt.satDirectNormalIrradiance != null || pt.satShortwaveRadiation != null
      ? `${fmtNum(pt.satDirectNormalIrradiance, 0) ?? '—'} / ${fmtNum(pt.satShortwaveRadiation, 0) ?? '—'} W/m²`
      : null);
  push(L3(lang, '가강수량 (TCWV)', 'Column water vapour', '可降水量 (TCWV)'), fmtNum(pt.totalColumnWaterVapour, 1, ' kg/m²'));
  push(L3(lang, 'CAPE / CIN', 'CAPE / CIN', 'CAPE / CIN'),
    pt.capeJkg != null || pt.cinJkg != null
      ? `${fmtNum(pt.capeJkg, 0) ?? '—'} / ${fmtNum(pt.cinJkg, 0) ?? '—'} J/kg`
      : null);
  push(L3(lang, '결빙고도 / 경계층(PBL)', 'Freezing lvl / PBL', '凍結高度 / 境界層'),
    pt.freezingLevelM != null || pt.pblM != null
      ? `${fmtNum(pt.freezingLevelM, 0, 'm') ?? '—'} / ${fmtNum(pt.pblM, 0, 'm') ?? '—'}`
      : null);
  push(L3(lang, '에어로졸(AOD550) / 먼지', 'AOD550 / Dust', 'AOD550 / 黄砂'),
    pt.aod550 != null || pt.dust != null
      ? `${fmtNum(pt.aod550, 3) ?? '—'} / ${fmtNum(pt.dust, 1, ' µg/m³') ?? '—'}`
      : null);
  push(L3(lang, '미세먼지 (PM2.5 / PM10)', 'PM2.5 / PM10', 'PM2.5 / PM10'),
    pt.pm25 != null || pt.pm10 != null
      ? `${fmtNum(pt.pm25, 1) ?? '—'} / ${fmtNum(pt.pm10, 1) ?? '—'} µg/m³`
      : null);
  push(L3(lang, '오존(O₃) / 이산화질소(NO₂)', 'Ozone / NO₂', 'オゾン / NO₂'),
    pt.ozone != null || pt.no2 != null
      ? `${fmtNum(pt.ozone, 1) ?? '—'} / ${fmtNum(pt.no2, 1) ?? '—'} µg/m³`
      : null);

  const winds = layerWindsFrom(pt);
  if (winds?.low) push(L3(lang, '하층 바람 (850hPa)', 'Low wind (850hPa)', '下層風 (850hPa)'), `${Math.round(winds.low.bearingDeg)}° · ${winds.low.speedKmh.toFixed(1)} km/h`);
  if (winds?.mid) push(L3(lang, '중층 바람 (500hPa)', 'Mid wind (500hPa)', '中層風 (500hPa)'), `${Math.round(winds.mid.bearingDeg)}° · ${winds.mid.speedKmh.toFixed(1)} km/h`);
  if (winds?.high) push(L3(lang, '상층 제트 (250hPa)', 'High jet (250hPa)', '上層ジェット (250hPa)'), `${Math.round(winds.high.bearingDeg)}° · ${winds.high.speedKmh.toFixed(1)} km/h`);

  if (pt.profileHeightM?.length && pt.profileCoverPct?.length) {
    const segs: string[] = [];
    for (let i = 0; i < Math.min(pt.profileHeightM.length, pt.profileCoverPct.length); i++) {
      const h = pt.profileHeightM[i], c = pt.profileCoverPct[i];
      if (Number.isFinite(h) && Number.isFinite(c)) segs.push(`${(h / 1000).toFixed(1)}km:${Math.round(c)}%`);
    }
    if (segs.length) push(L3(lang, '기압면 고도별 운량 단면', 'Pressure-level profile', '気圧面高度別雲量'), segs.join(' · '));
  }
  return rows;
}

export const RawSamplesPanel: React.FC<Props> = ({ language, latitude, longitude, at, path, rawJson }) => {
  const color = useThemeColors();
  const styles = useStyles();
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [copied, setCopied] = useState(false);

  const points = useMemo(() => getInterpolatedWeather(path, at), [path, at]);
  const safeIdx = selectedIdx < points.length ? selectedIdx : 0;
  const maxDist = useMemo(() => Math.max(40, ...points.map((p) => p.distance || 0)), [points]);

  const selectedRows = useMemo(() => {
    const pt = points[safeIdx];
    const meta = path[safeIdx];
    if (!pt || !meta) return [];
    return buildAllPointRows(pt, meta, latitude, longitude, language);
  }, [points, path, safeIdx, latitude, longitude, language]);

  const handleCopyJson = async () => {
    hapticTick();
    const payload = JSON.stringify(
      {
        observer: { latitude, longitude },
        timeIso: at.toISOString(),
        pointCount: points.length,
        points: points.map((pt, i) => ({
          index: i,
          source: path[i]?.source,
          origin: path[i]?.origin,
          ...pt,
        })),
        ...(rawJson ? { rawForecastSample: JSON.parse(rawJson) } : {}),
      },
      null,
      2,
    );
    await Clipboard.setStringAsync(payload).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <View style={styles.wrap}>
      {/* 상단: 주변 수집 지점 미니 레이더 + 요약 + JSON 복사 */}
      <View style={styles.topRow}>
        <View style={styles.radarBox}>
          <Svg width={132} height={132} viewBox="0 0 132 132">
            <Circle cx={66} cy={66} r={54} stroke={color.borderStrong} strokeWidth={1} fill="none" />
            <Circle cx={66} cy={66} r={36} stroke={color.border} strokeWidth={1} strokeDasharray="2 3" fill="none" />
            <Circle cx={66} cy={66} r={18} stroke={color.border} strokeWidth={1} strokeDasharray="2 3" fill="none" />
            <Line x1={66} y1={10} x2={66} y2={122} stroke={color.border} strokeWidth={0.75} />
            <Line x1={10} y1={66} x2={122} y2={66} stroke={color.border} strokeWidth={0.75} />
            <SvgText x={66} y={9} fontSize={8} fill={color.textMute} textAnchor="middle">N</SvgText>
            <SvgText x={126} y={69} fontSize={8} fill={color.textMute} textAnchor="middle">E</SvgText>
            <SvgText x={66} y={130} fontSize={8} fill={color.textMute} textAnchor="middle">S</SvgText>
            <SvgText x={6} y={69} fontSize={8} fill={color.textMute} textAnchor="middle">W</SvgText>
            {points.map((pt, i) => {
              const r = (Math.min(pt.distance, maxDist) / maxDist) * 50;
              const rad = ((pt.azimuthOffset - 90) * Math.PI) / 180;
              const x = 66 + r * Math.cos(rad);
              const y = 66 + r * Math.sin(rad);
              const tot = pt.total != null && Number.isFinite(pt.total) ? pt.total : Math.max(pt.low, pt.mid, pt.high);
              const isSel = i === safeIdx;
              const sz = isSel ? 7 : 4.5;
              const fill = isSel ? color.accent : tot >= 70 ? '#94A3B8' : tot >= 30 ? '#60A5FA' : '#38BDF8';
              return (
                <Rect
                  key={i}
                  x={x - sz / 2}
                  y={y - sz / 2}
                  width={sz}
                  height={sz}
                  fill={fill}
                  opacity={isSel ? 1 : 0.45 + (tot / 100) * 0.5}
                />
              );
            })}
          </Svg>
        </View>

        <View style={styles.topInfo}>
          <Text style={styles.infoTitle}>
            {L3(language, `주변 수집 지점 ${points.length}곳`, `${points.length} sampled points`, `周辺取得 ${points.length}地点`)}
          </Text>
          <Text style={styles.infoDesc}>
            {L3(
              language,
              `반경 최대 ${Math.round(maxDist)}km 안의 ${points.length}개 지점을 수집합니다. 아래에서 지점을 누르면 해당 지점의 모든 관측·예보 값을 볼 수 있어요.`,
              `Sampling ${points.length} points up to ${Math.round(maxDist)} km around you. Tap any point below to inspect all fields collected there.`,
              `最大半径 ${Math.round(maxDist)}km の ${points.length} 地点を取得しています。下の地点をタップすると全項目を確認できます。`,
            )}
          </Text>
          <PressScale style={styles.copyBtn} onPress={handleCopyJson} accessibilityRole="button">
            {copied ? (
              <Check size={13} color={color.success} />
            ) : (
              <Svg width={13} height={13} viewBox="0 0 13 13">
                <Rect x={1.5} y={3.5} width={7} height={8} stroke={color.accent} strokeWidth={1.3} fill="none" />
                <Rect x={4.5} y={1.5} width={7} height={8} stroke={color.accent} strokeWidth={1.3} fill={color.panel} />
              </Svg>
            )}
            <Text style={[styles.copyBtnText, { color: copied ? color.success : color.accent }]}>
              {copied
                ? L3(language, 'JSON 복사됨', 'JSON copied', 'JSON コピー済み')
                : L3(language, 'JSON 복사하기', 'Copy JSON', 'JSON をコピー')}
            </Text>
          </PressScale>
        </View>
      </View>

      {/* 수십 개 수집 지점 전체 목록(선택 가능) */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
        {points.map((pt, i) => {
          const sel = i === safeIdx;
          const tot = Math.round(pt.total != null && Number.isFinite(pt.total) ? pt.total : Math.max(pt.low, pt.mid, pt.high));
          const tag = pt.distance <= 0.01
            ? L3(language, '#0 관측점', '#0 Here', '#0 観測点')
            : `#${i} ${bearingLabel(pt.azimuthOffset, language)} ${Math.round(pt.distance)}km`;
          return (
            <PressScale
              key={i}
              style={[styles.ptChip, sel && { borderColor: color.accent, backgroundColor: color.accentSoft }]}
              onPress={() => { hapticTick(); setSelectedIdx(i); }}
            >
              <Text style={[styles.ptChipTag, sel && { color: color.accent }]}>{tag}</Text>
              <Text style={styles.ptChipSub}>{`${tot}%`}</Text>
            </PressScale>
          );
        })}
      </ScrollView>

      {/* 선택 지점의 모든 수집 항목 */}
      <View style={styles.detailBox}>
        <Text style={styles.detailHead}>
          {safeIdx === 0
            ? L3(language, `#0 관측점 전체 수집값 (${selectedRows.length}항목)`, `#0 Observer all fields (${selectedRows.length})`, `#0 観測点の全データ (${selectedRows.length}項目)`)
            : L3(language, `#${safeIdx} 지점 전체 수집값 (${selectedRows.length}항목)`, `Point #${safeIdx} all fields (${selectedRows.length})`, `#${safeIdx} 地点の全データ (${selectedRows.length}項目)`)}
        </Text>
        <View style={styles.table}>
          {selectedRows.map(([k, v]) => (
            <View key={k} style={styles.tableRow}>
              <Text style={styles.tableLabel}>{k}</Text>
              <Text style={styles.tableVal}>{v}</Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  wrap: { gap: space.sm },
  topRow: { flexDirection: 'row', gap: space.sm + 2, alignItems: 'center' },
  radarBox: {
    width: 134,
    height: 134,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.panel,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topInfo: { flex: 1, gap: 6 },
  infoTitle: { ...type.bodyStrong, fontSize: 13, color: color.text },
  infoDesc: { fontSize: 11.5, lineHeight: 16.5, color: color.textDim },
  copyBtn: {
    alignSelf: 'flex-start',
    minHeight: TOUCH - 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    borderWidth: 1,
    borderColor: color.accent,
    backgroundColor: color.accentSoft,
  },
  copyBtnText: { fontFamily: mono, fontSize: 11.5, fontWeight: '700' },
  chipRow: { gap: 6, paddingVertical: 2 },
  ptChip: {
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.panel,
    paddingHorizontal: 9,
    paddingVertical: 5,
    alignItems: 'center',
    gap: 1,
  },
  ptChipTag: { fontFamily: mono, fontSize: 10.5, fontWeight: '700', color: color.text },
  ptChipSub: { fontFamily: mono, fontSize: 9.5, color: color.textMute },
  detailBox: {
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.panel,
    padding: space.sm + 2,
    gap: 6,
  },
  detailHead: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: color.accent },
  table: { gap: 5 },
  tableRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: space.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.border,
    paddingBottom: 4,
  },
  tableLabel: { fontSize: 11.5, color: color.textDim, flexShrink: 1 },
  tableVal: { fontFamily: mono, fontSize: 11, color: color.text, flexShrink: 0, maxWidth: '58%', textAlign: 'right' },
}));
