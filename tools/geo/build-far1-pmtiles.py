#!/usr/bin/env python3
"""
build-far1-pmtiles.py — 원거리 야경빛·실루엣·가로등 전용 사전 베이킹 바이너리 타일(FAR1) PMTiles v3 빌더

목적:
  기존 클라이언트(loadFarBuildings)가 매번 z=14 MVT 96~128장을 받아 폰에서 protobuf 디코딩·클러스터링하던
  비용을 없애기 위해, 서버/로컬 빌드 단계에서 z=14 건물·도로 데이터를 z=12(또는 z=13) 격자 단위
  초경량 바이너리(FAR1, gzip 압축) 타일로 미리 굽습니다.

FAR1 v1 바이너리 규격 (Little-Endian, 4바이트 정렬):
  Header (44B): <4sBBHdd4I
    magic=b"FAR1", version=1, zoom, flags=0, tileLat, tileLon,
    bldCount, lampCount, roadSegCount, reserved=0
  Buildings (bldCount * 20B): <ff4H2b2B
    dLat(f32), dLon(f32), heightDm(u16), minHeightDm(u16),
    halfWidthDm(u16), majorHalfDm(u16), axisE(i8), axisS(i8),
    areaSqrtM(u8), bldFlags(u8: bit0=isComplexShape, bit1=isCluster)
  RoadLamps (lampCount * 8B): <2f
    dLat(f32), dLon(f32)
  RoadSegs (roadSegCount * 20B): <5f
    dLat0, dLon0, dLat1, dLon1, halfWidthM

사용 예:
  # 1) 내장 자가 검증 (합성 건물·가로등·도로 → FAR1 → 디코드 → PMTiles v3)
  python3 tools/geo/build-far1-pmtiles.py --self-test

  # 2) 로컬 MVT PMTiles에서 FAR1 PMTiles 생성 (예: 시부야·도쿄 관동 권역)
  python3 tools/geo/build-far1-pmtiles.py \
      --mvt dist/r2-geo/kr_seoul_mvt_v2.pmtiles \
      --out dist/r2-geo \
      --prefix kr_seoul \
      --layer-id kr-seoul-far-city
"""

from __future__ import annotations

import argparse
import gzip
import importlib.util
import io
import json
import math
import struct
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterator, List, Optional, Sequence, Tuple

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("demb", HERE / "build-kr-dem-pmtiles.py")
assert _spec is not None and _spec.loader is not None
demb = importlib.util.module_from_spec(_spec)
sys.modules["demb"] = demb
_spec.loader.exec_module(demb)

FAR1_MAGIC = b"FAR1"
FAR1_VERSION = 1
FAR1_DEFAULT_ZOOM = 12
HEADER_FMT = "<4sBBHdd4I"
HEADER_SIZE = struct.calcsize(HEADER_FMT)  # 40 bytes (4+1+1+2+16+16)
BLD_FMT = "<ff4H2b2B"
BLD_SIZE = struct.calcsize(BLD_FMT)  # 20 bytes

FLAG_COMPLEX_SHAPE = 1 << 0
FLAG_CLUSTER = 1 << 1

LAMP_ROAD_CLASSES = {
    "motorway", "trunk", "primary", "secondary", "tertiary",
}
ROAD_HALF_WIDTH_M = {
    "motorway": 12.0,
    "trunk": 10.0,
    "primary": 8.0,
    "secondary": 6.0,
    "tertiary": 4.5,
}
LOW_VOLUME_EXCLUDED_CLASSES = {
    "warehouse", "industrial", "factory", "shed", "greenhouse",
    "hangar", "barn", "farm_auxiliary", "garages", "garage",
}


@dataclass
class FarBuildingRecord:
    lat: float
    lon: float
    height_m: float
    min_height_m: float = 0.0
    half_width_m: float = 6.0
    major_half_m: float = 6.0
    axis_e: float = 1.0
    axis_s: float = 0.0
    area_m2: float = 100.0
    is_complex_shape: bool = False
    is_cluster: bool = False


