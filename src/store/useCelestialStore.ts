import type { TeleportTarget } from '../utils/navigation/teleport';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { createDebouncedPersistStorage } from '../utils/cache/debouncedPersist';
import { startupTrace } from '../utils/perf/startupTrace';
import { perfStart, perfEnd, watchJsStall } from '../utils/perf/perfTrace';
import * as Location from 'expo-location';
import { Camera } from 'expo-camera';
import * as MediaLibrary from 'expo-media-library';
import { Alert, AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  loadWeatherCache, loadTerrainCache, loadRingCache, loadPriorityWeatherEntry,
  saveWeatherCache, saveTerrainCache, saveRingCache,
} from '../utils/cache/persistentCache';
import {
  weatherCacheKey, terrainCacheKey, needTerrainFetch, upsertEntry,
  findEntry, MAX_CACHE_ENTRIES, MAX_RING_ENTRIES, sameBucket,
  canaryPrint, canarySaysSkip, canaryIsUsable,
} from '../utils/cache/cachePolicy';
import { TerrainData, fetchTerrainProfile, fetchDayWeatherRing, fetchWeatherCanary, primeRingCache, isUtcTileRing, setRingPersister, setRingFallbackFinder } from '../utils/weather/weather';
import { encryptData, decryptData } from '../utils/security';
import NetInfo from '@react-native-community/netinfo';
import type { LearnEntry } from '../utils/learn/learnSections';
import { localDateString } from '../utils/localDate';
import type { LayerState, SkySettings } from '../engine';
import { syncTerrainLookQuality } from '../engine/scene/terrainLook';
import { DEFAULT_WEB_RENDER_BACKEND, type WebRenderBackendPref } from '../engine-webgpu';
import { DEFAULT_NOTIF_PREFS, type NotifPrefs } from '../utils/notify/notificationPlan';
import { mergeCompare, type PhotoCompare, type PhotoKind } from '../utils/photo/recordCompare';
import { addScene, mergeSampleScenes, removeScene, renameScene, sanitizeScenes, type AddResult, type SavedScene } from '../utils/scene/savedScenes';
import type { SkyTimeline } from '../utils/weather/skyTimeline';
import { createClockSlice, type ClockState } from '../utils/time/liveClock';
import type { AstroSettingsState } from '../utils/photo/astroCameraUi';
import type { TimelapsePlan } from '../utils/photo/timelapsePlan';
import type { CameraGearBagState } from '../utils/photo/algorithms';
import { DEFAULT_STAGE_TELEMETRY, type StageViewTelemetry, type ViewStage } from '../utils/scene/stageDialConfig';
import { L3 } from '../utils/ui/i18n';

export interface SpaceLayers {
  /** 시간별 등시선(해뜨는/지는 선의 1시간 간격 가족) */
  subLines: boolean;
  /** 지금의 일출선 · 일몰선(주선) + 시각 이름표 */
  mainLines: boolean;
  /** 현재 위치 점(나) */
  myLocation: boolean;
  /** 내 주변 구름(예보 풍향 화살표 · 레이더) */
  localCloud: boolean;
  /** 전 지구 구름 */
  globalCloud: boolean;
  /** 오로라(Kp 지수에 따라 위치 · 세기 · 색) */
  aurora: boolean;
  /** 구름 그림자 */
  cloudShadow: boolean;
}
export const DEFAULT_SPACE_LAYERS: SpaceLayers = { subLines: true, mainLines: true, myLocation: true, localCloud: true, globalCloud: true, cloudShadow: true, aurora: true };

export interface CameraHandoff {
  mode: 'photo' | 'astro' | 'timelapse';
  zoomX: number;
  exposure: number;
  astroSettings?: AstroSettingsState;
  timelapsePlan?: TimelapsePlan | null;
  gearBag?: CameraGearBagState;
}

export interface CameraHudState {
  hidden?: boolean;
  isAstro: boolean;
  azDeg: number;
  elDeg: number;
  frozenActive: boolean;
  topInfoExpanded: boolean;
  alignMenuOpen: boolean;
  alignDotColor?: string | null;
  canSwitchCamera: boolean;
  onToggleTopInfo: () => void;
  onToggleAlignMenu: () => void;
  onSwitchCamera: () => void;
}

const generateUniqueId = () => {
  return Math.random().toString(36).substring(2, 15) + '_' + Date.now().toString(36);
};

export function formatTimezoneLabel(offsetHours: number): string {
  const totalMinutes = Math.round(offsetHours * 60);
  if (totalMinutes === 0) return 'GMT';
  const sign = totalMinutes > 0 ? '+' : '-';
  const absMin = Math.abs(totalMinutes);
  const hrs = Math.floor(absMin / 60);
  const mins = absMin % 60;
  return mins === 0 ? `GMT${sign}${hrs}` : `GMT${sign}${hrs}:${String(mins).padStart(2, '0')}`;
}

export function sanitizeFirestoreData(obj: any): any {
  if (obj === null || obj === undefined) return null;
  if (typeof obj !== 'object') {
    if (typeof obj === 'number' && isNaN(obj)) return 0;
    return obj;
  }
  if (Array.isArray(obj)) {
    return obj.map(sanitizeFirestoreData);
  }
  const sanitized: any = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val !== undefined) {
      sanitized[key] = sanitizeFirestoreData(val);
    }
  }
  return sanitized;
}

export interface WeatherCacheItem {
  key: string;
  data: any[];
  timestamp: number;
  latitude: number;
  longitude: number;
  /**
   * 카나리아 한 점의 **보정 전 원본** 지문.
   *
   * ⚠ `data` 로 견주면 안 됩니다 — 예전에는 거기에 위성 운량 편향 보정(`applyBiasToPath`)이 발려 있었고, 보정 세기가 관측 시각을
   * 따라 계속 변해서 예보가 그대로여도 늘 "바뀜" 이 나왔습니다(`cachePolicy.ts` 카나리아 절). §166 부터 그 보정은 호출처가 없어
   * 지금은 발리지 않지만, 다시 붙일 때를 위해 원본 지문을 그대로 씁니다.
   */
  canaryPrint?: string;
}

export interface TerrainCacheItem {
  key: string;
  data: any;
  timestamp: number;
  latitude: number;
  longitude: number;
}

