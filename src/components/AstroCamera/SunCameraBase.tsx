/**
 * SunCameraBase.tsx — SunCamera 의 한 덩어리: 화면 크기 · 권한 · 카메라 상태 · 확대 · 핀치/끌기와 노출 막대 손놀림.
 *
 * SunCamera.tsx 본문에서 문장을 **그대로** 옮긴 단계 함수(2026-12-09 분해). 효과 · 훅 호출 순서는 원래와 같고, 앞 단계의 이름은 인자 `c` 로 받고
 * 뒤 단계가 쓸 이름은 돌려줍니다. 렌더 고정 시험: tools/audit/golden-sun-camera.js.
 */
import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { Dimensions, Platform, PanResponder, StatusBar } from 'react-native';
import Constants from 'expo-constants';
import { Camera, CameraView, useCameraPermissions, CameraType } from 'expo-camera';

/** 카메라 권한 상태 캐시 — 사진 화면 마운트 직후 useCameraPermissions()가 null인 첫 프레임에 권한 화면이 깜빡이지 않도록 합니다. */
let cachedCameraGranted: boolean | null = null;
if (Platform.OS !== 'web') {
  Camera.getCameraPermissionsAsync?.()
    .then((res) => {
      if (res) cachedCameraGranted = !!res.granted;
    })
    .catch(() => {});
}
import { attitudeFromEuler, type HorizonProfile } from '../../utils/photo/arVision';
import { type TerrainSamplerData } from '../../utils/photo/arVisionNative';
import * as MediaLibrary from 'expo-media-library';
import { useSunCameraSensors } from '../../hooks/useSunCameraSensors';
import { EXPOSURE_TRACK_H } from './SunCamera.styles';
import { useCelestialStore } from '../../store/useCelestialStore';
import { getPrimarySky } from '../SkyScene3D/primarySky';
import { previewOptics, DEFAULT_SENSOR_SHORT_FOV_DEG } from '../../utils/photo/cameraOverlay';
import { type AstroCameraCapabilities, type RearLensInfo } from '../../../modules/astro-camera';
import { type PhotoWbPreset } from '../../utils/photo/exposureAdvice';
import type { C0 } from './SunCameraShared';
import { type CameraViewMode } from './SunCameraShared';

