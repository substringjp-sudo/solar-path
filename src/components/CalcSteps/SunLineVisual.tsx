/**
 * SunLineVisual.tsx — 해 방향 빛 통로 옆모습 도해: 현재 태양의 실제 고도와 방위에 맞춰
 * 낮(직달·산란·그림자) / 노을·여명(구름 틈 통과 및 밑면 붉힘) / 밤(지평선 아래 · 별빛/도시광 반사)
 * 상호작용을 시각화하고 설명합니다.
 */
import React from 'react';
import { Text, View } from 'react-native';
import Svg, { Circle, ClipPath, Defs, Ellipse, G, Line, LinearGradient, Path, RadialGradient, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { L3, type Language as Lang } from '../../utils/ui/i18n';
import { mono } from '../../theme/tokens';
import { makeStyles } from '../../theme/useTheme';
import { sunLineGap, type SkyMap } from '../../utils/learn/calcSteps';
import { osc, useSvgClock, wrap } from '../LearnScreen/useSvgClock';

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
] as const;

const SUNLINE_DITHER = (() => {
  const w = 320, h = 118, c = 2;
  let d = '';
  for (let y = 0; y < h; y += c) {
    const r = (y / c) & 3;
    for (let x = 0; x < w; x += c) {
      if ((BAYER4[r][(x / c) & 3] + 0.5) / 16 < 0.18) d += `M${x} ${y}h${c}v${c}h${-c}z`;
    }
  }
  return d;
})();

const W = 320;
const H = 118;
const X0 = 24;
const X1 = 296;
const GY = 92;
const CY = 54;

/** 관측자(왼쪽)→해 방위(오른쪽) 단면에서 실제 태양 고도(°)에 맞춘 위치 */
function sunPositionOnStrip(altDeg: number): { x: number; y: number; mode: 'day' | 'twilight' | 'night' } {
  if (altDeg >= 12) {
    const frac = Math.max(0, Math.min(1, (altDeg - 12) / 78));
    // 12°(오른쪽 중하단) → 90°(관측자 머리 위)로 부드러운 천구 호
    const angle = (12 + frac * 78) * (Math.PI / 180);
    const x = X0 + 266 * Math.cos(angle);
    const y = 42 - 26 * Math.sin((frac * Math.PI) / 2);
    return { x, y, mode: 'day' };
  }
  if (altDeg >= -6) {
    const frac = (altDeg + 6) / 18; // 0 at -6°, 1 at +12°
    return { x: 294, y: GY + 3 - frac * 48, mode: 'twilight' };
  }
  const below = Math.min(13, (-altDeg - 6) * 0.28);
  return { x: 292, y: Math.min(H - 9, GY + 8 + below), mode: 'night' };
}

