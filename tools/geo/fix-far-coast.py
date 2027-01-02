#!/usr/bin/env python3
"""
fix-far-coast.py — 먼 땅(줌 7~10)의 물가를 가까운 땅(지역 dem 줌 11, 지도 물가로 다듬은 것)에 맞춥니다.

공개 고도의 성긴 줌은 매립지 · 항구 · 낮은 바닷가를 바다 밑으로, 좁은 만을 땅으로 읽습니다(도쿄만 둘레만 땅 130 km² 가 바다).
그 위에 서는 먼 건물 · 도로가 물 위에 뜨므로, 뭍 · 바다가 다른 화소만 지역 dem 의 값으로 바꿉니다. 나머지 화소는 바이트 그대로.

  뭍 = 화소 안 줌 11 칸의 절반 이상이 땅(SEA_MAX 초과). 높이 = 그 땅 칸들의 평균(적어도 LOW_M), 바다 = 바다 칸들의 평균(적어도 -LOW_M)
  지역 dem 이 여럿 겹치면 높은 쪽(권역 밖을 바다로 채운 파일이 이웃 땅을 지우지 않게)
바탕: --base 의 파일들(앞의 것이 먼저, fix-far-dem.py 의 결과) → 거기 없으면 AWS. 첫 파일의 타일은 안 바뀌어도 모두 옮겨 담아 그 파일을 대신합니다.

  uv run --with numpy --with pillow python tools/geo/fix-far-coast.py --dem kr_dem_v3.pmtiles,jp_kanto_dem_v2.pmtiles,… --out DIR --filename far_dem_fix_v2.pmtiles
--dem · --base 는 파일 또는 주소. 결과 layer.json 을 서버 목록에 넣고, 그다음 dem-far(build-far-dem-pmtiles.py)를 이 파일로 다시 굽습니다(source 가 같아야 앱이 씀).
"""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import importlib.util
import io
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("fardem", HERE / "build-far-dem-pmtiles.py")
fardem = importlib.util.module_from_spec(_spec)
sys.modules["fardem"] = fardem
_spec.loader.exec_module(fardem)
demb, far1, PX, SEA_MAX = fardem.demb, fardem.far1, fardem.PX, fardem.SEA_MAX

ZR, ZOOMS = 11, (10, 9, 8, 7)
LOW_M = 1.0


def keys_of(arc, zoom: int | None) -> set:
    """담긴 타일 번호(zoom = None 이면 모두)"""
    out, todo = set(), [(arc.root, arc.root_len)]
    while todo:
        for tid, at, size, run in arc.directory(*todo.pop()):
            if run == 0:
                todo.append((arc.leaf + at, size))
                continue
            for i in range(run):
                k = far1._tile_id_to_zxy(tid + i)
                if zoom is None or k[0] == zoom:
                    out.add(k)
    return out


def png_of(e: np.ndarray) -> np.ndarray:
    v = np.round((e + 32768) * 256).astype(np.int64)
    return np.stack([v >> 16, (v >> 8) & 255, v & 255], -1).astype(np.uint8)


