#!/usr/bin/env python3
"""
add_sea.py — 구운 지도 타일(MVT PMTiles)의 water 층에 **바다**를 채웁니다.

왜: OSM 에서 바다는 물 도형(natural=water)이 아니라 해안선으로만 있어 지도 굽기에서 빠집니다. 그러면 자체 타일이 있는 칸은 바다가 없고
    없는 칸(먼바다)만 공개 지도에서 바다가 나와, 바다가 타일 네모대로 잘렸습니다.

방법
  1. OSM 해안선으로 만든 바다 도형(osmdata.openstreetmap.de, 약 900 MB, 한 번만 받음)을 권역만큼 자릅니다.
  2. 섬(구멍)이 있는 도형은 구멍이 없어질 때까지 나눕니다. 앱은 물 도형의 바깥 고리만 채우므로 그대로 두면 섬이 잠깁니다.
  3. 원래 타일이 있는 칸에만 더합니다. 없는 칸까지 만들면 이웃 나라 땅의 공개 지도(건물 · 길)가 가려집니다.

  uv run --with pyogrio --with shapely --with numpy python tools/geo/add_sea.py --bbox 113.8,22.14,114.45,22.58 \\
      dist/r2-geo/hk_mvt_v1.pmtiles dist/r2-geo/hk_mvt_v2.pmtiles
"""
from __future__ import annotations

import argparse
import sqlite3
import subprocess
import tempfile
from pathlib import Path

import pyogrio
import shapely

ROOT = Path(__file__).resolve().parent.parent.parent
SEA_URL = "https://osmdata.openstreetmap.de/download/water-polygons-split-4326.zip"
SEA_ZIP = ROOT / ".cache/osm-extract/water-polygons-split-4326.zip"


def without_holes(poly):
    """구멍을 지나는 선으로 거듭 나눠 구멍 없는 조각들로."""
    todo = [poly]
    while todo:
        g = todo.pop()
        if g.geom_type != "Polygon":
            todo += [p for p in getattr(g, "geoms", []) if p.geom_type in ("Polygon", "MultiPolygon")]
            continue
        if g.is_empty:
            continue
        if not g.interiors:
            yield g
            continue
        w, s, e, n = g.bounds
        # 구멍들의 가운데 값에서 자르면 두 쪽으로 고르게 나뉩니다
        cs = sorted(((r.bounds[0] + r.bounds[2]) / 2, (r.bounds[1] + r.bounds[3]) / 2) for r in g.interiors)
        if e - w > n - s:
            x = cs[len(cs) // 2][0]
            halves = shapely.box(w, s, x, n), shapely.box(x, s, e, n)
        else:
            y = sorted(c[1] for c in cs)[len(cs) // 2]
            halves = shapely.box(w, s, e, y), shapely.box(w, y, e, n)
        todo += [shapely.intersection(g, h) for h in halves]


def add_sea(base: Path, out: Path, bbox) -> None:
    if not SEA_ZIP.exists():
        SEA_ZIP.parent.mkdir(parents=True, exist_ok=True)
        part = SEA_ZIP.with_suffix(".part")
        subprocess.run(["curl", "-L", "--fail", "-sS", "-o", str(part), SEA_URL], check=True)
        part.replace(SEA_ZIP)
    pad = 0.05
    area = (bbox[0] - pad, bbox[1] - pad, bbox[2] + pad, bbox[3] + pad)
    shp = f"/vsizip/{SEA_ZIP}/water-polygons-split-4326/water_polygons.shp"
    _, _, geoms, _ = pyogrio.raw.read(shp, columns=[], bbox=area)
    box = shapely.box(*area)
    pieces = [p for g in shapely.from_wkb(geoms) for p in without_holes(shapely.intersection(shapely.make_valid(g), box))]
    print(f"[sea] 바다 도형 {len(geoms)} → 구멍 없는 조각 {len(pieces)}", flush=True)
    if not pieces:
        if base != out:
            import shutil
            shutil.copy2(base, out)
        print(f"[sea] 내륙 권역 — 바다 없음, 그대로 유지: {out.name}", flush=True)
        return

    with tempfile.TemporaryDirectory(dir=out.parent) as td:
        tmp = Path(td)
        with open(tmp / "sea.geojsonl", "w") as f:
            for p in pieces:
                f.write('{"type":"Feature","properties":{"class":"ocean"},"geometry":%s}\n' % shapely.to_geojson(p))
        subprocess.run(["tippecanoe", "-q", "--force", "-Z12", "-z14", "-pk", "-pf", "-pt", "-S1", "-L", f"water:{tmp / 'sea.geojsonl'}",
                        "-o", str(tmp / "sea.mbtiles")], check=True)
        have = tiles_of(base)
        db = sqlite3.connect(tmp / "sea.mbtiles")
        kind = {r[0]: r[1] for r in db.execute("select name,type from sqlite_master")}
        table = "map" if "map" in kind else "tiles"
        db.execute("create temp table have(z int, x int, y int, primary key(z,x,y))")
        db.executemany("insert or ignore into have values(?,?,?)", ((z, x, (1 << z) - 1 - y) for z, x, y in have))
        cur = db.execute(f"delete from {table} where not exists (select 1 from have where z=zoom_level and x=tile_column and y=tile_row)")
        db.commit()
        left = db.execute(f"select count(*) from {table}").fetchone()[0]
        db.close()
        print(f"[sea] 바다를 더할 타일 {left}장 (원래 타일이 없어 뺀 칸 {cur.rowcount})", flush=True)
        done = tmp / "out.pmtiles"
        subprocess.run(["tile-join", "-q", "-pk", "-f", "-o", str(done), str(base), str(tmp / "sea.mbtiles")], check=True)
        done.replace(out)
    print(f"[sea] {base.name} {base.stat().st_size / 1e6 if base != out else 0:.1f} MB → {out.name} {out.stat().st_size / 1e6:.1f} MB")


def tiles_of(path: Path):
    """PMTiles 에 든 (z, x, y) 모두."""
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import bare_earth
    r = bare_earth.PMTilesReader(path)
    stack = [r.root]
    while stack:
        off, n = stack.pop()
        ids, runs, lens, offs = r._dir(off, n)
        for i, run, ln, o in zip(ids, runs, lens, offs):
            if run == 0:
                stack.append((r.leaf_off + o, ln))
            else:
                for t in range(i, i + run):
                    yield tileid_to_zxy(t)


def tileid_to_zxy(t: int):
    z = acc = 0
    while acc + (1 << (2 * z)) <= t:
        acc += 1 << (2 * z)
        z += 1
    t -= acc
    x = y = 0
    s = 1
    while s < (1 << z):
        rx = 1 & (t // 2)
        ry = 1 & (t ^ rx)
        if ry == 0:
            if rx == 1:
                x, y = s - 1 - x, s - 1 - y
            x, y = y, x
        x += s * rx
        y += s * ry
        t //= 4
        s *= 2
    return z, x, y


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("base", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--bbox", required=True, help="minLon,minLat,maxLon,maxLat")
    a = ap.parse_args()
    add_sea(a.base, a.out, [float(v) for v in a.bbox.split(",")])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
