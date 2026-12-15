/**
 * LearnMockupVisuals.tsx — 데이터 페이지("하늘 읽는 노트")의 차트 · 게이지 · 스파크라인 · 달/행성 칩 부품.
 *
 * Light/Dark 테마 토큰(`useThemeColors` · `useDataColors`)을 그대로 따라 두 모드에서 모두 읽힙니다.
 */
import React, { useMemo, useState } from 'react';
import { ScrollView, Text, View, type LayoutChangeEvent } from 'react-native';
import Svg, { ClipPath, Defs, G, Line, LinearGradient, Path, Pattern, Polyline, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { L3, type Language } from '../../utils/ui/i18n';
import { mono, radius, space, type } from '../../theme/tokens';
import { makeStyles, useDataColors, useThemeColors } from '../../theme/useTheme';
import { PressScale } from '../ui';
import { ChamferBorder } from '../glass/ChamferBorder';
import type {
  CloudTrend6h,
  GaugeBandSpec,
  MoonStripInfo,
  StarGaugeSummary,
  Timeline24hChartData,
} from '../../utils/learn/learnNoteData';
import type { VisiblePlanetItem } from '../../utils/learn/timeBriefing';

// ── 1. 6시간 구름 추세 스파크라인 (2px 계단 + 디더 채움) ───────────────────

const toSteppedPoints = (coords: Array<[number, number]>): string => {
  if (coords.length === 0) return '';
  const out: string[] = [];
  for (let i = 0; i < coords.length; i++) {
    const [x, y] = coords[i];
    if (i > 0) out.push(`${x.toFixed(1)},${coords[i - 1][1].toFixed(1)}`);
    out.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return out.join(' ');
};

const toSmoothPoints = (coords: Array<[number, number]>): string =>
  coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

const TL_BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

/** 차트 세로 영역(top..bot)에 상단(짙음) → 하단(옅음)으로 연속 밀도가 변하는 2px Bayer 디더 경로를 생성합니다. */
function buildVerticalBayerGradientPath(x0: number, y0: number, w: number, h: number): string {
  const cell = 2;
  const cols = Math.ceil(w / cell);
  const rows = Math.ceil(h / cell);
  let d = '';
  for (let r = 0; r < rows; r++) {
    const tTop = 1 - r / Math.max(1, rows - 1); // 1(위) → 0(아래)
    const density = 0.08 + tTop * tTop * 0.72;
    const py = y0 + r * cell;
    for (let q = 0; q < cols; q++) {
      const th = (TL_BAYER4[r & 3][q & 3] + 0.5) / 16;
      if (th < density) d += `M${x0 + q * cell} ${py}h${cell}v${cell}h${-cell}z`;
    }
  }
  return d;
}

/** 구름 층별 짙기 1줄을 운량(0~1)에 비례하는 2px Bayer 디더 경로로 생성합니다. */
function buildCloudStripDitherPath(
  samples: ReadonlyArray<{ tRel: number; high: number; mid: number; low: number }>,
  key: 'high' | 'mid' | 'low',
  X: (t: number) => number,
  colW: number,
  y0: number,
  h: number,
): string {
  const cell = 2;
  const rows = Math.floor(h / cell);
  let d = '';
  for (let i = 0; i < samples.length - 1; i++) {
    const cov = Math.max(0, Math.min(1, samples[i][key] / 100));
    if (cov < 0.04) continue;
    const xStart = Math.round(X(samples[i].tRel) / cell) * cell;
    const cols = Math.max(1, Math.round(colW / cell));
    for (let r = 0; r < rows; r++) {
      const py = y0 + r * cell;
      for (let q = 0; q < cols; q++) {
        const th = (TL_BAYER4[r & 3][(i * 3 + q) & 3] + 0.5) / 16;
        if (th < cov) d += `M${xStart + q * cell} ${py}h${cell}v${cell}h${-cell}z`;
      }
    }
  }
  return d;
}

export const CloudTrendBanner: React.FC<{
  trend: CloudTrend6h;
  language: Language;
}> = ({ trend, language }) => {
  const color = useThemeColors();
  const styles = useStyles();
  const W = 88;
  const H = 26;
  const { stepLine, stepArea, lastY } = useMemo(() => {
    const n = trend.points.length;
    if (n <= 1) {
      const y = Math.round(H / 2);
      return {
        stepLine: `2,${y} ${W - 2},${y}`,
        stepArea: `M 2 ${H - 2} L 2 ${y} L ${W - 2} ${y} L ${W - 2} ${H - 2} Z`,
        lastY: y,
      };
    }
    const coords: Array<[number, number]> = trend.points.map((pct, i) => {
      const x = Math.round((3 + (i / (n - 1)) * (W - 6)) / 2) * 2;
      const y = Math.round((H - 4 - (Math.max(0, Math.min(100, pct)) / 100) * (H - 8)) / 2) * 2;
      return [x, y];
    });
    const line = toSteppedPoints(coords);
    const firstX = coords[0][0];
    const lastX = coords[coords.length - 1][0];
    return {
      stepLine: line,
      stepArea: `M ${firstX} ${H - 2} L ${line.replace(/ /g, ' L ')} L ${lastX} ${H - 2} Z`,
      lastY: coords[coords.length - 1][1],
    };
  }, [trend.points]);

  return (
    <View style={styles.trendRow}>
      <Text style={styles.trendText}>
        {L3(language, '지난 6시간 구름 ', 'Clouds -6h ', '過去6時間の雲 ')}
        <Text style={styles.trendBold}>{`${trend.startPct} → ${trend.endPct}%`}</Text>
        {` ${trend.trendWord}`}
      </Text>
      <View style={styles.trendRight}>
        <Svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} accessibilityLabel={`${trend.startPct}% -> ${trend.endPct}%`}>
          <Defs>
            <Pattern id="cloud-spark-dither" width={4} height={4} patternUnits="userSpaceOnUse">
              <Rect x={0} y={0} width={2} height={2} fill={color.accent} opacity={0.38} />
              <Rect x={2} y={2} width={2} height={2} fill={color.accent} opacity={0.26} />
            </Pattern>
          </Defs>
          <Path d={stepArea} fill="url(#cloud-spark-dither)" />
          <Polyline points={stepLine} fill="none" stroke={color.accent} strokeWidth={2} />
          <Rect x={W - 6} y={lastY - 2.5} width={5} height={5} fill={color.accent} />
        </Svg>
      </View>
      <ChamferBorder cut={4} strokeWidth={1.5} color={color.borderStrong} />
    </View>
  );
};

// ── 2. 노을 점수 · 별 한계등급 픽셀 세그먼트 아크 게이지 2열 ───────────────

const PixelArcGauge: React.FC<{ ratio: number; activeColor: string; dimColor: string; empty?: boolean }> = ({
  ratio,
  activeColor,
  dimColor,
  empty = false,
}) => {
  const segs = 14;
  const lit = empty ? 0 : Math.max(1, Math.round(ratio * segs));
  const cx = 28;
  const cy = 28;
  const r = 21;
  const startA = Math.PI * 0.75;
  const sweep = Math.PI * 1.5;
  return (
    <Svg width={56} height={56} viewBox="0 0 56 56">
      {Array.from({ length: segs }, (_, i) => {
        const a = startA + (i / (segs - 1)) * sweep;
        const x = Math.round((cx + Math.cos(a) * r) / 2) * 2 - 2.5;
        const y = Math.round((cy + Math.sin(a) * r) / 2) * 2 - 2.5;
        return <Rect key={i} x={x} y={y} width={5} height={5} fill={i < lit ? activeColor : dimColor} />;
      })}
      <Rect x={22} y={42} width={12} height={2} fill={dimColor} />
    </Svg>
  );
};

export const ScoreRingsRow: React.FC<{
  glowScore: number | null;
  glowWord: string;
  glowSubLabel: string;
  glowTone: string;
  star: StarGaugeSummary;
  language: Language;
  onPressGlow?: () => void;
  onPressStar?: () => void;
}> = ({ glowScore, glowWord, glowSubLabel, glowTone, star, language, onPressGlow, onPressStar }) => {
  const color = useThemeColors();
  const styles = useStyles();
  const glowRatio = glowScore != null ? Math.max(0.02, Math.min(1, glowScore / 100)) : 0;
  const starRatio = Math.max(0.02, Math.min(1, star.limitMag / 6.5));
  const starTone = star.limitMag >= 5.2 ? color.success : star.limitMag >= 3.0 ? color.warning : color.danger;

  return (
    <View style={styles.scoresRow}>
      <PressScale style={styles.scoreCard} onPress={onPressGlow} disabled={!onPressGlow} accessibilityRole={onPressGlow ? 'button' : 'summary'}>
        <PixelArcGauge ratio={glowRatio} activeColor={glowTone} dimColor={color.borderStrong} empty={glowScore == null} />
        <View style={styles.scoreTextCol}>
          <Text style={styles.scoreTitle}>{L3(language, '노을 점수', 'Glow score', '夕焼けスコア')}</Text>
          <Text style={styles.scoreVal}>
            {glowScore != null ? glowScore : '—'}
            <Text style={styles.scoreUnit}> /100</Text>
          </Text>
          <Text style={styles.scoreSub} numberOfLines={1}>{`${glowWord} · ${glowSubLabel}`}</Text>
        </View>
        <ChamferBorder cut={4} strokeWidth={1.5} color={color.borderStrong} />
      </PressScale>

      <PressScale style={styles.scoreCard} onPress={onPressStar} disabled={!onPressStar} accessibilityRole={onPressStar ? 'button' : 'summary'}>
        <PixelArcGauge ratio={starRatio} activeColor={starTone} dimColor={color.borderStrong} />
        <View style={styles.scoreTextCol}>
          <Text style={styles.scoreTitle}>{L3(language, '별 한계등급', 'Star limit', '星の限界等級')}</Text>
          <Text style={styles.scoreVal}>
            {star.limitMag.toFixed(1)}
            <Text style={styles.scoreUnit}>{L3(language, ' 등', ' mag', ' 等')}</Text>
          </Text>
          <Text style={styles.scoreSub} numberOfLines={1}>{star.subLabel}</Text>
        </View>
        <ChamferBorder cut={4} strokeWidth={1.5} color={color.borderStrong} />
      </PressScale>
    </View>
  );
};

// ── 3. 달 · 행성 컴팩트 칩 (2px 픽셀 격자 + 디더 음영) ────────────────────

const PixelMoonIcon: React.FC<{ phase: number; litColor: string; darkColor: string }> = ({ phase, litColor, darkColor }) => {
  const { litD, darkD } = useMemo(() => {
    const phi = phase * Math.PI * 2;
    const sx = Math.sin(phi);
    const sz = -Math.cos(phi);
    let lit = '';
    let dark = '';
    const r = 6.2;
    for (let gy = -6; gy <= 6; gy++) {
      for (let gx = -6; gx <= 6; gx++) {
        const d2 = gx * gx + gy * gy;
        if (d2 > r * r) continue;
        const nx = gx / r;
        const nz = Math.sqrt(Math.max(0, 1 - d2 / (r * r)));
        const ndl = nx * sx + nz * sz;
        const bayer = (((gx & 1) ^ (gy & 1)) * 0.14) - 0.07;
        const px = (gx + 6) * 2 + 1;
        const py = (gy + 6) * 2 + 1;
        const cell = `M${px} ${py}h2v2h-2z`;
        if (ndl > bayer) lit += cell;
        else dark += cell;
      }
    }
    return { litD: lit, darkD: dark };
  }, [phase]);
  return (
    <Svg width={28} height={28} viewBox="0 0 28 28">
      {darkD ? <Path d={darkD} fill={darkColor} /> : null}
      {litD ? <Path d={litD} fill={litColor} /> : null}
    </Svg>
  );
};

const PixelPlanetIcon: React.FC<{ tone: string }> = ({ tone }) => (
  <Svg width={28} height={28} viewBox="0 0 28 28">
    {/* 2px 픽셀 토성 고리(뒤) */}
    <Rect x={2} y={16} width={4} height={2} fill={tone} opacity={0.75} />
    <Rect x={4} y={14} width={4} height={2} fill={tone} opacity={0.85} />
    <Rect x={20} y={10} width={4} height={2} fill={tone} opacity={0.85} />
    <Rect x={22} y={8} width={4} height={2} fill={tone} opacity={0.75} />
    {/* 2px 픽셀 구체 본체 */}
    <Rect x={10} y={8} width={8} height={12} fill={tone} />
    <Rect x={8} y={10} width={12} height={8} fill={tone} />
    {/* 디더 하이라이트 */}
    <Rect x={10} y={10} width={2} height={2} fill="#FFFFFF" opacity={0.45} />
    <Rect x={12} y={12} width={2} height={2} fill="#FFFFFF" opacity={0.28} />
    {/* 2px 픽셀 고리(앞) */}
    <Rect x={6} y={14} width={4} height={2} fill={tone} />
    <Rect x={10} y={12} width={6} height={2} fill="#FFFFFF" opacity={0.55} />
    <Rect x={16} y={12} width={4} height={2} fill={tone} />
  </Svg>
);

export const MoonPlanetStrip: React.FC<{
  moon: MoonStripInfo;
  planets: VisiblePlanetItem[];
  language: Language;
}> = ({ moon, planets, language }) => {
  const color = useThemeColors();
  const dataColor = useDataColors();
  const styles = useStyles();

  const altStr = `${moon.altDeg >= 0 ? '+' : ''}${moon.altDeg}°`;
  const moonMeta = [
    moon.altDeg >= 0 ? `${moon.dir} ${L3(language, '고도', 'Alt', '高度')} ${altStr}` : `${L3(language, '지평선 아래', 'Below horizon', '地平線下')} (${altStr})`,
    moon.riseLabel ? `${moon.riseLabel} ${L3(language, '뜸', 'rise', '出')}` : null,
    moon.setLabel ? `${moon.setLabel} ${L3(language, '짐', 'set', '没')}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <View style={styles.moonStack}>
      <View style={styles.mchip}>
        <PixelMoonIcon phase={moon.phase} litColor={color.sun} darkColor={color.borderStrong} />
        <View style={styles.mchipText}>
          <Text style={styles.mchipTitle}>{`${L3(language, '달', 'Moon', '月')} · ${moon.name} ${moon.pct}%`}</Text>
          <Text style={styles.mchipSub}>{moonMeta}</Text>
        </View>
        <ChamferBorder cut={4} strokeWidth={1.5} color={color.borderStrong} />
      </View>

      <View style={styles.mchip}>
        <PixelPlanetIcon tone={dataColor.sunrise} />
        <View style={styles.mchipText}>
          <Text style={styles.mchipTitle}>{L3(language, '보이는 행성', 'Visible planets', '見えている惑星')}</Text>
          {planets.length > 0 ? (
            <Text style={styles.mchipSub}>
              {planets.map(p => `${p.name} ${p.direction} ${p.altitudeDeg}°`).join('  ·  ')}
            </Text>
          ) : (
            <Text style={styles.mchipSub}>
              {L3(language, '지금 지평선 위 주요 행성 없음', 'No major planets above horizon now', '現在地平線上の主要惑星なし')}
            </Text>
          )}
        </View>
        <ChamferBorder cut={4} strokeWidth={1.5} color={color.borderStrong} />
      </View>
    </View>
  );
};

// ── 4. 기준 띠 3색 디더 게이지 (구름 · 시정 · 습도 · 이슬점 차) ───────────

export const ComfortGaugesView: React.FC<{ gauges: GaugeBandSpec[] }> = ({ gauges }) => {
  const color = useThemeColors();
  const styles = useStyles();

  const toneColor = (t: 'good' | 'mid' | 'bad') =>
    t === 'good' ? color.success : t === 'mid' ? color.warning : color.danger;

  return (
    <View style={styles.gaugesWrap}>
      {gauges.map(g => {
        const pct = g.value != null ? Math.max(0, Math.min(100, (g.value / g.max) * 100)) : null;
        const W = 200;
        const H = 12;
        return (
          <View key={g.id} style={styles.gaugeCard}>
            <View style={styles.gaugeTopRow}>
              <View style={styles.gaugeNameCol}>
                <Text style={styles.gaugeName}>{g.name}</Text>
                <Text style={styles.gaugeSub}>{g.sub}</Text>
              </View>

              <View style={styles.gaugeTrackCol}>
                <View style={styles.gaugeValRow}>
                  <Text style={styles.gaugeValText}>{g.valueLabel}</Text>
                </View>
                <View style={styles.barRow}>
                  <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
                    <Defs>
                      <Pattern id={`cg-dither-${g.id}`} width={4} height={4} patternUnits="userSpaceOnUse">
                        <Rect x={2} y={0} width={2} height={2} fill={color.panel} opacity={0.34} />
                        <Rect x={0} y={2} width={2} height={2} fill={color.panel} opacity={0.22} />
                      </Pattern>
                    </Defs>
                    {g.segs.map((s, idx) => {
                      const x0 = Math.round((s.from / g.max) * W);
                      const x1 = Math.round((s.to / g.max) * W);
                      const sw = Math.max(2, x1 - x0 - (idx < g.segs.length - 1 ? 2 : 0));
                      const fill = toneColor(s.tone);
                      return (
                        <G key={idx}>
                          <Rect x={x0} y={1} width={sw} height={H - 2} fill={fill} opacity={0.82} />
                          <Rect x={x0} y={1} width={sw} height={H - 2} fill={`url(#cg-dither-${g.id})`} />
                        </G>
                      );
                    })}
                  </Svg>
                  {pct != null && (
                    <View
                      style={[
                        styles.pinMarker,
                        {
                          left: `${Math.min(97, Math.max(3, pct))}%`,
                          backgroundColor: color.text,
                          borderColor: color.panel,
                        },
                      ]}
                    />
                  )}
                </View>
                <View style={styles.tickRow}>
                  {g.ticks.map((tk, i) => (
                    <Text key={i} style={styles.tickText}>{tk}</Text>
                  ))}
                </View>
              </View>
            </View>
            <Text style={styles.gaugeRead}>{g.read}</Text>
            <ChamferBorder cut={4} strokeWidth={1.5} color={color.borderStrong} />
          </View>
        );
      })}
    </View>
  );
};

