/**
 * SunsetShutterGlyph.tsx — 촬영 버튼 **자체**의 노을 모양(78×78).
 *
 * 원형 링·안쪽 원 대신: 테두리 링이 아래에서 열려 호가 되고, 그 안에 아래 모서리를 둥글린 반원 돔, 호 밑에 모서리 둥근 선 셋.
 *  - sun       : 파란 돔(해) + 흰 링·선.
 *  - astro     : 짙은 남색 돔에 별(별 모양, 돔 경계에 걸쳐도 다 보임)과 별 궤적 셋, 링·선은 달빛 색.
 *  - timelapse : 링이 빨리 흐르는 눈금(점선이 한 방향으로 계속 흐름)이고 돔은 링과 간격을 둔 채 해가 여러 겹 지나간 모양.
 * 모드가 바뀌면 돔이 선 아래로 지며(수평선 뒤로 숨음) 안쪽을 바꾸고 다시 떠오릅니다. `busy` 면 돔이 숨 쉬듯 깜박이고 눈금은 더 빨리 흐릅니다.
 */
import React from 'react';
import { Animated, Easing } from 'react-native';
import Svg, { Circle, ClipPath, Defs, G, Line, Path, Polygon, Rect } from 'react-native-svg';
import { useGlassInk } from './useGlassTone';
import { color as DARK } from '../../theme/tokens';
import { RING } from '../../theme/glassTokens';

export type SunsetShutterVariant = 'sun' | 'astro' | 'timelapse';

const MOON_TINT = '#C9D3FF';
const NIGHT = '#0B1230';
/** 돔(반지름 26 + 두께 10 → 바깥 31)의 바닥선. 이보다 아래로는 그리지 않아 해가 수평선 뒤로 지는 것처럼 보입니다. */
const HORIZON_Y = 46;
const AnimatedG = Animated.createAnimatedComponent(G);
const AnimatedPath = Animated.createAnimatedComponent(Path);

const DOME_PATH = 'M 13.1 41 A 26 26 0 1 1 64.9 41 Z';

