/**
 * SunsetShutterGlyph.tsx — 촬영 버튼 **자체**의 모드별 모양(78×78).
 *
 *  - camera    (시뮬레이션·샌드박스): 다른 모양과 같은 열린 호 + 반원 렌즈 + 밑줄, 반사광 점/호, 호 위 플래시.
 *  - 화면 전환(스카이 ↔ 카메라): 기존 모양 위로 조리개(셔터 날개 6장)가 닫혔다가 새 모양이 드러나며 열립니다.
 *  - 모드 전환: 각 모양마다 개념에 맞는 퇴장 — 해는 수평선 아래로 지고, 별밭은 돌아 사라지고, 타임랩스 해는 옆으로 하나씩 날아갑니다.
 *  - sun       (사진): 위 노랑 → 아래 붉은 노을 그라데이션 + 돔 안을 가끔 스쳐 가는 구름, 아래에서 등장(기존은 위로 퇴장).
 *  - astro     (천체): 짙은 남색 돔에 별과 별 궤적, 왼쪽에서 회전하며 등장.
 *  - timelapse (타임랩스): 흐르는 점선 눈금 링 + 3겹 해가 왼쪽 옆에서 하나씩 날아와 안착.
 *  - sim       (데이터 → 시뮬레이션): 하늘 그라데이션 돔 + 태양 궤적 점선 호 + 가끔 지나가는 해. 진입·퇴장은 sun 과 같이 아래에서 뜨고 수평선 아래로 짐.
 */
import React from 'react';
import { Animated, Easing } from 'react-native';
import Svg, { Circle, ClipPath, Defs, Ellipse, G, Line, LinearGradient, Path, Polygon, RadialGradient, Rect, Stop } from 'react-native-svg';
import { useGlassInk } from './useGlassTone';
import { color as DARK } from '../../theme/tokens';
import { RING } from '../../theme/glassTokens';
import { clamp01 } from '../../utils/math';
import { useAppActive } from '../../hooks/useAppActive';

export type SunsetShutterVariant = 'camera' | 'sun' | 'astro' | 'timelapse' | 'sim';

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

const polar0 = (cx: number, cy: number, r: number, deg: number): string =>
  `${(cx + r * Math.cos((deg * Math.PI) / 180)).toFixed(2)},${(cy + r * Math.sin((deg * Math.PI) / 180)).toFixed(2)}`;
/** 조리개 날개 6장: 열린 육각형(반지름 h, 회전 rot) 바깥을 6조각으로 나눠 채웁니다. h=0 이면 완전히 닫힘. */
function irisBlades(h: number, rot: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < 6; i++) {
    const a0 = rot + i * 60;
    const a1 = a0 + 60;
    out.push([polar0(39, 40, h, a0), polar0(39, 40, h, a1), polar0(39, 40, 40, a1), polar0(39, 40, 40, a0 + 30), polar0(39, 40, 40, a0)].join(' '));
  }
  return out;
}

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

const simArcPt = (t: number): [number, number] => {
  const u = 1 - t;
  return [u * u * 14 + 2 * u * t * 39 + t * t * 64, u * u * 42 + 2 * u * t * 10 + t * t * 42];
};

/** 데이터 → 시뮬레이션 셔터 돔: 다른 모양과 같은 납작한 돔 — 하늘 그라데이션 + 태양 궤적 점선 호 + 궤적을 따라 가끔 지나가는 해(사진 모드의 구름 스침과 같은 리듬). */
const SimDomeBody: React.FC<{ t: number }> = ({ t }) => {
  const [sx, sy] = simArcPt(t);
  return (
    <>
      <Path d={DOME_PATH} fill="url(#ssgSimGrad)" stroke="url(#ssgSimGrad)" strokeWidth={10} strokeLinejoin="round" />
      <G clipPath="url(#ssgDome)">
        <Path d="M 14 42 Q 39 10 64 42" fill="none" stroke="rgba(255,255,255,0.8)" strokeWidth={RING.stroke} strokeDasharray="2.4 3.2" strokeLinecap="round" />
        <Circle cx={sx} cy={sy} r={5} fill="#FACC15" />
      </G>
    </>
  );
};

const AstroDomeBody: React.FC<{ rot: number }> = ({ rot }) => (
  <>
    <Path d={DOME_PATH} fill={NIGHT} stroke={NIGHT} strokeWidth={10} strokeLinejoin="round" />
    <G clipPath="url(#ssgDome)">
      <G transform={`rotate(${rot} ${ASTRO_CX} ${ASTRO_CY})`}>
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
);

