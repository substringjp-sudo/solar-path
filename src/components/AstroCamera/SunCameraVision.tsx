/**
 * SunCameraVision.tsx — SunCamera 의 한 덩어리: 시선 보정 · 비전 · 해 맞추기 · 화면 방위 · 예보 줄기 · 광학.
 *
 * SunCamera.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sun-camera.js.
 */
import { useEffect, useRef, useCallback, useMemo } from 'react';
import { Alert } from 'react-native';
import { scenePrediction } from '../../utils/scene/scenePrediction';
import { canGlow, lowCloudWindow, peakWindow, sampleScores, scoreWindow } from '../../utils/learn/scoreSeries';
import { analyzeFrame, attitudeFromEuler, intrinsicsFromHfov, apparentAltitude, wrap180, wrap360, type Attitude } from '../../utils/photo/arVision';
import { frameFromPhoto, hfovFromExif } from '../../utils/photo/arVisionNative';
import { getSunPosition, getMoonPosition } from '../../utils/astronomy/celestial';
import { useCelestialStore } from '../../store/useCelestialStore';
import { getInterpolatedWeather } from '../../utils/weather/weather';
import { L3 } from '../../utils/ui/i18n';
import { photoStops } from '../../utils/photo/runCurve';
import { exposureStops } from '../../utils/photo/exposureCurve';
import { getPrimarySky } from '../SkyScene3D/primarySky';
import type { C4 } from './SunCameraWeather';