function interactionExplanation(
  mode: 'day' | 'twilight' | 'night',
  altDeg: number,
  avgCover: number,
  gap: { fromKm: number; toKm: number } | null,
  hasNearThick: boolean,
  lang: Lang,
): string {
  const altStr = `${altDeg >= 0 ? '+' : ''}${Math.round(altDeg)}°`;
  if (mode === 'day') {
    if (avgCover < 0.25) {
      return L3(
        lang,
        `현재 해가 고도 ${altStr}에 높이 떠 있어 햇빛이 구름 방해 없이 지면까지 직달광으로 곧바로 닿습니다.`,
        `With the sun high at ${altStr}, direct sunlight reaches the ground almost unobstructed by clouds.`,
        `太陽高度 ${altStr} と高く、雲に遮られず直射日光が地上まで届いています。`,
      );
    }
    if (avgCover < 0.65) {
      return L3(
        lang,
        `현재 해가 고도 ${altStr}에 있어 구름 틈으로는 직달광이 내려오고, 두꺼운 구름 윗면은 밝게 산란되며 아래에는 그림자가 집니다.`,
        `At ${altStr}, sunbeams pass through gaps to the ground while thicker clouds scatter light brightly on top and cast shadows below.`,
        `高度 ${altStr} の太陽光が雲間から地上に届き、厚い雲の上面は明るく散乱して下に影を落とします。`,
      );
    }
    return L3(
      lang,
      `현재 해가 고도 ${altStr}에 있지만 두꺼운 구름층이 직사광을 막고 상층에서 고르게 산란시켜 은은한 확산광만 지면에 닿습니다.`,
      `Even with the sun at ${altStr}, thick clouds block direct rays and scatter light into soft diffuse daylight.`,
      `太陽高度は ${altStr} ですが厚い雲が直射光を遮り、上空で拡散された柔らかな光だけが地上に届きます。`,
    );
  }
  if (mode === 'night') {
    if (avgCover < 0.25) {
      return L3(
        lang,
        `현재 해가 지평선 아래 ${Math.abs(Math.round(altDeg))}°에 있어 햇빛은 닿지 않으며, 구름이 적어 별빛이 곧바로 내려옵니다.`,
        `The sun is ${Math.abs(Math.round(altDeg))}° below the horizon with no sunlight; thin clouds leave a clear sky for starlight.`,
        `太陽は地平線下 ${Math.abs(Math.round(altDeg))}° にあり陽光は届きません。雲が少なく星明かりが通りやすい状態です。`,
      );
    }
    return L3(
      lang,
      `현재 해가 지평선 아래 ${Math.abs(Math.round(altDeg))}°에 있어 햇빛은 없고, 구름층이 별빛을 가리는 대신 도시 불빛이 구름 밑면에 은은히 반사됩니다.`,
      `The sun is ${Math.abs(Math.round(altDeg))}° below the horizon; clouds obscure stars while softly reflecting city glow from below.`,
      `太陽は地平線下 ${Math.abs(Math.round(altDeg))}° で陽光はなく、雲が星を隠す一方、街明かりが雲底に反射します。`,
    );
  }
  if (gap && hasNearThick) {
    return L3(
      lang,
      `해가 고도 ${altStr}로 낮아 해 쪽 ${gap.fromKm}–${gap.toKm} km 구름 틈을 통과한 붉은 빛이 가까운 구름 밑면을 비춥니다.`,
      `With the sun low at ${altStr}, warm light slips through the ${gap.fromKm}–${gap.toKm} km gap to illuminate nearby cloud bases.`,
      `太陽高度 ${altStr} の低い光が ${gap.fromKm}〜${gap.toKm} km の雲間を抜け、近くの雲底を赤く照らします。`,
    );
  }
  if (avgCover < 0.25) {
    return L3(
      lang,
      `해가 고도 ${altStr}로 낮아 대기를 길게 지난 주황빛이 지평선을 물들이지만, 구름이 적어 붉게 번질 면적은 작습니다.`,
      `Low sunlight at ${altStr} warms the horizon, though sparse clouds leave little canvas for broad sunset color.`,
      `高度 ${altStr} の低い光が地平線を染めますが、雲が少ないため赤く広がる範囲は控えめです。`,
    );
  }
  return L3(
    lang,
    `해가 고도 ${altStr}로 낮지만 해 쪽 먼 구름이 빛을 먼저 가로막아 가까운 구름 밑면까지 붉은 빛이 닿기 어렵습니다.`,
    `At ${altStr}, distant clouds toward the sun intercept low rays before they can light the undersides of nearer clouds.`,
    `高度 ${altStr} ですが太陽側の遠方の雲が光を先に遮り、近くの雲底まで赤みが届きにくい状態です。`,
  );
}

