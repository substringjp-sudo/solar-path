#!/usr/bin/env python3
"""
build-east-asia-buildings.py — 일본(9개 권역)·홍콩·대만 건물 고밀도 MVT 자동 빌드/업로드 스크립트.

로그인이나 수동 다운로드 없이 Overture Maps(OSM + Microsoft + Google + Meta + PLATEAU 등 통합)에서
대상 권역의 building / building_part 데이터를 bbox 단위로 자동 스트리밍 다운로드한 뒤,
`build-region.py` 하이브리드 파이프라인(OSM 도로·수계·공원 + Overture 고밀도 건물 + 바다 채우기 + R2 업로드)을
권역별로 순차 실행합니다.

디스크 절약을 위해 각 권역 빌드가 끝나면 임시 Overture 캐시(`.cache/overture/<region>`)를 자동 정리합니다.

사용 예시:
  1) 대상 권역 목록 확인:
     python3 tools/geo/build-east-asia-buildings.py --list

  2) 홍콩부터 가볍게 테스트 (빌드 + R2 업로드):
     python3 tools/geo/build-east-asia-buildings.py --targets hk --upload

  3) 홍콩 + 대만 실행:
     python3 tools/geo/build-east-asia-buildings.py --targets hk,tw --upload

  4) 일본 주요 권역 또는 전체 실행:
     python3 tools/geo/build-east-asia-buildings.py --targets jp-kanto,jp-kansai --upload
     python3 tools/geo/build-east-asia-buildings.py --targets jp --upload

  5) 일본 + 홍콩 + 대만 전체 한 번에 실행:
     python3 tools/geo/build-east-asia-buildings.py --targets all --upload

  6) 실행 계획만 미리 보기:
     python3 tools/geo/build-east-asia-buildings.py --targets all --upload --dry-run
"""
from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

GEO_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(GEO_DIR))
import region_cells  # noqa: E402
REPO_ROOT = GEO_DIR.parent.parent
REGISTRY_PATH = GEO_DIR / "regions.json"
CACHE_ROOT = REPO_ROOT / ".cache" / "overture"

# 작은 권역부터 먼저 처리되도록 기본 실행 순서 정의
GROUP_REGIONS: Dict[str, List[str]] = {
    "hk": ["hk"],
    "tw": ["tw"],
    "jp": [
        "jp-okinawa",
        "jp-shikoku",
        "jp-chugoku",
        "jp-kansai",
        "jp-kyushu",
        "jp-hokkaido",
        "jp-tohoku",
        "jp-kanto",
        "jp-chubu",
    ],
}
ALL_EAST_ASIA_REGIONS: List[str] = GROUP_REGIONS["hk"] + GROUP_REGIONS["tw"] + GROUP_REGIONS["jp"]


def load_regions() -> Dict[str, Any]:
    data = json.loads(REGISTRY_PATH.read_text(encoding="utf-8"))
    return data.get("regions", {})


def resolve_targets(raw_targets: str, regions: Dict[str, Any]) -> List[str]:
    tokens = [t.strip() for t in raw_targets.split(",") if t.strip()]
    resolved: List[str] = []
    for tok in tokens:
        if tok == "all":
            candidates = ALL_EAST_ASIA_REGIONS
        elif tok == "all-dem":
            candidates = ["kr"] + ALL_EAST_ASIA_REGIONS
        elif tok in GROUP_REGIONS:
            candidates = GROUP_REGIONS[tok]
        elif tok in regions and (
            regions[tok].get("mvt", {}).get("enabled") or regions[tok].get("dem", {}).get("enabled")
        ):
            candidates = [tok]
        else:
            raise ValueError(
                f"알 수 없는 대상 '{tok}'. 가능한 값: all, all-dem, kr, hk, tw, jp 또는 {', '.join(ALL_EAST_ASIA_REGIONS)}"
            )
        for c in candidates:
            if c not in resolved:
                resolved.append(c)
    return resolved


def find_overture_runner() -> List[str]:
    if shutil.which("overturemaps"):
        return ["overturemaps"]
    if shutil.which("uvx"):
        return ["uvx", "--from", "overturemaps", "overturemaps"]
    if shutil.which("uv"):
        return ["uv", "tool", "run", "--from", "overturemaps", "overturemaps"]
    raise RuntimeError(
        "overturemaps 실행 도구를 찾지 못했습니다. `brew install uv` 또는 `pip install overturemaps` 후 다시 실행하세요."
    )


def split_bbox(bbox: Tuple[float, float, float, float], max_deg: float) -> List[Tuple[float, float, float, float]]:
    min_lon, min_lat, max_lon, max_lat = bbox
    nx = max(1, int(math.ceil((max_lon - min_lon) / max_deg)))
    ny = max(1, int(math.ceil((max_lat - min_lat) / max_deg)))
    chunks: List[Tuple[float, float, float, float]] = []
    for iy in range(ny):
        s = min_lat + (max_lat - min_lat) * (iy / ny)
        n = min_lat + (max_lat - min_lat) * ((iy + 1) / ny)
        for ix in range(nx):
            w = min_lon + (max_lon - min_lon) * (ix / nx)
            e = min_lon + (max_lon - min_lon) * ((ix + 1) / nx)
            chunks.append((round(w, 5), round(s, 5), round(e, 5), round(n, 5)))
    return chunks