export function useSunVision(c: C4) {
  const { cameraFacing, cameraFacingRef, language, currentMagnification, setMeasuredHfov, latitude, longitude, horizonRef, fusionRef, visionCalibratorRef, setHeadingStatus, visionStatus, isVisionRunning, setVisionStatus, cameraRef, isCapturing, setIsVisionRunning, sensorAttitudeNow, angularSpeedRef, sunPos, deviceAzimuth, devicePitch, deviceAzimuthRef, devicePitchRef, frozenView, setFrozenView, rawRotationRef, centerOffsetYFracRef, centerOffsetYFrac, goldenTimeInfo, timelapseMode, camWeatherData, cameraSimState, timelapse, tlLumas, opticsRef, optics, simVFovDeg, arDragYawOffsetRef, setAlignMenuOpen, arCalDoneRef, dragPreViewModeRef, viewModeRef, setViewMode } = c;
  const runVisionOnPhoto = useCallback(async (
    uri: string, exif: Record<string, unknown> | undefined, sensor: Attitude, speedDegS: number, when: Date,
  ): Promise<string> => {
    if (cameraFacing !== 'back') return L3(language, '뒤 카메라에서만 됩니다', 'Works with the back camera only', '背面カメラでのみ使えます');
    if (currentMagnification > 1.02) return L3(language, '1배율에서만 됩니다', 'Works at 1× zoom only', '1倍ズームでのみ使えます');
    if (Math.abs(sensor.rollDeg) > 30) return L3(language, '폰을 세로로 들어 주세요', 'Hold the phone upright', 'スマホを縦に持ってください');
    if (speedDegS > 10) return L3(language, '폰을 멈춘 채 찍어 주세요', 'Hold still while shooting', '静止して撮影してください');
    const frame = await frameFromPhoto(uri);
    if (!frame) return L3(language, '사진을 읽지 못했습니다', "Couldn't read the photo", '写真を読み取れませんでした');
    const hfov = hfovFromExif(exif, frame.width, frame.height);
    if (hfov) setMeasuredHfov(hfov);
    const k = intrinsicsFromHfov(frame.width, frame.height, hfov ?? 66);
    const sun = getSunPosition(when, latitude, longitude);
    const moon = getMoonPosition(when, latitude, longitude);
    const a = analyzeFrame({
      frame, intrinsics: k, sensor, horizon: horizonRef.current,
      bodies: [
        { kind: 'sun', azDeg: wrap360(sun.azimuth), altDeg: apparentAltitude(sun.altitude) },
        { kind: 'moon', azDeg: wrap360(moon.azimuth), altDeg: moon.altitude },
      ],
    });
    const r = a.result;
    if (!r.yawObservable || r.confidence < 0.5) {
      if (!horizonRef.current && !a.body) return L3(language, '지형 자료를 아직 받는 중이거나, 해·달이 안 보입니다', 'Terrain still loading, or no Sun/Moon in view', '地形データの取得中か、太陽・月が見えません');
      return r.reason ? `${L3(language, '방위를 확정하지 못했습니다', 'Could not fix the heading', '方位を確定できませんでした')} — ${r.reason}` : L3(language, '방위를 확정하지 못했습니다', 'Could not fix the heading', '方位を確定できませんでした');
    }
    const now = fusionRef.current.heading();
    if (now == null) return L3(language, '방위 센서가 아직 준비되지 않았습니다', 'Heading sensor not ready yet', '方位センサーの準備中です');
    const curOffset = fusionRef.current.status().offsetDeg;
    const totalYawOffset = wrap180(curOffset + r.dYaw);
    visionCalibratorRef.current.push({ ...r, dYaw: totalYawOffset }, speedDegS, when.getTime());
    const calStatus = visionCalibratorRef.current.status();
    const applyYaw = calStatus.locked
      ? wrap180(visionCalibratorRef.current.correction().dYaw - curOffset)
      : r.dYaw;
    // 찍은 뒤 폰이 돌아갔어도 됩니다 — 보정은 방위 **오프셋**에 대한 것이라 지금 방위에 더합니다.
    fusionRef.current.snapTo(wrap360(now + applyYaw), { lock: true });
    arCalDoneRef.current = true;
    setHeadingStatus(fusionRef.current.status());
    const sunW = L3(language, '해', 'Sun', '太陽'), moonW = L3(language, '달', 'Moon', '月'), ridgeW = L3(language, '능선', 'ridgeline', '稜線'), glowW = L3(language, '하늘 산란광', 'sky glow', '空の散乱光');
    const by = a.body
      ? (a.body.kind === 'sun' ? sunW : moonW) + (r.samples ? ` + ${ridgeW}` : '')
      : (r.source === 'point' ? glowW : r.source === 'skyline+point' ? `${ridgeW} + ${glowW}` : ridgeW);
    const dy = `${applyYaw >= 0 ? '+' : ''}${applyYaw.toFixed(1)}°`;
    return L3(language, `${by}으로 방위를 ${dy} 맞췄습니다`, `Heading corrected ${dy} using ${by}`, `${by}で方位を${dy}補正しました`);
  }, [cameraFacing, currentMagnification, latitude, longitude, language]);

  useEffect(() => {
    if (!visionStatus || isVisionRunning) return;
    const t = setTimeout(() => setVisionStatus(null), 5000);
    return () => clearTimeout(t);
  }, [visionStatus, isVisionRunning]);

  /** "화면 보정" 버튼 — 저화질로 한 장 찍어 바로 맞춥니다(셔터음 한 번). */
  const handleVisionCalibrate = useCallback(async () => {
    if (!cameraRef.current || isVisionRunning || isCapturing) return;
    setIsVisionRunning(true);
    setVisionStatus(L3(language, '화면을 읽는 중…', 'Reading the view…', '画面を解析中…'));
    try {
      const sensor = sensorAttitudeNow();
      const speed = angularSpeedRef.current;
      const when = new Date();
      if (!sensor) { setVisionStatus(L3(language, '방위 센서가 아직 준비되지 않았습니다', 'Heading sensor not ready yet', '方位センサーの準備中です')); return; }
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.3, exif: true, shutterSound: false });
      if (!photo?.uri) { setVisionStatus(L3(language, '사진을 찍지 못했습니다', "Couldn't take a photo", '写真を撮れませんでした')); return; }
      setVisionStatus(await runVisionOnPhoto(photo.uri, photo.exif, sensor, speed, when));
    } catch (e) {
      setVisionStatus(L3(language, '화면 보정에 실패했습니다', 'Auto-align failed', '画面補正に失敗しました'));
    } finally {
      setIsVisionRunning(false);
    }
  }, [isVisionRunning, isCapturing, sensorAttitudeNow, runVisionOnPhoto, language]);

  // ── Sun-Snap Calibration (태양 위치 기반 정밀 AR 보정) ──────────────────────────
  // 사용자가 화면 중앙에 태양(또는 일몰 방향)을 맞추고 탭하면
  // 실제 천문학적 태양 방위각(sunPos.azimuth)으로 AR 오버레이를 ±1° 이내로 정밀 맞춤.
  const handleSunSnap = useCallback(() => {
    const trueSunAz = sunPos.azimuth; // SunCalc 계산 방위각
    visionCalibratorRef.current.reset();
    fusionRef.current.snapTo(trueSunAz, { lock: true });
    arCalDoneRef.current = true;
    setHeadingStatus(fusionRef.current.status());

    Alert.alert(
      L3(language, 'Sun-Snap 보정 완료', 'Sun-Snap calibrated', 'Sun-Snap 補正完了'),
      L3(language,
        `태양 실제 방위각(${Math.round(trueSunAz)}°)에 AR 시뮬레이션을 맞췄습니다.`,
        `AR overlay locked to the Sun's true azimuth (${Math.round(trueSunAz)}°).`,
        `AR表示を太陽の実際の方位(${Math.round(trueSunAz)}°)に合わせました。`),
      [{ text: L3(language, '확인', 'OK', 'OK') }]
    );
  }, [sunPos.azimuth, language]);

  // ── 통합 AR 위치보정 마법사 콜백 ──
  const handlePreviewDragYaw = useCallback((deltaDeg: number) => {
    arDragYawOffsetRef.current = deltaDeg;
    if (viewModeRef.current !== 'camera') {
      const baseAz = cameraFacingRef.current === 'front' ? (deviceAzimuthRef.current + 180) % 360 : deviceAzimuthRef.current;
      const liveAz = ((baseAz + deltaDeg) % 360 + 360) % 360;
      const liveEl = cameraFacingRef.current === 'front' ? -devicePitchRef.current : devicePitchRef.current;
      const raw = rawRotationRef.current;
      const liveRoll = raw ? attitudeFromEuler(raw.a, raw.b, raw.g).rollDeg : 0;
      getPrimarySky()?.setCameraView?.(liveAz, liveEl, opticsRef.current.simVFovDeg, {
        rollDeg: liveRoll,
        centerOffsetYFrac: centerOffsetYFracRef.current,
      });
    }
  }, []);

  const handleRequestBlendForDrag = useCallback((active: boolean) => {
    if (active) {
      if (viewModeRef.current !== 'blend') {
        dragPreViewModeRef.current = viewModeRef.current;
        setViewMode('blend');
      }
      setFrozenView(null);
    } else if (dragPreViewModeRef.current !== null) {
      const prev = dragPreViewModeRef.current;
      dragPreViewModeRef.current = null;
      if (!arCalDoneRef.current) setViewMode(prev);
    }
  }, [setViewMode, setFrozenView]);

  const handleCommitArCalibration = useCallback((trueAzDeg: number, methodLabel: string) => {
    const wrapped = wrap360(trueAzDeg);
    arDragYawOffsetRef.current = 0;
    visionCalibratorRef.current.reset();
    fusionRef.current.snapTo(wrapped, { lock: true });
    setHeadingStatus(fusionRef.current.status());
    arCalDoneRef.current = true;
    dragPreViewModeRef.current = null;
    setAlignMenuOpen(false);
    setVisionStatus(
      L3(
        language,
        `${methodLabel} 완료 · ${Math.round(wrapped)}° (자이로 고정)`,
        `${methodLabel} locked · ${Math.round(wrapped)}°`,
        `${methodLabel} 完了 · ${Math.round(wrapped)}°`,
      ),
    );
  }, [language]);

  // 오프셋 없이 물리 장치 방위각/고도각 사용 (전면 카메라 전환 시 전면 렌즈 시점에 맞춤)
  const effectiveAz = useMemo(() => {
    const baseAz = cameraFacing === 'front' ? deviceAzimuth + 180 : deviceAzimuth;
    return (baseAz % 360 + 360) % 360;
  }, [deviceAzimuth, cameraFacing]);

  const effectivePitch = useMemo(() => {
    const basePitch = cameraFacing === 'front' ? -devicePitch : devicePitch;
    return Math.max(-90, Math.min(90, basePitch));
  }, [devicePitch, cameraFacing]);

  // ── 통합 뷰 전환 & 방향 고정(Freeze) & 배율/장노출 프리뷰 ──
  const displayAz = frozenView ? frozenView.azDeg : effectiveAz;
  const displayEl = frozenView ? frozenView.elDeg : effectivePitch;
  const displayRoll = frozenView
    ? frozenView.rollDeg
    : (rawRotationRef.current ? attitudeFromEuler(rawRotationRef.current.a, rawRotationRef.current.b, rawRotationRef.current.g).rollDeg : 0);
  centerOffsetYFracRef.current = centerOffsetYFrac;

  const remoteViewNowRef = useRef<() => { az: number; el: number; fov: number }>(() => ({ az: 0, el: 0, fov: 60 }));
  const remoteViewNow = useCallback(() => remoteViewNowRef.current(), []);
  const tzHours = useCelestialStore(s => s.timezoneOffsetHours) ?? 0;

  // 타임랩스 시트의 "가장 붉음" 구간: 일몰 둘레 9시간을 하늘 화면과 같은 예측(`scenePrediction`)으로 10분마다 훑어 점수가 가장 높은 덩어리를 찾습니다.
  // 시트가 열려 있고 일몰이 겨눠질 때만 셉니다. 받아 둔 예보 시각 밖의 표본은 비웁니다(없는 값을 짓지 않음).
  const tlSunsetMs = goldenTimeInfo.type === 'sunset' && goldenTimeInfo.eventTime ? goldenTimeInfo.eventTime.getTime() : null;
  const tlPeak = useMemo(() => {
    if (!timelapseMode || !tlSunsetMs || !camWeatherData || camWeatherData.length === 0) return null;
    const h = camWeatherData[0]?.hourly as any;
    const times: number[] | undefined = h?.timeMs ?? h?.time?.map((x: string) => new Date(x).getTime());
    const covered = (ms: number) => !!times?.length && ms >= times[0] && ms <= times[times.length - 1];
    const win = scoreWindow(tlSunsetMs, 'sunset', tzHours);
    const points = sampleScores(win, 10, (tm) => {
      const sp = getSunPosition(tm, latitude, longitude);
      const alt = sp.altitude;
      if (!canGlow(alt)) return 0;
      if (!covered(tm.getTime())) return null;
      const obs = getInterpolatedWeather(camWeatherData, tm)[0];
      return scenePrediction({ pathData: camWeatherData, time: tm, sunAltDeg: alt, sunAzDeg: sp.azimuth, obs, latitude, observerElevM: Number(cameraSimState.terrain?.observerElevation) || undefined })?.score ?? null;
    });
    return peakWindow(points);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timelapseMode, tlSunsetMs, camWeatherData, latitude, longitude, tzHours]);

  // 낮은 구름이 두꺼운 구간(일몰 ±90분): 같은 10분 표본에서 보간한 낮은 구름 %가 60 이상 이어진 가장 긴 구간. 예측을 부르지 않아 가볍습니다.
  const tlLowCloud = useMemo(() => {
    if (!timelapseMode || !tlSunsetMs || !camWeatherData || camWeatherData.length === 0) return null;
    const h = camWeatherData[0]?.hourly as any;
    const times: number[] | undefined = h?.timeMs ?? h?.time?.map((x: string) => new Date(x).getTime());
    const covered = (ms: number) => !!times?.length && ms >= times[0] && ms <= times[times.length - 1];
    const points = sampleScores(scoreWindow(tlSunsetMs, 'sunset', tzHours), 10, (tm) => {
      const ms = tm.getTime();
      if (Math.abs(ms - tlSunsetMs) > 90 * 60_000 || !covered(ms)) return null;
      const low = getInterpolatedWeather(camWeatherData, tm)[0]?.low;
      return typeof low === 'number' ? low : null;
    });
    return lowCloudWindow(points);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timelapseMode, tlSunsetMs, camWeatherData, tzHours]);

  const tlSunAltAt = useCallback((ms: number) => getSunPosition(new Date(ms), latitude, longitude).altitude, [latitude, longitude]);

  // 촬영 중 카드의 예측 곡선: 시작부터 마지막 장까지 실제 시각의 해 고도를 25 칸으로 나눠 맑은 하늘 밝기의 단 변화로(`exposureCurve`).
  const runPred = useMemo(() => {
    const r = timelapse.run;
    if (!r) return [] as Array<number | null>;
    const span = Math.max(0, (r.plan.frames - 1) * r.plan.intervalS * 1000);
    const alts: number[] = [];
    for (let i = 0; i <= 24; i++) alts.push(getSunPosition(new Date(r.startMs + (span * i) / 24), latitude, longitude).altitude);
    return exposureStops(alts);
  }, [timelapse.run?.startMs, timelapse.run?.plan.frames, timelapse.run?.plan.intervalS, latitude, longitude]);
  const runActual = useMemo(() => {
    const r = timelapse.run;
    if (!r) return [];
    const stops = photoStops(tlLumas);
    const last = Math.max(1, r.plan.frames - 1);
    return stops.map((st, i) => ({ f: i / last, stops: st }));
  }, [tlLumas, timelapse.run?.plan.frames]);

  opticsRef.current = { hFovDeg: optics.hFovDeg, vFovDeg: optics.vFovDeg, simVFovDeg };

  remoteViewNowRef.current = () => {
    return { az: displayAz, el: displayEl, fov: simVFovDeg };
  };

  // 'blend' 또는 'sim' 모드에서 고정 시선/배율/스테이지 중심 변화 시 SkyScene3D 카메라 동기화

  return { runVisionOnPhoto, handleVisionCalibrate, handleSunSnap, handlePreviewDragYaw, handleRequestBlendForDrag, handleCommitArCalibration, effectiveAz, effectivePitch, displayAz, displayEl, displayRoll, remoteViewNowRef, remoteViewNow, tzHours, tlSunsetMs, tlPeak, tlLowCloud, tlSunAltAt, runPred, runActual };
}
export type C5 = C4 & ReturnType<typeof useSunVision>;
