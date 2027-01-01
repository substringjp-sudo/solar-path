#!/usr/bin/env python3
"""
build-roadpack-pmtiles.py — 도로 · 다리 타일(RDN1 PMTiles) → 작게 다시 싼 타일(RDC1) PMTiles v3

내용은 같고 크기만 약 1/3 입니다(규격: src/utils/terrain/roadTilePack.ts). 도로 계산을 다시 하지 않으므로 1분 안에 끝납니다.
매니페스트 항목의 source 가 지금 올라가 있는 도로 파일과 다르면 앱은 이 층을 쓰지 않습니다 — 도로를 새로 구우면 이것도 다시 만듭니다.

사용:
  python3 tools/geo/build-roadpack-pmtiles.py --roads kr_seoul_rdn1_z13_v10.pmtiles --bbox 126.5625,37.19533,127.61719,37.8922 --out DIR --layer-id kr-seoul-roads-pack
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent


def load(name: str, file: str):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


demb = load("demb", "build-kr-dem-pmtiles.py")
far1 = load("far1", "build-far1-pmtiles.py")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--roads", required=True, type=Path)
    ap.add_argument("--bbox", required=True, help="minLon,minLat,maxLon,maxLat — 매니페스트의 도로 층과 같게")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--layer-id", required=True)
    ap.add_argument("--priority", type=int, default=10)
    a = ap.parse_args()
    bbox = tuple(map(float, a.bbox.split(",")))
    with open(a.roads, "rb") as f:
        head = f.read(127)
    zooms = [z for z in range(head[100], head[101] + 1)]
    a.out.mkdir(parents=True, exist_ok=True)
    tiles: dict[tuple[int, int, int], bytes] = {}
    with tempfile.TemporaryDirectory() as d:
        src, res, js = Path(d) / "in.bin", Path(d) / "out.bin", Path(d) / "pack.cjs"
        with open(src, "wb") as f:
            for zoom in zooms:
                for z, x, y, raw in far1.iter_pmtiles_tiles(a.roads, zoom):
                    f.write(struct.pack("<4I", z, x, y, len(raw)) + raw)
        subprocess.run(["npx", "esbuild", str(HERE / "pack-road-tiles.ts"), "--bundle", "--platform=node", "--format=cjs", f"--outfile={js}", f"--alias:@={ROOT / 'src'}", "--log-level=error"], cwd=ROOT, check=True)
        moved = subprocess.run(["node", "--max-old-space-size=4096", str(js), str(src), str(res)], check=True, stdout=subprocess.PIPE, text=True).stdout.strip()
        raw, at = res.read_bytes(), 0
        while at < len(raw):
            z, x, y, n = struct.unpack_from("<4I", raw, at)
            tiles[(z, x, y)] = raw[at + 16:at + 16 + n]
            at += 16 + n
    if not tiles:
        raise SystemExit("도로 타일이 없음")
    out = a.out / a.roads.name.replace("_rdn1_", "_roadpack_")
    if out.name == a.roads.name:
        raise SystemExit("입력 파일 이름에 _rdn1_ 이 있어야 함")
    zs = sorted({z for z, _, _ in tiles})
    demb.write_pmtiles_v3(out, tiles, bbox, zs[0], zs[-1], metadata={"name": a.layer_id, "format": "RDC1", "type": "overlay"})
    with open(out, "r+b") as f:      # tileCompression = gzip, tileType = 자체 형식
        f.seek(98)
        f.write(bytes([2, 0]))
    entry = {"id": a.layer_id, "kind": "roads-pack", "url": f"./{out.name}", "source": a.roads.name, "bbox": list(bbox), "minZoom": zs[0], "maxZoom": zs[-1], "priority": a.priority}
    (a.out / f"{out.stem}.layer.json").write_text(json.dumps(entry, indent=2))
    before, after = a.roads.stat().st_size, out.stat().st_size
    print(json.dumps({"file": str(out), "tiles": len(tiles), "mb": [round(before / 1e6, 1), round(after / 1e6, 1)], "moved": json.loads(moved)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
