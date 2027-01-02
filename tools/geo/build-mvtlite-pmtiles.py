#!/usr/bin/env python3
"""
build-mvtlite-pmtiles.py — 벡터 지도 MVT PMTiles → 첫 화면에 쓰는 것만 남긴 가벼운 PMTiles v3(`mvt-lite` 층)

줌 13 은 건물을 빼고 "있음" 점지도로, 줌 14 는 건물 윤곽만, 줌 9 · 10 은 --world 를 주면 OpenFreeMap 타일을 받아 도로 · 땅만 남깁니다.
규격: tools/geo/lite-mvt-tiles.ts. 매니페스트 항목의 source 가 지금 올라가 있는 MVT 파일과 다르면 앱은 이 층을 쓰지 않습니다.

사용:
  python3 tools/geo/build-mvtlite-pmtiles.py --mvt kr_seoul_mvt_v4.pmtiles --bbox ... --out DIR --layer-id kr-seoul-mvt-lite --world
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import math
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
WORLD = "https://tiles.openfreemap.org/planet"
BATCH = 600_000_000     # node 에 한 번에 넘기는 바이트


def load(name: str, file: str):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


demb = load("demb", "build-kr-dem-pmtiles.py")
far1 = load("far1", "build-far1-pmtiles.py")


def get(url: str) -> bytes:
    for k in range(3):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "tile-bake"}), timeout=30).read()
        except Exception:
            if k == 2:
                raise
            time.sleep(2 * (k + 1))
    return b""


def world_tiles(bbox, zooms):
    """OpenFreeMap 에서 bbox 에 걸치는 타일(한 장씩 차례로)"""
    template = json.loads(get(WORLD))["tiles"][0]
    for z in zooms:
        n = 2 ** z
        ty = lambda lat: int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)  # noqa: E731
        for x in range(int((bbox[0] + 180) / 360 * n), int((bbox[2] + 180) / 360 * n) + 1):
            for y in range(ty(bbox[3]), ty(bbox[1]) + 1):
                yield z, x, y, get(template.replace("{z}", str(z)).replace("{x}", str(x)).replace("{y}", str(y)))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mvt", required=True, type=Path)
    ap.add_argument("--bbox", required=True, help="minLon,minLat,maxLon,maxLat — 매니페스트의 mvt 층과 같게")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--layer-id", required=True)
    ap.add_argument("--priority", type=int, default=10)
    ap.add_argument("--world", action="store_true", help="줌 9 · 10 도 넣음(OpenFreeMap 에서 받음)")
    ap.add_argument("--name", help="출력 파일 이름(기본: 입력 이름의 _mvt_ 를 _mvtlite_ 로)")
    a = ap.parse_args()
    if not a.name and "_mvt_" not in a.mvt.name:
        raise SystemExit("입력 파일 이름에 _mvt_ 가 없으면 --name 이 있어야 함")
    bbox = tuple(map(float, a.bbox.split(",")))
    a.out.mkdir(parents=True, exist_ok=True)
    tiles: dict[tuple[int, int, int], bytes] = {}
    with tempfile.TemporaryDirectory() as d:
        src, res, js = Path(d) / "in.bin", Path(d) / "out.bin", Path(d) / "lite.cjs"
        stub = ROOT / "tools/audit/rn-stub.cjs"
        subprocess.run(["npx", "esbuild", str(HERE / "lite-mvt-tiles.ts"), "--bundle", "--platform=node", "--format=cjs", f"--outfile={js}", "--define:__DEV__=false", f"--alias:@={ROOT / 'src'}",
                        *[f"--alias:{m}={stub}" for m in ("expo", "react-native", "expo-modules-core", "expo-asset", "expo-constants")], "--loader:.cjs=js", "--log-level=error"], cwd=ROOT, check=True)
        size: dict[str, list] = {}

        def bake() -> None:
            done = subprocess.run(["node", "--max-old-space-size=4096", str(js), str(src), str(res)], check=True, stdout=subprocess.PIPE, text=True).stdout
            for z, v in json.loads(done.strip().split("\n")[-1]).items():
                size[z] = [round(p + q, 2) for p, q in zip(size.get(z, [0, 0, 0]), v)]
            raw, at = res.read_bytes(), 0
            while at < len(raw):
                z, x, y, n = struct.unpack_from("<4I", raw, at)
                tiles[(z, x, y)] = raw[at + 16:at + 16 + n]
                at += 16 + n

        # 넓은 권역은 풀면 2 GB 를 넘어 node 가 한 번에 못 읽으므로 나눠서
        f = open(src, "wb")
        for source in [far1.iter_pmtiles_tiles(a.mvt, 13), far1.iter_pmtiles_tiles(a.mvt, 14)] + ([world_tiles(bbox, (9, 10))] if a.world else []):
            for z, x, y, raw in source:
                f.write(struct.pack("<4I", z, x, y, len(raw)) + raw)
                if f.tell() > BATCH:
                    f.close()
                    bake()
                    f = open(src, "wb")
        last = f.tell()
        f.close()
        if last:
            bake()
    if not tiles:
        raise SystemExit("남길 타일이 없음")
    out = a.out / (a.name or a.mvt.name.replace("_mvt_", "_mvtlite_"))
    zs = sorted({z for z, _, _ in tiles})
    demb.write_pmtiles_v3(out, tiles, bbox, zs[0], zs[-1], metadata={"name": a.layer_id, "format": "pbf", "type": "overlay"})
    with open(out, "r+b") as f:      # tileCompression = gzip, tileType = mvt
        f.seek(98)
        f.write(bytes([2, 1]))
    entry = {"id": a.layer_id, "kind": "mvt-lite", "url": f"./{out.name}", "source": a.mvt.name, "bbox": list(bbox), "minZoom": zs[0], "maxZoom": zs[-1], "priority": a.priority}
    (a.out / f"{out.stem}.layer.json").write_text(json.dumps(entry, indent=2))
    print(json.dumps({"file": str(out), "tiles": len(tiles), "mb": [round(a.mvt.stat().st_size / 1e6, 1), round(out.stat().st_size / 1e6, 1)], "줌별 [장, 전 MB, 후 MB]": size}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