export function useSunBase(c: C0) {
  const { onViewModeChange } = c;
  const { width: W, height: H } = Dimensions.get('window');
  // 전체 화면 카메라 — 안드로이드에서는 App.tsx의 paddingTop(statusBarHeight)과 동일하게 알림바 아래부터 시작해
  // SkyScene3D와 장노출 스냅샷(longExpPreviewUri)의 시작 y좌표·높이(위상)를 1px 오차 없이 일치시킨다.
  const androidStatusBarH = Platform.OS === 'android'
    ? (Constants.statusBarHeight || StatusBar.currentHeight || 0)
    : 0;
  const TOP_INSET = Platform.OS === 'ios'
    ? Math.max(Constants.statusBarHeight ?? 44, 48) + 10
    : 4;
  const [rootH, setRootH] = useState(H);
  // 유리 막대(고정부 + 손잡이 줄)의 높이 — 카메라가 화면 전체를 채우므로 막대 위에 떠 있는 것(천체 설정 · 방위 눈금)을 그만큼 올립니다.
  const [dockInset, setDockInset] = useState(150);
  const [stageLayoutH, setStageLayoutH] = useState(Math.max(240, H - 220));
  const stageLayoutHRef = useRef(stageLayoutH);
  stageLayoutHRef.current = stageLayoutH;
  /** 방위 눈금 자리(무대 아래에서) */
  const RULER_FROM_BOTTOM = 44;

  const addMyPhoto = useCelestialStore(s => s.addMyPhoto);
  const weatherCacheList = useCelestialStore(s => s.weatherCacheList);
  const addWeatherCache = useCelestialStore(s => s.addWeatherCache);
  const terrainCacheList = useCelestialStore(s => s.terrainCacheList);
  const language = useCelestialStore(s => s.language);
  // 3D 예측은 하늘 화면의 장면을 공유해 그립니다(primarySky.ts).
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  useEffect(() => {
    if (cameraPermission) cachedCameraGranted = !!cameraPermission.granted;
  }, [cameraPermission]);
  const cameraPermGranted = cameraPermission ? cameraPermission.granted : cachedCameraGranted === true;
  const cameraPermPending = !cameraPermission && cachedCameraGranted !== true;
  const [mediaPermission, requestMediaPermission] = MediaLibrary.usePermissions({ writeOnly: true });
  const cameraRef = useRef<CameraView>(null);

  const [cameraFacing, setCameraFacing] = useState<CameraType>('back');
  const cameraFacingRef = useRef<CameraType>(cameraFacing);
  cameraFacingRef.current = cameraFacing;
  const [currentMagnification, setCurrentMagnification] = useState(1.0);
  const [exposure, setExposure] = useState(0); // -1.0 ~ 1.0 (디폴트 0)
  const [manualPhotoIso, setManualPhotoIso] = useState<number | null>(null);
  const [manualPhotoShutterS, setManualPhotoShutterS] = useState<number | null>(null);
  const [manualPhotoWb, setManualPhotoWb] = useState<PhotoWbPreset | null>(null);
  const [nativePhotoBusy, setNativePhotoBusy] = useState(false);

  // 뷰 모드 ('camera': 실카메라, 'blend': 카메라+3D 반투명 겹쳐보기, 'sim': 60fps 3D 시뮬)
  const [viewMode, setViewMode] = useState<CameraViewMode>('camera');
  const viewModeRef = useRef<CameraViewMode>(viewMode);
  viewModeRef.current = viewMode;
  useEffect(() => {
    onViewModeChange?.(viewMode);
  }, [viewMode, onViewModeChange]);

  // 방향 고정(Freeze): 폰을 내려도 고정된 방위/앙각에서 배율·시간·장노출 프리뷰를 탐색 가능
  const [frozenView, setFrozenView] = useState<{ azDeg: number; elDeg: number; rollDeg: number } | null>(null);
  const frozenViewRef = useRef(frozenView);
  frozenViewRef.current = frozenView;
  const [isInteracting, setIsInteracting] = useState(false);

  const [astroCaps, setAstroCaps] = useState<AstroCameraCapabilities>({
    available: false, cameraId: '', hardwareLevel: -1, rawSupported: false, manualSensorSupported: false,
    minExposureMs: 100, maxExposureMs: 30000, minIso: 100, maxIso: 6400,
    focalLengthMm: 4.5, focal35mm: 24, hfovDeg: 65, minZoomRatio: 1, maxZoomRatio: 5, sensorOrientation: 90,
    supportsFocusDistance: false, rawWidth: 0, rawHeight: 0, yuvWidth: 0, yuvHeight: 0,
  });
  const [rearLenses, setRearLenses] = useState<RearLensInfo[]>([]);
  const [iosLenses, setIosLenses] = useState<string[]>([]);
  const [selectedLensId, setSelectedLensId] = useState<string | null>(null);
  const [androidMaxZoomRatio, setAndroidMaxZoomRatio] = useState(5.0);
  const hardwareMaxZoomRatio = useMemo(() => {
    if (Platform.OS !== 'android') return 5.0;
    const wide = rearLenses.find(l => l.focal35mm >= 18 && l.focal35mm <= 34) ?? rearLenses[0];
    return Math.max(1.0, wide?.maxZoomRatio ?? astroCaps.maxZoomRatio ?? androidMaxZoomRatio);
  }, [rearLenses, astroCaps.maxZoomRatio, androidMaxZoomRatio]);
  const maxUiMag = Platform.OS === 'android'
    ? Math.max(5, Math.min(10, Math.floor(hardwareMaxZoomRatio)))
    : 5;
  const maxUiMagRef = useRef(maxUiMag);
  maxUiMagRef.current = maxUiMag;
  const magnificationRef = useRef(currentMagnification);
  magnificationRef.current = currentMagnification;

  // 배율 직접 설정 (1x ~ 기기 지원 maxUiMag; ExpoCameraView 안드로이드는 zoom = mag / maxZoomRatio 선형 매핑)
  const setMagnification = useCallback((mag: number) => {
    const clampedMag = Math.max(1.0, Math.min(maxUiMagRef.current, mag));
    setCurrentMagnification(Math.round(clampedMag * 100) / 100);
  }, []);
  const cameraViewZoom = useMemo(() => {
    if (Platform.OS === 'android') {
      if (currentMagnification <= 1.01) return 0;
      return Math.min(1, currentMagnification / Math.max(1, hardwareMaxZoomRatio));
    }
    return Math.max(0, Math.min(1, (currentMagnification - 1.0) / 4.0));
  }, [currentMagnification, hardwareMaxZoomRatio]);

  const initialZoom = useRef(0);
  const initialDistance = useRef(0);
  const panStartView = useRef<{ azDeg: number; elDeg: number; rollDeg: number } | null>(null);
  const opticsRef = useRef({ hFovDeg: 50, vFovDeg: 65, simVFovDeg: 85 });

  // 1. Pinch Zoom + 1-finger Pan (시뮬/방향고정 시 터치 드래그로 구도 미세 조정)
  const [measuredHfov, setMeasuredHfov] = useState<number | null>(null);

  // 촬영 상태
  const centerOffsetYFrac = rootH > 0 && stageLayoutH > 0 ? (rootH - stageLayoutH) / (2 * rootH) : 0;
  const centerOffsetYFracRef = useRef(0);
  const optics = useMemo(
    () => previewOptics(W, stageLayoutH, measuredHfov ?? DEFAULT_SENSOR_SHORT_FOV_DEG, currentMagnification),
    [W, stageLayoutH, measuredHfov, currentMagnification],
  );
  // SkyScene3D는 전체 화면(W × rootH)으로 그려지므로, 가로 화각(hFovDeg)이 실카메라 스테이지(W × stageLayoutH)와 일치하도록 세로 FOV를 환산합니다.
  const simVFovDeg = useMemo(() => {
    const tanH = Math.tan(((optics.hFovDeg / 2) * Math.PI) / 180);
    const fullAspect = Math.max(1, rootH) / Math.max(1, W);
    const vRad = 2 * Math.atan(tanH * fullAspect);
    return Math.min(120, Math.max(10, (vRad * 180) / Math.PI));
  }, [optics.hFovDeg, rootH, W]);

  return { W, H, androidStatusBarH, TOP_INSET, rootH, setRootH, dockInset, setDockInset, stageLayoutH, setStageLayoutH, stageLayoutHRef, RULER_FROM_BOTTOM, addMyPhoto, weatherCacheList, addWeatherCache, terrainCacheList, language, cameraPermission, cameraPermGranted, cameraPermPending, requestCameraPermission, mediaPermission, requestMediaPermission, cameraRef, cameraFacing, setCameraFacing, cameraFacingRef, currentMagnification, setCurrentMagnification, exposure, setExposure, manualPhotoIso, setManualPhotoIso, manualPhotoShutterS, setManualPhotoShutterS, manualPhotoWb, setManualPhotoWb, nativePhotoBusy, setNativePhotoBusy, viewMode, setViewMode, viewModeRef, frozenView, setFrozenView, frozenViewRef, isInteracting, setIsInteracting, astroCaps, setAstroCaps, rearLenses, setRearLenses, iosLenses, setIosLenses, selectedLensId, setSelectedLensId, androidMaxZoomRatio, setAndroidMaxZoomRatio, hardwareMaxZoomRatio, maxUiMag, maxUiMagRef, magnificationRef, setMagnification, cameraViewZoom, initialZoom, initialDistance, panStartView, opticsRef, measuredHfov, setMeasuredHfov, centerOffsetYFrac, centerOffsetYFracRef, optics, simVFovDeg };
}
export type C1 = C0 & ReturnType<typeof useSunBase>;

