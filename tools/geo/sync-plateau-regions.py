#!/usr/bin/env python3
"""
sync-plateau-regions.py — 일본 PLATEAU 지역 다중 다운로드 → P3D1 PMTiles 빌드 → R2 업로드 래퍼.

기존 tools/geo/build-plateau-3d-pmtiles.py 와 tools/geo/upload-r2.sh 를 그대로 호출해
여러 일본 지자체(프리셋 이름 또는 5자리 JIS 지자체 코드)를 한 번에 처리합니다.

사용 예:
  # 1) 프리셋 목록 및 로컬 빌드 현황 확인
  python3 tools/geo/sync-plateau-regions.py --list

  # 2) 다운로드 전 메타데이터·LOD 분포·예상 용량만 확인
  python3 tools/geo/sync-plateau-regions.py --cities shinjuku,minato,yokohama --dry-run

  # 3) 실제 다운로드 + PMTiles 빌드 + manifest.json 병합
  python3 tools/geo/sync-plateau-regions.py --cities shinjuku,minato

  # 4) 빌드 후 Cloudflare R2 업로드까지 일괄 실행 (rclone 또는 wrangler 인증 필요)
  python3 tools/geo/sync-plateau-regions.py --cities osaka,kyoto --upload --clean-cache

  # 5) 프리셋에 없는 임의의 5자리 코드나 bbox 지정
  python3 tools/geo/sync-plateau-regions.py --cities 13101,13102
  python3 tools/geo/sync-plateau-regions.py --bbox 139.68,35.64,139.73,35.68 --name custom_tokyo_west
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Dict, List, Tuple

HERE = Path(__file__).resolve().parent
BUILDER = HERE / "build-plateau-3d-pmtiles.py"
UPLOADER = HERE / "upload-r2.sh"

# 검증된 주요 일본 지자체 코드 (프리셋명 -> (코드, 파일/레이어 slug, 설명))
PRESETS: Dict[str, Tuple[str, str, str]] = {
    "chiyoda": ("13101", "jp_chiyoda", "東京都 千代田区"),
    "chuo": ("13102", "jp_chuo", "東京都 中央区"),
    "minato": ("13103", "jp_minato", "東京都 港区"),
    "shinjuku": ("13104", "jp_shinjuku", "東京都 新宿区"),
    "bunkyo": ("13105", "jp_bunkyo", "東京都 文京区"),
    "taito": ("13106", "jp_taito", "東京都 台東区"),
    "shibuya": ("13113", "jp_shibuya", "東京都 渋谷区"),
    "yokohama": ("14100", "jp_yokohama", "神奈川県 横浜市"),
    "kawasaki": ("14130", "jp_kawasaki", "神奈川県 川崎市"),
    "numazu": ("22203", "jp_numazu", "静岡県 沼津市"),
    "nagoya": ("23100", "jp_nagoya", "愛知県 名古屋市"),
    "kyoto": ("26100", "jp_kyoto", "京都府 京都市"),
    "osaka": ("27100", "jp_osaka", "大阪府 大阪市"),
}

CODE_TO_PRESET = {v[0]: (k, v[1], v[2]) for k, v in PRESETS.items()}


def resolve_city(token: str) -> Tuple[str, str, str]:
    t = token.strip().lower()
    if t in PRESETS:
        return PRESETS[t]
    if t in CODE_TO_PRESET:
        _, slug, label = CODE_TO_PRESET[t]
        return (t, slug, label)
    if t.isdigit() and len(t) == 5:
        return (t, f"jp_{t}", f"지자체 코드 {t}")
    raise SystemExit(f"알 수 없는 지역 이름/코드입니다: {token} (--list 로 프리셋 확인)")


def has_built_pmtiles(out_dir: Path, prefix: str) -> List[Path]:
    return sorted(out_dir.glob(f"{prefix}_bldg3d_lod*_v1.pmtiles"))


def list_status(out_dir: Path) -> None:
    print("사용 가능한 프리셋 (--cities):")
    for name, (code, prefix, label) in PRESETS.items():
        built = has_built_pmtiles(out_dir, prefix)
        if built:
            sizes = ", ".join(f"{p.name} ({p.stat().st_size / (1024 * 1024):.1f} MB)" for p in built)
            status = f"[로컬 있음: {sizes}]"
        else:
            status = "[미빌드]"
        print(f"  {name:<10} {code}  {label:<12} {status}")


def run_cmd(cmd: List[str]) -> int:
    print(f"[sync-plateau] $ {' '.join(cmd)}", flush=True)
    return subprocess.run(cmd, check=False).returncode


def main() -> int:
    ap = argparse.ArgumentParser(description="일본 PLATEAU 다중 지역 다운로드 · P3D1 빌드 · R2 업로드")
    ap.add_argument("--list", action="store_true", help="프리셋 목록과 로컬 PMTiles 빌드 상태 출력")
    ap.add_argument("--cities", type=str, default=None, help="콤마로 구분된 프리셋명 또는 5자리 코드 (예: shinjuku,minato,13101)")
    ap.add_argument("--bbox", type=str, default=None, help="임의 좌표 범위 minLon,minLat,maxLon,maxLat")
    ap.add_argument("--name", type=str, default="jp_custom_bbox", help="--bbox 모드에서 사용할 파일 접두사")
    ap.add_argument("--out", type=Path, default=Path("dist/r2-geo"), help="출력 디렉토리 (기본 dist/r2-geo)")
    ap.add_argument("--cache-dir", type=Path, default=Path(".cache/plateau"), help="CityGML 캐시 디렉토리")
    ap.add_argument("--min-api-lod", type=int, default=2, help="다운로드 최소 maxLod (기본 2)")
    ap.add_argument("--max-api-files", type=int, default=None, help="지역당 최대 다운로드 메시 수 (샘플 테스트용)")
    ap.add_argument("--select-mode", choices=("smart", "all", "landmarks-only"), default="smart")
    ap.add_argument("--dry-run", action="store_true", help="다운로드 없이 API 메타데이터(LOD 분포·용량)만 확인")
    ap.add_argument("--skip-existing", action="store_true", help="이미 빌드된 지역 .pmtiles 가 있으면 건너뜀")
    ap.add_argument("--clean-cache", action="store_true", help="빌드 성공 후 해당 지역 CityGML 캐시 삭제")
    ap.add_argument("--upload", action="store_true", help="빌드 완료 후 tools/geo/upload-r2.sh 실행")
    ap.add_argument("--bucket", type=str, default="forescape-geo", help="R2 버킷 이름 (기본 forescape-geo)")
    ap.add_argument("--r2-prefix", type=str, default="geo", help="R2 키 접두사 (기본 geo)")
    args = ap.parse_args()

    if args.list:
        list_status(args.out)
        return 0

    if not BUILDER.exists():
        raise SystemExit(f"빌더를 찾을 수 없습니다: {BUILDER}")

    jobs: List[Tuple[str, str, str, bool]] = []  # (arg_val, prefix, label, is_bbox)
    if args.cities:
        for tok in args.cities.split(","):
            if not tok.strip():
                continue
            code, prefix, label = resolve_city(tok)
            jobs.append((code, prefix, label, False))
    elif args.bbox:
        slug = args.name.strip().lower().replace("-", "_")
        jobs.append((args.bbox.strip(), slug, f"bbox:{args.bbox.strip()}", True))
    else:
        ap.error("--cities, --bbox, 또는 --list 중 하나를 지정하세요.")

    built_any = False
    for arg_val, prefix, label, is_bbox in jobs:
        layer_prefix = prefix.replace("_", "-")
        if args.skip_existing and not args.dry_run and has_built_pmtiles(args.out, prefix):
            print(f"[sync-plateau] skip {label} ({prefix}): 이미 빌드된 PMTiles 존재")
            continue

        cmd = [
            sys.executable,
            str(BUILDER),
            "--plateau-bbox" if is_bbox else "--plateau-city",
            arg_val,
            "--cache-dir",
            str(args.cache_dir),
            "--min-api-lod",
            str(args.min_api_lod),
            "--out",
            str(args.out),
            "--prefix",
            prefix,
            "--layer-prefix",
            layer_prefix,
            "--select-mode",
            args.select_mode,
        ]
        if args.max_api_files is not None:
            cmd.extend(["--max-api-files", str(args.max_api_files)])
        if args.dry_run:
            cmd.append("--dry-run-api")

        print(f"\n[sync-plateau] === {label} ({prefix}) ===")
        rc = run_cmd(cmd)
        if rc != 0:
            raise SystemExit(f"[sync-plateau] 실패 ({label}, exit={rc})")
        built_any = True

        if args.clean_cache and not args.dry_run and not is_bbox:
            for d in args.cache_dir.glob(f"{arg_val}_*"):
                if d.is_dir():
                    shutil.rmtree(d)
                    print(f"[sync-plateau] 캐시 삭제: {d}")

    if args.dry_run:
        print("\n[sync-plateau] dry-run 완료 (다운로드/빌드/업로드 안 함)")
        return 0

    if args.upload:
        if not UPLOADER.exists():
            raise SystemExit(f"업로드 스크립트를 찾을 수 없습니다: {UPLOADER}")
        if not built_any and not args.out.exists():
            print("[sync-plateau] 업로드할 산출물이 없습니다.")
            return 0
        print(f"\n[sync-plateau] === Cloudflare R2 업로드 ({args.bucket}/{args.r2_prefix}) ===")
        rc = run_cmd(["bash", str(UPLOADER), args.bucket, args.r2_prefix, str(args.out)])
        if rc != 0:
            raise SystemExit(f"[sync-plateau] R2 업로드 실패 (exit={rc})")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