// ── 5. 앞으로 24시간(-6h ~ +24h) SVG 타임라인 ─────────────────────────────

export const Timeline24hChart: React.FC<{
  data: Timeline24hChartData;
  selectedIndex: number | null;
  onSelectMarker: (index: number) => void;
  language: Language;
}> = ({ data, selectedIndex, onSelectMarker, language }) => {
  const color = useThemeColors();
  const dataColor = useDataColors();
  const styles = useStyles();
  const [boxW, setBoxW] = useState(340);

  const onLayout = (e: LayoutChangeEvent) => {
    setBoxW(Math.max(300, Math.round(e.nativeEvent.layout.width)));
  };

  const W = Math.max(360, boxW);
  const H = 264;
  const L = 34;
  const R = 12;
  const PW = W - L - R;
  const T0 = -6;
  const T1 = 24;
  const X = (tRel: number) => L + ((tRel - T0) / (T1 - T0)) * PW;

  const BAND_Y = 18;
  const CHART_TOP = 42;
  const CHART_H = 78;
  const CHART_BOT = CHART_TOP + CHART_H;
  const CLOUD_Y = 136;
  const MARKER_Y = 224;

  const { samples, markers, axisTicks } = data;
  const sunsetFutureCoords: Array<[number, number]> = [];
  const sunsetPastCoords: Array<[number, number]> = [];
  const sunsetAllCoords: Array<[number, number]> = [];
  const starFutureCoords: Array<[number, number]> = [];
  const starPastCoords: Array<[number, number]> = [];
  const starAllCoords: Array<[number, number]> = [];

  for (const s of samples) {
    const px = Math.round(X(s.tRel) / 2) * 2;
    const pySun = Math.round((CHART_BOT - (s.sunsetScore / 100) * CHART_H) / 2) * 2;
    const pyStar = Math.round((CHART_BOT - (s.starScore / 100) * CHART_H) / 2) * 2;
    sunsetAllCoords.push([px, pySun]);
    starAllCoords.push([px, pyStar]);
    if (s.tRel <= 0.01) {
      sunsetPastCoords.push([px, pySun]);
      starPastCoords.push([px, pyStar]);
    }
    if (s.tRel >= -0.01) {
      sunsetFutureCoords.push([px, pySun]);
      starFutureCoords.push([px, pyStar]);
    }
  }
  const sunsetFutureLine = toSmoothPoints(sunsetFutureCoords);
  const sunsetPastLine = toSmoothPoints(sunsetPastCoords);
  const sunsetAllLine = toSmoothPoints(sunsetAllCoords);
  const starFutureLine = toSmoothPoints(starFutureCoords);
  const starPastLine = toSmoothPoints(starPastCoords);
  const starAllLine = toSmoothPoints(starAllCoords);
  const sunsetAreaD = sunsetAllLine
    ? `M ${X(T0).toFixed(1)} ${CHART_BOT} L ${sunsetAllLine.replace(/ /g, ' L ')} L ${X(T1).toFixed(1)} ${CHART_BOT} Z`
    : '';
  const starAreaD = starAllLine
    ? `M ${X(T0).toFixed(1)} ${CHART_BOT} L ${starAllLine.replace(/ /g, ' L ')} L ${X(T1).toFixed(1)} ${CHART_BOT} Z`
    : '';
  const vertDitherPath = useMemo(
    () => buildVerticalBayerGradientPath(L, CHART_TOP, PW, CHART_H),
    [L, CHART_TOP, PW, CHART_H],
  );
  const cloudColW = Math.max(4, PW / Math.max(1, samples.length) + 0.5);
  const cloudLayerPaths = useMemo(() => ({
    high: buildCloudStripDitherPath(samples, 'high', X, cloudColW, CLOUD_Y, 14),
    mid: buildCloudStripDitherPath(samples, 'mid', X, cloudColW, CLOUD_Y + 19, 14),
    low: buildCloudStripDitherPath(samples, 'low', X, cloudColW, CLOUD_Y + 38, 14),
  }), [samples, PW, cloudColW]);
  const phaseFill = (ph: 'day' | 'dusk' | 'night') =>
    ph === 'day' ? color.accentSoft : ph === 'dusk' ? color.glowSoft : color.panelRaised;

  // 겹치는 이벤트 번호 핀을 좌우로 살짝 벌려 줌
  const spreadOffsets = useMemo(() => {
    const out: number[] = [];
    let prevX = -999;
    let tier = 0;
    for (const m of markers) {
      const mx = X(m.tRel);
      if (mx - prevX < 18) tier = (tier + 1) % 3;
      else tier = 0;
      const dx = tier === 0 ? 0 : tier === 1 ? -11 : 11;
      out.push(dx);
      prevX = mx;
    }
    return out;
  }, [markers, PW]);

  const selectedMarker = markers.find(m => m.index === selectedIndex) ?? null;

  return (
    <View style={styles.tlCard} onLayout={onLayout}>
      <View style={styles.tlLegend}>
        <View style={styles.tlLegItem}>
          <View style={[styles.tlLegSwatch, { backgroundColor: dataColor.sunrise }]} />
          <Text style={styles.tlLegText}>{L3(language, '노을 점수', 'Glow score', '夕焼け')}</Text>
        </View>
        <View style={styles.tlLegItem}>
          <View style={[styles.tlLegSwatch, { backgroundColor: dataColor.stars }]} />
          <Text style={styles.tlLegText}>{L3(language, '별 점수', 'Star score', '星')}</Text>
        </View>
        <View style={styles.tlLegItem}>
          <View style={[styles.tlLegSwatch, { height: 7, backgroundColor: color.textDim }]} />
          <Text style={styles.tlLegText}>{L3(language, '구름 짙기', 'Cloud density', '雲の濃さ')}</Text>
        </View>
        <View style={styles.tlLegItem}>
          <View style={[styles.tlLegSwatch, { backgroundColor: color.textMute }]} />
          <Text style={styles.tlLegText}>{L3(language, '지난 6시간', 'Past 6h', '過去6h')}</Text>
        </View>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <Svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
          <Defs>
            <LinearGradient id="tl-sun-grad" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor={dataColor.sunrise} stopOpacity={0.42} />
              <Stop offset="60%" stopColor={dataColor.sunrise} stopOpacity={0.14} />
              <Stop offset="100%" stopColor={dataColor.sunrise} stopOpacity={0.02} />
            </LinearGradient>
            <LinearGradient id="tl-star-grad" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor={dataColor.stars} stopOpacity={0.38} />
              <Stop offset="60%" stopColor={dataColor.stars} stopOpacity={0.12} />
              <Stop offset="100%" stopColor={dataColor.stars} stopOpacity={0.02} />
            </LinearGradient>
            {starAreaD ? (
              <ClipPath id="tl-star-clip">
                <Path d={starAreaD} />
              </ClipPath>
            ) : null}
            {sunsetAreaD ? (
              <ClipPath id="tl-sun-clip">
                <Path d={sunsetAreaD} />
              </ClipPath>
            ) : null}
          </Defs>
          {/* 낮 · 박명 · 밤 띠 */}
          <SvgText x={L} y={12} fontSize={9.5} fill={color.textMute}>
            {L3(language, '낮 · 밤', 'Day · Night', '昼・夜')}
          </SvgText>
          {samples.slice(0, -1).map((s, i) => (
            <Rect
              key={`ph-${i}`}
              x={X(s.tRel)}
              y={BAND_Y}
              width={cloudColW}
              height={11}
              fill={phaseFill(s.phase)}
            />
          ))}

          {/* 지난 6시간 반투명 음영 + 지금 선 */}
          <Rect x={X(-6)} y={BAND_Y + 13} width={X(0) - X(-6)} height={CHART_BOT - BAND_Y + 46} fill={color.textMute} opacity={0.12} />
          <Line x1={X(0)} x2={X(0)} y1={BAND_Y + 13} y2={MARKER_Y - 12} stroke={color.accent} strokeWidth={1.6} />
          <SvgText x={X(0) + 4} y={CHART_TOP - 3} fontSize={9.5} fill={color.accent} fontWeight="700">
            {L3(language, '지금', 'Now', '今')}
          </SvgText>

          {/* 눈금선 (0, 50, 100) */}
          {[0, 50, 100].map(v => {
            const yy = CHART_BOT - (v / 100) * CHART_H;
            return (
              <G key={`grid-${v}`}>
                <Line x1={L} x2={L + PW} y1={yy} y2={yy} stroke={color.border} strokeWidth={1} />
                <SvgText x={L - 4} y={yy + 3} fontSize={9} fontFamily={mono} fill={color.textMute} textAnchor="end">
                  {v}
                </SvgText>
              </G>
            );
          })}

          {/* 선택된 이벤트 세로 하이라이트 */}
          {selectedMarker && (
            <Rect
              x={X(selectedMarker.tRel) - 8}
              y={CHART_TOP - 4}
              width={16}
              height={MARKER_Y - CHART_TOP - 8}
              fill={dataColor.sunrise}
              opacity={0.18}
            />
          )}

          {/* 별 점수 연속 그라데이션 + 세로 Bayer 디더 + 선 */}
          {starAreaD ? (
            <>
              <Path d={starAreaD} fill="url(#tl-star-grad)" />
              <Path d={vertDitherPath} fill={dataColor.stars} opacity={0.34} clipPath="url(#tl-star-clip)" />
            </>
          ) : null}
          {starPastCoords.length > 1 && (
            <Polyline points={starPastLine} fill="none" stroke={dataColor.stars} strokeWidth={1.6} strokeDasharray="4 2" opacity={0.75} />
          )}
          {starFutureCoords.length > 1 && (
            <Polyline points={starFutureLine} fill="none" stroke={dataColor.stars} strokeWidth={2} />
          )}

          {/* 노을 점수 연속 그라데이션 + 세로 Bayer 디더 + 선 */}
          {sunsetAreaD ? (
            <>
              <Path d={sunsetAreaD} fill="url(#tl-sun-grad)" />
              <Path d={vertDitherPath} fill={dataColor.sunrise} opacity={0.38} clipPath="url(#tl-sun-clip)" />
            </>
          ) : null}
          {sunsetPastCoords.length > 1 && (
            <Polyline points={sunsetPastLine} fill="none" stroke={dataColor.sunrise} strokeWidth={1.6} strokeDasharray="4 2" opacity={0.75} />
          )}
          {sunsetFutureCoords.length > 1 && (
            <Polyline points={sunsetFutureLine} fill="none" stroke={dataColor.sunrise} strokeWidth={2} />
          )}

          {/* 최고 노을 점 숫자 라벨 */}
          {data.peakLabel && data.peakTRel != null && data.peakScore != null && (
            <SvgText
              x={X(data.peakTRel)}
              y={Math.max(CHART_TOP + 10, CHART_BOT - (data.peakScore / 100) * CHART_H - 6)}
              fontSize={9.5}
              fontFamily={mono}
              fill={dataColor.sunrise}
              textAnchor="middle"
              fontWeight="700"
            >
              {data.peakLabel}
            </SvgText>
          )}

          {/* 구름 층별 짙기 2px Bayer 디더 히트맵 (높은 · 중간 · 낮은) */}
          <SvgText x={L} y={CLOUD_Y - 5} fontSize={9.5} fill={color.textMute}>
            {L3(language, '구름 층별 짙기 (과거 포함)', 'Cloud density by altitude', '層別の雲の濃さ')}
          </SvgText>
          {(
            [
              { label: L3(language, '높은', 'High', '高'), key: 'high' as const, row: 0 },
              { label: L3(language, '중간', 'Mid', '中'), key: 'mid' as const, row: 1 },
              { label: L3(language, '낮은', 'Low', '低'), key: 'low' as const, row: 2 },
            ]
          ).map(layer => {
            const yy = CLOUD_Y + layer.row * 19;
            const ditherD = cloudLayerPaths[layer.key];
            return (
              <G key={layer.key}>
                <SvgText x={L - 4} y={yy + 11} fontSize={9.5} fill={color.textMute} textAnchor="end">
                  {layer.label}
                </SvgText>
                <Rect x={L} y={yy} width={PW} height={14} fill={color.cloud} opacity={0.08} />
                {ditherD ? <Path d={ditherD} fill={color.cloud} opacity={0.82} /> : null}
              </G>
            );
          })}

          {/* 이벤트 번호 마커 */}
          {markers.map((m, idx) => {
            const mx = X(m.tRel);
            const dx = spreadOffsets[idx] ?? 0;
            const active = selectedIndex === m.index;
            return (
              <G key={m.event.id} onPress={() => onSelectMarker(m.index)}>
                <Line
                  x1={mx}
                  x2={mx}
                  y1={BAND_Y + 13}
                  y2={MARKER_Y - 12}
                  stroke={dataColor.sunrise}
                  strokeWidth={active ? 1.5 : 1}
                  strokeDasharray="3 3"
                  opacity={active ? 0.9 : 0.45}
                />
                {dx !== 0 && (
                  <Line x1={mx} y1={MARKER_Y - 12} x2={mx + dx} y2={MARKER_Y - 8} stroke={dataColor.sunrise} strokeWidth={1} opacity={0.6} />
                )}
                <Rect
                  x={mx + dx - (active ? 10 : 8.5)}
                  y={MARKER_Y - (active ? 10 : 8.5)}
                  width={active ? 20 : 17}
                  height={active ? 20 : 17}
                  fill={active ? color.accent : dataColor.sunrise}
                />
                <SvgText x={mx + dx} y={MARKER_Y + 3.5} fontSize={9.5} fontFamily={mono} fontWeight="700" fill="#FFFFFF" textAnchor="middle">
                  {m.index}
                </SvgText>
              </G>
            );
          })}

          {/* 하단 시간 축 눈금 */}
          {axisTicks.map((tk, i) => (
            <SvgText
              key={`ax-${i}`}
              x={X(tk.tRel)}
              y={H - 8}
              fontSize={9.5}
              fontFamily={mono}
              fill={tk.tRel === 0 ? color.accent : color.textMute}
              textAnchor={i === 0 ? 'start' : i === axisTicks.length - 1 ? 'end' : 'middle'}
            >
              {tk.label}
            </SvgText>
          ))}
        </Svg>
      </ScrollView>
      <ChamferBorder cut={5} strokeWidth={1.5} color={color.borderStrong} />
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  trendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: space.sm,
    backgroundColor: color.fill,
    borderRadius: 0,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  trendText: { ...type.body, fontSize: 12, color: color.textDim, flexShrink: 1 },
  trendBold: { fontFamily: mono, fontWeight: '700', color: color.text },
  trendRight: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  goBtn: {
    backgroundColor: color.accentSoft,
    borderRadius: radius.pill,
    paddingHorizontal: 10,
    paddingVertical: 4,
    minHeight: 28,
    justifyContent: 'center',
  },
  goBtnText: { fontSize: 11, fontWeight: '700' },

  scoresRow: { flexDirection: 'row', gap: space.sm },
  scoreCard: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    backgroundColor: color.fill,
    borderRadius: 0,
    padding: space.sm + 2,
  },
  scoreTextCol: { flex: 1, minWidth: 0, gap: 1 },
  scoreTitle: { fontSize: 11, color: color.textMute },
  scoreVal: { fontFamily: mono, fontSize: 20, fontWeight: '700', color: color.text, lineHeight: 24 },
  scoreUnit: { fontSize: 11, fontWeight: '400', color: color.textMute },
  scoreSub: { fontSize: 11, color: color.textDim },

  moonStack: { gap: 6 },
  mchip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 2,
    backgroundColor: color.fill,
    borderRadius: 0,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
  },
  mchipText: { flex: 1, minWidth: 0, gap: 2 },
  mchipTitle: { ...type.bodyStrong, fontSize: 13, color: color.text },
  mchipSub: { fontSize: 12, color: color.textDim },

  gaugesWrap: { gap: space.sm },
  gaugeCard: {
    backgroundColor: color.fill,
    borderRadius: 0,
    paddingHorizontal: space.md,
    paddingVertical: space.sm + 2,
    gap: 6,
  },
  gaugeTopRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  gaugeNameCol: { width: 68 },
  gaugeName: { fontSize: 12, fontWeight: '700', color: color.text },
  gaugeSub: { fontSize: 11, color: color.textMute },
  gaugeTrackCol: { flex: 1, minWidth: 0, gap: 3 },
  gaugeValRow: { alignItems: 'flex-end' },
  gaugeValText: { fontFamily: mono, fontSize: 11, fontWeight: '700', color: color.text },
  barRow: { flexDirection: 'row', height: 10, borderRadius: 0, position: 'relative', overflow: 'visible', gap: 1.5 },
  barSeg: { height: 10, opacity: 0.72 },
  pinMarker: {
    position: 'absolute',
    top: -4,
    width: 4,
    height: 18,
    borderRadius: 0,
    borderWidth: 1.5,
    marginLeft: -2,
  },
  tickRow: { flexDirection: 'row', justifyContent: 'space-between' },
  tickText: { fontFamily: mono, fontSize: 10, color: color.textMute },
  gaugeRead: { fontSize: 12, color: color.textDim, lineHeight: 17 },

  tlCard: {
    backgroundColor: color.fill,
    borderRadius: 0,
    padding: space.sm,
    gap: space.xs,
  },
  tlLegend: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingHorizontal: 4 },
  tlLegItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  tlLegSwatch: { width: 12, height: 3, borderRadius: 0 },
  tlLegText: { fontSize: 11, color: color.textDim },
}));
