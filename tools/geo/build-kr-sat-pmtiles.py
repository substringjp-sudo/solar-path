#!/usr/bin/env python3
"""
build-kr-sat-pmtiles.py — 한국 위성사진(EOX Sentinel-2 Cloudless / 데모) → PMTiles v3 빌더 (순수 Python 표준 라이브러리)

ForeScape의 위성 브릿지(`satelliteBridgeTiles.ts`, 기본 줌 `6, 8, 10`)에서 쓰는 256×256 위성 타일을
단일 PMTiles v3 파일로 패킹하고, `manifest.json`에 `kind: "satellite"` 레이어를 자동 병합합니다.
한국 전역(`kr`, z=6,8,10) 기준 약 430장(약 10~20MB)으로 한 번에 빠르게 빌드됩니다.

라이선스 안내:
  - `--year 2016` (기본값): EOX Sentinel-2 cloudless 2016 (`s2cloudless_3857`) — CC BY 4.0 (상업적 이용 가능, 출처 표기 필수)
  - `--year 2024` / `2025`: EOX Sentinel-2 cloudless 2024/2025 — CC BY-NC-SA 4.0 (비상업 용도 무료, 상업 이용 시 EOX 라이선스 필요)

사용 예시:
  1) 오프라인 데모 테스트 (서울/한국 합성 위성 타일, z=6,8,10):
     python3 tools/geo/build-kr-sat-pmtiles.py --demo --out dist/web/geo

  2) 한국 전역 Sentinel-2 Cloudless 2016 (CC BY 4.0, z=6,8,10, 약 10~20MB):
     python3 tools/geo/build-kr-sat-pmtiles.py --sentinel2 --region kr --out dist/web/geo

  3) 서울/수도권 고화질 테스트 (z=6,8,10,11):
     python3 tools/geo/build-kr-sat-pmtiles.py --sentinel2 --region seoul --zooms 6,8,10,11 --out dist/web/geo
"""
from __future__ import annotations

import argparse
import concurrent.futures
import datetime
import gzip
import json
import math
import struct
import sys
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path
from typing import Dict, List, Optional, Tuple

TILE_SIZE = 256

# 주요 권역 프리셋: (minLon, minLat, maxLon, maxLat)
REGION_PRESETS: Dict[str, Tuple[float, float, float, float]] = {
    "seoul-demo": (126.92, 37.48, 127.06, 37.64),
    "seoul": (126.75, 37.40, 127.22, 37.72),
    "jeju": (126.12, 33.18, 126.99, 33.58),
    "busan": (128.80, 34.95, 129.32, 35.38),
    "kr": (124.50, 33.05, 131.05, 38.65),
    "world": (-180.0, -85.0, 180.0, 85.0),
}


# ─────────────────────────── Web Mercator / Tile Math ───────────────────────────

def lonlat_to_tile_xy(lon: float, lat: float, z: int) -> Tuple[int, int]:
    n = 1 << z
    lat_c = max(-85.05112878, min(85.05112878, lat))
    rad = math.radians(lat_c)
    x = int(math.floor(((lon + 180.0) / 360.0) * n))
    y = int(math.floor((1.0 - math.log(math.tan(rad) + 1.0 / math.cos(rad)) / math.pi) * 0.5 * n))
    return max(0, min(n - 1, x)), max(0, min(n - 1, y))


def tiles_for_bbox(bbox: Tuple[float, float, float, float], z: int) -> List[Tuple[int, int]]:
    min_lon, min_lat, max_lon, max_lat = bbox
    x0, y0 = lonlat_to_tile_xy(min_lon, max_lat, z)
    x1, y1 = lonlat_to_tile_xy(max_lon, min_lat, z)
    out: List[Tuple[int, int]] = []
    for ty in range(y0, y1 + 1):
        for tx in range(x0, x1 + 1):
            out.append((tx, ty))
    return out


def tile_pixel_to_lonlat(z: int, x: int, y: int, px: float, py: float) -> Tuple[float, float]:
    n = float(1 << z)
    lon = ((x + px / TILE_SIZE) / n) * 360.0 - 180.0
    merc_n = math.pi * (1.0 - 2.0 * (y + py / TILE_SIZE) / n)
    lat = math.degrees(math.atan(math.sinh(merc_n)))
    return lon, lat


