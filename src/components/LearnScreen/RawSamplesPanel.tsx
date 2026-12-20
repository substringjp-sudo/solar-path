/**
 * RawSamplesPanel.tsx — 수집 원본 패널: 가운데 간격을 넓히고 외곽 간격을 좁힌 인터랙티브 레이더에서
 * 점을 직접 탭해 각 지점의 모든 수집 항목을 확인하고 전체 원본 JSON을 복사합니다.
 */
import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';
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

const RADAR_SIZE = 248;
const RADAR_C = RADAR_SIZE / 2;
const RADAR_R = 102;
const LABEL_AZ_RAD = (157.5 * Math.PI) / 180;

interface PlottedPoint {
  origIdx: number;
  pt: CloudData;
  x: number;
  y: number;
  tot: number;
}

/** ±180° 이음매 중복 제거 + 가운데 넓고 외곽 좁은 오목 반경으로 레이더 좌표 계산 */
function buildPlottedRadar(points: readonly CloudData[]) {
  const seen = new Set<string>();
  const unique: Array<{ origIdx: number; pt: CloudData }> = [];
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    const azKey = pt.distance <= 0.01 ? 0 : ((Math.round(pt.azimuthOffset) % 360) + 360) % 360;
    const key = `${Math.round(pt.distance * 10)}:${azKey}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ origIdx: i, pt });
  }
  const nonZeroDists = [...new Set(unique.filter(u => u.pt.distance > 0.01).map(u => u.pt.distance))].sort((a, b) => a - b);
  const nRings = nonZeroDists.length;
  const ringSpecs = nonZeroDists.map((distKm, idx) => ({
    distKm,
    r: RADAR_R * Math.pow((idx + 1) / Math.max(1, nRings), 0.72),
  }));
  const radiusOf = (d: number) => {
    if (d <= 0.01) return 0;
    const hit = ringSpecs.find(s => Math.abs(s.distKm - d) < 1e-3);
    return hit ? hit.r : RADAR_R;
  };
  const plotted: PlottedPoint[] = unique.map(({ origIdx, pt }) => {
    const r = radiusOf(pt.distance);
    const rad = (pt.azimuthOffset * Math.PI) / 180;
    const x = RADAR_C + r * Math.sin(rad);
    const y = RADAR_C - r * Math.cos(rad);
    const tot = pt.total != null && Number.isFinite(pt.total) ? pt.total : Math.max(pt.low, pt.mid, pt.high);
    return { origIdx, pt, x, y, tot };
  });
  return { plotted, ringSpecs };
}

export const RawSamplesPanel: React.FC<Props> = ({ language, latitude, longitude, at, path, rawJson }) => {
  const color = useThemeColors();
  const styles = useStyles();
  const [selectedOrigIdx, setSelectedOrigIdx] = useState(0);
  const [copied, setCopied] = useState(false);

  const points = useMemo(() => getInterpolatedWeather(path, at), [path, at]);
  const { plotted, ringSpecs } = useMemo(() => buildPlottedRadar(points), [points]);

  const activePoint = useMemo(
    () => plotted.find(p => p.origIdx === selectedOrigIdx) ?? plotted[0] ?? null,
    [plotted, selectedOrigIdx],
  );
  const safeIdx = activePoint?.origIdx ?? 0;

  const selectedRows = useMemo(() => {
    const pt = points[safeIdx];
    const meta = path[safeIdx];
    if (!pt || !meta) return [];
    return buildAllPointRows(pt, meta, latitude, longitude, language);
  }, [points, path, safeIdx, latitude, longitude, language]);

  const handleRadarPress = (e: GestureResponderEvent) => {
    const ev = e.nativeEvent as unknown as { locationX?: number; locationY?: number; offsetX?: number; offsetY?: number };
    const tx = ev.locationX ?? ev.offsetX;
    const ty = ev.locationY ?? ev.offsetY;
    if (tx == null || ty == null || !plotted.length) return;
    let best: PlottedPoint | null = null;
    let bestD2 = 34 * 34;
    for (const p of plotted) {
      const dx = p.x - tx;
      const dy = p.y - ty;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = p;
      }
    }
    if (best) {
      hapticTick();
      setSelectedOrigIdx(best.origIdx);
    }
  };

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

  const selectedSummary = activePoint
    ? activePoint.pt.distance <= 0.01
      ? L3(language, `관측점 (0 km) · ${selectedRows.length}항목`, `Observer (0 km) · ${selectedRows.length} fields`, `観測点 (0 km) · ${selectedRows.length}項目`)
      : `${bearingLabel(activePoint.pt.azimuthOffset, language)} ${Math.round(activePoint.pt.distance)} km · ${L3(language, `운량 ${Math.round(activePoint.tot)}%`, `Cloud ${Math.round(activePoint.tot)}%`, `雲量 ${Math.round(activePoint.tot)}%`)} · ${L3(language, `${selectedRows.length}항목`, `${selectedRows.length} fields`, `${selectedRows.length}項目`)}`
    : '';

  return (
    <View style={styles.wrap}>
      {/* 상단 요약 + JSON 복사 */}
      <View style={styles.headerRow}>
        <View style={styles.headerText}>
          <Text style={styles.infoTitle}>
            {L3(language, `주변 수집 지점 ${plotted.length}곳`, `${plotted.length} sampled points`, `周辺取得 ${plotted.length}地点`)}
          </Text>
          <Text style={styles.infoDesc}>
            {L3(language, '원 위의 점을 눌러 해당 지점의 수집값을 확인하세요.', 'Tap any dot on the map to inspect its collected values.', '円上の点をタップして各地点のデータを確認できます。')}
          </Text>
        </View>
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
              ? L3(language, '복사됨', 'Copied', 'コピー済')
              : L3(language, 'JSON 복사하기', 'Copy JSON', 'JSON コピー')}
          </Text>
        </PressScale>
      </View>

      {/* 인터랙티브 레이더 (가운데 넓게, 외곽 좁게) */}
      <View style={styles.radarCenter}>
        <Pressable
          style={styles.radarBox}
          onPress={handleRadarPress}
          accessibilityRole="button"
          accessibilityLabel={L3(language, '주변 수집 지점 선택 지도', 'Interactive sampled points map', '周辺取得地点の選択マップ')}
        >
          <Svg width={RADAR_SIZE} height={RADAR_SIZE} viewBox={`0 0 ${RADAR_SIZE} ${RADAR_SIZE}`} pointerEvents="none">
            {ringSpecs.map((s, idx) => (
              <Circle
                key={s.distKm}
                cx={RADAR_C}
                cy={RADAR_C}
                r={s.r}
                stroke={idx === ringSpecs.length - 1 ? color.borderStrong : color.border}
                strokeWidth={1}
                strokeDasharray={idx === ringSpecs.length - 1 ? undefined : '2 3'}
                fill="none"
              />
            ))}
            <Line x1={RADAR_C} y1={16} x2={RADAR_C} y2={RADAR_SIZE - 16} stroke={color.border} strokeWidth={0.75} />
            <Line x1={16} y1={RADAR_C} x2={RADAR_SIZE - 16} y2={RADAR_C} stroke={color.border} strokeWidth={0.75} />
            <SvgText x={RADAR_C} y={12} fontSize={9.5} fontFamily={mono} fill={color.textMute} textAnchor="middle">N</SvgText>
            <SvgText x={RADAR_SIZE - 8} y={RADAR_C + 3} fontSize={9.5} fontFamily={mono} fill={color.textMute} textAnchor="middle">E</SvgText>
            <SvgText x={RADAR_C} y={RADAR_SIZE - 4} fontSize={9.5} fontFamily={mono} fill={color.textMute} textAnchor="middle">S</SvgText>
            <SvgText x={9} y={RADAR_C + 3} fontSize={9.5} fontFamily={mono} fill={color.textMute} textAnchor="middle">W</SvgText>
            {ringSpecs.map(s => {
              const lx = RADAR_C + s.r * Math.sin(LABEL_AZ_RAD);
              const ly = RADAR_C - s.r * Math.cos(LABEL_AZ_RAD);
              return (
                <SvgText key={`lbl-${s.distKm}`} x={lx} y={ly + 3} fontSize={8} fontFamily={mono} fill={color.textMute} textAnchor="middle">
                  {Math.round(s.distKm)}
                </SvgText>
              );
            })}
            <SvgText x={RADAR_SIZE - 8} y={RADAR_SIZE - 6} fontSize={8} fontFamily={mono} fill={color.textMute} textAnchor="end">km</SvgText>

            {plotted.map((p) => {
              const isSel = p.origIdx === safeIdx;
              const fill = isSel ? color.accent : p.tot >= 70 ? '#94A3B8' : p.tot >= 30 ? '#60A5FA' : '#38BDF8';
              return (
                <React.Fragment key={p.origIdx}>
                  {isSel && (
                    <Circle cx={p.x} cy={p.y} r={10.5} fill="none" stroke={color.accent} strokeWidth={1.6} />
                  )}
                  <Circle
                    cx={p.x}
                    cy={p.y}
                    r={isSel ? 5.6 : 4.2}
                    fill={fill}
                    opacity={isSel ? 1 : 0.45 + (p.tot / 100) * 0.5}
                  />
                </React.Fragment>
              );
            })}
          </Svg>
        </Pressable>
      </View>

      {/* 선택 지점의 모든 수집 항목 */}
      <View style={styles.detailBox}>
        <Text style={styles.detailHead}>{selectedSummary}</Text>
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
  wrap: { gap: space.sm + 2 },
  headerRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: space.sm },
  headerText: { flex: 1, gap: 2 },
  infoTitle: { ...type.bodyStrong, fontSize: 13, color: color.text },
  infoDesc: { fontSize: 11.5, lineHeight: 16.5, color: color.textDim },
  copyBtn: {
    minHeight: TOUCH - 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: color.accent,
    backgroundColor: color.accentSoft,
  },
  copyBtnText: { fontFamily: mono, fontSize: 11, fontWeight: '700' },
  radarCenter: { alignItems: 'center' },
  radarBox: {
    width: RADAR_SIZE,
    height: RADAR_SIZE,
    borderWidth: 1,
    borderColor: color.border,
    backgroundColor: color.panel,
    alignItems: 'center',
    justifyContent: 'center',
  },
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
