#!/usr/bin/env python3
"""
manage-regions.py — ForeScape 지오 타일 권역 현황 조회 & 다음 작업 선택기.

기능:
  1. regions.json 기준으로 로컬 빌드 완료 / 시험 빌드(.cache/geo-trial) / R2 업로드 완료 현황을 한눈에 표시
  2. 다음 작업할 권역을 번호 또는 키로 선택해 MVT(공공 건물 하이브리드), 전체 빌드, 지형 다듬기, R2 업로드를 바로 실행

사용 예시:
  python3 tools/geo/manage-regions.py                  # 현황판 + 대화형 작업 선택
  python3 tools/geo/manage-regions.py --status         # 현황판만 출력
  python3 tools/geo/manage-regions.py --status --filter kr
  python3 tools/geo/manage-regions.py --status --check-r2
  python3 tools/geo/manage-regions.py --dry-run        # 실행 대신 명령어만 출력
"""
from __future__ import annotations

import argparse
import json
import os
import shlex
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

GEO_DIR = Path(__file__).resolve().parent
REPO_ROOT = GEO_DIR.parent.parent
DEFAULT_REGISTRY = GEO_DIR / "regions.json"
DEFAULT_REMOTE_MANIFEST = "https://geo.pplaner.com/geo/manifest.json"
DEFAULT_TRIAL_DIR = REPO_ROOT / ".cache" / "geo-trial"


class Color:
    def __init__(self, enabled: bool) -> None:
        self.enabled = enabled

    def _wrap(self, code: str, text: str) -> str:
        return f"\033[{code}m{text}\033[0m" if self.enabled else text

    def bold(self, s: str) -> str: return self._wrap("1", s)
    def dim(self, s: str) -> str: return self._wrap("2", s)
    def green(self, s: str) -> str: return self._wrap("32", s)
    def yellow(self, s: str) -> str: return self._wrap("33", s)
    def cyan(self, s: str) -> str: return self._wrap("36", s)
    def magenta(self, s: str) -> str: return self._wrap("35", s)
    def red(self, s: str) -> str: return self._wrap("31", s)


def fmt_size(num_bytes: int) -> str:
    if num_bytes <= 0:
        return "-"
    mb = num_bytes / (1024 * 1024)
    if mb >= 1024:
        return f"{mb / 1024:.2f}GB"
    if mb >= 10:
        return f"{mb:.0f}MB"
    return f"{mb:.1f}MB"


def load_json_file(path: Path) -> Optional[Dict[str, Any]]:
    if not path.exists():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def fetch_remote_manifest(url: str, timeout: float = 5.0) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "ForeScape-GeoManager/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data, None
    except Exception as exc:
        return None, str(exc)