export const SunLineStrip: React.FC<{ map: SkyMap; language: Lang }> = ({ map, language }) => {
  const t = useSvgClock(24);
  const styles = useStyles();
  const line = map.sunLine ?? [];
  const altDeg = map.sunAltDeg ?? 0;
  const sun = sunPositionOnStrip(altDeg);
  const colStart = X0 + 26;
  const colEnd = X1 - 14;
  const xAt = (idx: number) =>
    line.length <= 1 ? (colStart + colEnd) / 2 : colStart + (idx / (line.length - 1)) * (colEnd - colStart);
  const xByKm = (km: number) => {
    const idx = line.findIndex(p => Math.abs(p.distKm - km) < 1e-3);
    return idx >= 0 ? xAt(idx) : X0 + (km / Math.max(1, map.maxKm)) * (X1 - X0);
  };
  const pitch = line.length > 1 ? (colEnd - colStart) / (line.length - 1) : 48;
  const gap = sunLineGap(line);
  const nearThick = line.find(p => p.cover >= 0.6);
  const avgCover = line.length ? line.reduce((s, p) => s + p.cover, 0) / line.length : 0;

  const rayFlow = wrap(t * 22, 14);
  const sunGlow = osc(t, 3.2, 12, 16);
  const pulseOp = osc(t, 3.2, 0.58, 0.94);

  const skyStops = sun.mode === 'day'
    ? ['#0C2548', '#1D4E89', '#3B82C4']
    : sun.mode === 'night'
      ? ['#050914', '#0B1328', '#131D36']
      : ['#0F172A', '#262845', '#7C3F2C'];

  const dirBadge = `${map.sunDirLabel ? `${map.sunDirLabel} ` : ''}${Math.round(map.sunAzDeg)}° · ${L3(language, '고도', 'Alt', '高度')} ${altDeg >= 0 ? '+' : ''}${Math.round(altDeg)}°`;
  const badgeW = Math.min(176, Math.max(124, [...dirBadge].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? 8.5 : 5.4), 0) + 12));
  const badgeX = sun.x < badgeW + 24 ? W - badgeW - 6 : 6;
  const explain = interactionExplanation(sun.mode, altDeg, avgCover, gap, !!nearThick, language);
  const aria = L3(language, '해 방향 빛과 구름 단면', 'Cross-section of sunlight and clouds toward the sun', '太陽方向の光と雲の断面図');

  return (
    <View style={{ gap: 4 }}>
      <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} accessibilityLabel={aria} style={{ borderRadius: 0 }}>
        <Defs>
          <ClipPath id="sc-sunline-clip"><Rect x={0} y={0} width={W} height={H} /></ClipPath>
          <LinearGradient id="sc-sunline-sky" x1="0" y1="0" x2="1" y2="0.85">
            <Stop offset="0%" stopColor={skyStops[0]} />
            <Stop offset="62%" stopColor={skyStops[1]} />
            <Stop offset="100%" stopColor={skyStops[2]} />
          </LinearGradient>
          <RadialGradient id="sc-sunline-sun" cx="50%" cy="50%" r="50%">
            <Stop offset="0%" stopColor="#FEF08A" stopOpacity={0.95} />
            <Stop offset="50%" stopColor={sun.mode === 'day' ? '#FDE047' : '#F97316'} stopOpacity={0.45} />
            <Stop offset="100%" stopColor="#F97316" stopOpacity={0} />
          </RadialGradient>
        </Defs>
        <G clipPath="url(#sc-sunline-clip)">
          <Rect x={0} y={0} width={W} height={H} fill="url(#sc-sunline-sky)" />

          {/* 밤 별 점 (구름이 적은 구간 위에서 선명) */}
          {sun.mode === 'night' && line.map((p, idx) => (
            <G key={`st-${p.distKm}`} opacity={Math.max(0.12, 0.9 - p.cover * 0.78)}>
              <Rect x={xAt(idx) - 8} y={18 + (idx % 2) * 8} width={2} height={2} fill="#E2E8F0" />
              <Rect x={xAt(idx) + 9} y={24 - (idx % 2) * 6} width={1.5} height={1.5} fill="#CBD5E1" />
            </G>
          ))}

          {/* 낮: 실제 태양 위치에서 각 거리 구름·지면으로 향하는 광선 + 그림자 */}
          {sun.mode === 'day' && line.map((p, idx) => {
            const cxp = xAt(idx);
            const blocked = p.cover >= 0.55;
            const endY = blocked ? CY - 9 : GY - 2;
            return (
              <G key={`ray-${p.distKm}`}>
                <Line
                  x1={sun.x}
                  y1={sun.y}
                  x2={cxp}
                  y2={endY}
                  stroke="#FDE68A"
                  strokeWidth={blocked ? 1.15 : 1.5}
                  strokeDasharray="4 4"
                  strokeDashoffset={-rayFlow}
                  opacity={blocked ? 0.5 : 0.8}
                />
                {blocked ? (
                  <Rect x={cxp - pitch * 0.34} y={CY + 3} width={pitch * 0.68} height={GY - CY - 3} fill="#020617" opacity={0.24 * p.cover} />
                ) : (
                  <Ellipse cx={cxp} cy={GY - 1} rx={pitch * 0.24} ry={2.2} fill="#FDE68A" opacity={0.42} />
                )}
              </G>
            );
          })}

          {/* 노을/여명: 틈이 있으면 낮은 붉은 빛이 가까운 구름 밑면 도달 */}
          {sun.mode === 'twilight' && gap && nearThick && (
            <Line
              x1={sun.x}
              y1={Math.min(GY - 2, sun.y)}
              x2={xByKm(nearThick.distKm)}
              y2={CY + 2}
              stroke="#FB923C"
              strokeWidth={1.8}
              strokeDasharray="5 4"
              strokeDashoffset={rayFlow}
            />
          )}

          {/* 구름 띠 (거리 구간별 균등 배치) */}
          {line.map((p, idx) => {
            const cxp = xAt(idx);
            const hw = Math.min(24, pitch * 0.42);
            const sc = 0.55 + 0.5 * p.cover;
            const op = p.cover < 0.04 ? 0 : Math.min(0.92, 0.14 + 0.78 * p.cover);
            const dx = osc(t, 7 + (idx % 3), -1.3, 1.3, idx * 0.9);
            const litBase = sun.mode === 'twilight' && !!(gap && nearThick && Math.abs(p.distKm - nearThick.distKm) < 1e-3);
            const litTop = sun.mode === 'day' && p.cover >= 0.35;
            const cityBounce = sun.mode === 'night' && p.cover >= 0.4;
            if (op === 0) return null;
            return (
              <G key={p.distKm} transform={`translate(${dx}, 0)`}>
                <Path
                  d={`M ${cxp - hw} ${CY + 1} C ${cxp - hw} ${CY - 2 - 6 * sc} ${cxp - hw * 0.45} ${CY - 6 - 8 * sc} ${cxp - hw * 0.15} ${CY - 4 - 5 * sc} C ${cxp + hw * 0.1} ${CY - 10 - 8 * sc} ${cxp + hw * 0.55} ${CY - 8 - 6 * sc} ${cxp + hw * 0.72} ${CY - 4 - 3 * sc} C ${cxp + hw * 1.05} ${CY - 3 - 2 * sc} ${cxp + hw} ${CY + 1} ${cxp + hw * 0.9} ${CY + 2} L ${cxp - hw * 0.9} ${CY + 2} Z`}
                  fill={sun.mode === 'night' ? '#64748B' : '#E2E8F0'}
                  opacity={op}
                />
                {litTop && <Ellipse cx={cxp} cy={CY - 7.5 * sc} rx={hw * 0.7} ry={2.1} fill="#FEF9C3" opacity={0.82} />}
                {litBase && <Ellipse cx={cxp} cy={CY + 2.5} rx={hw * 0.8} ry={2.4} fill="#F97316" opacity={pulseOp} />}
                {cityBounce && <Ellipse cx={cxp} cy={CY + 2.5} rx={hw * 0.65} ry={1.8} fill="#F59E0B" opacity={0.3} />}
              </G>
            );
          })}

          {sun.mode === 'twilight' && gap && nearThick && (
            <Rect
              x={xByKm(gap.fromKm) - pitch * 0.44}
              y={CY - 18}
              width={xByKm(gap.toKm) - xByKm(gap.fromKm) + pitch * 0.88}
              height={23}
              rx={2}
              fill="none"
              stroke="#4ADE80"
              strokeWidth={1.1}
              strokeDasharray="3 2"
              opacity={pulseOp}
            />
          )}

          {/* 지평선 / 지면 */}
          <Path d={`M 0 ${GY} Q 80 ${GY - 3} 170 ${GY - 1} Q 250 ${GY + 2} ${W} ${GY - 2} L ${W} ${H} L 0 ${H} Z`} fill="#141E30" />
          <Line x1={0} y1={GY} x2={W} y2={GY} stroke="rgba(148,163,184,0.28)" strokeWidth={0.8} strokeDasharray="3 3" />

          {/* 태양 (낮/노을: 빛나는 해, 밤: 지평선 아래 점선 원) */}
          {sun.mode === 'night' ? (
            <Circle cx={sun.x} cy={sun.y} r={4.5} fill="none" stroke="#94A3B8" strokeWidth={1.2} strokeDasharray="2 2" opacity={0.78} />
          ) : (
            <>
              <Circle cx={sun.x} cy={sun.y} r={sunGlow} fill="url(#sc-sunline-sun)" />
              <Circle cx={sun.x} cy={sun.y} r={5} fill="#FDE047" />
            </>
          )}

          {/* 관측자 · 거리 눈금 · 방위/고도 배지 */}
          <Circle cx={X0} cy={GY - 2} r={3} fill="#38BDF8" />
          <Rect x={badgeX} y={5} width={badgeW} height={14} fill="#090F1D" opacity={0.8} />
          <SvgText x={badgeX + 5} y={15} fill="#FDE68A" fontSize={8.5} fontFamily={mono}>{dirBadge}</SvgText>
          <SvgText x={X0} y={H - 5} fill="#94A3B8" fontSize={8} fontFamily={mono} textAnchor="middle">{L3(language, '나', 'You', '自分')}</SvgText>
          {line.map((p, idx) => (
            <SvgText key={`lbl-${p.distKm}`} x={xAt(idx)} y={H - 5} fill="#778699" fontSize={7.5} fontFamily={mono} textAnchor="middle">
              {idx === line.length - 1 ? `${p.distKm}km` : `${p.distKm}`}
            </SvgText>
          ))}
          <Path d={SUNLINE_DITHER} fill="#020617" opacity={0.18} />
        </G>
      </Svg>
      <Text style={styles.hint}>{explain}</Text>
    </View>
  );
};

const useStyles = makeStyles((color) => ({
  hint: { fontSize: 11.5, lineHeight: 17, color: color.textDim },
}));
