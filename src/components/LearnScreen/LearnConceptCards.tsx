/**
 * LearnConceptCards.tsx — 원리 구역(④) 하단의 **원리 학습 5종 탭 · ? 용어 칩 4종 · 오늘의 하늘 공부**.
 *
 * 현재 관측지·시각의 기온/이슬점/구름/바람/달 수치가 있으면 그 값을 그림과 설명에 그대로 반영합니다.
 */
import React, { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  G,
  Line,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Stop,
  Text as SvgText,
} from 'react-native-svg';
import { L3, type Language } from '../../utils/ui/i18n';
import { mono, radius, space, type } from '../../theme/tokens';
import { makeStyles, useDataColors, useThemeColors } from '../../theme/useTheme';
import { PressScale } from '../ui';
import { ChamferBorder } from '../glass/ChamferBorder';
import { osc, useSvgClock, wrap } from './useSvgClock';

/** 2px 격자 기반 Bayer 4×4 디더 오버레이 — 원리·용어 도해에 픽셀 계기판 질감을 입힙니다. */
const CONCEPT_BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

const conceptDitherCache = new Map<string, string>();
function getConceptDitherPath(vw: number, vh: number, cell = 2): string {
  const key = `${vw}x${vh}_${cell}`;
  const hit = conceptDitherCache.get(key);
  if (hit) return hit;
  const cols = Math.ceil(vw / cell);
  const rows = Math.ceil(vh / cell);
  let d = '';
  for (let r = 0; r < rows; r++) {
    for (let q = 0; q < cols; q++) {
      const th = (CONCEPT_BAYER4[r & 3][q & 3] + 0.5) / 16;
      const u = (r / rows) * 0.45 + 0.12;
      if (th < u) d += `M${q * cell} ${r * cell}h${cell}v${cell}h${-cell}z`;
    }
  }
  conceptDitherCache.set(key, d);
  return d;
}

const ConceptBayerDither: React.FC<{ vw: number; vh: number }> = ({ vw, vh }) => (
  <Path d={getConceptDitherPath(vw, vh, 2)} fill="#020617" opacity={0.18} />
);

export interface ConceptContext {
  lowPct?: number | null;
  midPct?: number | null;
  highPct?: number | null;
  windLowKmh?: number | null;
  windHighKmh?: number | null;
  t2mC?: number | null;
  td2mC?: number | null;
  visKm?: number | null;
  moonPct?: number | null;
  sunDeltaLabel?: string | null;
}

type TabKey = 'cloud' | 'path' | 'horizon' | 'fog' | 'moon';
type TermKey = 'vis' | 'dew' | 'layers' | 'twilight';