def run_cmd(cmd: List[str], dry_run: bool = False) -> None:
    print(f"[east-asia] $ {' '.join(cmd)}", flush=True)
    if dry_run:
        return
    subprocess.run(cmd, cwd=str(REPO_ROOT), check=True)


def download_overture_region(
    region: str,
    bbox: Tuple[float, float, float, float],
    runner: List[str],
    chunk_deg: float,
    include_parts: bool,
    dry_run: bool,
    keep: Optional[set] = None,
) -> Path:
    """keep = 줌 12 칸 집합. 주면 첫 점이 그 안인 건물만 남기고, 한 칸도 안 닿는 조각은 받지 않음(region_cells.py)"""
    dest_dir = CACHE_ROOT / region
    if not dry_run:
        dest_dir.mkdir(parents=True, exist_ok=True)

    chunks = split_bbox(bbox, chunk_deg)
    types = ["building", "building_part"] if include_parts else ["building"]
    total_steps = len(chunks) * len(types)
    step = 0

    for ftype in types:
        for idx, cb in enumerate(chunks):
            step += 1
            out_file = dest_dir / f"overture_{ftype}_{idx:02d}.geojsonl"
            ok_marker = dest_dir / f"overture_{ftype}_{idx:02d}.ok"
            if not dry_run and ok_marker.exists():
                print(f"[overture] ({step}/{total_steps}) 캐시 재사용: {out_file.name}")
                continue
            if keep is not None:
                (x0, y0), (x1, y1) = region_cells.to_tile(cb[0], cb[3], 12), region_cells.to_tile(cb[2], cb[1], 12)
                if not any(x0 - 1 < x < x1 and y0 - 1 < y < y1 for x, y in keep):
                    continue
            bbox_str = f"{cb[0]},{cb[1]},{cb[2]},{cb[3]}"
            print(f"[overture] ({step}/{total_steps}) {region} {ftype} 다운로드 중 (bbox={bbox_str})...")
            cmd = [
                *runner,
                "download",
                f"--bbox={bbox_str}",
                "-f", "geojsonseq",
                f"--type={ftype}",
                "-o", str(out_file),
            ]
            run_cmd(cmd, dry_run=dry_run)
            if not dry_run:
                # 빈 파일(해당 청크에 building_part가 없는 경우 등)도 정상 처리
                if keep is not None and out_file.exists():
                    left, got = region_cells.keep_lines(out_file, keep, 12)
                    print(f"[overture] 권역 안 {left:,} / {got:,}")
                if out_file.exists() and out_file.stat().st_size == 0:
                    out_file.unlink()
                ok_marker.write_text("ok\n", encoding="utf-8")

    return dest_dir


def format_size(path: Path) -> str:
    if not path.exists():
        return "-"
    mb = path.stat().st_size / (1024 * 1024)
    return f"{mb:.1f} MB"


def print_list(regions: Dict[str, Any]) -> None:
    print("=== 동아시아(홍콩·대만·일본) 고밀도 건물 자동 빌드 대상 ===")
    print(f"{'권역':14s} {'그룹':6s} {'로컬 MVT':12s} {'BBOX':34s} 설명")
    print("-" * 100)
    for grp, keys in GROUP_REGIONS.items():
        for k in keys:
            cfg = regions.get(k, {})
            m = cfg.get("mvt", {})
            fname = m.get("filename", "")
            fpath = REPO_ROOT / "dist" / "r2-geo" / fname if fname else Path("")
            bbox = cfg.get("bbox", [])
            bbox_s = ",".join(f"{v:.2f}" for v in bbox)
            print(f"{k:14s} {grp:6s} {format_size(fpath):12s} {bbox_s:34s} {cfg.get('label', '')}")


