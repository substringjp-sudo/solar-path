#!/usr/bin/env python3
"""
publish-r2.py — dist/r2-geo 의 지도 자료를 R2 에 안전하게 올립니다. (기본은 점검만, 올리려면 --upload)

  python3 tools/geo/publish-r2.py                 # 무엇이 빠졌고 무엇이 어긋났는지만 봅니다
  python3 tools/geo/publish-r2.py --upload        # 빠진 파일을 올리고, 다 있는지 확인한 뒤 목록을 마지막에 올립니다
  python3 tools/geo/publish-r2.py --use kr-seoul-roads=.cache/roads-v7/kr_seoul_rdn1_z13_v7.pmtiles
                                                  # 그 층이 가리키는 파일을 바꿉니다(--upload 와 함께일 때만 실제로 씀)

멈추는 경우(아무것도 올리지 않음)
  - 굽기가 아직 도는 중(목록이 계속 바뀜)
  - 목록에 있는 파일이 맥에도 R2 에도 없음 / 파일이 잘렸거나 pmtiles 가 아님
  - 같은 이름인데 R2 와 내용이 다름: 브라우저가 1년 동안 옛 파일을 쓰므로 판 번호를 올려야 함
  - 서버 목록에 있던 층이 (--drop 으로 이름을 대지 않았는데) 사라졌거나 판 번호가 내려감(--allow-remove / --allow-downgrade 로만 통과)
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
IMMUTABLE = "public, max-age=31536000, immutable"
SHORT = "public, max-age=300"
BUILDERS = re.compile(r"tools/geo/(build-[\w-]+|upgrade-all-regions|manage-regions|fix-far-dem|carve_rivers|shape_terrain)\.py")


def rclone(*args: str, capture: bool = True) -> str:
    env = {**os.environ, "PATH": "/opt/homebrew/bin:/usr/local/bin:" + os.environ.get("PATH", "")}
    res = subprocess.run(["rclone", *args], env=env, text=True, stdout=subprocess.PIPE if capture else None,
                         stderr=subprocess.PIPE if capture else None)
    if res.returncode != 0:
        raise RuntimeError(f"rclone {args[0]} 실패: {(res.stderr or '').strip()[-400:]}")
    return res.stdout or ""


def file_of(layer: Dict[str, Any]) -> Optional[str]:
    """우리 저장소의 파일 이름. 다른 서버의 절대 주소면 None."""
    url = str(layer.get("url", ""))
    return None if re.match(r"https?://", url) else url.rsplit("/", 1)[-1]


def version_of(name: str) -> Tuple[str, Optional[int]]:
    m = re.match(r"(.+)_v(\d+)\.\w+$", name)
    return (m.group(1), int(m.group(2))) if m else (name, None)


def pmtiles_header(path: Path) -> Dict[str, Any]:
    """잘린 파일을 걸러내고 범위 · 줌을 돌려줍니다."""
    with path.open("rb") as fh:
        h = fh.read(127)
    if len(h) < 127 or h[:7] != b"PMTiles" or h[7] != 3:
        raise ValueError("pmtiles v3 파일이 아님")
    v = struct.unpack("<8Q", h[8:72])           # root · metadata · leaf · tile data 의 (시작, 길이)
    end = max(v[i] + v[i + 1] for i in range(0, 8, 2))
    if path.stat().st_size < end:
        raise ValueError(f"파일이 잘림({path.stat().st_size:,} < {end:,} 바이트)")
    box = [round(b / 1e7, 5) for b in struct.unpack("<4i", h[102:118])]
    return {"bbox": box, "minZoom": h[100], "maxZoom": h[101]}


def md5(path: Path) -> str:
    d = hashlib.md5()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 22), b""):
            d.update(chunk)
    return d.hexdigest()


def same_as_remote(path: Path, info: Dict[str, Any], remote: str) -> bool:
    if path.stat().st_size != info["Size"]:
        return False
    t = datetime.datetime.fromisoformat(re.sub(r"(\.\d{6})\d+", r"\1", info["ModTime"]).replace("Z", "+00:00"))
    if abs(t.timestamp() - path.stat().st_mtime) < 0.01:
        return True
    out = rclone("md5sum", f"{remote}/{path.name}").split()     # 시각만 다르면 내용으로 가림
    return bool(out) and out[0] == md5(path)


def running_builders() -> List[str]:
    out = subprocess.run(["ps", "-axo", "pid=,command="], text=True, stdout=subprocess.PIPE, check=True).stdout
    return [f"{l.split()[0]} {m.group(0)}" for l in out.splitlines() if (m := BUILDERS.search(l))]


def matches_only(layer_id: str, prefixes: List[str]) -> bool:
    return any(layer_id == p or layer_id.startswith(p + "-") for p in prefixes)


def merge_exact(base_layers: List[Dict[str, Any]], selected: List[Dict[str, Any]], drop: set) -> List[Dict[str, Any]]:
    """--ids: 고른 층만 바꾸거나 더하고 drop 만 뺍니다. 나머지는 서버 것 그대로(순서도)."""
    sel = {l["id"]: l for l in selected}
    out = [sel.pop(l["id"], l) for l in base_layers if l["id"] not in drop]
    return out + list(sel.values())


def merge_only_layers(base_layers: List[Dict[str, Any]], selected: List[Dict[str, Any]], prefixes: List[str]) -> List[Dict[str, Any]]:
    sel_by_id = {l["id"]: l for l in selected}
    seen: set = set()
    out: List[Dict[str, Any]] = []
    for l in base_layers:
        lid = l["id"]
        if matches_only(lid, prefixes):
            if lid in sel_by_id:
                out.append(sel_by_id[lid])
                seen.add(lid)
        else:
            out.append(l)
    for l in selected:
        if l["id"] not in seen:
            out.append(l)
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description="지도 자료를 R2 에 안전하게 올림(기본은 점검만)")
    ap.add_argument("--upload", action="store_true", help="실제로 올림")
    ap.add_argument("--only", help="지정한 접두어에 해당하는 층만 업로드 (쉼표 구분, 예: kr 또는 kr-seoul,kr-busan)")
    ap.add_argument("--ids", help="이 이름의 층만 정확히(쉼표 구분). 나머지는 서버 목록 그대로")
    ap.add_argument("--drop", default="", help="--ids 와 함께: 새 층이 대신하게 되어 서버 목록에서 뺄 층(쉼표 구분). 파일은 남습니다")
    ap.add_argument("--use", action="append", default=[], metavar="층=파일", help="그 층이 가리키는 파일을 바꿈")
    ap.add_argument("--src", type=Path, default=REPO_ROOT / "dist" / "r2-geo")
    ap.add_argument("--remote", default=f"{os.environ.get('RCLONE_REMOTE', 'r2')}:forescape-geo/geo")
    ap.add_argument("--public-url", default="https://geo.pplaner.com/geo", help="올린 뒤 확인할 주소(빈 값이면 생략)")
    ap.add_argument("--backup-dir", type=Path, default=REPO_ROOT / ".cache" / "manifest-backup")
    ap.add_argument("--allow-remove", action="store_true")
    ap.add_argument("--allow-downgrade", action="store_true")
    a = ap.parse_args()

    bad: List[str] = []
    busy = running_builders()
    if busy:
        bad.append("굽기가 도는 중 — 끝난 뒤 다시 실행: " + ", ".join(busy))

    mpath = a.src / "manifest.json"
    raw = mpath.read_bytes()
    manifest = json.loads(raw)
    layers: List[Dict[str, Any]] = manifest["layers"]
    ids = [l["id"] for l in layers]
    bad += [f"층 이름이 겹침: {i}" for i in sorted({i for i in ids if ids.count(i) > 1})]

    # 바꿔 끼울 파일
    copies: List[Tuple[Path, Path]] = []
    where: Dict[str, Path] = {}
    for spec in a.use:
        lid, _, fn = spec.partition("=")
        src = Path(fn).expanduser().resolve()
        layer = next((l for l in layers if l["id"] == lid), None)
        if layer is None or not src.is_file():
            bad.append(f"--use {spec}: " + ("목록에 없는 층" if layer is None else "파일 없음"))
            continue
        dst = a.src / src.name
        if src != dst.resolve():
            if dst.exists() and md5(dst) != md5(src):
                bad.append(f"--use {spec}: {dst.name} 이 이미 있는데 내용이 다름")
                continue
            if not dst.exists():
                copies.append((src, dst))
        try:
            layer.update(pmtiles_header(src))
        except ValueError as e:
            bad.append(f"--use {spec}: {e}")
            continue
        layer["url"] = f"./{src.name}"
        where[src.name] = src
        print(f"[바꿈] {lid} → {src.name}  범위 {layer['bbox']}  줌 {layer['minZoom']}~{layer['maxZoom']}")

    for l in layers:
        if str(l.get("url", "")).startswith("/geo/"):
            l["url"] = "./" + l["url"][len("/geo/"):]

    remote = {o["Name"]: o for o in json.loads(rclone("lsjson", a.remote, "--files-only"))}
    live_raw = rclone("cat", f"{a.remote}/manifest.json") if "manifest.json" in remote else ""
    live_manifest = json.loads(live_raw) if live_raw else {"layers": []}
    live = {l["id"]: l for l in live_manifest["layers"]}

    only_prefixes = [t.strip().rstrip("-") for t in a.only.split(",") if t.strip()] if a.only else []
    selected_layers: List[Dict[str, Any]] = []
    if only_prefixes:
        selected_layers = [l for l in layers if matches_only(l["id"], only_prefixes)]
        if not selected_layers:
            bad.append(f"--only {a.only}: 일치하는 층이 로컬 목록에 없음")
        layers = merge_only_layers(live_manifest["layers"], selected_layers, only_prefixes)
        manifest = {**live_manifest, "layers": layers}
        ids = [l["id"] for l in layers]

    exact = {t.strip() for t in (a.ids or "").split(",") if t.strip()}
    drop = {t.strip() for t in a.drop.split(",") if t.strip()}
    if drop and not exact or exact and only_prefixes:
        bad.append("--drop 은 --ids 와 함께만, --ids 와 --only 는 하나만")
    if exact:
        selected_layers = [l for l in layers if l["id"] in exact]
        if miss_ids := sorted(exact - {l["id"] for l in selected_layers}):
            bad.append("--ids: 로컬 목록에 없는 층 " + ", ".join(miss_ids))
        layers = merge_exact(live_manifest["layers"], selected_layers, drop)
        manifest = {**live_manifest, "layers": layers}
        ids = [l["id"] for l in layers]

    # 서버 목록과 비교
    gone = sorted(set(live) - set(ids) - drop)
    if gone and not a.allow_remove:
        bad.append(f"서버에 있던 층 {len(gone)}개가 새 목록에 없음: {', '.join(gone)}")
    added, changed = [], []
    for l in layers:
        old = live.get(l["id"])
        if old is None:
            added.append(l["id"])
            continue
        if old != l:
            changed.append(f"{l['id']}: {old.get('url')} → {l.get('url')}")
        (s0, v0), (s1, v1) = version_of(str(old.get("url"))), version_of(str(l.get("url")))
        if s0 == s1 and v0 is not None and v1 is not None and v1 < v0 and not a.allow_downgrade:
            bad.append(f"{l['id']}: 판 번호가 내려감 v{v0} → v{v1}")

    # 파일 비교 (--only 지정 시 선택된 층의 파일만 검사·업로드)
    check_layers = selected_layers if only_prefixes or exact else layers
    todo: List[Tuple[Path, str]] = []
    for name in sorted({f for l in check_layers if (f := file_of(l))}):
        path = where.get(name, a.src / name)
        if not path.exists():
            if name not in remote:
                bad.append(f"{name}: 맥에도 R2 에도 없음")
            continue
        if name.endswith(".pmtiles"):
            try:
                pmtiles_header(path)
            except ValueError as e:
                bad.append(f"{name}: {e}")
                continue
        if name not in remote:
            todo.append((path, IMMUTABLE if name.endswith(".pmtiles") else SHORT))
        elif not same_as_remote(path, remote[name], a.remote):
            if name.endswith(".pmtiles"):
                bad.append(f"{name}: R2 와 내용이 다름 — 덮어쓰지 말고 판 번호를 올려 새 이름으로 구울 것")
            else:
                todo.append((path, SHORT))              # .bin 은 5분 캐시라 같은 이름으로 갈아도 됨

    size = sum(p.stat().st_size for p, _ in todo)
    print(f"[목록] 새 목록 {len(layers)}층 · 서버 {len(live)}층 · 새 층 {len(added)} · 바뀐 층 {len(changed)}")
    for t in added:
        print(f"   + {t}")
    for t in changed:
        print(f"   ~ {t}")
    for t in sorted(drop & set(live)):
        print(f"   - {t}")
    print(f"[파일] 올릴 것 {len(todo)}개, {size / 1e6:,.1f} MB")
    for p, _ in todo:
        print(f"   ↑ {p.name}  {p.stat().st_size / 1e6:,.1f} MB")

    if bad:
        print(f"\n[멈춤] 문제 {len(bad)}개 — 아무것도 올리지 않았습니다.")
        for b in bad:
            print(f"   ✗ {b}")
        return 1
    if not a.upload:
        print("\n[점검 통과] 올리려면 같은 명령에 --upload 를 붙이세요.")
        return 0
    if not (todo or added or changed or gone or drop & set(live)):
        print("\n[끝] 서버가 이미 최신입니다.")
        return 0

    for src, dst in copies:
        shutil.copy2(src, dst)
    for p, cache in todo:
        print(f"\n[올림] {p.name}", flush=True)
        ctype = "application/vnd.pmtiles" if p.suffix == ".pmtiles" else "application/octet-stream"
        rclone("copyto", str(p), f"{a.remote}/{p.name}", "--s3-no-check-bucket", "--progress",
               "--header-upload", f"Content-Type: {ctype}", "--header-upload", f"Cache-Control: {cache}", capture=False)

    # 목록은 모든 파일이 제 크기로 있을 때만
    after = {o["Name"]: o["Size"] for o in json.loads(rclone("lsjson", a.remote, "--files-only"))}
    want = {f for l in check_layers if (f := file_of(l))}
    miss = sorted(want - set(after)) + [f"{p.name}(크기 다름)" for p, _ in todo if after.get(p.name) != p.stat().st_size]
    if miss:
        print("\n[멈춤] 목록은 올리지 않았습니다. R2 에 없는 파일: " + ", ".join(miss))
        return 1
    if mpath.read_bytes() != raw:
        print("\n[멈춤] 올리는 동안 목록이 바뀌었습니다. 파일은 올라갔고 목록은 그대로이니 다시 실행하세요.")
        return 1

    # --only 사용 시 업로드 도중 다른 작업이 갱신한 서버 목록을 다시 읽어 선택 층만 머지
    if (only_prefixes or exact) and "manifest.json" in after:
        live_raw = rclone("cat", f"{a.remote}/manifest.json")
        fresh_live = json.loads(live_raw)
        manifest = {**fresh_live, "layers": merge_exact(fresh_live["layers"], selected_layers, drop) if exact
                    else merge_only_layers(fresh_live["layers"], selected_layers, only_prefixes)}

    if live_raw:
        a.backup_dir.mkdir(parents=True, exist_ok=True)
        bak = a.backup_dir / f"manifest-{datetime.datetime.now():%Y%m%d-%H%M%S}.json"
        bak.write_text(live_raw, encoding="utf-8")
        print(f"\n[보관] 이전 서버 목록 → {bak}")
    text = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td) / "manifest.json"
        tmp.write_text(text, encoding="utf-8")
        rclone("copyto", str(tmp), f"{a.remote}/manifest.json", "--s3-no-check-bucket",
               "--header-upload", "Content-Type: application/json", "--header-upload", f"Cache-Control: {SHORT}")
    if rclone("cat", f"{a.remote}/manifest.json") != text:
        print("[멈춤] 올린 목록을 다시 읽으니 다릅니다. 확인이 필요합니다.")
        return 1
    if a.use:
        mpath.write_text(text, encoding="utf-8")

    fails = []
    if a.public_url:
        for name in sorted(want):
            req = urllib.request.Request(f"{a.public_url}/{name}", headers={"Range": "bytes=0-6", "User-Agent": "geo-publish"})
            try:
                with urllib.request.urlopen(req, timeout=20) as r:
                    head = r.read(7)
                if name.endswith(".pmtiles") and head != b"PMTiles":
                    fails.append(f"{name}: 내용이 이상함")
            except Exception as e:  # noqa: BLE001
                fails.append(f"{name}: {e}")
        print(f"[확인] 공개 주소에서 {len(want) - len(fails)}/{len(want)}개 읽힘")
        for f in fails:
            print(f"   ✗ {f}")
    print("[끝] 파일과 목록을 올렸습니다. 새 목록은 5분 안에 반영됩니다." if not fails else "[주의] 위 파일을 확인하세요.")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