def _tile_center_lonlat(z: int, x: int, y: int) -> Tuple[float, float]:
    w, s, e, n = demb.tile_bbox_lonlat(z, x, y)
    return (w + e) * 0.5, (s + n) * 0.5


def _clamp_u16_dm(val_m: float) -> int:
    return max(0, min(65535, int(round(val_m * 10.0))))


def _clamp_i8(val: float) -> int:
    return max(-127, min(127, int(round(val * 127.0))))


def encode_far1_tile(
    z: int,
    tx: int,
    ty: int,
    buildings: Sequence[FarBuildingRecord],
    lamps: Sequence[Tuple[float, float]] = (),
    road_segs: Sequence[Tuple[float, float, float, float, float]] = (),
) -> bytes:
    """단일 FAR1 타일을 gzip 압축 바이너리로 인코딩합니다."""
    tile_lon, tile_lat = _tile_center_lonlat(z, tx, ty)
    buf = bytearray()
    buf.extend(struct.pack(
        HEADER_FMT,
        FAR1_MAGIC,
        FAR1_VERSION,
        z,
        0,
        tile_lat,
        tile_lon,
        len(buildings),
        len(lamps),
        len(road_segs),
        0,
    ))
    for b in buildings:
        flags = 0
        if b.is_complex_shape:
            flags |= FLAG_COMPLEX_SHAPE
        if b.is_cluster:
            flags |= FLAG_CLUSTER
        area_sqrt = max(0, min(255, int(round(math.sqrt(max(0.0, b.area_m2))))))
        buf.extend(struct.pack(
            BLD_FMT,
            b.lat - tile_lat,
            b.lon - tile_lon,
            _clamp_u16_dm(b.height_m),
            _clamp_u16_dm(b.min_height_m),
            _clamp_u16_dm(b.half_width_m),
            _clamp_u16_dm(b.major_half_m),
            _clamp_i8(b.axis_e),
            _clamp_i8(b.axis_s),
            area_sqrt,
            flags,
        ))
    for lat, lon in lamps:
        buf.extend(struct.pack("<2f", lat - tile_lat, lon - tile_lon))
    for lat0, lon0, lat1, lon1, hw in road_segs:
        buf.extend(struct.pack("<5f", lat0 - tile_lat, lon0 - tile_lon, lat1 - tile_lat, lon1 - tile_lon, hw))
    return gzip.compress(bytes(buf), compresslevel=9, mtime=0)


def decode_far1_tile(gz_bytes: bytes) -> Dict[str, object]:
    """자가 검증용 FAR1 디코더 (src/utils/buildings/far1TileCodec.ts와 동일 규격)."""
    raw = gzip.decompress(gz_bytes) if gz_bytes[:2] == b"\x1f\x8b" else gz_bytes
    magic, ver, z, _flags, t_lat, t_lon, b_cnt, l_cnt, r_cnt, _res = struct.unpack_from(HEADER_FMT, raw, 0)
    assert magic == FAR1_MAGIC and ver == FAR1_VERSION, f"bad FAR1 header: {magic!r} v{ver}"
    off = HEADER_SIZE
    blds: List[FarBuildingRecord] = []
    for _ in range(b_cnt):
        dlat, dlon, h_dm, min_dm, hw_dm, maj_dm, ae, as_, area_sq, bf = struct.unpack_from(BLD_FMT, raw, off)
        off += BLD_SIZE
        blds.append(FarBuildingRecord(
            lat=t_lat + dlat,
            lon=t_lon + dlon,
            height_m=h_dm * 0.1,
            min_height_m=min_dm * 0.1,
            half_width_m=hw_dm * 0.1,
            major_half_m=maj_dm * 0.1,
            axis_e=ae / 127.0,
            axis_s=as_ / 127.0,
            area_m2=float(area_sq * area_sq),
            is_complex_shape=bool(bf & FLAG_COMPLEX_SHAPE),
            is_cluster=bool(bf & FLAG_CLUSTER),
        ))
    lamps: List[Tuple[float, float]] = []
    for _ in range(l_cnt):
        dlat, dlon = struct.unpack_from("<2f", raw, off)
        off += 8
        lamps.append((t_lat + dlat, t_lon + dlon))
    roads: List[Tuple[float, float, float, float, float]] = []
    for _ in range(r_cnt):
        d0, l0, d1, l1, hw = struct.unpack_from("<5f", raw, off)
        off += 20
        roads.append((t_lat + d0, t_lon + l0, t_lat + d1, t_lon + l1, hw))
    assert off == len(raw), f"size mismatch: parsed={off} actual={len(raw)}"
    return {
        "zoom": z,
        "tile_lat": t_lat,
        "tile_lon": t_lon,
        "buildings": blds,
        "lamps": lamps,
        "road_segs": roads,
        "raw_bytes": len(raw),
        "gz_bytes": len(gz_bytes),
    }


