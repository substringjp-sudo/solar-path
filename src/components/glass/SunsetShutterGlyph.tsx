/**
 * SunsetShutterGlyph.tsx — 촬영 버튼 **자체**의 모드별 모양(78×78).
 *
 *  - camera    (시뮬레이션·샌드박스): 바깥 링 안쪽 조리개/셔터 날개 장식 + 중앙 렌즈 반사광.
 *  - sun       (사진): 위 노랑 → 아래 붉은 노을 그라데이션 + 돔 안을 가끔 스쳐 가는 구름, 아래에서 등장(기존은 위로 퇴장).
 *  - astro     (천체): 짙은 남색 돔에 별과 별 궤적, 왼쪽에서 회전하며 등장.
 *  - timelapse (타임랩스): 흐르는 점선 눈금 링 + 3겹 해가 왼쪽 옆에서 하나씩 날아와 안착.
 */
import React from 'react';
import { Animated, Easing } from 'react-native';
import Svg, { Circle, ClipPath, Defs, Ellipse, G, Line, LinearGradient, Path, Polygon, RadialGradient, Rect, Stop } from 'react-native-svg';
import { useGlassInk } from './useGlassTone';
import { color as DARK } from '../../theme/tokens';
import { RING } from '../../theme/glassTokens';

export type SunsetShutterVariant = 'camera' | 'sun' | 'astro' | 'timelapse';

const MOON_TINT = '#C9D3FF';
const NIGHT = '#0B1230';
/** 돔(반지름 26 + 두께 10 → 바깥 31)의 바닥선. 이보다 아래로는 그리지 않아 해가 수평선 뒤로 지는 것처럼 보입니다. */
const HORIZON_Y = 46;
/** 애니메이션 값을 숫자로 읽어 SVG 속성에 그대로 넣습니다(웹 · 새 아키텍처에서 SVG 에 애니메이션 값을 직접 꽂으면 값이 안 먹는 일이 있어서). */
function useVal(v: Animated.Value): number {
  const [n, setN] = React.useState<number>(() => (v as any).__getValue?.() ?? 0);
  React.useEffect(() => {
    const id = v.addListener(({ value }) => setN(value));
    setN((v as any).__getValue?.() ?? 0);
    return () => v.removeListener(id);
  }, [v]);
  return n;
}
const lerp = (t: number, a: number, b: number) => a + (b - a) * Math.max(0, Math.min(1, t));
const AnimatedPath = Animated.createAnimatedComponent(Path);

const DOME_PATH = 'M 13.1 41 A 26 26 0 1 1 64.9 41 Z';

/** 화면 전환(스카이 ↔ 카메라 등) 직후 600ms 안에 셔터가 새로 마운트되면 직전 모양을 위로 올리고 새 모양을 등장시킵니다. */
let lastShutterSnapshot: { variant: SunsetShutterVariant; ts: number } | null = null;

/** 카메라 조리개/셔터 날개 6장 좌표(중심 39,39, 내경 14 ↔ 외경 28). */
const APERTURE_BLADES = Array.from({ length: 6 }, (_, i) => {
  const a0 = (i * Math.PI) / 3;
  const a1 = a0 + 0.56;
  return {
    x1: (39 + 13.5 * Math.cos(a0)).toFixed(2),
    y1: (39 + 13.5 * Math.sin(a0)).toFixed(2),
    x2: (39 + 28 * Math.cos(a1)).toFixed(2),
    y2: (39 + 28 * Math.sin(a1)).toFixed(2),
  };
});

