#!/usr/bin/env python3
"""
verify-geo-update.py — tools/geo/update-all.py 가 할 일 · 올릴 것을 바르게 고르는지. 가짜 목록으로만 보고 네트워크 · 굽기 없음(약 1초).
"""
import argparse
import importlib.util
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("upd", ROOT / "tools/geo/update-all.py")
U = importlib.util.module_from_spec(spec)
spec.loader.exec_module(U)
pub_spec = importlib.util.spec_from_file_location("pub", ROOT / "tools/geo/publish-r2.py")
P = importlib.util.module_from_spec(pub_spec)
sys.modules["pub"] = P
pub_spec.loader.exec_module(P)
bad = 0


def say(ok, name, more=""):
    global bad
    bad += not ok
    print(f"{'PASS' if ok else 'FAIL'} {name}" + (f" — {more}" if more and not ok else ""))


A = argparse.Namespace(force=False, refresh=None)
AT = "2027-01-01T00:00:00"
KIND = {"far1": "far-city", "far2": "far-lod", "lite": "mvt-lite", "mesh": "bldmesh", "terrain": "dem-rivers", "pack": "roads-pack", "fardem": "dem-far", "sat": "satellite"}


def entry(u, k, ver=1, new=None, **more):
    """new = 바탕 파일 목록 → 이 스크립트가 구운 층"""
    lid = U.layer_id(u, k)
    e = {"id": lid, "kind": KIND.get(k, k), "url": f"./{lid.replace('-', '_')}_v{ver}.pmtiles", "bbox": U.box_of(u), **more}
    if new is not None:
        e["bake"] = {"r": U.RECIPE[k], "at": AT, "box": U.box_of(u), "from": new}
    return lid, e


def plan(units, layers, steps=None, a=A):
    return [(u, k) for u, k, _ in U.make_plan(units, set(steps or U.RECIPE), layers, a)]


# ── 할 일 고르기
U.plateau_cities = lambda layers: []
done = {}
for u in ("jp-kanto", "jp-tokyo"):
    for k in U.kinds_of(u):
        lid, e = entry(u, k, 5, [])
        e["bake"]["from"] = [U.file_of(done[i]) for i in U.inputs_of(u, k, done)]
        done[lid] = e
say(plan(["jp-kanto", "jp-tokyo"], done) == [], "다 된 곳은 할 일 없음")
say(plan(["jp-kanto"], {**done, **dict([entry("jp-kanto", "mvt", 6, [])])}) == [("jp-kanto", k) for k in U.MAP[1:]], "지도가 바뀌면 거기서 나온 것만 다시")
say(plan(["jp-kanto"], {**done, **dict([entry("jp-kanto", "dem", 2)])}) == [("jp-kanto", "dem")] + [(c, k) for c in U.children_of("jp-kanto") for k in ("roads", "pack")], "옛 지형이면 지형과 그 권역 모든 도시의 도로")
say(plan(["jp-kanto"], {**done, **dict([entry("jp-kanto", "dem", 2)])}, ["dem"])[-1][1] == "pack", "단계를 땅만 골라도 도로가 따라옴")
U.RECIPE["mesh"] += 1
say(plan(["jp-kanto"], done) == [("jp-kanto", "mesh")], "방식의 판을 올리면 그 단계만")
U.RECIPE["mesh"] -= 1
kr = dict([entry("kr-seoul", "mvt", 4), entry("kr", "dem", 3), entry("kr-seoul", "roads", 10), entry("kr-seoul", "terrain", 2), entry("kr-seoul", "far1"), entry("kr-seoul", "far2"), entry("kr-seoul", "signals"),
           entry("kr-seoul", "lite", 4, source="kr_seoul_mvt_v4.pmtiles"), entry("kr-seoul", "pack", 9, source="옛것.pmtiles")])
say(plan(["kr-seoul"], kr) == [("kr-seoul", "mesh"), ("kr-seoul", "landmarks"), ("kr-seoul", "roads"), ("kr-seoul", "pack")], "기록이 없는 옛 층: 바탕 이름과 판 번호로 판단, 방식의 판이 오른 도로는 다시", plan(["kr-seoul"], kr))

