#!/usr/bin/env python3
"""
build-bldmesh-pmtiles.py — 건물 지도 타일(MVT z14) → 미리 만든 건물 기하(BLT1) PMTiles v3

앱이 켤 때마다 하던 일(건물 윤곽 → 삼각형)을 미리 해 둡니다. 앱과 **같은 TS · C++(WASM) 코드**를 그대로 돌리므로 모습이 같습니다.
앱은 C++ 로 한 번에 그래픽카드가 바로 읽는 정점(24 B)으로 펼치기만 합니다. 규격: src/utils/buildings/bakedTileCodec.ts
원본에 있는 z14 타일은 건물이 없어도 빈 타일로 넣습니다 — 앱이 "건물 없음"과 "굽지 않은 자리"를 가름.

사용:
  uv run --with numpy python tools/geo/build-bldmesh-pmtiles.py --mvt kr_seoul_mvt_v4.pmtiles --out DIR --prefix kr_seoul --layer-id kr-seoul-bldmesh
    --fine 은 그 지역의 정밀 건물 파일(jp_*_bldg3d_lod2_*.pmtiles) — 겹치는 건물에 표시를 넣음. 정밀 건물을 새로 구우면 이것도 다시 굽기.
    --mvt 는 파일 또는 URL. --bbox 로 일부만(시험). --workers 로 나란히 도는 수.
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import importlib.util
import json
import math
import os
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
_spec = importlib.util.spec_from_file_location("demb", HERE / "build-kr-dem-pmtiles.py")
demb = importlib.util.module_from_spec(_spec)
sys.modules["demb"] = demb
_spec.loader.exec_module(demb)
Z = 14


def merc(lat: float, lon: float) -> tuple[int, int]:
    n = 2.0 ** Z
    r = math.radians(lat)
    return int((lon + 180) / 360 * n), int((1 - math.asinh(math.tan(r)) / math.pi) / 2 * n)


def bundle(tmp: Path) -> Path:
    stub = ROOT / "tools/audit/rn-stub.cjs"
    out = tmp / "bake.cjs"
    subprocess.run(["npx", "esbuild", str(HERE / "bake-building-tiles.ts"), "--bundle", "--platform=node", "--format=cjs", f"--outfile={out}",
                    f"--alias:@={ROOT / 'src'}", *[f"--alias:{m}={stub}" for m in ("react-native", "expo", "expo-modules-core", "expo-asset", "expo-constants")],
                    "--define:__DEV__=false", "--loader:.cjs=js", "--log-level=error"], cwd=ROOT, check=True)
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mvt", required=True)
    ap.add_argument("--bbox", required=True, help="minLon,minLat,maxLon,maxLat")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--prefix", required=True)
    ap.add_argument("--layer-id", required=True)
    ap.add_argument("--rev", type=int, default=1)
    ap.add_argument("--priority", type=int, default=10)
    ap.add_argument("--fine", nargs="*", default=[], help="정밀 건물(P3D1 LOD2) PMTiles 파일들")
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    a = ap.parse_args()
    w, s, e, n = map(float, a.bbox.split(","))
    (x0, y0), (x1, y1) = merc(n, w), merc(s, e)
    # 이웃끼리 한 일꾼에(둘레 타일을 다시 읽지 않게)
    todo = [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
    a.out.mkdir(parents=True, exist_ok=True)
    tiles: dict[tuple[int, int, int], bytes] = {}
    with tempfile.TemporaryDirectory() as d:
        tmp = Path(d)
        # 건물이 몰린 곳에서 한 일꾼만 오래 돌지 않게 일꾼 수보다 잘게 나눔
        js, k = bundle(tmp), max(1, math.ceil(len(todo) / (a.workers * 8)))

        def bake(i: int) -> tuple[Path, str]:
            lst, res = tmp / f"{i}.json", tmp / f"{i}.bin"
            lst.write_text(json.dumps(todo[i:i + k]))
            return res, subprocess.run(["node", str(js), a.mvt, str(lst), str(res), *a.fine], stdout=subprocess.PIPE, text=True, check=True).stdout

        with cf.ThreadPoolExecutor(a.workers) as pool:
            done = list(pool.map(bake, range(0, len(todo), k)))
        total = {"buildings": 0, "verts": 0, "rawVerts": 0, "clipped": 0, "covered": 0, "buried": 0}
        for res, out in done:
            for key in total:
                total[key] += json.loads(out.strip().splitlines()[-1])[key]
            raw, at = res.read_bytes(), 0
            while at < len(raw):
                z, x, y, m = struct.unpack_from("<4I", raw, at)
                tiles[(z, x, y)] = raw[at + 16:at + 16 + m]
                at += 16 + m
    if not tiles:
        raise SystemExit("만든 타일이 없음")
    out = a.out / f"{a.prefix}_bldmesh_z14_v{a.rev}.pmtiles"
    demb.write_pmtiles_v3(out, tiles, (w, s, e, n), Z, Z, metadata={"name": a.layer_id, "format": "BLT1", "type": "overlay"})
    with open(out, "r+b") as f:      # tileCompression = gzip, tileType = 자체 형식
        f.seek(98)
        f.write(bytes([2, 0]))
    entry = {"id": a.layer_id, "kind": "bldmesh", "url": f"./{out.name}", "bbox": [w, s, e, n], "minZoom": Z, "maxZoom": Z, "version": f"v{a.rev}", "priority": a.priority}
    (a.out / f"{a.prefix}_bldmesh.layer.json").write_text(json.dumps(entry, indent=2))
    print(json.dumps({"file": str(out), "mb": round(out.stat().st_size / 1e6, 1), "tiles": len(tiles), **total}, ensure_ascii=False))
    if total["clipped"]:
        print(f"주의: 정수 범위를 넘어 잘린 값 {total['clipped']}개", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