function starPoints(x: number, y: number, R: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 ? R * 0.42 : R;
    pts.push(`${(x + r * Math.cos(a)).toFixed(2)},${(y + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(' ');
}

const ASTRO_CX = 39;
const ASTRO_CY = 41;
const polar = (r: number, deg: number): [string, string] => [
  (ASTRO_CX + r * Math.cos((deg * Math.PI) / 180)).toFixed(2),
  (ASTRO_CY + r * Math.sin((deg * Math.PI) / 180)).toFixed(2),
];
/** [반지름, 시작각, 끝각] — 각은 도(°), 270 이 바로 위. */
const ASTRO_TRAILS: ReadonlyArray<readonly [number, number, number]> = [[9, 205, 300], [17, 195, 330], [25, 200, 345]];
/** [반지름, 각, 크기] */
const ASTRO_STARS: ReadonlyArray<readonly [number, number, number]> = [[25, 232, 5], [17, 300, 4.2], [9, 262, 3], [23, 320, 3.4], [13, 218, 2.6]];
const LINES: ReadonlyArray<readonly [number, number, number]> = [[11, 67, 57], [17, 61, 64], [25, 53, 71]];

/** 열린 링 호의 길이(반지름 37, 아래 50 지점에서 열림) — 점선 한 주기에 맞춰 흐르게 합니다. */
const DASH_PERIOD = 8.2;

export const SunsetShutterGlyph: React.FC<{
  variant: SunsetShutterVariant;
  /** 해 돔 색(기본: 앱 강조색). */
  sunColor?: string;
  busy?: boolean;
}> = ({ variant, sunColor = DARK.accent, busy = false }) => {
  const initialSnap = React.useRef<SunsetShutterVariant | null>(
    lastShutterSnapshot && Date.now() - lastShutterSnapshot.ts < 600 && lastShutterSnapshot.variant !== variant
      ? lastShutterSnapshot.variant
      : null,
  );
  const [shown, setShown] = React.useState<SunsetShutterVariant>(variant);
  const [exiting, setExiting] = React.useState<SunsetShutterVariant | null>(initialSnap.current);
  const enterProg = React.useRef(new Animated.Value(initialSnap.current ? 0 : 1)).current;
  const exitProg = React.useRef(new Animated.Value(0)).current;
  const tlFly0 = React.useRef(new Animated.Value(initialSnap.current && variant === 'timelapse' ? 0 : 1)).current;
  const tlFly1 = React.useRef(new Animated.Value(initialSnap.current && variant === 'timelapse' ? 0 : 1)).current;
  const tlFly2 = React.useRef(new Animated.Value(initialSnap.current && variant === 'timelapse' ? 0 : 1)).current;
  const cloudX = React.useRef(new Animated.Value(0)).current;
  const flow = React.useRef(new Animated.Value(0)).current;
  const pulse = React.useRef(new Animated.Value(1)).current;
  const prevVariantRef = React.useRef<SunsetShutterVariant>(variant);

  React.useEffect(() => {
    lastShutterSnapshot = { variant, ts: Date.now() };
  }, [variant]);

  const runEnterAnim = React.useCallback((next: SunsetShutterVariant) => {
    if (next === 'timelapse') {
      tlFly0.setValue(0);
      tlFly1.setValue(0);
      tlFly2.setValue(0);
      enterProg.setValue(1);
      return Animated.stagger(75, [
        Animated.timing(tlFly0, { toValue: 1, duration: 300, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
        Animated.timing(tlFly1, { toValue: 1, duration: 300, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
        Animated.timing(tlFly2, { toValue: 1, duration: 300, easing: Easing.out(Easing.cubic), useNativeDriver: false }),
      ]);
    }
    enterProg.setValue(0);
    return Animated.timing(enterProg, { toValue: 1, duration: 340, easing: Easing.out(Easing.cubic), useNativeDriver: false });
  }, [enterProg, tlFly0, tlFly1, tlFly2]);

  // 화면 전환 직후 마운트 시(스카이 ↔ 카메라): 직전 셔터는 위로 퇴장 + 새 셔터 등장 애니메이션.
  React.useEffect(() => {
    if (!initialSnap.current) return undefined;
    let alive = true;
    exitProg.setValue(0);
    const anim = Animated.parallel([
      Animated.timing(exitProg, { toValue: 1, duration: 260, easing: Easing.in(Easing.cubic), useNativeDriver: false }),
      runEnterAnim(variant),
    ]);
    anim.start(() => {
      if (alive) setExiting(null);
    });
    return () => {
      alive = false;
      anim.stop();
    };
  }, [exitProg, runEnterAnim, variant]);

  // 같은 화면 안에서의 모드 전환(사진 ↔ 천체 ↔ 타임랩스): 기존 것은 위로 올라가고 새 것이 각 방식대로 등장.
  React.useEffect(() => {
    const prev = prevVariantRef.current;
    if (prev === variant) return undefined;
    prevVariantRef.current = variant;
    let alive = true;
    setExiting(prev);
    setShown(variant);
    exitProg.setValue(0);
    const anim = Animated.parallel([
      Animated.timing(exitProg, { toValue: 1, duration: 260, easing: Easing.in(Easing.cubic), useNativeDriver: false }),
      runEnterAnim(variant),
    ]);
    anim.start(() => {
      if (alive) setExiting(null);
    });
    return () => {
      alive = false;
      anim.stop();
    };
  }, [variant, exitProg, runEnterAnim]);

  // 타임랩스 눈금이 흐릅니다(촬영 중엔 3배 빠르게).
  React.useEffect(() => {
    if (shown !== 'timelapse') return undefined;
    flow.setValue(0);
    const loop = Animated.loop(Animated.timing(flow, { toValue: 1, duration: busy ? 700 : 2000, easing: Easing.linear, useNativeDriver: false }));
    loop.start();
    return () => loop.stop();
  }, [shown, busy, flow]);

  // 사진(노을) 모드: 원 안에서 가끔 구름이 스쳐 지나갑니다.
  React.useEffect(() => {
    if (shown !== 'sun') {
      cloudX.setValue(0);
      return undefined;
    }
    cloudX.setValue(0);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(3200),
        Animated.timing(cloudX, { toValue: 1, duration: 4200, easing: Easing.inOut(Easing.sin), useNativeDriver: false }),
        Animated.delay(2600),
        Animated.timing(cloudX, { toValue: 0, duration: 0, useNativeDriver: false }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [shown, cloudX]);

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

  const ink = useGlassInk();
  const WHITE = ink.scheme === 'light' ? 'rgba(15,23,42,0.9)' : 'rgba(255,255,255,0.9)';
  const ringColor = shown === 'astro' ? (ink.scheme === 'light' ? '#4F46E5' : MOON_TINT) : WHITE;
  const dashOffset = flow.interpolate({ inputRange: [0, 1], outputRange: [0, -DASH_PERIOD] });

  const enterN = useVal(enterProg);
  const exitN = useVal(exitProg);
  const fly0 = useVal(tlFly0);
  const fly1 = useVal(tlFly1);
  const fly2 = useVal(tlFly2);
  const pulseN = useVal(pulse);
  const cloudN = useVal(cloudX);
  const exitUpY = lerp(exitN, 0, -44);
  const exitOpacity = exitN < 0.85 ? lerp(exitN / 0.85, 1, 0.2) : lerp((exitN - 0.85) / 0.15, 0.2, 0);
  const sunRiseY = lerp(enterN, 44, 0);
  const camRiseY = lerp(enterN, 30, 0);
  const astroRot = lerp(enterN, -110, 0);
  const cloudTx = lerp(cloudN, -36, 84);
  const tlTx0 = lerp(fly0, -48, 0);
  const tlTx1 = lerp(fly1, -48, 0);
  const tlTx2 = lerp(fly2, -48, 0);
  const tlOp0 = lerp(fly0, 0, 0.22);
  const tlOp1 = lerp(fly1, 0, 0.45);

  const renderInner = (v: SunsetShutterVariant, isExit: boolean) => {
    const enterProps: { transform?: string; opacity: number } = isExit
      ? { transform: `translate(0 ${exitUpY})`, opacity: exitOpacity }
      : v === 'astro'
        ? { opacity: enterN }
        : v === 'camera'
          ? { transform: `translate(0 ${camRiseY})`, opacity: enterN }
          : v === 'timelapse'
            ? { opacity: pulseN }
            : { transform: `translate(0 ${sunRiseY})`, opacity: enterN };

    const body = (
      <G {...enterProps}>
        {v === 'camera' ? (
          <G>
            {/* 렌즈 통: 바깥 어두운 금속 테 + 안쪽 가는 푸른 링 + 코팅 유리 */}
            <Circle cx="39" cy="39" r="32" fill="url(#ssgBarrel)" />
            <Circle cx="39" cy="39" r="32" fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth={0.8} />
            {Array.from({ length: 36 }, (_, i) => {
              const a = (i * Math.PI) / 18;
              return (
                <Line
                  key={`k${i}`}
                  x1={(39 + 29.2 * Math.cos(a)).toFixed(2)} y1={(39 + 29.2 * Math.sin(a)).toFixed(2)}
                  x2={(39 + 31.4 * Math.cos(a)).toFixed(2)} y2={(39 + 31.4 * Math.sin(a)).toFixed(2)}
                  stroke="rgba(226,232,240,0.28)" strokeWidth={0.9}
                />
              );
            })}
            <Circle cx="39" cy="39" r="26" fill="#05080F" stroke="rgba(125,170,255,0.55)" strokeWidth={1.2} />
            <Circle cx="39" cy="39" r="22.5" fill="url(#ssgGlass)" />
            {/* 조리개 날개(유리 속에 비치는 6각) */}
            <G opacity={0.28}>
              {APERTURE_BLADES.map((bl, idx) => (
                <Line key={idx} x1={bl.x1} y1={bl.y1} x2={bl.x2} y2={bl.y2} stroke="rgba(148,163,184,0.5)" strokeWidth={0.9} strokeLinecap="round" />
              ))}
            </G>
            <Circle cx="39" cy="39" r="11" fill="url(#ssgCore)" stroke="rgba(148,180,255,0.35)" strokeWidth={0.9} />
            {/* 코팅 반사: 아래쪽 보라 · 청록 띠 */}
            <Path d="M 22 50 A 19 19 0 0 0 52 56" fill="none" stroke="rgba(168,85,247,0.42)" strokeWidth={2} strokeLinecap="round" />
            <Path d="M 26 54 A 17 17 0 0 0 50 57" fill="none" stroke="rgba(34,211,238,0.38)" strokeWidth={1.3} strokeLinecap="round" />
            {/* 큰 창 모양 반사광(왼쪽 위) + 작은 점 반사(오른쪽 아래) */}
            <Path d="M 22.5 33 A 18 18 0 0 1 38 20.5 L 36.5 27 A 12 12 0 0 0 28 35 Z" fill="rgba(255,255,255,0.82)" />
            <Circle cx="53" cy="29" r="2.2" fill="rgba(255,255,255,0.9)" />
            <Circle cx="50" cy="52" r="1.3" fill="rgba(255,255,255,0.55)" />
          </G>
        ) : null}

        {v === 'sun' ? (
          <>
            <Path d={DOME_PATH} fill="url(#ssgSunsetGrad)" stroke="url(#ssgSunsetGrad)" strokeWidth={10} strokeLinejoin="round" />
            {!isExit ? (
              <G clipPath="url(#ssgDome)">
                <G transform={`translate(${cloudTx} 0)`}>
                  <Ellipse cx="0" cy="28" rx="11" ry="4.4" fill="rgba(255,250,240,0.72)" />
                  <Circle cx="-4.5" cy="26.5" r="4.2" fill="rgba(255,250,240,0.72)" />
                  <Circle cx="3.2" cy="26.8" r="3.6" fill="rgba(255,250,240,0.72)" />
                </G>
              </G>
            ) : null}
          </>
        ) : null}

        {v === 'astro' ? (
          <>
            <Path d={DOME_PATH} fill={NIGHT} stroke={NIGHT} strokeWidth={10} strokeLinejoin="round" />
            {/* 돔 중심(39,41)이 하늘의 축: 별과 궤적이 이 점을 중심으로 돌며 나타납니다(등장 때만 도는 별밭, 돔은 가만히). */}
            <G clipPath="url(#ssgDome)">
              <G transform={`rotate(${isExit ? 0 : astroRot} ${ASTRO_CX} ${ASTRO_CY})`}>
                {ASTRO_TRAILS.map(([r, d0, d1], i) => {
                  const p0 = polar(r, d0), p1 = polar(r, d1);
                  return (
                    <Path
                      key={r}
                      d={`M ${p0[0]} ${p0[1]} A ${r} ${r} 0 0 1 ${p1[0]} ${p1[1]}`}
                      fill="none"
                      stroke={`rgba(190,205,255,${(0.95 - i * 0.2).toFixed(2)})`}
                      strokeWidth={2.2}
                      strokeLinecap="round"
                    />
                  );
                })}
                {ASTRO_STARS.map(([r, deg, R]) => {
                  const [x, y] = polar(r, deg);
                  return <Polygon key={`${r}-${deg}`} points={starPoints(Number(x), Number(y), R)} fill="#FFFFFF" stroke="#FFFFFF" strokeWidth={0.8} strokeLinejoin="round" />;
                })}
              </G>
            </G>
          </>
        ) : null}

        {v === 'timelapse' ? (
          <>
            {/* 링과 간격을 두려고 돔을 줄이고(0.8), 해 3겹이 왼쪽 옆에서 하나씩 날아와 겹칩니다 */}
            <G clipPath="url(#ssgGhost)">
              <G transform={`translate(${isExit ? 0 : tlTx0} 0)`} opacity={isExit ? 0.2 : tlOp0}>
                <G transform="translate(39 41) scale(0.8) translate(-39 -41) translate(-15 0)">
                  <Path d={DOME_PATH} fill={sunColor} stroke={sunColor} strokeWidth={10} strokeLinejoin="round" />
                </G>
              </G>
              <G transform={`translate(${isExit ? 0 : tlTx1} 0)`} opacity={isExit ? 0.4 : tlOp1}>
                <G transform="translate(39 41) scale(0.8) translate(-39 -41) translate(-8 0)">
                  <Path d={DOME_PATH} fill={sunColor} stroke={sunColor} strokeWidth={10} strokeLinejoin="round" />
                </G>
              </G>
            </G>
            <G transform={`translate(${isExit ? 0 : tlTx2} 0)`} opacity={isExit ? 1 : fly2}>
              <G transform="translate(39 41) scale(0.8) translate(-39 -41)">
                <Path d={DOME_PATH} fill={sunColor} stroke={sunColor} strokeWidth={10} strokeLinejoin="round" />
              </G>
            </G>
          </>
        ) : null}
      </G>
    );

    return (
      <G key={`${isExit ? 'exit' : 'show'}-${v}`} clipPath={v === 'camera' ? 'url(#ssgFullCircle)' : 'url(#ssgAbove)'}>
        {body}
      </G>
    );
  };

  return (
    <Svg width={78} height={78} viewBox="0 0 78 78">
      <Defs>
        <ClipPath id="ssgAbove"><Rect x="0" y="0" width="78" height={HORIZON_Y} /></ClipPath>
        <ClipPath id="ssgFullCircle"><Circle cx="39" cy="39" r="34" /></ClipPath>
        <ClipPath id="ssgLensClip"><Circle cx="39" cy="39" r="28" /></ClipPath>
        <ClipPath id="ssgDome"><Path d={DOME_PATH} /></ClipPath>
        <ClipPath id="ssgGhost"><Circle cx="39" cy="39" r="31" /></ClipPath>
        <LinearGradient id="ssgSunsetGrad" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0%" stopColor="#FDE047" />
          <Stop offset="52%" stopColor="#FB923C" />
          <Stop offset="100%" stopColor="#EF4444" />
        </LinearGradient>
        <RadialGradient id="ssgBarrel" cx="40%" cy="34%" r="75%">
          <Stop offset="0%" stopColor="#3B4660" />
          <Stop offset="60%" stopColor="#141B2E" />
          <Stop offset="100%" stopColor="#070B16" />
        </RadialGradient>
        <RadialGradient id="ssgGlass" cx="40%" cy="38%" r="70%">
          <Stop offset="0%" stopColor="#1D2B52" />
          <Stop offset="55%" stopColor="#0B1226" />
          <Stop offset="100%" stopColor="#03050C" />
        </RadialGradient>
        <RadialGradient id="ssgCore" cx="45%" cy="40%" r="65%">
          <Stop offset="0%" stopColor="#24366B" />
          <Stop offset="100%" stopColor="#050914" />
        </RadialGradient>
        <LinearGradient id="ssgFlash" x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0%" stopColor="#FFFBE0" />
          <Stop offset="100%" stopColor="#FACC15" />
        </LinearGradient>
        <RadialGradient id="ssgLensGrad" cx="38%" cy="35%" r="65%">
          <Stop offset="0%" stopColor="#1E293B" />
          <Stop offset="58%" stopColor="#0F172A" />
          <Stop offset="100%" stopColor="#020617" />
        </RadialGradient>
        <LinearGradient id="ssgLensSheen" x1="0" y1="0" x2="1" y2="1">
          <Stop offset="0%" stopColor="rgba(255,255,255,0.22)" />
          <Stop offset="50%" stopColor="rgba(255,255,255,0.06)" />
          <Stop offset="100%" stopColor="rgba(255,255,255,0)" />
        </LinearGradient>
      </Defs>

      {/* 바깥 링: 카메라는 닫힌 원형 링, 타임랩스는 흐르는 점선 호, 나머지는 열린 노을 호 */}
      {shown === 'camera' ? (
        <Circle cx="39" cy="39" r="36" fill="none" stroke={ringColor} strokeWidth={RING.stroke} />
      ) : shown === 'timelapse' ? (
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

      <G opacity={busy && !exiting ? pulseN : 1}>
        {exiting ? renderInner(exiting, true) : null}
        {renderInner(shown, false)}
      </G>

      {shown === 'camera' ? (
        <G>
          {/* 테두리에 올라앉은 플래시: 둥근 창 + 빛살 */}
          <G transform="translate(63.6 14.4) rotate(45)">
            <Rect x="-8" y="-4.6" width="16" height="9.2" rx="3.2" fill="url(#ssgFlash)" stroke={ink.scheme === 'light' ? '#F4F4F5' : '#0E1424'} strokeWidth={2.4} />
            <Rect x="-8" y="-4.6" width="16" height="9.2" rx="3.2" fill="none" stroke={ringColor} strokeWidth={1.4} />
            <Rect x="-5" y="-2.2" width="10" height="2.2" rx="1.1" fill="rgba(255,255,255,0.9)" />
          </G>
          <Line x1="70.5" y1="6.5" x2="73" y2="4" stroke="#FACC15" strokeWidth={1.8} strokeLinecap="round" />
          <Line x1="73.5" y1="12" x2="76.5" y2="11" stroke="#FACC15" strokeWidth={1.8} strokeLinecap="round" />
          <Line x1="66" y1="3.5" x2="66.8" y2="0.8" stroke="#FACC15" strokeWidth={1.8} strokeLinecap="round" />
        </G>
      ) : null}

      {shown !== 'camera' && LINES.map(([a, b, y]) => (
        <Line key={y} x1={a} y1={y} x2={b} y2={y} stroke={ringColor} strokeWidth={RING.stroke} strokeLinecap="round" />
      ))}
    </Svg>
  );
};
