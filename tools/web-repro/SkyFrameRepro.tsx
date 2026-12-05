import { Sun, Moon, Star, Cloud } from 'lucide-react-native';
import { ToggleRow } from '../../src/components/ui/SettingsKit';
/**
 * SkyFrameRepro — 하늘 화면의 새 틀(`SkyScreen/SkyFrame`)을 가짜 내용으로 웹 하네스에서 눌러 보는 장면(2026-11-21).
 * 주소 # 뒤 JSON: { skyframe: 1, w, h, lang, mode: 'simulation' | 'sandbox', sky: 'haze' | 'night' }.
 * 일어난 일은 window.__frame 에 남습니다: { mode, timeMs, ev: [{ e: 'start' | 'pick' | 'end', kind, ms? }], switches, shoots, saves, nows, calendars, simOpen: [시뮬레이션 본문이 열림/닫힘으로 바뀐 기록] }.
 * 판정: tools/web-repro/verify-sky-frame.js
 */
import React from 'react';
import { Text, View } from 'react-native';
import { SkyFrame, type FrameMode, type SlideKind } from '../../src/components/SkyScreen/SkyFrame';
import { SunsetShutterGlyph } from '../../src/components/glass/SunsetShutterGlyph';
import { SandboxMasterDial } from '../../src/components/glass/SandboxMasterDial';
import { Cloud, Star } from 'lucide-react-native';
import { ToggleSwitch } from '../../src/components/ui/SettingsKit';
import { GenericSlider } from '../../src/components/GenericSlider';
import { OVERLAY_THEME } from '../../src/theme/useTheme';
import { useCelestialStore } from '../../src/store/useCelestialStore';
import type { ModeSwitch } from '../../src/utils/modeStrip';

const SKY: Record<string, string> = {
  haze: 'linear-gradient(180deg, #b8c0d6 0%, #d9dde6 45%, #e9e2d6 60%, #e9e2d6 100%)',
  night: 'linear-gradient(180deg, #070A12 0%, #0d1428 100%)',
  day: 'linear-gradient(180deg, #5b95d6 0%, #9cc3ea 55%, #cfe2f3 70%, #7a8f66 70.5%, #56694a 100%)',
  dusk: 'linear-gradient(180deg, #2a2f5c 0%, #8a5a8c 40%, #f0a56a 66%, #f6c98b 70%, #2c2a24 70.5%, #181612 100%)',
};

function GlyphCycle({ W, H }: { W: number; H: number }) {
  const order = ['camera', 'sun', 'astro', 'timelapse'] as const;
  const [i, setI] = React.useState(0);
  const [k, setK] = React.useState(0);
  React.useEffect(() => {
    (window as any).__glyphNext = () => setI(n => (n + 1) % order.length);
    // 화면 전환 흉내: 모양을 바꾸면서 글리프를 다시 마운트(조리개 닫힘/열림 확인용).
    (window as any).__glyphRemount = () => { setI(n => (n + 1) % order.length); setK(n => n + 1); };
  }, []);
  return (
    <View style={{ width: W, height: H, backgroundColor: '#0e1424', alignItems: 'center', justifyContent: 'center' }}>
      <View key={k} style={{ transform: [{ scale: 2.4 }] }}><SunsetShutterGlyph variant={order[i]} /></View>
    </View>
  );
}

