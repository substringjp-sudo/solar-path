/**
 * SunCameraShoot.tsx — SunCamera 의 한 덩어리: 촬영(handleCapture) · 천체 시작 · 저장 · 올리기.
 *
 * SunCamera.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sun-camera.js.
 */
import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { EARTH_RADIUS_M } from '../../utils/earth';
import { Platform, Alert, Vibration } from 'react-native';
import { useAppActive } from '../../hooks/useAppActive';

import { localDateString } from '../../utils/localDate';
import { weatherCacheKey } from '../../utils/cache/cachePolicy';
import { predictSkyline, type Attitude } from '../../utils/photo/arVision';
import { loadHorizon } from '../../utils/photo/arVisionNative';
import * as MediaLibrary from 'expo-media-library';

import { stampPhoto } from './SunCameraStamp';
import { buildSimReportPayload, encodeSimReportPayload } from '../../utils/scene/simReport';
import { resolveLayerWinds } from '../../utils/weather/skyColumn';
import { getSunPosition } from '../../utils/astronomy/celestial';
import * as FileSystem from 'expo-file-system/legacy';
import { useCelestialStore } from '../../store/useCelestialStore';
import { predictSunset } from '../../utils/weather/sunsetPhysics';
import { getInterpolatedWeather, fetchDayWeatherRing, type CloudPathData } from '../../utils/weather/weather';
import { observedPath } from '../../utils/weather/observedWeather';
import { t, L3 } from '../../utils/ui/i18n';
import { type SkyRenderState } from '../SkyScene3D';
import { getPrimarySky } from '../SkyScene3D/primarySky';
import { hapticShutter, hapticError } from '../../utils/ui/haptics';
import { DEFAULT_SENSOR_SHORT_FOV_DEG } from '../../utils/photo/cameraOverlay';
import { addAstroStackFrameAsync, beginAstroStackAsync, captureAstroSubFrameAsync, finalizeAstroStackAsync, isAstroCameraAvailable, renderAstroStackPreviewAsync, startAstroSessionAsync, stopAstroSessionAsync } from '../../../modules/astro-camera';
import { runAstroCaptureStack } from '../../utils/photo/astroCapturePipeline';
import { computeAstroSimExposureParams } from '../../utils/photo/astroCameraUi';
import { sunFractionInPhoto } from '../../utils/photo/resultCompare';
import { planTimelapse } from '../../utils/photo/timelapsePlan';
import { type LensOption } from './CameraLensZoomSection';
import { computeSunsetBracketEv, createSkylineAnchor, hasActiveOpticalGear, matchSkylineAnchor, resolveCameraQualityProfile, type CameraGearBagState, type WindLayerInput } from '../../utils/photo/algorithms';
import { applyOpticalGearToPhoto, blendTimeShiftBlueHourAndNight, mergeAlignedBurstFrames, mergeLuckyDrizzleBurst } from '../../utils/photo/photoPipeline';
import { adviseExposure, computeManualEvOffset, wbGainsForPreset, wbTintColor } from '../../utils/photo/exposureAdvice';
import { autoStartDue } from '../../utils/scene/autoStart';
import type { C6 } from './SunCameraPlan';