# ─────────────────────────── Pure-Stdlib PMTiles v3 Writer ───────────────────────────

def _encode_varint(value: int) -> bytes:
    out = bytearray()
    v = value
    while v >= 0x80:
        out.append((v & 0x7F) | 0x80)
        v >>= 7
    out.append(v & 0x7F)
    return bytes(out)


def _hilbert_rotate(n: int, x: int, y: int, rx: int, ry: int) -> Tuple[int, int]:
    if ry == 0:
        if rx != 0:
            x = n - 1 - x
            y = n - 1 - y
        return y, x
    return x, y


def zxy_to_tileid(z: int, x: int, y: int) -> int:
    acc = ((1 << z) * (1 << z) - 1) // 3
    tx, ty = x, y
    for a in range(z - 1, -1, -1):
        s = 1 << a
        rx = 1 if (tx & s) else 0
        ry = 1 if (ty & s) else 0
        acc += ((3 * rx) ^ ry) * (1 << (2 * a))
        tx, ty = _hilbert_rotate(s, tx, ty, rx, ry)
    return acc


def _serialize_directory(entries: List[Tuple[int, int, int, int]]) -> bytes:
    buf = bytearray()
    buf.extend(_encode_varint(len(entries)))
    last_id = 0
    for tid, _, _, _ in entries:
        buf.extend(_encode_varint(tid - last_id))
        last_id = tid
    for _, _, _, run_len in entries:
        buf.extend(_encode_varint(run_len))
    for _, _, length, _ in entries:
        buf.extend(_encode_varint(length))
    for i, (_, offset, _, _) in enumerate(entries):
        if i > 0 and offset == entries[i - 1][1] + entries[i - 1][2]:
            buf.extend(_encode_varint(0))
        else:
            buf.extend(_encode_varint(offset + 1))
    return gzip.compress(bytes(buf), compresslevel=6)


def write_pmtiles_v3(
    out_path: Path,
    tiles: Dict[Tuple[int, int, int], bytes],
    bbox: Tuple[float, float, float, float],
    min_zoom: int,
    max_zoom: int,
    tile_type: int,
    metadata: Dict[str, object],
) -> None:
    """타일 딕셔너리를 PMTiles v3 단일 파일로 기록합니다 (tile_type: 2=PNG, 3=JPEG, 4=WebP)."""
    ordered = sorted(((zxy_to_tileid(z, x, y), data) for (z, x, y), data in tiles.items()), key=lambda t: t[0])

    tile_blobs: List[bytes] = []
    blob_offsets: Dict[bytes, Tuple[int, int]] = {}
    cur_offset = 0
    raw_entries: List[Tuple[int, int, int, int]] = []

    for tid, data in ordered:
        hit = blob_offsets.get(data)
        if hit is not None:
            off, length = hit
        else:
            off = cur_offset
            length = len(data)
            blob_offsets[data] = (off, length)
            tile_blobs.append(data)
            cur_offset += length

        if (
            raw_entries
            and raw_entries[-1][1] == off
            and raw_entries[-1][2] == length
            and raw_entries[-1][0] + raw_entries[-1][3] == tid
        ):
            prev_tid, prev_off, prev_len, prev_run = raw_entries[-1]
            raw_entries[-1] = (prev_tid, prev_off, prev_len, prev_run + 1)
        else:
            raw_entries.append((tid, off, length, 1))

    max_root_bytes = 16384 - 127
    root_dir_bytes = _serialize_directory(raw_entries)
    leaf_dir_bytes = b""

    if len(root_dir_bytes) > max_root_bytes:
        leaf_size = 4096
        while True:
            leaf_chunks: List[bytes] = []
            root_entries: List[Tuple[int, int, int, int]] = []
            leaf_off = 0
            for i in range(0, len(raw_entries), leaf_size):
                chunk = raw_entries[i : i + leaf_size]
                c_bytes = _serialize_directory(chunk)
                root_entries.append((chunk[0][0], leaf_off, len(c_bytes), 0))
                leaf_chunks.append(c_bytes)
                leaf_off += len(c_bytes)
            cand_root = _serialize_directory(root_entries)
            if len(cand_root) <= max_root_bytes or leaf_size >= len(raw_entries):
                root_dir_bytes = cand_root
                leaf_dir_bytes = b"".join(leaf_chunks)
                break
            leaf_size *= 2

    meta_bytes = gzip.compress(json.dumps(metadata, ensure_ascii=False).encode("utf-8"), compresslevel=6)

    root_offset = 127
    root_length = len(root_dir_bytes)
    meta_offset = root_offset + root_length
    meta_length = len(meta_bytes)
    leaf_offset = meta_offset + meta_length
    leaf_length = len(leaf_dir_bytes)
    tile_data_offset = leaf_offset + leaf_length
    tile_data_length = cur_offset

    min_lon, min_lat, max_lon, max_lat = bbox
    center_lon = (min_lon + max_lon) * 0.5
    center_lat = (min_lat + max_lat) * 0.5

    header = bytearray(127)
    header[0:7] = b"PMTiles"
    header[7] = 3
    struct.pack_into(
        "<11Q",
        header,
        8,
        root_offset,
        root_length,
        meta_offset,
        meta_length,
        leaf_offset,
        leaf_length,
        tile_data_offset,
        tile_data_length,
        len(ordered),
        len(raw_entries),
        len(tile_blobs),
    )
    header[96] = 1          # clustered
    header[97] = 2          # internalCompression = Gzip
    header[98] = 1          # tileCompression = None (JPEG/PNG already compressed)
    header[99] = tile_type  # 2=PNG, 3=JPEG, 4=WebP
    header[100] = min_zoom
    header[101] = max_zoom
    struct.pack_into(
        "<4i",
        header,
        102,
        int(round(min_lon * 1e7)),
        int(round(min_lat * 1e7)),
        int(round(max_lon * 1e7)),
        int(round(max_lat * 1e7)),
    )
    header[118] = min_zoom
    struct.pack_into("<2i", header, 119, int(round(center_lon * 1e7)), int(round(center_lat * 1e7)))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(header)
        f.write(root_dir_bytes)
        f.write(meta_bytes)
        if leaf_dir_bytes:
            f.write(leaf_dir_bytes)
        for blob in tile_blobs:
            f.write(blob)