export function SkyFrameRepro({ W, H, Q }: { W: number; H: number; Q: any }) {
  if (Q.toggles) {
    const items: [string, any, string][] = [['태양', Sun, '#FDB813'], ['달', Moon, '#C9D3FF'], ['별', Star, '#facc15'], ['구름', Cloud, '#38bdf8']];
    return (
      <View style={{ width: W, height: H, backgroundColor: Q.theme === 'light' ? '#f4f4f5' : '#0e1424', padding: 16 }}>
        {items.map(([l, I, c], i) => (
          <ToggleRow key={l} label={l} compact dimWhenOff value={i % 2 === 0} onChange={() => {}} glyph={{ Icon: I, color: c, Deco: l === '달' ? Star : undefined }} />
        ))}
      </View>
    );
  }
  if (Q.glyph === 'anim') {
    return <GlyphCycle W={W} H={H} />;
  }
  if (Q.glyph) {
    const bg = Q.theme === 'light' ? '#f4f4f5' : '#0e1424';
    return (
      <View style={{ width: W, height: H, backgroundColor: bg, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 24, padding: 16 }}>
        {(['camera', 'sun', 'astro', 'timelapse'] as const).map(v => (
          <View key={v} style={{ transform: [{ scale: 1.8 }], margin: 40 }}><SunsetShutterGlyph variant={v} /></View>
        ))}
      </View>
    );
  }
  const lang = (Q.lang ?? 'ko') as 'ko' | 'en' | 'ja';
  const tz = 9;
  const C = Date.UTC(2026, 10, 21, 8, 4);
  React.useEffect(() => { useCelestialStore.getState().setThemeMode((Q.theme ?? 'dark') as any); }, [Q.theme]);
  const [mode, setMode] = React.useState<FrameMode>(Q.mode ?? 'simulation');
  const [timeMs, setTimeMs] = React.useState(C);
  const log = React.useRef<any>({ ev: [], switches: [], shoots: 0, saves: 0, nows: 0, calendars: 0, simOpen: [] as boolean[] });
  // 눌러도 다시 그려지지 않는 일(셔터 · 저장 · 달력)도 읽을 수 있게, 같은 객체를 매번 갱신해 둡니다.
  log.current.mode = mode; log.current.timeMs = timeMs;
  (globalThis as any).__frame = log.current;
  const onSwitch = (sw: ModeSwitch) => {
    log.current.switches.push(sw);
    if (sw.mode === 'simulation' || sw.mode === 'sandbox') setMode(sw.mode);
  };
  const body = (label: string) => <Text testID={`body-${label}`} style={{ color: '#F1F5F9', fontSize: 13 }}>{label}</Text>;
  const [tg1, setTg1] = React.useState(true); const [tg2, setTg2] = React.useState(true); const [sv, setSv] = React.useState(55);
  const card = Q.card ? (
    <View style={{ position: 'absolute', left: 16, right: 16, top: 110, padding: 16, borderRadius: 16, backgroundColor: useCelestialStore.getState().themeMode === 'light' ? '#F8FAFC' : '#0D1320', gap: 14 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ color: '#888' }}>구름 표시</Text><ToggleSwitch value={tg1} onChange={setTg1} label="a" glyph={{ Icon: Cloud, color: '#38bdf8' }} /></View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ color: '#888' }}>별</Text><ToggleSwitch value={tg2} onChange={setTg2} label="b" glyph={{ Icon: Star, color: '#facc15' }} /></View>
      <GenericSlider value={sv} onChange={setSv} theme={OVERLAY_THEME}><Text style={{ fontSize: 12, fontWeight: '700', color: '#04121C' }}>{`${Math.round(sv)}%`}</Text></GenericSlider>
      <View testID="thin-wrap" style={{ marginTop: 40 }}><GenericSlider thin value={sv} onChange={setSv} theme={OVERLAY_THEME}><Text style={{ fontSize: 12, fontWeight: '700', color: '#fff' }}>{`×${(sv/50).toFixed(2)}`}</Text></GenericSlider></View>
    </View>
  ) : null;
  return (
    <View testID="frame-root" style={[{ width: W, height: H, position: 'relative', overflow: 'hidden', backgroundColor: '#b8c0d6' }, { backgroundImage: SKY[Q.sky ?? 'haze'] } as any]}>
      <SkyFrame
        language={lang}
        tz={tz}
        nowMs={C}
        timeMs={timeMs}
        onSlideStart={(kind: SlideKind) => log.current.ev.push({ e: 'start', kind })}
        onPick={(ms: number, kind: SlideKind) => { log.current.ev.push({ e: 'pick', kind, ms }); setTimeMs(ms); }}
        onSlideEnd={(kind: SlideKind) => log.current.ev.push({ e: 'end', kind })}
        onNow={() => { log.current.nows++; setTimeMs(C); }}
        sunsetMs={Date.UTC(2026, 10, 21, 8, 17)}
        sunsetLabel="일몰 17:17"
        scoreSamples={Array.from({ length: 19 }, (_, i) => ({ t: C + (i - 9) * 10 * 60000, score: i === 5 ? null : 100 - Math.abs(i - 12) * 10 }))}
        customRuler={Q.dial ? (
          <SandboxMasterDial
            language={lang} timeMs={timeMs} tz={tz} nowMs={C} live={false}
            exposure={0} zoomX={1} eyeHeightM={1.6}
            initialParam={Q.param ?? 'time'} autoResetToTimeMs={Q.auto ? 1500 : undefined}
            sunriseMs={C - 1.2 * 3600000} sunriseLabel="일출 06:51" sunsetMs={C + 1.1 * 3600000} sunsetLabel="일몰 17:20"
            scoreSamples={Array.from({ length: 21 }, (_, i) => ({ t: C - 2.5 * 3600000 + i * 0.25 * 3600000, score: Math.max(0, 90 - Math.abs(i - 14) * 22) }))}
            hiddenParams={mode === 'simulation' ? ['ev', 'zoom', 'height', 'iso', 'shutter'] : undefined}
            onTimeDragStart={() => {}} onTimeChange={(ms: number) => setTimeMs(ms)} onTimeCommit={() => {}}
            onDateDragStart={() => {}} onDatePreview={(ms: number) => setTimeMs(ms)} onDateCommit={() => {}}
          />
        ) : undefined}
        mode={mode}
        onSwitch={onSwitch}
        getView={() => ({ azDeg: 159, elDeg: 13 })}
        readout={mode === 'simulation' ? '159° S · 해 EL 13.0°' : '159° S · EL 13.0° · 눈 1.6 m'}
        simBody={body('점수와 다가오는 좋은 순간')}
        sandbox={Q.sheet ? { shoot: (<View style={{ padding: 14, gap: 12 }}><Text style={{ color: '#fff', fontWeight: '800' }}>노을 · 천체 · 타임랩스</Text><View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ color: '#aaa' }}>구름 표시</Text><ToggleSwitch value={true} onChange={() => {}} label="x" /></View><View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ color: '#aaa' }}>별</Text><ToggleSwitch value={false} onChange={() => {}} label="y" /></View><View style={{ height: 80 }} /></View>) } : { move: body('이동 내용'), view: body('보기 내용'), scene: body('장면 내용'), tools: body('도구 내용') }}
        onShoot={() => { log.current.shoots++; }}
        onSaveScene={() => { log.current.saves++; }}
        onOpenCalendar={() => { log.current.calendars++; }}
        onSimBodyOpenChange={(o: boolean) => { log.current.simOpen.push(o); }}
      />
      {card}
    </View>
  );
}