export function useSunGesture(c: C1) {
  const { viewModeRef, frozenViewRef, setIsInteracting, initialZoom, magnificationRef, initialDistance, panStartView, cameraFacingRef, setFrozenView, maxUiMagRef, setCurrentMagnification, opticsRef, W, stageLayoutHRef, centerOffsetYFracRef, setExposure, visible, language } = c;
  const stagePanResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: (evt) => {
      if (evt.nativeEvent.touches.length === 2) return true;
      if (evt.nativeEvent.touches.length === 1 && (viewModeRef.current !== 'camera' || frozenViewRef.current !== null)) {
        return true;
      }
      return false;
    },
    onMoveShouldSetPanResponder: (evt, gs) => {
      if (evt.nativeEvent.touches.length === 2) return true;
      if (
        evt.nativeEvent.touches.length === 1 &&
        (viewModeRef.current !== 'camera' || frozenViewRef.current !== null) &&
        (Math.abs(gs.dx) > 3 || Math.abs(gs.dy) > 3)
      ) {
        return true;
      }
      return false;
    },
    onPanResponderGrant: (evt) => {
      setIsInteracting(true);
      const touches = evt.nativeEvent.touches;
      if (touches.length === 2) {
        initialZoom.current = magnificationRef.current;
        const dx = touches[0].pageX - touches[1].pageX;
        const dy = touches[0].pageY - touches[1].pageY;
        initialDistance.current = Math.sqrt(dx * dx + dy * dy);
        panStartView.current = null;
      } else if (touches.length === 1 && (viewModeRef.current !== 'camera' || frozenViewRef.current !== null)) {
        const curAz = frozenViewRef.current
          ? frozenViewRef.current.azDeg
          : ((cameraFacingRef.current === 'front' ? deviceAzimuthRef.current + 180 : deviceAzimuthRef.current) % 360 + 360) % 360;
        const curEl = frozenViewRef.current
          ? frozenViewRef.current.elDeg
          : Math.max(-90, Math.min(90, cameraFacingRef.current === 'front' ? -devicePitchRef.current : devicePitchRef.current));
        const start = { azDeg: curAz, elDeg: curEl, rollDeg: 0 };
        panStartView.current = start;
        if (!frozenViewRef.current) {
          setFrozenView(start);
        }
      }
    },
    onPanResponderMove: (evt, gs) => {
      const touches = evt.nativeEvent.touches;
      if (touches.length === 2 && initialDistance.current > 0) {
        const dx = touches[0].pageX - touches[1].pageX;
        const dy = touches[0].pageY - touches[1].pageY;
        const distance = Math.sqrt(dx * dx + dy * dy);
        const scale = distance / initialDistance.current;
        const nextMag = Math.max(1.0, Math.min(maxUiMagRef.current, initialZoom.current * Math.pow(scale, 0.85)));
        setCurrentMagnification(Math.round(nextMag * 100) / 100);
      } else if (touches.length === 1 && panStartView.current) {
        const degPerPxX = opticsRef.current.hFovDeg / Math.max(1, W);
        const degPerPxY = opticsRef.current.vFovDeg / Math.max(1, stageLayoutHRef.current);
        const nextAz = ((panStartView.current.azDeg - gs.dx * degPerPxX) % 360 + 360) % 360;
        const nextEl = Math.max(-45, Math.min(85, panStartView.current.elDeg + gs.dy * degPerPxY));
        setFrozenView({ azDeg: nextAz, elDeg: nextEl, rollDeg: 0 });
        if (viewModeRef.current !== 'camera') {
          getPrimarySky()?.setCameraView?.(nextAz, nextEl, opticsRef.current.simVFovDeg, {
            rollDeg: 0,
            centerOffsetYFrac: centerOffsetYFracRef.current,
          });
        }
      }
    },
    onPanResponderRelease: () => {
      initialDistance.current = 0;
      panStartView.current = null;
      setIsInteracting(false);
    },
    onPanResponderTerminate: () => {
      initialDistance.current = 0;
      panStartView.current = null;
      setIsInteracting(false);
    }
  }), [W]);

  // 2. Exposure Vertical Slider PanResponder
  const EXPOSURE_SLIDER_HEIGHT = EXPOSURE_TRACK_H;
  const startExposure = useRef(0);
  const exposurePanResponder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: (evt) => {
      const { locationY } = evt.nativeEvent;
      const ratio = Math.max(0, Math.min(1, (EXPOSURE_SLIDER_HEIGHT - locationY) / EXPOSURE_SLIDER_HEIGHT));
      const initialVal = ratio * 2 - 1;
      startExposure.current = initialVal;
      setExposure(initialVal);
    },
    onPanResponderMove: (_evt, gestureState) => {
      const delta = -(gestureState.dy / EXPOSURE_SLIDER_HEIGHT) * 2;
      const nextExposure = Math.max(-1, Math.min(1, startExposure.current + delta));
      setExposure(nextExposure);
    }
  }), []);

  // AR 윤곽 드래그 보정 중 임시 방위 오프셋 (60fps 실시간 반영, 리렌더 없음)
  const arDragYawOffsetRef = useRef(0);

  // ── 센서 융합: Rotation Matrix 기반 정밀 Heading + Pitch + One Euro Filter (`useSunCameraSensors.ts`) ──
  const handleMotionSample = useCallback((azDeg: number, pitchDeg: number, aRad: number, bRad: number, gRad: number) => {
    // 'blend' / 'sim' 모드에서 방향 고정이 켜져 있지 않으면 60fps로 SkyScene3D 시선 즉시 동기화
    if (viewModeRef.current !== 'camera' && !frozenViewRef.current) {
      const baseAz = cameraFacingRef.current === 'front' ? (azDeg + 180) % 360 : azDeg;
      const liveAz = ((baseAz + arDragYawOffsetRef.current) % 360 + 360) % 360;
      const liveEl = cameraFacingRef.current === 'front' ? -pitchDeg : pitchDeg;
      const liveRoll = attitudeFromEuler(aRad, bRad, gRad).rollDeg;
      getPrimarySky()?.setCameraView?.(liveAz, liveEl, opticsRef.current.simVFovDeg, {
        rollDeg: liveRoll,
        centerOffsetYFrac: centerOffsetYFracRef.current,
      });
    }
  }, []);

  const {
    deviceAzimuth,
    devicePitch,
    hasInterference,
    headingStatus,
    setHeadingStatus,
    deviceAzimuthRef,
    devicePitchRef,
    fusionRef,
    rawRotationRef,
    angularSpeedRef,
    gyroBurstPeakRef,
    handleCalibrate,
  } = useSunCameraSensors({ visible, language, onMotionSample: handleMotionSample });

  const horizonRef = useRef<HorizonProfile | null>(null);
  const terrainSamplerRef = useRef<TerrainSamplerData | null>(null);

  return { stagePanResponder, EXPOSURE_SLIDER_HEIGHT, startExposure, exposurePanResponder, arDragYawOffsetRef, handleMotionSample, deviceAzimuth, devicePitch, hasInterference, headingStatus, setHeadingStatus, deviceAzimuthRef, devicePitchRef, fusionRef, rawRotationRef, angularSpeedRef, gyroBurstPeakRef, handleCalibrate, horizonRef, terrainSamplerRef };
}
export type C2 = C1 & ReturnType<typeof useSunGesture>;