# ─────────────────────────── Synthetic Demo RGB PNG Tile ───────────────────────────

def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def render_demo_sat_png(z: int, tx: int, ty: int) -> bytes:
    """오프라인 테스트용 합성 위성 RGB PNG (한반도 녹지/도심/한강/바다 톤)."""
    raw = bytearray((TILE_SIZE * 3 + 1) * TILE_SIZE)
    out_i = 0
    for py in range(TILE_SIZE):
        raw[out_i] = 0
        out_i += 1
        for px in range(TILE_SIZE):
            lon, lat = tile_pixel_to_lonlat(z, tx, ty, px + 0.5, py + 0.5)
            # 한강 근사
            river_lat = 37.523 + 0.008 * math.sin((lon - 126.95) * 28.0)
            in_river = 126.70 <= lon <= 127.25 and abs(lat - river_lat) < 0.0045
            # 한반도 육지 근사
            in_land = 126.1 <= lon <= 129.4 and 34.4 <= lat <= 38.6
            if in_river or not in_land:
                r, g, b = 32, 68, 108
            else:
                # 서울 도심은 회베이지, 산지는 짙은 녹색
                d_seoul = math.hypot((lon - 126.98) * 0.8, lat - 37.56)
                if d_seoul < 0.10:
                    urban = max(0.0, 1.0 - d_seoul / 0.10)
                    r = int(68 + 64 * urban)
                    g = int(102 + 24 * urban)
                    b = int(66 + 48 * urban)
                else:
                    ripple = 10 * math.sin(lon * 45.0) * math.cos(lat * 45.0)
                    r = max(30, min(140, int(58 + ripple)))
                    g = max(55, min(155, int(94 + ripple)))
                    b = max(35, min(120, int(54 + ripple * 0.6)))
            raw[out_i] = r
            raw[out_i + 1] = g
            raw[out_i + 2] = b
            out_i += 3
    ihdr = struct.pack(">IIBBBBB", TILE_SIZE, TILE_SIZE, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=6)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


# ─────────────────────────── EOX Sentinel-2 Downloader ───────────────────────────

