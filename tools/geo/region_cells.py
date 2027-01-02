"""
region_cells.py — 권역의 진짜 땅 모양(Geofabrik 의 자르는 선 `.poly`)을 지도 타일 칸으로.

일본 권역의 네모 상자는 서로 크게 겹칩니다(간토 상자에 시즈오카가 듦). 상자대로 구우면 옆 권역의 땅을 도로 없이 한 벌 더 굽고,
앱이 그 반쪽짜리를 먼저 집기도 합니다. 그래서 권역 선에 닿는 칸만 굽습니다.
선은 OSM 원본(pbf)을 자른 선과 같아, 남는 칸에는 그 권역의 도로 · 물길이 다 들어 있습니다.
"""
from __future__ import annotations

import math
import re
import subprocess
from pathlib import Path


def poly_path(pbf: Path) -> Path:
    return pbf.with_name(pbf.name.replace("-latest.osm.pbf", ".poly"))


def fetch_poly(pbf_url: str, out: Path) -> Path:
    if not out.exists():
        out.parent.mkdir(parents=True, exist_ok=True)
        part = out.with_suffix(".part")
        subprocess.run(["curl", "-sSL", "--fail", "--retry", "5", "-o", str(part), pbf_url.replace("-latest.osm.pbf", ".poly")], check=True)
        part.replace(out)
    return out


def read_poly(path: Path) -> list:
    """[(뺄 고리인가, [(경도, 위도), …]), …]"""
    rings, cur, hole = [], None, False
    for line in path.read_text().splitlines()[1:]:
        t = line.split()
        if not t:
            continue
        if t[0] == "END":
            if cur:
                rings.append((hole, cur))
            cur = None
        elif cur is None:
            cur, hole = [], t[0].startswith("!")
        else:
            cur.append((float(t[0]), float(t[1])))
    if not rings:
        raise ValueError(f"{path}: 자르는 선이 없음")
    return rings


def to_tile(lon: float, lat: float, z: int) -> tuple[float, float]:
    n = 1 << z
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n


def cells(rings: list, bbox, z: int) -> set:
    """bbox 안에서 권역에 닿는 줌 z 칸 (x, y). 선이 지나는 칸 + 가운데가 안인 칸."""
    (x0, y0), (x1, y1) = to_tile(bbox[0], bbox[3], z), to_tile(bbox[2], bbox[1], z)
    x0, y0, x1, y1 = int(x0), int(y0), int(x1), int(y1)
    tiled = [(hole, [to_tile(lon, max(-85.0, min(85.0, lat)), z) for lon, lat in ring]) for hole, ring in rings]
    out, drop = set(), set()
    for hole, ring in tiled:
        for y in range(y0, y1 + 1):
            c, xs = y + 0.5, []
            for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
                if (ay <= c) != (by <= c):
                    xs.append(ax + (c - ay) / (by - ay) * (bx - ax))
            xs.sort()
            for a, b in zip(xs[::2], xs[1::2]):
                (drop if hole else out).update((x, y) for x in range(max(x0, math.ceil(a - 0.5)), min(x1, math.floor(b - 0.5)) + 1))
    out -= drop
    for _, ring in tiled:
        for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
            # 선이 칸 경계를 넘는 자리마다 나눠 지나는 칸을 빠짐없이
            ts = {0.0, 1.0}
            for p, q, lo, hi in ((ax, bx, x0, x1 + 1), (ay, by, y0, y1 + 1)):
                if p != q:
                    ts |= {t for k in range(max(lo, math.ceil(min(p, q))), min(hi, math.floor(max(p, q))) + 1) if 0 < (t := (k - p) / (q - p)) < 1}
            ts = sorted(ts)
            for t0, t1 in zip(ts, ts[1:]):
                t = (t0 + t1) / 2
                x, y = int(ax + (bx - ax) * t), int(ay + (by - ay) * t)
                if x0 <= x <= x1 and y0 <= y <= y1:
                    out.add((x, y))
    return out


FIRST_POINT = re.compile(r'"coordinates":\s*[\[\s]*(-?[\d.]+(?:[eE][-+]?\d+)?),\s*(-?[\d.]+(?:[eE][-+]?\d+)?)')


def keep_lines(src: Path, keep: set, z: int) -> tuple[int, int]:
    """줄마다 도형 하나(geojsonl)인 파일에서 첫 점이 keep 칸에 든 것만 남깁니다. → (남김, 전체)"""
    n, left, all_ = 1 << z, 0, 0
    tmp = src.with_suffix(".cut")
    with src.open(encoding="utf-8") as fi, tmp.open("w", encoding="utf-8") as fo:
        for line in fi:
            m = FIRST_POINT.search(line)
            if not m:
                continue
            all_ += 1
            lon, lat = float(m[1]), float(m[2])
            if (int((lon + 180) / 360 * n), int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)) in keep:
                fo.write(line)
                left += 1
    tmp.replace(src)
    return left, all_


def pack_cells(have: set, z: int) -> dict:
    """칸 집합 → 목록(manifest)에 적는 작은 지도. bits = 행 우선, 한 글자에 4칸(높은 비트가 앞)."""
    xs, ys = [x for x, _ in have], [y for _, y in have]
    x0, y0, w, h = min(xs), min(ys), max(xs) - min(xs) + 1, max(ys) - min(ys) + 1
    bits = "".join("1" if (x0 + i % w, y0 + i // w) in have else "0" for i in range(w * h))
    bits += "0" * (-len(bits) % 4)
    return {"z": z, "x": x0, "y": y0, "w": w, "bits": "".join(f"{int(bits[i:i + 4], 2):x}" for i in range(0, len(bits), 4))}
