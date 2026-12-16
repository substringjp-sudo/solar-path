/**
 * TerrainClipmapManager.ts — TerrainEngine Phase 4: 중첩 클립맵 링(Nested Clipmap Ring) &
 * 망원 줌 FOV 섹터 스트리밍 매니저.
 *
 * 지형 피라미드(L0~L3)의 원거리 링(L2/L3)을 통합 관리합니다:
 * - L0 (Fine, z13, 0~3 km, ~15 m/px): 근거리 3D DEM 메시 (`TerrainField` dense patch)
 * - L1 (Regional, z9, 3~55 km, ~240 m/px): 광역 3D DEM + 해안선 마스크 (`TerrainField` coarse patch)
 * - L2 (Horizon Near, z8 → 망원 z10, 52~180 km, ~480 m → ~120 m/px): 초원거리 실루엣 밴드
 * - L3 (Horizon Far, z7 → 망원 z9, 180~400 km, ~960 m → ~240 m/px): 초원거리 실루엣 밴드
 *
 * 핵심 기능:
 * 1. **관측자 이동 재사용(Toroidal / Distance Reuse)**:
 *    - 동일 모드(일반/도트)에서 관측자 이동이 1.5 km 미만이면 400 km 원거리 프로파일을 재스캔하지 않고 재사용합니다.
 * 2. **망원 줌(vFOV ≤ 28°) 국소 고해상도 섹터 보강**:
 *    - 카메라가 멈춘 뒤(350 ms settle) 현재 수평 FOV 내 5° 버킷 중 아직 고해상도로 보강되지 않았고
 *      실제 산악 피크가 존재하는 섹터만 골라 `scanFarHorizonSector`(z10/z9)로 비동기 재스캔합니다.
 *    - 열린 바다/완전 가림 버킷은 즉시 스킵 마킹해 반복 체크 비용을 O(1)로 유지합니다.
 */
import { localOffsetM } from '../../utils/terrain/geoMove';
import type { TileDecoder } from '../../utils/terrain/demCpu';
import {
  scanFarHorizon,
  scanFarHorizonSector,
  type FarHorizonProfile,
} from '../../utils/terrain/farHorizonScanner';

export interface ClipmapRingSpec {
  id: 'L0_FINE' | 'L1_REGIONAL' | 'L2_HORIZON_NEAR' | 'L3_HORIZON_FAR';
  role: 'near-3d' | 'regional-3d' | 'horizon-band';
  baseZoom: number;
  telephotoZoom?: number;
  minDistKm: number;
  maxDistKm: number;
  approxResM: number;
  telephotoResM?: number;
}

/** TerrainEngine 4단 중첩 클립맵 링 규격 (0 ~ 400 km). */
export const CLIPMAP_RINGS: readonly ClipmapRingSpec[] = [
  {
    id: 'L0_FINE',
    role: 'near-3d',
    baseZoom: 13,
    minDistKm: 0,
    maxDistKm: 3,
    approxResM: 15,
  },
  {
    id: 'L1_REGIONAL',
    role: 'regional-3d',
    baseZoom: 9,
    minDistKm: 3,
    maxDistKm: 55,
    approxResM: 240,
  },
  {
    id: 'L2_HORIZON_NEAR',
    role: 'horizon-band',
    baseZoom: 8,
    telephotoZoom: 10,
    minDistKm: 52,
    maxDistKm: 180,
    approxResM: 480,
    telephotoResM: 120,
  },
  {
    id: 'L3_HORIZON_FAR',
    role: 'horizon-band',
    baseZoom: 7,
    telephotoZoom: 9,
    minDistKm: 180,
    maxDistKm: 400,
    approxResM: 960,
    telephotoResM: 240,
  },
] as const;

const BUCKET_DEG = 5;
const NUM_BUCKETS = 360 / BUCKET_DEG; // 72 buckets
const REUSE_RADIUS_M = 1500;
const TELEPHOTO_VFOV_DEG = 28;
const TELEPHOTO_SETTLE_MS = 350;
const TELEPHOTO_CHECK_INTERVAL_MS = 250;
const MAX_SECTOR_SPAN_DEG = 48;
const SECTOR_MARGIN_DEG = 3;