def sentinel2_url_template(year: int) -> Tuple[str, str]:
    if year == 2016:
        layer = "s2cloudless_3857"
        attrib = "Sentinel-2 cloudless - https://s2maps.eu by EOX IT Services GmbH (CC BY 4.0, Contains modified Copernicus Sentinel data 2016)"
    else:
        layer = f"s2cloudless-{year}_3857"
        attrib = f"Sentinel-2 cloudless {year} - https://s2maps.eu by EOX IT Services GmbH (CC BY-NC-SA 4.0, Contains modified Copernicus Sentinel data {year})"
    return f"https://tiles.maps.eox.at/wmts/1.0.0/{layer}/default/g/{{z}}/{{y}}/{{x}}.jpg", attrib


def fetch_tile_cached(
    z: int,
    tx: int,
    ty: int,
    url_template: str,
    cache_dir: Path,
    ext: str,
) -> Optional[bytes]:
    local = cache_dir / str(z) / str(tx) / f"{ty}.{ext}"
    if local.exists() and local.stat().st_size > 256:
        return local.read_bytes()

    url = url_template.format(z=z, x=tx, y=ty)
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "ForeScape-Sat-Builder/1.0"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = resp.read()
            if data and len(data) > 256:
                local.parent.mkdir(parents=True, exist_ok=True)
                local.write_bytes(data)
                return data
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if attempt == 2:
                return None
            time.sleep(0.5 * (attempt + 1))
        except Exception:
            if attempt == 2:
                return None
            time.sleep(0.5 * (attempt + 1))
    return None


# ─────────────────────────── Manifest Merge ───────────────────────────