export interface MyPhoto {
  id: string;
  latitude: number;
  longitude: number;
  imageUrl: string;
  timestamp: number;
  locationName: string;
  landscapeScore?: number;
  weatherScore?: number;
  weatherInfo?: any;
  simulationSample?: any;
  simulationImageUrl?: string;
  isPending?: boolean;
  scheduledUploadTime?: number;
  localUri?: string;
  simulationLocalUri?: string;
  deviceAzimuth?: number;
  devicePitch?: number;
  isPublic?: boolean;
  likesCount?: number;
  userFeedback?: 'good' | 'bad' | null;
  /** 찍은 종류(없으면 찍은 때의 해 고도로 정함, `recordCompare.photoKind`) */
  kind?: PhotoKind;
  /** 한 번 누르는 피드백: 구름 양 · 색이 예측과 비교해 어땠나(계획 8.7) */
  compare?: PhotoCompare;
}

export interface SavedLocation {
  id: string;
  name: string;
  latitude: number;
  longitude: number;
  terrainData?: TerrainData;
}

/** 시각(`currentTime`·`isTimeMachineEnabled`)과 그 동작은 `ClockState`(utils/liveClock.ts)에 있습니다. */
interface CelestialState extends ClockState {
  location: Location.LocationObject | null;
  timezoneOffsetHours: number;
  timezoneLabel: string;
  errorMsg: string | null;
  weatherCache: WeatherCacheItem | null;
  terrainCache: TerrainCacheItem | null;
  weatherCacheList: WeatherCacheItem[];
  terrainCacheList: TerrainCacheItem[];
  userRotation: number;
  isGyroEnabled: boolean;
  savedLocations: SavedLocation[];
  myPhotos: MyPhoto[];
  locationPermission: string | null;
  cameraPermission: string | null;
  mediaPermission: string | null;
  microphonePermission: string | null;
  isSimulationLoading: boolean;
  isDebugMode: boolean;
  language: 'ko' | 'en' | 'ja';
  /** 우주 모드(지구본)에서 보일 표시 요소 — 하단 시트에서 켜고 끔. */
  spaceLayers: SpaceLayers;
  /** 지금 보는 시각의 Kp(오로라 근거) — 지구본이 계산해 두고 표시 요소 시트가 보여줌. 저장 안 함. */
  auroraInfo: { kp: number; source: 'observed' | 'estimated' | 'predicted' | 'climatology' } | null; setAuroraInfo: (v: { kp: number; source: 'observed' | 'estimated' | 'predicted' | 'climatology' } | null) => void;
  viewStage: ViewStage; setViewStage: (stage: ViewStage) => void; stageTelemetry: StageViewTelemetry; patchStageTelemetry: (patch: Partial<StageViewTelemetry>) => void;
  /** 고도 300m 이상 상승 또는 위성→우주 진입 시 카메라 각도 고정 상태를 알리는 뷰 테두리 빨간색 표시(저장 안 함). */
  altitudeLockBorder: boolean; setAltitudeLockBorder: (on: boolean) => void;
  /** 화면 모드 — 밝은 모드는 패널·창·기록 탭·헤더만 밝힙니다(docs/DESIGN_SYSTEM.md §4.1). 기본은 어둡게. */
  themeMode: 'system' | 'light' | 'dark';
  /** 상단 알림바(StatusBar) 아이콘 색 — 배경은 검은색으로 고정하고 아이콘만 밝게(흰색)/어둡게(검은색) 전환합니다. */
  statusBarIcon: 'light' | 'dark';
  /** 시뮬레이션 품질 모드 — 'high'(고성능: 근거리 정밀 + 자연 지형 활성) | 'low'(최적화: 근거리 정밀 + 자연 지형 비활성). 저장합니다. */
  graphicsQuality: 'high' | 'low';
  setGraphicsQuality: (q: 'high' | 'low') => void;
  /** 웹 전용 3D 렌더러 선택 — 'webgl'(기존) | 'auto'(WebGPU 지원 시 자동) | 'webgpu'(실험). 네이티브 앱에서는 무시됩니다. */
  webRenderBackend: WebRenderBackendPref;
  setWebRenderBackend: (b: WebRenderBackendPref) => void;
  simResolution: number;
  setSimResolution: (r: number) => void;
  /**
   * 전문가 모드 (2026-11-19, docs/SANDBOX_MODE_PLAN.md 2.4). 꺼짐(기본)이면 하늘 화면이 초보자용으로 덜어낸 모습이고,
   * 켜면 지금까지의 모든 조작(레이어·지구/지도·태양 추적·달력·기상정보·수치)이 그대로 나옵니다.
   * 샌드박스 모드가 만들어지면 이 스위치가 그 입구가 됩니다.
   */
  expertMode: boolean;
  /**
   * 새 화면 틀(실험, 2026-11-21): 하늘 화면 아래를 유리 막대(시간 자 · 칩 · 셔터 · 모드 줄)로 바꿉니다. 꺼짐이 기본이고, 실기기 확인 뒤 기본으로 켭니다.
   */
  /**
   * 처음 실행 안내(docs/SANDBOX_MODE_PLAN.md 10.1 의 8번)를 마쳤거나 건너뛰었는가. 저장합니다.
   * 거짓이면 앱이 준비되는 대로 안내를 한 번 보이고, 설정의 "안내 다시 보기"는 이 값과 상관없이 엽니다.
   */
  onboardingSeen: boolean;
  /**
   * 기기 GPS 로 마지막에 받은 "내 위치"(2026-11-19 샌드박스). 고른 위치(`location`)가 이것과 멀면 "내 위치 아님"을 보입니다.
   * GPS 를 한 번도 못 받았으면 null(표시 안 함). 저장합니다.
   */
  homeCoords: { latitude: number; longitude: number } | null;
  /**
   * 저장한 장면(2026-11-20 샌드박스, docs/SANDBOX_MODE_PLAN.md 12.3): 자리 · 눈 높이 · 보는 방향 · 줌 · 시각 · 고른 대상. 이 기기에만 저장하고 서버로 보내지 않으며
   * 날씨는 저장하지 않습니다. 최신순, 최대 50 개. 읽어 들일 때 `sanitizeScenes` 로 정리합니다.
   */
  savedScenes: SavedScene[];
  /** 기본 추천 샘플 장면 시드를 최초 1회 적용했는지 여부 */
  sampleScenesSeeded: boolean;
  /** 맥락 기반 1회성 기능 발견 힌트 열람 상태 */
  seenHints: { sandboxPick?: boolean; alignBody?: boolean; spaceZoom?: boolean };
  /**
   * "이 장면 찍기"로 샌드박스에서 카메라에 넘긴 장면(2026-11-20, 계획 12.3). 저장한 장면일 필요는 없습니다. 카메라가 이 방향으로 안내하고 시각에 맞는 모드를 권합니다.
   * 카메라를 닫으면 지웁니다. 저장하지 않습니다(partialize 에 없음).
   */
  cameraScene: SavedScene | null;
  setCameraScene: (scene: SavedScene | null) => void;
  /** 샌드박스에서 카메라로 넘기는 촬영 프리셋(모드 · 줌 · 노출 · 천체/타임랩스 세팅). 저장하지 않습니다. */
  cameraHandoff: CameraHandoff | null;
  setCameraHandoff: (handoff: CameraHandoff | null) => void;
  /** 하늘 화면 상단 통합 버튼(레이어 설정 · 추적/피킹 · 시선 · 기온/습도) 콜백. 저장하지 않습니다. */
  skyHeaderActions: { openLayers?: () => void; openDev?: () => void; trackingLabel?: string | null; onClearTracking?: () => void; pickedLabel?: string | null; pickedDetailOpen?: boolean; onTogglePickedDetail?: () => void; onClearPicked?: () => void; getView?: () => { az: number; el: number; fov?: number } | null; tempLabel?: string | null } | null;
  setSkyHeaderActions: (actions: CelestialState['skyHeaderActions']) => void;
  learnHeaderActions: { timeLabel: string; isCustomPicked: boolean; onResetTime?: () => void; onRefresh?: () => void; refreshing?: boolean; fetchedClock?: string | null } | null; setLearnHeaderActions: (actions: CelestialState['learnHeaderActions']) => void;
  /** 카메라 오버레이 활성 시 루트 상단 HUD가 표시할 상태와 콜백. 저장하지 않습니다. */
  cameraHud: CameraHudState | null;
  setCameraHud: (hud: CameraHudState | null) => void;
  /** 외부 모달(촬영 결과 비교 · 03 기록 등)에서 02 학습 계산 과정으로 바로 이동할 때 씁니다. */
  pendingLearnEntry: Omit<LearnEntry, 'nonce'> | null;
  requestOpenLearn: (entry: Omit<LearnEntry, 'nonce'> | null) => void;
  /** 알림 설정 — 노을·일출 예보 + 하늘 이벤트(골든아워·블루아워·월출·가는 달·은하수·행성). utils/notificationPlan.ts */
  notifPrefs: NotifPrefs;
  isAppReady: boolean;
  preloadStatus: string;
  isCacheHydrated: boolean;
  /**
   * 시작할 때 위치를 정하는 일(권한 확인 → GPS/기본 위치)이 끝났는지. 처음 딥링크(텔레포트)가 이걸 기다립니다 —
   * 먼저 텔레포트하면 프리로드의 GPS 가 그 위치를 덮어씁니다. 저장하지 않습니다.
   */
  startupLocationSettled: boolean;
  /** 프리로드 후 처음 열 탭: 'sky'(01 하늘) | 'learn'(02 학습) | 'log'(03 기록). 옛 'map' · 'forecast' 는 앱이 'sky' 로 읽습니다. */
  initialTab: 'sky' | 'learn' | 'forecast' | 'map' | 'log';
  selectedCategory: 'sun' | 'cloud' | 'star' | 'sim3d' | 'gallery';
  