function starPoints(x: number, y: number, R: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 ? R * 0.42 : R;
    pts.push(`${(x + r * Math.cos(a)).toFixed(2)},${(y + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(' ');
}

const STARS: ReadonlyArray<readonly [number, number, number]> = [
  [25, 21, 5.2], [52, 17, 4.2], [58, 32, 3.6], [36, 31, 3.2],
];
const TRAILS = [10, 19, 28];
const LINES: ReadonlyArray<readonly [number, number, number]> = [[11, 67, 57], [17, 61, 64], [25, 53, 71]];

/** 열린 링 호의 길이(반지름 37, 아래 50 지점에서 열림) — 점선 한 주기에 맞춰 흐르게 합니다. */
const DASH_PERIOD = 8.2;

export const SunsetShutterGlyph: React.FC<{
  variant: SunsetShutterVariant;
  /** 해 돔 색(기본: 앱 강조색). */
  sunColor?: string;
  busy?: boolean;
}> = ({ variant, sunColor = DARK.accent, busy = false }) => {
  const [shown, setShown] = React.useState<SunsetShutterVariant>(variant);
  const dip = React.useRef(new Animated.Value(0)).current;
  const flow = React.useRef(new Animated.Value(0)).current;
  const pulse = React.useRef(new Animated.Value(1)).current;

  // 모드 전환: 돔이 수평선 뒤로 지고 → 안쪽을 바꾸고 → 다시 떠오릅니다.
  React.useEffect(() => {
    if (variant === shown) return undefined;
    let alive = true;
    Animated.timing(dip, { toValue: 1, duration: 220, easing: Easing.in(Easing.cubic), useNativeDriver: false }).start(() => {
      if (!alive) return;
      setShown(variant);
      Animated.timing(dip, { toValue: 0, duration: 300, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
    });
    return () => { alive = false; };
  }, [variant, shown, dip]);

  // 타임랩스 눈금이 흐릅니다(촬영 중엔 3배 빠르게).
  React.useEffect(() => {
    if (shown !== 'timelapse') return undefined;
    flow.setValue(0);
    const loop = Animated.loop(Animated.timing(flow, { toValue: 1, duration: busy ? 700 : 2000, easing: Easing.linear, useNativeDriver: false }));
    loop.start();
    return () => loop.stop();
  }, [shown, busy, flow]);

  // 촬영 중: 돔이 숨 쉬듯.
  React.useEffect(() => {
    if (!busy) { pulse.setValue(1); return undefined; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.45, duration: 450, useNativeDriver: false }),
      Animated.timing(pulse, { toValue: 1, duration: 450, useNativeDriver: false }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [busy, pulse]);

  const sink = dip.interpolate({ inputRange: [0, 1], outputRange: [0, 34] });
  const ink = useGlassInk();
  const WHITE = ink.scheme === 'light' ? 'rgba(15,23,42,0.9)' : 'rgba(255,255,255,0.9)';
  const ringColor = shown === 'astro' ? (ink.scheme === 'light' ? '#4F46E5' : MOON_TINT) : WHITE;
  const dashOffset = flow.interpolate({ inputRange: [0, 1], outputRange: [0, -DASH_PERIOD] });

  return (
    <Svg width={78} height={78} viewBox="0 0 78 78">
      <Defs>
        <ClipPath id="ssgAbove"><Rect x="0" y="0" width="78" height={HORIZON_Y} /></ClipPath>
        <ClipPath id="ssgDome"><Path d={DOME_PATH} /></ClipPath>
        <ClipPath id="ssgGhost"><Circle cx="39" cy="39" r="31" /></ClipPath>
      </Defs>

      {/* 링: 타임랩스는 흐르는 점선 눈금, 나머지는 실선 호 */}
      {shown === 'timelapse' ? (
        <AnimatedPath
          d="M 3.7 50 A 37 37 0 1 1 74.3 50"
          fill="none"
          stroke={WHITE}
          strokeWidth={RING.stroke}
          strokeLinecap="round"
          strokeDasharray={`2.4 ${DASH_PERIOD - 2.4}`}
          strokeDashoffset={dashOffset as unknown as number}
        />
      ) : (
        <Path d="M 3.7 50 A 37 37 0 1 1 74.3 50" fill="none" stroke={ringColor} strokeWidth={RING.stroke} strokeLinecap="round" />
      )}

      {/* 돔 층: 수평선 아래로는 보이지 않게 잘라, 가라앉을 때 선 뒤로 숨습니다 */}
      <G clipPath="url(#ssgAbove)">
        <AnimatedG translateY={sink as unknown as number} opacity={pulse as unknown as number}>
          {shown === 'sun' ? (
            <Path d={DOME_PATH} fill={sunColor} stroke={sunColor} strokeWidth={10} strokeLinejoin="round" />
          ) : null}
          {shown === 'astro' ? (
            <>
              <Path d={DOME_PATH} fill={NIGHT} stroke={NIGHT} strokeWidth={10} strokeLinejoin="round" />
              <G clipPath="url(#ssgDome)">
                {TRAILS.map((r, i) => (
                  <Path
                    key={r}
                    d={`M ${39 - r} ${43 - r * 0.15} A ${r} ${r} 0 0 1 ${39 + r * 0.9} ${43 - r * 0.45}`}
                    fill="none"
                    stroke={`rgba(190,205,255,${(0.95 - i * 0.18).toFixed(2)})`}
                    strokeWidth={2.4}
                    strokeLinecap="round"
                    transform="rotate(-18 39 30)"
                  />
                ))}
              </G>
              {/* 별은 돔 경계에 걸쳐도 다 보이도록 돔 클립 밖에 그립니다 */}
              {STARS.map(([x, y, R]) => (
                <Polygon key={`${x}-${y}`} points={starPoints(x, y, R)} fill="#FFFFFF" stroke="#FFFFFF" strokeWidth={0.8} strokeLinejoin="round" />
              ))}
            </>
          ) : null}
          {shown === 'timelapse' ? (
            <>
              {/* 링과 간격을 두려고 돔을 줄이고(0.8), 해가 지나간 자국 두 겹을 옅게 깝니다 */}
              <G clipPath="url(#ssgGhost)">
                <G transform="translate(39 41) scale(0.8) translate(-39 -41) translate(-15 0)" opacity={0.2}>
                  <Path d={DOME_PATH} fill={sunColor} stroke={sunColor} strokeWidth={10} strokeLinejoin="round" />
                </G>
                <G transform="translate(39 41) scale(0.8) translate(-39 -41) translate(-8 0)" opacity={0.4}>
                  <Path d={DOME_PATH} fill={sunColor} stroke={sunColor} strokeWidth={10} strokeLinejoin="round" />
                </G>
              </G>
              <G transform="translate(39 41) scale(0.8) translate(-39 -41)">
                <Path d={DOME_PATH} fill={sunColor} stroke={sunColor} strokeWidth={10} strokeLinejoin="round" />
              </G>
            </>
          ) : null}
        </AnimatedG>
      </G>

      {LINES.map(([a, b, y]) => (
        <Line key={y} x1={a} y1={y} x2={b} y2={y} stroke={ringColor} strokeWidth={RING.stroke} strokeLinecap="round" />
      ))}
    </Svg>
  );
};