def main() -> int:
    os.environ["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "")

    parser = argparse.ArgumentParser(
        description="일본·홍콩·대만 Overture Maps 고밀도 건물 MVT 자동 다운로드·빌드·업로드"
    )
    parser.add_argument(
        "--targets",
        type=str,
        default="all",
        help="빌드 대상 (all, hk, tw, jp 또는 쉼표 구분 권역 키 예: hk,tw,jp-kanto)",
    )
    parser.add_argument("--list", action="store_true", help="대상 권역 목록 및 로컬 파일 크기 출력")
    parser.add_argument(
        "--building-data-dir",
        type=str,
        default=None,
        help="Overture 자동 다운로드 대신 로컬 건물 폴더(PLATEAU/CSDI/NLSC 등)를 사용할 경우 경로 지정",
    )
    parser.add_argument(
        "--merge-mode",
        choices=("replace", "supplement"),
        default="replace",
        help="OSM 건물과의 병합 방식 (기본 replace: Overture가 OSM+MS+Google+PLATEAU 통합본)",
    )
    parser.add_argument(
        "--chunk-deg",
        type=float,
        default=1.5,
        help="Overture 분할 다운로드 타일 크기(도, 기본 1.5 — 대용량 권역 안정성용)",
    )
    parser.add_argument("--skip-parts", action="store_true", help="building_part 다운로드를 생략하고 building만 사용")
    parser.add_argument("--skip-dem", action="store_true", help="통합 상세 지형 DEM(건물·도로·수계 평탄화) 빌드를 건너뛰고 MVT만 실행")
    parser.add_argument("--dem-only", action="store_true", help="MVT/Overture 다운로드를 건너뛰고 통합 상세 지형 DEM(z=11~13 건물·도로·수계 평탄화)만 빌드")
    parser.add_argument("--geotiff", nargs="+", default=None, help="로컬 고정밀 GeoTIFF 파일 경로 (미지정 시 Copernicus GLO-30 자동 사용)")
    parser.add_argument("--keep-cache", action="store_true", help="권역 빌드 완료 후 .cache/overture/<region> 삭제하지 않음")
    parser.add_argument("--upload", action="store_true", help="각 권역 빌드 완료 즉시 R2 업로드")
    parser.add_argument("--bucket", type=str, default="forescape-geo", help="R2 버킷 이름")
    parser.add_argument("--prefix", type=str, default="geo", help="R2 경로 프리픽스")
    parser.add_argument("--dry-run", action="store_true", help="실제 실행 없이 예정 명령어만 출력")
    args = parser.parse_args()

    regions = load_regions()
    if args.list:
        print_list(regions)
        return 0

    targets = resolve_targets(args.targets, regions)
    use_overture = (not args.dem_only) and (args.building_data_dir is None)
    runner: Optional[List[str]] = None
    if use_overture:
        runner = find_overture_runner() if not args.dry_run else (
            ["overturemaps"] if shutil.which("overturemaps") else ["uvx", "--from", "overturemaps", "overturemaps"]
        )

    if args.dem_only:
        layers_str = "dem"
    elif args.skip_dem:
        layers_str = "mvt"
    else:
        layers_str = "mvt,dem"

    dem_src_desc = f"로컬 GeoTIFF {len(args.geotiff)}개" if args.geotiff else "Copernicus GLO-30"
    src_label = f"통합 DEM 전용({dem_src_desc})" if args.dem_only else ("Overture 자동" if use_overture else str(args.building_data_dir))
    print(
        f"[east-asia] 대상 권역 {len(targets)}개: {', '.join(targets)} "
        f"(레이어={layers_str}, 소스={src_label}, "
        f"모드={args.merge_mode}, 업로드={'ON' if args.upload else 'OFF'})"
    )

    t0_all = time.time()
    succeeded: List[str] = []

    for idx, region in enumerate(targets, start=1):
        cfg = regions[region]
        bbox = tuple(float(v) for v in cfg["bbox"])
        t0 = time.time()
        print(f"\n========== [{idx}/{len(targets)}] {region} ({cfg.get('label', '')}) ==========", flush=True)

        build_cmd = [
            sys.executable,
            str(GEO_DIR / "build-region.py"),
            region,
            "--layers", layers_str,
            "--bucket", args.bucket,
            "--prefix", args.prefix,
        ]
        if args.geotiff:
            build_cmd.extend(["--geotiff", *args.geotiff])

        bldg_dir: Optional[Path] = None
        if not args.dem_only:
            if use_overture:
                assert runner is not None
                bldg_dir = download_overture_region(
                    region=region,
                    bbox=bbox,
                    runner=runner,
                    chunk_deg=max(0.25, args.chunk_deg),
                    include_parts=not args.skip_parts,
                    dry_run=args.dry_run,
                )
                source_preset = "overture"
            else:
                bldg_dir = Path(args.building_data_dir).expanduser().resolve()
                source_preset = cfg.get("mvt", {}).get("sourcePreset", "auto")
            build_cmd.extend([
                "--building-data-dir", str(bldg_dir),
                "--building-merge-mode", args.merge_mode,
                "--source-preset", source_preset,
                "--preserve-small-buildings",
            ])

        if args.upload:
            build_cmd.append("--upload")

        run_cmd(build_cmd, dry_run=args.dry_run)

        if use_overture and bldg_dir is not None and not args.keep_cache and not args.dry_run:
            shutil.rmtree(bldg_dir, ignore_errors=True)
            print(f"[east-asia] 임시 캐시 정리 완료: {bldg_dir}")

        elapsed = time.time() - t0
        succeeded.append(region)
        print(f"[east-asia] {region} 완료 ({elapsed:.1f}초)", flush=True)

    total_min = (time.time() - t0_all) / 60.0
    print(f"\n[east-asia] 전체 완료: {len(succeeded)}/{len(targets)}개 ({total_min:.1f}분)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