def list_r2_files(remote: str, bucket: str, prefix: str) -> Tuple[Optional[Set[str]], Optional[str]]:
    if not shutil.which("rclone"):
        return None, "rclone 미설치"
    target = f"{remote}:{bucket}/{prefix}"
    try:
        res = subprocess.run(
            ["rclone", "lsf", target],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if res.returncode != 0:
            err = (res.stderr or res.stdout).strip().splitlines()
            return None, err[0] if err else f"exit {res.returncode}"
        return {line.strip().rstrip("/") for line in res.stdout.splitlines() if line.strip()}, None
    except Exception as exc:
        return None, str(exc)


def index_manifest_layers(manifest: Optional[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """manifest.json 의 layers 배열을 layerId -> entry 및 filename -> entry 로 인덱싱."""
    by_id: Dict[str, Dict[str, Any]] = {}
    if not manifest:
        return by_id
    for layer in manifest.get("layers", []):
        lid = layer.get("id")
        if lid:
            by_id[lid] = layer
    return by_id


def manifest_filename(layer_entry: Optional[Dict[str, Any]]) -> Optional[str]:
    if not layer_entry:
        return None
    url = str(layer_entry.get("url", ""))
    return Path(url).name if url else None


def region_group(key: str) -> str:
    if key == "global":
        return "global"
    prefix = key.split("-", 1)[0]
    if prefix in ("kr", "jp", "hk", "tw"):
        return prefix
    return "other"


def inspect_region(
    key: str,
    cfg: Dict[str, Any],
    out_dir: Path,
    trial_dir: Path,
    local_manifest: Dict[str, Dict[str, Any]],
    remote_manifest: Optional[Dict[str, Dict[str, Any]]],
    r2_files: Optional[Set[str]],
) -> Dict[str, Any]:
    """단일 권역의 레이어별 로컬/시험/업로드 상태를 계산."""
    layers_info: Dict[str, Dict[str, Any]] = {}
    total_local_bytes = 0

    for kind in ("sat", "dem", "mvt"):
        spec = cfg.get(kind)
        if not spec or not spec.get("enabled"):
            continue
        filename = spec["filename"]
        layer_id = spec["layerId"]
        local_path = out_dir / filename
        exists_local = local_path.exists()
        size_bytes = local_path.stat().st_size if exists_local else 0
        mtime = (
            datetime.fromtimestamp(local_path.stat().st_mtime).strftime("%m-%d")
            if exists_local
            else None
        )
        total_local_bytes += size_bytes

        in_local_manifest = manifest_filename(local_manifest.get(layer_id)) == filename
        remote_entry = remote_manifest.get(layer_id) if remote_manifest is not None else None
        remote_fname = manifest_filename(remote_entry)
        in_remote_manifest = remote_fname == filename
        in_r2_bucket = (filename in r2_files) if r2_files is not None else None

        if in_remote_manifest or in_r2_bucket is True:
            state = "uploaded"
        elif exists_local:
            state = "local"
        else:
            state = "missing"

        version_mismatch = bool(remote_fname and remote_fname != filename)
        layers_info[kind] = {
            "filename": filename,
            "layerId": layer_id,
            "existsLocal": exists_local,
            "sizeBytes": size_bytes,
            "mtime": mtime,
            "inLocalManifest": in_local_manifest,
            "inRemoteManifest": in_remote_manifest,
            "remoteFilename": remote_fname,
            "inR2Bucket": in_r2_bucket,
            "versionMismatch": version_mismatch,
            "state": state,
        }

    if cfg.get("terrain"):
        t_filename = f"{key.replace('-', '_')}_terrain_v1.pmtiles"
        t_layer_id = f"{key}-terrain"
        dist_path = out_dir / t_filename
        trial_path = trial_dir / t_filename
        in_remote = (
            manifest_filename(remote_manifest.get(t_layer_id)) == t_filename
            if remote_manifest is not None
            else False
        )
        in_r2 = (t_filename in r2_files) if r2_files is not None else None
        if in_remote or in_r2 is True:
            t_state = "uploaded"
            t_size = dist_path.stat().st_size if dist_path.exists() else (
                trial_path.stat().st_size if trial_path.exists() else 0
            )
        elif dist_path.exists():
            t_state = "local"
            t_size = dist_path.stat().st_size
        elif trial_path.exists():
            t_state = "trial"
            t_size = trial_path.stat().st_size
        else:
            t_state = "missing"
            t_size = 0
        total_local_bytes += t_size
        layers_info["terrain"] = {
            "filename": t_filename,
            "layerId": t_layer_id,
            "existsLocal": dist_path.exists(),
            "existsTrial": trial_path.exists(),
            "sizeBytes": t_size,
            "inRemoteManifest": in_remote,
            "inR2Bucket": in_r2,
            "state": t_state,
        }

    # 권역 전체 요약 상태 계산 (sat/dem/mvt 기준 우선, terrain-only면 terrain 포함)
    primary_kinds = [k for k in ("sat", "dem", "mvt") if k in layers_info]
    eval_kinds = primary_kinds if primary_kinds else list(layers_info.keys())
    states = [layers_info[k]["state"] for k in eval_kinds]

    if states and all(s == "uploaded" for s in states):
        overall = "uploaded"
    elif states and all(s in ("uploaded", "local") for s in states):
        overall = "local"
    elif any(v["state"] in ("uploaded", "local", "trial") for v in layers_info.values()):
        overall = "partial"
    else:
        overall = "todo"

    return {
        "key": key,
        "group": region_group(key),
        "label": cfg.get("label", ""),
        "bbox": cfg.get("bbox", []),
        "priority": cfg.get("priority", 100),
        "layers": layers_info,
        "totalLocalBytes": total_local_bytes,
        "overall": overall,
    }


def format_layer_cell(info: Optional[Dict[str, Any]], c: Color) -> str:
    if not info:
        return c.dim("-")
    st = info["state"]
    if st == "uploaded":
        return c.green("업로드")
    if st == "local":
        tag = "로컬*" if info.get("versionMismatch") else "로컬"
        return c.yellow(tag)
    if st == "trial":
        return c.cyan("시험")
    return c.dim("미작업")


def format_overall_badge(overall: str, c: Color) -> str:
    if overall == "uploaded":
        return c.green("업로드 완료")
    if overall == "local":
        return c.yellow("로컬 완료(미업로드)")
    if overall == "partial":
        return c.cyan("부분 완료")
    return c.dim("미작업")


def pad_display(text: str, width: int) -> str:
    """ANSI 이스케이프와 한글(2칸 폭)을 고려한 오른쪽 패딩."""
    import re
    import unicodedata

    plain = re.sub(r"\x1b\[[0-9;]*m", "", text)
    disp = sum(2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1 for ch in plain)
    return text + (" " * max(0, width - disp))


def print_status_table(
    rows: List[Dict[str, Any]],
    c: Color,
    remote_ok: bool,
    remote_note: Optional[str],
    r2_checked: bool,
) -> None:
    uploaded_keys = [r["key"] for r in rows if r["overall"] == "uploaded"]
    local_keys = [r["key"] for r in rows if r["overall"] == "local"]
    partial_keys = [r["key"] for r in rows if r["overall"] == "partial"]
    todo_keys = [r["key"] for r in rows if r["overall"] == "todo"]

    print()
    print(c.bold("=== ForeScape 권역 타일 현황 ==="))
    if remote_ok:
        src_desc = "원격 manifest" + (" + R2 버킷" if r2_checked else "")
        print(f"원격 확인: {c.green(src_desc)}")
    else:
        print(f"원격 확인: {c.yellow('오프라인/미연결')} ({remote_note or '로컬 파일 기준만 표시'})")

    print(
        f"요약: "
        f"{c.green(f'업로드 완료 {len(uploaded_keys)}')} · "
        f"{c.yellow(f'로컬 완료(미업로드) {len(local_keys)}')} · "
        f"{c.cyan(f'부분 완료 {len(partial_keys)}')} · "
        f"{c.dim(f'미작업 {len(todo_keys)}')} "
        f"(전체 {len(rows)}개)"
    )
    if local_keys:
        print(f"  미업로드: {', '.join(local_keys)}")
    print()

    header = (
        f"{pad_display('No', 4)}"
        f"{pad_display('권역', 15)}"
        f"{pad_display('SAT', 8)}"
        f"{pad_display('DEM', 8)}"
        f"{pad_display('MVT', 8)}"
        f"{pad_display('지형', 8)}"
        f"{pad_display('상태', 20)}"
        f"{pad_display('용량', 9)}"
        f"설명"
    )
    print(c.bold(header))
    print(c.dim("-" * 98))

    for idx, row in enumerate(rows, 1):
        layers = row["layers"]
        line = (
            f"{pad_display(str(idx), 4)}"
            f"{pad_display(row['key'], 15)}"
            f"{pad_display(format_layer_cell(layers.get('sat'), c), 8)}"
            f"{pad_display(format_layer_cell(layers.get('dem'), c), 8)}"
            f"{pad_display(format_layer_cell(layers.get('mvt'), c), 8)}"
            f"{pad_display(format_layer_cell(layers.get('terrain'), c), 8)}"
            f"{pad_display(format_overall_badge(row['overall'], c), 20)}"
            f"{pad_display(fmt_size(row['totalLocalBytes']), 9)}"
            f"{row['label']}"
        )
        print(line)

    print()
    print(c.dim("범례: 업로드=R2 반영됨 | 로컬=dist/r2-geo 빌드됨(로컬*=원격과 버전 다름) | 시험=.cache/geo-trial | 미작업=파일 없음"))


def run_or_print(cmd: List[str], dry_run: bool, c: Color) -> int:
    pretty = " ".join(shlex.quote(arg) for arg in cmd)
    print()
    print(c.bold("실행 명령어:"))
    print(f"  {c.cyan(pretty)}")
    if dry_run:
        print(c.yellow("[dry-run] 실제 실행은 건너뛰었습니다."))
        return 0
    ans = input("이대로 실행할까요? [Y/n]: ").strip().lower()
    if ans in ("n", "no"):
        print("취소했습니다.")
        return 0
    res = subprocess.run(cmd, cwd=str(REPO_ROOT), check=False)
    return res.returncode


def interactive_session(
    all_rows: List[Dict[str, Any]],
    regions: Dict[str, Any],
    out_dir: str,
    bucket: str,
    prefix: str,
    dry_run: bool,
    c: Color,
) -> int:
    while True:
        print()
        print(c.bold("다음 작업할 권역을 선택하세요"))
        print("  - 번호(예: 4) 또는 권역 키(예: kr-daegu) 입력")
        print("  - 'u' 입력 시 현재 dist/r2-geo 전체 R2 업로드")
        print("  - 'q' 입력 시 종료")
        choice = input("> ").strip()
        if not choice or choice.lower() in ("q", "quit", "exit"):
            return 0

        if choice.lower() == "u":
            cmd = [str(GEO_DIR / "upload-r2.sh"), bucket, prefix, out_dir]
            run_or_print(cmd, dry_run, c)
            return 0

        selected: Optional[Dict[str, Any]] = None
        if choice.isdigit():
            idx = int(choice)
            if 1 <= idx <= len(all_rows):
                selected = all_rows[idx - 1]
        else:
            for r in all_rows:
                if r["key"] == choice:
                    selected = r
                    break

        if not selected:
            print(c.red(f"'{choice}'에 해당하는 권역을 찾지 못했습니다. 다시 입력해 주세요."))
            continue

        key = selected["key"]
        cfg = regions[key]
        layers = selected["layers"]

        print()
        print(c.bold(f"[{key}] {selected['label']}"))
        print(f"  bbox: {selected['bbox']}")
        for lk, lv in layers.items():
            print(f"  - {lk:7s}: {lv['state']} ({lv['filename']}, {fmt_size(lv['sizeBytes'])})")

        actions: List[Tuple[str, str]] = []
        if "mvt" in layers:
            actions.append(("mvt_hybrid", "MVT 빌드 (공공 건물 데이터 하이브리드 / 소형 건물 보존)"))
        if "dem" in layers:
            actions.append(("dem_detail", "통합 상세 지형 DEM 빌드 (z=11~13 건물·도로·수계 평탄화)"))
        if any(k in layers for k in ("sat", "dem")):
            actions.append(("all_layers", "전체 레이어 빌드 (sat/mvt/통합 dem)"))
        if "terrain" in layers:
            actions.append(("terrain", "지형 다듬기 (shape_terrain.py → .cache/geo-trial)"))
        actions.append(("upload", "R2 업로드 (upload-r2.sh)"))

        print()
        print("수행할 작업을 고르세요:")
        for i, (_, desc) in enumerate(actions, 1):
            print(f"  {i}. {desc}")
        print("  0. 권역 다시 선택")

        act_in = input("작업 번호 [1]: ").strip() or "1"
        if act_in == "0":
            continue
        if not act_in.isdigit() or not (1 <= int(act_in) <= len(actions)):
            print(c.red("잘못된 번호입니다."))
            continue

        action_id = actions[int(act_in) - 1][0]

        if action_id == "mvt_hybrid":
            default_preset = cfg.get("mvt", {}).get("sourcePreset", "auto")
            default_dir = Path.home() / "Downloads" / "download"
            if default_dir.exists():
                prompt_msg = f"건물 벡터/ZIP 폴더 경로 [기본 {default_dir}, '-' 입력 시 OSM만]: "
                raw_in = input(prompt_msg).strip()
                data_dir = "" if raw_in == "-" else (raw_in or str(default_dir))
            else:
                data_dir = input("건물 벡터/ZIP 폴더·파일 경로 (비우면 OSM만 사용): ").strip()
            cmd = [
                sys.executable,
                str(GEO_DIR / "build-region.py"),
                key,
                "--layers",
                "mvt",
                "--out",
                out_dir,
            ]
            if data_dir:
                expanded = str(Path(data_dir).expanduser())
                mode = input("병합 모드 [replace/supplement, 기본 replace]: ").strip().lower() or "replace"
                if mode not in ("replace", "supplement"):
                    mode = "replace"
                preset = input(f"소스 프리셋 [기본 {default_preset}]: ").strip().lower() or default_preset
                cmd.extend([
                    "--building-data-dir", expanded,
                    "--building-merge-mode", mode,
                    "--source-preset", preset,
                ])
            keep_small = input("소형/저층 건물 보존(--preserve-small-buildings) 적용? [Y/n]: ").strip().lower()
            if keep_small not in ("n", "no"):
                cmd.append("--preserve-small-buildings")
            do_upload = input("빌드 후 바로 R2 업로드할까요? [y/N]: ").strip().lower()
            if do_upload in ("y", "yes"):
                cmd.extend(["--upload", "--bucket", bucket, "--prefix", prefix])
            return run_or_print(cmd, dry_run, c)

        if action_id == "dem_detail":
            geotiff_in = input("로컬 고정밀 GeoTIFF 경로 (비우면 Copernicus GLO-30 자동 사용): ").strip()
            cmd = [
                sys.executable,
                str(GEO_DIR / "build-region.py"),
                key,
                "--layers",
                "dem",
                "--out",
                out_dir,
            ]
            if geotiff_in:
                cmd.extend(["--geotiff", *shlex.split(geotiff_in)])
            do_upload = input("빌드 후 바로 R2 업로드할까요? [y/N]: ").strip().lower()
            if do_upload in ("y", "yes"):
                cmd.extend(["--upload", "--bucket", bucket, "--prefix", prefix])
            return run_or_print(cmd, dry_run, c)

        if action_id == "all_layers":
            cmd = [
                sys.executable,
                str(GEO_DIR / "build-region.py"),
                key,
                "--layers",
                "all",
                "--out",
                out_dir,
            ]
            do_upload = input("빌드 후 바로 R2 업로드할까요? [y/N]: ").strip().lower()
            if do_upload in ("y", "yes"):
                cmd.extend(["--upload", "--bucket", bucket, "--prefix", prefix])
            return run_or_print(cmd, dry_run, c)

        if action_id == "terrain":
            cmd = [
                "uv", "run",
                "--with", "numpy",
                "--with", "scipy",
                "--with", "pillow",
                "python", str(GEO_DIR / "shape_terrain.py"),
                key,
            ]
            return run_or_print(cmd, dry_run, c)

        if action_id == "upload":
            cmd = [str(GEO_DIR / "upload-r2.sh"), bucket, prefix, out_dir]
            return run_or_print(cmd, dry_run, c)


def main() -> int:
    parser = argparse.ArgumentParser(description="ForeScape 지오 타일 권역 현황 조회 & 다음 작업 선택기")
    parser.add_argument("--registry", type=str, default=str(DEFAULT_REGISTRY), help="regions.json 경로")
    parser.add_argument("--out", type=str, default=None, help="로컬 출력 디렉토리 (기본: regions.json outDir)")
    parser.add_argument("--trial-dir", type=str, default=str(DEFAULT_TRIAL_DIR), help="지형 다듬기 출력 폴더")
    parser.add_argument("--remote-manifest", type=str, default=DEFAULT_REMOTE_MANIFEST, help="원격 manifest.json URL")
    parser.add_argument("--offline", action="store_true", help="원격 manifest 조회 생략")
    parser.add_argument("--check-r2", action="store_true", help="rclone으로 R2 버킷 파일 목록까지 직접 대조")
    parser.add_argument("--r2-remote", type=str, default="r2", help="rclone 리모트 이름")
    parser.add_argument("--bucket", type=str, default="forescape-geo", help="R2 버킷 이름")
    parser.add_argument("--prefix", type=str, default="geo", help="R2 경로 프리픽스")
    parser.add_argument(
        "--filter",
        choices=("all", "todo", "kr", "jp", "hk", "tw", "global"),
        default="all",
        help="표시할 권역 필터",
    )
    parser.add_argument("--status", action="store_true", help="현황판만 출력하고 종료")
    parser.add_argument("--json", action="store_true", help="JSON 형식으로 현황 출력")
    parser.add_argument("--dry-run", action="store_true", help="대화형 선택 시 실행 대신 명령어만 출력")
    args = parser.parse_args()

    registry = json.loads(Path(args.registry).read_text(encoding="utf-8"))
    regions: Dict[str, Any] = registry.get("regions", {})
    out_dir_str = args.out or registry.get("outDir", "dist/r2-geo")
    out_dir = (REPO_ROOT / out_dir_str) if not Path(out_dir_str).is_absolute() else Path(out_dir_str)
    trial_dir = Path(args.trial_dir)

    local_manifest = index_manifest_layers(load_json_file(out_dir / "manifest.json"))

    remote_manifest: Optional[Dict[str, Dict[str, Any]]] = None
    remote_ok = False
    remote_note: Optional[str] = None
    if not args.offline:
        rm_data, rm_err = fetch_remote_manifest(args.remote_manifest)
        if rm_data is not None:
            remote_manifest = index_manifest_layers(rm_data)
            remote_ok = True
        else:
            remote_note = rm_err

    r2_files: Optional[Set[str]] = None
    if args.check_r2 and not args.offline:
        r2_files, r2_err = list_r2_files(args.r2_remote, args.bucket, args.prefix)
        if r2_files is not None:
            remote_ok = True
        elif r2_err and not remote_note:
            remote_note = f"rclone: {r2_err}"

    rows = [
        inspect_region(key, cfg, out_dir, trial_dir, local_manifest, remote_manifest, r2_files)
        for key, cfg in regions.items()
    ]

    if args.filter == "todo":
        rows = [r for r in rows if r["overall"] != "uploaded"]
    elif args.filter != "all":
        rows = [r for r in rows if r["group"] == args.filter]

    if args.json:
        print(json.dumps({
            "remoteChecked": remote_ok,
            "remoteNote": remote_note,
            "regions": rows,
        }, ensure_ascii=False, indent=2))
        return 0

    use_color = sys.stdout.isatty() and os.environ.get("NO_COLOR") is None
    c = Color(use_color)
    print_status_table(rows, c, remote_ok, remote_note, r2_files is not None)

    if args.status or not sys.stdin.isatty():
        return 0

    return interactive_session(rows, regions, out_dir_str, args.bucket, args.prefix, args.dry_run, c)


if __name__ == "__main__":
    raise SystemExit(main())