def _write_far1_pmtiles(
    out_path: Path,
    tiles: Dict[Tuple[int, int, int], bytes],
    bbox: Tuple[float, float, float, float],
    zoom: int,
    layer_id: str,
) -> None:
    demb.write_pmtiles_v3(
        out_path,
        tiles,
        bbox,
        zoom,
        zoom,
        metadata={
            "name": layer_id,
            "format": "far1",
            "version": FAR1_VERSION,
            "attribution": "OpenStreetMap contributors / OpenFreeMap",
        },
    )
    # 헤더: tileCompression(98)=2 (gzip), tileType(99)=0 (custom binary)
    with open(out_path, "r+b") as f:
        f.seek(98)
        f.write(bytes([2, 0]))


# ─────────────────────────── Minimal PMTiles v3 Reader & MVT Protobuf ───────────────────────────

def _read_varint(data: bytes, pos: int) -> Tuple[int, int]:
    val = 0
    shift = 0
    while pos < len(data):
        b = data[pos]
        pos += 1
        val |= (b & 0x7F) << shift
        if not (b & 0x80):
            return val, pos
        shift += 7
    raise ValueError("truncated varint")


def _zigzag(n: int) -> int:
    return (n >> 1) ^ -(n & 1)


def _decode_pmtiles_directory(blob: bytes) -> List[Tuple[int, int, int, int]]:
    n_entries, pos = _read_varint(blob, 0)
    tile_ids: List[int] = []
    last_id = 0
    for _ in range(n_entries):
        d, pos = _read_varint(blob, pos)
        last_id += d
        tile_ids.append(last_id)
    run_lens: List[int] = []
    for _ in range(n_entries):
        rl, pos = _read_varint(blob, pos)
        run_lens.append(rl)
    lengths: List[int] = []
    for _ in range(n_entries):
        ln, pos = _read_varint(blob, pos)
        lengths.append(ln)
    offsets: List[int] = []
    prev_off = 0
    prev_len = 0
    for i in range(n_entries):
        raw_off, pos = _read_varint(blob, pos)
        if raw_off == 0 and i > 0:
            off = prev_off + prev_len
        else:
            off = raw_off - 1
        offsets.append(off)
        prev_off = off
        prev_len = lengths[i]
    return list(zip(tile_ids, offsets, lengths, run_lens))


