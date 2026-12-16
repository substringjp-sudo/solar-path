/**
 * geospatial.ts — 자체 WGS84 타원체 · 측지 좌표(Geodetic) · ECEF 태양/달 방향 계산 모듈.
 * 외부 @takram/three-geospatial 및 @takram/three-atmosphere 지리/천문 함수를 완전 대체합니다.
 */
import { Matrix4, Vector3 } from 'three';

export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;

export function radians(degrees: number): number {
  return degrees * DEG_TO_RAD;
}

export function degrees(rads: number): number {
  return rads * RAD_TO_DEG;
}

export class Ellipsoid {
  static readonly WGS84 = new Ellipsoid(6378137.0, 6378137.0, 6356752.3142451793);

  readonly radii: Vector3;
  readonly radiiSquared: Vector3;
  readonly oneOverRadiiSquared: Vector3;

  constructor(x: number, y: number, z: number) {
    this.radii = new Vector3(x, y, z);
    this.radiiSquared = new Vector3(x * x, y * y, z * z);
    this.oneOverRadiiSquared = new Vector3(1 / (x * x), 1 / (y * y), 1 / (z * z));
  }

  /** ECEF 위치의 타원체 외향 단위 법선(지표 위 방향). */
  getSurfaceNormal(position: Vector3, result = new Vector3()): Vector3 {
    result.copy(position).multiply(this.oneOverRadiiSquared);
    const len = result.length();
    if (len > 0) result.divideScalar(len);
    else result.set(0, 0, 1);
    return result;
  }

  /**
   * 관측점의 국소 North-Up-East(NUE) → ECEF 변환 행렬.
   * - X축: 북(North)
   * - Y축: 위(Up, 타원체 법선)
   * - Z축: 동(East)
   * - 평행이동: origin(ECEF m)
   * (오른손 좌표계: North × Up = East)
   */
  getNorthUpEastFrame(origin: Vector3, result = new Matrix4()): Matrix4 {
    const up = this.getSurfaceNormal(origin, new Vector3());
    const east = new Vector3(-origin.y, origin.x, 0);
    if (east.lengthSq() < 1e-12) {
      east.set(0, 1, 0);
    } else {
      east.normalize();
    }
    const north = new Vector3().crossVectors(up, east).normalize();
    // makeBasis(xAxis=North, yAxis=Up, zAxis=East)
    result.makeBasis(north, up, east);
    result.setPosition(origin);
    return result;
  }
}

export class Geodetic {
  longitude: number;
  latitude: number;
  height: number;

  /** @param longitude 라디안 (동경 양수) @param latitude 라디안 (북위 양수) @param height 해발 고도 (m) */
  constructor(longitude = 0, latitude = 0, height = 0) {
    this.longitude = longitude;
    this.latitude = latitude;
    this.height = height;
  }

  toECEF(result = new Vector3(), ellipsoid: Ellipsoid = Ellipsoid.WGS84): Vector3 {
    const cosLat = Math.cos(this.latitude);
    const sinLat = Math.sin(this.latitude);
    const cosLon = Math.cos(this.longitude);
    const sinLon = Math.sin(this.longitude);

    // 단위 법선 n = (cosLat*cosLon, cosLat*sinLon, sinLat)
    const nx = cosLat * cosLon;
    const ny = cosLat * sinLon;
    const nz = sinLat;

    const r2 = ellipsoid.radiiSquared;
    const kx = r2.x * nx;
    const ky = r2.y * ny;
    const kz = r2.z * nz;
    const gamma = Math.sqrt(nx * kx + ny * ky + nz * kz);

    result.set(
      kx / gamma + this.height * nx,
      ky / gamma + this.height * ny,
      kz / gamma + this.height * nz,
    );
    return result;
  }
}

const _normalTmp = new Vector3();

/**
 * WGS84 타원체 위의 ECEF 위치를 구형 Bruneton 대기 바닥 반지름(bottomRadiusM = 6,360,000 m)에
 * 접하도록 이동시키는 고도 보정 오프셋(m)을 반환합니다.
 * 보정 후 위치 `pos + offset` 의 길이는 정확히 `bottomRadiusM + heightAboveEllipsoid` 에 근접합니다.
 */
export function getAltitudeCorrectionOffset(
  ecefPosition: Vector3,
  bottomRadiusM: number,
  ellipsoid: Ellipsoid = Ellipsoid.WGS84,
  result = new Vector3(),
): Vector3 {
  const n = ellipsoid.getSurfaceNormal(ecefPosition, _normalTmp);
  // 타원체 표면 위 투영점까지의 거리 추정: p_surface ≈ (r2 * n) / sqrt(n · (r2 * n))
  const r2 = ellipsoid.radiiSquared;
  const kx = r2.x * n.x;
  const ky = r2.y * n.y;
  const kz = r2.z * n.z;
  const gamma = Math.sqrt(n.x * kx + n.y * ky + n.z * kz);
  const sx = kx / gamma;
  const sy = ky / gamma;
  const sz = kz / gamma;

  // 구형 대기 바닥(중심 원점, 반지름 bottomRadiusM)의 법선 방향 접점 = n * bottomRadiusM
  // offset = (n * bottomRadiusM) - surfacePoint
  result.set(
    n.x * bottomRadiusM - sx,
    n.y * bottomRadiusM - sy,
    n.z * bottomRadiusM - sz,
  );
  return result;
}

