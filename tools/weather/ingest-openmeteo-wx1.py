#!/usr/bin/env python3
"""
ingest-openmeteo-wx1.py — Open-Meteo HTTP API(또는 추후 로컬 셀프호스트 서버)에서
실제 격자 데이터를 수집해 WX1 바이너리 타일(.wx1)과 manifest.json 을 생성합니다.

특징:
  - 모든 격자점을 timezone=UTC 로 맞춰 국경이 걸쳐도 단일 시간축(00..23Z)을 보장합니다.
  - Open-Meteo 의 다중 지점 배치 쿼리(latitude=...,longitude=...)를 사용해 요청 수를 줄입니다.
  - --dry-run 모드로 실제 HTTP 요청 없이 호출 URL·예상 포인트 수·변수 가중치를 점검할 수 있습니다.
  - wind_speed_{p}hPa + wind_direction_{p}hPa 는 weather.ts 와 동일하게 (u, v) 벡터로 변환합니다.

사용 예:
  # 실제 호출 전 URL/비용 점검
  python3 tools/weather/ingest-openmeteo-wx1.py --date 2026-12-28 --res-deg 2.0 --dry-run

  # 소규모 테스트 수집 (호스티드 무료 API 한도 절약용 2° 격자 = 5x5 = 25점)
  python3 tools/weather/ingest-openmeteo-wx1.py --date 2026-12-28 --res-deg 2.0 --out-dir dist/r2-wx

  # 셀프호스트 Open-Meteo Docker 엔드포인트 사용 (한도 없음)
  python3 tools/weather/ingest-openmeteo-wx1.py --base-url http://localhost:8080/v1/forecast --res-deg 0.25
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import math
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent


def _load_builder():
    spec = importlib.util.spec_from_file_location("build_wx_tiles", SCRIPT_DIR / "build-wx-tiles.py")
    if spec is None or spec.loader is None:
        raise RuntimeError("build-wx-tiles.py 를 찾을 수 없습니다.")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


def api_vars_for_tier(tier: str, specs: Sequence[Any]) -> List[str]:
    """WX1 VarSpec 목록을 Open-Meteo hourly 파라미터 목록으로 변환합니다.
    wind_u/v_{p}hPa 는 wind_speed/direction_{p}hPa 로 치환합니다.
    """
    out: List[str] = []
    seen = set()
    for s in specs:
        name = s.name
        if name.startswith("wind_u_"):
            p = name.removeprefix("wind_u_")
            for k in (f"wind_speed_{p}", f"wind_direction_{p}"):
                if k not in seen:
                    seen.add(k)
                    out.append(k)
        elif name.startswith("wind_v_"):
            continue
        else:
            if name not in seen:
                seen.add(name)
                out.append(name)
    return out


def wind_to_uv(speed: Optional[float], from_deg: Optional[float]) -> Tuple[Optional[float], Optional[float]]:
    if speed is None or from_deg is None or not math.isfinite(speed) or not math.isfinite(from_deg):
        return (None, None)
    rad = math.radians((from_deg + 180.0) % 360.0)
    return (speed * math.sin(rad), speed * math.cos(rad))


def fetch_json(url: str, timeout_s: float = 30.0, retries: int = 3) -> Any:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "ForeScape-WX1-Ingest/0.1"},
    )
    last_err: Optional[Exception] = None
    for attempt in range(retries + 1):
        try:
            with urllib.request.urlopen(req, timeout=timeout_s) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            last_err = err
            if err.code not in (429, 500, 502, 503, 504) or attempt >= retries:
                raise
        except (urllib.error.URLError, TimeoutError, OSError) as err:
            last_err = err
            if attempt >= retries:
                raise
        wait_s = 1.5 * (2 ** attempt)
        print(f"[INGEST][RETRY {attempt + 1}/{retries}] {last_err} — sleeping {wait_s:.1f}s")
        time.sleep(wait_s)
    assert last_err is not None
    raise last_err


def build_grid_points(lat_min: float, lon_min: float, tile_deg: float, res_deg: float) -> Tuple[int, int, List[Tuple[float, float]]]:
    nx = int(round(tile_deg / res_deg)) + 1
    ny = int(round(tile_deg / res_deg)) + 1
    pts: List[Tuple[float, float]] = []
    for iy in range(ny):
        lat = round(lat_min + iy * res_deg, 4)
        for ix in range(nx):
            lon = round(lon_min + ix * res_deg, 4)
            pts.append((lat, lon))
    return nx, ny, pts


def estimate_weight(n_points: int, n_vars: int, n_days: int = 1) -> float:
    """Open-Meteo 호출 가중치 대략 추정 (지점 × ceil(변수/10) × max(1, 일수/14))."""
    var_mult = max(1, math.ceil(n_vars / 10))
    day_mult = max(1, n_days / 14.0)
    return n_points * var_mult * day_mult


def fetch_tier_grid(
    base_url: str,
    tier: str,
    specs: Sequence[Any],
    points: Sequence[Tuple[float, float]],
    date_str: str,
    hours: int,
    max_points_per_req: int,
    max_vars_per_req: int,
    delay_s: float,
    dry_run: bool,
) -> Tuple[Dict[Tuple[int, int], List[Optional[float]]], Dict[str, int]]:
    api_vars = api_vars_for_tier(tier, specs)
    var_chunks = [api_vars[i : i + max_vars_per_req] for i in range(0, len(api_vars), max_vars_per_req)]
    pt_chunks = [points[i : i + max_points_per_req] for i in range(0, len(points), max_points_per_req)]

    n_pts = len(points)
    series_by_api_var: Dict[str, List[List[Optional[float]]]] = {
        v: [[None] * n_pts for _ in range(hours)] for v in api_vars
    }
    stats = {
        "requests": 0,
        "missing_values": 0,
        "total_values": n_pts * hours * len(api_vars),
        "est_weight": int(round(sum(estimate_weight(len(pc), len(vc)) for pc in pt_chunks for vc in var_chunks))),
    }

    for p_start in range(0, n_pts, max_points_per_req):
        p_chunk = points[p_start : p_start + max_points_per_req]
        lats = ",".join(f"{p[0]:.4f}" for p in p_chunk)
        lons = ",".join(f"{p[1]:.4f}" for p in p_chunk)
        for v_chunk in var_chunks:
            params = {
                "latitude": lats,
                "longitude": lons,
                "hourly": ",".join(v_chunk),
                "start_date": date_str,
                "end_date": date_str,
                "timezone": "UTC",
            }
            url = f"{base_url}?{urllib.parse.urlencode(params)}"
            stats["requests"] += 1
            if dry_run:
                print(f"[DRY-RUN] tier={tier} pts={len(p_chunk)} vars={len(v_chunk)} weight~{estimate_weight(len(p_chunk), len(v_chunk)):.1f}")
                print(f"          {url[:160]}{'...' if len(url) > 160 else ''}")
                continue

            payload = fetch_json(url)
            items = payload if isinstance(payload, list) else [payload]
            if len(items) != len(p_chunk):
                raise RuntimeError(f"tier={tier}: 응답 지점 수 불일치 ({len(items)} != {len(p_chunk)})")
            for local_i, item in enumerate(items):
                pt_idx = p_start + local_i
                hourly = item.get("hourly") or {}
                for v_name in v_chunk:
                    arr = hourly.get(v_name) or []
                    for h in range(hours):
                        raw = arr[h] if h < len(arr) else None
                        if isinstance(raw, (int, float)) and math.isfinite(raw):
                            series_by_api_var[v_name][h][pt_idx] = float(raw)
                        else:
                            stats["missing_values"] += 1
            if delay_s > 0:
                time.sleep(delay_s)

    # SoA [hour][y*nx + x] 평탄 배열로 재조립 + wind (speed, dir) -> (u, v)
    data_by_key: Dict[Tuple[int, int], List[Optional[float]]] = {}
    for s in specs:
        if s.name.startswith("wind_u_") or s.name.startswith("wind_v_"):
            p = s.name.split("_", 2)[2]
            sp_grid = series_by_api_var[f"wind_speed_{p}"]
            dir_grid = series_by_api_var[f"wind_direction_{p}"]
            flat: List[Optional[float]] = []
            want_u = s.name.startswith("wind_u_")
            for h in range(hours):
                for i in range(n_pts):
                    u, v = wind_to_uv(sp_grid[h][i], dir_grid[h][i])
                    flat.append(u if want_u else v)
            data_by_key[(s.var_id, s.level_hpa)] = flat
        else:
            grid = series_by_api_var[s.name]
            flat = [grid[h][i] for h in range(hours) for i in range(n_pts)]
            data_by_key[(s.var_id, s.level_hpa)] = flat

    return data_by_key, stats


def main() -> int:
    builder = _load_builder()
    parser = argparse.ArgumentParser(description="Ingest Open-Meteo grid data into WX1 R2 tiles.")
    parser.add_argument("--date", default="2026-12-28")
    parser.add_argument("--run", default=None, help="기본값: <date>T00Z")
    parser.add_argument("--tier", choices=("sfc", "3d", "aq", "all"), default="all")
    parser.add_argument("--lat-min", type=float, default=32.0)
    parser.add_argument("--lon-min", type=float, default=124.0)
    parser.add_argument("--tile-deg", type=float, default=8.0)
    parser.add_argument("--res-deg", type=float, default=2.0, help="호스티드 무료 API 테스트는 1.0~2.0 권장")
    parser.add_argument("--hours", type=int, default=24)
    parser.add_argument("--max-points-per-req", type=int, default=50)
    parser.add_argument("--max-vars-per-req", type=int, default=20)
    parser.add_argument("--delay-s", type=float, default=0.3)
    parser.add_argument("--base-url", default="https://api.open-meteo.com/v1/forecast")
    parser.add_argument("--aq-base-url", default="https://air-quality-api.open-meteo.com/v1/air-quality")
    parser.add_argument("--out-dir", type=Path, default=Path("dist/r2-wx"))
    parser.add_argument("--save-json", action="store_true", help="원본 매핑 JSON 도 함께 저장")
    parser.add_argument("--dry-run", action="store_true", help="HTTP 요청 없이 URL·가중치만 출력")
    args = parser.parse_args()

    run_iso = args.run or f"{args.date}T00Z"
    nx, ny, points = build_grid_points(args.lat_min, args.lon_min, args.tile_deg, args.res_deg)
    run_epoch_min = builder.parse_run_epoch_min(run_iso)
    day_epoch_days = builder.parse_day_epoch_days(args.date)
    tile_stem = f"{int(round(args.lat_min))}_{int(round(args.lon_min))}"
    tiers = ["sfc", "3d", "aq"] if args.tier == "all" else [args.tier]

    print(f"[INGEST] area=({args.lat_min},{args.lon_min})+{args.tile_deg}deg res={args.res_deg}deg grid={ny}x{nx} ({len(points)} pts) date={args.date}")
    tier_meta: Dict[str, dict] = {}
    total_est_weight = 0

    for tier in tiers:
        specs = builder.TIER_SPECS[tier]
        url = args.aq_base_url if tier == "aq" else args.base_url
        effective_delay_s = max(args.delay_s, 0.5) if (tier == "aq" and url.startswith("https://")) else args.delay_s
        try:
            data_by_key, stats = fetch_tier_grid(
                base_url=url,
                tier=tier,
                specs=specs,
                points=points,
                date_str=args.date,
                hours=args.hours,
                max_points_per_req=args.max_points_per_req,
                max_vars_per_req=args.max_vars_per_req,
                delay_s=effective_delay_s,
                dry_run=args.dry_run,
            )
        except Exception as err:
            if tier == "aq" and args.tier == "all":
                print(f"[INGEST][WARN] tier=aq failed ({err}); continuing without aq.")
                continue
            raise
        total_est_weight += stats["est_weight"]
        if args.dry_run:
            print(f"[DRY-RUN] tier={tier} total_reqs={stats['requests']} est_weight~{stats['est_weight']}")
            continue

        missing_pct = (100.0 * stats["missing_values"] / stats["total_values"]) if stats["total_values"] else 0.0
        if args.save_json:
            jpath = args.out_dir / "json" / f"{tier}_{args.date}_{tile_stem}.json"
            jpath.parent.mkdir(parents=True, exist_ok=True)
            jobj = {"variables": {s.name: data_by_key[(s.var_id, s.level_hpa)] for s in specs}}
            jpath.write_text(json.dumps(jobj), encoding="utf-8")

        blob = builder.encode_wx1_tile(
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
            use_gzip=True,
        )
        out_path = args.out_dir / tier / run_iso / args.date / f"{tile_stem}.wx1"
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
            "gzip": True,
            "pathTemplate": f"{tier}/{{run}}/{{date}}/{{latMin}}_{{lonMin}}.wx1",
        }
        print(
            f"[INGEST] wrote {out_path} ({len(blob):,} bytes, reqs={stats['requests']}, "
            f"missing={stats['missing_values']}/{stats['total_values']} [{missing_pct:.1f}%])"
        )

    if args.dry_run:
        print(f"[DRY-RUN] total estimated Open-Meteo weight ~ {total_est_weight}")
        return 0

    manifest_path = builder.write_manifest(args.out_dir, run_iso, args.date, tier_meta)
    print(f"[INGEST] wrote {manifest_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