export const LearnConceptCards: React.FC<{
  language: Language;
  ctx?: ConceptContext;
}> = ({ language, ctx }) => {
  const color = useThemeColors();
  const dataColor = useDataColors();
  const styles = useStyles();
  const t = useSvgClock(24);

  const [tab, setTab] = useState<TabKey>('cloud');
  const [term, setTerm] = useState<TermKey | null>(null);

  const tabs: Array<{ k: TabKey; label: string }> = [
    { k: 'cloud', label: L3(language, '구름 높이·운형', 'Cloud height', '雲の高さ') },
    { k: 'path', label: L3(language, '해 쪽 빛 통로', 'Light path', '光の通路') },
    { k: 'horizon', label: L3(language, '지평선·산능선', 'Horizon & ridge', '地平線・稜線') },
    { k: 'fog', label: L3(language, '안개·습도', 'Fog & dew', '霧・湿度') },
    { k: 'moon', label: L3(language, '달·광해·경계', 'Moon & dark', '月・光害') },
  ];

  const terms: Array<{ k: TermKey; label: string }> = [
    { k: 'vis', label: L3(language, '? 시정', '? Visibility', '? 視程') },
    { k: 'dew', label: L3(language, '? 이슬점', '? Dew point', '? 露点') },
    { k: 'layers', label: L3(language, '? 층별 구름', '? Cloud layers', '? 層別の雲') },
    { k: 'twilight', label: L3(language, '? 박명', '? Twilight', '? 薄明') },
  ];

  const t2m = ctx?.t2mC;
  const td2m = ctx?.td2mC;
  const spread = t2m != null && td2m != null ? t2m - td2m : null;

  const renderLessonSvg = () => {
    switch (tab) {
      case 'cloud': {
        const highSpeed = Math.max(4, Math.min(18, (ctx?.windHighKmh ?? 45) * 0.18));
        const midSpeed = 4.2;
        const lowSpeed = Math.max(2.2, Math.min(11, (ctx?.windLowKmh ?? 18) * 0.22));
        const dxHigh = wrap(t * highSpeed, 136) - 68;
        const dxMid = wrap(t * midSpeed, 136) - 68;
        const dxLow = wrap(t * lowSpeed, 136) - 68;
        const dashShift = -wrap(t * 16, 24);
        const rows = [
          {
            y: 26,
            text: L3(language, `9 km 권운 Ci ${ctx?.highPct != null ? `${Math.round(ctx.highPct)}%` : ''}`, `9 km Cirrus ${ctx?.highPct != null ? `${Math.round(ctx.highPct)}%` : ''}`, `9 km 巻雲`),
            wind: ctx?.windHighKmh != null ? `${Math.round(ctx.windHighKmh)} km/h →` : '',
          },
          {
            y: 68,
            text: L3(language, `5 km 고층운 As ${ctx?.midPct != null ? `${Math.round(ctx.midPct)}%` : ''}`, `5 km Altostratus ${ctx?.midPct != null ? `${Math.round(ctx.midPct)}%` : ''}`, `5 km 高層雲`),
            wind: '',
          },
          {
            y: 110,
            text: L3(language, `1.5 km 층적운 Sc ${ctx?.lowPct != null ? `${Math.round(ctx.lowPct)}%` : ''}`, `1.5 km Stratocumulus ${ctx?.lowPct != null ? `${Math.round(ctx.lowPct)}%` : ''}`, `1.5 km 層積雲`),
            wind: ctx?.windLowKmh != null ? `${Math.round(ctx.windLowKmh)} km/h →` : '',
          },
        ];

        return (
          <View style={styles.panelBody}>
            <Svg width="100%" height={138} viewBox="0 0 320 138">
              <Defs>
                <ClipPath id="lc-cloud-card-clip">
                  <Rect width={320} height={138} rx={8} />
                </ClipPath>
                <ClipPath id="lc-cloud-zone-clip">
                  <Rect x={8} y={4} width={134} height={130} rx={6} />
                </ClipPath>
                <LinearGradient id="lc-cloud-sky" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor="#1B2A4A" stopOpacity={0.22} />
                  <Stop offset="55%" stopColor="#64748B" stopOpacity={0.12} />
                  <Stop offset="100%" stopColor="#F59E0B" stopOpacity={0.14} />
                </LinearGradient>
                <LinearGradient id="lc-cloud-cirrus" x1="0" y1="0" x2="1" y2="0">
                  <Stop offset="0%" stopColor="#FDE68A" stopOpacity={0.15} />
                  <Stop offset="45%" stopColor="#FED7AA" stopOpacity={0.82} />
                  <Stop offset="100%" stopColor="#FB923C" stopOpacity={0.2} />
                </LinearGradient>
                <LinearGradient id="lc-cloud-mid" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor={color.cloud} stopOpacity={0.85} />
                  <Stop offset="100%" stopColor={color.textDim} stopOpacity={0.42} />
                </LinearGradient>
                <LinearGradient id="lc-cloud-low" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor={color.cloud} stopOpacity={0.95} />
                  <Stop offset="68%" stopColor={color.cloud} stopOpacity={0.78} />
                  <Stop offset="100%" stopColor={color.textMute} stopOpacity={0.62} />
                </LinearGradient>
              </Defs>

              <G clipPath="url(#lc-cloud-card-clip)">
                <Rect width={320} height={138} fill={color.panel} />
                <Rect width={320} height={138} fill="url(#lc-cloud-sky)" />

                {/* 고도 구분 점선 */}
                <Line x1={10} x2={310} y1={46} y2={46} stroke={color.borderStrong} strokeWidth={0.8} strokeDasharray="3 4" opacity={0.45} />
                <Line x1={10} x2={310} y1={88} y2={88} stroke={color.borderStrong} strokeWidth={0.8} strokeDasharray="3 4" opacity={0.45} />

                {/* 좌측 구름 영역: 바람에 따라 순환 이동 */}
                <G clipPath="url(#lc-cloud-zone-clip)">
                  {/* 9 km 권운 (깃털 같은 얼음 결정 꼬리 + 바람결) */}
                  {[-136, 0, 136].map((rep) => (
                    <G key={`ci-${rep}`} transform={`translate(${dxHigh + rep}, 0)`}>
                      <Path
                        d="M 16 26 Q 42 18 70 23 Q 94 26 118 20 Q 102 28 74 28 Q 45 27 16 26 Z"
                        fill="url(#lc-cloud-cirrus)"
                      />
                      <Path
                        d="M 28 19 Q 56 12 86 17 M 48 31 Q 78 33 108 27"
                        fill="none"
                        stroke="#FDBA74"
                        strokeWidth={1.3}
                        strokeLinecap="round"
                        opacity={0.72}
                      />
                    </G>
                  ))}
                  <Line
                    x1={12}
                    x2={136}
                    y1={35}
                    y2={35}
                    stroke={color.textMute}
                    strokeWidth={0.9}
                    strokeDasharray="6 6"
                    strokeDashoffset={dashShift}
                    opacity={0.45}
                  />

                  {/* 5 km 고층운 (넓고 평평한 층상 베일) */}
                  {[-136, 0, 136].map((rep) => (
                    <G key={`as-${rep}`} transform={`translate(${dxMid + rep}, 0)`}>
                      <Path
                        d="M 12 72 C 20 62 38 60 56 63 C 70 56 92 57 104 64 C 118 63 130 67 132 74 C 110 77 36 77 12 72 Z"
                        fill="url(#lc-cloud-mid)"
                      />
                      <Line x1={22} x2={122} y1={73} y2={73} stroke={color.textDim} strokeWidth={1.1} opacity={0.35} />
                    </G>
                  ))}

                  {/* 1.5 km 층적운 (두껍고 입체감 있는 뭉게구름 띠) */}
                  {[-136, 0, 136].map((rep) => (
                    <G key={`sc-${rep}`} transform={`translate(${dxLow + rep}, 0)`}>
                      <Path
                        d="M 14 118 C 12 108 22 100 34 103 C 42 92 64 91 74 101 C 86 94 104 97 110 106 C 122 105 130 111 128 118 Z"
                        fill="url(#lc-cloud-low)"
                      />
                      <Path
                        d="M 20 117 Q 72 121 124 117"
                        fill="none"
                        stroke={color.textDim}
                        strokeWidth={1.8}
                        strokeLinecap="round"
                        opacity={0.45}
                      />
                    </G>
                  ))}
                </G>

                {rows.map((row, idx) => (
                  <React.Fragment key={idx}>
                    <SvgText x={152} y={row.y + 4} fontSize={10.5} fontWeight="700" fill={color.text}>
                      {row.text}
                    </SvgText>
                    {!!row.wind && (
                      <SvgText x={310} y={row.y + 18} fontSize={9} fontFamily={mono} fill={color.textMute} textAnchor="end">
                        {row.wind}
                      </SvgText>
                    )}
                  </React.Fragment>
                ))}
              </G>
              <ConceptBayerDither vw={320} vh={138} />
            </Svg>
            <Text style={styles.cap}>
              {L3(language,
                '높은 구름은 얼음 결정이라 얇게 붉어지고, 낮·중간 구름은 두꺼워 햇빛을 가립니다. 바람이 빠를수록 길게 늘어납니다.',
                'High ice clouds catch soft color while thicker low/mid decks block direct light. Stronger winds stretch clouds into bands.',
                '上層の氷晶雲は薄く染まり、低・中層雲は厚く光を遮ります。風が強いほど雲は長く伸びます。')}
            </Text>
          </View>
        );
      }

      case 'path': {
        const swayX = osc(t, 7.5, -2.5, 2.5);
        const sunPulse = osc(t, 3.2, 0.88, 1.15);
        const rayDash = wrap(t * 26, 18);
        const redBaseOp = osc(t, 3.2, 0.68, 0.96);
        const youPulse = osc(t, 2.6, 5.5, 9.5);
        const youOp = osc(t, 2.6, 0.55, 0.12);

        return (
          <View style={styles.panelBody}>
            <Svg width="100%" height={138} viewBox="0 0 320 138">
              <Defs>
                <ClipPath id="lc-path-clip">
                  <Rect width={320} height={138} rx={8} />
                </ClipPath>
                <LinearGradient id="lc-path-sky" x1="0" y1="0" x2="1" y2="1">
                  <Stop offset="0%" stopColor="#1E293B" stopOpacity={0.28} />
                  <Stop offset="55%" stopColor="#7C2D12" stopOpacity={0.18} />
                  <Stop offset="100%" stopColor="#F97316" stopOpacity={0.28} />
                </LinearGradient>
                <RadialGradient id="lc-path-sun" cx="50%" cy="50%" r="50%">
                  <Stop offset="0%" stopColor="#FEF08A" stopOpacity={0.95} />
                  <Stop offset="40%" stopColor="#FB923C" stopOpacity={0.5} />
                  <Stop offset="100%" stopColor="#EF4444" stopOpacity={0} />
                </RadialGradient>
                <LinearGradient id="lc-path-beam" x1="1" y1="0.8" x2="0.1" y2="0.2">
                  <Stop offset="0%" stopColor="#FDBA74" stopOpacity={0.42} />
                  <Stop offset="65%" stopColor="#FB7185" stopOpacity={0.24} />
                  <Stop offset="100%" stopColor="#EF4444" stopOpacity={0.08} />
                </LinearGradient>
                <LinearGradient id="lc-path-cloud" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor={color.cloud} stopOpacity={0.92} />
                  <Stop offset="100%" stopColor={color.textDim} stopOpacity={0.62} />
                </LinearGradient>
                <LinearGradient id="lc-path-redbase" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor={dataColor.qEpic} stopOpacity={0.95} />
                  <Stop offset="100%" stopColor="#FB923C" stopOpacity={0.2} />
                </LinearGradient>
              </Defs>

              <G clipPath="url(#lc-path-clip)">
                <Rect width={320} height={138} fill={color.panel} />
                <Rect width={320} height={138} fill="url(#lc-path-sky)" />

                {/* 붉은 노을 빛 원뿔(구름 틈 통과) */}
                <Path
                  d="M 296 92 L 136 62 L 62 66 L 296 97 Z"
                  fill="url(#lc-path-beam)"
                  opacity={redBaseOp}
                />
                <Line
                  x1={296}
                  y1={92}
                  x2={98}
                  y2={64}
                  stroke={dataColor.sunrise}
                  strokeWidth={1.8}
                  strokeDasharray="6 6"
                  strokeDashoffset={rayDash}
                />
                <Line
                  x1={296}
                  y1={95}
                  x2={68}
                  y2={67}
                  stroke={dataColor.qEpic}
                  strokeWidth={1.6}
                  strokeDasharray="5 7"
                  strokeDashoffset={rayDash * 0.9}
                  opacity={0.85}
                />

                {/* 머리 위 구름층 + 틈새 + 먼 구름층 */}
                <G transform={`translate(${swayX}, 0)`}>
                  <Path
                    d="M 10 58 C 8 44 26 36 44 41 C 54 28 84 26 98 39 C 114 31 136 35 146 45 C 158 46 164 53 160 61 C 138 66 44 68 10 58 Z"
                    fill="url(#lc-path-cloud)"
                  />
                  {/* 구름 밑면이 붉게 물드는 영역 */}
                  <Path
                    d="M 48 62 Q 86 73 128 63 Q 88 67 48 62 Z"
                    fill="url(#lc-path-redbase)"
                    opacity={redBaseOp}
                  />
                  <Path
                    d="M 236 55 C 236 43 252 36 268 41 C 280 32 302 35 312 46 L 314 58 C 286 63 254 62 236 55 Z"
                    fill="url(#lc-path-cloud)"
                    opacity={0.85}
                  />
                </G>

                {/* 구름 틈 표시 */}
                <Line x1={174} y1={42} x2={224} y2={42} stroke={color.success} strokeWidth={1.8} strokeDasharray="3 2" />
                <Line x1={174} y1={38} x2={174} y2={46} stroke={color.success} strokeWidth={1.6} />
                <Line x1={224} y1={38} x2={224} y2={46} stroke={color.success} strokeWidth={1.6} />

                {/* 낮은 해 + 맥동하는 코로나 광휘 */}
                <Circle cx={300} cy={92} r={24 * sunPulse} fill="url(#lc-path-sun)" />
                <Circle cx={300} cy={92} r={8.2} fill={color.sun} />

                {/* 지평선 / 완만한 지형 + 관측자 */}
                <Path
                  d="M 0 116 Q 62 110 128 115 Q 214 120 320 112 L 320 138 L 0 138 Z"
                  fill={color.textMute}
                  opacity={0.34}
                />
                <Circle cx={28} cy={111} r={youPulse} fill="none" stroke={color.accent} strokeWidth={1.2} opacity={youOp} />
                <Circle cx={28} cy={111} r={3.8} fill={color.text} />

                <SvgText x={28} y={131} fontSize={9.5} fontFamily={mono} fill={color.textDim} textAnchor="middle">
                  {L3(language, '나', 'You', '自分')}
                </SvgText>
                <SvgText x={199} y={33} fontSize={9.5} fill={color.success} textAnchor="middle" fontWeight="700">
                  {L3(language, '구름 틈', 'Gap', '切れ間')}
                </SvgText>
                <SvgText x={88} y={88} fontSize={9.5} fill={dataColor.qEpic} textAnchor="middle" fontWeight="700">
                  {L3(language, '밑면이 붉게', 'Red base', '雲底が赤く')}
                </SvgText>
              </G>
              <ConceptBayerDither vw={320} vh={138} />
            </Svg>
            <Text style={styles.cap}>
              {L3(language,
                '낮은 해가 멀리서 비출 때 150~300km 밖에 틈이 열려 있어야 내 머리 위 구름 밑면까지 붉은빛이 닿습니다.',
                'At low sun angles, a clear opening 150–300 km away lets red light strike cloud bases above you. Without a gap, clouds look flat grey.',
                '低い太陽の光が150〜300km先の切れ間を抜けると頭上の雲底が赤く染まります。隙間がないと灰色のままです。')}
            </Text>
          </View>
        );
      }

      case 'horizon': {
        const sunGlowR = osc(t, 3.6, 20, 26);
        const sunGlowOp = osc(t, 3.6, 0.55, 0.9);
        const star1 = osc(t, 2.8, 0.25, 0.85, 0.3);
        const star2 = osc(t, 3.4, 0.2, 0.75, 1.9);
        const star3 = osc(t, 2.4, 0.3, 0.8, 3.7);

        return (
          <View style={styles.panelBody}>
            <Svg width="100%" height={138} viewBox="0 0 320 138">
              <Defs>
                <ClipPath id="lc-hor-clip">
                  <Rect width={320} height={138} rx={8} />
                </ClipPath>
                <LinearGradient id="lc-hor-sky" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor="#0F172A" />
                  <Stop offset="48%" stopColor="#3B2F63" />
                  <Stop offset="80%" stopColor="#C26A5A" />
                  <Stop offset="100%" stopColor="#F59E0B" />
                </LinearGradient>
                <RadialGradient id="lc-hor-sun" cx="50%" cy="50%" r="50%">
                  <Stop offset="0%" stopColor="#FEF3C7" stopOpacity={0.95} />
                  <Stop offset="42%" stopColor="#FBBF24" stopOpacity={0.55} />
                  <Stop offset="100%" stopColor="#F97316" stopOpacity={0} />
                </RadialGradient>
                <LinearGradient id="lc-hor-mtn-far" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor="#312E4F" stopOpacity={0.85} />
                  <Stop offset="100%" stopColor="#1E2538" stopOpacity={0.95} />
                </LinearGradient>
                <LinearGradient id="lc-hor-mtn-near" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor="#111827" />
                  <Stop offset="100%" stopColor="#090D16" />
                </LinearGradient>
              </Defs>

              <G clipPath="url(#lc-hor-clip)">
                <Rect width={320} height={138} fill="url(#lc-hor-sky)" />

                {/* 상단 여명 별 */}
                <Circle cx={38} cy={20} r={1.2} fill="#E2E8F0" opacity={star1} />
                <Circle cx={96} cy={14} r={1.0} fill="#F8FAFC" opacity={star2} />
                <Circle cx={278} cy={22} r={1.3} fill="#E2E8F0" opacity={star3} />

                {/* 원경 산능선 */}
                <Path
                  d="M 0 138 L 0 92 Q 36 74 68 82 Q 108 58 144 74 Q 186 52 224 72 Q 272 56 320 82 L 320 138 Z"
                  fill="url(#lc-hor-mtn-far)"
                />

                {/* 해 궤적 호 + 평평한 수평선 기준 점선 해 */}
                <Path
                  d="M 148 34 Q 190 72 228 122"
                  fill="none"
                  stroke="#FDE68A"
                  strokeWidth={1.1}
                  strokeDasharray="2 3"
                  opacity={0.55}
                />

                {/* 실제 능선 기준 해 + 광휘 */}
                <Circle cx={176} cy={64} r={sunGlowR} fill="url(#lc-hor-sun)" opacity={sunGlowOp} />
                <Circle cx={176} cy={64} r={9} fill="#FDE68A" />

                {/* 근경 산능선 실루엣 */}
                <Path
                  d="M 0 138 L 0 108 L 28 96 L 56 104 L 88 80 L 118 93 L 148 75 L 176 66 L 208 86 L 242 74 L 278 93 L 320 99 L 320 138 Z"
                  fill="url(#lc-hor-mtn-near)"
                />
                <Path
                  d="M 0 108 L 28 96 L 56 104 L 88 80 L 118 93 L 148 75 L 176 66 L 208 86 L 242 74 L 278 93 L 320 99"
                  fill="none"
                  stroke="#F59E0B"
                  strokeWidth={0.9}
                  opacity={0.35}
                />

                {/* 평평한 0° 수평선 & 가려진 해 */}
                <Line x1={0} x2={320} y1={116} y2={116} stroke="#FFFFFF" strokeDasharray="4 3" opacity={0.7} />
                <Circle cx={222} cy={116} r={9} fill="none" stroke="#FFFFFF" strokeWidth={1.2} strokeDasharray="3 2" opacity={0.9} />

                <SvgText x={8} y={111} fontSize={9} fill="#E2E8F0">
                  {L3(language, '평평한 수평선', 'Flat horizon', '平坦な地平線')}
                </SvgText>
                <SvgText x={192} y={54} fontSize={9.5} fill="#FEF3C7" fontWeight="700">
                  {L3(language, '실제 능선 기준 해', 'Sun on ridge', '稜線の太陽')}
                </SvgText>
              </G>
              <ConceptBayerDither vw={320} vh={138} />
            </Svg>
            <Text style={styles.cap}>
              {L3(language,
                `실제 산능선이 해를 가리면 일몰은 앞당겨지고 일출은 늦어집니다.${ctx?.sunDeltaLabel ? ` (${ctx.sunDeltaLabel})` : ''}`,
                `Terrain ridges hide low sunlight—making sunset earlier and sunrise later.${ctx?.sunDeltaLabel ? ` (${ctx.sunDeltaLabel})` : ''}`,
                `実際の山の稜線が太陽を遮ると日没は早まり、日の出は遅くなります。${ctx?.sunDeltaLabel ? `(${ctx.sunDeltaLabel})` : ''}`)}
            </Text>
          </View>
        );
      }

      case 'fog': {
        const xTemp = t2m != null ? 180 + Math.min(90, Math.max(-70, (t2m - 10) * 5)) : 208;
        const xDewRaw = td2m != null ? 180 + Math.min(90, Math.max(-70, (td2m - 10) * 5)) : 186;
        const xDew = Math.min(xTemp - 8, xDewRaw);
        const fogStrength = spread != null ? Math.max(0.28, Math.min(0.95, 1 - (spread - 1) / 8)) : 0.65;
        const mistShiftA = wrap(t * 14, 160) - 80;
        const mistShiftB = -wrap(t * 10, 160) + 80;
        const dewHalo = osc(t, 2.5, 9, 14);
        const dewHaloOp = osc(t, 2.5, 0.45, 0.12);

        return (
          <View style={styles.panelBody}>
            <Svg width="100%" height={106} viewBox="0 0 320 106">
              <Defs>
                <ClipPath id="lc-fog-clip">
                  <Rect width={320} height={106} rx={8} />
                </ClipPath>
                <LinearGradient id="lc-fog-bg" x1="0" y1="0" x2="1" y2="1">
                  <Stop offset="0%" stopColor={color.accent} stopOpacity={0.14} />
                  <Stop offset="60%" stopColor={color.panel} stopOpacity={0} />
                  <Stop offset="100%" stopColor={color.danger} stopOpacity={0.1} />
                </LinearGradient>
                <LinearGradient id="lc-fog-bar" x1="0" y1="0" x2="1" y2="0">
                  <Stop offset="0%" stopColor={color.accent} stopOpacity={0.55} />
                  <Stop offset="55%" stopColor={color.borderStrong} stopOpacity={0.85} />
                  <Stop offset="100%" stopColor={color.danger} stopOpacity={0.55} />
                </LinearGradient>
                <LinearGradient id="lc-fog-mist" x1="0" y1="0" x2="1" y2="0">
                  <Stop offset="0%" stopColor={color.cloud} stopOpacity={0} />
                  <Stop offset="50%" stopColor={color.cloud} stopOpacity={0.34 * fogStrength} />
                  <Stop offset="100%" stopColor={color.cloud} stopOpacity={0} />
                </LinearGradient>
              </Defs>

              <G clipPath="url(#lc-fog-clip)">
                <Rect width={320} height={106} fill={color.panel} />
                <Rect width={320} height={106} fill="url(#lc-fog-bg)" />

                {/* 흐르는 안개 띠 */}
                {[-160, 0, 160].map((rep) => (
                  <G key={`mist-${rep}`} transform={`translate(${mistShiftA + rep}, 0)`}>
                    <Path d="M 10 38 Q 60 30 110 38 Q 160 46 210 38 L 210 46 Q 160 54 110 46 Q 60 38 10 46 Z" fill="url(#lc-fog-mist)" />
                  </G>
                ))}
                {[-160, 0, 160].map((rep) => (
                  <G key={`mist2-${rep}`} transform={`translate(${mistShiftB + rep}, 0)`}>
                    <Path d="M 40 58 Q 95 50 150 58 Q 205 66 260 58 L 260 66 Q 205 74 150 66 Q 95 58 40 66 Z" fill="url(#lc-fog-mist)" />
                  </G>
                ))}

                {/* 온도-이슬점 눈금 바 + 간격 하이라이트 */}
                <Rect x={28} y={44} width={264} height={8} rx={4} fill="url(#lc-fog-bar)" />
                <Line x1={xDew} x2={xTemp} y1={48} y2={48} stroke={color.warning} strokeWidth={3} opacity={0.85} />

                {/* 이슬점 결로 펄스 + 마커 */}
                <Circle cx={xDew} cy={48} r={dewHalo} fill="none" stroke={color.accent} strokeWidth={1.3} opacity={dewHaloOp} />
                <Circle cx={xDew} cy={48} r={7.5} fill={color.accent} />
                <Circle cx={xDew - 2.2} cy={45.5} r={2} fill="#FFFFFF" opacity={0.75} />

                {/* 기온 마커 */}
                <Circle cx={xTemp} cy={48} r={7.5} fill={color.danger} />
                <Circle cx={xTemp - 2.2} cy={45.5} r={2} fill="#FFFFFF" opacity={0.65} />

                <SvgText x={xTemp} y={30} fontSize={10} fontFamily={mono} fill={color.text} textAnchor="middle">
                  {t2m != null ? `${L3(language, '기온', 'Temp', '気温')} ${t2m.toFixed(1)}` : L3(language, '기온', 'Temp', '気温')}
                </SvgText>
                <SvgText x={xDew} y={73} fontSize={10} fontFamily={mono} fill={color.textDim} textAnchor="middle">
                  {td2m != null ? `${L3(language, '이슬점', 'Dew', '露点')} ${td2m.toFixed(1)}` : L3(language, '이슬점', 'Dew', '露点')}
                </SvgText>
                <SvgText x={160} y={96} fontSize={10} fill={color.textDim} textAnchor="middle">
                  {L3(language, '차이 2°C 아래 → 안개 · 렌즈 결로 위험', 'Spread < 2°C → Fog & lens condensation', '差2°C以下 → 霧・レンズ結露に注意')}
                </SvgText>
              </G>
              <ConceptBayerDither vw={320} vh={138} />
            </Svg>
            <Text style={styles.cap}>
              {spread != null
                ? L3(language,
                  `현재 차이 ${spread.toFixed(1)}°C. 두 점 거리가 좁을수록 먼 풍경이 뿌옇고 야간 렌즈에 이슬이 맺히기 쉽습니다.`,
                  `Current spread ${spread.toFixed(1)}°C. Closer points mean haze and fast lens condensation at night.`,
                  `現在の差は${spread.toFixed(1)}°C。差が小さいほど遠くが霞み、夜間にレンズが結露しやすくなります。`)
                : L3(language,
                  '기온과 이슬점이 가까울수록 공기 중 물방울이 응결해 시정이 떨어지고 렌즈가 서립니다.',
                  'When air temperature nears dew point, moisture condenses—reducing clarity and fogging optics.',
                  '気温が露点に近づくほど水滴が凝結し、視界が悪くなってレンズも曇りやすくなります。')}
            </Text>
          </View>
        );
      }

      case 'moon':
      default: {
        const moonGlow = osc(t, 4.0, 27, 32);
        const moonGlowOp = osc(t, 4.0, 0.35, 0.6);
        const activeBarOp = osc(t, 2.2, 0.72, 1.0);
        const starPositions = [
          [22, 16, 1.1, 0.2],
          [82, 20, 1.3, 1.4],
          [124, 14, 0.9, 2.5],
          [168, 18, 1.2, 0.8],
          [214, 15, 1.0, 3.2],
          [244, 24, 1.2, 1.9],
          [304, 18, 1.1, 2.9],
          [94, 78, 0.9, 0.6],
        ] as const;

        return (
          <View style={styles.panelBody}>
            <Svg width="100%" height={112} viewBox="0 0 320 112">
              <Defs>
                <ClipPath id="lc-moon-clip">
                  <Rect width={320} height={112} rx={8} />
                </ClipPath>
                <LinearGradient id="lc-moon-sky" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0%" stopColor="#0B1120" stopOpacity={0.42} />
                  <Stop offset="100%" stopColor="#1E293B" stopOpacity={0.2} />
                </LinearGradient>
                <RadialGradient id="lc-moon-halo" cx="50%" cy="50%" r="50%">
                  <Stop offset="0%" stopColor={color.sun} stopOpacity={0.45} />
                  <Stop offset="100%" stopColor={color.sun} stopOpacity={0} />
                </RadialGradient>
                <RadialGradient id="lc-moon-dome" cx="50%" cy="100%" r="75%">
                  <Stop offset="0%" stopColor="#FB923C" stopOpacity={0.34} />
                  <Stop offset="55%" stopColor="#F59E0B" stopOpacity={0.14} />
                  <Stop offset="100%" stopColor="#F59E0B" stopOpacity={0} />
                </RadialGradient>
                <RadialGradient id="lc-moon-earth" cx="35%" cy="35%" r="65%">
                  <Stop offset="0%" stopColor="#263554" />
                  <Stop offset="100%" stopColor="#0F172A" />
                </RadialGradient>
              </Defs>

              <G clipPath="url(#lc-moon-clip)">
                <Rect width={320} height={112} fill={color.panel} />
                <Rect width={320} height={112} fill="url(#lc-moon-sky)" />

                {/* 반짝이는 밤하늘 별 */}
                {starPositions.map(([sx, sy, sr, ph], idx) => (
                  <Circle
                    key={idx}
                    cx={sx}
                    cy={sy}
                    r={sr}
                    fill="#E2E8F0"
                    opacity={osc(t, 2.6 + (idx % 3) * 0.6, 0.25, 0.9, ph)}
                  />
                ))}

                {/* 왼쪽: 달무리 + 크레이터 음영 + 초승달/위상 */}
                <Circle cx={48} cy={46} r={moonGlow} fill="url(#lc-moon-halo)" opacity={moonGlowOp} />
                <Circle cx={48} cy={46} r={21} fill={color.borderStrong} />
                <Circle cx={41} cy={40} r={3.5} fill={color.textMute} opacity={0.28} />
                <Circle cx={53} cy={53} r={2.6} fill={color.textMute} opacity={0.24} />
                <Path d="M48 25 A21 21 0 0 1 48 67 A15 21 0 0 1 48 25 Z" fill={color.sun} />
                <SvgText x={48} y={84} fontSize={9.5} fill={color.textDim} textAnchor="middle">
                  {ctx?.moonPct != null ? `${L3(language, '달', 'Moon', '月')} ${ctx.moonPct}%` : L3(language, '달빛', 'Moon', '月')}
                </SvgText>

                {/* 중앙: 도시 광해 돔 + Bortle 척도 막대 */}
                <Ellipse cx={173} cy={60} rx={72} ry={28} fill="url(#lc-moon-dome)" />
                {Array.from({ length: 9 }, (_, i) => (
                  <Rect
                    key={i}
                    x={102 + i * 16}
                    y={i === 6 ? 35 : 38}
                    width={13}
                    height={i === 6 ? 17 : 14}
                    rx={3}
                    fill={i < 3 ? '#2c68cc' : i < 6 ? '#f0b93a' : '#ff7a63'}
                    opacity={i === 6 ? activeBarOp : 0.48}
                  />
                ))}
                <SvgText x={172} y={70} fontSize={9.5} fill={color.textDim} textAnchor="middle">
                  {L3(language, '도심 광해 Bortle 척도', 'Bortle light pollution', '光害レベル')}
                </SvgText>

                {/* 오른쪽: 대기 테두리가 있는 낮·밤 경계 지구 */}
                <Circle cx={274} cy={48} r={25.5} fill="none" stroke="#93C5FD" strokeWidth={1.2} opacity={0.45} />
                <Circle cx={274} cy={48} r={24} fill="url(#lc-moon-earth)" />
                <Path d="M274 24 A24 24 0 0 0 274 72 A10 24 0 0 1 274 24 Z" fill="#DBEAFE" opacity={0.92} />
                <SvgText x={274} y={88} fontSize={9.5} fill={color.textDim} textAnchor="middle">
                  {L3(language, '낮·밤 경계', 'Terminator', '昼夜境界')}
                </SvgText>
              </G>
              <ConceptBayerDither vw={320} vh={138} />
            </Svg>
            <Text style={styles.cap}>
              {L3(language,
                '밝은 달과 도시 불빛, 해 진 뒤 남아있는 박명은 배경 하늘을 밝혀 어두운 별과 은하수를 가립니다.',
                'Moonlight, urban glow, and shallow twilight brighten sky background, washing out faint Milky Way stars.',
                '明るい月、街明かり、残る薄明は背景空を明るくし、淡い星や天の川を見えにくくします。')}
            </Text>
          </View>
        );
      }
    }
  };

  const renderTermCard = (k: TermKey) => {
    let title = '';
    let svgEl: React.ReactNode = null;
    if (k === 'vis') {
      title = ctx?.visKm != null
        ? L3(language, `시정 ${ctx.visKm.toFixed(1)} km: 먼 산 능선이 보이는 거리`, `Visibility ${ctx.visKm.toFixed(1)} km: clarity range`, `視程 ${ctx.visKm.toFixed(1)} km`)
        : L3(language, '시정: 수평 방향으로 사물을 구분하는 거리', 'Visibility: horizontal transparency', '視程: 遠くが見える距離');
      const visDrift = osc(t, 6.0, -4, 4);
      svgEl = (
        <Svg width="100%" height={68} viewBox="0 0 300 68">
          <Defs>
            <ClipPath id="lc-term-vis-clip">
              <Rect width={300} height={68} rx={6} />
            </ClipPath>
            <LinearGradient id="lc-term-vis-bg" x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0%" stopColor={color.accent} stopOpacity={0.12} />
              <Stop offset="100%" stopColor={color.cloud} stopOpacity={0.28} />
            </LinearGradient>
          </Defs>
          <G clipPath="url(#lc-term-vis-clip)">
            <Rect width={300} height={68} fill={color.panel} />
            <Rect width={300} height={68} fill="url(#lc-term-vis-bg)" />
            <Path d="M 10 52 L 32 32 L 48 39 L 64 26 L 88 52 Z" fill={color.textDim} opacity={0.72} />
            <Path d="M 110 52 L 134 28 L 154 36 L 172 22 L 196 52 Z" fill={color.textDim} opacity={0.44} />
            <Path d="M 212 52 L 238 24 L 258 32 L 274 20 L 294 52 Z" fill={color.textDim} opacity={0.22} />
            <Path
              d={`M ${120 + visDrift} 42 Q 180 35 240 42 Q 275 46 300 41 L 300 50 Q 240 53 180 48 Q 140 46 ${120 + visDrift} 42 Z`}
              fill={color.cloud}
              opacity={0.3}
            />
            {([[48, '10km'], [152, '20km'], [254, '40km']] as const).map(([px, lb]) => (
              <SvgText key={lb} x={px} y={63} fontSize={9} fontFamily={mono} fill={color.textDim} textAnchor="middle">{lb}</SvgText>
            ))}
          </G>
          <ConceptBayerDither vw={300} vh={68} />
        </Svg>
      );
    } else if (k === 'dew') {
      title = L3(language, '기온과 이슬점이 가까울수록 안개 · 결로에 가까움', 'Closer temp and dew point means fog/dew risk', '気温と露点が近いほど霧や結露になりやすい');
      const termDewPulse = osc(t, 2.4, 8, 12.5);
      const termDewOp = osc(t, 2.4, 0.45, 0.12);
      svgEl = (
        <Svg width="100%" height={66} viewBox="0 0 300 66">
          <Defs>
            <ClipPath id="lc-term-dew-clip">
              <Rect width={300} height={66} rx={6} />
            </ClipPath>
            <LinearGradient id="lc-term-dew-bar" x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0%" stopColor={color.accent} stopOpacity={0.55} />
              <Stop offset="60%" stopColor={color.borderStrong} stopOpacity={0.85} />
              <Stop offset="100%" stopColor={color.danger} stopOpacity={0.55} />
            </LinearGradient>
          </Defs>
          <G clipPath="url(#lc-term-dew-clip)">
            <Rect width={300} height={66} fill={color.panel} />
            <Rect x={24} y={31} width={252} height={6} rx={3} fill="url(#lc-term-dew-bar)" />
            <Circle cx={166} cy={34} r={termDewPulse} fill="none" stroke={color.accent} strokeWidth={1.2} opacity={termDewOp} />
            <Circle cx={196} cy={34} r={6.5} fill={color.danger} />
            <Circle cx={166} cy={34} r={6.5} fill={color.accent} />
            <SvgText x={196} y={19} fontSize={9.5} fontFamily={mono} fill={color.text} textAnchor="middle">
              {t2m != null ? `${t2m.toFixed(1)}°` : L3(language, '기온', 'Temp', '気温')}
            </SvgText>
            <SvgText x={166} y={56} fontSize={9.5} fontFamily={mono} fill={color.textDim} textAnchor="middle">
              {td2m != null ? `${td2m.toFixed(1)}°` : L3(language, '이슬점', 'Dew', '露点')}
            </SvgText>
          </G>
          <ConceptBayerDither vw={300} vh={68} />
        </Svg>
      );
    } else if (k === 'layers') {
      title = L3(language, '높이마다 구름의 광학적 역할이 다름', 'Different altitudes play different optical roles', '高度ごとに雲の光学的な役割が異なる');
      const drift1 = osc(t, 5.2, -2, 2);
      const drift2 = osc(t, 6.4, -1.5, 1.5, 1.4);
      const drift3 = osc(t, 7.6, -1.5, 1.5, 2.8);
      svgEl = (
        <Svg width="100%" height={68} viewBox="0 0 300 68">
          <Defs>
            <ClipPath id="lc-term-layers-clip">
              <Rect width={300} height={68} rx={6} />
            </ClipPath>
          </Defs>
          <G clipPath="url(#lc-term-layers-clip)">
            <Rect width={300} height={68} fill={color.panel} />
            <G transform={`translate(${drift1}, 0)`}>
              <Path d="M 10 15 Q 20 11 32 13 Q 38 14 42 12 Q 34 17 20 17 Z" fill="#FDBA74" opacity={0.85} />
            </G>
            <G transform={`translate(${drift2}, 0)`}>
              <Path d="M 10 36 C 14 31 28 31 38 34 C 42 36 38 38 12 38 Z" fill={color.cloud} opacity={0.68} />
            </G>
            <G transform={`translate(${drift3}, 0)`}>
              <Path d="M 10 58 C 10 53 16 50 22 52 C 25 48 33 48 36 52 C 40 52 42 55 40 58 Z" fill={color.cloud} opacity={0.92} />
            </G>
            <SvgText x={48} y={18.5} fontSize={10} fill={color.text}>
              {L3(language, '높은 구름: 얇아서 붉게 물듦', 'High: thin screen for red glow', '高層: 薄く赤く染まりやすい')}
            </SvgText>
            <SvgText x={48} y={38.5} fontSize={10} fill={color.text}>
              {L3(language, '중간 구름: 두꺼우면 빛 차단', 'Mid: blocks sunlight when dense', '中層: 厚いと太陽光を遮断')}
            </SvgText>
            <SvgText x={48} y={58.5} fontSize={10} fill={color.text}>
              {L3(language, '낮은 구름: 지평선 자체를 가림', 'Low: hides low horizon & Sun', '下層: 地平線そのものを隠す')}
            </SvgText>
          </G>
          <ConceptBayerDither vw={300} vh={68} />
        </Svg>
      );
    } else {
      title = L3(language, '해 진 뒤 어두워지는 박명 3단계', '3 twilight stages after sunset', '日没後に暗くなる薄明の3段階');
      const twStars = [
        [152, 17, 0.9, 0.4],
        [218, 16, 1.1, 1.2],
        [244, 29, 1.3, 2.0],
        [268, 15, 1.0, 2.9],
        [279, 27, 1.2, 0.7],
      ] as const;
      svgEl = (
        <Svg width="100%" height={68} viewBox="0 0 300 68">
          <Defs>
            <ClipPath id="lc-term-tw-clip">
              <Rect width={300} height={68} rx={6} />
            </ClipPath>
            <LinearGradient id="lc-term-tw-grad" x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0%" stopColor="#D9776C" />
              <Stop offset="34%" stopColor="#8B5A8E" />
              <Stop offset="66%" stopColor="#3B3A72" />
              <Stop offset="100%" stopColor="#111736" />
            </LinearGradient>
          </Defs>
          <G clipPath="url(#lc-term-tw-clip)">
            <Rect width={300} height={68} fill={color.panel} />
            <Rect x={10} y={10} width={280} height={28} rx={5} fill="url(#lc-term-tw-grad)" />
            <Line x1={103} y1={10} x2={103} y2={38} stroke="#FFFFFF" strokeWidth={0.8} opacity={0.28} />
            <Line x1={196} y1={10} x2={196} y2={38} stroke="#FFFFFF" strokeWidth={0.8} opacity={0.28} />
            {twStars.map(([sx, sy, sr, ph], idx) => (
              <Circle
                key={idx}
                cx={sx}
                cy={sy}
                r={sr}
                fill="#FFFFFF"
                opacity={osc(t, 2.5 + idx * 0.3, 0.25, 0.95, ph)}
              />
            ))}
            {[
              { x: 56, t: L3(language, '시민 −6°', 'Civil -6°', '市民 -6°') },
              { x: 150, t: L3(language, '항해 −12°', 'Nautical -12°', '航海 -12°') },
              { x: 243, t: L3(language, '천문 −18°', 'Astro -18°', '天文 -18°') },
            ].map(p => (
              <SvgText key={p.t} x={p.x} y={28} fontSize={9.5} fontFamily={mono} fill="#FFFFFF" textAnchor="middle">
                {p.t}
              </SvgText>
            ))}
            <SvgText x={150} y={56} fontSize={9.5} fill={color.textDim} textAnchor="middle">
              {L3(language, '−6° 아래 밝은 별 · −18° 아래 은하수', 'Stars below -6° · Milky Way below -18°', '-6°以下で星・-18°以下で天の川')}
            </SvgText>
          </G>
          <ConceptBayerDither vw={300} vh={68} />
        </Svg>
      );
    }
    return (
      <View style={styles.glCard}>
        <ChamferBorder strokeWidth={2} color={color.borderStrong} fill={color.fill} />
        <Text style={styles.glTitle}>{title}</Text>
        {svgEl}
      </View>
    );
  };

  // 오늘의 하늘 공부 문구: 실시간 이슬점 차이 or 구름 분포 기반
  const studyHeadline = spread != null && spread <= 2.5
    ? L3(language, '습도가 높고 이슬점이 가까울 때 주의점', 'Watching humidity & dew spread today', '湿度が高く露点が近い時の注意点')
    : L3(language, '습도가 높으면 노을이 탁한 이유', 'Why high humidity washes out sunset color', '湿度が高いと夕焼けが濁る理由');
  const studyBody = spread != null && spread <= 2.5
    ? L3(language,
      `현재 기온-이슬점 차이가 ${spread.toFixed(1)}°C로 좁습니다. 물방울이 빛을 흩뜨려 붉은빛이 약해지고 렌즈 결로가 생기기 쉬워 렌즈 히터·융을 챙기는 편이 좋습니다.`,
      `Temp–dew spread is only ${spread.toFixed(1)}°C right now, meaning hazy scattering and quick lens condensation—pack a lens cloth or warmer.`,
      `現在気温と露点の差が${spread.toFixed(1)}°Cと狭く、光の散乱やレンズの結露が起きやすいためレンズ拭きがあると安心です。`)
    : L3(language,
      '공기 중 습기가 많아지면 물방울이 빛을 사방으로 흩뜨려 붉은빛이 멀리 직진하지 못합니다. 기온과 이슬점 차이가 2°C 아래로 좁아지면 먼 풍경이 급격히 뿌옇게 보입니다.',
      'Moist air scatters sunlight evenly before red wavelengths can travel far across the horizon. When temperature approaches dew point (< 2°C spread), distance hazes over fast.',
      '空気が湿るほど水滴が光を四方へ散らし赤い光が遠くへ届きにくくなります。気温と露点の差が2°C以下になると遠景が急に霞みます。');

  return (
    <View style={styles.wrap}>
      {/* 원리 학습 5종 탭 */}
      <View style={styles.block}>
        <Text style={styles.secLabel}>{L3(language, '원리 학습 · 탭', 'Principles · Tap', '仕組み学習・タップ')}</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pillRow}>
          {tabs.map(tItem => {
            const on = tab === tItem.k;
            return (
              <PressScale
                key={tItem.k}
                style={styles.tabPill}
                onPress={() => setTab(tItem.k)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
              >
                <ChamferBorder
                  strokeWidth={2}
                  color={on ? color.onAccent : color.borderStrong}
                  fill={on ? color.success : color.fill}
                />
                <Text style={[styles.tabPillText, on && { color: color.onAccent }]}>{tItem.label}</Text>
              </PressScale>
            );
          })}
        </ScrollView>
        <View style={styles.panel}>
          <ChamferBorder strokeWidth={2} color={color.borderStrong} fill={color.fill} />
          {renderLessonSvg()}
        </View>
      </View>

      {/* 용어 4종 칩 */}
      <View style={styles.block}>
        <Text style={styles.secLabel}>{L3(language, '용어 · 탭', 'Glossary · Tap', '用語・タップ')}</Text>
        <View style={styles.termWrap}>
          {terms.map(tm => {
            const on = term === tm.k;
            return (
              <PressScale
                key={tm.k}
                style={styles.termChip}
                onPress={() => setTerm(on ? null : tm.k)}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
              >
                <ChamferBorder
                  strokeWidth={2}
                  color={on ? color.onAccent : color.borderStrong}
                  fill={on ? color.success : color.fill}
                />
                <Text style={[styles.termText, { color: on ? color.onAccent : color.success }]}>{tm.label}</Text>
              </PressScale>
            );
          })}
        </View>
        {term && renderTermCard(term)}
      </View>

      {/* 오늘의 하늘 공부 */}
      <View style={styles.studyBox}>
        <ChamferBorder strokeWidth={2} color={color.borderStrong} fill={color.fill} />
        <Text style={[styles.studyKicker, { color: color.success }]}>
          {L3(language, '오늘의 하늘 공부', "Today's sky note", '今日の空メモ')}
        </Text>
        <Text style={styles.studyTitle}>{studyHeadline}</Text>
        <Text style={styles.studyBody}>{studyBody}</Text>
      </View>
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  wrap: { gap: space.md, marginTop: space.xs },
  block: { gap: space.xs + 2 },
  secLabel: { fontSize: 12, fontWeight: '700', color: color.textMute, letterSpacing: 0.4 },
  pillRow: { gap: 6, paddingVertical: 2 },
  tabPill: {
    backgroundColor: 'transparent',
    borderRadius: 0,
    paddingHorizontal: 12,
    paddingVertical: 6,
    minHeight: 32,
    justifyContent: 'center',
  },
  tabPillText: { fontSize: 12, fontWeight: '700', color: color.textDim },
  panel: { backgroundColor: 'transparent', borderRadius: 0, padding: space.md },
  panelBody: { gap: space.sm },
  cap: { fontSize: 12, color: color.textDim, lineHeight: 18 },
  linkBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space.sm,
    borderRadius: radius.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: color.panel,
  },
  linkText: { flex: 1, fontSize: 12, color: color.text },
  goPill: { backgroundColor: color.fill, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  goText: { fontSize: 11, fontWeight: '700' },

  termWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  termChip: { borderRadius: 0, paddingHorizontal: 12, paddingVertical: 5, minHeight: 32, justifyContent: 'center' },
  termText: { fontSize: 12, fontWeight: '700' },
  glCard: { backgroundColor: 'transparent', borderRadius: 0, padding: space.md, gap: space.xs },
  glTitle: { ...type.bodyStrong, fontSize: 13, color: color.text },

  studyBox: {
    borderRadius: 0,
    backgroundColor: 'transparent',
    padding: space.md,
    gap: 4,
  },
  studyKicker: { fontSize: 11, fontWeight: '700' },
  studyTitle: { ...type.bodyStrong, fontSize: 14, color: color.text },
  studyBody: { ...type.body, color: color.textDim, lineHeight: 19 },
}));
