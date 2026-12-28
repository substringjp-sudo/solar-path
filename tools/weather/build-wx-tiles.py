#!/usr/bin/env python3
"""
build-wx-tiles.py — ForeScape WX1 바이너리 기상 타일 빌더 (프로토타입)

포맷: WX1 v1 (little-endian)
  - 고정 헤더: 32 bytes (<4sBBBBHHhhHHIII)
      0..3   magic = b"WX1\\x00"
      4      version = 1
      5      tier (0=sfc, 1=3d, 2=aq)
      6      varCount
      7      hours
      8..9   nx (uint16)
      10..11 ny (uint16)
      12..13 latMinX100 (int16)
      14..15 lonMinX100 (int16)
      16..17 resDegX1000 (uint16)
      18..19 flags (uint16, bit0=gzip, bit1=missingSentinel)
      20..23 runEpochMin (uint32, UTC minutes since 1970-01-01)
      24..27 dayEpochDays (uint32, UTC days since 1970-01-01)
      28..31 reserved = 0
  - 변수 디스크립터: varCount * 16 bytes (<HBxHxxff)
      0..1   varId (uint16)
      2      dtype (uint8: 0=uint8, 1=int16, 2=uint16)
      3      pad (0)
      4..5   levelHpa (uint16, 지표면=0)
      6..7   pad2 (0)
      8..11  scale (float32)
      12..15 offset (float32)
  - 데이터 블록: SoA [var][hour][y][x]
      실제 값 복원: real = raw * scale + offset
      결측 sentinel: uint8=255, int16=-32768, uint16=65535

사용 예:
  python3 tools/weather/build-wx-tiles.py --mode synthetic --out-dir dist/r2-wx --date 2026-12-28 --run 2026-12-28T00Z
"""

from __future__ import annotations

import argparse
import gzip
import json
import math
import struct
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

WX_MAGIC = b"WX1\x00"
WX_VERSION = 1

TIER_ID = {"sfc": 0, "3d": 1, "aq": 2}
DTYPE_UINT8 = 0
DTYPE_INT16 = 1
DTYPE_UINT16 = 2

MISSING_UINT8 = 255
MISSING_INT16 = -32768
MISSING_UINT16 = 65535

HEADER_FMT = "<4sBBBBHHhhHHIII"
DESC_FMT = "<HBxHxxff"
FLAG_GZIP = 1 << 0
FLAG_MISSING_SENTINEL = 1 << 1

assert struct.calcsize(HEADER_FMT) == 32
assert struct.calcsize(DESC_FMT) == 16


@dataclass(frozen=True)
class VarSpec:
    var_id: int
    name: str
    dtype: int
    scale: float
    offset: float
    level_hpa: int = 0


# src/utils/weather/wxTileDecoder.ts 의 WX_VAR_ID 와 1:1 일치해야 합니다.
PROFILE_LEVELS = (1000, 975, 950, 925, 900, 850, 800, 750, 700, 600, 500, 400, 300, 250, 200)
THERMO_RH_LEVELS = (1000, 975, 950, 925, 900, 850, 800, 750, 700, 600, 500, 400, 300)
WIND_LEVELS = (850, 600, 250)

SFC_SPECS: List[VarSpec] = [
    VarSpec(1, "cloud_cover", DTYPE_UINT8, 0.4, 0.0),
    VarSpec(2, "cloud_cover_low", DTYPE_UINT8, 0.4, 0.0),
    VarSpec(3, "cloud_cover_mid", DTYPE_UINT8, 0.4, 0.0),
    VarSpec(4, "cloud_cover_high", DTYPE_UINT8, 0.4, 0.0),
    VarSpec(5, "temperature_2m", DTYPE_INT16, 0.1, 0.0),
    VarSpec(6, "dew_point_2m", DTYPE_INT16, 0.1, 0.0),
    VarSpec(7, "visibility", DTYPE_UINT16, 1.0, 0.0),
    VarSpec(8, "precipitation", DTYPE_UINT16, 0.05, 0.0),
    VarSpec(9, "snowfall", DTYPE_UINT16, 0.05, 0.0),
    VarSpec(10, "snow_depth", DTYPE_UINT16, 0.005, 0.0),
    VarSpec(11, "boundary_layer_height", DTYPE_UINT16, 1.0, 0.0),
    VarSpec(12, "pressure_msl", DTYPE_UINT16, 0.1, 850.0),
    VarSpec(13, "shortwave_radiation", DTYPE_UINT16, 1.0, 0.0),
    VarSpec(14, "direct_normal_irradiance", DTYPE_UINT16, 1.0, 0.0),
    VarSpec(15, "total_column_integrated_water_vapour", DTYPE_UINT16, 0.05, 0.0),
    VarSpec(16, "wind_gusts_10m", DTYPE_UINT16, 0.1, 0.0),
    VarSpec(17, "weather_code", DTYPE_UINT8, 1.0, 0.0),
]

