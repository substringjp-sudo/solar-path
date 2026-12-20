/**
 * DataSection.tsx — 데이터 페이지 **근거 데이터 · 출처** 구역.
 *
 * 목업 ④ 하단의 `원본 데이터 · 출처` 표처럼 현재 선택 시각의 원자료 핵심 줄(운량·기온/이슬점·습도/시정·바람·에어로졸)을
 * 먼저 요약해 보여주고, 상세 고리 정보와 전체 원본 JSON은 접어 둡니다.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Clock, RefreshCw } from '../ui/icons';
import { DotIcon } from '../glass/pixelIcons';
import { getInterpolatedWeather, getLastRawWeather, layerWindsFrom, subscribeRawWeather, type CloudPathData, type RawWeatherSnapshot } from '../../utils/weather/weather';
import { formatWeatherDownloadAge, formatWeatherDownloadClock, resolveWeatherDownloadInfo } from '../../utils/cache/cachePolicy';
import { localDateString } from '../../utils/localDate';
import { L3, type Language } from '../../utils/ui/i18n';
import { mono, radius, space, type, TOUCH } from '../../theme/tokens';
import { makeStyles, useThemeColors } from '../../theme/useTheme';
import { PressScale, DotSpinner } from '../ui';
import { localHHMM, verdictWord } from '../SunsetSimulation/PredictionCard';
import { useAppActive } from '../../hooks/useAppActive';
import { Collapsible } from './Collapsible';
import { RawSamplesPanel } from './RawSamplesPanel';

interface Props {
  language: Language;
  tz: number;
  latitude: number;
  longitude: number;
  at: Date;
  path: CloudPathData[] | null;
  prediction: { score: number; quality: string } | null;
  downloadedAtMs: number | null;
  source: 'ring' | 'forecast' | null;
  isRefreshing: boolean;
  refreshError: string | null;
  onForceRefresh?: () => void;
  isActive?: boolean;
}

const dash = '—';
const num = (v: number | null | undefined, digits = 0, unit = '') =>
  v != null && Number.isFinite(v) ? `${v.toFixed(digits)}${unit}` : dash;

export const DataSection: React.FC<Props> = ({
  language,
  tz,
  latitude,
  longitude,
  at,
  path,
  prediction,
  downloadedAtMs,
  source,
  isRefreshing,
  refreshError,
  onForceRefresh,
  isActive = true,
}) => {
  const color = useThemeColors();
  const styles = useStyles();
  const appActive = useAppActive();
  const [rawSnapshot, setRawSnapshot] = useState<RawWeatherSnapshot | null>(getLastRawWeather());
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setRawSnapshot(getLastRawWeather());
    return subscribeRawWeather((snap) => {
      setRawSnapshot(snap);
      setNowMs(Date.now());
    });
  }, []);
  useEffect(() => {
    if (!isActive || !appActive) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [isActive, appActive]);

  const dateStr = useMemo(() => localDateString(at), [at]);
  const info = useMemo(
    () =>
      resolveWeatherDownloadInfo({
        cacheEntry: downloadedAtMs ? { timestamp: downloadedAtMs, data: path ?? [] } : null,
        rawSnapshot,
        pathData: path,
        targetDateStr: dateStr,
        latitude,
        longitude,
      }),
    [downloadedAtMs, path, rawSnapshot, dateStr, latitude, longitude],
  );
  const matchingRaw = info.hasMatchingRawSnapshot ? rawSnapshot : null;

  const obs = useMemo(() => (path?.length ? getInterpolatedWeather(path, at)[0] : undefined), [path, at]);
  const winds = useMemo(() => layerWindsFrom(obs), [obs]);
  const hasWind = !!(winds?.low || winds?.mid || winds?.high);

  const rawJson = useMemo(() => {
    const obj = matchingRaw?.mainForecast || (path?.[0]?.hourly ? { observerHourly: path[0].hourly } : null);
    if (!obj) return null;
    try {
      return JSON.stringify(obj, null, 2);
    } catch {
      return String(obj);
    }
  }, [matchingRaw, path]);

  const clock =
    info.downloadedAtMs != null
      ? `${formatWeatherDownloadClock(info.downloadedAtMs)} · ${formatWeatherDownloadAge(info.downloadedAtMs, nowMs, language)}`
      : info.sourceKind === 'fallback'
        ? L3(language, '합성 맑음 폴백 (API 한도)', 'Synthetic fallback (rate limit)', '合成フォールバック (制限)')
        : L3(language, '아직 수신 기록 없음', 'Not downloaded yet', '未取得');

  const badge =
    source === 'forecast'
      ? L3(language, '16일 예보', '16-day forecast', '16日予報')
      : source === 'ring'
        ? info.sourceKind === 'network'
          ? L3(language, '신규 수신', 'Fresh', '新規取得')
          : L3(language, '캐시 보관분', 'Cached', 'キャッシュ')
        : info.sourceKind === 'fallback'
          ? L3(language, '폴백', 'Fallback', '代替')
          : null;

  const timeStr = localHHMM(at, tz);

  const row = (label: string, value: string, accent = false) => (
    <View key={label} style={styles.tableRow}>
      <Text style={styles.tableLabel}>{label}</Text>
      <Text style={[styles.tableVal, accent && { color: color.accent }]}>{value}</Text>
    </View>
  );

  const windText = (w: { bearingDeg: number; speedKmh: number } | null | undefined) =>
    w ? `${Math.round(w.bearingDeg)}° · ${w.speedKmh.toFixed(1)} km/h` : dash;

  const totCloud = obs?.total != null && Number.isFinite(obs.total)
    ? obs.total
    : obs ? Math.max(obs.low, obs.mid, obs.high) : null;

  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        <Text style={styles.title} accessibilityRole="header">
          {L3(language, '원본 데이터 · 출처', 'Raw data · Source', '元データ・出典')}
        </Text>
        <Text style={styles.sub}>{L3(language, `${timeStr} 기준`, `At ${timeStr}`, `${timeStr} 時点`)}</Text>
      </View>

      {/* 수신 시각 + 새로고침 */}
      <View style={styles.card}>
        <View style={styles.syncRow}>
          <View style={styles.syncInfo}>
            <View style={styles.syncTitleRow}>
              <DotIcon Icon={Clock} size={12} color={color.accent} />
              <Text style={styles.micro}>{L3(language, '수신 시각', 'Downloaded', '取得時刻')}</Text>
              {!!badge && (
                <View style={styles.pill}>
                  <Text style={styles.pillText}>{badge}</Text>
                </View>
              )}
            </View>
            <Text style={styles.syncValue} numberOfLines={2}>{clock}</Text>
          </View>
          {onForceRefresh && (
            <PressScale
              style={[styles.refreshBtn, isRefreshing && styles.refreshBtnOff]}
              onPress={onForceRefresh}
              disabled={isRefreshing}
              accessibilityRole="button"
              accessibilityLabel={L3(language, '16일 예보 다시 받기', 'Re-download the 16-day forecast', '16日予報を再取得')}
            >
              {isRefreshing ? <DotSpinner size={14} color={color.accent} /> : <RefreshCw size={14} color={color.accent} />}
              <Text style={styles.refreshText}>
                {isRefreshing ? L3(language, '받는 중…', 'Fetching…', '取得中…') : L3(language, '다시 받기', 'Refresh', '再取得')}
              </Text>
            </PressScale>
          )}
        </View>
        {!!refreshError && <Text style={[styles.sub, { color: color.danger }]}>{refreshError}</Text>}
      </View>

      {/* 목업형 핵심 요약 테이블 */}
      {path ? (
        <View style={styles.card}>
          <View style={styles.cardHead}>
            <Text style={styles.cardTitle}>
              {L3(language, `${timeStr} 예보 원값`, `Raw forecast at ${timeStr}`, `${timeStr} の予報値`)}
            </Text>
            {prediction?.score != null && (
              <Text style={[styles.badge, { color: color.glow, backgroundColor: color.glowSoft }]}>
                {`${verdictWord(prediction.quality as any, language)} ${Math.round(prediction.score)}`}
              </Text>
            )}
          </View>
          <View style={styles.table}>
            {row(
              L3(language, '총운량 (하 / 중 / 상)', 'Clouds (L / M / H)', '雲量 (下 / 中 / 上)'),
              `${num(totCloud, 0, '%')} (${num(obs?.low, 0)} / ${num(obs?.mid, 0)} / ${num(obs?.high, 0)})`,
            )}
            {row(
              L3(language, '기온 / 이슬점', 'Temp / Dew point', '気温 / 露点'),
              `${num(obs?.t2mC, 1, '°C')} / ${num(obs?.td2mC, 1, '°C')}`,
            )}
            {row(
              L3(language, '습도 / 시정', 'Humidity / Vis', '湿度 / 視程'),
              `${num(obs?.humidity, 0, '%')} / ${obs?.visibility != null ? `${(obs.visibility / 1000).toFixed(1)} km` : dash}`,
            )}
            {row(
              L3(language, '850hPa 바람', '850hPa wind', '850hPa 風'),
              hasWind ? windText(winds?.low) : dash,
            )}
            {row(
              L3(language, '250hPa 제트', '250hPa jet', '250hPa 風'),
              hasWind ? windText(winds?.high) : dash,
            )}
            {row(
              L3(language, '에어로졸(AOD) / PM2.5', 'AOD550 / PM2.5', 'AOD550 / PM2.5'),
              `${obs?.aod550 != null ? obs.aod550.toFixed(2) : dash} / ${obs?.pm25 != null ? `${Math.round(obs.pm25)} µg/m³` : dash}`,
            )}
          </View>
        </View>
      ) : (
        <View style={styles.card}>
          <Text style={styles.sub}>
            {L3(language, '이 시각을 계산한 예보 자료가 아직 없습니다.', 'No forecast data loaded for this time yet.', 'この時刻の予報データはまだありません。')}
          </Text>
        </View>
      )}

      {/* 수집 원본: 주변 수십 개 지점 레이더 · 지점별 전체 수집 항목 · JSON 복사 */}
      {path && (
        <Collapsible
          title={L3(language, '수집 원본', 'Raw samples', '収集元データ')}
          right={source === 'forecast'
            ? L3(language, `${path.length}점`, `${path.length} pts`, `${path.length}地点`)
            : L3(language, `주변 ${path.length}점`, `${path.length} pts`, `周辺 ${path.length}地点`)}
        >
          <RawSamplesPanel
            language={language}
            latitude={latitude}
            longitude={longitude}
            at={at}
            path={path}
            rawJson={rawJson}
          />
        </Collapsible>
      )}

      <Text style={styles.sourceFoot}>
        {L3(language, 'Open-Meteo · 지형 고도는 DEM 직접 계산', 'Open-Meteo · Terrain horizon computed from DEM', 'Open-Meteo・地形稜線はDEM直接計算')}
      </Text>
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  wrap: { gap: space.sm },
  head: { flexDirection: 'row', alignItems: 'baseline', gap: space.sm, flexWrap: 'wrap' },
  title: { ...type.title, fontSize: 16, color: color.text },
  sub: { ...type.body, color: color.textDim },
  micro: { ...type.micro, color: color.textDim },
  card: { backgroundColor: color.fill, borderRadius: radius.md, padding: space.md, gap: space.xs },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, flexWrap: 'wrap' },
  cardTitle: { ...type.bodyStrong, color: color.text, flexShrink: 1 },
  badge: { ...type.label, borderRadius: radius.pill, paddingHorizontal: space.sm, paddingVertical: 2, overflow: 'hidden' },
  syncRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  syncInfo: { flex: 1, gap: 2 },
  syncTitleRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, flexWrap: 'wrap' },
  syncValue: { ...type.bodyStrong, color: color.text },
  pill: { backgroundColor: color.panel, borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 },
  pillText: { ...type.micro, color: color.textDim },
  refreshBtn: {
    minHeight: TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.md,
    borderRadius: radius.pill,
    backgroundColor: color.accentSoft,
  },
  refreshBtnOff: { opacity: 0.6 },
  refreshText: { ...type.bodyStrong, color: color.accent },
  table: { gap: space.xs + 2 },
  tableRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: color.border,
    paddingBottom: 4,
  },
  tableLabel: { ...type.body, fontSize: 12.5, color: color.textDim, flexShrink: 1 },
  tableVal: { fontFamily: mono, fontSize: 12, color: color.text, flexShrink: 0, maxWidth: '58%', textAlign: 'right' },
  sourceFoot: { fontSize: 11.5, color: color.textMute },
}));
