#!/usr/bin/env python3
"""
update-all.py — 일본 전역 · 주요 도시, 한국, 싱가포르, 홍콩, 대만의 지도 자료를 지금 방식으로 맞춥니다. 명령은 이것 하나입니다.

  python3 tools/geo/update-all.py --status             # 무엇이 모자라고 왜, 얼마나 걸리는지만 봄
  python3 tools/geo/update-all.py --upload             # 모자란 것을 굽고, 한 곳이 끝날 때마다 서버에 올림
  python3 tools/geo/update-all.py --only sg --upload   # 한 곳만
  python3 tools/geo/update-all.py --only jp --upload   # 일본 전역(9개 권역 + 도시)

지역(--only, 쉼표로 여럿)  all(기본) · kr · kr-cities · jp · jp-major(간토 · 간사이 · 주부 · 규슈) · jp-cities · hk · tw · sg · 또는 kr-seoul, jp-kanto, jp-tokyo …
단계(--steps)
  mvt 벡터 지도(건물 · 도로 · 물) · dem 땅 높이 · far1 · far2 먼 건물 · signals 신호등 · lite 첫 화면용 가벼운 지도 · mesh 미리 만든 건물 기하
  landmarks 높은 건물 목록 · landcover 숲 · sat 위성 · fardem 먼 산 · plateau 일본 정밀 건물(주요 도시) · coast 먼 산 고도의 물가 · roads 도로 · 다리 · pack 작은 도로 타일 · terrain 한국 도시 땅 다듬기

동작
  - 할 일은 서버 목록을 보고 스스로 정합니다: 없는 층, 옛 방식으로 구운 층, 범위가 바뀐 층, 바탕을 새로 구운 층. 끝낸 것은 건너뛰므로 멈춰도 같은 명령으로 잇습니다.
  - 메모리: 한 번에 한 단계만, 단계마다 새 프로세스로. 여유가 생길 때까지 기다렸다 시작하고, 바닥나면 멈추고 일꾼 1개로 한 번 더.
  - 디스크: 단계마다 필요한 만큼 비어 있는지 보고, 모자라면 다시 만들거나 받을 수 있는 것만 지웁니다. 서버에 없는 결과는 지우지 않습니다.
  - 올리기: 땅 높이와 그 위의 도로는 따로 바뀌면 도로가 뜨거나 묻히므로, 한 권역 것이 모두 끝나야 함께 올립니다. 나머지는 한 곳이 끝날 때마다.
  - 새 파일은 늘 판 번호를 올립니다(서버는 같은 이름을 1년 캐시). 방식을 바꾸면 RECIPE 의 숫자를 올리세요 — 모든 지역이 다시 할 일이 됩니다.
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
import urllib.error
import urllib.request
from pathlib import Path

GEO = Path(__file__).resolve().parent
ROOT = GEO.parent.parent
CACHE = ROOT / ".cache"
WORK = CACHE / "update"
LIVE_URL = "https://geo.pplaner.com/geo/manifest.json"
REMOTE = f"{os.environ.get('RCLONE_REMOTE', 'r2')}:forescape-geo/geo"
ENV_PATH = ":".join([str(Path.home() / ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", os.environ.get("PATH", "")])
sys.path.insert(0, str(GEO))
import region_cells  # noqa: E402

_cfg = json.loads((GEO / "regions.json").read_text(encoding="utf-8"))
REGIONS, CITIES = _cfg["regions"], _cfg["cities"]
REGIONS["far"] = {"bbox": [-180, -60, 180, 84]}         # 먼 산 고도의 물가(나라를 가리지 않는 한 파일)
KR_CITIES = [k for k in REGIONS if k.startswith("kr-")]
JP_MAJOR = ["jp-kanto", "jp-kansai", "jp-chubu", "jp-kyushu"]
JP_AREAS = JP_MAJOR + [k for k in REGIONS if k.startswith("jp-") and k not in JP_MAJOR]
BIG = {"kr", *JP_AREAS} - {"jp-okinawa", "jp-shikoku"}

# 굽는 방식의 판. 올리면 그 단계는 모든 지역에서 다시 할 일이 됩니다.
RECIPE = {"mvt": 1, "dem": 1, "far1": 1, "far2": 1, "signals": 1, "lite": 1, "mesh": 1, "landmarks": 1,
          "landcover": 1, "sat": 1, "fardem": 1, "plateau": 1, "roads": 7, "pack": 7, "terrain": 1, "coast": 2}
MAP = ["mvt", "far1", "far2", "signals", "lite", "mesh", "landmarks"]
GROUND = ["dem", "roads", "pack", "terrain"]          # 함께 바뀌어야 하는 것
LAND = ["fardem", "landcover", "sat"]
TAIL = {"far1": "far-city", "far2": "far-lod", "signals": "signals", "lite": "mvt-lite", "mesh": "bldmesh",
        "landcover": "landcover", "fardem": "far-dem", "roads": "roads", "pack": "roads-pack", "terrain": "terrain"}
# 시작할 때 비어 있어야 하는 디스크(GB)와 걸리는 시간(분). 어림값이고, 시간은 한 번 돌고 나면 그 기계의 기록(times.json)을 씁니다.
NEED_GB = {"pbf": 1, "overture": 3, "overture:big": 12, "mvt": 6, "mvt:big": 16, "dem": 4, "dem:big": 6, "far1": 2, "far2": 1, "signals": 1,
           "lite": 1, "lite:big": 3, "mesh": 1, "mesh:big": 4, "landmarks": 1, "landcover": 1, "sat": 1, "fardem": 1, "plateau": 8,
           "roads": 2, "pack": 1, "terrain": 2, "coast": 1}
MINUTES = {"mvt": 4, "mvt:big": 25, "dem": 15, "dem:big": 50, "far1": 1, "far1:big": 3, "far2": 1, "signals": 1, "lite": 1, "lite:big": 5,
           "mesh": 2, "mesh:big": 12, "landmarks": 1, "landcover": 3, "sat": 2, "fardem": 2, "plateau": 30, "roads": 3, "pack": 1, "terrain": 4, "coast": 20}


def log(msg: str) -> None:
    line = f"[{datetime.datetime.now():%m-%d %H:%M:%S}] {msg}"
    print(line, flush=True)
    WORK.mkdir(parents=True, exist_ok=True)
    with (WORK / "update.log").open("a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def free_gb() -> float:
    return shutil.disk_usage(ROOT).free / 1e9


def mem_free_pct() -> int:
    """남은 메모리 비율. 모르면 100(감시 안 함)."""
    if Path("/proc/meminfo").exists():
        v = {k: int(n) for k, n in re.findall(r"(\w+):\s+(\d+)", Path("/proc/meminfo").read_text())}
        return 100 * v["MemAvailable"] // v["MemTotal"]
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
           "OMP_NUM_THREADS": str(workers), "OPENBLAS_NUM_THREADS": str(workers), "PYTHONUNBUFFERED": "1",
           "npm_config_yes": "true"}                 # npx 가 esbuild 를 설치할지 묻고 멈추지 않게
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


# ─────────────────────────── 지역 · 단계 · 층 ───────────────────────────
def parent_of(u: str) -> str:
    """OSM 원본과 땅 높이를 빌리는 권역."""
    return CITIES[u]["from"] if u in CITIES else "kr" if u in KR_CITIES else u


def parents_of(u: str) -> list:
    """두 권역에 걸친 다리는 둘 다(`with`)"""
    return [parent_of(u), *CITIES.get(u, {}).get("with", [])]


def children_of(u: str) -> list:
    return (KR_CITIES if u == "kr" else []) + [c for c in CITIES if u in parents_of(c)]


def box_of(u: str) -> list:
    return (CITIES.get(u) or REGIONS[u])["bbox"]


def kinds_of(u: str) -> list:
    if u == "far":
        return ["coast"]
    if u == "jp":
        return [*LAND, "plateau"]
    if u in CITIES:
        return ["roads", "pack"]
    if u in KR_CITIES:
        return [*MAP, "terrain", "roads", "pack"]
    if u in JP_AREAS:
        return ["mvt", "dem", *MAP[1:]]
    # 홍콩 · 싱가포르는 통째로 도시 하나, 한국 전국 · 대만은 도로를 도시마다
    return ["mvt", "dem", *MAP[1:], *LAND, *(["roads", "pack"] if u in ("hk", "sg") else [])]


def layer_id(u: str, k: str) -> str:
    if k == "landmarks":
        return "global-landmarks"
    if k == "coast":
        return "far-dem-fix"
    if k in ("mvt", "dem", "sat"):
        return REGIONS[u][k]["layerId"]
    return f"{u}-{TAIL[k]}"


def owners() -> dict:
    """층 이름 → (지역, 단계)"""
    out = {layer_id(u, k): (u, k) for u in ["far", "jp", "kr", "hk", "tw", "sg", *KR_CITIES, *JP_AREAS, *CITIES] for k in kinds_of(u) if k != "plateau"}
    out.update({f"{u}-far-dem": (u, "dem") for u in JP_AREAS})
    return out


def file_of(layer: dict) -> str:
    return layer["url"].rsplit("/", 1)[-1]


def inputs_of(u: str, k: str, layers: dict) -> list:
    """이 단계가 읽는 층 이름."""
    if k in ("far1", "signals", "lite", "landmarks"):
        return [layer_id(u, "mvt")]
    if k == "mesh":                                  # 정밀 건물이 대신하는 자리는 상자를 빼므로 그것도 바탕
        w, s, e, n = box_of(u)
        fine = [i for i, l in layers.items() if l["kind"] == "bldg3d-lod2" and l["bbox"][0] < e and l["bbox"][2] > w and l["bbox"][1] < n and l["bbox"][3] > s]
        return [layer_id(u, "mvt"), *sorted(fine)]
    if k == "far2":
        return [layer_id(u, "far1")]
    if k == "pack":
        return [layer_id(u, "roads")]
    if k in ("roads", "terrain"):
        return [layer_id(p, "dem") for p in parents_of(u)]
    if k == "fardem":
        return ["far-dem-fix"]
    return []


def plateau_cities(layers: dict) -> list:
    """주요 도시 가운데 정밀 건물이 아직 없는 곳."""
    spec = importlib.util.spec_from_file_location("splat", GEO / "sync-plateau-regions.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["splat"] = mod
    spec.loader.exec_module(mod)
    return [c for c in mod.TIERS["major"] if mod.PRESETS[c][1].replace("_", "-") + "-bldg3d-lod2" not in layers]


def why_due(u: str, k: str, layers: dict, a, changed: set) -> str | None:
    """다시 구워야 하는 까닭. 없으면 None."""
    if k == "plateau":
        miss = plateau_cities(layers)
        return f"없음: {', '.join(miss)}" if miss else None
    me, needs = layers.get(layer_id(u, k)), inputs_of(u, k, layers)
    if me is None:
        return "없음"
    b = me.get("bake")
    age = (datetime.datetime.now() - datetime.datetime.fromisoformat(b["at"])).total_seconds() / 86400 if b else 1e9
    if k == "landmarks":                             # 한 파일에 모든 지역이 들어 있어 어느 지도까지 훑었는지로 봄
        mvt = layers.get(needs[0])
        return None if b and mvt and file_of(mvt) in b["from"] and needs[0] not in changed else "새 지도를 안 훑음"
    if a.force and age > 1:
        return "모두 다시(--force)"
    if any(i in changed for i in needs):
        return "바탕을 새로 구움"
    if a.refresh is not None and k in ("mvt", "roads") and age > a.refresh:
        return f"{a.refresh:g}일 넘음"
    if b:
        if b["r"] < RECIPE[k]:
            return "방식이 바뀜"
        if b.get("box") != box_of(u):
            return "범위가 바뀜"
        now = [file_of(layers[i]) for i in needs if i in layers]
        return None if b.get("from", []) == now else "바탕이 바뀜"
    # 이 기록이 생기기 전에 구운 층
    if RECIPE[k] > 1:                                # 1 판도 이 기록과 함께 시작했으니, 그 뒤 올린 방식은 아직 안 들어 있음
        return "방식이 바뀜"
    if k in ("lite", "pack"):
        src = layers.get(needs[0])
        return None if src and me.get("source") == file_of(src) else "바탕이 바뀜"
    if k == "mvt" and not (u.startswith("kr") and version(me["url"]) >= 3):
        return "옛 방식(건물 높이 · 구역 규칙 전)"
    if k == "dem" and u in JP_AREAS:
        return "옛 지형(건물 · 나무가 섞임)"
    if k == "mesh":
        return "옛 방식(파묻힌 건물 규칙 전)"
    return "바탕이 바뀜" if any("bake" in layers.get(i, {}) for i in needs) else None


def make_plan(units: list, steps: set, layers: dict, a) -> list:
    out, changed = [], set()
    todo = list(units)
    i = 0
    while i < len(todo):
        u = todo[i]
        i += 1
        want = steps if u in units else set(GROUND)  # 땅이 바뀌어 딸려 온 도시
        for k in kinds_of(u):
            if k not in want:
                continue
            why = why_due(u, k, layers, a, changed)
            if not why:
                continue
            out.append((u, k, why))
            changed.add(layer_id(u, k) if k != "plateau" else k)
            if k == "dem":
                todo[i:i] = [c for c in children_of(u) if c not in todo]
    return out


# ─────────────────────────── 목록 · 판 번호 ───────────────────────────
def read_manifest(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {"schemaVersion": 1, "layers": []}


def write_manifest(path: Path, m: dict) -> None:
    m["updatedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(m, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def version(url: str) -> int:
    m = re.search(r"_v(\d+)\.\w+$", url)
    return int(m.group(1)) if m else 0


def read_live() -> dict:
    """서버 목록. 저장소에서 바로 읽고(CDN 은 5분 늦음), 키가 없으면 공개 주소에서."""
    try:
        out = subprocess.run(["rclone", "cat", f"{REMOTE}/manifest.json"], env={**os.environ, "PATH": ENV_PATH}, capture_output=True, text=True, timeout=60, check=True).stdout
        return json.loads(out)
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        req = urllib.request.Request(f"{LIVE_URL}?t={int(time.time())}", headers={"User-Agent": "geo-update"})
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)


def sync_live(dist: Path, save: bool = True) -> tuple[dict, dict]:
    """(서버 층, 로컬 층). 서버 목록이 기준이고, 로컬은 이 스크립트가 굽고(`bake`) 아직 올리지 않은 더 새 층만 얹습니다."""
    live_m = read_live()
    live = {l["id"]: l for l in live_m["layers"]}
    path = dist / "manifest.json"
    old = read_manifest(path)
    mine = {l["id"]: l for l in old["layers"] if "bake" in l and (dist / file_of(l)).exists()
            and version(l["url"]) > version(live.get(l["id"], {"url": ""})["url"])}
    layers = [mine.pop(i, l) for i, l in live.items()] + list(mine.values())
    if save and layers != old["layers"]:
        if path.exists():
            names = {file_of(l) for l in layers}
            lost = [file_of(l) for l in old["layers"] if file_of(l) not in names and version(l["url"]) > version(live.get(l["id"], {"url": ""})["url"])]
            backup = CACHE / "manifest-backup" / f"local-{datetime.datetime.now():%Y%m%d-%H%M%S}.json"
            backup.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(path, backup)
            if lost:
                log(f"이 스크립트가 굽지 않은 로컬 전용 층 {len(lost)}개를 목록에서 뺌(파일은 그대로, 옛 목록은 {backup.relative_to(ROOT)}): {', '.join(lost)}")
        write_manifest(path, {**live_m, "layers": layers})
    return live, {l["id"]: l for l in layers}


def adopt(stage: Path, dist: Path, live: dict, bake: dict) -> None:
    """stage 에 구운 층을 판 번호를 올려 dist 로 옮기고 목록에 반영합니다."""
    m = read_manifest(dist / "manifest.json")
    built = read_manifest(stage / "manifest.json")["layers"] + [json.loads(p.read_text()) for p in sorted(stage.glob("*.layer.json"))]
    if not built:
        raise RuntimeError("구운 결과가 목록에 없음")
    # R2 에 남아 있는 옛 파일 이름까지 봐야 같은 이름을 다시 쓰지 않음(1년 캐시)
    remote = remote_sizes()
    names = {p.name for p in dist.iterdir()} | {file_of(l) for l in [*m["layers"], *live.values()]} | set(remote)
    for layer in built:
        name = file_of(layer)
        stem, ext = re.match(r"(.+?)(?:_v\d+)?(\.\w+)$", name).groups()
        pat = re.compile(re.escape(stem) + r"_v(\d+)" + re.escape(ext) + "$")
        ver = 1 + max([int(x.group(1)) for n in names if (x := pat.match(n))], default=0)
        while not remote and on_cdn(f"{stem}_v{ver}{ext}"):     # 저장소 목록을 못 읽으면 공개 주소로 확인
            ver += 1
        new = f"{stem}_v{ver}{ext}"
        shutil.move(stage / name, dist / new)
        layer.update(url=f"./{new}", bake=bake)
        at = next((i for i, l in enumerate(m["layers"]) if l["id"] == layer["id"]), None)
        if at is None:
            m["layers"].append(layer)
        else:
            m["layers"][at] = layer                  # 우선순위가 같으면 목록 순서가 앞뒤를 정하므로 제자리에
        log(f"목록: {layer['id']} → {new} ({(dist / new).stat().st_size / 1e6:,.1f} MB)")
    write_manifest(dist / "manifest.json", m)


def layer_file(dist: Path, lid: str) -> Path:
    """목록에 있는 층의 파일. 로컬에 없으면 서버에서 받습니다."""
    l = next((l for l in read_manifest(dist / "manifest.json")["layers"] if l["id"] == lid), None)
    if l is None:
        raise RuntimeError(f"{lid} 층이 아직 없음 — 그 단계를 먼저")
    p = dist / file_of(l)
    if not p.exists():
        part = p.with_suffix(".part")
        log(f"로컬에 없어 서버에서 받음: {p.name}")
        if subprocess.run(["curl", "-sSL", "--fail", "--retry", "5", "-o", str(part), f"{LIVE_URL.rsplit('/', 1)[0]}/{p.name}"]).returncode:
            part.unlink(missing_ok=True)
            raise RuntimeError(f"{p.name} 을 서버에서 받지 못함")
        part.replace(p)
    return p


# ─────────────────────────── 올리기 ───────────────────────────
def publishable(live: dict, layers: dict, a) -> tuple[list, list, dict]:
    """(올릴 층, 서버 목록에서 뺄 층, {미루는 층: 남은 일})"""
    own, calm = owners(), argparse.Namespace(force=False, refresh=None)
    pend = {i for i, l in layers.items() if "bake" in l and l["url"] != live.get(i, {}).get("url")}
    go, hold = [], {}
    for i in sorted(pend):
        u, k = own.get(i, (None, None))
        if k in GROUND:
            root = parent_of(u)
            family = [root, *children_of(root)] if layer_id(root, "dem") in pend else [u]
            left = [f"{v} {g}" for v in family for g in kinds_of(v) if g in GROUND and why_due(v, g, layers, calm, set())]
            if left:
                hold[i] = left
                continue
        go.append(i)
    # 맨땅 자료로 구운 권역에서는 옛 "도시 땅 다듬기" 층이 새 땅을 가리므로 함께 내림
    drop = [f"{c}-terrain" for r in JP_AREAS for c in children_of(r)
            if f"{c}-terrain" in live and layers.get(layer_id(r, "dem"), {}).get("bare") and layer_id(r, "dem") not in hold]
    return go, drop, hold


def publish(live: dict, layers: dict, a, workers: int) -> tuple[dict, dict]:
    go, drop, hold = publishable(live, layers, a)
    if hold:
        log(f"땅과 도로를 함께 올리려고 {len(hold)}층은 기다림. 남은 일: {', '.join(sorted({x for v in hold.values() for x in v}))}")
    if not go:
        return live, layers
    cmd = [sys.executable, GEO / "publish-r2.py", "--src", a.dist, "--ids", ",".join(go), *(["--drop", ",".join(drop)] if drop else []), "--upload"]
    for left in (1, 0):
        try:
            run(cmd, workers)
            break
        except RuntimeError:                         # 저장소가 가끔 한 번씩 거절함. 올라간 파일은 건너뛰므로 다시 해도 됨
            if not left:
                raise
            time.sleep(30)
    return sync_live(a.dist)


# ─────────────────────────── 디스크 관리 ───────────────────────────
def remove(path: Path, why: str) -> None:
    if not path.exists():
        return
    size = path.stat().st_size if path.is_file() else sum(p.lstat().st_size for p in path.rglob("*") if p.is_file())
    shutil.rmtree(path) if path.is_dir() else path.unlink()
    log(f"정리: {path} {size / 1e9:.2f} GB ({why})")


def remote_sizes() -> dict:
    """R2 저장소의 파일명 → 바이트 크기. 못 읽으면 빈 딕셔너리."""
    try:
        out = subprocess.run(["rclone", "lsjson", REMOTE, "--files-only"], env={**os.environ, "PATH": ENV_PATH},
                             capture_output=True, text=True, timeout=120, check=True).stdout
        return {o["Name"]: o["Size"] for o in json.loads(out)}
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return {}


def on_cdn(name: str) -> bool:
    try:
        req = urllib.request.Request(f"{LIVE_URL.rsplit('/', 1)[0]}/{name}", method="HEAD", headers={"User-Agent": "geo-update"})
        with urllib.request.urlopen(req, timeout=30):
            return True
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return False
        raise


def on_server(dist: Path, keep: set) -> list:
    """R2 에 같은 크기로 있어 지워도 다시 받을 수 있는 결과물. 목록이 안 가리키는 옛 판이 먼저."""
    remote = remote_sizes()
    used = {file_of(l) for l in read_manifest(dist / "manifest.json")["layers"]}
    files = [p for p in dist.glob("*.pmtiles") if p.name not in keep and remote.get(p.name) == p.stat().st_size]
    return sorted(files, key=lambda p: (p.name in used, p.name))


def ensure_disk(need: float, dist: Path, keep: set) -> None:
    """need GB 가 빌 때까지, 다시 만들거나 받을 수 있는 것만 싼 것부터 지웁니다. keep = 지우지 않을 경로 · 파일 이름."""
    if free_gb() >= need:
        return
    log(f"디스크 {free_gb():.1f} GB < 필요 {need:g} GB — 정리 시작")

    def junk():
        yield from ((p, "임시 파일") for p in (WORK / "tmp", WORK / "building-zips", WORK / "bare"))
        yield from ((p, "지형 중간 타일") for p in (CACHE / "dem-unified", CACHE / "dem-bare", CACHE / "dem-bare-v2", CACHE / "terrarium"))
        for d, why in ((WORK / "stage", "끝난 임시 결과"), (CACHE / "overture", "건물 내려받기")):
            yield from ((p, why) for p in (sorted(d.iterdir()) if d.exists() else []))
        yield from ((p, "R2 에 있음") for p in on_server(dist, keep))
        yield from ((p, "받아 둔 R2 파일") for p in (CACHE / "r2-mvt",))
        yield from ((p, "먼 산 고친 중간 타일") for p in (CACHE / "far-dem",))
        yield from ((p, "지형 내려받기") for p in (CACHE / "copernicus-dem", CACHE / "mapterhorn"))
        yield from ((p, "OSM 원본") for p in sorted((CACHE / "osm-extract").glob("*.pbf")))

    for path, why in junk():
        if path in keep:
            continue
        remove(path, why)
        if free_gb() >= need:
            return
    tip = "" if "--upload" in sys.argv else " --upload 를 붙이면 올린 결과를 지워 자리를 냅니다."
    raise RuntimeError(f"정리해도 {free_gb():.1f} GB 뿐입니다(필요 {need:g} GB).{tip}")


# ─────────────────────────── 단계 ───────────────────────────
def sized(table: dict, u: str, k: str) -> float:
    return table.get(f"{k}:big" if u in BIG else k, table.get(k, 1))


def get_pbf(u: str, a, workers: int) -> Path:
    if len(parents_of(u)) > 1:                       # 걸친 권역마다 상자만 잘라 합침
        box, parts = ",".join(map(str, box_of(u))), []
        (WORK / "pbf").mkdir(parents=True, exist_ok=True)
        for p in parents_of(u):
            parts.append(WORK / "pbf" / f"{u}.{p}.osm.pbf")
            run(["osmium", "extract", "-s", "complete_ways", "-b", box, get_pbf(p, a, workers), "-O", "-o", parts[-1]], workers)
        out = WORK / "pbf" / f"{u}.osm.pbf"
        run(["osmium", "merge", *parts, "-O", "-o", out], workers)
        for p in parts:
            p.unlink()
        return out
    m = REGIONS[parent_of(u)]["mvt"]
    p = CACHE / "osm-extract" / m["pbfFilename"]
    if p.exists() and time.time() - p.stat().st_mtime < a.pbf_days * 86400:
        return p
    p.parent.mkdir(parents=True, exist_ok=True)
    part = p.with_suffix(".part")
    part.unlink(missing_ok=True)
    run(["curl", "-sSL", "--fail", "--retry", "5", "-o", part, m["pbfUrl"]], workers)
    part.replace(p)
    return p


def get_poly(u: str) -> Path:
    """권역을 자르는 선. 오키나와는 규슈 파일을 씀(--bbox 로 나뉨)."""
    m = REGIONS[u]["mvt"]
    return region_cells.fetch_poly(m["pbfUrl"], region_cells.poly_path(CACHE / "osm-extract" / m["pbfFilename"]))


def get_overture(u: str) -> Path:
    spec = importlib.util.spec_from_file_location("eab", GEO / "build-east-asia-buildings.py")
    eab = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(eab)
    os.environ["PATH"] = ENV_PATH
    bbox, out = box_of(u), CACHE / "overture" / u
    stamp = out / "box.txt"                          # 범위가 바뀌면 조각 번호가 다른 자리를 가리킴
    if out.exists() and (not stamp.exists() or stamp.read_text() != str(bbox)):
        shutil.rmtree(out)
    out.mkdir(parents=True, exist_ok=True)
    stamp.write_text(str(bbox))
    keep = region_cells.cells(region_cells.read_poly(get_poly(u)), bbox, 12) if u in JP_AREAS else None
    eab.download_overture_region(u, tuple(bbox), eab.find_overture_runner(), 1.5, True, False, keep)
    return out


def do_step(u: str, k: str, a, live: dict, workers: int, rest: list) -> None:
    dist: Path = a.dist
    root = parent_of(u)
    cfg = REGIONS[root if u in CITIES else u]
    box, prefix = ",".join(map(str, box_of(u))), u.replace("-", "_")
    uv = lambda *pkgs: ["uv", "run", *sum((["--with", p] for p in pkgs), []), "python"]  # noqa: E731
    sci, py, band = uv("numpy", "scipy", "pillow"), [sys.executable], ["--bbox", box]
    layers = {l["id"]: l for l in read_manifest(dist / "manifest.json")["layers"]}
    needs = inputs_of(u, k, layers)
    parts = WORK / "parts" / u
    # 이 곳의 남은 단계가 읽는 것은 지우지 않음
    keep = {file_of(layers[i]) for kk in (k, *rest) for i in inputs_of(u, kk, layers) if i in layers}
    keep |= {CACHE / "overture" / u, *(CACHE / "osm-extract" / REGIONS[p].get("mvt", {}).get("pbfFilename", "-") for p in parents_of(u)), CACHE / "dem-unified" / u}
    if k == "dem":
        keep |= {CACHE / "mapterhorn", CACHE / "copernicus-dem", CACHE / "dem-unified"}
    room = lambda what: ensure_disk(sized(NEED_GB, u, what) + a.reserve, dist, keep)  # noqa: E731

    if k in ("mvt", "dem", "roads", "terrain"):
        room("pbf")
        pbf = get_pbf(u, a, workers)
    if k == "mvt" and not u.startswith("kr"):
        room("overture")
        data = get_overture(u)
    room(k)
    src = [layer_file(dist, i) for i in needs]
    stage = WORK / "stage" / f"{u}-{k}"
    shutil.rmtree(stage, ignore_errors=True)
    stage.mkdir(parents=True)
    lid = layer_id(u, k) if k != "plateau" else ""
    out = ["--out", stage, "--layer-id", lid]
    low = u == "kr"                                  # 전국 층은 도시 층 뒤에

    if k == "mvt":
        m = cfg["mvt"]
        if u.startswith("kr"):
            # 정부 건물 자료(AL_D010) 없이 구우면 건물 높이가 크게 나빠집니다
            data = a.kr_buildings
            if not any(data.glob("*AL_D010*")):
                raise RuntimeError(f"{data} 에 AL_D010 건물 자료가 없음(--kr-buildings)")
        run([*py, GEO / "build-kr-osm-pmtiles.py", "--pbf", pbf, *band, "--min-zoom", 12, "--max-zoom", 14, *out, "--base-url", ".",
             "--filename", m["filename"], "--priority", cfg.get("priority", 100), "--preserve-small-buildings", "--cache-dir", WORK,
             "--building-data-dir", data, "--building-merge-mode", "replace", "--source-preset", "kr" if u.startswith("kr") else "overture"], workers)
        run([*uv("pyogrio", "shapely", "numpy"), GEO / "add_sea.py", f"--bbox={box}", stage / m["filename"], stage / m["filename"]], workers)
    elif k == "dem" and u in JP_AREAS:               # 국토지리원 1~10 m 맨땅 + 도로 · 물길. 끝난 덩이는 parts 에 남아 이어서
        run([*sci, GEO / "build-tiered-dem.py", f"--bbox={box}", "--poly", get_poly(u), "--pbf", pbf, "--cache", CACHE / "mapterhorn", "--out", stage,
             "--name", prefix, "--layer-id", lid, "--far-base", layer_file(dist, "far-dem-fix"), "--far-layer-id", f"{u}-far-dem", "--priority", cfg["dem"].get("priority", 140), "--far-priority", 20,
             "--parts", parts, "--workers", max(1, min(workers, int(ram_gb() // 5)))], workers)
    elif k == "dem":
        d, mvt, inter = cfg["dem"], layer_file(dist, layer_id(u, "mvt")), CACHE / "dem-unified" / u
        marker = WORK / f"dem-{u}.started"
        if not marker.exists():                      # 새 건물 · 도로로 다시. 끊긴 회차면 이어서
            shutil.rmtree(inter, ignore_errors=True)
            marker.write_text(mvt.name)
        run([*sci, GEO / "build-unified-dem.py", *band, "--pbf", pbf, "--buildings", mvt, "--min-zoom", 11, "--max-zoom", 13,
             "--quantize-step", d.get("quantizeStep", 4), *out, "--filename", d["filename"], "--priority", d.get("priority", 140),
             "--cache-dir", inter, "--workers", workers], workers)
        marker.unlink()
        shutil.rmtree(inter, ignore_errors=True)
    elif k in ("far1", "signals"):
        run([*py, GEO / f"build-{k}-pmtiles.py", "--mvt", src[0], *out, "--prefix", prefix, "--priority", 100 if low else 110], workers)
    elif k == "far2":
        run([*uv("numpy"), GEO / "build-far-lod-pmtiles.py", "--far1", src[0], *out, "--prefix", prefix, "--priority", 100 if low else 110, "--workers", workers], workers)
    elif k == "lite":
        run([*py, GEO / "build-mvtlite-pmtiles.py", "--mvt", src[0], *band, *out, "--priority", 5 if low else 10, "--world", "--name", f"{prefix}_mvtlite_v1.pmtiles"], workers)
    elif k == "mesh":
        run([*uv("numpy"), GEO / "build-bldmesh-pmtiles.py", "--mvt", src[0], *band, *out, "--prefix", prefix, "--priority", 5 if low else 10, "--workers", workers,
             *(["--fine", *src[1:]] if src[1:] else [])], workers)
    elif k == "landmarks":
        base = ["--base", layer_file(dist, lid)] if lid in layers else []
        run([*py, GEO / "build-landmark-index.py", "--mvt", src[0], "--out", stage, *base], workers)
    elif k == "landcover":
        run(["uv", "run", "--script", GEO / "build-landcover-pmtiles.py", *band, "--out", stage / f"{prefix}_landcover_v1.pmtiles", "--layer-id", lid,
             "--priority", 100, "--workers", workers], workers)
    elif k == "sat":
        run([*py, GEO / "build-kr-sat-pmtiles.py", "--sentinel2", *band, "--zooms", "6,8,10", *out, "--filename", f"{prefix}_sat_v1.pmtiles", "--priority", cfg.get("priority", 100)], workers)
    elif k == "coast":                               # 지역 땅 높이(줌 11)의 물가로 먼 산 고도의 뭍 · 바다를 맞춤
        at = lambda l: str(dist / file_of(l)) if (dist / file_of(l)).exists() else f"{LIVE_URL.rsplit('/', 1)[0]}/{file_of(l)}"  # noqa: E731
        dems = [at(l) for l in layers.values() if l["kind"] == "dem" and l["minZoom"] <= 11 <= l["maxZoom"]]
        run([*uv("numpy", "pillow"), GEO / "fix-far-coast.py", "--dem", ",".join(dems), "--base", ",".join(at(layers[i]) for i in (lid, "far-dem-fix-world")),
             *out, "--filename", "far_dem_fix_v1.pmtiles", "--workers", max(8, workers)], workers)
    elif k == "fardem":                              # 나라 둘레 400 km. 앞의 자료에 없는 타일은 다음 자료에서
        run([*uv("numpy", "pillow"), GEO / "build-far-dem-pmtiles.py", *band, "--reach", 400, *out, "--name", f"{prefix}_far_dem_v1",
             "--dem", f"{src[0]},{LIVE_URL.rsplit('/', 1)[0]}/{file_of(layers['far-dem-fix-world'])}"], workers)
    elif k == "plateau":
        run([*py, GEO / "sync-plateau-regions.py", "--cities", ",".join(plateau_cities(layers)), "--clean-cache", "--out", stage, "--state-file", WORK / "plateau.json"], workers)
    elif k == "roads":
        shore = []
        if u.startswith("jp"):                       # 일본: 물가가 제방인지 국토지리원 자료로
            f = CACHE / "gsi-shore" / f"{u}.json.gz"
            if not f.exists() or time.time() - f.stat().st_mtime > 90 * 86400:
                run([*uv("numpy", "pmtiles", "mapbox-vector-tile"), GEO / "gsi_shore.py", *band, "--out", f], workers)
            shore = ["--shore", f]
        pri = CITIES.get(u, {}).get("priority", 115)
        run([*sci, GEO / "build-road-network-pmtiles.py", *shore, "--pbf", pbf, "--dem", *src, *band, *out, "--prefix", prefix, "--zoom", 13, "--priority", pri, "--rev", 1], workers)
    elif k == "pack":
        bbox = ",".join(map(str, layers[needs[0]]["bbox"]))
        run([*py, GEO / "build-roadpack-pmtiles.py", "--roads", src[0], "--bbox", bbox, *out], workers)
    elif k == "terrain":
        bare = WORK / "bare" / u
        shutil.rmtree(bare, ignore_errors=True)      # 건물이 바뀌었으니 '건물 지운 타일'도 새로
        run([*sci, GEO / "shape_terrain.py", u, "--from", root, *band, "--buildings", layer_file(dist, layer_id(u, "mvt")), "--bare", bare, "--out", stage], workers)
        shutil.rmtree(bare, ignore_errors=True)

    bake = {"r": RECIPE[k], "at": datetime.datetime.now().isoformat(timespec="seconds"), "box": box_of(u), "from": [p.name for p in src]}
    if k == "landmarks":
        stem = lambda n: re.sub(r"_v\d+\.\w+$", "", n)  # noqa: E731
        bake = {"r": RECIPE[k], "at": bake["at"], "from": sorted({src[0].name, *(n for n in layers.get(lid, {}).get("bake", {}).get("from", []) if stem(n) != stem(src[0].name))})}
    adopt(stage, dist, live, bake)
    shutil.rmtree(stage, ignore_errors=True)
    shutil.rmtree(WORK / "tmp", ignore_errors=True)
    if k == "mvt":
        shutil.rmtree(CACHE / "overture" / u, ignore_errors=True)


def ram_gb() -> float:
    return os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30


def check_tools(plan: list, upload: bool) -> None:
    kinds = {k for _, k, _ in plan}
    need = {"curl", "uv"} | ({"osmium"} if kinds & {"mvt", "dem", "roads", "terrain"} else set()) | ({"tippecanoe"} if "mvt" in kinds else set()) \
        | ({"node", "npx"} if kinds & {"lite", "mesh", "pack"} else set()) | ({"rclone"} if upload else set())
    if miss := sorted(t for t in need if not shutil.which(t, path=ENV_PATH)):
        raise SystemExit(f"없는 도구: {', '.join(miss)} (brew install {' '.join({'osmium': 'osmium-tool', 'npx': 'node'}.get(t, t) for t in miss)})")
    if upload and not remote_sizes():
        raise SystemExit(f"서버 저장소({REMOTE})를 읽지 못함 — rclone 설정을 확인하세요(rclone lsf {REMOTE})")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--status", "--dry-run", action="store_true", help="할 일 · 까닭 · 어림 시간만 보여 주고 끝")
    ap.add_argument("--only", default="all", help="지역. 쉼표로 여럿")
    ap.add_argument("--steps", default=",".join(RECIPE), help="단계. 쉼표로 여럿(기본 전부)")
    ap.add_argument("--upload", "--upload-each", action="store_true", help="한 곳이 끝날 때마다 서버에 올림. 전에 굽고 못 올린 것도 함께")
    ap.add_argument("--refresh", "--max-age", type=float, metavar="일", help="지도 · 도로가 이보다 오래됐으면 새 OSM 자료로 다시(바탕이 바뀐 것도 따라서)")
    ap.add_argument("--force", action="store_true", help="고른 지역 · 단계를 모두 다시(하루 안에 구운 것은 빼고, 그래서 멈춰도 이어짐)")
    ap.add_argument("--workers", type=int, default=max(1, min((os.cpu_count() or 2) - 2, int(ram_gb() // 4))), help="동시에 쓰는 일꾼 수(기본: 코어와 메모리 4 GB 마다 하나, 지금 %(default)s)")
    ap.add_argument("--min-mem", type=int, default=30, help="단계를 시작할 최소 남은 메모리 %% (기본 30)")
    ap.add_argument("--reserve", type=float, default=4, help="단계가 쓰는 것 말고 남겨 둘 디스크 GB (기본 4)")
    ap.add_argument("--prune-uploaded", action="store_true", help="올린 결과를 자리가 모자라지 않아도 바로 지움")
    ap.add_argument("--pbf-days", type=float, default=30, help="이보다 오래된 OSM 원본은 다시 받음(기본 30)")
    ap.add_argument("--kr-buildings", type=Path, default=Path.home() / "Downloads/download", help="한국 건물 AL_D010 압축 파일 폴더")
    ap.add_argument("--dist", type=Path, default=ROOT / "dist/r2-geo")
    a = ap.parse_args()
    a.dist = a.dist.resolve()
    if a.refresh is not None:
        a.pbf_days = min(a.pbf_days, max(a.refresh, 0.5))

    jp = lambda areas: ["far", "jp", *(x for r in areas for x in (r, *children_of(r)))]  # noqa: E731
    tw = ["tw", *children_of("tw")]
    groups = {"all": ["far", "sg", "hk", *tw, *children_of("kr"), "kr", *jp(JP_AREAS)], "kr": ["far", "kr", *children_of("kr")], "kr-cities": KR_CITIES,
              "jp": jp(JP_AREAS), "jp-major": jp(JP_MAJOR), "jp-cities": [c for c in CITIES if c.startswith("jp-")], "tw": tw}
    units: list = []
    for tok in a.only.split(","):
        got = groups.get(tok, [tok])
        if got[0] in JP_AREAS:                       # 먼 산(나라 층)이 있어야 권역의 가까운 먼 산만 바꿔 낄 수 있음
            got = ["far", "jp", *got]
        for u in got:
            if u not in CITIES and (u not in REGIONS or u == "global"):
                ap.error(f"모르는 곳: {u}. 쓸 수 있는 것: {', '.join([*groups, *(r for r in REGIONS if r != 'global'), *CITIES])}")
            if u not in units:
                units.append(u)
    steps = set(a.steps.split(","))
    if bad := steps - set(RECIPE):
        ap.error(f"모르는 단계: {', '.join(sorted(bad))}")

    times_path = WORK / "times.json"
    times = json.loads(times_path.read_text()) if times_path.exists() else {}
    live, layers = sync_live(a.dist, save=False)
    plan = make_plan(units, steps, layers, a)
    if a.status:
        total, rows = 0.0, {}
        for u, k, why in plan:
            rows.setdefault(u, {}).setdefault(why, []).append(k)
        for u, by in rows.items():
            t = sum(times.get(f"{u}:{k}", sized(MINUTES, u, k)) for ks in by.values() for k in ks)
            total += t
            print(f"{u:18s} 약 {t:3.0f}분  " + f"\n{'':27s}".join(f"{why}: {' '.join(ks)}" for why, ks in by.items()))
        big = max((sized(NEED_GB, u, k) for u, k, _ in plan), default=0) + a.reserve
        go, drop, hold = publishable(live, layers, a)
        print(f"할 일 {len(plan)}단계, 약 {total / 60:.1f}시간(어림) · 디스크 여유 {free_gb():.1f} GB(가장 많이 쓰는 단계 {big:.0f} GB, 모자라면 스스로 정리) · 일꾼 {a.workers}")
        if go or hold:
            print(f"굽고 아직 안 올린 층: 바로 올릴 수 있음 {len(go)} · 도로나 땅을 기다림 {len(hold)}")
        return 0

    check_tools(plan, a.upload)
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
    if sys.platform == "darwin":                     # 도는 동안 잠들지 않게
        subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())])
    failed, broken = [], set()
    try:
        live, layers = sync_live(a.dist)
        log(f"할 일 {len(plan)}단계")
        for idx, (u, k, why) in enumerate(plan):
            log(f"━━ [{idx + 1}/{len(plan)}] {u} · {k} — {why} (디스크 {free_gb():.1f} GB, 메모리 여유 {mem_free_pct()}%)")
            rest = [k2 for u2, k2, _ in plan[idx + 1:] if u2 == u]
            t0 = time.time()
            try:
                if lost := [i for i in inputs_of(u, k, layers) if i in broken]:
                    raise RuntimeError(f"바탕({', '.join(lost)})이 실패해 건너뜀")
                wait_memory(a.min_mem)
                try:
                    do_step(u, k, a, live, a.workers, rest)
                except OutOfMemory as e:
                    log(f"{e} — 일꾼 1개로 다시")
                    wait_memory(a.min_mem)
                    do_step(u, k, a, live, 1, rest)
                times[f"{u}:{k}"] = round((time.time() - t0) / 60, 1)
                times_path.write_text(json.dumps(times, indent=1))
            except Exception as e:  # noqa: BLE001 — 한 곳이 실패해도 다음 곳은 계속
                log(f"실패 {u} · {k}: {e}")
                failed.append(f"{u} · {k}: {e}")
                broken.add(layer_id(u, k) if k != "plateau" else k)
            layers = {l["id"]: l for l in read_manifest(a.dist / "manifest.json")["layers"]}
            if a.upload and not rest:                # 한 곳이 끝날 때마다
                live, layers = try_publish(live, layers, a, failed)
        if a.upload:
            live, layers = try_publish(live, layers, a, failed)
    except KeyboardInterrupt:
        log("멈춤. 같은 명령으로 이어서 할 수 있습니다.")
        return 130
    finally:
        lock.unlink(missing_ok=True)

    log(f"끝. 실패 {len(failed)}개, 디스크 여유 {free_gb():.1f} GB")
    for f in failed:
        log("  ✗ " + f)
    if not a.upload and plan:
        log("올리기: 같은 명령에 --upload")
    return 1 if failed else 0


def try_publish(live: dict, layers: dict, a, failed: list) -> tuple[dict, dict]:
    try:
        live, layers = publish(live, layers, a, a.workers)
        if a.prune_uploaded:
            for p in on_server(a.dist, set()):
                remove(p, "올림")
    except Exception as e:  # noqa: BLE001 — 다음 곳이 끝날 때 다시 올림
        log(f"올리기 실패: {e}")
        failed.append(f"올리기: {e}")
    return live, layers


if __name__ == "__main__":
    sys.exit(main())
