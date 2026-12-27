#!/usr/bin/env python3
"""
build-region.py — tools/geo/regions.json 기반 통합 권역 PMTiles 빌더.

사용 예시:
  python3 tools/geo/build-region.py --list
  python3 tools/geo/build-region.py jp --layers sat
  python3 tools/geo/build-region.py jp-kanto --layers dem,mvt
  python3 tools/geo/build-region.py kr --layers all --upload
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List

GEO_DIR = Path(__file__).resolve().parent
REPO_ROOT = GEO_DIR.parent.parent
DEFAULT_REGISTRY = GEO_DIR / "regions.json"


def run(cmd: List[str]) -> None:
    print(f"[build-region] $ {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, cwd=str(REPO_ROOT), check=True)


def ensure_pbf(pbf_url: str, cache_name: str) -> Path:
    cache_path = REPO_ROOT / ".cache" / "osm-extract" / cache_name
    if cache_path.exists() and cache_path.stat().st_size > 1024 * 1024:
        print(f"[build-region] PBF 캐시 사용: {cache_path}")
        return cache_path
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    run(["curl", "-L", "--fail", "-o", str(cache_path), pbf_url])
    return cache_path


def main() -> int:
    os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "")

    parser = argparse.ArgumentParser(description="regions.json 기반 권역별 PMTiles 통합 빌더")
    parser.add_argument("region", nargs="?", help="regions.json에 정의된 권역 키 (예: kr, jp, jp-kanto)")
    parser.add_argument("--list", action="store_true", help="등록된 권역 목록 출력")
    parser.add_argument("--registry", type=str, default=str(DEFAULT_REGISTRY), help="regions.json 경로")
    parser.add_argument("--layers", type=str, default="all", help="빌드할 레이어 (all 또는 sat,dem,mvt 조합)")
    parser.add_argument("--out", type=str, default=None, help="출력 디렉토리 (기본: registry outDir)")
    parser.add_argument("--building-data-dir", "--building-shp-dir", dest="building_data_dir", type=str, default=None, help="MVT 하이브리드 모드용 건물 벡터 폴더/파일 (KR SHP, JP PLATEAU, HK iB1000, TW NLSC, Overture)")
    parser.add_argument("--building-merge-mode", choices=("replace", "supplement"), default=None, help="건물 병합 방식 (replace 또는 supplement)")
    parser.add_argument("--source-preset", choices=("auto", "kr", "jp", "hk", "tw", "overture"), default=None, help="건물 데이터 권역 프리셋 (미지정 시 regions.json 또는 권역 키에서 자동 추론)")
    parser.add_argument("--preserve-small-buildings", action="store_true", help="z14/z15 소형 저층 건물 탈락 방지 프리셋 적용")
    parser.add_argument("--geotiff", nargs="+", default=None, help="로컬 고정밀 GeoTIFF 파일 경로 (미지정 시 Copernicus GLO-30 자동 사용)")
    parser.add_argument("--raw-dem-only", action="store_true", help="통합 평탄화(건물/도로/수계) 없이 원본 Copernicus/GeoTIFF DEM만 빌드")
    parser.add_argument("--upload", action="store_true", help="빌드 후 R2 업로드 실행")
    parser.add_argument("--bucket", type=str, default="forescape-geo", help="R2 버킷 이름")
    parser.add_argument("--prefix", type=str, default="geo", help="R2 경로 프리픽스")
    args = parser.parse_args()

    registry: Dict[str, Any] = json.loads(Path(args.registry).read_text(encoding="utf-8"))
    regions: Dict[str, Any] = registry.get("regions", {})

    if args.list or not args.region:
        print("등록된 권역:")
        for key, cfg in regions.items():
            enabled = [k for k in ("sat", "dem", "mvt") if cfg.get(k, {}).get("enabled")]
            if cfg.get("terrain"):
                enabled.append("terrain")
            print(f"  - {key:14s} [{','.join(enabled):15s}] p={cfg.get('priority', 100):3d}  {cfg.get('label', '')}")
        return 0 if args.list else 1

    if args.region not in regions:
        print(f"ERROR: 알 수 없는 권역 '{args.region}'. --list로 확인하세요.", file=sys.stderr)
        return 1

    cfg = regions[args.region]
    out_dir = args.out or registry.get("outDir", "dist/r2-geo")
    bbox_str = ",".join(str(v) for v in cfg["bbox"])
    priority = str(cfg.get("priority", 100))
    wanted = {"sat", "dem", "mvt"} if args.layers == "all" else {s.strip() for s in args.layers.split(",") if s.strip()}

    if "sat" in wanted and cfg.get("sat", {}).get("enabled"):
        s = cfg["sat"]
        run([
            sys.executable, str(GEO_DIR / "build-kr-sat-pmtiles.py"),
            "--sentinel2",
            "--year", str(s.get("year", 2016)),
            "--bbox", bbox_str,
            "--zooms", str(s.get("zooms", "6,8,10")),
            "--out", out_dir,
            "--filename", s["filename"],
            "--layer-id", s["layerId"],
            "--priority", str(s.get("priority", priority)),
            "--workers", "12",
        ])

    # MVT를 DEM보다 먼저 빌드해야 통합 DEM의 건물 평탄화(bare_earth)가 최신 건물 데이터를 사용합니다.
    if "mvt" in wanted and cfg.get("mvt", {}).get("enabled"):
        m = cfg["mvt"]
        pbf_path = ensure_pbf(m["pbfUrl"], m.get("pbfFilename", f"{args.region}-latest.osm.pbf"))
        mvt_cmd = [
            sys.executable, str(GEO_DIR / "build-kr-osm-pmtiles.py"),
            "--pbf", str(pbf_path),
            "--bbox", bbox_str,
            "--min-zoom", str(m.get("minZoom", 12)),
            "--max-zoom", str(m.get("maxZoom", 14)),
            "--out", out_dir,
            "--base-url", ".",
            "--filename", m["filename"],
            "--layer-id", m["layerId"],
            "--priority", str(m.get("priority", priority)),
        ]
        source_preset = args.source_preset or m.get("sourcePreset")
        if source_preset:
            mvt_cmd.extend(["--source-preset", str(source_preset)])
        bldg_data_dir = args.building_data_dir or m.get("buildingDataDir") or m.get("buildingShpDir")
        if bldg_data_dir:
            mvt_cmd.extend(["--building-data-dir", str(bldg_data_dir)])
            merge_mode = args.building_merge_mode or m.get("buildingMergeMode")
            if merge_mode:
                mvt_cmd.extend(["--building-merge-mode", str(merge_mode)])
        if args.preserve_small_buildings or m.get("preserveSmallBuildings"):
            mvt_cmd.append("--preserve-small-buildings")
        if m.get("maxTileBytes"):
            mvt_cmd.extend(["--max-tile-bytes", str(m["maxTileBytes"])])
        run(mvt_cmd)
        # OSM 은 바다를 도형으로 갖고 있지 않아 따로 채웁니다(안 하면 바다가 타일 네모대로 잘림)
        built = str(Path(out_dir) / m["filename"])
        run(["uv", "run", "--with", "pyogrio", "--with", "shapely", "--with", "numpy", "python", str(GEO_DIR / "add_sea.py"),
             f"--bbox={bbox_str}", built, built])

    if "dem" in wanted and cfg.get("dem", {}).get("enabled"):
        d = cfg["dem"]
        m = cfg.get("mvt", {})
        use_unified = bool(d.get("unified", True)) and not args.raw_dem_only and bool(m.get("enabled"))
        if use_unified:
            pbf_path = ensure_pbf(m["pbfUrl"], m.get("pbfFilename", f"{args.region}-latest.osm.pbf"))
            mvt_path = Path(out_dir) / m["filename"]
            if not mvt_path.exists():
                print(
                    f"[build-region] ERROR: 통합 DEM(건물 평탄화 포함)을 빌드하려면 MVT 파일이 필요합니다: {mvt_path}\n"
                    f"  먼저 --layers mvt 또는 --layers mvt,dem 으로 실행하세요.",
                    file=sys.stderr,
                )
                return 1
            dem_cmd = [
                "uv", "run",
                "--with", "numpy",
                "--with", "scipy",
                "--with", "pillow",
                "python", str(GEO_DIR / "build-unified-dem.py"),
                "--bbox", bbox_str,
                "--pbf", str(pbf_path),
                "--buildings", str(mvt_path),
                "--min-zoom", str(d.get("minZoom", 11)),
                "--max-zoom", str(d.get("maxZoom", 13)),
                "--quantize-step", str(d.get("quantizeStep", 4)),
                "--out", out_dir,
                "--filename", d["filename"],
                "--layer-id", d["layerId"],
                "--priority", str(d.get("priority", 140)),
                "--cache-dir", str(REPO_ROOT / ".cache" / "dem-unified" / args.region),
            ]
            if args.geotiff:
                dem_cmd.extend(["--geotiff", *args.geotiff])
            run(dem_cmd)
        else:
            dem_cmd = [
                sys.executable, str(GEO_DIR / "build-kr-dem-pmtiles.py"),
                "--bbox", bbox_str,
                "--min-zoom", str(d.get("minZoom", 11)),
                "--max-zoom", str(d.get("maxZoom", 13)),
                "--png-filter", str(d.get("pngFilter", "up")),
                "--quantize-step", str(d.get("quantizeStep", 4)),
                "--out", out_dir,
                "--filename", d["filename"],
                "--layer-id", d["layerId"],
                "--priority", str(d.get("priority", priority)),
            ]
            if args.geotiff:
                dem_cmd.extend(["--geotiff", *args.geotiff])
            else:
                dem_cmd.append("--copernicus")
            run(dem_cmd)

    if args.upload:
        run([str(GEO_DIR / "upload-r2.sh"), args.bucket, args.prefix, out_dir])

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