THREED_SPECS: List[VarSpec] = [
    *(VarSpec(101, f"wind_u_{p}hPa", DTYPE_INT16, 0.1, 0.0, p) for p in WIND_LEVELS),
    *(VarSpec(102, f"wind_v_{p}hPa", DTYPE_INT16, 0.1, 0.0, p) for p in WIND_LEVELS),
    *(VarSpec(103, f"cloud_cover_{p}hPa", DTYPE_UINT8, 0.4, 0.0, p) for p in PROFILE_LEVELS),
    *(VarSpec(104, f"geopotential_height_{p}hPa", DTYPE_UINT16, 1.0, 0.0, p) for p in PROFILE_LEVELS),
    *(VarSpec(105, f"temperature_{p}hPa", DTYPE_INT16, 0.1, 0.0, p) for p in PROFILE_LEVELS),
    *(VarSpec(106, f"relative_humidity_{p}hPa", DTYPE_UINT8, 0.4, 0.0, p) for p in THERMO_RH_LEVELS),
    VarSpec(107, "cape", DTYPE_UINT16, 1.0, 0.0),
    VarSpec(108, "convective_inhibition", DTYPE_INT16, 1.0, 0.0),
    VarSpec(109, "freezing_level_height", DTYPE_UINT16, 1.0, 0.0),
]

AQ_SPECS: List[VarSpec] = [
    VarSpec(201, "aerosol_optical_depth", DTYPE_UINT16, 0.001, 0.0),
    VarSpec(202, "dust", DTYPE_UINT16, 0.1, 0.0),
    VarSpec(203, "pm2_5", DTYPE_UINT16, 0.1, 0.0),
    VarSpec(204, "pm10", DTYPE_UINT16, 0.1, 0.0),
    VarSpec(205, "ozone", DTYPE_UINT16, 0.1, 0.0),
    VarSpec(206, "nitrogen_dioxide", DTYPE_UINT16, 0.1, 0.0),
]

TIER_SPECS: Dict[str, List[VarSpec]] = {
    "sfc": SFC_SPECS,
    "3d": THREED_SPECS,
    "aq": AQ_SPECS,
}


def quantize_value(val: Optional[float], dtype: int, scale: float, offset: float) -> int:
    if val is None or not math.isfinite(val):
        if dtype == DTYPE_UINT8:
            return MISSING_UINT8
        if dtype == DTYPE_INT16:
            return MISSING_INT16
        return MISSING_UINT16

    q = int(round((val - offset) / scale))
    if dtype == DTYPE_UINT8:
        return max(0, min(MISSING_UINT8 - 1, q))
    if dtype == DTYPE_INT16:
        return max(MISSING_INT16 + 1, min(32767, q))
    return max(0, min(MISSING_UINT16 - 1, q))


def pack_array(values: List[Optional[float]], spec: VarSpec) -> bytes:
    q = [quantize_value(v, spec.dtype, spec.scale, spec.offset) for v in values]
    if spec.dtype == DTYPE_UINT8:
        return struct.pack(f"<{len(q)}B", *q)
    if spec.dtype == DTYPE_INT16:
        return struct.pack(f"<{len(q)}h", *q)
    return struct.pack(f"<{len(q)}H", *q)


def parse_run_epoch_min(run_iso: str) -> int:
    clean = run_iso.strip()
    if clean.endswith("Z"):
        clean = clean[:-1] + "+00:00"
    if "T" in clean and len(clean.split("T")[1].replace("+00:00", "")) == 2:
        clean = clean.replace("+00:00", ":00+00:00")
    dt = datetime.fromisoformat(clean)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() // 60)


