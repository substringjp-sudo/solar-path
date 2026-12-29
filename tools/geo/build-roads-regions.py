#!/usr/bin/env python3
"""
build-roads-regions.py — regions.json 기반 권역별 RDN1 v3(도로·철도·승강장·교량구조) 일괄 업그레이드 스크립트

사용 예시:
  # 1) 모든 권역의 로컬 PBF·DEM 캐시 상태 및 현재 manifest 등록 현황 확인
  python3 tools/geo/build-roads-regions.py --list

  # 2) 로컬에 PBF+DEM이 이미 있는 권역만 바로 빌드 (예: 한국 12개 권역 + 일본 간토/주부)
  python3 tools/geo/build-roads-regions.py --group ready

  # 3) 특정 권역만 골라서 빌드
  python3 tools/geo/build-roads-regions.py kr-seoul kr-busan jp-kanto jp-chubu

  # 4) 한국 전역 단일 파일 또는 일본 전체 빌드 (없는 DEM은 rclone r2에서 자동 캐시)
  python3 tools/geo/build-roads-regions.py kr
  python3 tools/geo/build-roads-regions.py --group jp --download-dem

  # 5) 빌드된 roads PMTiles + manifest.json만 R2에 선택 업로드
  python3 tools/geo/build-roads-regions.py --group ready --upload

  # 6) 실행 계획만 미리 보기
  python3 tools/geo/build-roads-regions.py --group ready --dry-run
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

GEO_DIR = Path(__file__).resolve().parent
REPO_ROOT = GEO_DIR.parent.parent
DEFAULT_REGISTRY = GEO_DIR / "regions.json"
PBF_CACHE_DIR = REPO_ROOT / ".cache" / "osm-extract"
DEM_CACHE_DIR = REPO_ROOT / ".cache" / "r2-dem"
WRANGLER_MAX_BYTES = 290 * 1024 * 1024

KR_CITY_REGIONS = [
    "kr-seoul", "kr-busan", "kr-daegu", "kr-daejeon", "kr-gwangju", "kr-ulsan",
    "kr-cheonan", "kr-changwon", "kr-jeonju", "kr-chuncheon", "kr-gangneung", "kr-jeju",
]
JP_REGIONS = [
    "jp-kanto", "jp-kansai", "jp-kyushu", "jp-chubu",
    "jp-hokkaido", "jp-tohoku", "jp-chugoku", "jp-shikoku", "jp-okinawa",
]
EAST_ASIA_REGIONS = KR_CITY_REGIONS + JP_REGIONS + ["hk", "tw"]


def _env_with_brew() -> Dict[str, str]:
    env = os.environ.copy()
    env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + env.get("PATH", "")
    return env


def run(cmd: List[str], dry_run: bool = False) -> None:
    print(f"[roads-upgrade] $ {' '.join(cmd)}", flush=True)
    if dry_run:
        return
    subprocess.run(cmd, cwd=str(REPO_ROOT), env=_env_with_brew(), check=True)


def has_rclone_remote(remote_name: str) -> bool:
    if not shutil.which("rclone", path=_env_with_brew()["PATH"]):
        return False
    res = subprocess.run(
        ["rclone", "listremotes"],
        capture_output=True,
        text=True,
        env=_env_with_brew(),
    )
    return res.returncode == 0 and f"{remote_name}:" in res.stdout.splitlines()


def resolve_dem_filename(region: str, regions: Dict[str, Any]) -> Optional[str]:
    cfg = regions[region]
    dem_cfg = cfg.get("dem")
    if dem_cfg and dem_cfg.get("filename"):
        return str(dem_cfg["filename"])
    parent = (cfg.get("terrain") or {}).get("from")
    if parent and parent in regions:
        p_dem = regions[parent].get("dem")
        if p_dem and p_dem.get("filename"):
            return str(p_dem["filename"])
    return None


def find_local_dem(dem_filename: Optional[str], out_dir: Path) -> Optional[Path]:
    if not dem_filename:
        return None
    for cand in (out_dir / dem_filename, DEM_CACHE_DIR / dem_filename):
        if cand.exists() and cand.stat().st_size > 1024:
            return cand
    return None


def ensure_pbf(
    region: str,
    cfg: Dict[str, Any],
    allow_download: bool,
    dry_run: bool,
) -> Optional[Path]:
    mvt_cfg = cfg.get("mvt") or {}
    pbf_name = mvt_cfg.get("pbfFilename")
    pbf_url = mvt_cfg.get("pbfUrl")
    if not pbf_name:
        return None
    cache_path = PBF_CACHE_DIR / str(pbf_name)
    if cache_path.exists() and cache_path.stat().st_size > 1024 * 1024:
        return cache_path
    if not allow_download or not pbf_url:
        return None
    if not dry_run:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
    run(["curl", "-L", "--fail", "-o", str(cache_path), str(pbf_url)], dry_run=dry_run)
    return cache_path


def ensure_dem(
    dem_filename: Optional[str],
    out_dir: Path,
    allow_download: bool,
    bucket: str,
    prefix: str,
    rclone_remote: str,
    r2_base_url: Optional[str],
    dry_run: bool,
) -> Optional[Path]:
    local = find_local_dem(dem_filename, out_dir)
    if local is not None:
        return local
    if not dem_filename or not allow_download:
        return None
    dst = DEM_CACHE_DIR / dem_filename
    if not dry_run:
        dst.parent.mkdir(parents=True, exist_ok=True)
    if r2_base_url:
        url = f"{r2_base_url.rstrip('/')}/{dem_filename}"
        run(["curl", "-L", "--fail", "-o", str(dst), url], dry_run=dry_run)
        return dst
    if has_rclone_remote(rclone_remote):
        src = f"{rclone_remote}:{bucket}/{prefix}/{dem_filename}"
        run(["rclone", "copyto", src, str(dst), "--s3-no-check-bucket", "--progress"], dry_run=dry_run)
        return dst
    print(
        f"[roads-upgrade] WARN: {dem_filename} 로컬 없음. "
        f"--r2-base-url <https://.../geo> 를 지정하거나 rclone 리모트 '{rclone_remote}:'를 설정하세요.",
        file=sys.stderr,
    )
    return None


def load_manifest_roads(manifest_path: Path) -> Dict[str, Dict[str, Any]]:
    if not manifest_path.exists():
        return {}
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    out: Dict[str, Dict[str, Any]] = {}
    for layer in data.get("layers", []):
        if isinstance(layer, dict) and layer.get("kind") == "roads" and layer.get("id"):
            out[str(layer["id"])] = layer
    return out


def parse_rev_from_url(url: str) -> Optional[int]:
    m = re.search(r"_v(\d+)\.pmtiles$", url)
    return int(m.group(1)) if m else None


def build_python_prefix() -> List[str]:
    if shutil.which("uv", path=_env_with_brew()["PATH"]):
        return ["uv", "run", "--with", "numpy", "--with", "scipy", "--with", "pillow", "python"]
    return [sys.executable]


def upload_object(
    src_file: Path,
    remote_key: str,
    content_type: str,
    cache_control: str,
    bucket: str,
    rclone_remote: str,
    dry_run: bool,
) -> None:
    if has_rclone_remote(rclone_remote):
        run([
            "rclone", "copyto", str(src_file), f"{rclone_remote}:{bucket}/{remote_key}",
            "--s3-no-check-bucket",
            "--header-upload", f"Content-Type: {content_type}",
            "--header-upload", f"Cache-Control: {cache_control}",
            "--progress",
        ], dry_run=dry_run)
        return

    if not dry_run and src_file.stat().st_size > WRANGLER_MAX_BYTES:
        mb = src_file.stat().st_size // (1024 * 1024)
        raise RuntimeError(
            f"{src_file.name} ({mb} MiB)가 Wrangler 300 MiB 제한을 초과합니다. "
            f"rclone 리모트 '{rclone_remote}:'를 설정한 뒤 다시 실행하세요."
        )
    run([
        "wrangler", "r2", "object", "put", f"{bucket}/{remote_key}",
        "--file", str(src_file),
        "--remote",
        "--content-type", content_type,
        "--cache-control", cache_control,
    ], dry_run=dry_run)


def upload_manifest(
    manifest_path: Path,
    bucket: str,
    prefix: str,
    rclone_remote: str,
    dry_run: bool,
) -> None:
    if dry_run:
        upload_object(manifest_path, f"{prefix}/manifest.json", "application/json", "public, max-age=300", bucket, rclone_remote, True)
        return
    data = json.loads(manifest_path.read_text(encoding="utf-8"))
    for layer in data.get("layers", []):
        url = layer.get("url", "")
        if isinstance(url, str) and url.startswith("/geo/"):
            layer["url"] = "./" + url[len("/geo/"):]
    with tempfile.NamedTemporaryFile("w", suffix=".json", encoding="utf-8", delete=False) as tf:
        json.dump(data, tf, ensure_ascii=False, indent=2)
        tf.write("\n")
        tmp_path = Path(tf.name)
    try:
        upload_object(tmp_path, f"{prefix}/manifest.json", "application/json", "public, max-age=300", bucket, rclone_remote, False)
    finally:
        tmp_path.unlink(missing_ok=True)


def list_status(regions: Dict[str, Any], out_dir: Path) -> None:
    roads_layers = load_manifest_roads(out_dir / "manifest.json")
    print(f"{'권역':14s} {'PBF':8s} {'DEM':8s} {'현재 roads 레이어':30s} 설명")
    print("-" * 92)
    for key, cfg in regions.items():
        mvt_cfg = cfg.get("mvt") or {}
        if not mvt_cfg.get("pbfFilename"):
            continue
        pbf_ok = (PBF_CACHE_DIR / str(mvt_cfg["pbfFilename"])).exists()
        dem_name = resolve_dem_filename(key, regions)
        dem_ok = find_local_dem(dem_name, out_dir) is not None
        layer_id = f"{key}-roads"
        cur = roads_layers.get(layer_id)
        cur_str = cur.get("url", "-").lstrip("./") if cur else "-"
        print(
            f"{key:14s} "
            f"{'OK' if pbf_ok else 'DL필요':8s} "
            f"{'OK' if dem_ok else 'R2필요':8s} "
            f"{cur_str:30s} "
            f"{cfg.get('label', '')}"
        )


def resolve_targets(
    positional: List[str],
    group: Optional[str],
    regions: Dict[str, Any],
    out_dir: Path,
) -> List[str]:
    if positional:
        for r in positional:
            if r not in regions or not (regions[r].get("mvt") or {}).get("pbfFilename"):
                raise ValueError(f"빌드할 수 없는 권역 '{r}'. --list로 확인하세요.")
        return positional

    if group == "kr":
        return ["kr"]
    if group == "kr-cities":
        return [r for r in KR_CITY_REGIONS if r in regions]
    if group == "jp":
        return [r for r in JP_REGIONS if r in regions]
    if group == "east-asia":
        return [r for r in EAST_ASIA_REGIONS if r in regions]
    if group == "ready":
        ready: List[str] = []
        # kr 전역 대신 세부 권역(kr-cities) + 나머지 ready 권역을 우선 선택
        for key in EAST_ASIA_REGIONS:
            if key not in regions:
                continue
            mvt_cfg = regions[key].get("mvt") or {}
            pbf_ok = bool(mvt_cfg.get("pbfFilename")) and (PBF_CACHE_DIR / str(mvt_cfg["pbfFilename"])).exists()
            dem_ok = find_local_dem(resolve_dem_filename(key, regions), out_dir) is not None
            if pbf_ok and dem_ok:
                ready.append(key)
        return ready
    return []


def main() -> int:
    parser = argparse.ArgumentParser(description="권역별 RDN1 v3(도로·철도) 일괄 빌드 & 선택 R2 업로드 스크립트")
    parser.add_argument("regions", nargs="*", help="빌드할 권역 ID 목록 (예: kr-seoul kr-busan jp-kanto)")
    parser.add_argument("--list", action="store_true", help="모든 권역의 PBF/DEM 캐시 상태 및 현재 roads 레이어 확인")
    parser.add_argument(
        "--group",
        choices=("ready", "kr-cities", "kr", "jp", "east-asia"),
        default=None,
        help="권역 프리셋 그룹 (ready=로컬 PBF+DEM 준비 완료 권역, kr-cities=한국 12개 권역, kr=한국 전역, jp=일본 9개 권역, east-asia=한·일·홍콩·대만 전체)",
    )
    parser.add_argument("--registry", type=Path, default=DEFAULT_REGISTRY, help="regions.json 경로")
    parser.add_argument("--out", type=Path, default=None, help="출력 디렉토리 (기본: dist/r2-geo)")
    parser.add_argument("--zoom", type=int, default=13, help="RDN1 타일 줌 레벨 (기본: 13)")
    parser.add_argument("--rev", type=int, default=None, help="고정 판 번호 (미지정 시 신규=1, 기존 레이어 유지 또는 --bump-rev로 +1)")
    parser.add_argument("--bump-rev", action="store_true", help="manifest에 이미 등록된 권역의 판 번호를 +1 하여 새 파일로 빌드")
    parser.add_argument("--force", action="store_true", help="출력 파일이 이미 있어도 다시 빌드")
    parser.add_argument("--no-download-pbf", action="store_true", help="로컬에 없는 PBF 자동 다운로드 비활성화")
    parser.add_argument("--download-dem", action="store_true", help="로컬에 없는 DEM을 R2(--r2-base-url 또는 rclone)에서 .cache/r2-dem으로 자동 캐시")
    parser.add_argument("--r2-base-url", type=str, default=os.environ.get("R2_GEO_BASE_URL"), help="DEM 다운로드용 공개 R2 베이스 URL (예: https://.../geo)")
    parser.add_argument("--upload", action="store_true", help="빌드된 roads PMTiles와 manifest.json만 R2에 업로드")
    parser.add_argument("--bucket", type=str, default="forescape-geo", help="R2 버킷 이름 (기본: forescape-geo)")
    parser.add_argument("--prefix", type=str, default="geo", help="R2 프리픽스 (기본: geo)")
    parser.add_argument("--rclone-remote", type=str, default=os.environ.get("RCLONE_REMOTE", "r2"), help="rclone 리모트 이름 (기본: r2)")
    parser.add_argument("--dry-run", action="store_true", help="실제 실행 없이 예정된 명령만 출력")
    args = parser.parse_args()

    registry: Dict[str, Any] = json.loads(args.registry.read_text(encoding="utf-8"))
    regions: Dict[str, Any] = registry.get("regions", {})
    out_dir = args.out or (REPO_ROOT / registry.get("outDir", "dist/r2-geo"))

    if args.list or (not args.regions and not args.group):
        list_status(regions, out_dir)
        return 0 if args.list else 1

    try:
        targets = resolve_targets(args.regions, args.group, regions, out_dir)
    except ValueError as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 1

    if not targets:
        print("[roads-upgrade] 빌드 대상 권역이 없습니다. --list로 상태를 확인하세요.")
        return 1

    print(f"[roads-upgrade] 대상 권역 ({len(targets)}개): {', '.join(targets)}")
    roads_layers = load_manifest_roads(out_dir / "manifest.json")
    py_prefix = build_python_prefix()
    built_files: List[Path] = []
    skipped: List[str] = []
    failed: List[Tuple[str, str]] = []

    for idx, region in enumerate(targets, 1):
        cfg = regions[region]
        prefix = region.replace("-", "_")
        layer_id = f"{region}-roads"
        priority = 105 if region == "kr" else 115
        cur_layer = roads_layers.get(layer_id)
        cur_rev = parse_rev_from_url(str(cur_layer.get("url", ""))) if cur_layer else None
        if args.rev is not None:
            rev = args.rev
        elif cur_rev is not None:
            rev = cur_rev + 1 if args.bump_rev else cur_rev
        else:
            rev = 1

        out_file = out_dir / f"{prefix}_rdn1_z{args.zoom}_v{rev}.pmtiles"
        print(f"\n[{idx}/{len(targets)}] === {region} ({cfg.get('label', '')}) -> {out_file.name} ===")

        if out_file.exists() and not args.force:
            print(f"[roads-upgrade] 이미 존재함 (건너뜀, 재빌드하려면 --force): {out_file}")
            skipped.append(region)
            built_files.append(out_file)
            continue

        pbf_path = ensure_pbf(region, cfg, allow_download=not args.no_download_pbf, dry_run=args.dry_run)
        if pbf_path is None:
            msg = "PBF 없음 (--no-download-pbf 해제 필요)"
            print(f"[roads-upgrade] SKIP {region}: {msg}", file=sys.stderr)
            failed.append((region, msg))
            continue

        dem_name = resolve_dem_filename(region, regions)
        dem_path = ensure_dem(
            dem_name,
            out_dir,
            allow_download=args.download_dem,
            bucket=args.bucket,
            prefix=args.prefix,
            rclone_remote=args.rclone_remote,
            r2_base_url=args.r2_base_url,
            dry_run=args.dry_run,
        )
        if dem_path is None:
            msg = f"DEM 없음 ({dem_name}) — --download-dem 옵션 사용 필요"
            print(f"[roads-upgrade] SKIP {region}: {msg}", file=sys.stderr)
            failed.append((region, msg))
            continue

        bbox_str = ",".join(str(v) for v in cfg["bbox"])
        cmd = [
            *py_prefix,
            str(GEO_DIR / "build-road-network-pmtiles.py"),
            "--pbf", str(pbf_path),
            "--dem", str(dem_path),
            "--bbox", bbox_str,
            "--out", str(out_dir),
            "--prefix", prefix,
            "--layer-id", layer_id,
            "--zoom", str(args.zoom),
            "--priority", str(priority),
            "--rev", str(rev),
        ]
        try:
            run(cmd, dry_run=args.dry_run)
            built_files.append(out_file)
        except subprocess.CalledProcessError as e:
            failed.append((region, f"exit code {e.returncode}"))
            print(f"[roads-upgrade] ERROR {region}: 빌드 실패 (exit {e.returncode})", file=sys.stderr)

    if args.upload and built_files:
        print(f"\n[roads-upgrade] R2 선택 업로드 시작 ({len(built_files)}개 PMTiles + manifest.json)")
        for f in built_files:
            if not args.dry_run and not f.exists():
                continue
            upload_object(
                f,
                f"{args.prefix}/{f.name}",
                "application/vnd.pmtiles",
                "public, max-age=31536000, immutable",
                args.bucket,
                args.rclone_remote,
                args.dry_run,
            )
        upload_manifest(out_dir / "manifest.json", args.bucket, args.prefix, args.rclone_remote, args.dry_run)

    print("\n[roads-upgrade] 요약:")
    print(f"  - 준비/완료: {len(built_files)}개 (건너뜀: {len(skipped)}개)")
    if failed:
        print(f"  - 실패/보류: {len(failed)}개")
        for r, reason in failed:
            print(f"      * {r}: {reason}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