export const SunsetShutterGlyph: React.FC<{
  variant: SunsetShutterVariant;
  /** 해 돔 색(기본: 앱 강조색). */
  sunColor?: string;
  busy?: boolean;
}> = ({ variant, sunColor = DARK.accent, busy = false }) => {
  const appActive = useAppActive();
  const initialSnap = React.useRef<SunsetShutterVariant | null>(
    lastShutterSnapshot && Date.now() - lastShutterSnapshot.ts < 600 && lastShutterSnapshot.variant !== variant
      ? lastShutterSnapshot.variant
      : null,
  );
  const [shown, setShown] = React.useState<SunsetShutterVariant>(variant);
  const [exiting, setExiting] = React.useState<SunsetShutterVariant | null>(initialSnap.current);
  /** 바깥 링·밑줄·플래시처럼 글리프 바깥 장식이 따르는 모양(화면 전환 땐 조리개가 닫힌 뒤에 바뀜). */
  const [chrome, setChrome] = React.useState<SunsetShutterVariant>(initialSnap.current ?? variant);
  const iris = React.useRef(new Animated.Value(0)).current;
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
    if (!appActive) return undefined;
    // 새 화면의 글리프는 옛 글리프가 사라지기 '전'에 렌더되므로, 떠 있는 동안 시각을 계속 갱신해 둡니다(직전 모양 판별용).
    const id = setInterval(() => {
      lastShutterSnapshot = { variant, ts: Date.now() };
    }, 250);
    return () => clearInterval(id);
  }, [variant, appActive]);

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

  // 화면 전환 직후 마운트 시(스카이 ↔ 카메라): 직전 모양 위로 조리개가 닫히고, 닫힌 틈에 새 모양으로 바뀐 뒤 열립니다.
  React.useEffect(() => {
    if (!initialSnap.current) return undefined;
    const first = variant; // 마운트 때 한 번만 실행(이후 모드 전환은 아래 효과가 맡음)
    let alive = true;
    iris.setValue(0);
    const close = Animated.timing(iris, { toValue: 1, duration: 170, easing: Easing.in(Easing.quad), useNativeDriver: false });
    let open: Animated.CompositeAnimation | null = null;
    let enter: Animated.CompositeAnimation | null = null;
    close.start(({ finished }) => {
      if (!alive || !finished) return;
      setExiting(null);
      setChrome(first);
      enter = runEnterAnim(first);
      enter.start();
      open = Animated.timing(iris, { toValue: 0, duration: 230, easing: Easing.out(Easing.cubic), useNativeDriver: false });
      open.start();
    });
    return () => {
      alive = false;
      close.stop();
      open?.stop();
      enter?.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 같은 화면 안에서의 모드 전환(사진 ↔ 천체 ↔ 타임랩스): 기존 것은 제 개념대로 퇴장하고 새 것이 각 방식대로 등장.
  React.useEffect(() => {
    const prev = prevVariantRef.current;
    if (prev === variant) return undefined;
    prevVariantRef.current = variant;
    let alive = true;
    setExiting(prev);
    setShown(variant);
    setChrome(variant);
    exitProg.setValue(0);
    const anim = Animated.parallel([
      Animated.timing(exitProg, { toValue: 1, duration: 300, easing: Easing.in(Easing.cubic), useNativeDriver: false }),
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
    if (!appActive || shown !== 'timelapse') return undefined;
    flow.setValue(0);
    const loop = Animated.loop(Animated.timing(flow, { toValue: 1, duration: busy ? 700 : 2000, easing: Easing.linear, useNativeDriver: false }));
    loop.start();
    return () => loop.stop();
  }, [shown, busy, flow, appActive]);

  // 사진(노을) 모드: 원 안에서 가끔 구름이 스쳐 지나감 / sim 모드: 해가 궤적 위를 가끔 지나감(같은 리듬).
  React.useEffect(() => {
    if (!appActive || (shown !== 'sun' && shown !== 'sim')) {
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
  }, [shown, cloudX, appActive]);

  // 촬영 중: 돔이 숨 쉬듯.
  React.useEffect(() => {
    if (!appActive || !busy) { pulse.setValue(1); return undefined; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.45, duration: 450, useNativeDriver: false }),
      Animated.timing(pulse, { toValue: 1, duration: 450, useNativeDriver: false }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [busy, pulse, appActive]);

  const ink = useGlassInk();
  const WHITE = ink.scheme === 'light' ? 'rgba(15,23,42,0.9)' : 'rgba(255,255,255,0.9)';
  const ringColor = chrome === 'astro' ? (ink.scheme === 'light' ? '#4F46E5' : MOON_TINT) : WHITE;
  const dashOffset = flow.interpolate({ inputRange: [0, 1], outputRange: [0, -DASH_PERIOD] });

  const enterN = useVal(enterProg);
  const exitN = useVal(exitProg);
  const fly0 = useVal(tlFly0);
  const fly1 = useVal(tlFly1);
  const fly2 = useVal(tlFly2);
  const pulseN = useVal(pulse);
  const cloudN = useVal(cloudX);
  const irisN = useVal(iris);
  const sunRiseY = lerp(enterN, 44, 0);
  const camScale = lerp(enterN, 0.55, 1);
  const astroEnterRot = lerp(enterN, -110, 0);
  const astroExitRot = lerp(exitN, 0, 110);
  const cloudTx = lerp(cloudN, -36, 84);
  /** 해가 궤적 위 쉬는 자리(0.58)에서 오른쪽 수평선 너머로 졌다가 왼쪽에서 다시 떠 제자리로 — 양 끝은 돔 밖이라 보이지 않음. */
  const simSunT = cloudN < 0.5 ? lerp(cloudN * 2, 0.58, 1.12) : lerp((cloudN - 0.5) * 2, -0.12, 0.58);
  const tlTx0 = lerp(fly0, -48, 0);
  const tlTx1 = lerp(fly1, -48, 0);
  const tlTx2 = lerp(fly2, -48, 0);
  const tlOp0 = lerp(fly0, 0, 0.22);
  const tlOp1 = lerp(fly1, 0, 0.45);

  const renderInner = (v: SunsetShutterVariant, isExit: boolean) => {
    // 퇴장은 개념별: 해 = 수평선 아래로 지기 / 천체 = 계속 돌며 흐려짐 / 카메라 = 렌즈가 오므라듦 / 타임랩스 = 층마다 옆으로 날아감.
    const cs = (k: number) => `translate(39 39) scale(${k}) translate(-39 -39)`;
    const enterProps: { transform?: string; opacity: number } = isExit
      ? v === 'sun' || v === 'sim'
        ? { transform: `translate(0 ${lerp(exitN, 0, 46)})`, opacity: exitN < 0.7 ? 1 : lerp((exitN - 0.7) / 0.3, 1, 0) }
        : v === 'astro'
          ? { opacity: 1 - exitN * exitN }
          : v === 'camera'
            ? { transform: cs(lerp(exitN, 1, 0.5)), opacity: 1 - exitN }
            : { opacity: 1 }
      : v === 'astro'
        ? { opacity: enterN }
        : v === 'camera'
          ? { transform: cs(camScale), opacity: enterN }
          : v === 'timelapse'
            ? { opacity: pulseN }
            : { transform: `translate(0 ${sunRiseY})`, opacity: enterN };
    // 타임랩스 퇴장: 앞 층부터 차례로 오른쪽으로 날아가 사라짐.
    const tlOut = (delay: number) => clamp01((exitN - delay) / (1 - delay));

    const body = (
      <G {...enterProps}>
        {v === 'camera' ? (
          <G>
            {/* 다른 모양과 같은 반원 돔: 단색 렌즈 + 푸른 안쪽 링 + 코어, 반사광은 흰 호와 점(수평선 아래는 잘림) */}
            <Path d={DOME_PATH} fill="#1E293B" stroke="#1E293B" strokeWidth={10} strokeLinejoin="round" />
            <Circle cx="39" cy="41" r="19" fill="#0F172A" stroke="#60A5FA" strokeWidth={RING.stroke} />
            <Circle cx="39" cy="41" r="8" fill="#3B82F6" />
            <Path d={`M ${polar(19, 200).join(' ')} A 19 19 0 0 1 ${polar(19, 248).join(' ')}`} fill="none" stroke="#FFFFFF" strokeWidth={3.2} strokeLinecap="round" />
            <Circle cx="54" cy="31" r="2.4" fill="#FFFFFF" />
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

        {v === 'astro' ? <AstroDomeBody rot={isExit ? astroExitRot : astroEnterRot} /> : null}

        {v === 'sim' ? (
          <SimDomeBody t={simSunT} />
        ) : null}

        {v === 'timelapse' ? (
          <G clipPath="url(#ssgGhost)">
            {/* 링과 간격을 두려고 돔을 줄이고(0.8), 해 3겹이 왼쪽 옆에서 하나씩 날아와 겹칩니다(모든 층이 링 안으로 클립됨) */}
            <G transform={`translate(${isExit ? lerp(tlOut(0.4), 0, 48) : tlTx0} 0)`} opacity={isExit ? 0.22 * (1 - tlOut(0.4)) : tlOp0}>
              <G transform="translate(39 41) scale(0.8) translate(-39 -41) translate(-15 0)">
                <Path d={DOME_PATH} fill={sunColor} stroke={sunColor} strokeWidth={10} strokeLinejoin="round" />
              </G>
            </G>
            <G transform={`translate(${isExit ? lerp(tlOut(0.2), 0, 48) : tlTx1} 0)`} opacity={isExit ? 0.45 * (1 - tlOut(0.2)) : tlOp1}>
              <G transform="translate(39 41) scale(0.8) translate(-39 -41) translate(-8 0)">
                <Path d={DOME_PATH} fill={sunColor} stroke={sunColor} strokeWidth={10} strokeLinejoin="round" />
              </G>
            </G>
            <G transform={`translate(${isExit ? lerp(tlOut(0), 0, 48) : tlTx2} 0)`} opacity={isExit ? 1 - tlOut(0) : fly2}>
              <G transform="translate(39 41) scale(0.8) translate(-39 -41)">
                <Path d={DOME_PATH} fill={sunColor} stroke={sunColor} strokeWidth={10} strokeLinejoin="round" />
              </G>
            </G>
          </G>
        ) : null}
      </G>
    );

    return (
      <G key={`${isExit ? 'exit' : 'show'}-${v}`} clipPath="url(#ssgIris)">
        <G clipPath="url(#ssgAbove)">{body}</G>
      </G>
    );
  };

  return (
    <Svg width={78} height={78} viewBox="0 0 78 78">
      <Defs>
        <ClipPath id="ssgAbove"><Rect x="0" y="0" width="78" height={HORIZON_Y} /></ClipPath>
        <ClipPath id="ssgIris"><Circle cx="39" cy="40" r="33" /></ClipPath>
        <ClipPath id="ssgDome"><Path d={DOME_PATH} /></ClipPath>
        <ClipPath id="ssgGhost"><Circle cx="39" cy="39" r="31" /></ClipPath>
        <LinearGradient id="ssgSunsetGrad" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0%" stopColor="#FDE047" />
          <Stop offset="52%" stopColor="#FB923C" />
          <Stop offset="100%" stopColor="#EF4444" />
        </LinearGradient>
        <LinearGradient id="ssgSimGrad" x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0%" stopColor="#0369A1" />
          <Stop offset="54%" stopColor="#38BDF8" />
          <Stop offset="100%" stopColor="#FDBA74" />
        </LinearGradient>
      </Defs>

      {/* 바깥 링: 카메라는 닫힌 원형 링, 타임랩스는 흐르는 점선 호, 나머지는 열린 노을 호 */}
      {chrome === 'timelapse' ? (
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

      {chrome === 'camera' ? (
        <G>
          {/* 테두리에 올라앉은 플랫 플래시: 노란 알약 + 링과의 틈 + 빛살 */}
          <G transform="translate(63.6 14.4) rotate(45)">
            <Rect x="-8" y="-4.6" width="16" height="9.2" rx="4.6" fill="#FACC15" stroke={ink.scheme === 'light' ? '#F4F4F5' : '#0E1424'} strokeWidth={RING.gap * 2} />
            <Rect x="-8" y="-4.6" width="16" height="9.2" rx="4.6" fill="#FACC15" />
          </G>
          <Line x1="70.5" y1="6.5" x2="73" y2="4" stroke="#FACC15" strokeWidth={RING.thin} strokeLinecap="round" />
          <Line x1="73.5" y1="12" x2="76.5" y2="11" stroke="#FACC15" strokeWidth={RING.thin} strokeLinecap="round" />
          <Line x1="66" y1="3.5" x2="66.8" y2="0.8" stroke="#FACC15" strokeWidth={RING.thin} strokeLinecap="round" />
        </G>
      ) : null}

      {LINES.map(([a, b, y]) => (
        <Line key={y} x1={a} y1={y} x2={b} y2={y} stroke={ringColor} strokeWidth={RING.stroke} strokeLinecap="round" />
      ))}
      {irisN > 0.001 ? (
        <G clipPath="url(#ssgIris)">
          {irisBlades(lerp(irisN, 40, 0), lerp(irisN, 0, 50)).map((pts, i) => (
            <Polygon key={i} points={pts} fill={ink.scheme === 'light' ? '#E2E8F0' : '#1E293B'} stroke={WHITE} strokeWidth={RING.thin} strokeLinejoin="round" />
          ))}
        </G>
      ) : null}
    </Svg>
  );
};