export interface TerrainClipmapDeps {
  resolveTileUri: (z: number, x: number, y: number) => Promise<string>;
  decodeTile: TileDecoder;
  concurrency?: number;
}

export interface TerrainClipmapSyncOptions {
  lat: number;
  lon: number;
  observerGroundElevM?: number;
  isLowSpecMode: boolean;
  /** 디바운스 지연(ms, 기본 350). */
  delayMs?: number;
  /** 기본 스캔 또는 재사용 결과 반영 콜백. */
  onProfile: (profile: FarHorizonProfile | null, fromTelephotoUpgrade: boolean) => void;
  onError?: (err: unknown) => void;
}

export interface TerrainClipmapCameraTick {
  azDeg: number;
  vFovDeg: number;
  aspect: number;
  interacting: boolean;
  nowMs?: number;
  onProfile: (profile: FarHorizonProfile, fromTelephotoUpgrade: boolean) => void;
}

export interface TerrainClipmapState {
  hasProfile: boolean;
  mode: 'dot' | 'std' | null;
  upgradedBuckets: number;
  totalBuckets: number;
  sectorInFlight: boolean;
  rings: readonly ClipmapRingSpec[];
}

export interface TerrainClipmapManager {
  /** 관측 위치·모드 변경 시 원거리 링(L2/L3)을 동기화합니다. 반환된 함수로 예약/진행 중인 요청을 취소할 수 있습니다. */
  syncLocation: (opts: TerrainClipmapSyncOptions) => () => void;
  /** 매 프레임(O(1)) 호출되어 망원 줌 정지 상태에서 가시 방위 섹터를 고해상도(z10/z9)로 보강합니다. */
  onCameraTick: (tick: TerrainClipmapCameraTick) => void;
  getState: () => TerrainClipmapState;
  reset: () => void;
  dispose: () => void;
}

function normDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** [azMinDeg, azMaxDeg] 구간과 겹치는 5° 버킷 인덱스 목록을 반환합니다. */
function collectBucketsInArc(azMinDeg: number, azMaxDeg: number): number[] {
  const a0 = normDeg(azMinDeg);
  const a1 = normDeg(azMaxDeg);
  const wraps = a1 < a0;
  const out: number[] = [];
  for (let b = 0; b < NUM_BUCKETS; b++) {
    const bStart = b * BUCKET_DEG;
    const bEnd = bStart + BUCKET_DEG;
    const mid = bStart + BUCKET_DEG * 0.5;
    const hits = wraps
      ? (bEnd >= a0 || bStart <= a1 || mid >= a0 || mid <= a1)
      : (bEnd >= a0 && bStart <= a1);
    if (hits) out.push(b);
  }
  return out;
}

/** 특정 5° 버킷에 유효한 원거리 산악 피크가 있는 밴드 비트마스크(bit0=band0, bit1=band1, bit2=band2)를 반환합니다. */
function bucketBandPeakMask(profile: FarHorizonProfile, bucketIdx: number): number {
  const { azBins, bands } = profile;
  const bStartDeg = bucketIdx * BUCKET_DEG;
  const bEndDeg = bStartDeg + BUCKET_DEG;
  const i0 = Math.floor((bStartDeg / 360) * azBins);
  const i1 = Math.min(azBins - 1, Math.ceil((bEndDeg / 360) * azBins));
  let mask = 0;
  for (let b = 0; b < bands.length; b++) {
    const band = bands[b];
    if (!band) continue;
    for (let i = i0; i <= i1; i++) {
      const idx = ((i % azBins) + azBins) % azBins;
      if (band.elevM[idx] > 1.0 && band.distM[idx] > 500) {
        mask |= 1 << b;
        break;
      }
    }
  }
  return mask;
}