/** 율리우스일(JD)에서 J2000.0(2000-01-01T12:00:00Z) 이후 경과 일수 d 를 구합니다. */
function daysSinceJ2000(date: Date | number): number {
  const ms = typeof date === 'number' ? date : date.getTime();
  return ms / 86400000 - 10957.5;
}

/** 그리니치 평균 항성시(GMST, 라디안). */
function gmstRadians(d: number): number {
  // IAU 1982 / Meeus 근사 (초 단위 오차 < 0.1초)
  const gmstDeg = (280.46061837 + 360.98564736629 * d) % 360;
  return radians(gmstDeg < 0 ? gmstDeg + 360 : gmstDeg);
}

/** 적경(ra, rad)·적위(dec, rad)와 GMST(rad)를 ECEF 단위 벡터로 변환합니다. */
function equatorialToECEF(ra: number, dec: number, gmst: number, result: Vector3): Vector3 {
  const lon = ra - gmst;
  const cosDec = Math.cos(dec);
  return result.set(
    cosDec * Math.cos(lon),
    cosDec * Math.sin(lon),
    Math.sin(dec),
  ).normalize();
}

/**
 * 주어진 시각의 태양 방향 단위 벡터(ECEF).
 * Meeus 저차 태양 천체력(정확도 ~0.01°, 대기 산란 및 그림자 계산에 충분).
 */
export function getSunDirectionECEF(date: Date | number, result = new Vector3()): Vector3 {
  const d = daysSinceJ2000(date);
  const T = d / 36525;

  // 태양 평균 황경 L0 및 평균 근점이각 M (deg)
  const L0 = (280.46646 + 36000.76983 * T + 0.0003032 * T * T) % 360;
  const M = radians((357.52911 + 35999.05029 * T - 0.0001537 * T * T) % 360);

  // 중심차 C (deg)
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(M) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * M) +
    0.000289 * Math.sin(3 * M);

  const trueLon = radians(L0 + C);
  // 황도 경사각 ε (rad)
  const eps = radians(23.439291 - 0.0130042 * T);

  const sinLon = Math.sin(trueLon);
  const cosLon = Math.cos(trueLon);
  const ra = Math.atan2(Math.cos(eps) * sinLon, cosLon);
  const dec = Math.asin(Math.sin(eps) * sinLon);

  return equatorialToECEF(ra, dec, gmstRadians(d), result);
}

/**
 * 주어진 시각의 달 방향 단위 벡터(ECEF).
 * Meeus 간략 달 궤도(주요 섭동항 포함, 정확도 ~0.3°).
 */
export function getMoonDirectionECEF(date: Date | number, result = new Vector3()): Vector3 {
  const d = daysSinceJ2000(date);
  const T = d / 36525;

  const L = radians(218.3164477 + 481267.88123421 * T);
  const D = radians(297.8501921 + 445267.1114034 * T);
  const M = radians(357.5291092 + 35999.0502909 * T);
  const Mp = radians(134.9633964 + 477198.8675055 * T);
  const F = radians(93.2720950 + 483202.0175233 * T);

  // 황경 λ (rad)
  const lon =
    L +
    radians(
      6.288774 * Math.sin(Mp) +
        1.274027 * Math.sin(2 * D - Mp) +
        0.658314 * Math.sin(2 * D) +
        0.213618 * Math.sin(2 * Mp) -
        0.185116 * Math.sin(M) -
        0.114332 * Math.sin(2 * F),
    );

  // 황위 β (rad)
  const lat = radians(
    5.128122 * Math.sin(F) +
      0.280602 * Math.sin(Mp + F) +
      0.277693 * Math.sin(Mp - F) +
      0.173237 * Math.sin(2 * D - F),
  );

  const eps = radians(23.439291 - 0.0130042 * T);
  const sinLon = Math.sin(lon);
  const cosLon = Math.cos(lon);
  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const sinEps = Math.sin(eps);
  const cosEps = Math.cos(eps);

  const ra = Math.atan2(sinLon * cosEps - Math.tan(lat) * sinEps, cosLon);
  const dec = Math.asin(sinLat * cosEps + cosLat * sinEps * sinLon);

  return equatorialToECEF(ra, dec, gmstRadians(d), result);
}
