#!/usr/bin/env python3
"""
build-far-lod-pmtiles.py — FAR1(먼 건물 낱채, z12) → FAR2(거리별 3단계) PMTiles v3

FAR1 은 14 km 안의 모든 건물을 낱채로 담아 도쿄에서 27 MB(272만 채)를 받지만, 낱채로 그려지는 것은 4 % 뿐입니다.
보이는 각이 0.10° 보다 작은 건물은 어차피 격자 칸으로 묶이므로(farBuildings.ts `selectVisibleFar`), 그 거리 밖에서는
처음부터 묶어 둔 것만 받습니다. 높이 h 인 건물이 낱채로 뽑힐 수 있는 가장 먼 거리 = h / tan(0.10°).

  z12: 11 m 이상 낱채 · 가로등 · 11 m 미만을 묶은 약 140 m 칸
  z13: 6 ~ 11 m 낱채 · 6 m 미만을 묶은 약 80 m 칸        (6.3 km 안쪽만 받음. 그 자리의 z12 칸을 대신함)
  z14: 6 m 미만 낱채                                       (3.4 km 안쪽만 받음. 그 자리의 z13 칸을 대신함)

11 m 는 부피로 뽑는 규칙(FAR_MIN_VOLUME_HEIGHT_M)이 시작되는 높이라, 그 아래는 보이는 각 하나로만 정해집니다.
복잡한 형태(각 기준이 더 낮음)는 높이와 무관하게 z12 에 둡니다.

FAR2 타일(little-endian, gzip): 읽는 쪽은 src/utils/buildings/far2TileCodec.ts · far_select_bake.h(C++)
  머리 40 B <4sBBHIIIIIfHHI>: "FAR2" · 판 1 · z · flags(1=낱채에 바닥높이 있음) · x · y · 낱채 수 · 가로등 수 · 칸 수 · 자름 높이(m)
                              · 칸 격자 n · 자리 비트 · 0
  낱채(성분별로 이어 씀): 묶음 칸 수 u16[4^(비트-7)] · x 아래 7비트 u8 · y 아래 7비트 u8 · 높이 dm(하위, 상위) · 반폭 0.25 m(하위, 상위)
                              · 장축/반폭 ×31 u8 · 방향 0~180° u8 · √면적 u8 · flags u8 · [바닥높이 dm(하위, 상위)]
  가로등: 묶음 칸 수 u16[4^(비트-7)] · x 아래 7비트 · y 아래 7비트
  칸: 있음 비트[n²/8 올림] · 채 수 u8 · 면적 m²(하위, 상위) · 평균 높이 0.05 m · 최고 높이 0.05 m · 무게중심 x, y u8
      · 퍼짐 xx, yy(√, u8) · 상관 xy(i8 + 128)
  자리 = 웹 메르카토르 타일 안 비율. 묶음 칸 = 자리의 위 비트(행 우선).

사용:
  uv run --with numpy python tools/geo/build-far-lod-pmtiles.py --far1 kr_seoul_far1_z12_v3.pmtiles --out DIR --prefix kr_seoul --layer-id kr-seoul-far-lod
  uv run --with numpy python tools/geo/build-far-lod-pmtiles.py --self-test
"""
from __future__ import annotations

import argparse
import gzip
import importlib.util
import math
import struct
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("far1b", HERE / "build-far1-pmtiles.py")
far1b = importlib.util.module_from_spec(_spec)
sys.modules["far1b"] = far1b
_spec.loader.exec_module(far1b)
demb = far1b.demb

CUT_M = {12: 11.0, 13: 6.0, 14: 0.0}      # 이보다 낮은 건물은 이 단계에서 낱채로 두지 않음
CELLS = {12: 56, 13: 48, 14: 0}           # 타일 한 변의 묶음 칸 수(위도 35°에서 142 m · 83 m). 짝수 — 아래 단계 타일이 칸을 가르지 않게
BITS = {12: 14, 13: 13, 14: 12}           # 자리 비트(0.49 m)
LOW = 7
HEAD = "<4sBBHIIIIIfHHI"
FAR1_REC = np.dtype([("la", "<f4"), ("lo", "<f4"), ("h", "<u2"), ("mh", "<u2"), ("hw", "<u2"), ("mj", "<u2"),
                     ("ae", "i1"), ("as", "i1"), ("sq", "u1"), ("fl", "u1")])


def merc(lat, lon, z):
    n = 2.0 ** z
    s = np.sin(np.radians(lat))
    return (lon + 180.0) / 360.0 * n, (0.5 - np.log((1 + s) / (1 - s)) / (4 * math.pi)) * n


def u8(v):
    return np.clip(np.rint(v), 0, 255).astype("u1").tobytes()


def u16_planes(v):
    a = np.clip(np.rint(v), 0, 65535).astype("<u2")
    return (a & 255).astype("u1").tobytes() + (a >> 8).astype("u1").tobytes()


