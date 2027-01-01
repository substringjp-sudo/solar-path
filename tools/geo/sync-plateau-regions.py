#!/usr/bin/env python3
"""
sync-plateau-regions.py — 일본 PLATEAU 지역 다중 다운로드 → P3D1 PMTiles 빌드 → R2 업로드 래퍼.

단계별 실행을 지원합니다:
  1) 일본 주요 도시·핵심 구: --tier major / --tier tokyo23 / --cities ...
  2) PLATEAU 전체 보유 지자체(LOD>=2 자동 선별 + 중단 후 재개): --all-plateau

사용 예:
  # 1) 프리셋 및 로컬 빌드 현황 확인
  python3 tools/geo/sync-plateau-regions.py --list

  # 2) 주요 도시 dry-run (메시 수·LOD 분포·용량만 조회)
  python3 tools/geo/sync-plateau-regions.py --tier major --dry-run

  # 3) 도쿄 23구 전체 빌드 (로컬 캐시 자동 정리)
  python3 tools/geo/sync-plateau-regions.py --tier tokyo23 --skip-existing --clean-cache

  # 4) PLATEAU 보유 전체 지자체 목록·개수 확인 (다운로드 없음)
  python3 tools/geo/sync-plateau-regions.py --all-plateau --list-catalog

  # 5) 특정 도도부현부터 10개씩 배치 빌드 + 도시별 즉시 R2 업로드 + 캐시 정리
  python3 tools/geo/sync-plateau-regions.py --all-plateau --pref 13,14,27 --limit 10 \
    --skip-existing --clean-cache --upload-each
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path
from typing import Dict, List, Optional, Tuple

HERE = Path(__file__).resolve().parent
BUILDER = HERE / "build-plateau-3d-pmtiles.py"
UPLOADER = HERE / "upload-r2.sh"


def _load_builder_api_base() -> str:
    spec = importlib.util.spec_from_file_location("plateau_builder", BUILDER)
    if spec is None or spec.loader is None:
        raise SystemExit(f"빌더를 로드할 수 없습니다: {BUILDER}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["plateau_builder"] = mod
    spec.loader.exec_module(mod)
    return str(getattr(mod, "PLATEAU_API_BASE"))


# 검증된 주요 일본 지자체 코드 (프리셋명 -> (코드, 파일/레이어 slug, 설명))
PRESETS: Dict[str, Tuple[str, str, str]] = {
    # 도쿄 23구
    "chiyoda": ("13101", "jp_chiyoda", "東京都 千代田区"),
    "chuo": ("13102", "jp_chuo", "東京都 中央区"),
    "minato": ("13103", "jp_minato", "東京都 港区"),
    "shinjuku": ("13104", "jp_shinjuku", "東京都 新宿区"),
    "bunkyo": ("13105", "jp_bunkyo", "東京都 文京区"),
    "taito": ("13106", "jp_taito", "東京都 台東区"),
    "sumida": ("13107", "jp_sumida", "東京都 墨田区"),
    "koto": ("13108", "jp_koto", "東京都 江東区"),
    "shinagawa": ("13109", "jp_shinagawa", "東京都 品川区"),
    "meguro": ("13110", "jp_meguro", "東京都 目黒区"),
    "ota": ("13111", "jp_ota", "東京都 大田区"),
    "setagaya": ("13112", "jp_setagaya", "東京都 世田谷区"),
    "shibuya": ("13113", "jp_shibuya", "東京都 渋谷区"),
    "nakano": ("13114", "jp_nakano", "東京都 中野区"),
    "suginami": ("13115", "jp_suginami", "東京都 杉並区"),
    "toshima": ("13116", "jp_toshima", "東京都 豊島区"),
    "kita": ("13117", "jp_kita", "東京都 北区"),
    "arakawa": ("13118", "jp_arakawa", "東京都 荒川区"),
    "itabashi": ("13119", "jp_itabashi", "東京都 板橋区"),
    "nerima": ("13120", "jp_nerima", "東京都 練馬区"),
    "adachi": ("13121", "jp_adachi", "東京都 足立区"),
    "katsushika": ("13122", "jp_katsushika", "東京都 葛飾区"),
    "edogawa": ("13123", "jp_edogawa", "東京都 江戸川区"),
    # 정령지정도시 · 주요 거점 도시
    "sapporo": ("01100", "jp_sapporo", "北海道 札幌市"),
    "sendai": ("04100", "jp_sendai", "宮城県 仙台市"),
    "saitama": ("11100", "jp_saitama", "埼玉県 さいたま市"),
    "chiba": ("12100", "jp_chiba", "千葉県 千葉市"),
    "yokohama": ("14100", "jp_yokohama", "神奈川県 横浜市"),
    "kawasaki": ("14130", "jp_kawasaki", "神奈川県 川崎市"),
    "niigata": ("15100", "jp_niigata", "新潟県 新潟市"),
    "kanazawa": ("17201", "jp_kanazawa", "石川県 金沢市"),
    "shizuoka": ("22100", "jp_shizuoka", "静岡県 静岡市"),
    "hamamatsu": ("22130", "jp_hamamatsu", "静岡県 浜松市"),
    "numazu": ("22203", "jp_numazu", "静岡県 沼津市"),
    "nagoya": ("23100", "jp_nagoya", "愛知県 名古屋市"),
    "kyoto": ("26100", "jp_kyoto", "京都府 京都市"),
    "osaka": ("27100", "jp_osaka", "大阪府 大阪市"),
    "kobe": ("28100", "jp_kobe", "兵庫県 神戸市"),
    "okayama": ("33100", "jp_okayama", "岡山県 岡山市"),
    "hiroshima": ("34100", "jp_hiroshima", "広島県 広島市"),
    "kitakyushu": ("40100", "jp_kitakyushu", "福岡県 北九州市"),
    "fukuoka": ("40130", "jp_fukuoka", "福岡県 福岡市"),
    "kumamoto": ("43100", "jp_kumamoto", "熊本県 熊本市"),
    "naha": ("47201", "jp_naha", "沖縄県 那覇市"),
}

TIERS: Dict[str, List[str]] = {
    "tokyo-core": ["shibuya", "shinjuku", "minato", "chiyoda", "chuo", "toshima", "taito", "bunkyo", "koto", "shinagawa"],
    "tokyo23": [k for k, (code, _, _) in PRESETS.items() if code.startswith("131")],
    "major": [
        "shibuya", "shinjuku", "minato", "chiyoda", "chuo", "toshima", "taito", "sumida", "koto", "shinagawa",
        "yokohama", "kawasaki", "saitama", "chiba",
        "sapporo", "sendai", "nagoya", "kyoto", "osaka",
        "hiroshima", "fukuoka", "naha",
    ],
    "major-plus": [k for k in PRESETS.keys() if k != "kobe" and (not k.startswith("131") or k in ("shibuya", "shinjuku", "minato", "chiyoda", "chuo", "toshima", "taito", "sumida", "koto", "shinagawa"))],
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
    """지금 굽는 판(BAKE_VERSION)의 파일만. 옛 판만 있으면 다시 굽습니다."""
    m = re.search(r"^BAKE_VERSION = (\d+)", BUILDER.read_text(encoding="utf-8"), re.M)
    if not m:
        raise SystemExit(f"판 번호(BAKE_VERSION)가 없습니다: {BUILDER}")
    return sorted(out_dir.glob(f"{prefix}_bldg3d_lod*_v{m.group(1)}.pmtiles"))


def load_state(state_path: Path) -> Dict[str, Dict[str, object]]:
    if not state_path.exists():
        return {}
    try:
        data = json.loads(state_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_state(state_path: Path, state: Dict[str, Dict[str, object]]) -> None:
    state_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = state_path.with_suffix(state_path.suffix + ".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(state_path)


def fetch_plateau_catalog(pref_filter: Optional[set[str]] = None) -> List[Tuple[str, str, str]]:
    """PLATEAU 공식 데이터 카탈로그(/datacatalog/plateau-datasets)에서 전체 지자체 코드를 조회합니다."""
    api_base = _load_builder_api_base().rstrip("/")
    catalog_url = api_base.rsplit("/", 1)[0] + "/plateau-datasets"
    req = urllib.request.Request(catalog_url, headers={"User-Agent": "ForeScape-PLATEAU-Builder/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    raw_items = data.get("citygml") or data.get("datasets") or []
    by_code: Dict[str, Tuple[str, str]] = {}
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        code = str(item.get("city_code") or "").strip()
        if not (code.isdigit() and len(code) == 5):
            continue
        pref_code = str(item.get("pref_code") or code[:2]).zfill(2)
        if pref_filter and pref_code not in pref_filter:
            continue
        pref = str(item.get("pref") or "").strip()
        city = str(item.get("city") or "").strip()
        label = f"{pref} {city}".strip() or f"지자체 코드 {code}"
        if code not in by_code:
            by_code[code] = (pref_code, label)

    jobs: List[Tuple[str, str, str]] = []
    for code in sorted(by_code.keys(), key=lambda c: (by_code[c][0], c)):
        if code in CODE_TO_PRESET:
            _, slug, label = CODE_TO_PRESET[code]
            jobs.append((code, slug, label))
        else:
            jobs.append((code, f"jp_{code}", by_code[code][1]))
    return jobs


def list_status(out_dir: Path) -> None:
    print("사용 가능한 티어 (--tier):")
    for tname, members in TIERS.items():
        print(f"  {tname:<12} ({len(members)}개): {', '.join(members)}")
    print("\n사용 가능한 프리셋 (--cities):")
    for name, (code, prefix, label) in PRESETS.items():
        built = has_built_pmtiles(out_dir, prefix)
        if built:
            sizes = ", ".join(f"{p.name} ({p.stat().st_size / (1024 * 1024):.1f} MB)" for p in built)
            status = f"[로컬 있음: {sizes}]"
        else:
            status = "[미빌드]"
        print(f"  {name:<12} {code}  {label:<14} {status}")


def run_cmd(cmd: List[str]) -> int:
    print(f"[sync-plateau] $ {' '.join(cmd)}", flush=True)
    return subprocess.run(cmd, check=False).returncode


def upload_city_files(bucket: str, r2_prefix: str, out_dir: Path, prefix: str) -> int:
    """방금 빌드된 특정 지역의 PMTiles와 정규화된 manifest.json만 R2에 업로드합니다."""
    files = has_built_pmtiles(out_dir, prefix)
    if not files:
        return 0
    has_rclone = shutil.which("rclone") is not None
    for p in files:
        key = f"{r2_prefix}/{p.name}"
        if has_rclone:
            rc = run_cmd([
                "rclone", "copyto", str(p), f"r2:{bucket}/{key}",
                "--s3-no-check-bucket",
                "--header-upload", "Content-Type: application/vnd.pmtiles",
                "--header-upload", "Cache-Control: public, max-age=31536000, immutable",
            ])
        else:
            rc = run_cmd([
                "wrangler", "r2", "object", "put", f"{bucket}/{key}",
                "--file", str(p), "--remote",
                "--content-type", "application/vnd.pmtiles",
                "--cache-control", "public, max-age=31536000, immutable",
            ])
        if rc != 0:
            return rc

    manifest = out_dir / "manifest.json"
    if manifest.exists():
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as tf:
            data = json.loads(manifest.read_text(encoding="utf-8"))
            for layer in data.get("layers", []):
                url = layer.get("url", "")
                if url.startswith("/geo/"):
                    layer["url"] = "./" + url[len("/geo/"):]
            json.dump(data, tf, ensure_ascii=False, indent=2)
            tf.write("\n")
            tmp_manifest = Path(tf.name)
        try:
            key = f"{r2_prefix}/manifest.json"
            if has_rclone:
                rc = run_cmd([
                    "rclone", "copyto", str(tmp_manifest), f"r2:{bucket}/{key}",
                    "--s3-no-check-bucket",
                    "--header-upload", "Content-Type: application/json",
                    "--header-upload", "Cache-Control: public, max-age=300",
                ])
            else:
                rc = run_cmd([
                    "wrangler", "r2", "object", "put", f"{bucket}/{key}",
                    "--file", str(tmp_manifest), "--remote",
                    "--content-type", "application/json",
                    "--cache-control", "public, max-age=300",
                ])
            if rc != 0:
                return rc
        finally:
            tmp_manifest.unlink(missing_ok=True)
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="일본 PLATEAU 다중 지역/전국 다운로드 · P3D1 빌드 · R2 업로드")
    ap.add_argument("--list", action="store_true", help="티어/프리셋 목록과 로컬 PMTiles 빌드 상태 출력")
    ap.add_argument("--tier", choices=tuple(TIERS.keys()), default=None, help="사전 정의 지역 묶음 실행")
    ap.add_argument("--cities", type=str, default=None, help="콤마로 구분된 프리셋명 또는 5자리 코드 (예: shinjuku,minato,13101)")
    ap.add_argument("--all-plateau", action="store_true", help="PLATEAU 공식 카탈로그의 전체 지자체 대상")
    ap.add_argument("--list-catalog", action="store_true", help="--all-plateau 조회 결과 목록만 출력하고 종료")
    ap.add_argument("--pref", type=str, default=None, help="2자리 도도부현 코드 필터 (예: 13,14,27)")
    ap.add_argument("--limit", type=int, default=None, help="이번 실행에서 처리할 최대 지역 수")
    ap.add_argument("--bbox", type=str, default=None, help="임의 좌표 범위 minLon,minLat,maxLon,maxLat")
    ap.add_argument("--name", type=str, default="jp_custom_bbox", help="--bbox 모드에서 사용할 파일 접두사")
    ap.add_argument("--out", type=Path, default=Path("dist/r2-geo"), help="출력 디렉토리 (기본 dist/r2-geo)")
    ap.add_argument("--cache-dir", type=Path, default=Path(".cache/plateau"), help="CityGML 캐시 디렉토리")
    ap.add_argument("--state-file", type=Path, default=Path(".cache/plateau/sync_state.json"), help="전국 배치 재개용 상태 JSON")
    ap.add_argument("--min-api-lod", type=int, default=2, help="다운로드 최소 maxLod (기본 2)")
    ap.add_argument("--max-api-files", type=int, default=None, help="지역당 최대 다운로드 메시 수 (샘플 테스트용)")
    ap.add_argument("--select-mode", choices=("smart", "all", "landmarks-only"), default="smart")
    ap.add_argument("--dry-run", action="store_true", help="다운로드 없이 API 메타데이터(LOD 분포·용량)만 확인")
    ap.add_argument("--skip-existing", action="store_true", help="이미 빌드됐거나 state에 완료/no_lod2로 기록된 지역은 건너뜀")
    ap.add_argument("--clean-cache", action="store_true", help="빌드 성공 후 해당 지역 CityGML 캐시 삭제")
    ap.add_argument("--upload", action="store_true", help="전체 빌드 완료 후 tools/geo/upload-r2.sh 실행")
    ap.add_argument("--upload-each", action="store_true", help="지역 빌드 완료 때마다 해당 지역 파일과 manifest.json만 즉시 R2 업로드")
    ap.add_argument("--bucket", type=str, default="forescape-geo", help="R2 버킷 이름 (기본 forescape-geo)")
    ap.add_argument("--r2-prefix", type=str, default="geo", help="R2 키 접두사 (기본 geo)")
    args = ap.parse_args()

    if args.list:
        list_status(args.out)
        return 0

    if not BUILDER.exists():
        raise SystemExit(f"빌더를 찾을 수 없습니다: {BUILDER}")

    jobs: List[Tuple[str, str, str, bool]] = []  # (arg_val, prefix, label, is_bbox)
    if args.all_plateau:
        pref_filter = None
        if args.pref:
            pref_filter = {p.strip().zfill(2) for p in args.pref.split(",") if p.strip()}
        catalog_jobs = fetch_plateau_catalog(pref_filter=pref_filter)
        if args.list_catalog:
            print(f"PLATEAU 카탈로그 조회 결과: 총 {len(catalog_jobs)}개 지자체")
            for code, slug, label in catalog_jobs:
                print(f"  {code}  {slug:<14} {label}")
            return 0
        for code, slug, label in catalog_jobs:
            jobs.append((code, slug, label, False))
    elif args.tier:
        for tok in TIERS[args.tier]:
            code, prefix, label = resolve_city(tok)
            jobs.append((code, prefix, label, False))
    elif args.cities:
        for tok in args.cities.split(","):
            if not tok.strip():
                continue
            code, prefix, label = resolve_city(tok)
            jobs.append((code, prefix, label, False))
    elif args.bbox:
        slug = args.name.strip().lower().replace("-", "_")
        jobs.append((args.bbox.strip(), slug, f"bbox:{args.bbox.strip()}", True))
    else:
        ap.error("--tier, --cities, --all-plateau, --bbox, 또는 --list 중 하나를 지정하세요.")

    state = load_state(args.state_file)
    processed = 0
    built_any = False
    ok_count = 0
    skip_count = 0
    no_lod2_count = 0
    fail_count = 0

    for arg_val, prefix, label, is_bbox in jobs:
        if args.limit is not None and processed >= args.limit:
            print(f"\n[sync-plateau] --limit {args.limit} 도달로 배치 중단 (다음 실행 시 이어서 진행)")
            break

        layer_prefix = prefix.replace("_", "-")
        prev_status = (state.get(arg_val) or {}).get("status") if not is_bbox else None
        if args.skip_existing and not args.dry_run:
            if has_built_pmtiles(args.out, prefix) or prev_status in ("done", "no_lod2"):
                skip_count += 1
                print(f"[sync-plateau] skip {label} ({prefix}): 상태={prev_status or 'local_exists'}")
                continue

        processed += 1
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

        print(f"\n[sync-plateau] === [{processed}] {label} ({prefix}) ===")
        rc = run_cmd(cmd)
        if rc != 0:
            if not is_bbox and args.all_plateau:
                # 전국 배치에서는 개별 지자체 LOD2 미보유/오류로 전체가 멈추지 않게 기록 후 계속 진행
                fail_count += 1
                state[arg_val] = {"status": "failed", "label": label, "prefix": prefix, "exit": rc}
                save_state(args.state_file, state)
                print(f"[sync-plateau] WARN: 실패 기록 후 계속 ({label}, exit={rc})")
                continue
            raise SystemExit(f"[sync-plateau] 실패 ({label}, exit={rc})")

        if args.dry_run:
            continue

        built_files = has_built_pmtiles(args.out, prefix)
        if not built_files:
            no_lod2_count += 1
            if not is_bbox:
                state[arg_val] = {"status": "no_lod2", "label": label, "prefix": prefix}
                save_state(args.state_file, state)
            print(f"[sync-plateau] LOD>={args.min_api_lod} 결과 없음(건너뜀): {label}")
            continue

        built_any = True
        ok_count += 1

        if args.upload_each:
            print(f"[sync-plateau] 즉시 R2 업로드: {label}")
            urc = upload_city_files(args.bucket, args.r2_prefix, args.out, prefix)
            if urc != 0:
                state[arg_val] = {"status": "upload_failed", "label": label, "prefix": prefix}
                save_state(args.state_file, state)
                raise SystemExit(f"[sync-plateau] R2 업로드 실패 ({label}, exit={urc})")

        if not is_bbox:
            state[arg_val] = {
                "status": "done",
                "label": label,
                "prefix": prefix,
                "files": [p.name for p in built_files],
            }
            save_state(args.state_file, state)

        if args.clean_cache and not is_bbox:
            for d in args.cache_dir.glob(f"{arg_val}_*"):
                if d.is_dir():
                    shutil.rmtree(d)
                    print(f"[sync-plateau] 캐시 삭제: {d}")

    if args.dry_run:
        print("\n[sync-plateau] dry-run 완료 (다운로드/빌드/업로드 안 함)")
        return 0

    print(
        f"\n[sync-plateau] 요약: 성공={ok_count}, 건너뜀={skip_count}, "
        f"LOD2없음={no_lod2_count}, 실패={fail_count} (상태파일={args.state_file})"
    )

    if args.upload and not args.upload_each:
        if not UPLOADER.exists():
            raise SystemExit(f"업로드 스크립트를 찾을 수 없습니다: {UPLOADER}")
        if not built_any and not args.out.exists():
            print("[sync-plateau] 업로드할 산출물이 없습니다.")
            return 0
        print(f"\n[sync-plateau] === Cloudflare R2 전체 업로드 ({args.bucket}/{args.r2_prefix}) ===")
        rc = run_cmd(["bash", str(UPLOADER), args.bucket, args.r2_prefix, str(args.out)])
        if rc != 0:
            raise SystemExit(f"[sync-plateau] R2 업로드 실패 (exit={rc})")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