def _tile_id_to_zxy(tile_id: int) -> Tuple[int, int, int]:
    acc = 0
    for z in range(0, 27):
        num = (1 << z) * (1 << z)
        if tile_id < acc + num:
            pos = tile_id - acc
            # Hilbert curve decode
            x = y = 0
            n = 1 << z
            t = pos
            s = 1
            while s < n:
                rx = 1 & (t // 2)
                ry = 1 & (t ^ rx)
                if ry == 0:
                    if rx == 1:
                        x = s - 1 - x
                        y = s - 1 - y
                    x, y = y, x
                x += s * rx
                y += s * ry
                t //= 4
                s *= 2
            return z, x, y
        acc += num
    raise ValueError(f"invalid tile_id {tile_id}")


def iter_pmtiles_tiles(pmtiles_path: Path, target_zoom: int) -> Iterator[Tuple[int, int, int, bytes]]:
    """PMTiles v3 파일에서 target_zoom 타일만 스트리밍으로 읽습니다."""
    with open(pmtiles_path, "rb") as f:
        hdr = f.read(127)
        if hdr[:7] != b"PMTiles" or hdr[7] != 3:
            raise ValueError(f"지원하지 않는 PMTiles 헤더: {pmtiles_path}")
        root_off, root_len, _md_off, _md_len, leaf_off, _leaf_len, data_off, _data_len = struct.unpack_from("<8Q", hdr, 8)
        internal_comp = hdr[97]
        tile_comp = hdr[98]

        def _decomp(b: bytes, comp: int) -> bytes:
            if comp == 2:
                return gzip.decompress(b)
            return b

        def _read_dir(off: int, ln: int) -> List[Tuple[int, int, int, int]]:
            f.seek(off)
            return _decode_pmtiles_directory(_decomp(f.read(ln), internal_comp))

        stack = _read_dir(root_off, root_len)
        while stack:
            tid, off, ln, rl = stack.pop(0)
            if rl == 0:
                stack = _read_dir(leaf_off + off, ln) + stack
                continue
            for i in range(rl):
                z, x, y = _tile_id_to_zxy(tid + i)
                if z != target_zoom:
                    continue
                f.seek(data_off + off)
                raw = f.read(ln)
                yield z, x, y, _decomp(raw, tile_comp)


def _decode_mvt_value(buf: bytes) -> object:
    pos = 0
    while pos < len(buf):
        tag, pos = _read_varint(buf, pos)
        fn, wt = tag >> 3, tag & 7
        if fn == 1 and wt == 2:
            ln, pos = _read_varint(buf, pos)
            return buf[pos : pos + ln].decode("utf-8", errors="replace")
        elif fn == 2 and wt == 5:
            return struct.unpack_from("<f", buf, pos)[0]
        elif fn == 3 and wt == 1:
            return struct.unpack_from("<d", buf, pos)[0]
        elif fn == 4 and wt == 0:
            v, pos = _read_varint(buf, pos)
            return v
        elif fn == 5 and wt == 0:
            v, pos = _read_varint(buf, pos)
            return v
        elif fn == 6 and wt == 0:
            v, pos = _read_varint(buf, pos)
            return _zigzag(v)
        elif fn == 7 and wt == 0:
            v, pos = _read_varint(buf, pos)
            return bool(v)
        else:
            break
    return None


def _decode_mvt_geom(ints: Sequence[int]) -> List[List[Tuple[int, int]]]:
    rings: List[List[Tuple[int, int]]] = []
    cur: List[Tuple[int, int]] = []
    cx = cy = 0
    i = 0
    n = len(ints)
    while i < n:
        cmd_int = ints[i]; i += 1
        cmd = cmd_int & 7
        cnt = cmd_int >> 3
        if cmd == 1:  # MoveTo
            for _ in range(cnt):
                if cur:
                    rings.append(cur)
                    cur = []
                cx += _zigzag(ints[i]); cy += _zigzag(ints[i + 1]); i += 2
                cur.append((cx, cy))
        elif cmd == 2:  # LineTo
            for _ in range(cnt):
                cx += _zigzag(ints[i]); cy += _zigzag(ints[i + 1]); i += 2
                cur.append((cx, cy))
        elif cmd == 7:  # ClosePath
            if cur:
                rings.append(cur)
                cur = []
    if cur:
        rings.append(cur)
    return rings


def decode_mvt_layers(data: bytes, wanted: set[str]) -> Dict[str, Tuple[int, List[Tuple[int, Dict[str, object], List[List[Tuple[int, int]]]]]]]:
    """MVT protobuf 바이너리에서 wanted 레이어(building, transportation)만 파싱합니다."""
    out: Dict[str, Tuple[int, List[Tuple[int, Dict[str, object], List[List[Tuple[int, int]]]]]]] = {}
    pos = 0
    while pos < len(data):
        tag, pos = _read_varint(data, pos)
        fn, wt = tag >> 3, tag & 7
        if fn == 3 and wt == 2:
            ln, pos = _read_varint(data, pos)
            lbuf = data[pos : pos + ln]; pos += ln
            name = ""
            extent = 4096
            keys: List[str] = []
            vals: List[object] = []
            feats_raw: List[bytes] = []
            lp = 0
            while lp < len(lbuf):
                lt, lp = _read_varint(lbuf, lp)
                lfn, lwt = lt >> 3, lt & 7
                if lfn == 1 and lwt == 2:
                    ll, lp = _read_varint(lbuf, lp)
                    name = lbuf[lp : lp + ll].decode("utf-8", errors="replace"); lp += ll
                elif lfn == 2 and lwt == 2:
                    ll, lp = _read_varint(lbuf, lp)
                    feats_raw.append(lbuf[lp : lp + ll]); lp += ll
                elif lfn == 3 and lwt == 2:
                    ll, lp = _read_varint(lbuf, lp)
                    keys.append(lbuf[lp : lp + ll].decode("utf-8", errors="replace")); lp += ll
                elif lfn == 4 and lwt == 2:
                    ll, lp = _read_varint(lbuf, lp)
                    vals.append(_decode_mvt_value(lbuf[lp : lp + ll])); lp += ll
                elif lfn == 5 and lwt == 0:
                    extent, lp = _read_varint(lbuf, lp)
                else:
                    if lwt == 0: _, lp = _read_varint(lbuf, lp)
                    elif lwt == 2:
                        ll, lp = _read_varint(lbuf, lp); lp += ll
                    elif lwt == 5: lp += 4
                    elif lwt == 1: lp += 8
            if name not in wanted:
                continue
            feats = []
            for fb in feats_raw:
                fp = 0
                ftype = 0
                tags: List[int] = []
                gints: List[int] = []
                while fp < len(fb):
                    ft, fp = _read_varint(fb, fp)
                    ffn, fwt = ft >> 3, ft & 7
                    if ffn == 2 and fwt == 2:
                        fl, fp = _read_varint(fb, fp)
                        end = fp + fl
                        while fp < end:
                            tv, fp = _read_varint(fb, fp)
                            tags.append(tv)
                    elif ffn == 3 and fwt == 0:
                        ftype, fp = _read_varint(fb, fp)
                    elif ffn == 4 and fwt == 2:
                        fl, fp = _read_varint(fb, fp)
                        end = fp + fl
                        while fp < end:
                            gv, fp = _read_varint(fb, fp)
                            gints.append(gv)
                    else:
                        if fwt == 0: _, fp = _read_varint(fb, fp)
                        elif fwt == 2:
                            fl, fp = _read_varint(fb, fp); fp += fl
                        elif fwt == 5: fp += 4
                        elif fwt == 1: fp += 8
                props = {}
                for k in range(0, len(tags) - 1, 2):
                    ki, vi = tags[k], tags[k + 1]
                    if ki < len(keys) and vi < len(vals):
                        props[keys[ki]] = vals[vi]
                feats.append((ftype, props, _decode_mvt_geom(gints)))
            out[name] = (extent, feats)
        else:
            if wt == 0: _, pos = _read_varint(data, pos)
            elif wt == 2:
                ln, pos = _read_varint(data, pos); pos += ln
            elif wt == 5: pos += 4
            elif wt == 1: pos += 8
    return out


def _tile_pt_to_lonlat(tx: int, ty: int, z: int, px: float, py: float, ext: int) -> Tuple[float, float]:
    n = 1 << z
    lon = (tx + px / ext) / n * 360.0 - 180.0
    y_rad = math.pi * (1.0 - 2.0 * (ty + py / ext) / n)
    lat = math.degrees(math.atan(math.sinh(y_rad)))
    return lon, lat


def _extract_from_mvt_tile(
    z: int, tx: int, ty: int, raw: bytes, min_height_m: float = 5.0
) -> Tuple[List[FarBuildingRecord], List[Tuple[float, float]], List[Tuple[float, float, float, float, float]]]:
    layers = decode_mvt_layers(raw, {"building", "transportation"})
    blds: List[FarBuildingRecord] = []
    lamps: List[Tuple[float, float]] = []
    roads: List[Tuple[float, float, float, float, float]] = []

    w, s, e, n = demb.tile_bbox_lonlat(z, tx, ty)
    mid_lat_rad = math.radians((s + n) * 0.5)

    bld_layer = layers.get("building")
    if bld_layer:
        ext, feats = bld_layer
        m_per_u_x = abs(e - w) * 111320.0 * math.cos(mid_lat_rad) / ext
        m_per_u_y = abs(n - s) * 110574.0 / ext
        area_scale = m_per_u_x * m_per_u_y
        for ftype, props, rings in feats:
            if ftype != 3:
                continue
            if props.get("hide_3d") in (True, 1, "true"):
                continue
            h_raw = props.get("render_height")
            h = float(h_raw) if isinstance(h_raw, (int, float)) else 9.0
            if h < min_height_m:
                continue
            min_h_raw = props.get("render_min_height")
            min_h = max(0.0, float(min_h_raw)) if isinstance(min_h_raw, (int, float)) else 0.0
            b_cls = str(props.get("building") or props.get("class") or "").lower()
            is_complex = bool(min_h > 0.2 or props.get("roof:shape") or props.get("roof_shape"))
            for ring in rings:
                if len(ring) < 3:
                    continue
                area_u2 = 0.0
                sx = sy = 0.0
                min_x = min_y = float("inf")
                max_x = max_y = float("-inf")
                for i in range(len(ring)):
                    x0, y0 = ring[i]
                    x1, y1 = ring[(i + 1) % len(ring)]
                    area_u2 += x0 * y1 - x1 * y0
                    sx += x0; sy += y0
                    if x0 < min_x: min_x = x0
                    if x0 > max_x: max_x = x0
                    if y0 < min_y: min_y = y0
                    if y0 > max_y: max_y = y0
                area_m2 = abs(area_u2) * 0.5 * area_scale
                if area_m2 < 12.0:
                    continue
                cx = sx / len(ring)
                cy = sy / len(ring)
                if cx < 0 or cx >= ext or cy < 0 or cy >= ext:
                    continue
                lon, lat = _tile_pt_to_lonlat(tx, ty, z, cx, cy, ext)
                span_x = (max_x - min_x) * m_per_u_x * 0.5
                span_y = (max_y - min_y) * m_per_u_y * 0.5
                hw = max(2.0, min(span_x, span_y))
                maj = max(hw, max(span_x, span_y))
                ae, as_ = (1.0, 0.0) if span_x >= span_y else (0.0, 1.0)
                if b_cls in LOW_VOLUME_EXCLUDED_CLASSES and h < 15.0:
                    is_complex = False
                blds.append(FarBuildingRecord(
                    lat=lat,
                    lon=lon,
                    height_m=h,
                    min_height_m=min_h,
                    half_width_m=hw,
                    major_half_m=maj,
                    axis_e=ae,
                    axis_s=as_,
                    area_m2=area_m2,
                    is_complex_shape=is_complex,
                ))

    tr_layer = layers.get("transportation")
    if tr_layer:
        ext, feats = tr_layer
        for ftype, props, lines in feats:
            if ftype != 2:
                continue
            r_cls = str(props.get("class") or "").lower()
            if r_cls not in LAMP_ROAD_CLASSES:
                continue
            hw = ROAD_HALF_WIDTH_M.get(r_cls, 5.0)
            for line in lines:
                for i in range(len(line) - 1):
                    x0, y0 = line[i]
                    x1, y1 = line[i + 1]
                    lon0, lat0 = _tile_pt_to_lonlat(tx, ty, z, x0, y0, ext)
                    lon1, lat1 = _tile_pt_to_lonlat(tx, ty, z, x1, y1, ext)
                    roads.append((lat0, lon0, lat1, lon1, hw))
                    # 60m 간격 간이 가로등 샘플링
                    dist_m = math.hypot((lon1 - lon0) * 111320.0 * math.cos(mid_lat_rad), (lat1 - lat0) * 110574.0)
                    steps = max(1, int(dist_m // 60.0))
                    for k in range(steps):
                        t = (k + 0.5) / steps
                        lamps.append((lat0 + (lat1 - lat0) * t, lon0 + (lon1 - lon0) * t))

    return blds, lamps, roads


def run_build(
    mvt_path: Path,
    out_dir: Path,
    prefix: str,
    layer_id: str,
    out_zoom: int = FAR1_DEFAULT_ZOOM,
    src_zoom: int = 14,
    min_height_m: float = 5.0,
    priority: int = 110,
) -> Dict[str, object]:
    shift = src_zoom - out_zoom
    if shift < 0:
        raise ValueError(f"out_zoom({out_zoom})은 src_zoom({src_zoom}) 이하이어야 합니다.")

    grouped_blds: Dict[Tuple[int, int, int], List[FarBuildingRecord]] = {}
    grouped_lamps: Dict[Tuple[int, int, int], List[Tuple[float, float]]] = {}
    grouped_roads: Dict[Tuple[int, int, int], List[Tuple[float, float, float, float, float]]] = {}

    src_tiles = 0
    for z, x, y, raw in iter_pmtiles_tiles(mvt_path, src_zoom):
        src_tiles += 1
        key = (out_zoom, x >> shift, y >> shift)
        blds, lamps, roads = _extract_from_mvt_tile(z, x, y, raw, min_height_m=min_height_m)
        if blds:
            grouped_blds.setdefault(key, []).extend(blds)
        if lamps:
            grouped_lamps.setdefault(key, []).extend(lamps)
        if roads:
            grouped_roads.setdefault(key, []).extend(roads)

    all_keys = sorted(set(grouped_blds.keys()) | set(grouped_lamps.keys()) | set(grouped_roads.keys()))
    if not all_keys:
        raise RuntimeError(f"원경 건물/도로 데이터를 찾지 못했습니다: {mvt_path} (src_zoom={src_zoom}, 읽은 타일={src_tiles})")

    out_tiles: Dict[Tuple[int, int, int], bytes] = {}
    min_lon = min_lat = float("inf")
    max_lon = max_lat = float("-inf")
    total_blds = total_lamps = total_roads = 0

    for key in all_keys:
        oz, ox, oy = key
        w, s, e, n = demb.tile_bbox_lonlat(oz, ox, oy)
        min_lon = min(min_lon, w); max_lon = max(max_lon, e)
        min_lat = min(min_lat, s); max_lat = max(max_lat, n)
        bs = grouped_blds.get(key, [])
        ls = grouped_lamps.get(key, [])
        rs = grouped_roads.get(key, [])
        total_blds += len(bs)
        total_lamps += len(ls)
        total_roads += len(rs)
        out_tiles[key] = encode_far1_tile(oz, ox, oy, bs, ls, rs)

    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"{prefix}_far1_z{out_zoom}_v1.pmtiles"
    bbox = (min_lon, min_lat, max_lon, max_lat)
    _write_far1_pmtiles(out_path, out_tiles, bbox, out_zoom, layer_id)
    demb.merge_manifest(
        out_dir / "manifest.json",
        {
            "id": layer_id,
            "kind": "far-city",
            "url": f"./{out_path.name}",
            "bbox": [round(v, 5) for v in bbox],
            "minZoom": out_zoom,
            "maxZoom": out_zoom,
            "version": "v1",
            "priority": priority,
        },
    )
    return {
        "src_tiles": src_tiles,
        "out_tiles": len(out_tiles),
        "buildings": total_blds,
        "lamps": total_lamps,
        "road_segs": total_roads,
        "out_path": out_path,
        "size_bytes": out_path.stat().st_size,
    }


def run_self_test() -> int:
    blds = [
        FarBuildingRecord(lat=37.5665, lon=126.9780, height_m=120.5, area_m2=2400.0, half_width_m=22.0, major_half_m=30.0, is_complex_shape=True),
        FarBuildingRecord(lat=37.5672, lon=126.9791, height_m=42.0, area_m2=900.0, half_width_m=14.0, major_half_m=16.0, is_cluster=True),
    ]
    lamps = [(37.5668, 126.9785), (37.5670, 126.9788)]
    roads = [(37.5665, 126.9780, 37.5672, 126.9791, 8.0)]
    gz = encode_far1_tile(12, 3492, 1586, blds, lamps, roads)
    dec = decode_far1_tile(gz)
    assert len(dec["buildings"]) == 2
    assert abs(dec["buildings"][0].height_m - 120.5) < 0.2
    assert dec["buildings"][0].is_complex_shape is True
    assert dec["buildings"][1].is_cluster is True
    assert len(dec["lamps"]) == 2
    assert len(dec["road_segs"]) == 1

    with tempfile.TemporaryDirectory(prefix="far1_test_") as tmp:
        p = Path(tmp) / "test_far1.pmtiles"
        _write_far1_pmtiles(p, {(12, 3492, 1586): gz}, (126.9, 37.5, 127.0, 37.6), 12, "test-far-city")
        assert p.exists() and p.stat().st_size > 127
        print(f"[self-test] FAR1 tile raw={dec['raw_bytes']}B gz={dec['gz_bytes']}B pmtiles={p.stat().st_size}B")
    print("[self-test] ALL CHECKS PASSED")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="원거리 야경빛·실루엣·가로등 사전 베이킹 FAR1 PMTiles v3 빌더")
    ap.add_argument("--self-test", action="store_true", help="합성 데이터로 FAR1 인코드/디코드/PMTiles 검증")
    ap.add_argument("--mvt", type=Path, help="입력 MVT PMTiles 파일 (예: dist/r2-geo/kr_seoul_mvt_v2.pmtiles)")
    ap.add_argument("--out", type=Path, default=Path("dist/r2-geo"), help="출력 디렉토리")
    ap.add_argument("--prefix", type=str, default="region", help="출력 파일명 접두사")
    ap.add_argument("--layer-id", type=str, default="region-far-city", help="manifest.json 레이어 ID")
    ap.add_argument("--out-zoom", type=int, default=FAR1_DEFAULT_ZOOM, help="출력 FAR1 타일 줌 레벨 (기본 12)")
    ap.add_argument("--src-zoom", type=int, default=14, help="입력 MVT 타일 줌 레벨 (기본 14)")
    ap.add_argument("--min-height-m", type=float, default=5.0, help="포함할 최소 건물 높이(m)")
    ap.add_argument("--priority", type=int, default=110, help="manifest.json 우선순위")
    args = ap.parse_args()

    if args.self_test:
        return run_self_test()
    if not args.mvt:
        ap.error("--mvt 또는 --self-test를 지정하세요.")

    res = run_build(
        mvt_path=args.mvt,
        out_dir=args.out,
        prefix=args.prefix,
        layer_id=args.layer_id,
        out_zoom=args.out_zoom,
        src_zoom=args.src_zoom,
        min_height_m=args.min_height_m,
        priority=args.priority,
    )
    print(
        f"[far1] 완료: z{args.src_zoom} {res['src_tiles']}타일 → "
        f"z{args.out_zoom} {res['out_tiles']}타일 "
        f"(건물={res['buildings']:,}, 가로등={res['lamps']:,}, 도로선분={res['road_segs']:,}) "
        f"→ {res['out_path']} ({res['size_bytes'] / 1024:.1f} KB)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
