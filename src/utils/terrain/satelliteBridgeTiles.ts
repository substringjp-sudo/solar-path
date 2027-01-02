/**
 * satelliteBridgeTiles.ts — 위성 타일(Web Mercator XYZ)의 좌표와 무료 Esri World Imagery 주소.
 */
import { D2R } from '../math';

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

