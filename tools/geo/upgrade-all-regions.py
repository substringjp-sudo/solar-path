#!/usr/bin/env python3
"""
upgrade-all-regions.py — 동아시아 전 권역 미확장 레이어 일괄 업그레이드 마스터 스크립트

한 번 실행으로 아직 일부 권역만 구축된 5개 레이어를 순서대로(가벼운 작업 -> 무거운 작업) 자동 확장합니다.
  1) far-city  : 원경 빌딩 클러스터 (FAR1 z12) — 누락 8개 권역 (일본 7 + 대만)
  2) signals   : 교차로 신호등 (SIG1 z13) — 누락 8개 권역 (일본 7 + 대만)
  3) landmarks : 글로벌 랜드마크 인덱스 (LMI1 landmarks_v1.bin) — 23개 권역 전체 MVT 통합 재빌드
  4) landcover : ESA WorldCover 토지피복 (z9/11/13) — 일본(9개 권역 bbox 분할), 홍콩, 대만
  5) roads     : RDN1 v3 도로·철도·승강장·교량구조 (z13) — 동아시아 23개 권역 일괄 빌드

사용 예시:
  # 1) 현재 5개 단계별 완료/미완료 현황 및 로컬 캐시 상태 확인
  python3 tools/geo/upgrade-all-regions.py --status

  # 2) 실제 실행 없이 예정된 전체 명령 미리보기
  python3 tools/geo/upgrade-all-regions.py --download-r2 --dry-run

  # 3) 시간 빌 때 한 번에 전부 빌드 (없는 MVT/DEM은 R2에서 자동 캐시)
  python3 tools/geo/upgrade-all-regions.py --download-r2

  # 4) 빌드 완료 후 새로 생성된 파일 + manifest.json만 R2에 선택 업로드까지 한 번에
  python3 tools/geo/upgrade-all-regions.py --download-r2 --upload

  # 5) 특정 단계만 골라서 실행 (예: 빠른 MVT 파생 3종만 먼저)
  python3 tools/geo/upgrade-all-regions.py --steps far-city,signals,landmarks --download-r2 --upload
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

GEO_DIR = Path(__file__).resolve().parent
REPO_ROOT = GEO_DIR.parent.parent
DEFAULT_REGISTRY = GEO_DIR / "regions.json"
PBF_CACHE_DIR = REPO_ROOT / ".cache" / "osm-extract"
DEM_CACHE_DIR = REPO_ROOT / ".cache" / "r2-dem"
MVT_CACHE_DIR = REPO_ROOT / ".cache" / "r2-mvt"
DEFAULT_R2_BASE_URL = "https://geo.pplaner.com/geo"
WRANGLER_MAX_BYTES = 290 * 1024 * 1024

ALL_STEPS = ("far-city", "signals", "landmarks", "landcover", "roads")

KR_CITY_REGIONS = [
    "kr-seoul", "kr-busan", "kr-daegu", "kr-daejeon", "kr-gwangju", "kr-ulsan",
    "kr-cheonan", "kr-changwon", "kr-jeonju", "kr-chuncheon", "kr-gangneung", "kr-jeju",
]
JP_REGIONS = [
    "jp-kanto", "jp-kansai", "jp-kyushu", "jp-chubu",
    "jp-hokkaido", "jp-tohoku", "jp-chugoku", "jp-shikoku", "jp-okinawa",
]
EAST_ASIA_REGIONS = KR_CITY_REGIONS + JP_REGIONS + ["hk", "tw"]

LANDCOVER_GROUPS: List[Tuple[str, str, List[str]]] = [
    ("kr-landcover", "kr_landcover_v1.pmtiles", ["kr"]),
    ("jp-landcover", "jp_landcover_v1.pmtiles", JP_REGIONS),
    ("hk-landcover", "hk_landcover_v1.pmtiles", ["hk"]),
    ("tw-landcover", "tw_landcover_v1.pmtiles", ["tw"]),
]


def _env_with_brew() -> Dict[str, str]:
    env = os.environ.copy()
    home = Path.home()
    extra = [
        str(home / ".local" / "bin"),
        str(home / ".cargo" / "bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
    ]
    env["PATH"] = ":".join(extra) + ":" + env.get("PATH", "")
    return env


def run(cmd: List[str], dry_run: bool = False) -> None:
    print(f"[upgrade-all] $ {' '.join(cmd)}", flush=True)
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


def load_manifest_layers(manifest_path: Path) -> Dict[str, Dict[str, Any]]:
    if not manifest_path.exists():
        return {}
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    out: Dict[str, Dict[str, Any]] = {}
    for layer in data.get("layers", []):
        if isinstance(layer, dict) and layer.get("id"):
            out[str(layer["id"])] = layer
    return out


def resolve_mvt_filename(region: str, regions: Dict[str, Any]) -> Optional[str]:
    mvt = (regions.get(region) or {}).get("mvt") or {}
    name = mvt.get("filename")
    return str(name) if name else None


def resolve_dem_filename(region: str, regions: Dict[str, Any]) -> Optional[str]:
    cfg = regions.get(region) or {}
    dem_cfg = cfg.get("dem")
    if dem_cfg and dem_cfg.get("filename"):
        return str(dem_cfg["filename"])
    parent = (cfg.get("terrain") or {}).get("from")
    if parent and parent in regions:
        p_dem = (regions[parent] or {}).get("dem")
        if p_dem and p_dem.get("filename"):
            return str(p_dem["filename"])
    return None


def find_local_file(filename: Optional[str], *dirs: Path) -> Optional[Path]:
    if not filename:
        return None
    for d in dirs:
        cand = d / filename
        if cand.exists() and cand.stat().st_size > 1024:
            return cand
    return None


def ensure_r2_cached_file(
    filename: str,
    out_dir: Path,
    cache_dir: Path,
    allow_download: bool,
    bucket: str,
    prefix: str,
    rclone_remote: str,
    r2_base_url: Optional[str],
    dry_run: bool,
) -> Optional[Path]:
    local = find_local_file(filename, out_dir, cache_dir)
    if local is not None:
        return local
    if not allow_download:
        return None
    dst = cache_dir / filename
    if not dry_run:
        dst.parent.mkdir(parents=True, exist_ok=True)
    if r2_base_url:
        url = f"{r2_base_url.rstrip('/')}/{filename}"
        run(["curl", "-L", "--fail", "-o", str(dst), url], dry_run=dry_run)
        return dst
    if has_rclone_remote(rclone_remote):
        src = f"{rclone_remote}:{bucket}/{prefix}/{filename}"
        run(["rclone", "copyto", src, str(dst), "--s3-no-check-bucket", "--progress"], dry_run=dry_run)
        return dst
    print(
        f"[upgrade-all] WARN: {filename} 로컬 없음. "
        f"--r2-base-url <https://.../geo> 지정 또는 rclone 리모트 '{rclone_remote}:' 설정이 필요합니다.",
        file=sys.stderr,
    )
    return None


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
            f"rclone 리모트 '{rclone_remote}:'를 설정한 뒤 업로드하세요."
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
        upload_object(
            manifest_path, f"{prefix}/manifest.json",
            "application/json", "public, max-age=300",
            bucket, rclone_remote, True,
        )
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
        upload_object(
            tmp_path, f"{prefix}/manifest.json",
            "application/json", "public, max-age=300",
            bucket, rclone_remote, False,
        )
    finally:
        tmp_path.unlink(missing_ok=True)


def format_duration(seconds: float) -> str:
    s = int(round(seconds))
    h, rem = divmod(s, 3600)
    m, sec = divmod(rem, 60)
    if h:
        return f"{h}h {m:02d}m {sec:02d}s"
    if m:
        return f"{m}m {sec:02d}s"
    return f"{sec}s"


def is_landmarks_full_east_asia(manifest_layers: Dict[str, Dict[str, Any]]) -> bool:
    lm = manifest_layers.get("global-landmarks")
    if not lm:
        return False
    bbox = lm.get("bbox")
    if not isinstance(bbox, list) or len(bbox) != 4:
        return False
    # 홋카이도(41.3~45.6N, 139.3~145.9E) 및 대만/오키나와 포함 여부로 전체 확장 완료 판단
    return float(bbox[2]) >= 141.0 and float(bbox[3]) >= 42.0


def print_status(regions: Dict[str, Any], out_dir: Path, target_regions: Sequence[str]) -> None:
    layers = load_manifest_layers(out_dir / "manifest.json")

    far_missing = [r for r in target_regions if f"{r}-far-city" not in layers]
    sig_missing = [r for r in target_regions if f"{r}-signals" not in layers]
    roads_missing = [r for r in target_regions if f"{r}-roads" not in layers]
    lc_missing = [lid for lid, _, _ in LANDCOVER_GROUPS if lid not in layers]
    lm_full = is_landmarks_full_east_asia(layers)

    mvt_local = sum(
        1 for r in target_regions
        if find_local_file(resolve_mvt_filename(r, regions), out_dir, MVT_CACHE_DIR) is not None
    )
    dem_local = sum(
        1 for r in target_regions
        if find_local_file(resolve_dem_filename(r, regions), out_dir, DEM_CACHE_DIR) is not None
    )
    pbf_local = sum(
        1 for r in target_regions
        if (PBF_CACHE_DIR / str((regions[r].get("mvt") or {}).get("pbfFilename", ""))).exists()
    )

    print(f"=== ForeScape 동아시아 전체 업그레이드 현황 (대상 {len(target_regions)}개 권역) ===")
    print(f"로컬 캐시: MVT {mvt_local}/{len(target_regions)} | DEM {dem_local}/{len(target_regions)} | PBF {pbf_local}/{len(target_regions)}")
    print()
    print(f"{'단계':12s} {'완료':10s} {'남은 작업'}")
    print("-" * 88)
    print(
        f"{'1. far-city':12s} "
        f"{len(target_regions) - len(far_missing):2d}/{len(target_regions):<7d} "
        f"{', '.join(far_missing) if far_missing else '모두 완료'}"
    )
    print(
        f"{'2. signals':12s} "
        f"{len(target_regions) - len(sig_missing):2d}/{len(target_regions):<7d} "
        f"{', '.join(sig_missing) if sig_missing else '모두 완료'}"
    )
    lm_bbox = (layers.get("global-landmarks") or {}).get("bbox")
    lm_note = "전체 반영 완료" if lm_full else f"23개 MVT 통합 재빌드 필요 (현재 bbox: {lm_bbox})"
    print(f"{'3. landmarks':12s} {'1/1' if lm_full else '부분':10s} {lm_note}")
    print(
        f"{'4. landcover':12s} "
        f"{len(LANDCOVER_GROUPS) - len(lc_missing):2d}/{len(LANDCOVER_GROUPS):<7d} "
        f"{', '.join(lc_missing) if lc_missing else '모두 완료'}"
    )
    print(
        f"{'5. roads':12s} "
        f"{len(target_regions) - len(roads_missing):2d}/{len(target_regions):<7d} "
        f"{', '.join(roads_missing) if roads_missing else '모두 완료'}"
    )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="동아시아 전 권역 미확장 레이어(far-city, signals, landmarks, landcover, roads) 일괄 업그레이드 스크립트"
    )
    parser.add_argument("--status", action="store_true", help="5개 단계별 완료/미완료 현황과 캐시 상태만 출력")
    parser.add_argument(
        "--steps",
        type=str,
        default=",".join(ALL_STEPS),
        help=f"실행할 단계(콤마 구분, 기본: {','.join(ALL_STEPS)})",
    )
    parser.add_argument(
        "--regions",
        type=str,
        default=None,
        help="특정 권역만 지정 (콤마 구분, 기본: 동아시아 23개 권역 전체)",
    )
    parser.add_argument("--registry", type=Path, default=DEFAULT_REGISTRY, help="regions.json 경로")
    parser.add_argument("--out", type=Path, default=None, help="출력 디렉토리 (기본: dist/r2-geo)")
    parser.add_argument("--download-r2", action="store_true", help="로컬에 없는 MVT/DEM을 R2(--r2-base-url 또는 rclone)에서 .cache/로 자동 다운로드")
    parser.add_argument("--r2-base-url", type=str, default=os.environ.get("R2_GEO_BASE_URL", DEFAULT_R2_BASE_URL), help=f"MVT/DEM 다운로드용 공개 R2 베이스 URL (기본: {DEFAULT_R2_BASE_URL})")
    parser.add_argument("--force", action="store_true", help="manifest에 이미 등록된 레이어도 강제 재빌드")
    parser.add_argument("--bump-roads-rev", action="store_true", help="roads 단계에서 기존 등록 권역의 판 번호를 +1 하여 새 파일로 빌드")
    parser.add_argument("--allow-partial-landmarks", action="store_true", help="23개 MVT가 전부 없어도 로컬에 있는 MVT만으로 landmarks_v1.bin 재빌드 허용")
    parser.add_argument("--upload", action="store_true", help="이번 실행에서 새로 생성된 파일들과 manifest.json만 R2에 선택 업로드")
    parser.add_argument("--bucket", type=str, default="forescape-geo", help="R2 버킷 이름 (기본: forescape-geo)")
    parser.add_argument("--prefix", type=str, default="geo", help="R2 프리픽스 (기본: geo)")
    parser.add_argument("--rclone-remote", type=str, default=os.environ.get("RCLONE_REMOTE", "r2"), help="rclone 리모트 이름 (기본: r2)")
    parser.add_argument("--dry-run", action="store_true", help="실제 실행 없이 예정된 명령만 출력")
    args = parser.parse_args()

    registry: Dict[str, Any] = json.loads(args.registry.read_text(encoding="utf-8"))
    regions: Dict[str, Any] = registry.get("regions", {})
    out_dir = args.out or (REPO_ROOT / registry.get("outDir", "dist/r2-geo"))

    steps = [s.strip() for s in args.steps.split(",") if s.strip()]
    for s in steps:
        if s not in ALL_STEPS:
            print(f"ERROR: 알 수 없는 단계 '{s}'. 사용 가능: {', '.join(ALL_STEPS)}", file=sys.stderr)
            return 1

    if args.regions:
        target_regions = [r.strip() for r in args.regions.split(",") if r.strip()]
        for r in target_regions:
            if r not in regions:
                print(f"ERROR: regions.json에 없는 권역 '{r}'", file=sys.stderr)
                return 1
    else:
        target_regions = [r for r in EAST_ASIA_REGIONS if r in regions]

    if args.status:
        print_status(regions, out_dir, target_regions)
        return 0

    t0 = time.monotonic()
    manifest_path = out_dir / "manifest.json"
    produced_files: List[Tuple[Path, str, str]] = []  # (path, content_type, cache_control)
    completed: List[str] = []
    skipped: List[str] = []
    failed: List[Tuple[str, str]] = []

    def record_produced(path: Path, content_type: str, cache_control: str) -> None:
        if all(p != path for p, _, _ in produced_files):
            produced_files.append((path, content_type, cache_control))

    # ------------------------------------------------------------------
    # 1) far-city (FAR1 z12)
    # ------------------------------------------------------------------
    if "far-city" in steps:
        print("\n================ [1/5] far-city (FAR1 z12) ================")
        layers = load_manifest_layers(manifest_path)
        for region in target_regions:
            layer_id = f"{region}-far-city"
            prefix = region.replace("-", "_")
            out_file = out_dir / f"{prefix}_far1_z12_v1.pmtiles"
            if layer_id in layers and not args.force:
                skipped.append(f"far-city:{region}")
                continue
            mvt_name = resolve_mvt_filename(region, regions)
            if not mvt_name:
                continue
            try:
                mvt_path = ensure_r2_cached_file(
                    mvt_name, out_dir, MVT_CACHE_DIR,
                    args.download_r2, args.bucket, args.prefix,
                    args.rclone_remote, args.r2_base_url, args.dry_run,
                )
            except subprocess.CalledProcessError as e:
                failed.append((f"far-city:{region}", f"MVT 다운로드 실패 (exit {e.returncode})"))
                continue
            if mvt_path is None:
                failed.append((f"far-city:{region}", f"MVT 없음 ({mvt_name}) — --download-r2 필요"))
                continue
            cmd = [
                sys.executable, str(GEO_DIR / "build-far1-pmtiles.py"),
                "--mvt", str(mvt_path),
                "--out", str(out_dir),
                "--prefix", prefix,
                "--layer-id", layer_id,
                "--priority", "110",
            ]
            try:
                run(cmd, dry_run=args.dry_run)
                record_produced(out_file, "application/vnd.pmtiles", "public, max-age=31536000, immutable")
                completed.append(f"far-city:{region}")
            except subprocess.CalledProcessError as e:
                failed.append((f"far-city:{region}", f"빌드 실패 (exit {e.returncode})"))

    # ------------------------------------------------------------------
    # 2) signals (SIG1 z13)
    # ------------------------------------------------------------------
    if "signals" in steps:
        print("\n================ [2/5] signals (SIG1 z13) ================")
        layers = load_manifest_layers(manifest_path)
        for region in target_regions:
            layer_id = f"{region}-signals"
            prefix = region.replace("-", "_")
            out_file = out_dir / f"{prefix}_sig1_z13_v1.pmtiles"
            if layer_id in layers and not args.force:
                skipped.append(f"signals:{region}")
                continue
            mvt_name = resolve_mvt_filename(region, regions)
            if not mvt_name:
                continue
            try:
                mvt_path = ensure_r2_cached_file(
                    mvt_name, out_dir, MVT_CACHE_DIR,
                    args.download_r2, args.bucket, args.prefix,
                    args.rclone_remote, args.r2_base_url, args.dry_run,
                )
            except subprocess.CalledProcessError as e:
                failed.append((f"signals:{region}", f"MVT 다운로드 실패 (exit {e.returncode})"))
                continue
            if mvt_path is None:
                failed.append((f"signals:{region}", f"MVT 없음 ({mvt_name}) — --download-r2 필요"))
                continue
            cmd = [
                sys.executable, str(GEO_DIR / "build-signals-pmtiles.py"),
                "--mvt", str(mvt_path),
                "--out", str(out_dir),
                "--prefix", prefix,
                "--layer-id", layer_id,
                "--priority", "110",
            ]
            try:
                run(cmd, dry_run=args.dry_run)
                record_produced(out_file, "application/vnd.pmtiles", "public, max-age=31536000, immutable")
                completed.append(f"signals:{region}")
            except subprocess.CalledProcessError as e:
                failed.append((f"signals:{region}", f"빌드 실패 (exit {e.returncode})"))

    # ------------------------------------------------------------------
    # 3) landmarks (LMI1 landmarks_v1.bin)
    # ------------------------------------------------------------------
    if "landmarks" in steps:
        print("\n================ [3/5] landmarks (LMI1) ================")
        layers = load_manifest_layers(manifest_path)
        if is_landmarks_full_east_asia(layers) and not args.force:
            print("[upgrade-all] landmarks_v1.bin 이미 동아시아 전체 범위 반영됨 (건너뜀)")
            skipped.append("landmarks:global")
        else:
            mvt_paths: List[Path] = []
            missing_mvts: List[str] = []
            for region in EAST_ASIA_REGIONS:
                mvt_name = resolve_mvt_filename(region, regions)
                if not mvt_name:
                    continue
                try:
                    p = ensure_r2_cached_file(
                        mvt_name, out_dir, MVT_CACHE_DIR,
                        args.download_r2, args.bucket, args.prefix,
                        args.rclone_remote, args.r2_base_url, args.dry_run,
                    )
                except subprocess.CalledProcessError:
                    p = None
                if p is not None:
                    mvt_paths.append(p)
                else:
                    missing_mvts.append(mvt_name)

            if missing_mvts and not args.allow_partial_landmarks:
                msg = (
                    f"MVT {len(missing_mvts)}개 누락 ({', '.join(missing_mvts[:4])}"
                    f"{'...' if len(missing_mvts) > 4 else ''}) — 기존 인덱스 축소 방지를 위해 건너뜀 (--download-r2 사용)"
                )
                print(f"[upgrade-all] SKIP landmarks: {msg}", file=sys.stderr)
                failed.append(("landmarks:global", msg))
            elif mvt_paths:
                out_file = out_dir / "landmarks_v1.bin"
                cmd = [
                    sys.executable, str(GEO_DIR / "build-landmark-index.py"),
                    "--mvt", *[str(p) for p in mvt_paths],
                    "--out", str(out_dir),
                    "--out-name", "landmarks_v1.bin",
                ]
                try:
                    run(cmd, dry_run=args.dry_run)
                    record_produced(out_file, "application/octet-stream", "public, max-age=300")
                    completed.append("landmarks:global")
                except subprocess.CalledProcessError as e:
                    failed.append(("landmarks:global", f"빌드 실패 (exit {e.returncode})"))

    # ------------------------------------------------------------------
    # 4) landcover (ESA WorldCover 2021)
    # ------------------------------------------------------------------
    if "landcover" in steps:
        print("\n================ [4/5] landcover (WorldCover) ================")
        layers = load_manifest_layers(manifest_path)
        uv_bin = shutil.which("uv", path=_env_with_brew()["PATH"])
        lc_prefix = [uv_bin, "run", "--script"] if uv_bin else [sys.executable]
        if not uv_bin:
            print("[upgrade-all] 참고: uv가 PATH에 없어 현재 python으로 실행합니다 (rasterio/numpy 필요)")
        for layer_id, filename, bbox_regions in LANDCOVER_GROUPS:
            if layer_id in layers and not args.force:
                skipped.append(f"landcover:{layer_id}")
                continue
            out_file = out_dir / filename
            cmd = [*lc_prefix, str(GEO_DIR / "build-landcover-pmtiles.py")]
            for br in bbox_regions:
                bbox = regions[br]["bbox"]
                cmd.extend(["--bbox", ",".join(str(v) for v in bbox)])
            cmd.extend([
                "--out", str(out_file),
                "--layer-id", layer_id,
                "--priority", "100",
            ])
            try:
                run(cmd, dry_run=args.dry_run)
                record_produced(out_file, "application/vnd.pmtiles", "public, max-age=31536000, immutable")
                completed.append(f"landcover:{layer_id}")
            except subprocess.CalledProcessError as e:
                failed.append((f"landcover:{layer_id}", f"빌드 실패 (exit {e.returncode})"))

    # ------------------------------------------------------------------
    # 5) roads (RDN1 v3 — build-roads-regions.py 위임)
    # ------------------------------------------------------------------
    if "roads" in steps:
        print("\n================ [5/5] roads (RDN1 v3) ================")
        layers_before = load_manifest_layers(manifest_path)
        roads_targets = [
            r for r in target_regions
            if args.force or args.bump_roads_rev or f"{r}-roads" not in layers_before
        ]
        if not roads_targets:
            print("[upgrade-all] roads 대상 권역 모두 이미 완료됨 (건너뜀)")
            skipped.append("roads:all")
        else:
            cmd = [
                sys.executable, str(GEO_DIR / "build-roads-regions.py"),
                *roads_targets,
                "--out", str(out_dir),
                "--bucket", args.bucket,
                "--prefix", args.prefix,
                "--rclone-remote", args.rclone_remote,
            ]
            if args.download_r2:
                cmd.append("--download-dem")
            if args.r2_base_url:
                cmd.extend(["--r2-base-url", args.r2_base_url])
            if args.bump_roads_rev:
                cmd.append("--bump-rev")
            if args.force:
                cmd.append("--force")
            if args.dry_run:
                cmd.append("--dry-run")

            try:
                run(cmd, dry_run=False if args.dry_run else False)
                # dry-run일 때는 하위 스크립트에도 --dry-run이 전달되어 실제 실행 없이 출력됨
                completed.append(f"roads:{len(roads_targets)}개")
            except subprocess.CalledProcessError as e:
                failed.append(("roads", f"일부 권역 실패 (exit {e.returncode})"))

            # 새로 생성/갱신된 roads 파일들을 업로드 목록에 수집
            if args.dry_run:
                for r in roads_targets:
                    prefix = r.replace("-", "_")
                    record_produced(
                        out_dir / f"{prefix}_rdn1_z13_v1.pmtiles",
                        "application/vnd.pmtiles",
                        "public, max-age=31536000, immutable",
                    )
            else:
                layers_after = load_manifest_layers(manifest_path)
                for r in roads_targets:
                    lid = f"{r}-roads"
                    layer = layers_after.get(lid)
                    if not layer:
                        continue
                    fname = str(layer.get("url", "")).lstrip("./")
                    if fname.startswith("geo/"):
                        fname = fname[4:]
                    fpath = out_dir / fname
                    if fpath.exists():
                        record_produced(fpath, "application/vnd.pmtiles", "public, max-age=31536000, immutable")

    # ------------------------------------------------------------------
    # R2 선택 업로드 (새로 생성된 파일 + manifest.json만)
    # ------------------------------------------------------------------
    if args.upload and produced_files:
        print(f"\n================ R2 선택 업로드 ({len(produced_files)}개 파일 + manifest.json) ================")
        upload_ok = 0
        for fpath, ctype, cc in produced_files:
            if not args.dry_run and not fpath.exists():
                continue
            try:
                upload_object(
                    fpath, f"{args.prefix}/{fpath.name}",
                    ctype, cc,
                    args.bucket, args.rclone_remote, args.dry_run,
                )
                upload_ok += 1
            except Exception as e:
                failed.append((f"upload:{fpath.name}", str(e)))
        if upload_ok > 0 or args.dry_run:
            try:
                upload_manifest(manifest_path, args.bucket, args.prefix, args.rclone_remote, args.dry_run)
            except Exception as e:
                failed.append(("upload:manifest.json", str(e)))

    elapsed = format_duration(time.monotonic() - t0)
    print(f"\n[upgrade-all] 전체 종료 (소요 시간: {elapsed})")
    print(f"  - 실행/완료: {len(completed)}건 | 건너뜀: {len(skipped)}건 | 업로드 대상: {len(produced_files)}개")
    if failed:
        print(f"  - 실패/보류: {len(failed)}건")
        for key, reason in failed:
            print(f"      * {key}: {reason}")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