# ── 올릴 것 고르기
live = {**dict([entry("jp-kanto", "dem", 2), entry("jp-kanto", "mvt", 2)]), **{f"{c}-terrain": {"id": f"{c}-terrain", "kind": "dem-rivers", "url": "./t_v1.pmtiles", "bbox": U.box_of(c)} for c in U.children_of("jp-kanto")},
        **dict(entry(c, "roads") for c in U.children_of("jp-kanto"))}
local = {**live, **dict([entry("jp-kanto", "dem", 3, [], bare=True), entry("jp-kanto", "mvt", 5, [])])}
go, drop, hold = U.publishable(live, local, A)
say(go == ["jp-kanto-mvt"] and not drop and list(hold) == ["jp-kanto-dem"], "도로가 남았으면 땅은 안 올리고 지도만", (go, drop, hold))
dem = U.file_of(local["jp-kanto-dem"])
for c in U.children_of("jp-kanto"):
    i, e = entry(c, "roads", 2, [dem])
    local.update([(i, e), entry(c, "pack", 1, [U.file_of(e)])])
go, drop, hold = U.publishable(live, local, A)
say(len(go) == 2 + 2 * len(U.children_of("jp-kanto")) and sorted(drop) == sorted(f"{c}-terrain" for c in U.children_of("jp-kanto")) and not hold, "다 끝나면 땅 · 도로를 함께 올리고 옛 도시 땅을 내림", (go, drop, hold))
go, _, hold = U.publishable(kr, {**kr, **dict([entry("kr-seoul", "roads", 11, [U.file_of(kr["kr-dem"])]), entry("kr-seoul", "pack", 11, ["kr_seoul_roads_v11.pmtiles"])])}, A)
say(go == ["kr-seoul-roads", "kr-seoul-roads-pack"] and not hold, "땅이 그대로면 그 도시만 봄", (go, hold))

merged = P.merge_exact(list(live.values()), [local["jp-kanto-dem"], {"id": "new"}], {"jp-tokyo-terrain"})
say([l["id"] for l in merged] == [i for i in live if i != "jp-tokyo-terrain"] + ["new"] and merged[0]["url"] == local["jp-kanto-dem"]["url"], "서버 목록: 고른 층만 제자리에서 바뀌고 뺄 것만 빠짐")

# ── 로컬 목록 맞추기 · 판 번호
with tempfile.TemporaryDirectory() as d:
    dist = Path(d)
    U.CACHE, U.WORK = dist / "c", dist / "w"
    U.ROOT = dist
    U.read_live = lambda: {"schemaVersion": 1, "layers": list(live.values())}
    U.remote_sizes = lambda: {"jp_kanto_mvt_v7.pmtiles": 1}
    mine = dict([entry("jp-kanto", "mvt", 6, []), entry("jp-kanto", "dem", 9), entry("jp-kanto", "far1", 3, [])])
    (dist / U.file_of(mine["jp-kanto-mvt"])).write_bytes(b"x")
    (dist / "manifest.json").write_text(json.dumps({"layers": list(mine.values())}))
    _, now = U.sync_live(dist)
    say(now["jp-kanto-mvt"]["url"].endswith("_v6.pmtiles") and now["jp-kanto-dem"] == live["jp-kanto-dem"] and "jp-kanto-far-city" not in now and len(now) == len(live), "서버 목록 기준, 이 스크립트가 구웠고 파일이 있는 새 층만 얹음")
    stage = dist / "stage"
    stage.mkdir()
    (stage / "jp_kanto_mvt_v1.pmtiles").write_bytes(b"y")
    (stage / "x.layer.json").write_text(json.dumps({"id": "jp-kanto-mvt", "kind": "mvt", "url": "./jp_kanto_mvt_v1.pmtiles"}))
    U.adopt(stage, dist, live, {"r": 1, "at": AT})
    say([l["url"] for l in U.read_manifest(dist / "manifest.json")["layers"] if l["id"] == "jp-kanto-mvt"] == ["./jp_kanto_mvt_v8.pmtiles"], "판 번호는 서버에 남은 옛 파일보다도 큼")
    (dist / "old_v1.pmtiles").write_bytes(b"1")
    U.remote_sizes = lambda: {"old_v1.pmtiles": 1, "jp_kanto_mvt_v8.pmtiles": 9}
    say([p.name for p in U.on_server(dist, set())] == ["old_v1.pmtiles"], "지울 수 있는 것은 서버에 같은 크기로 있는 것만")
sys.exit(1 if bad else 0)