  // Actions
  setSelectedCategory: (category: 'sun' | 'cloud' | 'star' | 'sim3d' | 'gallery') => void;
  setLocation: (loc: Location.LocationObject | null) => void;
  setTimezone: (offsetHours: number, label?: string) => void;
  setErrorMsg: (msg: string | null) => void;
  setWeatherCache: (cache: WeatherCacheItem | null) => void;
  setTerrainCache: (cache: TerrainCacheItem | null) => void;
  addWeatherCache: (cache: WeatherCacheItem) => void;
  addTerrainCache: (cache: TerrainCacheItem) => void;
  setUserRotation: (rot: number) => void;
  setGyroEnabled: (enabled: boolean) => void;
  resetRotation: () => void;
  addSavedLocation: (name: string, latitude: number, longitude: number, terrainData?: TerrainData) => Promise<void>;
  removeSavedLocation: (id: string) => Promise<void>;
  addMyPhoto: (
    imageUrl: string, 
    latitude: number, 
    longitude: number, 
    locationName: string,
    landscapeScore?: number,
    weatherScore?: number,
    weatherInfo?: any,
    simulationSample?: any,
    simulationImageUrl?: string,
    photoId?: string
  ) => Promise<void>;
  removeMyPhoto: (id: string) => Promise<void>;
  setPhotoFeedback: (photoId: string, feedback: 'good' | 'bad' | null) => Promise<void>;
  /** 구름 양 · 색 피드백을 합쳐 저장합니다(같은 칩을 다시 누르면 꺼짐). */
  setPhotoCompare: (photoId: string, next: PhotoCompare) => Promise<void>;
  checkPermissions: () => Promise<void>;
  requestLocationPermission: () => Promise<void>;
  requestCameraPermission: () => Promise<void>;
  requestMediaPermission: () => Promise<void>;
  requestMicrophonePermission: () => Promise<void>;
  setSimulationLoading: (loading: boolean) => void;
  setDebugMode: (enabled: boolean) => void;
  setLanguage: (lang: 'ko' | 'en' | 'ja') => void;
  /** 해 쪽 두께 굽기 개발 설정(저장됨 · 앱 재시작 후 적용): undefined 자동(Adreno 면 끔), true 켬, false 끔. */
  sunBakePref?: boolean;
  setSunBakePref: (v: boolean | undefined) => void;
  setSpaceLayer: (key: keyof SpaceLayers, on: boolean) => void;
  setThemeMode: (mode: 'system' | 'light' | 'dark') => void;
  setStatusBarIcon: (icon: 'light' | 'dark') => void;
  setExpertMode: (on: boolean) => void;
  setOnboardingSeen: (seen: boolean) => void;
  setHomeCoords: (c: { latitude: number; longitude: number } | null) => void;
  /** 장면을 맨 앞에 저장합니다. 50 개가 찼거나 같은 id 면 거절하고 이유를 돌려줍니다(저장소는 그대로). */
  addSavedScene: (scene: SavedScene) => AddResult;
  renameSavedScene: (id: string, name: string) => void;
  removeSavedScene: (id: string) => void;
  restoreSampleScenes: () => void;
  markHintSeen: (key: 'sandboxPick' | 'alignBody' | 'spaceZoom') => void;
  resetHints: () => void;
  setNotifPref: <K extends keyof NotifPrefs>(key: K, value: NotifPrefs[K]) => void;
  setAppReady: (ready: boolean) => void;
  preloadInitialData: () => Promise<void>;
  isGestureBlocked: boolean;
  setGestureBlocked: (blocked: boolean) => void;
  cityReloadNonce: number;
  requestCityReload: () => void;
  teleportTarget: TeleportTarget | null;
  setTeleportTarget: (target: Omit<TeleportTarget, 'nonce'>) => void;
  /**
   * 하늘 화면의 레이어·하늘 설정. **하늘 화면과 촬영하기(카메라)가 같이 봅니다** — 예전에는
   * 하늘 화면 안의 useState 라, 카메라의 3D 는 늘 기본값(도시광·한계등급·도트 모드)으로 그려
   * 두 화면의 하늘색이 달랐습니다.
   */
  skyLayers: LayerState;
  setSkyLayers: (update: (prev: LayerState) => LayerState) => void;
  skySettings: SkySettings;
  setSkySettings: (patch: Partial<SkySettings>) => void;
  /**
   * 하늘 화면이 만든 **하루치 하늘(360° 고리 기상)**. 촬영하기(카메라)도 같은 장소·날짜면 이걸 씁니다 —
   * 예전에는 하늘 화면 안의 상태라 카메라는 해 방향 부채꼴 기상만으로 그려, 두 화면의 구름이 달랐습니다.
   * 크고 날마다 새로 만드므로 **저장하지 않습니다**(partialize 에 없음).
   */
  skyTimeline: SkyTimeline | null;
  setSkyTimeline: (tl: SkyTimeline | null) => void;
}