export function createTerrainClipmapManager(deps: TerrainClipmapDeps): TerrainClipmapManager {
  let activeProfile: FarHorizonProfile | null = null;
  let activeMode: 'dot' | 'std' | null = null;
  let activeKey: string | null = null;
  let baseAbort: AbortController | null = null;
  let baseTimer: ReturnType<typeof setTimeout> | null = null;
  let sectorAbort: AbortController | null = null;
  let sectorInFlight = false;
  let lastInteractionMs = 0;
  let lastSectorCheckMs = 0;
  let disposed = false;

  // 0 = 미보강, 1 = 망원 고해상도 보강 완료, 2 = 산악 피크 없음(바다/가림 스킵)
  const bucketStatus = new Uint8Array(NUM_BUCKETS);

  const cancelPending = () => {
    if (baseTimer) {
      clearTimeout(baseTimer);
      baseTimer = null;
    }
    baseAbort?.abort();
    baseAbort = null;
    sectorAbort?.abort();
    sectorAbort = null;
    sectorInFlight = false;
  };

  const syncLocation = (opts: TerrainClipmapSyncOptions): (() => void) => {
    if (disposed) return () => {};
    const { lat, lon, observerGroundElevM, isLowSpecMode, delayMs = 350, onProfile, onError } = opts;
    const mode: 'dot' | 'std' = isLowSpecMode ? 'dot' : 'std';
    const key = `${lat.toFixed(3)},${lon.toFixed(3)}|${mode}`;

    // 동일 키면 재스캔 불필요
    if (activeKey === key && activeProfile) {
      return () => {};
    }

    // 동일 모드 + 1.5 km 미만 이동이면 기존 400 km 프로파일을 재사용
    if (activeProfile && activeMode === mode) {
      const off = localOffsetM(
        { latitude: activeProfile.lat, longitude: activeProfile.lon },
        lat,
        lon,
      );
      if (Math.hypot(off.eastM, off.northM) < REUSE_RADIUS_M) {
        activeKey = key;
        onProfile(activeProfile, false);
        return () => {};
      }
    }

    cancelPending();
    const ctl = new AbortController();
    baseAbort = ctl;

    const timer = setTimeout(() => {
      baseTimer = null;
      if (ctl.signal.aborted || disposed) return;
      void scanFarHorizon({
        lat,
        lon,
        observerGroundElevM:
          typeof observerGroundElevM === 'number' && Number.isFinite(observerGroundElevM)
            ? observerGroundElevM
            : undefined,
        startDistKm: isLowSpecMode ? 3 : 52,
        resolveTileUri: deps.resolveTileUri,
        decodeTile: deps.decodeTile,
        concurrency: deps.concurrency,
        signal: ctl.signal,
      })
        .then((profile) => {
          if (ctl.signal.aborted || disposed) return;
          activeProfile = profile;
          activeMode = mode;
          activeKey = key;
          bucketStatus.fill(0);
          onProfile(profile, false);
        })
        .catch((err) => {
          if (ctl.signal.aborted || disposed) return;
          onError?.(err);
        });
    }, delayMs);
    baseTimer = timer;

    return () => {
      if (baseTimer === timer) {
        clearTimeout(timer);
        baseTimer = null;
      }
      if (baseAbort === ctl) {
        baseAbort = null;
      }
      ctl.abort();
    };
  };

  const onCameraTick = (tick: TerrainClipmapCameraTick): void => {
    if (disposed) return;
    const now = tick.nowMs ?? performance.now();
    if (tick.interacting) {
      lastInteractionMs = now;
      return;
    }
    if (!activeProfile || sectorInFlight) return;
    if (!Number.isFinite(tick.vFovDeg) || tick.vFovDeg > TELEPHOTO_VFOV_DEG) return;
    if (now - lastInteractionMs < TELEPHOTO_SETTLE_MS) return;
    if (now - lastSectorCheckMs < TELEPHOTO_CHECK_INTERVAL_MS) return;
    lastSectorCheckMs = now;

    const aspect = Number.isFinite(tick.aspect) && tick.aspect > 0.2 ? tick.aspect : 1;
    const vFovRad = (Math.max(2, tick.vFovDeg) * Math.PI) / 180;
    const hFovDeg = Math.min(
      MAX_SECTOR_SPAN_DEG,
      Math.max(6, (2 * Math.atan(Math.tan(vFovRad * 0.5) * aspect) * 180) / Math.PI + SECTOR_MARGIN_DEG),
    );
    const halfSpan = hFovDeg * 0.5;
    const azMinDeg = normDeg(tick.azDeg - halfSpan);
    const azMaxDeg = normDeg(tick.azDeg + halfSpan);

    const visibleBuckets = collectBucketsInArc(azMinDeg, azMaxDeg);
    const pendingBuckets: number[] = [];
    let combinedBandMask = 0;

    for (let i = 0; i < visibleBuckets.length; i++) {
      const b = visibleBuckets[i];
      if (bucketStatus[b] !== 0) continue;
      const mask = bucketBandPeakMask(activeProfile, b);
      if (mask === 0) {
        // 열린 바다 또는 앞산 완전 가림 버킷은 스킵 처리
        bucketStatus[b] = 2;
      } else {
        pendingBuckets.push(b);
        combinedBandMask |= mask;
      }
    }

    if (pendingBuckets.length === 0) return;

    // 가시 버킷에 존재하는 가장 가까운 원거리 밴드를 우선 고해상도 보강
    const isDot = activeProfile.startDistKm < 45;
    let minDistKm: number;
    let maxDistKm: number;
    let targetZoom: number;

    if (isDot) {
      if (combinedBandMask & 1) {
        minDistKm = activeProfile.startDistKm;
        maxDistKm = Math.min(55, activeProfile.maxDistKm);
        targetZoom = 10;
      } else if (combinedBandMask & 2) {
        minDistKm = 55;
        maxDistKm = Math.min(175, activeProfile.maxDistKm);
        targetZoom = 10;
      } else {
        minDistKm = Math.min(175, activeProfile.maxDistKm);
        maxDistKm = activeProfile.maxDistKm;
        targetZoom = 9;
      }
    } else {
      if (combinedBandMask & 3) {
        minDistKm = activeProfile.startDistKm;
        maxDistKm = Math.min(180, activeProfile.maxDistKm);
        targetZoom = 10;
      } else {
        minDistKm = 180;
        maxDistKm = activeProfile.maxDistKm;
        targetZoom = 9;
      }
    }

    if (maxDistKm <= minDistKm) {
      for (const b of pendingBuckets) bucketStatus[b] = 2;
      return;
    }

    const profileRef = activeProfile;
    const ctl = new AbortController();
    sectorAbort = ctl;
    sectorInFlight = true;

    void scanFarHorizonSector(profileRef, {
      azMinDeg,
      azMaxDeg,
      minDistKm,
      maxDistKm,
      targetZoom,
      resolveTileUri: deps.resolveTileUri,
      decodeTile: deps.decodeTile,
      concurrency: deps.concurrency,
      signal: ctl.signal,
    })
      .then((ok) => {
        if (ctl.signal.aborted || disposed || activeProfile !== profileRef) return;
        for (const b of pendingBuckets) bucketStatus[b] = 1;
        if (ok) {
          tick.onProfile(profileRef, true);
        }
      })
      .catch(() => {
        // 개별 섹터 보강 실패는 기존 Stage 1 실루엣을 그대로 유지합니다.
      })
      .finally(() => {
        if (sectorAbort === ctl) {
          sectorAbort = null;
          sectorInFlight = false;
        }
      });
  };

  const getState = (): TerrainClipmapState => {
    let upgraded = 0;
    for (let i = 0; i < NUM_BUCKETS; i++) {
      if (bucketStatus[i] === 1) upgraded++;
    }
    return {
      hasProfile: activeProfile !== null,
      mode: activeMode,
      upgradedBuckets: upgraded,
      totalBuckets: NUM_BUCKETS,
      sectorInFlight,
      rings: CLIPMAP_RINGS,
    };
  };

  const reset = () => {
    cancelPending();
    activeProfile = null;
    activeMode = null;
    activeKey = null;
    bucketStatus.fill(0);
  };

  const dispose = () => {
    disposed = true;
    reset();
  };

  return {
    syncLocation,
    onCameraTick,
    getState,
    reset,
    dispose,
  };
}
