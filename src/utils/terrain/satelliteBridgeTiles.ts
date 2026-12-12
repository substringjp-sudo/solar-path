/**
 * satelliteBridgeTiles.ts — 3D 지상 시뮬레이션(고도 20km)과 우주 지구본 사이를 잇는
 * 무료 Esri World Imagery 위성 타일(Web Mercator XYZ)의 좌표·축척 계산 순수 유틸.
 *
 * 3개 줌 단계(z=10 근역 ~90km, z=8 중역 ~370km, z=6 광역 ~1,490km)를 각각 3×3 격자(768×768px)로
 * 깔아 세로 화면에서도 검은 여백 없이 18km → 1,000km+ 구간을 연속 확대·축소합니다.
 */
import { D2R } from '../math';

export const BRIDGE_TILE_SIZE = 256;
export const BRIDGE_GRID_SIDE = 3;
export const BRIDGE_GRID_PX = BRIDGE_TILE_SIZE * BRIDGE_GRID_SIDE; // 768

/**
 * 겹쳐 그릴 3개 줌 단계 (아래 → 위 순서: 광역이 바닥, 근역이 최상단).
 * 4배 간격(2^2)으로 배치해 각 단계가 끊김 없이 다음 단계를 덮습니다.
 */
export const BRIDGE_ZOOM_LEVELS = [6, 8, 10] as const;

export interface BridgeTileItem {
  key: string;
  url: string;
  col: number;
  row: number;
}

export interface BridgeTileLayer {
  zoom: number;
  centerTileX: number;
  centerTileY: number;
  tiles: BridgeTileItem[];
}

export interface BridgeLayerTransform {
  translateX: number;
  translateY: number;
  scale: number;
  /** 화면에서 3×3 격자가 지나치게 크거나 작을 때 불투명도를 줄여 불필요한 오버드로우 방지 */
  opacity: number;
}

/** 위경도 → Web Mercator 타일 좌표(실수, [0, 2^z]). */
export function latLonToMercatorTile(latDeg: number, lonDeg: number, zoom: number): { mx: number; my: number } {
  const n = Math.pow(2, zoom);
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, latDeg));
  const latRad = clampedLat * D2R;
  const mx = ((lonDeg + 180) / 360) * n;
  const my = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { mx, my };
}

/** Esri World Imagery 무료 위성 타일 URL (ArcGIS REST 규격: /{z}/{y}/{x}). */
export function esriWorldImageryUrl(zoom: number, tileX: number, tileY: number): string {
  return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${zoom}/${tileY}/${tileX}`;
}

/** 기준 위경도 주변의 3×3 위성 타일 격자 목록을 3개 줌 단계별로 생성합니다. */
export function buildSatelliteBridgeLayers(homeLat: number, homeLon: number): BridgeTileLayer[] {
  return BRIDGE_ZOOM_LEVELS.map((zoom) => {
    const n = Math.pow(2, zoom);
    const { mx, my } = latLonToMercatorTile(homeLat, homeLon, zoom);
    const centerTileX = Math.floor(mx);
    const centerTileY = Math.max(0, Math.min(n - 1, Math.floor(my)));
    const tiles: BridgeTileItem[] = [];

    for (let dy = -1; dy <= 1; dy++) {
      const ty = centerTileY + dy;
      if (ty < 0 || ty >= n) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const tx = ((centerTileX + dx) % n + n) % n;
        tiles.push({
          key: `${zoom}_${tx}_${ty}`,
          url: esriWorldImageryUrl(zoom, tx, ty),
          col: dx + 1,
          row: dy + 1,
        });
      }
    }
    return { zoom, centerTileX, centerTileY, tiles };
  });
}

/**
 * 현재 화면 중심(viewLat, viewLon)과 가로 경도 폭(lonDeltaDeg)에 맞춰
 * 768×768px 3×3 타일 격자의 정확한 화면 변환(translateX, translateY, scale)을 계산합니다.
 * MapGlobe(morph=0 메르카토르) 및 3D 수직 하향 카메라와 1:1 픽셀 정렬됩니다.
 */
export function computeBridgeLayerTransform(
  layer: BridgeTileLayer,
  viewLat: number,
  viewLon: number,
  lonDeltaDeg: number,
  screenW: number,
): BridgeLayerTransform {
  const n = Math.pow(2, layer.zoom);
  const safeDelta = Math.max(1e-4, lonDeltaDeg);
  const tilePx = (screenW * (360 / n)) / safeDelta;
  const scale = tilePx / BRIDGE_TILE_SIZE;

  const { mx: viewMx, my: viewMy } = latLonToMercatorTile(viewLat, viewLon, layer.zoom);
  let dxCenter = layer.centerTileX + 0.5 - viewMx;
  if (dxCenter > n * 0.5) dxCenter -= n;
  if (dxCenter < -n * 0.5) dxCenter += n;
  const dyCenter = layer.centerTileY + 0.5 - viewMy;

  // 최상단 근역(z=10)이나 중역(z=8)이 화면에 너무 작게 축소되면 부드럽게 투명해져 아래 광역 타일과 이음매가 안 보이게 함
  const gridScreenW = BRIDGE_GRID_PX * scale;
  let opacity = 1;
  if (layer.zoom > BRIDGE_ZOOM_LEVELS[0]) {
    const t = (gridScreenW - screenW * 0.45) / (screenW * 0.35);
    opacity = t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
  }

  return {
    translateX: dxCenter * tilePx,
    translateY: dyCenter * tilePx,
    scale,
    opacity,
  };
}

/** 태양 고도각(°)에 따른 위성 브릿지 야간·박명 어둡기(0=한낮, 0.78=한밤). */
export function bridgeNightDimOpacity(sunAltitudeDeg: number): number {
  if (sunAltitudeDeg >= 8) return 0;
  if (sunAltitudeDeg <= -12) return 0.78;
  const t = (8 - sunAltitudeDeg) / 20;
  return 0.78 * (t * t * (3 - 2 * t));
}