export type { TeleportTarget };

/** 디스크에 저장하는 상태 키(`persist` 의 partialize · migrate 가 같이 씀). */
const PERSISTED_KEYS = ['location', 'timezoneOffsetHours', 'timezoneLabel', 'savedLocations', 'myPhotos', 'language', 'spaceLayers', 'sunBakePref', 'themeMode', 'statusBarIcon', 'graphicsQuality', 'webRenderBackend', 'simResolution', 'notifPrefs', 'expertMode', 'onboardingSeen', 'homeCoords', 'savedScenes', 'sampleScenesSeeded', 'seenHints'] as const satisfies readonly (keyof CelestialState)[];

const persistStorage = createDebouncedPersistStorage<any>({
  raw: AsyncStorage,
  delayMs: 500,
  encode: encryptData,
  decode: decryptData,
});
AppState.addEventListener('change', (st) => { if (st !== 'active') void persistStorage.flush(); });

export const useCelestialStore = create<CelestialState>()(
  persist(
    (set, get) => ({
      ...createClockSlice(set),
      location: null,
      timezoneOffsetHours: -new Date().getTimezoneOffset() / 60,
      timezoneLabel: formatTimezoneLabel(-new Date().getTimezoneOffset() / 60),
      errorMsg: null,
      weatherCache: null,
      terrainCache: null,
      weatherCacheList: [],
      terrainCacheList: [],
      userRotation: 0,
      isGyroEnabled: false,
      savedLocations: [],
      myPhotos: [],
      locationPermission: null,
      cameraPermission: 'undetermined',
      mediaPermission: 'undetermined',
      microphonePermission: 'undetermined',
      isSimulationLoading: false,
      isDebugMode: false,
      language: 'ko',
      spaceLayers: DEFAULT_SPACE_LAYERS,
      auroraInfo: null,
      setAuroraInfo: (v) => set({ auroraInfo: v }),
      viewStage: 'ground', setViewStage: (stage) => set((st) => (st.viewStage === stage ? st : { viewStage: stage })),
      stageTelemetry: DEFAULT_STAGE_TELEMETRY, patchStageTelemetry: (patch) => set((st) => ({ stageTelemetry: { ...st.stageTelemetry, ...patch } })),
      altitudeLockBorder: false, setAltitudeLockBorder: (on) => set((st) => (st.altitudeLockBorder === on ? st : { altitudeLockBorder: on })),
      themeMode: 'dark',
      statusBarIcon: 'light',
      graphicsQuality: 'high',
      webRenderBackend: DEFAULT_WEB_RENDER_BACKEND,
      simResolution: Platform.OS === 'web' ? 1.0 : 0.5,
      notifPrefs: DEFAULT_NOTIF_PREFS,
      expertMode: false,
      onboardingSeen: false,
      homeCoords: null,
      savedScenes: [],
      sampleScenesSeeded: false,
      seenHints: {},
      cameraScene: null,
      setCameraScene: (scene) => set({ cameraScene: scene }),
      cameraHandoff: null,
      setCameraHandoff: (handoff) => set({ cameraHandoff: handoff }),
      skyHeaderActions: null, setSkyHeaderActions: (actions) => set({ skyHeaderActions: actions }),
      learnHeaderActions: null, setLearnHeaderActions: (actions) => set({ learnHeaderActions: actions }),
      cameraHud: null,
      setCameraHud: (hud) => set({ cameraHud: hud }),
      pendingLearnEntry: null,
      requestOpenLearn: (entry) => set({ pendingLearnEntry: entry }),
      isAppReady: false,
      startupLocationSettled: false,
      preloadStatus: 'initializingApp',
      isCacheHydrated: false,
      initialTab: 'sky',
      selectedCategory: 'sun',
      isGestureBlocked: false,
      cityReloadNonce: 0,
      skyLayers: {
        labels: true, sun: true, moon: true, stars: true, milkyway: true,
        planets: true, clouds: true, paths: true, cityLights: true, buildings: true,
      },
      setSkyLayers: (update) => set(state => ({ skyLayers: update(state.skyLayers) })),
      // SkyScene3D 의 DEFAULT_SKY_SETTINGS 와 같은 값입니다(컴포넌트를 스토어로 끌어오지 않으려고 적어 둠).
      skySettings: {
        starBrightness: 1.0,
        starMagLimit: 6.5,
        sandboxExposureEv: 0,
        pixelArtRows: 0,
        volumetricSky: true,
        volumetricQuality: Platform.OS === 'web' ? 'high' : 'medium',
        volumetricRes: Platform.OS === 'web' ? 1.0 : 0.5,
        volumetricAutoRes: true,
        volumetricFlow: true,
        volumetricFlowUv: true,
        volumetricPhysics: true,
        volumetricPhysicsIce: false,
        volumetricMacro: 1,
        volumetricMorph: false,
        volumetricBillow: true,
        volumetricFill: true, volumetricSatCloud: false,
        volumetricAccurateSun: true,
        volumetricLowSunShadow: true,
        volumetricFarSun: true,
        volumetricSheetDiffuse: true,
        volumetricClampInscatter: true,
        volumetricIrradianceLogMu: true,
        volumetricGroundGrain: Platform.OS === 'web' ? 0 : 1,
        volumetricAntiAlias: false,
      },
      setSkySettings: (patch) => set(state => ({ skySettings: { ...state.skySettings, ...patch } })),
      skyTimeline: null,
      setSkyTimeline: (tl) => set({ skyTimeline: tl }),
      teleportTarget: null,

      setSelectedCategory: (category) => set({ selectedCategory: category }),
      setGestureBlocked: (blocked) => set({ isGestureBlocked: blocked }),
      requestCityReload: () => set((st) => ({ cityReloadNonce: st.cityReloadNonce + 1 })),
      setTeleportTarget: (target) => set({ teleportTarget: { ...target, nonce: Date.now() } }),
      setWeatherCache: (cache) => set({ weatherCache: cache }),
      setTerrainCache: (cache) => set({ terrainCache: cache }),
      /**
       * 날씨 캐시에 넣고 **저장장치에도 씁니다.**
       *
       * ⚠ 쓰기는 기다리지 않습니다(fire-and-forget). 캐시 쓰기가 늦어도 화면은
       * 이미 값을 받았고, 실패해도 다음에 다시 받으면 되는 것이라 앱을
       * 멈춰 세울 이유가 없습니다.
       */
      addWeatherCache: (cache) => set((state) => {
        if ((cache?.data as any)?.[0]?.isFallback) return state;
        const filtered = (state.weatherCacheList || []).filter(item => {
          if (item.key === cache.key) return false;
          const d = item.data as any;
          if (!d || !Array.isArray(d) || d.length === 0) return false;
          if (d[0]?.isFallback) return false;
          return true;
        });
        const list = [cache, ...filtered].slice(0, MAX_CACHE_ENTRIES);
        void saveWeatherCache(list as any);
        return {
          weatherCacheList: list as any,
          weatherCache: cache // support legacy single cache
        };
      }),
      addTerrainCache: (cache) => set((state) => {
        // 동일 key 중복 제거 + 기존 캐시 중 isFallback이거나 panoramicAngles가 전부 0인 무효 데이터를 함께 정화
        const filtered = state.terrainCacheList.filter(item => {
          if (item.key === cache.key) return false; // 동일 key 교체
          const d = item.data as TerrainData | null;
          if (!d) return false;
          if (d.isFallback) return false; // fallback 마킹된 데이터 제거
          if (Array.isArray(d.panoramicAngles) && d.panoramicAngles.every(a => a === 0)) return false; // 전부 0인 구형 무효 데이터 제거
          return true;
        });
        // Keep the last 10 items — 그리고 **저장장치에도 씁니다.**
        const list = [cache, ...filtered].slice(0, MAX_CACHE_ENTRIES);
        void saveTerrainCache(list as any);
        return {
          terrainCacheList: list,
          terrainCache: cache // support legacy single cache
        };
      }),
      setTimezone: (offsetHours, label) => {
        if (!Number.isFinite(offsetHours)) return;
        const nextLabel = label ?? formatTimezoneLabel(offsetHours);
        const cur = get();
        if (Math.abs(cur.timezoneOffsetHours - offsetHours) <= 1e-6 && cur.timezoneLabel === nextLabel) return;
        set({ timezoneOffsetHours: offsetHours, timezoneLabel: nextLabel });
      },
      setLocation: (loc) => {
        if (!loc) {
          set({ location: null });
          return;
        }
        const { longitude } = loc.coords;
        const solarOffset = Math.max(-12, Math.min(14, Math.floor((longitude + 7.5) / 15)));
        set({
          location: loc,
          timezoneOffsetHours: solarOffset,
          timezoneLabel: formatTimezoneLabel(solarOffset),
        });
      },
      setUserRotation: (rot) => set({ userRotation: (rot + 360) % 360 }),
      setGyroEnabled: (enabled) => set({ isGyroEnabled: enabled }),
      resetRotation: () => set({ userRotation: 0, isGyroEnabled: false }),
      setErrorMsg: (msg) => set({ errorMsg: msg }),
      addSavedLocation: async (name, latitude, longitude, terrainData) => {
        const isDuplicate = get().savedLocations.some(
          (loc) => Math.abs(loc.latitude - latitude) < 1e-6 && Math.abs(loc.longitude - longitude) < 1e-6
        );

        if (isDuplicate) {
          const lang = get().language;
          Alert.alert(L3(lang, '알림', 'Notice', 'お知らせ'), L3(lang, '이미 저장된 위치입니다.', 'This location is already saved.', 'このスポットはすでに保存されています。'));
          return;
        }

        const newLocation: SavedLocation = {
          id: generateUniqueId(),
          name,
          latitude,
          longitude,
          ...(terrainData ? { terrainData } : {})
        };

        set((state) => ({
          savedLocations: [...state.savedLocations, newLocation]
        }));
      },
      removeSavedLocation: async (id) => {
        set((state) => ({
          savedLocations: state.savedLocations.filter(loc => loc.id !== id)
        }));
      },
      addMyPhoto: async (
        imageUrl, 
        latitude, 
        longitude, 
        locationName,
        landscapeScore,
        weatherScore,
        weatherInfo,
        simulationSample,
        simulationImageUrl,
        photoId
      ) => {
        const newPhoto: MyPhoto = {
          id: photoId || generateUniqueId(),
          latitude,
          longitude,
          imageUrl,
          localUri: imageUrl,
          timestamp: Date.now(),
          locationName,
          landscapeScore,
          weatherScore,
          weatherInfo,
          simulationSample,
          simulationImageUrl,
          simulationLocalUri: simulationImageUrl,
        };

        set((state) => ({
          myPhotos: [newPhoto, ...state.myPhotos],
        }));
      },
      removeMyPhoto: async (id) => {
        set((state) => ({
          myPhotos: state.myPhotos.filter((p) => p.id !== id),
        }));
      },
      setPhotoFeedback: async (photoId: string, feedback: 'good' | 'bad' | null) => {
        set((state) => ({
          myPhotos: state.myPhotos.map(p => p.id === photoId ? { ...p, userFeedback: feedback } : p),
        }));
      },
      setPhotoCompare: async (photoId: string, next: PhotoCompare) => {
        const prev = get().myPhotos.find(p => p.id === photoId)?.compare;
        const merged = mergeCompare(prev, next);
        set((state) => ({
          myPhotos: state.myPhotos.map(p => p.id === photoId ? { ...p, compare: merged } : p),
        }));
      },
      checkPermissions: async () => {
        if (Platform.OS === 'web') { set({ locationPermission: 'granted', cameraPermission: 'undetermined', mediaPermission: 'undetermined', microphonePermission: 'undetermined' }); return; }
        try {
          const [{ status: locStatus }, { status: camStatus }, { status: mediaStatus }, { status: micStatus }] = await Promise.all([
            Location.getForegroundPermissionsAsync(), Camera.getCameraPermissionsAsync(), MediaLibrary.getPermissionsAsync(true), Camera.getMicrophonePermissionsAsync(),
          ]);
          set({ locationPermission: locStatus, cameraPermission: camStatus, mediaPermission: mediaStatus, microphonePermission: micStatus });
        } catch (err) { console.warn('Failed to check permissions:', err); }
      },
      requestLocationPermission: async () => {
        try {
          const { status } = await Location.requestForegroundPermissionsAsync();
          set({ locationPermission: status });
          if (status === 'granted') {
            set({ errorMsg: null });
            const loc = await Location.getCurrentPositionAsync({});
            get().setHomeCoords({ latitude: loc.coords.latitude, longitude: loc.coords.longitude });
            await get().setLocation(loc);
            void get().preloadInitialData();
          } else {
            set({ errorMsg: 'Permission to access location was denied' });
          }
        } catch (err) {
          console.warn('Failed to request location permission:', err);
          set({ errorMsg: 'Failed to request location permission' });
        }
      },
      requestCameraPermission: async () => {
        try {
          const { status } = await Camera.requestCameraPermissionsAsync();
          set({ cameraPermission: status });
        } catch (err) {
          console.warn('Failed to request camera permission:', err);
        }
      },
      requestMediaPermission: async () => {
        try {
          const { status } = await MediaLibrary.requestPermissionsAsync(true);
          set({ mediaPermission: status });
        } catch (err) {
          console.warn('Failed to request media permission:', err);
        }
      },
      requestMicrophonePermission: async () => {
        try {
          const { status } = await Camera.requestMicrophonePermissionsAsync();
          set({ microphonePermission: status });
        } catch (err) {
          console.warn('Failed to request microphone permission:', err);
        }
      },
      setSimulationLoading: (loading) => set({ isSimulationLoading: loading }),
      setDebugMode: (enabled) => set({ isDebugMode: enabled }),
      setLanguage: (lang) => set({ language: lang }),
      setSunBakePref: (v) => set({ sunBakePref: v }),
      setSpaceLayer: (key, on) => set(st => ({ spaceLayers: { ...st.spaceLayers, [key]: on } })),
      setThemeMode: (mode) => set({ themeMode: mode }),
      setStatusBarIcon: (icon) => set({ statusBarIcon: icon }),
      setSimResolution: (r) => {
        const clamped = Math.round(Math.max(0.25, Math.min(1, r)) * 100) / 100;
        set((s) => ({ simResolution: clamped, skySettings: { ...s.skySettings, volumetricRes: clamped } }));
      },
      setGraphicsQuality: (q) => {
        syncTerrainLookQuality(q);
        set((state) => ({
          graphicsQuality: q,
          skySettings: {
            ...state.skySettings,
            pixelArtRows: 0,
          },
        }));
      },
      setWebRenderBackend: (b) => set({ webRenderBackend: b }),
      setExpertMode: (on) => set({ expertMode: !!on }),
      setOnboardingSeen: (seen) => set({ onboardingSeen: !!seen }),
      setHomeCoords: (c) => set({ homeCoords: c }),
      addSavedScene: (scene) => {
        const r = addScene(get().savedScenes, scene);
        if (r.ok) set({ savedScenes: r.list });
        return r;
      },
      renameSavedScene: (id, name) => set((st) => ({ savedScenes: renameScene(st.savedScenes, id, name) })),
      removeSavedScene: (id) => set((st) => ({ savedScenes: removeScene(st.savedScenes, id) })),
      restoreSampleScenes: () => set((st) => ({
        savedScenes: mergeSampleScenes(st.savedScenes, st.language),
        sampleScenesSeeded: true,
      })),
      markHintSeen: (key) => set((st) => ({
        seenHints: st.seenHints?.[key] ? st.seenHints : { ...(st.seenHints ?? {}), [key]: true },
      })),
      resetHints: () => set({ seenHints: {} }),
      setNotifPref: (key, value) => set((st) => ({ notifPrefs: { ...DEFAULT_NOTIF_PREFS, ...st.notifPrefs, [key]: value } })),
      setAppReady: (ready) => set({ isAppReady: ready }),
      preloadInitialData: async () => {
        const stopStallWatch = watchJsStall('Startup', 10000);
        try {
          startupTrace.mark('시작');
          set({ preloadStatus: 'checkingPermissions' });
          await get().checkPermissions();
          startupTrace.mark('권한');
          const locPerm = get().locationPermission;
 
          if (locPerm !== 'granted') {
            set({ isAppReady: true, startupLocationSettled: true, isCacheHydrated: true, preloadStatus: 'simulationReady' });
            return;
          }
 
          set({ preloadStatus: 'locatingPosition' });
          let loc = null;
          if (Platform.OS !== 'web') {
            try {
              loc = await Location.getLastKnownPositionAsync({});
              if (!loc) loc = await Promise.race([Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }), new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
            } catch (e) { console.warn('Failed to get location, using default:', e); }
          }

          const savedFirst = get().savedLocations?.[0];
          const defaultCoords = savedFirst
            ? { latitude: savedFirst.latitude, longitude: savedFirst.longitude }
            : { latitude: 37.5665, longitude: 126.9780 };
          const lat = loc?.coords.latitude ?? defaultCoords.latitude;
          const lon = loc?.coords.longitude ?? defaultCoords.longitude;
 
          if (loc) {
            get().setHomeCoords({ latitude: loc.coords.latitude, longitude: loc.coords.longitude });
            await get().setLocation(loc);
          } else {
            await get().setLocation({
              coords: {
                ...defaultCoords,
                altitude: 0,
                accuracy: 0,
                altitudeAccuracy: 0,
                heading: 0,
                speed: 0
              },
              timestamp: Date.now()
            });
          }
          set({ startupLocationSettled: true });
          startupTrace.mark('위치');
 
          const now = new Date();
          // SunCamera 와 **같은 키**를 만들어야 하므로 같은 함수를 씁니다(§59).
          const dateStr = localDateString(now);
 
          /* ── 저장장치에 둔 캐시를 먼저 올립니다 ─────────────────────
           *
           * 이게 먼저여야 **화면이 네트워크를 안 기다립니다.** 예전에는
           * 캐시가 메모리에만 있어서 껐다 켤 때마다 빈손으로 시작했고,
           * 다섯 번을 다 받아 올 때까지 아무것도 못 그렸습니다.
           */
          let diskWeather: any[] = [];
          let diskTerrain: any[] = [];
          let diskRing: any[] = [];
          const priorityWeatherKey = weatherCacheKey(lat, lon, dateStr);
          const isInvalidWeather = (item: any) => {
            const d = item?.data;
            if (!d || !Array.isArray(d) || d.length === 0) return true;
            if (d[0]?.isFallback || isUtcTileRing(d)) return true;
            return false;
          };
          try {
            const tDisk = perfStart('Startup', 'diskCachePriority');
            const [priorityEntry, rawTerrain] = await Promise.all([
              loadPriorityWeatherEntry(priorityWeatherKey),
              loadTerrainCache(),
            ]);
            perfEnd(tDisk, `hit=${Boolean(priorityEntry)}, t=${rawTerrain?.length ?? 0}`);
            if (priorityEntry && !isInvalidWeather(priorityEntry)) {
              diskWeather = [priorityEntry];
              primeRingCache([priorityEntry] as any);
            }
            diskTerrain = rawTerrain || [];

            // 스토어 상태의 weatherCacheList 를 비동기적으로 조회할 수 있도록 fallback finder 등록
            setRingFallbackFinder((la, lo, dStr) => {
              const c = get().weatherCacheList.find(item =>
                item.key.includes(dStr) && sameBucket(item.latitude, item.longitude, la, lo)
              );
              return (c?.data && Array.isArray(c.data) && c.data.length > 0 && !(c.data as any)[0]?.isFallback) ? (c.data as any) : null;
            });
            setRingPersister((key, la, lo, data) => {
              if ((data as any)?.[0]?.isFallback) return;
              const entry = { key, data, timestamp: Date.now(), latitude: la, longitude: lo } as any;
              const twin = key.startsWith('ring_') ? `w_${key.slice(5)}` : null;
              setTimeout(() => {
                if (twin && get().weatherCacheList.some(w => w.key === twin)) return;
                diskRing = upsertEntry(diskRing as any, entry, MAX_RING_ENTRIES) as any;
                void saveRingCache(diskRing as any);
              }, 3000);
            });
            if (diskWeather.length || diskTerrain.length) {
              set({
                weatherCacheList: diskWeather as any,
                terrainCacheList: diskTerrain as any,
                weatherCache: (diskWeather[0] as any) ?? null,
                terrainCache: (diskTerrain[0] as any) ?? null,
                isCacheHydrated: true,
              });
            } else {
              set({ isCacheHydrated: true });
            }
            startupTrace.mark('저장 캐시 읽기');
            if (__DEV__) {
              console.log(`[Preload] 우선 캐시 — 날씨 ${diskWeather.length}칸 · 지형 ${diskTerrain.length}칸 (나머지는 유휴 시 적재)`);
            }

            // 나머지 과거 날짜·지역 캐시 파일들은 첫 화면이 뜬 뒤 유휴 시간에 백그라운드로 적재합니다.
            setTimeout(() => {
              void (async () => {
                try {
                  const [rawWeather, rawRing] = await Promise.all([loadWeatherCache(), loadRingCache()]);
                  const validWeather = (rawWeather || []).filter(item => !isInvalidWeather(item));
                  const validRing = (rawRing || []).filter(item => !isInvalidWeather(item));
                  diskRing = validRing;
                  const allRings = [...validRing, ...validWeather];
                  if (allRings.length > 0) primeRingCache(allRings as any);
                  if (validWeather.length > 0) {
                    set((state) => {
                      const cur = state.weatherCacheList || [];
                      const curKeys = new Set(cur.map(x => x.key));
                      const merged = [...cur, ...validWeather.filter((x: any) => !curKeys.has(x.key))].slice(0, MAX_CACHE_ENTRIES);
                      return {
                        weatherCacheList: merged as any,
                        weatherCache: (merged[0] as any) ?? state.weatherCache,
                      };
                    });
                  }
                } catch { /* ignore background hydration error */ }
              })();
            }, 2200);
          } catch (e) {
            console.warn('[Preload] 저장장치 캐시를 못 올렸습니다:', e);
            set({ isCacheHydrated: true });
          }

          /* ── 지형은 캐시가 있으면 **요청 자체를 건너뜁니다** ────────── */
          const mustFetchTerrain = needTerrainFetch(diskTerrain as any, lat, lon);

          if (__DEV__) {
            console.log(`[Preload] Fetching weather/ring for lat=${lat}, lon=${lon}`
              + ` · 지형 ${mustFetchTerrain ? '받음' : '캐시로 건너뜀'}`);
          }
          set({ preloadStatus: 'analyzingData' });

          /* ── 카나리아 SWR: 유효 캐시가 있으면 즉시 화면을 띄우고 백그라운드에서 모델 갱신만 재검증 ── */
          const cachedWeather = findEntry(diskWeather as any, lat, lon, dateStr);
          const storedCanary = (cachedWeather as any)?.canaryPrint as string | undefined;
          const hasUsableCachedWeather = Boolean(
            cachedWeather &&
            Array.isArray((cachedWeather as any).data) &&
            (cachedWeather as any).data.length > 0 &&
            !(cachedWeather as any).data[0]?.isFallback
          );

          let skipWeather = false;

          if (hasUsableCachedWeather) {
            skipWeather = true;
            if (__DEV__) {
              console.log('[Preload] 유효 날씨 캐시 적중 — 대기 없이 즉시 시작 (카나리아는 백그라운드 재검증)');
            }
            void (async () => {
              const tCan = perfStart('Startup', 'bgCanaryRevalidate');
              const series = await fetchWeatherCanary(lat, lon, now).catch(() => null);
              perfEnd(tCan, series ? 'ok' : 'null');
              if (!series || !canaryIsUsable(series)) return;
              if (!storedCanary) {
                get().addWeatherCache({
                  ...(cachedWeather as any),
                  canaryPrint: canaryPrint(series),
                });
                return;
              }
              if (!canarySaysSkip(storedCanary, series)) {
                if (__DEV__) console.log('[Preload] 백그라운드 카나리아: 새 모델 런 감지 → 360° 날씨 조용히 갱신');
                const freshRing = await fetchDayWeatherRing(lat, lon, now, true).catch(() => null);
                if (freshRing && freshRing.length > 0 && !(freshRing as any)[0]?.isFallback) {
                  get().addWeatherCache({
                    key: priorityWeatherKey,
                    data: freshRing,
                    timestamp: Date.now(),
                    latitude: lat,
                    longitude: lon,
                    canaryPrint: canaryPrint(series),
                  } as any);
                }
              }
            })();
          }

          await Promise.all([
            (!skipWeather)
              ? (async () => {
                  try {
                    const tRing = perfStart('Startup', 'fetchDayWeatherRing');
                    const ringData = await fetchDayWeatherRing(lat, lon, now, false).catch(() => null);
                    perfEnd(tRing, ringData ? `len=${ringData.length}` : 'null');
                    if (ringData && ringData.length > 0 && !(ringData as any)[0]?.isFallback) {
                      const savedAt = Date.now();
                      get().addWeatherCache({
                        key: priorityWeatherKey,
                        data: ringData,
                        timestamp: savedAt,
                        latitude: lat,
                        longitude: lon,
                      } as any);
                      // 카나리아 지문은 기동 완료를 막지 않고 백그라운드에서 채웁니다.
                      void fetchWeatherCanary(lat, lon, now)
                        .then(series => {
                          if (series && canaryIsUsable(series)) {
                            get().addWeatherCache({
                              key: priorityWeatherKey,
                              data: ringData,
                              timestamp: savedAt,
                              latitude: lat,
                              longitude: lon,
                              canaryPrint: canaryPrint(series),
                            } as any);
                          }
                        })
                        .catch(() => {});
                    }
                  } catch (err: any) {
                    console.warn('Preload Ring Weather failed:', err);
                  }
                })()
              : Promise.resolve(),
            mustFetchTerrain
              ? (() => {
                  const tTer = perfStart('Startup', 'fetchTerrainProfile');
                  return fetchTerrainProfile(lat, lon, 0, 360).then(terrainData => {
                    perfEnd(tTer, terrainData?.isFallback ? 'fallback' : 'ok');
                    if (terrainData && !terrainData.isFallback) {
                      get().addTerrainCache({
                        key: terrainCacheKey(lat, lon),
                        data: terrainData,
                        timestamp: Date.now(),
                        latitude: lat,
                        longitude: lon
                      });
                    }
                  }).catch((err: any) => { perfEnd(tTer, 'err'); console.warn('Preload Terrain failed:', err); });
                })()
              : Promise.resolve()
          ]);
 
          startupTrace.mark('날씨·지형');
          let initialTab: 'sky' | 'map' | 'log' = 'sky';
          try {
            const netState = await NetInfo.fetch();
            const isConnected = netState.isConnected && netState.isInternetReachable !== false;
            if (isConnected) {
              initialTab = 'sky';
            }
          } catch (netErr) {
            console.warn('[Preload] Failed to check network state:', netErr);
          }

          set({ initialTab, preloadStatus: 'simulationReady' });
          startupTrace.mark('준비 끝');
          if (__DEV__) {
            console.log(`[Preload] Completed successfully. Initial tab: ${initialTab}`);
          }
        } catch (err) {
          console.warn('[Preload] Error during initialization preloading:', err);
          set({ preloadStatus: 'preloadFailed' });
        } finally {
          if (!get().startupLocationSettled) set({ startupLocationSettled: true });
          // 3D 씬 렌더 완료 트리거의 안전망 (2초 후 강제 완료)
          setTimeout(() => {
            if (!get().isAppReady) {
              set({ isAppReady: true });
            }
          }, 2000);
        }
      },
    }),
    {
      name: 'solar-path-storage',
      // 저장은 모았다가 한 번에, 바뀐 게 없으면 아예 안 씁니다(`debouncedPersist.ts`). 앱이 뒤로 갈 때 바로 씁니다.
      storage: persistStorage,
      // 저장소에서 읽은 장면은 한 번 더 정리합니다(파일이 깨지거나 앱 버전이 바뀌어도 화면이 망가지지 않게). 나머지는 기본 병합과 같습니다.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<CelestialState>;
        const gq = p.graphicsQuality === 'low' ? 'low' : 'high';
        syncTerrainLookQuality(gq);
        const wrb: WebRenderBackendPref =
          p.webRenderBackend === 'webgpu' || p.webRenderBackend === 'auto' || p.webRenderBackend === 'webgl'
            ? p.webRenderBackend
            : DEFAULT_WEB_RENDER_BACKEND;
        const simRes =
          typeof p.simResolution === 'number' && Number.isFinite(p.simResolution)
            ? Math.max(0.25, Math.min(1, p.simResolution))
            : (Platform.OS === 'web' ? 1.0 : 0.5);
        return {
          ...current,
          ...p,
          graphicsQuality: gq,
          webRenderBackend: wrb,
          simResolution: simRes,
          skySettings: {
            ...current.skySettings,
            pixelArtRows: 0,
            volumetricRes: simRes,
            volumetricGroundGrain: Platform.OS === 'web' ? 0 : (current.skySettings.volumetricGroundGrain ?? 1),
          },
          savedScenes: sanitizeScenes(p.savedScenes),
          spaceLayers: { ...DEFAULT_SPACE_LAYERS, ...(p.spaceLayers ?? {}) },
        };
      },
      // 저장 형식 버전. 키를 더하거나 의미를 바꾸면 올립니다. 이전 설치와의 호환은 요구하지 않으므로,
      // 옛 버전이 남긴 키(지워진 포털 · 사진 클라우드 상태 등)는 읽을 때 버립니다.
      version: 1,
      migrate: (persisted) => {
        const p = (persisted ?? {}) as Record<string, unknown>;
        const kept: Record<string, unknown> = {};
        for (const k of PERSISTED_KEYS) if (k in p) kept[k] = p[k];
        return kept as Partial<CelestialState>;
      },
      partialize: (state) => {
        const out: Record<string, unknown> = {};
        for (const k of PERSISTED_KEYS) out[k] = state[k];
        return out as Partial<CelestialState>;
      },
    }
  )
);