def place(fx, fy, bits, tie=None):
    """자리를 묶음 칸 순으로 늘어놓음 → (순서, 칸마다 수, x 아래 비트, y 아래 비트)"""
    top = (1 << bits) - 1
    ix = np.clip((fx * (top + 1)).astype("i8"), 0, top)
    iy = np.clip((fy * (top + 1)).astype("i8"), 0, top)
    n = 1 << (bits - LOW)
    b = (iy >> LOW) * n + (ix >> LOW)
    o = np.lexsort((ix, tie if tie is not None else iy, b))
    counts = np.bincount(b, minlength=n * n)
    if len(counts) and counts.max() > 65535:
        raise ValueError("묶음 칸 하나에 너무 많음")
    mask = (1 << LOW) - 1
    return o, counts.astype("<u2").tobytes(), (ix & mask)[o].astype("u1").tobytes(), (iy & mask)[o].astype("u1").tobytes()


def encode(z, tx, ty, b, lamps, low):
    """b · low: dict(fx, fy, h dm, mh, hw, mj, ang, sq, fl) — 자리는 이 타일 안 비율(0~1)"""
    bits, n = BITS[z], CELLS[z]
    count, nl = len(b["h"]), len(lamps[0])
    has_min = bool(count and (b["mh"] > 0).any())
    body = []
    if count:
        o, c, x, y = place(b["fx"], b["fy"], bits, b["h"])
        hw = np.maximum(b["hw"], 1).astype(float)
        body += [c, x, y, u16_planes(b["h"][o]), u16_planes(b["hw"][o] / 2.5), u8((b["mj"] / hw)[o] * 31),
                 (np.rint(b["ang"][o] / math.pi * 256).astype("i8") & 255).astype("u1").tobytes(), u8(b["sq"][o]), u8(b["fl"][o])]
        if has_min:
            body.append(u16_planes(b["mh"][o]))
    if nl:
        _, c, x, y = place(lamps[0], lamps[1], bits)
        body += [c, x, y]
    cells = 0
    if n and len(low["h"]):
        gx, gy = np.clip(low["fx"] * n, 0, n - 1e-9), np.clip(low["fy"] * n, 0, n - 1e-9)
        k = gy.astype("i8") * n + gx.astype("i8")
        cnt = np.bincount(k, minlength=n * n)
        on = cnt > 0
        area = np.maximum(1.0, low["sq"].astype(float) ** 2)
        S = lambda v: np.bincount(k, area * v, n * n)[on]
        A = S(1.0)
        ux, uy = gx % 1.0, gy % 1.0
        mx, my = S(ux) / A, S(uy) / A
        vx, vy = np.maximum(0, S(ux * ux) / A - mx * mx), np.maximum(0, S(uy * uy) / A - my * my)
        r = (S(ux * uy) / A - mx * my) / np.maximum(1e-9, np.sqrt(vx * vy))
        top = np.zeros(n * n)
        np.maximum.at(top, k, low["h"].astype(float))
        cells = int(on.sum())
        body += [np.packbits(on, bitorder="little").tobytes(), u8(cnt[on]), u16_planes(A), u8(S(low["h"].astype(float)) / A * 2),
                 u8(top[on] * 2), u8(mx * 255), u8(my * 255), u8(np.sqrt(vx) * 510), u8(np.sqrt(vy) * 510), u8(np.clip(r, -1, 1) * 127 + 128)]
    if not (count or nl or cells):
        return None
    head = struct.pack(HEAD, b"FAR2", 1, z, int(has_min), tx, ty, count, nl, cells, CUT_M[z], n, bits, 0)
    return gzip.compress(head + b"".join(body), 9, mtime=0)


def convert(job):
    (z, x, y), raw = job
    magic, ver, _z, _f, lat0, lon0, nb, nl, _nr, _ = struct.unpack_from(far1b.HEADER_FMT, raw, 0)
    assert magic == b"FAR1" and ver == 1 and z == 12
    a = np.frombuffer(raw, FAR1_REC, nb, far1b.HEADER_SIZE)
    la = np.frombuffer(raw, "<f4", nl * 2, far1b.HEADER_SIZE + nb * far1b.BLD_SIZE).astype(float)
    mx, my = merc(lat0 + a["la"].astype(float), lon0 + a["lo"].astype(float), 12)
    ang = np.arctan2(a["as"].astype(float), a["ae"].astype(float)) % math.pi
    simple = (a["fl"] & 1) == 0
    lx, ly = merc(lat0 + la[0::2], lon0 + la[1::2], 12)
    out = {}
    fx, fy = np.clip(mx - x, 0, 1 - 1e-9), np.clip(my - y, 0, 1 - 1e-9)

    def pick(m, d, qx, qy):
        return {"fx": fx[m] * d - qx, "fy": fy[m] * d - qy, "h": a["h"][m], "mh": a["mh"][m], "hw": a["hw"][m], "mj": a["mj"][m],
                "ang": ang[m], "sq": a["sq"][m], "fl": a["fl"][m]}

    none = (np.zeros(0), np.zeros(0))
    is_low = {zz: simple & (a["h"] < CUT_M[zz] * 10) for zz in (12, 13)}
    out[(12, x, y)] = encode(12, x, y, pick(~is_low[12], 1, 0, 0), (np.clip(lx - x, 0, 1 - 1e-9), np.clip(ly - y, 0, 1 - 1e-9)), pick(is_low[12], 1, 0, 0))
    for zz, mine, rest in ((13, is_low[12] & ~is_low[13], is_low[13]), (14, is_low[13], np.zeros(nb, bool))):
        d = 1 << (zz - 12)
        qx, qy = (fx * d).astype("i8"), (fy * d).astype("i8")
        for j in range(d):
            for i in range(d):
                here = (qx == i) & (qy == j)
                t = encode(zz, x * d + i, y * d + j, pick(mine & here, d, i, j), none, pick(rest & here, d, i, j))
                if t:
                    out[(zz, x * d + i, y * d + j)] = t
    return {k: v for k, v in out.items() if v}, nb


