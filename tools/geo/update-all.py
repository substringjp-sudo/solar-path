#!/usr/bin/env python3
"""
update-all.py — 한국 · 일본 지도 자료(건물 · 도로 · 수계 · 지형 · 철도 · 교량)를 한 번에 갱신합니다.

  python3 tools/geo/update-all.py --dry-run          # 무엇을 할지만 봅니다
  python3 tools/geo/update-all.py                    # 굽기(올리지 않음). 멈추면 같은 명령으로 이어서
  python3 tools/geo/update-all.py --only kr-seoul    # 한 곳만
  python3 tools/geo/update-all.py --only kr-cities --steps roads,terrain
  python3 tools/geo/update-all.py --upload           # 다 구운 뒤 publish-r2.py 로 올림

동작
  - 한 번에 한 단계만, 낮은 우선순위(nice)로 돕니다. 단계마다 새 프로세스라 메모리가 돌아옵니다.
  - 단계 앞: 메모리가 빌 때까지 기다리고, 디스크가 모자라면 다시 만들 수 있는 것부터 지웁니다.
  - 단계 중: 메모리가 바닥나면 그 단계를 멈추고 일꾼 1개로 한 번 더 합니다.
  - 임시 폴더에 구운 뒤 판 번호를 올려 dist/r2-geo 로 옮깁니다(R2 는 같은 이름을 1년 캐시).
  - 끝낸 단계는 --max-age 일(기본 7) 동안 건너뜁니다.
"""
from __future__ import annotations

import argparse
import datetime
import importlib.util
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