export function useSunShoot(c: C6) {
  const { cameraRef, isCapturing, setIsCapturing, remoteViewNow, language, sensorAttitudeNow, angularSpeedRef, gearBagRef, effectiveAz, effectivePitch, latitude, longitude, camWeatherData, optics, manualPhotoIso, manualPhotoShutterS, manualPhotoWb, cameraFacing, setNativePhotoBusy, currentMagnification, runVisionOnPhoto, setVisionStatus, currentEnhancement, weatherCacheList, addWeatherCache, horizonRef, terrainSamplerRef, cameraSimState, timeShiftAnchorRef, setTimeShiftAnchor, setCapturedZoneHist, exposure, setCapturedWeatherInfo, setCapturedSimSample, setCapturedSunXY, measuredHfov, setPreviewUri, setSimPreviewUri, setSimPreviewError, setSimNotReady, setSimBufferMean, setCapturedQrData, setLandscapeScore, setWeatherScore, sunPos, currentTime, iosLenses, rearLenses, selectedLensId } = c;
  const handleCapture = useCallback(async () => {
    if (!cameraRef.current || isCapturing) return;

    hapticShutter();
    setIsCapturing(true);

    try {
      // ── 3D 스냅샷을 **사진보다 먼저** 찍습니다 ────────────────────────
      //
      // ⚠ 예전에는 takePictureAsync 가 끝난 뒤에 찍었습니다. 그런데 사진
      //   촬영은 1~3초가 걸리고 그동안 카메라가 GPU·표면을 크게 물어
      //   GL 컨텍스트가 잠깐 뺏길 수 있습니다. 그러면 스냅샷이 던지고,
      //   부르는 쪽은 null 을 받아 **썸네일 칸을 통째로 안 그렸습니다.**
      //   먼저 찍으면 그 창을 아예 안 지나고, 덤으로 3D 장면이 셔터를
      //   누른 **그 순간**의 방위·고도를 담습니다 — 원래 의도한 것입니다.
      let simUri = '';
      let simFailReason: string | null = null;
      // ⚠ 스냅샷 **직전의 GL 버퍼 밝기**를 같이 들고 옵니다. 저장된 그림이
      //   검을 때 "그린 것이 검다"와 "스냅샷 경로가 잃는다"를 가르는 유일한
      //   단서입니다 — 실기에서 썸네일이 검게 나온 뒤 넣었습니다.
      let simBufMean = -1;
      // 스냅샷과 **같은 순간**의 시선·구름판 상태 — QR 에 실어 기기 화면을 그대로 되살립니다.
      let simRenderState: SkyRenderState | null = null;
      // §165 볼륨 장면이 **적용돼 그려진 뒤에만** 찍습니다. 카메라 화면은 열릴 때마다 대기 표를 새로 만드는데, 그 전에 찍으면
      //   옛 하늘(파란 하늘 + 빌보드 구름)이 "3D 예측" 으로 저장됩니다(수원 2026-10-26 07:27 카드). 최대 3 초 기다리고,
      //   그래도 준비 전이면 스냅샷을 쓰지 않고 카드에 "3D 준비 중" 을 적습니다 — 틀린 그림보다 빈 칸이 낫습니다.
      //   사진을 늦추지는 않습니다(셔터 느낌과 실제 노출이 어긋남) — 준비 전이면 지금은 건너뛰고, 사진 뒤 재시도(아래 1.)에서 한 번 더 봅니다.
      let simNotReadyPhase: string | null = null;
      // 2026-11-13 하늘 화면의 3D 장면을 빌려 이 시선으로 그립니다(primarySky.ts) — 카메라가 자기 3D 를 따로 만들던 것은
      //   대기·구름을 처음부터 다시 만들어 몹시 끊기고, 구름이 준비되기 전이라 늘 "준비 안 됨" 이었습니다.
      const simView = remoteViewNow();
      {
        const sky = getPrimarySky();
        if (sky) {
          const r = await sky.renderRemote(simView, { waitMs: 4000 });
          simRenderState = r.state;
          if (r.uri) { simUri = r.uri; simBufMean = sky.getLastBufferMean(); }
          else if (!r.ready) simNotReadyPhase = r.state?.volPhase ?? 'unknown';
          else simFailReason = r.error;
        } else {
          simFailReason = L3(language, '하늘 화면의 3D 가 없음 — 하늘 탭을 한 번 연 뒤 다시 시도', 'Sky screen 3D not available — open the Sky tab once and retry', '空画面の3Dがありません — 空タブを開いてから再試行');
        }
      }

      // 화면 인식 보정용 — 셔터를 누른 순간의 센서 자세
      const visionSensor = sensorAttitudeNow();
      const visionSpeed = angularSpeedRef.current;
      const visionWhen = new Date();
      const gear = gearBagRef.current;
      const attSnap: Attitude = visionSensor ?? { yawDeg: effectiveAz, pitchDeg: effectivePitch, rollDeg: 0 };

      // ── 확장 촬영 모드별 단사 / 연사 촬영 ─────────────────────────────
      let photo: { uri: string; exif?: Record<string, unknown> } | undefined;
      let rawInputUri = '';
      let usedNativeManual = false;

      if (gear.filmBack === 'luckyTele') {
        const burstN = Math.max(4, Math.min(12, gear.luckyBurstCount));
        const burstUris: string[] = [];
        for (let i = 0; i < burstN; i++) {
          if (!cameraRef.current) break;
          const shot = await cameraRef.current.takePictureAsync({
            quality: 0.92,
            exif: i === 0,
            shutterSound: i === 0,
          });
          if (shot?.uri) {
            if (!photo) photo = shot;
            burstUris.push(shot.uri);
          }
        }
        rawInputUri = (await mergeLuckyDrizzleBurst(burstUris, 0.35)) ?? photo?.uri ?? '';
      } else if (gear.frontFilters.includes('nd1000') || (gear.filmBack === 'sunsetWb' && gear.sunsetBracket3Shot)) {
        const count = gear.frontFilters.includes('nd1000') ? 5 : 3;
        const burstFrames: Array<{ uri: string; attitude: Attitude | null }> = [];
        for (let i = 0; i < count; i++) {
          if (!cameraRef.current) break;
          const shot = await cameraRef.current.takePictureAsync({
            quality: 0.92,
            exif: i === 0,
            shutterSound: i === 0,
          });
          if (shot?.uri) {
            if (!photo) photo = shot;
            burstFrames.push({ uri: shot.uri, attitude: sensorAttitudeNow() });
          }
          if (i + 1 < count && gear.frontFilters.includes('nd1000')) {
            await new Promise(r => setTimeout(r, 140));
          }
        }
        const burstSunAlt = getSunPosition(visionWhen, latitude, longitude).altitude;
        const isNdBurst = gear.frontFilters.includes('nd1000');
        let mergeW: readonly number[] | undefined;
        if (gear.filmBack === 'sunsetWb' && gear.sunsetBracket3Shot) {
          const bracketObs = camWeatherData ? getInterpolatedWeather(camWeatherData, visionWhen)[0] : undefined;
          const bracketCloud01 = typeof bracketObs?.total === 'number' ? bracketObs.total / 100 : 0.3;
          mergeW = computeSunsetBracketEv(burstSunAlt, bracketCloud01).mergeWeights;
        }
        const burstProfile = resolveCameraQualityProfile({ mode: isNdBurst ? 'nd1000' : 'sunset_bracket', sunAltDeg: burstSunAlt, iso: manualPhotoIso ?? expoAdvice?.iso ?? 400 });
        rawInputUri = (await mergeAlignedBurstFrames(burstFrames, optics.k, mergeW, { mode: isNdBurst ? 'nd1000' : 'hdr_bracket', profile: burstProfile })) ?? photo?.uri ?? '';
      } else {
        const hasManualOverride = manualPhotoIso != null
          || manualPhotoShutterS != null
          || (manualPhotoWb != null && manualPhotoWb !== 'auto');
        if (Platform.OS === 'android' && isAstroCameraAvailable() && hasManualOverride && cameraFacing === 'back') {
          setNativePhotoBusy(true);
          await new Promise(r => setTimeout(r, 140));
          try {
            const reqShutterS = manualPhotoShutterS ?? expoAdvice?.shutterS ?? 1 / 60;
            const reqIso = manualPhotoIso ?? expoAdvice?.iso ?? 400;
            const manualProf = resolveCameraQualityProfile({ mode: 'photo', sunAltDeg: sunPos.altitude, iso: reqIso, shutterS: reqShutterS });
            const mfnrCount = reqShutterS <= 0.5 ? manualProf.recommendedBurstFrames : 1;
            await startAstroSessionAsync({ cameraId: activeLensId || undefined, preferRaw: false, maxLongEdge: 2048 });
            for (let fi = 0; fi < mfnrCount; fi++) {
              const frame = await captureAstroSubFrameAsync({ exposureMs: reqShutterS * 1000, iso: reqIso, lockFocusInfinity: false, wbGains: wbGainsForPreset(manualPhotoWb), zoomRatio: currentMagnification });
              if (fi === 0) await beginAstroStackAsync(frame.width, frame.height);
              await addAstroStackFrameAsync({ framePath: frame.framePath, weight: 1.0, homographyUv0ToK: [1, 0, 0, 0, 1, 0, 0, 0, 1], mfnrSigmaClip: manualProf.mfnrSigmaClip, ghostWeightFloor: manualProf.mfnrGhostWeightFloor });
            }
            const res = await finalizeAstroStackAsync({
              format: 'jpeg', stretchGain: manualProf.stretchGain, asinhStrength: manualProf.asinhStrength,
              subtractBlackPercentile: manualProf.subtractBlackPercentile, highlightRolloff: manualProf.highlightRolloff,
              shadowLift: manualProf.shadowLift, chromaDenoise: manualProf.chromaDenoiseStrength,
              starColorPreserve: manualProf.starColorPreserve, saturationBoost: manualProf.saturationBoost, jpegQuality: 95,
            });
            rawInputUri = res.uri;
            photo = { uri: res.uri };
            usedNativeManual = true;
          } catch (e) {
            if (__DEV__) console.warn('[ManualPhoto] Native Camera2 fallback to CameraView:', e);
          } finally {
            await stopAstroSessionAsync().catch(() => {});
            setNativePhotoBusy(false);
          }
          if (!usedNativeManual) {
            await new Promise(r => setTimeout(r, 220));
          }
        }
        if (!usedNativeManual && cameraRef.current) {
          // 일반 촬영 (EXIF 활성화)
          photo = await cameraRef.current.takePictureAsync({
            quality: 1,
            exif: true,
          });
          rawInputUri = photo?.uri ?? '';
        }
      }

      if (!photo?.uri || !rawInputUri) {
        hapticError();
        Alert.alert(t('takePhotoError', language), t('takePhotoErrorMsg', language));
        setIsCapturing(false);
        return;
      }

      // 찍은 사진으로도 방위를 맞춥니다 — 기다리지 않습니다(저장 흐름을 늦추지 않게).
      if (visionSensor) {
        runVisionOnPhoto(photo.uri, photo.exif, visionSensor, visionSpeed, visionWhen)
          .then(msg => setVisionStatus(msg))
          .catch(() => {});
      }

      // 촬영 시점의 실제 물리 시각 강제 (타임머신 시간으로 인해 더미 대낮이 그려지는 오류 수정)
      const captureTime = new Date();
      const currentSunPos = getSunPosition(captureTime, latitude, longitude);

      // 날씨 데이터 추출 로직
      let humidity = 50;
      // 대기질 API 의 실제 PM2.5(µg/m³). 받지 못하면 null — 예전처럼 β 에서 지어내지 않습니다
      // (예전 식 `β × 280` 은 측정값이 아니었는데 사진 도장에 µg 단위로 찍혔습니다).
      let pm25: number | null = null;
      let description = currentEnhancement.description || 'Clear';

      const getDistanceMeters = (lat1: number, lon1: number, lat2: number, lon2: number) => {
        const R = EARTH_RADIUS_M;
        const dLat = ((lat2 - lat1) * Math.PI) / 180;
        const dLon = ((lon2 - lon1) * Math.PI) / 180;
        const a =
          Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos((lat1 * Math.PI) / 180) *
            Math.cos((lat2 * Math.PI) / 180) *
            Math.sin(dLon / 2) *
            Math.sin(dLon / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
      };

      let nearestWeather = null;
      let minDist = Infinity;
      const TIME_LIMIT = 1800000; // 30분
      for (const item of weatherCacheList) {
        const dist = getDistanceMeters(latitude, longitude, item.latitude, item.longitude);
        const age = Date.now() - item.timestamp;
        if (dist < minDist && age <= TIME_LIMIT) {
          minDist = dist;
          nearestWeather = item;
        }
      }

      // 1. 캐시가 없는 경우 실시간으로 날씨 정보를 불러와 캐시에 저장
      if (!nearestWeather) {
        try {
          if (__DEV__) {
            console.log('[SunCamera] No valid weather cache. Fetching weather on the fly...');
          }
          const weatherData = await fetchDayWeatherRing(latitude, longitude, captureTime);
          if (weatherData && weatherData.length > 0 && !(weatherData as any)[0]?.isFallback) {
            // 예전에는 +9시간을 박아 넣어 한국 밖에서는 엉뚱한 날짜가 나왔고,
            // 같은 키를 만드는 useCelestialStore 와도 어긋났습니다(§59).
            const dateStr = localDateString(captureTime);
            const newCacheItem = {
              // ⚠ 스토어와 **같은 함수**로 만듭니다. 한쪽만 고치면 §59 의
              //   "키가 어긋난다" 가 그대로 재발합니다.
              key: weatherCacheKey(latitude, longitude, dateStr),
              data: weatherData,
              timestamp: Date.now(),
              latitude,
              longitude
            };
            addWeatherCache(newCacheItem);
            nearestWeather = newCacheItem;
          }
        } catch (fetchErr) {
          console.warn('[SunCamera] Failed to fetch weather on the fly:', fetchErr);
        }
      }

      // 저장하는 예보 원본(rawWeatherData)은 그대로, 값은 화면과 같은 관측 보정으로.
      const shotPath = nearestWeather?.data?.length
        ? observedPath(nearestWeather.data as CloudPathData[], { lat: latitude, lon: longitude, groundM: Number(cameraSimState.terrain?.observerElevation) || 0 })
        : null;

      let prediction: any = null;

      if (shotPath) {
        const interpolated = getInterpolatedWeather(shotPath, captureTime);
        if (interpolated && interpolated.length > 0) {
          const obs = interpolated[0];
          humidity = obs.humidity != null ? Math.round(obs.humidity) : 50;
          
          prediction = predictSunset(
            shotPath,
            captureTime,
            currentSunPos.altitude,
            obs.visibility,
            obs.humidity,
            latitude,
            0,
            undefined,
            currentSunPos.azimuth
          );
          if (prediction) {
            pm25 = obs.pm25 != null && Number.isFinite(obs.pm25) ? Math.round(obs.pm25) : null;
            description = prediction.description || 'Clear';
          }
        }
      } else {
        // 2. 날씨 정보를 가져오는 데 최종 실패한 경우에도, 현재 시간의 태양 고도에 상응하는
        // 물리 기반의 맑은 하늘(Clear) 예측 그라데이션 값을 생성하여 더미 대신 정상 시뮬레이션 렌더링을 유도
        prediction = predictSunset(
          [],
          captureTime,
          currentSunPos.altitude,
          15000, // 기본 시정 15km
          50,    // 기본 습도 50%
          latitude,
          0
        );
        if (prediction) {
          description = prediction.description || 'Clear';
        }
      }

      // Skia GPU 광학 렌즈 · 전면 필터 · 필름 모드 적용
      const obsForOptics = shotPath
        ? getInterpolatedWeather(shotPath, captureTime)[0]
        : undefined;
      const optWinds = resolveLayerWinds(obsForOptics).winds;
      const optWindLayers: WindLayerInput[] = [
        { altitudeM: (obsForOptics?.layerAltLowKm ?? 1.5) * 1000, windFromDeg: optWinds.low.bearingDeg, speedMs: optWinds.low.speedKmh / 3.6, weight: Math.max(0.15, (obsForOptics?.low ?? 30) / 100) },
        { altitudeM: (obsForOptics?.layerAltMidKm ?? 5.5) * 1000, windFromDeg: optWinds.mid.bearingDeg, speedMs: optWinds.mid.speedKmh / 3.6, weight: Math.max(0.15, (obsForOptics?.mid ?? 30) / 100) },
        { altitudeM: (obsForOptics?.layerAltHighKm ?? 9.5) * 1000, windFromDeg: optWinds.high.bearingDeg, speedMs: optWinds.high.speedKmh / 3.6, weight: Math.max(0.15, (obsForOptics?.high ?? 30) / 100) },
      ];
      const optCloudCover = typeof obsForOptics?.total === 'number' ? obsForOptics.total / 100 : 0.3;
      const optAod = typeof obsForOptics?.aod550 === 'number' ? obsForOptics.aod550 : 0.25;

      const isLowSpec = useCelestialStore.getState().graphicsQuality === 'low';
      const effectiveGearForCapture: CameraGearBagState = isLowSpec
        ? { ...gear, lensMount: 'standard', verticalShift: false }
        : gear;
      const optResult = await applyOpticalGearToPhoto(rawInputUri, {
        gear: effectiveGearForCapture,
        attitude: attSnap,
        intrinsics: optics.k,
        horizon: horizonRef.current ?? terrainSamplerRef.current?.horizon ?? null,
        elev: terrainSamplerRef.current?.elev ?? null,
        eyeElevM: terrainSamplerRef.current?.eyeElevM ?? (Number(cameraSimState.terrain?.observerElevation) || 35),
        sunAzDeg: currentSunPos.azimuth,
        sunAltDeg: currentSunPos.altitude,
        aod: optAod,
        humidityPct: humidity,
        cloudCover01: optCloudCover,
        windLayers: optWindLayers,
      });

      let finalOpticalUri = optResult.uri;

      // 블루아워 + 야간 시간차 정합: 첫 촬영은 앵커 저장 후 뷰파인더 유지, 두 번째 촬영은 3D 능선 경계 합성
      if (gear.filmBack === 'timeShift') {
        const cols = 64;
        const xs = Array.from({ length: cols }, (_, i) => ((i + 0.5) / cols) * optics.k.width);
        const hProf = horizonRef.current ?? { stepDeg: 5, elevDeg: new Float32Array(72).fill(0) };
        const skyPx = predictSkyline(hProf, attSnap, optics.k, xs);
        const yNorm = new Float32Array(cols);
        for (let i = 0; i < cols; i++) {
          yNorm[i] = Number.isFinite(skyPx[i]) ? skyPx[i] / Math.max(1, optics.k.height) : Number.NaN;
        }
        const savedAnchor = timeShiftAnchorRef.current;
        if (!savedAnchor) {
          const anchor = createSkylineAnchor(yNorm, attSnap, captureTime.getTime());
          setTimeShiftAnchor({ anchor, uri: finalOpticalUri });
          setIsCapturing(false);
          Alert.alert(
            L3(language, '블루아워 앵커 저장됨', 'Blue-Hour Anchor Saved', 'アンカー保存済み'),
            L3(language, '야간에 같은 장소에서 능선을 96% 이상 맞추면 자동 촬영 후 합성합니다.', 'At night, align the ridgeline to 96%+ to auto-capture & composite.', '夜間同じ場所で稜線を96%以上合わせると自動撮影して合成します。'),
          );
          return;
        }
        const match = matchSkylineAnchor(savedAnchor.anchor, yNorm, attSnap);
        finalOpticalUri = await blendTimeShiftBlueHourAndNight(
          savedAnchor.uri,
          finalOpticalUri,
          yNorm,
          match.alignOffsetUv,
        );
        setTimeShiftAnchor(null);
      }

      setCapturedZoneHist(optResult.zoneHistogram);

      // Skia 워터마크 스탬프 찍기
      const stampedUri = await stampPhoto(
        finalOpticalUri,
        latitude,
        longitude,
        currentSunPos.altitude,
        humidity,
        pm25,
        description,
        language,
        usedNativeManual ? exposure : effectivePreviewExposure,
        usedNativeManual ? null : manualWbTint
      );

      // EXIF 메타데이터 구성 (태양 위치 물리값 및 이미지 인핸스먼트 지표 결합)
      const metadata = {
        UserComment: JSON.stringify({
          source: 'SolarPath AR Camera',
          timestamp: captureTime.toISOString(),
          location: { latitude, longitude },
          sun: { altitude: currentSunPos.altitude, azimuth: currentSunPos.azimuth },
          filter: {
            scene: description,
            brightness: currentEnhancement.brightness,
            contrast: currentEnhancement.contrast,
            saturation: currentEnhancement.saturation,
            warmth: currentEnhancement.warmth
          }
        })
      };

      // 갤러리에 저장 및 EXIF 기록 시뮬레이션 로깅
      if (__DEV__) {
        console.log('[SolarPath EXIF Metadata Injection Success]', metadata);
      }

      // 1. 셔터 직전에 못 찍었으면 여기서 한 번 더 시도합니다.
      // ⚠ await 뒤에는 ref 를 다시 읽습니다 — 기다리는 동안 카메라를 닫으면 null 입니다.
      {
        const sky = getPrimarySky();
        if (!simUri && sky) {
          const r = await sky.renderRemote(simView, { waitMs: 4000 });
          if (r.uri) { simNotReadyPhase = null; simRenderState = r.state; simUri = r.uri; simBufMean = sky.getLastBufferMean(); simFailReason = null; }
          else if (!r.ready) simNotReadyPhase = r.state?.volPhase ?? 'unknown';
          else simFailReason = r.error ?? simFailReason;
        }
      }
      if (!simUri && simNotReadyPhase) {
        // 상태별 사유: creating/updating 은 '준비 중', failed 는 '실패'(기다려도 안 됨), running 인데 장면이 없으면 '예보 대기'.
        simFailReason = simNotReadyPhase === 'failed'
          ? L3(language, '볼륨 하늘 생성 실패 — 하늘 화면의 개발 패널에서 사유 확인', 'Volumetric sky failed — see dev panel on the sky screen', 'ボリューム空の生成に失敗 — 空画面の開発パネルで理由を確認')
          : simNotReadyPhase === 'running'
            ? L3(language, '볼륨 하늘은 켜졌지만 예보 장면이 아직 없음', 'Volumetric sky on, but no forecast scene yet', 'ボリューム空は有効だが予報シーンがまだない')
            : L3(language, `볼륨 하늘이 아직 만들어지지 않음(${simNotReadyPhase})`, `Volumetric sky not ready yet (${simNotReadyPhase})`, `ボリューム空がまだ準備できていません(${simNotReadyPhase})`);
      }
      // ⚠ **스토어의 currentSimulationUri 를 대체품으로 쓰지 않습니다.**
      //   그 값은 `generateSimulationImage` 가 만드는데, 지금 그 함수는
      //   `getSafeBase64JpegPixel()` 을 그대로 돌려주는 **더미**입니다 —
      //   1×1 화소 JPEG 한 장. 그걸 cover 로 늘려 "3D 시뮬레이션 예측"
      //   이라고 붙이면 단색 사각형을 예측 결과라고 내보이는 셈입니다.
      //   못 찍었으면 못 찍었다고 적는 편이 낫습니다.
      if (!simUri && !simFailReason) simFailReason = L3(language, '알 수 없는 이유로 스냅샷 실패', 'Snapshot failed for an unknown reason', '不明な理由でスナップショットに失敗');

      // 2. 메타데이터 수집 (로우 기상데이터, 보간 구름데이터, 좌표, 시각 일괄 패키징)
      const weatherInfo = {
        humidity,
        pm25,
        description,
        latitude,
        longitude,
        timestamp: captureTime.getTime(),
        rawWeatherData: nearestWeather ? nearestWeather.data : null,
        interpolatedWeatherData: shotPath ? getInterpolatedWeather(shotPath, captureTime) : []
      };

      const simulationSample = {
        brightness: currentEnhancement.brightness,
        contrast: currentEnhancement.contrast,
        saturation: currentEnhancement.saturation,
        warmth: currentEnhancement.warmth,
        sunAltitude: currentSunPos.altitude,
        sunAzimuth: currentSunPos.azimuth
      };

      // 3. 기상 정보 QR 페이로드 생성
      let qrPayload: string | null = null;
      try {
        const obsData = shotPath ? getInterpolatedWeather(shotPath, captureTime)[0] : undefined;
        const windsInfo = resolveLayerWinds(obsData);
        qrPayload = encodeSimReportPayload(
          buildSimReportPayload({
            simTimeMs: captureTime.getTime(),
            latitude,
            longitude,
            // 예전에는 0 을 박아 두어 보고서만 보고는 산 위 관측인지 알 수 없었습니다.
            observerElevM: Number(cameraSimState.terrain?.observerElevation) || 0,
            sunAltDeg: currentSunPos.altitude,
            sunAzDeg: currentSunPos.azimuth,
            obs: obsData,
            windSpeedKmh: windsInfo.winds.low.speedKmh,
            windBearingDeg: windsInfo.winds.low.bearingDeg,
            windSynthetic: !windsInfo.measured,
            view: simRenderState?.view,
            slab: simRenderState?.slab,
            volPhase: simRenderState?.volPhase,
            scene: simRenderState?.scene,
            glMean: simBufMean,
          })
        );
      } catch (qrErr) {
        console.warn('[SunCamera] Failed to build QR payload:', qrErr);
      }

      // 4. 임시 상태에 저장하여 프리뷰 화면 전환
      setCapturedWeatherInfo(weatherInfo);
      setCapturedSimSample(simulationSample);
      setCapturedSunXY(visionSensor
        ? sunFractionInPhoto(currentSunPos.azimuth, currentSunPos.altitude, visionSensor, measuredHfov ?? DEFAULT_SENSOR_SHORT_FOV_DEG, currentMagnification)
        : null);
      setPreviewUri(stampedUri);
      setSimPreviewUri(simUri || null);
      setSimPreviewError(simUri ? null : simFailReason);
      setSimNotReady(!simUri && simNotReadyPhase != null && simNotReadyPhase !== 'failed');
      setSimBufferMean(simBufMean);
      setCapturedQrData(qrPayload);
      
      // 초기 점수 리셋
      setLandscapeScore(5);
      setWeatherScore(5);
      
      setIsCapturing(false);

    } catch (error) {
      console.warn('[SunCamera] Capture error:', error);
      hapticError();
      Alert.alert(t('takePhotoError', language), t('takePhotoErrorMsg', language));
      setIsCapturing(false);
    }
  }, [isCapturing, currentEnhancement, latitude, longitude, sunPos, weatherCacheList, currentTime, language, sensorAttitudeNow, runVisionOnPhoto, cameraSimState, measuredHfov, currentMagnification, optics.k, effectiveAz, effectivePitch, exposure]);

  const expoAdvice = useMemo(() => adviseExposure(sunPos.altitude, { maxShutterS: 1 }), [sunPos.altitude]);
  const manualEvOffset = useMemo(
    () => computeManualEvOffset(expoAdvice, manualPhotoIso, manualPhotoShutterS),
    [expoAdvice, manualPhotoIso, manualPhotoShutterS],
  );
  const effectivePreviewExposure = useMemo(
    () => Math.max(-1, Math.min(1, exposure + manualEvOffset * 0.18)),
    [exposure, manualEvOffset],
  );
  const manualWbTint = useMemo(() => wbTintColor(manualPhotoWb), [manualPhotoWb]);
  const lensOptions = useMemo<LensOption[]>(() => {
    if (Platform.OS === 'ios') {
      const metaFor = (id: string): Pick<LensOption, 'label' | 'kind'> => {
        if (id === 'builtInUltraWideCamera') return { label: L3(language, '초광각', 'Ultra Wide', '超広角'), kind: 'ultrawide' };
        if (id === 'builtInWideAngleCamera') return { label: L3(language, '광각', 'Wide', '広角'), kind: 'wide' };
        if (id === 'builtInTelephotoCamera') return { label: L3(language, '망원', 'Tele', '望遠'), kind: 'tele' };
        return { label: id, kind: 'wide' };
      };
      return iosLenses.map(id => ({ id, ...metaFor(id) }));
    }
    return rearLenses.map(l => {
      const kind = l.focal35mm < 18
        ? 'ultrawide'
        : l.focal35mm <= 34
          ? 'wide'
          : l.focal35mm <= 85
            ? 'tele'
            : 'supertele';
      const role = kind === 'ultrawide'
        ? L3(language, '초광각', 'Ultra Wide', '超広角')
        : kind === 'wide'
          ? L3(language, '광각', 'Wide', '広角')
          : kind === 'tele'
            ? L3(language, '망원', 'Tele', '望遠')
            : L3(language, '초망원', 'Tele+', '超望遠');
      return { id: l.cameraId, label: role, sub: `${Math.round(l.focal35mm)}mm`, kind };
    });
  }, [iosLenses, rearLenses, language]);
  const activeLensId = useMemo(() => {
    if (selectedLensId && lensOptions.some(l => l.id === selectedLensId)) return selectedLensId;
    if (Platform.OS === 'ios' && lensOptions.some(l => l.id === 'builtInWideAngleCamera')) return 'builtInWideAngleCamera';
    return lensOptions[0]?.id ?? null;
  }, [selectedLensId, lensOptions]);

  return { handleCapture, expoAdvice, manualEvOffset, effectivePreviewExposure, manualWbTint, lensOptions, activeLensId };
}
export type C7 = C6 & ReturnType<typeof useSunShoot>;

export function useSunAstro(c: C7) {
  const { astroMonochromeRedRef, setAstroMonochromeRed, astroSimParamsRef, setAstroProgress, previewUri, isCapturing, astroBusyRef, language, astroAbortRef, astroStopEarlyRef, astroCountdownSkipRef, setAstroStopEarlyReq, setAstroResult, setSimPreviewUri, setSimPreviewError, setAstroSaved, setIsCapturing, astroSettingsRef, astroShotSummary, setAstroNightPhase, setAstroCountdownSec, gyroBurstPeakRef, sensorAttitudeNow, effectiveAz, effectivePitch, currentTime, horizonRef, latitude, longitude, selectedLensId, simVFovDeg, gearBagRef, camInterpolated, optics, terrainSamplerRef, setAstroResultIso, astroResult, astroSaving, astroSaved, setAstroSaving, mediaPermission, requestMediaPermission, isUploading, setIsUploading, addMyPhoto, landscapeScore, weatherScore, capturedWeatherInfo, capturedSimSample, simPreviewUri, setPreviewUri, setCapturedQrData, setCapturedZoneHist, visible, cameraPermission, requestCameraPermission, handleCapture, startTimelapse, timelapseMode, activeTlPlanRef, cameraTab, cameraScene } = c;
  const appActive = useAppActive();
  const handleAstroToggleRed = useCallback(() => {
    const next = !astroMonochromeRedRef.current;
    astroMonochromeRedRef.current = next;
    setAstroMonochromeRed(next);
    const sp = astroSimParamsRef.current;
    const ap = resolveCameraQualityProfile({ mode: astroSettingsRef.current.mode === 'tracked' ? 'astro_tracked' : 'astro_trails', sunAltDeg: -18, iso: astroShotSummary.clampedIso, exposureGainHint: Math.min(2.6, sp.exposureGain * 0.85) });
    renderAstroStackPreviewAsync({
      maxLongEdge: 640, stretchGain: ap.stretchGain, asinhStrength: ap.asinhStrength,
      subtractBlackPercentile: ap.subtractBlackPercentile, highlightRolloff: ap.highlightRolloff,
      shadowLift: ap.shadowLift, chromaDenoise: ap.chromaDenoiseStrength,
      starColorPreserve: ap.starColorPreserve, saturationBoost: ap.saturationBoost, monochromeRed: next,
    })
      .then(res => {
        if (res?.uri) {
          setAstroProgress(prev => (prev ? { ...prev, previewUri: res.uri } : prev));
        }
      })
      .catch(() => {});
  }, []);

  const handleAstroStart = useCallback(async () => {
    if (isCapturing || astroBusyRef.current) return;
    if (!isAstroCameraAvailable()) {
      Alert.alert(
        L3(language, '네이티브 천체 모듈 필요', 'Astro native module required', 'ネイティブ天体モジュールが必要'),
        L3(
          language,
          '16-bit Bayer RAW / 수동 장노출 합성은 Android 네이티브 빌드에서만 실행됩니다.',
          'Manual RAW long-exposure stacking requires the Android native build.',
          'RAW長時間露光の合成はAndroidネイティブビルドでのみ動作します。',
        ),
      );
      return;
    }

    Vibration.cancel();
    hapticShutter();
    astroAbortRef.current = false;
    astroStopEarlyRef.current = false;
    astroCountdownSkipRef.current = false;
    setAstroStopEarlyReq(false);
    setAstroProgress(null);
    setAstroResult(null);
    setSimPreviewUri(null);
    setSimPreviewError(null);
    setAstroSaved(false);
    setIsCapturing(true);

    // 1) CameraView를 먼저 내리고 검은색+빨간색 암적응 카운트다운 화면으로 전환
    const settingsSnap = { ...astroSettingsRef.current };
    const summarySnap = astroShotSummary;
    const simParamsSnap = computeAstroSimExposureParams(settingsSnap.durationSec, summarySnap.clampedIso);
    const delaySec = settingsSnap.countdownDelaySec;
    setAstroNightPhase('countdown');
    setAstroCountdownSec(delaySec);

    try {
      if (delaySec > 0) {
        const waitEnd = Date.now() + delaySec * 1000;
        while (Date.now() < waitEnd) {
          if (astroAbortRef.current) throw new Error('ASTRO_ABORTED');
          if (astroCountdownSkipRef.current) break;
          setAstroCountdownSec(Math.max(0.1, (waitEnd - Date.now()) / 1000));
          await new Promise(r => setTimeout(r, 120));
        }
      } else {
        // Android CameraView 언마운트가 Camera2 해제까지 닿도록 한 박자 양보
        await new Promise(r => setTimeout(r, 220));
      }
      if (astroAbortRef.current) throw new Error('ASTRO_ABORTED');

      setAstroNightPhase('capturing');
      gyroBurstPeakRef.current = 0;

      const startAtt = sensorAttitudeNow() ?? {
        yawDeg: effectiveAz,
        pitchDeg: effectivePitch,
        rollDeg: 0,
      };
      const startTimeMs = currentTime.getTime();
      const simMode =
        settingsSnap.mode === 'tracked'
          ? (settingsSnap.keepFixedGround ? 'tracked_fixed_ground' : 'tracked')
          : 'trails';
      const horizonSnap = horizonRef.current ?? await Promise.race([
        loadHorizon(latitude, longitude).catch(() => null),
        new Promise<null>(r => setTimeout(() => r(null), 1500)),
      ]);
      if (astroAbortRef.current) throw new Error('ASTRO_ABORTED');
      if (horizonSnap && !horizonRef.current) horizonRef.current = horizonSnap;

      const runRes = await runAstroCaptureStack({
        mode: settingsSnap.mode,
        cameraId: Platform.OS === 'android' ? (selectedLensId ?? undefined) : undefined,
        totalExposureSec: settingsSnap.durationSec,
        iso: summarySnap.clampedIso,
        subExposureSec: summarySnap.subExposureSecUsed,
        latitudeDeg: latitude,
        longitudeDeg: longitude,
        getAttitudeNow: () =>
          sensorAttitudeNow() ?? { yawDeg: effectiveAz, pitchDeg: effectivePitch, rollDeg: 0 },
        horizon: horizonSnap,
        preferRaw: settingsSnap.preferRaw,
        keepFixedGround: settingsSnap.keepFixedGround,
        lockFocusInfinity: settingsSnap.lockFocusInfinity,
        maxTrailPx: settingsSnap.maxTrailPx,
        rejectCloudyFrames: settingsSnap.rejectCloudyFrames,
        outputFormat: 'jpeg',
        stretchGain: Math.min(2.6, simParamsSnap.exposureGain * 0.85),
        consumeGyroPeakDegPerSec: () => {
          const peak = gyroBurstPeakRef.current;
          gyroBurstPeakRef.current = 0;
          return peak;
        },
        getPreviewMonochromeRed: () => astroMonochromeRedRef.current,
        previewIntervalFrames: 1,
        shouldAbort: () => astroAbortRef.current,
        shouldStopEarly: () => astroStopEarlyRef.current,
        onProgress: (p) => {
          setAstroProgress(p);
          if (p.lastShake?.severity === 'severe') hapticError();
        },
      });

      setAstroNightPhase('finalizing');

      // 시작 시선·시각·실제 노출시간 기준으로 3D 장노출 예측 스냅샷 생성 (별·달·구름 포함)
      let finalSimUri: string | null = null;
      let finalSimErr: string | null = null;
      const sky = getPrimarySky();
      if (sky) {
        const simRes = await sky.renderLongExposure(
          {
            az: startAtt.yawDeg,
            el: startAtt.pitchDeg,
            fov: simVFovDeg,
            rollDeg: startAtt.rollDeg,
          },
          {
            mode: simMode,
            startTimeMs,
            durationSec: Math.max(10, runRes.actualDurationSec || settingsSnap.durationSec),
            steps: simParamsSnap.stepsForFinal,
            exposureGain: simParamsSnap.exposureGain,
            starBoost: simParamsSnap.starBoost,
            shadowLift: simParamsSnap.shadowLift,
            settleFrames: 8,
            requireReady: false,
            waitMs: 5000,
            format: 'jpeg',
            compress: 0.9,
          },
        );
        finalSimUri = simRes.uri;
        finalSimErr = simRes.error;
      }

      const gearPost = gearBagRef.current;
      let finalAstroResult = runRes;
      if (hasActiveOpticalGear(gearPost)) {
        const obsAstro = camInterpolated[0];
        const aWinds = resolveLayerWinds(obsAstro).winds;
        const sunNow = getSunPosition(new Date(), latitude, longitude);
        const optAstro = await applyOpticalGearToPhoto(runRes.uri, {
          gear: { ...gearPost, filmBack: gearPost.filmBack === 'astroDual' ? 'natural' : gearPost.filmBack },
          attitude: startAtt,
          intrinsics: optics.k,
          horizon: horizonSnap ?? terrainSamplerRef.current?.horizon ?? null,
          elev: terrainSamplerRef.current?.elev ?? null,
          eyeElevM: terrainSamplerRef.current?.eyeElevM ?? 35,
          sunAzDeg: sunNow.azimuth,
          sunAltDeg: sunNow.altitude,
          aod: typeof obsAstro?.aod550 === 'number' ? obsAstro.aod550 : 0.25,
          humidityPct: typeof obsAstro?.humidity === 'number' ? obsAstro.humidity : 55,
          windLayers: [
            { altitudeM: 1500, windFromDeg: aWinds.low.bearingDeg, speedMs: aWinds.low.speedKmh / 3.6, weight: 0.34 },
            { altitudeM: 5500, windFromDeg: aWinds.mid.bearingDeg, speedMs: aWinds.mid.speedKmh / 3.6, weight: 0.33 },
            { altitudeM: 9500, windFromDeg: aWinds.high.bearingDeg, speedMs: aWinds.high.speedKmh / 3.6, weight: 0.33 },
          ],
        }).catch(() => null);
        if (optAstro?.uri) {
          finalAstroResult = { ...runRes, uri: optAstro.uri };
        }
      }

      setSimPreviewUri(finalSimUri);
      setSimPreviewError(finalSimErr);
      setAstroResultIso(summarySnap.clampedIso);
      setAstroResult(finalAstroResult);
      setAstroNightPhase(null);
    } catch (err: any) {
      setAstroNightPhase(null);
      if (err?.message !== 'ASTRO_ABORTED' && !astroAbortRef.current) {
        console.warn('[SunCamera] Astro capture error:', err);
        hapticError();
        Alert.alert(
          L3(language, '천체 촬영 오류', 'Astro Capture Error', '天体撮影エラー'),
          err?.message || L3(language, '촬영에 실패했습니다.', 'Capture failed.', '撮影に失敗しました。'),
        );
      }
    } finally {
      setIsCapturing(false);
    }
  }, [
    isCapturing,
    language,
    astroShotSummary,
    sensorAttitudeNow,
    effectiveAz,
    effectivePitch,
    currentTime,
    latitude,
    longitude,
    simVFovDeg,
  ]);

  const handleSaveAstroPng = useCallback(async () => {
    if (!astroResult || astroSaving || astroSaved) return;
    setAstroSaving(true);
    try {
      const granted = mediaPermission?.granted || (await requestMediaPermission()).granted;
      if (!granted) {
        Alert.alert(
          L3(language, '저장 권한 필요', 'Permission required', '保存権限が必要'),
          L3(language, '무손실 PNG를 저장하려면 사진 라이브러리 권한을 허용해 주세요.', 'Allow photo library permission to save the lossless PNG.', '無損失PNGの保存には写真ライブラリの権限が必要です。'),
        );
        return;
      }
      await MediaLibrary.saveToLibraryAsync(astroResult.uri);
      setAstroSaved(true);
      hapticShutter();
    } catch (e: any) {
      hapticError();
      Alert.alert(
        L3(language, 'PNG 저장 실패', 'Failed to save PNG', 'PNG保存失敗'),
        e?.message || 'Unknown error',
      );
    } finally {
      setAstroSaving(false);
    }
  }, [astroResult, astroSaving, astroSaved, mediaPermission, requestMediaPermission, language]);

  // 기기 갤러리 및 로컬 기록 저장 처리 (Firebase 업로드 제거)
  const handleUpload = useCallback(async () => {
    if (!previewUri || isUploading) return;

    setIsUploading(true);

    try {
      const granted = mediaPermission?.granted || (await requestMediaPermission()).granted;
      if (!granted) {
        Alert.alert(
          L3(language, '저장 권한 필요', 'Permission required', '保存権限が必要'),
          L3(
            language,
            '촬영한 사진을 기기에 저장하려면 사진 라이브러리 권한을 허용해 주세요.',
            'Please allow photo library permission to save the photo to your device.',
            '撮影した写真を端末に保存するには写真ライブラリの権限を許可してください。',
          ),
        );
        setIsUploading(false);
        return;
      }

      let finalSaveUri = previewUri;
      if (previewUri.startsWith('data:')) {
        const base64Data = previewUri.split(';base64,')[1];
        const tempFileUri = `${FileSystem.cacheDirectory}stamped_photo_${Date.now()}.jpg`;
        await FileSystem.writeAsStringAsync(tempFileUri, base64Data, {
          encoding: FileSystem.EncodingType.Base64,
        });
        finalSaveUri = tempFileUri;
      }

      await MediaLibrary.saveToLibraryAsync(finalSaveUri);

      const locationName = `${latitude.toFixed(4)}°, ${longitude.toFixed(4)}°`;
      await addMyPhoto(
        finalSaveUri,
        latitude,
        longitude,
        locationName,
        landscapeScore,
        weatherScore,
        capturedWeatherInfo,
        capturedSimSample,
        simPreviewUri || undefined,
      );

      hapticShutter();
      Alert.alert(
        L3(language, '저장 완료', 'Saved', '保存完了'),
        L3(language, '촬영한 사진을 기기 갤러리에 저장했습니다.', 'Saved the photo to your device gallery.', '撮影した写真を端末のギャラリーに保存しました。'),
      );

      setPreviewUri(null);
      setSimPreviewUri(null);
      setCapturedQrData(null);
      setCapturedZoneHist(null);
      setIsUploading(false);
    } catch (saveError: any) {
      console.error('[SunCamera] Device save failed:', saveError);
      hapticError();
      Alert.alert(
        L3(language, '저장 실패', 'Save failed', '保存失敗'),
        (saveError?.message || 'Unknown error'),
      );
      setIsUploading(false);
    }
  }, [previewUri, simPreviewUri, landscapeScore, weatherScore, capturedWeatherInfo, capturedSimSample, mediaPermission, requestMediaPermission, latitude, longitude, addMyPhoto, isUploading, language]);

  // 권한 요청: 권한 확인이 끝난 뒤 실제로 미허용 상태일 때만 1회 요청
  const scrubDayStartRef = useRef(0);
  const permRequestedRef = useRef(false);
  useEffect(() => {
    if (!visible) { permRequestedRef.current = false; return; }
    if (cameraPermission && !cameraPermission.granted && !permRequestedRef.current) { permRequestedRef.current = true; requestCameraPermission(); }
  }, [visible, cameraPermission, requestCameraPermission]);

  // 장면 줄의 "자동 시작": 사용자가 한 번 눌러 예약하면, 샌드박스에서 고른 시각에 현재 모드(사진 · 천체 · 타임랩스) 촬영을 자동 시작합니다.
  const [autoStartAt, setAutoStartAt] = useState<number | null>(null);
  const [autoNowMs, setAutoNowMs] = useState(() => Date.now());
  const handleCaptureRef = useRef(handleCapture);
  handleCaptureRef.current = handleCapture;
  const handleAstroStartRef = useRef(handleAstroStart);
  handleAstroStartRef.current = handleAstroStart;
  const startTimelapseRef = useRef(startTimelapse);
  startTimelapseRef.current = startTimelapse;
  const runScheduledCapture = useCallback(() => {
    if (timelapseMode) {
      const plan = activeTlPlanRef.current ?? planTimelapse({ totalMin: 60, videoSec: 10, fps: 30, kind: 'plain', stackSize: 1 });
      startTimelapseRef.current(plan);
    } else if (cameraTab === 'astro') {
      handleAstroStartRef.current();
    } else {
      handleCaptureRef.current();
    }
  }, [timelapseMode, cameraTab]);
  const runScheduledCaptureRef = useRef(runScheduledCapture);
  runScheduledCaptureRef.current = runScheduledCapture;
  useEffect(() => {
    if (!visible || !cameraScene || !appActive) return undefined;
    setAutoNowMs(Date.now());
    const id = setInterval(() => setAutoNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [visible, cameraScene, appActive]);
  useEffect(() => {
    if (autoStartAt != null && autoStartDue(autoStartAt, autoNowMs)) {
      setAutoStartAt(null);
      runScheduledCaptureRef.current();
    }
  }, [autoStartAt, autoNowMs]);

  return { handleAstroToggleRed, handleAstroStart, handleSaveAstroPng, handleUpload, scrubDayStartRef, autoStartAt, setAutoStartAt, autoNowMs, setAutoNowMs, handleCaptureRef, handleAstroStartRef, startTimelapseRef, runScheduledCapture, runScheduledCaptureRef };
}
export type C8 = C7 & ReturnType<typeof useSunAstro>;