def shrink(land_sum, land_n, sea_sum, sea_n, n):
    """2 × 2 를 한 칸으로(합과 개수라 몇 번을 줄여도 정확)"""
    f = lambda a: a.reshape(PX, 2, PX, 2).sum((1, 3))  # noqa: E731
    return tuple(f(a) for a in (land_sum, land_n, sea_sum, sea_n, n))


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dem", required=True, help="지역 dem 들(쉼표). 줌 11 을 씀")
    ap.add_argument("--base", default=fardem.DEM, help="고칠 먼 땅 자료들(쉼표, 앞의 것이 먼저)")
    ap.add_argument("--bbox", help="시험용: 이 안의 줌 11 만")
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--filename", required=True)
    ap.add_argument("--layer-id", default="far-dem-fix")
    ap.add_argument("--priority", type=int, default=50)
    ap.add_argument("--workers", type=int, default=8)
    a = ap.parse_args()
    dems = [fardem.Archive(s) for s in a.dem.split(",")]
    bases = [fardem.Archive(s) for s in a.base.split(",")]
    have = [keys_of(d, ZR) for d in dems]
    near = set().union(*have)
    if a.bbox:
        w, s, e, n = map(float, a.bbox.split(","))
        x0, y0 = tile_of(w, n, ZR)
        x1, y1 = tile_of(e, s, ZR)
        near = {k for k in near if x0 <= k[1] <= x1 and y0 <= k[2] <= y1}
    print(f"지역 dem 줌 {ZR}: {len(near):,}장", flush=True)

    def read(k):
        best = None
        for d, h in zip(dems, have):
            if k in h:
                e = fardem.elevation(d.tile(*k))
                best = e if best is None else np.maximum(best, e)
        land = best > SEA_MAX
        return k, (np.where(land, best, 0), land.astype(float), np.where(land, 0, np.minimum(best, 0)), (~land).astype(float), np.ones((PX, PX)))

    first = keys_of(bases[0], None)
    tiles, stat = {}, {z: [0, 0, 0] for z in ZOOMS}      # 고친 장, 바다 → 뭍 화소, 뭍 → 바다 화소

    def patch(k, acc):
        """고친 PNG. 바뀐 화소가 없으면 None"""
        raw = next((b for b in (arc.tile(*k) for arc in bases) if b), None) or fardem.get(fardem.AWS.format(*k))
        if raw is None:
            return None
        rgb = np.asarray(Image.open(io.BytesIO(raw)).convert("RGB")).copy()
        old = rgb[..., 0] * 256.0 + rgb[..., 1] + rgb[..., 2] / 256.0 - 32768
        land_sum, land_n, sea_sum, sea_n, n = acc
        full = n >= 4 ** (ZR - k[0])                      # 지역 dem 이 다 덮은 화소만
        land = land_n * 2 >= n
        up, down = full & land & (old <= SEA_MAX), full & ~land & (old > SEA_MAX)
        if not up.any() and not down.any():
            return None
        e = np.where(up, np.maximum(land_sum / np.maximum(land_n, 1), LOW_M), np.minimum(sea_sum / np.maximum(sea_n, 1), -LOW_M))
        hit = up | down
        rgb[hit] = png_of(e)[hit]
        buf = io.BytesIO()
        Image.fromarray(rgb).save(buf, "PNG", optimize=True)
        return buf.getvalue(), int(up.sum()), int(down.sum())

    # 줌 7 덩이마다: 줌 11 → 10 → 9 → 8 → 7 로 줄이며 고침(메모리를 덩이 하나로)
    groups: dict = {}
    for k in near:
        groups.setdefault((k[1] >> 4, k[2] >> 4), []).append(k)
    with cf.ThreadPoolExecutor(a.workers) as ex:
        for gi, (_, ks) in enumerate(sorted(groups.items())):
            level = dict(ex.map(read, ks))
            for z in ZOOMS:
                up: dict = {}
                for (_, x, y), v in level.items():
                    up.setdefault((z, x >> 1, y >> 1), {})[(x & 1, y & 1)] = v
                level = {}
                for k, kids in up.items():
                    big = [np.zeros((2 * PX, 2 * PX)) for _ in range(5)]
                    for (i, j), v in kids.items():
                        for b, q in zip(big, v):
                            b[j * PX:(j + 1) * PX, i * PX:(i + 1) * PX] = q
                    level[k] = shrink(*big)
                for k, r in zip(level, ex.map(lambda kv: patch(*kv), level.items())):
                    if r:
                        tiles[k] = r[0]
                        for i, v in enumerate((1, r[1], r[2])):
                            stat[z][i] += v
            print(f"  {gi + 1}/{len(groups)} 덩이, 고친 타일 {len(tiles):,}", flush=True)
        rest = sorted(first - set(tiles))
        for k, b in zip(rest, ex.map(lambda k: bases[0].tile(*k), rest)):
            tiles[k] = b

    lon = lambda x, z: x / 2 ** z * 360 - 180  # noqa: E731
    lat = lambda y, z: float(np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * y / 2 ** z)))))  # noqa: E731
    ten = [k for k in tiles if k[0] == ZOOMS[0]]
    bbox = (min(lon(k[1], k[0]) for k in ten), min(lat(k[2] + 1, k[0]) for k in ten), max(lon(k[1] + 1, k[0]) for k in ten), max(lat(k[2], k[0]) for k in ten))
    a.out.mkdir(parents=True, exist_ok=True)
    out = a.out / a.filename
    demb.write_pmtiles_v3(out, tiles, bbox, min(ZOOMS), max(ZOOMS), metadata={"name": a.layer_id, "format": "png", "type": "overlay", "encoding": "terrarium", "coast": [Path(s).name for s in a.dem.split(",")]})
    entry = {"id": a.layer_id, "kind": "dem", "url": f"./{out.name}", "bbox": [round(v, 4) for v in bbox], "minZoom": min(ZOOMS), "maxZoom": max(ZOOMS),
             "version": "v" + out.stem.rsplit("_v", 1)[-1], "priority": a.priority}
    (a.out / f"{out.stem}.layer.json").write_text(json.dumps(entry, indent=2))
    print(json.dumps({"file": str(out), "tiles": len(tiles), "옮긴 타일": len(rest), "mb": round(out.stat().st_size / 1e6, 2),
                      "줌별 [고친 장, 바다→뭍 화소, 뭍→바다 화소]": stat}, ensure_ascii=False))
    return 0


def tile_of(lon: float, la: float, z: int) -> tuple[int, int]:
    return int((lon + 180) / 360 * 2 ** z), int((1 - math.asinh(math.tan(math.radians(la))) / math.pi) / 2 * 2 ** z)


if __name__ == "__main__":
    raise SystemExit(main())