def parse_day_epoch_days(date_str: str) -> int:
    dt = datetime.strptime(date_str, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    return int(dt.timestamp() // 86400)


def build_synthetic_series(
    spec: VarSpec,
    hours: int,
    ny: int,
    nx: int,
    lat_min: float,
    lon_min: float,
    res_deg: float,
) -> List[Optional[float]]:
    out: List[Optional[float]] = []
    for h in range(hours):
        diurnal = math.sin((h - 6) / 24.0 * 2.0 * math.pi)
        sun_up = max(0.0, math.sin((h - 6) / 12.0 * math.pi)) if 6 <= h <= 18 else 0.0
        for iy in range(ny):
            lat = lat_min + iy * res_deg
            for ix in range(nx):
                lon = lon_min + ix * res_deg
                wave = 0.5 + 0.5 * math.sin(lat * 0.9 + h * 0.15) * math.cos(lon * 0.7 - h * 0.12)
                n = spec.name
                if n.startswith("cloud_cover"):
                    p_factor = 1.0 if spec.level_hpa == 0 else max(0.1, (spec.level_hpa - 150) / 850.0)
                    val = max(0.0, min(100.0, wave * 90.0 * p_factor))
                elif n == "temperature_2m":
                    val = 12.0 - (lat - 35.0) * 0.6 + diurnal * 5.0
                elif n == "dew_point_2m":
                    val = 7.0 - (lat - 35.0) * 0.5 + diurnal * 2.0
                elif n.startswith("temperature_"):
                    std_t = 15.0 - 0.048 * (1000 - spec.level_hpa) * 1.4
                    val = std_t - (lat - 35.0) * 0.4 + wave * 1.5
                elif n.startswith("relative_humidity_"):
                    val = max(5.0, min(100.0, 45.0 + wave * 45.0))
                elif n.startswith("geopotential_height_"):
                    val = max(0.0, 44330.0 * (1.0 - (spec.level_hpa / 1013.25) ** 0.1903))
                elif n.startswith("wind_u_"):
                    val = 8.0 + (1000 - spec.level_hpa) * 0.06 + math.sin(lat * 0.4) * 5.0
                elif n.startswith("wind_v_"):
                    val = 2.0 + math.cos(lon * 0.4 + h * 0.1) * 6.0
                elif n == "visibility":
                    val = 12000.0 + (1.0 - wave) * 20000.0
                elif n in ("precipitation", "snowfall"):
                    val = 0.0 if wave < 0.78 else (wave - 0.78) * 10.0
                elif n == "snow_depth":
                    val = 0.0
                elif n == "boundary_layer_height":
                    val = 300.0 + sun_up * 1200.0
                elif n == "pressure_msl":
                    val = 1013.2 + math.sin(lon * 0.3) * 6.0
                elif n == "shortwave_radiation":
                    val = sun_up * 720.0 * (1.0 - wave * 0.4)
                elif n == "direct_normal_irradiance":
                    val = sun_up * 880.0 * (1.0 - wave * 0.6)
                elif n == "total_column_integrated_water_vapour":
                    val = 18.0 + wave * 20.0
                elif n == "wind_gusts_10m":
                    val = 14.0 + wave * 22.0
                elif n == "weather_code":
                    val = 3.0 if wave > 0.5 else 1.0
                elif n == "cape":
                    val = 0.0 if wave < 0.6 else (wave - 0.6) * 800.0
                elif n == "convective_inhibition":
                    val = -20.0 - wave * 60.0
                elif n == "freezing_level_height":
                    val = 2400.0 - (lat - 35.0) * 120.0 + diurnal * 200.0
                elif n == "aerosol_optical_depth":
                    val = 0.15 + wave * 0.45
                elif n == "dust":
                    val = 10.0 + wave * 30.0
                elif n == "pm2_5":
                    val = 12.0 + wave * 28.0
                elif n == "pm10":
                    val = 22.0 + wave * 42.0
                elif n == "ozone":
                    val = 55.0 + sun_up * 30.0
                elif n == "nitrogen_dioxide":
                    val = 8.0 + (1.0 - sun_up) * 15.0
                else:
                    val = 0.0
                out.append(val)
    return out


def encode_wx1_tile(
    tier: str,
    specs: List[VarSpec],
    data_by_key: Dict[Tuple[int, int], List[Optional[float]]],
    lat_min: float,
    lon_min: float,
    res_deg: float,
    nx: int,
    ny: int,
    hours: int,
    run_epoch_min: int,
    day_epoch_days: int,
    use_gzip: bool = True,
) -> bytes:
    flags = FLAG_MISSING_SENTINEL | (FLAG_GZIP if use_gzip else 0)
    header = struct.pack(
        HEADER_FMT,
        WX_MAGIC,
        WX_VERSION,
        TIER_ID[tier],
        len(specs),
        hours,
        nx,
        ny,
        int(round(lat_min * 100)),
        int(round(lon_min * 100)),
        int(round(res_deg * 1000)),
        flags,
        run_epoch_min,
        day_epoch_days,
        0,
    )
    descs = bytearray()
    payload = bytearray()
    expected = hours * nx * ny
    for spec in specs:
        descs.extend(
            struct.pack(
                DESC_FMT,
                spec.var_id,
                spec.dtype,
                spec.level_hpa,
                spec.scale,
                spec.offset,
            )
        )
        vals = data_by_key[(spec.var_id, spec.level_hpa)]
        if len(vals) != expected:
            raise ValueError(f"{spec.name}: expected {expected} values, got {len(vals)}")
        payload.extend(pack_array(vals, spec))

    raw = header + bytes(descs) + bytes(payload)
    return gzip.compress(raw, compresslevel=6) if use_gzip else raw


def write_manifest(
    out_dir: Path,
    run_iso: str,
    date_str: str,
    tier_meta: Dict[str, dict],
) -> Path:
    manifest = {
        "format": "WX1",
        "version": WX_VERSION,
        "latestRun": run_iso,
        "date": date_str,
        "tiers": tier_meta,
    }
    path = out_dir / "manifest.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return path


def load_json_series(json_path: Path, specs: List[VarSpec]) -> Dict[Tuple[int, int], List[Optional[float]]]:
    raw = json.loads(json_path.read_text(encoding="utf-8"))
    variables = raw.get("variables", raw)
    out: Dict[Tuple[int, int], List[Optional[float]]] = {}
    for spec in specs:
        if spec.name not in variables:
            raise KeyError(f"JSON 입력에 변수가 없습니다: {spec.name}")
        out[(spec.var_id, spec.level_hpa)] = variables[spec.name]
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description="Build WX1 binary weather tiles for R2.")
    parser.add_argument("--mode", choices=("synthetic", "json"), default="synthetic")
    parser.add_argument("--input-json", type=Path, default=None, help="--mode json 입력 파일 경로")
    parser.add_argument("--tier", choices=("sfc", "3d", "aq", "all"), default="all")
    parser.add_argument("--lat-min", type=float, default=32.0)
    parser.add_argument("--lon-min", type=float, default=124.0)
    parser.add_argument("--tile-deg", type=float, default=8.0)
    parser.add_argument("--res-deg", type=float, default=0.25)
    parser.add_argument("--hours", type=int, default=24)
    parser.add_argument("--date", default="2026-12-28")
    parser.add_argument("--run", default="2026-12-28T00Z")
    parser.add_argument("--no-gzip", action="store_true")
    parser.add_argument("--out-dir", type=Path, default=Path("dist/r2-wx"))
    args = parser.parse_args()

    nx = int(round(args.tile_deg / args.res_deg)) + 1
    ny = int(round(args.tile_deg / args.res_deg)) + 1
    run_epoch_min = parse_run_epoch_min(args.run)
    day_epoch_days = parse_day_epoch_days(args.date)
    use_gzip = not args.no_gzip

    tiers = ["sfc", "3d", "aq"] if args.tier == "all" else [args.tier]
    tier_meta: Dict[str, dict] = {}
    tile_stem = f"{int(round(args.lat_min))}_{int(round(args.lon_min))}"

    for tier in tiers:
        specs = TIER_SPECS[tier]
        if args.mode == "synthetic":
            data_by_key = {
                (spec.var_id, spec.level_hpa): build_synthetic_series(
                    spec, args.hours, ny, nx, args.lat_min, args.lon_min, args.res_deg
                )
                for spec in specs
            }
        else:
            if args.input_json is None:
                raise SystemExit("--mode json 사용 시 --input-json 경로가 필요합니다.")
            data_by_key = load_json_series(args.input_json, specs)

        blob = encode_wx1_tile(
            tier=tier,
            specs=specs,
            data_by_key=data_by_key,
            lat_min=args.lat_min,
            lon_min=args.lon_min,
            res_deg=args.res_deg,
            nx=nx,
            ny=ny,
            hours=args.hours,
            run_epoch_min=run_epoch_min,
            day_epoch_days=day_epoch_days,
            use_gzip=use_gzip,
        )
        rel = Path(tier) / args.run / args.date / f"{tile_stem}.wx1"
        out_path = args.out_dir / rel
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_bytes(blob)

        tier_meta[tier] = {
            "originLat": args.lat_min,
            "originLon": args.lon_min,
            "resDeg": args.res_deg,
            "tileDeg": args.tile_deg,
            "nx": nx,
            "ny": ny,
            "hours": args.hours,
            "varCount": len(specs),
            "gzip": use_gzip,
            "pathTemplate": f"{tier}/{{run}}/{{date}}/{{latMin}}_{{lonMin}}.wx1",
        }
        print(f"[WX1] wrote {out_path} ({len(blob):,} bytes, vars={len(specs)}, grid={ny}x{nx}x{args.hours})")

    manifest_path = write_manifest(args.out_dir, args.run, args.date, tier_meta)
    print(f"[WX1] wrote {manifest_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