GEO = Path(__file__).resolve().parent
ROOT = GEO.parent.parent
CACHE = ROOT / ".cache"
WORK = CACHE / "update"
LIVE_URL = "https://geo.pplaner.com/geo/manifest.json"
REMOTE = f"{os.environ.get('RCLONE_REMOTE', 'r2')}:forescape-geo/geo"
ENV_PATH = ":".join([str(Path.home() / ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", os.environ.get("PATH", "")])

REGIONS = json.loads((GEO / "regions.json").read_text(encoding="utf-8"))["regions"]
KR_CITIES = [k for k in REGIONS if k.startswith("kr-")]
JP_AREAS = ["jp-kanto", "jp-kansai", "jp-chubu", "jp-kyushu"]          # 기본. 나머지 권역은 --only 로
# 일본은 권역 통째의 도로망 · 지형 다듬기가 메모리에 안 들어가 도시 범위로 나눕니다
JP_CITIES = {
    "jp-tokyo": ("jp-kanto", [139.55, 35.53, 139.95, 35.82]),
    "jp-yokohama": ("jp-kanto", [139.50, 35.35, 139.75, 35.55]),
    "jp-osaka": ("jp-kansai", [135.35, 34.55, 135.65, 34.80]),
    "jp-kyoto": ("jp-kansai", [135.65, 34.92, 135.85, 35.10]),
    "jp-nagoya": ("jp-chubu", [136.80, 35.05, 137.05, 35.25]),
    "jp-fukuoka": ("jp-kyushu", [130.25, 33.52, 130.50, 33.70]),
}
BIG = ("kr", "jp-kanto", "jp-chubu", "jp-kansai", "jp-kyushu")
# 단계를 시작할 때 비어 있어야 하는 디스크(GB). 어림값입니다.
NEED_GB = {"pbf": 3, "overture": 12, "mvt": 8, "mvt:big": 18, "dem": 8, "dem:big": 14,
           "far1": 2, "far2": 1, "signals": 2, "roads": 4, "terrain": 4, "plateau": 8}


def log(msg: str) -> None:
    line = f"[{datetime.datetime.now():%m-%d %H:%M:%S}] {msg}"
    print(line, flush=True)
    WORK.mkdir(parents=True, exist_ok=True)
    with (WORK / "update.log").open("a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def free_gb() -> float:
    return shutil.disk_usage(ROOT).free / 1e9


def mem_free_pct() -> int:
    """macOS 의 남은 메모리 비율. 다른 OS 면 100(감시 안 함)."""
    try:
        out = subprocess.run(["memory_pressure", "-Q"], capture_output=True, text=True, timeout=20).stdout
        m = re.search(r"free percentage:\s*(\d+)%", out)
        return int(m.group(1)) if m else 100
    except (OSError, subprocess.TimeoutExpired):
        return 100


def wait_memory(min_pct: int, limit_s: int = 1800) -> None:
    t0 = time.time()
    while (p := mem_free_pct()) < min_pct:
        if time.time() - t0 > limit_s:
            log(f"메모리 여유 {p}% 그대로 — 진행합니다")
            return
        log(f"메모리 여유 {p}% < {min_pct}% — 60초 기다림(다른 앱을 닫으면 빨라집니다)")
        time.sleep(60)


class OutOfMemory(RuntimeError):
    pass


def run(cmd: list, workers: int) -> None:
    log("$ " + " ".join(str(c) for c in cmd))
    tmp = WORK / "tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    env = {**os.environ, "PATH": ENV_PATH, "TMPDIR": str(tmp), "TIPPECANOE_MAX_THREADS": str(workers),
           "OMP_NUM_THREADS": str(workers), "OPENBLAS_NUM_THREADS": str(workers), "PYTHONUNBUFFERED": "1"}
    proc = subprocess.Popen(["nice", "-n", "10", *map(str, cmd)], cwd=ROOT, env=env, start_new_session=True)
    low = 0
    try:
        while True:
            try:
                code = proc.wait(timeout=10)
                break
            except subprocess.TimeoutExpired:
                low = low + 1 if mem_free_pct() <= 5 else 0
                if low >= 12:                       # 2분 내내 바닥
                    raise OutOfMemory("메모리가 바닥나 멈춤")
                if free_gb() < 1.5:
                    raise RuntimeError("디스크가 바닥나 멈춤")
    except BaseException:
        if proc.poll() is None:                     # 손자 프로세스(tippecanoe 등)까지
            os.killpg(proc.pid, signal.SIGTERM)
            try:
                proc.wait(timeout=30)
            except subprocess.TimeoutExpired:
                os.killpg(proc.pid, signal.SIGKILL)
        raise
    if code != 0:
        raise RuntimeError(f"종료 코드 {code}")


# ─────────────────────────── 목록 · 판 번호 ───────────────────────────
def read_manifest(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"schemaVersion": 1, "layers": []}


def write_manifest(path: Path, m: dict) -> None:
    m["updatedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(m, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def version(url: str) -> int:
    m = re.search(r"_v(\d+)\.\w+$", url)
    return int(m.group(1)) if m else 0


def sync_live(dist: Path) -> dict:
    """로컬 목록이 서버보다 뒤처진 채 올리면 판이 되돌아갑니다. 서버가 더 새것인 층은 서버 것을 따릅니다."""
    req = urllib.request.Request(LIVE_URL, headers={"User-Agent": "geo-update"})
    with urllib.request.urlopen(req, timeout=30) as r:
        live = json.load(r)
    path = dist / "manifest.json"
    local = read_manifest(path)
    by_id = {l["id"]: l for l in local["layers"]}
    stale = 0
    for l in live["layers"]:
        cur = by_id.get(l["id"])
        if cur is None or version(cur["url"]) < version(l["url"]):
            by_id[l["id"]] = l
            stale += 1
    if stale:
        if path.exists():
            backup = CACHE / "manifest-backup" / f"local-{datetime.datetime.now():%Y%m%d-%H%M%S}.json"
            backup.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, backup)
        local["layers"] = list(by_id.values())
        write_manifest(path, local)
        log(f"서버 목록에 맞춰 로컬 {stale}층 갱신")
    return live


def adopt(stage: Path, dist: Path, live: dict) -> None:
    """stage 에 구운 층을 판 번호를 올려 dist 로 옮기고 목록에 반영합니다."""
    m = read_manifest(dist / "manifest.json")
    built = read_manifest(stage / "manifest.json")["layers"]
    if not built:
        raise RuntimeError("구운 결과가 목록에 없음")
    # R2 버킷에 남아 있는 이전 파일명까지 포함해 판 번호 충돌 방지
    remote_names = list(remote_sizes())
    for layer in built:
        name = layer["url"].rsplit("/", 1)[-1]
        stem, ext = re.match(r"(.+?)(?:_v\d+)?(\.\w+)$", name).groups()
        pat = re.compile(re.escape(stem) + r"_v(\d+)" + re.escape(ext) + "$")
        names = [p.name for p in dist.iterdir()] + [l["url"].rsplit("/", 1)[-1] for l in m["layers"] + live["layers"]] + remote_names
        ver = 1 + max([int(x.group(1)) for n in names if (x := pat.match(n))], default=0)
        new = f"{stem}_v{ver}{ext}"
        shutil.move(stage / name, dist / new)
        layer["url"] = f"./{new}"
        m["layers"] = [l for l in m["layers"] if l["id"] != layer["id"]] + [layer]
        log(f"목록: {layer['id']} → {new} ({(dist / new).stat().st_size / 1e6:,.1f} MB)")
    write_manifest(dist / "manifest.json", m)


def layer_file(dist: Path, layer_id: str) -> Path | None:
    """목록에 있는 층의 파일. 로컬에 없으면(GitHub Actions 처럼 새 기계) 서버에서 받습니다."""
    for l in read_manifest(dist / "manifest.json")["layers"]:
        if l["id"] == layer_id:
            p = dist / l["url"].rsplit("/", 1)[-1]
            if not p.exists():
                part = p.with_suffix(".part")
                url = LIVE_URL.rsplit("/", 1)[0] + "/" + p.name
                log(f"로컬에 없어 서버에서 받음: {p.name}")
                if subprocess.run(["curl", "-sSL", "--fail", "--retry", "5", "-o", str(part), url]).returncode:
                    part.unlink(missing_ok=True)
                    return None
                part.replace(p)
            return p
    return None


# ─────────────────────────── 디스크 관리 ───────────────────────────
def du(path: Path) -> float:
    if path.is_file():
        return path.stat().st_size / 1e9
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file()) / 1e9


def remove(path: Path, why: str) -> None:
    if not path.exists():
        return
    size = du(path)
    shutil.rmtree(path) if path.is_dir() else path.unlink()
    log(f"정리: {path} {size:.2f} GB ({why})")


def remote_sizes() -> dict:
    """R2 저장소의 파일명 → 바이트 크기 맵. 실패하면 빈 딕셔너리."""
    try:
        out = subprocess.run(["rclone", "lsjson", REMOTE, "--files-only"], env={**os.environ, "PATH": ENV_PATH},
                             capture_output=True, text=True, timeout=120, check=True).stdout
        return {o["Name"]: o["Size"] for o in json.loads(out)}
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return {}


def superseded(dist: Path) -> list:
    """목록이 더는 가리키지 않고, R2 에 같은 크기로 올라가 있는 옛 판."""
    remote = remote_sizes()
    if not remote:
        return []
    used = {l["url"].rsplit("/", 1)[-1] for l in read_manifest(dist / "manifest.json")["layers"]}
    return [p for p in sorted(dist.glob("*.pmtiles")) if p.name not in used and remote.get(p.name) == p.stat().st_size]


def needed_layer_ids(remaining: list) -> set:
    """남은 단계들이 입력으로 읽는 layerId 집합."""
    need: set = set()
    for u, k in remaining:
        parent = parent_of(u)
        cfg = REGIONS[parent]
        if k in ("dem", "far1", "signals", "terrain"):
            need.add(cfg["mvt"]["layerId"])
        elif k == "far2":
            need.add(f"{u}-far-city")
        elif k == "roads":
            dem_id = cfg["dem"]["layerId"] if "dem" in cfg else REGIONS[cfg["terrain"]["from"]]["dem"]["layerId"]
            need.add(dem_id)
    return need


def prune_uploaded(dist: Path, keep_layer_ids: set) -> None:
    """R2 에 같은 크기로 올라가 있고 남은 단계가 쓰지 않는 로컬 .pmtiles 를 지웁니다."""
    remote = remote_sizes()
    if not remote:
        return
    layers = read_manifest(dist / "manifest.json")["layers"]
    keep_files = {l["url"].rsplit("/", 1)[-1] for l in layers if l["id"] in keep_layer_ids}
    for p in sorted(dist.glob("*.pmtiles")):
        if p.name in keep_files:
            continue
        if remote.get(p.name) == p.stat().st_size:
            remove(p, "R2 업로드 완료 · 다음 단계 미사용")


def ensure_disk(need: float, dist: Path, keep: set) -> None:
    """need GB 가 빌 때까지, 다시 만들거나 받을 수 있는 것만 싼 것부터 지웁니다."""
    if free_gb() >= need:
        return
    log(f"디스크 {free_gb():.1f} GB < 필요 {need:g} GB — 정리 시작")
    order = [(WORK / "tmp", "임시 파일"), (WORK / "stage", "끝난 임시 결과"), (CACHE / "overture", "건물 내려받기"),
             (WORK / "building-zips", "건물 압축 풀기"), (CACHE / "dem-unified", "지형 중간 타일"),
             (WORK / "bare", "지형 중간 타일"), (CACHE / "dem-bare", "지형 중간 타일"), (CACHE / "dem-bare-v2", "지형 중간 타일"),
             (CACHE / "terrarium", "지형 내려받기"), (CACHE / "copernicus-dem", "지형 내려받기")]
    for path, why in order:
        if path in keep:
            continue
        remove(path, why)
        if free_gb() >= need:
            return
    for p in superseded(dist):
        remove(p, "R2 에 있는 옛 판")
        if free_gb() >= need:
            return
    for p in sorted((CACHE / "osm-extract").glob("*.pbf")):
        if p not in keep:
            remove(p, "OSM 원본")
            if free_gb() >= need:
                return
    raise RuntimeError(f"정리해도 {free_gb():.1f} GB 뿐입니다(필요 {need:g} GB). 자리를 비운 뒤 다시 실행하세요.")


# ─────────────────────────── 단계 ───────────────────────────
def parent_of(unit: str) -> str:
    return JP_CITIES[unit][0] if unit in JP_CITIES else unit


def pbf_path(unit: str) -> Path:
    return CACHE / "osm-extract" / REGIONS[parent_of(unit)]["mvt"]["pbfFilename"]


def plan(units: list, steps: set) -> list:
    out = []
    for u in units:
        if u in JP_CITIES:
            kinds = ["roads", "terrain"]
        elif u in KR_CITIES:
            kinds = ["mvt", "far1", "far2", "signals", "roads", "terrain"]
        elif u == "kr":
            kinds = ["mvt", "dem"]
        else:
            kinds = ["overture", "mvt", "dem", "far1", "far2", "signals"]
        # far2 는 far1 을 바꿔 쓴 것이라 far1 을 구우면 늘 함께
        mine = [(u, k) for k in kinds if k in steps or k == "overture" and "mvt" in steps or k == "far2" and "far1" in steps]
        if any(k in ("mvt", "dem", "roads", "terrain") for _, k in mine):
            mine.insert(0, (u, "pbf"))
        out += mine
    return out


def do_step(unit: str, kind: str, a, live: dict, workers: int) -> None:
    dist: Path = a.dist
    parent = parent_of(unit)
    cfg = REGIONS[parent]
    bbox = JP_CITIES[unit][1] if unit in JP_CITIES else REGIONS[unit]["bbox"]
    box = ",".join(map(str, bbox))
    prefix = unit.replace("-", "_")
    uv = lambda *pkgs: ["uv", "run", *sum((["--with", p] for p in pkgs), []), "python"]
    py = [sys.executable]

    if kind == "pbf":
        p = pbf_path(unit)
        if p.exists() and time.time() - p.stat().st_mtime < a.pbf_days * 86400:
            return
        p.parent.mkdir(parents=True, exist_ok=True)
        part = p.with_suffix(".part")
        part.unlink(missing_ok=True)
        run(["curl", "-L", "--fail", "--retry", "5", "-o", part, cfg["mvt"]["pbfUrl"]], workers)
        part.replace(p)
        return
    if kind == "overture":
        spec = importlib.util.spec_from_file_location("eab", GEO / "build-east-asia-buildings.py")
        eab = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(eab)
        os.environ["PATH"] = ENV_PATH
        eab.download_overture_region(unit, tuple(bbox), eab.find_overture_runner(), 1.5, True, False)
        return

    stage = WORK / "stage" / f"{unit}-{kind}"
    shutil.rmtree(stage, ignore_errors=True)
    stage.mkdir(parents=True)

    if kind == "mvt":
        m = cfg["mvt"]
        name = m["filename"]
        cmd = [*py, GEO / "build-kr-osm-pmtiles.py", "--pbf", pbf_path(unit), "--bbox", box, "--min-zoom", 12,
               "--max-zoom", 14, "--out", stage, "--base-url", ".", "--filename", name, "--layer-id", m["layerId"],
               "--priority", cfg.get("priority", 100), "--preserve-small-buildings", "--cache-dir", WORK]
        if unit.startswith("kr"):
            # 정부 건물 자료(AL_D010) 없이 구우면 건물 높이가 크게 나빠집니다
            if not any(a.kr_buildings.glob("*AL_D010*")):
                raise RuntimeError(f"{a.kr_buildings} 에 AL_D010 건물 자료가 없음(--kr-buildings)")
            cmd += ["--building-data-dir", a.kr_buildings, "--building-merge-mode", "replace", "--source-preset", "kr"]
        else:
            data = CACHE / "overture" / unit
            if not data.exists():
                raise RuntimeError("Overture 건물 내려받기가 없음")
            cmd += ["--building-data-dir", data, "--building-merge-mode", "replace", "--source-preset", "overture"]
        run(cmd, workers)
        run([*uv("pyogrio", "shapely", "numpy"), GEO / "add_sea.py", f"--bbox={box}", stage / name, stage / name], workers)
    elif kind == "dem":
        d = cfg["dem"]
        mvt = layer_file(dist, cfg["mvt"]["layerId"])
        if mvt is None:
            raise RuntimeError("지도 타일이 로컬에 없음 — mvt 단계를 먼저")
        inter = CACHE / "dem-unified" / unit
        marker = WORK / f"dem-{unit}.started"
        if not marker.exists():                     # 새 건물 · 도로로 다시. 끊긴 회차면 이어서
            shutil.rmtree(inter, ignore_errors=True)
            marker.write_text(mvt.name)
        run([*uv("numpy", "scipy", "pillow"), GEO / "build-unified-dem.py", "--bbox", box, "--pbf", pbf_path(unit),
             "--buildings", mvt, "--min-zoom", 11, "--max-zoom", 13, "--quantize-step", d.get("quantizeStep", 4),
             "--out", stage, "--filename", d["filename"], "--layer-id", d["layerId"], "--priority", d.get("priority", 140),
             "--cache-dir", inter, "--workers", workers], workers)
        marker.unlink()
        shutil.rmtree(inter, ignore_errors=True)
    elif kind in ("far1", "signals"):
        mvt = layer_file(dist, cfg["mvt"]["layerId"])
        if mvt is None:
            raise RuntimeError("지도 타일이 로컬에 없음 — mvt 단계를 먼저")
        script, tail = ("build-far1-pmtiles.py", "far-city") if kind == "far1" else ("build-signals-pmtiles.py", "signals")
        run([*py, GEO / script, "--mvt", mvt, "--out", stage, "--prefix", prefix, "--layer-id", f"{unit}-{tail}"], workers)
    elif kind == "far2":
        far1 = layer_file(dist, f"{unit}-far-city")
        if far1 is None:
            raise RuntimeError("먼 건물(far-city) 파일이 없음 — far1 단계를 먼저")
        run([*uv("numpy"), GEO / "build-far-lod-pmtiles.py", "--far1", far1, "--out", stage, "--prefix", prefix,
             "--layer-id", f"{unit}-far-lod", "--workers", workers], workers)
    elif kind == "roads":
        dem_id = cfg["dem"]["layerId"] if "dem" in cfg else REGIONS[cfg["terrain"]["from"]]["dem"]["layerId"]
        dem = layer_file(dist, dem_id)
        if dem is None:
            raise RuntimeError(f"지형 파일({dem_id})이 로컬에 없음 — 해당 권역의 dem 단계를 먼저")
        run([*uv("numpy", "scipy", "pillow"), GEO / "build-road-network-pmtiles.py", "--pbf", pbf_path(unit), "--dem", dem,
             "--bbox", box, "--out", stage, "--prefix", prefix, "--layer-id", f"{unit}-roads", "--zoom", 13,
             "--priority", 115, "--rev", 1], workers)
    elif kind == "terrain":
        src_layer = cfg["mvt"]["layerId"]
        mvt = layer_file(dist, src_layer)
        if mvt is None:
            raise RuntimeError(f"{src_layer} 타일이 로컬에 없음 — mvt 단계를 먼저")
        source = parent if unit in JP_CITIES else cfg["terrain"]["from"]
        bare = WORK / "bare" / unit
        shutil.rmtree(bare, ignore_errors=True)     # 건물이 바뀌었으니 '건물 지운 타일'도 새로
        run([*uv("numpy", "scipy", "pillow"), GEO / "shape_terrain.py", unit, "--from", source, "--bbox", box,
             "--buildings", mvt, "--bare", bare, "--out", stage], workers)
        shutil.rmtree(bare, ignore_errors=True)

    adopt(stage, dist, live)
    shutil.rmtree(stage, ignore_errors=True)
    if kind == "mvt":
        shutil.rmtree(CACHE / "overture" / unit, ignore_errors=True)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--only", help="쉼표 목록: kr, kr-cities, jp, jp-cities, 또는 kr-seoul · jp-kanto · jp-tokyo …")
    ap.add_argument("--steps", default="mvt,dem,far1,far2,signals,roads,terrain")
    ap.add_argument("--workers", type=int, default=4, help="동시에 쓰는 일꾼 수(기본 4)")
    ap.add_argument("--min-mem", type=int, default=30, help="단계를 시작할 최소 남은 메모리 %% (기본 30)")
    ap.add_argument("--reserve", type=float, default=5, help="단계가 쓰는 것 말고 남겨 둘 디스크 GB (기본 5)")
    ap.add_argument("--pbf-days", type=float, default=7, help="이보다 오래된 OSM 원본은 다시 받음")
    ap.add_argument("--max-age", type=float, default=7, help="이 안에 끝낸 단계는 건너뜀(일). 0 이면 전부 다시")
    ap.add_argument("--kr-buildings", type=Path, default=Path.home() / "Downloads/download", help="AL_D010 압축 파일 폴더")
    ap.add_argument("--dist", type=Path, default=ROOT / "dist/r2-geo")
    ap.add_argument("--plateau", action="store_true", help="일본 PLATEAU 3D 건물 가운데 아직 없는 곳을 더함")
    ap.add_argument("--upload", action="store_true", help="끝나면 publish-r2.py --upload")
    ap.add_argument("--upload-each", action="store_true", help="각 단계가 끝날 때마다 바로 R2 에 올림(중간에 멈춰도 반영됨)")
    ap.add_argument("--prune-uploaded", action="store_true", help="R2 에 올라갔고 남은 단계가 쓰지 않는 로컬 .pmtiles 를 즉시 지움")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    a.dist = a.dist.resolve()

    groups = {"kr": ["kr"], "kr-cities": KR_CITIES, "jp": JP_AREAS, "jp-cities": list(JP_CITIES)}
    units = []
    # 도시를 먼저(자주 보는 곳). 일본 도시는 권역의 건물 · 지형이 있어야 해서 권역 뒤
    for tok in (a.only or "kr-cities,jp,jp-cities,kr").split(","):
        for u in groups.get(tok, [tok]):
            if u not in REGIONS and u not in JP_CITIES:
                ap.error(f"모르는 곳: {u}")
            if u not in units:
                units.append(u)
    todo = plan(units, set(a.steps.split(",")))

    state_path = WORK / ("state.json" if a.dist == ROOT / "dist/r2-geo" else "state-test.json")
    state = json.loads(state_path.read_text()) if state_path.exists() else {}
    cutoff = (datetime.datetime.now() - datetime.timedelta(days=a.max_age)).isoformat(timespec="seconds")
    state = {k: v for k, v in state.items() if v > cutoff}

    def key(u, k):                                  # pbf 는 권역이 같이 씀
        return f"{pbf_path(u).name}:pbf" if k == "pbf" else f"{u}:{k}"

    def done(u, k):
        return key(u, "mvt" if k == "overture" else k) in state

    def need(u, k):
        return NEED_GB.get(f"{k}:big" if u in BIG else k, NEED_GB[k]) + a.reserve

    if a.dry_run:
        print(f"디스크 여유 {free_gb():.1f} GB · 메모리 여유 {mem_free_pct()}% · 일꾼 {a.workers}")
        seen = set()
        for u, k in todo:
            if key(u, k) in seen:
                continue
            seen.add(key(u, k))
            print(f"  {'끝남' if done(u, k) else '할 일'}  {u:14s} {k:9s} 필요 디스크 {need(u, k):g} GB")
        return 0

    WORK.mkdir(parents=True, exist_ok=True)
    lock = WORK / "lock"
    if lock.exists():
        try:
            os.kill(int(lock.read_text()), 0)
            log("이미 돌고 있습니다")
            return 1
        except (OSError, ValueError):
            pass
    lock.write_text(str(os.getpid()))
    if sys.platform == "darwin":                    # 도는 동안 잠들지 않게
        subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())])
    failed, ran = [], set()
    try:
        live = sync_live(a.dist)
        for idx, (u, k) in enumerate(todo):
            sk = key(u, k)
            if sk in ran or done(u, k):
                continue
            ran.add(sk)
            log(f"━━ {u} · {k} (디스크 {free_gb():.1f} GB, 메모리 여유 {mem_free_pct()}%)")
            keep = {pbf_path(u)}                    # 이 단계가 쓰는 것은 지우지 않음
            if k == "mvt":
                keep.add(CACHE / "overture")
            if k == "dem" and (WORK / f"dem-{u}.started").exists():
                keep.add(CACHE / "dem-unified")
            try:
                ensure_disk(need(u, k), a.dist, keep)
                wait_memory(a.min_mem)
                try:
                    do_step(u, k, a, live, a.workers)
                except OutOfMemory as e:
                    log(f"{e} — 일꾼 1개로 다시")
                    wait_memory(a.min_mem)
                    do_step(u, k, a, live, 1)
                if k not in ("pbf", "overture"):
                    state[sk] = datetime.datetime.now().isoformat(timespec="seconds")
                    state_path.write_text(json.dumps(state, indent=1))
                    if a.upload_each:
                        run([sys.executable, GEO / "publish-r2.py", "--upload", "--src", a.dist], a.workers)
                        live = sync_live(a.dist)
                        if a.prune_uploaded:
                            pending = [t for t in todo[idx + 1:] if key(*t) not in ran and not done(*t)]
                            prune_uploaded(a.dist, needed_layer_ids(pending))
            except KeyboardInterrupt:
                log("멈춤. 같은 명령으로 이어서 할 수 있습니다.")
                return 130
            except Exception as e:  # noqa: BLE001 — 한 곳이 실패해도 다음 곳은 계속
                log(f"실패 {u} · {k}: {e}")
                failed.append(f"{u} · {k}: {e}")
        if a.plateau:
            try:
                ensure_disk(NEED_GB["plateau"] + a.reserve, a.dist, set())
                run([sys.executable, GEO / "sync-plateau-regions.py", "--tier", "major", "--skip-existing",
                     "--clean-cache", "--out", a.dist], a.workers)
                if a.upload_each:
                    run([sys.executable, GEO / "publish-r2.py", "--upload", "--src", a.dist], a.workers)
                    if a.prune_uploaded:
                        prune_uploaded(a.dist, set())
            except Exception as e:  # noqa: BLE001
                log(f"실패 plateau: {e}")
                failed.append(f"plateau: {e}")
        shutil.rmtree(WORK / "tmp", ignore_errors=True)
    finally:
        lock.unlink(missing_ok=True)

    log(f"끝. 실패 {len(failed)}개, 디스크 여유 {free_gb():.1f} GB")
    for f in failed:
        log("  ✗ " + f)
    if failed:
        return 1
    if a.upload and not a.upload_each:
        run([sys.executable, GEO / "publish-r2.py", "--upload", "--src", a.dist], a.workers)
    else:
        log("올리기: python3 tools/geo/publish-r2.py (점검) → --upload")
    return 0


if __name__ == "__main__":
    sys.exit(main())