def build(far1: Path, out_dir: Path, prefix: str, layer_id: str, rev: int, priority: int, workers: int) -> Path:
    tiles, total, box = {}, 0, [180.0, 90.0, -180.0, -90.0]
    jobs = (((z, x, y), raw) for z, x, y, raw in far1b.iter_pmtiles_tiles(far1, 12))
    with ProcessPoolExecutor(workers) as ex:
        for got, nb in ex.map(convert, jobs, chunksize=4):
            tiles.update(got)
            total += nb
    if not tiles:
        raise RuntimeError(f"FAR1 타일이 없음: {far1}")
    for (z, x, y) in tiles:
        if z == 12:
            w, s, e, n = demb.tile_bbox_lonlat(z, x, y)
            box = [min(box[0], w), min(box[1], s), max(box[2], e), max(box[3], n)]
    out_dir.mkdir(parents=True, exist_ok=True)
    out = out_dir / f"{prefix}_far2_v{rev}.pmtiles"
    demb.write_pmtiles_v3(out, tiles, tuple(box), 12, 14, metadata={
        "name": layer_id, "format": "far2", "version": 1, "attribution": "OpenStreetMap contributors / OpenFreeMap"})
    with open(out, "r+b") as f:      # tileCompression = gzip, tileType = 자체 형식
        f.seek(98)
        f.write(bytes([2, 0]))
    demb.merge_manifest(out_dir / "manifest.json", {
        "id": layer_id, "kind": "far-lod", "url": f"./{out.name}", "bbox": [round(v, 5) for v in box],
        "minZoom": 12, "maxZoom": 14, "version": f"v{rev}", "priority": priority})
    size = {z: sum(len(v) for k, v in tiles.items() if k[0] == z) / 1e6 for z in (12, 13, 14)}
    print(f"[far2] {far1.name} {far1.stat().st_size / 1e6:.1f} MB · {total:,}채 → {out.name} {out.stat().st_size / 1e6:.1f} MB "
          f"(z12 {size[12]:.1f} · z13 {size[13]:.1f} · z14 {size[14]:.1f} MB, 타일 {len(tiles):,})")
    return out


def self_test() -> int:
    rec = far1b.FarBuildingRecord
    rng = np.random.default_rng(1)
    w, s, e, n = demb.tile_bbox_lonlat(12, 3492, 1586)
    blds = [rec(lat=float(rng.uniform(s, n)), lon=float(rng.uniform(w, e)), height_m=float(h), area_m2=100.0) for h in rng.uniform(5, 40, 3000)]
    blds.append(rec(lat=(s + n) / 2, lon=(w + e) / 2, height_m=5.5, min_height_m=2.0, is_complex_shape=True))
    got, nb = convert(((12, 3492, 1586), gzip.decompress(far1b.encode_far1_tile(12, 3492, 1586, blds, [((s + n) / 2, (w + e) / 2)]))))
    sums = {z: 0 for z in (12, 13, 14)}
    for (z, x, y), t in got.items():
        h = struct.unpack_from(HEAD, gzip.decompress(t), 0)
        assert h[0] == b"FAR2" and h[2] == z and (h[4], h[5]) == (x, y)
        sums[z] += h[6]
    assert sum(sums.values()) == nb == 3001, sums
    print("[self-test] OK", sums, f"{sum(map(len, got.values())) / nb:.1f} B/채")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--far1", type=Path)
    ap.add_argument("--out", type=Path, default=Path("dist/r2-geo"))
    ap.add_argument("--prefix", default="region")
    ap.add_argument("--layer-id", default="region-far-lod")
    ap.add_argument("--rev", type=int, default=1)
    ap.add_argument("--priority", type=int, default=110)
    ap.add_argument("--workers", type=int, default=2)
    a = ap.parse_args()
    if a.self_test:
        return self_test()
    if not a.far1:
        ap.error("--far1 또는 --self-test")
    build(a.far1, a.out, a.prefix, a.layer_id, a.rev, a.priority, a.workers)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