def merge_manifest(manifest_path: Path, layer_entry: Dict[str, object]) -> None:
    existing_layers: List[Dict[str, object]] = []
    if manifest_path.exists():
        try:
            old = json.loads(manifest_path.read_text(encoding="utf-8"))
            if isinstance(old.get("layers"), list):
                existing_layers = [l for l in old["layers"] if isinstance(l, dict) and l.get("id") != layer_entry["id"]]
        except Exception:
            existing_layers = []

    existing_layers.append(layer_entry)
    manifest = {
        "schemaVersion": 1,
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "layers": existing_layers,
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def parse_bbox(raw: str) -> Tuple[float, float, float, float]:
    parts = [float(p.strip()) for p in raw.split(",")]
    if len(parts) != 4:
        raise ValueError("bbox must be 'minLon,minLat,maxLon,maxLat'")
    return parts[0], parts[1], parts[2], parts[3]


def main() -> int:
    parser = argparse.ArgumentParser(description="ForeScape 한국 위성 타일 → PMTiles v3 빌더")
    src = parser.add_mutually_exclusive_group(required=True)
    src.add_argument("--demo", action="store_true", help="오프라인 합성 위성 PNG 타일 생성")
    src.add_argument("--sentinel2", action="store_true", help="EOX Sentinel-2 Cloudless 위성 타일 다운로드 후 빌드")
    src.add_argument("--url-template", type=str, help="사용자 지정 XYZ 타일 URL 템플릿 (예: https://.../{z}/{x}/{y}.jpg)")

    parser.add_argument("--year", type=int, default=2016, help="Sentinel-2 Cloudless 연도 (기본 2016=CC BY 4.0, 2024/2025=CC BY-NC-SA 4.0)")
    parser.add_argument("--region", choices=sorted(REGION_PRESETS.keys()), default="kr", help="권역 프리셋 (기본 kr)")
    parser.add_argument("--bbox", type=str, default=None, help="사용자 지정 bbox: minLon,minLat,maxLon,maxLat")
    parser.add_argument("--zooms", type=str, default="6,8,10", help="빌드할 줌 레벨 목록 (기본 6,8,10 = ForeScape 브릿지 줌)")
    parser.add_argument("--out", type=str, default="dist/web/geo", help="출력 디렉토리 (기본 dist/web/geo)")
    parser.add_argument("--filename", type=str, default="kr_sat_v1.pmtiles", help="출력 PMTiles 파일명")
    parser.add_argument("--layer-id", type=str, default="kr-sat", help="manifest.json 레이어 ID")
    parser.add_argument("--cache-dir", type=str, default=".cache/sentinel2-sat", help="타일 다운로드 캐시 경로")
    parser.add_argument("--workers", type=int, default=6, help="병렬 다운로드 워커 수 (기본 6)")
    parser.add_argument("--priority", type=int, default=100, help="manifest.json 레이어 우선순위 (기본 100)")
    args = parser.parse_args()

    zooms = sorted({int(z.strip()) for z in args.zooms.split(",") if z.strip()})
    if not zooms:
        print("[build-kr-sat] 유효한 줌 레벨이 없습니다.", file=sys.stderr)
        return 1

    bbox = parse_bbox(args.bbox) if args.bbox else REGION_PRESETS[args.region]
    jobs: List[Tuple[int, int, int]] = []
    for z in zooms:
        for tx, ty in tiles_for_bbox(bbox, z):
            jobs.append((z, tx, ty))

    tiles: Dict[Tuple[int, int, int], bytes] = {}
    if args.demo:
        tile_type = 2  # PNG
        fmt_name = "png"
        attribution = "ForeScape Synthetic Demo Satellite"
        print(f"[build-kr-sat] 모드=demo, bbox={list(bbox)}, zooms={zooms}, 총 타일={len(jobs)}장")
        for i, (z, tx, ty) in enumerate(jobs, 1):
            tiles[(z, tx, ty)] = render_demo_sat_png(z, tx, ty)
            if i == len(jobs) or i % 20 == 0:
                print(f"[build-kr-sat] 합성 진행 {i}/{len(jobs)}")
    else:
        if args.sentinel2:
            url_tmpl, attribution = sentinel2_url_template(args.year)
            cache_dir = Path(args.cache_dir) / str(args.year)
            ext = "jpg"
            tile_type = 3  # JPEG
            fmt_name = "jpg"
        else:
            url_tmpl = args.url_template
            attribution = "Custom Satellite Tile Source"
            cache_dir = Path(args.cache_dir) / "custom"
            ext = "png" if url_tmpl.lower().endswith(".png") else ("webp" if url_tmpl.lower().endswith(".webp") else "jpg")
            tile_type = 2 if ext == "png" else (4 if ext == "webp" else 3)
            fmt_name = ext

        print(f"[build-kr-sat] 소스={url_tmpl}, bbox={list(bbox)}, zooms={zooms}, 총 타일={len(jobs)}장")
        done = 0
        failed = 0
        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
            fut_map = {
                pool.submit(fetch_tile_cached, z, tx, ty, url_tmpl, cache_dir, ext): (z, tx, ty)
                for (z, tx, ty) in jobs
            }
            for fut in concurrent.futures.as_completed(fut_map):
                coord = fut_map[fut]
                data = fut.result()
                done += 1
                if data:
                    tiles[coord] = data
                else:
                    failed += 1
                if done == len(jobs) or done % 25 == 0:
                    print(f"[build-kr-sat] 다운로드 {done}/{len(jobs)} (성공 {len(tiles)}, 실패/빈타일 {failed})")

    if not tiles:
        print("[build-kr-sat] 수집된 위성 타일이 없습니다.", file=sys.stderr)
        return 1

    out_dir = Path(args.out)
    pmtiles_path = out_dir / args.filename
    write_pmtiles_v3(
        pmtiles_path,
        tiles,
        bbox,
        min(zooms),
        max(zooms),
        tile_type=tile_type,
        metadata={
            "name": args.layer_id,
            "format": fmt_name,
            "zooms": zooms,
            "attribution": attribution,
        },
    )

    manifest_path = out_dir / "manifest.json"
    merge_manifest(
        manifest_path,
        {
            "id": args.layer_id,
            "kind": "satellite",
            "url": f"./{args.filename}",
            "bbox": [round(v, 5) for v in bbox],
            "minZoom": min(zooms),
            "maxZoom": max(zooms),
            "version": "v1",
            "priority": args.priority,
        },
    )
    size_kb = pmtiles_path.stat().st_size / 1024.0
    print(f"[build-kr-sat] 완료:")
    print(f"  - PMTiles:  {pmtiles_path} ({size_kb:.1f} KB, {len(tiles)}장)")
    print(f"  - Manifest: {manifest_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
